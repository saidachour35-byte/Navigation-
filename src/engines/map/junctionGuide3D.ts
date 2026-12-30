import * as maplibregl from 'maplibre-gl';
import { LaneInfo, RouteManeuver, RouteOption } from '../../types/navigation';
import { MeshBuffers } from './vehicleMesh3D';
import { bearingDegrees, haversineMeters } from '../../utils/geo';

export interface JunctionGuideBatch {
  anchorLat: number;
  anchorLon: number;
  mesh: MeshBuffers;
}

function pushTri3(
  pos: number[],
  norm: number[],
  col: number[],
  emit: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  rgb: [number, number, number],
  e: number
): void {
  pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  for (let i = 0; i < 3; i++) {
    norm.push(0, 0, 1);
    col.push(rgb[0], rgb[1], rgb[2]);
    emit.push(e);
  }
}

function pushQuadUp(
  pos: number[],
  norm: number[],
  col: number[],
  emit: number[],
  cx: number,
  cy: number,
  z: number,
  ux: number,
  uy: number,
  rx: number,
  ry: number,
  halfW: number,
  halfL: number,
  rgb: [number, number, number],
  e: number
): void {
  const p = (sx: number, sy: number): [number, number, number] => [
    cx + rx * sx + ux * sy,
    cy + ry * sx + uy * sy,
    z,
  ];
  const a = p(-halfW, -halfL);
  const b = p(halfW, -halfL);
  const c = p(halfW, halfL);
  const d = p(-halfW, halfL);
  pushTri3(pos, norm, col, emit, a, b, c, rgb, e);
  pushTri3(pos, norm, col, emit, a, c, d, rgb, e);
}

/**
 * Draws a flat 3D chevron arrow pointing forward along (ux, uy) directly on the asphalt.
 */
function pushChevronOnRoad(
  pos: number[],
  norm: number[],
  col: number[],
  emit: number[],
  cx: number,
  cy: number,
  z: number,
  ux: number,
  uy: number,
  rx: number,
  ry: number,
  widthM: number,
  lengthM: number,
  rgb: [number, number, number],
  e: number
): void {
  const pt = (sx: number, sy: number): [number, number, number] => [
    cx + rx * sx + ux * sy,
    cy + ry * sx + uy * sy,
    z,
  ];
  const hw = widthM * 0.5;
  const tip = pt(0, lengthM * 0.52);
  const innerTip = pt(0, lengthM * 0.08);
  const leftOuter = pt(-hw, -lengthM * 0.42);
  const leftInner = pt(-hw * 0.56, -lengthM * 0.42);
  const rightOuter = pt(hw, -lengthM * 0.42);
  const rightInner = pt(hw * 0.56, -lengthM * 0.42);

  // Left chevron wing
  pushTri3(pos, norm, col, emit, leftOuter, leftInner, tip, rgb, e);
  pushTri3(pos, norm, col, emit, leftInner, innerTip, tip, rgb, e);
  // Right chevron wing
  pushTri3(pos, norm, col, emit, rightInner, rightOuter, tip, rgb, e);
  pushTri3(pos, norm, col, emit, innerTip, rightInner, tip, rgb, e);
}

/**
 * Draws an authentic European StVO directional painted asphalt arrow for a real OSM turn:lane.
 */
