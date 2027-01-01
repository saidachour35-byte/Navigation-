import type { DownloadedRegionRecord, RegionProgress } from '../../types/navigation';
import { saveRegionRecord } from './offlineDb';
import { importLocalSqliteFromResumable } from './localSqliteClient';
import { registerLocalPmtilesArchive } from './tileProtocol';
import { computeBlobSha256 } from './sha256';

export type ServerPackageKind = 'pmtiles' | 'sqlite';

export interface ServerExtractedPackageSummary {
  regionId: string;
  regionName: string;
  countryCode: string;
  bbox: [number, number, number, number];
  packageClass: 'full-regional-package' | 'partial-preview';
  visualMap: {
    fileSizeBytes: number;
    sha256: string;
    sourcePlanetVersion: string;
    sourceOsmDate: string | null;
    zoomRangeExtracted: [number, number];
    requiredPolygonTiles: number;
    extractedTiles: number;
    coveragePercent: number;
    packageClass: 'full-regional-package' | 'partial-preview';
  } | null;
  osmDatabase: {
    sqliteFileSizeBytes: number;
    sqliteSha256: string;
    addressesTotalCount: number;
    poisCount: number;
    roadWaysCount: number;
    roadSegmentsCount: number;
    turnRestrictionsCount: number;
    routeRelationsCount: number;
    fts5Enabled: boolean;
    packageClass: 'full-regional-package' | 'partial-preview';
  } | null;
  updatedAt: string;
}

export interface ResumableDownloadState {
  key: string;
  regionId: string;
  kind: ServerPackageKind;
  fileName: string;
  storageBackend: 'opfs' | 'idb-chunks';
  downloadedBytes: number;
  totalBytes: number;
  chunkSizeBytes: number;
  chunkCount: number;
  etag: string | null;
  expectedSha256: string | null;
  status: 'downloading' | 'paused' | 'completed' | 'error';
  error?: string;
  updatedAt: number;
}

const DEFAULT_CHUNK_BYTES = 2 * 1024 * 1024;
const IDB_NAME = 'achour_nav_resumable_pkgs_v1';
const IDB_VERSION = 1;
const STORE_META = 'meta';
const STORE_CHUNKS = 'chunks';

function openResumableDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        db.createObjectStore(STORE_CHUNKS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open resumable package IndexedDB'));
  });
}

async function idbGetMeta(key: string): Promise<ResumableDownloadState | null> {
  const db = await openResumableDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, 'readonly');
    const req = tx.objectStore(STORE_META).get(key);
    req.onsuccess = () => {
      db.close();
      resolve((req.result as ResumableDownloadState) ?? null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error('Failed to read download state'));
    };
  });
}

async function idbPutMeta(state: ResumableDownloadState): Promise<void> {
  const db = await openResumableDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put(state);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to persist download state'));
    };
  });
}

async function idbPutChunk(pkgKey: string, chunkIndex: number, blob: Blob): Promise<void> {
  const db = await openResumableDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CHUNKS, 'readwrite');
    tx.objectStore(STORE_CHUNKS).put({ id: `${pkgKey}:${chunkIndex}`, pkgKey, chunkIndex, blob });
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to persist chunk'));
    };
  });
}

async function idbDeleteChunks(pkgKey: string, chunkCount: number): Promise<void> {
  const db = await openResumableDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CHUNKS, 'readwrite');
    const store = tx.objectStore(STORE_CHUNKS);
    for (let i = 0; i < chunkCount; i++) {
      store.delete(`${pkgKey}:${i}`);
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to delete stale chunks'));
    };
  });
}

async function idbAssembleBlobView(pkgKey: string, chunkCount: number): Promise<Blob> {
  const db = await openResumableDb();
  const parts: Blob[] = [];
  try {
    for (let i = 0; i < chunkCount; i++) {
      const part = await new Promise<Blob | null>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, 'readonly');
        const req = tx.objectStore(STORE_CHUNKS).get(`${pkgKey}:${i}`);
        req.onsuccess = () => resolve((req.result as { blob?: Blob } | undefined)?.blob ?? null);
        req.onerror = () => reject(req.error ?? new Error(`Missing chunk ${i}`));
      });
      if (!part) throw new Error(`Missing persisted chunk ${i} for ${pkgKey}`);
      parts.push(part);
    }
  } finally {
    db.close();
  }
  return new Blob(parts, { type: 'application/octet-stream' });
}

async function supportsOpfs(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return false;
    const root = await navigator.storage.getDirectory();
    return Boolean(root);
  } catch {
    return false;
  }
}

