import sqlite3InitModule, {
  type Database,
  type SAHPoolUtil,
  type Sqlite3Static,
} from '@sqlite.org/sqlite-wasm';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import type { BBox, GeoPoint, PlaceResult } from '../../types/navigation';
import { haversineMeters } from '../../utils/geo';
import { normalizeLibrescootName } from './librescootCatalog';

const POOL_DIR = '.achour-mbtiles-pool';
const IDB_NAME = 'achour_librescoot_resumable_v1';
const IDB_VERSION = 1;
const STORE_CHUNKS = 'chunks';

const MAX_IN_MEMORY_BYTES = 180 * 1024 * 1024;
const STREAM_SLICE_BYTES = 2 * 1024 * 1024;

export interface LocalMbtilesSummary {
  regionId: string;
  fileName: string;
  name: string;
  version: string;
  bounds: BBox;
  center: [number, number];
  minZoom: number;
  maxZoom: number;
  vectorLayers: string[];
  tileCount: number;
  placesCount: number;
  streetsCount: number;
  postcodesCount: number;
  hasGeocodingTables: boolean;
  storageBackend: 'opfs-sahpool' | 'memory';
}

export type MbtilesTileEncoding = 'empty' | 'gzip' | 'zlib' | 'zstd' | 'raw-pbf';

export interface SampledTileCheckResult {
  zoom: number;
  column: number;
  tmsRow: number;
  encoding: MbtilesTileEncoding;
  magicHex: string;
  rawBytes: number;
  decodedBytes: number;
  isEmptyTile: boolean;
  parsedOk: boolean;
  layers: Record<string, number>;
  featureCount: number;
  error?: string;
}

export interface LocalMbtilesIntegrityReport {
  regionId: string;
  ok: boolean;
  quickCheckOk: boolean;
  tablesOk: boolean;
  tileCount: number;
  minZoom: number;
  maxZoom: number;
  boundsValid: boolean;
  sampleTileOk: boolean;
  detectedEncoding: MbtilesTileEncoding | 'mixed' | 'unknown';
  sampledTiles: SampledTileCheckResult[];
  validNonEmptySamples: number;
  emptySamples: number;
  placesCount: number;
  streetsCount: number;
  failureReasons: string[];
}

interface ParsedAddressQuery {
  raw: string;
  norm: string;
  streetNorm: string;
  houseNumber: string;
  postcode: string;
  cityNorm: string;
}

let sqlite3Promise: Promise<Sqlite3Static> | null = null;
let poolPromise: Promise<SAHPoolUtil | null> | null = null;
const openDbs = new Map<string, Database>();
const dbBackends = new Map<string, 'opfs-sahpool' | 'memory'>();
const dbSummaries = new Map<string, LocalMbtilesSummary>();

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
        console.warn('[LocalMBTiles] OPFS SAHPool unavailable, falling back to in-memory for small files:', err);
        poolPromise = null;
        return null;
      }
    })();
  }
  return poolPromise;
}

function toVfsFileName(regionId: string): string {
  const safe = regionId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `/${safe}.mbtiles`;
}

function regionIdFromVfsName(vfsName: string): string | null {
  const base = vfsName.startsWith('/') ? vfsName.slice(1) : vfsName;
  if (!base.endsWith('.mbtiles')) return null;
  return base.slice(0, -'.mbtiles'.length);
}

function checkSqliteHeader(bytes: Uint8Array): boolean {
  const magic = 'SQLite format 3\0';
  if (bytes.byteLength < magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic.charCodeAt(i)) return false;
  }
  return true;
}

function openResumableIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        db.createObjectStore(STORE_CHUNKS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open Librescoot chunk IndexedDB'));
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

function cloneBlobBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) {
    const copy = new Uint8Array(value.byteLength);
    copy.set(value);
    return copy;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value.slice(0));
  }
  return null;
}

function getMagicHex(bytes: Uint8Array, maxBytes = 4): string {
  const len = Math.min(bytes.byteLength, maxBytes);
  let hex = '';
  for (let i = 0; i < len; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex || 'none';
}

function detectTileEncoding(bytes: Uint8Array): MbtilesTileEncoding {
  if (bytes.byteLength === 0) return 'empty';
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return 'gzip';
  if (bytes.byteLength >= 2 && bytes[0] === 0x78 && (bytes[1] === 0x01 || bytes[1] === 0x5e || bytes[1] === 0x9c || bytes[1] === 0xda)) {
    return 'zlib';
  }
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x28 &&
    bytes[1] === 0xb5 &&
    bytes[2] === 0x2f &&
    bytes[3] === 0xfd
  ) {
    return 'zstd';
  }
  return 'raw-pbf';
}

