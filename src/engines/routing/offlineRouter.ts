import {
  BBox,
  GeoPoint,
  GraphEdge,
  RouteManeuver,
  RouteOption,
  RoutingPreferences,
  StoredRoadGraph,
} from '../../types/navigation';
import {
  angleDelta,
  bearingDegrees,
  classifyTurn,
  haversineMeters,
  isPointInBBox,
  lonLatToTile,
  pointToSegmentDistance,
} from '../../utils/geo';
import { getActiveRegionIds, getAllRoadGraphs } from '../storage/offlineDb';
import { getLocalDecodedVectorTile, getLocalPmtilesSummary } from '../storage/tileProtocol';
import { MvtRegionDataBuilder } from '../storage/mvtExtractor';
import { computeLocalSqliteRoutes } from '../storage/localSqliteClient';

function isValidLonLat(lon: number, lat: number): boolean {
  return (
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

class MinHeap {
  private items: { id: number; f: number }[] = [];

  get size(): number {
    return this.items.length;
  }

  push(id: number, f: number): void {
    this.items.push({ id, f });
    this.bubbleUp(this.items.length - 1);
  }

  pop(): { id: number; f: number } | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(i: number): void {
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.items[i].f >= this.items[p].f) break;
      [this.items[i], this.items[p]] = [this.items[p], this.items[i]];
      i = p;
    }
  }

  private sinkDown(i: number): void {
    const n = this.items.length;
    while (true) {
      let smallest = i;
      const l = (i << 1) + 1;
      const r = l + 1;
      if (l < n && this.items[l].f < this.items[smallest].f) smallest = l;
      if (r < n && this.items[r].f < this.items[smallest].f) smallest = r;
      if (smallest === i) break;
      [this.items[i], this.items[smallest]] = [this.items[smallest], this.items[i]];
      i = smallest;
    }
  }
}

function edgeAllowsVehicle(edge: GraphEdge, prefs: RoutingPreferences): boolean {
  const bikeAllowed = (edge.flags & 16) !== 0;
  const footAllowed = (edge.flags & 32) !== 0;
  const carAllowed = (edge.flags & 64) !== 0;
  if (prefs.vehicle === 'car' || prefs.vehicle === 'motorcycle') return carAllowed;
  if (prefs.vehicle === 'bicycle') return bikeAllowed;
  return footAllowed;
}

interface EdgeSnapCandidate {
  nodeId: number;
  fromId: number;
  toId: number;
  snappedPoint: GeoPoint;
  dist: number;
  edgeName?: string;
}

function computeVehicleWeakComponents(
  graph: StoredRoadGraph,
  prefs: RoutingPreferences
): { compId: Int32Array; compSize: Map<number, number> } {
  const n = graph.nodes.length;
  const revAdj: number[][] = Array.from({ length: n }, () => []);
  for (let u = 0; u < n; u++) {
    const edges = graph.adj[u];
    if (!edges) continue;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!edgeAllowsVehicle(e, prefs)) continue;
      if (e.to >= 0 && e.to < n) {
        revAdj[e.to].push(u);
      }
    }
  }

  const compId = new Int32Array(n);
  const compSize = new Map<number, number>();
  const queue: number[] = [];
  let currentComp = 0;

  for (let i = 0; i < n; i++) {
    if (compId[i] !== 0) continue;
    const outEdges = graph.adj[i];
    let hasAllowed = revAdj[i].length > 0;
    if (!hasAllowed && outEdges) {
      for (let j = 0; j < outEdges.length; j++) {
        if (edgeAllowsVehicle(outEdges[j], prefs)) {
          hasAllowed = true;
          break;
        }
      }
    }
    if (!hasAllowed) continue;

    currentComp++;
    compId[i] = currentComp;
    queue.length = 0;
    queue.push(i);
    let head = 0;
    while (head < queue.length) {
      const u = queue[head++];
      const edges = graph.adj[u];
      if (edges) {
        for (let j = 0; j < edges.length; j++) {
          const e = edges[j];
          if (!edgeAllowsVehicle(e, prefs)) continue;
          const v = e.to;
          if (v >= 0 && v < n && compId[v] === 0) {
            compId[v] = currentComp;
            queue.push(v);
          }
        }
      }
      const inc = revAdj[u];
      for (let j = 0; j < inc.length; j++) {
        const v = inc[j];
        if (compId[v] === 0) {
          compId[v] = currentComp;
          queue.push(v);
        }
      }
    }
    compSize.set(currentComp, queue.length);
  }

  return { compId, compSize };
}

/**
 * True edge-segment snap-to-road projection: projects `pt` perpendicularly onto all
 * nearby accessible road edges `(u -> v)` instead of jumping up to 500m to vertices.
 * Preserves connected-component diversity so small isolated driveways never crowd out
 * the main navigable street network.
 */
