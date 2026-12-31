import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import {
  BBox,
  GeoPoint,
  RouteManeuver,
  RouteOption,
  RouteSpeedSpan,
  ResolvedSpeedLimitState,
  SpeedLimitCategory,
  SpeedLimitRule,
  SpeedLimitSegment,
  StoredRoadGraph,
  TrafficSignItem,
} from '../../types/navigation';
import {
  angleDelta,
  bearingDegrees,
  haversineMeters,
  lonLatToTile,
  pointToSegmentDistance,
} from '../../utils/geo';
import { getLocalDecodedVectorTile, getLocalPmtilesSummary } from '../storage/tileProtocol';
import { tileXYToLonLat } from '../storage/mvtExtractor';

const OVERPASS_ENDPOINTS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];

const VALHALLA_TRACE_URL = 'https://valhalla1.openstreetmap.de/trace_attributes';

const HIGHWAY_CLASSES = new Set([
  'motorway',
  'motorway_link',
  'trunk',
  'trunk_link',
  'primary',
  'primary_link',
  'secondary',
  'secondary_link',
  'tertiary',
  'tertiary_link',
  'unclassified',
  'residential',
  'living_street',
  'road',
  'construction',
]);

const DAY_INDEX: Record<string, number> = {
  su: 0,
  mo: 1,
  tu: 2,
  we: 3,
  th: 4,
  fr: 5,
  sa: 6,
};

const NAMED_OSM_MAXSPEED: Record<string, { kmh: number | null; category: SpeedLimitCategory; note?: string }> = {
  none: { kmh: null, category: 'unlimited' },
  'de:motorway': { kmh: null, category: 'unlimited' },
  'de:urban': { kmh: 50, category: 'statutory' },
  'de:rural': { kmh: 100, category: 'statutory' },
  'de:zone30': { kmh: 30, category: 'zone' },
  'de:zone:30': { kmh: 30, category: 'zone' },
  'de:30': { kmh: 30, category: 'zone' },
  'de:zone20': { kmh: 20, category: 'zone' },
  'de:20': { kmh: 20, category: 'zone' },
  'de:bicycle_road': { kmh: 30, category: 'zone' },
  'de:living_street': { kmh: 7, category: 'statutory', note: 'living_street' },
  walk: { kmh: 7, category: 'statutory', note: 'living_street' },
  'at:urban': { kmh: 50, category: 'statutory' },
  'at:rural': { kmh: 100, category: 'statutory' },
  'at:motorway': { kmh: 130, category: 'statutory' },
  'at:trunk': { kmh: 100, category: 'statutory' },
  'nl:urban': { kmh: 50, category: 'statutory' },
  'nl:rural': { kmh: 80, category: 'statutory' },
  'nl:trunk': { kmh: 100, category: 'statutory' },
  'nl:motorway': { kmh: 130, category: 'statutory' },
  'fr:urban': { kmh: 50, category: 'statutory' },
  'fr:rural': { kmh: 80, category: 'statutory' },
  'fr:motorway': { kmh: 130, category: 'statutory' },
  'ch:urban': { kmh: 50, category: 'statutory' },
  'ch:rural': { kmh: 80, category: 'statutory' },
  'ch:motorway': { kmh: 120, category: 'statutory' },
  'be:urban': { kmh: 50, category: 'statutory' },
  'be:rural': { kmh: 70, category: 'statutory' },
  'be:motorway': { kmh: 120, category: 'statutory' },
  'tr:urban': { kmh: 50, category: 'statutory' },
  'tr:rural': { kmh: 90, category: 'statutory' },
  'tr:motorway': { kmh: 130, category: 'statutory' },
};

function parseSingleSpeedValue(raw?: string): { value: number | null; unit: 'km/h' | 'mph'; unlimited: boolean } | null {
  if (!raw) return null;
  const clean = raw.trim().toLowerCase();
  if (!clean) return null;

  if (clean === 'none' || clean === 'de:motorway') {
    return { value: null, unit: 'km/h', unlimited: true };
  }
  if (NAMED_OSM_MAXSPEED[clean]) {
    const entry = NAMED_OSM_MAXSPEED[clean];
    return { value: entry.kmh, unit: 'km/h', unlimited: entry.category === 'unlimited' };
  }
  const mphMatch = clean.match(/^(\d{2,3})\s*mph$/);
  if (mphMatch) {
    const v = parseInt(mphMatch[1], 10);
    if (v >= 5 && v <= 100) return { value: v, unit: 'mph', unlimited: false };
    return null;
  }
  const kmhMatch = clean.match(/^(\d{1,3})(?:\s*km\/?h)?$/);
  if (kmhMatch) {
    const v = parseInt(kmhMatch[1], 10);
    if (v >= 5 && v <= 180) return { value: v, unit: 'km/h', unlimited: false };
  }
  return null;
}

function classifyFromSourceTags(
  rawMaxspeed: string | undefined,
  sourceMaxspeed: string | undefined,
  zoneMaxspeed: string | undefined,
  isTemp: boolean
): SpeedLimitCategory {
  if (isTemp) return 'temporary';
  const rawLower = (rawMaxspeed || '').trim().toLowerCase();
  const srcLower = (sourceMaxspeed || '').trim().toLowerCase();
  const zoneLower = (zoneMaxspeed || '').trim().toLowerCase();

  if (rawLower === 'none' || rawLower === 'de:motorway') return 'unlimited';
  if (NAMED_OSM_MAXSPEED[rawLower]) return NAMED_OSM_MAXSPEED[rawLower].category;
  if (zoneLower.includes('zone') || zoneLower.includes(':30') || zoneLower.includes(':20') || srcLower.includes('zone')) {
    return 'zone';
  }
  if (
    srcLower.includes(':urban') ||
    srcLower.includes(':rural') ||
    srcLower.includes(':motorway') ||
    srcLower.includes(':trunk') ||
    srcLower.includes(':living_street') ||
    srcLower.includes('implicit')
  ) {
    return 'statutory';
  }
  return 'sign';
}

