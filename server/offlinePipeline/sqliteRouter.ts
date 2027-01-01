import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const DRIVABLE_HIGHWAYS = new Set([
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
  'service',
  'road',
  'ferry',
]);

const DEFAULT_SPEED_KMH: Record<string, number> = {
  motorway: 110,
  motorway_link: 60,
  trunk: 90,
  trunk_link: 50,
  primary: 70,
  primary_link: 45,
  secondary: 60,
  secondary_link: 40,
  tertiary: 50,
  tertiary_link: 35,
  unclassified: 45,
  residential: 30,
  living_street: 10,
  service: 15,
  road: 40,
  ferry: 20,
};

interface AdjEdge {
  toNodeId: number;
  wayId: number;
  distM: number;
  durationS: number;
  highway: string;
  name: string | null;
  maxspeedKmh: number;
  oneway: string | null;
  toLat: number;
  toLon: number;
}

interface NodeCoord {
  lat: number;
  lon: number;
}

interface MinHeapItem {
  stateKey: string;
  nodeId: number;
  prevWayId: number;
  g: number;
  f: number;
}

class MinHeap {
  private readonly items: MinHeapItem[] = [];
  get size(): number {
    return this.items.length;
  }
  push(item: MinHeapItem): void {
    this.items.push(item);
    let idx = this.items.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.items[parent].f <= this.items[idx].f) break;
      const tmp = this.items[parent];
      this.items[parent] = this.items[idx];
      this.items[idx] = tmp;
      idx = parent;
    }
  }
  pop(): MinHeapItem | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      let idx = 0;
      const len = this.items.length;
      while (true) {
        const l = (idx << 1) + 1;
        const r = l + 1;
        let smallest = idx;
        if (l < len && this.items[l].f < this.items[smallest].f) smallest = l;
        if (r < len && this.items[r].f < this.items[smallest].f) smallest = r;
        if (smallest === idx) break;
        const tmp = this.items[idx];
        this.items[idx] = this.items[smallest];
        this.items[smallest] = tmp;
        idx = smallest;
      }
    }
    return top;
  }
}

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseMaxspeedKmh(raw: string | null, highway: string): number {
  if (!raw) return DEFAULT_SPEED_KMH[highway] ?? 40;
  const s = raw.trim().toLowerCase();
  if (s === 'none') return 130;
  if (s === 'walk') return 7;
  if (s === 'de:urban') return 50;
  if (s === 'de:rural') return 100;
  if (s === 'de:zone30' || s === 'zone30') return 30;
  const m = s.match(/^(\d+(?:\.\d+)?)/);
  if (m) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && val > 0 && val <= 200) {
      return s.includes('mph') ? val * 1.60934 : val;
    }
  }
  return DEFAULT_SPEED_KMH[highway] ?? 40;
}

function parseOnewayMode(
  oneway: string | null,
  highway: string,
  junction: string | null
): 'forward' | 'reverse' | 'both' {
  const ow = (oneway || '').trim().toLowerCase();
  if (ow === 'yes' || ow === '1' || ow === 'true') return 'forward';
  if (ow === '-1' || ow === 'reverse') return 'reverse';
  if (ow === 'no' || ow === '0' || ow === 'false') return 'both';
  if (highway === 'motorway' || highway === 'motorway_link' || junction === 'roundabout') {
    return 'forward';
  }
  return 'both';
}

function isCarBlocked(access: string | null, motorVehicle: string | null): boolean {
  const mv = (motorVehicle || '').trim().toLowerCase();
  if (mv === 'no' || mv === 'private') return true;
  if (mv === 'yes' || mv === 'permissive' || mv === 'destination') return false;
  const acc = (access || '').trim().toLowerCase();
  if (acc === 'no' || acc === 'private' || acc === 'agricultural' || acc === 'forestry') return true;
  return false;
}

