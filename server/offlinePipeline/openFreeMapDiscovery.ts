import { FetchSource, PMTiles } from 'pmtiles';
import { BBox, OpenFreeMapPlanetRelease } from './types';

export const OPENFREEMAP_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
export const OPENFREEMAP_FILES_INDEX_URL = 'https://btrfs.openfreemap.com/files.txt';
export const OPENFREEMAP_BUCKET_BASE = 'https://btrfs.openfreemap.com/';

const ALLOWED_OPENFREEMAP_HOSTS = new Set([
  'btrfs.openfreemap.com',
  'tiles.openfreemap.org',
]);

let cachedRelease: { data: OpenFreeMapPlanetRelease; fetchedAt: number } | null = null;
const CACHE_TTL_MS = 10 * 60 * 1000;

function assertAllowedHost(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' || !ALLOWED_OPENFREEMAP_HOSTS.has(parsed.hostname)) {
    throw new Error(`Disallowed OpenFreeMap host: ${parsed.hostname}`);
  }
  return parsed;
}

async function fetchTextSafe(rawUrl: string, timeoutMs = 15_000): Promise<string> {
  const url = assertAllowedHost(rawUrl);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url.toString(), { signal: ctrl.signal, redirect: 'manual' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url.toString()}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Discovers the latest completed official OpenFreeMap Planet PMTiles build directly from
 * `https://btrfs.openfreemap.com/files.txt` (NOT from TileJSON!), reads its `osm_date` and
 * `SHA256SUMS`, and verifies byte-range support + header/metadata via `pmtiles` FetchSource
 * without ever downloading the full ~88 GB planet archive.
 */
export async function discoverLatestOpenFreeMapPlanetPmtiles(
  forceRefresh = false
): Promise<OpenFreeMapPlanetRelease> {
  if (!forceRefresh && cachedRelease && Date.now() - cachedRelease.fetchedAt < CACHE_TTL_MS) {
    return cachedRelease.data;
  }

  const filesTxt = await fetchTextSafe(OPENFREEMAP_FILES_INDEX_URL, 20_000);
  const lines = filesTxt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Group files under `areas/planet/<version>/`
  const versionFiles = new Map<string, Set<string>>();
  for (const line of lines) {
    const m = line.match(/^areas\/planet\/([^/]+)\/(.+)$/);
    if (!m) continue;
    const [, ver, file] = m;
    let set = versionFiles.get(ver);
    if (!set) {
      set = new Set<string>();
      versionFiles.set(ver, set);
    }
    set.add(file);
  }

  // Filter to completed releases that contain BOTH `done` marker and `tiles.pmtiles`
  const completedVersions = Array.from(versionFiles.entries())
    .filter(([, files]) => files.has('done') && files.has('tiles.pmtiles'))
    .map(([ver]) => ver)
    .sort((a, b) => a.localeCompare(b));

  if (completedVersions.length === 0) {
    throw new Error('No completed OpenFreeMap planet PMTiles release found in files.txt');
  }

  const latestVersion = completedVersions[completedVersions.length - 1];
  const latestFiles = versionFiles.get(latestVersion)!;
  const basePrefix = `${OPENFREEMAP_BUCKET_BASE}areas/planet/${latestVersion}/`;
  const planetPmtilesUrl = `${basePrefix}tiles.pmtiles`;
  const planetMbtilesUrl = latestFiles.has('tiles.mbtiles') ? `${basePrefix}tiles.mbtiles` : null;

  const [osmDateRaw, shaRaw] = await Promise.all([
    latestFiles.has('osm_date') ? fetchTextSafe(`${basePrefix}osm_date`, 10_000).catch(() => '') : Promise.resolve(''),
    latestFiles.has('SHA256SUMS') ? fetchTextSafe(`${basePrefix}SHA256SUMS`, 10_000).catch(() => '') : Promise.resolve(''),
  ]);

  const osmDate = osmDateRaw.trim() || null;
  let sha256Expected: string | null = null;
  for (const line of shaRaw.split(/\r?\n/)) {
    const m = line.trim().match(/^([a-f0-9]{64})\s+tiles\.pmtiles$/i);
    if (m) {
      sha256Expected = m[1].toLowerCase();
      break;
    }
  }

  // Probe byte-range support (reads ONLY first 127 bytes!)
  const headCtrl = new AbortController();
  const headTimer = setTimeout(() => headCtrl.abort(), 12_000);
  let fileSizeBytes: number | null = null;
  let lastModified: string | null = null;
  let acceptsRanges = false;
  try {
    const rangeRes = await fetch(assertAllowedHost(planetPmtilesUrl).toString(), {
      method: 'HEAD',
      headers: { Range: 'bytes=0-126' },
      signal: headCtrl.signal,
      redirect: 'manual',
    });
    lastModified = rangeRes.headers.get('last-modified');
    acceptsRanges =
      rangeRes.status === 206 ||
      (rangeRes.headers.get('accept-ranges') || '').toLowerCase().includes('bytes');
    const cr = rangeRes.headers.get('content-range');
    if (cr) {
      const m = cr.match(/\/(\d+)$/);
      if (m) fileSizeBytes = Number(m[1]);
    }
    if (!fileSizeBytes) {
      const cl = rangeRes.headers.get('content-length');
      if (cl && rangeRes.status === 200) fileSizeBytes = Number(cl);
    }
  } finally {
    clearTimeout(headTimer);
  }

  // Read REAL PMTiles v3 header & metadata via HTTP range requests (zero full-file download)
  let pmtilesHeader: OpenFreeMapPlanetRelease['pmtilesHeader'];
  let vectorLayers: string[] | undefined;
  if (acceptsRanges) {
    try {
      const src = new FetchSource(planetPmtilesUrl);
      const pm = new PMTiles(src);
      const header = await pm.getHeader();
      const bounds: BBox = [header.minLon, header.minLat, header.maxLon, header.maxLat];
      pmtilesHeader = {
        specVersion: header.specVersion,
        tileType: header.tileType,
        tileCompression: header.tileCompression,
        internalCompression: header.internalCompression,
        minZoom: header.minZoom,
        maxZoom: header.maxZoom,
        numAddressedTiles: header.numAddressedTiles,
        numTileEntries: header.numTileEntries,
        bounds,
      };
      const meta = (await pm.getMetadata()) as { vector_layers?: Array<{ id?: string }> } | null;
      if (meta && Array.isArray(meta.vector_layers)) {
        vectorLayers = meta.vector_layers
          .map((l) => (typeof l?.id === 'string' ? l.id : ''))
          .filter(Boolean);
      }
    } catch (err) {
      console.warn(
        '[openFreeMapDiscovery] PMTiles header probe warning:',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  const release: OpenFreeMapPlanetRelease = {
    version: latestVersion,
    done: true,
    osmDate,
    tileJsonUrl: OPENFREEMAP_TILEJSON_URL,
    planetPmtilesUrl,
    planetMbtilesUrl,
    sha256Expected,
    fileSizeBytes,
    lastModified,
    acceptsRanges,
    pmtilesHeader,
    vectorLayers,
    discoveredAt: new Date().toISOString(),
  };

  cachedRelease = { data: release, fetchedAt: Date.now() };
  return release;
}
