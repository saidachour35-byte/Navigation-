import * as maplibregl from 'maplibre-gl';
import maplibreWorkerSource from 'maplibre-gl/dist/maplibre-gl-worker.mjs?raw';
import { Compression, PMTiles, Protocol, RangeResponse, Source, TileType } from 'pmtiles';
import {
  StoredPmtilesFile,
  getAllPmtilesFiles,
  getGlyphBytes,
  getRasterTile,
  getVectorTile,
  hasAnyRasterTile,
  saveGlyphBytes,
  saveLiveCachedRasterTile,
} from './offlineDb';
import { BBox } from '../../types/navigation';
import { lonLatToTile } from '../../utils/geo';
import {
  LocalMbtilesSummary,
  getLocalMbtilesTile,
  listLocalMbtilesDatabases,
} from './localMbtilesClient';

export type LocalPmtilesTileType = 'mvt' | 'mlt' | 'png' | 'jpeg' | 'webp' | 'avif' | 'unknown';
export type LocalPmtilesSchema = 'openmaptiles' | 'protomaps' | 'librescoot' | 'unknown';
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
  persistedInIdb?: boolean;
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
  primaryVectorArchiveName: string | null;
  primaryVectorArchiveSizeBytes: number;
  primaryVectorArchivePersisted: boolean;
  archives: RegisteredLocalPmtiles[];
}

function readSliceViaFileReader(slice: Blob, signal?: AbortSignal): Promise<ArrayBuffer> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }
    const reader = new FileReader();
    const onAbort = () => {
      try {
        reader.abort();
      } catch {
        // Ignore abort errors
      }
      reject(makeAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error('FileReader returned non-ArrayBuffer result'));
      }
    };
    reader.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(reader.error ?? new Error('FileReader failed to read file slice'));
    };
    reader.readAsArrayBuffer(slice);
  });
}

/**
 * Safely reads a byte range from a `File`/`Blob` (including multi-GB Android SAF / USB files).
 * Clamps end offset to `blob.size` and falls back to `FileReader` if `slice.arrayBuffer()`
 * throws or returns an unexpectedly truncated buffer on Android WebView.
 */
export async function readBlobBytesSafely(
  blob: Blob,
  offset: number,
  length: number,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  if (signal?.aborted) throw makeAbortError();
  const safeOffset = Math.max(0, offset);
  const end = blob.size > 0 ? Math.min(blob.size, Math.max(safeOffset, safeOffset + length)) : safeOffset + Math.max(0, length);
  const expected = Math.max(0, end - safeOffset);
  if (blob.size > 0 && expected === 0) {
    return new ArrayBuffer(0);
  }
  const slice = blob.slice(safeOffset, end);
  try {
    const data = await slice.arrayBuffer();
    if (signal?.aborted) throw makeAbortError();
    if (expected === 0 || data.byteLength >= expected) {
      return data;
    }
    // Short read from Android WebView / USB provider — retry via FileReader
    const fallbackData = await readSliceViaFileReader(slice, signal);
    return fallbackData.byteLength >= data.byteLength ? fallbackData : data;
  } catch (err) {
    if (signal?.aborted) throw makeAbortError();
    return readSliceViaFileReader(slice, signal);
  }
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
    const data = await readBlobBytesSafely(this.blob, offset, length, signal);
    return { data };
  }
}

let initialized = false;
let pmtilesProtocolRef: Protocol | null = null;
let hydrationPromise: Promise<void> | null = null;
let registryVersion = 0;
let cachedDbHasAerial = false;
let cachedDbHasDem = false;

let explicitActiveVectorArchiveId: string | null = null;
const localPmtilesRegistry = new Map<string, RegisteredLocalPmtiles>();
const localMbtilesRegistry = new Map<string, LocalMbtilesSummary>();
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
let loggedFirstVectorMiss = false;

function resetTileDiagnosticFlags(): void {
  loggedFirstProtocolError = false;
  loggedFirstVectorMiss = false;
}

// ============================================================================
// Bounded In-Memory LRU Caches (keeps tunnels/dead zones smooth without
// polluting IndexedDB STORE_TILES offline region integrity records)
// ============================================================================
class LruCache<T> {
  private readonly maxEntries: number;
  private readonly map = new Map<string, T>();

  constructor(maxEntries: number) {
    this.maxEntries = maxEntries;
  }

  get(key: string): T | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: string, value: T): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) {
        this.map.delete(oldest);
      }
    }
    this.map.set(key, value);
  }
}

const memVectorCache = new LruCache<ArrayBuffer>(140);
const memAerialCache = new LruCache<ArrayBuffer>(260);
const memDemCache = new LruCache<ArrayBuffer>(96);
const memGlyphCache = new LruCache<ArrayBuffer>(80);

// ============================================================================
// Adaptive Reachability Circuit Breaker (ZERO navigator.onLine / Airplane Mode)
// ============================================================================
const NETWORK_FAILURE_THRESHOLD = 2;
const NETWORK_BACKOFF_MS = 12_000;
const TILE_FETCH_TIMEOUT_MS = 3_500;
const META_FETCH_TIMEOUT_MS = 2_500;

let consecutiveNetworkFailures = 0;
let networkBlockedUntilMs = 0;

function canAttemptNetwork(): boolean {
  return Date.now() >= networkBlockedUntilMs;
}