function findSnappedEdgeCandidates(
  graph: StoredRoadGraph,
  pt: GeoPoint,
  prefs: RoutingPreferences,
  role: 'origin' | 'destination',
  maxCandidates = 20,
  maxSnapDist = 2500,
  originHeading?: number,
  components?: { compId: Int32Array; compSize: Map<number, number> }
): EdgeSnapCandidate[] {
  const latDegPad = Math.max(0.008, (maxSnapDist / 110574) * 1.35);
  const cosLat = Math.max(0.25, Math.cos((pt.lat * Math.PI) / 180));
  const lonDegPad = Math.max(0.012, (maxSnapDist / (111320 * cosLat)) * 1.35);

  let maxCompId = 0;
  let maxCompSize = 0;
  if (components) {
    for (const [id, sz] of components.compSize.entries()) {
      if (sz > maxCompSize) {
        maxCompSize = sz;
        maxCompId = id;
      }
    }
  }

  const raw: (EdgeSnapCandidate & { score: number })[] = [];

  for (let u = 0; u < graph.nodes.length; u++) {
    const a = graph.nodes[u];
    const edges = graph.adj[u];
    if (!edges || edges.length === 0) continue;

    const dLatA = Math.abs(a.lat - pt.lat);
    const dLonA = Math.abs(a.lon - pt.lon);
    for (let j = 0; j < edges.length; j++) {
      const e = edges[j];
      if (!edgeAllowsVehicle(e, prefs)) continue;
      const b = graph.nodes[e.to];
      if (!b) continue;
      if (
        dLatA > latDegPad &&
        Math.abs(b.lat - pt.lat) > latDegPad &&
        Math.sign(a.lat - pt.lat) === Math.sign(b.lat - pt.lat)
      ) {
        continue;
      }
      if (
        dLonA > lonDegPad &&
        Math.abs(b.lon - pt.lon) > lonDegPad &&
        Math.sign(a.lon - pt.lon) === Math.sign(b.lon - pt.lon)
      ) {
        continue;
      }

      const proj = pointToSegmentDistance(pt, { lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon });
      if (proj.dist > maxSnapDist) continue;

      const primaryNodeId = role === 'origin' ? e.to : u;
      const deg = graph.adj[primaryNodeId]?.length ?? 0;
      const cId = components?.compId[primaryNodeId] ?? 0;
      const cSz = cId > 0 ? components?.compSize.get(cId) ?? 0 : 0;
      const isDeadIsland = cSz > 0 && cSz < 15;
      const tinyIslandPenalty = isDeadIsland ? 50000 : (cId === maxCompId ? -35 : 0);

      let headingPenalty = 0;
      if (role === 'origin' && typeof originHeading === 'number' && Number.isFinite(originHeading)) {
        const brg = bearingDegrees({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon });
        const hd = Math.abs(angleDelta(originHeading, brg));
        headingPenalty = hd > 75 ? (hd - 75) * 0.65 : hd * 0.14;
      }
      const score = proj.dist + (deg >= 2 ? 0 : 8) + tinyIslandPenalty + headingPenalty;

      raw.push({
        nodeId: primaryNodeId,
        fromId: u,
        toId: e.to,
        snappedPoint: proj.closest,
        dist: proj.dist,
        edgeName: e.name,
        score,
      });

      const altNodeId = role === 'origin' ? u : e.to;
      const altCId = components?.compId[altNodeId] ?? 0;
      const altCSz = altCId > 0 ? components?.compSize.get(altCId) ?? 0 : 0;
      const altDeadIsland = altCSz > 0 && altCSz < 15;
      const altIslandPenalty = altDeadIsland ? 50000 : (altCId === maxCompId ? -35 : 0);
      const hasReverse = graph.adj[e.to]?.some((rev) => rev.to === u && edgeAllowsVehicle(rev, prefs));
      if (hasReverse || proj.dist <= 85) {
        raw.push({
          nodeId: altNodeId,
          fromId: u,
          toId: e.to,
          snappedPoint: proj.closest,
          dist: proj.dist,
          edgeName: e.name,
          score: proj.dist + (hasReverse ? 2 : 12) + altIslandPenalty + (role === 'origin' ? headingPenalty * 0.75 : 0),
        });
      }
    }
  }

  raw.sort((x, y) => x.score - y.score);

  const picked: EdgeSnapCandidate[] = [];
  const seenNodes = new Set<number>();
  const perCompCount = new Map<number, number>();

  for (const cand of raw) {
    if (seenNodes.has(cand.nodeId)) continue;
    const cid = components ? components.compId[cand.nodeId] : 0;
    const used = perCompCount.get(cid) ?? 0;
    if (components && cid > 0 && cid !== maxCompId && used >= 2) continue;
    seenNodes.add(cand.nodeId);
    perCompCount.set(cid, used + 1);
    picked.push({
      nodeId: cand.nodeId,
      fromId: cand.fromId,
      toId: cand.toId,
      snappedPoint: cand.snappedPoint,
      dist: cand.dist,
      edgeName: cand.edgeName,
    });
    if (picked.length >= maxCandidates) break;
  }
  return picked;
}

function edgeSpeedKmh(edge: GraphEdge, prefs: RoutingPreferences): number {
  switch (prefs.vehicle) {
    case 'bicycle':
      return Math.min(edge.speedCar, 18);
    case 'pedestrian':
      return 5;
    case 'motorcycle':
      return edge.speedCar;
    case 'car':
    default:
      return edge.speedCar;
  }
}

