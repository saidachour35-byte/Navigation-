import * as maplibregl from 'maplibre-gl';
import { Compression, PMTiles, Protocol, RangeResponse, Source, TileType } from 'pmtiles';
import {
  StoredPmtilesFile,
  getAllPmtilesFiles,
  getRasterTile,
  getVectorTile,
  hasAnyRasterTile,
} from './offlineDb';
import { BBox } from '../../types/navigation';
import { lonLatToTile } from '../../utils/geo';

export type LocalPmtilesTileType = 'mvt' | 'mlt' | 'png' | 'jpeg' | 'webp' | 'avif' | 'unknown';
export type LocalPmtilesSchema = 'openmaptiles' | 'protomaps' | 'unknown';
export type LocalPmtilesCompression = 'unknown' | 'none' | 'gzip' | 'brotli' | 'zstd';

export interface RegisteredLocalPmtiles {
  id: string;
  name: string;
  sizeBytes: number;
  installedAt: number;
  archive: PMTiles;
  tileType: LocalPmtilesTileType;
  tileCompression: LocalPmtilesCompression;
  internalCompression: LocalPmtilesCompression;
  schema: LocalPmtilesSchema;
  rasterKind: 'aerial' | 'dem' | null;
  vectorLayers: string[];
  bounds: BBox;
  center: [number, number];
  minZoom: number;
  maxZoom: number;
}

export interface LocalPmtilesSummary {
  version: number;
  count: number;
  hasVectorArchive: boolean;
  hasRasterAerial: boolean;
  hasRasterDem: boolean;
  minZoom: number;
  maxZoom: number;
  vectorSchema: LocalPmtilesSchema;
  primaryVectorArchiveId: string | null;
  archives: RegisteredLocalPmtiles[];
}

/**
 * Browser Blob-backed PMTiles Source.
 * Works identically for freshly selected `File` objects and persisted `Blob`s
 * reloaded from IndexedDB after app restart — zero internet dependency.
 */
export class BlobSource implements Source {
  private readonly key: string;
  private readonly blob: Blob;

  constructor(key: string, blob: Blob) {
    this.key = key;
    this.blob = blob;
  }

  getKey(): string {
    return this.key;
  }

  async getBytes(offset: number, length: number, signal?: AbortSignal): Promise<RangeResponse> {
    if (signal?.aborted) throw makeAbortError();
    const slice = this.blob.slice(offset, offset + length);
    const data = await slice.arrayBuffer();
    if (signal?.aborted) throw makeAbortError();
    return { data };
  }
}

let initialized = false;
let pmtilesProtocolRef: Protocol | null = null;
let hydrationPromise: Promise<void> | null = null;
let registryVersion = 0;
let cachedDbHasAerial = false;
let cachedDbHasDem = false;

const localPmtilesRegistry = new Map<string, RegisteredLocalPmtiles>();
const listeners = new Set<() => void>();

function notifyRegistryChange(): void {
  registryVersion++;
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // Ignore subscriber errors
    }
  }
}

let loggedFirstProtocolError = false;

function resetTileDiagnosticFlags(): void {
  loggedFirstProtocolError = false;
}

export function getRegisteredProtocolNames(): string[] {
  const protos = (maplibregl.config as { REGISTERED_PROTOCOLS?: Record<string, unknown> })
    ?.REGISTERED_PROTOCOLS;
  return protos ? Object.keys(protos) : [];
}

function logFirstProtocolError(context: string, detail: unknown): void {
  if (loggedFirstProtocolError) return;
  loggedFirstProtocolError = true;
  console.error(`[LOG 3] First tileProtocol.ts error (${context}):`, detail);
}

function mapCompression(c: Compression): LocalPmtilesCompression {
  switch (c) {
    case Compression.None:
      return 'none';
    case Compression.Gzip:
      return 'gzip';
    case Compression.Brotli:
      return 'brotli';
    case Compression.Zstd:
      return 'zstd';
    default:
      return 'unknown';
  }
}

function isGzipMagicBytes(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 2) return false;
  const view = new Uint8Array(buf, 0, 2);
  return view[0] === 0x1f && view[1] === 0x8b;
}

function firstBytesHex(buf: ArrayBuffer, count = 4): string {
  const view = new Uint8Array(buf, 0, Math.min(buf.byteLength, count));
  return Array.from(view)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ');
}

function normalizeToArrayBuffer(raw: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (raw instanceof ArrayBuffer) return raw;
  return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
}

