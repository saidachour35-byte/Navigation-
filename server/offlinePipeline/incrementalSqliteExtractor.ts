import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { computeFileSha256, downloadGeofabrikOsmPbf, parseOsmPbfFile } from './osmPbfParser';
import { isPointInRegionPolygon } from './polyBoundary';
import { OsmExtractionStats, RegionPolygonBoundary } from './types';

export const NRW_GEOFABRIK_SUBREGIONS = [
  {
    id: 'koeln-regbez',
    url: 'https://download.geofabrik.de/europe/germany/nordrhein-westfalen/koeln-regbez-latest.osm.pbf',
  },
  {
    id: 'duesseldorf-regbez',
    url: 'https://download.geofabrik.de/europe/germany/nordrhein-westfalen/duesseldorf-regbez-latest.osm.pbf',
  },
  {
    id: 'arnsberg-regbez',
    url: 'https://download.geofabrik.de/europe/germany/nordrhein-westfalen/arnsberg-regbez-latest.osm.pbf',
  },
  {
    id: 'muenster-regbez',
    url: 'https://download.geofabrik.de/europe/germany/nordrhein-westfalen/muenster-regbez-latest.osm.pbf',
  },
  {
    id: 'detmold-regbez',
    url: 'https://download.geofabrik.de/europe/germany/nordrhein-westfalen/detmold-regbez-latest.osm.pbf',
  },
];

// Only drivable/navigable road classes are indexed into road_segments (cuts ~46% non-road bloat
// like footway/path/steps/track while preserving 100% of car/motorcycle/delivery/ferry routing).
const ROUTABLE_HIGHWAYS = new Set([
  'motorway',
  'motorway_link',
  'trunk',
  'trunk_link',
  'primary',
  'primary_link',
  'secondary',
  'secondary_link',
  'tertiary',
  'tertiary_link',
  'unclassified',
  'residential',
  'living_street',
  'service',
  'road',
  'ferry',
]);

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function classifyOsmPoi(tags: Record<string, string>): { category: string; subcategory: string } | null {
  const amenity = (tags.amenity || '').toLowerCase();
  const shop = (tags.shop || '').toLowerCase();
  const craft = (tags.craft || '').toLowerCase();
  const office = (tags.office || '').toLowerCase();
  const healthcare = (tags.healthcare || '').toLowerCase();
  const tourism = (tags.tourism || '').toLowerCase();
  const leisure = (tags.leisure || '').toLowerCase();
  const railway = (tags.railway || '').toLowerCase();
  const pt = (tags.public_transport || '').toLowerCase();
  const emergency = (tags.emergency || '').toLowerCase();
  const historic = (tags.historic || '').toLowerCase();

  if (amenity === 'fuel' || amenity === 'charging_station') return { category: 'fuel', subcategory: amenity };
  if (amenity === 'restaurant' || amenity === 'fast_food' || amenity === 'food_court' || amenity === 'biergarten') {
    return { category: 'restaurant', subcategory: amenity };
  }
  if (amenity === 'cafe' || amenity === 'ice_cream') return { category: 'cafe', subcategory: amenity };
  if (amenity === 'parking' || amenity === 'parking_space' || amenity === 'parking_entrance') {
    return { category: 'parking', subcategory: amenity };
  }
  if (amenity === 'pharmacy' || healthcare === 'pharmacy') return { category: 'pharmacy', subcategory: 'pharmacy' };
  if (amenity === 'hospital' || amenity === 'clinic' || amenity === 'doctors' || amenity === 'dentist' || healthcare) {
    return { category: 'hospital', subcategory: healthcare || amenity };
  }
  if (amenity === 'driving_school') return { category: 'driving_school', subcategory: 'driving_school' };
  if (amenity === 'school' || amenity === 'kindergarten' || amenity === 'college' || amenity === 'university') {
    return { category: 'school', subcategory: amenity };
  }
  if (leisure === 'playground') return { category: 'playground', subcategory: 'playground' };
  if (shop === 'supermarket' || shop === 'convenience' || shop === 'greengrocer' || shop === 'organic' || shop === 'discount') {
    return { category: 'supermarket', subcategory: shop };
  }
  if (shop === 'hairdresser' || shop === 'beauty' || shop === 'barber') return { category: 'hairdresser', subcategory: shop };
  if (tourism === 'hotel' || tourism === 'motel' || tourism === 'hostel' || tourism === 'guest_house' || tourism === 'apartment') {
    return { category: 'hotel', subcategory: tourism };
  }
  if (shop) return { category: 'shop', subcategory: shop };
  if (craft) return { category: 'craft', subcategory: craft };
  if (office) return { category: 'office', subcategory: office };
  if (amenity) return { category: 'amenity', subcategory: amenity };
  if (tourism) return { category: 'tourism', subcategory: tourism };
  if (leisure) return { category: 'leisure', subcategory: leisure };
  if (railway === 'station' || railway === 'halt' || pt === 'station' || pt === 'stop_position') {
    return { category: 'transit', subcategory: railway || pt };
  }
  if (emergency === 'ambulance_station' || emergency === 'fire_station' || emergency === 'hospital') {
    return { category: 'emergency', subcategory: emergency };
  }
  if (historic) return { category: 'historic', subcategory: historic };
  return null;
}

function parseHouseNumberNum(raw: string): { num: number; suffix: string } | null {
  const m = raw.trim().match(/^(\d+)([a-zA-Z]?)$/);
  if (!m) return null;
  return { num: Number(m[1]), suffix: m[2] || '' };
}