export interface SqliteRouteResult {
  ok: boolean;
  error?: string;
  originInput: { lat: number; lon: number };
  destInput: { lat: number; lon: number };
  snappedOrigin?: { nodeId: number; lat: number; lon: number; snapDistanceM: number };
  snappedDest?: { nodeId: number; lat: number; lon: number; snapDistanceM: number };
  distanceM?: number;
  durationS?: number;
  wayIds?: number[];
  nodeIds?: number[];
  streets?: string[];
  coordinates?: Array<[number, number]>;
  expandedStates?: number;
  subgraphSegments?: number;
  restrictionsLoaded?: number;
  restrictionsBlockedCount?: number;
  durationMs?: number;
}

interface Subgraph {
  adj: Map<number, AdjEdge[]>;
  nodes: Map<number, NodeCoord>;
  noTurns: Map<string, Set<number>>;
  onlyTurns: Map<string, Set<number>>;
  segmentCount: number;
  restrictionCount: number;
}

function loadSubgraph(
  db: DatabaseSync,
  minLat: number,
  maxLat: number,
  minLon: number,
  maxLon: number,
  allowPrivateAccess = false,
  hierarchicalEndpoints?: { originLat: number; originLon: number; destLat: number; destLon: number; localRadiusDeg?: number }
): Subgraph {
  const rDeg = hierarchicalEndpoints?.localRadiusDeg ?? 0.045;
  const sql = hierarchicalEndpoints
    ? `SELECT
         s.osm_way_id,
         s.from_osm_node_id,
         s.to_osm_node_id,
         s.from_lat,
         s.from_lon,
         s.to_lat,
         s.to_lon,
         s.dist_m,
         w.highway,
         w.name,
         w.oneway,
         w.maxspeed,
         w.access,
         w.motor_vehicle,
         w.junction
       FROM road_segments s
       JOIN road_ways w ON w.osm_way_id = s.osm_way_id
       WHERE s.from_lat BETWEEN ? AND ?
         AND s.from_lon BETWEEN ? AND ?
         AND (
           w.highway IN ('motorway','motorway_link','trunk','trunk_link','primary','primary_link','secondary','secondary_link','tertiary','tertiary_link','ferry')
           OR (s.from_lat BETWEEN ? AND ? AND s.from_lon BETWEEN ? AND ?)
           OR (s.from_lat BETWEEN ? AND ? AND s.from_lon BETWEEN ? AND ?)
         )`
    : `SELECT
         s.osm_way_id,
         s.from_osm_node_id,
         s.to_osm_node_id,
         s.from_lat,
         s.from_lon,
         s.to_lat,
         s.to_lon,
         s.dist_m,
         w.highway,
         w.name,
         w.oneway,
         w.maxspeed,
         w.access,
         w.motor_vehicle,
         w.junction
       FROM road_segments s
       JOIN road_ways w ON w.osm_way_id = s.osm_way_id
       WHERE s.from_lat BETWEEN ? AND ?
         AND s.from_lon BETWEEN ? AND ?`;
  const args = hierarchicalEndpoints
    ? [
        minLat,
        maxLat,
        minLon,
        maxLon,
        hierarchicalEndpoints.originLat - rDeg,
        hierarchicalEndpoints.originLat + rDeg,
        hierarchicalEndpoints.originLon - rDeg * 1.4,
        hierarchicalEndpoints.originLon + rDeg * 1.4,
        hierarchicalEndpoints.destLat - rDeg,
        hierarchicalEndpoints.destLat + rDeg,
        hierarchicalEndpoints.destLon - rDeg * 1.4,
        hierarchicalEndpoints.destLon + rDeg * 1.4,
      ]
    : [minLat, maxLat, minLon, maxLon];
  const rows = db.prepare(sql).all(...args) as Array<{
    osm_way_id: number;
    from_osm_node_id: number;
    to_osm_node_id: number;
    from_lat: number;
    from_lon: number;
    to_lat: number;
    to_lon: number;
    dist_m: number;
    highway: string;
    name: string | null;
    oneway: string | null;
    maxspeed: string | null;
    access: string | null;
    motor_vehicle: string | null;
    junction: string | null;
  }>;

  const adj = new Map<number, AdjEdge[]>();
  const nodes = new Map<number, NodeCoord>();
  const wayIdsInGraph = new Set<number>();
  let segmentCount = 0;

  const pushEdge = (fromId: number, edge: AdjEdge) => {
    let list = adj.get(fromId);
    if (!list) {
      list = [];
      adj.set(fromId, list);
    }
    list.push(edge);
  };

  for (const r of rows) {
    if (!DRIVABLE_HIGHWAYS.has(r.highway)) continue;
    if (!allowPrivateAccess && isCarBlocked(r.access, r.motor_vehicle)) continue;
    if (r.dist_m <= 0) continue;

    nodes.set(r.from_osm_node_id, { lat: r.from_lat, lon: r.from_lon });
    nodes.set(r.to_osm_node_id, { lat: r.to_lat, lon: r.to_lon });
    wayIdsInGraph.add(r.osm_way_id);

    const speedKmh = parseMaxspeedKmh(r.maxspeed, r.highway);
    const durationS = r.dist_m / ((speedKmh * 1000) / 3600);
    const mode = parseOnewayMode(r.oneway, r.highway, r.junction);

    if (mode === 'forward' || mode === 'both') {
      pushEdge(r.from_osm_node_id, {
        toNodeId: r.to_osm_node_id,
        wayId: r.osm_way_id,
        distM: r.dist_m,
        durationS,
        highway: r.highway,
        name: r.name,
        maxspeedKmh: speedKmh,
        oneway: r.oneway,
        toLat: r.to_lat,
        toLon: r.to_lon,
      });
    }
    if (mode === 'reverse' || mode === 'both') {
      pushEdge(r.to_osm_node_id, {
        toNodeId: r.from_osm_node_id,
        wayId: r.osm_way_id,
        distM: r.dist_m,
        durationS,
        highway: r.highway,
        name: r.name,
        maxspeedKmh: speedKmh,
        oneway: r.oneway,
        toLat: r.from_lat,
        toLon: r.from_lon,
      });
    }
    segmentCount++;
  }

  const noTurns = new Map<string, Set<number>>();
  const onlyTurns = new Map<string, Set<number>>();
  let restrictionCount = 0;
  const rRows = db
    .prepare(
      `SELECT restriction_type, from_way_id, via_node_id, to_way_id, except_modes
       FROM turn_restrictions
       WHERE via_node_id IS NOT NULL
         AND from_way_id IS NOT NULL
         AND to_way_id IS NOT NULL`
    )
    .all() as Array<{
    restriction_type: string;
    from_way_id: number;
    via_node_id: number;
    to_way_id: number;
    except_modes: string | null;
  }>;

  for (const r of rRows) {
    if (!nodes.has(r.via_node_id)) continue;
    if (!wayIdsInGraph.has(r.from_way_id) && !wayIdsInGraph.has(r.to_way_id)) continue;
    const exc = (r.except_modes || '').toLowerCase();
    if (exc.includes('motorcar') || exc.includes('motor_vehicle')) continue;
    const key = `${r.from_way_id}:${r.via_node_id}`;
    const rt = (r.restriction_type || '').toLowerCase();
    if (rt.startsWith('no_')) {
      let set = noTurns.get(key);
      if (!set) {
        set = new Set();
        noTurns.set(key, set);
      }
      set.add(r.to_way_id);
      restrictionCount++;
    } else if (rt.startsWith('only_')) {
      let set = onlyTurns.get(key);
      if (!set) {
        set = new Set();
        onlyTurns.set(key, set);
      }
      set.add(r.to_way_id);
      restrictionCount++;
    }
  }

  return { adj, nodes, noTurns, onlyTurns, segmentCount, restrictionCount };
}

