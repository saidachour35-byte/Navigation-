import { Capacitor, CapacitorHttp } from '@capacitor/core';

export type HttpErrorKind = 'paused' | 'offline' | 'rate-limited' | 'server' | 'client' | 'network';

export class OsmRequestError extends Error {
  readonly kind: HttpErrorKind;
  readonly status: number;
  readonly host: string;
  readonly retryAfterSec?: number;

  constructor(
    kind: HttpErrorKind,
    message: string,
    opts: { status?: number; host?: string; retryAfterSec?: number } = {}
  ) {
    super(message);
    this.name = 'OsmRequestError';
    this.kind = kind;
    this.status = opts.status ?? 0;
    this.host = opts.host ?? '';
    this.retryAfterSec = opts.retryAfterSec;
  }
}

export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
] as const;

// Empirical rate-limit groups: servers sharing backend IP/quota slots
const RATE_LIMIT_GROUPS: Record<string, string[]> = {
  'overpass.private.coffee': ['overpass.private.coffee', 'overpass.kumi.systems'],
  'overpass.kumi.systems': ['overpass.private.coffee', 'overpass.kumi.systems'],
};

// State-geoportal WMS servers that omit CORS headers on browser Preview
// and therefore benefit from direct CapacitorHttp on native Android APK.
const NATIVE_FIRST_HOSTS = new Set([
  'www.wms.nrw.de',
  'geoservices.bayern.de',
  'opendata.lgln.niedersachsen.de',
  'www.gds-srv.hessen.de',
  'isk.geobasis-bb.de',
]);

const hostCooldownUntil = new Map<string, number>();
const hostPenaltyCount = new Map<string, number>();
const hostLastRequestAt = new Map<string, number>();
const MIN_OVERPASS_GAP_MS = 1150;

let overpassQueueTail: Promise<void> = Promise.resolve();

export function resetOsmHttpStateForTests(): void {
  hostCooldownUntil.clear();
  hostPenaltyCount.clear();
  hostLastRequestAt.clear();
  overpassQueueTail = Promise.resolve();
}

export function isNativeAndroid(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isBrowserOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const clean = b64.includes(',') ? b64.split(',')[1] : b64;
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(new OsmRequestError('paused', 'paused'));
  }
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      cleanup();
      reject(new OsmRequestError('paused', 'paused'));
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Reads `Retry-After` case-insensitively from either standard Fetch Headers
 * or CapacitorHttp's plain headers map. Supports integer seconds and HTTP-Date.
 */
export function parseRetryAfterMs(
  headers: Headers | Record<string, string | string[] | undefined> | null | undefined,
  nowMs = Date.now()
): number | undefined {
  if (!headers) return undefined;
  let rawValue: string | undefined;
  if (typeof (headers as Headers).get === 'function') {
    rawValue = (headers as Headers).get('retry-after') ?? undefined;
  } else {
    const rec = headers as Record<string, string | string[] | undefined>;
    for (const [k, v] of Object.entries(rec)) {
      if (k.toLowerCase() === 'retry-after') {
        rawValue = Array.isArray(v) ? v[0] : v;
        break;
      }
    }
  }
  if (!rawValue) return undefined;
  const trimmed = rawValue.trim();
  if (!trimmed) return undefined;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(120_000, Math.max(1500, Math.ceil(secs * 1000)));
    }
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - nowMs;
    if (delta > 0) {
      return Math.min(120_000, Math.max(1500, delta));
    }
  }
  return undefined;
}

function getHostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function getHostCooldownRemainingMs(host: string, now = Date.now()): number {
  const until = hostCooldownUntil.get(host) ?? 0;
  return Math.max(0, until - now);
}

