import sqlite3InitModule, {
  type Database,
  type SAHPoolUtil,
  type Sqlite3Static,
  type SqlValue,
} from '@sqlite.org/sqlite-wasm';
import type {
  GeoPoint,
  PlaceResult,
  PoiCategory,
  RouteManeuver,
  RouteOption,
  RoutingPreferences,
} from '../../types/navigation';

const POOL_DIR = '.achour-sqlite-pool';
const IDB_NAME = 'achour_nav_resumable_pkgs_v1';
const IDB_VERSION = 1;
const STORE_CHUNKS = 'chunks';

const MAX_IN_MEMORY_BYTES = 200 * 1024 * 1024;
const STREAM_SLICE_BYTES = 2 * 1024 * 1024;

export interface LocalSqliteDbSummary {
  regionId: string;
  fileName: string;
  schemaMode: 'compact-external-fts-v2' | 'legacy-search-fts';
  hasFts5: boolean;
  placesCount: number;
  addressesCount: number;
  poisCount: number;
  roadWaysCount: number;
  roadSegmentsCount: number;
  turnRestrictionsCount: number;
  storageBackend: 'opfs-sahpool' | 'memory';
}

export interface LocalSqliteSearchRequest {
  query: string;
  category?: PoiCategory | 'all';
  near?: GeoPoint | null;
  limit?: number;
  activeRegionIds?: string[];
}

export interface LocalSqliteRouteRequest {
  origin: GeoPoint;
  destination: GeoPoint;
  preferences: RoutingPreferences;
  originHeading?: number;
  activeRegionIds?: string[];
}

export interface LocalSqliteRoutingVerification {
  regionId: string;
  onewayTest: {
    tested: boolean;
    passed: boolean;
    wayId?: number;
    streetName?: string | null;
    forwardDirectDistM?: number;
    reverseDetourOrBlocked?: boolean;
    reverseDistM?: number | null;
    reverseUsedWrongWay?: boolean;
    error?: string;
  };
  restrictionTest: {
    tested: boolean;
    passed: boolean;
    restrictionType?: string;
    fromWayId?: number;
    viaNodeId?: number;
    forbiddenToWayId?: number;
    routeFound?: boolean;
    routeDistM?: number | null;
    blockedCountDuringSearch?: number;
    executedForbiddenTransition?: boolean;
    error?: string;
  };
}

let sqlite3Promise: Promise<Sqlite3Static> | null = null;
let poolPromise: Promise<SAHPoolUtil | null> | null = null;
const openDbs = new Map<string, Database>();
const dbBackends = new Map<string, 'opfs-sahpool' | 'memory'>();
const dbSchemas = new Map<string, { hasPlacesFts: boolean; hasAddressesFts: boolean; hasPoisFts: boolean; hasLegacySearchFts: boolean }>();

function getSqlite3(): Promise<Sqlite3Static> {
  if (!sqlite3Promise) {
    sqlite3Promise = sqlite3InitModule();
  }
  return sqlite3Promise!;
}

async function getPoolUtil(): Promise<SAHPoolUtil | null> {
  if (!poolPromise) {
    poolPromise = (async () => {
      try {
        if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
          return null;
        }
        const sqlite3 = await getSqlite3();
        const pool = await sqlite3.installOpfsSAHPoolVfs({
          initialCapacity: 8,
          directory: POOL_DIR,
          clearOnInit: false,
        });
        return pool;
      } catch (err) {
        console.warn('[LocalSQLite] OPFS SAHPool unavailable, falling back to in-memory for small DBs:', err);
        return null;
      }
    })();
  }
  return poolPromise;
}

function toVfsFileName(regionId: string): string {
  const safe = regionId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `/${safe}.sqlite`;
}

function regionIdFromVfsName(vfsName: string): string | null {
  const base = vfsName.startsWith('/') ? vfsName.slice(1) : vfsName;
  if (!base.endsWith('.sqlite')) return null;
  return base.slice(0, -'.sqlite'.length);
}

function openResumableIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open chunk IndexedDB'));
  });
}

async function readIdbChunk(pkgKey: string, chunkIndex: number): Promise<Uint8Array | null> {
  const db = await openResumableIdb();
  try {
    const blob = await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(STORE_CHUNKS, 'readonly');
      const req = tx.objectStore(STORE_CHUNKS).get(`${pkgKey}:${chunkIndex}`);
      req.onsuccess = () => resolve((req.result as { blob?: Blob } | undefined)?.blob ?? null);
      req.onerror = () => reject(req.error ?? new Error(`Missing chunk ${chunkIndex}`));
    });
    if (!blob) return null;
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    db.close();
  }
}

function checkSqliteHeader(bytes: Uint8Array): boolean {
  const magic = 'SQLite format 3\0';
  if (bytes.byteLength < magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic.charCodeAt(i)) return false;
  }
  return true;
}

function detectSchema(db: Database): {
  hasPlacesFts: boolean;
  hasAddressesFts: boolean;
  hasPoisFts: boolean;
  hasLegacySearchFts: boolean;
} {
  const names = new Set<string>();
  db.exec({
    sql: `SELECT name FROM sqlite_master WHERE type IN ('table', 'virtual')`,
    rowMode: 'array',
    callback: (row: SqlValue[]) => {
      if (typeof row[0] === 'string') names.add(row[0]);
    },
  });
  return {
    hasPlacesFts: names.has('places_fts'),
    hasAddressesFts: names.has('addresses_fts'),
    hasPoisFts: names.has('pois_fts'),
    hasLegacySearchFts: names.has('search_fts'),
  };
}

function openDbForRegion(regionId: string, pool: SAHPoolUtil | null): Database | null {
  const existing = openDbs.get(regionId);
  if (existing && existing.isOpen()) return existing;
  if (!pool) return null;

  const vfsName = toVfsFileName(regionId);
  if (!pool.getFileNames().includes(vfsName)) return null;

  const db = new pool.OpfsSAHPoolDb(vfsName);
  db.exec('PRAGMA cache_size = -16000; PRAGMA temp_store = MEMORY;');
  openDbs.set(regionId, db);
  dbBackends.set(regionId, 'opfs-sahpool');
  dbSchemas.set(regionId, detectSchema(db));
  return db;
}

function queryScalarInt(db: Database, sql: string): number {
  let val = 0;
  try {
    db.exec({
      sql,
      rowMode: 'array',
      callback: (row: SqlValue[]) => {
        val = Number(row[0] ?? 0);
      },
    });
  } catch {
    return 0;
  }
  return Number.isFinite(val) ? val : 0;
}

function summarizeDb(regionId: string, db: Database): LocalSqliteDbSummary {
  const schema = dbSchemas.get(regionId) ?? detectSchema(db);
  dbSchemas.set(regionId, schema);
  const hasCompactFts = schema.hasPlacesFts || schema.hasAddressesFts || schema.hasPoisFts;
  return {
    regionId,
    fileName: `${regionId}.sqlite`,
    schemaMode: hasCompactFts ? 'compact-external-fts-v2' : 'legacy-search-fts',
    hasFts5: hasCompactFts || schema.hasLegacySearchFts,
    placesCount: queryScalarInt(db, 'SELECT COUNT(*) FROM places'),
    addressesCount: queryScalarInt(db, 'SELECT COUNT(*) FROM addresses'),
    poisCount: queryScalarInt(db, 'SELECT COUNT(*) FROM pois'),
    roadWaysCount: queryScalarInt(db, 'SELECT COUNT(*) FROM road_ways'),
    roadSegmentsCount: queryScalarInt(db, 'SELECT COUNT(*) FROM road_segments'),
    turnRestrictionsCount: queryScalarInt(db, 'SELECT COUNT(*) FROM turn_restrictions'),
    storageBackend: dbBackends.get(regionId) ?? 'opfs-sahpool',
  };
}