async function getOpfsFileHandle(fileName: string, create: boolean): Promise<FileSystemFileHandle> {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('achour-offline', { create });
  return dir.getFileHandle(fileName, { create });
}

export async function listServerExtractedPackages(): Promise<ServerExtractedPackageSummary[]> {
  const res = await fetch('/api/offline/packages');
  if (!res.ok) throw new Error(`HTTP ${res.status} listing extracted server packages`);
  const data = (await res.json()) as { ok: boolean; packages?: ServerExtractedPackageSummary[] };
  return data.ok && Array.isArray(data.packages) ? data.packages : [];
}

export async function getResumableDownloadState(
  regionId: string,
  kind: ServerPackageKind
): Promise<ResumableDownloadState | null> {
  return idbGetMeta(`${regionId}:${kind}`);
}

export async function downloadServerPackageResumable(params: {
  regionId: string;
  kind: ServerPackageKind;
  expectedSha256?: string | null;
  chunkSizeBytes?: number;
  signal?: AbortSignal;
  onProgress?: (state: ResumableDownloadState) => void;
}): Promise<{ state: ResumableDownloadState; fileOrBlob: File | Blob }> {
  const safeRegion = encodeURIComponent(params.regionId);
  const url = `/api/offline/packages/${safeRegion}/download/${params.kind}`;
  const key = `${params.regionId}:${params.kind}`;
  const fileName = `${params.regionId}.${params.kind}`;
  const chunkSizeBytes = Math.max(256 * 1024, Math.min(8 * 1024 * 1024, params.chunkSizeBytes ?? DEFAULT_CHUNK_BYTES));
  const useOpfs = await supportsOpfs();

  const headRes = await fetch(url, { method: 'HEAD', signal: params.signal });
  if (!headRes.ok) throw new Error(`HTTP ${headRes.status} probing ${fileName}`);
  const totalBytes = Number(headRes.headers.get('content-length') || 0);
  const etag = headRes.headers.get('etag');
  const acceptsRanges = (headRes.headers.get('accept-ranges') || '').toLowerCase().includes('bytes');
  if (totalBytes <= 0) throw new Error(`Server did not report Content-Length for ${fileName}`);
  if (!acceptsRanges) {
    throw new Error(`Server endpoint for ${fileName} does not advertise Accept-Ranges: bytes`);
  }

  let state = await idbGetMeta(key);
  const serverChanged =
    state &&
    ((state.etag && etag && state.etag !== etag) ||
      (state.totalBytes > 0 && state.totalBytes !== totalBytes) ||
      state.storageBackend !== (useOpfs ? 'opfs' : 'idb-chunks'));

  if (!state || serverChanged) {
    if (state && state.storageBackend === 'idb-chunks' && state.chunkCount > 0) {
      await idbDeleteChunks(key, state.chunkCount).catch(() => undefined);
    }
    state = {
      key,
      regionId: params.regionId,
      kind: params.kind,
      fileName,
      storageBackend: useOpfs ? 'opfs' : 'idb-chunks',
      downloadedBytes: 0,
      totalBytes,
      chunkSizeBytes,
      chunkCount: 0,
      etag,
      expectedSha256: params.expectedSha256 ?? null,
      status: 'downloading',
      updatedAt: Date.now(),
    };
    await idbPutMeta(state);
  }

  if (state.status !== 'completed' || state.downloadedBytes < totalBytes) {
    state.status = 'downloading';
    state.error = undefined;
    state.updatedAt = Date.now();
    await idbPutMeta(state);
    params.onProgress?.({ ...state });

    let opfsWritable: FileSystemWritableFileStream | null = null;
    try {
      if (useOpfs) {
        const handle = await getOpfsFileHandle(fileName, true);
        opfsWritable = await handle.createWritable({ keepExistingData: true });
      }

      while (state.downloadedBytes < totalBytes) {
        if (params.signal?.aborted) {
          state.status = 'paused';
          state.updatedAt = Date.now();
          await idbPutMeta(state);
          params.onProgress?.({ ...state });
          throw new DOMException('Download paused by caller', 'AbortError');
        }

        const start = state.downloadedBytes;
        const end = Math.min(totalBytes - 1, start + state.chunkSizeBytes - 1);
        const res = await fetch(url, {
          headers: { Range: `bytes=${start}-${end}` },
          signal: params.signal,
        });
        if (res.status !== 206) {
          throw new Error(`Expected HTTP 206 Partial Content for bytes=${start}-${end}, got HTTP ${res.status}`);
        }
        const chunkBuf = await res.arrayBuffer();
        const expectedLen = end - start + 1;
        if (chunkBuf.byteLength !== expectedLen) {
          throw new Error(`Short Range read: expected ${expectedLen} bytes, received ${chunkBuf.byteLength}`);
        }

        if (opfsWritable) {
          await opfsWritable.seek(start);
          await opfsWritable.write(chunkBuf);
        } else {
          await idbPutChunk(key, state.chunkCount, new Blob([chunkBuf]));
        }

        state.downloadedBytes += chunkBuf.byteLength;
        state.chunkCount += 1;
        state.updatedAt = Date.now();
        await idbPutMeta(state);
        params.onProgress?.({ ...state });
      }

      if (opfsWritable) {
        await opfsWritable.close();
        opfsWritable = null;
      }
    } catch (err) {
      if (opfsWritable) {
        try {
          await opfsWritable.close();
        } catch {
          // ignore
        }
      }
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        state.status = 'error';
        state.error = err instanceof Error ? err.message : String(err);
        state.updatedAt = Date.now();
        await idbPutMeta(state);
        params.onProgress?.({ ...state });
      }
      throw err;
    }
  }

  const fileOrBlob = useOpfs
    ? await (await getOpfsFileHandle(fileName, false)).getFile()
    : await idbAssembleBlobView(key, state.chunkCount);

  const expectedSha = params.expectedSha256 || state.expectedSha256;
  if (expectedSha) {
    const actualSha = await computeBlobSha256(fileOrBlob);
    if (actualSha.toLowerCase() !== expectedSha.toLowerCase()) {
      state.status = 'error';
      state.error = `SHA-256 mismatch for ${fileName}: expected ${expectedSha}, got ${actualSha}`;
      state.updatedAt = Date.now();
      await idbPutMeta(state);
      params.onProgress?.({ ...state });
      throw new Error(state.error);
    }
  }

  // Set and persist 'completed' ONLY after successful SHA-256 verification
  state.status = 'completed';
  state.error = undefined;
  state.updatedAt = Date.now();
  await idbPutMeta(state);
  params.onProgress?.({ ...state });

  return { state, fileOrBlob };
}