function edgeCostSeconds(
  edge: GraphEdge,
  fromId: number,
  prefs: RoutingPreferences,
  penalizedEdges?: Set<string>,
  mode: 'balanced' | 'shortest' = 'balanced'
): number {
  const isToll = (edge.flags & 1) !== 0;
  const isFerry = (edge.flags & 2) !== 0;
  const isUnpaved = (edge.flags & 4) !== 0;
  const isMotorway = (edge.flags & 8) !== 0;
  const bikeAllowed = (edge.flags & 16) !== 0;
  const footAllowed = (edge.flags & 32) !== 0;
  const carAllowed = (edge.flags & 64) !== 0;

  if ((prefs.vehicle === 'car' || prefs.vehicle === 'motorcycle') && !carAllowed) return Infinity;
  if (prefs.vehicle === 'bicycle' && !bikeAllowed) return Infinity;
  if (prefs.vehicle === 'pedestrian' && !footAllowed) return Infinity;

  const spdKmh = edgeSpeedKmh(edge, prefs);
  const speedMps = Math.max(1.2, spdKmh / 3.6);

  let cost: number;
  if (mode === 'shortest') {
    cost = edge.dist * (spdKmh <= 16 ? 1.2 : 1.0);
  } else {
    const motorwayAccessPenalty = isMotorway ? 35 : 0;
    const distPenalty = (prefs.vehicle === 'car' || prefs.vehicle === 'motorcycle') ? edge.dist * 0.024 : 0;
    cost = edge.dist / speedMps + motorwayAccessPenalty + distPenalty;
  }

  if (prefs.avoidTolls && isToll) cost *= 8;
  if (prefs.avoidFerries && isFerry) cost *= 12;
  if (prefs.avoidUnpaved && isUnpaved) cost *= 5;
  if (prefs.avoidMotorways && isMotorway) cost *= 6;

  if (penalizedEdges && penalizedEdges.has(`${fromId}:${edge.to}`)) {
    cost *= 3.2;
  }

  return cost;
}

function runAStar(
  graph: StoredRoadGraph,
  startId: number,
  goalId: number,
  prefs: RoutingPreferences,
  penalizedEdges?: Set<string>,
  mode: 'balanced' | 'shortest' = 'balanced'
): { nodePath: number[]; edges: GraphEdge[]; totalDist: number; totalSec: number; hasToll: boolean; hasFerry: boolean } | null {
  const goalNode = graph.nodes[goalId];
  const maxSpeedMps =
    mode === 'shortest'
      ? 1.0
      : prefs.vehicle === 'pedestrian'
        ? 1.5
        : prefs.vehicle === 'bicycle'
          ? 5.5
          : 34;

  const gScore = new Map<number, number>();
  const cameFrom = new Map<number, { prev: number; edge: GraphEdge }>();
  const closed = new Set<number>();
  const heap = new MinHeap();

  gScore.set(startId, 0);
  heap.push(
    startId,
    haversineMeters(graph.nodes[startId], goalNode) / maxSpeedMps
  );

  let iterations = 0;
  const maxIterations = Math.max(220000, Math.min(450000, graph.nodes.length));

  while (heap.size > 0 && iterations++ < maxIterations) {
    const curr = heap.pop()!;
    if (curr.id === goalId) {
      const nodePath: number[] = [goalId];
      const edges: GraphEdge[] = [];
      let totalDist = 0;
      let totalSec = 0;
      let hasToll = false;
      let hasFerry = false;

      let cursor = goalId;
      while (cursor !== startId) {
        const entry = cameFrom.get(cursor);
        if (!entry) break;
        edges.push(entry.edge);
        nodePath.push(entry.prev);
        totalDist += entry.edge.dist;
        totalSec += entry.edge.dist / Math.max(1.2, edgeSpeedKmh(entry.edge, prefs) / 3.6);
        if ((entry.edge.flags & 1) !== 0) hasToll = true;
        if ((entry.edge.flags & 2) !== 0) hasFerry = true;
        cursor = entry.prev;
      }
      nodePath.reverse();
      edges.reverse();
      return { nodePath, edges, totalDist, totalSec, hasToll, hasFerry };
    }

    if (closed.has(curr.id)) continue;
    closed.add(curr.id);

    const neighbors = graph.adj[curr.id];
    if (!neighbors) continue;
    const baseG = gScore.get(curr.id) ?? Infinity;
    const prevEntry = cameFrom.get(curr.id);
    const currNode = graph.nodes[curr.id];
    const inBearing =
      prevEntry && currNode
        ? bearingDegrees(graph.nodes[prevEntry.prev], currNode)
        : null;

    for (const edge of neighbors) {
      if (closed.has(edge.to)) continue;
      let w = edgeCostSeconds(edge, curr.id, prefs, penalizedEdges, mode);
      if (!Number.isFinite(w)) continue;
      if (inBearing !== null && currNode && graph.nodes[edge.to]) {
        const outBearing = bearingDegrees(currNode, graph.nodes[edge.to]);
        const turnDeg = Math.abs(angleDelta(inBearing, outBearing));
        if (turnDeg >= 132) {
          w += mode === 'shortest' ? 45.0 : 14.0;
        } else if (turnDeg >= 48) {
          w += mode === 'shortest' ? 12.0 : 3.5;
        }
      }
      const tentativeG = baseG + w;
      if (tentativeG < (gScore.get(edge.to) ?? Infinity)) {
        cameFrom.set(edge.to, { prev: curr.id, edge });
        gScore.set(edge.to, tentativeG);
        const h = haversineMeters(graph.nodes[edge.to], goalNode) / maxSpeedMps;
        heap.push(edge.to, tentativeG + h);
      }
    }
  }

  return null;
}

