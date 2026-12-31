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
  maxCount = 2000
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

export function countTilesAtZoom(bbox: BBox, z: number): number {
  const [west, south, east, north] = bbox;
  const nw = lonLatToTile(west, north, z);
  const se = lonLatToTile(east, south, z);
  return (Math.abs(se.x - nw.x) + 1) * (Math.abs(se.y - nw.y) + 1);
}

/**
 * Evenly samples a rectangular tile grid up to `maxTiles` while preserving corners & full bbox span.
 */
function sampleFullBBoxGrid(bbox: BBox, z: number, maxTiles: number): TileCoord[] {
  const [west, south, east, north] = bbox;
  const nw = lonLatToTile(west, north, z);
  const se = lonLatToTile(east, south, z);
  const x0 = Math.min(nw.x, se.x);
  const x1 = Math.max(nw.x, se.x);
  const y0 = Math.min(nw.y, se.y);
  const y1 = Math.max(nw.y, se.y);
  const cols = x1 - x0 + 1;
  const rows = y1 - y0 + 1;
  const total = cols * rows;
  if (total <= maxTiles) {
    return enumerateTiles(bbox, z, z, maxTiles);
  }
  const stride = Math.ceil(Math.sqrt(total / maxTiles));
  const out: TileCoord[] = [];
  for (let x = x0; x <= x1; x += stride) {
    for (let y = y0; y <= y1; y += stride) {
      out.push({ z, x, y });
    }
  }
  return out.slice(0, maxTiles);
}

/**
 * Plans a FULL-BBOX tile download without clipping to a tiny center square.
 *
 * Guarantees:
 * - Overview tiles (z5..z9) always cover 100% of `bbox`.
 * - Graph extraction zoom (`graphZoom`) covers 100% of `bbox` uniformly so routing
 *   connects all corners & cities inside the region.
 * - Initial detail seed covers center; after decoding base tiles' `place` layer,
 *   `expandUrbanHubTiles()` adds z12/z14 tiles across major cities in ALL quadrants.
 */