export async function activatePersistedServerPmtiles(regionId: string): Promise<boolean> {
  const key = `${regionId}:pmtiles`;
  const state = await idbGetMeta(key);
  if (!state || state.status !== 'completed') return false;

  const fileOrBlob =
    state.storageBackend === 'opfs'
      ? await (await getOpfsFileHandle(state.fileName, false)).getFile()
      : await idbAssembleBlobView(key, state.chunkCount);

  await registerLocalPmtilesArchive({
    id: `server-pkg-${regionId}`,
    name: state.fileName,
    sizeBytes: fileOrBlob.size,
    installedAt: state.updatedAt,
    blob: fileOrBlob,
  });
  return true;
}

export async function getAllResumableDownloadStates(): Promise<ResumableDownloadState[]> {
  try {
    const db = await openResumableDb();
    return await new Promise<ResumableDownloadState[]>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).getAll();
      req.onsuccess = () => {
        db.close();
        resolve(Array.isArray(req.result) ? (req.result as ResumableDownloadState[]) : []);
      };
      req.onerror = () => {
        db.close();
        reject(req.error ?? new Error('Failed listing resumable downloads'));
      };
    });
  } catch {
    return [];
  }
}

export async function deleteResumableDownload(regionId: string): Promise<void> {
  const kinds: ServerPackageKind[] = ['pmtiles', 'sqlite'];
  for (const kind of kinds) {
    const key = `${regionId}:${kind}`;
    const state = await idbGetMeta(key).catch(() => null);
    if (state && state.storageBackend === 'idb-chunks' && state.chunkCount > 0) {
      await idbDeleteChunks(key, state.chunkCount).catch(() => undefined);
    }
    if (await supportsOpfs()) {
      try {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle('achour-offline', { create: false });
        await dir.removeEntry(`${regionId}.${kind}`);
      } catch {
        // Already deleted or never created
      }
    }
    try {
      const db = await openResumableDb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_META, 'readwrite');
        tx.objectStore(STORE_META).delete(key);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      });
    } catch {
      // ignore
    }
  }
}

/**
 * Checks if the backend has a ready extracted package (BOTH `.pmtiles` and `.sqlite`)
 * for the given region ID. Never throws on offline/network errors.
 */
export async function findReadyServerPackage(
  regionId: string
): Promise<ServerExtractedPackageSummary | null> {
  try {
    const list = await listServerExtractedPackages();
    const pkg = list.find((p) => p.regionId === regionId);
    if (!pkg || !pkg.visualMap || !pkg.osmDatabase) return null;
    if (pkg.visualMap.fileSizeBytes <= 0 || pkg.osmDatabase.sqliteFileSizeBytes <= 0) return null;
    return pkg;
  } catch {
    return null;
  }
}