function buildManeuversFromPath(
  graph: StoredRoadGraph,
  nodePath: number[],
  edges: GraphEdge[],
  prefs: RoutingPreferences,
  snappedStart?: GeoPoint,
  snappedGoal?: GeoPoint,
  startStreetName?: string,
  prependedStartCoord = false,
  totalCoordsLen = nodePath.length
): RouteManeuver[] {
  const maneuvers: RouteManeuver[] = [];
  if (nodePath.length < 1) return maneuvers;

  const coordOffset = prependedStartCoord ? 1 : 0;
  const firstNode = graph.nodes[nodePath[0]];
  const departLoc = snappedStart ?? { lat: firstNode.lat, lon: firstNode.lon };

  if (edges.length === 0 || nodePath.length < 2) {
    const endLoc = snappedGoal ?? departLoc;
    const directDist = haversineMeters(departLoc, endLoc);
    maneuvers.push({
      id: 'm-0',
      type: 'depart',
      streetName: startStreetName || '',
      distanceMeters: directDist,
      durationSeconds: directDist / Math.max(1.2, (prefs.vehicle === 'pedestrian' ? 5 : 30) / 3.6),
      location: departLoc,
      coordinateIndex: 0,
    });
    maneuvers.push({
      id: 'm-1',
      type: 'arrive',
      streetName: '',
      distanceMeters: 0,
      durationSeconds: 0,
      location: endLoc,
      coordinateIndex: Math.max(0, totalCoordsLen - 1),
    });
    return maneuvers;
  }

  let accumDist = prependedStartCoord
    ? haversineMeters(departLoc, { lat: firstNode.lat, lon: firstNode.lon })
    : 0;
  let accumSec = accumDist / Math.max(1.2, edgeSpeedKmh(edges[0], prefs) / 3.6);
  let currentStreet = edges[0]?.name || startStreetName || '';
  let stepStartIdx = 0;

  maneuvers.push({
    id: 'm-0',
    type: 'depart',
    streetName: currentStreet,
    ...(edges[0]?.ref ? { roadRef: edges[0].ref } : {}),
    ...(edges[0]?.exits ? { exits: edges[0].exits } : {}),
    ...(edges[0]?.destination ? { destinations: edges[0].destination.split(/[;,]/).map((d) => d.trim()).filter(Boolean).slice(0, 2) } : {}),
    ...(edges[0]?.postedMaxspeed ? { postedMaxspeedKmh: edges[0].postedMaxspeed } : {}),
    distanceMeters: 0,
    durationSeconds: 0,
    location: departLoc,
    coordinateIndex: 0,
  });

  for (let i = 0; i < edges.length - 1; i++) {
    const e = edges[i];
    const next = edges[i + 1];
    accumDist += e.dist;
    accumSec += e.dist / Math.max(1.2, edgeSpeedKmh(e, prefs) / 3.6);

    const a = graph.nodes[nodePath[i]];
    const b = graph.nodes[nodePath[i + 1]];
    const c = graph.nodes[nodePath[i + 2]];
    const b1 = bearingDegrees(a, b);
    const b2 = bearingDegrees(b, c);
    const turn = classifyTurn(angleDelta(b1, b2));
    const streetChanged = (next.name || '') !== currentStreet && next.name;
    const leavingMotorway = (e.flags & 8) !== 0 && (next.flags & 8) === 0;
    const enteringMotorway = (e.flags & 8) === 0 && (next.flags & 8) !== 0;
    const finalType = leavingMotorway
      ? 'off-ramp'
      : enteringMotorway
        ? 'on-ramp'
        : turn;

    if ((finalType !== 'straight' && accumDist > 25) || (streetChanged && accumDist > 120)) {
      maneuvers[maneuvers.length - 1].distanceMeters = accumDist;
      maneuvers[maneuvers.length - 1].durationSeconds = accumSec;
      maneuvers.push({
        id: `m-${maneuvers.length}`,
        type: finalType,
        streetName: next.name || currentStreet,
        ...(next.ref ? { roadRef: next.ref } : {}),
        ...(next.exits ? { exits: next.exits } : {}),
        ...(next.destination ? { destinations: next.destination.split(/[;,]/).map((d) => d.trim()).filter(Boolean).slice(0, 2) } : {}),
        ...(next.postedMaxspeed ? { postedMaxspeedKmh: next.postedMaxspeed } : {}),
        isJunction: finalType === 'off-ramp' || finalType === 'on-ramp',
        distanceMeters: 0,
        durationSeconds: 0,
        location: { lat: b.lat, lon: b.lon },
        coordinateIndex: Math.min(totalCoordsLen - 1, i + 1 + coordOffset),
      });
      currentStreet = next.name || currentStreet;
      accumDist = 0;
      accumSec = 0;
      stepStartIdx = i + 1;
    }
  }

  const lastEdge = edges[edges.length - 1];
  const lastNode = graph.nodes[nodePath[nodePath.length - 1]];
  const arriveLoc = snappedGoal ?? { lat: lastNode.lat, lon: lastNode.lon };
  const tailDist = haversineMeters({ lat: lastNode.lat, lon: lastNode.lon }, arriveLoc);
  accumDist += lastEdge.dist + tailDist;
  accumSec += (lastEdge.dist + tailDist) / Math.max(1.2, edgeSpeedKmh(lastEdge, prefs) / 3.6);
  if (stepStartIdx < nodePath.length - 1) {
    maneuvers[maneuvers.length - 1].distanceMeters = accumDist;
    maneuvers[maneuvers.length - 1].durationSeconds = accumSec;
  }

  maneuvers.push({
    id: `m-${maneuvers.length}`,
    type: 'arrive',
    streetName: '',
    distanceMeters: 0,
    durationSeconds: 0,
    location: arriveLoc,
    coordinateIndex: Math.max(0, totalCoordsLen - 1),
  });

  return maneuvers;
}

