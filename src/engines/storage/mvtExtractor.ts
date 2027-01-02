import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import {
  BBox,
  GraphEdge,
  GraphNode,
  PoiCategory,
  StoredPlace,
  StoredRoadGraph,
  TrafficSignItem,
} from '../../types/navigation';
import { bearingDegrees, haversineMeters, lonLatToTile } from '../../utils/geo';

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

export interface CoveragePlan {
  overviewTiles: TileCoord[];
  graphTiles: TileCoord[];
  graphZoom: number;
  detailSeedTiles: TileCoord[];
  allPlannedTiles: TileCoord[];
  /** Exact full-bbox tile counts for every zoom level in `zoomRange` */
  fullCoverageTileCountsByZoom: Record<number, number>;
  /** Total tiles required to cover 100% of the geographic bbox (cities, towns, villages, rural) */
  totalFullCoverageTiles: number;
  /** True ONLY when `allPlannedTiles` covers 100% of the bbox across all requested zooms */
  isFullCoverage: boolean;
  /** Ratio `allPlannedTiles.length / totalFullCoverageTiles` (0..1) */
  coverageRatio: number;
  /** Explicit mode label so callers never confuse a preview sample with a complete regional archive */
  coverageMode: 'full-bbox' | 'partial-preview';
  /** Zoom levels in `zoomRange` that are NOT 100% covered in `allPlannedTiles` */
  uncoveredZooms: number[];
  /** Explicit diagnostic warnings describing any missing coverage */
  warnings: string[];
}

export interface TileBatchPage {
  tiles: TileCoord[];
  z: number;
  offset: number;
  limit: number;
  totalAtZoom: number;
  hasMore: boolean;
}

export interface ExtractionStats {
  tilesIngested: number;
  tilesFailedDecode: number;
  citiesCount: number;
  streetsCount: number;
  housenumbersCount: number;
  poisCount: number;
  placesCount: number;
  nodesCount: number;
  edgesCount: number;
  shieldsCount: number;
  droppedByCapCount: number;
  isMvtVisualSourceOnly: true;
  warnings: string[];
}

export function tileKey(t: TileCoord): string {
  return `${t.z}/${t.x}/${t.y}`;
}

export function parseTileKey(key: string): TileCoord | null {
  const m = key.match(/^(\d+)\/(\d+)\/(\d+)$/);
  if (!m) return null;
  return { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) };
}

export function enumerateTiles(
  bbox: BBox,
  minZoom: number,
  maxZoom: number,
  maxCount = Number.POSITIVE_INFINITY
): TileCoord[] {
  const [west, south, east, north] = bbox;
  const list: TileCoord[] = [];
  for (let z = minZoom; z <= maxZoom; z++) {
    const nw = lonLatToTile(west, north, z);
    const se = lonLatToTile(east, south, z);
    const x0 = Math.min(nw.x, se.x);
    const x1 = Math.max(nw.x, se.x);
    const y0 = Math.min(nw.y, se.y);
    const y1 = Math.max(nw.y, se.y);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        list.push({ z, x, y });
        if (list.length >= maxCount) return list;
      }
    }
  }
  return list;
}

/**
 * Deterministic, paginated tile enumerator covering 100% of a geographic bbox
 * (cities, towns, villages, and rural areas) in batches without silent truncation.
 */
export function enumerateTilesBatch(
  bbox: BBox,
  z: number,
  offset: number,
  limit: number
): TileBatchPage {
  const [west, south, east, north] = bbox;
  const nw = lonLatToTile(west, north, z);
  const se = lonLatToTile(east, south, z);
  const x0 = Math.min(nw.x, se.x);
  const x1 = Math.max(nw.x, se.x);
  const y0 = Math.min(nw.y, se.y);
  const y1 = Math.max(nw.y, se.y);
  const cols = x1 - x0 + 1;
  const rows = y1 - y0 + 1;
  const totalAtZoom = cols * rows;
  const safeOffset = Math.max(0, Math.min(totalAtZoom, offset));
  const safeLimit = Math.max(1, limit);
  const end = Math.min(totalAtZoom, safeOffset + safeLimit);
  const tiles: TileCoord[] = [];
  for (let idx = safeOffset; idx < end; idx++) {
    const dx = Math.floor(idx / rows);
    const dy = idx % rows;
    tiles.push({ z, x: x0 + dx, y: y0 + dy });
  }
  return {
    tiles,
    z,
    offset: safeOffset,
    limit: safeLimit,
    totalAtZoom,
    hasMore: end < totalAtZoom,
  };
}

export function countTilesAtZoom(bbox: BBox, z: number): number {
  const [west, south, east, north] = bbox;
  const nw = lonLatToTile(west, north, z);
  const se = lonLatToTile(east, south, z);
  return (Math.abs(se.x - nw.x) + 1) * (Math.abs(se.y - nw.y) + 1);
}

export interface FullCoverageSummary {
  bbox: BBox;
  zoomRange: [number, number];
  tileCountsByZoom: Record<number, number>;
  totalTiles: number;
}

/**
 * Computes exact full-bbox tile counts for every zoom level in `zoomRange`
 * without allocating tile coordinate arrays in memory.
 */
export function computeFullCoverageSummary(
  bbox: BBox,
  zoomRange: [number, number]
): FullCoverageSummary {
  const zMin = Math.max(0, Math.min(zoomRange[0], zoomRange[1]));
  const zMax = Math.min(14, Math.max(zoomRange[0], zoomRange[1]));
  const tileCountsByZoom: Record<number, number> = {};
  let totalTiles = 0;
  for (let z = zMin; z <= zMax; z++) {
    const count = countTilesAtZoom(bbox, z);
    tileCountsByZoom[z] = count;
    totalTiles += count;
  }
  return { bbox, zoomRange: [zMin, zMax], tileCountsByZoom, totalTiles };
}

/**
 * Generator that yields 100% of tiles for a region bbox across all zoom levels in
 * memory-safe paginated batches (never drops tiles or samples a sparse grid).
 */
export function* iterateFullCoverageBatches(
  bbox: BBox,
  zoomRange: [number, number],
  batchSize = 250
): Generator<TileBatchPage> {
  const zMin = Math.max(0, Math.min(zoomRange[0], zoomRange[1]));
  const zMax = Math.min(14, Math.max(zoomRange[0], zoomRange[1]));
  const safeBatch = Math.max(1, batchSize);
  for (let z = zMin; z <= zMax; z++) {
    let offset = 0;
    while (true) {
      const page = enumerateTilesBatch(bbox, z, offset, safeBatch);
      yield page;
      if (!page.hasMore) break;
      offset += page.tiles.length;
    }
  }
}

/**
 * Computes honest full-bbox coverage metrics for a planned tile set against every requested zoom level.
 * Never claims complete coverage when any zoom level is missing or sampled.
 */
function finalizeCoveragePlan(
  bbox: BBox,
  zoomRange: [number, number],
  base: {
    overviewTiles: TileCoord[];
    graphTiles: TileCoord[];
    graphZoom: number;
    detailSeedTiles: TileCoord[];
    allPlannedTiles: TileCoord[];
  }
): CoveragePlan {
  const zMin = Math.max(0, Math.min(zoomRange[0], zoomRange[1]));
  const zMax = Math.min(14, Math.max(zoomRange[0], zoomRange[1]));
  const plannedPerZoom = new Map<number, number>();
  for (const t of base.allPlannedTiles) {
    plannedPerZoom.set(t.z, (plannedPerZoom.get(t.z) ?? 0) + 1);
  }
  const fullCoverageTileCountsByZoom: Record<number, number> = {};
  const uncoveredZooms: number[] = [];
  let totalFullCoverageTiles = 0;
  for (let z = zMin; z <= zMax; z++) {
    const req = countTilesAtZoom(bbox, z);
    fullCoverageTileCountsByZoom[z] = req;
    totalFullCoverageTiles += req;
    const got = plannedPerZoom.get(z) ?? 0;
    if (got < req) {
      uncoveredZooms.push(z);
    }
  }
  const isFullCoverage = uncoveredZooms.length === 0 && totalFullCoverageTiles > 0;
  const coverageRatio =
    totalFullCoverageTiles > 0
      ? Math.min(1, base.allPlannedTiles.length / totalFullCoverageTiles)
      : 0;
  const warnings: string[] = [];
  if (!isFullCoverage) {
    warnings.push(
      `Preview plan covers ${base.allPlannedTiles.length.toLocaleString('en-US')} of ${totalFullCoverageTiles.toLocaleString('en-US')} tiles (${(coverageRatio * 100).toFixed(2)}%) across z${zMin}-z${zMax}. Uncovered zooms: ${uncoveredZooms.map((z) => `z${z}`).join(', ')}. Use iterateFullCoverageBatches() or regional PMTiles + OSM PBF extraction for 100% coverage.`
    );
  }
  return {
    ...base,
    fullCoverageTileCountsByZoom,
    totalFullCoverageTiles,
    isFullCoverage,
    coverageRatio,
    coverageMode: isFullCoverage ? 'full-bbox' : 'partial-preview',
    uncoveredZooms,
    warnings,
  };
}