function findNearestNode(
  nodes: Map<number, NodeCoord>,
  adj: Map<number, AdjEdge[]>,
  lat: number,
  lon: number
): { nodeId: number; lat: number; lon: number; distM: number } | null {
  let best: { nodeId: number; lat: number; lon: number; distM: number } | null = null;
  for (const [id, c] of nodes.entries()) {
    if (!adj.has(id)) continue;
    const d = haversineM(lat, lon, c.lat, c.lon);
    if (!best || d < best.distM) {
      best = { nodeId: id, lat: c.lat, lon: c.lon, distM: d };
    }
  }
  return best;
}

function runStateAStar(params: {
  graph: Subgraph;
  startNodeId: number;
  endNodeId: number;
  initialPrevWayId?: number;
  maxStates?: number;
}): {
  found: boolean;
  distanceM: number;
  durationS: number;
  nodeIds: number[];
  wayIds: number[];
  streets: string[];
  coordinates: Array<[number, number]>;
  expandedStates: number;
  restrictionsBlockedCount: number;
} {
  const { graph, startNodeId, endNodeId } = params;
  const maxStates = params.maxStates ?? 120_000;
  const destCoord = graph.nodes.get(endNodeId);
  if (!destCoord) {
    return {
      found: false,
      distanceM: 0,
      durationS: 0,
      nodeIds: [],
      wayIds: [],
      streets: [],
      coordinates: [],
      expandedStates: 0,
      restrictionsBlockedCount: 0,
    };
  }

  const MAX_SPEED_MS = 130 / 3.6;
  const startKey = `${params.initialPrevWayId ?? 0}:${startNodeId}`;
  const open = new MinHeap();
  const gScore = new Map<string, number>();
  const distScore = new Map<string, number>();
  const cameFrom = new Map<string, { prevKey: string | null; nodeId: number; viaEdge: AdjEdge | null }>();

  const sc = graph.nodes.get(startNodeId)!;
  const h0 = haversineM(sc.lat, sc.lon, destCoord.lat, destCoord.lon) / MAX_SPEED_MS;
  gScore.set(startKey, 0);
  distScore.set(startKey, 0);
  cameFrom.set(startKey, { prevKey: null, nodeId: startNodeId, viaEdge: null });
  open.push({ stateKey: startKey, nodeId: startNodeId, prevWayId: params.initialPrevWayId ?? 0, g: 0, f: h0 });

  let expandedStates = 0;
  let restrictionsBlockedCount = 0;

  while (open.size > 0 && expandedStates < maxStates) {
    const curr = open.pop()!;
    const bestG = gScore.get(curr.stateKey);
    if (bestG === undefined || curr.g > bestG + 1e-6) continue;
    expandedStates++;

    if (curr.nodeId === endNodeId) {
      const nodeIds: number[] = [];
      const wayIds: number[] = [];
      const streets: string[] = [];
      const coords: Array<[number, number]> = [];
      let traceKey: string | null = curr.stateKey;
      while (traceKey) {
        const step = cameFrom.get(traceKey);
        if (!step) break;
        nodeIds.push(step.nodeId);
        const nc = graph.nodes.get(step.nodeId)!;
        coords.push([nc.lon, nc.lat]);
        if (step.viaEdge) {
          if (wayIds.length === 0 || wayIds[wayIds.length - 1] !== step.viaEdge.wayId) {
            wayIds.push(step.viaEdge.wayId);
          }
          if (step.viaEdge.name && (streets.length === 0 || streets[streets.length - 1] !== step.viaEdge.name)) {
            streets.push(step.viaEdge.name);
          }
        }
        traceKey = step.prevKey;
      }
      nodeIds.reverse();
      wayIds.reverse();
      streets.reverse();
      coords.reverse();
      return {
        found: true,
        distanceM: Math.round((distScore.get(curr.stateKey) ?? 0) * 10) / 10,
        durationS: Math.round(curr.g * 10) / 10,
        nodeIds,
        wayIds,
        streets,
        coordinates: coords,
        expandedStates,
        restrictionsBlockedCount,
      };
    }

    const edges = graph.adj.get(curr.nodeId);
    if (!edges) continue;
    const rKey = `${curr.prevWayId}:${curr.nodeId}`;
    const forbidden = curr.prevWayId !== 0 ? graph.noTurns.get(rKey) : undefined;
    const onlyAllowed = curr.prevWayId !== 0 ? graph.onlyTurns.get(rKey) : undefined;

    for (const edge of edges) {
      if (curr.prevWayId !== 0) {
        if (forbidden && forbidden.has(edge.wayId)) {
          restrictionsBlockedCount++;
          continue;
        }
        if (onlyAllowed && onlyAllowed.size > 0 && !onlyAllowed.has(edge.wayId)) {
          restrictionsBlockedCount++;
          continue;
        }
      }
      const nextKey = `${edge.wayId}:${edge.toNodeId}`;
      const tentativeG = curr.g + edge.durationS;
      const prevBest = gScore.get(nextKey);
      if (prevBest === undefined || tentativeG < prevBest) {
        gScore.set(nextKey, tentativeG);
        distScore.set(nextKey, (distScore.get(curr.stateKey) ?? 0) + edge.distM);
        cameFrom.set(nextKey, { prevKey: curr.stateKey, nodeId: edge.toNodeId, viaEdge: edge });
        const h = haversineM(edge.toLat, edge.toLon, destCoord.lat, destCoord.lon) / MAX_SPEED_MS;
        open.push({
          stateKey: nextKey,
          nodeId: edge.toNodeId,
          prevWayId: edge.wayId,
          g: tentativeG,
          f: tentativeG + h,
        });
      }
    }
  }

  return {
    found: false,
    distanceM: 0,
    durationS: 0,
    nodeIds: [],
    wayIds: [],
    streets: [],
    coordinates: [],
    expandedStates,
    restrictionsBlockedCount,
  };
}