function buildRouteFromGraphSolution(
  id: string,
  fallbackSummary: string,
  isPrimary: boolean,
  graph: StoredRoadGraph,
  res: NonNullable<ReturnType<typeof runAStar>>,
  start: EdgeSnapCandidate,
  goal: EdgeSnapCandidate,
  preferences: RoutingPreferences
): RouteOption | null {
  const coords: [number, number][] = [];
  for (const nodeId of res.nodePath) {
    const n = graph.nodes[nodeId];
    if (n && isValidLonLat(n.lon, n.lat)) {
      coords.push([n.lon, n.lat]);
    }
  }
  if (coords.length === 0) return null;

  let prependedStart = false;
  if (isValidLonLat(start.snappedPoint.lon, start.snappedPoint.lat)) {
    const d0 = haversineMeters(start.snappedPoint, { lon: coords[0][0], lat: coords[0][1] });
    if (d0 > 1.5) {
      coords.unshift([start.snappedPoint.lon, start.snappedPoint.lat]);
      prependedStart = true;
    }
  }

  let appendedGoalDist = 0;
  if (isValidLonLat(goal.snappedPoint.lon, goal.snappedPoint.lat)) {
    const last = coords[coords.length - 1];
    const dN = haversineMeters({ lon: last[0], lat: last[1] }, goal.snappedPoint);
    if (dN > 1.5) {
      coords.push([goal.snappedPoint.lon, goal.snappedPoint.lat]);
      appendedGoalDist = dN;
    }
  }

  if (coords.length < 2) {
    coords.push([goal.snappedPoint.lon, goal.snappedPoint.lat]);
  }

  const startExtraDist = prependedStart
    ? haversineMeters(start.snappedPoint, {
        lon: graph.nodes[res.nodePath[0]].lon,
        lat: graph.nodes[res.nodePath[0]].lat,
      })
    : 0;
  const startSpeedMps = Math.max(
    1.2,
    edgeSpeedKmh(res.edges[0] ?? { speedCar: 40, flags: 64, dist: 10, to: 0 }, preferences) / 3.6
  );
  const totalDist = Math.max(1, res.totalDist + startExtraDist + appendedGoalDist);
  const totalSec = Math.max(1, res.totalSec + (startExtraDist + appendedGoalDist) / startSpeedMps);

  return {
    id,
    summary: res.edges.find((e) => e.name)?.name || start.edgeName || fallbackSummary,
    coordinates: coords,
    distanceMeters: totalDist,
    durationSeconds: totalSec,
    maneuvers: buildManeuversFromPath(
      graph,
      res.nodePath,
      res.edges,
      preferences,
      start.snappedPoint,
      goal.snappedPoint,
      start.edgeName,
      prependedStart,
      coords.length
    ),
    engine: 'offline-graph',
    isPrimary,
    hasToll: res.hasToll,
    hasFerry: res.hasFerry,
  };
}

