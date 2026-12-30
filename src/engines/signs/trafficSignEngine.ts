import {
  BBox,
  GeoPoint,
  LaneInfo,
  RouteManeuver,
  RouteOption,
  StoredRoadGraph,
  TrafficSignItem,
  TrafficSignWarningCode,
} from '../../types/navigation';
import { angleDelta, bearingDegrees, haversineMeters, pointToSegmentDistance } from '../../utils/geo';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const COMPASS_BEARINGS: Record<string, number> = {
  N: 0,
  NNE: 22.5,
  NE: 45,
  ENE: 67.5,
  E: 90,
  ESE: 112.5,
  SE: 135,
  SSE: 157.5,
  S: 180,
  SSW: 202.5,
  SW: 225,
  WSW: 247.5,
  W: 270,
  WNW: 292.5,
  NW: 315,
  NNW: 337.5,
};

/**
 * Parses explicit OSM direction tags on sign nodes (e.g. "90", "ESE", "forward").
 * Returns null if the tag does not provide a numeric/compass bearing.
 */
function parseExplicitDirection(dir?: string): number | null {
  if (!dir) return null;
  const trimmed = dir.trim().toUpperCase();
  if (COMPASS_BEARINGS[trimmed] !== undefined) {
    // OSM direction tag points the way traffic travels toward the sign face OR compass facing.
    // Convert compass direction of sign visibility to travel heading facing the sign.
    return COMPASS_BEARINGS[trimmed];
  }
  const num = Number(trimmed);
  if (Number.isFinite(num) && num >= 0 && num <= 360) {
    return ((num % 360) + 360) % 360;
  }
  return null;
}

/**
 * Parses strictly explicit OSM maxspeed tags (never estimates or invents defaults).
 */
export function parseExplicitMaxspeed(raw?: string): number | null {
  if (!raw) return null;
  const clean = raw.trim().toLowerCase();
  if (clean === 'none' || clean === 'signals' || clean === 'variable' || clean === 'walk') {
    return null;
  }
  const match = clean.match(/^(\d{2,3})(?:\s*km\/h)?$/);
  if (!match) return null;
  const val = parseInt(match[1], 10);
  if (!Number.isFinite(val) || val < 10 || val > 200) return null;
  return val;
}

/**
 * Parses OSM turn:lanes string into real LaneInfo[] (never invents missing lanes).
 */
export function parseTurnLanes(raw?: string): LaneInfo[] | null {
  if (!raw || !raw.trim()) return null;
  const parts = raw.split('|');
  if (parts.length < 2 || parts.length > 7) return null;
  const lanes: LaneInfo[] = parts.map((slot) => {
    const tokens = slot
      .split(';')
      .map((t) => t.trim().toLowerCase().replace(/_/g, ' '))
      .filter((t) => t && t !== 'none');
    return {
      indications: tokens.length > 0 ? tokens : ['straight'],
      valid: false,
    };
  });
  const hasRealArrow = parts.some((p) => p.trim() && p.trim().toLowerCase() !== 'none');
  return hasRealArrow ? lanes : null;
}

function interpolatePointAlongPolyline(
  coords: [number, number][],
  targetCoordIdx: number,
  metersBefore: number
): { pt: GeoPoint; bearing: number; routeDistRemaining: number } | null {
  if (coords.length < 2) return null;
  const clampedIdx = Math.max(1, Math.min(coords.length - 1, targetCoordIdx));
  let remaining = metersBefore;
  let i = clampedIdx;

  while (i > 0) {
    const a: GeoPoint = { lon: coords[i - 1][0], lat: coords[i - 1][1] };
    const b: GeoPoint = { lon: coords[i][0], lat: coords[i][1] };
    const segLen = haversineMeters(a, b);
    if (segLen >= remaining && segLen > 0.5) {
      const f = (segLen - remaining) / segLen;
      return {
        pt: {
          lat: a.lat + (b.lat - a.lat) * f,
          lon: a.lon + (b.lon - a.lon) * f,
        },
        bearing: bearingDegrees(a, b),
        routeDistRemaining: metersBefore,
      };
    }
    remaining -= segLen;
    i--;
  }

  return null;
}

function inferArrowDir(m: RouteManeuver): TrafficSignItem['arrowDir'] {
  if (m.type === 'fork-left' || m.type === 'slight-left') return 'slight-left';
  if (m.type === 'left' || m.type === 'sharp-left') return 'left';
  if (m.type === 'right' || m.type === 'sharp-right') return 'right';
  if (m.type === 'fork-right' || m.type === 'off-ramp' || m.type === 'slight-right') {
    return m.junctionGeometry && m.junctionGeometry.takenDeltaDeg < -5 ? 'slight-left' : 'slight-right';
  }
  return 'straight';
}