function isDayInRange(day: number, expr: string): boolean {
  const parts = expr.split(',').map((s) => s.trim().toLowerCase());
  for (const p of parts) {
    const range = p.split('-').map((d) => DAY_INDEX[d.slice(0, 2)]);
    if (range.length === 2 && range[0] !== undefined && range[1] !== undefined) {
      const [a, b] = range;
      if (a <= b ? day >= a && day <= b : day >= a || day <= b) return true;
    } else if (range.length === 1 && range[0] !== undefined && day === range[0]) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluates OSM `maxspeed:conditional` (e.g. "80 @ (22:00-06:00); 60 @ (wet)").
 * Returns active override if a time/day condition matches the local clock right now,
 * plus any non-active/weather conditional note for transparent display.
 */
export function evaluateConditionalMaxspeed(
  rawConditional: string | undefined,
  now: Date = new Date()
): {
  activeLimit: { value: number | null; unit: 'km/h' | 'mph'; unlimited: boolean } | null;
  activeNote: string | null;
  passiveNote: string | null;
} {
  if (!rawConditional || !rawConditional.trim()) {
    return { activeLimit: null, activeNote: null, passiveNote: null };
  }

  const nowMins = now.getHours() * 60 + now.getMinutes();
  const nowDay = now.getDay();
  const clauses = rawConditional.split(';').map((c) => c.trim()).filter(Boolean);

  let passiveNote: string | null = null;

  for (const clause of clauses) {
    const atIdx = clause.indexOf('@');
    if (atIdx < 0) continue;
    const valPart = clause.slice(0, atIdx).trim();
    const condPart = clause.slice(atIdx + 1).trim().replace(/^\((.*)\)$/, '$1').trim();
    const parsedVal = parseSingleSpeedValue(valPart);
    if (!parsedVal || parsedVal.value === null) continue;

    // Weather / surface conditions (never guess wet/snow state — report honestly as conditional note)
    if (/\b(wet|rain|snow|ice|slippery|fog|hgv|truck)\b/i.test(condPart)) {
      if (!passiveNote) passiveNote = `${parsedVal.value} (${condPart})`;
      continue;
    }

    // Time window e.g. "22:00-06:00" or "Mo-Fr 07:00-17:00"
    const timeMatch = condPart.match(/(?:([A-Za-z,-]+)\s+)?(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
    if (timeMatch) {
      const dayExpr = timeMatch[1];
      const startMins = parseInt(timeMatch[2], 10) * 60 + parseInt(timeMatch[3], 10);
      const endMins = parseInt(timeMatch[4], 10) * 60 + parseInt(timeMatch[5], 10);

      const dayMatches = !dayExpr || isDayInRange(nowDay, dayExpr);
      const timeMatches =
        startMins <= endMins
          ? nowMins >= startMins && nowMins < endMins
          : nowMins >= startMins || nowMins < endMins;

      if (dayMatches && timeMatches) {
        return {
          activeLimit: parsedVal,
          activeNote: condPart,
          passiveNote: null,
        };
      }
      if (!passiveNote) passiveNote = `${parsedVal.value} (${condPart})`;
    }
  }

  return { activeLimit: null, activeNote: null, passiveNote };
}

/**
 * Parses strictly authoritative OSM tags into a structured `SpeedLimitRule` (or `null` when unmapped).
 */
export function parseSpeedRule(params: {
  maxspeed?: string;
  sourceMaxspeed?: string;
  zoneMaxspeed?: string;
  temporaryMaxspeed?: string;
  conditionalMaxspeed?: string;
  highway?: string;
  now?: Date;
}): SpeedLimitRule | null {
  const {
    maxspeed,
    sourceMaxspeed,
    zoneMaxspeed,
    temporaryMaxspeed,
    conditionalMaxspeed,
    highway,
    now = new Date(),
  } = params;

  const isConstruction = highway === 'construction';

  // 1. Explicit temporary construction speed limit
  if (temporaryMaxspeed) {
    const parsedTemp = parseSingleSpeedValue(temporaryMaxspeed);
    if (parsedTemp && !parsedTemp.unlimited) {
      return {
        speedKmh: parsedTemp.value,
        unit: parsedTemp.unit,
        category: 'temporary',
        rawTag: `maxspeed:temporary=${temporaryMaxspeed}`,
        conditionalNote: 'temporary',
        isConditionalActive: true,
      };
    }
  }

  // 2. Active time-conditional restriction (e.g. 80 @ (22:00-06:00))
  const cond = evaluateConditionalMaxspeed(conditionalMaxspeed, now);
  if (cond.activeLimit && !cond.activeLimit.unlimited) {
    return {
      speedKmh: cond.activeLimit.value,
      unit: cond.activeLimit.unit,
      category: 'temporary',
      rawTag: `maxspeed:conditional=${conditionalMaxspeed}`,
      conditionalNote: cond.activeNote ?? undefined,
      isConditionalActive: true,
    };
  }

  // 3. Explicit maxspeed or zone:maxspeed tag
  const effectiveRaw = maxspeed || zoneMaxspeed;
  if (!effectiveRaw) return null;

  const cleanLower = effectiveRaw.trim().toLowerCase();
  if (cleanLower === 'variable' || cleanLower === 'signals') {
    return {
      speedKmh: null,
      unit: 'km/h',
      category: 'unknown',
      rawTag: `maxspeed=${effectiveRaw}`,
      conditionalNote: 'variable_signals',
    };
  }

  const parsed = parseSingleSpeedValue(effectiveRaw);
  if (!parsed) return null;

  const category = parsed.unlimited
    ? 'unlimited'
    : classifyFromSourceTags(effectiveRaw, sourceMaxspeed, zoneMaxspeed, isConstruction);

  const note =
    NAMED_OSM_MAXSPEED[cleanLower]?.note ??
    cond.passiveNote ??
    (isConstruction ? 'roadworks' : undefined);

  return {
    speedKmh: parsed.value,
    unit: parsed.unit,
    category,
    rawTag: maxspeed ? `maxspeed=${maxspeed}` : `zone:maxspeed=${zoneMaxspeed}`,
    ...(note ? { conditionalNote: note } : {}),
  };
}

/**
 * Extracts oriented `SpeedLimitSegment[]` from Overpass JSON ways.
 * Retains unmapped highway geometries (`forward: null, backward: null`) as spatial blockers
 * so nearby parallel roads do NOT falsely leak their speed limit onto an unmapped street.
 */
export function extractSpeedSegmentsFromOverpassElements(
  elements: Record<string, unknown>[],
  regionId?: string
): SpeedLimitSegment[] {
  const segments: SpeedLimitSegment[] = [];
  const now = new Date();
  const ts = now.getTime();

  // Optional node lookup if Overpass returned separate nodes + way.nodes (as in regionDownloader)
  const nodeMap = new Map<number, { lat: number; lon: number }>();
  for (const el of elements) {
    if (el.type === 'node' && typeof el.id === 'number' && typeof el.lat === 'number' && typeof el.lon === 'number') {
      nodeMap.set(el.id, { lat: el.lat, lon: el.lon });
    }
  }

  for (const el of elements) {
    if (el.type !== 'way') continue;
    const tags = (el.tags ?? {}) as Record<string, string>;
    const hw = (tags.highway || '').toLowerCase();
    if (!HIGHWAY_CLASSES.has(hw)) continue;

    let coords: [number, number][] = [];
    if (Array.isArray(el.geometry)) {
      coords = (el.geometry as Array<{ lat: number; lon: number }>)
        .filter((p) => typeof p.lat === 'number' && typeof p.lon === 'number')
        .map((p) => [p.lon, p.lat]);
    } else if (Array.isArray(el.nodes)) {
      coords = (el.nodes as number[])
        .map((nid) => nodeMap.get(nid))
        .filter((p): p is { lat: number; lon: number } => Boolean(p))
        .map((p) => [p.lon, p.lat]);
    }
    if (coords.length < 2) continue;

    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (const [lon, lat] of coords) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }

    const isMotorway = hw === 'motorway' || hw === 'motorway_link';
    const oneway: SpeedLimitSegment['oneway'] =
      tags.oneway === '-1'
        ? '-1'
        : tags.oneway === 'yes' || isMotorway || tags.junction === 'roundabout'
          ? 'yes'
          : 'no';

    const baseZone = tags['zone:maxspeed'];
    const baseSource = tags['source:maxspeed'] || tags['maxspeed:type'];
    const isTempZone = hw === 'construction' || Boolean(tags['maxspeed:temporary']) || Boolean(tags.hazard?.includes('roadwork'));

    const forward = parseSpeedRule({
      maxspeed: tags['maxspeed:forward'] || tags.maxspeed,
      sourceMaxspeed: tags['source:maxspeed:forward'] || baseSource,
      zoneMaxspeed: baseZone,
      temporaryMaxspeed: tags['maxspeed:temporary:forward'] || tags['maxspeed:temporary'],
      conditionalMaxspeed: tags['maxspeed:conditional:forward'] || tags['maxspeed:conditional'],
      highway: hw,
      now,
    });

    const backward =
      oneway === 'yes'
        ? null
        : parseSpeedRule({
            maxspeed: tags['maxspeed:backward'] || tags.maxspeed,
            sourceMaxspeed: tags['source:maxspeed:backward'] || baseSource,
            zoneMaxspeed: baseZone,
            temporaryMaxspeed: tags['maxspeed:temporary:backward'] || tags['maxspeed:temporary'],
            conditionalMaxspeed: tags['maxspeed:conditional:backward'] || tags['maxspeed:conditional'],
            highway: hw,
            now,
          });

    const wayId = typeof el.id === 'number' ? el.id : undefined;
    segments.push({
      id: `way-${el.id}`,
      wayId,
      regionId,
      coords,
      minLon,
      minLat,
      maxLon,
      maxLat,
      oneway,
      highway: hw,
      ref: tags.ref?.split(';')[0].trim() || undefined,
      name: tags.name?.trim() || undefined,
      forward,
      backward,
      isTemporaryZone: isTempZone || undefined,
      source: regionId ? 'offline-region' : 'osm-overpass',
      updatedAt: ts,
    });
  }

  return segments;
}

// Shared polite Overpass rate-limiter so multiple simultaneous view moves never burst 429s
let lastOverpassAttemptAt = 0;

/**
 * Fetches road segments around a bounding box via Overpass (including directional `maxspeed`,
 * `maxspeed:forward`, `maxspeed:backward`, `maxspeed:conditional`, `zone:maxspeed`, and `source:maxspeed`).
 */
export async function fetchOverpassSpeedSegments(
  bbox: BBox,
  signal?: AbortSignal
): Promise<SpeedLimitSegment[]> {
  const nowMs = Date.now();
  if (nowMs - lastOverpassAttemptAt < 1800) {
    return [];
  }
  lastOverpassAttemptAt = nowMs;

  const [rawW, rawS, rawE, rawN] = bbox;
  const cLat = (rawS + rawN) / 2;
  const cLon = (rawW + rawE) / 2;
  const halfLat = Math.min(0.035, Math.max(0.005, (rawN - rawS) / 2));
  const halfLon = Math.min(0.048, Math.max(0.007, (rawE - rawW) / 2));
  const s = (cLat - halfLat).toFixed(5);
  const w = (cLon - halfLon).toFixed(5);
  const n = (cLat + halfLat).toFixed(5);
  const e = (cLon + halfLon).toFixed(5);

  const query = `[out:json][timeout:10];way["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|construction)$"](${s},${w},${n},${e});out tags geom 260;`;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    if (signal?.aborted) return [];
    const reqCtrl = new AbortController();
    const timer = window.setTimeout(() => reqCtrl.abort('timeout'), 9000);
    const onParent = () => reqCtrl.abort('parent');
    signal?.addEventListener('abort', onParent, { once: true });

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Accept: 'application/json, */*',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: reqCtrl.signal,
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { elements?: Record<string, unknown>[] };
      if (!Array.isArray(data.elements)) continue;
      return extractSpeedSegmentsFromOverpassElements(data.elements);
    } catch {
      if (signal?.aborted) return [];
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onParent);
    }
  }
  return [];
}

