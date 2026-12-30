import {
  JunctionGeometry,
  ManeuverType,
  RouteManeuver,
  RouteOption,
  RouteRequest,
  VehicleMode,
} from '../../types/navigation';
import { computeOfflineRoutes } from './offlineRouter';

export interface RouteComputeResult {
  routes: RouteOption[];
  usedOnlineFallback: boolean;
}

function osrmProfile(vehicle: VehicleMode): string {
  switch (vehicle) {
    case 'bicycle':
      return 'cycling';
    case 'pedestrian':
      return 'foot';
    case 'motorcycle':
    case 'car':
    default:
      return 'driving';
  }
}

function mapOsrmManeuver(type: string, modifier?: string): ManeuverType {
  if (type === 'depart') return 'depart';
  if (type === 'arrive') return 'arrive';
  if (type === 'roundabout' || type === 'rotary' || type === 'roundabout turn') return 'roundabout';
  if (type === 'off ramp' || type === 'exit roundabout' || type === 'exit rotary') return 'off-ramp';
  if (type === 'on ramp') return 'on-ramp';
  if (type === 'merge') return 'merge';
  if (type === 'fork') {
    return modifier?.includes('left') ? 'fork-left' : 'fork-right';
  }
  switch (modifier) {
    case 'sharp left':
      return 'sharp-left';
    case 'left':
      return 'left';
    case 'slight left':
      return 'slight-left';
    case 'sharp right':
      return 'sharp-right';
    case 'right':
      return 'right';
    case 'slight right':
      return 'slight-right';
    case 'uturn':
      return 'uturn';
    default:
      return 'straight';
  }
}

function isJunctionType(type: ManeuverType): boolean {
  return (
    type === 'off-ramp' ||
    type === 'on-ramp' ||
    type === 'fork-left' ||
    type === 'fork-right' ||
    type === 'merge' ||
    type === 'roundabout'
  );
}

function findNearestCoordIndex(
  coords: [number, number][],
  targetLon: number,
  targetLat: number,
  startFrom: number
): number {
  let bestIdx = startFrom;
  let bestSq = Infinity;
  for (let i = startFrom; i < coords.length; i++) {
    const dl = coords[i][0] - targetLon;
    const da = coords[i][1] - targetLat;
    const sq = dl * dl + da * da;
    if (sq < bestSq) {
      bestSq = sq;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function buildOsrmMirrorUrls(profile: string, coords: string, queryString: string): string[] {
  const fossgisProfile =
    profile === 'cycling' ? 'routed-bike' : profile === 'foot' ? 'routed-foot' : 'routed-car';
  return [
    `https://router.project-osrm.org/route/v1/${profile}/${coords}?${queryString}`,
    `https://routing.openstreetmap.de/${fossgisProfile}/route/v1/driving/${coords}?${queryString}`,
  ];
}

async function fetchOsrmWithFallback(
  urls: string[],
  parentSignal?: AbortSignal
): Promise<Response> {
  let lastError: unknown;
  for (const url of urls) {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort('timeout'), 10000);
    const onParent = () => ctrl.abort('cancelled');
    parentSignal?.addEventListener('abort', onParent, { once: true });
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (res.ok) return res;
      lastError = new Error(`OSRM HTTP ${res.status}`);
    } catch (err) {
      if (parentSignal?.aborted) throw err;
      lastError = err;
    } finally {
      window.clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParent);
    }
  }
  throw lastError ?? new Error('Routing mirrors unreachable');
}