function measureDistanceBeforeManeuver(coords: [number, number][], coordIdx: number): number {
  let sum = 0;
  for (let i = Math.min(coordIdx, coords.length - 1); i > 0; i--) {
    sum += haversineMeters(
      { lon: coords[i - 1][0], lat: coords[i - 1][1] },
      { lon: coords[i][0], lat: coords[i][1] }
    );
    if (sum > 1200) return sum;
  }
  return sum;
}

/**
 * Generates real, route-attached 3D traffic signs directly from OSRM / offline-graph
 * maneuvers. Never invents exits, cities, speeds, road refs, or lane arrows.
 */
export function buildRouteTrafficSigns(route: RouteOption): TrafficSignItem[] {
  const signs: TrafficSignItem[] = [];
  const coords = route.coordinates;
  if (coords.length < 2) return signs;

  let accumFromStart = 0;
  const distAtIdx: number[] = [0];
  for (let i = 1; i < coords.length; i++) {
    accumFromStart += haversineMeters(
      { lon: coords[i - 1][0], lat: coords[i - 1][1] },
      { lon: coords[i][0], lat: coords[i][1] }
    );
    distAtIdx.push(accumFromStart);
  }

  let lastShieldRef = '';
  let lastShieldDist = -1000;

  for (const m of route.maneuvers) {
    const maneuverDist = distAtIdx[Math.min(m.coordinateIndex, distAtIdx.length - 1)] ?? 0;
    const distAvailableBefore = measureDistanceBeforeManeuver(coords, m.coordinateIndex);

    const hasExitInfo = Boolean(m.exits || (m.destinations && m.destinations.length > 0));
    const isRoundaboutExit = m.type === 'roundabout';
    const isMotorwayManeuver =
      m.type === 'off-ramp' ||
      m.type === 'on-ramp' ||
      m.type === 'fork-right' ||
      m.type === 'fork-left' ||
      (m.roadRef ? /^A\s?\d+/i.test(m.roadRef) : false);
    const hasRealDestinations = Boolean(m.destinations && m.destinations.length > 0);
    const hasRealExitCode = Boolean(m.exits && m.exits.trim().length > 0);

    // 1. Overhead Autobahn Gantry / Exit Direction Sign (Zeichen 448 / 450 / 432)
    // Skip city roundabout exit numbers that lack destination names
    if (
      hasExitInfo &&
      isMotorwayManeuver &&
      !isRoundaboutExit &&
      (hasRealDestinations || hasRealExitCode || (m.roadRef ? /^A\s?\d+/i.test(m.roadRef) : false))
    ) {
      const arrowDir = inferArrowDir(m);
      const nearOffset = Math.min(180, Math.max(45, distAvailableBefore * 0.45));
      const nearPos = interpolatePointAlongPolyline(coords, m.coordinateIndex, nearOffset);
      if (nearPos) {
        signs.push({
          id: `${route.id}-exit-near-${m.id}`,
          routeId: route.id,
          kind: 'gantry-exit',
          mount: 'gantry',
          lat: nearPos.pt.lat,
          lon: nearPos.pt.lon,
          bearing: nearPos.bearing,
          lateralOffsetMeters: 0,
          roadRef: m.roadRef,
          exitNumber: m.exits,
          destinations: m.destinations,
          arrowDir,
          source: route.engine === 'offline-graph' ? 'offline-graph' : 'osrm-route',
          osmTag: m.exits ? `exit:${m.exits}` : 'destination',
          priority: 100,
          routeDistanceMeters: Math.max(0, maneuverDist - nearOffset),
          headingKnown: true,
        });
      }

      // Advance roadside twin-post exit warning board (~480m prior when highway segment is long enough)
      if (distAvailableBefore >= 620 && (m.type === 'off-ramp' || m.type === 'fork-right' || m.type === 'fork-left')) {
        const farPos = interpolatePointAlongPolyline(coords, m.coordinateIndex, 480);
        if (farPos) {
          signs.push({
            id: `${route.id}-exit-far-${m.id}`,
            routeId: route.id,
            kind: 'exit-board',
            mount: 'twin-post',
            lat: farPos.pt.lat,
            lon: farPos.pt.lon,
            bearing: farPos.bearing,
            lateralOffsetMeters: 7.5,
            roadRef: m.roadRef,
            exitNumber: m.exits,
            destinations: m.destinations,
            arrowDir,
            source: route.engine === 'offline-graph' ? 'offline-graph' : 'osrm-route',
            osmTag: m.exits ? `exit-advance:${m.exits}` : 'destination-advance',
            priority: 92,
            routeDistanceMeters: Math.max(0, maneuverDist - 480),
            headingKnown: true,
          });
        }
      }
    }

    // 2. Real OSM Lane Selection Gantry (Zeichen 531 / 535) — strictly when real lanes[] exist
    if (m.lanes && m.lanes.length >= 2 && distAvailableBefore >= 70) {
      const laneOffset = hasExitInfo ? Math.min(95, distAvailableBefore * 0.25) : Math.min(130, distAvailableBefore * 0.45);
      const lanePos = interpolatePointAlongPolyline(coords, m.coordinateIndex, laneOffset);
      if (lanePos) {
        signs.push({
          id: `${route.id}-lanes-${m.id}`,
          routeId: route.id,
          kind: 'lane-board',
          mount: 'gantry',
          lat: lanePos.pt.lat,
          lon: lanePos.pt.lon,
          bearing: lanePos.bearing,
          lateralOffsetMeters: 0,
          roadRef: m.roadRef,
          lanes: m.lanes,
          source: route.engine === 'offline-graph' ? 'offline-graph' : 'osrm-route',
          osmTag: `turn:lanes(${m.lanes.length})`,
          priority: 96,
          routeDistanceMeters: Math.max(0, maneuverDist - laneOffset),
          headingKnown: true,
        });
      }
    }

    // 3. Highway / Road Shield Sign (A3, A57, A59, B9, ...)
    if (m.roadRef && /^(A|B|L|K)\s?\d+/i.test(m.roadRef)) {
      const cleanRef = m.roadRef.replace(/\s+/g, '');
      const isNewOrSpaced = cleanRef !== lastShieldRef || maneuverDist - lastShieldDist > 1800;
      if (isNewOrSpaced && m.coordinateIndex + 1 < coords.length) {
        const idx = Math.min(coords.length - 1, m.coordinateIndex + 1);
        const a: GeoPoint = { lon: coords[idx - 1][0], lat: coords[idx - 1][1] };
        const b: GeoPoint = { lon: coords[idx][0], lat: coords[idx][1] };
        const brg = bearingDegrees(a, b);
        signs.push({
          id: `${route.id}-shield-${m.id}`,
          routeId: route.id,
          kind: 'highway-shield',
          mount: 'pole',
          lat: b.lat,
          lon: b.lon,
          bearing: brg,
          lateralOffsetMeters: /^A\d+/i.test(cleanRef) ? 6.2 : 4.2,
          roadRef: m.roadRef.trim(),
          source: route.engine === 'offline-graph' ? 'offline-graph' : 'osrm-route',
          osmTag: `ref:${m.roadRef.trim()}`,
          priority: 80,
          routeDistanceMeters: maneuverDist + 20,
          headingKnown: true,
        });
        lastShieldRef = cleanRef;
        lastShieldDist = maneuverDist;
      }
    }

    // 4. Explicit Posted Speed Limit from offline graph / OSM maxspeed ONLY
    if (typeof m.postedMaxspeedKmh === 'number' && m.postedMaxspeedKmh >= 10) {
      const idx = Math.min(coords.length - 1, Math.max(1, m.coordinateIndex));
      const a: GeoPoint = { lon: coords[idx - 1][0], lat: coords[idx - 1][1] };
      const b: GeoPoint = { lon: coords[idx][0], lat: coords[idx][1] };
      signs.push({
        id: `${route.id}-speed-${m.id}`,
        routeId: route.id,
        kind: 'speed-limit',
        mount: 'pole',
        lat: b.lat,
        lon: b.lon,
        bearing: bearingDegrees(a, b),
        lateralOffsetMeters: 5.5,
        speedKmh: m.postedMaxspeedKmh,
        source: route.engine === 'offline-graph' ? 'offline-graph' : 'osrm-route',
        osmTag: `maxspeed:${m.postedMaxspeedKmh}`,
        priority: 88,
        routeDistanceMeters: maneuverDist,
        headingKnown: true,
      });
    }
  }

  return signs;
}