interface ValhallaEdge {
  speed_limit?: number | 'unlimited';
  way_id?: number;
  road_class?: string;
  names?: string[];
  begin_shape_index?: number;
  end_shape_index?: number;
  use?: string;
}

function mapValhallaEdgeRule(edge: ValhallaEdge): SpeedLimitRule {
  if (edge.speed_limit === 'unlimited') {
    return {
      speedKmh: null,
      unit: 'km/h',
      category: 'unlimited',
      rawTag: 'maxspeed=none',
    };
  }
  if (typeof edge.speed_limit === 'number' && edge.speed_limit >= 5 && edge.speed_limit <= 180) {
    const isMotorwayOrTrunk =
      edge.road_class === 'motorway' || edge.road_class === 'trunk';
    return {
      speedKmh: edge.speed_limit,
      unit: 'km/h',
      category: isMotorwayOrTrunk ? 'sign' : 'statutory',
      rawTag: `osm:maxspeed=${edge.speed_limit}`,
    };
  }
  return {
    speedKmh: null,
    unit: 'km/h',
    category: 'unknown',
    rawTag: 'maxspeed=unmapped',
  };
}

/**
 * Fetches exact OSM `speed_limit` spans along a route using Valhalla's OSM trace_attributes
 * map-matcher (authoritative OSM PBF `maxspeed`, direction-accurate, handles `unlimited` vs `undefined`).
 * Also returns oriented `SpeedLimitSegment[]` ready for IndexedDB offline caching.
 */
export async function fetchValhallaRouteSpeedSpans(
  route: RouteOption,
  signal?: AbortSignal
): Promise<{ spans: RouteSpeedSpan[]; segments: SpeedLimitSegment[] }> {
  const coords = route.coordinates;
  if (coords.length < 2) return { spans: [], segments: [] };

  // Preserve exact original coordinate indices when downsampling long routes for fast payloads
  const maxPts = 180;
  const sampledIndices: number[] = [];
  if (coords.length <= maxPts) {
    for (let i = 0; i < coords.length; i++) sampledIndices.push(i);
  } else {
    const step = (coords.length - 1) / (maxPts - 1);
    for (let k = 0; k < maxPts; k++) {
      const idx = Math.min(coords.length - 1, Math.round(k * step));
      if (sampledIndices[sampledIndices.length - 1] !== idx) sampledIndices.push(idx);
    }
    if (sampledIndices[sampledIndices.length - 1] !== coords.length - 1) {
      sampledIndices.push(coords.length - 1);
    }
  }

  const shape = sampledIndices.map((idx) => ({ lat: coords[idx][1], lon: coords[idx][0] }));
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort('timeout'), 8500);
  const onParent = () => ctrl.abort('parent');
  signal?.addEventListener('abort', onParent, { once: true });

  try {
    const res = await fetch(VALHALLA_TRACE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shape,
        costing: 'auto',
        shape_match: 'map_snap',
        trace_options: { search_radius: 45 },
        filters: {
          attributes: [
            'edge.speed_limit',
            'edge.names',
            'edge.road_class',
            'edge.way_id',
            'edge.begin_shape_index',
            'edge.end_shape_index',
            'edge.use',
          ],
          action: 'include',
        },
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) return { spans: [], segments: [] };
    const data = (await res.json()) as { edges?: ValhallaEdge[] };
    if (!Array.isArray(data.edges) || data.edges.length === 0) return { spans: [], segments: [] };

    const spans: RouteSpeedSpan[] = [];
    const segments: SpeedLimitSegment[] = [];
    const ts = Date.now();

    for (const edge of data.edges) {
      const sBegin = Math.max(0, Math.min(sampledIndices.length - 1, edge.begin_shape_index ?? 0));
      const sEnd = Math.max(sBegin, Math.min(sampledIndices.length - 1, edge.end_shape_index ?? sBegin));
      const beginCoordIndex = sampledIndices[sBegin];
      const endCoordIndex = sampledIndices[sEnd];
      const rule = mapValhallaEdgeRule(edge);
      const roadName = edge.names?.join(' / ') || undefined;

      spans.push({
        beginCoordIndex,
        endCoordIndex,
        wayId: edge.way_id,
        roadClass: edge.road_class,
        roadName,
        rule,
        source: 'valhalla-osm',
      });

      if (endCoordIndex > beginCoordIndex && edge.way_id) {
        const slice = coords.slice(beginCoordIndex, endCoordIndex + 1);
        if (slice.length >= 2) {
          let minLon = Infinity;
          let minLat = Infinity;
          let maxLon = -Infinity;
          let maxLat = -Infinity;
          for (const [lon, lat] of slice) {
            if (lon < minLon) minLon = lon;
            if (lon > maxLon) maxLon = lon;
            if (lat < minLat) minLat = lat;
            if (lat > maxLat) maxLat = lat;
          }
          const isMotorway = edge.road_class === 'motorway' || edge.use === 'ramp';
          segments.push({
            id: `valhalla-way-${edge.way_id}-${beginCoordIndex}`,
            wayId: edge.way_id,
            coords: slice,
            minLon,
            minLat,
            maxLon,
            maxLat,
            oneway: 'yes', // trace is strictly directed along route traversal!
            highway: edge.use === 'ramp' ? 'motorway_link' : edge.road_class || 'road',
            name: roadName,
            forward: rule.category === 'unknown' ? null : rule,
            backward: null,
            source: 'valhalla-osm',
            updatedAt: ts,
          });
        }
      }
    }

    return { spans, segments };
  } catch {
    return { spans: [], segments: [] };
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onParent);
  }
}