function expandInterpolationRange(startHn: string, endHn: string, mode: string): string[] {
  const modeLower = mode.toLowerCase();
  if (modeLower === 'alphabetic') {
    const ms = startHn.trim().match(/^(\d+)([a-zA-Z])$/);
    const me = endHn.trim().match(/^(\d+)([a-zA-Z])$/);
    if (!ms || !me || ms[1] !== me[1]) return [];
    const c0 = ms[2].toLowerCase().charCodeAt(0);
    const c1 = me[2].toLowerCase().charCodeAt(0);
    const step = c1 >= c0 ? 1 : -1;
    const out: string[] = [];
    for (let c = c0; c !== c1 + step && out.length < 40; c += step) {
      out.push(`${ms[1]}${String.fromCharCode(c)}`);
    }
    return out;
  }
  const a = parseHouseNumberNum(startHn);
  const b = parseHouseNumberNum(endHn);
  if (!a || !b) return [];
  const stepAbs = modeLower === 'odd' || modeLower === 'even' ? 2 : 1;
  if (modeLower === 'odd' && a.num % 2 === 0) a.num += 1;
  if (modeLower === 'even' && a.num % 2 === 1) a.num += 1;
  const dir = b.num >= a.num ? 1 : -1;
  const step = stepAbs * dir;
  const out: string[] = [];
  if (step > 0) {
    for (let n = a.num; n <= b.num && out.length < 200; n += step) out.push(String(n));
  } else {
    for (let n = a.num; n >= b.num && out.length < 200; n += step) out.push(String(n));
  }
  return out;
}

interface PlaceAnchor {
  name: string;
  placeType: string;
  postcode?: string;
  lat: number;
  lon: number;
}