/**
 * Decodes German StVO OSM `traffic_sign` tags (e.g. `DE:274-120`, `DE:206`, `DE:330.1;282`, `city_limit`).
 * Returns strictly mapped real signs — ignores unknown/bus-stop/parking clutter.
 */
function parseDeTrafficSignTag(
  rawTag: string,
  nodeTags: Record<string, string>
): Array<Pick<TrafficSignItem, 'kind' | 'mount' | 'speedKmh' | 'warningCode' | 'label' | 'priority' | 'osmTag'>> {
  const results: Array<Pick<TrafficSignItem, 'kind' | 'mount' | 'speedKmh' | 'warningCode' | 'label' | 'priority' | 'osmTag'>> = [];
  const trimmed = rawTag.trim();

  if (trimmed === 'city_limit' || trimmed.includes('DE:310')) {
    const cityName = nodeTags.name || nodeTags['addr:city'] || '';
    if (cityName.trim()) {
      results.push({
        kind: 'city-limit',
        mount: 'twin-post',
        label: cityName.trim(),
        priority: 65,
        osmTag: trimmed,
      });
    }
    return results;
  }

  // Split semicolon-separated combined signs (ignore comma supplementary plates like 1020-30)
  const parts = trimmed.split(';').map((p) => p.trim().split(',')[0].trim());
  for (const part of parts) {
    const normalized = part.replace(/^(DE|NL|AT|FR|BE|CH|TR):/i, '');

    // Speed limits: DE:274-30, NL:A1-50, 274:70, or maxspeed tag
    const speedMatch = normalized.match(/^(?:274(?:\.1)?|A1|B14|C14)[-: ](\d{2,3})$/i);
    if (speedMatch) {
      const spd = parseInt(speedMatch[1], 10);
      if (spd >= 10 && spd <= 160) {
        results.push({
          kind: 'speed-limit',
          mount: 'pole',
          speedKmh: spd,
          priority: 90,
          osmTag: part,
        });
      }
      continue;
    }
    if (normalized === '274' || normalized === 'maxspeed' || normalized === 'zone:maxspeed') {
      const spd = parseExplicitMaxspeed(nodeTags.maxspeed || nodeTags['zone:maxspeed']);
      if (spd) {
        results.push({
          kind: 'speed-limit',
          mount: 'pole',
          speedKmh: spd,
          priority: 90,
          osmTag: part,
        });
      }
      continue;
    }
    if (normalized === '278' || normalized.startsWith('278-') || normalized === '282') {
      results.push({
        kind: 'speed-limit-end',
        mount: 'pole',
        priority: 68,
        osmTag: part,
      });
      continue;
    }

    // Priority & Prohibitions
    if (normalized === '206' || normalized === 'stop' || normalized === 'B2a') {
      results.push({ kind: 'stop', mount: 'pole', priority: 84, osmTag: part });
    } else if (normalized === '205' || normalized === 'give_way' || normalized === 'B1') {
      results.push({ kind: 'give-way', mount: 'pole', priority: 78, osmTag: part });
    } else if (normalized === '267' || normalized === 'no_entry' || normalized === 'C2' || normalized === 'C1') {
      results.push({ kind: 'no-entry', mount: 'pole', priority: 82, osmTag: part });
    } else if (normalized === '250') {
      results.push({ kind: 'no-vehicles', mount: 'pole', priority: 72, osmTag: part });
    } else if (normalized === '276') {
      results.push({ kind: 'no-overtaking', mount: 'pole', priority: 76, osmTag: part });
    } else if (normalized === '306' || normalized === 'priority') {
      results.push({ kind: 'priority-road', mount: 'pole', priority: 70, osmTag: part });
    } else if (normalized === '301') {
      results.push({ kind: 'priority-next', mount: 'pole', priority: 70, osmTag: part });
    } else if (normalized === '330.1' || normalized === '330') {
      results.push({ kind: 'autobahn-start', mount: 'pole', priority: 85, osmTag: part });
    } else if (normalized === '330.2') {
      results.push({ kind: 'autobahn-end', mount: 'pole', priority: 82, osmTag: part });
    } else if (normalized === '331.1' || normalized === '331') {
      results.push({ kind: 'motorroad-start', mount: 'pole', priority: 78, osmTag: part });
    } else if (normalized === '331.2') {
      results.push({ kind: 'motorroad-end', mount: 'pole', priority: 75, osmTag: part });
    }
    // Warning signs (DE:1xx or generic hazard)
    else if (normalized === '101' || normalized === 'hazard') {
      results.push({ kind: 'warning', mount: 'pole', warningCode: 'danger', priority: 74, osmTag: part });
    } else if (normalized === '102') {
      results.push({ kind: 'warning', mount: 'pole', warningCode: 'crossroad', priority: 74, osmTag: part });
    } else if (normalized === '103-10') {
      results.push({ kind: 'warning', mount: 'pole', warningCode: 'curve-left', priority: 74, osmTag: part });
    } else if (normalized === '103-20' || normalized === '103') {
      results.push({ kind: 'warning', mount: 'pole', warningCode: 'curve-right', priority: 74, osmTag: part });
    } else if (normalized === '105' || normalized.startsWith('105-')) {
      results.push({ kind: 'warning', mount: 'pole', warningCode: 'double-curve', priority: 74, osmTag: part });
    } else if (normalized === '123') {
      results.push({ kind: 'warning', mount: 'pole', warningCode: 'roadworks', priority: 82, osmTag: part });
    } else if (normalized === '131') {
      results.push({ kind: 'warning', mount: 'pole', warningCode: 'traffic-light', priority: 74, osmTag: part });
    } else if (normalized === '138') {
      results.push({ kind: 'warning', mount: 'pole', warningCode: 'cyclists', priority: 70, osmTag: part });
    } else if (normalized === '133' || normalized.startsWith('133-')) {
      results.push({ kind: 'warning', mount: 'pole', warningCode: 'pedestrians', priority: 76, osmTag: part });
    } else if (normalized === '136' || normalized.startsWith('136-')) {
      results.push({ kind: 'warning', mount: 'pole', warningCode: 'children', priority: 78, osmTag: part });
    } else if (
      normalized === '350' ||
      normalized.startsWith('350-') ||
      normalized === 'pedestrian_crossing' ||
      normalized === 'zebra'
    ) {
      results.push({ kind: 'pedestrian-crossing', mount: 'pole', priority: 78, osmTag: part });
    } else if (normalized === '242.1' || normalized === 'pedestrian_zone') {
      results.push({ kind: 'pedestrian-zone', mount: 'pole', priority: 72, osmTag: part });
    } else if (normalized === '242.2' || normalized === 'pedestrian_zone_end') {
      results.push({ kind: 'pedestrian-zone-end', mount: 'pole', priority: 68, osmTag: part });
    }
  }

  return results;
}