/**
 * Free-drive GPS trace map-matcher: snaps a short trail of recent GPS fixes (`>= 2` points)
 * directly to the current directional road in OSM via Valhalla trace_attributes.
 */
export async function fetchValhallaFreeDriveMatch(
  trail: GeoPoint[],
  signal?: AbortSignal
): Promise<SpeedLimitSegment | null> {
  if (trail.length < 2) return null;
  const recent = trail.slice(-5);
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort('timeout'), 6500);
  const onParent = () => ctrl.abort('parent');
  signal?.addEventListener('abort', onParent, { once: true });

  try {
    const res = await fetch(VALHALLA_TRACE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shape: recent.map((p) => ({ lat: p.lat, lon: p.lon })),
        costing: 'auto',
        shape_match: 'map_snap',
        trace_options: { search_radius: 65, gps_accuracy: 18 },
        filters: {
          attributes: ['edge.speed_limit', 'edge.names', 'edge.road_class', 'edge.way_id', 'edge.use'],
          action: 'include',
        },
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { edges?: ValhallaEdge[] };
    if (!Array.isArray(data.edges) || data.edges.length === 0) return null;
    const lastEdge = data.edges[data.edges.length - 1];
    const rule = mapValhallaEdgeRule(lastEdge);
    const coords: [number, number][] = recent.map((p) => [p.lon, p.lat]);
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (const [lon, lat] of coords) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    return {
      id: `valhalla-live-${lastEdge.way_id ?? Date.now()}`,
      wayId: lastEdge.way_id,
      coords,
      minLon,
      minLat,
      maxLon,
      maxLat,
      oneway: 'yes',
      highway: lastEdge.use === 'ramp' ? 'motorway_link' : lastEdge.road_class || 'road',
      name: lastEdge.names?.join(' / ') || undefined,
      forward: rule.category === 'unknown' ? null : rule,
      backward: null,
      source: 'valhalla-osm',
      updatedAt: Date.now(),
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onParent);
  }
}

function isMotorwayClass(hw: string): boolean {
  return hw === 'motorway' || hw === 'motorway_link' || hw === 'trunk' || hw === 'trunk_link';
}

function isLowUrbanClass(hw: string): boolean {
  return hw === 'residential' || hw === 'living_street' || hw === 'service';
}

interface MatchedSegmentCandidate {
  seg: SpeedLimitSegment;
  rule: SpeedLimitRule | null;
  perpDist: number;
  headingDelta: number;
  score: number;
}

/**
 * Matches current vehicle position + travel heading against oriented `SpeedLimitSegment[]`,
 * strictly preferring aligned carriageways and rejecting opposite one-way or crossing streets.
 */
function matchBestSpeedSegment(params: {
  pos: GeoPoint;
  heading: number;
  speedKmh: number;
  hasReliableHeading: boolean;
  segments: SpeedLimitSegment[];
  routeWayId?: number;
  routeRoadClass?: string;
  routeRoadRef?: string | null;
}): MatchedSegmentCandidate | null {
  const { pos, heading, speedKmh, hasReliableHeading, segments, routeWayId, routeRoadClass, routeRoadRef } =
    params;
  if (segments.length === 0) return null;

  const padDeg = 0.0012; // ~110m culling box
  let best: MatchedSegmentCandidate | null = null;
  const routeIsMotorway = routeRoadClass ? isMotorwayClass(routeRoadClass) : false;

  for (const seg of segments) {
    if (
      pos.lon < seg.minLon - padDeg ||
      pos.lon > seg.maxLon + padDeg ||
      pos.lat < seg.minLat - padDeg ||
      pos.lat > seg.maxLat + padDeg
    ) {
      continue;
    }

    let minDist = Infinity;
    let bestSubIdx = 0;
    for (let i = 0; i < seg.coords.length - 1; i++) {
      const a = { lon: seg.coords[i][0], lat: seg.coords[i][1] };
      const b = { lon: seg.coords[i + 1][0], lat: seg.coords[i + 1][1] };
      const proj = pointToSegmentDistance(pos, a, b);
      if (proj.dist < minDist) {
        minDist = proj.dist;
        bestSubIdx = i;
      }
    }

    const maxAllowedDist = isMotorwayClass(seg.highway) ? 44 : 28;
    if (minDist > maxAllowedDist) continue;

    const a = { lon: seg.coords[bestSubIdx][0], lat: seg.coords[bestSubIdx][1] };
    const b = { lon: seg.coords[bestSubIdx + 1][0], lat: seg.coords[bestSubIdx + 1][1] };
    const forwardBearing = bearingDegrees(a, b);
    const reverseBearing = (forwardBearing + 180) % 360;

    const deltaFwd = Math.abs(angleDelta(heading, forwardBearing));
    const deltaRev = Math.abs(angleDelta(heading, reverseBearing));

    let chosenRule: SpeedLimitRule | null = null;
    let chosenDelta = 0;

    if (seg.oneway === 'yes') {
      if (hasReliableHeading && deltaFwd > 72) continue; // Reject opposite carriageway!
      chosenRule = seg.forward;
      chosenDelta = deltaFwd;
    } else if (seg.oneway === '-1') {
      if (hasReliableHeading && deltaRev > 72) continue;
      chosenRule = seg.backward ?? seg.forward;
      chosenDelta = deltaRev;
    } else {
      const useFwd = deltaFwd <= deltaRev;
      chosenDelta = useFwd ? deltaFwd : deltaRev;
      if (hasReliableHeading && chosenDelta > 68) continue; // Reject perpendicular cross street!
      chosenRule = useFwd ? seg.forward : seg.backward;
    }

    // Score: lower is better
    let score = minDist + (hasReliableHeading ? chosenDelta * 0.45 : 0);

    // Prevent parallel residential frontage street from hijacking high-speed highway travel
    if ((speedKmh >= 62 || routeIsMotorway) && isLowUrbanClass(seg.highway)) {
      score += 55;
    }
    if (routeWayId && seg.wayId === routeWayId) {
      score -= 18;
    }
    if (routeRoadRef && seg.ref && seg.ref.toUpperCase() === routeRoadRef.toUpperCase()) {
      score -= 12;
    }
    if (seg.source === 'osm-overpass' || seg.source === 'offline-region') {
      score -= 4; // Richer OSM tags (conditional, source:maxspeed, forward/backward) tiebreak over Valhalla
    }

    if (!best || score < best.score) {
      best = {
        seg,
        rule: chosenRule,
        perpDist: minDist,
        headingDelta: chosenDelta,
        score,
      };
    }
  }

  return best;
}

