import * as maplibregl from 'maplibre-gl';
import { MeshBuffers } from './vehicleMesh3D';
import { haversineMeters } from '../../utils/geo';

interface StructureLine {
  kind: 'bridge' | 'tunnel';
  roadClass: string;
  coords: [number, number][];
}

export interface BridgesTunnelsBatch {
  anchorLat: number;
  anchorLon: number;
  mesh: MeshBuffers;
  structureCount: number;
}

function getHalfWidthForClass(roadClass: string): number {
  switch (roadClass) {
    case 'motorway':
    case 'trunk':
      return 6.2;
    case 'motorway_link':
    case 'trunk_link':
    case 'primary':
      return 4.8;
    case 'secondary':
    case 'tertiary':
      return 4.0;
    case 'rail':
      return 2.6;
    default:
      return 3.3;
  }
}

function getBridgeClearance(roadClass: string): number {
  switch (roadClass) {
    case 'motorway':
    case 'trunk':
      return 6.2;
    case 'motorway_link':
    case 'trunk_link':
    case 'primary':
      return 5.4;
    case 'secondary':
    case 'tertiary':
      return 4.8;
    default:
      return 4.2;
  }
}

function smoothBridgeHeight(distFromStart: number, totalLen: number, maxClearance: number): number {
  const rampLen = Math.min(22, totalLen * 0.25);
  if (rampLen <= 0.5) return maxClearance;
  const tStart = Math.min(1, distFromStart / rampLen);
  const tEnd = Math.min(1, (totalLen - distFromStart) / rampLen);
  const ramp = Math.min(tStart, tEnd);
  // Smoothstep for natural bridge abutment rise
  const s = ramp * ramp * (3 - 2 * ramp);
  return 0.45 + (maxClearance - 0.45) * s;
}

