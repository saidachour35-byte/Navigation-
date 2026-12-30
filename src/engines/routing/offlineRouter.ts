import {
  GeoPoint,
  GraphEdge,
  RouteManeuver,
  RouteOption,
  RoutingPreferences,
  StoredRoadGraph,
} from '../../types/navigation';
import { angleDelta, bearingDegrees, classifyTurn, haversineMeters, isPointInBBox } from '../../utils/geo';
import { getAllRoadGraphs } from '../storage/offlineDb';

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

function findCandidateNodes(
  graph: StoredRoadGraph,
  pt: GeoPoint,
  prefs: RoutingPreferences,
  maxCandidates = 3,
  maxSnapDist = 2500
): { id: number; dist: number }[] {
  const accessible: { id: number; lat: number; lon: number; dist: number; deg: number }[] = [];
  let bestAny: { id: number; dist: number } | null = null;

  for (let i = 0; i < graph.nodes.length; i++) {
    const n = graph.nodes[i];
    const edges = graph.adj[n.id];
    if (!edges || edges.length === 0) continue;
    const d = haversineMeters(pt, { lat: n.lat, lon: n.lon });
    if (d > maxSnapDist) continue;
    if (!bestAny || d < bestAny.dist) {
      bestAny = { id: n.id, dist: d };
    }
    let accessibleCount = 0;
    for (let j = 0; j < edges.length; j++) {
      if (edgeAllowsVehicle(edges[j], prefs)) accessibleCount++;
    }
    if (accessibleCount > 0) {
      accessible.push({ id: n.id, lat: n.lat, lon: n.lon, dist: d, deg: accessibleCount });
    }
  }

  accessible.sort((a, b) => {
    const aConn = a.deg >= 2 ? 0 : 1;
    const bConn = b.deg >= 2 ? 0 : 1;
    if (aConn !== bConn && Math.abs(a.dist - b.dist) < 500) return aConn - bConn;
    return a.dist - b.dist;
  });

  const picked: { id: number; dist: number; lat: number; lon: number }[] = [];
  for (const c of accessible) {
    if (c.dist > maxSnapDist && picked.length > 0) break;
    const tooClose = picked.some(
      (p) => haversineMeters({ lat: p.lat, lon: p.lon }, { lat: c.lat, lon: c.lon }) < 220
    );
    if (!tooClose) {
      picked.push(c);
      if (picked.length >= maxCandidates) break;
    }
  }
  if (picked.length === 0 && bestAny) return [bestAny];
  return picked.map(({ id, dist }) => ({ id, dist }));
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
  penalizedEdges?: Set<string>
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

  const speedMps = Math.max(1.2, edgeSpeedKmh(edge, prefs) / 3.6);
  let cost = edge.dist / speedMps;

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
  penalizedEdges?: Set<string>
): { nodePath: number[]; edges: GraphEdge[]; totalDist: number; totalSec: number; hasToll: boolean; hasFerry: boolean } | null {
  const goalNode = graph.nodes[goalId];
  const maxSpeedMps =
    prefs.vehicle === 'pedestrian' ? 1.5 : prefs.vehicle === 'bicycle' ? 5.5 : 34;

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

    for (const edge of neighbors) {
      if (closed.has(edge.to)) continue;
      const w = edgeCostSeconds(edge, curr.id, prefs, penalizedEdges);
      if (!Number.isFinite(w)) continue;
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
  prefs: RoutingPreferences
): RouteManeuver[] {
  const maneuvers: RouteManeuver[] = [];
  if (nodePath.length < 2) return maneuvers;

  let accumDist = 0;
  let accumSec = 0;
  let currentStreet = edges[0]?.name || '';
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
    location: { lat: graph.nodes[nodePath[0]].lat, lon: graph.nodes[nodePath[0]].lon },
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
        coordinateIndex: i + 1,
      });
      currentStreet = next.name || currentStreet;
      accumDist = 0;
      accumSec = 0;
      stepStartIdx = i + 1;
    }
  }

  const lastEdge = edges[edges.length - 1];
  accumDist += lastEdge.dist;
  accumSec += lastEdge.dist / Math.max(1.2, edgeSpeedKmh(lastEdge, prefs) / 3.6);
  if (stepStartIdx < nodePath.length - 1) {
    maneuvers[maneuvers.length - 1].distanceMeters = accumDist;
    maneuvers[maneuvers.length - 1].durationSeconds = accumSec;
  }

  const lastNode = graph.nodes[nodePath[nodePath.length - 1]];
  maneuvers.push({
    id: `m-${maneuvers.length}`,
    type: 'arrive',
    streetName: '',
    distanceMeters: 0,
    durationSeconds: 0,
    location: { lat: lastNode.lat, lon: lastNode.lon },
    coordinateIndex: nodePath.length - 1,
  });

  return maneuvers;
}