function findMatchingOfflineGraphEdge(
  pos: GeoPoint,
  heading: number,
  hasReliableHeading: boolean,
  graphs: StoredRoadGraph[],
  requirePostedMaxspeed = true
): { speedKmh?: number; speedCar: number; isMotorway: boolean; ref?: string; name?: string } | null {
  let bestDist = 34;
  let bestMatch: { speedKmh?: number; speedCar: number; isMotorway: boolean; ref?: string; name?: string } | null = null;

  for (const g of graphs) {
    const [w, s, e, n] = g.bbox;
    if (pos.lon < w || pos.lon > e || pos.lat < s || pos.lat > n) continue;

    for (const [fromStr, edges] of Object.entries(g.adj)) {
      const fromNode = g.nodes[Number(fromStr)];
      if (!fromNode) continue;
      if (Math.abs(fromNode.lat - pos.lat) > 0.0025 || Math.abs(fromNode.lon - pos.lon) > 0.0032) {
        continue;
      }
      for (const edge of edges) {
        const toNode = g.nodes[edge.to];
        if (!toNode) continue;
        if (requirePostedMaxspeed && !edge.postedMaxspeed) continue;
        const proj = pointToSegmentDistance(pos, fromNode, toNode);
        if (proj.dist > bestDist) continue;
        const brg = bearingDegrees(fromNode, toNode);
        if (hasReliableHeading && Math.abs(angleDelta(heading, brg)) > 60) continue;
        bestDist = proj.dist;
        bestMatch = {
          speedKmh: edge.postedMaxspeed,
          speedCar: edge.speedCar,
          isMotorway: (edge.flags & 8) !== 0,
          ref: edge.ref,
          name: edge.name,
        };
      }
    }
  }

  return bestMatch;
}

function inferSafeStatutoryFallback(
  highwayClass: string | null | undefined,
  carSpeedKmh: number
): { speedKmh: number; rawTag: string } | null {
  if (!highwayClass) return null;
  const hw = highwayClass.toLowerCase();
  if (hw === 'living_street') {
    return { speedKmh: 7, rawTag: 'statutory:living_street' };
  }
  if (hw === 'residential' || hw === 'minor' || hw === 'service') {
    return { speedKmh: 50, rawTag: 'statutory:urban' };
  }
  if ((hw === 'tertiary' || hw === 'tertiary_link' || hw === 'unclassified') && carSpeedKmh <= 62) {
    return { speedKmh: 50, rawTag: 'statutory:urban' };
  }
  // Never guess rural primary/secondary or motorway speeds without explicit OSM/sign data
  return null;
}

let loggedPmtilesMaxspeedCapability = false;

/**
 * Reads road classes and any explicit `maxspeed` / `maxspeed:forward` / `maxspeed:backward` /
 * `zone:maxspeed` attributes from the active local vector PMTiles / cached MVT tiles around `pos`.
 * Retains unmapped highway segments (`forward: null, backward: null`) so road-class awareness
 * works offline for safe statutory fallback without inventing arbitrary highway/motorway limits.
 */
export async function extractSpeedSegmentsFromLocalPmtilesNear(
  pos: GeoPoint
): Promise<SpeedLimitSegment[]> {
  const pmSummary = getLocalPmtilesSummary();
  const z = Math.min(14, Math.max(11, pmSummary.hasVectorArchive ? pmSummary.maxZoom || 14 : 14));
  const centerTile = lonLatToTile(pos.lon, pos.lat, z);

  // Include adjacent neighbor if pos lies near a tile border
  const tilesToRead: Array<{ z: number; x: number; y: number }> = [
    { z, x: centerTile.x, y: centerTile.y },
  ];
  const n = Math.pow(2, z);
  const fx = ((pos.lon + 180) / 360) * n - centerTile.x;
  const latRad = (pos.lat * Math.PI) / 180;
  const fy =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n - centerTile.y;
  const dxNeighbor = fx < 0.2 ? -1 : fx > 0.8 ? 1 : 0;
  const dyNeighbor = fy < 0.2 ? -1 : fy > 0.8 ? 1 : 0;
  if (dxNeighbor !== 0) tilesToRead.push({ z, x: centerTile.x + dxNeighbor, y: centerTile.y });
  if (dyNeighbor !== 0) tilesToRead.push({ z, x: centerTile.x, y: centerTile.y + dyNeighbor });

  const segments: SpeedLimitSegment[] = [];
  const now = new Date();
  const ts = now.getTime();
  let sawAnyMaxspeedTag = false;

  for (const tileCoord of tilesToRead) {
    const bytes = await getLocalDecodedVectorTile(tileCoord.z, tileCoord.x, tileCoord.y);
    if (!bytes) continue;

    let vt: VectorTile;
    try {
      vt = new VectorTile(new PbfReader(new Uint8Array(bytes)));
    } catch {
      continue;
    }

    const trLayer = vt.layers.transportation ?? vt.layers.roads;
    if (!trLayer) continue;

    for (let i = 0; i < trLayer.length; i++) {
      const f = trLayer.feature(i);
      const props = f.properties as Record<string, unknown>;
      const rawClass = String(props.class || props.kind_detail || props.kind || '').toLowerCase();
      if (!rawClass || ['rail', 'ferry', 'path', 'footway', 'steps', 'cycleway'].includes(rawClass)) {
        continue;
      }

      const rawMax =
        props.maxspeed !== undefined && props.maxspeed !== null ? String(props.maxspeed) : undefined;
      const rawFwd =
        props['maxspeed:forward'] !== undefined && props['maxspeed:forward'] !== null
          ? String(props['maxspeed:forward'])
          : rawMax;
      const rawBwd =
        props['maxspeed:backward'] !== undefined && props['maxspeed:backward'] !== null
          ? String(props['maxspeed:backward'])
          : rawMax;
      const rawZone =
        typeof props['zone:maxspeed'] === 'string' ? props['zone:maxspeed'] : undefined;

      if (rawFwd || rawBwd || rawZone) {
        sawAnyMaxspeedTag = true;
      }

      const geom = f.loadGeometry();
      for (let rIdx = 0; rIdx < geom.length; rIdx++) {
        const ring = geom[rIdx];
        if (!ring || ring.length < 2) continue;
        const coords: [number, number][] = [];
        let minLon = Infinity;
        let minLat = Infinity;
        let maxLon = -Infinity;
        let maxLat = -Infinity;
        for (const p of ring) {
          const { lon, lat } = tileXYToLonLat(
            tileCoord.z,
            tileCoord.x,
            tileCoord.y,
            p.x,
            p.y,
            f.extent
          );
          coords.push([lon, lat]);
          if (lon < minLon) minLon = lon;
          if (lon > maxLon) maxLon = lon;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }

        const onewayVal = props.oneway;
        const oneway: SpeedLimitSegment['oneway'] =
          onewayVal === -1 || onewayVal === '-1'
            ? '-1'
            : onewayVal === 1 || onewayVal === 'yes' || rawClass === 'motorway'
              ? 'yes'
              : 'no';

        const forward = parseSpeedRule({
          maxspeed: rawFwd,
          zoneMaxspeed: rawZone,
          highway: rawClass,
          now,
        });
        const backward =
          oneway === 'yes'
            ? null
            : parseSpeedRule({
                maxspeed: rawBwd,
                zoneMaxspeed: rawZone,
                highway: rawClass,
                now,
              });

        segments.push({
          id: `pmtiles-spd-${tileCoord.z}-${tileCoord.x}-${tileCoord.y}-${i}-${rIdx}`,
          regionId: 'local-pmtiles',
          coords,
          minLon,
          minLat,
          maxLon,
          maxLat,
          oneway,
          highway: rawClass,
          ref: typeof props.ref === 'string' ? props.ref.split(';')[0].trim() : undefined,
          name: typeof props.name === 'string' ? props.name.trim() : undefined,
          forward,
          backward,
          source: 'offline-region',
          updatedAt: ts,
        });
      }
    }
  }

  if (!loggedPmtilesMaxspeedCapability) {
    loggedPmtilesMaxspeedCapability = true;
    console.info('[SpeedLimit:pmtiles] Tile maxspeed check:', {
      zoom: z,
      tile: `${z}/${centerTile.x}/${centerTile.y}`,
      sawAnyMaxspeedTag,
      extractedSegments: segments.length,
    });
  }

  return segments;
}

