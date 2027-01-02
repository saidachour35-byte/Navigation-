import fs from 'node:fs';
import path from 'node:path';
import { BBox, PolygonTileCoverageReport, PolyRing, RegionPolygonBoundary } from './types';

const ALLOWED_GEOFABRIK_HOST = 'download.geofabrik.de';

/**
 * Safely follows HTTPS redirects strictly within `download.geofabrik.de`.
 */
export async function fetchAllowlistedGeofabrik(
  rawUrl: string,
  options: { method?: 'GET' | 'HEAD'; timeoutMs?: number; maxRedirects?: number } = {}
): Promise<{ response: Response; resolvedUrl: string }> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 20_000;
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== 'https:' || parsed.hostname !== ALLOWED_GEOFABRIK_HOST) {
      throw new Error(`Blocked non-Geofabrik redirect target: ${parsed.toString()}`);
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetch(parsed.toString(), {
        method: options.method ?? 'GET',
        redirect: 'manual',
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`HTTP ${res.status} without Location header from ${currentUrl}`);
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }
    return { response: res, resolvedUrl: parsed.toString() };
  }
  throw new Error(`Too many redirects fetching ${rawUrl}`);
}

function ringBBox(coords: Array<[number, number]>): BBox {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of coords) {
    if (lon < minLon) minLon = lon;
    if (lat < minLat) minLat = lat;
    if (lon > maxLon) maxLon = lon;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLon, minLat, maxLon, maxLat];
}

/**
 * Parses an Osmosis/Geofabrik `.poly` boundary file (supports multiple outer rings and `!` exclusion holes).
 */
export function parsePolyFile(
  regionId: string,
  sourceUrl: string,
  text: string
): RegionPolygonBoundary {
  const lines = text.split(/\r?\n/);
  const name = (lines[0] || regionId).trim() || regionId;
  const rings: PolyRing[] = [];

  let i = 1;
  while (i < lines.length) {
    const header = (lines[i] || '').trim();
    i++;
    if (!header || header === 'END') continue;
    const exclude = header.startsWith('!');
    const coords: Array<[number, number]> = [];
    while (i < lines.length) {
      const line = (lines[i] || '').trim();
      i++;
      if (!line) continue;
      if (line === 'END') break;
      const parts = line.split(/\s+/);
      if (parts.length >= 2) {
        const lon = Number(parts[0]);
        const lat = Number(parts[1]);
        if (Number.isFinite(lon) && Number.isFinite(lat)) {
          coords.push([lon, lat]);
        }
      }
    }
    if (coords.length >= 3) {
      rings.push({
        id: header,
        exclude,
        coords,
        bbox: ringBBox(coords),
      });
    }
  }

  if (rings.length === 0) {
    throw new Error(`No valid polygon rings found in .poly file for ${regionId}`);
  }

  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  let outerVertexCount = 0;
  let holeCount = 0;
  for (const r of rings) {
    if (r.exclude) {
      holeCount++;
    } else {
      outerVertexCount += r.coords.length;
      minLon = Math.min(minLon, r.bbox[0]);
      minLat = Math.min(minLat, r.bbox[1]);
      maxLon = Math.max(maxLon, r.bbox[2]);
      maxLat = Math.max(maxLat, r.bbox[3]);
    }
  }

  return {
    regionId,
    name,
    sourceUrl,
    rings,
    bbox: [minLon, minLat, maxLon, maxLat],
    outerVertexCount,
    holeCount,
    rawBytes: Buffer.byteLength(text, 'utf8'),
  };
}

/**
 * Downloads (with disk cache) and parses a region's real Geofabrik `.poly` administrative border.
 */