async function importDatabaseFromSource(params: {
  regionId: string;
  source: 'opfs' | 'idb-chunks';
  fileName: string;
  pkgKey: string;
  chunkCount: number;
  totalBytes: number;
  deleteStagingAfter?: boolean;
  onProgress?: (writtenBytes: number, totalBytes: number) => void;
}): Promise<LocalSqliteDbSummary> {
  const sqlite3 = await getSqlite3();
  const pool = await getPoolUtil();
  const vfsName = toVfsFileName(params.regionId);

  // Close existing open handle before replacing
  const prev = openDbs.get(params.regionId);
  if (prev) {
    try {
      prev.close();
    } catch {
      // ignore
    }
    openDbs.delete(params.regionId);
    dbSchemas.delete(params.regionId);
  }

  if (pool) {
    if (pool.getFileCount() + 2 >= pool.getCapacity()) {
      await pool.reserveMinimumCapacity(pool.getFileCount() + 4);
    }

    let written = 0;
    let headerChecked = false;

    if (params.source === 'opfs') {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('achour-offline', { create: false });
      const fileHandle = await dir.getFileHandle(params.fileName, { create: false });
      const file = await fileHandle.getFile();
      const fileSize = file.size;
      let offset = 0;

      await pool.importDb(vfsName, async () => {
        if (offset >= fileSize) return undefined;
        const end = Math.min(fileSize, offset + STREAM_SLICE_BYTES);
        const buf = new Uint8Array(await file.slice(offset, end).arrayBuffer());
        if (!headerChecked) {
          headerChecked = true;
          if (!checkSqliteHeader(buf)) {
            throw new Error(`Invalid SQLite header in ${params.fileName}`);
          }
        }
        offset = end;
        written += buf.byteLength;
        params.onProgress?.(written, fileSize);
        return buf;
      });

      if (params.deleteStagingAfter) {
        try {
          await dir.removeEntry(params.fileName);
        } catch {
          // Non-fatal
        }
      }
    } else {
      let chunkIdx = 0;
      await pool.importDb(vfsName, async () => {
        if (chunkIdx >= params.chunkCount) return undefined;
        const buf = await readIdbChunk(params.pkgKey, chunkIdx++);
        if (!buf) {
          throw new Error(`Missing IndexedDB chunk ${chunkIdx - 1} for ${params.pkgKey}`);
        }
        if (!headerChecked) {
          headerChecked = true;
          if (!checkSqliteHeader(buf)) {
            throw new Error(`Invalid SQLite header in ${params.fileName}`);
          }
        }
        written += buf.byteLength;
        params.onProgress?.(written, params.totalBytes);
        return buf;
      });
    }

    const db = openDbForRegion(params.regionId, pool);
    if (!db) {
      throw new Error(`Failed to open imported local SQLite database for ${params.regionId}`);
    }
    const summary = summarizeDb(params.regionId, db);
    if (summary.roadWaysCount === 0 && summary.addressesCount === 0 && summary.poisCount === 0) {
      throw new Error(`Imported SQLite database ${params.fileName} contains no navigation records`);
    }
    return summary;
  }

  // Fallback: in-memory DB ONLY for small databases when OPFS is unavailable
  if (params.totalBytes > MAX_IN_MEMORY_BYTES) {
    throw new Error(
      `OPFS is unavailable in this browser context and ${params.fileName} (${Math.round(params.totalBytes / 1024 / 1024)} MB) exceeds the 200 MB in-memory limit.`
    );
  }
  const parts: Uint8Array[] = [];
  let total = 0;
  if (params.source === 'opfs') {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('achour-offline', { create: false });
    const file = await (await dir.getFileHandle(params.fileName, { create: false })).getFile();
    const buf = new Uint8Array(await file.arrayBuffer());
    if (!checkSqliteHeader(buf)) throw new Error(`Invalid SQLite header in ${params.fileName}`);
    parts.push(buf);
    total = buf.byteLength;
    params.onProgress?.(total, total);
  } else {
    for (let i = 0; i < params.chunkCount; i++) {
      const buf = await readIdbChunk(params.pkgKey, i);
      if (!buf) throw new Error(`Missing chunk ${i} for ${params.pkgKey}`);
      if (i === 0 && !checkSqliteHeader(buf)) {
        throw new Error(`Invalid SQLite header in ${params.fileName}`);
      }
      parts.push(buf);
      total += buf.byteLength;
      params.onProgress?.(total, params.totalBytes);
    }
  }
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    merged.set(p, pos);
    pos += p.byteLength;
  }
  const ptr = sqlite3.wasm.allocFromTypedArray(merged);
  const memDb = new sqlite3.oo1.DB();
  const rc = sqlite3.capi.sqlite3_deserialize(
    memDb.pointer!,
    'main',
    ptr,
    merged.byteLength,
    merged.byteLength,
    sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_READONLY
  );
  if (rc !== sqlite3.capi.SQLITE_OK) {
    sqlite3.wasm.dealloc(ptr);
    memDb.close();
    throw new Error(`sqlite3_deserialize failed with code ${rc}`);
  }
  openDbs.set(params.regionId, memDb);
  dbBackends.set(params.regionId, 'memory');
  dbSchemas.set(params.regionId, detectSchema(memDb));
  return summarizeDb(params.regionId, memDb);
}

async function listInstalledDatabases(): Promise<LocalSqliteDbSummary[]> {
  const pool = await getPoolUtil();
  const out: LocalSqliteDbSummary[] = [];
  const seen = new Set<string>();

  if (pool) {
    for (const vfsName of pool.getFileNames()) {
      const regionId = regionIdFromVfsName(vfsName);
      if (!regionId) continue;
      try {
        const db = openDbForRegion(regionId, pool);
        if (db) {
          out.push(summarizeDb(regionId, db));
          seen.add(regionId);
        }
      } catch (err) {
        console.warn(`[LocalSQLite] Failed opening ${vfsName}:`, err);
      }
    }
  }

  for (const [regionId, db] of openDbs.entries()) {
    if (seen.has(regionId)) continue;
    if (db.isOpen()) {
      out.push(summarizeDb(regionId, db));
    }
  }
  return out;
}

async function deleteInstalledDatabase(regionId: string): Promise<boolean> {
  const wasMemory = dbBackends.get(regionId) === 'memory';
  const prev = openDbs.get(regionId);
  if (prev) {
    try {
      prev.close();
    } catch {
      // ignore
    }
    openDbs.delete(regionId);
    dbBackends.delete(regionId);
    dbSchemas.delete(regionId);
  }
  const pool = await getPoolUtil();
  if (!pool) return wasMemory;
  const removed = pool.unlink(toVfsFileName(regionId));
  return removed || wasMemory;
}

// ---------------------------------------------------------------------------
// Local SQLite Search (supports BOTH compact external-content FTS5 & legacy)
// ---------------------------------------------------------------------------