function pushLaneArrowMarking(
  pos: number[],
  norm: number[],
  col: number[],
  emit: number[],
  cx: number,
  cy: number,
  z: number,
  ux: number,
  uy: number,
  rx: number,
  ry: number,
  lane: LaneInfo,
  isDark: boolean
): void {
  const primary = lane.indications[0] ?? 'straight';
  const rgb: [number, number, number] = lane.valid
    ? [0.95, 0.99, 1.0]
    : isDark
      ? [0.46, 0.52, 0.62]
      : [0.76, 0.8, 0.86];
  const e = lane.valid ? 0.9 : 0.05;

  // Highlight asphalt strip glow under valid exit/turn lanes
  if (lane.valid) {
    const stripCol: [number, number, number] = isDark
      ? [0.06, 0.48, 0.78]
      : [0.08, 0.55, 0.92];
    pushQuadUp(pos, norm, col, emit, cx, cy, z - 0.02, ux, uy, rx, ry, 1.32, 4.4, stripCol, 0.55);
  }

  let angleRad = 0;
  if (primary === 'slight right') angleRad = (28 * Math.PI) / 180;
  else if (primary === 'right' || primary === 'sharp right') angleRad = (52 * Math.PI) / 180;
  else if (primary === 'slight left') angleRad = (-28 * Math.PI) / 180;
  else if (primary === 'left' || primary === 'sharp left') angleRad = (-52 * Math.PI) / 180;
  else if (primary === 'uturn' || primary === 'reverse') angleRad = (-135 * Math.PI) / 180;

  // Stem along road direction
  pushQuadUp(pos, norm, col, emit, cx, cy - uy * 0.55, z, ux, uy, rx, ry, 0.22, 1.45, rgb, e);

  // Rotate head direction by angleRad around road forward
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const hux = ux * cosA + rx * sinA;
  const huy = uy * cosA + ry * sinA;
  const hrx = huy;
  const hry = -hux;

  const headX = cx + ux * 0.95;
  const headY = cy + uy * 0.95;
  pushQuadUp(pos, norm, col, emit, headX + hux * 0.45, headY + huy * 0.45, z, hux, huy, hrx, hry, 0.22, 0.75, rgb, e);

  // Triangular arrowhead
  const pt = (sx: number, sy: number): [number, number, number] => [
    headX + hrx * sx + hux * sy,
    headY + hry * sx + huy * sy,
    z,
  ];
  pushTri3(
    pos,
    norm,
    col,
    emit,
    pt(0, 1.85),
    pt(-0.78, 0.55),
    pt(0.78, 0.55),
    rgb,
    e
  );
}

/**
 * Builds in-map 3D WebGL highway junction guidance directly on top of real OSM/OSRM
 * route coordinates (sequential glowing exit chevrons + authentic painted turn:lanes arrows
 * strictly when provided by OSM/OSRM).
 */