/**
 * Downloads BOTH `.pmtiles` and `.sqlite` via resumable 2 MB HTTP Range chunks,
 * imports `.sqlite` directly into the on-device OPFS SAHPool WASM engine,
 * activates `.pmtiles` in MapLibre's custom protocol, and saves the region record
 * ONLY after both files complete and pass verification.
 */
export async function downloadAndActivateRegionalPackage(params: {
  pkg: ServerExtractedPackageSummary;
  displayName?: string;
  version?: string;
  signal?: AbortSignal;
  onProgress?: (progress: RegionProgress) => void;
}): Promise<DownloadedRegionRecord> {
  const { pkg } = params;
  if (!pkg.visualMap || !pkg.osmDatabase) {
    throw new Error(`Regional package ${pkg.regionId} is missing PMTiles or SQLite artifacts.`);
  }
  const regionId = pkg.regionId;
  const pmtilesTotal = pkg.visualMap.fileSizeBytes;
  const sqliteTotal = pkg.osmDatabase.sqliteFileSizeBytes;
  const combinedTotal = pmtilesTotal + sqliteTotal;

  let pmtilesDone = 0;
  let sqliteDone = 0;
  const existingPm = await getResumableDownloadState(regionId, 'pmtiles');
  const existingSq = await getResumableDownloadState(regionId, 'sqlite');
  if (existingPm && existingPm.totalBytes === pmtilesTotal) pmtilesDone = existingPm.downloadedBytes;
  if (existingSq && existingSq.totalBytes === sqliteTotal) sqliteDone = existingSq.downloadedBytes;

  const emitProgress = (
    status: RegionProgress['status'],
    phase: RegionProgress['phase'],
    overridePct?: number,
    error?: string
  ) => {
    const dl = Math.min(combinedTotal, pmtilesDone + sqliteDone);
    const pct =
      overridePct ??
      (combinedTotal > 0 ? Math.min(94, Math.round((dl / combinedTotal) * 90)) : 0);
    params.onProgress?.({
      regionId,
      status,
      phase,
      progress: pct,
      downloadedBytes: dl,
      totalEstimateBytes: combinedTotal,
      tileDone: pkg.visualMap!.extractedTiles,
      tileTotal: pkg.visualMap!.requiredPolygonTiles,
      activeEndpoint: 'server-package',
      ...(error ? { error } : {}),
    });
  };

  try {
    // 1. Download `.pmtiles` via resumable Range chunks
    emitProgress('downloading', 'tiles');
    await downloadServerPackageResumable({
      regionId,
      kind: 'pmtiles',
      expectedSha256: pkg.visualMap.sha256,
      signal: params.signal,
      onProgress: (st) => {
        pmtilesDone = st.downloadedBytes;
        emitProgress(st.status === 'paused' ? 'paused' : 'downloading', 'tiles');
      },
    });
    pmtilesDone = pmtilesTotal;

    // 2. Download `.sqlite` via resumable Range chunks
    emitProgress('downloading', 'roads');
    const sqliteDl = await downloadServerPackageResumable({
      regionId,
      kind: 'sqlite',
      expectedSha256: pkg.osmDatabase.sqliteSha256,
      signal: params.signal,
      onProgress: (st) => {
        sqliteDone = st.downloadedBytes;
        emitProgress(st.status === 'paused' ? 'paused' : 'downloading', 'roads');
      },
    });
    sqliteDone = sqliteTotal;

    // 3. Verify & import `.sqlite` into on-device OPFS SAHPool (streaming 2 MB slices, ZERO RAM bloat)
    emitProgress('verifying', 'verify', 92);
    const dbSummary = await importLocalSqliteFromResumable({
      regionId,
      source: sqliteDl.state.storageBackend,
      fileName: sqliteDl.state.fileName,
      pkgKey: sqliteDl.state.key,
      chunkCount: sqliteDl.state.chunkCount,
      totalBytes: sqliteDl.state.totalBytes,
      // Delete duplicate raw staging copy in OPFS after verified import to halve device storage
      deleteStagingAfter: sqliteDl.state.storageBackend === 'opfs',
      onProgress: (written, total) => {
        const importPct = total > 0 ? 92 + Math.round((written / total) * 5) : 95;
        emitProgress('verifying', 'verify', Math.min(97, importPct));
      },
    });

    // If IDB chunk backend was used, free duplicated raw SQLite chunks now that OPFS/DB holds it
    if (sqliteDl.state.storageBackend === 'idb-chunks' && sqliteDl.state.chunkCount > 0 && dbSummary.storageBackend === 'opfs-sahpool') {
      await idbDeleteChunks(sqliteDl.state.key, sqliteDl.state.chunkCount).catch(() => undefined);
    }

    // 4. Register `.pmtiles` archive for offline MapLibre rendering
    emitProgress('verifying', 'verify', 98);
    const pmActivated = await activatePersistedServerPmtiles(regionId);
    if (!pmActivated) {
      throw new Error(`Failed to activate local PMTiles archive for ${regionId}`);
    }

    const isComplete =
      pkg.packageClass === 'full-regional-package' &&
      pkg.visualMap.coveragePercent >= 99 &&
      dbSummary.roadWaysCount > 0 &&
      (dbSummary.addressesCount > 0 || dbSummary.poisCount > 0);

    const record: DownloadedRegionRecord = {
      id: regionId,
      name: params.displayName || pkg.regionName,
      bbox: pkg.bbox,
      center: [(pkg.bbox[0] + pkg.bbox[2]) / 2, (pkg.bbox[1] + pkg.bbox[3]) / 2],
      version: params.version || pkg.visualMap.sourcePlanetVersion || '2026',
      installedAt: Date.now(),
      lastUpdatedAt: Date.now(),
      snapshotVersion: pkg.visualMap.sourcePlanetVersion,
      installedDataDate: pkg.visualMap.sourceOsmDate ?? undefined,
      missingTileCount: Math.max(0, pkg.visualMap.requiredPolygonTiles - pkg.visualMap.extractedTiles),
      isPartialBundle: !isComplete,
      sizeBytes: combinedTotal,
      tileCount: pkg.visualMap.extractedTiles,
      poiCount: dbSummary.poisCount + dbSummary.placesCount,
      housenumberCount: dbSummary.addressesCount,
      roadNodeCount: dbSummary.roadWaysCount,
      roadEdgeCount: dbSummary.roadSegmentsCount,
      sha256: pkg.osmDatabase.sqliteSha256 || pkg.visualMap.sha256,
      verified: isComplete,
      sourceType: 'osm-bundle',
      pmtilesZoomRange: pkg.visualMap.zoomRangeExtracted,
      activeFileName: `${regionId}.pmtiles + ${regionId}.sqlite`,
      isActiveSource: true,
      persistedInIdb: true,
      searchIndexStatus: dbSummary.hasFts5 ? 'rebuilt' : 'partial',
      searchIndexDetail: `SQLite (${dbSummary.storageBackend}): ${dbSummary.addressesCount.toLocaleString('en-US')} addr · ${dbSummary.poisCount.toLocaleString('en-US')} POIs · ${dbSummary.roadWaysCount.toLocaleString('en-US')} roads · ${dbSummary.turnRestrictionsCount.toLocaleString('en-US')} restrictions`,
      extractionMode: 'osm-pbf-backend',
      coverageComplete: isComplete,
    };

    // Persist record ONLY after BOTH PMTiles and SQLite completed and verified
    await saveRegionRecord(record);
    emitProgress('installed', 'idle', 100);
    return record;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      emitProgress('paused', 'tiles');
      throw new Error('paused');
    }
    const msg = err instanceof Error ? err.message : String(err);
    emitProgress('error', 'tiles', undefined, msg);
    throw err;
  }
}