function normalizeSearchQuery(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/ß/g, 'ss')
    .replace(/(\p{L})\.?(\d+[a-zA-Z]?)\b/gu, '$1 $2')
    .replace(/(\p{L}{2,}er)str\.?(?=\s|,|\d|$)/giu, '$1 Straße')
    .replace(/(\p{L}{3,})str\.?(?=\s|,|\d|$)/giu, '$1straße')
    .replace(/\b(?:strasse|str\.?)(?=\s|,|\d|$)/giu, 'Straße')
    .replace(/[.,;/-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function buildFtsMatchQuery(raw: string): string {
  const cleaned = raw
    .replace(/["""'`*()^:~+\-.,;/?!@#\$%&\\\[\]{}<>=|]/g, ' ')
    .trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean).slice(0, 8);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

function mapSqliteCategory(raw: string): PoiCategory {
  const c = (raw || '').toLowerCase();
  if (
    c === 'city' ||
    c === 'street' ||
    c === 'address' ||
    c === 'fuel' ||
    c === 'restaurant' ||
    c === 'cafe' ||
    c === 'shop' ||
    c === 'supermarket' ||
    c === 'parking' ||
    c === 'pharmacy' ||
    c === 'hospital' ||
    c === 'hotel' ||
    c === 'playground' ||
    c === 'school' ||
    c === 'hairdresser' ||
    c === 'driving_school' ||
    c === 'pedestrian'
  ) {
    return c;
  }
  return 'poi';
}

function formatDistLabel(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`;
}

function execRows(db: Database, sql: string, bind?: SqlValue[]): Array<Record<string, SqlValue>> {
  const rows: Array<Record<string, SqlValue>> = [];
  db.exec({
    sql,
    bind,
    rowMode: 'object',
    callback: (row: Record<string, SqlValue>) => {
      rows.push(row);
    },
  });
  return rows;
}

function searchSingleDb(
  regionId: string,
  db: Database,
  req: LocalSqliteSearchRequest
): Array<{ place: PlaceResult; score: number }> {
  const schema = dbSchemas.get(regionId) ?? detectSchema(db);
  dbSchemas.set(regionId, schema);
  const limit = Math.max(1, Math.min(50, req.limit ?? 20));
  const rawQuery = req.query.trim();
  const category = req.category ?? 'all';
  const results: Array<{ place: PlaceResult; score: number }> = [];

  const pushPlace = (item: PlaceResult, baseScore: number) => {
    let score = baseScore;
    if (req.near) {
      const d = haversineMeters(req.near, { lat: item.lat, lon: item.lon });
      score += Math.max(0, 28 - d / 2500);
      item.subtitle = item.subtitle ? `${item.subtitle} · ${formatDistLabel(d)}` : formatDistLabel(d);
    }
    results.push({ place: item, score });
  };

  // Category browse mode (empty query)
  if (!rawQuery && category !== 'all') {
    const rows = execRows(
      db,
      `SELECT osm_id, name, category, subcategory, street, housenumber, postcode, city, opening_hours, lat, lon
       FROM pois WHERE category = ? LIMIT ?`,
      [category, limit]
    );
    for (const r of rows) {
      const streetPart = r.street ? `${r.street}${r.housenumber ? ` ${r.housenumber}` : ''}` : '';
      const locPart = [r.postcode, r.city].filter(Boolean).join(' ');
      pushPlace(
        {
          id: `sqlite:${regionId}:poi:${r.osm_id}`,
          name: String(r.name ?? ''),
          subtitle: [String(r.subcategory ?? ''), streetPart, locPart].filter(Boolean).join(' · '),
          category: mapSqliteCategory(String(r.category ?? 'poi')),
          lat: Number(r.lat),
          lon: Number(r.lon),
          street: r.street ? String(r.street) : undefined,
          houseNumber: r.housenumber ? String(r.housenumber) : undefined,
          postcode: r.postcode ? String(r.postcode) : undefined,
          city: r.city ? String(r.city) : undefined,
          openingHours: r.opening_hours ? String(r.opening_hours) : undefined,
          regionId,
          source: 'offline',
        },
        60
      );
    }
    return results;
  }

  if (!rawQuery) return results;

  const qNorm = normalizeSearchQuery(rawQuery);
  const ftsQuery = buildFtsMatchQuery(rawQuery);
  const ftsQueryExpanded = buildFtsMatchQuery(qNorm);
  const wantAddr = category === 'all' || category === 'address' || category === 'street';
  const wantPlace = category === 'all' || category === 'city';
  const wantPoi = category === 'all' || (category !== 'address' && category !== 'city' && category !== 'street');
  const qLower = rawQuery.toLowerCase();
  const qLike = `%${rawQuery}%`;

  const tryMatchFts = (ftsTable: string, sqlBuilder: (matchParam: string) => { sql: string; bind: SqlValue[] }) => {
    for (const candidate of Array.from(new Set([ftsQuery, ftsQueryExpanded].filter(Boolean)))) {
      try {
        const { sql, bind } = sqlBuilder(candidate);
        const rows = execRows(db, sql, bind);
        if (rows.length > 0) return rows;
      } catch (err) {
        console.warn(`[LocalSQLite] FTS query on ${ftsTable} failed, falling back:`, err);
      }
    }
    return [];
  };

  if (schema.hasPlacesFts || schema.hasAddressesFts || schema.hasPoisFts) {
    if (wantPlace && schema.hasPlacesFts) {
      const rows = tryMatchFts('places_fts', (match) => ({
        sql: `SELECT p.osm_id, p.name, p.place_type, p.postcode, p.lat, p.lon
              FROM places_fts f JOIN places p ON p.osm_id = f.rowid
              WHERE places_fts MATCH ? LIMIT ?`,
        bind: [match, Math.min(10, limit)],
      }));
      for (const r of rows) {
        const name = String(r.name ?? '');
        const exact = name.toLowerCase() === qLower;
        pushPlace(
          {
            id: `sqlite:${regionId}:place:${r.osm_id}`,
            name,
            subtitle: [String(r.place_type ?? ''), r.postcode ? String(r.postcode) : ''].filter(Boolean).join(' · '),
            category: 'city',
            lat: Number(r.lat),
            lon: Number(r.lon),
            postcode: r.postcode ? String(r.postcode) : undefined,
            city: name,
            regionId,
            source: 'offline',
          },
          exact ? 140 : 95
        );
      }
    }

    if (wantAddr && schema.hasAddressesFts) {
      const rows = tryMatchFts('addresses_fts', (match) => ({
        sql: `SELECT a.id, a.osm_id, a.street, a.housenumber, a.postcode, a.city, a.suburb, a.display, a.lat, a.lon
              FROM addresses_fts f JOIN addresses a ON a.id = f.rowid
              WHERE addresses_fts MATCH ? LIMIT ?`,
        bind: [match, limit],
      }));
      for (const r of rows) {
        const display = String(r.display ?? '');
        const street = r.street ? String(r.street) : undefined;
        const hn = r.housenumber ? String(r.housenumber) : undefined;
        const name = street && hn ? `${street} ${hn}` : display;
        const locPart = [r.postcode, r.city, r.suburb].filter(Boolean).join(' ');
        const exact = display.toLowerCase().includes(qLower) || name.toLowerCase() === qLower;
        pushPlace(
          {
            id: `sqlite:${regionId}:addr:${r.id}`,
            name,
            subtitle: locPart,
            category: 'address',
            lat: Number(r.lat),
            lon: Number(r.lon),
            street,
            houseNumber: hn,
            postcode: r.postcode ? String(r.postcode) : undefined,
            city: r.city ? String(r.city) : undefined,
            regionId,
            source: 'offline',
          },
          exact ? 132 : 108
        );
      }
    }

    if (wantPoi && schema.hasPoisFts) {
      const rows = tryMatchFts('pois_fts', (match) => ({
        sql:
          category !== 'all'
            ? `SELECT p.id, p.osm_id, p.name, p.category, p.subcategory, p.street, p.housenumber, p.postcode, p.city, p.opening_hours, p.lat, p.lon
               FROM pois_fts f JOIN pois p ON p.id = f.rowid
               WHERE pois_fts MATCH ? AND p.category = ? LIMIT ?`
            : `SELECT p.id, p.osm_id, p.name, p.category, p.subcategory, p.street, p.housenumber, p.postcode, p.city, p.opening_hours, p.lat, p.lon
               FROM pois_fts f JOIN pois p ON p.id = f.rowid
               WHERE pois_fts MATCH ? LIMIT ?`,
        bind: category !== 'all' ? [match, category, limit] : [match, limit],
      }));
      for (const r of rows) {
        const name = String(r.name ?? '');
        const streetPart = r.street ? `${r.street}${r.housenumber ? ` ${r.housenumber}` : ''}` : '';
        const locPart = [r.postcode, r.city].filter(Boolean).join(' ');
        const exact = name.toLowerCase() === qLower;
        pushPlace(
          {
            id: `sqlite:${regionId}:poi:${r.id}`,
            name,
            subtitle: [streetPart, locPart, String(r.subcategory ?? '')].filter(Boolean).join(' · '),
            category: mapSqliteCategory(String(r.category ?? 'poi')),
            lat: Number(r.lat),
            lon: Number(r.lon),
            street: r.street ? String(r.street) : undefined,
            houseNumber: r.housenumber ? String(r.housenumber) : undefined,
            postcode: r.postcode ? String(r.postcode) : undefined,
            city: r.city ? String(r.city) : undefined,
            openingHours: r.opening_hours ? String(r.opening_hours) : undefined,
            regionId,
            source: 'offline',
          },
          exact ? 136 : 102
        );
      }
    }
  } else if (schema.hasLegacySearchFts) {
    const rows = tryMatchFts('search_fts', (match) => ({
      sql: `SELECT entity_type, entity_id, display, city, postcode, category, lat, lon
            FROM search_fts WHERE search_fts MATCH ? LIMIT ?`,
      bind: [match, limit],
    }));
    for (const r of rows) {
      const entityType = String(r.entity_type ?? 'poi');
      if (category !== 'all') {
        if (category === 'address' && entityType !== 'address') continue;
        if (category === 'city' && entityType !== 'place') continue;
        if (category !== 'address' && category !== 'city' && String(r.category ?? '') !== category) continue;
      }
      const display = String(r.display ?? '');
      const locPart = [r.postcode, r.city].filter(Boolean).join(' ');
      pushPlace(
        {
          id: `sqlite:${regionId}:${entityType}:${r.entity_id}`,
          name: display,
          subtitle: locPart,
          category:
            entityType === 'address'
              ? 'address'
              : entityType === 'place'
                ? 'city'
                : mapSqliteCategory(String(r.category ?? 'poi')),
          lat: Number(r.lat),
          lon: Number(r.lon),
          postcode: r.postcode ? String(r.postcode) : undefined,
          city: r.city ? String(r.city) : undefined,
          regionId,
          source: 'offline',
        },
        entityType === 'address' ? 115 : entityType === 'place' ? 105 : 100
      );
    }
  }

  // Run fallback independently for addresses and POIs.
  const hasAddressResults = results.some(({ place }) => place.category === 'address');
  const hasPoiResults = results.some(
    ({ place }) =>
      place.category !== 'address' &&
      place.category !== 'city' &&
      place.category !== 'street'
  );

  if (wantAddr && !hasAddressResults) {
    const addressTokens = qNorm.split(/\s+/).filter(Boolean).slice(0, 8);

    if (addressTokens.length > 0) {
      const addressWhere = addressTokens
        .map(() => `display LIKE ? ESCAPE '\\'`)
        .join(' AND ');
      const addressBind: SqlValue[] = addressTokens.map(
        (token) => `%${token.replace(/[\\%_]/g, '\\$&')}%`
      );

      const rows = execRows(
        db,
        `SELECT id, street, housenumber, postcode, city, lat, lon, display
         FROM addresses WHERE ${addressWhere} LIMIT ?`,
        [...addressBind, Math.min(12, limit)]
      );

      for (const r of rows) {
        const street = r.street ? String(r.street) : undefined;
        const hn = r.housenumber ? String(r.housenumber) : undefined;
        pushPlace(
          {
            id: `sqlite:${regionId}:addr:${r.id}`,
            name: street && hn ? `${street} ${hn}` : String(r.display ?? ''),
            subtitle: [r.postcode, r.city].filter(Boolean).join(' '),
            category: 'address',
            lat: Number(r.lat),
            lon: Number(r.lon),
            street,
            houseNumber: hn,
            postcode: r.postcode ? String(r.postcode) : undefined,
            city: r.city ? String(r.city) : undefined,
            regionId,
            source: 'offline',
          },
          82
        );
      }
    }
  }

  if (wantPoi && !hasPoiResults) {
    const rows = execRows(
      db,
      `SELECT id, name, category, subcategory, street, housenumber, postcode, city, lat, lon
       FROM pois WHERE name LIKE ? OR subcategory LIKE ? LIMIT ?`,
      [qLike, qLike, Math.min(10, limit)]
    );

    for (const r of rows) {
      pushPlace(
        {
          id: `sqlite:${regionId}:poi:${r.id}`,
          name: String(r.name ?? ''),
          subtitle: [r.street ? `${r.street}${r.housenumber ? ` ${r.housenumber}` : ''}` : '', r.city].filter(Boolean).join(' · '),
          category: mapSqliteCategory(String(r.category ?? 'poi')),
          lat: Number(r.lat),
          lon: Number(r.lon),
          street: r.street ? String(r.street) : undefined,
          houseNumber: r.housenumber ? String(r.housenumber) : undefined,
          postcode: r.postcode ? String(r.postcode) : undefined,
          city: r.city ? String(r.city) : undefined,
          regionId,
          source: 'offline',
        },
        78
      );
    }
  }

  return results;
}

async function runSearchAcrossDbs(req: LocalSqliteSearchRequest): Promise<{
  results: PlaceResult[];
  dbCount: number;
  houseNumbersTotal: number;
}> {
  const pool = await getPoolUtil();
  const candidates = new Set<string>(openDbs.keys());
  if (pool) {
    for (const vfsName of pool.getFileNames()) {
      const rid = regionIdFromVfsName(vfsName);
      if (rid) candidates.add(rid);
    }
  }

  const filterIds = req.activeRegionIds && req.activeRegionIds.length > 0 ? new Set(req.activeRegionIds) : null;
  const activeIds = Array.from(candidates).filter((id) => !filterIds || filterIds.has(id));
  if (activeIds.length === 0) {
    return { results: [], dbCount: 0, houseNumbersTotal: 0 };
  }

  const allScored: Array<{ place: PlaceResult; score: number }> = [];
  let houseNumbersTotal = 0;
  let dbCount = 0;
  for (const regionId of activeIds) {
    const db = openDbForRegion(regionId, pool);
    if (!db) continue;
    dbCount++;
    houseNumbersTotal += queryScalarInt(db, 'SELECT COUNT(*) FROM addresses');
    allScored.push(...searchSingleDb(regionId, db, req));
  }

  allScored.sort((a, b) => b.score - a.score);
  const deduped: PlaceResult[] = [];
  for (const { place } of allScored) {
    const dup = deduped.some(
      (ex) =>
        ex.name.toLowerCase() === place.name.toLowerCase() &&
        haversineMeters({ lat: ex.lat, lon: ex.lon }, { lat: place.lat, lon: place.lon }) < 40
    );
    if (!dup) deduped.push(place);
    if (deduped.length >= (req.limit ?? 20)) break;
  }

  return { results: deduped, dbCount, houseNumbersTotal };
}

// ---------------------------------------------------------------------------
// Local On-Device State-Expanded A* Router (matches server sqliteRouter.ts)
// ---------------------------------------------------------------------------

const DRIVABLE_HIGHWAYS = new Set([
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

const DEFAULT_SPEED_KMH: Record<string, number> = {
  motorway: 110,
  motorway_link: 60,
  trunk: 90,
  trunk_link: 50,
  primary: 70,
  primary_link: 45,
  secondary: 60,
  secondary_link: 40,
  tertiary: 50,
  tertiary_link: 35,
  unclassified: 45,
  residential: 30,
  living_street: 10,
  service: 15,
  road: 40,
  ferry: 20,
};

interface AdjEdge {
  toNodeId: number;
  wayId: number;
  distM: number;
  durationS: number;
  highway: string;
  name: string | null;
  ref: string | null;
  destination: string | null;
  maxspeedKmh: number;
  postedMaxspeed?: number;
  isToll: boolean;
  isFerry: boolean;
  isUnpaved: boolean;
  isMotorway: boolean;
  toLat: number;
  toLon: number;
}

interface Subgraph {
  adj: Map<number, AdjEdge[]>;
  nodes: Map<number, GeoPoint>;
  noTurns: Map<string, Set<number>>;
  onlyTurns: Map<string, Set<number>>;
  segmentCount: number;
  restrictionCount: number;
}

interface HeapItem {
  stateKey: string;
  nodeId: number;
  prevWayId: number;
  g: number;
  f: number;
}

class MinHeap {
  private readonly items: HeapItem[] = [];
  get size(): number {
    return this.items.length;
  }
  push(item: HeapItem): void {
    this.items.push(item);
    let idx = this.items.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.items[parent].f <= this.items[idx].f) break;
      const tmp = this.items[parent];
      this.items[parent] = this.items[idx];
      this.items[idx] = tmp;
      idx = parent;
    }
  }
  pop(): HeapItem | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      let idx = 0;
      const len = this.items.length;
      while (true) {
        const l = (idx << 1) + 1;
        const r = l + 1;
        let smallest = idx;
        if (l < len && this.items[l].f < this.items[smallest].f) smallest = l;
        if (r < len && this.items[r].f < this.items[smallest].f) smallest = r;
        if (smallest === idx) break;
        const tmp = this.items[idx];
        this.items[idx] = this.items[smallest];
        this.items[smallest] = tmp;
        idx = smallest;
      }
    }
    return top;
  }
}

function parseMaxspeed(raw: string | null, highway: string): { speedKmh: number; posted?: number } {
  if (!raw) return { speedKmh: DEFAULT_SPEED_KMH[highway] ?? 40 };
  const s = raw.trim().toLowerCase();
  if (s === 'none') return { speedKmh: 130 };
  if (s === 'walk') return { speedKmh: 7, posted: 7 };
  if (s === 'de:urban') return { speedKmh: 50, posted: 50 };
  if (s === 'de:rural') return { speedKmh: 100, posted: 100 };
  if (s === 'de:zone30' || s === 'zone30') return { speedKmh: 30, posted: 30 };
  const m = s.match(/^(\d+(?:\.\d+)?)/);
  if (m) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && val > 0 && val <= 200) {
      const kmh = s.includes('mph') ? val * 1.60934 : val;
      return { speedKmh: kmh, posted: Math.round(kmh) };
    }
  }
  return { speedKmh: DEFAULT_SPEED_KMH[highway] ?? 40 };
}

function parseOnewayMode(
  oneway: string | null,
  highway: string,
  junction: string | null
): 'forward' | 'reverse' | 'both' {
  const ow = (oneway || '').trim().toLowerCase();
  if (ow === 'yes' || ow === '1' || ow === 'true') return 'forward';
  if (ow === '-1' || ow === 'reverse') return 'reverse';
  if (ow === 'no' || ow === '0' || ow === 'false') return 'both';
  if (highway === 'motorway' || highway === 'motorway_link' || junction === 'roundabout') {
    return 'forward';
  }
  return 'both';
}

function isWayAllowedForVehicle(
  row: {
    highway: string;
    access: string | null;
    motor_vehicle: string | null;
    bicycle: string | null;
    foot: string | null;
  },
  prefs: RoutingPreferences
): boolean {
  const acc = (row.access || '').trim().toLowerCase();
  const isClosed = acc === 'no' || acc === 'private';

  if (prefs.vehicle === 'bicycle') {
    const bike = (row.bicycle || '').trim().toLowerCase();
    if (bike === 'no' || bike === 'private') return false;
    if (row.highway === 'motorway' || row.highway === 'motorway_link') return false;
    if (bike === 'yes' || bike === 'designated' || bike === 'permissive') return true;
    return !isClosed;
  }
  if (prefs.vehicle === 'pedestrian') {
    const foot = (row.foot || '').trim().toLowerCase();
    if (foot === 'no' || foot === 'private') return false;
    if (row.highway === 'motorway' || row.highway === 'motorway_link') return false;
    if (foot === 'yes' || foot === 'designated' || foot === 'permissive') return true;
    return !isClosed;
  }
  // Car / Motorcycle
  const mv = (row.motor_vehicle || '').trim().toLowerCase();
  if (mv === 'no' || mv === 'private') return false;
  if (mv === 'yes' || mv === 'permissive' || mv === 'destination') return true;
  if (isClosed || acc === 'agricultural' || acc === 'forestry') return false;
  return true;
}

function bearingDeg(a: GeoPoint, b: GeoPoint): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLon = toRad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(toRad(b.lat));
  const x =
    Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
    Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function angleDeltaDeg(a: number, b: number): number {
  let d = b - a;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

function classifyTurnLocal(delta: number): RouteManeuver['type'] {
  const abs = Math.abs(delta);
  if (abs < 22) return 'straight';
  if (abs < 55) return delta > 0 ? 'slight-right' : 'slight-left';
  if (abs < 125) return delta > 0 ? 'right' : 'left';
  if (abs < 158) return delta > 0 ? 'sharp-right' : 'sharp-left';
  return 'uturn';
}

function loadSubgraph(
  db: Database,
  minLat: number,
  maxLat: number,
  minLon: number,
  maxLon: number,
  prefs: RoutingPreferences
): Subgraph {
  const sql = `SELECT
         s.osm_way_id,
         s.from_osm_node_id,
         s.to_osm_node_id,
         s.from_lat,
         s.from_lon,
         s.to_lat,
         s.to_lon,
         s.dist_m,
         w.highway,
         w.name,
         w.ref,
         w.destination,
         w.oneway,
         w.maxspeed,
         w.access,
         w.motor_vehicle,
         w.bicycle,
         w.foot,
         w.surface,
         w.toll,
         w.junction
       FROM road_segments s
       JOIN road_ways w ON w.osm_way_id = s.osm_way_id
       
        WHERE MAX(s.from_lat, s.to_lat) >= ?
          AND MIN(s.from_lat, s.to_lat) <= ?
          AND MAX(s.from_lon, s.to_lon) >= ?
          AND MIN(s.from_lon, s.to_lon) <= ?`;

  const bind: SqlValue[] = [minLat, maxLat, minLon, maxLon];
  const rows = execRows(db, sql, bind);

  const adj = new Map<number, AdjEdge[]>();
  const nodes = new Map<number, GeoPoint>();
  const wayIdsInGraph = new Set<number>();
  let segmentCount = 0;

  const pushEdge = (fromId: number, edge: AdjEdge) => {
    let list = adj.get(fromId);
    if (!list) {
      list = [];
      adj.set(fromId, list);
    }
    list.push(edge);
  };

  for (const r of rows) {
    const highway = String(r.highway ?? '');
    if (!DRIVABLE_HIGHWAYS.has(highway)) continue;
    if (
      !isWayAllowedForVehicle(
        {
          highway,
          access: r.access ? String(r.access) : null,
          motor_vehicle: r.motor_vehicle ? String(r.motor_vehicle) : null,
          bicycle: r.bicycle ? String(r.bicycle) : null,
          foot: r.foot ? String(r.foot) : null,
        },
        prefs
      )
    ) {
      continue;
    }
    const distM = Number(r.dist_m ?? 0);
    if (distM <= 0) continue;

    const fromId = Number(r.from_osm_node_id);
    const toId = Number(r.to_osm_node_id);
    const fromLat = Number(r.from_lat);
    const fromLon = Number(r.from_lon);
    const toLat = Number(r.to_lat);
    const toLon = Number(r.to_lon);
    const wayId = Number(r.osm_way_id);

    nodes.set(fromId, { lat: fromLat, lon: fromLon });
    nodes.set(toId, { lat: toLat, lon: toLon });
    wayIdsInGraph.add(wayId);

    const parsedSpd = parseMaxspeed(r.maxspeed ? String(r.maxspeed) : null, highway);
    const effectiveSpeedKmh =
      prefs.vehicle === 'pedestrian'
        ? 5
        : prefs.vehicle === 'bicycle'
          ? Math.min(parsedSpd.speedKmh, 18)
          : parsedSpd.speedKmh;
    const durationS = distM / Math.max(1.2, effectiveSpeedKmh / 3.6);
    const surface = r.surface ? String(r.surface).toLowerCase() : '';
    const isUnpaved =
      surface.includes('unpaved') ||
      surface.includes('gravel') ||
      surface.includes('dirt') ||
      surface.includes('sand') ||
      surface.includes('mud');
    const isToll = String(r.toll ?? '').toLowerCase() === 'yes';
    const isFerry = highway === 'ferry';
    const isMotorway = highway === 'motorway' || highway === 'motorway_link';

    const mode =
      prefs.vehicle === 'pedestrian'
        ? 'both'
        : parseOnewayMode(
            r.oneway ? String(r.oneway) : null,
            highway,
            r.junction ? String(r.junction) : null
          );

    const common = {
      wayId,
      distM,
      durationS,
      highway,
      name: r.name ? String(r.name) : null,
      ref: r.ref ? String(r.ref) : null,
      destination: r.destination ? String(r.destination) : null,
      maxspeedKmh: effectiveSpeedKmh,
      postedMaxspeed: parsedSpd.posted,
      isToll,
      isFerry,
      isUnpaved,
      isMotorway,
    };

    if (mode === 'forward' || mode === 'both') {
      pushEdge(fromId, { ...common, toNodeId: toId, toLat, toLon });
    }
    if (mode === 'reverse' || mode === 'both') {
      pushEdge(toId, { ...common, toNodeId: fromId, toLat: fromLat, toLon: fromLon });
    }
    segmentCount++;
  }

  const noTurns = new Map<string, Set<number>>();
  const onlyTurns = new Map<string, Set<number>>();
  let restrictionCount = 0;

  if (prefs.vehicle !== 'pedestrian') {
    const rRows = execRows(
      db,
      `SELECT restriction_type, from_way_id, via_node_id, to_way_id, except_modes
       FROM turn_restrictions
       WHERE via_node_id IS NOT NULL
         AND from_way_id IS NOT NULL
         AND to_way_id IS NOT NULL`
    );
    for (const r of rRows) {
      const viaNodeId = Number(r.via_node_id);
      if (!nodes.has(viaNodeId)) continue;
      const fromWayId = Number(r.from_way_id);
      const toWayId = Number(r.to_way_id);
      if (!wayIdsInGraph.has(fromWayId) && !wayIdsInGraph.has(toWayId)) continue;

      const exc = String(r.except_modes ?? '').toLowerCase();
      if (prefs.vehicle === 'bicycle' && exc.includes('bicycle')) continue;
      if ((prefs.vehicle === 'car' || prefs.vehicle === 'motorcycle') && (exc.includes('motorcar') || exc.includes('motor_vehicle'))) {
        continue;
      }
      const key = `${fromWayId}:${viaNodeId}`;
      const rt = String(r.restriction_type ?? '').toLowerCase();
      if (rt.startsWith('no_')) {
        let set = noTurns.get(key);
        if (!set) {
          set = new Set();
          noTurns.set(key, set);
        }
        set.add(toWayId);
        restrictionCount++;
      } else if (rt.startsWith('only_')) {
        let set = onlyTurns.get(key);
        if (!set) {
          set = new Set();
          onlyTurns.set(key, set);
        }
        set.add(toWayId);
        restrictionCount++;
      }
    }
  }

  return { adj, nodes, noTurns, onlyTurns, segmentCount, restrictionCount };
}

function findNearestNode(
  nodes: Map<number, GeoPoint>,
  adj: Map<number, AdjEdge[]>,
  target: GeoPoint,
  maxDistM = 1500
): { nodeId: number; point: GeoPoint; distM: number } | null {
  let best: { nodeId: number; point: GeoPoint; distM: number } | null = null;
  for (const [id, c] of nodes.entries()) {
    if (!adj.has(id)) continue;
    const d = haversineMeters(target, c);
    if (d <= maxDistM && (!best || d < best.distM)) {
      best = { nodeId: id, point: c, distM: d };
    }
  }
  return best;
}

function findNearestNodes(
  nodes: Map<number, GeoPoint>,
  adj: Map<number, AdjEdge[]>,
  target: GeoPoint,
  maxDistM = 1500,
  limit = 5
): Array<{ nodeId: number; point: GeoPoint; distM: number }> {
  const cands: Array<{ nodeId: number; point: GeoPoint; distM: number }> = [];
  for (const [id, c] of nodes.entries()) {
    if (!adj.has(id)) continue;
    const d = haversineMeters(target, c);
    if (d <= maxDistM) {
      cands.push({ nodeId: id, point: c, distM: d });
    }
  }
  cands.sort((a, b) => a.distM - b.distM);
  return cands.slice(0, limit);
}

function runStateAStar(params: {
  graph: Subgraph;
  startNodeId: number;
  endNodeId: number;
  prefs: RoutingPreferences;
  initialPrevWayId?: number;
  penalizedEdges?: Set<string>;
  maxStates?: number;
  mode?: 'balanced' | 'shortest';
}): {
  found: boolean;
  distanceM: number;
  durationS: number;
  nodeIds: number[];
  edges: AdjEdge[];
  coordinates: Array<[number, number]>;
  hasToll: boolean;
  hasFerry: boolean;
  restrictionsBlockedCount: number;
} {
  const { graph, startNodeId, endNodeId, prefs } = params;
  const mode = params.mode ?? 'balanced';
  const maxStates = params.maxStates ?? 120_000;
  const destCoord = graph.nodes.get(endNodeId);
  const startCoord = graph.nodes.get(startNodeId);
  if (!destCoord || !startCoord) {
    return {
      found: false,
      distanceM: 0,
      durationS: 0,
      nodeIds: [],
      edges: [],
      coordinates: [],
      hasToll: false,
      hasFerry: false,
      restrictionsBlockedCount: 0,
    };
  }

  const maxSpeedMs =
    mode === 'shortest'
      ? 1.0
      : prefs.vehicle === 'pedestrian'
        ? 1.5
        : prefs.vehicle === 'bicycle'
          ? 5.5
          : (200 * 1.60934) / 3.6;
  const startKey = `${params.initialPrevWayId ?? 0}:${startNodeId}`;
  const open = new MinHeap();
  const gScore = new Map<string, number>();
  const distScore = new Map<string, number>();
  const realSecScore = new Map<string, number>();
  const cameFrom = new Map<string, { prevKey: string | null; nodeId: number; viaEdge: AdjEdge | null }>();

  gScore.set(startKey, 0);
  distScore.set(startKey, 0);
  realSecScore.set(startKey, 0);
  cameFrom.set(startKey, { prevKey: null, nodeId: startNodeId, viaEdge: null });
  open.push({
    stateKey: startKey,
    nodeId: startNodeId,
    prevWayId: params.initialPrevWayId ?? 0,
    g: 0,
    f: haversineMeters(startCoord, destCoord) / maxSpeedMs,
  });

  let expandedStates = 0;
  let restrictionsBlockedCount = 0;

  while (open.size > 0 && expandedStates < maxStates) {
    const curr = open.pop()!;
    const bestG = gScore.get(curr.stateKey);
    if (bestG === undefined || curr.g > bestG + 1e-6) continue;
    expandedStates++;

    if (curr.nodeId === endNodeId) {
      const nodeIds: number[] = [];
      const edges: AdjEdge[] = [];
      const coordinates: Array<[number, number]> = [];
      let hasToll = false;
      let hasFerry = false;
      let traceKey: string | null = curr.stateKey;
      while (traceKey) {
        const step = cameFrom.get(traceKey);
        if (!step) break;
        nodeIds.push(step.nodeId);
        const nc = graph.nodes.get(step.nodeId)!;
        coordinates.push([nc.lon, nc.lat]);
        if (step.viaEdge) {
          edges.push(step.viaEdge);
          if (step.viaEdge.isToll) hasToll = true;
          if (step.viaEdge.isFerry) hasFerry = true;
        }
        traceKey = step.prevKey;
      }
      nodeIds.reverse();
      edges.reverse();
      coordinates.reverse();
      return {
        found: true,
        distanceM: Math.round((distScore.get(curr.stateKey) ?? 0) * 10) / 10,
        durationS: Math.round((realSecScore.get(curr.stateKey) ?? 0) * 10) / 10,
        nodeIds,
        edges,
        coordinates,
        hasToll,
        hasFerry,
        restrictionsBlockedCount,
      };
    }

    const outEdges = graph.adj.get(curr.nodeId);
    if (!outEdges) continue;
    const rKey = `${curr.prevWayId}:${curr.nodeId}`;
    const forbidden = curr.prevWayId !== 0 ? graph.noTurns.get(rKey) : undefined;
    const onlyAllowed = curr.prevWayId !== 0 ? graph.onlyTurns.get(rKey) : undefined;

    const prevStep = cameFrom.get(curr.stateKey);
    const currCoord = graph.nodes.get(curr.nodeId);
    const prevCoord = prevStep?.prevKey ? graph.nodes.get(cameFrom.get(prevStep.prevKey)?.nodeId ?? -1) : undefined;
    const inBearing = prevCoord && currCoord ? bearingDeg(prevCoord, currCoord) : null;

    for (const edge of outEdges) {
      if (curr.prevWayId !== 0) {
        if (forbidden && forbidden.has(edge.wayId)) {
          restrictionsBlockedCount++;
          continue;
        }
        if (onlyAllowed && onlyAllowed.size > 0 && !onlyAllowed.has(edge.wayId)) {
          restrictionsBlockedCount++;
          continue;
        }
      }
      let cost: number;
      if (mode === 'shortest') {
        cost = edge.distM * (edge.maxspeedKmh <= 16 ? 1.2 : 1.0);
      } else {
        const motorwayAccessPenalty = edge.isMotorway ? 35 : 0;
        const distPenalty = (prefs.vehicle === 'car' || prefs.vehicle === 'motorcycle') ? edge.distM * 0.024 : 0;
        cost = edge.durationS + motorwayAccessPenalty + distPenalty;
      }
      if (inBearing !== null && currCoord) {
        const outBearing = bearingDeg(currCoord, { lat: edge.toLat, lon: edge.toLon });
        const turnDeg = Math.abs(angleDeltaDeg(inBearing, outBearing));
        if (turnDeg >= 132) {
          cost += mode === 'shortest' ? 45.0 : 14.0;
        } else if (turnDeg >= 48) {
          cost += mode === 'shortest' ? 12.0 : 3.5;
        }
      }
      if (prefs.avoidTolls && edge.isToll) cost *= 8;
      if (prefs.avoidFerries && edge.isFerry) cost *= 12;
      if (prefs.avoidUnpaved && edge.isUnpaved) cost *= 5;
      if (prefs.avoidMotorways && edge.isMotorway) cost *= 6;
      if (params.penalizedEdges?.has(`${curr.nodeId}:${edge.toNodeId}`)) cost *= 3.2;

      const nextKey = `${edge.wayId}:${edge.toNodeId}`;
      const tentativeG = curr.g + cost;
      const prevBest = gScore.get(nextKey);
      if (prevBest === undefined || tentativeG < prevBest) {
        gScore.set(nextKey, tentativeG);
        distScore.set(nextKey, (distScore.get(curr.stateKey) ?? 0) + edge.distM);
        realSecScore.set(nextKey, (realSecScore.get(curr.stateKey) ?? 0) + edge.durationS);
        cameFrom.set(nextKey, { prevKey: curr.stateKey, nodeId: edge.toNodeId, viaEdge: edge });
        const h = haversineMeters({ lat: edge.toLat, lon: edge.toLon }, destCoord) / maxSpeedMs;
        open.push({
          stateKey: nextKey,
          nodeId: edge.toNodeId,
          prevWayId: edge.wayId,
          g: tentativeG,
          f: tentativeG + h,
        });
      }
    }
  }

  return {
    found: false,
    distanceM: 0,
    durationS: 0,
    nodeIds: [],
    edges: [],
    coordinates: [],
    hasToll: false,
    hasFerry: false,
    restrictionsBlockedCount,
  };
}

function buildManeuvers(
  nodeIds: number[],
  edges: AdjEdge[],
  nodes: Map<number, GeoPoint>
): RouteManeuver[] {
  const maneuvers: RouteManeuver[] = [];
  if (nodeIds.length === 0) return maneuvers;
  const firstPt = nodes.get(nodeIds[0])!;
  if (edges.length === 0 || nodeIds.length < 2) {
    maneuvers.push({
      id: 'm-0',
      type: 'depart',
      streetName: '',
      distanceMeters: 0,
      durationSeconds: 0,
      location: firstPt,
      coordinateIndex: 0,
    });
    maneuvers.push({
      id: 'm-1',
      type: 'arrive',
      streetName: '',
      distanceMeters: 0,
      durationSeconds: 0,
      location: nodes.get(nodeIds[nodeIds.length - 1]) ?? firstPt,
      coordinateIndex: Math.max(0, nodeIds.length - 1),
    });
    return maneuvers;
  }

  let currentStreet = edges[0].name || edges[0].ref || '';
  let accumDist = 0;
  let accumSec = 0;

  maneuvers.push({
    id: 'm-0',
    type: 'depart',
    streetName: currentStreet,
    ...(edges[0].ref ? { roadRef: edges[0].ref } : {}),
    ...(edges[0].destination
      ? { destinations: edges[0].destination.split(/[;,]/).map((d) => d.trim()).filter(Boolean).slice(0, 2) }
      : {}),
    ...(edges[0].postedMaxspeed ? { postedMaxspeedKmh: edges[0].postedMaxspeed } : {}),
    distanceMeters: 0,
    durationSeconds: 0,
    location: firstPt,
    coordinateIndex: 0,
  });

  for (let i = 0; i < edges.length - 1; i++) {
    const e = edges[i];
    const next = edges[i + 1];
    accumDist += e.distM;
    accumSec += e.durationS;

    const a = nodes.get(nodeIds[i]);
    const b = nodes.get(nodeIds[i + 1]);
    const c = nodes.get(nodeIds[i + 2]);
    if (!a || !b || !c) continue;

    const turn = classifyTurnLocal(angleDeltaDeg(bearingDeg(a, b), bearingDeg(b, c)));
    const nextLabel = next.name || next.ref || '';
    const streetChanged = nextLabel !== currentStreet && Boolean(nextLabel);
    const leavingMw = e.isMotorway && !next.isMotorway;
    const enteringMw = !e.isMotorway && next.isMotorway;
    const finalType: RouteManeuver['type'] = leavingMw ? 'off-ramp' : enteringMw ? 'on-ramp' : turn;

    if ((finalType !== 'straight' && accumDist > 25) || (streetChanged && accumDist > 120)) {
      maneuvers[maneuvers.length - 1].distanceMeters = Math.round(accumDist);
      maneuvers[maneuvers.length - 1].durationSeconds = Math.round(accumSec);
      maneuvers.push({
        id: `m-${maneuvers.length}`,
        type: finalType,
        streetName: nextLabel || currentStreet,
        ...(next.ref ? { roadRef: next.ref } : {}),
        ...(next.destination
          ? { destinations: next.destination.split(/[;,]/).map((d) => d.trim()).filter(Boolean).slice(0, 2) }
          : {}),
        ...(next.postedMaxspeed ? { postedMaxspeedKmh: next.postedMaxspeed } : {}),
        isJunction: finalType === 'off-ramp' || finalType === 'on-ramp',
        distanceMeters: 0,
        durationSeconds: 0,
        location: b,
        coordinateIndex: i + 1,
      });
      currentStreet = nextLabel || currentStreet;
      accumDist = 0;
      accumSec = 0;
    }
  }

  const last = edges[edges.length - 1];
  accumDist += last.distM;
  accumSec += last.durationS;
  maneuvers[maneuvers.length - 1].distanceMeters = Math.round(accumDist);
  maneuvers[maneuvers.length - 1].durationSeconds = Math.round(accumSec);

  maneuvers.push({
    id: `m-${maneuvers.length}`,
    type: 'arrive',
    streetName: '',
    distanceMeters: 0,
    durationSeconds: 0,
    location: nodes.get(nodeIds[nodeIds.length - 1]) ?? firstPt,
    coordinateIndex: nodeIds.length - 1,
  });

  return maneuvers;
}

async function computeLocalRoutes(req: LocalSqliteRouteRequest): Promise<RouteOption[] | null> {
  const pool = await getPoolUtil();
  const candidates = new Set<string>(openDbs.keys());
  if (pool) {
    for (const vfsName of pool.getFileNames()) {
      const rid = regionIdFromVfsName(vfsName);
      if (rid) candidates.add(rid);
    }
  }

  const filterIds = req.activeRegionIds && req.activeRegionIds.length > 0 ? new Set(req.activeRegionIds) : null;
  const activeIds = Array.from(candidates).filter((id) => !filterIds || filterIds.has(id));
  if (activeIds.length === 0) return null;

  const tripDistM = haversineMeters(req.origin, req.destination);
  const useHierarchical = false;
  const paddings = [0.035, 0.08, 0.16];
  for (const regionId of activeIds) {
    const db = openDbForRegion(regionId, pool);
    if (!db) continue;

    for (const pad of paddings) {
      const minLat = Math.min(req.origin.lat, req.destination.lat) - pad;
      const maxLat = Math.max(req.origin.lat, req.destination.lat) + pad;
      const minLon = Math.min(req.origin.lon, req.destination.lon) - pad * 1.4;
      const maxLon = Math.max(req.origin.lon, req.destination.lon) + pad * 1.4;

      let graph = loadSubgraph(
        db,
        minLat,
        maxLat,
        minLon,
        maxLon,
        req.preferences
      );
      if (graph.segmentCount === 0) continue;

      const sCands = findNearestNodes(graph.nodes, graph.adj, req.origin, 1500, 4);
      const eCands = findNearestNodes(graph.nodes, graph.adj, req.destination, 2500, 4);
      if (sCands.length === 0 || eCands.length === 0) continue;

      let chosenStart = sCands[0];
      let chosenEnd = eCands[0];
      let res: ReturnType<typeof runStateAStar> | null = null;
      let bestScore = Infinity;

      const pairs: Array<{ s: typeof sCands[number]; e: typeof eCands[number]; snapSum: number }> = [];
      for (const s of sCands) {
        for (const e of eCands) {
          pairs.push({ s, e, snapSum: s.distM + e.distM });
        }
      }
      pairs.sort((a, b) => a.snapSum - b.snapSum);

      for (const pair of pairs) {
        const candidateRes = runStateAStar({
          graph,
          startNodeId: pair.s.nodeId,
          endNodeId: pair.e.nodeId,
          prefs: req.preferences,
          maxStates: useHierarchical ? 180_000 : 120_000,
          mode: 'balanced',
        });
        if (candidateRes.found) {
          const score = candidateRes.durationS + candidateRes.distanceM * 0.025 + pair.snapSum / 3.5;
          if (score < bestScore) {
            bestScore = score;
            res = candidateRes;
            chosenStart = pair.s;
            chosenEnd = pair.e;
          }
        }
      }

      if ((!res || !res.found) && useHierarchical && pad === paddings[paddings.length - 1] && tripDistM <= 45_000) {
        // Fallback to full street graph if arterial corridor was disconnected
        graph = loadSubgraph(db, minLat, maxLat, minLon, maxLon, req.preferences);
        const fsNode = findNearestNode(graph.nodes, graph.adj, req.origin, 1500);
        const feNode = findNearestNode(graph.nodes, graph.adj, req.destination, 2500);
        if (fsNode && feNode) {
          chosenStart = fsNode;
          chosenEnd = feNode;
          res = runStateAStar({ graph, startNodeId: fsNode.nodeId, endNodeId: feNode.nodeId, prefs: req.preferences, mode: 'balanced' });
        }
      }
      if (!res || !res.found) continue;

      let primaryRes = res;
      let altRes: typeof res | null = null;
      const shortRes = runStateAStar({
        graph,
        startNodeId: chosenStart.nodeId,
        endNodeId: chosenEnd.nodeId,
        prefs: req.preferences,
        maxStates: useHierarchical ? 140_000 : 100_000,
        mode: 'shortest',
      });
      if (
        shortRes.found &&
        shortRes.distanceM <= res.distanceM * 0.90 &&
        res.distanceM - shortRes.distanceM >= 300 &&
        shortRes.durationS <= res.durationS * 1.45 + 180
      ) {
        primaryRes = shortRes;
        altRes = res;
      } else if (shortRes.found && Math.abs(shortRes.distanceM - res.distanceM) > 200) {
        altRes = shortRes;
      }

      const summary =
        primaryRes.edges.find((e) => e.name)?.name ||
        primaryRes.edges.find((e) => e.ref)?.ref ||
        'Local SQLite Route';
      const primary: RouteOption = {
        id: `sqlite-primary-${regionId}`,
        summary,
        coordinates: primaryRes.coordinates,
        distanceMeters: primaryRes.distanceM,
        durationSeconds: primaryRes.durationS,
        maneuvers: buildManeuvers(primaryRes.nodeIds, primaryRes.edges, graph.nodes),
        engine: 'offline-graph',
        isPrimary: true,
        hasToll: primaryRes.hasToll,
        hasFerry: primaryRes.hasFerry,
      };
      const out: RouteOption[] = [primary];

      if (!altRes && primaryRes.nodeIds.length >= 4) {
        const penalized = new Set<string>();
        for (let i = 0; i < primaryRes.nodeIds.length - 1; i++) {
          penalized.add(`${primaryRes.nodeIds[i]}:${primaryRes.nodeIds[i + 1]}`);
        }
        const candAlt = runStateAStar({
          graph,
          startNodeId: chosenStart.nodeId,
          endNodeId: chosenEnd.nodeId,
          prefs: req.preferences,
          penalizedEdges: penalized,
          maxStates: 80_000,
        });
        if (candAlt.found) altRes = candAlt;
      }

      if (altRes && altRes.found && Math.abs(altRes.distanceM - primaryRes.distanceM) > 120) {
        out.push({
          id: `sqlite-alt-${regionId}`,
          summary: altRes.edges.find((e) => e.name)?.name || 'Alternative SQLite Route',
          coordinates: altRes.coordinates,
          distanceMeters: altRes.distanceM,
          durationSeconds: altRes.durationS,
          maneuvers: buildManeuvers(altRes.nodeIds, altRes.edges, graph.nodes),
          engine: 'offline-graph',
          isPrimary: false,
          hasToll: altRes.hasToll,
          hasFerry: altRes.hasFerry,
        });
      }

      return out;
    }
  }

  return null;
}

async function verifyRoutingOnDevice(regionId: string): Promise<LocalSqliteRoutingVerification> {
  const pool = await getPoolUtil();
  const db = openDbForRegion(regionId, pool);
  if (!db) {
    throw new Error(`No local SQLite database installed for ${regionId}`);
  }
  const carPrefs: RoutingPreferences = {
    vehicle: 'car',
    avoidTolls: false,
    avoidFerries: false,
    avoidUnpaved: false,
    avoidMotorways: false,
  };

  const owRows = execRows(
    db,
    `SELECT s.osm_way_id, s.from_osm_node_id, s.to_osm_node_id, s.from_lat, s.from_lon, s.to_lat, s.to_lon, s.dist_m, w.name
     FROM road_segments s
     JOIN road_ways w ON w.osm_way_id = s.osm_way_id
     WHERE w.oneway = 'yes'
       AND w.highway IN ('primary', 'secondary', 'tertiary', 'residential')
       AND s.dist_m BETWEEN 30 AND 120
     LIMIT 1`
  );
  let onewayTest: LocalSqliteRoutingVerification['onewayTest'] = {
    tested: false,
    passed: false,
    error: 'No suitable oneway segment found.',
  };
  if (owRows[0]) {
    const ow = owRows[0];
    const fromLat = Number(ow.from_lat);
    const fromLon = Number(ow.from_lon);
    const toLat = Number(ow.to_lat);
    const toLon = Number(ow.to_lon);
    const fromNodeId = Number(ow.from_osm_node_id);
    const toNodeId = Number(ow.to_osm_node_id);
    const g = loadSubgraph(
      db,
      Math.min(fromLat, toLat) - 0.015,
      Math.max(fromLat, toLat) + 0.015,
      Math.min(fromLon, toLon) - 0.02,
      Math.max(fromLon, toLon) + 0.02,
      carPrefs
    );
    const fwd = runStateAStar({ graph: g, startNodeId: fromNodeId, endNodeId: toNodeId, prefs: carPrefs });
    const rev = runStateAStar({ graph: g, startNodeId: toNodeId, endNodeId: fromNodeId, prefs: carPrefs });
    const reverseUsedWrongWay =
      rev.found && rev.nodeIds.length === 2 && rev.nodeIds[0] === toNodeId && rev.nodeIds[1] === fromNodeId;
    const reverseDetourOrBlocked = !rev.found || rev.distanceM > fwd.distanceM + 5;
    onewayTest = {
      tested: true,
      passed: fwd.found && !reverseUsedWrongWay && reverseDetourOrBlocked,
      wayId: Number(ow.osm_way_id),
      streetName: ow.name ? String(ow.name) : null,
      forwardDirectDistM: fwd.distanceM,
      reverseDetourOrBlocked,
      reverseDistM: rev.found ? rev.distanceM : null,
      reverseUsedWrongWay,
    };
  }

  const trRows = execRows(
    db,
    `SELECT r.restriction_type, r.from_way_id, r.via_node_id, r.to_way_id
     FROM turn_restrictions r
     JOIN road_ways wf ON wf.osm_way_id = r.from_way_id
     JOIN road_ways wt ON wt.osm_way_id = r.to_way_id
     WHERE r.via_node_id IS NOT NULL
       AND r.restriction_type IN ('no_left_turn', 'no_right_turn', 'no_straight_on', 'no_u_turn')
       AND (r.except_modes IS NULL OR (r.except_modes NOT LIKE '%motorcar%' AND r.except_modes NOT LIKE '%motor_vehicle%'))
     LIMIT 25`
  );
  let restrictionTest: LocalSqliteRoutingVerification['restrictionTest'] = {
    tested: false,
    passed: false,
    error: 'No testable node-via restriction found.',
  };
  for (const tr of trRows) {
    const fromWayId = Number(tr.from_way_id);
    const viaNodeId = Number(tr.via_node_id);
    const toWayId = Number(tr.to_way_id);
    const viaSegRows = execRows(
      db,
      `SELECT from_osm_node_id, to_osm_node_id, from_lat, from_lon, to_lat, to_lon
       FROM road_segments WHERE osm_way_id = ? AND (from_osm_node_id = ? OR to_osm_node_id = ?) LIMIT 1`,
      [fromWayId, viaNodeId, viaNodeId]
    );
    const toSegRows = execRows(
      db,
      `SELECT from_osm_node_id, to_osm_node_id, from_lat, from_lon, to_lat, to_lon
       FROM road_segments WHERE osm_way_id = ? AND (from_osm_node_id = ? OR to_osm_node_id = ?) LIMIT 1`,
      [toWayId, viaNodeId, viaNodeId]
    );
    if (!viaSegRows[0] || !toSegRows[0]) continue;
    const vs = viaSegRows[0];
    const ts = toSegRows[0];
    const viaLat = Number(vs.from_osm_node_id) === viaNodeId ? Number(vs.from_lat) : Number(vs.to_lat);
    const viaLon = Number(vs.from_osm_node_id) === viaNodeId ? Number(vs.from_lon) : Number(vs.to_lon);
    const targetNodeId =
      Number(ts.from_osm_node_id) === viaNodeId ? Number(ts.to_osm_node_id) : Number(ts.from_osm_node_id);

    const g = loadSubgraph(db, viaLat - 0.015, viaLat + 0.015, viaLon - 0.02, viaLon + 0.02, carPrefs);
    if (!g.nodes.has(viaNodeId) || !g.nodes.has(targetNodeId)) continue;

    const res = runStateAStar({
      graph: g,
      startNodeId: viaNodeId,
      endNodeId: targetNodeId,
      prefs: carPrefs,
      initialPrevWayId: fromWayId,
      maxStates: 40_000,
    });
    const executedForbiddenTransition =
      res.found && res.nodeIds.length === 2 && res.nodeIds[0] === viaNodeId && res.nodeIds[1] === targetNodeId;
    if (res.restrictionsBlockedCount > 0 || !executedForbiddenTransition) {
      restrictionTest = {
        tested: true,
        passed: !executedForbiddenTransition,
        restrictionType: String(tr.restriction_type ?? ''),
        fromWayId,
        viaNodeId,
        forbiddenToWayId: toWayId,
        routeFound: res.found,
        routeDistM: res.found ? res.distanceM : null,
        blockedCountDuringSearch: res.restrictionsBlockedCount,
        executedForbiddenTransition,
      };
      if (res.restrictionsBlockedCount > 0) break;
    }
  }

  return { regionId, onewayTest, restrictionTest };
}

export interface LocalSqliteIntegrityVerification {
  ok: boolean;
  quickCheckOk: boolean;
  tablesOk: boolean;
  indexesOk: boolean;
  fts5Ok: boolean;
  addressesCount: number;
  poisCount: number;
  placesCount: number;
  roadWaysCount: number;
  roadSegmentsCount: number;
  turnRestrictionsCount: number;
  failureReasons: string[];
}

async function verifyLocalSqliteIntegrity(regionId: string): Promise<LocalSqliteIntegrityVerification> {
  const pool = await getPoolUtil();
  const db = openDbForRegion(regionId, pool);
  const failureReasons: string[] = [];
  if (!db) {
    return {
      ok: false,
      quickCheckOk: false,
      tablesOk: false,
      indexesOk: false,
      fts5Ok: false,
      addressesCount: 0,
      poisCount: 0,
      placesCount: 0,
      roadWaysCount: 0,
      roadSegmentsCount: 0,
      turnRestrictionsCount: 0,
      failureReasons: [`SQLite database for region ${regionId} is not installed or could not be opened`],
    };
  }

  let quickCheckOk = false;
  try {
    const qc = execRows(db, 'PRAGMA quick_check(1)');
    const res = String(qc[0]?.res ?? qc[0]?.['quick_check'] ?? '');
    quickCheckOk = res.toLowerCase() === 'ok';
    if (!quickCheckOk) {
      failureReasons.push(`PRAGMA quick_check failed: ${res}`);
    }
  } catch (err) {
    failureReasons.push(`PRAGMA quick_check error: ${err instanceof Error ? err.message : String(err)}`);
  }

  const requiredTables = ['addresses', 'pois', 'places', 'road_ways', 'road_segments', 'turn_restrictions'];
  const tablesSeen = new Set<string>();
  db.exec({
    sql: `SELECT name FROM sqlite_master WHERE type = 'table'`,
    rowMode: 'array',
    callback: (row: SqlValue[]) => {
      if (typeof row[0] === 'string') tablesSeen.add(row[0]);
    },
  });
  const missingTables = requiredTables.filter((t) => !tablesSeen.has(t));
  const tablesOk = missingTables.length === 0;
  if (!tablesOk) {
    failureReasons.push(`Missing required SQLite tables: ${missingTables.join(', ')}`);
  }

  const indexesSeen = new Set<string>();
  db.exec({
    sql: `SELECT name FROM sqlite_master WHERE type = 'index'`,
    rowMode: 'array',
    callback: (row: SqlValue[]) => {
      if (typeof row[0] === 'string') indexesSeen.add(row[0]);
    },
  });
  const indexesOk = indexesSeen.has('idx_road_segments_latlon') || indexesSeen.has('idx_road_segments_way');
  if (!indexesOk) {
    failureReasons.push('Missing essential spatial road segment indexes.');
  }

  const schema = dbSchemas.get(regionId) ?? detectSchema(db);
  const fts5Ok = schema.hasPlacesFts || schema.hasAddressesFts || schema.hasPoisFts || schema.hasLegacySearchFts;
  if (!fts5Ok) {
    failureReasons.push('Missing required FTS5 search virtual tables.');
  }

  const addressesCount = queryScalarInt(db, 'SELECT COUNT(*) FROM addresses');
  const poisCount = queryScalarInt(db, 'SELECT COUNT(*) FROM pois');
  const placesCount = queryScalarInt(db, 'SELECT COUNT(*) FROM places');
  const roadWaysCount = queryScalarInt(db, 'SELECT COUNT(*) FROM road_ways');
  const roadSegmentsCount = queryScalarInt(db, 'SELECT COUNT(*) FROM road_segments');
  const turnRestrictionsCount = queryScalarInt(db, 'SELECT COUNT(*) FROM turn_restrictions');

  if (roadWaysCount === 0 || roadSegmentsCount === 0) {
    failureReasons.push('SQLite database contains zero road ways or segments.');
  }

  const ok = failureReasons.length === 0 && quickCheckOk && tablesOk && fts5Ok;
  return {
    ok,
    quickCheckOk,
    tablesOk,
    indexesOk,
    fts5Ok,
    addressesCount,
    poisCount,
    placesCount,
    roadWaysCount,
    roadSegmentsCount,
    turnRestrictionsCount,
    failureReasons,
  };
}

// ---------------------------------------------------------------------------
// Worker RPC Message Handler
// ---------------------------------------------------------------------------

const workerSelf = self as unknown as {
  onmessage: ((event: MessageEvent<{ id: number; type: string; payload?: any }>) => void) | null;
  postMessage: (message: unknown) => void;
};

workerSelf.onmessage = async (event: MessageEvent<{ id: number; type: string; payload?: any }>) => {
  const { id, type, payload } = event.data;
  try {
    let result: unknown;
    switch (type) {
      case 'import':
        result = await importDatabaseFromSource({
          ...payload,
          onProgress: (writtenBytes: number, totalBytes: number) => {
            workerSelf.postMessage({
              id,
              progress: { writtenBytes, totalBytes },
            });
          },
        });
        break;
      case 'list':
        result = await listInstalledDatabases();
        break;
      case 'delete':
        result = await deleteInstalledDatabase(String(payload.regionId));
        break;
      case 'search':
        result = await runSearchAcrossDbs(payload as LocalSqliteSearchRequest);
        break;
      case 'route':
        result = await computeLocalRoutes(payload as LocalSqliteRouteRequest);
        break;
      case 'verifyRouting':
        result = await verifyRoutingOnDevice(String(payload.regionId));
        break;
      case 'verifySqlite':
        result = await verifyLocalSqliteIntegrity(String(payload.regionId));
        break;
      default:
        throw new Error(`Unknown worker command: ${type}`);
    }
    workerSelf.postMessage({ id, ok: true, result });
  } catch (err) {
    workerSelf.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