function setHostCooldown(host: string, durationMs: number, isRateLimit: boolean): void {
  const penalty = (hostPenaltyCount.get(host) ?? 0) + 1;
  hostPenaltyCount.set(host, penalty);
  const effectiveMs = isRateLimit
    ? Math.min(120_000, durationMs)
    : Math.min(60_000, durationMs);
  const targets = RATE_LIMIT_GROUPS[host] ?? [host];
  const until = Date.now() + effectiveMs;
  for (const target of targets) {
    const prev = hostCooldownUntil.get(target) ?? 0;
    if (until > prev) hostCooldownUntil.set(target, until);
  }
}

function clearHostPenalty(host: string): void {
  hostPenaltyCount.delete(host);
  hostCooldownUntil.delete(host);
}

export function getShortestOverpassCooldownMs(endpoints: readonly string[] = OVERPASS_ENDPOINTS): number {
  const now = Date.now();
  let shortest = Infinity;
  for (const ep of endpoints) {
    const rem = getHostCooldownRemainingMs(getHostname(ep), now);
    if (rem < shortest) shortest = rem;
  }
  return shortest === Infinity ? 0 : shortest;
}

export function areAllOverpassHostsCooledDown(endpoints: readonly string[] = OVERPASS_ENDPOINTS): boolean {
  return getShortestOverpassCooldownMs(endpoints) > 0;
}

async function runWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new OsmRequestError('paused', 'paused');
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new OsmRequestError('paused', 'paused'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export interface BinaryFetchResult {
  status: number;
  data: ArrayBuffer | null;
  retryAfterMs?: number;
  errorKind?: HttpErrorKind;
}

/**
 * Unified binary asset fetcher (.pbf, .jpg, .png) across Preview (fetch) & Android APK (CapacitorHttp).
 * - Honors AbortSignal cleanly in both environments
 * - Parses Retry-After on HTTP 429 / 503
 * - Routes CORS-restricted geoportal WMS servers directly through CapacitorHttp on native Android
 */
export async function fetchBinaryAsset(
  url: string,
  signal: AbortSignal,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}
): Promise<BinaryFetchResult> {
  if (signal.aborted) throw new OsmRequestError('paused', 'paused');
  if (!isBrowserOnline()) {
    return { status: 0, data: null, errorKind: 'offline' };
  }

  const host = getHostname(url);
  const cd = getHostCooldownRemainingMs(host);
  if (cd > 0) {
    return { status: 429, data: null, retryAfterMs: cd, errorKind: 'rate-limited' };
  }

  const native = isNativeAndroid();
  const preferNativeFirst = native && NATIVE_FIRST_HOSTS.has(host);
  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 15000;

  const tryCapacitorGet = async (): Promise<BinaryFetchResult> => {
    try {
      const nativeRes = await runWithAbort(
        CapacitorHttp.get({
          url,
          responseType: 'arraybuffer',
          connectTimeout: 10000,
          readTimeout: timeoutMs,
          headers: {
            'User-Agent': 'AchourNavigation/1.0 (Android)',
          },
        }),
        signal
      );
      const retryAfterMs = parseRetryAfterMs(nativeRes.headers);
      if (nativeRes.status === 429) {
        setHostCooldown(host, retryAfterMs ?? 8000, true);
        return { status: 429, data: null, retryAfterMs: retryAfterMs ?? 8000, errorKind: 'rate-limited' };
      }
      if (nativeRes.status >= 200 && nativeRes.status < 300 && nativeRes.data) {
        clearHostPenalty(host);
        if (nativeRes.data instanceof ArrayBuffer) {
          return { status: nativeRes.status, data: nativeRes.data.byteLength > 0 ? nativeRes.data : null };
        }
        if (typeof nativeRes.data === 'string' && nativeRes.data.length > 0) {
          const buf = base64ToArrayBuffer(nativeRes.data);
          return { status: nativeRes.status, data: buf.byteLength > 0 ? buf : null };
        }
      }
      if (nativeRes.status >= 500) {
        return { status: nativeRes.status, data: null, retryAfterMs, errorKind: 'server' };
      }
      return { status: nativeRes.status || 0, data: null, errorKind: nativeRes.status === 404 || nativeRes.status === 204 ? undefined : 'network' };
    } catch (err) {
      if (signal.aborted || (err instanceof OsmRequestError && err.kind === 'paused')) {
        throw new OsmRequestError('paused', 'paused');
      }
      return { status: 0, data: null, errorKind: isBrowserOnline() ? 'network' : 'offline' };
    }
  };

  if (preferNativeFirst) {
    return tryCapacitorGet();
  }

  const reqCtrl = new AbortController();
  const timer = globalThis.setTimeout(() => reqCtrl.abort('timeout'), timeoutMs);
  const onParentAbort = () => reqCtrl.abort('paused');
  signal.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetchFn(url, { signal: reqCtrl.signal });
    const retryAfterMs = parseRetryAfterMs(res.headers);
    if (res.ok) {
      clearHostPenalty(host);
      const buf = await res.arrayBuffer();
      return { status: res.status, data: buf.byteLength > 0 ? buf : null };
    }
    if (res.status === 429) {
      const waitMs = retryAfterMs ?? 8000;
      setHostCooldown(host, waitMs, true);
      return { status: 429, data: null, retryAfterMs: waitMs, errorKind: 'rate-limited' };
    }
    if (res.status === 404 || res.status === 204) {
      return { status: res.status, data: null };
    }
    if (res.status >= 500) {
      return { status: res.status, data: null, retryAfterMs, errorKind: 'server' };
    }
    return { status: res.status, data: null, errorKind: 'client' };
  } catch (err) {
    if (signal.aborted) {
      throw new OsmRequestError('paused', 'paused');
    }
    if (!isBrowserOnline()) {
      return { status: 0, data: null, errorKind: 'offline' };
    }
    if (native) {
      return tryCapacitorGet();
    }
    const msg = err instanceof Error ? err.message : '';
    if (/abort|timeout/i.test(msg)) {
      return { status: 0, data: null, errorKind: 'network' };
    }
    return { status: 0, data: null, errorKind: 'network' };
  } finally {
    globalThis.clearTimeout(timer);
    signal.removeEventListener('abort', onParentAbort);
  }
}