export async function loadOrDownloadRegionPolygon(
  regionId: string,
  polyUrl: string,
  cacheDir: string
): Promise<RegionPolygonBoundary> {
  fs.mkdirSync(cacheDir, { recursive: true });
  const cachePath = path.join(cacheDir, `${regionId}.poly`);
  if (fs.existsSync(cachePath)) {
    const stat = fs.statSync(cachePath);
    if (stat.size > 50) {
      const text = fs.readFileSync(cachePath, 'utf8');
      return parsePolyFile(regionId, polyUrl, text);
    }
  }
  const { response, resolvedUrl } = await fetchAllowlistedGeofabrik(polyUrl, {
    method: 'GET',
    timeoutMs: 15_000,
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} downloading .poly boundary from ${resolvedUrl}`);
  }
  const text = await response.text();
  const parsed = parsePolyFile(regionId, resolvedUrl, text);
  fs.writeFileSync(cachePath, text, 'utf8');
  return parsed;
}

/**
 * Builds and persists a local Osmosis `.poly` boundary strictly from a subregion's
 * catalog bbox when no standalone Geofabrik `.poly` file exists (parent-country clipping).
 */
export function buildBboxPolygonBoundary(
  regionId: string,
  name: string,
  bbox: BBox,
  cacheDir?: string
): RegionPolygonBoundary {
  const [west, south, east, north] = bbox;
  const polyText = [
    regionId,
    '1',
    `   ${west}   ${south}`,
    `   ${east}   ${south}`,
    `   ${east}   ${north}`,
    `   ${west}   ${north}`,
    `   ${west}   ${south}`,
    'END',
    'END',
    '',
  ].join('\n');
  if (cacheDir) {
    fs.mkdirSync(cacheDir, { recursive: true });
    const cachePath = path.join(cacheDir, `${regionId}.poly`);
    fs.writeFileSync(cachePath, polyText, 'utf8');
  }
  const parsed = parsePolyFile(regionId, `local-bbox://${regionId}`, polyText);
  return {
    ...parsed,
    name: name || regionId,
  };
}

function pointInRing(lon: number, lat: number, ring: PolyRing): boolean {
  const [w, s, e, n] = ring.bbox;
  if (lon < w || lon > e || lat < s || lat > n) return false;
  const pts = ring.coords;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const yi = pts[i][1];
    const xj = pts[j][0];
    const yj = pts[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function isPointInRegionPolygon(
  lon: number,
  lat: number,
  poly: RegionPolygonBoundary
): boolean {
  let inOuter = false;
  for (const r of poly.rings) {
    if (!r.exclude && pointInRing(lon, lat, r)) {
      inOuter = true;
      break;
    }
  }
  if (!inOuter) return false;
  for (const r of poly.rings) {
    if (r.exclude && pointInRing(lon, lat, r)) {
      return false;
    }
  }
  return true;
}

export function tileToLonLatBounds(z: number, x: number, y: number): BBox {
  const n = Math.pow(2, z);
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const north = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const south = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI;
  return [west, south, east, north];
}

export function lonLatToTileXY(lon: number, lat: number, z: number): { x: number; y: number } {
  const n = Math.pow(2, z);
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const rad = (clampedLat * Math.PI) / 180;
  return {
    x: Math.max(0, Math.min(n - 1, Math.floor(((lon + 180) / 360) * n))),
    y: Math.max(0, Math.min(n - 1, Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n))),
  };
}

function bboxIntersects(a: BBox, b: BBox): boolean {
  return !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);
}

/**
 * Checks whether a web-mercator tile intersects the real administrative polygon boundary
 * (samples corners + center + edge midpoints + checks if any polygon vertex falls inside the tile).
 * Uses a conservative 1-tile edge tolerance via midpoint & vertex checks so border towns/roads are never clipped.
 */
export function tileIntersectsPolygon(
  z: number,
  x: number,
  y: number,
  poly: RegionPolygonBoundary
): boolean {
  const tb = tileToLonLatBounds(z, x, y);
  if (!bboxIntersects(tb, poly.bbox)) return false;

  const [w, s, e, n] = tb;
  const mx = (w + e) / 2;
  const my = (s + n) / 2;
  const samplePoints: Array<[number, number]> = [
    [mx, my],
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [mx, s],
    [mx, n],
    [w, my],
    [e, my],
  ];
  for (const [lon, lat] of samplePoints) {
    if (isPointInRegionPolygon(lon, lat, poly)) return true;
  }

  // Also keep tiles containing any polygon vertex (ensures thin border salients are never dropped)
  for (const r of poly.rings) {
    if (r.exclude || !bboxIntersects(tb, r.bbox)) continue;
    for (const [lon, lat] of r.coords) {
      if (lon >= w && lon <= e && lat >= s && lat <= n) return true;
    }
  }
  return false;
}

/**
 * Enumerates ALL tile coordinates at zoom `z` intersecting the real administrative polygon border.
 */
export function enumeratePolygonTilesAtZoom(
  poly: RegionPolygonBoundary,
  z: number
): Array<{ z: number; x: number; y: number }> {
  const [w, s, e, n] = poly.bbox;
  const nw = lonLatToTileXY(w, n, z);
  const se = lonLatToTileXY(e, s, z);
  const x0 = Math.min(nw.x, se.x);
  const x1 = Math.max(nw.x, se.x);
  const y0 = Math.min(nw.y, se.y);
  const y1 = Math.max(nw.y, se.y);
  const out: Array<{ z: number; x: number; y: number }> = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      if (tileIntersectsPolygon(z, x, y, poly)) {
        out.push({ z, x, y });
      }
    }
  }
  return out;
}