/**
 * Plans a fast browser-side PREVIEW tile set (explicitly `coverageMode: 'partial-preview'`
 * whenever any zoom level in `zoomRange` is not 100% covered).
 *
 * NEVER use this as a substitute for full regional extraction. For complete regional
 * coverage, use `planFullRegionCoverage()` / `iterateFullCoverageBatches()` or the
 * server-side `PMTiles` + `.osm.pbf` extraction pipeline (`/api/offline/extract`).
 */
export function planPreviewCoverage(
  bbox: BBox,
  center: [number, number],
  zoomRange: [number, number],
  regionTier: 'country' | 'state' | 'custom'
): CoveragePlan {
  const seen = new Set<string>();
  const allPlannedTiles: TileCoord[] = [];
  const pushUnique = (tiles: TileCoord[]): TileCoord[] => {
    const added: TileCoord[] = [];
    for (const t of tiles) {
      const k = tileKey(t);
      if (seen.has(k)) continue;
      seen.add(k);
      allPlannedTiles.push(t);
      added.push(t);
    }
    return added;
  };

  if (regionTier === 'custom') {
    const minZ = Math.max(9, Math.min(11, zoomRange[0]));
    const maxZ = Math.min(14, Math.max(12, zoomRange[1]));

    let graphZoom = minZ;
    for (let z = minZ; z <= Math.min(13, maxZ); z++) {
      if (countTilesAtZoom(bbox, z) <= 180) {
        graphZoom = z;
      }
    }

    const overviewTiles: TileCoord[] = [];
    for (let z = minZ; z < graphZoom; z++) {
      if (countTilesAtZoom(bbox, z) <= 120) {
        overviewTiles.push(...pushUnique(enumerateTiles(bbox, z, z)));
      }
    }
    const graphTiles = pushUnique(enumerateTiles(bbox, graphZoom, graphZoom));

    const detailSeedTiles: TileCoord[] = [];
    let budgetLeft = Math.max(0, 380 - allPlannedTiles.length);
    for (let z = graphZoom + 1; z <= maxZ && budgetLeft > 0; z++) {
      const fullCount = countTilesAtZoom(bbox, z);
      if (fullCount <= budgetLeft) {
        detailSeedTiles.push(...pushUnique(enumerateTiles(bbox, z, z)));
        budgetLeft = Math.max(0, 380 - allPlannedTiles.length);
      } else {
        const [cLon, cLat] = center;
        const spanLon = Math.min((bbox[2] - bbox[0]) / 2, z === 14 ? 0.045 : 0.09);
        const spanLat = Math.min((bbox[3] - bbox[1]) / 2, z === 14 ? 0.032 : 0.065);
        const subBox: BBox = [cLon - spanLon, cLat - spanLat, cLon + spanLon, cLat + spanLat];
        detailSeedTiles.push(...pushUnique(enumerateTiles(subBox, z, z, budgetLeft)));
        break;
      }
    }

    return finalizeCoveragePlan(bbox, [minZ, maxZ], {
      overviewTiles,
      graphTiles,
      graphZoom,
      detailSeedTiles,
      allPlannedTiles,
    });
  }

  // Regional preview plan: NEVER uses sparse grid sampling as full coverage.
  const startZ = regionTier === 'country' ? Math.min(5, zoomRange[0]) : Math.min(6, zoomRange[0]);
  const endZ = Math.min(14, Math.max(12, zoomRange[1]));
  const overviewEndZ = regionTier === 'country' ? Math.min(8, endZ) : Math.min(9, endZ);
  const overviewTiles = pushUnique(enumerateTiles(bbox, startZ, overviewEndZ));

  let graphZoom = regionTier === 'country' ? 9 : 10;
  if (countTilesAtZoom(bbox, graphZoom) > 380) {
    graphZoom = overviewEndZ;
  }
  const graphTiles = pushUnique(enumerateTiles(bbox, graphZoom, graphZoom));

  const [cLon, cLat] = center;
  const detailSeedTiles = pushUnique([
    ...enumerateTiles([cLon - 0.06, cLat - 0.04, cLon + 0.06, cLat + 0.04], Math.min(12, endZ), Math.min(12, endZ), 16),
    ...enumerateTiles([cLon - 0.02, cLat - 0.015, cLon + 0.02, cLat + 0.015], endZ, endZ, 9),
  ]);

  return finalizeCoveragePlan(bbox, [startZ, endZ], {
    overviewTiles,
    graphTiles,
    graphZoom,
    detailSeedTiles,
    allPlannedTiles,
  });
}

/**
 * Plans a TRUE full-bbox coverage plan ONLY when total tile count stays within
 * `maxInMemoryTiles`. If larger, returns exact full-bbox counts with `isFullCoverage: false`
 * and an explicit warning to stream via `iterateFullCoverageBatches()` or server PMTiles extraction.
 */
export function planFullRegionCoverage(
  bbox: BBox,
  zoomRange: [number, number],
  maxInMemoryTiles = 2500
): CoveragePlan {
  const summary = computeFullCoverageSummary(bbox, zoomRange);
  const [zMin, zMax] = summary.zoomRange;
  if (summary.totalTiles > maxInMemoryTiles) {
    const uncoveredZooms = Object.keys(summary.tileCountsByZoom).map(Number);
    return {
      overviewTiles: [],
      graphTiles: [],
      graphZoom: zMax,
      detailSeedTiles: [],
      allPlannedTiles: [],
      fullCoverageTileCountsByZoom: summary.tileCountsByZoom,
      totalFullCoverageTiles: summary.totalTiles,
      isFullCoverage: false,
      coverageRatio: 0,
      coverageMode: 'partial-preview',
      uncoveredZooms,
      warnings: [
        `Full coverage for z${zMin}-z${zMax} requires ${summary.totalTiles.toLocaleString('en-US')} tiles (exceeds browser in-memory limit of ${maxInMemoryTiles.toLocaleString('en-US')}). Use iterateFullCoverageBatches() or server PMTiles + SQLite extraction.`,
      ],
    };
  }
  const overviewMaxZ = Math.min(9, zMax);
  const overviewTiles = enumerateTiles(bbox, zMin, overviewMaxZ);
  const graphZoom = Math.min(12, zMax);
  const graphTiles = graphZoom > overviewMaxZ ? enumerateTiles(bbox, graphZoom, graphZoom) : [];
  const allPlannedTiles = enumerateTiles(bbox, zMin, zMax);
  const detailSeedTiles = allPlannedTiles.filter((t) => t.z > Math.max(overviewMaxZ, graphZoom));
  return finalizeCoveragePlan(bbox, [zMin, zMax], {
    overviewTiles,
    graphTiles,
    graphZoom,
    detailSeedTiles,
    allPlannedTiles,
  });
}

/**
 * Backward-compatible wrapper:
 * - For `regionTier === 'custom'`, returns a preview plan (honestly tagged `isFullCoverage`).
 * - For `'state' | 'country'`, returns an honest full-coverage plan (never a sparse sampled grid).
 */