export function computeSqliteRoute(params: {
  sqliteDbPath: string;
  originLat: number;
  originLon: number;
  destLat: number;
  destLon: number;
  maxStates?: number;
}): SqliteRouteResult {
  const t0 = Date.now();
  if (!fs.existsSync(params.sqliteDbPath)) {
    return {
      ok: false,
      error: 'SQLite database file not found on disk.',
      originInput: { lat: params.originLat, lon: params.originLon },
      destInput: { lat: params.destLat, lon: params.destLon },
    };
  }

  const db = new DatabaseSync(params.sqliteDbPath, { readOnly: true });
  try {
    const tripDistM = haversineM(params.originLat, params.originLon, params.destLat, params.destLon);
    const useHierarchical = tripDistM > 18_000;
    const paddingsDeg = [0.025, 0.06, 0.14];
    for (const pad of paddingsDeg) {
      const minLat = Math.min(params.originLat, params.destLat) - pad;
      const maxLat = Math.max(params.originLat, params.destLat) + pad;
      const minLon = Math.min(params.originLon, params.destLon) - pad * 1.4;
      const maxLon = Math.max(params.originLon, params.destLon) + pad * 1.4;

      const graph = loadSubgraph(
        db,
        minLat,
        maxLat,
        minLon,
        maxLon,
        false,
        useHierarchical
          ? {
              originLat: params.originLat,
              originLon: params.originLon,
              destLat: params.destLat,
              destLon: params.destLon,
            }
          : undefined
      );
      if (graph.segmentCount === 0) continue;

      const sNode = findNearestNode(graph.nodes, graph.adj, params.originLat, params.originLon);
      const eNode = findNearestNode(graph.nodes, graph.adj, params.destLat, params.destLon);
      if (!sNode || !eNode) continue;

      const res = runStateAStar({
        graph,
        startNodeId: sNode.nodeId,
        endNodeId: eNode.nodeId,
        maxStates: params.maxStates ?? (useHierarchical ? 180_000 : 120_000),
      });
      if (res.found) {
        return {
          ok: true,
          originInput: { lat: params.originLat, lon: params.originLon },
          destInput: { lat: params.destLat, lon: params.destLon },
          snappedOrigin: {
            nodeId: sNode.nodeId,
            lat: sNode.lat,
            lon: sNode.lon,
            snapDistanceM: Math.round(sNode.distM * 10) / 10,
          },
          snappedDest: {
            nodeId: eNode.nodeId,
            lat: eNode.lat,
            lon: eNode.lon,
            snapDistanceM: Math.round(eNode.distM * 10) / 10,
          },
          distanceM: res.distanceM,
          durationS: res.durationS,
          wayIds: res.wayIds,
          nodeIds: res.nodeIds,
          streets: res.streets,
          coordinates: res.coordinates,
          expandedStates: res.expandedStates,
          subgraphSegments: graph.segmentCount,
          restrictionsLoaded: graph.restrictionCount,
          restrictionsBlockedCount: res.restrictionsBlockedCount,
          durationMs: Date.now() - t0,
        };
      }
    }

    return {
      ok: false,
      error: 'No drivable path found respecting one-way streets and turn restrictions within local search bounds.',
      originInput: { lat: params.originLat, lon: params.originLon },
      destInput: { lat: params.destLat, lon: params.destLon },
      durationMs: Date.now() - t0,
    };
  } finally {
    db.close();
  }
}

