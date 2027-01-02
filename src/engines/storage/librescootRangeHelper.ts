import { Capacitor, CapacitorHttp, type HttpOptions, type HttpResponse } from '@capacitor/core';

const ALLOWED_DIRECT_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'downloads.librescoot.org',
]);

export type LibrescootNetworkStage =
  | 'catalog'
  | 'proxy-probe'
  | 'redirect-resolve'
  | 'range-slice'
  | 'storage';

export type LibrescootTransport = 'web-fetch' | 'capacitor-native-http';

export interface LibrescootNetworkDiagnosticEntry {
  timestamp: string;
  stage: LibrescootNetworkStage;
  transport: LibrescootTransport;
  url: string;
  status: number | null;
  contentType?: string | null;
  byteRange?: string;
  durationMs: number;
  ok: boolean;
  errorType?: string;
  detail?: string;
}

const MAX_DIAGNOSTIC_LOG = 100;
const networkDiagnosticsLog: LibrescootNetworkDiagnosticEntry[] = [];

export function sanitizeLibrescootUrlForLog(rawUrl: string): string {
  try {
    const u = new URL(rawUrl, typeof window !== 'undefined' ? window.location.origin : 'https://localhost');
    const suffix = u.search ? '?[signed]' : '';
    return `${u.origin}${u.pathname}${suffix}`;
  } catch {
    return rawUrl.split('?')[0] || rawUrl;
  }
}

export function getLibrescootNetworkDiagnostics(): LibrescootNetworkDiagnosticEntry[] {
  return networkDiagnosticsLog.slice();
}

export function clearLibrescootNetworkDiagnostics(): void {
  networkDiagnosticsLog.length = 0;
}

function recordNetworkEvent(entry: LibrescootNetworkDiagnosticEntry): void {
  networkDiagnosticsLog.push(entry);
  if (networkDiagnosticsLog.length > MAX_DIAGNOSTIC_LOG) {
    networkDiagnosticsLog.splice(0, networkDiagnosticsLog.length - MAX_DIAGNOSTIC_LOG);
  }
  const summary = {
    stage: entry.stage,
    transport: entry.transport,
    url: entry.url,
    status: entry.status,
    contentType: entry.contentType ?? undefined,
    byteRange: entry.byteRange,
    durationMs: entry.durationMs,
    errorType: entry.errorType,
    detail: entry.detail,
  };
  if (entry.ok) {
    console.info('[LibrescootNet]', summary);
  } else {
    console.warn('[LibrescootNet]', summary);
  }
}

export class LibrescootRequestError extends Error {
  readonly stage: LibrescootNetworkStage;
  readonly transport: LibrescootTransport;
  readonly url: string;
  readonly status: number;
  readonly errorType: string;
  readonly byteRange?: string;

  constructor(params: {
    stage: LibrescootNetworkStage;
    transport: LibrescootTransport;
    url: string;
    status?: number;
    errorType: string;
    byteRange?: string;
    detail: string;
    cause?: unknown;
  }) {
    const safeUrl = sanitizeLibrescootUrlForLog(params.url);
    const statusText = params.status && params.status > 0 ? `, HTTP ${params.status}` : '';
    const rangeText = params.byteRange ? `, ${params.byteRange}` : '';
    super(`[${params.stage}] ${safeUrl} (${params.transport}${statusText}${rangeText}) — ${params.detail}`);
    this.name = 'LibrescootRequestError';
    this.stage = params.stage;
    this.transport = params.transport;
    this.url = safeUrl;
    this.status = params.status ?? 0;
    this.errorType = params.errorType;
    this.byteRange = params.byteRange;
    if (params.cause !== undefined) {
      (this as { cause?: unknown }).cause = params.cause;
    }
  }
}

export function isNativeCapacitorRuntime(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isSafeDirectLibrescootUrl(raw?: string | null): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    return ALLOWED_DIRECT_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: unknown }).name === 'AbortError';
}

export function shouldFallbackToDirectLibrescootStatus(
  status: number,
  contentType?: string | null
): boolean {
  if (status === 404 || status === 429 || (status >= 500 && status <= 599)) {
    return true;
  }
  const ct = (contentType || '').toLowerCase();
  if (status === 200 && ct.includes('text/html')) {
    return true;
  }
  return false;
}

function isTransientRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

function createAbortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

async function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal.aborted) throw createAbortError();
  await new Promise<void>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw createAbortError();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function getHeaderCaseInsensitive(
  headers: Record<string, string> | Headers | undefined | null,
  name: string
): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name);
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers as Record<string, string | string[] | undefined>)) {
    if (k.toLowerCase() === target) {
      if (Array.isArray(v)) return v[0] ?? null;
      return typeof v === 'string' ? v : v !== undefined && v !== null ? String(v) : null;
    }
  }
  return null;
}

function normalizeToHeaders(rawHeaders: Record<string, unknown> | undefined | null): Headers {
  const out = new Headers();
  if (!rawHeaders) return out;
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (v === undefined || v === null) continue;
    try {
      const str = Array.isArray(v) ? v.join(', ') : String(v);
      out.set(k, str);
    } catch {
      // Skip invalid header names/values from native HTTP stack
    }
  }
  return out;
}

function decodeBase64ToBytes(raw: string): Uint8Array<ArrayBuffer> {
  const cleaned = raw.includes(',') ? raw.split(',')[1] : raw;
  const compact = cleaned.replace(/\s+/g, '');
  const binary = atob(compact);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function nativeDataToBodyBytes(data: unknown, status: number): Uint8Array<ArrayBuffer> {
  if (data === null || data === undefined) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data.slice(0));
  }
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    const copy = new Uint8Array(new ArrayBuffer(view.byteLength));
    copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    return copy;
  }
  if (typeof data === 'string') {
    if (data.length === 0) return new Uint8Array(new ArrayBuffer(0));
    if (status === 200 || status === 206) {
      try {
        return decodeBase64ToBytes(data);
      } catch {
        // Fall back to UTF-8 text encoding below if not valid base64
      }
    }
    const encoded = new TextEncoder().encode(data);
    const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
    out.set(encoded);
    return out;
  }
  try {
    const encoded = new TextEncoder().encode(JSON.stringify(data));
    const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
    out.set(encoded);
    return out;
  } catch {
    return new Uint8Array(new ArrayBuffer(0));
  }
}

export type CapacitorHttpGetFn = (options: HttpOptions) => Promise<HttpResponse>;

function describeRawError(err: unknown): { errorType: string; message: string } {
  if (err instanceof Error) {
    return {
      errorType: err.name || 'Error',
      message: err.message || String(err),
    };
  }
  return {
    errorType: typeof err,
    message: String(err),
  };
}

function buildDetailedWebFetchError(params: {
  stage: LibrescootNetworkStage;
  url: string;
  byteRange?: string;
  cause: unknown;
}): LibrescootRequestError {
  const { errorType, message } = describeRawError(params.cause);
  const offlineHint =
    typeof navigator !== 'undefined' && navigator.onLine === false
      ? 'device reports offline'
      : 'CORS blocked, TLS/DNS failure, or server unreachable in WebView';
  return new LibrescootRequestError({
    stage: params.stage,
    transport: 'web-fetch',
    url: params.url,
    errorType,
    byteRange: params.byteRange,
    detail: `${offlineHint} (${errorType}: ${message})`,
    cause: params.cause,
  });
}

/**
 * Resolves GitHub Release redirects manually over Capacitor native HTTP (`CapacitorHttp.get`),
 * bypassing Android WebView CORS restrictions while enforcing the HTTPS host allowlist and
 * preserving signed Azure SAS query parameters (`shouldEncodeUrlParams: false`).
 */