function mapHazardTag(hazard: string): TrafficSignWarningCode | null {
  const h = hazard.toLowerCase();
  if (h.includes('roadwork') || h.includes('construction')) return 'roadworks';
  if (h.includes('curve')) return 'double-curve';
  if (h.includes('intersection') || h.includes('junction')) return 'crossroad';
  if (h.includes('cyclist') || h.includes('bicycle')) return 'cyclists';
  if (h.includes('child') || h.includes('school') || h.includes('playground')) return 'children';
  if (h.includes('pedestrian') || h.includes('crossing')) return 'pedestrians';
  if (h.includes('signal') || h.includes('traffic_light')) return 'traffic-light';
  return 'danger';
}

/**
 * Converts raw Overpass JSON elements (nodes + ways with `center`/`geometry`)
 * into real, strictly grounded `TrafficSignItem[]` records ready for 3D rendering
 * and offline IndexedDB storage.
 */
export function extractTrafficSignsFromOverpassElements(
  elements: Record<string, unknown>[],
  regionId?: string
): TrafficSignItem[] {
  const signs: TrafficSignItem[] = [];
  const seenWaySpeeds = new Set<string>();

  for (const el of elements) {
    const tags = (el.tags ?? {}) as Record<string, string>;
    const elId = String(el.id ?? '');
    if (!elId) continue;

    if (el.type === 'node' && typeof el.lat === 'number' && typeof el.lon === 'number') {
      const explicitBearing = parseExplicitDirection(tags.direction);
      const bearing = explicitBearing ?? 0;
      const headingKnown = explicitBearing !== null;

      // Real motorway junction exit signs
      if (tags.highway === 'motorway_junction' && (tags.ref || tags.name)) {
        signs.push({
          id: `osm-jct-${elId}`,
          regionId,
          kind: 'exit-board',
          mount: 'twin-post',
          lat: el.lat,
          lon: el.lon,
          bearing,
          lateralOffsetMeters: 7.2,
          exitNumber: tags.ref?.trim() || undefined,
          destinations: tags.name ? [tags.name.trim()] : undefined,
          arrowDir: 'slight-right',
          source: 'osm-node',
          osmTag: `motorway_junction:${tags.ref ?? tags.name}`,
          priority: 86,
          headingKnown,
        });
        continue;
      }

      // Real highway=stop / highway=give_way nodes
      if (tags.highway === 'stop') {
        signs.push({
          id: `osm-stop-${elId}`,
          regionId,
          kind: 'stop',
          mount: 'pole',
          lat: el.lat,
          lon: el.lon,
          bearing,
          lateralOffsetMeters: 3.4,
          source: 'osm-node',
          osmTag: 'highway=stop',
          priority: 80,
          headingKnown,
        });
        continue;
      }
      if (tags.highway === 'give_way') {
        signs.push({
          id: `osm-gw-${elId}`,
          regionId,
          kind: 'give-way',
          mount: 'pole',
          lat: el.lat,
          lon: el.lon,
          bearing,
          lateralOffsetMeters: 3.4,
          source: 'osm-node',
          osmTag: 'highway=give_way',
          priority: 74,
          headingKnown,
        });
        continue;
      }

      // Real tagged pedestrian crossings (zebra / marked crossings)
      if (
        tags.highway === 'crossing' &&
        (tags.crossing === 'zebra' || tags.crossing === 'marked' || tags.crossing === 'traffic_signals')
      ) {
        signs.push({
          id: `osm-cross-${elId}`,
          regionId,
          kind: 'pedestrian-crossing',
          mount: 'pole',
          lat: el.lat,
          lon: el.lon,
          bearing,
          lateralOffsetMeters: 3.6,
          source: 'osm-node',
          osmTag: `crossing=${tags.crossing}`,
          priority: 74,
          headingKnown,
        });
        continue;
      }

      // Explicit DE:* / city_limit traffic_sign nodes (exclude bus stops DE:224)
      if (tags.traffic_sign && tags.highway !== 'bus_stop' && tags.traffic_sign !== 'DE:224') {
        const parsed = parseDeTrafficSignTag(tags.traffic_sign, tags);
        parsed.forEach((p, idx) => {
          signs.push({
            id: `osm-ts-${elId}-${idx}`,
            regionId,
            kind: p.kind,
            mount: p.mount,
            lat: el.lat as number,
            lon: el.lon as number,
            bearing,
            lateralOffsetMeters: p.mount === 'twin-post' ? 5.2 : 4.2,
            speedKmh: p.speedKmh,
            warningCode: p.warningCode,
            label: p.label,
            source: 'osm-node',
            osmTag: p.osmTag,
            priority: p.priority,
            headingKnown,
          });
        });
      }

      if (tags.hazard) {
        const wc = mapHazardTag(tags.hazard);
        if (wc) {
          signs.push({
            id: `osm-haz-${elId}`,
            regionId,
            kind: 'warning',
            mount: 'pole',
            lat: el.lat,
            lon: el.lon,
            bearing,
            lateralOffsetMeters: 4.5,
            warningCode: wc,
            source: 'osm-node',
            osmTag: `hazard=${tags.hazard}`,
            priority: 79,
            headingKnown,
          });
        }
      }
      continue;
    }

    // Ways with explicit maxspeed / motorway ref / turn:lanes / destination
    if (el.type === 'way') {
      const center = el.center as { lat?: number; lon?: number } | undefined;
      const geom = el.geometry as Array<{ lat: number; lon: number }> | undefined;
      let lat = center?.lat;
      let lon = center?.lon;
      let wayBearing = 0;
      let hasBearing = false;

      if (Array.isArray(geom) && geom.length >= 2) {
        const mid = Math.floor(geom.length / 2);
        const a = geom[Math.max(0, mid - 1)];
        const b = geom[Math.min(geom.length - 1, mid)];
        lat = a.lat;
        lon = a.lon;
        if (a.lat !== b.lat || a.lon !== b.lon) {
          wayBearing = bearingDegrees(a, b);
          hasBearing = true;
        }
      }
      if (typeof lat !== 'number' || typeof lon !== 'number') continue;

      const hw = tags.highway || '';
      const isMotorway = hw === 'motorway' || hw === 'motorway_link' || hw === 'trunk';

      // Real road speed limit sign strictly from OSM maxspeed tag
      const spd = parseExplicitMaxspeed(tags.maxspeed);
      if (
        spd &&
        (isMotorway || hw === 'primary' || hw === 'secondary' || hw === 'tertiary' || hw === 'residential')
      ) {
        // Quantize grid key so we don't plant duplicate speed signs on the same road block
        const bucket = `${spd}:${tags.ref || tags.name || hw}:${Math.round(lat * 250)}:${Math.round(lon * 250)}`;
        if (!seenWaySpeeds.has(bucket)) {
          seenWaySpeeds.add(bucket);
          signs.push({
            id: `osm-way-spd-${elId}`,
            regionId,
            kind: 'speed-limit',
            mount: 'pole',
            lat,
            lon,
            bearing: wayBearing,
            lateralOffsetMeters: isMotorway ? 6.4 : hw === 'residential' ? 3.2 : 4.2,
            speedKmh: spd,
            roadRef: tags.ref?.split(';')[0].trim(),
            source: 'osm-way',
            osmTag: `maxspeed=${tags.maxspeed}`,
            priority: isMotorway ? 89 : hw === 'primary' || hw === 'secondary' ? 78 : 68,
            headingKnown: hasBearing,
          });
        }
      }

      // Real roadworks / hazard ways
      if (tags.highway === 'construction' || tags.hazard) {
        const wc = tags.highway === 'construction' ? 'roadworks' : mapHazardTag(tags.hazard);
        if (wc) {
          signs.push({
            id: `osm-way-haz-${elId}`,
            regionId,
            kind: 'warning',
            mount: 'pole',
            lat,
            lon,
            bearing: wayBearing,
            lateralOffsetMeters: 5.0,
            warningCode: wc,
            source: 'osm-way',
            osmTag: tags.highway === 'construction' ? 'highway=construction' : `hazard=${tags.hazard}`,
            priority: 81,
            headingKnown: hasBearing,
          });
        }
      }

      // Real lane board from way turn:lanes on motorways/primaries
      const lanes = parseTurnLanes(tags['turn:lanes']);
      if (lanes && isMotorway) {
        const bucket = `lanes:${tags.ref || hw}:${Math.round(lat * 300)}:${Math.round(lon * 300)}`;
        if (!seenWaySpeeds.has(bucket)) {
          seenWaySpeeds.add(bucket);
          signs.push({
            id: `osm-way-lanes-${elId}`,
            regionId,
            kind: 'lane-board',
            mount: 'gantry',
            lat,
            lon,
            bearing: wayBearing,
            lateralOffsetMeters: 0,
            roadRef: tags.ref?.split(';')[0].trim(),
            lanes,
            source: 'osm-way',
            osmTag: `turn:lanes=${tags['turn:lanes']}`,
            priority: 84,
            headingKnown: hasBearing,
          });
        }
      }
    }
  }

  return signs;
}