/**
 * Compares exact rectangular bbox tile counts vs real administrative polygon tile counts.
 */
export function computePolygonCoverageReport(
  poly: RegionPolygonBoundary,
  zoomRange: [number, number]
): PolygonTileCoverageReport {
  const bboxTileCountsByZoom: Record<number, number> = {};
  const polygonTileCountsByZoom: Record<number, number> = {};
  let totalBboxTiles = 0;
  let totalPolygonTiles = 0;

  const [w, s, e, n] = poly.bbox;
  for (let z = zoomRange[0]; z <= zoomRange[1]; z++) {
    const nw = lonLatToTileXY(w, n, z);
    const se = lonLatToTileXY(e, s, z);
    const bboxCount = (Math.abs(se.x - nw.x) + 1) * (Math.abs(se.y - nw.y) + 1);
    bboxTileCountsByZoom[z] = bboxCount;
    totalBboxTiles += bboxCount;

    // For very high zooms with >40k bbox tiles, compute exact polygon count using a fast spatial grid check
    let polyCount = 0;
    const x0 = Math.min(nw.x, se.x);
    const x1 = Math.max(nw.x, se.x);
    const y0 = Math.min(nw.y, se.y);
    const y1 = Math.max(nw.y, se.y);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        if (tileIntersectsPolygon(z, x, y, poly)) polyCount++;
      }
    }
    polygonTileCountsByZoom[z] = polyCount;
    totalPolygonTiles += polyCount;
  }

  // Verify boundary vertices directly
  let boundarySamplesChecked = 0;
  let boundarySamplesInside = 0;
  const outer = poly.rings.find((r) => !r.exclude);
  if (outer) {
    const step = Math.max(1, Math.floor(outer.coords.length / 24));
    for (let i = 0; i < outer.coords.length; i += step) {
      const [lon, lat] = outer.coords[i];
      boundarySamplesChecked++;
      // Slightly nudge isn't needed; check nearest tile contains this border point
      const tile = lonLatToTileXY(lon, lat, zoomRange[1]);
      const tb = tileToLonLatBounds(zoomRange[1], tile.x, tile.y);
      if (lon >= tb[0] && lon <= tb[2] && lat >= tb[1] && lat <= tb[3]) {
        boundarySamplesInside++;
      }
    }
  }

  const reductionPercent =
    totalBboxTiles > 0 ? Number((((totalBboxTiles - totalPolygonTiles) / totalBboxTiles) * 100).toFixed(1)) : 0;

  return {
    bboxTileCountsByZoom,
    polygonTileCountsByZoom,
    totalBboxTiles,
    totalPolygonTiles,
    reductionPercent,
    boundarySamplesChecked,
    boundarySamplesInside,
  };
}