async function fetchBinarySliceViaNativeCapacitor(params: {
  directUrl: string;
  resolvedDirectUrl?: string | null;
  offset: number;
  rangeEnd: number;
  signal: AbortSignal;
  capacitorHttpGet?: CapacitorHttpGetFn;
}): Promise<{ res: Response; resolvedDirectUrl: string }> {
  const {
    directUrl,
    resolvedDirectUrl: cachedResolved,
    offset,
    rangeEnd,
    signal,
    capacitorHttpGet = (opts) => CapacitorHttp.get(opts),
  } = params;
  const byteRange = `bytes=${offset}-${rangeEnd}`;

  const runSingleChain = async (startUrl: string): Promise<{ res: Response; finalUrl: string }> => {
    let currentUrl = startUrl;
    for (let hop = 0; hop < 5; hop++) {
      if (signal.aborted) throw createAbortError();
      if (!isSafeDirectLibrescootUrl(currentUrl)) {
        const err = new LibrescootRequestError({
          stage: 'redirect-resolve',
          transport: 'capacitor-native-http',
          url: currentUrl,
          errorType: 'DisallowedRedirectHost',
          byteRange,
          detail: 'Blocked redirect or download target outside allowed Librescoot/GitHub HTTPS hosts.',
        });
        recordNetworkEvent({
          timestamp: new Date().toISOString(),
          stage: 'redirect-resolve',
          transport: 'capacitor-native-http',
          url: sanitizeLibrescootUrlForLog(currentUrl),
          status: null,
          byteRange,
          durationMs: 0,
          ok: false,
          errorType: err.errorType,
          detail: err.message,
        });
        throw err;
      }

      const stage: LibrescootNetworkStage =
        hop === 0 && currentUrl === directUrl && currentUrl.includes('github.com')
          ? 'redirect-resolve'
          : 'range-slice';

      const t0 = Date.now();
      let nativeRes: HttpResponse;
      try {
        nativeRes = await raceWithAbort(
          capacitorHttpGet({
            url: currentUrl,
            method: 'GET',
            responseType: 'arraybuffer',
            disableRedirects: true,
            shouldEncodeUrlParams: false,
            connectTimeout: 15_000,
            readTimeout: 45_000,
            headers: {
              Range: byteRange,
              'Accept-Encoding': 'identity',
              'User-Agent': 'AchourNavigation/1.0 (Android)',
            },
          }),
          signal
        );
      } catch (err) {
        if (signal.aborted || isAbortError(err)) throw createAbortError();
        const { errorType, message } = describeRawError(err);
        const wrapped = new LibrescootRequestError({
          stage,
          transport: 'capacitor-native-http',
          url: currentUrl,
          errorType,
          byteRange,
          detail: `Native Android HTTP connection error (${errorType}: ${message})`,
          cause: err,
        });
        recordNetworkEvent({
          timestamp: new Date().toISOString(),
          stage,
          transport: 'capacitor-native-http',
          url: sanitizeLibrescootUrlForLog(currentUrl),
          status: null,
          byteRange,
          durationMs: Date.now() - t0,
          ok: false,
          errorType,
          detail: message,
        });
        throw wrapped;
      }

      const durationMs = Date.now() - t0;
      const status = Number(nativeRes.status || 0);
      const headers = normalizeToHeaders(nativeRes.headers as Record<string, unknown> | undefined);
      const contentType = headers.get('content-type');

      if (status >= 300 && status < 400) {
        const loc = getHeaderCaseInsensitive(nativeRes.headers, 'location');
        if (!loc) {
          const err = new LibrescootRequestError({
            stage: 'redirect-resolve',
            transport: 'capacitor-native-http',
            url: currentUrl,
            status,
            errorType: 'MissingRedirectLocation',
            byteRange,
            detail: `HTTP ${status} redirect response missing Location header.`,
          });
          recordNetworkEvent({
            timestamp: new Date().toISOString(),
            stage: 'redirect-resolve',
            transport: 'capacitor-native-http',
            url: sanitizeLibrescootUrlForLog(currentUrl),
            status,
            contentType,
            byteRange,
            durationMs,
            ok: false,
            errorType: err.errorType,
            detail: err.message,
          });
          throw err;
        }
        const nextUrl = new URL(loc, currentUrl).toString();
        recordNetworkEvent({
          timestamp: new Date().toISOString(),
          stage: 'redirect-resolve',
          transport: 'capacitor-native-http',
          url: sanitizeLibrescootUrlForLog(currentUrl),
          status,
          contentType,
          byteRange,
          durationMs,
          ok: true,
          detail: `-> ${sanitizeLibrescootUrlForLog(nextUrl)}`,
        });
        currentUrl = nextUrl;
        continue;
      }

      if (status < 200 || status > 599) {
        const err = new LibrescootRequestError({
          stage,
          transport: 'capacitor-native-http',
          url: currentUrl,
          status,
          errorType: 'InvalidNativeStatus',
          byteRange,
          detail: `Native Android HTTP returned invalid status ${status}.`,
        });
        recordNetworkEvent({
          timestamp: new Date().toISOString(),
          stage,
          transport: 'capacitor-native-http',
          url: sanitizeLibrescootUrlForLog(currentUrl),
          status,
          contentType,
          byteRange,
          durationMs,
          ok: false,
          errorType: err.errorType,
          detail: err.message,
        });
        throw err;
      }

      const ok = status === 200 || status === 206;
      recordNetworkEvent({
        timestamp: new Date().toISOString(),
        stage,
        transport: 'capacitor-native-http',
        url: sanitizeLibrescootUrlForLog(currentUrl),
        status,
        contentType,
        byteRange,
        durationMs,
        ok,
        errorType: ok ? undefined : `HttpStatus${status}`,
        detail: ok ? headers.get('content-range') || undefined : `HTTP ${status}`,
      });

      const isNullBodyStatus = status === 204 || status === 205 || status === 304;
      const bodyBytes = isNullBodyStatus ? null : nativeDataToBodyBytes(nativeRes.data, status);
      return {
        res: new Response(bodyBytes, { status, headers }),
        finalUrl: currentUrl,
      };
    }

    throw new LibrescootRequestError({
      stage: 'redirect-resolve',
      transport: 'capacitor-native-http',
      url: currentUrl,
      errorType: 'TooManyRedirects',
      byteRange,
      detail: 'Exceeded 5 redirects resolving Librescoot release asset URL.',
    });
  };

  const canUseCached = Boolean(cachedResolved && isSafeDirectLibrescootUrl(cachedResolved));
  let attemptResult = await runSingleChain(canUseCached ? cachedResolved! : directUrl);

  // If a cached signed SAS CDN link expired or rotated (401/403/404/410), re-resolve from directUrl once
  if (
    canUseCached &&
    (attemptResult.res.status === 401 ||
      attemptResult.res.status === 403 ||
      attemptResult.res.status === 404 ||
      attemptResult.res.status === 410)
  ) {
    try {
      await attemptResult.res.body?.cancel();
    } catch {
      // ignore
    }
    attemptResult = await runSingleChain(directUrl);
  }

  return {
    res: attemptResult.res,
    resolvedDirectUrl: attemptResult.finalUrl,
  };
}

