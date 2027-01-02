import {
  JunctionGeometry,
  ManeuverType,
  RouteManeuver,
  RouteOption,
  RouteRequest,
  VehicleMode,
} from '../../types/navigation';
import { computeOfflineRoutes, getLastOfflineRouteDiagnostic } from './offlineRouter';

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

function isValidLonLatCoord(coord: unknown): coord is [number, number] {
  return (
    Array.isArray(coord) &&
    coord.length >= 2 &&
    typeof coord[0] === 'number' &&
    typeof coord[1] === 'number' &&
    Number.isFinite(coord[0]) &&
    Number.isFinite(coord[1]) &&
    coord[1] >= -90 &&
    coord[1] <= 90 &&
    coord[0] >= -180 &&
    coord[0] <= 180
  );
}

async function computeOnlineOsrmRoutes(
  req: RouteRequest,
  signal?: AbortSignal
): Promise<RouteOption[]> {
  if (!isValidLonLatCoord([req.origin.lon, req.origin.lat]) || !isValidLonLatCoord([req.destination.lon, req.destination.lat])) {
    throw new Error('Invalid origin or destination coordinates');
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

  type OsrmResponsePayload = {
    code: string;
    waypoints?: {
      name?: string;
      location?: [number, number];
      distance?: number;
    }[];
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

  let data: OsrmResponsePayload | null = null;
  if (typeof req.originHeading === 'number' && Number.isFinite(req.originHeading)) {
    const normBearing = Math.round(((req.originHeading % 360) + 360) % 360);
    const bearingParams = new URLSearchParams(params);
    bearingParams.set('bearings', `${normBearing},65;`);
    try {
      const bearingUrls = buildOsrmMirrorUrls(profile, coords, bearingParams.toString());
      const bearingRes = await fetchOsrmWithFallback(bearingUrls, signal);
      const bearingData = (await bearingRes.json()) as OsrmResponsePayload;
      if (bearingData.code === 'Ok' && bearingData.routes && bearingData.routes.length > 0) {
        data = bearingData;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  if (!data) {
    const urls = buildOsrmMirrorUrls(profile, coords, params.toString());
    const res = await fetchOsrmWithFallback(urls, signal);
    data = (await res.json()) as OsrmResponsePayload;
  }

  if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
    throw new Error('No route found');
  }

  const snappedOrigin = isValidLonLatCoord(data.waypoints?.[0]?.location)
    ? data.waypoints![0].location!
    : null;
  const snappedDest = isValidLonLatCoord(data.waypoints?.[1]?.location)
    ? data.waypoints![1].location!
    : null;

  const mapped = data.routes.map((r, rIdx) => {
    const leg = r.legs[0];
    const cleanCoords: [number, number][] = (r.geometry?.coordinates ?? []).filter(isValidLonLatCoord);
    if (cleanCoords.length >= 2) {
      if (snappedOrigin) {
        const dStartSq =
          Math.pow(cleanCoords[0][0] - snappedOrigin[0], 2) +
          Math.pow(cleanCoords[0][1] - snappedOrigin[1], 2);
        if (dStartSq > 1e-10) {
          cleanCoords[0] = [snappedOrigin[0], snappedOrigin[1]];
        }
      }
      if (snappedDest) {
        const lastIdx = cleanCoords.length - 1;
        const dEndSq =
          Math.pow(cleanCoords[lastIdx][0] - snappedDest[0], 2) +
          Math.pow(cleanCoords[lastIdx][1] - snappedDest[1], 2);
        if (dEndSq > 1e-10) {
          cleanCoords[lastIdx] = [snappedDest[0], snappedDest[1]];
        }
      }
    }

    let searchCursor = 0;

    const maneuvers: RouteManeuver[] = (leg?.steps ?? []).map((step, sIdx) => {
      const mType = mapOsrmManeuver(step.maneuver.type, step.maneuver.modifier);
      const rawLoc = isValidLonLatCoord(step.maneuver.location)
        ? step.maneuver.location
        : cleanCoords[Math.min(searchCursor, Math.max(0, cleanCoords.length - 1))] ?? [req.origin.lon, req.origin.lat];
      const [lon, lat] = rawLoc;
      const coordIdx = findNearestCoordIndex(cleanCoords, lon, lat, searchCursor);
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
      coordinates: cleanCoords,
      distanceMeters: r.distance,
      durationSeconds: r.duration,
      maneuvers,
      engine: 'online-osrm' as const,
      isPrimary: rIdx === 0,
    };
  });

  if (mapped.length > 1) {
    const first = mapped[0];
    let bestShortIdx = 0;
    for (let i = 1; i < mapped.length; i++) {
      const cand = mapped[i];
      if (
        cand.distanceMeters <= first.distanceMeters * 0.72 &&
        first.distanceMeters - cand.distanceMeters >= 500 &&
        cand.durationSeconds <= first.durationSeconds * 1.25 + 90
      ) {
        if (bestShortIdx === 0 || cand.distanceMeters < mapped[bestShortIdx].distanceMeters) {
          bestShortIdx = i;
        }
      }
    }
    if (bestShortIdx !== 0) {
      const [promoted] = mapped.splice(bestShortIdx, 1);
      mapped.unshift(promoted);
      mapped.forEach((item, idx) => {
        item.isPrimary = idx === 0;
      });
    }
  }
  return mapped;
}

/**
 * Decoupled routing facade:
 * - Online mode (`preferOffline === false`): attempts OSRM first (snaps directly to full OSM street graph) and falls back cleanly to local offline graph/PMTiles on failure.
 * - Offline mode (`preferOffline === true`): attempts local offline graph / PMTiles corridor graph first, then OSRM only if explicitly reachable.
 */
export async function computeRoutes(
  req: RouteRequest,
  signal?: AbortSignal
): Promise<RouteComputeResult> {
  if (req.preferOffline) {
    const offline = await computeOfflineRoutes(
      req.origin,
      req.destination,
      req.preferences,
      req.originHeading
    );
    if (offline && offline.length > 0) {
      return { routes: offline, usedOnlineFallback: false };
    }
    const diag = getLastOfflineRouteDiagnostic();
    throw new Error(
      `No offline route found [${diag.stage}]: ${diag.reason || 'preferOffline is enabled (zero network calls).'}`
    );
  }

  try {
    const online = await computeOnlineOsrmRoutes(req, signal);
    if (online && online.length > 0) {
      console.info('[Routing:online] Computed snapped OSRM route', {
        startCoord: online[0].coordinates[0],
        distanceMeters: Math.round(online[0].distanceMeters),
      });
      return { routes: online, usedOnlineFallback: false };
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    console.warn('[Routing:online] OSRM unavailable, falling back to offline graph:', err);
  }

  const offline = await computeOfflineRoutes(
    req.origin,
    req.destination,
    req.preferences,
    req.originHeading
  );
  if (offline && offline.length > 0) {
    return { routes: offline, usedOnlineFallback: false };
  }
  const diag = getLastOfflineRouteDiagnostic();
  throw new Error(
    `No online or offline route available [${diag.stage}]: ${diag.reason || 'No local road graph or SQLite DB available.'}`
  );
}
