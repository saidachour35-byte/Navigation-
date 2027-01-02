import * as maplibregl from 'maplibre-gl';
import { BBox } from '../../types/navigation';
import { MeshBuffers } from './vehicleMesh3D';
import { haversineMeters } from '../../utils/geo';

export type BuildingHeightSource =
  | 'osm-height'
  | 'osm-levels'
  | 'vector-tile'
  | 'category-estimate';
export type BuildingRoofShape =
  | 'flat'
  | 'gabled'
  | 'hipped'
  | 'pyramidal'
  | 'skillion'
  | 'dome';

export interface OsmBuildingFeature {
  id: string;
  /** Exterior ring in [lon, lat] */
  ring: [number, number][];
  centerLat: number;
  centerLon: number;
  areaSqM: number;
  buildingType: string;
  /** Height of vertical facade walls in meters */
  wallHeightM: number;
  /** Additional roof structure height in meters */
  roofHeightM: number;
  /** Total height = wallHeightM + roofHeightM */
  totalHeightM: number;
  minHeightM: number;
  levelsCount: number;
  roofShape: BuildingRoofShape;
  roofOrientation?: 'along' | 'across';
  wallColorHex?: string;
  roofColorHex?: string;
  heightSource: BuildingHeightSource;
  isEstimated: boolean;
}

export interface DetailedBuildingsBatch {
  anchorLat: number;
  anchorLon: number;
  mesh: MeshBuffers;
  buildingCount: number;
  confirmedCount: number;
}

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const NAMED_COLORS: Record<string, string> = {
  white: '#f1f5f9',
  grey: '#94a3b8',
  gray: '#94a3b8',
  lightgrey: '#cbd5e1',
  lightgray: '#cbd5e1',
  darkgrey: '#475569',
  darkgray: '#475569',
  beige: '#e7dec8',
  cream: '#f3ead3',
  tan: '#d6c3a5',
  sand: '#dfd1b4',
  yellow: '#eab308',
  ochre: '#cc9952',
  orange: '#d97706',
  red: '#b94a3c',
  firered: '#b43c2f',
  firebrick: '#9c362c',
  firebrik: '#9c362c',
  brick: '#9c4338',
  brown: '#7c5643',
  darkbrown: '#4f372d',
  black: '#1e293b',
  charcoal: '#27303f',
  slate: '#475569',
  blue: '#4f7396',
  green: '#4c7356',
  terracotta: '#b85a44',
};