export async function fetchSliceWithProxyFallback(params: {
  proxyUrl: string;
  directUrl?: string | null;
  resolvedDirectUrl?: string | null;
  offset: number;
  rangeEnd: number;
  usingDirectFallback: boolean;
  signal: AbortSignal;
  fetchFn?: typeof fetch;
  isNativePlatform?: boolean;
  capacitorHttpGet?: CapacitorHttpGetFn;
}): Promise<{
  res: Response;
  usingDirectFallback: boolean;
  activeUrl: string;
  resolvedDirectUrl: string | null;
  transport: LibrescootTransport;
}> {
  const {
    proxyUrl,
    directUrl,
    resolvedDirectUrl: initialResolved = null,
    offset,
    rangeEnd,
    usingDirectFallback: initialDirect,
    signal,
    fetchFn = fetch,
    isNativePlatform = isNativeCapacitorRuntime(),
    capacitorHttpGet,
  } = params;

  if (signal.aborted) {
    throw createAbortError();
  }

  const byteRange = `bytes=${offset}-${rangeEnd}`;
  const canDirect = isSafeDirectLibrescootUrl(directUrl);
  let usingDirectFallback = initialDirect && canDirect;
  let resolvedDirectUrl = initialResolved && isSafeDirectLibrescootUrl(initialResolved) ? initialResolved : null;
  const reqHeaders = { Range: byteRange };

  // Inside Capacitor Android APK there is no Express `/api/librescoot/proxy` backend, and
  // WebView blocks cross-origin GitHub Release redirects due to missing CORS headers.
  // Route directly via Capacitor's native Android HTTP stack with allowlisted redirect verification.
  if (isNativePlatform && canDirect) {
    const maxAttempts = 3;
    let lastError: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal.aborted) throw createAbortError();
      try {
        const nativeSlice = await fetchBinarySliceViaNativeCapacitor({
          directUrl: directUrl!,
          resolvedDirectUrl,
          offset,
          rangeEnd,
          signal,
          capacitorHttpGet,
        });
        resolvedDirectUrl = nativeSlice.resolvedDirectUrl;
        if (
          isTransientRetryableStatus(nativeSlice.res.status) &&
          attempt < maxAttempts - 1
        ) {
          try {
            await nativeSlice.res.body?.cancel();
          } catch {
            // ignore
          }
          if (nativeSlice.res.status === 429 || nativeSlice.res.status >= 500) {
            resolvedDirectUrl = null;
          }
          await abortableSleep(attempt === 0 ? 700 : 1600, signal);
          continue;
        }
        return {
          res: nativeSlice.res,
          usingDirectFallback: true,
          activeUrl: resolvedDirectUrl || directUrl!,
          resolvedDirectUrl,
          transport: 'capacitor-native-http',
        };
      } catch (err) {
        if (signal.aborted || isAbortError(err)) throw createAbortError();
        lastError = err;
        if (attempt < maxAttempts - 1) {
          resolvedDirectUrl = null;
          await abortableSleep(attempt === 0 ? 700 : 1600, signal);
          continue;
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new LibrescootRequestError({
          stage: 'range-slice',
          transport: 'capacitor-native-http',
          url: directUrl!,
          errorType: 'NativeSliceFailed',
          byteRange,
          detail: String(lastError),
          cause: lastError,
        });
  }

  let activeUrl = usingDirectFallback ? directUrl! : proxyUrl;

  const performWebFetch = async (
    url: string,
    stage: LibrescootNetworkStage
  ): Promise<Response> => {
    const t0 = Date.now();
    try {
      const response = await fetchFn(url, { headers: reqHeaders, signal });
      const contentType = response.headers.get('content-type');
      const ok =
        (response.status === 200 && !String(contentType || '').toLowerCase().includes('text/html')) ||
        response.status === 206;
      recordNetworkEvent({
        timestamp: new Date().toISOString(),
        stage,
        transport: 'web-fetch',
        url: sanitizeLibrescootUrlForLog(url),
        status: response.status,
        contentType,
        byteRange,
        durationMs: Date.now() - t0,
        ok,
        errorType: ok ? undefined : `HttpStatus${response.status}`,
        detail: ok
          ? response.headers.get('content-range') || undefined
          : `HTTP ${response.status} (${contentType || 'unknown'})`,
      });
      return response;
    } catch (err) {
      if (signal.aborted || isAbortError(err)) throw err;
      const detailed = buildDetailedWebFetchError({ stage, url, byteRange, cause: err });
      recordNetworkEvent({
        timestamp: new Date().toISOString(),
        stage,
        transport: 'web-fetch',
        url: sanitizeLibrescootUrlForLog(url),
        status: null,
        byteRange,
        durationMs: Date.now() - t0,
        ok: false,
        errorType: detailed.errorType,
        detail: detailed.message,
      });
      throw detailed;
    }
  };

  let res: Response;
  try {
    res = await performWebFetch(activeUrl, usingDirectFallback ? 'range-slice' : 'proxy-probe');
  } catch (fetchErr) {
    if (signal.aborted || isAbortError(fetchErr)) {
      throw fetchErr;
    }
    if (!usingDirectFallback && canDirect) {
      usingDirectFallback = true;
      activeUrl = directUrl!;
      res = await performWebFetch(activeUrl, 'range-slice');
    } else {
      throw fetchErr;
    }
  }

  if (signal.aborted) {
    try {
      await res.body?.cancel();
    } catch {
      // ignore cancel errors
    }
    throw createAbortError();
  }

  if (
    !usingDirectFallback &&
    canDirect &&
    shouldFallbackToDirectLibrescootStatus(res.status, res.headers.get('content-type'))
  ) {
    try {
      await res.body?.cancel();
    } catch {
      // ignore cancel errors
    }
    if (signal.aborted) {
      throw createAbortError();
    }
    usingDirectFallback = true;
    activeUrl = directUrl!;
    res = await performWebFetch(activeUrl, 'range-slice');
  }

  return {
    res,
    usingDirectFallback,
    activeUrl,
    resolvedDirectUrl,
    transport: 'web-fetch',
  };
}

export async function fetchLibrescootJsonViaBridge<T>(
  url: string,
  opts: {
    stage?: LibrescootNetworkStage;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    fetchFn?: typeof fetch;
    isNativePlatform?: boolean;
    capacitorHttpGet?: CapacitorHttpGetFn;
  } = {}
): Promise<T> {
  const stage = opts.stage ?? 'catalog';
  const fetchFn = opts.fetchFn ?? fetch;
  const isNative = opts.isNativePlatform ?? isNativeCapacitorRuntime();
  const capacitorHttpGet = opts.capacitorHttpGet ?? ((o: HttpOptions) => CapacitorHttp.get(o));

  const tryWeb = async (): Promise<T> => {
    const t0 = Date.now();
    try {
      const res = await fetchFn(url, { headers: opts.headers, signal: opts.signal });
      const contentType = res.headers.get('content-type') || '';
      const ok = res.ok && contentType.toLowerCase().includes('application/json');
      recordNetworkEvent({
        timestamp: new Date().toISOString(),
        stage,
        transport: 'web-fetch',
        url: sanitizeLibrescootUrlForLog(url),
        status: res.status,
        contentType,
        durationMs: Date.now() - t0,
        ok,
        errorType: ok ? undefined : `HttpStatus${res.status}`,
      });
      if (!res.ok) {
        throw new LibrescootRequestError({
          stage,
          transport: 'web-fetch',
          url,
          status: res.status,
          errorType: `HttpStatus${res.status}`,
          detail: `Server returned HTTP ${res.status}`,
        });
      }
      if (!contentType.toLowerCase().includes('application/json')) {
        throw new LibrescootRequestError({
          stage,
          transport: 'web-fetch',
          url,
          status: res.status,
          errorType: 'UnexpectedContentType',
          detail: `Expected application/json, received "${contentType || 'unknown'}"`,
        });
      }
      return (await res.json()) as T;
    } catch (err) {
      if (err instanceof LibrescootRequestError) throw err;
      if (opts.signal?.aborted || isAbortError(err)) throw err;
      const detailed = buildDetailedWebFetchError({ stage, url, cause: err });
      recordNetworkEvent({
        timestamp: new Date().toISOString(),
        stage,
        transport: 'web-fetch',
        url: sanitizeLibrescootUrlForLog(url),
        status: null,
        durationMs: Date.now() - t0,
        ok: false,
        errorType: detailed.errorType,
        detail: detailed.message,
      });
      throw detailed;
    }
  };

  try {
    return await tryWeb();
  } catch (webErr) {
    if (!isNative || opts.signal?.aborted || isAbortError(webErr)) {
      throw webErr;
    }
    const t0 = Date.now();
    try {
      const nativeRes = await capacitorHttpGet({
        url,
        method: 'GET',
        responseType: 'text',
        shouldEncodeUrlParams: false,
        connectTimeout: 12_000,
        readTimeout: 20_000,
        headers: {
          ...(opts.headers || {}),
          'User-Agent': 'AchourNavigation/1.0 (Android)',
        },
      });
      const headers = normalizeToHeaders(nativeRes.headers as Record<string, unknown> | undefined);
      const contentType = headers.get('content-type');
      const ok = nativeRes.status >= 200 && nativeRes.status < 300;
      recordNetworkEvent({
        timestamp: new Date().toISOString(),
        stage,
        transport: 'capacitor-native-http',
        url: sanitizeLibrescootUrlForLog(url),
        status: nativeRes.status,
        contentType,
        durationMs: Date.now() - t0,
        ok,
        errorType: ok ? undefined : `HttpStatus${nativeRes.status}`,
      });
      if (!ok) {
        throw new LibrescootRequestError({
          stage,
          transport: 'capacitor-native-http',
          url,
          status: nativeRes.status,
          errorType: `HttpStatus${nativeRes.status}`,
          detail: `Native Android HTTP returned HTTP ${nativeRes.status}`,
        });
      }
      if (typeof nativeRes.data === 'string') {
        return JSON.parse(nativeRes.data) as T;
      }
      if (nativeRes.data && typeof nativeRes.data === 'object') {
        return nativeRes.data as T;
      }
      throw new LibrescootRequestError({
        stage,
        transport: 'capacitor-native-http',
        url,
        status: nativeRes.status,
        errorType: 'EmptyJsonPayload',
        detail: 'Native Android HTTP returned empty JSON payload.',
      });
    } catch (nativeErr) {
      if (nativeErr instanceof LibrescootRequestError) throw nativeErr;
      const { errorType, message } = describeRawError(nativeErr);
      throw new LibrescootRequestError({
        stage,
        transport: 'capacitor-native-http',
        url,
        errorType,
        detail: `Catalog fetch failed via web and native Android HTTP (${errorType}: ${message})`,
        cause: nativeErr,
      });
    }
  }
}

export async function validateRangeSliceResponse(params: {
  res: Response;
  assetName: string;
  offset: number;
  rangeEnd: number;
  totalExpected: number;
  signal: AbortSignal;
}): Promise<{ status: 200 | 206; buf: Uint8Array<ArrayBuffer> }> {
  const { res, assetName, offset, rangeEnd, totalExpected, signal } = params;

  if (res.status !== 206 && res.status !== 200) {
    throw new LibrescootRequestError({
      stage: 'range-slice',
      transport: isNativeCapacitorRuntime() ? 'capacitor-native-http' : 'web-fetch',
      url: res.url || assetName,
      status: res.status,
      errorType: `HttpStatus${res.status}`,
      byteRange: `bytes=${offset}-${rangeEnd}`,
      detail: `Unexpected HTTP ${res.status} downloading ${assetName} at byte offset ${offset}`,
    });
  }

  let expectedChunkBytes = rangeEnd - offset + 1;
  if (res.status === 206) {
    const cr = res.headers.get('content-range') || '';
    const crMatch = cr.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
    if (!crMatch) {
      throw new Error(`HTTP 206 missing or invalid Content-Range header ("${cr}") at offset ${offset}.`);
    }
    const start = Number(crMatch[1]);
    const end = Number(crMatch[2]);
    const reportedTotal = crMatch[3] === '*' ? null : Number(crMatch[3]);
    if (start !== offset) {
      throw new Error(
        `HTTP 206 offset mismatch: requested byte ${offset}, server returned start=${start} (${cr}).`
      );
    }
    if (end < start || end >= totalExpected) {
      throw new Error(`HTTP 206 invalid byte range "${cr}" for total=${totalExpected}.`);
    }
    if (reportedTotal !== null && reportedTotal !== totalExpected) {
      throw new Error(
        `Remote file size changed during download: expected ${totalExpected} bytes, server reported ${reportedTotal} bytes.`
      );
    }
    expectedChunkBytes = end - start + 1;
  }

  const rawBuf = await res.arrayBuffer();
  const buf = new Uint8Array(rawBuf);
  if (signal.aborted) {
    throw createAbortError();
  }
  if (buf.byteLength === 0) {
    throw new Error(`Server returned an empty byte slice at offset ${offset}.`);
  }
  if (res.status === 206) {
    if (buf.byteLength !== expectedChunkBytes) {
      throw new Error(
        `Truncated HTTP 206 chunk at offset ${offset}: expected ${expectedChunkBytes} bytes, received ${buf.byteLength} bytes.`
      );
    }
    if (offset + buf.byteLength > totalExpected) {
      throw new Error(
        `HTTP 206 chunk overflows expected size for ${assetName}: offset=${offset}, chunk=${buf.byteLength}, total=${totalExpected}.`
      );
    }
    return { status: 206, buf };
  }

  if (buf.byteLength !== totalExpected) {
    throw new Error(
      `Full HTTP 200 body size mismatch for ${assetName}: expected ${totalExpected} bytes, received ${buf.byteLength} bytes.`
    );
  }
  return { status: 200, buf };
}