async function computeOnlineOsrmRoutes(
  req: RouteRequest,
  signal?: AbortSignal
): Promise<RouteOption[]> {
  if (!navigator.onLine) {
    throw new Error('Offline and route is outside downloaded regions');
  }
  const profile = osrmProfile(req.preferences.vehicle);
  const excludes: string[] = [];
  if (req.preferences.avoidTolls && profile === 'driving') excludes.push('toll');
  if (req.preferences.avoidFerries) excludes.push('ferry');
  if (req.preferences.avoidMotorways && profile === 'driving') excludes.push('motorway');

  const params = new URLSearchParams({
    overview: 'full',
    geometries: 'geojson',
    steps: 'true',
    alternatives: 'true',
  });
  if (excludes.length > 0) {
    params.set('exclude', excludes.join(','));
  }

  const coords = `${req.origin.lon.toFixed(6)},${req.origin.lat.toFixed(6)};${req.destination.lon.toFixed(6)},${req.destination.lat.toFixed(6)}`;
  const urls = buildOsrmMirrorUrls(profile, coords, params.toString());
  const res = await fetchOsrmWithFallback(urls, signal);
  const data = (await res.json()) as {
    code: string;
    routes?: {
      distance: number;
      duration: number;
      geometry: { coordinates: [number, number][] };
      legs: {
        summary?: string;
        steps: {
          distance: number;
          duration: number;
          name: string;
          ref?: string;
          destinations?: string;
          exits?: string;
          maneuver: {
            type: string;
            modifier?: string;
            exit?: number;
            bearing_before?: number;
            bearing_after?: number;
            location: [number, number];
          };
          intersections?: {
            location: [number, number];
            bearings?: number[];
            entry?: boolean[];
            in?: number;
            out?: number;
            lanes?: {
              indications: string[];
              valid: boolean;
            }[];
          }[];
        }[];
      }[];
    }[];
  };

  if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
    throw new Error('No route found');
  }

  return data.routes.map((r, rIdx) => {
    const leg = r.legs[0];
    let searchCursor = 0;

    const maneuvers: RouteManeuver[] = (leg?.steps ?? []).map((step, sIdx) => {
      const mType = mapOsrmManeuver(step.maneuver.type, step.maneuver.modifier);
      const [lon, lat] = step.maneuver.location;
      const coordIdx = findNearestCoordIndex(r.geometry.coordinates, lon, lat, searchCursor);
      searchCursor = coordIdx;

      const roadRef = step.ref ? step.ref.split(';')[0].trim() : undefined;
      const destinations = step.destinations
        ? step.destinations
            .split(/[;,]/)
            .map((d) => d.trim())
            .filter(Boolean)
            .slice(0, 2)
        : undefined;
      const exits =
        step.exits?.trim() ||
        (typeof step.maneuver.exit === 'number' ? String(step.maneuver.exit) : undefined);

      // Extract real OSM turn:lanes strictly from OSRM intersections[]
      const laneIntersection = step.intersections?.find(
        (inter) => Array.isArray(inter.lanes) && inter.lanes.length > 0
      );
      const lanes = laneIntersection?.lanes?.map((l) => ({
        indications: l.indications,
        valid: Boolean(l.valid),
      }));

      // Extract real intersection branch geometry from bearings/in/out/entry
      const signedDelta = (from: number, to: number) => {
        let d = ((to - from + 540) % 360) - 180;
        if (d === -180) d = 180;
        return d;
      };
      let junctionGeometry: JunctionGeometry | undefined;
      const primaryInter = step.intersections?.[0];
      if (
        primaryInter &&
        Array.isArray(primaryInter.bearings) &&
        primaryInter.bearings.length >= 2
      ) {
        const incomingHeading =
          typeof step.maneuver.bearing_before === 'number'
            ? step.maneuver.bearing_before
            : typeof primaryInter.in === 'number' && primaryInter.bearings[primaryInter.in] !== undefined
              ? (primaryInter.bearings[primaryInter.in] + 180) % 360
              : 0;
        const takenBearing =
          typeof primaryInter.out === 'number' && primaryInter.bearings[primaryInter.out] !== undefined
            ? primaryInter.bearings[primaryInter.out]
            : typeof step.maneuver.bearing_after === 'number'
              ? step.maneuver.bearing_after
              : incomingHeading;
        const takenDeltaDeg = signedDelta(incomingHeading, takenBearing);
        const branches: { deltaDeg: number; isTaken: boolean }[] = [];
        primaryInter.bearings.forEach((b, idx) => {
          if (idx === primaryInter.in) return;
          const allowed = !Array.isArray(primaryInter.entry) || primaryInter.entry[idx] !== false;
          if (!allowed && idx !== primaryInter.out) return;
          const deltaDeg = signedDelta(incomingHeading, b);
          if (Math.abs(deltaDeg) > 125) return; // ignore rear-facing segments
          branches.push({ deltaDeg, isTaken: idx === primaryInter.out });
        });
        if (branches.length > 0) {
          if (!branches.some((br) => br.isTaken)) {
            branches.push({ deltaDeg: takenDeltaDeg, isTaken: true });
          }
          junctionGeometry = {
            incomingBearing: incomingHeading,
            takenBearing,
            takenDeltaDeg,
            branches,
          };
        }
      }

      return {
        id: `osrm-${rIdx}-m-${sIdx}`,
        type: mType,
        streetName: step.name || '',
        ...(roadRef ? { roadRef } : {}),
        ...(exits ? { exits } : {}),
        ...(destinations && destinations.length > 0 ? { destinations } : {}),
        ...(lanes && lanes.length > 0 ? { lanes } : {}),
        ...(junctionGeometry ? { junctionGeometry } : {}),
        isJunction: isJunctionType(mType),
        distanceMeters: step.distance,
        durationSeconds: step.duration,
        location: { lon, lat },
        coordinateIndex: coordIdx,
      };
    });

    return {
      id: `osrm-${rIdx}`,
      summary: leg?.summary || `Route ${rIdx + 1}`,
      coordinates: r.geometry.coordinates,
      distanceMeters: r.distance,
      durationSeconds: r.duration,
      maneuvers,
      engine: 'online-osrm',
      isPrimary: rIdx === 0,
    };
  });
}

/**
 * Decoupled routing facade:
 * 1. Always attempts local offline OSM A* graph first when `preferOffline` is true.
 * 2. Falls back to free OSM-based OSRM server only when online and outside local coverage.
 */
export async function computeRoutes(
  req: RouteRequest,
  signal?: AbortSignal
): Promise<RouteComputeResult> {
  if (req.preferOffline) {
    const offline = await computeOfflineRoutes(req.origin, req.destination, req.preferences);
    if (offline && offline.length > 0) {
      return { routes: offline, usedOnlineFallback: false };
    }
  }

  const online = await computeOnlineOsrmRoutes(req, signal);
  return { routes: online, usedOnlineFallback: true };
}