function createCompactSchema(db: DatabaseSync): boolean {
  db.exec(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    PRAGMA cache_size = -64000;
    PRAGMA temp_store = FILE;
    PRAGMA page_size = 4096;

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS places (
      osm_id INTEGER PRIMARY KEY,
      osm_type TEXT NOT NULL,
      name TEXT NOT NULL,
      place_type TEXT NOT NULL,
      admin_level TEXT,
      postcode TEXT,
      lat REAL NOT NULL,
      lon REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS addresses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      osm_id INTEGER NOT NULL,
      osm_type TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      street TEXT,
      place_name TEXT,
      housenumber TEXT NOT NULL,
      housename TEXT,
      unit TEXT,
      postcode TEXT,
      city TEXT,
      suburb TEXT,
      country TEXT,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      display TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pois (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      osm_id INTEGER NOT NULL,
      osm_type TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      subcategory TEXT NOT NULL,
      street TEXT,
      housenumber TEXT,
      postcode TEXT,
      city TEXT,
      suburb TEXT,
      phone TEXT,
      website TEXT,
      opening_hours TEXT,
      tags_json TEXT NOT NULL DEFAULT '{}',
      lat REAL NOT NULL,
      lon REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS road_ways (
      osm_way_id INTEGER PRIMARY KEY,
      highway TEXT NOT NULL,
      name TEXT,
      ref TEXT,
      oneway TEXT,
      maxspeed TEXT,
      maxspeed_forward TEXT,
      maxspeed_backward TEXT,
      lanes TEXT,
      surface TEXT,
      access TEXT,
      motor_vehicle TEXT,
      bicycle TEXT,
      foot TEXT,
      bridge TEXT,
      tunnel TEXT,
      toll TEXT,
      junction TEXT,
      turn_lanes TEXT,
      destination TEXT,
      node_count INTEGER NOT NULL,
      length_m REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS road_segments (
      osm_way_id INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      from_osm_node_id INTEGER NOT NULL,
      to_osm_node_id INTEGER NOT NULL,
      from_lat REAL NOT NULL,
      from_lon REAL NOT NULL,
      to_lat REAL NOT NULL,
      to_lon REAL NOT NULL,
      dist_m REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS turn_restrictions (
      osm_relation_id INTEGER PRIMARY KEY,
      restriction_type TEXT NOT NULL,
      from_way_id INTEGER,
      via_node_id INTEGER,
      via_way_id INTEGER,
      to_way_id INTEGER,
      except_modes TEXT,
      tags_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS route_relations (
      osm_relation_id INTEGER PRIMARY KEY,
      route_type TEXT NOT NULL,
      ref TEXT,
      name TEXT,
      operator TEXT,
      network TEXT,
      member_count INTEGER NOT NULL
    );
  `);

  // External-content FTS5 tables — ZERO duplicated content storage!
  let fts5Enabled = false;
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS addresses_fts USING fts5(
        display,
        city,
        postcode,
        content='addresses',
        content_rowid='id',
        tokenize='unicode61'
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS pois_fts USING fts5(
        name,
        subcategory,
        street,
        city,
        postcode,
        category,
        content='pois',
        content_rowid='id',
        tokenize='unicode61'
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS places_fts USING fts5(
        name,
        place_type,
        postcode,
        content='places',
        content_rowid='osm_id',
        tokenize='unicode61'
      );
    `);
    fts5Enabled = true;
  } catch {
    fts5Enabled = false;
  }
  return fts5Enabled;
}

/**
 * Extracts a large region (such as Nordrhein-Westfalen) incrementally across its official
 * Geofabrik administrative subregions into ONE SINGLE standalone compact SQLite database.
 *
 * Key memory optimizations:
 * - Each subregion's raw `.osm.pbf` and temporary `osm_nodes`/`interp_nodes` SQLite file are
 *   deleted immediately after ingestion — never accumulating inside the output database!
 * - Zero `VACUUM` needed (avoids 2x temporary disk spike).
 * - External-content FTS5 (`addresses_fts`, `pois_fts`, `places_fts`) eliminates duplicate text.
 * - Only drivable/navigable road classes are inserted into `road_segments` (~46% smaller).
 * - Deduplicates border-overlapping ways, restrictions, places, POIs, and addresses.
 */
export async function extractRegionIncrementallyToSingleSqlite(params: {
  regionId: string;
  subregions: Array<{ id: string; url: string }>;
  outputDir: string;
  polygon: RegionPolygonBoundary | null;
  resume?: boolean;
  onlySubregionId?: string;
  skipFinalize?: boolean;
  minFreeBytesSafety?: number;
  onProgress?: (stage: string, progress: number, message: string) => void;
}): Promise<OsmExtractionStats> {
  const startMs = Date.now();
  fs.mkdirSync(params.outputDir, { recursive: true });
  const sqliteDbPath = path.join(params.outputDir, `${params.regionId}.sqlite`);
  const tmpSqlitePath = `${sqliteDbPath}.tmp`;
  if (!params.resume) {
    for (const p of [tmpSqlitePath, `${tmpSqlitePath}-wal`, `${tmpSqlitePath}-shm`]) {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  }

  const db = new DatabaseSync(tmpSqlitePath);
  const fts5Enabled = createCompactSchema(db);
  const completedMetaRow = db.prepare(`SELECT value FROM meta WHERE key = 'completedSubregions'`).get() as { value?: string } | undefined;
  const completedSubregions = new Set<string>(
    (completedMetaRow?.value || '').split(',').map((s) => s.trim()).filter(Boolean)
  );

  const insPlace = db.prepare(
    'INSERT OR IGNORE INTO places (osm_id, osm_type, name, place_type, admin_level, postcode, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insAddr = db.prepare(
    'INSERT INTO addresses (osm_id, osm_type, source_kind, street, place_name, housenumber, housename, unit, postcode, city, suburb, country, lat, lon, display) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insPoi = db.prepare(
    'INSERT INTO pois (osm_id, osm_type, name, category, subcategory, street, housenumber, postcode, city, suburb, phone, website, opening_hours, tags_json, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insWay = db.prepare(
    'INSERT OR IGNORE INTO road_ways (osm_way_id, highway, name, ref, oneway, maxspeed, maxspeed_forward, maxspeed_backward, lanes, surface, access, motor_vehicle, bicycle, foot, bridge, tunnel, toll, junction, turn_lanes, destination, node_count, length_m) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const hasWayStmt = db.prepare('SELECT 1 FROM road_ways WHERE osm_way_id = ? LIMIT 1');
  const insSeg = db.prepare(
    'INSERT INTO road_segments (osm_way_id, seq, from_osm_node_id, to_osm_node_id, from_lat, from_lon, to_lat, to_lon, dist_m) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insRestriction = db.prepare(
    'INSERT OR IGNORE INTO turn_restrictions (osm_relation_id, restriction_type, from_way_id, via_node_id, via_way_id, to_way_id, except_modes, tags_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insRouteRel = db.prepare(
    'INSERT OR IGNORE INTO route_relations (osm_relation_id, route_type, ref, name, operator, network, member_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );

  const hasAddrStmt = db.prepare(
    'SELECT 1 FROM addresses WHERE osm_id = ? AND osm_type = ? AND housenumber = ? LIMIT 1'
  );
  const hasPoiStmt = db.prepare(
    'SELECT 1 FROM pois WHERE osm_id = ? AND osm_type = ? LIMIT 1'
  );
  let dedupIndexesReady = false;
  const ensureDedupIndexes = () => {
    if (dedupIndexesReady) return;
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_addr_dedup ON addresses(osm_id, osm_type, housenumber);
      CREATE INDEX IF NOT EXISTS idx_poi_dedup ON pois(osm_id, osm_type);
    `);
    dedupIndexesReady = true;
  };
  let addressesTotalInserted = 0;
  let poisTotalInserted = 0;

  let nodesTotal = 0;
  let waysTotal = 0;
  let relationsTotal = 0;
  let placesCount = 0;
  let adminBoundariesCount = 0;
  let addressesDirectCount = 0;
  let addressesPlaceCount = 0;
  let addressesStandaloneCount = 0;
  let addressesInterpolatedCount = 0;
  let addressesFromRelationsCount = 0;
  let poisFromNodesCount = 0;
  let poisFromWaysCount = 0;
  let poisFromRelationsCount = 0;
  let roadWaysCount = 0;
  let roadSegmentsCount = 0;
  let roadWaysWithMaxspeedCount = 0;
  let roadWaysWithOnewayCount = 0;
  let roadWaysWithLanesCount = 0;
  let roadWaysWithSurfaceCount = 0;
  let turnRestrictionsCount = 0;
  let routeRelationsCount = 0;
  let associatedStreetRelationsCount = 0;
  let totalPbfBytes = 0;
  const warnings: string[] = [];

  for (let sIdx = 0; sIdx < params.subregions.length; sIdx++) {
    const sub = params.subregions[sIdx];
    if (params.onlySubregionId && sub.id !== params.onlySubregionId) continue;
    if (completedSubregions.has(sub.id)) {
      console.log(`[IncrementalSQLite] Skipping already-completed subregion ${sub.id}`);
      continue;
    }
    const checkDedup = completedSubregions.size > 0;
    if (checkDedup) ensureDedupIndexes();
    const basePct = Math.round((sIdx / params.subregions.length) * 85);
    const subTmpDir = path.join(params.outputDir, `.tmp-${sub.id}`);
    fs.mkdirSync(subTmpDir, { recursive: true });
    const nodesDbPath = path.join(subTmpDir, 'nodes.sqlite');

    try {
      params.onProgress?.(
        'download-subregion',
        basePct + 1,
        `[${sIdx + 1}/${params.subregions.length}] Downloading ${sub.id}.osm.pbf...`
      );
      const cachedPbfPath = path.join(subTmpDir, `${sub.id}-latest.osm.pbf`);
      const dl = await downloadGeofabrikOsmPbf({
        pbfUrl: sub.url,
        regionId: sub.id,
        outputDir: subTmpDir,
        forceDownload: !fs.existsSync(cachedPbfPath),
        onProgress: (bytes, total) => {
          if (total > 0 && (bytes === total || bytes % (25 * 1024 * 1024) < 512 * 1024)) {
            params.onProgress?.(
              'download-subregion',
              basePct + 4,
              `[${sIdx + 1}/${params.subregions.length}] ${sub.id}: ${(bytes / 1024 / 1024).toFixed(0)}/${(total / 1024 / 1024).toFixed(0)} MB`
            );
          }
        },
      });
      totalPbfBytes += dl.sizeBytes;

      // Separate temporary node DB — NEVER inside the final de-nw.sqlite!
      const nodesDb = new DatabaseSync(nodesDbPath);
      nodesDb.exec(`
        PRAGMA journal_mode = OFF;
        PRAGMA synchronous = OFF;
        PRAGMA cache_size = -131072;
        PRAGMA mmap_size = 268435456;
        PRAGMA temp_store = FILE;
        PRAGMA page_size = 4096;
        CREATE TABLE osm_nodes (id INTEGER PRIMARY KEY, lat REAL NOT NULL, lon REAL NOT NULL);
        CREATE TABLE interp_nodes (
          id INTEGER PRIMARY KEY,
          hn TEXT NOT NULL,
          street TEXT,
          place TEXT,
          postcode TEXT,
          city TEXT,
          suburb TEXT
        );
      `);
      const insNode = nodesDb.prepare('INSERT OR REPLACE INTO osm_nodes (id, lat, lon) VALUES (?, ?, ?)');
      const getNode = nodesDb.prepare('SELECT lat, lon FROM osm_nodes WHERE id = ?');
      const insInterpNode = nodesDb.prepare(
        'INSERT OR REPLACE INTO interp_nodes (id, hn, street, place, postcode, city, suburb) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      const getInterpNode = nodesDb.prepare(
        'SELECT hn, street, place, postcode, city, suburb FROM interp_nodes WHERE id = ?'
      );

      const cityAnchors: PlaceAnchor[] = [];
      const suburbAnchors: PlaceAnchor[] = [];
      const assocByNodeId = new Map<number, { street?: string; city?: string; postcode?: string; suburb?: string }>();
      const assocByWayId = new Map<number, { street?: string; city?: string; postcode?: string; suburb?: string }>();

      const nearestCity = (lat: number, lon: number, maxDistM = 20_000): PlaceAnchor | null => {
        let best: PlaceAnchor | null = null;
        let bestD = maxDistM;
        for (const c of cityAnchors) {
          if (Math.abs(c.lat - lat) > 0.25 || Math.abs(c.lon - lon) > 0.35) continue;
          const d = haversineMeters(lat, lon, c.lat, c.lon);
          if (d < bestD) {
            bestD = d;
            best = c;
          }
        }
        return best;
      };
      const nearestSuburb = (lat: number, lon: number, maxDistM = 5_000): PlaceAnchor | null => {
        let best: PlaceAnchor | null = null;
        let bestD = maxDistM;
        for (const c of suburbAnchors) {
          if (Math.abs(c.lat - lat) > 0.08 || Math.abs(c.lon - lon) > 0.12) continue;
          const d = haversineMeters(lat, lon, c.lat, c.lon);
          if (d < bestD) {
            bestD = d;
            best = c;
          }
        }
        return best;
      };

      // Pass 1: Nodes & relations for this subregion
      params.onProgress?.('parse-subregion-p1', basePct + 6, `[${sIdx + 1}/${params.subregions.length}] ${sub.id} Pass 1: nodes & relations...`);
      nodesDb.exec('BEGIN TRANSACTION');
      db.exec('BEGIN TRANSACTION');
      parseOsmPbfFile(dl.filePath, {
        onNode: (node) => {
          nodesTotal++;
          insNode.run(node.id, node.lat, node.lon);
          const tags = node.tags;
          const placeTag = tags.place;
          if (placeTag && tags.name) {
            const ptLower = placeTag.toLowerCase();
            if (['city', 'town', 'village', 'hamlet', 'municipality', 'borough', 'suburb', 'quarter', 'neighbourhood'].includes(ptLower)) {
              const info = insPlace.run(
                node.id,
                'node',
                tags.name,
                ptLower,
                tags.admin_level || null,
                tags['addr:postcode'] || tags.postal_code || null,
                node.lat,
                node.lon
              );
              if (Number(info.changes) > 0) placesCount++;
              const anchor: PlaceAnchor = {
                name: tags.name,
                placeType: ptLower,
                postcode: tags['addr:postcode'] || tags.postal_code || undefined,
                lat: node.lat,
                lon: node.lon,
              };
              if (ptLower === 'city' || ptLower === 'town' || ptLower === 'village' || ptLower === 'municipality') {
                cityAnchors.push(anchor);
              } else {
                suburbAnchors.push(anchor);
              }
            }
          }
          if (tags['addr:housenumber']) {
            insInterpNode.run(
              node.id,
              tags['addr:housenumber'],
              tags['addr:street'] || null,
              tags['addr:place'] || null,
              tags['addr:postcode'] || null,
              tags['addr:city'] || null,
              tags['addr:suburb'] || null
            );
          }
        },
        onRelation: (rel) => {
          relationsTotal++;
          const t = rel.tags;
          if (t.boundary === 'administrative') adminBoundariesCount++;
          if (t.type === 'restriction' || t.type?.startsWith('restriction:')) {
            const restrictionType = t.restriction || t['restriction:motorcar'] || t['restriction:hgv'] || 'unknown';
            const fromWay = rel.members.find((m) => m.role === 'from' && m.type === 'way')?.ref ?? null;
            const toWay = rel.members.find((m) => m.role === 'to' && m.type === 'way')?.ref ?? null;
            const viaNode = rel.members.find((m) => m.role === 'via' && m.type === 'node')?.ref ?? null;
            const viaWay = rel.members.find((m) => m.role === 'via' && m.type === 'way')?.ref ?? null;
            const info = insRestriction.run(rel.id, restrictionType, fromWay, viaNode, viaWay, toWay, t.except || null, '{}');
            if (Number(info.changes) > 0) turnRestrictionsCount++;
          } else if (t.type === 'route' && t.route) {
            const info = insRouteRel.run(rel.id, t.route, t.ref || null, t.name || null, t.operator || null, t.network || null, rel.members.length);
            if (Number(info.changes) > 0) routeRelationsCount++;
          } else if (t.type === 'associatedStreet' || t.type === 'street') {
            associatedStreetRelationsCount++;
            const info = {
              street: t.name || t['addr:street'],
              city: t['addr:city'] || t['is_in:city'],
              postcode: t['addr:postcode'],
              suburb: t['addr:suburb'],
            };
            if (info.street || info.city || info.postcode) {
              for (const m of rel.members) {
                if (m.role === 'street') continue;
                if (m.type === 'node') assocByNodeId.set(m.ref, info);
                else if (m.type === 'way') assocByWayId.set(m.ref, info);
              }
            }
          }
        },
      });
      nodesDb.exec('COMMIT');
      db.exec('COMMIT');

      const getWayCentroid = (refs: number[]): { lat: number; lon: number; coords: Array<{ id: number; lat: number; lon: number }> } | null => {
        const coords: Array<{ id: number; lat: number; lon: number }> = [];
        let sumLat = 0;
        let sumLon = 0;
        for (const ref of refs) {
          const row = getNode.get(ref) as { lat: number; lon: number } | undefined;
          if (!row) continue;
          coords.push({ id: ref, lat: row.lat, lon: row.lon });
          sumLat += row.lat;
          sumLon += row.lon;
        }
        if (coords.length === 0) return null;
        return { lat: sumLat / coords.length, lon: sumLon / coords.length, coords };
      };

      const insertAddressFull = (entry: {
        osmId: number;
        osmType: 'node' | 'way' | 'relation';
        tags: Record<string, string>;
        lat: number;
        lon: number;
        forcedHn?: string;
        forcedStreet?: string;
        forcedKind?: string;
      }) => {
        const assoc = entry.osmType === 'node' ? assocByNodeId.get(entry.osmId) : entry.osmType === 'way' ? assocByWayId.get(entry.osmId) : undefined;
        const hn = (entry.forcedHn ?? entry.tags['addr:housenumber'] ?? '').trim();
        if (!hn) return;

        if (checkDedup && hasAddrStmt.get(entry.osmId, entry.osmType, hn)) return;
        addressesTotalInserted++;

        const street = (entry.forcedStreet ?? entry.tags['addr:street'] ?? assoc?.street ?? '').trim();
        const placeName = (entry.tags['addr:place'] ?? '').trim();
        const houseName = (entry.tags['addr:housename'] ?? '').trim();
        const unit = (entry.tags['addr:unit'] ?? '').trim();
        const country = (entry.tags['addr:country'] ?? '').trim();

        const cityHit = !entry.tags['addr:city'] && !assoc?.city ? nearestCity(entry.lat, entry.lon) : null;
        const suburbHit = !entry.tags['addr:suburb'] && !assoc?.suburb ? nearestSuburb(entry.lat, entry.lon) : null;

        const city = (entry.tags['addr:city'] || assoc?.city || cityHit?.name || '').trim();
        const suburb = (entry.tags['addr:suburb'] || assoc?.suburb || suburbHit?.name || '').trim();
        const postcode = (entry.tags['addr:postcode'] || assoc?.postcode || cityHit?.postcode || '').trim();

        let sourceKind = entry.forcedKind || 'direct';
        if (!entry.forcedKind) {
          if (assoc?.street && !entry.tags['addr:street']) {
            sourceKind = 'associated-street';
            addressesFromRelationsCount++;
          } else if (street) {
            sourceKind = 'street';
            addressesDirectCount++;
          } else if (placeName) {
            sourceKind = 'place';
            addressesPlaceCount++;
          } else {
            sourceKind = 'standalone';
            addressesStandaloneCount++;
          }
        }

        const baseLine = street
          ? `${street} ${hn}`
          : placeName
            ? `${placeName} ${hn}`
            : houseName
              ? `${houseName} ${hn}`
              : hn;
        const display = [baseLine, [postcode, city].filter(Boolean).join(' ')].filter(Boolean).join(', ');

        insAddr.run(
          entry.osmId,
          entry.osmType,
          sourceKind,
          street || null,
          placeName || null,
          hn,
          houseName || null,
          unit || null,
          postcode || null,
          city || null,
          suburb || null,
          country || null,
          Number(entry.lat.toFixed(6)),
          Number(entry.lon.toFixed(6)),
          display
        );
      };

      const insertPoiFull = (entry: {
        osmId: number;
        osmType: 'node' | 'way' | 'relation';
        tags: Record<string, string>;
        lat: number;
        lon: number;
      }) => {
        const mapped = classifyOsmPoi(entry.tags);
        if (!mapped) return;
        const name = (
          entry.tags.name ||
          entry.tags['name:de'] ||
          entry.tags['name:en'] ||
          entry.tags.brand ||
          entry.tags.operator ||
          ''
        ).trim();
        if (!name) return;

        if (checkDedup && hasPoiStmt.get(entry.osmId, entry.osmType)) return;
        poisTotalInserted++;

        const assoc = entry.osmType === 'node' ? assocByNodeId.get(entry.osmId) : entry.osmType === 'way' ? assocByWayId.get(entry.osmId) : undefined;
        const cityHit = !entry.tags['addr:city'] && !assoc?.city ? nearestCity(entry.lat, entry.lon) : null;
        const suburbHit = !entry.tags['addr:suburb'] && !assoc?.suburb ? nearestSuburb(entry.lat, entry.lon) : null;
        const city = (entry.tags['addr:city'] || assoc?.city || cityHit?.name || '').trim();
        const suburb = (entry.tags['addr:suburb'] || assoc?.suburb || suburbHit?.name || '').trim();
        const postcode = (entry.tags['addr:postcode'] || assoc?.postcode || cityHit?.postcode || '').trim();

        insPoi.run(
          entry.osmId,
          entry.osmType,
          name,
          mapped.category,
          mapped.subcategory,
          entry.tags['addr:street'] || assoc?.street || null,
          entry.tags['addr:housenumber'] || null,
          postcode || null,
          city || null,
          suburb || null,
          entry.tags.phone || entry.tags['contact:phone'] || null,
          entry.tags.website || entry.tags['contact:website'] || null,
          entry.tags.opening_hours || null,
          '{}',
          Number(entry.lat.toFixed(6)),
          Number(entry.lon.toFixed(6))
        );
        if (entry.osmType === 'node') poisFromNodesCount++;
        else if (entry.osmType === 'way') poisFromWaysCount++;
        else poisFromRelationsCount++;
      };

      // Pass 2: Extract addresses, POIs, routable road ways & segments
      params.onProgress?.('parse-subregion-p2', basePct + 11, `[${sIdx + 1}/${params.subregions.length}] ${sub.id} Pass 2: addresses, POIs, roads...`);
      const wayCentroidsForRels = new Map<number, { lat: number; lon: number }>();

      db.exec('BEGIN TRANSACTION');
      parseOsmPbfFile(dl.filePath, {
        onNode: (node) => {
          if (Object.keys(node.tags).length === 0) return;
          if (node.tags['addr:housenumber']) {
            insertAddressFull({ osmId: node.id, osmType: 'node', tags: node.tags, lat: node.lat, lon: node.lon });
          }
          insertPoiFull({ osmId: node.id, osmType: 'node', tags: node.tags, lat: node.lat, lon: node.lon });
        },
        onWay: (way) => {
          waysTotal++;
          const tags = way.tags;
          const hw = tags.highway || (tags.route === 'ferry' ? 'ferry' : '');
          const isRoutableRoad = Boolean(hw) && ROUTABLE_HIGHWAYS.has(hw);
          const isAddr = Boolean(tags['addr:housenumber']);
          const isInterpolation = Boolean(tags['addr:interpolation']);
          const hasPoi = Boolean(classifyOsmPoi(tags));
          if (!isRoutableRoad && !isAddr && !isInterpolation && !hasPoi) return;

          const resolved = getWayCentroid(way.refs);
          if (!resolved) return;
          const { lat, lon, coords } = resolved;

          if (hasPoi) {
            wayCentroidsForRels.set(way.id, { lat, lon });
            insertPoiFull({ osmId: way.id, osmType: 'way', tags, lat, lon });
          }
          if (isAddr) {
            insertAddressFull({ osmId: way.id, osmType: 'way', tags, lat, lon });
          }
          if (isInterpolation && coords.length >= 2) {
            const mode = tags['addr:interpolation'];
            const firstInfo = getInterpNode.get(coords[0].id) as
              | { hn: string; street: string | null; place: string | null; postcode: string | null; city: string | null; suburb: string | null }
              | undefined;
            const lastInfo = getInterpNode.get(coords[coords.length - 1].id) as
              | { hn: string; street: string | null; place: string | null; postcode: string | null; city: string | null; suburb: string | null }
              | undefined;
            if (firstInfo && lastInfo) {
              const expanded = expandInterpolationRange(firstInfo.hn, lastInfo.hn, mode);
              if (expanded.length >= 3) {
                const cumDist: number[] = [0];
                for (let k = 1; k < coords.length; k++) {
                  cumDist.push(cumDist[k - 1] + haversineMeters(coords[k - 1].lat, coords[k - 1].lon, coords[k].lat, coords[k].lon));
                }
                const totalLen = cumDist[cumDist.length - 1];
                const streetName = tags['addr:street'] || firstInfo.street || lastInfo.street;
                for (let idx = 1; idx < expanded.length - 1; idx++) {
                  const targetDist = totalLen * (idx / (expanded.length - 1));
                  let segIdx = 0;
                  while (segIdx < cumDist.length - 2 && cumDist[segIdx + 1] < targetDist) segIdx++;
                  const segLen = Math.max(0.001, cumDist[segIdx + 1] - cumDist[segIdx]);
                  const t = Math.max(0, Math.min(1, (targetDist - cumDist[segIdx]) / segLen));
                  insertAddressFull({
                    osmId: way.id,
                    osmType: 'way',
                    tags: {
                      ...tags,
                      ...(firstInfo.postcode && !tags['addr:postcode'] ? { 'addr:postcode': firstInfo.postcode } : {}),
                      ...(firstInfo.city && !tags['addr:city'] ? { 'addr:city': firstInfo.city } : {}),
                      ...(firstInfo.suburb && !tags['addr:suburb'] ? { 'addr:suburb': firstInfo.suburb } : {}),
                    },
                    lat: coords[segIdx].lat + (coords[segIdx + 1].lat - coords[segIdx].lat) * t,
                    lon: coords[segIdx].lon + (coords[segIdx + 1].lon - coords[segIdx].lon) * t,
                    forcedHn: expanded[idx],
                    forcedStreet: streetName || undefined,
                    forcedKind: 'interpolation',
                  });
                  addressesInterpolatedCount++;
                }
              }
            }
          }

          if (isRoutableRoad && coords.length >= 2) {
            const exists = hasWayStmt.get(way.id);
            if (!exists) {
              let totalLen = 0;
              for (let k = 0; k < coords.length - 1; k++) {
                const a = coords[k];
                const b = coords[k + 1];
                const d = Math.round(haversineMeters(a.lat, a.lon, b.lat, b.lon) * 10) / 10;
                totalLen += d;
                insSeg.run(
                  way.id,
                  k,
                  a.id,
                  b.id,
                  Number(a.lat.toFixed(6)),
                  Number(a.lon.toFixed(6)),
                  Number(b.lat.toFixed(6)),
                  Number(b.lon.toFixed(6)),
                  d
                );
                roadSegmentsCount++;
              }
              insWay.run(
                way.id,
                hw,
                tags.name || null,
                tags.ref || null,
                tags.oneway || null,
                tags.maxspeed || null,
                tags['maxspeed:forward'] || null,
                tags['maxspeed:backward'] || null,
                tags.lanes || null,
                tags.surface || null,
                tags.access || null,
                tags.motor_vehicle || null,
                tags.bicycle || null,
                tags.foot || null,
                tags.bridge || null,
                tags.tunnel || null,
                tags.toll || null,
                tags.junction || null,
                tags['turn:lanes'] || null,
                tags.destination || null,
                coords.length,
                Math.round(totalLen * 10) / 10
              );
              roadWaysCount++;
              if (tags.maxspeed || tags['maxspeed:forward'] || tags['maxspeed:backward']) roadWaysWithMaxspeedCount++;
              if (tags.oneway) roadWaysWithOnewayCount++;
              if (tags.lanes) roadWaysWithLanesCount++;
              if (tags.surface) roadWaysWithSurfaceCount++;
            }
          }
        },
        onRelation: (rel) => {
          if (!classifyOsmPoi(rel.tags)) return;
          let sumLat = 0;
          let sumLon = 0;
          let count = 0;
          for (const m of rel.members) {
            if (m.type === 'node') {
              const r = getNode.get(m.ref) as { lat: number; lon: number } | undefined;
              if (r) {
                sumLat += r.lat;
                sumLon += r.lon;
                count++;
              }
            } else if (m.type === 'way') {
              const c = wayCentroidsForRels.get(m.ref);
              if (c) {
                sumLat += c.lat;
                sumLon += c.lon;
                count++;
              }
            }
          }
          if (count > 0) {
            insertPoiFull({ osmId: rel.id, osmType: 'relation', tags: rel.tags, lat: sumLat / count, lon: sumLon / count });
          }
        },
      });
      db.exec('COMMIT');
      nodesDb.close();
    } finally {
      // ALWAYS remove temp PBF + temp node DB immediately after this subregion finishes
      fs.rmSync(subTmpDir, { recursive: true, force: true });
    }

    completedSubregions.add(sub.id);
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
      'completedSubregions',
      Array.from(completedSubregions).join(',')
    );
    const dbBytesNow = fs.statSync(tmpSqlitePath).size;
    console.log(
      `[IncrementalSQLite] ${params.regionId} finished subregion ${sIdx + 1}/${params.subregions.length} (${sub.id}): DB=${(dbBytesNow / 1024 / 1024).toFixed(1)} MB, way=${roadWaysCount}, seg=${roadSegmentsCount}, addr=${addressesTotalInserted}, poi=${poisTotalInserted}`
    );
  }

  if (params.skipFinalize) {
    const dbBytesNow = fs.statSync(tmpSqlitePath).size;
    db.close();
    return {
      sourcePbfUrl: params.subregions.map((s) => s.url).join(','),
      resolvedPbfUrl: params.subregions.map((s) => s.url).join(','),
      pbfFilePath: '(in-progress-incremental)',
      pbfFileSizeBytes: totalPbfBytes,
      pbfLastModified: null,
      pbfSha256: 'in-progress',
      sqliteDbPath: tmpSqlitePath,
      sqliteFileSizeBytes: dbBytesNow,
      sqliteSha256: 'in-progress',
      nodesTotal,
      waysTotal,
      relationsTotal,
      placesCount,
      adminBoundariesCount,
      addressesDirectCount,
      addressesPlaceCount,
      addressesStandaloneCount,
      addressesInterpolatedCount,
      addressesFromRelationsCount,
      addressesTotalCount: addressesTotalInserted,
      addressesWithCityCount: 0,
      addressesWithPostcodeCount: 0,
      addressesWithSuburbCount: 0,
      poisCount: poisTotalInserted,
      poisFromNodesCount,
      poisFromWaysCount,
      poisFromRelationsCount,
      roadWaysCount,
      roadSegmentsCount,
      roadWaysWithMaxspeedCount,
      roadWaysWithOnewayCount,
      roadWaysWithLanesCount,
      roadWaysWithSurfaceCount,
      turnRestrictionsCount,
      routeRelationsCount,
      associatedStreetRelationsCount,
      fts5Enabled,
      boundaryPointsChecked: 0,
      boundaryPointsInside: 0,
      durationMs: Date.now() - startMs,
      extractedAt: new Date().toISOString(),
      packageClass: 'partial-preview',
      warnings: [`Partial progress: ${Array.from(completedSubregions).join(', ')}`],
    };
  }

  // Build compact external-content FTS5 & routing indexes (NO VACUUM needed!)
  params.onProgress?.('index-db', 88, 'Building compact FTS5 & spatial routing indexes...');
  db.exec(`
    DROP INDEX IF EXISTS idx_addr_dedup;
    DROP INDEX IF EXISTS idx_poi_dedup;
    CREATE INDEX IF NOT EXISTS idx_road_segments_latlon ON road_segments(from_lat, from_lon);
    CREATE INDEX IF NOT EXISTS idx_road_segments_way ON road_segments(osm_way_id);
  `);
  if (fts5Enabled) {
    db.exec(`
      INSERT INTO addresses_fts(addresses_fts) VALUES('rebuild');
      INSERT INTO pois_fts(pois_fts) VALUES('rebuild');
      INSERT INTO places_fts(places_fts) VALUES('rebuild');
    `);
  }

  const addrCounts = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN city IS NOT NULL AND city != '' THEN 1 ELSE 0 END) AS with_city,
        SUM(CASE WHEN postcode IS NOT NULL AND postcode != '' THEN 1 ELSE 0 END) AS with_postcode,
        SUM(CASE WHEN suburb IS NOT NULL AND suburb != '' THEN 1 ELSE 0 END) AS with_suburb,
        SUM(CASE WHEN source_kind = 'direct' THEN 1 ELSE 0 END) AS direct_cnt,
        SUM(CASE WHEN source_kind = 'place' THEN 1 ELSE 0 END) AS place_cnt,
        SUM(CASE WHEN source_kind = 'standalone' THEN 1 ELSE 0 END) AS standalone_cnt,
        SUM(CASE WHEN source_kind = 'interpolation' THEN 1 ELSE 0 END) AS interp_cnt,
        SUM(CASE WHEN source_kind = 'relation' THEN 1 ELSE 0 END) AS rel_cnt
      FROM addresses`
    )
    .get() as {
      total: number;
      with_city: number;
      with_postcode: number;
      with_suburb: number;
      direct_cnt: number;
      place_cnt: number;
      standalone_cnt: number;
      interp_cnt: number;
      rel_cnt: number;
    };
  const poiCounts = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN osm_type = 'node' THEN 1 ELSE 0 END) AS node_cnt,
        SUM(CASE WHEN osm_type = 'way' THEN 1 ELSE 0 END) AS way_cnt,
        SUM(CASE WHEN osm_type = 'relation' THEN 1 ELSE 0 END) AS rel_cnt
      FROM pois`
    )
    .get() as { total: number; node_cnt: number; way_cnt: number; rel_cnt: number };
  const placeTotalRow = db.prepare('SELECT COUNT(*) AS total FROM places').get() as { total: number };
  const roadWayCounts = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN maxspeed IS NOT NULL OR maxspeed_forward IS NOT NULL OR maxspeed_backward IS NOT NULL THEN 1 ELSE 0 END) AS with_maxspeed,
        SUM(CASE WHEN oneway IS NOT NULL AND oneway != '' THEN 1 ELSE 0 END) AS with_oneway,
        SUM(CASE WHEN lanes IS NOT NULL AND lanes != '' THEN 1 ELSE 0 END) AS with_lanes,
        SUM(CASE WHEN surface IS NOT NULL AND surface != '' THEN 1 ELSE 0 END) AS with_surface
      FROM road_ways`
    )
    .get() as {
      total: number;
      with_maxspeed: number;
      with_oneway: number;
      with_lanes: number;
      with_surface: number;
    };
  const segTotalRow = db.prepare('SELECT COUNT(*) AS total FROM road_segments').get() as { total: number };
  const restTotalRow = db.prepare('SELECT COUNT(*) AS total FROM turn_restrictions').get() as { total: number };
  const routeRelTotalRow = db.prepare('SELECT COUNT(*) AS total FROM route_relations').get() as { total: number };

  let boundaryPointsChecked = 0;
  let boundaryPointsInside = 0;
  if (params.polygon) {
    const sampleRows = db.prepare('SELECT lat, lon FROM addresses LIMIT 500').all() as Array<{ lat: number; lon: number }>;
    for (const row of sampleRows) {
      boundaryPointsChecked++;
      if (isPointInRegionPolygon(row.lon, row.lat, params.polygon)) boundaryPointsInside++;
    }
  }

  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('regionId', params.regionId);
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('schemaMode', 'compact-external-fts-v2');
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('sourceSubregions', params.subregions.map((s) => s.id).join(','));
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('extractedAt', new Date().toISOString());
  db.close();

  fs.renameSync(tmpSqlitePath, sqliteDbPath);
  const sqliteStat = fs.statSync(sqliteDbPath);
  const sqliteSha256 = await computeFileSha256(sqliteDbPath);

  const finalRoadWaysCount = Number(roadWayCounts.total || roadWaysCount || 0);
  const finalPoisCount = Number(poiCounts.total || 0);
  const finalAddrCount = Number(addrCounts.total || 0);

  return {
    sourcePbfUrl: params.subregions.map((s) => s.url).join(','),
    resolvedPbfUrl: params.subregions.map((s) => s.url).join(','),
    pbfFilePath: '(incremental-subregions-deleted-after-ingest)',
    pbfFileSizeBytes: totalPbfBytes,
    pbfLastModified: null,
    pbfSha256: 'incremental-multi-subregion',
    sqliteDbPath,
    sqliteFileSizeBytes: sqliteStat.size,
    sqliteSha256,
    nodesTotal,
    waysTotal,
    relationsTotal,
    placesCount: Number(placeTotalRow.total || placesCount || 0),
    adminBoundariesCount,
    addressesDirectCount: Number(addrCounts.direct_cnt || addressesDirectCount || 0),
    addressesPlaceCount: Number(addrCounts.place_cnt || addressesPlaceCount || 0),
    addressesStandaloneCount: Number(addrCounts.standalone_cnt || addressesStandaloneCount || 0),
    addressesInterpolatedCount: Number(addrCounts.interp_cnt || addressesInterpolatedCount || 0),
    addressesFromRelationsCount: Number(addrCounts.rel_cnt || addressesFromRelationsCount || 0),
    addressesTotalCount: finalAddrCount,
    addressesWithCityCount: Number(addrCounts.with_city || 0),
    addressesWithPostcodeCount: Number(addrCounts.with_postcode || 0),
    addressesWithSuburbCount: Number(addrCounts.with_suburb || 0),
    poisCount: finalPoisCount,
    poisFromNodesCount: Number(poiCounts.node_cnt || poisFromNodesCount || 0),
    poisFromWaysCount: Number(poiCounts.way_cnt || poisFromWaysCount || 0),
    poisFromRelationsCount: Number(poiCounts.rel_cnt || poisFromRelationsCount || 0),
    roadWaysCount: finalRoadWaysCount,
    roadSegmentsCount: Number(segTotalRow.total || roadSegmentsCount || 0),
    roadWaysWithMaxspeedCount: Number(roadWayCounts.with_maxspeed || roadWaysWithMaxspeedCount || 0),
    roadWaysWithOnewayCount: Number(roadWayCounts.with_oneway || roadWaysWithOnewayCount || 0),
    roadWaysWithLanesCount: Number(roadWayCounts.with_lanes || roadWaysWithLanesCount || 0),
    roadWaysWithSurfaceCount: Number(roadWayCounts.with_surface || roadWaysWithSurfaceCount || 0),
    turnRestrictionsCount: Number(restTotalRow.total || turnRestrictionsCount || 0),
    routeRelationsCount: Number(routeRelTotalRow.total || routeRelationsCount || 0),
    associatedStreetRelationsCount,
    fts5Enabled,
    boundaryPointsChecked,
    boundaryPointsInside,
    durationMs: Date.now() - startMs,
    extractedAt: new Date().toISOString(),
    packageClass:
      finalAddrCount > 0 && finalRoadWaysCount > 0 && finalPoisCount > 0
        ? 'full-regional-package'
        : 'partial-preview',
    warnings,
  };
}