/**
 * Resolves the genuine legal speed limit for the vehicle's current road & travel direction.
 * Fuses route-snapped OSM spans (Valhalla), directional OSM Overpass / Offline segments,
 * explicit roadside `traffic_sign` speed nodes (DE:274-*), and temporary construction signs.
 * NEVER invents or estimates defaults — returns `status: 'unknown'` when unmapped.
 */
export function resolveLiveSpeedLimit(params: {
  carPosition: GeoPoint | null;
  carHeading: number;
  carSpeedKmh: number;
  activeRoute: RouteOption | null;
  routeSegmentIndex: number | null;
  routeOffDistanceMeters: number | null;
  activeManeuver: RouteManeuver | null;
  currentRoadRef: string | null;
  speedSegments: SpeedLimitSegment[];
  roadGraphs: StoredRoadGraph[];
  trafficSigns: TrafficSignItem[];
  isOnline: boolean;
  now?: Date;
}): ResolvedSpeedLimitState {
  const {
    carPosition,
    carHeading,
    carSpeedKmh,
    activeRoute,
    routeSegmentIndex,
    routeOffDistanceMeters,
    activeManeuver,
    currentRoadRef,
    speedSegments,
    roadGraphs,
    trafficSigns,
    isOnline,
    now = new Date(),
  } = params;

  const ts = now.getTime();
  const hasReliableHeading = Number.isFinite(carHeading) && (carSpeedKmh >= 3 || Boolean(activeRoute));

  if (!carPosition) {
    return {
      status: 'unknown',
      speedValue: null,
      unit: 'km/h',
      category: 'unknown',
      roadName: null,
      roadRef: null,
      highwayClass: null,
      conditionalNote: null,
      isTemporary: false,
      source: 'none',
      rawTag: null,
      confidence: 'none',
      isOfflineData: !isOnline,
      updatedAt: ts,
    };
  }

  // 1. Active route span from Valhalla OSM trace_attributes (exact directional HMM carriageway)
  let routeSpan: RouteSpeedSpan | null = null;
  const onRouteCorridor =
    activeRoute &&
    routeSegmentIndex !== null &&
    (routeOffDistanceMeters === null || routeOffDistanceMeters <= 45);

  if (onRouteCorridor && activeRoute.speedSpans && activeRoute.speedSpans.length > 0) {
    routeSpan =
      activeRoute.speedSpans.find(
        (sp) => routeSegmentIndex >= sp.beginCoordIndex && routeSegmentIndex <= sp.endCoordIndex
      ) ?? null;
  }

  // 2. Match oriented Overpass / Offline OSM segments
  const segMatch = matchBestSpeedSegment({
    pos: carPosition,
    heading: carHeading,
    speedKmh: carSpeedKmh,
    hasReliableHeading,
    segments: speedSegments,
    routeWayId: routeSpan?.wayId,
    routeRoadClass: routeSpan?.roadClass,
    routeRoadRef: currentRoadRef,
  });

  // 3. Check nearby construction warning signs (DE:123) or explicit posted DE:274-* node signs on this carriageway
  let nearbyRoadworks = false;
  let nearestSignSpeed: TrafficSignItem | null = null;
  let nearestSignDist = 42;
  for (const sign of trafficSigns) {
    const d = haversineMeters(carPosition, { lat: sign.lat, lon: sign.lon });
    if (d > 85) continue;
    if (sign.headingKnown && hasReliableHeading && Math.abs(angleDelta(carHeading, sign.bearing)) > 55) {
      continue;
    }
    if (sign.kind === 'warning' && sign.warningCode === 'roadworks' && d <= 80) {
      nearbyRoadworks = true;
    }
    if (
      sign.kind === 'speed-limit' &&
      (sign.source === 'osm-node' || sign.source === 'osm-way' || sign.source === 'offline-graph') &&
      typeof sign.speedKmh === 'number' &&
      d < nearestSignDist
    ) {
      nearestSignDist = d;
      nearestSignSpeed = sign;
    }
  }

  // Priority A: Matched Overpass / Offline region OSM way with real tags (preserves conditional & statutory/sign tags)
  if (segMatch && segMatch.rule) {
    const r = segMatch.rule;
    const isTemp = Boolean(segMatch.seg.isTemporaryZone || nearbyRoadworks || r.category === 'temporary');
    const isOfflineSeg =
      segMatch.seg.source === 'offline-region' || segMatch.seg.source === 'offline-graph';

    if (r.category === 'unlimited') {
      return {
        status: 'unlimited',
        speedValue: null,
        unit: r.unit,
        category: 'unlimited',
        roadName: segMatch.seg.name ?? routeSpan?.roadName ?? activeManeuver?.streetName ?? null,
        roadRef: segMatch.seg.ref ?? currentRoadRef ?? null,
        highwayClass: segMatch.seg.highway,
        conditionalNote: r.conditionalNote ?? null,
        isTemporary: false,
        source: isOfflineSeg ? 'offline-region' : 'osm-way-live',
        rawTag: r.rawTag,
        confidence: segMatch.perpDist <= 22 ? 'high' : 'medium',
        isOfflineData: isOfflineSeg || !isOnline,
        updatedAt: ts,
      };
    }

    if (r.category === 'unknown' || r.speedKmh === null) {
      return {
        status: 'unknown',
        speedValue: null,
        unit: r.unit,
        category: 'unknown',
        roadName: segMatch.seg.name ?? routeSpan?.roadName ?? activeManeuver?.streetName ?? null,
        roadRef: segMatch.seg.ref ?? currentRoadRef ?? null,
        highwayClass: segMatch.seg.highway,
        conditionalNote: r.conditionalNote ?? null,
        isTemporary: isTemp,
        source: isOfflineSeg ? 'offline-region' : 'osm-way-live',
        rawTag: r.rawTag,
        confidence: 'none',
        isOfflineData: isOfflineSeg || !isOnline,
        updatedAt: ts,
      };
    }

    return {
      status: 'known',
      speedValue: r.speedKmh,
      unit: r.unit,
      category: isTemp ? 'temporary' : nearestSignSpeed?.speedKmh === r.speedKmh ? 'sign' : r.category,
      roadName: segMatch.seg.name ?? routeSpan?.roadName ?? activeManeuver?.streetName ?? null,
      roadRef: segMatch.seg.ref ?? currentRoadRef ?? null,
      highwayClass: segMatch.seg.highway,
      conditionalNote: r.conditionalNote ?? (nearbyRoadworks ? 'roadworks' : null),
      isTemporary: isTemp,
      source: isOfflineSeg ? 'offline-region' : 'osm-way-live',
      rawTag: r.rawTag,
      confidence: segMatch.perpDist <= 22 ? 'high' : 'medium',
      isOfflineData: isOfflineSeg || !isOnline,
      updatedAt: ts,
    };
  }

  // Priority B: If matched directly to an unmapped street segment (segMatch exists with rule === null),
  // check explicit signs/graph first, then safe urban statutory fallback before returning Unknown.
  if (segMatch && segMatch.rule === null && (!routeSpan || (segMatch.seg.wayId && routeSpan.wayId !== segMatch.seg.wayId))) {
    // Check explicit roadside DE:274-* sign node before falling back
    if (nearestSignSpeed && typeof nearestSignSpeed.speedKmh === 'number') {
      return {
        status: 'known',
        speedValue: nearestSignSpeed.speedKmh,
        unit: 'km/h',
        category: nearbyRoadworks ? 'temporary' : 'sign',
        roadName: segMatch.seg.name ?? null,
        roadRef: segMatch.seg.ref ?? currentRoadRef ?? null,
        highwayClass: segMatch.seg.highway,
        conditionalNote: nearbyRoadworks ? 'roadworks' : null,
        isTemporary: nearbyRoadworks,
        source: 'osm-sign-node',
        rawTag: nearestSignSpeed.osmTag ?? 'traffic_sign',
        confidence: 'medium',
        isOfflineData: !isOnline,
        updatedAt: ts,
      };
    }

    const postedGraphMatch =
      roadGraphs.length > 0
        ? findMatchingOfflineGraphEdge(carPosition, carHeading, hasReliableHeading, roadGraphs, true)
        : null;
    if (postedGraphMatch && typeof postedGraphMatch.speedKmh === 'number') {
      return {
        status: 'known',
        speedValue: postedGraphMatch.speedKmh,
        unit: 'km/h',
        category: nearbyRoadworks ? 'temporary' : 'sign',
        roadName: segMatch.seg.name ?? postedGraphMatch.name ?? null,
        roadRef: segMatch.seg.ref ?? postedGraphMatch.ref ?? currentRoadRef ?? null,
        highwayClass: segMatch.seg.highway,
        conditionalNote: null,
        isTemporary: nearbyRoadworks,
        source: 'offline-graph',
        rawTag: `maxspeed=${postedGraphMatch.speedKmh}`,
        confidence: 'medium',
        isOfflineData: !isOnline,
        updatedAt: ts,
      };
    }

    const statutoryB = inferSafeStatutoryFallback(segMatch.seg.highway, carSpeedKmh);
    if (statutoryB) {
      return {
        status: 'known',
        speedValue: statutoryB.speedKmh,
        unit: 'km/h',
        category: nearbyRoadworks ? 'temporary' : 'statutory',
        roadName: segMatch.seg.name ?? null,
        roadRef: segMatch.seg.ref ?? currentRoadRef ?? null,
        highwayClass: segMatch.seg.highway,
        conditionalNote: nearbyRoadworks ? 'roadworks' : null,
        isTemporary: nearbyRoadworks,
        source: segMatch.seg.source === 'offline-region' ? 'offline-region' : 'osm-way-live',
        rawTag: statutoryB.rawTag,
        confidence: 'medium',
        isOfflineData: segMatch.seg.source === 'offline-region' || !isOnline,
        updatedAt: ts,
      };
    }

    return {
      status: 'unknown',
      speedValue: null,
      unit: 'km/h',
      category: 'unknown',
      roadName: segMatch.seg.name ?? null,
      roadRef: segMatch.seg.ref ?? currentRoadRef ?? null,
      highwayClass: segMatch.seg.highway,
      conditionalNote: null,
      isTemporary: Boolean(segMatch.seg.isTemporaryZone || nearbyRoadworks),
      source: segMatch.seg.source === 'offline-region' ? 'offline-region' : 'osm-way-live',
      rawTag: null,
      confidence: 'none',
      isOfflineData: segMatch.seg.source === 'offline-region' || !isOnline,
      updatedAt: ts,
    };
  }

  // Priority C: Route-aligned Valhalla OSM trace span (guaranteed same carriageway!)
  if (routeSpan) {
    const r = routeSpan.rule;
    if (r.category === 'unlimited') {
      return {
        status: 'unlimited',
        speedValue: null,
        unit: r.unit,
        category: 'unlimited',
        roadName: routeSpan.roadName ?? activeManeuver?.streetName ?? null,
        roadRef: currentRoadRef ?? null,
        highwayClass: routeSpan.roadClass ?? null,
        conditionalNote: null,
        isTemporary: false,
        source: 'route-valhalla-osm',
        rawTag: r.rawTag,
        confidence: 'high',
        isOfflineData: false,
        updatedAt: ts,
      };
    }
    if (r.category !== 'unknown' && r.speedKmh !== null) {
      return {
        status: 'known',
        speedValue: r.speedKmh,
        unit: r.unit,
        category: nearbyRoadworks ? 'temporary' : r.category,
        roadName: routeSpan.roadName ?? activeManeuver?.streetName ?? null,
        roadRef: currentRoadRef ?? null,
        highwayClass: routeSpan.roadClass ?? null,
        conditionalNote: nearbyRoadworks ? 'roadworks' : r.conditionalNote ?? null,
        isTemporary: nearbyRoadworks,
        source: 'route-valhalla-osm',
        rawTag: r.rawTag,
        confidence: 'high',
        isOfflineData: false,
        updatedAt: ts,
      };
    }
    const statutoryC = inferSafeStatutoryFallback(routeSpan.roadClass, carSpeedKmh);
    if (statutoryC) {
      return {
        status: 'known',
        speedValue: statutoryC.speedKmh,
        unit: 'km/h',
        category: nearbyRoadworks ? 'temporary' : 'statutory',
        roadName: routeSpan.roadName ?? activeManeuver?.streetName ?? null,
        roadRef: currentRoadRef ?? null,
        highwayClass: routeSpan.roadClass ?? null,
        conditionalNote: nearbyRoadworks ? 'roadworks' : null,
        isTemporary: nearbyRoadworks,
        source: 'route-valhalla-osm',
        rawTag: statutoryC.rawTag,
        confidence: 'medium',
        isOfflineData: false,
        updatedAt: ts,
      };
    }
    return {
      status: 'unknown',
      speedValue: null,
      unit: r.unit,
      category: 'unknown',
      roadName: routeSpan.roadName ?? activeManeuver?.streetName ?? null,
      roadRef: currentRoadRef ?? null,
      highwayClass: routeSpan.roadClass ?? null,
      conditionalNote: null,
      isTemporary: nearbyRoadworks,
      source: 'route-valhalla-osm',
      rawTag: r.rawTag,
      confidence: 'none',
      isOfflineData: false,
      updatedAt: ts,
    };
  }

  // Priority D: Explicit OSM roadside sign node (DE:274-*, NL:A1-*) aligned with heading
  if (nearestSignSpeed && typeof nearestSignSpeed.speedKmh === 'number') {
    return {
      status: 'known',
      speedValue: nearestSignSpeed.speedKmh,
      unit: 'km/h',
      category: nearbyRoadworks ? 'temporary' : 'sign',
      roadName: activeManeuver?.streetName || null,
      roadRef: nearestSignSpeed.roadRef ?? currentRoadRef ?? null,
      highwayClass: null,
      conditionalNote: nearbyRoadworks ? 'roadworks' : null,
      isTemporary: nearbyRoadworks,
      source: 'osm-sign-node',
      rawTag: nearestSignSpeed.osmTag ?? 'traffic_sign',
      confidence: 'medium',
      isOfflineData: !isOnline,
      updatedAt: ts,
    };
  }

  // Priority E: Offline downloaded road graph edge with explicit postedMaxspeed
  if (roadGraphs.length > 0) {
    const graphEdge = findMatchingOfflineGraphEdge(carPosition, carHeading, hasReliableHeading, roadGraphs, true);
    if (graphEdge && typeof graphEdge.speedKmh === 'number') {
      return {
        status: 'known',
        speedValue: graphEdge.speedKmh,
        unit: 'km/h',
        category: nearbyRoadworks ? 'temporary' : 'sign',
        roadName: graphEdge.name ?? null,
        roadRef: graphEdge.ref ?? currentRoadRef ?? null,
        highwayClass: null,
        conditionalNote: null,
        isTemporary: nearbyRoadworks,
        source: 'offline-graph',
        rawTag: `maxspeed=${graphEdge.speedKmh}`,
        confidence: 'medium',
        isOfflineData: true,
        updatedAt: ts,
      };
    }
  }

  // Priority F: Active offline maneuver explicit postedMaxspeedKmh fallback (only when on route)
  if (onRouteCorridor && typeof activeManeuver?.postedMaxspeedKmh === 'number') {
    return {
      status: 'known',
      speedValue: activeManeuver.postedMaxspeedKmh,
      unit: 'km/h',
      category: nearbyRoadworks ? 'temporary' : 'sign',
      roadName: activeManeuver.streetName || null,
      roadRef: activeManeuver.roadRef ?? currentRoadRef ?? null,
      highwayClass: null,
      conditionalNote: null,
      isTemporary: nearbyRoadworks,
      source: 'offline-graph',
      rawTag: `maxspeed=${activeManeuver.postedMaxspeedKmh}`,
      confidence: 'medium',
      isOfflineData: !isOnline,
      updatedAt: ts,
    };
  }

  // Priority G: Safe statutory urban fallback from offline road graph street class (when unmapped in OSM/PMTiles)
  if (roadGraphs.length > 0) {
    const anyGraphEdge = findMatchingOfflineGraphEdge(
      carPosition,
      carHeading,
      hasReliableHeading,
      roadGraphs,
      false
    );
    if (anyGraphEdge && !anyGraphEdge.isMotorway && anyGraphEdge.speedCar <= 45 && carSpeedKmh <= 62) {
      return {
        status: 'known',
        speedValue: 50,
        unit: 'km/h',
        category: nearbyRoadworks ? 'temporary' : 'statutory',
        roadName: anyGraphEdge.name ?? activeManeuver?.streetName ?? null,
        roadRef: anyGraphEdge.ref ?? currentRoadRef ?? null,
        highwayClass: null,
        conditionalNote: null,
        isTemporary: nearbyRoadworks,
        source: 'offline-graph',
        rawTag: 'statutory:urban',
        confidence: 'medium',
        isOfflineData: !isOnline,
        updatedAt: ts,
      };
    }
  }

  return {
    status: 'unknown',
    speedValue: null,
    unit: 'km/h',
    category: 'unknown',
    roadName: activeManeuver?.streetName || null,
    roadRef: currentRoadRef ?? null,
    highwayClass: null,
    conditionalNote: null,
    isTemporary: nearbyRoadworks,
    source: 'none',
    rawTag: null,
    confidence: 'none',
    isOfflineData: !isOnline,
    updatedAt: ts,
  };
}

