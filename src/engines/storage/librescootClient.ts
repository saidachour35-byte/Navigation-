import type { DownloadedRegionRecord, RegionProgress, SupportedLanguage } from '../../types/navigation';
import {
  LibrescootLiveRegion,
  fetchLibrescootCatalog,
} from './librescootCatalog';
import {
  deleteLocalMbtilesDatabase,
  importLocalMbtilesFromResumable,
  verifyLocalMbtilesIntegrity,
} from './localMbtilesClient';
import { deleteRegionComplete, saveRegionRecord } from './offlineDb';
import { StreamingSha256, computeBlobSha256 } from './sha256';
import {
  registerLocalMbtilesRegion,
  unregisterLocalMbtilesRegion,
} from './tileProtocol';
import {
  LibrescootRequestError,
  fetchSliceWithProxyFallback,
  getLibrescootNetworkDiagnostics,
  isAbortError,
  isNativeCapacitorRuntime,
  isSafeDirectLibrescootUrl,
  shouldFallbackToDirectLibrescootStatus,
  validateRangeSliceResponse,
} from './librescootRangeHelper';

export {
  LibrescootRequestError,
  fetchSliceWithProxyFallback,
  getLibrescootNetworkDiagnostics,
  isAbortError,
  isSafeDirectLibrescootUrl,
  shouldFallbackToDirectLibrescootStatus,
  validateRangeSliceResponse,
};

const IDB_NAME = 'achour_librescoot_resumable_v1';
const IDB_VERSION = 1;
const STORE_CHUNKS = 'chunks';
const STORE_META = 'meta';
const OPFS_DIR = 'achour-mbtiles';
const WEB_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB HTTP Range slices on web/preview
const NATIVE_CHUNK_BYTES = 1 * 1024 * 1024; // 1 MB HTTP Range slices across Android Capacitor bridge

interface ResumableMeta {
  pkgKey: string;
  regionId: string;
  assetName: string;
  releaseTag: string;
  expectedSha256: string | null;
  totalBytes: number;
  downloadedBytes: number;
  chunkCount: number;
  storage: 'opfs' | 'idb-chunks';
  updatedAt: number;
}

function openResumableIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        db.createObjectStore(STORE_CHUNKS);
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'pkgKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open Librescoot resumable DB'));
  });
}