async function decompressTileBytes(
  bytes: Uint8Array
): Promise<{ encoding: MbtilesTileEncoding; data: ArrayBuffer }> {
  const encoding = detectTileEncoding(bytes);
  if (encoding === 'empty') {
    return { encoding, data: new ArrayBuffer(0) };
  }
  if (encoding === 'gzip') {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Gzip DecompressionStream is unavailable in this runtime.');
    }
    const ds = new DecompressionStream('gzip');
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const stream = new Blob([copy]).stream().pipeThrough(ds);
    return { encoding, data: await new Response(stream).arrayBuffer() };
  }
  if (encoding === 'zlib') {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Deflate DecompressionStream is unavailable in this runtime.');
    }
    const ds = new DecompressionStream('deflate');
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const stream = new Blob([copy]).stream().pipeThrough(ds);
    return { encoding, data: await new Response(stream).arrayBuffer() };
  }
  if (encoding === 'zstd') {
    throw new Error(`Unsupported Zstd-compressed tile_data (magic=${getMagicHex(bytes)}).`);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return { encoding: 'raw-pbf', data: copy.buffer };
}

async function inspectVectorTile(
  bytes: Uint8Array,
  zoom: number,
  column: number,
  tmsRow: number
): Promise<SampledTileCheckResult> {
  const magicHex = getMagicHex(bytes);
  const detected = detectTileEncoding(bytes);
  try {
    const { encoding, data } = await decompressTileBytes(bytes);
    if (data.byteLength === 0) {
      return {
        zoom,
        column,
        tmsRow,
        encoding,
        magicHex,
        rawBytes: bytes.byteLength,
        decodedBytes: 0,
        isEmptyTile: true,
        parsedOk: true,
        layers: {},
        featureCount: 0,
      };
    }

    const vt = new VectorTile(new PbfReader(new Uint8Array(data)));
    const layers: Record<string, number> = {};
    let featureCount = 0;
    const layerNames = Object.keys(vt.layers || {});
    for (const name of layerNames) {
      const layer = vt.layers[name];
      const count = layer?.length ?? 0;
      layers[name] = count;
      featureCount += count;
    }

    if (layerNames.length === 0) {
      return {
        zoom,
        column,
        tmsRow,
        encoding,
        magicHex,
        rawBytes: bytes.byteLength,
        decodedBytes: data.byteLength,
        isEmptyTile: false,
        parsedOk: false,
        layers,
        featureCount: 0,
        error: `Tile z${zoom}/${column}/${tmsRow} decoded ${data.byteLength}B (${encoding}, magic=${magicHex}) but contains zero vector layers.`,
      };
    }

    return {
      zoom,
      column,
      tmsRow,
      encoding,
      magicHex,
      rawBytes: bytes.byteLength,
      decodedBytes: data.byteLength,
      isEmptyTile: false,
      parsedOk: true,
      layers,
      featureCount,
    };
  } catch (err) {
    return {
      zoom,
      column,
      tmsRow,
      encoding: detected,
      magicHex,
      rawBytes: bytes.byteLength,
      decodedBytes: 0,
      isEmptyTile: false,
      parsedOk: false,
      layers: {},
      featureCount: 0,
      error: `Tile z${zoom}/${column}/${tmsRow} (${detected}, magic=${magicHex}, ${bytes.byteLength}B): ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
}

function getTableSet(db: Database): Set<string> {
  const names = new Set<string>();
  db.exec({
    sql: `SELECT name FROM sqlite_master WHERE type IN ('table', 'view')`,
    rowMode: 'array',
    callback: (row) => {
      if (typeof row[0] === 'string') names.add(row[0]);
    },
  });
  return names;
}

function queryScalarNumber(db: Database, sql: string): number {
  let value = 0;
  db.exec({
    sql,
    rowMode: 'array',
    callback: (row) => {
      value = Number(row[0] ?? 0);
    },
  });
  return Number.isFinite(value) ? value : 0;
}

function readSummary(
  db: Database,
  regionId: string,
  fileName: string,
  backend: 'opfs-sahpool' | 'memory'
): LocalMbtilesSummary {
  const tables = getTableSet(db);
  const meta: Record<string, string> = {};
  if (tables.has('metadata')) {
    db.exec({
      sql: 'SELECT name, value FROM metadata',
      rowMode: 'array',
      callback: (row) => {
        if (typeof row[0] === 'string' && row[1] !== null && row[1] !== undefined) {
          meta[row[0]] = String(row[1]);
        }
      },
    });
  }

  let bounds: BBox = [-180, -85.051129, 180, 85.051129];
  if (meta.bounds) {
    const parts = meta.bounds.split(',').map((s) => Number(s.trim()));
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
      bounds = [parts[0], parts[1], parts[2], parts[3]];
    }
  }

  let center: [number, number] = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  if (meta.center) {
    const parts = meta.center.split(',').map((s) => Number(s.trim()));
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      center = [parts[0], parts[1]];
    }
  }

  let minZoom = Number.isFinite(Number(meta.minzoom)) ? Number(meta.minzoom) : 0;
  let maxZoom = Number.isFinite(Number(meta.maxzoom)) ? Number(meta.maxzoom) : 14;
  if (!meta.minzoom && tables.has('tiles')) {
    minZoom = queryScalarNumber(db, 'SELECT COALESCE(MIN(zoom_level), 0) FROM tiles');
  }
  if (!meta.maxzoom && tables.has('tiles')) {
    maxZoom = queryScalarNumber(db, 'SELECT COALESCE(MAX(zoom_level), 14) FROM tiles');
  }

  const vectorLayers: string[] = [];
  if (meta.json) {
    try {
      const parsed = JSON.parse(meta.json) as { vector_layers?: Array<{ id?: string }> };
      if (Array.isArray(parsed.vector_layers)) {
        for (const l of parsed.vector_layers) {
          if (typeof l?.id === 'string') vectorLayers.push(l.id);
        }
      }
    } catch {
      // Ignore malformed metadata JSON
    }
  }

  const tileCount = tables.has('tiles') ? queryScalarNumber(db, 'SELECT COUNT(*) FROM tiles') : 0;
  const hasGeocodingTables =
    tables.has('places') &&
    tables.has('place_aliases') &&
    tables.has('place_streets') &&
    tables.has('place_postcodes');

  const placesCount = hasGeocodingTables ? queryScalarNumber(db, 'SELECT COUNT(*) FROM places') : 0;
  const streetsCount = hasGeocodingTables ? queryScalarNumber(db, 'SELECT COUNT(*) FROM place_streets') : 0;
  const postcodesCount = hasGeocodingTables ? queryScalarNumber(db, 'SELECT COUNT(*) FROM place_postcodes') : 0;

  return {
    regionId,
    fileName,
    name: meta.name || `Librescoot ${regionId}`,
    version: meta.version || '2.0',
    bounds,
    center,
    minZoom,
    maxZoom,
    vectorLayers,
    tileCount,
    placesCount,
    streetsCount,
    postcodesCount,
    hasGeocodingTables,
    storageBackend: backend,
  };
}

function closeDb(regionId: string): void {
  const existing = openDbs.get(regionId);
  if (existing) {
    try {
      existing.close();
    } catch {
      // Ignore close error
    }
    openDbs.delete(regionId);
  }
  dbBackends.delete(regionId);
  dbSummaries.delete(regionId);
}

async function openPersistedDb(regionId: string): Promise<Database | null> {
  const existing = openDbs.get(regionId);
  if (existing) return existing;

  const pool = await getPoolUtil();
  if (!pool) return null;
  const vfsName = toVfsFileName(regionId);
  if (!pool.getFileNames().includes(vfsName)) return null;

  const db = new pool.OpfsSAHPoolDb(vfsName);
  openDbs.set(regionId, db);
  dbBackends.set(regionId, 'opfs-sahpool');
  const summary = readSummary(db, regionId, `${regionId}.mbtiles`, 'opfs-sahpool');
  dbSummaries.set(regionId, summary);
  return db;
}

async function ensureAllPersistedOpen(): Promise<void> {
  const pool = await getPoolUtil();
  if (!pool) return;
  for (const name of pool.getFileNames()) {
    const rid = regionIdFromVfsName(name);
    if (!rid || openDbs.has(rid)) continue;
    try {
      await openPersistedDb(rid);
    } catch (err) {
      console.warn('[LocalMBTiles] failed opening persisted file:', name, err);
    }
  }
}

async function handleImport(
  msgId: number,
  payload: {
    regionId: string;
    source: 'opfs' | 'idb-chunks';
    fileName: string;
    pkgKey: string;
    chunkCount: number;
    totalBytes: number;
    deleteStagingAfter?: boolean;
  }
): Promise<LocalMbtilesSummary> {
  const { regionId, source, fileName, pkgKey, chunkCount, totalBytes, deleteStagingAfter } = payload;
  closeDb(regionId);

  const sqlite3 = await getSqlite3();
  const pool = await getPoolUtil();
  const vfsName = toVfsFileName(regionId);

  let stagingDir: FileSystemDirectoryHandle | null = null;
  let stagingFile: File | null = null;
  if (source === 'opfs') {
    const root = await navigator.storage.getDirectory();
    stagingDir = await root.getDirectoryHandle('achour-mbtiles', { create: false });
    const handle = await stagingDir.getFileHandle(fileName, { create: false });
    stagingFile = await handle.getFile();
  }

  const sendProgress = (writtenBytes: number) => {
    self.postMessage({ id: msgId, progress: { writtenBytes, totalBytes } });
  };

  if (pool) {
    if (pool.getFileCount() + 2 >= pool.getCapacity()) {
      await pool.reserveMinimumCapacity(pool.getFileCount() + 4);
    }
    const existingNames = pool.getFileNames();
    if (existingNames.includes(vfsName)) {
      pool.unlink(vfsName);
    }

    let written = 0;
    let headerChecked = false;
    if (stagingFile) {
      const fileSize = stagingFile.size;
      let offset = 0;
      await pool.importDb(vfsName, async () => {
        if (offset >= fileSize) return undefined;
        const end = Math.min(fileSize, offset + STREAM_SLICE_BYTES);
        const buf = new Uint8Array(await stagingFile!.slice(offset, end).arrayBuffer());
        if (!headerChecked) {
          headerChecked = true;
          if (!checkSqliteHeader(buf)) {
            throw new Error(`Invalid MBTiles file: SQLite format 3 header missing in ${fileName}`);
          }
        }
        offset = end;
        written += buf.byteLength;
        sendProgress(written);
        return buf;
      });
    } else {
      let idx = 0;
      await pool.importDb(vfsName, async () => {
        if (idx >= chunkCount) return undefined;
        const buf = await readIdbChunk(pkgKey, idx++);
        if (!buf) throw new Error(`Missing MBTiles chunk ${idx - 1}`);
        if (!headerChecked) {
          headerChecked = true;
          if (!checkSqliteHeader(buf)) {
            throw new Error(`Invalid MBTiles file: SQLite format 3 header missing in ${fileName}`);
          }
        }
        written += buf.byteLength;
        sendProgress(written);
        return buf;
      });
    }

    if (deleteStagingAfter && source === 'opfs' && stagingDir) {
      try {
        await stagingDir.removeEntry(fileName);
      } catch {
        // Non-fatal staging cleanup error
      }
    }

    const db = new pool.OpfsSAHPoolDb(vfsName);
    openDbs.set(regionId, db);
    dbBackends.set(regionId, 'opfs-sahpool');
    const summary = readSummary(db, regionId, fileName, 'opfs-sahpool');
    if (summary.tileCount <= 0) {
      closeDb(regionId);
      pool.unlink(vfsName);
      throw new Error('MBTiles archive contains zero tiles.');
    }
    dbSummaries.set(regionId, summary);
    return summary;
  }

  // In-memory fallback (only for small files when OPFS SAHPool is unavailable)
  if (totalBytes > MAX_IN_MEMORY_BYTES) {
    throw new Error('OPFS storage is required for large MBTiles files.');
  }
  const buffers: Uint8Array[] = [];
  let written = 0;
  if (stagingFile) {
    for (let off = 0; off < stagingFile.size; off += STREAM_SLICE_BYTES) {
      const slice = new Uint8Array(
        await stagingFile.slice(off, Math.min(stagingFile.size, off + STREAM_SLICE_BYTES)).arrayBuffer()
      );
      buffers.push(slice);
      written += slice.byteLength;
      sendProgress(written);
    }
  } else {
    for (let i = 0; i < chunkCount; i++) {
      const c = await readIdbChunk(pkgKey, i);
      if (!c) throw new Error(`Missing MBTiles chunk ${i}`);
      buffers.push(c);
      written += c.byteLength;
      sendProgress(written);
    }
  }
  const merged = new Uint8Array(written);
  let pos = 0;
  for (const b of buffers) {
    merged.set(b, pos);
    pos += b.byteLength;
  }
  if (!checkSqliteHeader(merged)) {
    throw new Error('Invalid MBTiles file: SQLite format 3 header missing.');
  }
  const ptr = sqlite3.wasm.allocFromTypedArray(merged);
  const db = new sqlite3.oo1.DB();
  const rc = sqlite3.capi.sqlite3_deserialize(
    db.pointer!,
    'main',
    ptr,
    merged.byteLength,
    merged.byteLength,
    sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_READONLY
  );
  if (rc !== 0) {
    db.close();
    throw new Error(`sqlite3_deserialize failed with rc=${rc}`);
  }
  openDbs.set(regionId, db);
  dbBackends.set(regionId, 'memory');
  const summary = readSummary(db, regionId, fileName, 'memory');
  if (summary.tileCount <= 0) {
    closeDb(regionId);
    throw new Error('MBTiles archive contains zero tiles.');
  }
  dbSummaries.set(regionId, summary);
  return summary;
}

async function handleGetTile(payload: {
  regionId: string;
  z: number;
  x: number;
  y: number;
}): Promise<ArrayBuffer | null> {
  const { regionId, z, x, y } = payload;
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (z < 0 || z > 22) return null;
  const maxCoord = (1 << z) - 1;
  if (x < 0 || x > maxCoord || y < 0 || y > maxCoord) return null;

  const db = openDbs.get(regionId) ?? (await openPersistedDb(regionId));
  if (!db) return null;

  const tmsRow = (1 << z) - 1 - y;
  let blob: Uint8Array | null = null;
  db.exec({
    sql: 'SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ? LIMIT 1',
    bind: [z, x, tmsRow],
    rowMode: 'array',
    callback: (row) => {
      blob = cloneBlobBytes(row[0]);
    },
  });
  if (!blob) return null;
  const { data } = await decompressTileBytes(blob);
  return data.byteLength > 0 ? data : null;
}

function parseAddressQuery(raw: string): ParsedAddressQuery {
  const cleaned = raw.trim().replace(/,/g, ' ').replace(/\s+/g, ' ');
  const postcodeMatch = cleaned.match(/\b(\d{4,5})\b/);
  const postcode = postcodeMatch ? postcodeMatch[1] : '';
  const withoutPc = postcode ? cleaned.replace(postcode, ' ').replace(/\s+/g, ' ').trim() : cleaned;

  let streetPart = withoutPc;
  let houseNumber = '';
  let cityPart = '';

  // Match "Street 12a City" or "Street 12a"
  const hnMatch = withoutPc.match(/^(.+?)\s+(\d{1,5}[a-zA-Z]?(?:[-/]\d{1,5}[a-zA-Z]?)?)(?:\s+(.+))?$/);
  if (hnMatch && hnMatch[1].trim().length >= 2) {
    streetPart = hnMatch[1].trim();
    houseNumber = hnMatch[2].trim().toLowerCase();
    cityPart = (hnMatch[3] || '').trim();
  } else {
    // Check if comma-separated originally "Street, City"
    const commaParts = raw.split(',').map((s) => s.trim()).filter(Boolean);
    if (commaParts.length >= 2) {
      streetPart = commaParts[0].replace(/\b\d{4,5}\b/g, '').trim();
      cityPart = commaParts.slice(1).join(' ').replace(/\b\d{4,5}\b/g, '').trim();
    }
  }

  return {
    raw: cleaned,
    norm: normalizeLibrescootName(cleaned),
    streetNorm: normalizeLibrescootName(streetPart),
    houseNumber,
    postcode,
    cityNorm: normalizeLibrescootName(cityPart),
  };
}

function tilePixelToLonLat(
  z: number,
  x: number,
  y: number,
  px: number,
  py: number,
  extent: number
): { lat: number; lon: number } {
  const n = Math.pow(2, z);
  const lon = ((x + px / extent) / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / extent)) / n)));
  const lat = (latRad * 180) / Math.PI;
  return { lat, lon };
}

function normalizeHouseNum(hn: string): string {
  return hn.toLowerCase().replace(/\s+/g, '');
}

async function decodeHousenumbersFromZ14Tile(
  db: Database,
  tmsCol: number,
  tmsRow: number,
  wantedStreetNorm: string,
  wantedHouseNumber: string,
  wantedPostcode: string,
  fallbackCity: string
): Promise<PlaceResult[]> {
  const z = 14;
  const xyzY = (1 << z) - 1 - tmsRow;
  let blob: Uint8Array | null = null;
  db.exec({
    sql: 'SELECT tile_data FROM tiles WHERE zoom_level = 14 AND tile_column = ? AND tile_row = ? LIMIT 1',
    bind: [tmsCol, tmsRow],
    rowMode: 'array',
    callback: (row) => {
      blob = cloneBlobBytes(row[0]);
    },
  });
  if (!blob) return [];

  const { data: rawPbf } = await decompressTileBytes(blob);
  if (rawPbf.byteLength === 0) return [];
  const vt = new VectorTile(new PbfReader(new Uint8Array(rawPbf)));
  const addrLayer = vt.layers.addresses;
  if (!addrLayer) return [];

  const wantedHnNorm = normalizeHouseNum(wantedHouseNumber);
  const hits: PlaceResult[] = [];

  for (let i = 0; i < addrLayer.length; i++) {
    const feat = addrLayer.feature(i);
    const props = feat.properties as Record<string, unknown>;
    const street = typeof props.street === 'string' ? props.street : '';
    const hn = props.housenumber !== undefined && props.housenumber !== null ? String(props.housenumber) : '';
    const pc = props.postcode !== undefined && props.postcode !== null ? String(props.postcode) : '';
    const city = typeof props.city === 'string' ? props.city : fallbackCity;
    const suburb = typeof props.suburb === 'string' ? props.suburb : '';
    const name = typeof props.name === 'string' ? props.name : '';

    if (!street || !hn) continue;
    const sNorm = normalizeLibrescootName(street);
    if (wantedStreetNorm && sNorm !== wantedStreetNorm && !sNorm.startsWith(wantedStreetNorm)) continue;
    if (wantedPostcode && pc && pc !== wantedPostcode) continue;
    if (wantedHnNorm) {
      const hnNorm = normalizeHouseNum(hn);
      if (hnNorm !== wantedHnNorm && !hnNorm.startsWith(wantedHnNorm)) continue;
    }

    const geom = feat.loadGeometry();
    if (!geom.length || !geom[0].length) continue;
    const pt = geom[0][0];
    const { lat, lon } = tilePixelToLonLat(z, tmsCol, xyzY, pt.x, pt.y, addrLayer.extent || 4096);

    const label = name ? `${name} (${street} ${hn})` : `${street} ${hn}`;
    const subParts = [pc, city, suburb].filter(Boolean);
    hits.push({
      id: `ls-addr:${tmsCol}:${tmsRow}:${sNorm}:${hn}:${pc}`,
      name: label,
      subtitle: subParts.join(' · '),
      category: 'address',
      lat,
      lon,
      source: 'offline',
      street,
      houseNumber: hn,
      postcode: pc || undefined,
      city: city || undefined,
    });
    if (hits.length >= 12) break;
  }

  return hits;
}

async function handleSearchAddresses(payload: {
  query: string;
  near?: GeoPoint | null;
  limit?: number;
  activeRegionIds?: string[];
}): Promise<{ results: PlaceResult[]; dbCount: number; streetsTotal: number; placesTotal: number }> {
  await ensureAllPersistedOpen();

  const parsed = parseAddressQuery(payload.query);
  if (!parsed.norm || parsed.norm.length < 2) {
    return { results: [], dbCount: openDbs.size, streetsTotal: 0, placesTotal: 0 };
  }

  const limit = Math.max(1, Math.min(40, payload.limit ?? 20));
  const allowedIds =
    payload.activeRegionIds && payload.activeRegionIds.length > 0
      ? new Set(payload.activeRegionIds)
      : null;

  let streetsTotal = 0;
  let placesTotal = 0;
  let searchedDbCount = 0;
  const results: PlaceResult[] = [];
  const seenKeys = new Set<string>();

  for (const [regionId, db] of openDbs.entries()) {
    if (allowedIds && !allowedIds.has(regionId)) continue;
    const summary = dbSummaries.get(regionId);
    if (!summary?.hasGeocodingTables) continue;
    searchedDbCount++;
    streetsTotal += summary.streetsCount;
    placesTotal += summary.placesCount;

    const fullLike = `${parsed.norm}%`;
    const streetLike = `${parsed.streetNorm || parsed.norm}%`;

    // 1. Place matches (cities, towns, suburbs)
    if (!parsed.houseNumber && !parsed.postcode) {
      db.exec({
        sql: `SELECT p.id, p.name, p.de_place, p.centroid_lat, p.centroid_lng, p.address_count
              FROM place_aliases a
              JOIN places p ON p.id = a.place_id
              WHERE a.alias_norm LIKE ?
              GROUP BY p.id
              ORDER BY p.address_count DESC
              LIMIT 5`,
        bind: [fullLike],
        rowMode: 'array',
        callback: (row) => {
          const name = String(row[1] ?? '');
          const lat = Number(row[3]);
          const lon = Number(row[4]);
          if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
          const key = `place:${regionId}:${row[0]}`;
          if (seenKeys.has(key)) return;
          seenKeys.add(key);
          results.push({
            id: key,
            name,
            subtitle: `${summary.name} · ${Number(row[5] ?? 0)}`,
            category: 'city',
            lat,
            lon,
            source: 'offline',
            city: name,
          });
        },
      });
    }

    // 2. Street + Postcode + City matches
    const streetRows: Array<{
      placeId: number;
      streetNorm: string;
      street: string;
      city: string;
      postcode: string;
      lat: number;
      lon: number;
      ac: number;
    }> = [];

    const bindParams: Array<string | number> = [streetLike];
    let whereExtra = '';
    if (parsed.postcode) {
      whereExtra += ' AND pc.postcode = ?';
      bindParams.push(parsed.postcode);
    }
    if (parsed.cityNorm) {
      whereExtra += ' AND EXISTS (SELECT 1 FROM place_aliases pa WHERE pa.place_id = p.id AND pa.alias_norm LIKE ?)';
      bindParams.push(`${parsed.cityNorm}%`);
    }
    bindParams.push(Math.min(20, limit));

    db.exec({
      sql: `SELECT s.place_id, s.street_norm, s.street_display, p.name,
                   COALESCE(pc.postcode, ''), COALESCE(pc.centroid_lat, s.centroid_lat),
                   COALESCE(pc.centroid_lng, s.centroid_lng), s.address_count
            FROM place_streets s
            JOIN places p ON p.id = s.place_id
            LEFT JOIN place_postcodes pc ON pc.place_id = s.place_id AND pc.street_norm = s.street_norm
            WHERE s.street_norm LIKE ? ${whereExtra}
            ORDER BY (s.street_norm = ?) DESC, s.address_count DESC
            LIMIT ?`,
      bind: [streetLike, ...bindParams.slice(1, -1), parsed.streetNorm || parsed.norm, bindParams[bindParams.length - 1]],
      rowMode: 'array',
      callback: (row) => {
        streetRows.push({
          placeId: Number(row[0]),
          streetNorm: String(row[1] ?? ''),
          street: String(row[2] ?? ''),
          city: String(row[3] ?? ''),
          postcode: String(row[4] ?? ''),
          lat: Number(row[5]),
          lon: Number(row[6]),
          ac: Number(row[7] ?? 0),
        });
      },
    });

    // 3. When user typed a housenumber, resolve exact coordinates directly from z14 `addresses` MVT layer!
    if (parsed.houseNumber && streetRows.length > 0) {
      const checkedTiles = new Set<string>();
      for (const s of streetRows.slice(0, 3)) {
        const tiles: Array<{ col: number; row: number }> = [];
        const tileBind: Array<string | number> = [s.placeId, s.streetNorm];
        let tileSql =
          'SELECT tile_column, tile_row FROM place_street_tiles WHERE place_id = ? AND street_norm = ?';
        if (parsed.postcode) {
          tileSql += ' AND postcode = ?';
          tileBind.push(parsed.postcode);
        }
        tileSql += ' LIMIT 6';
        db.exec({
          sql: tileSql,
          bind: tileBind,
          rowMode: 'array',
          callback: (r) => {
            tiles.push({ col: Number(r[0]), row: Number(r[1]) });
          },
        });
        for (const t of tiles) {
          const tk = `${t.col}:${t.row}`;
          if (checkedTiles.has(tk)) continue;
          checkedTiles.add(tk);
          try {
            const addrHits = await decodeHousenumbersFromZ14Tile(
              db,
              t.col,
              t.row,
              s.streetNorm,
              parsed.houseNumber,
              parsed.postcode,
              s.city
            );
            for (const h of addrHits) {
              const dedup = `${h.street?.toLowerCase()}|${h.houseNumber?.toLowerCase()}|${h.postcode ?? ''}`;
              if (seenKeys.has(dedup)) continue;
              seenKeys.add(dedup);
              results.push(h);
            }
          } catch {
            // Skip unreadable tile
          }
        }
      }
    }

    // 4. Add street results (either as main results or fallback when exact housenumber isn't in tile)
    for (const s of streetRows) {
      if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
      const key = `street:${regionId}:${s.placeId}:${s.streetNorm}:${s.postcode}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      results.push({
        id: key,
        name: s.street,
        subtitle: [s.postcode, s.city].filter(Boolean).join(' '),
        category: 'street',
        lat: s.lat,
        lon: s.lon,
        source: 'offline',
        street: s.street,
        postcode: s.postcode || undefined,
        city: s.city || undefined,
      });
    }
  }

  // Sort exact housenumber matches first, then nearest to user GPS if available
  const near = payload.near;
  results.sort((a, b) => {
    const aAddr = a.category === 'address' ? 0 : 1;
    const bAddr = b.category === 'address' ? 0 : 1;
    if (aAddr !== bAddr) return aAddr - bAddr;
    if (near) {
      const da = haversineMeters(near, { lat: a.lat, lon: a.lon });
      const dbm = haversineMeters(near, { lat: b.lat, lon: b.lon });
      return da - dbm;
    }
    return 0;
  });

  return {
    results: results.slice(0, limit),
    dbCount: searchedDbCount,
    streetsTotal,
    placesTotal,
  };
}