/**
 * Extracts real explicit speed limit transitions from an already-downloaded
 * offline StoredRoadGraph (works 100% offline even on regions cached before v2).
 */
export function extractSpeedSignsFromRoadGraph(graph: StoredRoadGraph): TrafficSignItem[] {
  const signs: TrafficSignItem[] = [];
  const seen = new Set<string>();

  for (const [nodeIdStr, edges] of Object.entries(graph.adj)) {
    const fromNode = graph.nodes[Number(nodeIdStr)];
    if (!fromNode) continue;
    for (const edge of edges) {
      if (!edge.postedMaxspeed || edge.postedMaxspeed < 10) continue;
      const toNode = graph.nodes[edge.to];
      if (!toNode) continue;
      const isMotorway = (edge.flags & 8) !== 0;
      const gridKey = `${edge.postedMaxspeed}:${edge.ref || ''}:${Math.round(fromNode.lat * 200)}:${Math.round(fromNode.lon * 200)}`;
      if (seen.has(gridKey)) continue;
      seen.add(gridKey);
      signs.push({
        id: `graph-spd-${graph.regionId}-${nodeIdStr}-${edge.to}`,
        regionId: graph.regionId,
        kind: 'speed-limit',
        mount: 'pole',
        lat: fromNode.lat,
        lon: fromNode.lon,
        bearing: bearingDegrees(fromNode, toNode),
        lateralOffsetMeters: isMotorway ? 6.0 : 4.2,
        speedKmh: edge.postedMaxspeed,
        roadRef: edge.ref,
        source: 'offline-graph',
        osmTag: `maxspeed=${edge.postedMaxspeed}`,
        priority: isMotorway ? 87 : 75,
        headingKnown: true,
      });
    }
  }
  return signs;
}