function solveWithinGraph(
  graph: StoredRoadGraph,
  origin: GeoPoint,
  destination: GeoPoint,
  preferences: RoutingPreferences,
  maxSnapDist: number,
  originHeading?: number
): {
  routes: RouteOption[];
  startSnapDist: number;
  goalSnapDist: number;
} | null {
  const components = computeVehicleWeakComponents(graph, preferences);
  const startOpts = findSnappedEdgeCandidates(
    graph,
    origin,
    preferences,
    'origin',
    18,
    maxSnapDist,
    originHeading,
    components
  );
  const goalOpts = findSnappedEdgeCandidates(
    graph,
    destination,
    preferences,
    'destination',
    18,
    maxSnapDist,
    undefined,
    components
  );
  if (startOpts.length === 0 || goalOpts.length === 0) return null;

  // Prefer (origin, destination) candidate pairs sharing the same reachable road component
  const paired: { s: EdgeSnapCandidate; t: EdgeSnapCandidate; snapSum: number; sameComp: boolean; compSize: number }[] = [];
  for (const s of startOpts) {
    const cs = components.compId[s.nodeId];
    for (const t of goalOpts) {
      const ct = components.compId[t.nodeId];
      const sameComp = cs > 0 && cs === ct;
      const compSize = sameComp ? (components.compSize.get(cs) ?? 0) : 0;
      paired.push({ s, t, snapSum: s.dist + t.dist, sameComp, compSize });
    }
  }
  paired.sort((a, b) => {
    if (a.sameComp !== b.sameComp) return a.sameComp ? -1 : 1;
    if (a.sameComp && b.sameComp && a.compSize !== b.compSize) {
      return b.compSize - a.compSize;
    }
    return a.snapSum - b.snapSum;
  });

  let bestSolution: {
    res: NonNullable<ReturnType<typeof runAStar>>;
    start: EdgeSnapCandidate;
    goal: EdgeSnapCandidate;
    score: number;
  } | null = null;
  let bestSnapSum = Infinity;

  let attempts = 0;
  for (const { s, t, snapSum, sameComp } of paired) {
    if (!sameComp && bestSolution) break;
    if (!sameComp) continue;
    if (bestSolution && attempts >= 8 && snapSum > bestSnapSum + 250) break;
    if (attempts++ >= 24) break;

    if (s.nodeId === t.nodeId) {
      const dist = haversineMeters(s.snappedPoint, t.snappedPoint);
      const directRes: NonNullable<ReturnType<typeof runAStar>> = {
        nodePath: [s.nodeId],
        edges: [],
        totalDist: Math.max(1, dist),
        totalSec: Math.max(1, dist / 8.3),
        hasToll: false,
        hasFerry: false,
      };
      const score = (s.dist + t.dist) / 4 + dist / 8.3;
      if (!bestSolution || score < bestSolution.score) {
        bestSolution = { res: directRes, start: s, goal: t, score };
        bestSnapSum = Math.min(bestSnapSum, snapSum);
      }
      continue;
    }

    const res = runAStar(graph, s.nodeId, t.nodeId, preferences, undefined, 'balanced');
    if (res) {
      const snapPenaltySec = (s.dist + t.dist) / 3.5;
      const score = res.totalSec + res.totalDist * 0.024 + snapPenaltySec;
      if (!bestSolution || score < bestSolution.score) {
        bestSolution = { res, start: s, goal: t, score };
        bestSnapSum = Math.min(bestSnapSum, snapSum);
      }
    }
  }

  // If no same-component pair succeeded, run A* across all close candidate pairs
  if (!bestSolution) {
    for (const s of startOpts) {
      for (const t of goalOpts) {
        if (s.dist > 1500 || t.dist > 1500) continue;
        const res = runAStar(graph, s.nodeId, t.nodeId, preferences, undefined, 'balanced');
        if (res) {
          const score = res.totalSec + res.totalDist * 0.024 + (s.dist + t.dist) / 3.5;
          if (!bestSolution || score < bestSolution.score) {
            bestSolution = { res, start: s, goal: t, score };
          }
        }
      }
      if (bestSolution) break;
    }
  }

  if (!bestSolution) return null;

  let chosenRes = bestSolution.res;
  let secondaryRes: NonNullable<ReturnType<typeof runAStar>> | null = null;

  if (bestSolution.res.nodePath.length >= 3) {
    const shortestRes = runAStar(
      graph,
      bestSolution.start.nodeId,
      bestSolution.goal.nodeId,
      preferences,
      undefined,
      'shortest'
    );
    if (
      shortestRes &&
      shortestRes.totalDist <= bestSolution.res.totalDist * 0.90 &&
      bestSolution.res.totalDist - shortestRes.totalDist >= 300 &&
      shortestRes.totalSec <= bestSolution.res.totalSec * 1.45 + 180
    ) {
      chosenRes = shortestRes;
      secondaryRes = bestSolution.res;
    } else if (
      shortestRes &&
      Math.abs(shortestRes.totalDist - bestSolution.res.totalDist) > 200
    ) {
      secondaryRes = shortestRes;
    }
  }

  if (import.meta.env.DEV) {
    console.log('snappedOrigin:', bestSolution?.start?.snappedPoint ?? null);
  }

  const primaryRoute = buildRouteFromGraphSolution(
    'offline-primary',
    'Local OSM Route',
    true,
    graph,
    chosenRes,
    bestSolution.start,
    bestSolution.goal,
    preferences
  );
  if (!primaryRoute) return null;

  const routes: RouteOption[] = [primaryRoute];

  if (!secondaryRes && chosenRes.nodePath.length >= 2) {
    const penalized = new Set<string>();
    for (let i = 0; i < chosenRes.nodePath.length - 1; i++) {
      penalized.add(`${chosenRes.nodePath[i]}:${chosenRes.nodePath[i + 1]}`);
    }
    const alt = runAStar(
      graph,
      bestSolution.start.nodeId,
      bestSolution.goal.nodeId,
      preferences,
      penalized,
      'balanced'
    );
    if (alt && Math.abs(alt.totalDist - chosenRes.totalDist) > 120) {
      secondaryRes = alt;
    }
  }

  if (secondaryRes && Math.abs(secondaryRes.totalDist - chosenRes.totalDist) > 120) {
    const altRoute = buildRouteFromGraphSolution(
      'offline-alt-1',
      'Alternative OSM Route',
      false,
      graph,
      secondaryRes,
      bestSolution.start,
      bestSolution.goal,
      preferences
    );
    if (altRoute) routes.push(altRoute);
  }

  return {
    routes,
    startSnapDist: bestSolution.start.dist,
    goalSnapDist: bestSolution.goal.dist,
  };
}

export type OfflineRouteDiagnosticStage =
  | 'invalid_coords'
  | 'no_sqlite_db'
  | 'no_stored_graph'
  | 'corridor_too_large'
  | 'corridor_empty'
  | 'snap_or_path_failed'
  | 'ok';

export interface OfflineRouteDiagnostic {
  stage: OfflineRouteDiagnosticStage;
  reason: string;
}