async function handleVerifyIntegrity(regionId: string): Promise<LocalMbtilesIntegrityReport> {
  const failureReasons: string[] = [];
  const db = openDbs.get(regionId) ?? (await openPersistedDb(regionId));
  if (!db) {
    return {
      regionId,
      ok: false,
      quickCheckOk: false,
      tablesOk: false,
      tileCount: 0,
      minZoom: 0,
      maxZoom: 0,
      boundsValid: false,
      sampleTileOk: false,
      detectedEncoding: 'unknown',
      sampledTiles: [],
      validNonEmptySamples: 0,
      emptySamples: 0,
      placesCount: 0,
      streetsCount: 0,
      failureReasons: ['MBTiles database is not stored locally in OPFS SAHPool.'],
    };
  }

  let quickCheckOk = false;
  try {
    const res: string[] = [];
    db.exec({
      sql: 'PRAGMA quick_check',
      rowMode: 'array',
      callback: (row) => {
        if (typeof row[0] === 'string') res.push(row[0]);
      },
    });
    quickCheckOk = res.length === 1 && res[0].toLowerCase() === 'ok';
    if (!quickCheckOk) failureReasons.push(`PRAGMA quick_check failed: ${res.join(', ')}`);
  } catch (err) {
    failureReasons.push(`PRAGMA quick_check error: ${err instanceof Error ? err.message : String(err)}`);
  }

  const tables = getTableSet(db);
  const tablesOk = tables.has('tiles') && tables.has('metadata');
  if (!tablesOk) {
    failureReasons.push(
      `Missing required MBTiles tables (has tiles=${tables.has('tiles')}, metadata=${tables.has('metadata')}).`
    );
  }

  const summary = readSummary(db, regionId, `${regionId}.mbtiles`, dbBackends.get(regionId) ?? 'opfs-sahpool');
  dbSummaries.set(regionId, summary);

  if (summary.tileCount <= 0) failureReasons.push('MBTiles archive contains 0 rows in tiles table.');
  const boundsValid =
    summary.bounds.every((n) => Number.isFinite(n)) &&
    summary.bounds[0] < summary.bounds[2] &&
    summary.bounds[1] < summary.bounds[3];
  if (!boundsValid) {
    failureReasons.push(`Invalid MBTiles bounds metadata: [${summary.bounds.join(', ')}].`);
  }

  const sampledTiles: SampledTileCheckResult[] = [];
  const encodingsSeen = new Set<MbtilesTileEncoding>();

  if (tables.has('tiles') && summary.tileCount > 0) {
    const availableZooms: number[] = [];
    db.exec({
      sql: 'SELECT DISTINCT zoom_level FROM tiles ORDER BY zoom_level DESC',
      rowMode: 'array',
      callback: (row) => {
        const z = Number(row[0]);
        if (Number.isInteger(z)) availableZooms.push(z);
      },
    });

    // Pick representative zoom levels across the real archive (prioritize high/mid zooms with data + 1 low zoom)
    const chosenZooms: number[] = [];
    for (const targetZ of [14, 13, 12, 10, 8, 6]) {
      if (availableZooms.includes(targetZ) && !chosenZooms.includes(targetZ)) {
        chosenZooms.push(targetZ);
      }
    }
    if (chosenZooms.length < 4) {
      for (const z of availableZooms) {
        if (!chosenZooms.includes(z)) chosenZooms.push(z);
        if (chosenZooms.length >= 6) break;
      }
    }

    for (const z of chosenZooms) {
      // Sample the richest tile at this zoom level so sparse empty border/overview tiles don't mask real data
      let picked: { z: number; col: number; row: number; bytes: Uint8Array } | null = null;
      db.exec({
        sql: `SELECT zoom_level, tile_column, tile_row, tile_data
              FROM tiles
              WHERE zoom_level = ? AND tile_data IS NOT NULL
              ORDER BY LENGTH(tile_data) DESC
              LIMIT 1`,
        bind: [z],
        rowMode: 'array',
        callback: (row) => {
          const bytes = cloneBlobBytes(row[3]);
          if (bytes) {
            picked = {
              z: Number(row[0]),
              col: Number(row[1]),
              row: Number(row[2]),
              bytes,
            };
          }
        },
      });
      if (!picked) continue;
      const p = picked as { z: number; col: number; row: number; bytes: Uint8Array };
      const check = await inspectVectorTile(p.bytes, p.z, p.col, p.row);
      sampledTiles.push(check);
      encodingsSeen.add(check.encoding);
      if (!check.parsedOk && check.error) {
        failureReasons.push(check.error);
      }
    }
  }

  const validNonEmptySamples = sampledTiles.filter((t) => t.parsedOk && !t.isEmptyTile && t.featureCount > 0).length;
  const emptySamples = sampledTiles.filter((t) => t.parsedOk && t.isEmptyTile).length;
  const failedSamples = sampledTiles.filter((t) => !t.parsedOk).length;

  const sampleTileOk = validNonEmptySamples > 0 && failedSamples === 0;
  if (sampledTiles.length === 0) {
    failureReasons.push('No readable tile_data rows could be loaded from tiles table.');
  } else if (validNonEmptySamples === 0) {
    const detail = sampledTiles
      .map((t) => `z${t.zoom}(${t.encoding},raw=${t.rawBytes}B,dec=${t.decodedBytes}B)`)
      .join(', ');
    failureReasons.push(
      `No non-empty valid MVT vector tiles found across sampled zooms [${detail}].`
    );
  }

  const nonEmptyEncodings = Array.from(encodingsSeen).filter((e) => e !== 'empty');
  const detectedEncoding: LocalMbtilesIntegrityReport['detectedEncoding'] =
    nonEmptyEncodings.length === 1
      ? nonEmptyEncodings[0]
      : nonEmptyEncodings.length > 1
        ? 'mixed'
        : encodingsSeen.has('empty')
          ? 'empty'
          : 'unknown';

  return {
    regionId,
    ok: quickCheckOk && tablesOk && summary.tileCount > 0 && boundsValid && sampleTileOk,
    quickCheckOk,
    tablesOk,
    tileCount: summary.tileCount,
    minZoom: summary.minZoom,
    maxZoom: summary.maxZoom,
    boundsValid,
    sampleTileOk,
    detectedEncoding,
    sampledTiles,
    validNonEmptySamples,
    emptySamples,
    placesCount: summary.placesCount,
    streetsCount: summary.streetsCount,
    failureReasons,
  };
}