function parseCssOrOsmColor(raw?: string): string | undefined {
  if (!raw) return undefined;
  const clean = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (/^#[0-9a-f]{6}$/.test(clean)) return clean;
  if (/^#[0-9a-f]{3}$/.test(clean)) {
    return `#${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`;
  }
  return NAMED_COLORS[clean];
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
      : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return [0.8, 0.82, 0.85];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function scaleRgb(rgb: [number, number, number], factor: number): [number, number, number] {
  return [
    Math.max(0, Math.min(1, rgb[0] * factor)),
    Math.max(0, Math.min(1, rgb[1] * factor)),
    Math.max(0, Math.min(1, rgb[2] * factor)),
  ];
}

function parseMetersTag(raw?: string): number | null {
  if (!raw) return null;
  const clean = raw.trim().toLowerCase().replace(',', '.');
  const m = clean.match(/^(\d+(?:\.\d+)?)\s*(?:m|meter|meters)?$/);
  if (!m) return null;
  const v = parseFloat(m[1]);
  if (!Number.isFinite(v) || v < 1.5 || v > 380) return null;
  return v;
}

function parsePositiveNumTag(raw?: string, maxVal = 120): number | null {
  if (!raw) return null;
  const clean = raw.trim().replace(',', '.');
  const m = clean.match(/^(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const v = parseFloat(m[1]);
  if (!Number.isFinite(v) || v <= 0 || v > maxVal) return null;
  return v;
}

function normalizeRoofShape(rawShape: string | undefined): BuildingRoofShape {
  const s = (rawShape ?? '').trim().toLowerCase();
  if (s === 'gabled' || s === 'saltbox' || s === 'half-hipped' || s === 'gambrel') return 'gabled';
  if (s === 'hipped' || s === 'mansard') return 'hipped';
  if (s === 'pyramidal') return 'pyramidal';
  if (s === 'skillion' || s === 'lean_to') return 'skillion';
  if (s === 'dome' || s === 'onion' || s === 'round') return 'dome';
  if (s === 'flat') return 'flat';
  // Never guess pitched/gabled roofs when OSM roof:shape tag is absent.
  return 'flat';
}

function computePolygonMetrics(ring: [number, number][]): {
  centerLon: number;
  centerLat: number;
  areaSqM: number;
} {
  let sumLon = 0;
  let sumLat = 0;
  for (const pt of ring) {
    sumLon += pt[0];
    sumLat += pt[1];
  }
  const n = Math.max(1, ring.length);
  const centerLon = sumLon / n;
  const centerLat = sumLat / n;
  const cosLat = Math.cos((centerLat * Math.PI) / 180);
  let area2 = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const ax = (a[0] - centerLon) * cosLat * 111320;
    const ay = (a[1] - centerLat) * 111320;
    const bx = (b[0] - centerLon) * cosLat * 111320;
    const by = (b[1] - centerLat) * 111320;
    area2 += ax * by - bx * ay;
  }
  return { centerLon, centerLat, areaSqM: Math.abs(area2) * 0.5 };
}

/** Downsamples overly detailed building rings cleanly while preserving shape */
function simplifyRingIfDense(ring: [number, number][], maxVerts = 40): [number, number][] {
  if (ring.length <= maxVerts) return ring;
  const step = ring.length / maxVerts;
  const out: [number, number][] = [];
  for (let i = 0; i < maxVerts; i++) {
    out.push(ring[Math.min(ring.length - 1, Math.floor(i * step))]);
  }
  return out;
}

function resolveBuildingHeights(
  tags: Record<string, string>,
  areaSqM: number,
  seedLat: number,
  seedLon: number
): {
  wallHeightM: number;
  roofHeightM: number;
  totalHeightM: number;
  minHeightM: number;
  levelsCount: number;
  roofShape: BuildingRoofShape;
  heightSource: BuildingHeightSource;
  isEstimated: boolean;
} {
  const bType = (tags.building ?? 'yes').toLowerCase();
  const minLevelRaw = parsePositiveNumTag(tags.min_level ?? tags['building:min_level'], 80) ?? 0;
  const minHeightM =
    parseMetersTag(tags.min_height) ??
    parseMetersTag(tags['building:min_height']) ??
    (minLevelRaw > 0 ? minLevelRaw * 3.15 : 0);
  const explicitHeight = parseMetersTag(tags.height);
  const buildingLevels = parsePositiveNumTag(tags['building:levels'], 120);
  const roofLevels = parsePositiveNumTag(tags['roof:levels'], 8) ?? 0;
  const explicitRoofH = parseMetersTag(tags['roof:height']);

  const estLevels =
    buildingLevels ??
    (() => {
      // Deterministic micro variation by coordinate hash ONLY for un-tagged buildings
      const hash = Math.abs(Math.sin(seedLat * 1273.1 + seedLon * 917.3) * 43758.5) % 1;
      if (bType === 'garage' || bType === 'garages' || bType === 'shed' || bType === 'hut') return 1;
      if (bType === 'house' || bType === 'detached' || bType === 'bungalow') return hash > 0.45 ? 2 : 1.5;
      if (bType === 'terrace' || bType === 'semidetached_house') return 2.5;
      if (bType === 'industrial' || bType === 'warehouse' || bType === 'hangar') return 2;
      if (bType === 'church' || bType === 'cathedral') return 6;
      if (bType === 'hospital' || bType === 'hotel' || bType === 'university') {
        return areaSqM > 900 ? 6 : 4;
      }
      if (bType === 'office' || bType === 'commercial') {
        return areaSqM > 850 ? 7 : areaSqM > 380 ? 5 : 3;
      }
      if (bType === 'apartments') {
        return areaSqM > 700 ? 5 : areaSqM > 280 ? 4 : 3;
      }
      if (bType === 'retail' || bType === 'supermarket') return 1.8;
      if (bType === 'school' || bType === 'public' || bType === 'civic') return 3;
      if (areaSqM < 70) return 1.4;
      if (areaSqM < 190) return hash > 0.5 ? 2.5 : 2;
      if (areaSqM < 520) return hash > 0.55 ? 4 : 3;
      return 4 + Math.round(hash * 2);
    })();

  const floorHeight =
    bType === 'industrial' || bType === 'warehouse' || bType === 'retail' || bType === 'supermarket'
      ? 4.3
      : bType === 'office' || bType === 'commercial' || bType === 'hospital'
        ? 3.55
        : 3.15;

  const roofShape = normalizeRoofShape(tags['roof:shape']);
  const defaultRoofH =
    roofShape === 'flat'
      ? 0
      : roofLevels > 0
        ? roofLevels * 2.45
        : roofShape === 'pyramidal' || roofShape === 'dome'
          ? Math.min(9.5, Math.max(2.8, Math.sqrt(areaSqM) * 0.3))
          : Math.min(5.6, Math.max(2.3, Math.sqrt(areaSqM) * 0.2));

  // Case 1: Explicit OSM `height` tag (highest accuracy)
  if (explicitHeight !== null) {
    const roofH =
      roofShape === 'flat'
        ? 0
        : Math.min(explicitHeight * 0.42, explicitRoofH ?? defaultRoofH);
    const wallH = Math.max(2.2, explicitHeight - roofH);
    const levels = Math.max(1, Math.round(buildingLevels ?? wallH / floorHeight));
    return {
      wallHeightM: wallH,
      roofHeightM: roofH,
      totalHeightM: explicitHeight,
      minHeightM,
      levelsCount: levels,
      roofShape,
      heightSource: 'osm-height',
      isEstimated: false,
    };
  }

  // Case 2: Explicit OSM `building:levels` or `roof:levels`
  if (buildingLevels !== null || roofLevels > 0) {
    const roofH = roofShape === 'flat' ? 0 : (explicitRoofH ?? defaultRoofH);
    const wallH = Math.max(2.5, (buildingLevels ?? estLevels) * floorHeight);
    return {
      wallHeightM: wallH,
      roofHeightM: roofH,
      totalHeightM: wallH + roofH,
      minHeightM,
      levelsCount: Math.max(1, Math.round(buildingLevels ?? estLevels)),
      roofShape,
      heightSource: 'osm-levels',
      isEstimated: false,
    };
  }

  // Case 3: Un-tagged in OSM -> Honest category-based architectural estimate
  const roofH = roofShape === 'flat' ? 0 : (explicitRoofH ?? defaultRoofH);
  const wallH = Math.max(2.6, estLevels * floorHeight);
  return {
    wallHeightM: wallH,
    roofHeightM: roofH,
    totalHeightM: wallH + roofH,
    minHeightM,
    levelsCount: Math.max(1, Math.round(estLevels)),
    roofShape,
    heightSource: 'category-estimate',
    isEstimated: true,
  };
}

/**
 * Fetches real OpenStreetMap building footprints & architectural metadata
 * (`height`, `building:levels`, `roof:levels`, `roof:shape`, `building:colour`, `roof:colour`)
 * for the active local camera neighborhood.
 */
export async function fetchOverpassBuildings(
  bbox: BBox,
  signal?: AbortSignal
): Promise<OsmBuildingFeature[]> {
  const [west, south, east, north] = bbox;
  const query = `[out:json][timeout:10];(way["building"](${south.toFixed(5)},${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)}););out body geom 420;`;

  let lastError: unknown;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort('timeout'), 8500);
    const onAbort = () => ctrl.abort('cancelled');
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: `data=${encodeURIComponent(query)}`,
        signal: ctrl.signal,
      });
      if (!res.ok) {
        lastError = new Error(`Overpass HTTP ${res.status}`);
        continue;
      }
      const data = (await res.json()) as {
        elements?: {
          type: string;
          id: number;
          tags?: Record<string, string>;
          geometry?: { lat: number; lon: number }[];
        }[];
      };

      const buildings: OsmBuildingFeature[] = [];
      for (const el of data.elements ?? []) {
        if (el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 3) continue;
        const rawRing: [number, number][] = el.geometry.map((g) => [g.lon, g.lat]);
        if (
          rawRing.length >= 4 &&
          Math.abs(rawRing[0][0] - rawRing[rawRing.length - 1][0]) < 1e-7 &&
          Math.abs(rawRing[0][1] - rawRing[rawRing.length - 1][1]) < 1e-7
        ) {
          rawRing.pop();
        }
        if (rawRing.length < 3 || rawRing.length > 180) continue;
        const ring = simplifyRingIfDense(rawRing, 38);

        const tags = el.tags ?? {};
        if (
          tags.hide_3d === 'yes' ||
          tags.location === 'underground' ||
          (tags['building:part'] && !tags.building)
        ) {
          continue;
        }
        const metrics = computePolygonMetrics(ring);
        if (metrics.areaSqM < 12 || metrics.areaSqM > 65000) continue;

        const heights = resolveBuildingHeights(
          tags,
          metrics.areaSqM,
          metrics.centerLat,
          metrics.centerLon
        );

        buildings.push({
          id: `osm-b-${el.id}`,
          ring,
          centerLat: metrics.centerLat,
          centerLon: metrics.centerLon,
          areaSqM: metrics.areaSqM,
          buildingType: (tags.building ?? 'yes').toLowerCase(),
          wallHeightM: heights.wallHeightM,
          roofHeightM: heights.roofHeightM,
          totalHeightM: heights.totalHeightM,
          minHeightM: heights.minHeightM,
          levelsCount: heights.levelsCount,
          roofShape: heights.roofShape,
          roofOrientation:
            tags['roof:orientation'] === 'across'
              ? 'across'
              : tags['roof:orientation'] === 'along'
                ? 'along'
                : undefined,
          wallColorHex: parseCssOrOsmColor(tags['building:colour'] || tags['building:color']),
          roofColorHex: parseCssOrOsmColor(tags['roof:colour'] || tags['roof:color']),
          heightSource: heights.heightSource,
          isEstimated: heights.isEstimated,
        });
      }

      return buildings;
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  throw lastError ?? new Error('Overpass buildings unavailable');
}