export function buildJunctionGuideBatch(
  map: maplibregl.Map,
  route: RouteOption,
  maneuver: RouteManeuver,
  isDark: boolean
): JunctionGuideBatch | null {
  const coords = route.coordinates;
  if (coords.length < 2) return null;
  const mIdx = Math.max(1, Math.min(coords.length - 1, maneuver.coordinateIndex));

  const anchorLon = maneuver.location.lon;
  const anchorLat = maneuver.location.lat;
  const cosLat = Math.cos((anchorLat * Math.PI) / 180);
  const hasTerrain = Boolean(map.getTerrain());

  const toXY = (lon: number, lat: number): [number, number] => [
    (lon - anchorLon) * cosLat * 111320,
    (lat - anchorLat) * 111320,
  ];
  const sampleElev = (lon: number, lat: number): number =>
    hasTerrain ? (map.queryTerrainElevation([lon, lat]) ?? 0) : 0;

  const pos: number[] = [];
  const norm: number[] = [];
  const col: number[] = [];
  const emit: number[] = [];

  // 1. Place sequential luminous guidance chevrons from 170m before the exit to 150m onto the exit branch
  const chevStartDistBefore = 175;
  const chevEndDistAfter = 155;

  // Walk backward to collect polyline distances relative to mIdx
  const samples: { lat: number; lon: number; bearing: number; relDist: number }[] = [];
  const pushSegmentSamples = (iStart: number, iEnd: number, dir: 1 | -1, maxAbsDist: number) => {
    let accum = 0;
    let nextStep = 14;
    let i = iStart;
    while (dir === -1 ? i > iEnd : i < iEnd) {
      const aLon = dir === -1 ? coords[i][0] : coords[i][0];
      const aLat = dir === -1 ? coords[i][1] : coords[i][1];
      const bLon = dir === -1 ? coords[i - 1][0] : coords[i + 1][0];
      const bLat = dir === -1 ? coords[i - 1][1] : coords[i + 1][1];
      const segLen = haversineMeters({ lat: aLat, lon: aLon }, { lat: bLat, lon: bLon });
      const segBearing =
        dir === -1
          ? bearingDegrees({ lat: bLat, lon: bLon }, { lat: aLat, lon: aLon })
          : bearingDegrees({ lat: aLat, lon: aLon }, { lat: bLat, lon: bLon });
      while (nextStep <= accum + segLen && nextStep <= maxAbsDist) {
        const f = segLen > 0 ? (nextStep - accum) / segLen : 0;
        samples.push({
          lat: aLat + (bLat - aLat) * f,
          lon: aLon + (bLon - aLon) * f,
          bearing: segBearing,
          relDist: dir * nextStep,
        });
        nextStep += 20;
      }
      accum += segLen;
      if (accum >= maxAbsDist) break;
      i += dir;
    }
  };

  pushSegmentSamples(mIdx, 0, -1, chevStartDistBefore);
  pushSegmentSamples(mIdx, coords.length - 1, 1, chevEndDistAfter);

  const chevColorMain: [number, number, number] = isDark ? [0.22, 0.85, 1.0] : [0.98, 0.99, 1.0];
  for (const s of samples) {
    const [x, y] = toXY(s.lon, s.lat);
    const z = sampleElev(s.lon, s.lat) + 0.24;
    const rad = (s.bearing * Math.PI) / 180;
    const ux = Math.sin(rad);
    const uy = Math.cos(rad);
    const rx = uy;
    const ry = -ux;
    const isAfterExitSplit = s.relDist >= 0;
    const rgb: [number, number, number] = isAfterExitSplit
      ? [0.16, 0.94, 0.68]
      : chevColorMain;
    pushChevronOnRoad(pos, norm, col, emit, x, y, z, ux, uy, rx, ry, 2.75, 2.55, rgb, 0.95);
  }

  // 2. Real OSM/OSRM Painted Asphalt Lane Arrows (STRICTLY when maneuver.lanes exists)
  if (Array.isArray(maneuver.lanes) && maneuver.lanes.length >= 2) {
    const laneCount = maneuver.lanes.length;
    const laneWidth = 3.5;
    // Place painted lane arrow rows at -58m and -118m upstream along real approach road
    for (const upstreamDist of [58, 118]) {
      let rem = upstreamDist;
      let i = mIdx;
      while (i > 0) {
        const a = { lon: coords[i - 1][0], lat: coords[i - 1][1] };
        const b = { lon: coords[i][0], lat: coords[i][1] };
        const segLen = haversineMeters(a, b);
        if (segLen >= rem && segLen > 0.5) {
          const f = (segLen - rem) / segLen;
          const ptLon = a.lon + (b.lon - a.lon) * f;
          const ptLat = a.lat + (b.lat - a.lat) * f;
          const brg = bearingDegrees(a, b);
          const rad = (brg * Math.PI) / 180;
          const ux = Math.sin(rad);
          const uy = Math.cos(rad);
          const rx = uy;
          const ry = -ux;
          const [cx, cy] = toXY(ptLon, ptLat);
          const cz = sampleElev(ptLon, ptLat) + 0.19;

          for (let lIdx = 0; lIdx < laneCount; lIdx++) {
            const laneOffset = (lIdx - (laneCount - 1) * 0.5) * laneWidth;
            const lx = cx + rx * laneOffset;
            const ly = cy + ry * laneOffset;
            pushLaneArrowMarking(
              pos,
              norm,
              col,
              emit,
              lx,
              ly,
              cz,
              ux,
              uy,
              rx,
              ry,
              maneuver.lanes[lIdx],
              isDark
            );
          }
          break;
        }
        rem -= segLen;
        i--;
      }
    }
  }

  if (pos.length === 0) return null;

  return {
    anchorLat,
    anchorLon,
    mesh: {
      positions: new Float32Array(pos),
      normals: new Float32Array(norm),
      colors: new Float32Array(col),
      emissive: new Float32Array(emit),
      vertexCount: pos.length / 3,
    },
  };
}