async function getMeta(pkgKey: string): Promise<ResumableMeta | null> {
  const db = await openResumableIdb();
  try {
    return await new Promise<ResumableMeta | null>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get(pkgKey);
      req.onsuccess = () => resolve((req.result as ResumableMeta | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function saveMeta(meta: ResumableMeta): Promise<void> {
  const db = await openResumableIdb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).put(meta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function deleteMetaAndChunks(pkgKey: string, chunkCount: number): Promise<void> {
  const db = await openResumableIdb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_META, STORE_CHUNKS], 'readwrite');
      tx.objectStore(STORE_META).delete(pkgKey);
      const chunksStore = tx.objectStore(STORE_CHUNKS);
      for (let i = 0; i < chunkCount; i++) {
        chunksStore.delete(`${pkgKey}:${i}`);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function putIdbChunk(pkgKey: string, chunkIndex: number, blob: Blob): Promise<void> {
  const db = await openResumableIdb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_CHUNKS, 'readwrite');
      tx.objectStore(STORE_CHUNKS).put({ blob }, `${pkgKey}:${chunkIndex}`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function getIdbChunkBlob(pkgKey: string, chunkIndex: number): Promise<Blob | null> {
  const db = await openResumableIdb();
  try {
    return await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(STORE_CHUNKS, 'readonly');
      const req = tx.objectStore(STORE_CHUNKS).get(`${pkgKey}:${chunkIndex}`);
      req.onsuccess = () => resolve((req.result as { blob?: Blob } | undefined)?.blob ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function getOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_DIR, { create: true });
  } catch {
    return null;
  }
}

function supportsMainThreadOpfsWritable(): boolean {
  try {
    return (
      typeof FileSystemFileHandle !== 'undefined' &&
      typeof (FileSystemFileHandle.prototype as unknown as { createWritable?: unknown }).createWritable === 'function'
    );
  } catch {
    return false;
  }
}

export async function clearLibrescootStaging(regionId: string, assetName?: string | null): Promise<void> {
  const pkgKey = `ls:${regionId}`;
  try {
    const meta = await getMeta(pkgKey);
    if (meta) {
      await deleteMetaAndChunks(pkgKey, meta.chunkCount);
      if (meta.storage === 'opfs') {
        const dir = await getOpfsDir();
        if (dir) {
          await dir.removeEntry(meta.assetName).catch(() => undefined);
        }
      }
    } else if (assetName) {
      const dir = await getOpfsDir();
      if (dir) {
        await dir.removeEntry(assetName).catch(() => undefined);
      }
    }
  } catch {
    // Non-fatal cleanup
  }
}

export interface LibrescootDownloadOptions {
  region: LibrescootLiveRegion;
  lang: SupportedLanguage;
  signal: AbortSignal;
  isUpdate?: boolean;
  onProgress: (progress: RegionProgress) => void;
  fetchFn?: typeof fetch;
}

/**
 * Resumable HTTP Range downloader for official Librescoot `.mbtiles` files via `/api/librescoot/proxy/:regionId`,
 * automatically falling back to the allowlisted HTTPS direct GitHub Release URL on 404/429/5xx or network failure.
 * Strictly verifies SHA-256 against the official GitHub Release digest and runs SQLite + tile integrity
 * verification inside OPFS SAHPool BEFORE marking the region as installed/verified.
 */
export async function downloadAndInstallLibrescootRegion(
  opts: LibrescootDownloadOptions
): Promise<DownloadedRegionRecord> {
  const { region, lang, signal, isUpdate, onProgress } = opts;
  if (!region.available || !region.assetName) {
    throw new Error('This Librescoot region does not currently have an available MBTiles file.');
  }
  const assetName = region.assetName;
  const totalExpected = region.fileSizeBytes ?? 0;
  if (totalExpected <= 0) {
    throw new Error('Librescoot asset file size is unknown.');
  }

  const pkgKey = `ls:${region.id}`;
  const proxyUrl = `/api/librescoot/proxy/${encodeURIComponent(region.id)}`;
  let usingDirectFallback = false;
  let resolvedDirectUrl: string | null = null;
  const fetchImpl = opts.fetchFn ?? fetch;
  const isNative = isNativeCapacitorRuntime();
  const sliceChunkBytes = isNative && !opts.fetchFn ? NATIVE_CHUNK_BYTES : WEB_CHUNK_BYTES;

  // Ask Android WebView / browser for persistent storage quota best-effort without blocking download
  if (typeof navigator !== 'undefined' && typeof navigator.storage?.persist === 'function') {
    void navigator.storage.persist().catch(() => false);
  }

  const opfsDir = await getOpfsDir();
  const opfsWritableSupported = Boolean(opfsDir) && supportsMainThreadOpfsWritable();

  let meta = await getMeta(pkgKey);
  // Reset partial state if a newer release replaced the target file or expected SHA changed
  if (
    meta &&
    (meta.releaseTag !== region.releaseTag ||
      meta.totalBytes !== totalExpected ||
      meta.assetName !== assetName)
  ) {
    await clearLibrescootStaging(region.id, meta.assetName);
    meta = null;
  }

  let storage: 'opfs' | 'idb-chunks' = meta?.storage ?? (opfsWritableSupported ? 'opfs' : 'idb-chunks');
  let offset = meta?.downloadedBytes ?? 0;
  let chunkCount = meta?.chunkCount ?? 0;

  let opfsWritable: FileSystemWritableFileStream | null = null;
  if (storage === 'opfs' && opfsDir) {
    try {
      const fileHandle = await opfsDir.getFileHandle(assetName, { create: true });
      if (typeof (fileHandle as unknown as { createWritable?: unknown }).createWritable !== 'function') {
        throw new Error('FileSystemFileHandle.createWritable is unavailable in this WebView');
      }
      let existingSize = 0;
      if (offset > 0) {
        const existingFile = await fileHandle.getFile();
        existingSize = existingFile.size;
        if (existingSize < offset) {
          offset = existingSize;
        }
      }
      opfsWritable = await fileHandle.createWritable({ keepExistingData: offset > 0 });
      if (offset > 0) {
        if (existingSize > offset) {
          await opfsWritable.truncate(offset);
        }
        await opfsWritable.seek(offset);
      }
    } catch (opfsErr) {
      if (opfsWritable) {
        await opfsWritable.close().catch(() => undefined);
        opfsWritable = null;
      }
      // On Android WebView builds where OPFS getDirectory exists but createWritable is disabled,
      // fall back cleanly to chunked IndexedDB staging (if no OPFS bytes were already committed).
      if (offset === 0) {
        console.warn('[LibrescootClient] OPFS createWritable unavailable, falling back to IDB chunk staging:', opfsErr);
        await opfsDir.removeEntry(assetName).catch(() => undefined);
        storage = 'idb-chunks';
      } else {
        throw new LibrescootRequestError({
          stage: 'storage',
          transport: isNative ? 'capacitor-native-http' : 'web-fetch',
          url: region.downloadUrl || proxyUrl,
          errorType: opfsErr instanceof Error ? opfsErr.name : 'OpfsResumeError',
          detail: `Failed to resume OPFS staging for ${assetName} at offset ${offset}: ${
            opfsErr instanceof Error ? opfsErr.message : String(opfsErr)
          }`,
          cause: opfsErr,
        });
      }
    }
  }

  if (storage === 'idb-chunks') {
    // Recompute exact downloaded bytes from stored IDB chunks if resuming
    if (chunkCount > 0) {
      let verifiedBytes = 0;
      let validCount = 0;
      for (let i = 0; i < chunkCount; i++) {
        const b = await getIdbChunkBlob(pkgKey, i);
        if (!b) break;
        verifiedBytes += b.size;
        validCount++;
      }
      offset = verifiedBytes;
      chunkCount = validCount;
    }
  }

  meta = {
    pkgKey,
    regionId: region.id,
    assetName,
    releaseTag: region.releaseTag || 'unknown',
    expectedSha256: region.sha256 ?? null,
    totalBytes: totalExpected,
    downloadedBytes: offset,
    chunkCount,
    storage,
    updatedAt: Date.now(),
  };
  await saveMeta(meta);

  let serverSha256 = region.sha256 ?? null;

  try {
    while (offset < totalExpected) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const rangeEnd = Math.min(totalExpected - 1, offset + sliceChunkBytes - 1);
      const sliceAttempt = await fetchSliceWithProxyFallback({
        proxyUrl,
        directUrl: region.downloadUrl,
        resolvedDirectUrl,
        offset,
        rangeEnd,
        usingDirectFallback,
        signal,
        fetchFn: fetchImpl,
      });
      const res = sliceAttempt.res;
      usingDirectFallback = sliceAttempt.usingDirectFallback;
      resolvedDirectUrl = sliceAttempt.resolvedDirectUrl;

      const hdrSha = res.headers.get('x-librescoot-sha256');
      if (hdrSha && /^[a-f0-9]{64}$/i.test(hdrSha.trim())) {
        serverSha256 = hdrSha.trim().toLowerCase();
      }

      const { status, buf } = await validateRangeSliceResponse({
        res,
        assetName,
        offset,
        rangeEnd,
        totalExpected,
        signal,
      });

      // Only reset resume position AFTER full HTTP 200 body has been validated against totalExpected
      if (status === 200 && offset > 0) {
        offset = 0;
        chunkCount = 0;
        if (opfsWritable) {
          await opfsWritable.seek(0);
          await opfsWritable.truncate(0);
        }
      }

      if (opfsWritable) {
        await opfsWritable.write(buf);
      } else {
        await putIdbChunk(pkgKey, chunkCount, new Blob([buf]));
        chunkCount++;
      }

      offset += buf.byteLength;
      meta.downloadedBytes = offset;
      meta.chunkCount = chunkCount;
      meta.expectedSha256 = serverSha256;
      meta.updatedAt = Date.now();
      await saveMeta(meta);

      const pct = Math.min(82, Math.round((offset / totalExpected) * 82));
      const endpointHost =
        usingDirectFallback && isSafeDirectLibrescootUrl(region.downloadUrl)
          ? new URL(resolvedDirectUrl || region.downloadUrl!).hostname
          : 'downloads.librescoot.org';
      const endpointLabel =
        sliceAttempt.transport === 'capacitor-native-http'
          ? `${endpointHost} (Android Native)`
          : endpointHost;
      onProgress({
        regionId: region.id,
        status: 'downloading',
        phase: 'tiles',
        progress: pct,
        downloadedBytes: offset,
        totalEstimateBytes: totalExpected,
        tileDone: 0,
        tileTotal: 0,
        isUpdate,
        activeEndpoint: endpointLabel,
        statusMessage: `${(offset / (1024 * 1024)).toFixed(1)} / ${(totalExpected / (1024 * 1024)).toFixed(1)} MB`,
      });

      // Full body returned in one response (already validated buf.byteLength === totalExpected)
      if (status === 200) {
        break;
      }
    }

    if (offset !== totalExpected) {
      throw new Error(
        `Incomplete download for ${assetName}: got ${offset} bytes, expected ${totalExpected} bytes.`
      );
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
        // Ignore close error on abort
      }
    }
    throw err;
  }

  // Phase 2: Actual SHA-256 verification BEFORE import or declaring completed!
  onProgress({
    regionId: region.id,
    status: 'verifying',
    phase: 'verify',
    progress: 84,
    downloadedBytes: offset,
    totalEstimateBytes: totalExpected,
    tileDone: 0,
    tileTotal: 0,
    isUpdate,
    statusMessage: 'SHA-256...',
  });

  let actualSha256 = '';
  if (storage === 'opfs' && opfsDir) {
    const fileHandle = await opfsDir.getFileHandle(assetName, { create: false });
    const file = await fileHandle.getFile();
    if (file.size !== totalExpected) {
      throw new Error(`Downloaded size mismatch: got ${file.size} bytes, expected ${totalExpected} bytes.`);
    }
    actualSha256 = await computeBlobSha256(file, {
      signal,
      onProgress: (hashed, total) => {
        const pct = 84 + Math.round((hashed / Math.max(1, total)) * 8);
        onProgress({
          regionId: region.id,
          status: 'verifying',
          phase: 'verify',
          progress: Math.min(92, pct),
          downloadedBytes: offset,
          totalEstimateBytes: totalExpected,
          tileDone: 0,
          tileTotal: 0,
          isUpdate,
          statusMessage: `SHA-256 ${Math.round((hashed / Math.max(1, total)) * 100)}%`,
        });
      },
    });
  } else {
    const hasher = new StreamingSha256();
    let hashed = 0;
    for (let i = 0; i < chunkCount; i++) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const b = await getIdbChunkBlob(pkgKey, i);
      if (!b) throw new Error(`Missing staged MBTiles chunk ${i} during SHA-256 verification.`);
      const arr = new Uint8Array(await b.arrayBuffer());
      hasher.update(arr);
      hashed += arr.byteLength;
      const pct = 84 + Math.round((hashed / Math.max(1, offset)) * 8);
      onProgress({
        regionId: region.id,
        status: 'verifying',
        phase: 'verify',
        progress: Math.min(92, pct),
        downloadedBytes: offset,
        totalEstimateBytes: totalExpected,
        tileDone: 0,
        tileTotal: 0,
        isUpdate,
        statusMessage: `SHA-256 ${Math.round((hashed / Math.max(1, offset)) * 100)}%`,
      });
    }
    actualSha256 = hasher.digestHex();
  }

  if (!serverSha256) {
    throw new Error('Official Librescoot SHA-256 digest unavailable; refusing unverified installation.');
  }
  if (actualSha256.toLowerCase() !== serverSha256.toLowerCase()) {
    await clearLibrescootStaging(region.id, assetName);
    throw new Error(
      `SHA-256 mismatch for ${assetName}: expected ${serverSha256.slice(0, 12)}…, got ${actualSha256.slice(0, 12)}…`
    );
  }

  // Phase 3: Stream-import into OPFS SAHPool SQLite worker
  onProgress({
    regionId: region.id,
    status: 'verifying',
    phase: 'verify',
    progress: 93,
    downloadedBytes: offset,
    totalEstimateBytes: totalExpected,
    tileDone: 0,
    tileTotal: 0,
    isUpdate,
    statusMessage: 'Installing MBTiles...',
  });

  const summary = await importLocalMbtilesFromResumable({
    regionId: region.id,
    source: storage,
    fileName: assetName,
    pkgKey,
    chunkCount,
    totalBytes: offset,
    deleteStagingAfter: storage === 'opfs',
    onProgress: (written, total) => {
      const pct = 93 + Math.round((written / Math.max(1, total)) * 4);
      onProgress({
        regionId: region.id,
        status: 'verifying',
        phase: 'verify',
        progress: Math.min(97, pct),
        downloadedBytes: offset,
        totalEstimateBytes: totalExpected,
        tileDone: 0,
        tileTotal: 0,
        isUpdate,
        statusMessage: `Importing ${Math.round((written / Math.max(1, total)) * 100)}%`,
      });
    },
  });

  // Clean up IDB chunk staging once safely inside SAHPool
  await deleteMetaAndChunks(pkgKey, chunkCount);

  // Phase 4: Verify live SQLite integrity + multi-zoom real VectorTile/PBF parsing
  const integrity = await verifyLocalMbtilesIntegrity(region.id);
  if (!integrity.ok) {
    await deleteLocalMbtilesDatabase(region.id);
    const sampleSummary = integrity.sampledTiles
      .map(
        (t) =>
          `z${t.zoom}:${t.encoding}${t.isEmptyTile ? '(empty)' : t.parsedOk ? `(${t.featureCount}f)` : '(ERR)'}`
      )
      .join(', ');
    throw new Error(
      `MBTiles integrity check failed [encoding=${integrity.detectedEncoding}, tiles=${integrity.tileCount}, samples=${sampleSummary || 'none'}]: ${integrity.failureReasons.join('; ')}`
    );
  }

  // Phase 5: Activate inside `achour-offline://` tile protocol
  registerLocalMbtilesRegion(summary);

  const now = Date.now();
  const hasRoutingSqlite = false;
  const record: DownloadedRegionRecord = {
    id: region.id,
    name: region.name[lang] || region.name.en,
    bbox: summary.bounds,
    center: summary.center,
    version: region.releaseTag || summary.version,
    installedAt: now,
    lastUpdatedAt: now,
    snapshotVersion: region.releaseTag || summary.version,
    installedDataDate: region.publishedAt ?? undefined,
    isPriorityState: Boolean(region.priority),
    isPartialBundle: false,
    sizeBytes: totalExpected,
    pmtilesSizeBytes: totalExpected,
    tileCount: summary.tileCount,
    poiCount: summary.placesCount,
    roadNodeCount: 0,
    roadEdgeCount: 0,
    sha256: actualSha256,
    pmtilesSha256: actualSha256,
    verified: true,
    verificationReport: {
      ok: true,
      verifiedAt: now,
      packageVersion: region.releaseTag || summary.version,
      activeFileName: assetName,
      pmtilesCheck: {
        ok: true,
        sha256: actualSha256,
        expectedSha256: serverSha256,
        shaMatched: true,
        minZoom: summary.minZoom,
        maxZoom: summary.maxZoom,
        boundsValid: integrity.boundsValid,
        addressedTiles: summary.tileCount,
        sampleTileOk: integrity.sampleTileOk,
        sampleZoom: summary.maxZoom,
      },
      failureReasons: hasRoutingSqlite
        ? []
        : ['No regional SQLite OSM routing DB installed (oneway/turn restrictions require .sqlite package).'],
    },
    sourceType: 'librescoot-mbtiles',
    pmtilesTileType: 'mvt',
    pmtilesSchema: 'librescoot',
    pmtilesZoomRange: [summary.minZoom, summary.maxZoom],
    pmtilesLayers: summary.vectorLayers,
    activeFileName: assetName,
    isActiveSource: true,
    persistedInIdb: true,
    searchIndexStatus: summary.hasGeocodingTables ? 'rebuilt' : 'metadata-only',
    searchIndexDetail: summary.hasGeocodingTables
      ? `${summary.placesCount} places · ${summary.streetsCount} streets · ${summary.postcodesCount} postcodes`
      : 'MBTiles without embedded geocoding tables',
    extractionMode: 'librescoot-mbtiles',
    coverageComplete: true,
    embeddedGeocodingCounts: {
      places: summary.placesCount,
      streets: summary.streetsCount,
      postcodes: summary.postcodesCount,
      hasGeocodingTables: summary.hasGeocodingTables,
    },
  };

  await saveRegionRecord(record);
  return record;
}

export async function deleteLibrescootRegion(regionId: string, assetName?: string | null): Promise<void> {
  unregisterLocalMbtilesRegion(regionId);
  await deleteLocalMbtilesDatabase(regionId);
  await clearLibrescootStaging(regionId, assetName);
  await deleteRegionComplete(regionId);
}

export async function checkLibrescootUpdates(
  installedRecords: DownloadedRegionRecord[]
): Promise<{
  catalogRegions: LibrescootLiveRegion[];
  updatesByRegionId: Record<string, { availableTag: string; availableDate: string; fileSizeBytes: number | null }>;
}> {
  const catalog = await fetchLibrescootCatalog();
  const byId = new Map(catalog.regions.map((r) => [r.id, r]));
  const updatesByRegionId: Record<
    string,
    { availableTag: string; availableDate: string; fileSizeBytes: number | null }
  > = {};

  for (const rec of installedRecords) {
    if (rec.sourceType !== 'librescoot-mbtiles') continue;
    const live = byId.get(rec.id);
    if (!live || !live.available || !live.releaseTag) continue;
    const installedTag = rec.snapshotVersion || rec.version;
    if (installedTag !== live.releaseTag) {
      updatesByRegionId[rec.id] = {
        availableTag: live.releaseTag,
        availableDate: live.publishedAt || '',
        fileSizeBytes: live.fileSizeBytes,
      };
    }
  }

  return { catalogRegions: catalog.regions, updatesByRegionId };
}