export async function computeOfflineRoutes(
  origin: GeoPoint,
  destination: GeoPoint,
  preferences: RoutingPreferences
): Promise<RouteOption[] | null> {
  const graphs = await getAllRoadGraphs();
  const candidates = graphs
    .filter(
      (g) => g.nodes.length > 0 && isPointInBBox(origin, g.bbox) && isPointInBBox(destination, g.bbox)
    )
    .sort((a, b) => {
      const areaA = Math.abs((a.bbox[2] - a.bbox[0]) * (a.bbox[3] - a.bbox[1]));
      const areaB = Math.abs((b.bbox[2] - b.bbox[0]) * (b.bbox[3] - b.bbox[1]));
      return areaA - areaB;
    });

  let matching: StoredRoadGraph | null = null;
  let primary: ReturnType<typeof runAStar> = null;
  let start: { id: number; dist: number } | null = null;
  let goal: { id: number; dist: number } | null = null;

  for (const g of candidates) {
    const areaDeg2 = Math.abs((g.bbox[2] - g.bbox[0]) * (g.bbox[3] - g.bbox[1]));
    const maxSnapDist = areaDeg2 > 4 ? 6000 : 2500;
    const startOpts = findCandidateNodes(g, origin, preferences, 3, maxSnapDist);
    const goalOpts = findCandidateNodes(g, destination, preferences, 3, maxSnapDist);
    for (const s of startOpts) {
      if (s.dist > maxSnapDist) continue;
      for (const t of goalOpts) {
        if (t.dist > maxSnapDist) continue;
        const res = runAStar(g, s.id, t.id, preferences);
        if (res) {
          matching = g;
          primary = res;
          start = s;
          goal = t;
          break;
        }
      }
      if (primary) break;
    }
    if (primary) break;
  }
  if (!matching || !primary || !start || !goal) return null;

  const routes: RouteOption[] = [
    {
      id: 'offline-primary',
      summary: primary.edges.find((e) => e.name)?.name || 'Local OSM Route',
      coordinates: primary.nodePath.map((id) => [matching.nodes[id].lon, matching.nodes[id].lat]),
      distanceMeters: primary.totalDist,
      durationSeconds: primary.totalSec,
      maneuvers: buildManeuversFromPath(matching, primary.nodePath, primary.edges, preferences),
      engine: 'offline-graph',
      isPrimary: true,
      hasToll: primary.hasToll,
      hasFerry: primary.hasFerry,
    },
  ];

  // Try finding one distinct alternative route by penalizing edges from primary path
  const penalized = new Set<string>();
  for (let i = 0; i < primary.nodePath.length - 1; i++) {
    penalized.add(`${primary.nodePath[i]}:${primary.nodePath[i + 1]}`);
  }
  const alt = runAStar(matching, start.id, goal.id, preferences, penalized);
  if (alt && Math.abs(alt.totalDist - primary.totalDist) > 120) {
    routes.push({
      id: 'offline-alt-1',
      summary: alt.edges.find((e) => e.name)?.name || 'Alternative OSM Route',
      coordinates: alt.nodePath.map((id) => [matching.nodes[id].lon, matching.nodes[id].lat]),
      distanceMeters: alt.totalDist,
      durationSeconds: alt.totalSec,
      maneuvers: buildManeuversFromPath(matching, alt.nodePath, alt.edges, preferences),
      engine: 'offline-graph',
      isPrimary: false,
      hasToll: alt.hasToll,
      hasFerry: alt.hasFerry,
    });
  }

  return routes;
}