function recordNetworkSuccess(): void {
  consecutiveNetworkFailures = 0;
  networkBlockedUntilMs = 0;
}

function recordNetworkFailure(): void {
  consecutiveNetworkFailures += 1;
  if (consecutiveNetworkFailures >= NETWORK_FAILURE_THRESHOLD) {
    networkBlockedUntilMs = Date.now() + NETWORK_BACKOFF_MS;
  }
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  outerSignal?: AbortSignal
): Promise<Response> {
  if (outerSignal?.aborted) {
    throw makeAbortError();
  }
  const controller = new AbortController();
  let timedOut = false;

  const onOuterAbort = () => controller.abort();
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });

  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (outerSignal?.aborted) {
      throw makeAbortError();
    }
    // Any HTTP response proves the network path is reachable (even 404/5xx shouldn't lock out unrelated hosts)
    if (res.ok || res.status === 404) {
      recordNetworkSuccess();
    }
    return res;
  } catch (err) {
    if (outerSignal?.aborted) {
      // Caller cancelled (e.g., user panned away) — do NOT trip the circuit breaker
      throw makeAbortError();
    }
    // Timeout or genuine transport failure — record against adaptive circuit breaker
    recordNetworkFailure();
    if (timedOut) {
      throw new Error(`Request timed out after ${timeoutMs}ms: ${url}`);
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

// ============================================================================
// Live OpenFreeMap Vector Tile Template Resolver (memory -> localStorage -> TileJSON)
// ============================================================================
const OPENFREEMAP_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
const OPENFREEMAP_FALLBACK_TEMPLATE = 'https://tiles.openfreemap.org/planet/latest/{z}/{x}/{y}.pbf';
const VEC_TEMPLATE_STORAGE_KEY = 'achour_vec_template_v1';
const VEC_TEMPLATE_TTL_MS = 30 * 60 * 1000;

let cachedVectorTemplate: { template: string; expiresAt: number } | null = null;
let inFlightTemplatePromise: Promise<string> | null = null;

function readStoredVectorTemplate(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(VEC_TEMPLATE_STORAGE_KEY);
    if (raw && raw.includes('{z}') && raw.includes('{x}') && raw.includes('{y}')) {
      return raw;
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

function writeStoredVectorTemplate(template: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(VEC_TEMPLATE_STORAGE_KEY, template);
  } catch {
    // Ignore quota errors
  }
}

async function resolveOnlineVectorTemplate(outerSignal?: AbortSignal): Promise<string> {
  const now = Date.now();
  if (cachedVectorTemplate && now < cachedVectorTemplate.expiresAt) {
    return cachedVectorTemplate.template;
  }

  if (!canAttemptNetwork()) {
    return readStoredVectorTemplate() ?? OPENFREEMAP_FALLBACK_TEMPLATE;
  }

  if (!inFlightTemplatePromise) {
    inFlightTemplatePromise = (async () => {
      const stored = readStoredVectorTemplate();
      try {
        const res = await fetchWithTimeout(OPENFREEMAP_TILEJSON_URL, META_FETCH_TIMEOUT_MS);
        if (res.ok) {
          const json = (await res.json()) as { tiles?: string[] };
          const tpl = Array.isArray(json?.tiles)
            ? json.tiles.find(
                (t) =>
                  typeof t === 'string' &&
                  t.includes('{z}') &&
                  t.includes('{x}') &&
                  t.includes('{y}')
              )
            : undefined;
          if (tpl) {
            cachedVectorTemplate = { template: tpl, expiresAt: Date.now() + VEC_TEMPLATE_TTL_MS };
            writeStoredVectorTemplate(tpl);
            return tpl;
          }
        }
      } catch {
        // Fall back quietly to cached or default template
      }
      const fallback = stored ?? OPENFREEMAP_FALLBACK_TEMPLATE;
      cachedVectorTemplate = { template: fallback, expiresAt: Date.now() + 60_000 };
      return fallback;
    })().finally(() => {
      inFlightTemplatePromise = null;
    });
  }

  if (outerSignal?.aborted) {
    throw makeAbortError();
  }
  return inFlightTemplatePromise;
}

function formatTileTemplate(tpl: string, z: number, x: number, y: number): string {
  return tpl
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));
}

const ESRI_WORLD_IMAGERY_TEMPLATE =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const TERRARIUM_DEM_TEMPLATE =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const OPENFREEMAP_FONTS_TEMPLATE =
  'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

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
  if (set.has('streets') || set.has('street_labels')) {
    return 'librescoot';
  }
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

export async function verifyRegisteredPmtiles(
  registered: RegisteredLocalPmtiles,
  options?: {
    expectedBounds?: [number, number, number, number];
    expectedZoomRange?: [number, number];
  }
): Promise<{
  ok: boolean;
  boundsValid: boolean;
  boundsCovered: boolean;
  zoomCovered: boolean;
  addressedTiles: number;
  minZoom: number;
  maxZoom: number;
  sampleTileOk: boolean;
  sampleZoom?: number;
  failureReasons: string[];
}> {
  const failureReasons: string[] = [];
  let addressedTiles = 0;
  let boundsValid = isValidBounds(registered.bounds);
  let boundsCovered = true;
  let zoomCovered = true;
  let sampleTileOk = false;
  let sampleZoom: number | undefined;
  let minZoom = registered.minZoom;
  let maxZoom = registered.maxZoom;

  try {
    const header = await registered.archive.getHeader();
    minZoom = Number.isFinite(header.minZoom) ? header.minZoom : minZoom;
    maxZoom = Number.isFinite(header.maxZoom) ? header.maxZoom : maxZoom;
    addressedTiles =
      Number.isFinite(header.numAddressedTiles) && header.numAddressedTiles > 0
        ? header.numAddressedTiles
        : Number.isFinite(header.numTileEntries) && header.numTileEntries > 0
          ? header.numTileEntries
          : 0;
    const hBounds: [number, number, number, number] = [
      header.minLon,
      header.minLat,
      header.maxLon,
      header.maxLat,
    ];
    boundsValid = isValidBounds(hBounds);
    if (!boundsValid) {
      failureReasons.push('PMTiles geographic bounds are invalid.');
    }
    if (!Number.isFinite(minZoom) || !Number.isFinite(maxZoom) || minZoom > maxZoom) {
      failureReasons.push(`PMTiles zoom range invalid (${minZoom}..${maxZoom}).`);
      zoomCovered = false;
    }
    if (addressedTiles <= 0) {
      failureReasons.push('PMTiles directory contains zero addressed tiles.');
    }

    if (options?.expectedBounds && boundsValid) {
      const [ew, es, ee, en] = options.expectedBounds;
      const tol = 0.15;
      if (
        hBounds[0] > ew + tol ||
        hBounds[1] > es + tol ||
        hBounds[2] < ee - tol ||
        hBounds[3] < en - tol
      ) {
        boundsCovered = false;
        failureReasons.push(
          `PMTiles bounds [${hBounds.map((v) => v.toFixed(2)).join(', ')}] do not cover expected region [${options.expectedBounds.map((v) => v.toFixed(2)).join(', ')}].`
        );
      }
    }

    if (options?.expectedZoomRange) {
      const [expMin, expMax] = options.expectedZoomRange;
      if (minZoom > expMin || maxZoom < expMax) {
        zoomCovered = false;
        failureReasons.push(
          `PMTiles zoom range z${minZoom}-z${maxZoom} does not cover requested z${expMin}-z${expMax}.`
        );
      }
    }

    const probeZooms = Array.from(
      new Set([
        Math.min(maxZoom, Math.max(minZoom, 12)),
        maxZoom,
        Math.floor((minZoom + maxZoom) / 2),
        minZoom,
      ])
    );
    for (const pz of probeZooms) {
      const coord = lonLatToTile(registered.center[0], registered.center[1], pz);
      try {
        const resp = await registered.archive.getZxy(pz, coord.x, coord.y);
        if (resp?.data && resp.data.byteLength > 0) {
          sampleTileOk = true;
          sampleZoom = pz;
          break;
        }
      } catch {
        // Try next zoom level
      }
    }
    if (!sampleTileOk) {
      failureReasons.push('PMTiles archive sample tile readback failed.');
    }
  } catch (err) {
    failureReasons.push(
      `PMTiles header/directory verification failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  return {
    ok:
      failureReasons.length === 0 &&
      boundsValid &&
      boundsCovered &&
      zoomCovered &&
      addressedTiles > 0 &&
      sampleTileOk,
    boundsValid,
    boundsCovered,
    zoomCovered,
    addressedTiles,
    minZoom,
    maxZoom,
    sampleTileOk,
    sampleZoom,
    failureReasons,
  };
}

function getSortedArchives(): RegisteredLocalPmtiles[] {
  return Array.from(localPmtilesRegistry.values()).sort((a, b) => {
    if (explicitActiveVectorArchiveId) {
      if (a.id === explicitActiveVectorArchiveId && b.id !== explicitActiveVectorArchiveId) return -1;
      if (b.id === explicitActiveVectorArchiveId && a.id !== explicitActiveVectorArchiveId) return 1;
    }
    return b.installedAt - a.installedAt;
  });
}

export function setActiveLocalPmtilesArchive(
  regionId: string,
  options?: { persistedInIdb?: boolean }
): void {
  const existing = localPmtilesRegistry.get(regionId);
  if (existing) {
    if (options?.persistedInIdb !== undefined) {
      existing.persistedInIdb = options.persistedInIdb;
    }
    explicitActiveVectorArchiveId = regionId;
    if (pmtilesProtocolRef) {
      pmtilesProtocolRef.add(existing.archive);
    }
    resetTileDiagnosticFlags();
    notifyRegistryChange();
  }
}

/**
 * Binds an already-inspected PMTiles archive directly into the live local registry
 * and notifies subscribers so MapLibre reloads tiles in place via `setTiles` without
 * re-reading the file header or resetting the map style.
 */
export function bindValidatedLocalPmtilesArchive(
  registered: RegisteredLocalPmtiles,
  options?: { makeActive?: boolean; persistedInIdb?: boolean }
): RegisteredLocalPmtiles {
  if (options?.persistedInIdb !== undefined) {
    registered.persistedInIdb = options.persistedInIdb;
  }
  localPmtilesRegistry.set(registered.id, registered);
  if (options?.makeActive && isVectorTileType(registered.tileType)) {
    explicitActiveVectorArchiveId = registered.id;
  }
  if (pmtilesProtocolRef) {
    pmtilesProtocolRef.add(registered.archive);
  }
  resetTileDiagnosticFlags();
  void probeAndLogPmtilesHeaderAndFirstTile(registered);
  notifyRegistryChange();
  return registered;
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
  return bindValidatedLocalPmtilesArchive(registered, { persistedInIdb: true });
}

export function unregisterLocalPmtilesArchive(regionId: string): void {
  const removed = localPmtilesRegistry.delete(regionId);
  if (explicitActiveVectorArchiveId === regionId) {
    explicitActiveVectorArchiveId = null;
  }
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

export function registerLocalMbtilesRegion(summary: LocalMbtilesSummary): void {
  localMbtilesRegistry.set(summary.regionId, summary);
  resetTileDiagnosticFlags();
  notifyRegistryChange();
}

export function unregisterLocalMbtilesRegion(regionId: string): void {
  const removed = localMbtilesRegistry.delete(regionId);
  if (removed) {
    resetTileDiagnosticFlags();
    notifyRegistryChange();
  }
}

export function getRegisteredLocalMbtilesRegions(): LocalMbtilesSummary[] {
  return Array.from(localMbtilesRegistry.values());
}

/**
 * Reads and decompresses a single local vector tile (`.pbf`) directly from
 * imported PMTiles archives or cached IndexedDB `STORE_TILES` (strictly offline,
 * zero network requests). Returns null if no local tile covers `z/x/y`.
 */
export async function getLocalDecodedVectorTile(
  z: number,
  x: number,
  y: number
): Promise<ArrayBuffer | null> {
  await ensureLocalPmtilesHydrated();
  for (const mb of localMbtilesRegistry.values()) {
    if (z < mb.minZoom || z > mb.maxZoom) continue;
    if (!tileIntersectsBounds(z, x, y, mb.bounds)) continue;
    const data = await getLocalMbtilesTile(mb.regionId, z, x, y);
    if (data && data.byteLength > 0) {
      return data;
    }
  }
  const archives = getSortedArchives();
  for (const entry of archives) {
    if (!isVectorTileType(entry.tileType)) continue;
    if (z < entry.minZoom || z > entry.maxZoom) continue;
    if (!tileIntersectsBounds(z, x, y, entry.bounds)) continue;
    try {
      const resp = await entry.archive.getZxy(z, x, y);
      if (resp && resp.data && resp.data.byteLength > 0) {
        return await ensureUncompressedVectorTile(resp.data);
      }
    } catch {
      // Try next archive or IDB tile
    }
  }
  try {
    const cached = await getVectorTile(z, x, y);
    if (cached && cached.byteLength > 0) {
      return await ensureUncompressedVectorTile(cached);
    }
  } catch {
    // Ignore IDB read failure
  }
  return null;
}

export function getLocalPmtilesSummary(): LocalPmtilesSummary {
  const mbtilesList = Array.from(localMbtilesRegistry.values());
  const archives = getSortedArchives();
  const vectorArchives = archives.filter((a) => isVectorTileType(a.tileType));
  const rasterAerial = archives.some((a) => a.rasterKind === 'aerial') || cachedDbHasAerial;
  const rasterDem = archives.some((a) => a.rasterKind === 'dem') || cachedDbHasDem;

  let minZoom = 5;
  let maxZoom = 14;
  let vectorSchema: LocalPmtilesSchema = 'openmaptiles';

  if (mbtilesList.length > 0) {
    minZoom = Math.min(...mbtilesList.map((m) => m.minZoom));
    maxZoom = Math.max(...mbtilesList.map((m) => m.maxZoom));
    vectorSchema = 'librescoot';
  } else if (vectorArchives.length > 0) {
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

  const primaryMbtiles = mbtilesList[0] ?? null;
  const primaryVector = vectorArchives[0] ?? null;
  return {
    version: registryVersion,
    count: archives.length + mbtilesList.length,
    hasVectorArchive: mbtilesList.length > 0 || vectorArchives.length > 0,
    hasRasterAerial: rasterAerial,
    hasRasterDem: rasterDem,
    minZoom,
    maxZoom,
    vectorSchema,
    primaryVectorArchiveId: primaryMbtiles?.regionId ?? primaryVector?.id ?? null,
    primaryVectorArchiveName: primaryMbtiles?.fileName ?? primaryVector?.name ?? null,
    primaryVectorArchiveSizeBytes: primaryVector?.sizeBytes ?? 0,
    primaryVectorArchivePersisted: primaryMbtiles ? true : Boolean(primaryVector?.persistedInIdb),
    archives,
  };
}

const MAX_SERVED_AERIAL_TRACK = 900;
const servedAerialTiles = new Set<string>();

function recordServedAerialTile(z: number, x: number, y: number): void {
  const key = `${z}/${x}/${y}`;
  if (servedAerialTiles.has(key)) {
    servedAerialTiles.delete(key);
  } else if (servedAerialTiles.size >= MAX_SERVED_AERIAL_TRACK) {
    const oldest = servedAerialTiles.keys().next().value;
    if (oldest !== undefined) {
      servedAerialTiles.delete(oldest);
    }
  }
  servedAerialTiles.add(key);
}

export function hasLocalAerialCoverAt(lat: number, lon: number): boolean {
  for (const entry of localPmtilesRegistry.values()) {
    if (entry.rasterKind !== 'aerial') continue;
    const [west, south, east, north] = entry.bounds;
    if (lon >= west && lon <= east && lat >= south && lat <= north) {
      return true;
    }
  }
  return false;
}

export function hasAerialImageryAt(lat: number, lon: number): boolean {
  if (hasLocalAerialCoverAt(lat, lon)) return true;
  if (servedAerialTiles.size === 0) return false;
  for (let z = 19; z >= 10; z--) {
    const coord = lonLatToTile(lon, lat, z);
    if (servedAerialTiles.has(`${z}/${coord.x}/${coord.y}`)) {
      return true;
    }
  }
  return false;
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
    cachedDbHasAerial = hasAerial;
    cachedDbHasDem = hasDem;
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
      const [files, hasAerial, hasDem, mbtilesList] = await Promise.all([
        getAllPmtilesFiles(),
        hasAnyRasterTile('aerial'),
        hasAnyRasterTile('dem'),
        listLocalMbtilesDatabases(true).catch(() => [] as LocalMbtilesSummary[]),
      ]);
      cachedDbHasAerial = hasAerial;
      cachedDbHasDem = hasDem;

      let loadedAny = false;
      for (const mb of mbtilesList) {
        if (!mb?.regionId || localMbtilesRegistry.has(mb.regionId)) continue;
        localMbtilesRegistry.set(mb.regionId, mb);
        loadedAny = true;
      }
      for (const file of files) {
        if (!file?.id || !file?.blob || localPmtilesRegistry.has(file.id)) continue;
        try {
          const registered = await inspectPmtilesBlob(
            file.id,
            file.name,
            file.blob,
            file.installedAt
          );
          registered.persistedInIdb = true;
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
let cachedMaplibreWorkerUrl: string | null = null;

function resolveMaplibreWorkerUrl(): string {
  if (cachedMaplibreWorkerUrl) return cachedMaplibreWorkerUrl;
  if (
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    typeof maplibreWorkerSource === 'string' &&
    maplibreWorkerSource.length > 0
  ) {
    const cleanSource = maplibreWorkerSource
      .replace(/\/\/#\s*sourceMappingURL=.*$/gm, '')
      .replace(/export\s*\{\s*[A-Za-z0-9_$]+\s+as\s+default\s*\}\s*;?\s*$/m, '')
      .trim();
    const blob = new Blob([cleanSource], { type: 'text/javascript' });
    cachedMaplibreWorkerUrl = URL.createObjectURL(blob);
    return cachedMaplibreWorkerUrl;
  }
  const base = typeof window !== 'undefined' ? window.location.origin : '';
  cachedMaplibreWorkerUrl =
    base && base !== 'null'
      ? `${base}/maplibre-gl-worker.js`
      : './maplibre-gl-worker.js';
  return cachedMaplibreWorkerUrl;
}

export function registerMapProtocols(): void {
  if (initialized) return;
  initialized = true;

  // Serve MapLibre GL v6's self-contained worker from an in-memory Blob URL so
  // authenticated preview proxies, iframes, Vite dev pre-bundling, and offline
  // Capacitor WebViews never fail to fetch the worker script.
  if (typeof window !== 'undefined') {
    maplibregl.setWorkerUrl(resolveMaplibreWorkerUrl());
  }

  const pmtilesProtocol = new Protocol();
  pmtilesProtocolRef = pmtilesProtocol;
  maplibregl.addProtocol('pmtiles', pmtilesProtocol.tile);

  // Immediately hydrate any PMTiles files persisted from previous sessions
  void ensureLocalPmtilesHydrated();

  // Unified Local-First Vector Tile Router:
  //   1. Imported local vector `.pmtiles` archives (IndexedDB BlobSource, newest first)
  //   2. Downloaded offline region tiles in IndexedDB (`STORE_TILES`)
  //   3. Bounded in-memory LRU cache (`memVectorCache`)
  //   4. Opportunistic network fetch (adaptive circuit breaker, 3.5s timeout — ZERO navigator.onLine)
  //   5. Immediate HTTP 404 (`AJAXError(404)`) so MapLibre v6 `sparse: true` overscales nearest parent tile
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
      const memKey = `${z}/${x}/${y}`;

      // Ensure persisted PMTiles archives are loaded after cold start / restart
      await ensureLocalPmtilesHydrated();
      if (signal?.aborted) throw makeAbortError();

      // 0. Serve FIRST from installed local Librescoot MBTiles archives (OPFS SAHPool)
      for (const mb of localMbtilesRegistry.values()) {
        if (z < mb.minZoom || z > mb.maxZoom) continue;
        if (!tileIntersectsBounds(z, x, y, mb.bounds)) continue;
        try {
          const data = await getLocalMbtilesTile(mb.regionId, z, x, y);
          if (signal?.aborted) throw makeAbortError();
          if (data && data.byteLength > 0) {
            return { data: data.slice(0) };
          }
        } catch (err) {
          if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
            throw makeAbortError();
          }
        }
      }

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
            return { data: data.slice(0) };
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
        }
      }

      // 2. Serve from downloaded region vector tiles in IndexedDB (`STORE_TILES`)
      // ONLY when no explicitly active local PMTiles vector archive covers this tile's bounds & zoom.
      const coveredByActivePmtiles =
        explicitActiveVectorArchiveId !== null &&
        archives.some(
          (entry) =>
            entry.id === explicitActiveVectorArchiveId &&
            isVectorTileType(entry.tileType) &&
            z >= entry.minZoom &&
            z <= entry.maxZoom &&
            tileIntersectsBounds(z, x, y, entry.bounds)
        );
      const coveredByLocalMbtiles = Array.from(localMbtilesRegistry.values()).some(
        (mb) => z >= mb.minZoom && z <= mb.maxZoom && tileIntersectsBounds(z, x, y, mb.bounds)
      );
      if (!coveredByActivePmtiles && !coveredByLocalMbtiles) {
        try {
          const cached = await getVectorTile(z, x, y);
          if (signal?.aborted) throw makeAbortError();
          if (cached && cached.byteLength > 0) {
            const data = await ensureUncompressedVectorTile(cached);
            if (signal?.aborted) throw makeAbortError();
            return { data: data.slice(0) };
          }
        } catch (err) {
          if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
            throw makeAbortError();
          }
        }
      }

      // 3. Bounded in-memory LRU cache (keeps tunnel/dead-zone driving smooth)
      const memHit = memVectorCache.get(memKey);
      if (memHit && memHit.byteLength > 0) {
        return { data: memHit.slice(0) };
      }

      // 4. Opportunistic online vector fetch via adaptive circuit breaker (NO navigator.onLine check!)
      if (canAttemptNetwork()) {
        const search = new URLSearchParams(queryPart || '');
        const explicitFallback = search.get('fallback');
        try {
          const upstreamUrl = explicitFallback
            ? explicitFallback
            : formatTileTemplate(await resolveOnlineVectorTemplate(signal), z, x, y);
          if (signal?.aborted) throw makeAbortError();
          const res = await fetchWithTimeout(upstreamUrl, TILE_FETCH_TIMEOUT_MS, signal);
          if (res.ok) {
            const raw = await res.arrayBuffer();
            if (signal?.aborted) throw makeAbortError();
            if (raw.byteLength > 0) {
              const data = await ensureUncompressedVectorTile(raw);
              if (signal?.aborted) throw makeAbortError();
              memVectorCache.set(memKey, data);
              return { data: data.slice(0) };
            }
          }
        } catch (err) {
          if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
            throw makeAbortError();
          }
          // Circuit breaker already updated inside fetchWithTimeout; fall through cleanly to 404
        }
      }

      if (!loggedFirstVectorMiss) {
        loggedFirstVectorMiss = true;
        console.info('[LOG 3] Vector tile miss (using sparse parent / waiting for reachability):', {
          z,
          x,
          y,
          archiveCount: archives.length,
          networkReachable: canAttemptNetwork(),
          reasons: missReasons,
        });
      }

      // 5. Signal HTTP 404 so MapLibre v6 `sparse: true` seamlessly overscales nearest parent tile
      throw makeNotFoundError(`Vector tile unavailable: ${z}/${x}/${y}`, params.url);
    }
  );

  // Note: missing aerial & DEM tiles intentionally fall through to HTTP 404 so
  // missing aerial imagery remains transparent (revealing Achour vector parks/woods/landuse)
  // and missing DEM tiles do not inject spurious elevation spikes.

  // Upscale exact sub-quadrant from a locally cached/offline ancestor raster tile
  // so zooming in during navigation (e.g. Start auto-zoom 17.6–18.0) keeps photorealistic
  // imagery sharp and seamless without ever dropping to a faded/empty layer.
  const cropAndUpscaleRasterTile = async (
    parentBuf: ArrayBuffer,
    dz: number,
    dx: number,
    dy: number,
    kind: 'aerial' | 'dem',
    signal?: AbortSignal
  ): Promise<ArrayBuffer | null> => {
    if (signal?.aborted) throw makeAbortError();
    if (typeof createImageBitmap !== 'function') return null;

    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(new Blob([parentBuf]));
      if (signal?.aborted) throw makeAbortError();

      const scale = 1 << dz;
      const sw = bitmap.width / scale;
      const sh = bitmap.height / scale;
      const sx = dx * sw;
      const sy = dy * sh;
      if (sw <= 0 || sh <= 0) return null;

      const outSize = 256;
      const mimeType = kind === 'aerial' ? 'image/jpeg' : 'image/png';
      const quality = kind === 'aerial' ? 0.88 : undefined;

      if (typeof OffscreenCanvas !== 'undefined') {
        const canvas = new OffscreenCanvas(outSize, outSize);
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.imageSmoothingEnabled = kind === 'aerial';
        if (kind === 'aerial') ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, outSize, outSize);
        const outBlob = await canvas.convertToBlob({ type: mimeType, quality });
        return await outBlob.arrayBuffer();
      }

      if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = outSize;
        canvas.height = outSize;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.imageSmoothingEnabled = kind === 'aerial';
        if (kind === 'aerial') ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, outSize, outSize);
        const outBlob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob((b) => resolve(b), mimeType, quality)
        );
        return outBlob ? await outBlob.arrayBuffer() : null;
      }
      return null;
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw makeAbortError();
      }
      return null;
    } finally {
      bitmap?.close();
    }
  };

  const findLocalRasterTileExact = async (
    kind: 'aerial' | 'dem',
    tz: number,
    tx: number,
    ty: number,
    archives: RegisteredLocalPmtiles[],
    memCache: LruCache<ArrayBuffer>,
    signal?: AbortSignal
  ): Promise<ArrayBuffer | null> => {
    for (const entry of archives) {
      if (entry.rasterKind !== kind) continue;
      if (tz < entry.minZoom || tz > entry.maxZoom) continue;
      if (!tileIntersectsBounds(tz, tx, ty, entry.bounds)) continue;
      try {
        const resp = await entry.archive.getZxy(tz, tx, ty, signal);
        if (signal?.aborted) throw makeAbortError();
        if (resp && resp.data && resp.data.byteLength > 0) {
          return normalizeToArrayBuffer(resp.data).slice(0);
        }
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw makeAbortError();
        }
        logFirstProtocolError('raster PMTiles getZxy', {
          archive: entry.name,
          kind,
          z: tz,
          x: tx,
          y: ty,
          tileCompression: entry.tileCompression,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    try {
      const cached = await getRasterTile(kind, tz, tx, ty);
      if (signal?.aborted) throw makeAbortError();
      if (cached && cached.byteLength > 0) {
        return normalizeToArrayBuffer(cached).slice(0);
      }
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw makeAbortError();
      }
    }

    const memHit = memCache.get(`${tz}/${tx}/${ty}`);
    if (memHit && memHit.byteLength > 0) {
      return memHit.slice(0);
    }

    return null;
  };

  // Unified Local-First Raster Tile Router (Aerial Orthophotos + Terrarium DEM):
  //   1. Imported local raster/DEM `.pmtiles` archives
  //   2. Downloaded / live-cached offline raster tiles in IndexedDB (`STORE_RASTER_TILES`)
  //   3. Bounded in-memory LRU cache (`memAerialCache` / `memDemCache`)
  //   4. Opportunistic network fetch (Esri World Imagery / AWS Terrarium DEM) via circuit breaker (+ persist to IDB)
  //   5. Local ancestor tile sub-quadrant crop & upscale (keeps offline high-zoom Start navigation photorealistic!)
  //   6. Immediate HTTP 404 when NO local ancestor exists so missing tiles reveal Achour vector base underneath
  maplibregl.addProtocol(
    'achour-raster',
    async (params: maplibregl.RequestParameters, abortController: AbortController) => {
      const signal = abortController?.signal;
      if (signal?.aborted) throw makeAbortError();

      // URL format: achour-raster://(aerial|dem)/{z}/{x}/{y}.(jpg|png)
      const stripped = params.url.replace('achour-raster://', '');
      const [pathPart] = stripped.split('?');
      const match = pathPart.match(/^(aerial|dem)\/(\d+)\/(\d+)\/(\d+)/);
      if (!match) {
        throw makeNotFoundError('Invalid raster tile URL', params.url);
      }
      const kind = match[1] as 'aerial' | 'dem';
      const z = parseInt(match[2], 10);
      const x = parseInt(match[3], 10);
      const y = parseInt(match[4], 10);
      const memKey = `${z}/${x}/${y}`;
      const memCache = kind === 'aerial' ? memAerialCache : memDemCache;

      await ensureLocalPmtilesHydrated();
      if (signal?.aborted) throw makeAbortError();

      // 1-3. Check local PMTiles archives -> IndexedDB -> in-memory LRU for exact (z, x, y)
      const archives = getSortedArchives();
      const localExact = await findLocalRasterTileExact(kind, z, x, y, archives, memCache, signal);
      if (localExact) {
        if (kind === 'aerial') recordServedAerialTile(z, x, y);
        return { data: localExact };
      }

      // 4. Opportunistic online fetch via adaptive circuit breaker (NO navigator.onLine check!)
      if (canAttemptNetwork()) {
        const upstreamUrl =
          kind === 'aerial'
            ? formatTileTemplate(ESRI_WORLD_IMAGERY_TEMPLATE, z, x, y)
            : formatTileTemplate(TERRARIUM_DEM_TEMPLATE, z, x, y);
        try {
          const res = await fetchWithTimeout(upstreamUrl, TILE_FETCH_TIMEOUT_MS, signal);
          if (res.ok) {
            const buf = await res.arrayBuffer();
            if (signal?.aborted) throw makeAbortError();
            if (buf.byteLength > 0) {
              memCache.set(memKey, buf);
              if (kind === 'aerial') {
                cachedDbHasAerial = true;
                recordServedAerialTile(z, x, y);
              } else {
                cachedDbHasDem = true;
              }
              void saveLiveCachedRasterTile(kind, z, x, y, buf).catch(() => {});
              return { data: buf.slice(0) };
            }
          }
        } catch (err) {
          if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
            throw makeAbortError();
          }
        }
      }

      // 5. Fallback to local/cached ancestor tile cropped & upscaled to exact (z, x, y)
      const minAncestorZoom = Math.max(kind === 'aerial' ? 10 : 8, z - 6);
      for (let pz = z - 1; pz >= minAncestorZoom; pz--) {
        if (signal?.aborted) throw makeAbortError();
        const dz = z - pz;
        const scale = 1 << dz;
        const px = Math.floor(x / scale);
        const py = Math.floor(y / scale);
        const parentBuf = await findLocalRasterTileExact(kind, pz, px, py, archives, memCache, signal);
        if (!parentBuf) continue;
        const dx = x - px * scale;
        const dy = y - py * scale;
        const upscaled = await cropAndUpscaleRasterTile(parentBuf, dz, dx, dy, kind, signal);
        if (upscaled && upscaled.byteLength > 0) {
          memCache.set(memKey, upscaled);
          if (kind === 'aerial') recordServedAerialTile(z, x, y);
          return { data: upscaled.slice(0) };
        }
      }

      // 6. Signal 404 cleanly so missing aerial tiles stay transparent over Achour vector landuse/parks
      throw makeNotFoundError(`Raster tile unavailable: ${kind}/${z}/${x}/${y}`, params.url);
    }
  );

  // Unified Glyphs Protocol (`achour-glyphs://{fontstack}/{range}.pbf`):
  //   1. Memory LRU cache
  //   2. Persistent IndexedDB `glyphs` store (survives offline restarts & Android APK relaunches)
  //   3. Opportunistic network fetch -> persisted to both RAM + IndexedDB
  //   4. Immediate 404 when unreachable so MapLibre falls back to local TinySDF instantly
  maplibregl.addProtocol(
    'achour-glyphs',
    async (params: maplibregl.RequestParameters, abortController: AbortController) => {
      const signal = abortController?.signal;
      if (signal?.aborted) throw makeAbortError();

      const stripped = params.url.replace('achour-glyphs://', '');
      const [pathPart] = stripped.split('?');
      const match = pathPart.match(/^([^/]+)\/(\d+-\d+)\.pbf$/);
      if (!match) {
        throw makeNotFoundError('Invalid glyph URL', params.url);
      }
      const [, rawFontstack, range] = match;
      let canonicalFontstack = rawFontstack;
      try {
        canonicalFontstack = rawFontstack
          .split(',')
          .map((part) => encodeURIComponent(decodeURIComponent(part.trim())))
          .join(',');
      } catch {
        canonicalFontstack = rawFontstack;
      }
      const memKey = `${canonicalFontstack}/${range}`;
      const legacyKey = `${rawFontstack}/${range}`;

      const memHit = memGlyphCache.get(memKey) ?? (legacyKey !== memKey ? memGlyphCache.get(legacyKey) : undefined);
      if (memHit && memHit.byteLength > 0) {
        return { data: memHit.slice(0) };
      }

      const idbHit =
        (await getGlyphBytes(memKey)) ??
        (legacyKey !== memKey ? await getGlyphBytes(legacyKey) : null);
      if (signal?.aborted) throw makeAbortError();
      if (idbHit && idbHit.byteLength > 0) {
        memGlyphCache.set(memKey, idbHit);
        return { data: idbHit.slice(0) };
      }

      if (canAttemptNetwork()) {
        const upstreamUrl = OPENFREEMAP_FONTS_TEMPLATE
          .replace('{fontstack}', canonicalFontstack)
          .replace('{range}', range);
        try {
          const res = await fetchWithTimeout(upstreamUrl, META_FETCH_TIMEOUT_MS, signal);
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (res.ok && !ct.includes('text/html')) {
            const buf = await res.arrayBuffer();
            if (signal?.aborted) throw makeAbortError();
            if (buf.byteLength > 0) {
              memGlyphCache.set(memKey, buf);
              void saveGlyphBytes(memKey, buf);
              return { data: buf.slice(0) };
            }
          }
        } catch (err) {
          if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
            throw makeAbortError();
          }
        }
      }

      // Immediate 404 triggers MapLibre's built-in local TinySDF fallback without blocking labels
      throw makeNotFoundError(`Glyphs unavailable: ${memKey}`, params.url);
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
      if (!match || !canAttemptNetwork()) {
        return { data: TRANSPARENT_PNG_1X1.slice(0) };
      }
      const [, z, x, y] = match;
      const upstream = `https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/${z}/${x}/${y}.jpeg`;
      try {
        const res = await fetchWithTimeout(upstream, TILE_FETCH_TIMEOUT_MS, abortController.signal);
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
  const roadMajor = isDark ? '#334155' : '#475569';
  const roadHighway = isDark ? '#24344d' : '#1e293b';
  const roadMinor = isDark ? '#1e293b' : '#64748b';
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

  layers.push(
    {
      id: 'road-labels-offline',
      type: 'symbol',
      source: 'offline_osm',
      'source-layer': 'transportation_name',
      minzoom: 12,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 220,
        'text-font': ['Noto Sans Regular'],
        'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
        'text-size': ['interpolate', ['linear'], ['zoom'], 12, 10.5, 16, 13],
      },
      paint: {
        'text-color': labelColor,
        'text-halo-color': labelHalo,
        'text-halo-width': 1.8,
      },
    },
    {
      id: 'place-labels-offline',
      type: 'symbol',
      source: 'offline_osm',
      'source-layer': 'place',
      layout: {
        'text-font': ['Noto Sans Regular'],
        'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
        'text-size': ['interpolate', ['linear'], ['zoom'], 6, 11, 14, 15],
      },
      paint: {
        'text-color': labelColor,
        'text-halo-color': labelHalo,
        'text-halo-width': 1.5,
      },
    }
  );

  return {
    version: 8,
    glyphs: 'achour-glyphs://{fontstack}/{range}.pbf',
    sources: {
      offline_osm: {
        type: 'vector',
        tiles: ['achour-offline://{z}/{x}/{y}.pbf'],
        minzoom: 0,
        maxzoom: 14,
        sparse: true,
      },
    },
    layers,
  };
}