async function ensureUncompressedVectorTile(raw: ArrayBuffer | Uint8Array): Promise<ArrayBuffer> {
  const buf = normalizeToArrayBuffer(raw);
  if (!isGzipMagicBytes(buf)) return buf;
  if (typeof DecompressionStream !== 'undefined') {
    const stream = new Response(buf).body;
    if (stream) {
      const decompressed = stream.pipeThrough(new DecompressionStream('gzip'));
      return await new Response(decompressed).arrayBuffer();
    }
  }
  return buf;
}

function makeAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError');
  }
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function makeNotFoundError(message: string, url = 'achour-offline://'): Error {
  return new maplibregl.AJAXError(404, message, url, new Blob());
}

function mapTileType(t: TileType): LocalPmtilesTileType {
  switch (t) {
    case TileType.Mvt:
      return 'mvt';
    case TileType.Mlt:
      return 'mlt';
    case TileType.Png:
      return 'png';
    case TileType.Jpeg:
      return 'jpeg';
    case TileType.Webp:
      return 'webp';
    case TileType.Avif:
      return 'avif';
    default:
      return 'unknown';
  }
}

function isVectorTileType(t: LocalPmtilesTileType): boolean {
  return t === 'mvt' || t === 'mlt';
}

function isRasterTileType(t: LocalPmtilesTileType): boolean {
  return t === 'png' || t === 'jpeg' || t === 'webp' || t === 'avif';
}

function detectVectorSchema(layers: string[]): LocalPmtilesSchema {
  if (layers.length === 0) return 'unknown';
  const set = new Set(layers);
  if (
    set.has('transportation') ||
    set.has('transportation_name') ||
    set.has('waterway') ||
    set.has('park') ||
    set.has('landcover')
  ) {
    return 'openmaptiles';
  }
  if (set.has('roads') || set.has('buildings') || set.has('places') || set.has('earth')) {
    return 'protomaps';
  }
  return 'unknown';
}

function tileIntersectsBounds(z: number, x: number, y: number, bounds: BBox): boolean {
  const n = Math.pow(2, z);
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const latN = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const latS = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI;
  return west <= bounds[2] && east >= bounds[0] && latS <= bounds[3] && latN >= bounds[1];
}

function isValidBounds(bounds: BBox): boolean {
  return (
    bounds.every((v) => typeof v === 'number' && Number.isFinite(v)) &&
    bounds[0] < bounds[2] &&
    bounds[1] < bounds[3] &&
    bounds[0] >= -180 &&
    bounds[2] <= 180 &&
    bounds[1] >= -90 &&
    bounds[3] <= 90
  );
}

/**
 * Inspects a PMTiles archive Blob using the official `pmtiles` v4 API
 * (reads header + JSON metadata without loading the whole file into RAM).
 */
export async function inspectPmtilesBlob(
  id: string,
  name: string,
  blob: Blob,
  installedAt = Date.now()
): Promise<RegisteredLocalPmtiles> {
  const archive = new PMTiles(new BlobSource(id, blob));
  const header = await archive.getHeader();
  const tileType = mapTileType(header.tileType);

  let vectorLayers: string[] = [];
  let metaText = name.toLowerCase();
  let metaEncoding = '';
  try {
    const metadata = (await archive.getMetadata()) as {
      vector_layers?: Array<{ id?: string }>;
      name?: string;
      description?: string;
      encoding?: string;
    } | null;
    if (metadata && Array.isArray(metadata.vector_layers)) {
      vectorLayers = metadata.vector_layers
        .map((l) => (typeof l?.id === 'string' ? l.id : ''))
        .filter(Boolean);
    }
    if (metadata?.name) metaText += ` ${metadata.name.toLowerCase()}`;
    if (metadata?.description) metaText += ` ${metadata.description.toLowerCase()}`;
    if (metadata?.encoding) metaEncoding = metadata.encoding.toLowerCase();
  } catch {
    // Some valid PMTiles archives have empty/minimal metadata; header is still valid
  }

  const rawBounds: BBox = [header.minLon, header.minLat, header.maxLon, header.maxLat];
  const bounds: BBox = isValidBounds(rawBounds) ? rawBounds : [-180, -85, 180, 85];

  const centerLon =
    Number.isFinite(header.centerLon) && header.centerLon >= bounds[0] && header.centerLon <= bounds[2]
      ? header.centerLon
      : (bounds[0] + bounds[2]) / 2;
  const centerLat =
    Number.isFinite(header.centerLat) && header.centerLat >= bounds[1] && header.centerLat <= bounds[3]
      ? header.centerLat
      : (bounds[1] + bounds[3]) / 2;

  const schema: LocalPmtilesSchema = isVectorTileType(tileType)
    ? detectVectorSchema(vectorLayers)
    : 'unknown';

  const rasterKind: 'aerial' | 'dem' | null = isRasterTileType(tileType)
    ? metaEncoding === 'terrarium' || /\b(dem|terrarium|elevation|terrain|dgm)\b/i.test(metaText)
      ? 'dem'
      : 'aerial'
    : null;

  return {
    id,
    name,
    sizeBytes: blob.size,
    installedAt,
    archive,
    tileType,
    tileCompression: mapCompression(header.tileCompression),
    internalCompression: mapCompression(header.internalCompression),
    schema,
    rasterKind,
    vectorLayers,
    bounds,
    center: [centerLon, centerLat],
    minZoom: Number.isFinite(header.minZoom) ? header.minZoom : 0,
    maxZoom: Number.isFinite(header.maxZoom) ? header.maxZoom : 14,
  };
}