self.onmessage = async (event: MessageEvent<{ id: number; type: string; payload?: Record<string, unknown> }>) => {
  const { id, type, payload } = event.data;
  try {
    let result: unknown = null;
    switch (type) {
      case 'import':
        result = await handleImport(id, payload as Parameters<typeof handleImport>[1]);
        break;
      case 'list': {
        await ensureAllPersistedOpen();
        result = Array.from(dbSummaries.values());
        break;
      }
      case 'getTile': {
        const tileBuf = await handleGetTile(payload as { regionId: string; z: number; x: number; y: number });
        if (tileBuf) {
          (self as unknown as Worker).postMessage({ id, ok: true, result: tileBuf }, [tileBuf]);
          return;
        }
        result = null;
        break;
      }
      case 'search':
        result = await handleSearchAddresses(payload as Parameters<typeof handleSearchAddresses>[0]);
        break;
      case 'verify':
        result = await handleVerifyIntegrity(String(payload?.regionId ?? ''));
        break;
      case 'delete': {
        const rid = String(payload?.regionId ?? '');
        closeDb(rid);
        const pool = await getPoolUtil();
        if (pool) {
          const vfsName = toVfsFileName(rid);
          if (pool.getFileNames().includes(vfsName)) {
            pool.unlink(vfsName);
            result = true;
          } else {
            result = false;
          }
        } else {
          result = true;
        }
        break;
      }
      default:
        throw new Error(`Unknown LocalMBTiles worker command: ${type}`);
    }
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