export async function searchServerPackageSqlite(params: {
  regionId: string;
  query: string;
  type?: 'all' | 'address' | 'poi';
  limit?: number;
}): Promise<
  Array<{
    entityType: string;
    entityId: number;
    display: string;
    city: string;
    postcode: string;
    category: string;
    lat: number;
    lon: number;
  }>
> {
  const qs = new URLSearchParams({
    q: params.query,
    type: params.type ?? 'all',
    limit: String(params.limit ?? 15),
  });
  const res = await fetch(`/api/offline/packages/${encodeURIComponent(params.regionId)}/search?${qs.toString()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} searching ${params.regionId} SQLite package`);
  const data = (await res.json()) as { ok: boolean; results?: Array<any> };
  return data.ok && Array.isArray(data.results) ? data.results : [];
}

export async function computeServerPackageRoute(params: {
  regionId: string;
  fromLat: number;
  fromLon: number;
  toLat: number;
  toLon: number;
}) {
  const qs = new URLSearchParams({
    fromLat: String(params.fromLat),
    fromLon: String(params.fromLon),
    toLat: String(params.toLat),
    toLon: String(params.toLon),
  });
  const res = await fetch(`/api/offline/packages/${encodeURIComponent(params.regionId)}/route?${qs.toString()}`);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status} routing ${params.regionId}`);
  }
  return data;
}