/**
 * Aligns roadside OSM signs whose raw node lacked an explicit `direction` tag
 * onto the active route's tangent bearing, filtering out signs far off the route
 * or facing the opposite carriageway.
 */
export function alignAndMergeSignsWithRoute(
  routeSigns: TrafficSignItem[],
  osmSigns: TrafficSignItem[],
  route: RouteOption | null
): TrafficSignItem[] {
  if (!route || route.coordinates.length < 2) {
    return deduplicateSigns([...routeSigns, ...osmSigns]);
  }

  const coords = route.coordinates;
  // Precompute cumulative distance along route for fast sorting/LOD
  const cumDist: number[] = [0];
  for (let i = 1; i < coords.length; i++) {
    cumDist.push(
      cumDist[i - 1] +
        haversineMeters(
          { lon: coords[i - 1][0], lat: coords[i - 1][1] },
          { lon: coords[i][0], lat: coords[i][1] }
        )
    );
  }

  const alignedOsm: TrafficSignItem[] = [];
  for (const s of osmSigns) {
    let bestDist = Infinity;
    let bestIdx = 0;
    let bestT = 0;
    for (let i = 0; i < coords.length - 1; i++) {
      const a = { lon: coords[i][0], lat: coords[i][1] };
      const b = { lon: coords[i + 1][0], lat: coords[i + 1][1] };
      const proj = pointToSegmentDistance({ lat: s.lat, lon: s.lon }, a, b);
      if (proj.dist < bestDist) {
        bestDist = proj.dist;
        bestIdx = i;
        bestT = proj.t;
      }
    }

    // Keep signs within 62m of the active route corridor (excludes distant streets while retaining multi-lane highway shoulders)
    if (bestDist > 62) continue;

    const segBearing = bearingDegrees(
      { lon: coords[bestIdx][0], lat: coords[bestIdx][1] },
      { lon: coords[bestIdx + 1][0], lat: coords[bestIdx + 1][1] }
    );

    // If OSM provided a true direction tag, discard signs facing opposite travel direction (>105° off)
    if (s.headingKnown && Math.abs(angleDelta(segBearing, s.bearing)) > 105) {
      continue;
    }

    const segLen = cumDist[bestIdx + 1] - cumDist[bestIdx];
    const routeDist = cumDist[bestIdx] + segLen * bestT;

    // Avoid placing duplicate speed-limit sign right next to a route-attached one
    alignedOsm.push({
      ...s,
      bearing: s.headingKnown ? s.bearing : segBearing,
      headingKnown: true,
      routeDistanceMeters: routeDist,
    });
  }

  return deduplicateSigns([...routeSigns, ...alignedOsm]);
}

