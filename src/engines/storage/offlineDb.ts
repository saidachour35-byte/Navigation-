import {
  BBox,
  DownloadedRegionRecord,
  RegionProgress,
  RegionUpdateInfo,
  SpeedLimitSegment,
  StoredPlace,
  StoredRoadGraph,
  TrafficSignItem,
  VerificationReport,
} from '../../types/navigation';

const DB_NAME = 'achour_navigation_offline_v1';
const DB_VERSION = 7;

export const TILE_CACHE_NAME = 'achour-vector-tiles-v1';
export const STYLE_CACHE_NAME = 'achour-map-styles-v1';
const UPDATES_STORAGE_KEY = 'achour_region_updates_v1';
const UPDATES_META_KEY = 'achour_region_updates_meta_v1';

const STORE_REGIONS = 'regions';
const STORE_PLACES = 'places';
const STORE_GRAPHS = 'graphs';
const STORE_TILES = 'tiles';
const STORE_RASTER_TILES = 'raster_tiles';
const STORE_PMTILES = 'pmtiles_files';
const STORE_DOWNLOAD_CURSORS = 'download_cursors';
const STORE_DOWNLOAD_CHUNKS = 'download_chunks';
const STORE_TRAFFIC_SIGNS = 'traffic_signs';
const STORE_SPEED_SEGMENTS = 'speed_segments';

// Atomic staging stores — used during region updates so live working maps are NEVER overwritten until verified
const STORE_TILES_STAGING = 'tiles_staging';
const STORE_GRAPHS_STAGING = 'graphs_staging';
const STORE_PLACES_STAGING = 'places_staging';
const STORE_TRAFFIC_SIGNS_STAGING = 'traffic_signs_staging';
const STORE_GLYPHS = 'glyphs';

export interface StoredTileEntry {
  key: string; // `${z}/${x}/${y}`
  regionIds: string[];
  bytes: ArrayBuffer;
  updatedAt: number;
}

export interface StoredStagedTileEntry {
  id: string; // `${regionId}:${z}/${x}/${y}`
  regionId: string;
  key: string; // `${z}/${x}/${y}`
  bytes: ArrayBuffer;
  updatedAt: number;
}

export interface StoredRasterTileEntry {
  key: string; // `${kind}/${z}/${x}/${y}` where kind = 'aerial' | 'dem'
  kind: 'aerial' | 'dem';
  regionIds: string[];
  bytes: ArrayBuffer;
  updatedAt: number;
}

export interface DownloadCursorMeta {
  name: string;
  bbox: BBox;
  center: [number, number];
  version: string;
  zoomRange: [number, number];
  sourceType: 'osm-bundle' | 'custom-area';
  regionTier: 'country' | 'state' | 'custom';
  isPriorityState?: boolean;
  isUpdate?: boolean;
  targetSnapshotVersion?: string;
  targetReleaseDate?: string;
  tileTemplate?: string;
}

export interface DownloadCursor {
  regionId: string;
  meta?: DownloadCursorMeta;
  completedTileKeys: string[];
  completedAerialKeys?: string[];
  completedDemKeys?: string[];
  completedRoadChunkKeys: string[];
  completedPoiChunkKeys: string[];
  plannedTileKeys?: string[];
  missingTileKeys?: string[];
  targetSnapshotVersion?: string;
  targetReleaseDate?: string;
  tileTemplate?: string;
  isUpdate?: boolean;
  status?: 'downloading' | 'paused' | 'error';
  phase?: RegionProgress['phase'];
  progress?: number;
  lastError?: string;
  downloadedBytes: number;
  updatedAt: number;
}

export interface StoredDownloadChunkEntry {
  id: string; // `${regionId}:${kind}:${chunkKey}`
  regionId: string;
  kind: 'roads' | 'places' | 'signs';
  chunkKey: string;
  elements: Record<string, unknown>[];
  updatedAt: number;
}