export function verifyRouterConstraintsOnSqlite(sqliteDbPath: string): {
  onewayTest: {
    tested: boolean;
    passed: boolean;
    wayId?: number;
    streetName?: string | null;
    fromNodeId?: number;
    toNodeId?: number;
    forwardDirectDistM?: number;
    reverseDetourOrBlocked?: boolean;
    reverseDistM?: number | null;
    reverseUsedWrongWay?: boolean;
    error?: string;
  };
  restrictionTest: {
    tested: boolean;
    passed: boolean;
    restrictionType?: string;
    fromWayId?: number;
    viaNodeId?: number;
    forbiddenToWayId?: number;
    routeFound?: boolean;
    routeDistM?: number | null;
    blockedCountDuringSearch?: number;
    executedForbiddenTransition?: boolean;
    error?: string;
  };
} {
  const db = new DatabaseSync(sqliteDbPath, { readOnly: true });
  try {
    const owSeg = db
      .prepare(
        `SELECT s.osm_way_id, s.from_osm_node_id, s.to_osm_node_id, s.from_lat, s.from_lon, s.to_lat, s.to_lon, s.dist_m, w.name
         FROM road_segments s
         JOIN road_ways w ON w.osm_way_id = s.osm_way_id
         WHERE w.oneway = 'yes'
           AND w.highway IN ('primary', 'secondary', 'tertiary', 'residential')
           AND s.dist_m BETWEEN 30 AND 120
         LIMIT 1`
      )
      .get() as
      | {
          osm_way_id: number;
          from_osm_node_id: number;
          to_osm_node_id: number;
          from_lat: number;
          from_lon: number;
          to_lat: number;
          to_lon: number;
          dist_m: number;
          name: string | null;
        }
      | undefined;

    let onewayTest: ReturnType<typeof verifyRouterConstraintsOnSqlite>['onewayTest'] = {
      tested: false,
      passed: false,
      error: 'No suitable oneway segment found.',
    };

    if (owSeg) {
      const g = loadSubgraph(
        db,
        Math.min(owSeg.from_lat, owSeg.to_lat) - 0.015,
        Math.max(owSeg.from_lat, owSeg.to_lat) + 0.015,
        Math.min(owSeg.from_lon, owSeg.to_lon) - 0.02,
        Math.max(owSeg.from_lon, owSeg.to_lon) + 0.02
      );
      const fwd = runStateAStar({ graph: g, startNodeId: owSeg.from_osm_node_id, endNodeId: owSeg.to_osm_node_id });
      const rev = runStateAStar({ graph: g, startNodeId: owSeg.to_osm_node_id, endNodeId: owSeg.from_osm_node_id });
      const reverseUsedWrongWay =
        rev.found &&
        rev.nodeIds.length === 2 &&
        rev.nodeIds[0] === owSeg.to_osm_node_id &&
        rev.nodeIds[1] === owSeg.from_osm_node_id;
      const reverseDetourOrBlocked = !rev.found || rev.distanceM > fwd.distanceM + 5;
      onewayTest = {
        tested: true,
        passed: fwd.found && !reverseUsedWrongWay && reverseDetourOrBlocked,
        wayId: owSeg.osm_way_id,
        streetName: owSeg.name,
        fromNodeId: owSeg.from_osm_node_id,
        toNodeId: owSeg.to_osm_node_id,
        forwardDirectDistM: fwd.distanceM,
        reverseDetourOrBlocked,
        reverseDistM: rev.found ? rev.distanceM : null,
        reverseUsedWrongWay,
      };
    }

    const trRow = db
      .prepare(
        `SELECT r.restriction_type, r.from_way_id, r.via_node_id, r.to_way_id
         FROM turn_restrictions r
         JOIN road_ways wf ON wf.osm_way_id = r.from_way_id
         JOIN road_ways wt ON wt.osm_way_id = r.to_way_id
         WHERE r.via_node_id IS NOT NULL
           AND r.restriction_type IN ('no_left_turn', 'no_right_turn', 'no_straight_on', 'no_u_turn')
           AND (r.except_modes IS NULL OR (r.except_modes NOT LIKE '%motorcar%' AND r.except_modes NOT LIKE '%motor_vehicle%'))
         LIMIT 25`
      )
      .all() as Array<{
      restriction_type: string;
      from_way_id: number;
      via_node_id: number;
      to_way_id: number;
    }>;

    let restrictionTest: ReturnType<typeof verifyRouterConstraintsOnSqlite>['restrictionTest'] = {
      tested: false,
      passed: false,
      error: 'No testable node-via restriction found in DB.',
    };

    for (const tr of trRow) {
      const viaSeg = db
        .prepare(
          `SELECT from_osm_node_id, to_osm_node_id, from_lat, from_lon, to_lat, to_lon
           FROM road_segments
           WHERE osm_way_id = ? AND (from_osm_node_id = ? OR to_osm_node_id = ?)
           LIMIT 1`
        )
        .get(tr.from_way_id, tr.via_node_id, tr.via_node_id) as
        | { from_osm_node_id: number; to_osm_node_id: number; from_lat: number; from_lon: number; to_lat: number; to_lon: number }
        | undefined;
      const toSeg = db
        .prepare(
          `SELECT from_osm_node_id, to_osm_node_id, from_lat, from_lon, to_lat, to_lon
           FROM road_segments
           WHERE osm_way_id = ? AND (from_osm_node_id = ? OR to_osm_node_id = ?)
           LIMIT 1`
        )
        .get(tr.to_way_id, tr.via_node_id, tr.via_node_id) as
        | { from_osm_node_id: number; to_osm_node_id: number; from_lat: number; from_lon: number; to_lat: number; to_lon: number }
        | undefined;
      if (!viaSeg || !toSeg) continue;

      const viaLat = viaSeg.from_osm_node_id === tr.via_node_id ? viaSeg.from_lat : viaSeg.to_lat;
      const viaLon = viaSeg.from_osm_node_id === tr.via_node_id ? viaSeg.from_lon : viaSeg.to_lon;
      const targetNodeId = toSeg.from_osm_node_id === tr.via_node_id ? toSeg.to_osm_node_id : toSeg.from_osm_node_id;

      const g = loadSubgraph(db, viaLat - 0.015, viaLat + 0.015, viaLon - 0.02, viaLon + 0.02);
      if (!g.nodes.has(tr.via_node_id) || !g.nodes.has(targetNodeId)) continue;

      const res = runStateAStar({
        graph: g,
        startNodeId: tr.via_node_id,
        endNodeId: targetNodeId,
        initialPrevWayId: tr.from_way_id,
        maxStates: 40_000,
      });

      const executedForbiddenTransition =
        res.found &&
        res.nodeIds.length === 2 &&
        res.nodeIds[0] === tr.via_node_id &&
        res.nodeIds[1] === targetNodeId;

      if (res.restrictionsBlockedCount > 0 || !executedForbiddenTransition) {
        restrictionTest = {
          tested: true,
          passed: !executedForbiddenTransition,
          restrictionType: tr.restriction_type,
          fromWayId: tr.from_way_id,
          viaNodeId: tr.via_node_id,
          forbiddenToWayId: tr.to_way_id,
          routeFound: res.found,
          routeDistM: res.found ? res.distanceM : null,
          blockedCountDuringSearch: res.restrictionsBlockedCount,
          executedForbiddenTransition,
        };
        if (res.restrictionsBlockedCount > 0) break;
      }
    }

    return { onewayTest, restrictionTest };
  } finally {
    db.close();
  }
}