let lastOfflineRouteDiagnostic: OfflineRouteDiagnostic = {
  stage: 'ok',
  reason: '',
};

export function getLastOfflineRouteDiagnostic(): OfflineRouteDiagnostic {
  return lastOfflineRouteDiagnostic;
}

/**
 * Extracts a local urban & corridor street graph directly from the imported PMTiles/MBTiles
 * archive along `origin -> destination`, adaptively scaling zoom (`z14 -> z13 -> z12 -> z11`)
 * for longer trips while adding high-detail `z14` 3x3 endpoint patches when `baseZoom < 14`.
 */
async function buildLocalPmtilesCorridorGraph(
  origin: GeoPoint,
  destination: GeoPoint
): Promise<{ graph: StoredRoadGraph | null; reason?: string; stage?: OfflineRouteDiagnosticStage }> {
  const pmSummary = getLocalPmtilesSummary();
  if (!pmSummary.hasVectorArchive) {
    return { graph: null, stage: 'corridor_empty', reason: 'No local vector PMTiles/MBTiles archive loaded.' };
  }

  const maxAvailZoom = Math.min(14, Math.max(11, pmSummary.maxZoom || 13));
  const padLat = 0.026;
  const padLon = 0.036;
  const minLat = Math.min(origin.lat, destination.lat) - padLat;
  const maxLat = Math.max(origin.lat, destination.lat) + padLat;
  const minLon = Math.min(origin.lon, destination.lon) - padLon;
  const maxLon = Math.max(origin.lon, destination.lon) + padLon;

  const computeBounds = (zoom: number) => {
    const tMin = lonLatToTile(minLon, maxLat, zoom);
    const tMax = lonLatToTile(maxLon, minLat, zoom);
    const minX = Math.min(tMin.x, tMax.x);
    const maxX = Math.max(tMin.x, tMax.x);
    const minY = Math.min(tMin.y, tMax.y);
    const maxY = Math.max(tMin.y, tMax.y);
    const tileCount = (maxX - minX + 1) * (maxY - minY + 1);
    return { minX, maxX, minY, maxY, tileCount };
  };

  let z = maxAvailZoom;
  let grid = computeBounds(z);
  const maxTilesAtZoom = (zoom: number) => (zoom >= 13 ? 64 : 84);
  while (grid.tileCount > maxTilesAtZoom(z) && z > 10) {
    z--;
    grid = computeBounds(z);
  }

  if (grid.tileCount <= 0 || grid.tileCount > 96) {
    const reason = `PMTiles corridor at z${z} spans ${grid.tileCount} tiles (limit: 96). Long trips require a regional SQLite routing DB built from OSM .osm.pbf.`;
    console.warn('[Routing:offline]', reason);
    return { graph: null, stage: 'corridor_too_large', reason };
  }

  const bbox: BBox = [minLon, minLat, maxLon, maxLat];
  const builder = new MvtRegionDataBuilder({
    regionId: 'pmtiles-corridor',
    regionName: 'Local PMTiles',
    bbox,
    graphZoom: z,
    regionTier: 'custom',
    isPriorityState: true,
  });

  const ingestedKeys = new Set<string>();
  let decodedTiles = 0;
  for (let x = grid.minX; x <= grid.maxX; x++) {
    for (let y = grid.minY; y <= grid.maxY; y++) {
      const k = `${z}/${x}/${y}`;
      ingestedKeys.add(k);
      const bytes = await getLocalDecodedVectorTile(z, x, y);
      if (bytes) {
        builder.ingestTile({ z, x, y }, bytes);
        decodedTiles++;
      }
    }
  }

  // If corridor spine stepped down below z14, enrich origin & destination with 3x3 z14 local street tiles
  if (z < maxAvailZoom && maxAvailZoom >= 13) {
    const detailZoom = maxAvailZoom;
    for (const pt of [origin, destination]) {
      const centerTile = lonLatToTile(pt.lon, pt.lat, detailZoom);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const tx = centerTile.x + dx;
          const ty = centerTile.y + dy;
          const dk = `${detailZoom}/${tx}/${ty}`;
          if (ingestedKeys.has(dk)) continue;
          ingestedKeys.add(dk);
          const bytes = await getLocalDecodedVectorTile(detailZoom, tx, ty);
          if (bytes) {
            builder.ingestTile({ z: detailZoom, x: tx, y: ty }, bytes);
            decodedTiles++;
          }
        }
      }
    }
  }

  if (decodedTiles === 0) {
    return { graph: null, stage: 'corridor_empty', reason: `No vector tiles found along corridor at z${z}.` };
  }

  const built = builder.finalize();
  if (built.graph.nodes.length < 2) {
    return {
      graph: null,
      stage: 'corridor_empty',
      reason: `Decoded ${decodedTiles} tiles at z${z} but found < 2 routable road nodes.`,
    };
  }
  return { graph: built.graph };
}