export interface OverpassQueryOptions {
  endpoints?: readonly string[];
  maxAttempts?: number;
  maxCooldownWaitMs?: number;
  fetchImpl?: typeof fetch;
  onAttempt?: (endpointHost: string, retryIndex: number) => void;
}

function formatFriendlyOverpassError(
  kind: HttpErrorKind,
  host: string,
  status: number,
  retryAfterSec?: number
): string {
  if (kind === 'offline') {
    return 'Internet connection lost while contacting map servers.';
  }
  if (kind === 'rate-limited') {
    return retryAfterSec
      ? `Map data server (${host}) temporarily busy (HTTP 429). Retry after ~${retryAfterSec}s.`
      : `Map data server (${host}) temporarily rate-limited (HTTP 429).`;
  }
  if (kind === 'server') {
    return `Map data server (${host}) temporarily unavailable (HTTP ${status || 503}).`;
  }
  if (kind === 'client') {
    return `Map query rejected by ${host} (HTTP ${status}).`;
  }
  return `Could not reach ${host} (network/CORS error).`;
}

/**
 * Serialized, rate-limit-aware Overpass interpreter client shared by Preview & Android APK.
 *
 * Key invariants:
 * - Only ONE Overpass request runs at a time across the app (prevents burst 429 bans).
 * - Obeys HTTP `Retry-After` (seconds & HTTP-Date) in both `fetch` and `CapacitorHttp`.
 * - Never sends `Accept: application/json` (avoids HTTP 406 on overpass-api.de).
 * - Never rotates blindly across mirrors on every error; tracks per-host & grouped cooldowns.
 * - Immediately stops on offline disconnect or non-retryable 4xx syntax rejections.
 */