async function probeAndLogPmtilesHeaderAndFirstTile(
  registered: RegisteredLocalPmtiles
): Promise<void> {
  let probe: Record<string, unknown> = { ok: false };
  try {
    const header = await registered.archive.getHeader();
    const probeZ = Math.min(
      Math.max(
        registered.minZoom,
        Number.isFinite(header.centerZoom) && header.centerZoom >= registered.minZoom
          ? header.centerZoom
          : registered.minZoom
      ),
      registered.maxZoom
    );
    const coord = lonLatToTile(registered.center[0], registered.center[1], probeZ);
    const resp = await registered.archive.getZxy(probeZ, coord.x, coord.y);
    if (resp?.data) {
      const buf = normalizeToArrayBuffer(resp.data);
      probe = {
        ok: true,
        z: probeZ,
        x: coord.x,
        y: coord.y,
        bytes: buf.byteLength,
        firstBytesHex: firstBytesHex(buf),
        isGzipMagic: isGzipMagicBytes(buf),
      };
    } else {
      probe = { ok: false, z: probeZ, x: coord.x, y: coord.y, reason: 'empty/undefined' };
    }
  } catch (err) {
    probe = {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  console.info('[LOG 2] PMTiles header + first tile:', {
    name: registered.name,
    tileType: registered.tileType,
    tileCompression: registered.tileCompression,
    internalCompression: registered.internalCompression,
    schema: registered.schema,
    bounds: registered.bounds,
    center: registered.center,
    minZoom: registered.minZoom,
    maxZoom: registered.maxZoom,
    vectorLayers: registered.vectorLayers,
    firstTile: probe,
  });
}

function getSortedArchives(): RegisteredLocalPmtiles[] {
  return Array.from(localPmtilesRegistry.values()).sort(
    (a, b) => b.installedAt - a.installedAt
  );
}

/**
 * Registers (or replaces) a persisted PMTiles file in memory so `achour-offline://`,
 * `achour-raster://`, and `pmtiles://` immediately serve tiles from it without restart.
 */
export async function registerLocalPmtilesArchive(
  entry: StoredPmtilesFile
): Promise<RegisteredLocalPmtiles> {
  const registered = await inspectPmtilesBlob(
    entry.id,
    entry.name,
    entry.blob,
    entry.installedAt
  );
  localPmtilesRegistry.set(entry.id, registered);
  if (pmtilesProtocolRef) {
    pmtilesProtocolRef.add(registered.archive);
  }
  resetTileDiagnosticFlags();
  void probeAndLogPmtilesHeaderAndFirstTile(registered);
  notifyRegistryChange();
  return registered;
}

export function unregisterLocalPmtilesArchive(regionId: string): void {
  const removed = localPmtilesRegistry.delete(regionId);
  if (pmtilesProtocolRef) {
    pmtilesProtocolRef.tiles.delete(regionId);
  }
  if (removed) {
    resetTileDiagnosticFlags();
    notifyRegistryChange();
  }
}

export function getRegisteredLocalPmtiles(regionId: string): RegisteredLocalPmtiles | undefined {
  return localPmtilesRegistry.get(regionId);
}

export function getLocalPmtilesSummary(): LocalPmtilesSummary {
  const archives = getSortedArchives();
  const vectorArchives = archives.filter((a) => isVectorTileType(a.tileType));
  const rasterAerial = archives.some((a) => a.rasterKind === 'aerial') || cachedDbHasAerial;
  const rasterDem = archives.some((a) => a.rasterKind === 'dem') || cachedDbHasDem;

  let minZoom = 5;
  let maxZoom = 14;
  let vectorSchema: LocalPmtilesSchema = 'openmaptiles';

  if (vectorArchives.length > 0) {
    minZoom = Math.min(...vectorArchives.map((a) => a.minZoom));
    maxZoom = Math.max(...vectorArchives.map((a) => a.maxZoom));
    const primary = vectorArchives[0];
    // Prefer openmaptiles when present so Achour uses its native schema directly;
    // adapt cleanly to protomaps only when the primary archive is protomaps.
    if (primary.schema === 'protomaps') {
      vectorSchema = 'protomaps';
    } else if (primary.schema === 'openmaptiles') {
      vectorSchema = 'openmaptiles';
    } else {
      const anyOmt = vectorArchives.some((a) => a.schema === 'openmaptiles');
      const anyPm = vectorArchives.some((a) => a.schema === 'protomaps');
      vectorSchema = anyOmt ? 'openmaptiles' : anyPm ? 'protomaps' : 'unknown';
    }
  }

  return {
    version: registryVersion,
    count: archives.length,
    hasVectorArchive: vectorArchives.length > 0,
    hasRasterAerial: rasterAerial,
    hasRasterDem: rasterDem,
    minZoom,
    maxZoom,
    vectorSchema,
    primaryVectorArchiveId: vectorArchives[0]?.id ?? null,
    archives,
  };
}

export function subscribeLocalPmtilesChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function refreshOfflineRasterAvailability(): Promise<void> {
  try {
    const [hasAerial, hasDem] = await Promise.all([
      hasAnyRasterTile('aerial'),
      hasAnyRasterTile('dem'),
    ]);
    if (hasAerial !== cachedDbHasAerial || hasDem !== cachedDbHasDem) {
      cachedDbHasAerial = hasAerial;
      cachedDbHasDem = hasDem;
      notifyRegistryChange();
    }
  } catch {
    // Ignore transient IDB errors
  }
}

/**
 * Hydrates all PMTiles files persisted in IndexedDB into memory ONCE on startup.
 * Safe to await inside every tile request so cold restarts while offline immediately
 * serve tiles from the imported PMTiles file(s) before returning 404.
 */
export function ensureLocalPmtilesHydrated(): Promise<void> {
  if (hydrationPromise) return hydrationPromise;
  hydrationPromise = (async () => {
    try {
      const [files, hasAerial, hasDem] = await Promise.all([
        getAllPmtilesFiles(),
        hasAnyRasterTile('aerial'),
        hasAnyRasterTile('dem'),
      ]);
      cachedDbHasAerial = hasAerial;
      cachedDbHasDem = hasDem;

      let loadedAny = false;
      for (const file of files) {
        if (!file?.id || !file?.blob || localPmtilesRegistry.has(file.id)) continue;
        try {
          const registered = await inspectPmtilesBlob(
            file.id,
            file.name,
            file.blob,
            file.installedAt
          );
          localPmtilesRegistry.set(file.id, registered);
          if (pmtilesProtocolRef) {
            pmtilesProtocolRef.add(registered.archive);
          }
          loadedAny = true;
          await probeAndLogPmtilesHeaderAndFirstTile(registered);
        } catch (err) {
          logFirstProtocolError('PMTiles header read', {
            id: file.id,
            name: file.name,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (files.length === 0) {
        console.info('[LOG 2] PMTiles header + first tile:', {
          pmtilesFileCount: 0,
          hasDbAerialTiles: hasAerial,
          hasDbDemTiles: hasDem,
        });
      }
      if (loadedAny || hasAerial || hasDem) {
        notifyRegistryChange();
      }
    } catch (err) {
      logFirstProtocolError('offlineDb hydration', err instanceof Error ? err.message : String(err));
      // Allow retry on next call if IndexedDB was transiently unavailable
      hydrationPromise = null;
    }
  })();
  return hydrationPromise;
}

/**
 * Registers:
 * 1) `pmtiles://` protocol for real PMTiles archives (HTTP range or persisted local Blob)
 * 2) `achour-offline://` protocol that serves vector tiles FIRST from imported local PMTiles
 *    archives in IndexedDB, then from downloaded region tiles in `STORE_TILES`, and signals
 *    HTTP 404 when missing so MapLibre v6 `sparse: true` overscales the nearest parent tile.
 * 3) `achour-raster://` protocol that serves aerial orthophotos & Terrarium DEM tiles
 *    from imported raster PMTiles archives or IndexedDB `raster_tiles`.
 */
export function registerMapProtocols(): void {
  if (initialized) return;
  initialized = true;

  // Point MapLibre GL v6 to the self-contained module worker served from /public
  // so Vite's .vite/deps pre-bundling never breaks the relative worker URL.
  if (typeof window !== 'undefined') {
    const base = window.location.origin;
    const workerUrl =
      base && base !== 'null'
        ? `${base}/maplibre-gl-worker.js`
        : './maplibre-gl-worker.js';
    maplibregl.setWorkerUrl(workerUrl);
  }

  const pmtilesProtocol = new Protocol();
  pmtilesProtocolRef = pmtilesProtocol;
  maplibregl.addProtocol('pmtiles', pmtilesProtocol.tile);

  // Immediately hydrate any PMTiles files persisted from previous sessions
  void ensureLocalPmtilesHydrated();

  maplibregl.addProtocol(
    'achour-offline',
    async (params: maplibregl.RequestParameters, abortController: AbortController) => {
      const signal = abortController?.signal;
      if (signal?.aborted) throw makeAbortError();

      const stripped = params.url.replace('achour-offline://', '');
      const [pathPart, queryPart] = stripped.split('?');
      const match = pathPart.match(/^(\d+)\/(\d+)\/(\d+)/);
      if (!match) {
        throw makeNotFoundError('Invalid offline vector tile URL', params.url);
      }
      const z = parseInt(match[1], 10);
      const x = parseInt(match[2], 10);
      const y = parseInt(match[3], 10);

      // Ensure persisted PMTiles archives are loaded after cold start / restart
      await ensureLocalPmtilesHydrated();
      if (signal?.aborted) throw makeAbortError();

      // 1. Serve from imported local vector PMTiles archives (newest first)
      const archives = getSortedArchives();
      const missReasons: string[] = [];
      for (const entry of archives) {
        if (!isVectorTileType(entry.tileType)) {
          missReasons.push(`${entry.name}: non-vector (${entry.tileType})`);
          continue;
        }
        if (z < entry.minZoom || z > entry.maxZoom) {
          missReasons.push(`${entry.name}: z=${z} outside [${entry.minZoom}, ${entry.maxZoom}]`);
          continue;
        }
        if (!tileIntersectsBounds(z, x, y, entry.bounds)) {
          missReasons.push(`${entry.name}: outside bounds [${entry.bounds.join(', ')}]`);
          continue;
        }
        try {
          const resp = await entry.archive.getZxy(z, x, y, signal);
          if (signal?.aborted) throw makeAbortError();
          if (resp && resp.data && resp.data.byteLength > 0) {
            const data = await ensureUncompressedVectorTile(resp.data);
            if (signal?.aborted) throw makeAbortError();
            return { data };
          }
          missReasons.push(`${entry.name}: getZxy returned empty/undefined`);
        } catch (err) {
          if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
            throw makeAbortError();
          }
          logFirstProtocolError('PMTiles getZxy', {
            archive: entry.name,
            z,
            x,
            y,
            tileType: entry.tileType,
            tileCompression: entry.tileCompression,
            message: err instanceof Error ? err.message : String(err),
          });
          missReasons.push(`${entry.name}: error (${err instanceof Error ? err.message : String(err)})`);
          // Try next local archive or IndexedDB tile store
        }
      }

      // 2. Serve from downloaded region vector tiles in IndexedDB (`STORE_TILES`)
      const cached = await getVectorTile(z, x, y);
      if (signal?.aborted) throw makeAbortError();
      if (cached && cached.byteLength > 0) {
        const data = await ensureUncompressedVectorTile(cached);
        if (signal?.aborted) throw makeAbortError();
        return { data };
      }

      // 3. Optional explicit fallback URL ONLY when browser is online
      const search = new URLSearchParams(queryPart || '');
      const fallbackUrl = search.get('fallback');
      if (fallbackUrl && typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          const res = await fetch(fallbackUrl, { signal });
          if (res.ok) {
            const buf = await res.arrayBuffer();
            if (signal?.aborted) throw makeAbortError();
            if (buf.byteLength > 0) return { data: buf };
          }
        } catch (err) {
          if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
            throw makeAbortError();
          }
        }
      }

      logFirstProtocolError('missing offline vector tile (404)', {
        url: params.url,
        z,
        x,
        y,
        archiveCount: archives.length,
        reasons: missReasons,
      });

      // 4. Signal HTTP 404 so MapLibre v6 `sparse: true` calls `_loadFromNearestAncestor`
      //    to seamlessly overscale the nearest existing parent tile (instead of masking it blank).
      throw makeNotFoundError(`Offline vector tile not found: ${z}/${x}/${y}`, params.url);
    }
  );

  maplibregl.addProtocol(
    'achour-raster',
    async (params: maplibregl.RequestParameters, abortController: AbortController) => {
      const signal = abortController?.signal;
      if (signal?.aborted) throw makeAbortError();

      // URL format: achour-raster://(aerial|dem)/{z}/{x}/{y}.(jpg|png)
      const stripped = params.url.replace('achour-raster://', '');
      const match = stripped.match(/^(aerial|dem)\/(\d+)\/(\d+)\/(\d+)/);
      if (!match) {
        throw makeNotFoundError('Invalid offline raster tile URL', params.url);
      }
      const kind = match[1] as 'aerial' | 'dem';
      const z = parseInt(match[2], 10);
      const x = parseInt(match[3], 10);
      const y = parseInt(match[4], 10);

      await ensureLocalPmtilesHydrated();
      if (signal?.aborted) throw makeAbortError();

      // 1. Check imported raster/DEM PMTiles archives matching requested kind
      const archives = getSortedArchives();
      for (const entry of archives) {
        if (entry.rasterKind !== kind) continue;
        if (z < entry.minZoom || z > entry.maxZoom) continue;
        if (!tileIntersectsBounds(z, x, y, entry.bounds)) continue;
        try {
          const resp = await entry.archive.getZxy(z, x, y, signal);
          if (signal?.aborted) throw makeAbortError();
          if (resp && resp.data && resp.data.byteLength > 0) {
            return { data: normalizeToArrayBuffer(resp.data) };
          }
        } catch (err) {
          if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
            throw makeAbortError();
          }
          logFirstProtocolError('raster PMTiles getZxy', {
            archive: entry.name,
            kind,
            z,
            x,
            y,
            tileCompression: entry.tileCompression,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // 2. Check IndexedDB downloaded raster tiles (`STORE_RASTER_TILES`)
      const cached = await getRasterTile(kind, z, x, y);
      if (signal?.aborted) throw makeAbortError();
      if (cached && cached.byteLength > 0) {
        return { data: normalizeToArrayBuffer(cached) };
      }

      logFirstProtocolError('missing offline raster tile (404)', {
        url: params.url,
        kind,
        z,
        x,
        y,
      });

      // 3. Signal HTTP 404 when not cached locally (prevents invalid empty-buffer decode errors)
      throw makeNotFoundError(`Offline raster tile not found: ${kind}/${z}/${x}/${y}`, params.url);
    }
  );

  // PDOK's rectangular NL bounding box overlaps western Germany (Cologne, Düsseldorf, Aachen, etc.)
  // where PDOK returns HTTP 200 with a solid blank ~1,651-byte JPEG placeholder instead of 404.
  // Replacing blank placeholder tiles with a 1x1 transparent PNG lets the underlying Esri World Imagery
  // photorealistic layer stay fully visible across Germany & border regions while keeping crisp 8cm
  // PDOK orthophotos everywhere inside the real Netherlands (~15-45 KB per tile).
  const TRANSPARENT_PNG_1X1 = Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
    (c) => c.charCodeAt(0)
  ).buffer;

  maplibregl.addProtocol(
    'achour-pdok',
    async (params: maplibregl.RequestParameters, abortController: AbortController) => {
      const stripped = params.url.replace('achour-pdok://', '');
      const match = stripped.match(/^(\d+)\/(\d+)\/(\d+)/);
      if (!match) {
        return { data: TRANSPARENT_PNG_1X1.slice(0) };
      }
      const [, z, x, y] = match;
      const upstream = `https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/${z}/${x}/${y}.jpeg`;
      try {
        const res = await fetch(upstream, { signal: abortController.signal });
        if (!res.ok) {
          return { data: TRANSPARENT_PNG_1X1.slice(0) };
        }
        const buf = await res.arrayBuffer();
        // PDOK blank white/out-of-coverage tiles are ~1,651 bytes; genuine orthophotos are far larger.
        if (buf.byteLength <= 2400) {
          return { data: TRANSPARENT_PNG_1X1.slice(0) };
        }
        return { data: buf };
      } catch {
        return { data: TRANSPARENT_PNG_1X1.slice(0) };
      }
    }
  );
}

/**
 * Builds a clean offline-safe MapLibre vector style using local IndexedDB tiles
 * (3D extruded buildings, water, parks, roads) with zero external satellite layers.
 */
export function buildOfflineVectorStyle(theme: 'day' | 'night', show3DBuildings: boolean): maplibregl.StyleSpecification {
  const isDark = theme === 'night';
  const bg = isDark ? '#0f172a' : '#ebe8e1';
  const water = isDark ? '#172554' : '#93c5fd';
  const park = isDark ? '#142d26' : '#cfe5cc';
  const roadMajor = isDark ? '#334155' : '#ffffff';
  const roadHighway = isDark ? '#475569' : '#f5d08a';
  const roadMinor = isDark ? '#1e293b' : '#f7f7f5';
  const buildingColor = isDark ? '#1e293b' : '#d8d4cc';
  const labelColor = isDark ? '#e2e8f0' : '#334155';
  const labelHalo = isDark ? '#0f172a' : '#ffffff';

  const layers: maplibregl.LayerSpecification[] = [
    { id: 'bg', type: 'background', paint: { 'background-color': bg } },
    {
      id: 'water',
      type: 'fill',
      source: 'offline_osm',
      'source-layer': 'water',
      paint: { 'fill-color': water },
    },
    {
      id: 'park',
      type: 'fill',
      source: 'offline_osm',
      'source-layer': 'park',
      paint: { 'fill-color': park, 'fill-opacity': 0.8 },
    },
    {
      id: 'landuse-residential',
      type: 'fill',
      source: 'offline_osm',
      'source-layer': 'landuse',
      filter: ['==', ['get', 'class'], 'residential'],
      paint: { 'fill-color': isDark ? '#131d31' : '#e4e1d9', 'fill-opacity': 0.7 },
    },
    {
      id: 'road-minor',
      type: 'line',
      source: 'offline_osm',
      'source-layer': 'transportation',
      filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'track', 'path']]],
      paint: {
        'line-color': roadMinor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 16, 4.5],
      },
    },
    {
      id: 'road-major',
      type: 'line',
      source: 'offline_osm',
      'source-layer': 'transportation',
      filter: ['in', ['get', 'class'], ['literal', ['primary', 'secondary', 'tertiary', 'trunk']]],
      paint: {
        'line-color': roadMajor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 15, 7],
      },
    },
    {
      id: 'road-highway',
      type: 'line',
      source: 'offline_osm',
      'source-layer': 'transportation',
      filter: ['==', ['get', 'class'], 'motorway'],
      paint: {
        'line-color': roadHighway,
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.5, 15, 8.5],
      },
    },
  ];

  if (show3DBuildings) {
    layers.push({
      id: '3d-buildings-offline',
      type: 'fill-extrusion',
      source: 'offline_osm',
      'source-layer': 'building',
      minzoom: 13.5,
      paint: {
        'fill-extrusion-color': buildingColor,
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 12],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': 0.82,
      },
    });
  } else {
    layers.push({
      id: 'buildings-flat-offline',
      type: 'fill',
      source: 'offline_osm',
      'source-layer': 'building',
      minzoom: 13.5,
      paint: { 'fill-color': buildingColor, 'fill-opacity': 0.75 },
    });
  }

  layers.push({
    id: 'place-labels-offline',
    type: 'symbol',
    source: 'offline_osm',
    'source-layer': 'place',
    layout: {
      'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
      'text-size': ['interpolate', ['linear'], ['zoom'], 6, 11, 14, 15],
    },
    paint: {
      'text-color': labelColor,
      'text-halo-color': labelHalo,
      'text-halo-width': 1.5,
    },
  });

  return {
    version: 8,
    sources: {
      offline_osm: {
        type: 'vector',
        tiles: ['achour-offline://{z}/{x}/{y}.pbf'],
        minzoom: 5,
        maxzoom: 14,
        sparse: true,
      },
    },
    layers,
  };
}