export async function computeOfflineRoutes(
  origin: GeoPoint,
  destination: GeoPoint,
  preferences: RoutingPreferences,
  originHeading?: number
): Promise<RouteOption[] | null> {
  if (!isValidLonLat(origin.lon, origin.lat) || !isValidLonLat(destination.lon, destination.lat)) {
    lastOfflineRouteDiagnostic = { stage: 'invalid_coords', reason: 'Invalid origin or destination coordinates.' };
    return null;
  }

  const [rawGraphs, activeRegionIds] = await Promise.all([
    getAllRoadGraphs(),
    getActiveRegionIds(),
  ]);

  // Priority 1: On-device regional SQLite road database
  const sqliteRoutes = await computeLocalSqliteRoutes(
    origin,
    destination,
    preferences,
    originHeading,
    activeRegionIds.size > 0 ? Array.from(activeRegionIds) : undefined
  );
  if (sqliteRoutes && sqliteRoutes.length > 0) {
    lastOfflineRouteDiagnostic = { stage: 'ok', reason: 'local-sqlite' };
    console.info('[Routing:offline] Computed route from local SQLite database', {
      routes: sqliteRoutes.length,
      distanceMeters: Math.round(sqliteRoutes[0].distanceMeters),
      durationSeconds: Math.round(sqliteRoutes[0].durationSeconds),
      vehicle: preferences.vehicle,
    });
    return sqliteRoutes;
  }

  const graphs =
    activeRegionIds.size > 0
      ? rawGraphs.filter((g) => activeRegionIds.has(g.regionId))
      : rawGraphs;
  const candidates = graphs
    .filter(
      (g) => g.nodes.length > 0 && isPointInBBox(origin, g.bbox) && isPointInBBox(destination, g.bbox)
    )
    .sort((a, b) => {
      const areaA = Math.abs((a.bbox[2] - a.bbox[0]) * (a.bbox[3] - a.bbox[1]));
      const areaB = Math.abs((b.bbox[2] - b.bbox[0]) * (b.bbox[3] - b.bbox[1]));
      return areaA - areaB;
    });

  let bestStored: ReturnType<typeof solveWithinGraph> = null;
  for (const g of candidates) {
    const areaDeg2 = Math.abs((g.bbox[2] - g.bbox[0]) * (g.bbox[3] - g.bbox[1]));
    const maxSnapDist = areaDeg2 > 4 ? 6000 : 2500;
    const solved = solveWithinGraph(g, origin, destination, preferences, maxSnapDist, originHeading);
    if (solved) {
      bestStored = solved;
      break;
    }
  }

  let corridorFailure: { stage?: OfflineRouteDiagnosticStage; reason?: string } | null = null;
  // If no stored graph covered the trip OR the stored graph lacked minor streets (>45m snap offset),
  // build an on-demand high-detail z13/z14 urban street graph directly from loaded local PMTiles.
  if (
    !bestStored ||
    bestStored.startSnapDist > 45 ||
    bestStored.goalSnapDist > 45
  ) {
    const corridor = await buildLocalPmtilesCorridorGraph(origin, destination);
    if (corridor.graph) {
      const corridorSolved = solveWithinGraph(
        corridor.graph,
        origin,
        destination,
        preferences,
        2500,
        originHeading
      );
      if (corridorSolved) {
        const storedSnapSum = bestStored
          ? bestStored.startSnapDist + bestStored.goalSnapDist
          : Infinity;
        const corridorSnapSum = corridorSolved.startSnapDist + corridorSolved.goalSnapDist;
        if (!bestStored || corridorSnapSum + 15 < storedSnapSum) {
          lastOfflineRouteDiagnostic = { stage: 'ok', reason: 'pmtiles-corridor' };
          console.info('[Routing:offline] Using high-detail PMTiles corridor snap-to-road', {
            startSnapMeters: Math.round(corridorSolved.startSnapDist),
            goalSnapMeters: Math.round(corridorSolved.goalSnapDist),
            distanceMeters: Math.round(corridorSolved.routes[0].distanceMeters),
          });
          return corridorSolved.routes;
        }
      } else {
        corridorFailure = {
          stage: 'snap_or_path_failed',
          reason: 'PMTiles corridor graph extracted but snapping or A* pathfinding failed between endpoints.',
        };
      }
    } else {
      corridorFailure = { stage: corridor.stage, reason: corridor.reason };
    }
  }

  if (bestStored) {
    lastOfflineRouteDiagnostic = { stage: 'ok', reason: 'stored-graph' };
    console.info('[Routing:offline] Computed offline route from stored graph', {
      startSnapMeters: Math.round(bestStored.startSnapDist),
      goalSnapMeters: Math.round(bestStored.goalSnapDist),
      distanceMeters: Math.round(bestStored.routes[0]?.distanceMeters ?? 0),
    });
    return bestStored.routes;
  }

  const stage: OfflineRouteDiagnosticStage =
    corridorFailure?.stage ?? (candidates.length === 0 ? 'no_stored_graph' : 'snap_or_path_failed');
  const reason =
    candidates.length === 0
      ? `No local SQLite routing DB or stored road graph covers this trip. ${corridorFailure?.reason ?? 'Import a regional SQLite routing DB or download offline vector tiles for this region.'}`
      : corridorFailure?.reason ??
        `Stored graph found (${candidates.length}) but no connected route could be calculated between origin and destination.`;

  lastOfflineRouteDiagnostic = { stage, reason };
  console.warn('[Routing:offline] Route calculation failed:', {
    stage,
    reason,
    activeRegionCount: activeRegionIds.size,
    storedGraphCandidates: candidates.length,
    origin,
    destination,
  });

  return null;
}
