import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { computeFileSha256, downloadGeofabrikOsmPbf, parseOsmPbfFile } from './osmPbfParser';
import { isPointInRegionPolygon } from './polyBoundary';
import { OsmExtractionStats, RegionPolygonBoundary } from './types';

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

function expandInterpolationRange(
  startHn: string,
  endHn: string,
  mode: string
): string[] {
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
    for (let n = a.num; n <= b.num && out.length < 200; n += step) {
      out.push(String(n));
    }
  } else {
    for (let n = a.num; n >= b.num && out.length < 200; n += step) {
      out.push(String(n));
    }
  }
  return out;
}

function createSchema(db: DatabaseSync): boolean {
  db.exec(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -64000;

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS osm_nodes (
      id INTEGER PRIMARY KEY,
      lat REAL NOT NULL,
      lon REAL NOT NULL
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
      tags_json TEXT NOT NULL,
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
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      tags_json TEXT NOT NULL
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

  let fts5Enabled = false;
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
        entity_type,
        entity_id UNINDEXED,
        display,
        city,
        postcode,
        category,
        lat UNINDEXED,
        lon UNINDEXED
      );
    `);
    fts5Enabled = true;
  } catch {
    fts5Enabled = false;
  }
  return fts5Enabled;
}

interface PlaceAnchor {
  name: string;
  placeType: string;
  postcode?: string;
  lat: number;
  lon: number;
}

/**
 * Downloads (with disk caching) and extracts a REAL regional Geofabrik `.osm.pbf` into an
 * independent offline SQLite database containing:
 * - ALL address forms (`addr:street`, `addr:place`, standalone `addr:housenumber`, `addr:interpolation` ways, `associatedStreet` relations)
 * - City/suburb/postcode linkage
 * - ALL commercial & service POIs (nodes, way centroids, relation centers)
 * - ALL OSM roads with real `osm_way_id`, `from_osm_node_id`, `to_osm_node_id`, `maxspeed`, `oneway`, `lanes`, `surface`, `turn:lanes`
 * - ALL `type=restriction` turn-restriction relations & `type=route` relations
 * - FTS5 offline search index
 */
export async function extractRegionalOsmPbfToSqlite(params: {
  regionId: string;
  pbfUrl: string;
  outputDir: string;
  polygon: RegionPolygonBoundary | null;
  pbfCacheRegionId?: string;
  pbfCacheDir?: string;
  clipToPolygon?: boolean;
  forceDownload?: boolean;
  onProgress?: (stage: string, progress: number, message: string) => void;
}): Promise<OsmExtractionStats> {
  const startMs = Date.now();
  fs.mkdirSync(params.outputDir, { recursive: true });
  const cacheRegionId = params.pbfCacheRegionId || params.regionId;
  const cacheDir = params.pbfCacheDir || params.outputDir;
  const clipToPolygon = Boolean(params.clipToPolygon && params.polygon);
  const clipPoly = clipToPolygon ? params.polygon! : null;
  const isInsideClip = (lat: number, lon: number): boolean =>
    !clipPoly || isPointInRegionPolygon(lon, lat, clipPoly);

  params.onProgress?.(
    'download-pbf',
    5,
    cacheRegionId !== params.regionId
      ? `Downloading/reusing parent Geofabrik .osm.pbf (${cacheRegionId}) for ${params.regionId}...`
      : `Downloading Geofabrik .osm.pbf for ${params.regionId}...`
  );
  const dl = await downloadGeofabrikOsmPbf({
    pbfUrl: params.pbfUrl,
    regionId: cacheRegionId,
    outputDir: cacheDir,
    forceDownload: params.forceDownload,
    onProgress: (bytes, total) => {
      const pct = total > 0 ? Math.min(35, 5 + Math.round((bytes / total) * 30)) : 20;
      params.onProgress?.(
        'download-pbf',
        pct,
        `Downloaded ${(bytes / 1024 / 1024).toFixed(1)} / ${(total / 1024 / 1024).toFixed(1)} MB`
      );
    },
  });

  const sqliteDbPath = path.join(params.outputDir, `${params.regionId}.sqlite`);
  const tmpSqlitePath = `${sqliteDbPath}.tmp`;
  for (const p of [tmpSqlitePath, `${tmpSqlitePath}-wal`, `${tmpSqlitePath}-shm`]) {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }

  const db = new DatabaseSync(tmpSqlitePath);
  db.exec(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    PRAGMA cache_size = -131072;
    PRAGMA temp_store = FILE;
    PRAGMA page_size = 4096;
  `);
  const fts5Enabled = createSchema(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS interp_nodes (
      id INTEGER PRIMARY KEY,
      hn TEXT NOT NULL,
      street TEXT,
      place TEXT,
      postcode TEXT,
      city TEXT,
      suburb TEXT
    );
  `);

  const insNode = db.prepare('INSERT OR REPLACE INTO osm_nodes (id, lat, lon) VALUES (?, ?, ?)');
  const getNode = db.prepare('SELECT lat, lon FROM osm_nodes WHERE id = ?');
  const insInterpNode = db.prepare(
    'INSERT OR REPLACE INTO interp_nodes (id, hn, street, place, postcode, city, suburb) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const getInterpNode = db.prepare(
    'SELECT hn, street, place, postcode, city, suburb FROM interp_nodes WHERE id = ?'
  );
  const insPlace = db.prepare(
    'INSERT OR REPLACE INTO places (osm_id, osm_type, name, place_type, admin_level, postcode, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insAddr = db.prepare(
    'INSERT INTO addresses (osm_id, osm_type, source_kind, street, place_name, housenumber, housename, unit, postcode, city, suburb, country, lat, lon, display) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insPoi = db.prepare(
    'INSERT INTO pois (osm_id, osm_type, name, category, subcategory, street, housenumber, postcode, city, suburb, phone, website, opening_hours, tags_json, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insWay = db.prepare(
    'INSERT OR REPLACE INTO road_ways (osm_way_id, highway, name, ref, oneway, maxspeed, maxspeed_forward, maxspeed_backward, lanes, surface, access, motor_vehicle, bicycle, foot, bridge, tunnel, toll, junction, turn_lanes, destination, node_count, length_m) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insSeg = db.prepare(
    'INSERT INTO road_segments (osm_way_id, seq, from_osm_node_id, to_osm_node_id, from_lat, from_lon, to_lat, to_lon, dist_m) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insRestriction = db.prepare(
    'INSERT OR REPLACE INTO turn_restrictions (osm_relation_id, restriction_type, from_way_id, via_node_id, via_way_id, to_way_id, except_modes, tags_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insRouteRel = db.prepare(
    'INSERT OR REPLACE INTO route_relations (osm_relation_id, route_type, ref, name, operator, network, member_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insFts = fts5Enabled
    ? db.prepare(
        'INSERT INTO search_fts (entity_type, entity_id, display, city, postcode, category, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
    : null;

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

  const cityAnchors: PlaceAnchor[] = [];
  const suburbAnchors: PlaceAnchor[] = [];

  // Map element -> street/city metadata from `type=associatedStreet` / `type=street` relations
  const assocByNodeId = new Map<number, { street?: string; city?: string; postcode?: string; suburb?: string }>();
  const assocByWayId = new Map<number, { street?: string; city?: string; postcode?: string; suburb?: string }>();

  // Helper to resolve nearest city/suburb/postcode when tags omit them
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

  // Track node housenumbers in SQLite (`interp_nodes`) to keep RAM flat on larger regions
  params.onProgress?.('parse-relations', 38, 'Pass 1: Indexing OSM nodes, places, and relations...');
  let lastP1Pct = -1;
  db.exec('BEGIN TRANSACTION');
  parseOsmPbfFile(dl.filePath, {
    onBlobProgress: (bytesRead, totalBytes) => {
      const pct = 38 + Math.round((bytesRead / Math.max(1, totalBytes)) * 20);
      if (pct >= lastP1Pct + 2 || bytesRead >= totalBytes) {
        lastP1Pct = pct;
        params.onProgress?.(
          'parse-relations',
          pct,
          `Pass 1: ${(bytesRead / 1024 / 1024).toFixed(0)}/${(totalBytes / 1024 / 1024).toFixed(0)} MB (nodes=${nodesTotal})`
        );
      }
    },
    onNode: (node) => {
      nodesTotal++;
      if (!isInsideClip(node.lat, node.lon)) return;
      insNode.run(node.id, node.lat, node.lon);
      const tags = node.tags;
      const placeTag = tags.place;
      if (placeTag && tags.name) {
        const ptLower = placeTag.toLowerCase();
        if (['city', 'town', 'village', 'hamlet', 'municipality', 'borough', 'suburb', 'quarter', 'neighbourhood'].includes(ptLower)) {
          insPlace.run(node.id, 'node', tags.name, ptLower, tags.admin_level || null, tags['addr:postcode'] || tags.postal_code || null, node.lat, node.lon);
          placesCount++;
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
      if (t.boundary === 'administrative') {
        adminBoundariesCount++;
      }
      if (t.type === 'restriction' || t.type?.startsWith('restriction:')) {
        const restrictionType = t.restriction || t['restriction:motorcar'] || t['restriction:hgv'] || 'unknown';
        const fromWay = rel.members.find((m) => m.role === 'from' && m.type === 'way')?.ref ?? null;
        const toWay = rel.members.find((m) => m.role === 'to' && m.type === 'way')?.ref ?? null;
        const viaNode = rel.members.find((m) => m.role === 'via' && m.type === 'node')?.ref ?? null;
        const viaWay = rel.members.find((m) => m.role === 'via' && m.type === 'way')?.ref ?? null;
        insRestriction.run(
          rel.id,
          restrictionType,
          fromWay,
          viaNode,
          viaWay,
          toWay,
          t.except || null,
          JSON.stringify(t)
        );
        turnRestrictionsCount++;
      } else if (t.type === 'route' && t.route) {
        insRouteRel.run(
          rel.id,
          t.route,
          t.ref || null,
          t.name || null,
          t.operator || null,
          t.network || null,
          rel.members.length
        );
        routeRelationsCount++;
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
  db.exec('COMMIT');

  // Helper to resolve coordinate of a way by averaging valid node coordinates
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

    const info = insAddr.run(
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
      entry.lat,
      entry.lon,
      display
    );
    if (insFts) {
      insFts.run('address', Number(info.lastInsertRowid), display, city, postcode, 'address', entry.lat, entry.lon);
    }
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

    const assoc = entry.osmType === 'node' ? assocByNodeId.get(entry.osmId) : entry.osmType === 'way' ? assocByWayId.get(entry.osmId) : undefined;
    const cityHit = !entry.tags['addr:city'] && !assoc?.city ? nearestCity(entry.lat, entry.lon) : null;
    const suburbHit = !entry.tags['addr:suburb'] && !assoc?.suburb ? nearestSuburb(entry.lat, entry.lon) : null;
    const city = (entry.tags['addr:city'] || assoc?.city || cityHit?.name || '').trim();
    const suburb = (entry.tags['addr:suburb'] || assoc?.suburb || suburbHit?.name || '').trim();
    const postcode = (entry.tags['addr:postcode'] || assoc?.postcode || cityHit?.postcode || '').trim();

    const info = insPoi.run(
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
      JSON.stringify(entry.tags),
      entry.lat,
      entry.lon
    );
    if (entry.osmType === 'node') poisFromNodesCount++;
    else if (entry.osmType === 'way') poisFromWaysCount++;
    else poisFromRelationsCount++;

    if (insFts) {
      const ftsDisplay = [name, mapped.subcategory, entry.tags['addr:street'] || '', entry.tags['addr:housenumber'] || '']
        .filter(Boolean)
        .join(' ');
      insFts.run('poi', Number(info.lastInsertRowid), ftsDisplay, city, postcode, mapped.category, entry.lat, entry.lon);
    }
  };

  // PASS 2: Extract ALL addresses (nodes + ways + interpolations + associatedStreet), ALL POIs, ALL OSM roads & segments
  params.onProgress?.('extract-entities', 60, 'Pass 2: Extracting addresses, interpolations, POIs, and OSM road graph...');
  const wayCentroidsForRels = new Map<number, { lat: number; lon: number }>();
  let lastP2Pct = -1;

  db.exec('BEGIN TRANSACTION');
  parseOsmPbfFile(dl.filePath, {
    onBlobProgress: (bytesRead, totalBytes) => {
      const pct = 60 + Math.round((bytesRead / Math.max(1, totalBytes)) * 27);
      if (pct >= lastP2Pct + 2 || bytesRead >= totalBytes) {
        lastP2Pct = pct;
        params.onProgress?.(
          'extract-entities',
          pct,
          `Pass 2: ${(bytesRead / 1024 / 1024).toFixed(0)}/${(totalBytes / 1024 / 1024).toFixed(0)} MB (ways=${roadWaysCount}, segs=${roadSegmentsCount})`
        );
      }
    },
    onNode: (node) => {
      if (Object.keys(node.tags).length === 0) return;
      if (!isInsideClip(node.lat, node.lon)) return;
      if (node.tags['addr:housenumber']) {
        insertAddressFull({
          osmId: node.id,
          osmType: 'node',
          tags: node.tags,
          lat: node.lat,
          lon: node.lon,
        });
      }
      insertPoiFull({
        osmId: node.id,
        osmType: 'node',
        tags: node.tags,
        lat: node.lat,
        lon: node.lon,
      });
    },
    onWay: (way) => {
      waysTotal++;
      const tags = way.tags;
      const isRoad = Boolean(tags.highway) || tags.route === 'ferry';
      const isAddr = Boolean(tags['addr:housenumber']);
      const isInterpolation = Boolean(tags['addr:interpolation']);
      const hasPoi = Boolean(classifyOsmPoi(tags));
      if (!isRoad && !isAddr && !isInterpolation && !hasPoi) return;

      const resolved = getWayCentroid(way.refs);
      if (!resolved) return;
      const { lat, lon, coords } = resolved;
      if (!isInsideClip(lat, lon)) return;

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
            // Interpolate intermediate points linearly along polyline length
            const cumDist: number[] = [0];
            for (let k = 1; k < coords.length; k++) {
              cumDist.push(cumDist[k - 1] + haversineMeters(coords[k - 1].lat, coords[k - 1].lon, coords[k].lat, coords[k].lon));
            }
            const totalLen = cumDist[cumDist.length - 1];
            const streetName = tags['addr:street'] || firstInfo.street || lastInfo.street;
            for (let idx = 1; idx < expanded.length - 1; idx++) {
              const frac = idx / (expanded.length - 1);
              const targetDist = totalLen * frac;
              let segIdx = 0;
              while (segIdx < cumDist.length - 2 && cumDist[segIdx + 1] < targetDist) segIdx++;
              const segLen = Math.max(0.001, cumDist[segIdx + 1] - cumDist[segIdx]);
              const t = Math.max(0, Math.min(1, (targetDist - cumDist[segIdx]) / segLen));
              const iLat = coords[segIdx].lat + (coords[segIdx + 1].lat - coords[segIdx].lat) * t;
              const iLon = coords[segIdx].lon + (coords[segIdx + 1].lon - coords[segIdx].lon) * t;
              insertAddressFull({
                osmId: way.id,
                osmType: 'way',
                tags: {
                  ...tags,
                  ...(firstInfo.postcode && !tags['addr:postcode'] ? { 'addr:postcode': firstInfo.postcode } : {}),
                  ...(firstInfo.city && !tags['addr:city'] ? { 'addr:city': firstInfo.city } : {}),
                  ...(firstInfo.suburb && !tags['addr:suburb'] ? { 'addr:suburb': firstInfo.suburb } : {}),
                },
                lat: iLat,
                lon: iLon,
                forcedHn: expanded[idx],
                forcedStreet: streetName || undefined,
                forcedKind: 'interpolation',
              });
              addressesInterpolatedCount++;
            }
          }
        }
      }

      if (isRoad && coords.length >= 2) {
        let totalLen = 0;
        for (let k = 0; k < coords.length - 1; k++) {
          const a = coords[k];
          const b = coords[k + 1];
          const d = Math.round(haversineMeters(a.lat, a.lon, b.lat, b.lon) * 10) / 10;
          totalLen += d;
          insSeg.run(way.id, k, a.id, b.id, a.lat, a.lon, b.lat, b.lon, d);
          roadSegmentsCount++;
        }
        insWay.run(
          way.id,
          tags.highway || 'ferry',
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
        const relLat = sumLat / count;
        const relLon = sumLon / count;
        if (!isInsideClip(relLat, relLon)) return;
        insertPoiFull({
          osmId: rel.id,
          osmType: 'relation',
          tags: rel.tags,
          lat: relLat,
          lon: relLon,
        });
      }
    },
  });
  db.exec('COMMIT');

  // Create search & routing indexes and drop bulky temporary raw node table after resolving geometries
  params.onProgress?.('index-db', 88, 'Creating offline SQLite indexes and verifying data...');
  db.exec(`
    DROP TABLE IF EXISTS osm_nodes;
    DROP TABLE IF EXISTS interp_nodes;
    CREATE INDEX IF NOT EXISTS idx_addresses_street ON addresses(street);
    CREATE INDEX IF NOT EXISTS idx_addresses_city ON addresses(city);
    CREATE INDEX IF NOT EXISTS idx_addresses_postcode ON addresses(postcode);
    CREATE INDEX IF NOT EXISTS idx_pois_category ON pois(category);
    CREATE INDEX IF NOT EXISTS idx_pois_city ON pois(city);
    CREATE INDEX IF NOT EXISTS idx_road_segments_way ON road_segments(osm_way_id);
    CREATE INDEX IF NOT EXISTS idx_road_segments_from ON road_segments(from_osm_node_id);
    CREATE INDEX IF NOT EXISTS idx_road_segments_to ON road_segments(to_osm_node_id);
    CREATE INDEX IF NOT EXISTS idx_road_segments_latlon ON road_segments(from_lat, from_lon);
    VACUUM;
  `);

  const addrCounts = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN city IS NOT NULL AND city != '' THEN 1 ELSE 0 END) AS with_city,
        SUM(CASE WHEN postcode IS NOT NULL AND postcode != '' THEN 1 ELSE 0 END) AS with_postcode,
        SUM(CASE WHEN suburb IS NOT NULL AND suburb != '' THEN 1 ELSE 0 END) AS with_suburb
      FROM addresses`
    )
    .get() as { total: number; with_city: number; with_postcode: number; with_suburb: number };

  const poiTotalRow = db.prepare('SELECT COUNT(*) AS total FROM pois').get() as { total: number };

  // Verify real polygon boundary alignment against extracted places/addresses
  let boundaryPointsChecked = 0;
  let boundaryPointsInside = 0;
  if (params.polygon) {
    const sampleRows = db
      .prepare('SELECT lat, lon FROM addresses LIMIT 500')
      .all() as Array<{ lat: number; lon: number }>;
    for (const row of sampleRows) {
      boundaryPointsChecked++;
      if (isPointInRegionPolygon(row.lon, row.lat, params.polygon)) {
        boundaryPointsInside++;
      }
    }
  }

  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('regionId', params.regionId);
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('sourcePbfUrl', dl.resolvedUrl);
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('pbfSha256', dl.sha256);
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('extractedAt', new Date().toISOString());
  db.close();

  fs.renameSync(tmpSqlitePath, sqliteDbPath);

  const sqliteStat = fs.statSync(sqliteDbPath);
  const sqliteSha256 = await computeFileSha256(sqliteDbPath);
  const warnings: string[] = [];
  if (!fts5Enabled) {
    warnings.push('SQLite FTS5 was unavailable; search falls back to indexed LIKE queries.');
  }
  if (params.polygon && boundaryPointsChecked > 0 && boundaryPointsInside / boundaryPointsChecked < 0.9) {
    warnings.push(
      `Only ${boundaryPointsInside}/${boundaryPointsChecked} sampled addresses fell strictly inside the .poly border (expected >= 90% for tight regional extract).`
    );
  }

  return {
    sourcePbfUrl: params.pbfUrl,
    resolvedPbfUrl: dl.resolvedUrl,
    pbfFilePath: dl.filePath,
    pbfFileSizeBytes: dl.sizeBytes,
    pbfLastModified: dl.lastModified,
    pbfSha256: dl.sha256,
    sqliteDbPath,
    sqliteFileSizeBytes: sqliteStat.size,
    sqliteSha256,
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
    addressesTotalCount: Number(addrCounts.total || 0),
    addressesWithCityCount: Number(addrCounts.with_city || 0),
    addressesWithPostcodeCount: Number(addrCounts.with_postcode || 0),
    addressesWithSuburbCount: Number(addrCounts.with_suburb || 0),
    poisCount: Number(poiTotalRow.total || 0),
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
    boundaryPointsChecked,
    boundaryPointsInside,
    durationMs: Date.now() - startMs,
    extractedAt: new Date().toISOString(),
    packageClass:
      Number(addrCounts.total || 0) > 0 &&
      roadWaysCount > 0 &&
      Number(poiTotalRow.total || 0) > 0 &&
      (!params.polygon || boundaryPointsChecked === 0 || boundaryPointsInside / boundaryPointsChecked >= 0.9)
        ? 'full-regional-package'
        : 'partial-preview',
    warnings,
  };
}