export function planBaseRegionCoverage(
  bbox: BBox,
  center: [number, number],
  zoomRange: [number, number],
  regionTier: 'country' | 'state' | 'custom',
  _isPriorityState = false
): CoveragePlan {
  if (regionTier === 'custom') {
    return planPreviewCoverage(bbox, center, zoomRange, 'custom');
  }
  return planFullRegionCoverage(bbox, zoomRange);
}

/**
 * Selects spatially distributed urban hubs (across a 4x4 grid over the full bbox)
 * from decoded `city`/`town` places so street-level tiles & POIs cover North, South,
 * East, West, and central cities—never only the geographic midpoint.
 */
export function selectUrbanHubTilesFromPlaces(
  places: StoredPlace[],
  bbox: BBox,
  regionTier: 'country' | 'state' | 'custom',
  alreadyPlannedKeys: Set<string>,
  isPriorityState = false
): TileCoord[] {
  if (regionTier === 'custom') return [];
  const [west, south, east, north] = bbox;
  const maxHubs = isPriorityState ? 28 : regionTier === 'country' ? 14 : 12;
  const minSpacingMeters = isPriorityState ? 11_000 : 18_000;
  const candidates = places.filter(
    (p) =>
      p.category === 'city' &&
      p.lon >= west &&
      p.lon <= east &&
      p.lat >= south &&
      p.lat <= north
  );
  if (candidates.length === 0) return [];

  // Bucket across a 6x6 grid for priority state (NRW) or 4x4 grid otherwise
  // so rural & border towns across every quadrant get street-level z12/z14 coverage.
  const gridSelected: StoredPlace[] = [];
  const usedCells = new Set<string>();
  const cols = isPriorityState ? 6 : 4;
  const rows = isPriorityState ? 6 : 4;
  const lonSpan = Math.max(0.01, east - west);
  const latSpan = Math.max(0.01, north - south);

  const scored = [...candidates].sort((a, b) => {
    const rankA = a.searchTokens.includes('rank:1')
      ? 100
      : a.searchTokens.includes('class:city')
        ? 60
        : a.searchTokens.includes('class:town')
          ? 30
          : a.searchTokens.includes('class:village')
            ? 15
            : 10;
    const rankB = b.searchTokens.includes('rank:1')
      ? 100
      : b.searchTokens.includes('class:city')
        ? 60
        : b.searchTokens.includes('class:town')
          ? 30
          : b.searchTokens.includes('class:village')
            ? 15
            : 10;
    return rankB - rankA;
  });

  // Pass 1: pick best city/town/village in each spatial quadrant cell
  for (const p of scored) {
    if (gridSelected.length >= maxHubs) break;
    const gx = Math.min(cols - 1, Math.max(0, Math.floor(((p.lon - west) / lonSpan) * cols)));
    const gy = Math.min(rows - 1, Math.max(0, Math.floor(((p.lat - south) / latSpan) * rows)));
    const cellKey = `${gx}_${gy}`;
    if (!usedCells.has(cellKey)) {
      usedCells.add(cellKey);
      gridSelected.push(p);
    }
  }
  // Pass 2: fill remaining hub slots with top-ranked places spaced >= minSpacingMeters apart
  for (const p of scored) {
    if (gridSelected.length >= maxHubs) break;
    if (gridSelected.some((s) => s.id === p.id)) continue;
    const tooClose = gridSelected.some((s) => haversineMeters(s, p) < minSpacingMeters);
    if (!tooClose) gridSelected.push(p);
  }

  const out: TileCoord[] = [];
  const push = (t: TileCoord) => {
    const k = tileKey(t);
    if (alreadyPlannedKeys.has(k)) return;
    alreadyPlannedKeys.add(k);
    out.push(t);
  };

  for (const hub of gridSelected) {
    const c12 = lonLatToTile(hub.lon, hub.lat, 12);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        push({ z: 12, x: c12.x + dx, y: c12.y + dy });
      }
    }
    const c14 = lonLatToTile(hub.lon, hub.lat, 14);
    push({ z: 14, x: c14.x, y: c14.y });
    push({ z: 14, x: c14.x + 1, y: c14.y });
    push({ z: 14, x: c14.x - 1, y: c14.y });
    push({ z: 14, x: c14.x, y: c14.y + 1 });
    push({ z: 14, x: c14.x, y: c14.y - 1 });
  }

  return out;
}

export function tileXYToLonLat(
  z: number,
  x: number,
  y: number,
  px: number,
  py: number,
  extent: number
): { lon: number; lat: number } {
  const n = Math.pow(2, z);
  const tx = x + px / extent;
  const ty = y + py / extent;
  const lon = (tx / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n)));
  const lat = (latRad * 180) / Math.PI;
  return { lon, lat };
}

function estimateMvtRoadSpeed(cls: string): number {
  switch (cls) {
    case 'motorway':
      return 110;
    case 'trunk':
      return 90;
    case 'primary':
      return 70;
    case 'secondary':
      return 55;
    case 'tertiary':
      return 45;
    case 'minor':
      return 30;
    case 'service':
      return 20;
    case 'track':
      return 15;
    case 'path':
      return 5;
    case 'ferry':
      return 18;
    default:
      return 35;
  }
}

function mapMvtPoiToCategory(cls: string, subclass: string): PoiCategory | null {
  const c = cls.toLowerCase();
  const s = subclass.toLowerCase();
  if (c === 'fuel' || s === 'fuel' || s === 'charging_station') return 'fuel';
  if (c === 'restaurant' || c === 'fast_food' || s === 'restaurant' || s === 'fast_food' || s === 'food_court' || s === 'biergarten') return 'restaurant';
  if (c === 'cafe' || s === 'cafe' || s === 'ice_cream') return 'cafe';
  if (c === 'parking' || s === 'parking' || s === 'parking_entrance') return 'parking';
  if (c === 'pharmacy' || s === 'pharmacy') return 'pharmacy';
  if (c === 'hospital' || s === 'hospital' || s === 'clinic' || s === 'doctors' || s === 'dentist' || c === 'healthcare') return 'hospital';
  if (s === 'driving_school') return 'driving_school';
  if (c === 'school' || c === 'college' || s === 'school' || s === 'kindergarten' || s === 'university') return 'school';
  if (c === 'playground' || s === 'playground') return 'playground';
  if (c === 'grocery' || s === 'supermarket' || s === 'convenience' || s === 'greengrocer' || s === 'organic' || s === 'discount') return 'supermarket';
  if (c === 'hairdresser' || s === 'hairdresser' || s === 'beauty' || s === 'barber') return 'hairdresser';
  if (s === 'hotel' || s === 'motel' || s === 'hostel' || s === 'guest_house' || c === 'lodging') return 'hotel';
  if (
    c === 'shop' ||
    c === 'clothing_store' ||
    c === 'bakery' ||
    c === 'department_store' ||
    c === 'electronics' ||
    c === 'hardware' ||
    c === 'car_repair' ||
    c === 'craft' ||
    s === 'bakery' ||
    s === 'butcher' ||
    s === 'chemist' ||
    s === 'clothes' ||
    s === 'electronics' ||
    s === 'car_repair' ||
    s === 'marketplace'
  ) {
    return 'shop';
  }
  if (
    c === 'railway' ||
    c === 'bus' ||
    c === 'bank' ||
    c === 'post' ||
    c === 'office' ||
    c === 'attraction' ||
    c === 'castle' ||
    c === 'tourism' ||
    c === 'leisure' ||
    c === 'civic' ||
    s === 'bank' ||
    s === 'atm' ||
    s === 'post_office' ||
    s === 'townhall' ||
    s === 'police' ||
    s === 'fire_station'
  ) {
    return 'poi';
  }
  return null;
}