export async function queryOverpassResilient(
  query: string,
  signal: AbortSignal,
  opts: OverpassQueryOptions = {}
): Promise<{ elements: Record<string, unknown>[] }> {
  if (signal.aborted) throw new OsmRequestError('paused', 'paused');
  if (!isBrowserOnline()) {
    throw new OsmRequestError('offline', 'Device is offline.');
  }

  const runTask = async (): Promise<{ elements: Record<string, unknown>[] }> => {
    const endpoints = opts.endpoints ?? OVERPASS_ENDPOINTS;
    const maxAttempts = Math.min(3, opts.maxAttempts ?? 3);
    const maxCooldownWaitMs = opts.maxCooldownWaitMs ?? 12_000;
    const fetchFn = opts.fetchImpl ?? fetch;
    const encoded = encodeURIComponent(query);
    const useGet = encoded.length <= 1650;
    const triedHosts = new Set<string>();
    let lastError: OsmRequestError | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal.aborted) throw new OsmRequestError('paused', 'paused');
      if (!isBrowserOnline()) {
        throw new OsmRequestError('offline', 'Device is offline.');
      }

      const now = Date.now();
      // Pick first untried endpoint that is NOT in cooldown; otherwise shortest-cooldown untried endpoint
      let chosenEndpoint: string | null = null;
      let shortestWait = Infinity;

      for (const ep of endpoints) {
        const h = getHostname(ep);
        if (triedHosts.has(h) && endpoints.length > triedHosts.size) continue;
        const rem = getHostCooldownRemainingMs(h, now);
        if (rem === 0) {
          chosenEndpoint = ep;
          shortestWait = 0;
          break;
        }
        if (rem < shortestWait) {
          shortestWait = rem;
          chosenEndpoint = ep;
        }
      }

      if (!chosenEndpoint) break;
      const host = getHostname(chosenEndpoint);
      triedHosts.add(host);

      if (shortestWait > maxCooldownWaitMs) {
        const sec = Math.ceil(shortestWait / 1000);
        throw new OsmRequestError(
          'rate-limited',
          formatFriendlyOverpassError('rate-limited', host, 429, sec),
          { status: 429, host, retryAfterSec: sec }
        );
      }

      if (shortestWait > 0) {
        await abortableDelay(shortestWait, signal);
      }

      // Enforce polite inter-request gap on the selected host
      const lastReq = hostLastRequestAt.get(host) ?? 0;
      const gapWait = MIN_OVERPASS_GAP_MS - (Date.now() - lastReq);
      if (gapWait > 0) {
        await abortableDelay(gapWait, signal);
      }

      opts.onAttempt?.(host, attempt);
      hostLastRequestAt.set(host, Date.now());

      const reqCtrl = new AbortController();
      const timeoutId = globalThis.setTimeout(() => reqCtrl.abort('timeout'), 16_000);
      const onParentAbort = () => reqCtrl.abort('paused');
      signal.addEventListener('abort', onParentAbort, { once: true });

      try {
        let status = 0;
        let responseText = '';
        let retryAfterMs: number | undefined;

        if (isNativeAndroid()) {
          const nativeReq = useGet
            ? CapacitorHttp.get({
                url: `${chosenEndpoint}?data=${encoded}`,
                responseType: 'text',
                connectTimeout: 12_000,
                readTimeout: 18_000,
                headers: {
                  'User-Agent': 'AchourNavigation/1.0 (Android)',
                },
              })
            : CapacitorHttp.post({
                url: chosenEndpoint,
                responseType: 'text',
                connectTimeout: 12_000,
                readTimeout: 18_000,
                headers: {
                  'Content-Type': 'application/x-www-form-urlencoded',
                  'User-Agent': 'AchourNavigation/1.0 (Android)',
                },
                data: `data=${encoded}`,
              });

          const nativeRes = await runWithAbort(nativeReq, signal);
          status = nativeRes.status;
          retryAfterMs = parseRetryAfterMs(nativeRes.headers);
          if (typeof nativeRes.data === 'string') {
            responseText = nativeRes.data;
          } else if (nativeRes.data && typeof nativeRes.data === 'object') {
            const parsedObj = nativeRes.data as { elements?: Record<string, unknown>[]; remark?: string };
            if (status >= 200 && status < 300 && Array.isArray(parsedObj.elements)) {
              clearHostPenalty(host);
              return { elements: parsedObj.elements };
            }
          }
        } else {
          // IMPORTANT: Zero custom Accept headers so overpass-api.de never rejects with HTTP 406
          // and simple GET queries avoid CORS preflight.
          const res = useGet
            ? await fetchFn(`${chosenEndpoint}?data=${encoded}`, {
                method: 'GET',
                signal: reqCtrl.signal,
              })
            : await fetchFn(chosenEndpoint, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: `data=${encoded}`,
                signal: reqCtrl.signal,
              });
          status = res.status;
          retryAfterMs = parseRetryAfterMs(res.headers);
          responseText = await res.text();
        }

        if (status === 429) {
          const penalty = (hostPenaltyCount.get(host) ?? 0) + 1;
          const fallbackWait = Math.min(60_000, 5000 * Math.pow(2, penalty - 1));
          const cooldownMs = retryAfterMs ?? fallbackWait;
          setHostCooldown(host, cooldownMs, true);
          const sec = Math.ceil(cooldownMs / 1000);
          lastError = new OsmRequestError(
            'rate-limited',
            formatFriendlyOverpassError('rate-limited', host, 429, sec),
            { status: 429, host, retryAfterSec: sec }
          );
          continue;
        }

        if (status === 400 || status === 403 || status === 404) {
          throw new OsmRequestError(
            'client',
            formatFriendlyOverpassError('client', host, status),
            { status, host }
          );
        }

        if (status < 200 || status >= 300) {
          const cooldownMs = retryAfterMs ?? 20_000;
          setHostCooldown(host, cooldownMs, false);
          lastError = new OsmRequestError(
            'server',
            formatFriendlyOverpassError('server', host, status),
            { status, host }
          );
          continue;
        }

        const trimmed = responseText.trimStart();
        if (!trimmed.startsWith('{')) {
          setHostCooldown(host, 15_000, false);
          lastError = new OsmRequestError(
            'server',
            `Overpass (${host}) returned non-JSON payload.`,
            { status, host }
          );
          continue;
        }

        const json = JSON.parse(responseText) as {
          elements?: Record<string, unknown>[];
          remark?: string;
        };
        if (Array.isArray(json.elements)) {
          clearHostPenalty(host);
          return { elements: json.elements };
        }

        setHostCooldown(host, 15_000, false);
        lastError = new OsmRequestError(
          'server',
          json.remark || `Overpass (${host}) response missing elements.`,
          { status, host }
        );
      } catch (err) {
        if (err instanceof OsmRequestError) {
          if (err.kind === 'paused' || err.kind === 'offline' || err.kind === 'client') {
            throw err;
          }
          lastError = err;
          continue;
        }
        if (signal.aborted) {
          throw new OsmRequestError('paused', 'paused');
        }
        if (!isBrowserOnline()) {
          throw new OsmRequestError('offline', 'Device went offline.');
        }
        setHostCooldown(host, 10_000, false);
        lastError = new OsmRequestError(
          'network',
          formatFriendlyOverpassError('network', host, 0),
          { status: 0, host }
        );
      } finally {
        globalThis.clearTimeout(timeoutId);
        signal.removeEventListener('abort', onParentAbort);
      }
    }

    throw (
      lastError ??
      new OsmRequestError(
        'server',
        'Overpass map servers are temporarily unavailable.'
      )
    );
  };

  // Serialize into the shared Overpass promise queue
  const prev = overpassQueueTail;
  let release!: () => void;
  overpassQueueTail = new Promise<void>((res) => {
    release = res;
  });

  try {
    await runWithAbort(prev, signal);
    return await runTask();
  } finally {
    release();
  }
}