/**
 * Queries the extracted offline SQLite database directly (independent from MVT tiles).
 */
export function searchExtractedOsmSqlite(params: {
  sqliteDbPath: string;
  query: string;
  type?: 'all' | 'address' | 'poi';
  limit?: number;
}): Array<{
  entityType: string;
  entityId: number;
  display: string;
  city: string;
  postcode: string;
  category: string;
  lat: number;
  lon: number;
}> {
  if (!fs.existsSync(params.sqliteDbPath)) return [];
  const limit = Math.max(1, Math.min(100, params.limit ?? 20));
  const q = params.query.trim();
  if (!q) return [];

  const db = new DatabaseSync(params.sqliteDbPath, { readOnly: true });
  try {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
        (r) => r.name
      )
    );
    const hasSplitFts =
      tables.has('addresses_fts') && tables.has('pois_fts') && tables.has('places_fts');
    const hasLegacyFts = tables.has('search_fts');
    const typeFilter = params.type && params.type !== 'all' ? params.type : null;

    const ftsQuery = q
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((tok) => `${tok}*`)
      .join(' ');

    if (hasSplitFts && ftsQuery) {
      const out: Array<{
        entityType: string;
        entityId: number;
        display: string;
        city: string;
        postcode: string;
        category: string;
        lat: number;
        lon: number;
      }> = [];

      if (!typeFilter || typeFilter === 'address') {
        const placeRows = db
          .prepare(
            `SELECT 'place' AS entityType, p.osm_id AS entityId, p.name AS display,
                    p.name AS city, COALESCE(p.postcode, '') AS postcode, p.place_type AS category,
                    p.lat, p.lon
             FROM places_fts f JOIN places p ON p.osm_id = f.rowid
             WHERE places_fts MATCH ? LIMIT ?`
          )
          .all(ftsQuery, Math.min(8, limit)) as typeof out;
        out.push(...placeRows);

        if (out.length < limit) {
          const addrRows = db
            .prepare(
              `SELECT 'address' AS entityType, a.id AS entityId, a.display,
                      COALESCE(a.city, '') AS city, COALESCE(a.postcode, '') AS postcode,
                      'address' AS category, a.lat, a.lon
               FROM addresses_fts f JOIN addresses a ON a.id = f.rowid
               WHERE addresses_fts MATCH ? LIMIT ?`
            )
            .all(ftsQuery, limit - out.length) as typeof out;
          out.push(...addrRows);
        }
      }

      if ((!typeFilter || typeFilter === 'poi') && out.length < limit) {
        const poiRows = db
          .prepare(
            `SELECT 'poi' AS entityType, p.id AS entityId,
                    TRIM(p.name || ' ' || p.subcategory || COALESCE(' ' || p.street, '') || COALESCE(' ' || p.housenumber, '')) AS display,
                    COALESCE(p.city, '') AS city, COALESCE(p.postcode, '') AS postcode,
                    p.category, p.lat, p.lon
             FROM pois_fts f JOIN pois p ON p.id = f.rowid
             WHERE pois_fts MATCH ? LIMIT ?`
          )
          .all(ftsQuery, limit - out.length) as typeof out;
        out.push(...poiRows);
      }

      if (out.length > 0) return out.slice(0, limit);
    }

    if (hasLegacyFts && ftsQuery) {
      const sql = typeFilter
        ? `SELECT entity_type AS entityType, entity_id AS entityId, display, city, postcode, category, lat, lon
           FROM search_fts WHERE search_fts MATCH ? AND entity_type = ? LIMIT ?`
        : `SELECT entity_type AS entityType, entity_id AS entityId, display, city, postcode, category, lat, lon
           FROM search_fts WHERE search_fts MATCH ? LIMIT ?`;
      const rows = typeFilter
        ? db.prepare(sql).all(ftsQuery, typeFilter, limit)
        : db.prepare(sql).all(ftsQuery, limit);
      return rows as Array<{
        entityType: string;
        entityId: number;
        display: string;
        city: string;
        postcode: string;
        category: string;
        lat: number;
        lon: number;
      }>;
    }

    const like = `%${q}%`;
    const out: Array<{
      entityType: string;
      entityId: number;
      display: string;
      city: string;
      postcode: string;
      category: string;
      lat: number;
      lon: number;
    }> = [];
    if (!typeFilter || typeFilter === 'address') {
      const rows = db
        .prepare(
          `SELECT 'address' AS entityType, id AS entityId, display, COALESCE(city, '') AS city, COALESCE(postcode, '') AS postcode, 'address' AS category, lat, lon
           FROM addresses WHERE display LIKE ? LIMIT ?`
        )
        .all(like, limit) as typeof out;
      out.push(...rows);
    }
    if ((!typeFilter || typeFilter === 'poi') && out.length < limit) {
      const rows = db
        .prepare(
          `SELECT 'poi' AS entityType, id AS entityId, name AS display, COALESCE(city, '') AS city, COALESCE(postcode, '') AS postcode, category, lat, lon
           FROM pois WHERE name LIKE ? LIMIT ?`
        )
        .all(like, limit - out.length) as typeof out;
      out.push(...rows);
    }
    return out;
  } finally {
    db.close();
  }
}