function pushQuad3D(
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

function pushOrientedBox(
  pos: number[],
  norm: number[],
  col: number[],
  emit: number[],
  cx: number,
  cy: number,
  cz: number,
  ux: number,
  uy: number,
  rx: number,
  ry: number,
  halfWidth: number,
  halfLen: number,
  halfHeight: number,
  rgb: [number, number, number],
  e = 0
): void {
  const makePt = (sx: number, sy: number, sz: number): [number, number, number] => [
    cx + rx * sx + ux * sy,
    cy + ry * sx + uy * sy,
    cz + sz,
  ];
  const b0 = makePt(-halfWidth, -halfLen, -halfHeight);
  const b1 = makePt(halfWidth, -halfLen, -halfHeight);
  const b2 = makePt(halfWidth, halfLen, -halfHeight);
  const b3 = makePt(-halfWidth, halfLen, -halfHeight);
  const t0 = makePt(-halfWidth, -halfLen, halfHeight);
  const t1 = makePt(halfWidth, -halfLen, halfHeight);
  const t2 = makePt(halfWidth, halfLen, halfHeight);
  const t3 = makePt(-halfWidth, halfLen, halfHeight);

  pushQuad3D(pos, norm, col, emit, t0, t1, t2, t3, [0, 0, 1], rgb, e);
  pushQuad3D(pos, norm, col, emit, b0, b3, b2, b1, [0, 0, -1], rgb, e);
  pushQuad3D(pos, norm, col, emit, b3, t3, t2, b2, [ux, uy, 0], rgb, e);
  pushQuad3D(pos, norm, col, emit, b0, b1, t1, t0, [-ux, -uy, 0], rgb, e);
  pushQuad3D(pos, norm, col, emit, b1, b2, t2, t1, [rx, ry, 0], rgb, e);
  pushQuad3D(pos, norm, col, emit, b0, t0, t3, b3, [-rx, -ry, 0], rgb, e);
}

/**
 * Extracts real OSM bridges & tunnels currently loaded in MapLibre's vector tile cache
 * around the driver/camera and builds a single high-precision metric WebGL batch
 * containing elevated 3D bridge decks, concrete parapets, piers, and 3D tunnel portals.
 */
export function buildBridgesAndTunnelsBatch(
  map: maplibregl.Map,
  centerLat: number,
  centerLon: number,
  isDark: boolean,
  maxRadiusMeters: number,
  maxStructures: number
): BridgesTunnelsBatch | null {
  const style = map.getStyle();
  if (!style?.sources) return null;
  const vecSourceEntry = Object.entries(style.sources).find(
    ([, s]) => (s as { type?: string }).type === 'vector'
  );
  if (!vecSourceEntry) return null;
  const vecSourceId = vecSourceEntry[0];

  let features: ReturnType<maplibregl.Map['querySourceFeatures']> = [];
  try {
    features = map.querySourceFeatures(vecSourceId, {
      sourceLayer: 'transportation',
      filter: ['in', ['get', 'brunnel'], ['literal', ['bridge', 'tunnel']]],
    });
  } catch {
    return null;
  }
  if (!features || features.length === 0) return null;

  const dedup = new Set<string>();
  const collected: { item: StructureLine; dist: number; len: number }[] = [];

  const pushLine = (kind: 'bridge' | 'tunnel', roadClass: string, coords: [number, number][]) => {
    if (coords.length < 2) return;
    if (roadClass === 'path' || roadClass === 'steps' || roadClass === 'pedestrian') return;
    const mid = coords[Math.floor(coords.length / 2)];
    const dist = haversineMeters({ lat: centerLat, lon: centerLon }, { lat: mid[1], lon: mid[0] });
    if (dist > maxRadiusMeters) return;

    let len = 0;
    for (let i = 0; i < coords.length - 1; i++) {
      len += haversineMeters(
        { lat: coords[i][1], lon: coords[i][0] },
        { lat: coords[i + 1][1], lon: coords[i + 1][0] }
      );
    }
    if (len < 12) return;

    const first = coords[0];
    const last = coords[coords.length - 1];
    const key = `${kind}:${roadClass}:${first[0].toFixed(4)},${first[1].toFixed(4)}->${last[0].toFixed(4)},${last[1].toFixed(4)}`;
    if (dedup.has(key)) return;
    dedup.add(key);

    collected.push({ item: { kind, roadClass, coords }, dist, len });
  };

  for (const f of features) {
    const props = (f.properties ?? {}) as Record<string, unknown>;
    const brunnel = props.brunnel;
    if (brunnel !== 'bridge' && brunnel !== 'tunnel') continue;
    const roadClass = typeof props.class === 'string' ? props.class : 'secondary';
    const geom = f.geometry;
    if (!geom) continue;
    if (geom.type === 'LineString') {
      pushLine(brunnel, roadClass, geom.coordinates as [number, number][]);
    } else if (geom.type === 'MultiLineString') {
      for (const line of geom.coordinates) {
        pushLine(brunnel, roadClass, line as [number, number][]);
      }
    }
  }

  if (collected.length === 0) return null;

  collected.sort((a, b) => a.dist - b.dist);
  const picked = collected.slice(0, maxStructures).map((c) => c.item);

  const cosLat = Math.cos((centerLat * Math.PI) / 180);
  const toLocalXY = (lon: number, lat: number): [number, number] => [
    (lon - centerLon) * cosLat * 111320,
    (lat - centerLat) * 111320,
  ];
  const hasTerrain = Boolean(map.getTerrain());
  const sampleElev = (lon: number, lat: number): number =>
    hasTerrain ? (map.queryTerrainElevation([lon, lat]) ?? 0) : 0;

  // Palette tuned for daylight & moonlit night legibility
  const deckAsphalt: [number, number, number] = isDark ? [0.22, 0.29, 0.4] : [0.25, 0.3, 0.37];
  const parapetCol: [number, number, number] = isDark ? [0.58, 0.67, 0.78] : [0.85, 0.88, 0.92];
  const undersideCol: [number, number, number] = isDark ? [0.32, 0.39, 0.49] : [0.54, 0.59, 0.65];
  const pierCol: [number, number, number] = isDark ? [0.46, 0.55, 0.66] : [0.68, 0.72, 0.78];

  const portalConcrete: [number, number, number] = isDark ? [0.5, 0.58, 0.7] : [0.76, 0.79, 0.83];
  const portalDarkMouth: [number, number, number] = [0.03, 0.05, 0.09];
  const tunnelLampBar: [number, number, number] = isDark ? [1.0, 0.82, 0.42] : [0.95, 0.78, 0.35];
  const tunnelRoadShade: [number, number, number] = isDark ? [0.08, 0.12, 0.18] : [0.14, 0.17, 0.22];

  const pos: number[] = [];
  const norm: number[] = [];
  const col: number[] = [];
  const emit: number[] = [];

  // Count tunnel endpoints across all segments to detect exterior mouths vs internal tile splits
  const tunnelEndpoints: { lon: number; lat: number; x: number; y: number; ux: number; uy: number; halfW: number; z: number }[] = [];

  for (const st of picked) {
    const hw = getHalfWidthForClass(st.roadClass);
    const coords = st.coords;
    const pts: { x: number; y: number; groundZ: number; cumDist: number }[] = [];
    let cum = 0;
    for (let i = 0; i < coords.length; i++) {
      const [lon, lat] = coords[i];
      const [x, y] = toLocalXY(lon, lat);
      if (i > 0) {
        cum += Math.hypot(x - pts[i - 1].x, y - pts[i - 1].y);
      }
      pts.push({ x, y, groundZ: sampleElev(lon, lat), cumDist: cum });
    }
    const totalLen = cum;
    if (totalLen < 10) continue;

    if (st.kind === 'bridge') {
      const maxClr = getBridgeClearance(st.roadClass);
      const deckThick = 0.7;
      const wallW = 0.42;
      const wallH = 0.95;
      let nextPierDist = 18;

      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 0.8) continue;

        const ux = dx / segLen;
        const uy = dy / segLen;
        // Right vector
        const rx = uy;
        const ry = -ux;

        const zA = a.groundZ + smoothBridgeHeight(a.cumDist, totalLen, maxClr);
        const zB = b.groundZ + smoothBridgeHeight(b.cumDist, totalLen, maxClr);

        // Bridge asphalt deck top & underside girder
        const dA0: [number, number, number] = [a.x - rx * hw, a.y - ry * hw, zA];
        const dA1: [number, number, number] = [a.x + rx * hw, a.y + ry * hw, zA];
        const dB1: [number, number, number] = [b.x + rx * hw, b.y + ry * hw, zB];
        const dB0: [number, number, number] = [b.x - rx * hw, b.y - ry * hw, zB];

        pushQuad3D(pos, norm, col, emit, dA0, dA1, dB1, dB0, [0, 0, 1], deckAsphalt);

        // Side fascia girders
        const gA0: [number, number, number] = [dA0[0], dA0[1], zA - deckThick];
        const gA1: [number, number, number] = [dA1[0], dA1[1], zA - deckThick];
        const gB1: [number, number, number] = [dB1[0], dB1[1], zB - deckThick];
        const gB0: [number, number, number] = [dB0[0], dB0[1], zB - deckThick];

        pushQuad3D(pos, norm, col, emit, gA1, dA1, dB1, gB1, [rx, ry, 0], undersideCol);
        pushQuad3D(pos, norm, col, emit, dA0, gA0, gB0, dB0, [-rx, -ry, 0], undersideCol);
        pushQuad3D(pos, norm, col, emit, gA0, gB0, gB1, gA1, [0, 0, -1], undersideCol);

        // Concrete parapets / guardrails on both edges
        for (const side of [-1, 1]) {
          const innerOff = side * (hw - wallW * 0.5);
          const outerOff = side * (hw + wallW * 0.5);
          const pAIn: [number, number, number] = [a.x + rx * innerOff, a.y + ry * innerOff, zA + wallH];
          const pAOut: [number, number, number] = [a.x + rx * outerOff, a.y + ry * outerOff, zA + wallH];
          const pBOut: [number, number, number] = [b.x + rx * outerOff, b.y + ry * outerOff, zB + wallH];
          const pBIn: [number, number, number] = [b.x + rx * innerOff, b.y + ry * innerOff, zB + wallH];
          const pABaseOut: [number, number, number] = [a.x + rx * outerOff, a.y + ry * outerOff, zA - 0.1];
          const pBBaseOut: [number, number, number] = [b.x + rx * outerOff, b.y + ry * outerOff, zB - 0.1];
          const pABaseIn: [number, number, number] = [a.x + rx * innerOff, a.y + ry * innerOff, zA];
          const pBBaseIn: [number, number, number] = [b.x + rx * innerOff, b.y + ry * innerOff, zB];

          // Top cap
          pushQuad3D(pos, norm, col, emit, pAIn, pAOut, pBOut, pBIn, [0, 0, 1], parapetCol);
          // Outer wall
          pushQuad3D(pos, norm, col, emit, pABaseOut, pAOut, pBOut, pBBaseOut, [side * rx, side * ry, 0], parapetCol);
          // Inner wall
          pushQuad3D(pos, norm, col, emit, pABaseIn, pBBaseIn, pBIn, pAIn, [-side * rx, -side * ry, 0], parapetCol);
        }

        // Vertical support piers down to terrain/water
        while (nextPierDist <= b.cumDist - 10) {
          const f = (nextPierDist - a.cumDist) / segLen;
          if (f >= 0 && f <= 1) {
            const px = a.x + dx * f;
            const py = a.y + dy * f;
            const pzGround = a.groundZ + (b.groundZ - a.groundZ) * f;
            const pzDeck = zA + (zB - zA) * f - deckThick;
            const pierH = Math.max(1.5, pzDeck - pzGround + 1.5);
            const pierCz = pzDeck - pierH * 0.5 + 0.2;
            const lateralOffsets = hw >= 5.2 ? [-hw * 0.55, hw * 0.55] : [0];
            for (const latOff of lateralOffsets) {
              pushOrientedBox(
                pos, norm, col, emit,
                px + rx * latOff, py + ry * latOff, pierCz,
                ux, uy, rx, ry,
                0.55, 0.55, pierH * 0.5,
                pierCol
              );
            }
          }
          nextPierDist += 32;
        }
      }
    } else {
      // Tunnel recessed surface strip so underground sections stand out cleanly
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 0.8) continue;
        const ux = dx / segLen;
        const uy = dy / segLen;
        const rx = uy;
        const ry = -ux;
        const thw = hw * 1.06;
        pushQuad3D(
          pos, norm, col, emit,
          [a.x - rx * thw, a.y - ry * thw, a.groundZ + 0.14],
          [a.x + rx * thw, a.y + ry * thw, a.groundZ + 0.14],
          [b.x + rx * thw, b.y + ry * thw, b.groundZ + 0.14],
          [b.x - rx * thw, b.y - ry * thw, b.groundZ + 0.14],
          [0, 0, 1],
          tunnelRoadShade
        );
      }

      // Record both ends (inward unit tangent points INTO the tunnel)
      const p0 = pts[0];
      const p1 = pts[1];
      const d0 = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
      tunnelEndpoints.push({
        lon: coords[0][0],
        lat: coords[0][1],
        x: p0.x,
        y: p0.y,
        ux: (p1.x - p0.x) / d0,
        uy: (p1.y - p0.y) / d0,
        halfW: hw,
        z: p0.groundZ,
      });

      const pn = pts[pts.length - 1];
      const pPrev = pts[pts.length - 2];
      const dn = Math.hypot(pPrev.x - pn.x, pPrev.y - pn.y) || 1;
      tunnelEndpoints.push({
        lon: coords[coords.length - 1][0],
        lat: coords[coords.length - 1][1],
        x: pn.x,
        y: pn.y,
        ux: (pPrev.x - pn.x) / dn,
        uy: (pPrev.y - pn.y) / dn,
        halfW: hw,
        z: pn.groundZ,
      });
    }
  }

  // Place 3D Concrete Portal Arches ONLY at exterior tunnel mouths (skip endpoints touching another tunnel segment)
  for (let i = 0; i < tunnelEndpoints.length; i++) {
    const ep = tunnelEndpoints[i];
    let connectedInternally = false;
    for (let j = 0; j < tunnelEndpoints.length; j++) {
      if (i === j) continue;
      const other = tunnelEndpoints[j];
      if (Math.hypot(ep.x - other.x, ep.y - other.y) < 7.5) {
        connectedInternally = true;
        break;
      }
    }
    if (connectedInternally) continue;

    const rx = ep.uy;
    const ry = -ep.ux;
    const hw = ep.halfW;
    const portalHeight = 5.4;
    const wallHalfW = 0.85;
    const wallHalfLen = 2.6;
    const baseZ = ep.z;

    // Left & right concrete wingwalls
    for (const side of [-1, 1]) {
      pushOrientedBox(
        pos, norm, col, emit,
        ep.x + rx * (side * (hw + wallHalfW)) + ep.ux * 2.2,
        ep.y + ry * (side * (hw + wallHalfW)) + ep.uy * 2.2,
        baseZ + portalHeight * 0.5,
        ep.ux, ep.uy, rx, ry,
        wallHalfW, wallHalfLen, portalHeight * 0.5,
        portalConcrete
      );
    }

    // Top concrete portal crown spanning across the road
    pushOrientedBox(
      pos, norm, col, emit,
      ep.x + ep.ux * 2.2,
      ep.y + ep.uy * 2.2,
      baseZ + portalHeight + 0.65,
      ep.ux, ep.uy, rx, ry,
      hw + wallHalfW * 2.0, wallHalfLen, 0.78,
      portalConcrete
    );

    // Warm glowing tunnel mouth indicator strip under the lintel
    pushOrientedBox(
      pos, norm, col, emit,
      ep.x - ep.ux * 0.45,
      ep.y - ep.uy * 0.45,
      baseZ + portalHeight - 0.12,
      ep.ux, ep.uy, rx, ry,
      hw * 0.82, 0.25, 0.16,
      tunnelLampBar,
      1.0
    );

    // Deep recessed dark tunnel interior box immediately behind the portal face
    pushOrientedBox(
      pos, norm, col, emit,
      ep.x + ep.ux * 4.4,
      ep.y + ep.uy * 4.4,
      baseZ + portalHeight * 0.48,
      ep.ux, ep.uy, rx, ry,
      hw * 0.96, 2.3, portalHeight * 0.48,
      portalDarkMouth
    );
  }

  if (pos.length === 0) return null;

  return {
    anchorLat: centerLat,
    anchorLon: centerLon,
    structureCount: picked.length,
    mesh: {
      positions: new Float32Array(pos),
      normals: new Float32Array(norm),
      colors: new Float32Array(col),
      emissive: new Float32Array(emit),
      vertexCount: pos.length / 3,
    },
  };
}