export function planBaseRegionCoverage(
  bbox: BBox,
  center: [number, number],
  zoomRange: [number, number],
  regionTier: 'country' | 'state' | 'custom',
  isPriorityState = false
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

    // Pick highest zoom whose full bbox grid is <= 180 tiles for uniform graph connectivity
    let graphZoom = minZ;
    for (let z = minZ; z <= Math.min(13, maxZ); z++) {
      if (countTilesAtZoom(bbox, z) <= 180) {
        graphZoom = z;
      }
    }

    const overviewTiles: TileCoord[] = [];
    for (let z = minZ; z < graphZoom; z++) {
      if (countTilesAtZoom(bbox, z) <= 120) {
        overviewTiles.push(...pushUnique(enumerateTiles(bbox, z, z, 120)));
      }
    }
    const graphTiles = pushUnique(enumerateTiles(bbox, graphZoom, graphZoom, 220));

    // Also include higher zoom tiles across the FULL bbox within safe tile budget
    const detailSeedTiles: TileCoord[] = [];
    let budgetLeft = Math.max(0, 380 - allPlannedTiles.length);
    for (let z = graphZoom + 1; z <= maxZ && budgetLeft > 0; z++) {
      const fullCount = countTilesAtZoom(bbox, z);
      if (fullCount <= budgetLeft) {
        detailSeedTiles.push(...pushUnique(enumerateTiles(bbox, z, z, budgetLeft)));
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

    return {
      overviewTiles,
      graphTiles,
      graphZoom,
      detailSeedTiles,
      allPlannedTiles,
    };
  }

  if (regionTier === 'state') {
    const startZ = Math.min(6, zoomRange[0]);
    const overviewTiles = pushUnique(enumerateTiles(bbox, startZ, 9, 260));

    // Choose full-state road backbone zoom: z10 for large states (NRW=121), z11/z12 for compact city-states (Berlin/Hamburg)
    let graphZoom = 10;
    if (countTilesAtZoom(bbox, 12) <= 140) {
      graphZoom = 12;
    } else if (countTilesAtZoom(bbox, 11) <= 180) {
      graphZoom = 11;
    } else if (countTilesAtZoom(bbox, 10) > 380) {
      graphZoom = 9;
    }

    const graphTiles = pushUnique(enumerateTiles(bbox, graphZoom, graphZoom, 420));

    // For states like NRW where z11 is 441 tiles, cache full z11 overview so panning & routing cover the entire state
    const z11Count = countTilesAtZoom(bbox, 11);
    const detailSeedTiles: TileCoord[] = [];
    if (graphZoom < 11) {
      if (isPriorityState || z11Count <= 520) {
        detailSeedTiles.push(...pushUnique(enumerateTiles(bbox, 11, 11, 560)));
      } else {
        detailSeedTiles.push(...pushUnique(sampleFullBBoxGrid(bbox, 11, 240)));
      }
    }

    // For priority state (NRW), seed a uniform 4x4 z12 anchor grid spanning the ENTIRE state
    // (west/east/north/south borders + Sauerland + Münsterland + OWL + Rheinland + Ruhr)
    // before urban hub discovery expands to 28 hubs.
    if (isPriorityState) {
      detailSeedTiles.push(...pushUnique(sampleFullBBoxGrid(bbox, 12, 120)));
    }

    // Seed center z12 + z14
    const [cLon, cLat] = center;
    detailSeedTiles.push(
      ...pushUnique(enumerateTiles([cLon - 0.06, cLat - 0.04, cLon + 0.06, cLat + 0.04], 12, 12, 16)),
      ...pushUnique(enumerateTiles([cLon - 0.02, cLat - 0.015, cLon + 0.02, cLat + 0.015], 14, 14, 9))
    );

    return {
      overviewTiles,
      graphTiles,
      graphZoom,
      detailSeedTiles,
      allPlannedTiles,
    };
  }

  // Country tier (e.g. Germany Full, Netherlands Full, Turkey, France, etc.)
  const startZ = Math.min(5, zoomRange[0]);
  const overviewTiles = pushUnique(enumerateTiles(bbox, startZ, 8, 280));
  const z9Count = countTilesAtZoom(bbox, 9);
  const z10Count = countTilesAtZoom(bbox, 10);

  let graphZoom = 9;
  if (z10Count <= 220) {
    graphZoom = 10;
  } else if (z9Count > 450) {
    graphZoom = 8;
  }

  const graphTiles = pushUnique(enumerateTiles(bbox, graphZoom, graphZoom, 480));
  const detailSeedTiles: TileCoord[] = [];
  if (graphZoom === 9 && z10Count <= 1050) {
    // Cache full z10 for countries up to Germany size (~999 tiles) or sampled grid for huge countries
    detailSeedTiles.push(...pushUnique(enumerateTiles(bbox, 10, 10, 1050)));
  } else if (graphZoom === 8) {
    detailSeedTiles.push(...pushUnique(sampleFullBBoxGrid(bbox, 9, 320)));
  }

  const [cLon, cLat] = center;
  detailSeedTiles.push(
    ...pushUnique(enumerateTiles([cLon - 0.08, cLat - 0.06, cLon + 0.08, cLat + 0.06], 12, 12, 16)),
    ...pushUnique(enumerateTiles([cLon - 0.02, cLat - 0.015, cLon + 0.02, cLat + 0.015], 14, 14, 9))
  );

  return {
    overviewTiles,
    graphTiles,
    graphZoom,
    detailSeedTiles,
    allPlannedTiles,
  };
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
  if (c === 'fuel' || s === 'fuel') return 'fuel';
  if (c === 'restaurant' || c === 'fast_food' || s === 'restaurant' || s === 'fast_food') return 'restaurant';
  if (c === 'cafe' || s === 'cafe') return 'cafe';
  if (c === 'parking' || s === 'parking') return 'parking';
  if (c === 'pharmacy' || s === 'pharmacy') return 'pharmacy';
  if (c === 'hospital' || s === 'hospital' || s === 'clinic' || s === 'doctors') return 'hospital';
  if (s === 'driving_school') return 'driving_school';
  if (c === 'school' || c === 'college' || s === 'school' || s === 'kindergarten' || s === 'university') return 'school';
  if (c === 'playground' || s === 'playground') return 'playground';
  if (c === 'grocery' || s === 'supermarket' || s === 'convenience' || s === 'greengrocer') return 'supermarket';
  if (c === 'hairdresser' || s === 'hairdresser' || s === 'beauty') return 'hairdresser';
  if (s === 'hotel' || s === 'motel' || c === 'lodging') return 'hotel';
  if (c === 'shop' || c === 'clothing_store' || c === 'bakery' || c === 'department_store') return 'shop';
  if (c === 'railway' || c === 'bus' || c === 'bank' || c === 'post' || c === 'attraction' || c === 'castle') return 'poi';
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
  private readonly streetPlaceCap: number;
  private readonly nodeEnrichCap: number;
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

  constructor(params: {
    regionId: string;
    regionName: string;
    bbox: BBox;
    graphZoom: number;
    regionTier: 'country' | 'state' | 'custom';
    isPriorityState?: boolean;
  }) {
    this.regionId = params.regionId;
    this.regionName = params.regionName;
    this.bbox = params.bbox;
    this.graphZoom = params.graphZoom;
    this.isPriorityState = Boolean(params.isPriorityState);
    this.includeSecondary = params.regionTier !== 'country' || params.graphZoom >= 10 || this.isPriorityState;
    this.includeMinor = params.regionTier === 'custom' || params.graphZoom >= 12;
    this.streetPlaceCap = this.isPriorityState ? 65_000 : 25_000;
    this.nodeEnrichCap = this.isPriorityState ? 340_000 : 240_000;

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
    if (list.length < 40) {
      list.push({ lon, lat, name, ref, cls });
    }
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
      return;
    }

    const { z, x, y } = coord;

    // 1. Place layer (cities, towns, villages, suburbs)
    const placeLayer = vt.layers.place;
    if (placeLayer) {
      for (let i = 0; i < placeLayer.length; i++) {
        const f = placeLayer.feature(i);
        const cls = String(f.properties.class || '').toLowerCase();
        if (!['city', 'town', 'village', 'suburb', 'borough'].includes(cls)) continue;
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

        if (cls === 'city' || cls === 'town' || cls === 'village') {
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
      }
    }

    // 2. Transportation_name layer -> named streets + highway refs/shields
    const trNameLayer = vt.layers.transportation_name;
    if (trNameLayer) {
      for (let i = 0; i < trNameLayer.length; i++) {
        const f = trNameLayer.feature(i);
        const props = f.properties as Record<string, unknown>;
        const cls = String(props.class || '').toLowerCase();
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
          if (!this.seenShieldKeys.has(shieldKey) && this.highwayShields.length < 400) {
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

        if (rawName && this.inStrictBBox(midPt.lon, midPt.lat) && this.places.length < this.streetPlaceCap) {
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
        const cls = String(props.class || '');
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
      }
    }

    // 3b. Housenumber layer (present in z14 OpenMapTiles / Protomaps tiles)
    const houseLayer = vt.layers.housenumber;
    if (houseLayer && this.places.length < this.streetPlaceCap + 12_000) {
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
          typeof props['addr:city'] === 'string' && props['addr:city'].trim()
            ? props['addr:city'].trim()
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
          ...(explicitCity ? { city: explicitCity } : {}),
          category: 'address',
          lat: Number(lat.toFixed(6)),
          lon: Number(lon.toFixed(6)),
          searchTokens: `${displayName} ${streetName} ${rawNum} ${explicitCity || ''} address`.toLowerCase().trim(),
        };
        this.places.push(addrPlace);
        if (!explicitCity) {
          this.deferredCityPlaces.push(addrPlace);
        }
      }
    }

    // 4. Transportation layer -> build connected road routing graph at `graphZoom`
    // (Also add local tertiary/minor urban links if `z > graphZoom` inside custom/hub tiles when nodes <= 260k)
    const isPrimaryGraphZoom = z === this.graphZoom;
    const allowLocalTertiary = z > this.graphZoom && z <= 12 && this.nodes.length < this.nodeEnrichCap;
    const trLayer = vt.layers.transportation;
    if (!trLayer || (!isPrimaryGraphZoom && !allowLocalTertiary)) return;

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
      const cls = String(props.class || '').toLowerCase();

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
        // Enrich secondary (for priority state like NRW), tertiary & minor in z11/z12 detail tiles
        const allowedEnrich =
          cls === 'tertiary' ||
          cls === 'minor' ||
          (this.isPriorityState && cls === 'secondary');
        if (!allowedEnrich) continue;
      }

      const speedCar = estimateMvtRoadSpeed(cls);
      const postedFwd = parseTileMaxspeed(props['maxspeed:forward'] ?? props.maxspeed);
      const postedBwd = parseTileMaxspeed(props['maxspeed:backward'] ?? props.maxspeed);
      const isFerry = cls === 'ferry';
      const isMotorway = cls === 'motorway';
      const isBridge = props.brunnel === 'bridge';
      const isTunnel = props.brunnel === 'tunnel';
      const isToll = Number(props.toll) === 1 || props.toll === 'yes';
      const isUnpaved =
        props.surface === 'unpaved' ||
        cls === 'track';
      const isPedOnly = cls === 'path' && props.subclass !== 'cycleway';
      const isBikeOnly = props.subclass === 'cycleway';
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
      const oneway = onewayVal === 1 || onewayVal === 'yes' || Number(onewayVal) === 1;
      const reverseOneway = onewayVal === -1 || onewayVal === '-1' || Number(onewayVal) === -1;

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

          const { name, ref } = this.lookupRoadName((p0.lon + p1.lon) / 2, (p0.lat + p1.lat) / 2);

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

  finalize(): {
    graph: StoredRoadGraph;
    edgeCount: number;
    places: StoredPlace[];
    shields: TrafficSignItem[];
  } {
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

    return {
      graph: {
        regionId: this.regionId,
        bbox: this.bbox,
        nodes: this.nodes,
        adj: adjRecord,
      },
      edgeCount,
      places: this.places,
      shields: this.highwayShields,
    };
  }
}