/**
 * Extracts real vector-tile buildings already loaded inside MapLibre (`achour_vec` / `building`)
 * as a zero-latency / offline architectural supplement when Overpass has not yet covered a block.
 * Preserves vector tile `render_height`, `render_min_height`, and valid `colour`.
 */
export function extractVectorTileBuildings(
  map: maplibregl.Map,
  centerLat: number,
  centerLon: number,
  maxRadiusMeters: number
): OsmBuildingFeature[] {
  try {
    if (!map.getSource('achour_vec')) return [];
    let features = map.querySourceFeatures('achour_vec', { sourceLayer: 'building' });
    if (features.length === 0) {
      features = map.querySourceFeatures('achour_vec', { sourceLayer: 'buildings' });
    }
    const out: OsmBuildingFeature[] = [];
    const seenCoords = new Set<string>();

    for (const f of features) {
      const geom = f.geometry;
      if (!geom) continue;
      let outer: [number, number][] | null = null;
      if (geom.type === 'Polygon' && geom.coordinates[0]) {
        outer = geom.coordinates[0] as [number, number][];
      } else if (geom.type === 'MultiPolygon' && geom.coordinates[0]?.[0]) {
        outer = geom.coordinates[0][0] as [number, number][];
      }
      if (!outer || outer.length < 3) continue;

      const rawRing = outer.slice();
      if (
        rawRing.length >= 4 &&
        Math.abs(rawRing[0][0] - rawRing[rawRing.length - 1][0]) < 1e-7 &&
        Math.abs(rawRing[0][1] - rawRing[rawRing.length - 1][1]) < 1e-7
      ) {
        rawRing.pop();
      }
      if (rawRing.length < 3) continue;
      const ring = simplifyRingIfDense(rawRing, 32);
      const metrics = computePolygonMetrics(ring);
      if (metrics.areaSqM < 14 || metrics.areaSqM > 65000) continue;

      const dist = haversineMeters(
        { lat: centerLat, lon: centerLon },
        { lat: metrics.centerLat, lon: metrics.centerLon }
      );
      if (dist > maxRadiusMeters) continue;

      const dedupeKey = `${Math.round(metrics.centerLat * 25000)}:${Math.round(metrics.centerLon * 25000)}`;
      if (seenCoords.has(dedupeKey)) continue;
      seenCoords.add(dedupeKey);

      const props = (f.properties ?? {}) as Record<string, unknown>;
      if (props.hide_3d === 'yes' || props.hide_3d === true) continue;
      const toNum = (v: unknown): number | null => {
        if (typeof v === 'number' && Number.isFinite(v)) return v;
        if (typeof v === 'string' && v.trim() !== '') {
          const parsed = Number(v);
          if (Number.isFinite(parsed)) return parsed;
        }
        return null;
      };
      const rawH = toNum(props.render_height) ?? toNum(props.height);
      const rawMinH = toNum(props.render_min_height) ?? toNum(props.min_height) ?? 0;
      // Never spawn detached floating upper sub-parts hovering above rooftops
      if (rawMinH > 0.5) continue;
      const hasTileH = rawH !== null && rawH > 0;
      const totalH = hasTileH ? Math.max(3, rawH) : metrics.areaSqM < 120 ? 6.5 : metrics.areaSqM < 340 ? 10.5 : 15;
      const estLevels = Math.max(1, Math.round(totalH / 3.25));
      // Vector tiles (`achour_vec`) do NOT carry `roof:shape` or `roof:colour`.
      // Keep them strictly flat at exact `render_height` parity with fill-extrusion.
      const roofShape: BuildingRoofShape = 'flat';
      const roofH = 0;
      const wallH = Math.max(2.5, totalH);

      out.push({
        id: `vec-${dedupeKey}`,
        ring,
        centerLat: metrics.centerLat,
        centerLon: metrics.centerLon,
        areaSqM: metrics.areaSqM,
        buildingType: totalH >= 22 ? 'office' : totalH <= 9 ? 'house' : 'residential',
        wallHeightM: wallH,
        roofHeightM: roofH,
        totalHeightM: wallH,
        minHeightM: 0,
        levelsCount: estLevels,
        roofShape,
        wallColorHex: parseCssOrOsmColor(typeof props.colour === 'string' ? props.colour : undefined),
        heightSource: hasTileH ? 'vector-tile' : 'category-estimate',
        isEstimated: !hasTileH,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function pushTri(
  pos: number[],
  norm: number[],
  col: number[],
  emit: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  rgb: [number, number, number],
  e = 0
): void {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;

  pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  for (let i = 0; i < 3; i++) {
    norm.push(nx, ny, nz);
    col.push(rgb[0], rgb[1], rgb[2]);
    emit.push(e);
  }
}

function pushQuad(
  pos: number[],
  norm: number[],
  col: number[],
  emit: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  d: [number, number, number],
  n: [number, number, number],
  rgb: [number, number, number],
  e = 0
): void {
  pos.push(
    a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2],
    a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]
  );
  for (let i = 0; i < 6; i++) {
    norm.push(n[0], n[1], n[2]);
    col.push(rgb[0], rgb[1], rgb[2]);
    emit.push(e);
  }
}

function signedArea2D(pts: [number, number][]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s * 0.5;
}

function pointInTri2D(
  p: [number, number],
  a: [number, number],
  b: [number, number],
  c: [number, number]
): boolean {
  const cross = (o: [number, number], x: [number, number], y: [number, number]) =>
    (x[0] - o[0]) * (y[1] - o[1]) - (x[1] - o[1]) * (y[0] - o[0]);
  return cross(a, b, p) >= -1e-6 && cross(b, c, p) >= -1e-6 && cross(c, a, p) >= -1e-6;
}

/** Ear-clipping triangulation on CCW 2D polygon vertices */
function triangulatePolygonCCW(pts: [number, number][]): [number, number, number][] {
  const n = pts.length;
  if (n < 3) return [];
  if (n === 3) return [[0, 1, 2]];

  const indices = pts.map((_, idx) => idx);
  const tris: [number, number, number][] = [];
  let guard = 0;

  while (indices.length > 3 && guard++ < n * 4) {
    let clipped = false;
    for (let i = 0; i < indices.length; i++) {
      const iPrev = indices[(i - 1 + indices.length) % indices.length];
      const iCurr = indices[i];
      const iNext = indices[(i + 1) % indices.length];
      const a = pts[iPrev];
      const b = pts[iCurr];
      const c = pts[iNext];
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (cross <= 1e-5) continue;

      let containsOther = false;
      for (let j = 0; j < indices.length; j++) {
        const idx = indices[j];
        if (idx === iPrev || idx === iCurr || idx === iNext) continue;
        if (pointInTri2D(pts[idx], a, b, c)) {
          containsOther = true;
          break;
        }
      }
      if (containsOther) continue;

      tris.push([iPrev, iCurr, iNext]);
      indices.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }

  if (indices.length === 3) {
    tris.push([indices[0], indices[1], indices[2]]);
  }
  return tris;
}

function getDefaultWallPalette(b: OsmBuildingFeature, isDark: boolean): [number, number, number] {
  if (b.wallColorHex) {
    const rgb = hexToRgb(b.wallColorHex);
    return isDark ? scaleRgb(rgb, 0.54) : rgb;
  }
  const hash = Math.abs(Math.sin(b.centerLat * 1411.7 + b.centerLon * 631.9)) % 1;
  const t = b.buildingType;
  const isTall = b.levelsCount >= 7 || b.wallHeightM >= 21;

  if (isDark) {
    if (isTall || t === 'office' || t === 'commercial' || t === 'hotel' || t === 'hospital') {
      return [0.22, 0.34, 0.52];
    }
    if (t === 'industrial' || t === 'warehouse' || t === 'retail') {
      return [0.26, 0.3, 0.38];
    }
    if (hash > 0.68) return [0.38, 0.28, 0.25];
    if (hash > 0.35) return [0.35, 0.34, 0.32];
    return [0.28, 0.34, 0.43];
  }

  // Day architectural facade variation: warm muted limestone, slate, sandstone (avoid bright chalky white)
  if (isTall || t === 'office' || t === 'commercial' || t === 'hotel') {
    return hash > 0.5 ? [0.52, 0.63, 0.75] : [0.59, 0.68, 0.78];
  }
  if (t === 'industrial' || t === 'warehouse') return [0.64, 0.67, 0.71];
  if (t === 'church' || t === 'cathedral') return [0.68, 0.65, 0.60];
  if (hash > 0.72) return [0.68, 0.61, 0.56]; // Warm muted brick-clay
  if (hash > 0.42) return [0.74, 0.72, 0.67]; // Warm architectural stone
  if (hash > 0.18) return [0.70, 0.72, 0.75]; // Medium cool stone
  return [0.66, 0.70, 0.76]; // Slate concrete
}

function getDefaultRoofPalette(b: OsmBuildingFeature, isDark: boolean): [number, number, number] {
  if (b.roofColorHex) {
    const rgb = hexToRgb(b.roofColorHex);
    return isDark ? scaleRgb(rgb, 0.58) : rgb;
  }
  if (b.roofShape === 'flat') {
    const isTall = b.levelsCount >= 7 || b.wallHeightM >= 21;
    if (isDark) return isTall ? [0.14, 0.2, 0.3] : [0.18, 0.22, 0.29];
    return isTall ? [0.27, 0.33, 0.42] : [0.35, 0.39, 0.45];
  }
  // Explicitly tagged pitched/dome roofs without roof:colour use neutral slate grey
  // — NEVER guess red/brown terracotta clay tiles without real OSM roof:colour data.
  return isDark ? [0.19, 0.23, 0.3] : [0.31, 0.35, 0.41];
}

/**
 * Finds the dominant building ridge axis from the longest perimeter edge.
 */
function findPrimaryAxis(pts: [number, number][], orientation?: 'along' | 'across'): [number, number] {
  let maxLenSq = 0;
  let ux = 1;
  let uy = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq > maxLenSq) {
      maxLenSq = lenSq;
      const l = Math.sqrt(lenSq) || 1;
      ux = dx / l;
      uy = dy / l;
    }
  }
  if (orientation === 'across') {
    return [-uy, ux];
  }
  return [ux, uy];
}

/**
 * Builds a single GPU-batched triangulated mesh of nearby OSM buildings with real
 * `height` / `building:levels` / `roof:levels` heights, floor-banded facades,
 * night lit windows, roof parapets, rooftop penthouses, and true 3D sloped roofs.
 */
export function buildDetailedBuildingsBatch(
  map: maplibregl.Map,
  buildings: OsmBuildingFeature[],
  centerLat: number,
  centerLon: number,
  isDark: boolean,
  maxRadiusMeters: number,
  maxBuildings: number
): DetailedBuildingsBatch | null {
  if (buildings.length === 0) return null;

  const near: { b: OsmBuildingFeature; dist: number }[] = [];
  for (const b of buildings) {
    const d = haversineMeters({ lat: centerLat, lon: centerLon }, { lat: b.centerLat, lon: b.centerLon });
    if (d <= maxRadiusMeters) {
      near.push({ b, dist: d });
    }
  }
  if (near.length === 0) return null;
  near.sort((a, b) => a.dist - b.dist);
  const picked = near.slice(0, maxBuildings).map((item) => item.b);

  const cosLat = Math.cos((centerLat * Math.PI) / 180);
  const hasTerrain = Boolean(map.getTerrain());
  const anchorGround = hasTerrain ? (map.queryTerrainElevation([centerLon, centerLat]) ?? 0) : 0;

  const pos: number[] = [];
  const norm: number[] = [];
  const col: number[] = [];
  const emit: number[] = [];

  let confirmedCount = 0;

  for (const b of picked) {
    // Skip floating upper building:part / skybridge segments so no detached box floats over roofs
    if (b.minHeightM > 0.5) continue;
    if (!b.isEstimated) confirmedCount++;

    const localPtsRaw: [number, number][] = b.ring.map(([lon, lat]) => [
      (lon - centerLon) * cosLat * 111320,
      (lat - centerLat) * 111320,
    ]);
    // Ensure CCW winding for clean outward normals & ear-clipping
    const areaSigned = signedArea2D(localPtsRaw);
    if (Math.abs(areaSigned) < 8) continue;
    const pts = areaSigned < 0 ? [...localPtsRaw].reverse() : localPtsRaw;

    let minGround = anchorGround;
    let sumGround = 0;
    let groundSamples = 0;
    if (hasTerrain) {
      const centerElev = map.queryTerrainElevation([b.centerLon, b.centerLat]);
      if (centerElev !== null) {
        minGround = centerElev;
        sumGround += centerElev;
        groundSamples++;
      }
      const step = Math.max(1, Math.floor(b.ring.length / 4));
      for (let vi = 0; vi < b.ring.length; vi += step) {
        const ptElev = map.queryTerrainElevation([b.ring[vi][0], b.ring[vi][1]]);
        if (ptElev !== null) {
          if (groundSamples === 0 || ptElev < minGround) minGround = ptElev;
          sumGround += ptElev;
          groundSamples++;
        }
      }
    }
    const avgGround = groundSamples > 0 ? sumGround / groundSamples : anchorGround;
    const zMin = hasTerrain ? minGround - 0.65 : 0;
    const zWallTop = avgGround + b.wallHeightM;
    const zRoofTop = zWallTop + b.roofHeightM;

    const wallRgb = getDefaultWallPalette(b, isDark);
    const isTall = b.levelsCount >= 7 || b.wallHeightM >= 21;
    const floorBandRgb: [number, number, number] =
      isTall || b.buildingType === 'office' || b.buildingType === 'commercial' || b.buildingType === 'hotel'
        ? isDark
          ? [0.16, 0.27, 0.42]
          : [0.44, 0.56, 0.68]
        : isDark
          ? [0.19, 0.26, 0.37]
          : [
              wallRgb[0] * 0.78 + 0.12,
              wallRgb[1] * 0.78 + 0.14,
              wallRgb[2] * 0.78 + 0.17,
            ];
    const plinthRgb: [number, number, number] = isDark
      ? [0.16, 0.2, 0.27]
      : [0.62, 0.65, 0.69];
    const corniceRgb: [number, number, number] = isDark
      ? [0.36, 0.43, 0.53]
      : [0.89, 0.9, 0.92];
    const roofRgb = getDefaultRoofPalette(b, isDark);
    const litWindowRgb: [number, number, number] = [0.98, 0.84, 0.52];

    // 1. Exterior walls with multi-story horizontal bands (architectural facade realism)
    const numStories = Math.max(1, Math.min(20, b.levelsCount));
    const drawBandedWalls = numStories >= 2 && b.wallHeightM >= 5.0 && pts.length <= 38;

    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const c = pts[(i + 1) % pts.length];
      const dx = c[0] - a[0];
      const dy = c[1] - a[1];
      const segLen = Math.hypot(dx, dy);
      if (segLen < 0.25) continue;
      // Right-hand outward normal for CCW edge (dx, dy)
      const nx = dy / segLen;
      const ny = -dx / segLen;
      const wallN: [number, number, number] = [nx, ny, 0];

      if (!drawBandedWalls) {
        const plinthH = Math.min(0.48, b.wallHeightM * 0.14);
        const trimH = Math.min(0.32, b.wallHeightM * 0.11);
        const zBaseTop = zMin + plinthH;
        const zTrimBot = Math.max(zBaseTop + 0.3, zWallTop - trimH);
        pushQuad(
          pos,
          norm,
          col,
          emit,
          [a[0], a[1], zMin],
          [c[0], c[1], zMin],
          [c[0], c[1], zBaseTop],
          [a[0], a[1], zBaseTop],
          wallN,
          plinthRgb,
          0
        );
        pushQuad(
          pos,
          norm,
          col,
          emit,
          [a[0], a[1], zBaseTop],
          [c[0], c[1], zBaseTop],
          [c[0], c[1], zTrimBot],
          [a[0], a[1], zTrimBot],
          wallN,
          wallRgb,
          0
        );
        pushQuad(
          pos,
          norm,
          col,
          emit,
          [a[0], a[1], zTrimBot],
          [c[0], c[1], zTrimBot],
          [c[0], c[1], zWallTop],
          [a[0], a[1], zWallTop],
          wallN,
          roofRgb,
          0
        );
        continue;
      }

      // Ground plinth slice (bottom ~0.65m)
      const plinthH = Math.min(0.65, b.wallHeightM * 0.14);
      const zStart = zMin + plinthH;
      pushQuad(
        pos,
        norm,
        col,
        emit,
        [a[0], a[1], zMin],
        [c[0], c[1], zMin],
        [c[0], c[1], zStart],
        [a[0], a[1], zStart],
        wallN,
        plinthRgb,
        0
      );

      // Slice remaining facade height into story spandrel + window strip bands
      const facadeH = zWallTop - zStart;
      const storyH = facadeH / numStories;
      for (let st = 0; st < numStories; st++) {
        const zb = zStart + st * storyH;
        const zMid = zb + storyH * 0.36;
        const zt = zb + storyH;

        // Masonry / spandrel sill band
        pushQuad(
          pos,
          norm,
          col,
          emit,
          [a[0], a[1], zb],
          [c[0], c[1], zb],
          [c[0], c[1], zMid],
          [a[0], a[1], zMid],
          wallN,
          wallRgb,
          0
        );

        // Window strip band (subtly warm-lit at night on a realistic fraction of floors/facades)
        const winHash = Math.abs(Math.sin((b.centerLat * 531 + i * 19.7 + st * 7.3) * 43.1)) % 1;
        const isLit = isDark && winHash > 0.62;
        pushQuad(
          pos,
          norm,
          col,
          emit,
          [a[0], a[1], zMid],
          [c[0], c[1], zMid],
          [c[0], c[1], zt],
          [a[0], a[1], zt],
          wallN,
          isLit ? litWindowRgb : floorBandRgb,
          isLit ? 0.52 : 0
        );
      }
    }

    // 2. Roof geometry (Sloped Gables / Hipped / Pyramidal / Skillion / Dome / Architectural Flat + Parapet)
    const cx = pts.reduce((acc, p) => acc + p[0], 0) / pts.length;
    const cy = pts.reduce((acc, p) => acc + p[1], 0) / pts.length;

    if (b.roofShape === 'pyramidal' || b.roofShape === 'dome') {
      if (b.roofShape === 'dome') {
        const midZ = zWallTop + b.roofHeightM * 0.62;
        const midRing: [number, number][] = pts.map((p) => [
          cx + (p[0] - cx) * 0.58,
          cy + (p[1] - cy) * 0.58,
        ]);
        for (let i = 0; i < pts.length; i++) {
          const j = (i + 1) % pts.length;
          pushTri(
            pos,
            norm,
            col,
            emit,
            [pts[i][0], pts[i][1], zWallTop],
            [pts[j][0], pts[j][1], zWallTop],
            [midRing[j][0], midRing[j][1], midZ],
            roofRgb
          );
          pushTri(
            pos,
            norm,
            col,
            emit,
            [pts[i][0], pts[i][1], zWallTop],
            [midRing[j][0], midRing[j][1], midZ],
            [midRing[i][0], midRing[i][1], midZ],
            roofRgb
          );
          pushTri(
            pos,
            norm,
            col,
            emit,
            [midRing[i][0], midRing[i][1], midZ],
            [midRing[j][0], midRing[j][1], midZ],
            [cx, cy, zRoofTop],
            scaleRgb(roofRgb, 1.08)
          );
        }
      } else {
        for (let i = 0; i < pts.length; i++) {
          const j = (i + 1) % pts.length;
          pushTri(
            pos,
            norm,
            col,
            emit,
            [pts[i][0], pts[i][1], zWallTop],
            [pts[j][0], pts[j][1], zWallTop],
            [cx, cy, zRoofTop],
            roofRgb
          );
        }
      }
      continue;
    }

    if (b.roofShape === 'gabled' || b.roofShape === 'hipped' || b.roofShape === 'skillion') {
      const [ux, uy] = findPrimaryAxis(pts, b.roofOrientation);
      const vx = -uy;
      const vy = ux;

      // Project points onto dominant axis (u) and cross axis (v) around centroid
      let uMin = Infinity;
      let uMax = -Infinity;
      let vMin = Infinity;
      let vMax = -Infinity;
      for (const p of pts) {
        const dx = p[0] - cx;
        const dy = p[1] - cy;
        const u = dx * ux + dy * uy;
        const v = dx * vx + dy * vy;
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
      }
      const uMid = (uMin + uMax) * 0.5;
      const vMid = (vMin + vMax) * 0.5;
      const vSpan = Math.max(0.8, (vMax - vMin) * 0.5);
      const uSpan = Math.max(0.8, (uMax - uMin) * 0.5);

      if (b.roofShape === 'skillion') {
        // Sloped single-plane roof along cross-axis v
        const roofTris = triangulatePolygonCCW(pts);
        const roofElev = (p: [number, number]) => {
          const v = (p[0] - cx) * vx + (p[1] - cy) * vy;
          const t = Math.max(0, Math.min(1, (v - vMin) / (2 * vSpan)));
          return zWallTop + t * b.roofHeightM;
        };
        for (const [ia, ib, ic] of roofTris) {
          pushTri(
            pos,
            norm,
            col,
            emit,
            [pts[ia][0], pts[ia][1], roofElev(pts[ia])],
            [pts[ib][0], pts[ib][1], roofElev(pts[ib])],
            [pts[ic][0], pts[ic][1], roofElev(pts[ic])],
            roofRgb
          );
        }
        // Close vertical fascia between wallTop and sloped roof edge
        for (let i = 0; i < pts.length; i++) {
          const j = (i + 1) % pts.length;
          const za = roofElev(pts[i]);
          const zb = roofElev(pts[j]);
          if (za - zWallTop > 0.1 || zb - zWallTop > 0.1) {
            pushTri(
              pos,
              norm,
              col,
              emit,
              [pts[i][0], pts[i][1], zWallTop],
              [pts[j][0], pts[j][1], zWallTop],
              [pts[j][0], pts[j][1], zb],
              wallRgb
            );
            pushTri(
              pos,
              norm,
              col,
              emit,
              [pts[i][0], pts[i][1], zWallTop],
              [pts[j][0], pts[j][1], zb],
              [pts[i][0], pts[i][1], za],
              wallRgb
            );
          }
        }
        continue;
      }

      if (b.roofShape === 'hipped' || pts.length > 6) {
        // Inset upper hip polygon & connect eaves cleanly for arbitrary footprints
        const shrinkU = Math.min(0.65, Math.max(0.2, 1 - (vSpan * 0.72) / uSpan));
        const innerRing: [number, number][] = pts.map((p) => {
          const du = (p[0] - cx) * ux + (p[1] - cy) * uy - uMid;
          const dv = (p[0] - cx) * vx + (p[1] - cy) * vy - vMid;
          const nu = uMid + du * shrinkU;
          const nv = vMid + dv * 0.22;
          return [cx + ux * nu + vx * nv, cy + uy * nu + vy * nv];
        });
        for (let i = 0; i < pts.length; i++) {
          const j = (i + 1) % pts.length;
          pushTri(
            pos,
            norm,
            col,
            emit,
            [pts[i][0], pts[i][1], zWallTop],
            [pts[j][0], pts[j][1], zWallTop],
            [innerRing[j][0], innerRing[j][1], zRoofTop],
            roofRgb
          );
          pushTri(
            pos,
            norm,
            col,
            emit,
            [pts[i][0], pts[i][1], zWallTop],
            [innerRing[j][0], innerRing[j][1], zRoofTop],
            [innerRing[i][0], innerRing[i][1], zRoofTop],
            roofRgb
          );
        }
        const capTris = triangulatePolygonCCW(innerRing);
        for (const [ia, ib, ic] of capTris) {
          pushTri(
            pos,
            norm,
            col,
            emit,
            [innerRing[ia][0], innerRing[ia][1], zRoofTop],
            [innerRing[ib][0], innerRing[ib][1], zRoofTop],
            [innerRing[ic][0], innerRing[ic][1], zRoofTop],
            scaleRgb(roofRgb, 1.06)
          );
        }
        continue;
      }

      // True Gabled Roof (triangular prism ridge along primary axis u)
      const ridgeA: [number, number, number] = [
        cx + ux * uMin + vx * vMid,
        cy + uy * uMin + vy * vMid,
        zRoofTop,
      ];
      const ridgeB: [number, number, number] = [
        cx + ux * uMax + vx * vMid,
        cy + uy * uMax + vy * vMid,
        zRoofTop,
      ];
      const eaveA1: [number, number, number] = [
        cx + ux * uMin + vx * vMin,
        cy + uy * uMin + vy * vMin,
        zWallTop,
      ];
      const eaveB1: [number, number, number] = [
        cx + ux * uMax + vx * vMin,
        cy + uy * uMax + vy * vMin,
        zWallTop,
      ];
      const eaveA2: [number, number, number] = [
        cx + ux * uMin + vx * vMax,
        cy + uy * uMin + vy * vMax,
        zWallTop,
      ];
      const eaveB2: [number, number, number] = [
        cx + ux * uMax + vx * vMax,
        cy + uy * uMax + vy * vMax,
        zWallTop,
      ];

      // Roof slopes
      pushTri(pos, norm, col, emit, eaveA1, eaveB1, ridgeB, roofRgb);
      pushTri(pos, norm, col, emit, eaveA1, ridgeB, ridgeA, roofRgb);
      pushTri(pos, norm, col, emit, eaveB2, eaveA2, ridgeA, scaleRgb(roofRgb, 0.94));
      pushTri(pos, norm, col, emit, eaveB2, ridgeA, ridgeB, scaleRgb(roofRgb, 0.94));
      // Gable end triangles in wall color
      pushTri(pos, norm, col, emit, eaveA2, eaveA1, ridgeA, wallRgb);
      pushTri(pos, norm, col, emit, eaveB1, eaveB2, ridgeB, wallRgb);
      continue;
    }

    // Default: Clean flat architectural roof deck + subtle flush parapet rim (no invented rooftop boxes)
    const capTris = triangulatePolygonCCW(pts);
    for (const [ia, ib, ic] of capTris) {
      pushTri(
        pos,
        norm,
        col,
        emit,
        [pts[ia][0], pts[ia][1], zWallTop],
        [pts[ib][0], pts[ib][1], zWallTop],
        [pts[ic][0], pts[ic][1], zWallTop],
        roofRgb
      );
    }

    // Subtle crisp parapet edge lip matching exact building wall height (never protrudes like a box)
    const parapetH = Math.min(0.28, Math.max(0.16, b.wallHeightM * 0.025));
    const parapetTop = zWallTop + parapetH;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const c = pts[(i + 1) % pts.length];
      const dx = c[0] - a[0];
      const dy = c[1] - a[1];
      const segLen = Math.hypot(dx, dy);
      if (segLen < 0.3) continue;
      const nx = dy / segLen;
      const ny = -dx / segLen;
      pushQuad(
        pos,
        norm,
        col,
        emit,
        [a[0], a[1], zWallTop],
        [c[0], c[1], zWallTop],
        [c[0], c[1], parapetTop],
        [a[0], a[1], parapetTop],
        [nx, ny, 0],
        corniceRgb
      );
    }
  }

  if (pos.length === 0) return null;

  return {
    anchorLat: centerLat,
    anchorLon: centerLon,
    buildingCount: picked.length,
    confirmedCount,
    mesh: {
      positions: new Float32Array(pos),
      normals: new Float32Array(norm),
      colors: new Float32Array(col),
      emissive: new Float32Array(emit),
      vertexCount: pos.length / 3,
    },
  };
}