export interface StoredPmtilesFile {
  id: string;
  name: string;
  sizeBytes: number;
  blob: Blob;
  installedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function openOfflineDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onerror = () => reject(req.error);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_REGIONS)) {
        db.createObjectStore(STORE_REGIONS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_PLACES)) {
        const placeStore = db.createObjectStore(STORE_PLACES, { keyPath: 'id' });
        placeStore.createIndex('regionId', 'regionId', { unique: false });
        placeStore.createIndex('category', 'category', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_GRAPHS)) {
        db.createObjectStore(STORE_GRAPHS, { keyPath: 'regionId' });
      }
      if (!db.objectStoreNames.contains(STORE_TILES)) {
        db.createObjectStore(STORE_TILES, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_RASTER_TILES)) {
        const rasterStore = db.createObjectStore(STORE_RASTER_TILES, { keyPath: 'key' });
        rasterStore.createIndex('kind', 'kind', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_PMTILES)) {
        db.createObjectStore(STORE_PMTILES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_DOWNLOAD_CURSORS)) {
        db.createObjectStore(STORE_DOWNLOAD_CURSORS, { keyPath: 'regionId' });
      }
      if (!db.objectStoreNames.contains(STORE_DOWNLOAD_CHUNKS)) {
        const chunkStore = db.createObjectStore(STORE_DOWNLOAD_CHUNKS, { keyPath: 'id' });
        chunkStore.createIndex('regionId', 'regionId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_TRAFFIC_SIGNS)) {
        const signStore = db.createObjectStore(STORE_TRAFFIC_SIGNS, { keyPath: 'id' });
        signStore.createIndex('regionId', 'regionId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SPEED_SEGMENTS)) {
        const spdStore = db.createObjectStore(STORE_SPEED_SEGMENTS, { keyPath: 'id' });
        spdStore.createIndex('regionId', 'regionId', { unique: false });
      }
      // v6 additive staging stores for zero-risk atomic updates
      if (!db.objectStoreNames.contains(STORE_TILES_STAGING)) {
        const stagedTiles = db.createObjectStore(STORE_TILES_STAGING, { keyPath: 'id' });
        stagedTiles.createIndex('regionId', 'regionId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_GRAPHS_STAGING)) {
        db.createObjectStore(STORE_GRAPHS_STAGING, { keyPath: 'regionId' });
      }
      if (!db.objectStoreNames.contains(STORE_PLACES_STAGING)) {
        const stagedPlaces = db.createObjectStore(STORE_PLACES_STAGING, { keyPath: 'id' });
        stagedPlaces.createIndex('regionId', 'regionId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_TRAFFIC_SIGNS_STAGING)) {
        const stagedSigns = db.createObjectStore(STORE_TRAFFIC_SIGNS_STAGING, { keyPath: 'id' });
        stagedSigns.createIndex('regionId', 'regionId', { unique: false });
      }
      // v7 additive persistent font-glyph store so city/street labels survive Offline restarts & APK relaunches
      if (!db.objectStoreNames.contains(STORE_GLYPHS)) {
        db.createObjectStore(STORE_GLYPHS, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
  });
  return dbPromise;
}

function runTx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openOfflineDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

export async function getAllRegions(): Promise<DownloadedRegionRecord[]> {
  return runTx<DownloadedRegionRecord[]>(STORE_REGIONS, 'readonly', (s) => s.getAll());
}

export async function getRegionRecord(id: string): Promise<DownloadedRegionRecord | undefined> {
  return runTx<DownloadedRegionRecord | undefined>(STORE_REGIONS, 'readonly', (s) => s.get(id));
}

export async function saveRegionRecord(record: DownloadedRegionRecord): Promise<void> {
  await runTx(STORE_REGIONS, 'readwrite', (s) => s.put(record));
}

export async function savePlacesBatch(regionId: string, places: StoredPlace[]): Promise<void> {
  const db = await openOfflineDb();
  // Remove previous entries for this region first
  await clearPlacesForRegion(regionId);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PLACES, 'readwrite');
    const store = tx.objectStore(STORE_PLACES);
    for (const p of places) {
      store.put(p);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearPlacesForRegion(regionId: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PLACES, 'readwrite');
    const store = tx.objectStore(STORE_PLACES);
    const index = store.index('regionId');
    const req = index.getAllKeys(IDBKeyRange.only(regionId));
    req.onsuccess = () => {
      for (const k of req.result) {
        store.delete(k);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getPlacesForRegion(regionId: string): Promise<StoredPlace[]> {
  const db = await openOfflineDb();
  return new Promise<StoredPlace[]>((resolve, reject) => {
    const tx = db.transaction(STORE_PLACES, 'readonly');
    const index = tx.objectStore(STORE_PLACES).index('regionId');
    const req = index.getAll(IDBKeyRange.only(regionId));
    req.onsuccess = () => resolve(req.result as StoredPlace[]);
    req.onerror = () => reject(req.error);
  });
}

export async function getAllStoredPlaces(): Promise<StoredPlace[]> {
  return runTx<StoredPlace[]>(STORE_PLACES, 'readonly', (s) => s.getAll());
}

export async function saveRoadGraph(graph: StoredRoadGraph): Promise<void> {
  await runTx(STORE_GRAPHS, 'readwrite', (s) => s.put(graph));
}

export async function getRoadGraph(regionId: string): Promise<StoredRoadGraph | undefined> {
  return runTx<StoredRoadGraph | undefined>(STORE_GRAPHS, 'readonly', (s) => s.get(regionId));
}

export async function getAllRoadGraphs(): Promise<StoredRoadGraph[]> {
  return runTx<StoredRoadGraph[]>(STORE_GRAPHS, 'readonly', (s) => s.getAll());
}

export async function clearTrafficSignsForRegion(regionId: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_TRAFFIC_SIGNS, 'readwrite');
    const store = tx.objectStore(STORE_TRAFFIC_SIGNS);
    const index = store.index('regionId');
    const req = index.getAllKeys(IDBKeyRange.only(regionId));
    req.onsuccess = () => {
      for (const k of req.result) {
        store.delete(k);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveTrafficSignsForRegion(
  regionId: string,
  signs: TrafficSignItem[]
): Promise<void> {
  const db = await openOfflineDb();
  await clearTrafficSignsForRegion(regionId);
  if (signs.length === 0) return;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_TRAFFIC_SIGNS, 'readwrite');
    const store = tx.objectStore(STORE_TRAFFIC_SIGNS);
    for (const s of signs) {
      store.put({ ...s, regionId });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllTrafficSigns(): Promise<TrafficSignItem[]> {
  return runTx<TrafficSignItem[]>(STORE_TRAFFIC_SIGNS, 'readonly', (s) => s.getAll());
}

export async function getTrafficSignsInBBox(
  bbox: [number, number, number, number]
): Promise<TrafficSignItem[]> {
  const [west, south, east, north] = bbox;
  const all = await getAllTrafficSigns();
  return all.filter(
    (s) => s.lon >= west && s.lon <= east && s.lat >= south && s.lat <= north
  );
}

export async function clearSpeedSegmentsForRegion(regionId: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_SPEED_SEGMENTS, 'readwrite');
    const store = tx.objectStore(STORE_SPEED_SEGMENTS);
    const index = store.index('regionId');
    const req = index.getAllKeys(IDBKeyRange.only(regionId));
    req.onsuccess = () => {
      for (const k of req.result) {
        store.delete(k);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveSpeedSegmentsForRegion(
  regionId: string,
  segments: SpeedLimitSegment[]
): Promise<void> {
  const db = await openOfflineDb();
  await clearSpeedSegmentsForRegion(regionId);
  if (segments.length === 0) return;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_SPEED_SEGMENTS, 'readwrite');
    const store = tx.objectStore(STORE_SPEED_SEGMENTS);
    for (const seg of segments) {
      store.put({ ...seg, regionId });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function mergeLiveSpeedSegments(segments: SpeedLimitSegment[]): Promise<void> {
  if (segments.length === 0) return;
  const db = await openOfflineDb();
  const existingLive = await new Promise<SpeedLimitSegment[]>((resolve, reject) => {
    const tx = db.transaction(STORE_SPEED_SEGMENTS, 'readonly');
    const index = tx.objectStore(STORE_SPEED_SEGMENTS).index('regionId');
    const req = index.getAll(IDBKeyRange.only('live-speed-cache'));
    req.onsuccess = () => resolve((req.result as SpeedLimitSegment[]) || []);
    req.onerror = () => reject(req.error);
  });
  const byId = new Map<string, SpeedLimitSegment>();
  for (const seg of existingLive) byId.set(seg.id, seg);
  for (const seg of segments) {
    byId.set(seg.id, { ...seg, regionId: seg.regionId || 'live-speed-cache' });
  }
  const merged = Array.from(byId.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 900);

  await saveSpeedSegmentsForRegion('live-speed-cache', merged);
}

export async function getAllSpeedSegments(): Promise<SpeedLimitSegment[]> {
  return runTx<SpeedLimitSegment[]>(STORE_SPEED_SEGMENTS, 'readonly', (s) => s.getAll());
}

export async function getSpeedSegmentsInBBox(
  bbox: [number, number, number, number]
): Promise<SpeedLimitSegment[]> {
  const [west, south, east, north] = bbox;
  const all = await getAllSpeedSegments();
  return all.filter(
    (s) => s.maxLon >= west && s.minLon <= east && s.maxLat >= south && s.minLat <= north
  );
}

export async function saveVectorTile(
  z: number,
  x: number,
  y: number,
  regionId: string,
  bytes: ArrayBuffer
): Promise<void> {
  const key = `${z}/${x}/${y}`;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_TILES, 'readwrite');
    const store = tx.objectStore(STORE_TILES);
    const getReq = store.get(key);
    getReq.onsuccess = () => {
      const existing = getReq.result as StoredTileEntry | undefined;
      const regionIds = existing
        ? Array.from(new Set([...existing.regionIds, regionId]))
        : [regionId];
      const entry: StoredTileEntry = {
        key,
        regionIds,
        bytes,
        updatedAt: Date.now(),
      };
      store.put(entry);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getVectorTile(z: number, x: number, y: number): Promise<ArrayBuffer | null> {
  const key = `${z}/${x}/${y}`;
  const entry = await runTx<StoredTileEntry | undefined>(STORE_TILES, 'readonly', (s) =>
    s.get(key)
  );
  return entry ? entry.bytes : null;
}

export async function getVectorTilesForRegion(
  regionId: string
): Promise<{ z: number; x: number; y: number; key: string; bytes: ArrayBuffer }[]> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const out: { z: number; x: number; y: number; key: string; bytes: ArrayBuffer }[] = [];
    const tx = db.transaction(STORE_TILES, 'readonly');
    const req = tx.objectStore(STORE_TILES).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      const val = cursor.value as StoredTileEntry;
      if (val.regionIds.includes(regionId) && val.bytes && val.bytes.byteLength > 0) {
        const parts = val.key.split('/');
        if (parts.length === 3) {
          out.push({
            z: Number(parts[0]),
            x: Number(parts[1]),
            y: Number(parts[2]),
            key: val.key,
            bytes: val.bytes,
          });
        }
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
  });
}

export async function countVectorTilesForRegion(regionId: string): Promise<number> {
  const db = await openOfflineDb();
  return new Promise<number>((resolve, reject) => {
    let count = 0;
    const tx = db.transaction(STORE_TILES, 'readonly');
    const req = tx.objectStore(STORE_TILES).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      const val = cursor.value as StoredTileEntry;
      if (val.regionIds.includes(regionId) && val.bytes && val.bytes.byteLength > 0) {
        count++;
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve(count);
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveRasterTile(
  kind: 'aerial' | 'dem',
  z: number,
  x: number,
  y: number,
  regionId: string,
  bytes: ArrayBuffer
): Promise<void> {
  const key = `${kind}/${z}/${x}/${y}`;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_RASTER_TILES, 'readwrite');
    const store = tx.objectStore(STORE_RASTER_TILES);
    const getReq = store.get(key);
    getReq.onsuccess = () => {
      const existing = getReq.result as StoredRasterTileEntry | undefined;
      const regionIds = existing
        ? Array.from(new Set([...existing.regionIds, regionId]))
        : [regionId];
      const entry: StoredRasterTileEntry = {
        key,
        kind,
        regionIds,
        bytes,
        updatedAt: Date.now(),
      };
      store.put(entry);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getRasterTile(
  kind: 'aerial' | 'dem',
  z: number,
  x: number,
  y: number
): Promise<ArrayBuffer | null> {
  const key = `${kind}/${z}/${x}/${y}`;
  const entry = await runTx<StoredRasterTileEntry | undefined>(STORE_RASTER_TILES, 'readonly', (s) =>
    s.get(key)
  );
  return entry ? entry.bytes : null;
}

const LIVE_RASTER_CACHE_REGION_ID = 'live-raster-cache';
const MAX_LIVE_RASTER_ENTRIES = 650;
let liveRasterWritesSincePrune = 0;

export async function saveLiveCachedRasterTile(
  kind: 'aerial' | 'dem',
  z: number,
  x: number,
  y: number,
  bytes: ArrayBuffer
): Promise<void> {
  if (!bytes || bytes.byteLength < 120) return;
  await saveRasterTile(kind, z, x, y, LIVE_RASTER_CACHE_REGION_ID, bytes);
  liveRasterWritesSincePrune += 1;
  if (liveRasterWritesSincePrune < 40) return;
  liveRasterWritesSincePrune = 0;

  try {
    const db = await openOfflineDb();
    const liveEntries: { key: string; updatedAt: number; regionIds: string[] }[] = [];
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_RASTER_TILES, 'readonly');
      const req = tx.objectStore(STORE_RASTER_TILES).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const val = cursor.value as StoredRasterTileEntry;
        if (val.regionIds.length === 1 && val.regionIds[0] === LIVE_RASTER_CACHE_REGION_ID) {
          liveEntries.push({ key: val.key, updatedAt: val.updatedAt, regionIds: val.regionIds });
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });

    if (liveEntries.length > MAX_LIVE_RASTER_ENTRIES) {
      liveEntries.sort((a, b) => a.updatedAt - b.updatedAt);
      const toDelete = liveEntries.slice(0, liveEntries.length - Math.floor(MAX_LIVE_RASTER_ENTRIES * 0.8));
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_RASTER_TILES, 'readwrite');
        const store = tx.objectStore(STORE_RASTER_TILES);
        for (const item of toDelete) {
          store.delete(item.key);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }
  } catch {
    // Non-fatal cache pruning failure
  }
}

export async function getDownloadCursor(regionId: string): Promise<DownloadCursor | undefined> {
  return runTx<DownloadCursor | undefined>(STORE_DOWNLOAD_CURSORS, 'readonly', (s) =>
    s.get(regionId)
  );
}

export async function getAllDownloadCursors(): Promise<DownloadCursor[]> {
  return runTx<DownloadCursor[]>(STORE_DOWNLOAD_CURSORS, 'readonly', (s) => s.getAll());
}

export async function saveDownloadCursor(cursor: DownloadCursor): Promise<void> {
  await runTx(STORE_DOWNLOAD_CURSORS, 'readwrite', (s) => s.put(cursor));
}

export async function saveDownloadChunk(
  regionId: string,
  kind: 'roads' | 'places' | 'signs',
  chunkKey: string,
  elements: Record<string, unknown>[]
): Promise<void> {
  const entry: StoredDownloadChunkEntry = {
    id: `${regionId}:${kind}:${chunkKey}`,
    regionId,
    kind,
    chunkKey,
    elements,
    updatedAt: Date.now(),
  };
  await runTx(STORE_DOWNLOAD_CHUNKS, 'readwrite', (s) => s.put(entry));
}

export async function getDownloadChunksForRegion(
  regionId: string,
  kind: 'roads' | 'places' | 'signs'
): Promise<Map<string, Record<string, unknown>[]>> {
  const db = await openOfflineDb();
  const entries = await new Promise<StoredDownloadChunkEntry[]>((resolve, reject) => {
    const tx = db.transaction(STORE_DOWNLOAD_CHUNKS, 'readonly');
    const index = tx.objectStore(STORE_DOWNLOAD_CHUNKS).index('regionId');
    const req = index.getAll(IDBKeyRange.only(regionId));
    req.onsuccess = () => resolve((req.result as StoredDownloadChunkEntry[]) || []);
    req.onerror = () => reject(req.error);
  });
  const map = new Map<string, Record<string, unknown>[]>();
  for (const item of entries) {
    if (item.kind === kind) map.set(item.chunkKey, item.elements);
  }
  return map;
}

export async function clearDownloadChunksForRegion(regionId: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_DOWNLOAD_CHUNKS, 'readwrite');
    const store = tx.objectStore(STORE_DOWNLOAD_CHUNKS);
    const index = store.index('regionId');
    const req = index.getAllKeys(IDBKeyRange.only(regionId));
    req.onsuccess = () => {
      for (const k of req.result) {
        store.delete(k);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearDownloadCursor(regionId: string): Promise<void> {
  await runTx(STORE_DOWNLOAD_CURSORS, 'readwrite', (s) => s.delete(regionId));
  await clearDownloadChunksForRegion(regionId);
}

export async function savePmtilesFile(file: StoredPmtilesFile): Promise<void> {
  await runTx(STORE_PMTILES, 'readwrite', (s) => s.put(file));
}

export async function getPmtilesFile(id: string): Promise<StoredPmtilesFile | undefined> {
  return runTx<StoredPmtilesFile | undefined>(STORE_PMTILES, 'readonly', (s) => s.get(id));
}

export async function getAllPmtilesFiles(): Promise<StoredPmtilesFile[]> {
  return runTx<StoredPmtilesFile[]>(STORE_PMTILES, 'readonly', (s) => s.getAll());
}

export async function hasAnyRasterTile(kind: 'aerial' | 'dem'): Promise<boolean> {
  const db = await openOfflineDb();
  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_RASTER_TILES, 'readonly');
      const index = tx.objectStore(STORE_RASTER_TILES).index('kind');
      const req = index.count(IDBKeyRange.only(kind));
      req.onsuccess = () => resolve((req.result || 0) > 0);
      req.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function getActiveRegionIds(): Promise<Set<string>> {
  const all = await getAllRegions();
  const active = new Set<string>();
  for (const r of all) {
    if (!r.supersededById && r.isActiveSource !== false) {
      active.add(r.id);
    }
  }
  return active;
}

export async function getVerifiedCompleteRegionIds(): Promise<Set<string>> {
  const all = await getAllRegions();
  const complete = new Set<string>();
  for (const r of all) {
    if (!r.supersededById && r.verified && !r.isPartialBundle && r.coverageComplete !== false) {
      complete.add(r.id);
    }
  }
  return complete;
}

/**
 * Supersedes an older/partial region record when a newer full local PMTiles archive replaces it:
 * - Clears stale search places, road graph, traffic signs, and speed segments for `oldRegionId`
 * - Removes `oldRegionId` references from cached vector tiles (deleting orphaned tiles)
 * - Marks `oldRegionId` record as inactive with `supersededById = newRegionId` so neither search
 *   nor map rendering mixes old partial data with the new active PMTiles archive.
 */
export async function supersedeRegionData(
  oldRegionId: string,
  newRegionId: string
): Promise<{ clearedTiles: number; markedInactive: boolean }> {
  if (!oldRegionId || oldRegionId === newRegionId) {
    return { clearedTiles: 0, markedInactive: false };
  }
  const db = await openOfflineDb();
  await clearPlacesForRegion(oldRegionId);
  await clearTrafficSignsForRegion(oldRegionId);
  await clearSpeedSegmentsForRegion(oldRegionId);
  await clearDownloadCursor(oldRegionId);
  await clearDownloadCursor(`update:${oldRegionId}`);
  await clearStagedRegionUpdate(oldRegionId);
  clearRegionUpdateEntry(oldRegionId);

  let markedInactive = false;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_REGIONS, STORE_GRAPHS], 'readwrite');
    const regStore = tx.objectStore(STORE_REGIONS);
    const getReq = regStore.get(oldRegionId);
    getReq.onsuccess = () => {
      const existing = getReq.result as DownloadedRegionRecord | undefined;
      if (existing) {
        regStore.put({
          ...existing,
          isActiveSource: false,
          supersededById: newRegionId,
        });
        markedInactive = true;
      }
    };
    tx.objectStore(STORE_GRAPHS).delete(oldRegionId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  let clearedTiles = 0;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_TILES, 'readwrite');
    const store = tx.objectStore(STORE_TILES);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      const val = cursor.value as StoredTileEntry;
      if (val.regionIds.includes(oldRegionId)) {
        const nextIds = val.regionIds.filter((r) => r !== oldRegionId);
        if (nextIds.length === 0) {
          cursor.delete();
          clearedTiles++;
        } else {
          cursor.update({ ...val, regionIds: nextIds });
        }
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return { clearedTiles, markedInactive };
}

export async function deleteRegionComplete(regionId: string): Promise<void> {
  const db = await openOfflineDb();
  await clearPlacesForRegion(regionId);
  await clearTrafficSignsForRegion(regionId);
  await clearSpeedSegmentsForRegion(regionId);
  await clearDownloadCursor(regionId);
  await clearDownloadCursor(`update:${regionId}`);
  await clearStagedRegionUpdate(regionId);
  clearRegionUpdateEntry(regionId);

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_REGIONS, STORE_GRAPHS, STORE_PMTILES], 'readwrite');
    tx.objectStore(STORE_REGIONS).delete(regionId);
    tx.objectStore(STORE_GRAPHS).delete(regionId);
    tx.objectStore(STORE_PMTILES).delete(regionId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  // Remove region reference from cached tiles; delete orphaned tiles
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_TILES, 'readwrite');
    const store = tx.objectStore(STORE_TILES);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      const val = cursor.value as StoredTileEntry;
      if (val.regionIds.includes(regionId)) {
        const nextIds = val.regionIds.filter((r) => r !== regionId);
        if (nextIds.length === 0) {
          cursor.delete();
        } else {
          cursor.update({ ...val, regionIds: nextIds });
        }
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  // Remove region reference from cached raster tiles (aerial + DEM); delete orphaned entries
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_RASTER_TILES, 'readwrite');
    const store = tx.objectStore(STORE_RASTER_TILES);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      const val = cursor.value as StoredRasterTileEntry;
      if (val.regionIds.includes(regionId)) {
        const nextIds = val.regionIds.filter((r) => r !== regionId);
        if (nextIds.length === 0) {
          cursor.delete();
        } else {
          cursor.update({ ...val, regionIds: nextIds });
        }
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function computeSha256(textOrBuffer: string | ArrayBuffer): Promise<string> {
  const buf =
    typeof textOrBuffer === 'string'
      ? new TextEncoder().encode(textOrBuffer)
      : new Uint8Array(textOrBuffer);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const hashBuffer = await crypto.subtle.digest('SHA-256', buf);
    const arr = Array.from(new Uint8Array(hashBuffer));
    return arr.map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Deterministic fallback hash only if WebCrypto subtle is unavailable
  let h = 2166136261;
  for (let i = 0; i < buf.length; i++) {
    h ^= buf[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export async function verifyRegionIntegrity(regionId: string): Promise<{
  ok: boolean;
  tileCount: number;
  poiCount: number;
  roadEdgeCount: number;
  sha256: string;
  report: VerificationReport;
}> {
  const record = await getRegionRecord(regionId);
  const emptyReport: VerificationReport = {
    ok: false,
    verifiedAt: Date.now(),
    packageVersion: record?.version ?? '',
    activeFileName: record?.activeFileName,
    failureReasons: ['Region record not found'],
  };
  if (!record) {
    return { ok: false, tileCount: 0, poiCount: 0, roadEdgeCount: 0, sha256: '', report: emptyReport };
  }

  const failureReasons: string[] = [];
  const { computeBlobSha256, StreamingSha256 } = await import('./sha256');

  if (record.sourceType === 'pmtiles-file') {
    const pmt = await getPmtilesFile(regionId);
    if (!pmt) {
      failureReasons.push('PMTiles archive missing from IndexedDB.');
      const report: VerificationReport = {
        ok: false,
        verifiedAt: Date.now(),
        packageVersion: record.version,
        activeFileName: record.activeFileName,
        failureReasons,
      };
      await saveRegionRecord({ ...record, verified: false, verificationReport: report });
      return { ok: false, tileCount: 0, poiCount: 0, roadEdgeCount: 0, sha256: '', report };
    }

    const fullSha = await computeBlobSha256(pmt.blob);
    const expectedSha = record.pmtilesSha256 || (record.sha256.length === 64 ? record.sha256 : undefined);
    const shaMatched = expectedSha ? fullSha === expectedSha : null;
    if (shaMatched === false) {
      failureReasons.push(`PMTiles SHA-256 mismatch (expected ${expectedSha}, got ${fullSha}).`);
    }

    const { inspectPmtilesBlob, verifyRegisteredPmtiles } = await import('./tileProtocol');
    const reg = await inspectPmtilesBlob(regionId, pmt.name, pmt.blob, pmt.installedAt);
    const pmVerify = await verifyRegisteredPmtiles(reg);
    failureReasons.push(...pmVerify.failureReasons);

    const ok = failureReasons.length === 0 && pmVerify.ok && shaMatched !== false;
    const report: VerificationReport = {
      ok,
      verifiedAt: Date.now(),
      packageVersion: record.version,
      activeFileName: record.activeFileName || pmt.name,
      pmtilesCheck: {
        ok: pmVerify.ok && shaMatched !== false,
        sha256: fullSha,
        expectedSha256: expectedSha,
        shaMatched,
        minZoom: pmVerify.minZoom,
        maxZoom: pmVerify.maxZoom,
        boundsValid: pmVerify.boundsValid,
        addressedTiles: pmVerify.addressedTiles,
        sampleTileOk: pmVerify.sampleTileOk,
        sampleZoom: pmVerify.sampleZoom,
      },
      failureReasons,
    };

    await saveRegionRecord({
      ...record,
      sha256: fullSha,
      pmtilesSha256: fullSha,
      verified: ok,
      verificationReport: report,
    });
    return {
      ok,
      tileCount: pmVerify.addressedTiles,
      poiCount: record.poiCount,
      roadEdgeCount: record.roadEdgeCount,
      sha256: fullSha,
      report,
    };
  }

  // Server-extracted regional package (PMTiles + SQLite)
  if (record.extractionMode === 'osm-pbf-backend') {
    const { verifyLocalSqliteIntegrity } = await import('./localSqliteClient');
    const { inspectPmtilesBlob, verifyRegisteredPmtiles } = await import('./tileProtocol');
    const { getResumableDownloadState } = await import('./serverPackageClient');

    let pmCheck: VerificationReport['pmtilesCheck'];
    const pmState = await getResumableDownloadState(regionId, 'pmtiles');
    if (pmState && pmState.status === 'completed') {
      try {
        let pmBlob: Blob | null = null;
        if (pmState.storageBackend === 'opfs' && navigator.storage?.getDirectory) {
          const root = await navigator.storage.getDirectory();
          const dir = await root.getDirectoryHandle('achour-offline', { create: false });
          pmBlob = await (await dir.getFileHandle(pmState.fileName, { create: false })).getFile();
        }
        if (pmBlob) {
          const pmSha = await computeBlobSha256(pmBlob);
          const expectedPmSha = record.pmtilesSha256 || pmState.expectedSha256 || undefined;
          const shaMatched = expectedPmSha ? pmSha.toLowerCase() === expectedPmSha.toLowerCase() : false;
          if (shaMatched === false) {
            failureReasons.push(`Server PMTiles SHA-256 mismatch (expected ${expectedPmSha}, got ${pmSha}).`);
          }
          const reg = await inspectPmtilesBlob(`server-pkg-${regionId}`, pmState.fileName, pmBlob, pmState.updatedAt);
          const pmVerify = await verifyRegisteredPmtiles(reg);
          failureReasons.push(...pmVerify.failureReasons);
          pmCheck = {
            ok: pmVerify.ok && shaMatched === true,
            sha256: pmSha,
            expectedSha256: expectedPmSha,
            shaMatched,
            minZoom: pmVerify.minZoom,
            maxZoom: pmVerify.maxZoom,
            boundsValid: pmVerify.boundsValid,
            addressedTiles: pmVerify.addressedTiles,
            sampleTileOk: pmVerify.sampleTileOk,
            sampleZoom: pmVerify.sampleZoom,
          };
        } else {
          failureReasons.push(`PMTiles file "${pmState.fileName}" could not be accessed or read from storage.`);
        }
      } catch (err) {
        failureReasons.push(`PMTiles verification error: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else if (!pmState) {
      failureReasons.push(`PMTiles download state record not found for region ${regionId}.`);
    } else {
      failureReasons.push(`PMTiles download is incomplete (current status: ${pmState.status}).`);
    }

    let sqliteSha: string | undefined;
    let sqliteShaMatched: boolean | null = null;
    const sqState = await getResumableDownloadState(regionId, 'sqlite');
    if (sqState && sqState.status === 'completed') {
      try {
        let sqBlob: Blob | null = null;
        if (sqState.storageBackend === 'opfs' && navigator.storage?.getDirectory) {
          const root = await navigator.storage.getDirectory();
          const dir = await root.getDirectoryHandle('achour-offline', { create: false });
          sqBlob = await (await dir.getFileHandle(sqState.fileName, { create: false })).getFile();
        }
        if (sqBlob) {
          sqliteSha = await computeBlobSha256(sqBlob);
          const expectedSqSha = record.sqliteSha256 || sqState.expectedSha256 || undefined;
          if (expectedSqSha) {
            sqliteShaMatched = sqliteSha.toLowerCase() === expectedSqSha.toLowerCase();
            if (!sqliteShaMatched) {
              failureReasons.push(`Server SQLite SHA-256 mismatch (expected ${expectedSqSha}, got ${sqliteSha}).`);
            }
          } else {
            sqliteShaMatched = false;
            failureReasons.push('Expected SQLite SHA-256 fingerprint is missing from metadata.');
          }
        } else {
          sqliteShaMatched = false;
          failureReasons.push(`SQLite file "${sqState.fileName}" could not be accessed or read from storage.`);
        }
      } catch (err) {
        sqliteShaMatched = false;
        failureReasons.push(`SQLite SHA-256 error: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else if (!sqState) {
      sqliteShaMatched = null;
      failureReasons.push(`SQLite download state record not found for region ${regionId}.`);
    } else {
      sqliteShaMatched = false;
      failureReasons.push(`SQLite download is incomplete (current status: ${sqState.status}, downloaded ${sqState.downloadedBytes} of ${sqState.totalBytes} bytes).`);
    }

    const sqVerify = await verifyLocalSqliteIntegrity(regionId);
    if (!sqVerify.ok) {
      failureReasons.push(...sqVerify.failureReasons);
    }
    if (record.isPartialBundle || record.coverageComplete === false) {
      failureReasons.push('Package is marked partial/incomplete coverage.');
    }

    const sqliteOk = sqVerify.ok && sqliteShaMatched === true;
    const ok = failureReasons.length === 0 && sqliteOk && Boolean(pmCheck?.ok);
    const report: VerificationReport = {
      ok,
      verifiedAt: Date.now(),
      packageVersion: record.version,
      activeFileName: record.activeFileName,
      ...(pmCheck ? { pmtilesCheck: pmCheck } : {}),
      sqliteCheck: {
        ok: sqliteOk,
        sha256: sqliteSha || record.sqliteSha256,
        expectedSha256: record.sqliteSha256,
        shaMatched: sqliteShaMatched,
        quickCheckOk: sqVerify.quickCheckOk,
        tablesOk: sqVerify.tablesOk,
        indexesOk: sqVerify.indexesOk,
        fts5Ok: sqVerify.fts5Ok,
        addressesCount: sqVerify.addressesCount,
        poisCount: sqVerify.poisCount,
        placesCount: sqVerify.placesCount,
        roadWaysCount: sqVerify.roadWaysCount,
        roadSegmentsCount: sqVerify.roadSegmentsCount,
        turnRestrictionsCount: sqVerify.turnRestrictionsCount,
      },
      failureReasons,
    };

    await saveRegionRecord({
      ...record,
      verified: ok,
      verificationReport: report,
    });
    return {
      ok,
      tileCount: pmCheck?.addressedTiles ?? record.tileCount,
      poiCount: sqVerify.poisCount + sqVerify.placesCount,
      roadEdgeCount: sqVerify.roadSegmentsCount,
      sha256: record.sha256,
      report,
    };
  }

  // Legacy vector tile bundle in STORE_TILES: hash actual stored tile payloads + check partial status
  const places = await getPlacesForRegion(regionId);
  const graph = await getRoadGraph(regionId);
  const tiles = await getVectorTilesForRegion(regionId);
  const actualTileCount = tiles.length;
  const edgeCount = graph
    ? Object.values(graph.adj).reduce((sum, list) => sum + list.length, 0)
    : 0;

  tiles.sort((a, b) => a.key.localeCompare(b.key));
  const hasher = new StreamingSha256();
  for (const t of tiles) {
    hasher.update(new TextEncoder().encode(t.key));
    hasher.update(new Uint8Array(t.bytes));
  }
  hasher.update(
    new TextEncoder().encode(
      JSON.stringify({
        id: record.id,
        version: record.version,
        tileCount: actualTileCount,
        poiCount: places.length,
        roadNodeCount: graph?.nodes.length ?? 0,
        roadEdgeCount: edgeCount,
      })
    )
  );
  const digest = hasher.digestHex();

  if (actualTileCount === 0) failureReasons.push('No stored vector tiles found.');
  if (edgeCount === 0) failureReasons.push('No road routing graph edges found.');
  if (actualTileCount < record.tileCount) {
    failureReasons.push(`Stored tile count (${actualTileCount}) is below recorded count (${record.tileCount}).`);
  }
  if (record.isPartialBundle || record.coverageComplete === false) {
    failureReasons.push(record.partialReason || 'Partial preview bundle lacks full offline coverage.');
  }
  if (record.sha256 && record.sha256.length === 64 && record.sha256 !== digest) {
    failureReasons.push('Tile payload SHA-256 mismatch.');
  }

  const ok = failureReasons.length === 0;
  const report: VerificationReport = {
    ok,
    verifiedAt: Date.now(),
    packageVersion: record.version,
    activeFileName: record.activeFileName,
    failureReasons,
  };
  await saveRegionRecord({ ...record, sha256: digest, verified: ok, verificationReport: report });
  return { ok, tileCount: actualTileCount, poiCount: places.length, roadEdgeCount: edgeCount, sha256: digest, report };
}

export async function getStorageEstimate(): Promise<{ usedBytes: number; quotaBytes: number }> {
  if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      return { usedBytes: est.usage ?? 0, quotaBytes: est.quota ?? 0 };
    } catch {
      // Fallback below
    }
  }
  return { usedBytes: 0, quotaBytes: 0 };
}

// ---------------------------------------------------------------------------
// Atomic Staging Store Helpers (zero-risk updates: live data stays untouched
// until download + integrity verification pass completely)
// ---------------------------------------------------------------------------

export async function saveStagedVectorTile(
  regionId: string,
  z: number,
  x: number,
  y: number,
  bytes: ArrayBuffer
): Promise<void> {
  const key = `${z}/${x}/${y}`;
  const entry: StoredStagedTileEntry = {
    id: `${regionId}:${key}`,
    regionId,
    key,
    bytes,
    updatedAt: Date.now(),
  };
  await runTx(STORE_TILES_STAGING, 'readwrite', (s) => s.put(entry));
}

export async function getStagedVectorTile(
  regionId: string,
  z: number,
  x: number,
  y: number
): Promise<ArrayBuffer | null> {
  const id = `${regionId}:${z}/${x}/${y}`;
  const entry = await runTx<StoredStagedTileEntry | undefined>(
    STORE_TILES_STAGING,
    'readonly',
    (s) => s.get(id)
  );
  return entry ? entry.bytes : null;
}

export async function getStagedVectorTilesForRegion(
  regionId: string
): Promise<{ z: number; x: number; y: number; key: string; bytes: ArrayBuffer }[]> {
  const db = await openOfflineDb();
  const entries = await new Promise<StoredStagedTileEntry[]>((resolve, reject) => {
    const tx = db.transaction(STORE_TILES_STAGING, 'readonly');
    const index = tx.objectStore(STORE_TILES_STAGING).index('regionId');
    const req = index.getAll(IDBKeyRange.only(regionId));
    req.onsuccess = () => resolve((req.result as StoredStagedTileEntry[]) || []);
    req.onerror = () => reject(req.error);
  });
  const out: { z: number; x: number; y: number; key: string; bytes: ArrayBuffer }[] = [];
  for (const val of entries) {
    if (!val.bytes || val.bytes.byteLength === 0) continue;
    const parts = val.key.split('/');
    if (parts.length === 3) {
      out.push({
        z: Number(parts[0]),
        x: Number(parts[1]),
        y: Number(parts[2]),
        key: val.key,
        bytes: val.bytes,
      });
    }
  }
  return out;
}

async function clearIndexedStoreByRegion(storeName: string, regionId: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const index = store.index('regionId');
    const req = index.getAllKeys(IDBKeyRange.only(regionId));
    req.onsuccess = () => {
      for (const k of req.result) store.delete(k);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveStagedGraph(graph: StoredRoadGraph): Promise<void> {
  await runTx(STORE_GRAPHS_STAGING, 'readwrite', (s) => s.put(graph));
}

export async function getStagedGraph(regionId: string): Promise<StoredRoadGraph | undefined> {
  return runTx<StoredRoadGraph | undefined>(STORE_GRAPHS_STAGING, 'readonly', (s) => s.get(regionId));
}

export async function saveStagedPlaces(regionId: string, places: StoredPlace[]): Promise<void> {
  await clearIndexedStoreByRegion(STORE_PLACES_STAGING, regionId);
  if (places.length === 0) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PLACES_STAGING, 'readwrite');
    const store = tx.objectStore(STORE_PLACES_STAGING);
    for (const p of places) store.put({ ...p, regionId });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getStagedPlaces(regionId: string): Promise<StoredPlace[]> {
  const db = await openOfflineDb();
  return new Promise<StoredPlace[]>((resolve, reject) => {
    const tx = db.transaction(STORE_PLACES_STAGING, 'readonly');
    const index = tx.objectStore(STORE_PLACES_STAGING).index('regionId');
    const req = index.getAll(IDBKeyRange.only(regionId));
    req.onsuccess = () => resolve((req.result as StoredPlace[]) || []);
    req.onerror = () => reject(req.error);
  });
}

export async function saveStagedTrafficSigns(
  regionId: string,
  signs: TrafficSignItem[]
): Promise<void> {
  await clearIndexedStoreByRegion(STORE_TRAFFIC_SIGNS_STAGING, regionId);
  if (signs.length === 0) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_TRAFFIC_SIGNS_STAGING, 'readwrite');
    const store = tx.objectStore(STORE_TRAFFIC_SIGNS_STAGING);
    for (const s of signs) store.put({ ...s, regionId });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getStagedTrafficSigns(regionId: string): Promise<TrafficSignItem[]> {
  const db = await openOfflineDb();
  return new Promise<TrafficSignItem[]>((resolve, reject) => {
    const tx = db.transaction(STORE_TRAFFIC_SIGNS_STAGING, 'readonly');
    const index = tx.objectStore(STORE_TRAFFIC_SIGNS_STAGING).index('regionId');
    const req = index.getAll(IDBKeyRange.only(regionId));
    req.onsuccess = () => resolve((req.result as TrafficSignItem[]) || []);
    req.onerror = () => reject(req.error);
  });
}

export async function clearStagedRegionUpdate(regionId: string): Promise<void> {
  const db = await openOfflineDb();
  await clearIndexedStoreByRegion(STORE_TILES_STAGING, regionId);
  await clearIndexedStoreByRegion(STORE_PLACES_STAGING, regionId);
  await clearIndexedStoreByRegion(STORE_TRAFFIC_SIGNS_STAGING, regionId);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_GRAPHS_STAGING, 'readwrite');
    tx.objectStore(STORE_GRAPHS_STAGING).delete(regionId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Atomically promotes a verified staged region update into the live stores.
 * Live tiles, graph, places, signs, and record are only replaced inside a single
 * readwrite transaction AFTER all staged payloads exist and passed SHA-256 verification.
 */
export async function commitStagedRegionUpdate(
  regionId: string,
  nextRecord: DownloadedRegionRecord
): Promise<void> {
  const [stagedTiles, stagedGraph, stagedPlaces, stagedSigns] = await Promise.all([
    getStagedVectorTilesForRegion(regionId),
    getStagedGraph(regionId),
    getStagedPlaces(regionId),
    getStagedTrafficSigns(regionId),
  ]);

  if (!stagedGraph || stagedTiles.length === 0) {
    throw new Error('Staged update is incomplete; live region was kept untouched.');
  }

  const db = await openOfflineDb();

  // Promote staged vector tiles into the live shared tile store (single tx per batch or single tx)
  const stagedKeys = new Set<string>(stagedTiles.map((t) => t.key));
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(
      [
        STORE_REGIONS,
        STORE_GRAPHS,
        STORE_PLACES,
        STORE_TRAFFIC_SIGNS,
        STORE_TILES,
        STORE_TILES_STAGING,
        STORE_GRAPHS_STAGING,
        STORE_PLACES_STAGING,
        STORE_TRAFFIC_SIGNS_STAGING,
      ],
      'readwrite'
    );

    // 1. Update live tiles with staged bytes (and remove stale regionId tag on orphaned old tiles)
    const liveTileStore = tx.objectStore(STORE_TILES);
    const putStagedTiles = () => {
      for (const st of stagedTiles) {
        const gReq = liveTileStore.get(st.key);
        gReq.onsuccess = () => {
          const existing = gReq.result as StoredTileEntry | undefined;
          const regionIds = existing
            ? Array.from(new Set([...existing.regionIds, regionId]))
            : [regionId];
          liveTileStore.put({
            key: st.key,
            regionIds,
            bytes: st.bytes,
            updatedAt: Date.now(),
          } satisfies StoredTileEntry);
        };
      }
    };
    const cleanupReq = liveTileStore.openCursor();
    cleanupReq.onsuccess = () => {
      const cursor = cleanupReq.result;
      if (!cursor) {
        putStagedTiles();
        return;
      }
      const val = cursor.value as StoredTileEntry;
      if (val.regionIds.includes(regionId) && !stagedKeys.has(val.key)) {
        const nextIds = val.regionIds.filter((r) => r !== regionId);
        if (nextIds.length === 0) cursor.delete();
        else cursor.update({ ...val, regionIds: nextIds });
      }
      cursor.continue();
    };

    // 2. Replace live places atomically
    const placesStore = tx.objectStore(STORE_PLACES);
    const oldPlaceKeysReq = placesStore.index('regionId').getAllKeys(IDBKeyRange.only(regionId));
    oldPlaceKeysReq.onsuccess = () => {
      for (const k of oldPlaceKeysReq.result) placesStore.delete(k);
      for (const p of stagedPlaces) placesStore.put({ ...p, regionId });
    };

    // 3. Replace live traffic signs atomically
    const signsStore = tx.objectStore(STORE_TRAFFIC_SIGNS);
    const oldSignKeysReq = signsStore.index('regionId').getAllKeys(IDBKeyRange.only(regionId));
    oldSignKeysReq.onsuccess = () => {
      for (const k of oldSignKeysReq.result) signsStore.delete(k);
      for (const s of stagedSigns) signsStore.put({ ...s, regionId });
    };

    // 4. Replace live road graph + region metadata record
    tx.objectStore(STORE_GRAPHS).put(stagedGraph);
    tx.objectStore(STORE_REGIONS).put(nextRecord);

    // 5. Clear staging entries inside the same transaction
    tx.objectStore(STORE_GRAPHS_STAGING).delete(regionId);
    const stTileKeys = tx.objectStore(STORE_TILES_STAGING).index('regionId').getAllKeys(IDBKeyRange.only(regionId));
    stTileKeys.onsuccess = () => {
      const s = tx.objectStore(STORE_TILES_STAGING);
      for (const k of stTileKeys.result) s.delete(k);
    };
    const stPlaceKeys = tx.objectStore(STORE_PLACES_STAGING).index('regionId').getAllKeys(IDBKeyRange.only(regionId));
    stPlaceKeys.onsuccess = () => {
      const s = tx.objectStore(STORE_PLACES_STAGING);
      for (const k of stPlaceKeys.result) s.delete(k);
    };
    const stSignKeys = tx.objectStore(STORE_TRAFFIC_SIGNS_STAGING).index('regionId').getAllKeys(IDBKeyRange.only(regionId));
    stSignKeys.onsuccess = () => {
      const s = tx.objectStore(STORE_TRAFFIC_SIGNS_STAGING);
      for (const k of stSignKeys.result) s.delete(k);
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  clearRegionUpdateEntry(regionId);
}

// ---------------------------------------------------------------------------
// Offline-persisted Update Notification Metadata (localStorage)
// ---------------------------------------------------------------------------

export function saveRegionUpdatesMap(map: Record<string, RegionUpdateInfo>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(UPDATES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadRegionUpdatesMap(): Record<string, RegionUpdateInfo> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(UPDATES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, RegionUpdateInfo>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function clearRegionUpdateEntry(regionId: string): void {
  const current = loadRegionUpdatesMap();
  if (!(regionId in current)) return;
  delete current[regionId];
  saveRegionUpdatesMap(current);
}

export function saveUpdatesLastCheckedAt(ts: number): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(UPDATES_META_KEY, JSON.stringify({ lastCheckedAt: ts }));
  } catch {
    // Ignore
  }
}

export function loadUpdatesLastCheckedAt(): number | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(UPDATES_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { lastCheckedAt?: number };
    return typeof parsed.lastCheckedAt === 'number' ? parsed.lastCheckedAt : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Persistent Offline Map Font Glyphs (survives app restarts & APK offline mode)
// ---------------------------------------------------------------------------

interface StoredGlyphEntry {
  key: string; // `${fontstack}/${range}`
  bytes: ArrayBuffer;
  updatedAt: number;
}

export async function saveGlyphBytes(key: string, bytes: ArrayBuffer): Promise<void> {
  if (!bytes || bytes.byteLength === 0) return;
  try {
    const entry: StoredGlyphEntry = { key, bytes: bytes.slice(0), updatedAt: Date.now() };
    await runTx(STORE_GLYPHS, 'readwrite', (s) => s.put(entry));
  } catch {
    // Non-fatal quota / private-mode failure
  }
}

export async function getGlyphBytes(key: string): Promise<ArrayBuffer | null> {
  try {
    const entry = await runTx<StoredGlyphEntry | undefined>(STORE_GLYPHS, 'readonly', (s) => s.get(key));
    return entry?.bytes && entry.bytes.byteLength > 0 ? entry.bytes : null;
  } catch {
    return null;
  }
}

export async function countStoredGlyphs(): Promise<number> {
  try {
    return await runTx<number>(STORE_GLYPHS, 'readonly', (s) => s.count());
  } catch {
    return 0;
  }
}