function pickFeatureName(props: Record<string, unknown>): string {
  const candidates = [
    props.name,
    props['name:latin'],
    props['name:de'],
    props['name:en'],
    props.name_int,
    props.ref,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

interface RoadNameEntry {
  lon: number;
  lat: number;
  name?: string;
  ref?: string;
  cls: string;
}

/**
 * Streaming, memory-bounded builder that decodes OpenFreeMap MVT vector tiles incrementally
 * across the entire region bbox into a connected `StoredRoadGraph`, `StoredPlace[]`, and
 * real highway shield `TrafficSignItem[]` — zero Overpass bulk dependency.
 */
export class MvtRegionDataBuilder {
  private readonly regionId: string;
  private readonly regionName: string;
  private readonly bbox: BBox;
  private readonly includeSecondary: boolean;
  private readonly includeMinor: boolean;
  private readonly isPriorityState: boolean;
  private readonly maxNodesSafetyLimit: number;
  private readonly graphZoom: number;

  // Spatial grid for 3x3 endpoint snapping (prevents quantization cell straddling seams)
  private readonly cellLon: number;
  private readonly cellLat: number;
  private readonly maxSnapD2: number;
  private readonly cosLat: number;

  private readonly nodes: GraphNode[] = [];
  private readonly buckets = new Map<string, number[]>();
  private readonly adj: GraphEdge[][] = [];

  private readonly nameBuckets = new Map<string, RoadNameEntry[]>();
  private readonly places: StoredPlace[] = [];
  private readonly seenPlaceKeys = new Set<string>();
  private readonly cityCenters: { name: string; cls: string; lat: number; lon: number }[] = [];
  private readonly deferredCityPlaces: StoredPlace[] = [];
  private readonly highwayShields: TrafficSignItem[] = [];
  private readonly seenShieldKeys = new Set<string>();

  // Honest extraction stats (never drop data silently)
  private tilesIngested = 0;
  private tilesFailedDecode = 0;
  private citiesCount = 0;
  private streetsCount = 0;
  private housenumbersCount = 0;
  private poisCount = 0;
  private droppedByCapCount = 0;

  constructor(params: {
    regionId: string;
    regionName: string;
    bbox: BBox;
    graphZoom: number;
    regionTier: 'country' | 'state' | 'custom';
    isPriorityState?: boolean;
    /** Optional explicit memory guard; defaults to Infinity (no silent caps). */
    maxNodesSafetyLimit?: number;
  }) {
    this.regionId = params.regionId;
    this.regionName = params.regionName;
    this.bbox = params.bbox;
    this.graphZoom = params.graphZoom;
    this.isPriorityState = Boolean(params.isPriorityState);
    // Extract ALL road classes available at tile zoom — no silent `regionTier` dropping of secondary/minor roads
    this.includeSecondary = true;
    this.includeMinor = true;
    this.maxNodesSafetyLimit =
      typeof params.maxNodesSafetyLimit === 'number' && params.maxNodesSafetyLimit > 0
        ? params.maxNodesSafetyLimit
        : Number.POSITIVE_INFINITY;

    const midLat = (params.bbox[1] + params.bbox[3]) / 2;
    this.cosLat = Math.max(0.35, Math.cos((midLat * Math.PI) / 180));

    // Scale snap radius to tile quantization precision: ~12m at z11+, ~22m at z10, ~38m at z9
    const snapDegLat =
      params.graphZoom >= 12
        ? 0.00010
        : params.graphZoom === 11
          ? 0.00014
          : params.graphZoom === 10
            ? 0.00021
            : 0.00036;
    this.cellLat = snapDegLat * 1.15;
    this.cellLon = this.cellLat / this.cosLat;
    this.maxSnapD2 = (snapDegLat * 1.15) ** 2;
  }

  private inPaddedBBox(lon: number, lat: number): boolean {
    const pad = 0.06;
    return (
      lon >= this.bbox[0] - pad &&
      lon <= this.bbox[2] + pad &&
      lat >= this.bbox[1] - pad &&
      lat <= this.bbox[3] + pad
    );
  }

  private inStrictBBox(lon: number, lat: number): boolean {
    return (
      lon >= this.bbox[0] &&
      lon <= this.bbox[2] &&
      lat >= this.bbox[1] &&
      lat <= this.bbox[3]
    );
  }

  private getOrCreateNode(lon: number, lat: number): number {
    const cx = Math.floor(lon / this.cellLon);
    const cy = Math.floor(lat / this.cellLat);
    let bestId = -1;
    let bestD2 = this.maxSnapD2;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = this.buckets.get(`${cx + dx}_${cy + dy}`);
        if (!list) continue;
        for (const id of list) {
          const n = this.nodes[id];
          const dl = (n.lon - lon) * this.cosLat;
          const dt = n.lat - lat;
          const d2 = dl * dl + dt * dt;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestId = id;
          }
        }
      }
    }

    if (bestId >= 0) return bestId;

    const id = this.nodes.length;
    this.nodes.push({
      id,
      lat: Number(lat.toFixed(6)),
      lon: Number(lon.toFixed(6)),
    });
    this.adj.push([]);
    const key = `${cx}_${cy}`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = [];
      this.buckets.set(key, bucket);
    }
    bucket.push(id);
    return id;
  }

  private registerRoadName(lon: number, lat: number, cls: string, name?: string, ref?: string): void {
    if (!name && !ref) return;
    const bx = Math.floor(lon * 40);
    const by = Math.floor(lat * 60);
    const key = `${bx}_${by}`;
    let list = this.nameBuckets.get(key);
    if (!list) {
      list = [];
      this.nameBuckets.set(key, list);
    }
    list.push({ lon, lat, name, ref, cls });
  }

  private lookupRoadName(lon: number, lat: number): { name?: string; ref?: string } {
    const bx = Math.floor(lon * 40);
    const by = Math.floor(lat * 60);
    let best: RoadNameEntry | null = null;
    let bestD2 = 0.0004; // ~2.2km coarse cell fallback
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = this.nameBuckets.get(`${bx + dx}_${by + dy}`);
        if (!list) continue;
        for (const item of list) {
          const dl = (item.lon - lon) * this.cosLat;
          const dt = item.lat - lat;
          const d2 = dl * dl + dt * dt;
          if (d2 < bestD2) {
            bestD2 = d2;
            best = item;
          }
        }
      }
    }
    return best ? { name: best.name, ref: best.ref } : {};
  }

  private nearestCityName(lat: number, lon: number): string {
    let bestName = this.regionName;
    let bestDist = Infinity;
    for (const c of this.cityCenters) {
      if (c.cls !== 'city' && c.cls !== 'town') continue;
      const dl = (c.lon - lon) * this.cosLat;
      const dt = c.lat - lat;
      const d = dl * dl + dt * dt;
      if (d < bestDist) {
        bestDist = d;
        bestName = c.name;
      }
    }
    if (bestDist < Infinity) return bestName;
    for (const c of this.cityCenters) {
      const dl = (c.lon - lon) * this.cosLat;
      const dt = c.lat - lat;
      const d = dl * dl + dt * dt;
      if (d < bestDist) {
        bestDist = d;
        bestName = c.name;
      }
    }
    return bestName;
  }

  /**
   * Decodes one OpenFreeMap `.pbf` tile.
   * - Extracts road geometry into `StoredRoadGraph` when `tile.z === this.graphZoom`
   *   (consistent uniform resolution across the whole region, avoiding parallel multi-zoom artifacts).
   * - Extracts `place`, `poi`, `transportation_name`, and highway shields across ALL tiles.
   */
  ingestTile(coord: TileCoord, bytes: ArrayBuffer): void {
    let vt: VectorTile;
    try {
      vt = new VectorTile(new PbfReader(new Uint8Array(bytes)));
    } catch {
      this.tilesFailedDecode++;
      return;
    }
    this.tilesIngested++;

    const { z, x, y } = coord;

    // 1. Place layer (cities, towns, villages, suburbs) — OpenMapTiles `place` or Librescoot `places`
    const placeLayer = vt.layers.place ?? vt.layers.places;
    if (placeLayer) {
      for (let i = 0; i < placeLayer.length; i++) {
        const f = placeLayer.feature(i);
        const cls = String(f.properties.class || f.properties.kind || '').toLowerCase();
        if (!['city', 'town', 'village', 'suburb', 'borough', 'hamlet', 'neighbourhood'].includes(cls)) continue;
        const name = pickFeatureName(f.properties as Record<string, unknown>);
        if (!name) continue;
        const geom = f.loadGeometry();
        const pt = geom[0]?.[0];
        if (!pt) continue;
        const { lon, lat } = tileXYToLonLat(z, x, y, pt.x, pt.y, f.extent);
        if (!this.inStrictBBox(lon, lat)) continue;

        const key = `city:${name.toLowerCase()}:${Math.round(lat * 20)}:${Math.round(lon * 20)}`;
        if (this.seenPlaceKeys.has(key)) continue;
        this.seenPlaceKeys.add(key);

        if (cls === 'city' || cls === 'town' || cls === 'village' || cls === 'hamlet') {
          this.cityCenters.push({ name, cls, lat, lon });
        }
        const rank = typeof f.properties.rank === 'number' ? `rank:${f.properties.rank <= 6 ? 1 : 2}` : '';
        this.places.push({
          id: `${this.regionId}:place:${z}:${i}:${key}`,
          regionId: this.regionId,
          name,
          nameLower: name.toLowerCase(),
          city: cls === 'city' || cls === 'town' ? name : undefined,
          category: 'city',
          lat: Number(lat.toFixed(6)),
          lon: Number(lon.toFixed(6)),
          searchTokens: `${name} ${cls} class:${cls} ${rank}`.toLowerCase().trim(),
        });
        this.citiesCount++;
      }
    }

    const normalizeMvtRoadClass = (raw: string): string => {
      switch (raw) {
        case 'motorway':
        case 'motorway_link':
          return 'motorway';
        case 'trunk':
        case 'trunk_link':
          return 'trunk';
        case 'primary':
        case 'primary_link':
          return 'primary';
        case 'secondary':
        case 'secondary_link':
          return 'secondary';
        case 'tertiary':
        case 'tertiary_link':
          return 'tertiary';
        case 'minor':
        case 'residential':
        case 'unclassified':
        case 'living_street':
        case 'road':
          return 'minor';
        case 'service':
          return 'service';
        case 'track':
          return 'track';
        case 'path':
        case 'footway':
        case 'pedestrian':
        case 'steps':
        case 'bridleway':
        case 'cycleway':
          return 'path';
        case 'ferry':
          return 'ferry';
        default:
          return raw;
      }
    };

    // 2. Transportation_name layer (OpenMapTiles) or `street_labels` (Librescoot) -> named streets + highway refs/shields
    const trNameLayer = vt.layers.transportation_name ?? vt.layers.street_labels;
    if (trNameLayer) {
      for (let i = 0; i < trNameLayer.length; i++) {
        const f = trNameLayer.feature(i);
        const props = f.properties as Record<string, unknown>;
        const rawCls = String(props.class || props.kind || '').toLowerCase();
        const cls = normalizeMvtRoadClass(rawCls);
        const rawName = pickFeatureName(props);
        const rawRef = typeof props.ref === 'string' ? props.ref.split(';')[0].trim() : undefined;
        if (!rawName && !rawRef) continue;
        const geom = f.loadGeometry();
        const line = geom[0];
        if (!line || line.length === 0) continue;

        const midIdx = Math.floor(line.length / 2);
        const midPt = tileXYToLonLat(z, x, y, line[midIdx].x, line[midIdx].y, f.extent);
        if (!this.inPaddedBBox(midPt.lon, midPt.lat)) continue;

        this.registerRoadName(midPt.lon, midPt.lat, cls, rawName || rawRef, rawRef);

        if (rawRef && (cls === 'motorway' || cls === 'trunk') && line.length >= 2) {
          const pA = tileXYToLonLat(z, x, y, line[0].x, line[0].y, f.extent);
          const pB = tileXYToLonLat(z, x, y, line[line.length - 1].x, line[line.length - 1].y, f.extent);
          const shieldKey = `${rawRef}:${Math.round(midPt.lat * 8)}:${Math.round(midPt.lon * 8)}`;
          if (!this.seenShieldKeys.has(shieldKey)) {
            this.seenShieldKeys.add(shieldKey);
            this.highwayShields.push({
              id: `mvt-shield-${this.regionId}-${z}-${x}-${y}-${i}`,
              regionId: this.regionId,
              kind: 'highway-shield',
              mount: 'pole',
              lat: Number(midPt.lat.toFixed(6)),
              lon: Number(midPt.lon.toFixed(6)),
              bearing: bearingDegrees(pA, pB),
              lateralOffsetMeters: 5.5,
              roadRef: rawRef,
              source: 'offline-graph',
              osmTag: `ref=${rawRef}`,
              priority: cls === 'motorway' ? 82 : 74,
              headingKnown: true,
            });
          }
        }

        if (rawName && this.inStrictBBox(midPt.lon, midPt.lat)) {
          const streetKey = `street:${rawName.toLowerCase()}:${Math.round(midPt.lat * 40)}:${Math.round(midPt.lon * 40)}`;
          if (!this.seenPlaceKeys.has(streetKey)) {
            this.seenPlaceKeys.add(streetKey);
            const stPlace: StoredPlace = {
              id: `${this.regionId}:st:${z}:${x}:${y}:${i}`,
              regionId: this.regionId,
              name: rawName,
              nameLower: rawName.toLowerCase(),
              street: rawName,
              category: 'street',
              lat: Number(midPt.lat.toFixed(6)),
              lon: Number(midPt.lon.toFixed(6)),
              searchTokens: `${rawName} ${rawRef || ''} street`.toLowerCase().trim(),
            };
            this.places.push(stPlace);
            this.deferredCityPlaces.push(stPlace);
            this.streetsCount++;
          }
        }
      }
    }

    // 3. POI layer (z11..z14 real amenities, shops, stations, schools, hospitals)
    const poiLayer = vt.layers.poi;
    if (poiLayer) {
      for (let i = 0; i < poiLayer.length; i++) {
        const f = poiLayer.feature(i);
        const props = f.properties as Record<string, unknown>;
        const cls = String(props.class || props.kind || '');
        const subclass = String(props.subclass || '');
        const category = mapMvtPoiToCategory(cls, subclass);
        if (!category) continue;
        const name = pickFeatureName(props);
        if (!name) continue;
        const geom = f.loadGeometry();
        const pt = geom[0]?.[0];
        if (!pt) continue;
        const { lon, lat } = tileXYToLonLat(z, x, y, pt.x, pt.y, f.extent);
        if (!this.inStrictBBox(lon, lat)) continue;

        const poiKey = `poi:${category}:${name.toLowerCase()}:${Math.round(lat * 200)}:${Math.round(lon * 200)}`;
        if (this.seenPlaceKeys.has(poiKey)) continue;
        this.seenPlaceKeys.add(poiKey);

        const poiPlace: StoredPlace = {
          id: `${this.regionId}:poi:${z}:${x}:${y}:${i}`,
          regionId: this.regionId,
          name,
          nameLower: name.toLowerCase(),
          category,
          lat: Number(lat.toFixed(6)),
          lon: Number(lon.toFixed(6)),
          searchTokens: `${name} ${cls} ${subclass} ${category}`.toLowerCase().trim(),
        };
        this.places.push(poiPlace);
        this.deferredCityPlaces.push(poiPlace);
        this.poisCount++;
      }
    }

    // 3b. Housenumber layer (OpenMapTiles `housenumber` or Librescoot `addresses` with street/city/postcode)
    const houseLayer = vt.layers.housenumber ?? vt.layers.addresses;
    if (houseLayer) {
      for (let i = 0; i < houseLayer.length; i++) {
        const f = houseLayer.feature(i);
        const props = f.properties as Record<string, unknown>;
        const rawNum =
          typeof props.housenumber === 'string' || typeof props.housenumber === 'number'
            ? String(props.housenumber).trim()
            : typeof props['addr:housenumber'] === 'string' || typeof props['addr:housenumber'] === 'number'
              ? String(props['addr:housenumber']).trim()
              : '';
        if (!rawNum) continue;
        const geom = f.loadGeometry();
        const pt = geom[0]?.[0];
        if (!pt) continue;
        const { lon, lat } = tileXYToLonLat(z, x, y, pt.x, pt.y, f.extent);
        if (!this.inStrictBBox(lon, lat)) continue;

        const propStreet =
          typeof props.street === 'string'
            ? props.street.trim()
            : typeof props['addr:street'] === 'string'
              ? props['addr:street'].trim()
              : '';
        const streetName = propStreet || this.lookupRoadName(lon, lat).name || '';
        const explicitCity =
          typeof props.city === 'string' && props.city.trim()
            ? props.city.trim()
            : typeof props['addr:city'] === 'string' && props['addr:city'].trim()
              ? props['addr:city'].trim()
              : undefined;
        const explicitPostcode =
          typeof props.postcode === 'string' && props.postcode.trim()
            ? props.postcode.trim()
            : typeof props['addr:postcode'] === 'string' && props['addr:postcode'].trim()
              ? props['addr:postcode'].trim()
              : undefined;
        const displayName = streetName ? `${streetName} ${rawNum}` : rawNum;
        const addrKey = `addr:${displayName.toLowerCase()}:${Math.round(lat * 1000)}:${Math.round(lon * 1000)}`;
        if (this.seenPlaceKeys.has(addrKey)) continue;
        this.seenPlaceKeys.add(addrKey);

        const addrPlace: StoredPlace = {
          id: `${this.regionId}:hn:${z}:${x}:${y}:${i}`,
          regionId: this.regionId,
          name: displayName,
          nameLower: displayName.toLowerCase(),
          ...(streetName ? { street: streetName } : {}),
          houseNumber: rawNum,
          ...(explicitPostcode ? { postalCode: explicitPostcode } : {}),
          ...(explicitCity ? { city: explicitCity } : {}),
          category: 'address',
          lat: Number(lat.toFixed(6)),
          lon: Number(lon.toFixed(6)),
          searchTokens: `${displayName} ${streetName} ${rawNum} ${explicitPostcode || ''} ${explicitCity || ''} address`.toLowerCase().trim(),
        };
        this.places.push(addrPlace);
        this.housenumbersCount++;
        if (!explicitCity) {
          this.deferredCityPlaces.push(addrPlace);
        }
      }
    }

    // 4. Transportation layer (OpenMapTiles `transportation` or Librescoot `streets`)
    // (Note: raw OSM `.osm.pbf` SQLite DB with way IDs, node IDs, and turn restrictions is still required for authoritative routing.)
    const isPrimaryGraphZoom = z === this.graphZoom;
    const withinNodeLimit = this.nodes.length < this.maxNodesSafetyLimit;
    const allowLocalEnrich = z > this.graphZoom && z <= 14;
    if (allowLocalEnrich && !withinNodeLimit) {
      this.droppedByCapCount++;
    }
    const trLayer = vt.layers.transportation ?? vt.layers.streets;
    if (!trLayer || (!isPrimaryGraphZoom && (!allowLocalEnrich || !withinNodeLimit))) return;

    const parseTileMaxspeed = (val: unknown): number | undefined => {
      if (typeof val === 'number' && Number.isFinite(val) && val >= 5 && val <= 200) {
        return Math.round(val);
      }
      if (typeof val !== 'string') return undefined;
      const m = val.trim().toLowerCase().match(/^(\d{1,3})(?:\s*km\/?h)?$/);
      if (!m) return undefined;
      const n = parseInt(m[1], 10);
      return n >= 5 && n <= 200 ? n : undefined;
    };

    for (let i = 0; i < trLayer.length; i++) {
      const f = trLayer.feature(i);
      const props = f.properties as Record<string, unknown>;
      const rawKind = String(props.class || props.kind || '').toLowerCase();
      const cls = normalizeMvtRoadClass(rawKind);

      if (isPrimaryGraphZoom) {
        const allowed =
          cls === 'motorway' ||
          cls === 'trunk' ||
          cls === 'primary' ||
          cls === 'ferry' ||
          (this.includeSecondary && (cls === 'secondary' || cls === 'tertiary')) ||
          (this.includeMinor && (cls === 'minor' || cls === 'service' || cls === 'track' || cls === 'path'));
        if (!allowed) continue;
      } else {
        // Enrich all drivable & local roads across higher-zoom tiles without dropping by regionTier
        const allowedEnrich =
          cls === 'motorway' ||
          cls === 'trunk' ||
          cls === 'primary' ||
          cls === 'secondary' ||
          cls === 'tertiary' ||
          cls === 'minor' ||
          cls === 'service' ||
          (this.isPriorityState && (cls === 'track' || cls === 'path'));
        if (!allowedEnrich) continue;
      }

      const speedCar = estimateMvtRoadSpeed(cls);
      const postedFwd = parseTileMaxspeed(props['maxspeed:forward'] ?? props.maxspeed);
      const postedBwd = parseTileMaxspeed(props['maxspeed:backward'] ?? props.maxspeed);
      const isFerry = cls === 'ferry';
      const isMotorway = cls === 'motorway';
      const isBridge = props.brunnel === 'bridge' || props.bridge === true || props.bridge === 1;
      const isTunnel = props.brunnel === 'tunnel' || props.tunnel === true || props.tunnel === 1;
      const isToll = Number(props.toll) === 1 || props.toll === 'yes';
      const isUnpaved =
        props.surface === 'unpaved' ||
        cls === 'track';
      const isBikeOnly = rawKind === 'cycleway' || props.subclass === 'cycleway';
      const isPedOnly =
        rawKind === 'pedestrian' ||
        rawKind === 'footway' ||
        rawKind === 'steps' ||
        rawKind === 'bridleway' ||
        (cls === 'path' && !isBikeOnly);
      const carAllowed = !isPedOnly && !isBikeOnly && props.motor_vehicle !== 'no';
      const bikeAllowed = !isMotorway && props.bicycle !== 'no';
      const footAllowed = !isMotorway && props.foot !== 'no';

      let flags = 0;
      if (isToll) flags |= 1;
      if (isFerry) flags |= 2;
      if (isUnpaved) flags |= 4;
      if (isMotorway) flags |= 8;
      if (bikeAllowed) flags |= 16;
      if (footAllowed) flags |= 32;
      if (carAllowed) flags |= 64;
      if (isBridge) flags |= 128;
      if (isTunnel) flags |= 256;

      const onewayVal = props.oneway;
      const onewayRevVal = props.oneway_reverse;
      const reverseOneway =
        onewayVal === -1 ||
        onewayVal === '-1' ||
        Number(onewayVal) === -1 ||
        onewayRevVal === true ||
        onewayRevVal === 1 ||
        onewayRevVal === 'yes';
      const oneway =
        !reverseOneway &&
        (onewayVal === true || onewayVal === 1 || onewayVal === 'yes' || Number(onewayVal) === 1);

      const featureStreetName = pickFeatureName(props);
      const featureRoadRef = typeof props.ref === 'string' ? props.ref.split(';')[0].trim() : undefined;

      const geom = f.loadGeometry();
      for (const ring of geom) {
        if (ring.length < 2) continue;
        for (let j = 0; j < ring.length - 1; j++) {
          const p0 = tileXYToLonLat(z, x, y, ring[j].x, ring[j].y, f.extent);
          const p1 = tileXYToLonLat(z, x, y, ring[j + 1].x, ring[j + 1].y, f.extent);
          if (!this.inPaddedBBox(p0.lon, p0.lat) && !this.inPaddedBBox(p1.lon, p1.lat)) {
            continue;
          }
          const a = this.getOrCreateNode(p0.lon, p0.lat);
          const b = this.getOrCreateNode(p1.lon, p1.lat);
          if (a === b) continue;

          const dist = Math.round(haversineMeters(this.nodes[a], this.nodes[b]) * 10) / 10;
          if (dist <= 0) continue;

          const lookedUp = this.lookupRoadName((p0.lon + p1.lon) / 2, (p0.lat + p1.lat) / 2);
          const name = featureStreetName || lookedUp.name;
          const ref = featureRoadRef || lookedUp.ref;

          if (!reverseOneway && !this.adj[a].some((e) => e.to === b)) {
            this.adj[a].push({
              to: b,
              dist,
              speedCar,
              ...(postedFwd ? { postedMaxspeed: postedFwd } : {}),
              flags,
              ...(name ? { name } : {}),
              ...(ref ? { ref } : {}),
            });
          }
          if ((!oneway || reverseOneway) && !this.adj[b].some((e) => e.to === a)) {
            this.adj[b].push({
              to: a,
              dist,
              speedCar,
              ...(postedBwd ? { postedMaxspeed: postedBwd } : {}),
              flags,
              ...(name ? { name } : {}),
              ...(ref ? { ref } : {}),
            });
          }
        }
      }
    }
  }

  getPlacesSnapshot(): StoredPlace[] {
    return this.places;
  }

  /**
   * Nodes T-junctions (side-street endpoints ending within <=4.5m of an arterial interior)
   * and ground-level X-intersections across vector tile seams while respecting bridge/tunnel
   * grade masks (`flags & 128` bridge, `flags & 256` tunnel) so overpasses never merge falsely.
   */
  private runPlanarNoding(): void {
    const origNodeCount = this.nodes.length;
    if (origNodeCount < 2 || origNodeCount > 150000) return;

    interface SegmentPair {
      a: number;
      b: number;
      gradeMask: number;
      fwdEdges: GraphEdge[];
      bwdEdges: GraphEdge[];
    }

    const pairs: SegmentPair[] = [];
    const pairIndexByKey = new Map<number, number>();
    const nodeGradeMask = new Uint16Array(origNodeCount);
    const directNeighbors: Set<number>[] = Array.from({ length: origNodeCount }, () => new Set<number>());
    const KEY_STRIDE = 2097152; // 2^21 (>150k), keeps key < Number.MAX_SAFE_INTEGER

    for (let u = 0; u < origNodeCount; u++) {
      const edges = this.adj[u];
      if (!edges || edges.length === 0) continue;
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        const v = e.to;
        if (u === v || v < 0 || v >= origNodeCount) continue;
        const g = (e.flags & (128 | 256)) || 1;
        nodeGradeMask[u] |= g;
        nodeGradeMask[v] |= g;
        directNeighbors[u].add(v);
        directNeighbors[v].add(u);

        const a = u < v ? u : v;
        const b = u < v ? v : u;
        const key = a * KEY_STRIDE + b;
        let pIdx = pairIndexByKey.get(key);
        if (pIdx === undefined) {
          pIdx = pairs.length;
          pairIndexByKey.set(key, pIdx);
          pairs.push({ a, b, gradeMask: g, fwdEdges: [], bwdEdges: [] });
        } else {
          pairs[pIdx].gradeMask |= g;
        }
        if (u === a) {
          pairs[pIdx].fwdEdges.push(e);
        } else {
          pairs[pIdx].bwdEdges.push(e);
        }
      }
    }

    if (pairs.length === 0) return;

    const CELL_LAT = 0.0005; // ~55m
    const CELL_LON = CELL_LAT / this.cosLat;
    const PAD_LAT = 0.00005; // ~5.5m ensures <=4.5m T-junction hits single node cell
    const PAD_LON = PAD_LAT / this.cosLat;
    const spatialCells = new Map<string, number[]>();

    for (let pIdx = 0; pIdx < pairs.length; pIdx++) {
      const { a, b } = pairs[pIdx];
      const A = this.nodes[a];
      const B = this.nodes[b];
      const minLat = Math.min(A.lat, B.lat) - PAD_LAT;
      const maxLat = Math.max(A.lat, B.lat) + PAD_LAT;
      const minLon = Math.min(A.lon, B.lon) - PAD_LON;
      const maxLon = Math.max(A.lon, B.lon) + PAD_LON;
      const x0 = Math.floor(minLon / CELL_LON);
      const x1 = Math.floor(maxLon / CELL_LON);
      const y0 = Math.floor(minLat / CELL_LAT);
      const y1 = Math.floor(maxLat / CELL_LAT);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 180) continue;

      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          const cellKey = `${gx}_${gy}`;
          let list = spatialCells.get(cellKey);
          if (!list) {
            list = [];
            spatialCells.set(cellKey, list);
          }
          list.push(pIdx);
        }
      }
    }

    const mLat = 110574;
    const mLon = 111320 * this.cosLat;
    const T_THRESH_M2 = 4.5 * 4.5;
    const splitsByPair = new Map<number, { t: number; nodeId: number }[]>();
    const recordSplit = (pIdx: number, t: number, nodeId: number) => {
      let arr = splitsByPair.get(pIdx);
      if (!arr) {
        arr = [];
        splitsByPair.set(pIdx, arr);
      }
      arr.push({ t, nodeId });
    };

    // Pass 1: Snap T-junctions where node w falls within <= 4.5m of segment interior
    for (let w = 0; w < origNodeCount; w++) {
      const wGrade = nodeGradeMask[w];
      if (wGrade === 0) continue;
      const W = this.nodes[w];
      const gx = Math.floor(W.lon / CELL_LON);
      const gy = Math.floor(W.lat / CELL_LAT);
      const list = spatialCells.get(`${gx}_${gy}`);
      if (!list || list.length === 0) continue;
      const wNeighbors = directNeighbors[w];

      for (let k = 0; k < list.length; k++) {
        const pIdx = list[k];
        const pair = pairs[pIdx];
        if (w === pair.a || w === pair.b) continue;
        if ((pair.gradeMask & wGrade) === 0) continue;
        if (wNeighbors.has(pair.a) || wNeighbors.has(pair.b)) continue;

        const A = this.nodes[pair.a];
        const B = this.nodes[pair.b];
        if (
          W.lat < Math.min(A.lat, B.lat) - PAD_LAT ||
          W.lat > Math.max(A.lat, B.lat) + PAD_LAT ||
          W.lon < Math.min(A.lon, B.lon) - PAD_LON ||
          W.lon > Math.max(A.lon, B.lon) + PAD_LON
        ) {
          continue;
        }

        const dx = (B.lon - A.lon) * mLon;
        const dy = (B.lat - A.lat) * mLat;
        const len2 = dx * dx + dy * dy;
        if (len2 < 4) continue;
        const px = (W.lon - A.lon) * mLon;
        const py = (W.lat - A.lat) * mLat;
        const t = (px * dx + py * dy) / len2;
        if (t <= 0.005 || t >= 0.995) continue;
        const qx = t * dx - px;
        const qy = t * dy - py;
        if (qx * qx + qy * qy <= T_THRESH_M2) {
          recordSplit(pIdx, t, w);
        }
      }
    }

    // Pass 2: Split ground-level X-intersections (strictly !isBridge && !isTunnel on both segments)
    const IX_CELL_LAT = 0.000025; // ~2.8m deduplication for shared multi-way crossings
    const IX_CELL_LON = IX_CELL_LAT / this.cosLat;
    const ixBuckets = new Map<string, number[]>();
    const checkedPairs = new Set<number>();

    const getOrCreateIxNode = (lon: number, lat: number): number => {
      const ix = Math.floor(lon / IX_CELL_LON);
      const iy = Math.floor(lat / IX_CELL_LAT);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const cand = ixBuckets.get(`${ix + dx}_${iy + dy}`);
          if (!cand) continue;
          for (const id of cand) {
            const n = this.nodes[id];
            const dl = (n.lon - lon) * mLon;
            const dt = (n.lat - lat) * mLat;
            if (dl * dl + dt * dt <= 9) return id;
          }
        }
      }
      const id = this.nodes.length;
      this.nodes.push({
        id,
        lat: Number(lat.toFixed(6)),
        lon: Number(lon.toFixed(6)),
      });
      this.adj.push([]);
      const key = `${ix}_${iy}`;
      let arr = ixBuckets.get(key);
      if (!arr) {
        arr = [];
        ixBuckets.set(key, arr);
      }
      arr.push(id);
      return id;
    };

    for (const list of spatialCells.values()) {
      const len = Math.min(list.length, 64);
      if (len < 2) continue;
      for (let i = 0; i < len; i++) {
        const p1Idx = list[i];
        const p1 = pairs[p1Idx];
        if (p1.gradeMask !== 1) continue;
        const A1 = this.nodes[p1.a];
        const B1 = this.nodes[p1.b];
        const minLat1 = Math.min(A1.lat, B1.lat);
        const maxLat1 = Math.max(A1.lat, B1.lat);
        const minLon1 = Math.min(A1.lon, B1.lon);
        const maxLon1 = Math.max(A1.lon, B1.lon);

        for (let j = i + 1; j < len; j++) {
          const p2Idx = list[j];
          const p2 = pairs[p2Idx];
          if (p2.gradeMask !== 1) continue;
          if (p1.a === p2.a || p1.a === p2.b || p1.b === p2.a || p1.b === p2.b) continue;

          const low = p1Idx < p2Idx ? p1Idx : p2Idx;
          const high = p1Idx < p2Idx ? p2Idx : p1Idx;
          const crossKey = low * KEY_STRIDE + high;
          if (checkedPairs.has(crossKey)) continue;
          checkedPairs.add(crossKey);

          const A2 = this.nodes[p2.a];
          const B2 = this.nodes[p2.b];
          if (
            maxLat1 < Math.min(A2.lat, B2.lat) ||
            minLat1 > Math.max(A2.lat, B2.lat) ||
            maxLon1 < Math.min(A2.lon, B2.lon) ||
            minLon1 > Math.max(A2.lon, B2.lon)
          ) {
            continue;
          }

          const d1x = B1.lon - A1.lon;
          const d1y = B1.lat - A1.lat;
          const d2x = B2.lon - A2.lon;
          const d2y = B2.lat - A2.lat;
          const denom = d1x * d2y - d1y * d2x;
          if (Math.abs(denom) < 1e-13) continue;

          const rx = A2.lon - A1.lon;
          const ry = A2.lat - A1.lat;
          const t1 = (rx * d2y - ry * d2x) / denom;
          const t2 = (rx * d1y - ry * d1x) / denom;
          if (t1 <= 0.02 || t1 >= 0.98 || t2 <= 0.02 || t2 >= 0.98) continue;

          const ixLon = A1.lon + t1 * d1x;
          const ixLat = A1.lat + t1 * d1y;
          const ixNode = getOrCreateIxNode(ixLon, ixLat);
          recordSplit(p1Idx, t1, ixNode);
          recordSplit(p2Idx, t2, ixNode);
        }
      }
    }

    // Pass 3: Rebuild adjacency list cleanly with split segments
    for (let i = 0; i < this.adj.length; i++) {
      this.adj[i] = [];
    }

    const addUniqueEdge = (from: number, edge: GraphEdge) => {
      if (from === edge.to || edge.dist <= 0) return;
      const bucket = this.adj[from];
      for (let idx = 0; idx < bucket.length; idx++) {
        const existing = bucket[idx];
        if (existing.to === edge.to) {
          const newCar = (edge.flags & 64) !== 0;
          const oldCar = (existing.flags & 64) !== 0;
          if ((newCar && !oldCar) || (newCar === oldCar && edge.speedCar > existing.speedCar)) {
            bucket[idx] = edge;
          }
          return;
        }
      }
      bucket.push(edge);
    };

    for (let pIdx = 0; pIdx < pairs.length; pIdx++) {
      const pair = pairs[pIdx];
      const splits = splitsByPair.get(pIdx);
      if (!splits || splits.length === 0) {
        for (let k = 0; k < pair.fwdEdges.length; k++) {
          addUniqueEdge(pair.a, pair.fwdEdges[k]);
        }
        for (let k = 0; k < pair.bwdEdges.length; k++) {
          addUniqueEdge(pair.b, pair.bwdEdges[k]);
        }
        continue;
      }

      splits.sort((x, y) => x.t - y.t);
      const chain: number[] = [pair.a];
      for (let k = 0; k < splits.length; k++) {
        const nid = splits[k].nodeId;
        if (nid !== chain[chain.length - 1] && nid !== pair.b) {
          chain.push(nid);
        }
      }
      if (chain[chain.length - 1] !== pair.b) {
        chain.push(pair.b);
      }

      for (let k = 0; k < chain.length - 1; k++) {
        const u = chain[k];
        const v = chain[k + 1];
        const subDist = Math.max(0.5, Math.round(haversineMeters(this.nodes[u], this.nodes[v]) * 10) / 10);
        for (let j = 0; j < pair.fwdEdges.length; j++) {
          addUniqueEdge(u, { ...pair.fwdEdges[j], to: v, dist: subDist });
        }
        for (let j = 0; j < pair.bwdEdges.length; j++) {
          addUniqueEdge(v, { ...pair.bwdEdges[j], to: u, dist: subDist });
        }
      }
    }
  }

  finalize(): {
    graph: StoredRoadGraph;
    edgeCount: number;
    places: StoredPlace[];
    shields: TrafficSignItem[];
    stats: ExtractionStats;
  } {
    // Node T-junctions & same-grade intersections across vector tile seams before serializing adjacency
    this.runPlanarNoding();

    // Resolve nearest city AFTER all zoom levels & tiles were ingested so towns like Dormagen
    // are always matched before distant earlier cities like Neuss.
    for (const p of this.deferredCityPlaces) {
      const city = this.nearestCityName(p.lat, p.lon);
      p.city = city;
      const cityLower = city.toLowerCase();
      if (!p.searchTokens.includes(cityLower)) {
        p.searchTokens = `${p.searchTokens} ${cityLower}`.trim();
      }
    }

    const adjRecord: Record<number, GraphEdge[]> = {};
    let edgeCount = 0;
    for (let i = 0; i < this.adj.length; i++) {
      if (this.adj[i].length > 0) {
        adjRecord[i] = this.adj[i];
        edgeCount += this.adj[i].length;
      }
    }

    const warnings: string[] = [
      'MVT extraction produces visual-tile-derived preview routing/search data without OSM way IDs, node IDs, or turn restriction relations.',
    ];
    if (this.tilesFailedDecode > 0) {
      warnings.push(`${this.tilesFailedDecode} vector tile(s) failed to decode and were skipped.`);
    }
    if (this.droppedByCapCount > 0) {
      warnings.push(`Optional caller node limit halted enrichment on ${this.droppedByCapCount} tile(s).`);
    }
    if (this.housenumbersCount === 0) {
      warnings.push('No housenumber features were present in ingested MVT tiles; raw OSM `.osm.pbf` address extraction is required.');
    }

    const stats: ExtractionStats = {
      tilesIngested: this.tilesIngested,
      tilesFailedDecode: this.tilesFailedDecode,
      citiesCount: this.citiesCount,
      streetsCount: this.streetsCount,
      housenumbersCount: this.housenumbersCount,
      poisCount: this.poisCount,
      placesCount: this.places.length,
      nodesCount: this.nodes.length,
      edgesCount: edgeCount,
      shieldsCount: this.highwayShields.length,
      droppedByCapCount: this.droppedByCapCount,
      isMvtVisualSourceOnly: true,
      warnings,
    };

    return {
      graph: {
        regionId: this.regionId,
        bbox: this.bbox,
        nodes: this.nodes,
        adj: adjRecord,
        meta: {
          source: 'mvt-preview',
          hasWayIds: false,
          hasNodeIds: false,
          hasTurnRestrictions: false,
          restrictionCount: 0,
          relationCount: 0,
          warnings,
        },
        turnRestrictions: [],
      },
      edgeCount,
      places: this.places,
      shields: this.highwayShields,
      stats,
    };
  }
}
