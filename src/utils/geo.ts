import { BBox, DistanceUnit, GeoPoint, ManeuverType } from '../types/navigation';

const EARTH_RADIUS_M = 6371000;

export function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDegrees(a: GeoPoint, b: GeoPoint): number {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLon = toRad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function angleDelta(fromDeg: number, toDegVal: number): number {
  let d = ((toDegVal - fromDeg + 540) % 360) - 180;
  if (d < -180) d += 360;
  return d;
}

export function classifyTurn(deltaDeg: number): ManeuverType {
  const abs = Math.abs(deltaDeg);
  if (abs < 24) return 'straight';
  if (abs > 152) return 'uturn';
  if (deltaDeg > 0) {
    if (abs < 55) return 'slight-right';
    if (abs < 120) return 'right';
    return 'sharp-right';
  }
  if (abs < 55) return 'slight-left';
  if (abs < 120) return 'left';
  return 'sharp-left';
}

export function isPointInBBox(pt: GeoPoint, bbox: BBox): boolean {
  const [west, south, east, north] = bbox;
  return pt.lon >= west && pt.lon <= east && pt.lat >= south && pt.lat <= north;
}

export function bboxesIntersect(a: BBox, b: BBox): boolean {
  return !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);
}

/** Projects point p onto segment ab and returns closest point + distance in meters */
export function pointToSegmentDistance(
  p: GeoPoint,
  a: GeoPoint,
  b: GeoPoint
): { dist: number; t: number; closest: GeoPoint } {
  const cosLat = Math.cos(toRad(p.lat));
  const ax = (a.lon - p.lon) * cosLat * 111320;
  const ay = (a.lat - p.lat) * 110574;
  const bx = (b.lon - p.lon) * cosLat * 111320;
  const by = (b.lat - p.lat) * 110574;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 0) {
    t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
  }
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return {
    dist: Math.sqrt(cx * cx + cy * cy),
    t,
    closest: {
      lat: a.lat + t * (b.lat - a.lat),
      lon: a.lon + t * (b.lon - a.lon),
    },
  };
}

export function closestPointOnRoute(
  p: GeoPoint,
  coords: [number, number][]
): { distanceMeters: number; segmentIndex: number; remainingMeters: number; closest: GeoPoint; t: number } {
  if (coords.length < 2) {
    return {
      distanceMeters: Infinity,
      segmentIndex: 0,
      remainingMeters: 0,
      closest: p,
      t: 0,
    };
  }
  let bestDist = Infinity;
  let bestIdx = 0;
  let bestT = 0;
  let bestClosest: GeoPoint = { lon: coords[0][0], lat: coords[0][1] };

  for (let i = 0; i < coords.length - 1; i++) {
    const res = pointToSegmentDistance(
      p,
      { lon: coords[i][0], lat: coords[i][1] },
      { lon: coords[i + 1][0], lat: coords[i + 1][1] }
    );
    if (res.dist < bestDist) {
      bestDist = res.dist;
      bestIdx = i;
      bestT = res.t;
      bestClosest = res.closest;
    }
  }

  let remaining = (1 - bestT) * haversineMeters(
    { lon: coords[bestIdx][0], lat: coords[bestIdx][1] },
    { lon: coords[bestIdx + 1][0], lat: coords[bestIdx + 1][1] }
  );
  for (let i = bestIdx + 1; i < coords.length - 1; i++) {
    remaining += haversineMeters(
      { lon: coords[i][0], lat: coords[i][1] },
      { lon: coords[i + 1][0], lat: coords[i + 1][1] }
    );
  }

  return {
    distanceMeters: bestDist,
    segmentIndex: bestIdx,
    remainingMeters: remaining,
    closest: bestClosest,
    t: bestT,
  };
}

/**
 * Computes TRUE driving road distance along the route polyline from a matched segment
 * position up to the coordinate index of an upcoming maneuver (instead of straight-line).
 */
export function distanceAlongRouteMeters(
  coords: [number, number][],
  fromSegmentIndex: number,
  fromT: number,
  targetCoordIndex: number
): number {
  if (coords.length < 2 || targetCoordIndex <= fromSegmentIndex) return 0;
  const clampedTarget = Math.min(coords.length - 1, targetCoordIndex);
  const segStart = Math.max(0, Math.min(coords.length - 2, fromSegmentIndex));
  let total =
    (1 - Math.max(0, Math.min(1, fromT))) *
    haversineMeters(
      { lon: coords[segStart][0], lat: coords[segStart][1] },
      { lon: coords[segStart + 1][0], lat: coords[segStart + 1][1] }
    );
  for (let i = segStart + 1; i < clampedTarget; i++) {
    total += haversineMeters(
      { lon: coords[i][0], lat: coords[i][1] },
      { lon: coords[i + 1][0], lat: coords[i + 1][1] }
    );
  }
  return total;
}

export function formatDistance(meters: number, unit: DistanceUnit): string {
  if (!Number.isFinite(meters) || meters < 0) return '0 m';
  if (unit === 'mi') {
    const miles = meters / 1609.344;
    if (miles < 0.2) {
      const feet = Math.round((meters * 3.28084) / 10) * 10;
      return `${feet} ft`;
    }
    return miles >= 10 ? `${Math.round(miles)} mi` : `${miles.toFixed(1)} mi`;
  }
  if (meters < 1000) {
    return `${Math.round(meters / 10) * 10} m`;
  }
  const km = meters / 1000;
  return km >= 10 ? `${Math.round(km)} km` : `${km.toFixed(1)} km`;
}

export function formatDuration(seconds: number): string {
  const totalMin = Math.max(1, Math.round(seconds / 60));
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} m`;
}

export function formatEta(timestampMs: number): string {
  const d = new Date(timestampMs);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Convert lon/lat to slippy tile X/Y at zoom Z */
export function lonLatToTile(lon: number, lat: number, z: number): { x: number; y: number } {
  const n = Math.pow(2, z);
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = toRad(Math.max(-85.0511, Math.min(85.0511, lat)));
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return { x, y };
}