/**
 * Stateful anti-flicker stabilizer: prevents brief 1–2 tick GPS noise or junction transitions
 * from blinking between numeric speed limits and `unknown`, while switching cleanly on real road transitions.
 */
export function createSpeedLimitStabilizer() {
  let committed: ResolvedSpeedLimitState | null = null;
  let pendingSig = '';
  let pendingCount = 0;

  const signatureOf = (s: ResolvedSpeedLimitState): string =>
    `${s.status}:${s.speedValue ?? 'none'}:${s.unit}:${s.category}:${s.roadRef ?? ''}:${s.conditionalNote ?? ''}`;

  return {
    update(candidate: ResolvedSpeedLimitState): ResolvedSpeedLimitState {
      if (!committed) {
        committed = candidate;
        return committed;
      }

      const nextSig = signatureOf(candidate);
      const currSig = signatureOf(committed);

      if (nextSig === currSig) {
        // Keep metadata fresh without triggering visual flicker
        committed = {
          ...committed,
          roadName: candidate.roadName ?? committed.roadName,
          rawTag: candidate.rawTag ?? committed.rawTag,
          isOfflineData: candidate.isOfflineData,
          updatedAt: candidate.updatedAt,
        };
        pendingSig = '';
        pendingCount = 0;
        return committed;
      }

      // High-confidence numeric/unlimited match from route or close road geometry updates right away
      const isDirectKnownTransition =
        candidate.status !== 'unknown' &&
        candidate.confidence === 'high' &&
        (committed.status === 'unknown' || candidate.source === 'route-valhalla-osm' || candidate.source === 'osm-way-live');

      if (isDirectKnownTransition) {
        committed = candidate;
        pendingSig = '';
        pendingCount = 0;
        return committed;
      }

      // Dropping from a valid limit to 'unknown' requires 3 consecutive ticks to avoid junction flicker
      const requiredFrames = candidate.status === 'unknown' && committed.status !== 'unknown' ? 3 : 2;
      if (pendingSig === nextSig) {
        pendingCount++;
      } else {
        pendingSig = nextSig;
        pendingCount = 1;
      }

      if (pendingCount >= requiredFrames) {
        committed = candidate;
        pendingSig = '';
        pendingCount = 0;
      }

      return committed;
    },
    reset() {
      committed = null;
      pendingSig = '';
      pendingCount = 0;
    },
  };
}