function deduplicateSigns(signs: TrafficSignItem[]): TrafficSignItem[] {
  const sorted = [...signs].sort((a, b) => b.priority - a.priority);
  const kept: TrafficSignItem[] = [];
  for (const s of sorted) {
    const duplicate = kept.some((existing) => {
      if (existing.kind !== s.kind) return false;
      const d = haversineMeters({ lat: existing.lat, lon: existing.lon }, { lat: s.lat, lon: s.lon });
      if (existing.kind === 'speed-limit') {
        return d < (existing.speedKmh === s.speedKmh ? 140 : 35);
      }
      if (existing.kind === 'gantry-exit' || existing.kind === 'exit-board') {
        return d < 95;
      }
      if (existing.kind === 'lane-board') {
        return d < 85;
      }
      return d < 28;
    });
    if (!duplicate) kept.push(s);
  }
  return kept;
}

/**
 * Fetches genuine OSM traffic signs (DE:*, stop, give_way, motorway_junction,
 * way[maxspeed], way[turn:lanes], hazard, construction) for a bounding box via Overpass.
 */
export async function fetchOverpassTrafficSigns(
  bbox: BBox,
  signal?: AbortSignal
): Promise<TrafficSignItem[]> {
  const [rawW, rawS, rawE, rawN] = bbox;
  // Cap bbox span so Overpass responses return quickly (< 3s) without 504 timeouts
  const cLat = (rawS + rawN) / 2;
  const cLon = (rawW + rawE) / 2;
  const halfLat = Math.min(0.08, Math.max(0.008, (rawN - rawS) / 2));
  const halfLon = Math.min(0.11, Math.max(0.01, (rawE - rawW) / 2));
  const s = (cLat - halfLat).toFixed(5);
  const w = (cLon - halfLon).toFixed(5);
  const n = (cLat + halfLat).toFixed(5);
  const e = (cLon + halfLon).toFixed(5);

  const query = `[out:json][timeout:12];
    (
      way["highway"~"^(motorway|motorway_link|trunk|primary|secondary|tertiary|residential)$"]["maxspeed"](${s},${w},${n},${e});
      way["highway"~"^(motorway|trunk|primary)$"]["turn:lanes"](${s},${w},${n},${e});
      way["highway"="construction"](${s},${w},${n},${e});
    );out tags geom 220;
    (
      node["highway"="motorway_junction"](${s},${w},${n},${e});
      node["highway"~"^(stop|give_way)$"](${s},${w},${n},${e});
      node["highway"="crossing"]["crossing"~"^(zebra|marked)$"](${s},${w},${n},${e});
      node["traffic_sign"]["traffic_sign"!="DE:224"]["highway"!="bus_stop"](${s},${w},${n},${e});
      node["hazard"](${s},${w},${n},${e});
    );out 280;`;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    if (signal?.aborted) return [];
    const reqCtrl = new AbortController();
    const timer = window.setTimeout(() => reqCtrl.abort('timeout'), 11000);
    const onParent = () => reqCtrl.abort('parent');
    signal?.addEventListener('abort', onParent, { once: true });

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Accept: 'application/json',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: reqCtrl.signal,
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { elements?: Record<string, unknown>[] };
      if (!Array.isArray(data.elements)) continue;
      return extractTrafficSignsFromOverpassElements(data.elements);
    } catch {
      if (signal?.aborted) return [];
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onParent);
    }
  }
  return [];
}

/** Computes a tight corridor BBox around a route slice centered on the car position */
export function buildCorridorBBox(
  route: RouteOption | null,
  center: GeoPoint,
  radiusDeg = 0.045
): BBox {
  if (!route || route.coordinates.length < 2) {
    return [center.lon - radiusDeg, center.lat - radiusDeg * 0.72, center.lon + radiusDeg, center.lat + radiusDeg * 0.72];
  }
  // Pick route coordinates within ~6 km of center to keep Overpass query fast and dense with relevant signs
  let minLon = center.lon;
  let maxLon = center.lon;
  let minLat = center.lat;
  let maxLat = center.lat;
  let count = 0;

  for (const [lon, lat] of route.coordinates) {
    if (haversineMeters(center, { lat, lon }) <= 8500) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      count++;
    }
  }

  const pad = count > 0 ? 0.012 : radiusDeg;
  return [minLon - pad, minLat - pad * 0.8, maxLon + pad, maxLat + pad * 0.8];
}
