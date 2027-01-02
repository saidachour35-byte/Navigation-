const ALLOWED_DIRECT_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'downloads.librescoot.org',
]);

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

export async function fetchSliceWithProxyFallback(params: {
  proxyUrl: string;
  directUrl?: string | null;
  offset: number;
  rangeEnd: number;
  usingDirectFallback: boolean;
  signal: AbortSignal;
  fetchFn?: typeof fetch;
}): Promise<{ res: Response; usingDirectFallback: boolean; activeUrl: string }> {
  const {
    proxyUrl,
    directUrl,
    offset,
    rangeEnd,
    usingDirectFallback: initialDirect,
    signal,
    fetchFn = fetch,
  } = params;

  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const canDirect = isSafeDirectLibrescootUrl(directUrl);
  let usingDirectFallback = initialDirect && canDirect;
  let activeUrl = usingDirectFallback ? directUrl! : proxyUrl;
  const reqHeaders = { Range: `bytes=${offset}-${rangeEnd}` };

  let res: Response;
  try {
    res = await fetchFn(activeUrl, { headers: reqHeaders, signal });
  } catch (fetchErr) {
    if (signal.aborted || isAbortError(fetchErr)) {
      throw fetchErr;
    }
    if (!usingDirectFallback && canDirect) {
      usingDirectFallback = true;
      activeUrl = directUrl!;
      res = await fetchFn(activeUrl, { headers: reqHeaders, signal });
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
    throw new DOMException('Aborted', 'AbortError');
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
      throw new DOMException('Aborted', 'AbortError');
    }
    usingDirectFallback = true;
    activeUrl = directUrl!;
    res = await fetchFn(activeUrl, { headers: reqHeaders, signal });
  }

  return { res, usingDirectFallback, activeUrl };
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
    throw new Error(`HTTP ${res.status} downloading ${assetName} at byte offset ${offset}`);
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
    throw new DOMException('Aborted', 'AbortError');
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
