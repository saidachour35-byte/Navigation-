import * as maplibregl from 'maplibre-gl';
import {
  GeoPoint,
  MapVisualStyleId,
  ResolvedQualityTier,
  RouteManeuver,
  RouteOption,
  VehicleIconId,
} from '../types/navigation';
import {
  buildMeshBuffers,
  buildTreeMesh,
  buildVehicleMesh,
  MeshBuffers,
} from '../engines/map/vehicleMesh3D';
import {
  BridgesTunnelsBatch,
  buildBridgesAndTunnelsBatch,
} from '../engines/map/bridgesAndTunnels3D';
import {
  buildDetailedBuildingsBatch,
  DetailedBuildingsBatch,
  extractVectorTileBuildings,
  OsmBuildingFeature,
} from '../engines/map/buildings3D';
import {
  buildJunctionGuideBatch,
  JunctionGuideBatch,
} from '../engines/map/junctionGuide3D';
import { bearingDegrees, haversineMeters } from '../utils/geo';
import { hasLocalAerialCoverAt } from '../engines/storage/tileProtocol';

interface GpuMesh {
  posBuf: WebGLBuffer;
  normBuf: WebGLBuffer;
  colBuf: WebGLBuffer;
  emitBuf: WebGLBuffer;
  count: number;
}

interface EnvProp {
  lat: number;
  lon: number;
  bearing: number;
  scale: number;
  kind: 'tree-pine' | 'tree-broad' | 'lamp';
}

interface AmbientCar {
  lat: number;
  lon: number;
  heading: number;
  speedMps: number;
  distAlong: number;
  laneOffset: number;
  color: string;
}

export interface World3DLayerState {
  carPosition: GeoPoint | null;
  followCar?: boolean;
  carHeading: number;
  vehicleIconId: VehicleIconId;
  vehicleColor: string;
  isDark: boolean;
  visualStyle: MapVisualStyleId;
  isOnline: boolean;
  hasOfflineAerial: boolean;
  qualityTier: ResolvedQualityTier;
  show3DBuildings: boolean;
  showEnvironment3D: boolean;
  showAmbientTraffic: boolean;
  route: RouteOption | null;
  activeManeuver: RouteManeuver | null;
  junctionZoomActive: boolean;
  osmBuildings: OsmBuildingFeature[];
}

const WORLD_VS = `
attribute vec3 a_pos;
attribute vec3 a_norm;
attribute vec3 a_col;
attribute float a_emit;
uniform mat4 u_mvp;
varying vec3 v_norm;
varying vec3 v_col;
varying float v_emit;
void main() {
  v_norm = a_norm;
  v_col = a_col;
  v_emit = a_emit;
  gl_Position = u_mvp * vec4(a_pos, 1.0);
}
`;

const WORLD_FS = `
precision mediump float;
varying vec3 v_norm;
varying vec3 v_col;
varying float v_emit;
uniform float u_ambient;
uniform float u_alpha;
uniform float u_nightLights;
uniform float u_specStrength;
uniform vec3 u_lightDir;
void main() {
  vec3 n = normalize(v_norm);
  vec3 l = normalize(u_lightDir);
  float diff = max(0.0, dot(n, l));
  float skyFill = 0.5 + 0.5 * n.z;
  float shade = u_ambient + (1.0 - u_ambient) * (0.64 * diff + 0.36 * skyFill);
  float emitGain = u_nightLights * v_emit;
  vec3 viewHalf = normalize(l + vec3(0.0, -0.35, 0.94));
  float spec = pow(max(0.0, dot(n, viewHalf)), 28.0) * u_specStrength * (1.0 - emitGain);
  float finalShade = mix(shade, 1.38, emitGain);
  vec3 lit = v_col * finalShade + vec3(spec);
  gl_FragColor = vec4(clamp(lit, 0.0, 1.0), u_alpha);
}
`;

const BEAM_VS = `
attribute vec3 a_pos;
attribute vec2 a_uv;
uniform mat4 u_mvp;
varying vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = u_mvp * vec4(a_pos, 1.0);
}
`;

// Procedural realistic dual xenon/LED headlight cones + rear red taillight ground splash
const BEAM_FS = `
precision mediump float;
varying vec2 v_uv;
uniform float u_singleLamp;
uniform float u_intensity;
void main() {
  // v_uv.x in [-11..+11] meters lateral, v_uv.y in [-6..+34] meters forward
  float x = v_uv.x;
  float y = v_uv.y;

  // 1. Forward dual projector headlight cones starting right in front of the bumper
  float forwardMask = smoothstep(1.3, 2.5, y) * (1.0 - smoothstep(12.0, 33.5, y));
  float spread = 0.58 + max(0.0, y - 1.5) * 0.22;
  float offsetX = mix(0.66, 0.0, u_singleLamp);
  float beamL = exp(-pow((x + offsetX) / spread, 2.0) * 1.95);
  float beamR = exp(-pow((x - offsetX) / spread, 2.0) * 1.95);
  float beamC = exp(-pow(x / (spread * 0.85), 2.0) * 2.2);
  float dualBeam = mix(max(beamL, beamR) + 0.34 * (beamL + beamR), beamC, u_singleLamp);
  float hotCore = exp(-pow(y - 4.8, 2.0) / 18.0) * exp(-pow(x / mix(1.4, 0.9, u_singleLamp), 2.0));
  float fwdAlpha = clamp(forwardMask * (dualBeam * 0.62 + hotCore * 0.28), 0.0, 0.84) * u_intensity;

  // Warm-white xenon near headlights gently shifting to crisp cool LED downrange
  vec3 fwdCol = mix(vec3(1.0, 0.96, 0.84), vec3(0.84, 0.93, 1.0), smoothstep(2.0, 26.0, y));

  // 2. Realistic rear red taillight reflection on asphalt behind the vehicle
  float rearMask = smoothstep(-1.4, -2.2, y) * (1.0 - smoothstep(-2.6, -5.8, y));
  float tailSpread = 0.68 + max(0.0, -y - 1.6) * 0.24;
  float tailOff = mix(0.62, 0.0, u_singleLamp);
  float tailL = exp(-pow((x + tailOff) / tailSpread, 2.0) * 2.3);
  float tailR = exp(-pow((x - tailOff) / tailSpread, 2.0) * 2.3);
  float tailC = exp(-pow(x / 0.78, 2.0) * 2.2);
  float rearBeam = mix(max(tailL, tailR), tailC, u_singleLamp);
  float rearAlpha = clamp(rearMask * rearBeam * 0.48, 0.0, 0.56) * u_intensity;
  vec3 rearCol = vec3(1.0, 0.14, 0.12);

  vec3 col = fwdCol * fwdAlpha + rearCol * rearAlpha;
  float alpha = clamp(fwdAlpha + rearAlpha, 0.0, 0.88);
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(col, alpha);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.error('[Achour World3DLayer] Shader error:', gl.getShaderInfoLog(sh));
  }
  return sh;
}

function mulMat4(a: ArrayLike<number>, b: ArrayLike<number>, out: Float64Array): void {
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
}

/** Deterministic PRNG seeded by coordinate so roadside trees/lamps never flicker or jump */
function pseudoRand(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function offsetLatLon(lat: number, lon: number, bearingDeg: number, meters: number): GeoPoint {
  const rad = (bearingDeg * Math.PI) / 180;
  const dLat = (meters * Math.cos(rad)) / 111320;
  const dLon = (meters * Math.sin(rad)) / (111320 * Math.cos((lat * Math.PI) / 180));
  return { lat: lat + dLat, lon: lon + dLon };
}

/**
 * Native MapLibre Custom 3D WebGL Layer sharing the SINGLE existing WebGL context.
 * Renders:
 *  - The user's real selected 3D vehicle model (SUV/Crossover, MPV, Sport Sedan,
 *    Touring, Hatch, Van, LKW Truck, Motorcycle, Bicycle, Pedestrian, 3D Arrow)
 *    with paint color, glass, alloy rims, glowing night taillights, and procedural
 *    dual road-projecting night headlight beams!
 *  - Real 3D Bridges (elevated asphalt decks, concrete parapets, vertical piers) and
 *    3D Tunnel Portals extracted from live MapLibre OSM vector tiles.
 *  - Representative roadside 3D trees & highway streetlamps along the active corridor.
 *  - Subtle representative ambient vehicles moving on adjacent motorway lanes
 *    (only in Balanced & Ultra tiers; disabled in Lite 1GB RAM mode).
 */
export class World3DLayer implements maplibregl.CustomLayerInterface {
  id = 'achour-world-3d';
  type = 'custom' as const;
  renderingMode = '3d' as const;

  private map: maplibregl.Map | null = null;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private locPos = -1;
  private locNorm = -1;
  private locCol = -1;
  private locEmit = -1;
  private locMvp: WebGLUniformLocation | null = null;
  private locAmbient: WebGLUniformLocation | null = null;
  private locAlpha: WebGLUniformLocation | null = null;
  private locNightLights: WebGLUniformLocation | null = null;
  private locSpecStrength: WebGLUniformLocation | null = null;
  private locLightDir: WebGLUniformLocation | null = null;

  private beamProgram: WebGLProgram | null = null;
  private beamLocPos = -1;
  private beamLocUv = -1;
  private beamLocMvp: WebGLUniformLocation | null = null;
  private beamLocSingle: WebGLUniformLocation | null = null;
  private beamLocIntensity: WebGLUniformLocation | null = null;
  private beamPosBuf: WebGLBuffer | null = null;
  private beamUvBuf: WebGLBuffer | null = null;

  private carMesh: GpuMesh | null = null;
  private carMeshKey = '';
  private pineTreeMesh: GpuMesh | null = null;
  private broadTreeMesh: GpuMesh | null = null;
  private lampMesh: GpuMesh | null = null;
  private ambientMeshes: Map<string, GpuMesh> = new Map();

  private structuresBatch: BridgesTunnelsBatch | null = null;
  private structuresGpuMesh: GpuMesh | null = null;
  private structuresCacheKey = '';
  private lastStructureBuildMs = 0;
  private structureNeedsRefresh = true;

  private buildingsBatch: DetailedBuildingsBatch | null = null;
  private buildingsGpuMesh: GpuMesh | null = null;
  private buildingsCacheKey = '';
  private lastBuildingsBuildMs = 0;
  private buildingsVersion = 0;
  private buildingsNeedRefresh = true;
  private detailedBuildingsActive = false;
  private onDetailedBuildingsActiveChange?: (active: boolean) => void;

  private junctionGuideBatch: JunctionGuideBatch | null = null;
  private junctionGuideGpuMesh: GpuMesh | null = null;
  private junctionGuideCacheKey = '';

  private props: EnvProp[] = [];
  private routePropsKey = '';
  private ambientCars: AmbientCar[] = [];
  private lastTickMs = 0;
  private displayHeading: number | null = null;

  private state: World3DLayerState = {
    carPosition: null,
    followCar: true,
    carHeading: 0,
    vehicleIconId: 'car-crossover',
    vehicleColor: '#0284c7',
    isDark: false,
    visualStyle: 'photorealistic',
    isOnline: true,
    hasOfflineAerial: false,
    qualityTier: 'balanced',
    show3DBuildings: true,
    showEnvironment3D: true,
    showAmbientTraffic: true,
    route: null,
    activeManeuver: null,
    junctionZoomActive: false,
    osmBuildings: [],
  };

  private readonly tmpMat = new Float64Array(16);
  private readonly tmpMvp = new Float64Array(16);
  private readonly tmpF32 = new Float32Array(16);

  constructor(opts?: { onDetailedBuildingsActiveChange?: (active: boolean) => void }) {
    this.onDetailedBuildingsActiveChange = opts?.onDetailedBuildingsActiveChange;
  }

  private readonly handleSourceData = (e: maplibregl.MapSourceDataEvent) => {
    if (e.isSourceLoaded && e.sourceDataType !== 'metadata') {
      this.structureNeedsRefresh = true;
      if (e.sourceId === 'achour_vec' || e.sourceId === 'achour_dem') {
        this.buildingsNeedRefresh = true;
        this.map?.triggerRepaint();
      }
    }
  };

  updateState(next: World3DLayerState): void {
    const prev = this.state;
    const routeChanged =
      next.route?.id !== prev.route?.id ||
      next.route?.coordinates.length !== prev.route?.coordinates.length;
    const themeChanged =
      next.isDark !== prev.isDark ||
      next.visualStyle !== prev.visualStyle ||
      next.isOnline !== prev.isOnline ||
      next.hasOfflineAerial !== prev.hasOfflineAerial ||
      next.qualityTier !== prev.qualityTier ||
      next.show3DBuildings !== prev.show3DBuildings;
    const buildingsChanged = next.osmBuildings !== prev.osmBuildings;
    if (buildingsChanged) {
      this.buildingsVersion++;
    }
    const carMoved =
      next.carPosition?.lat !== prev.carPosition?.lat ||
      next.carPosition?.lon !== prev.carPosition?.lon ||
      next.followCar !== prev.followCar ||
      next.carHeading !== prev.carHeading ||
      next.vehicleIconId !== prev.vehicleIconId ||
      next.vehicleColor !== prev.vehicleColor ||
      next.showEnvironment3D !== prev.showEnvironment3D ||
      next.showAmbientTraffic !== prev.showAmbientTraffic ||
      next.activeManeuver?.id !== prev.activeManeuver?.id ||
      next.junctionZoomActive !== prev.junctionZoomActive;

    this.state = next;

    if (routeChanged) {
      this.rebuildCorridorProps();
    }
    if (themeChanged) {
      this.structureNeedsRefresh = true;
      this.buildingsNeedRefresh = true;
    }
    if (routeChanged || themeChanged || buildingsChanged || carMoved) {
      this.map?.triggerRepaint();
    }
  }

  private uploadMesh(gl: WebGLRenderingContext, buffers: MeshBuffers): GpuMesh {
    const posBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, buffers.positions, gl.STATIC_DRAW);

    const normBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
    gl.bufferData(gl.ARRAY_BUFFER, buffers.normals, gl.STATIC_DRAW);

    const colBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
    gl.bufferData(gl.ARRAY_BUFFER, buffers.colors, gl.STATIC_DRAW);

    const emitBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, emitBuf);
    gl.bufferData(gl.ARRAY_BUFFER, buffers.emissive, gl.STATIC_DRAW);

    return { posBuf, normBuf, colBuf, emitBuf, count: buffers.vertexCount };
  }

  private disposeMesh(gl: WebGLRenderingContext, m: GpuMesh | null): void {
    if (!m) return;
    gl.deleteBuffer(m.posBuf);
    gl.deleteBuffer(m.normBuf);
    gl.deleteBuffer(m.colBuf);
    gl.deleteBuffer(m.emitBuf);
  }

  private rebuildCorridorProps(): void {
    const route = this.state.route;
    const key = route ? `${route.id}:${route.coordinates.length}` : 'none';
    if (key === this.routePropsKey) return;
    this.routePropsKey = key;
    this.props = [];
    this.ambientCars = [];

    if (!route || route.coordinates.length < 2) return;

    const coords = route.coordinates;
    let accum = 0;
    let nextTreeDist = 35;
    let nextLampDist = 55;
    const maxProps = 180;

    for (let i = 0; i < coords.length - 1 && this.props.length < maxProps; i++) {
      const a = { lon: coords[i][0], lat: coords[i][1] };
      const b = { lon: coords[i + 1][0], lat: coords[i + 1][1] };
      const segLen = haversineMeters(a, b);
      if (segLen < 2) continue;
      const hdg = bearingDegrees(a, b);

      while (nextTreeDist <= accum + segLen && this.props.length < maxProps) {
        const f = (nextTreeDist - accum) / segLen;
        const baseLat = a.lat + (b.lat - a.lat) * f;
        const baseLon = a.lon + (b.lon - a.lon) * f;
        const seed = i * 17 + nextTreeDist * 0.13;
        for (const side of [-1, 1]) {
          const offset = 15 + pseudoRand(seed + side * 3.1) * 20;
          const pt = offsetLatLon(baseLat, baseLon, hdg + side * 90, offset);
          this.props.push({
            lat: pt.lat,
            lon: pt.lon,
            bearing: pseudoRand(seed + side * 7.2) * 360,
            scale: 0.78 + pseudoRand(seed + side * 11.4) * 0.65,
            kind: pseudoRand(seed + side * 5.9) > 0.45 ? 'tree-pine' : 'tree-broad',
          });
        }
        nextTreeDist += 55 + pseudoRand(seed + 1.9) * 35;
      }

      while (nextLampDist <= accum + segLen && this.props.length < maxProps) {
        const f = (nextLampDist - accum) / segLen;
        const baseLat = a.lat + (b.lat - a.lat) * f;
        const baseLon = a.lon + (b.lon - a.lon) * f;
        const side = Math.floor(nextLampDist / 75) % 2 === 0 ? 1 : -1;
        const pt = offsetLatLon(baseLat, baseLon, hdg + side * 90, 10.5);
        this.props.push({
          lat: pt.lat,
          lon: pt.lon,
          bearing: hdg + (side === 1 ? -90 : 90),
          scale: 1,
          kind: 'lamp',
        });
        nextLampDist += 78;
      }

      accum += segLen;
    }

    // Seed a handful of representative ambient cars on long routes
    if (accum > 600) {
      const palette = ['#e2e8f0', '#334155', '#94a3b8', '#b91c1c', '#1e3a8a'];
      for (let c = 0; c < 6; c++) {
        this.ambientCars.push({
          lat: coords[0][1],
          lon: coords[0][0],
          heading: 0,
          speedMps: 18 + (c % 3) * 6,
          distAlong: 180 + c * (Math.min(accum, 3200) / 6),
          laneOffset: c % 2 === 0 ? -3.6 : 3.6,
          color: palette[c % palette.length],
        });
      }
    }
  }

  private sampleRouteAtDistance(distMeters: number): { lat: number; lon: number; heading: number } | null {
    const route = this.state.route;
    if (!route || route.coordinates.length < 2) return null;
    const coords = route.coordinates;
    const dTarget = distMeters % Math.max(100, route.distanceMeters);
    let accum = 0;
    for (let i = 0; i < coords.length - 1; i++) {
      const a = { lon: coords[i][0], lat: coords[i][1] };
      const b = { lon: coords[i + 1][0], lat: coords[i + 1][1] };
      const segLen = haversineMeters(a, b);
      if (accum + segLen >= dTarget) {
        const f = segLen > 0 ? (dTarget - accum) / segLen : 0;
        return {
          lat: a.lat + (b.lat - a.lat) * f,
          lon: a.lon + (b.lon - a.lon) * f,
          heading: bearingDegrees(a, b),
        };
      }
      accum += segLen;
    }
    return null;
  }

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext): void {
    this.map = map;
    this.gl = gl;
    map.on('sourcedata', this.handleSourceData);

    const prog = gl.createProgram()!;
    gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, WORLD_VS));
    gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, WORLD_FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('[Achour World3DLayer] Program link error:', gl.getProgramInfoLog(prog));
    }
    this.program = prog;
    this.locPos = gl.getAttribLocation(prog, 'a_pos');
    this.locNorm = gl.getAttribLocation(prog, 'a_norm');
    this.locCol = gl.getAttribLocation(prog, 'a_col');
    this.locEmit = gl.getAttribLocation(prog, 'a_emit');
    this.locMvp = gl.getUniformLocation(prog, 'u_mvp');
    this.locAmbient = gl.getUniformLocation(prog, 'u_ambient');
    this.locAlpha = gl.getUniformLocation(prog, 'u_alpha');
    this.locNightLights = gl.getUniformLocation(prog, 'u_nightLights');
    this.locSpecStrength = gl.getUniformLocation(prog, 'u_specStrength');
    this.locLightDir = gl.getUniformLocation(prog, 'u_lightDir');

    // Headlight & tailglow road shader
    const bProg = gl.createProgram()!;
    gl.attachShader(bProg, compileShader(gl, gl.VERTEX_SHADER, BEAM_VS));
    gl.attachShader(bProg, compileShader(gl, gl.FRAGMENT_SHADER, BEAM_FS));
    gl.linkProgram(bProg);
    this.beamProgram = bProg;
    this.beamLocPos = gl.getAttribLocation(bProg, 'a_pos');
    this.beamLocUv = gl.getAttribLocation(bProg, 'a_uv');
    this.beamLocMvp = gl.getUniformLocation(bProg, 'u_mvp');
    this.beamLocSingle = gl.getUniformLocation(bProg, 'u_singleLamp');
    this.beamLocIntensity = gl.getUniformLocation(bProg, 'u_intensity');

    // Quad covering [-11m..+11m] lateral and [-6.0m..+34.0m] longitudinal at z = +0.16m
    const xMin = -11.0;
    const xMax = 11.0;
    const yMin = -6.0;
    const yMax = 34.0;
    const zBeam = 0.16;
    this.beamPosBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.beamPosBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([
        xMin, yMin, zBeam,
        xMax, yMin, zBeam,
        xMax, yMax, zBeam,
        xMin, yMin, zBeam,
        xMax, yMax, zBeam,
        xMin, yMax, zBeam,
      ]),
      gl.STATIC_DRAW
    );
    this.beamUvBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.beamUvBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([
        xMin, yMin,
        xMax, yMin,
        xMax, yMax,
        xMin, yMin,
        xMax, yMax,
        xMin, yMax,
      ]),
      gl.STATIC_DRAW
    );

    // Static shared environmental meshes
    this.pineTreeMesh = this.uploadMesh(gl, buildTreeMesh(true));
    this.broadTreeMesh = this.uploadMesh(gl, buildTreeMesh(false));

    // Streetlamp mesh (steel pole + curved arm + glowing amber head)
    this.lampMesh = this.uploadMesh(
      gl,
      buildMeshBuffers(
        [
          { cx: 0, cy: 0, cz: 3.8, sx: 0.18, sy: 0.18, sz: 7.6, material: 'metal' },
          { cx: 0, cy: 0.9, cz: 7.5, sx: 0.16, sy: 1.85, sz: 0.16, material: 'metal' },
          { cx: 0, cy: 1.75, cz: 7.36, sx: 0.42, sy: 0.6, sz: 0.18, material: 'headlight' },
        ],
        '#94a3b8',
        true,
        true
      )
    );
  }

  onRemove(map: maplibregl.Map, gl: WebGLRenderingContext): void {
    map.off('sourcedata', this.handleSourceData);
    this.disposeMesh(gl, this.carMesh);
    this.disposeMesh(gl, this.pineTreeMesh);
    this.disposeMesh(gl, this.broadTreeMesh);
    this.disposeMesh(gl, this.lampMesh);
    this.disposeMesh(gl, this.structuresGpuMesh);
    this.disposeMesh(gl, this.buildingsGpuMesh);
    this.disposeMesh(gl, this.junctionGuideGpuMesh);
    if (this.beamPosBuf) gl.deleteBuffer(this.beamPosBuf);
    if (this.beamUvBuf) gl.deleteBuffer(this.beamUvBuf);
    for (const m of this.ambientMeshes.values()) this.disposeMesh(gl, m);
    this.ambientMeshes.clear();
    if (this.program) gl.deleteProgram(this.program);
    if (this.beamProgram) gl.deleteProgram(this.beamProgram);
    this.program = null;
    this.beamProgram = null;
    this.gl = null;
    this.map = null;
  }

  private ensureCarMesh(gl: WebGLRenderingContext): GpuMesh {
    const key = `${this.state.vehicleIconId}:${this.state.vehicleColor}:${this.state.isDark ? 1 : 0}`;
    if (this.carMesh && this.carMeshKey === key) return this.carMesh;
    this.disposeMesh(gl, this.carMesh);
    this.carMesh = this.uploadMesh(
      gl,
      buildVehicleMesh(this.state.vehicleIconId, this.state.vehicleColor, this.state.isDark)
    );
    this.carMeshKey = key;
    return this.carMesh;
  }

  private ensureAmbientCarMesh(gl: WebGLRenderingContext, color: string): GpuMesh {
    const key = `${color}:${this.state.isDark ? 1 : 0}`;
    let m = this.ambientMeshes.get(key);
    if (!m) {
      m = this.uploadMesh(gl, buildVehicleMesh('car-sedan', color, this.state.isDark));
      this.ambientMeshes.set(key, m);
    }
    return m;
  }

  private queryElevation(lat: number, lon: number): number {
    const map = this.map;
    if (!map || !map.getTerrain()) return 0;
    return map.queryTerrainElevation([lon, lat]) ?? 0;
  }

  private computeTransformMatrix(
    mainMatrix: ArrayLike<number>,
    lat: number,
    lon: number,
    headingDeg: number,
    scale: number,
    elevOverride?: number
  ): Float32Array {
    const elev = elevOverride !== undefined ? elevOverride : this.queryElevation(lat, lon);
    const merc = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], elev);
    const mUnit = merc.meterInMercatorCoordinateUnits() * scale;
    const rad = (headingDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    // MapLibre Mercator: +X = East, +Y = South, +Z = Up
    // Local vehicle frame: +x = Right (heading + 90°), +y = Forward (heading), +z = Up
    const m = this.tmpMat;
    m[0] = cos * mUnit;
    m[1] = sin * mUnit;
    m[2] = 0;
    m[3] = 0;

    m[4] = sin * mUnit;
    m[5] = -cos * mUnit;
    m[6] = 0;
    m[7] = 0;

    m[8] = 0;
    m[9] = 0;
    m[10] = mUnit;
    m[11] = 0;

    m[12] = merc.x;
    m[13] = merc.y;
    m[14] = merc.z ?? 0;
    m[15] = 1;

    mulMat4(mainMatrix, m, this.tmpMvp);
    for (let i = 0; i < 16; i++) this.tmpF32[i] = this.tmpMvp[i];
    return this.tmpF32;
  }

  private drawMeshAt(
    gl: WebGLRenderingContext,
    mainMatrix: ArrayLike<number>,
    mesh: GpuMesh,
    lat: number,
    lon: number,
    headingDeg: number,
    scale: number,
    ambient: number,
    alpha: number,
    nightLights: number,
    elevOverride?: number,
    specStrength = 0.0
  ): void {
    const mvp32 = this.computeTransformMatrix(mainMatrix, lat, lon, headingDeg, scale, elevOverride);

    gl.uniformMatrix4fv(this.locMvp, false, mvp32);
    gl.uniform1f(this.locAmbient, ambient);
    gl.uniform1f(this.locAlpha, alpha);
    gl.uniform1f(this.locNightLights, nightLights);
    if (this.locSpecStrength) {
      gl.uniform1f(this.locSpecStrength, specStrength);
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.posBuf);
    gl.enableVertexAttribArray(this.locPos);
    gl.vertexAttribPointer(this.locPos, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.normBuf);
    gl.enableVertexAttribArray(this.locNorm);
    gl.vertexAttribPointer(this.locNorm, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.colBuf);
    gl.enableVertexAttribArray(this.locCol);
    gl.vertexAttribPointer(this.locCol, 3, gl.FLOAT, false, 0, 0);

    if (this.locEmit >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.emitBuf);
      gl.enableVertexAttribArray(this.locEmit);
      gl.vertexAttribPointer(this.locEmit, 1, gl.FLOAT, false, 0, 0);
    }

    gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
  }

  private drawNightHeadlightCones(
    gl: WebGLRenderingContext,
    mainMatrix: ArrayLike<number>,
    lat: number,
    lon: number,
    headingDeg: number,
    scale: number,
    iconId: VehicleIconId
  ): void {
    if (!this.beamProgram || !this.beamPosBuf || !this.beamUvBuf) return;
    if (iconId === 'pedestrian' || iconId === 'arrow-classic') return;

    const isSingle = iconId === 'motorcycle' || iconId === 'bicycle' ? 1.0 : 0.0;
    const mvp32 = this.computeTransformMatrix(mainMatrix, lat, lon, headingDeg, scale);

    gl.useProgram(this.beamProgram);
    gl.depthMask(false);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    gl.uniformMatrix4fv(this.beamLocMvp, false, mvp32);
    gl.uniform1f(this.beamLocSingle, isSingle);
    gl.uniform1f(this.beamLocIntensity, iconId === 'bicycle' ? 0.65 : 1.0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.beamPosBuf);
    gl.enableVertexAttribArray(this.beamLocPos);
    gl.vertexAttribPointer(this.beamLocPos, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.beamUvBuf);
    gl.enableVertexAttribArray(this.beamLocUv);
    gl.vertexAttribPointer(this.beamLocUv, 2, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.TRIANGLES, 0, 6);

    gl.disableVertexAttribArray(this.beamLocPos);
    gl.disableVertexAttribArray(this.beamLocUv);
    gl.depthMask(true);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  private maybeUpdateStructuresBatch(
    gl: WebGLRenderingContext,
    focus: GeoPoint,
    zoom: number,
    isDark: boolean,
    qualityTier: ResolvedQualityTier,
    nowMs: number
  ): void {
    if (!this.map || qualityTier === 'lite' || zoom < 13.0) {
      if (this.structuresGpuMesh) {
        this.disposeMesh(gl, this.structuresGpuMesh);
        this.structuresGpuMesh = null;
        this.structuresBatch = null;
        this.structuresCacheKey = '';
      }
      return;
    }

    const cellLat = Math.round(focus.lat * 250);
    const cellLon = Math.round(focus.lon * 250);
    const nextKey = `${cellLat}:${cellLon}:${isDark ? 1 : 0}:${qualityTier}`;
    const movedCell = nextKey !== this.structuresCacheKey;
    const dueRefresh = this.structureNeedsRefresh && nowMs - this.lastStructureBuildMs > 900;

    if (!movedCell && !dueRefresh) return;
    if (nowMs - this.lastStructureBuildMs < 450) return;

    this.lastStructureBuildMs = nowMs;
    this.structureNeedsRefresh = false;
    this.structuresCacheKey = nextKey;

    const maxRadius = qualityTier === 'ultra' ? 1500 : 950;
    const maxCount = qualityTier === 'ultra' ? 28 : 16;
    const batch = buildBridgesAndTunnelsBatch(
      this.map,
      focus.lat,
      focus.lon,
      isDark,
      maxRadius,
      maxCount
    );

    this.disposeMesh(gl, this.structuresGpuMesh);
    this.structuresGpuMesh = batch ? this.uploadMesh(gl, batch.mesh) : null;
    this.structuresBatch = batch;
  }

  private lastBuildingsAnchor: GeoPoint | null = null;
  private buildingsDemVersion = 0;

  private maybeUpdateBuildingsBatch(
    gl: WebGLRenderingContext,
    focus: GeoPoint,
    zoom: number,
    isDark: boolean,
    qualityTier: ResolvedQualityTier,
    show3DBuildings: boolean,
    nowMs: number
  ): void {
    const hasAerialImagery =
      this.state.isOnline ||
      (this.state.hasOfflineAerial && hasLocalAerialCoverAt(focus.lat, focus.lon));
    const isPhotorealisticAerial =
      hasAerialImagery &&
      (this.state.visualStyle === 'photorealistic' || this.state.visualStyle === 'night-vision');

    // At close street/house zoom in photorealistic aerial mode (when aerial tiles actually exist at focus), keep roofs unobstructed
    if (isPhotorealisticAerial && zoom >= 16.4) {
      if (this.buildingsGpuMesh) {
        this.disposeMesh(gl, this.buildingsGpuMesh);
        this.buildingsGpuMesh = null;
        this.buildingsBatch = null;
        this.buildingsCacheKey = '';
        this.lastBuildingsAnchor = null;
      }
      if (!this.detailedBuildingsActive) {
        this.detailedBuildingsActive = true;
        this.onDetailedBuildingsActiveChange?.(true);
      }
      return;
    }

    const maxRadius = qualityTier === 'ultra' ? 820 : 600;
    const hasNearbyOsmBuildings =
      this.state.osmBuildings.length > 0 &&
      this.state.osmBuildings.some(
        (b) =>
          Math.abs(b.centerLat - focus.lat) <= 0.012 &&
          Math.abs(b.centerLon - focus.lon) <= 0.018 &&
          haversineMeters(focus, { lat: b.centerLat, lon: b.centerLon }) <= maxRadius * 1.15
      );

    // Offline or outside detailed Overpass building patches: keep MapLibre's native GPU `achour-3d-buildings`
    // active across the entire viewport (full horizon, no 600m cutoff or max-210 limit) instead of replacing
    // it with a partial flat copy.
    if (!this.map || !show3DBuildings || qualityTier === 'lite' || zoom < 13.8 || !hasNearbyOsmBuildings) {
      if (this.buildingsGpuMesh) {
        this.disposeMesh(gl, this.buildingsGpuMesh);
        this.buildingsGpuMesh = null;
        this.buildingsBatch = null;
        this.buildingsCacheKey = '';
        this.lastBuildingsAnchor = null;
      }
      if (this.detailedBuildingsActive) {
        this.detailedBuildingsActive = false;
        this.onDetailedBuildingsActiveChange?.(false);
      }
      return;
    }

    const maxCount = qualityTier === 'ultra' ? 300 : 210;
    const cellLat = Math.round(focus.lat * 320);
    const cellLon = Math.round(focus.lon * 320);
    const zoomBand = Math.floor(zoom * 2);
    const hasTerrain = Boolean(this.map.getTerrain());
    const focusDemElev = hasTerrain ? this.map.queryTerrainElevation([focus.lon, focus.lat]) : 0;
    if (this.buildingsNeedRefresh && nowMs - this.lastBuildingsBuildMs > 900) {
      this.buildingsDemVersion++;
    }
    const demElevHint = hasTerrain
      ? Math.round((focusDemElev ?? -9999) * 2)
      : 'flat';
    const nextKey = `${cellLat}:${cellLon}:${zoomBand}:${isDark ? 1 : 0}:${qualityTier}:${this.buildingsVersion}:${this.buildingsDemVersion}:${demElevHint}`;
    if (nextKey === this.buildingsCacheKey) return;
    if (nowMs - this.lastBuildingsBuildMs < 550) return;

    this.lastBuildingsBuildMs = nowMs;
    this.buildingsNeedRefresh = hasTerrain && focusDemElev === null;
    this.buildingsCacheKey = nextKey;

    let combined = this.state.osmBuildings;
    const vecBuildings = extractVectorTileBuildings(this.map, focus.lat, focus.lon, maxRadius);
    if (vecBuildings.length > 0) {
      const extra = vecBuildings.filter((vb) => {
        const vbRad = Math.sqrt(vb.areaSqM) * 0.55;
        for (const ob of combined) {
          const obRad = Math.sqrt(ob.areaSqM) * 0.62;
          const threshold = Math.max(12, Math.max(vbRad, obRad));
          if (
            Math.abs(vb.centerLat - ob.centerLat) > 0.0009 ||
            Math.abs(vb.centerLon - ob.centerLon) > 0.0014
          ) {
            continue;
          }
          const d = haversineMeters(
            { lat: vb.centerLat, lon: vb.centerLon },
            { lat: ob.centerLat, lon: ob.centerLon }
          );
          if (d < threshold) return false;
        }
        return true;
      });
      if (extra.length > 0) {
        combined = [...combined, ...extra];
      }
    }

    const batch =
      combined.length > 0
        ? buildDetailedBuildingsBatch(
            this.map,
            combined,
            focus.lat,
            focus.lon,
            isDark,
            maxRadius,
            maxCount
          )
        : null;

    const movedFar =
      !this.lastBuildingsAnchor ||
      haversineMeters(this.lastBuildingsAnchor, focus) > maxRadius * 0.85;
    if (!batch && this.buildingsGpuMesh && !movedFar) {
      return;
    }

    this.disposeMesh(gl, this.buildingsGpuMesh);
    this.buildingsGpuMesh = batch ? this.uploadMesh(gl, batch.mesh) : null;
    this.buildingsBatch = batch;
    if (batch) {
      this.lastBuildingsAnchor = { lat: focus.lat, lon: focus.lon };
    } else if (movedFar) {
      this.lastBuildingsAnchor = null;
    }

    const nowActive = Boolean(batch && batch.buildingCount > 0);
    if (nowActive !== this.detailedBuildingsActive) {
      this.detailedBuildingsActive = nowActive;
      this.onDetailedBuildingsActiveChange?.(nowActive);
    }
  }

  private maybeUpdateJunctionGuideBatch(
    gl: WebGLRenderingContext,
    isDark: boolean,
    qualityTier: ResolvedQualityTier
  ): void {
    const { route, activeManeuver, junctionZoomActive } = this.state;
    if (!this.map || !junctionZoomActive || !route || !activeManeuver || qualityTier === 'lite') {
      if (this.junctionGuideGpuMesh) {
        this.disposeMesh(gl, this.junctionGuideGpuMesh);
        this.junctionGuideGpuMesh = null;
        this.junctionGuideBatch = null;
        this.junctionGuideCacheKey = '';
      }
      return;
    }

    const nextKey = `${route.id}:${activeManeuver.id}:${isDark ? 1 : 0}`;
    if (nextKey === this.junctionGuideCacheKey) return;
    this.junctionGuideCacheKey = nextKey;

    const batch = buildJunctionGuideBatch(this.map, route, activeManeuver, isDark);
    this.disposeMesh(gl, this.junctionGuideGpuMesh);
    this.junctionGuideGpuMesh = batch ? this.uploadMesh(gl, batch.mesh) : null;
    this.junctionGuideBatch = batch;
  }

  render(
    gl: WebGLRenderingContext,
    options: maplibregl.CustomRenderMethodInput
  ): void {
    if (!this.program || !this.map) return;
    const zoom = this.map.getZoom();
    const mainMatrix = options.defaultProjectionData?.mainMatrix;
    if (!mainMatrix) return;

    const now = performance.now();
    const dt = this.lastTickMs > 0 ? Math.min(0.1, (now - this.lastTickMs) / 1000) : 0.016;
    this.lastTickMs = now;

    const {
      qualityTier,
      isDark,
      carPosition,
      carHeading,
      vehicleIconId,
      show3DBuildings,
      showEnvironment3D,
      showAmbientTraffic,
    } = this.state;

    const maxPropDist = qualityTier === 'ultra' ? 750 : qualityTier === 'balanced' ? 450 : 0;
    const maxPropsDrawn = qualityTier === 'ultra' ? 95 : qualityTier === 'balanced' ? 42 : 0;
    const nightLights = isDark ? 1.0 : 0.0;

    const mapCenter = {
      lat: this.map.getCenter().lat,
      lon: this.map.getCenter().lng,
    };
    const focus =
      carPosition && (this.state.followCar !== false || haversineMeters(carPosition, mapCenter) <= 150)
        ? carPosition
        : mapCenter;

    // Update batched real 3D bridges, tunnel portals, detailed OSM buildings & junction arrows
    this.maybeUpdateStructuresBatch(gl, focus, zoom, isDark, qualityTier, now);
    this.maybeUpdateBuildingsBatch(gl, focus, zoom, isDark, qualityTier, show3DBuildings, now);
    this.maybeUpdateJunctionGuideBatch(gl, isDark, qualityTier);

    gl.useProgram(this.program);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.CULL_FACE);

    gl.uniform3f(
      this.locLightDir,
      isDark ? 0.36 : 0.48,
      isDark ? 0.52 : -0.42,
      isDark ? 0.78 : 0.77
    );

    const envAmbient = isDark ? 0.62 : 0.54;

    // 0a. In-Map 3D Autobahn Exit Guidance (cheeks/chevrons + real OSM turn:lanes arrows)
    if (this.junctionGuideGpuMesh && this.junctionGuideBatch) {
      this.drawMeshAt(
        gl,
        mainMatrix,
        this.junctionGuideGpuMesh,
        this.junctionGuideBatch.anchorLat,
        this.junctionGuideBatch.anchorLon,
        0,
        1,
        0.72,
        0.95,
        1.0,
        0
      );
    }

    // 0b. Detailed Architectural OSM 3D Buildings (fades out at close zoom only when aerial imagery is present at focus)
    if (this.buildingsGpuMesh && this.buildingsBatch) {
      const hasAerialImagery =
        this.state.isOnline ||
        (this.state.hasOfflineAerial && hasLocalAerialCoverAt(focus.lat, focus.lon));
      const isPhotorealisticAerial =
        hasAerialImagery &&
        (this.state.visualStyle === 'photorealistic' || this.state.visualStyle === 'night-vision');
      const buildingAlpha = isPhotorealisticAerial
        ? zoom <= 15.6
          ? 0.88
          : zoom >= 16.35
            ? 0
            : 0.88 * (1 - (zoom - 15.6) / 0.75)
        : 0.94;
      if (buildingAlpha > 0.02) {
        this.drawMeshAt(
          gl,
          mainMatrix,
          this.buildingsGpuMesh,
          this.buildingsBatch.anchorLat,
          this.buildingsBatch.anchorLon,
          0,
          1,
          isDark ? 0.58 : 0.52,
          buildingAlpha,
          nightLights,
          0
        );
      }
    }

    // 0c. Real OSM 3D Bridges & 3D Tunnel Portals (1 single GPU draw call)
    if (this.structuresGpuMesh && this.structuresBatch) {
      this.drawMeshAt(
        gl,
        mainMatrix,
        this.structuresGpuMesh,
        this.structuresBatch.anchorLat,
        this.structuresBatch.anchorLon,
        0,
        1,
        envAmbient,
        1.0,
        nightLights,
        0 // Batch vertices already incorporate per-point DEM elevation
      );
    }

    // 1. Representative 3D trees & streetlamps (corridor LOD, hidden on Lite tier or zoomed far out)
    if (showEnvironment3D && qualityTier !== 'lite' && zoom >= 14.0 && this.props.length > 0) {
      let drawn = 0;
      for (const p of this.props) {
        if (drawn >= maxPropsDrawn) break;
        const d = haversineMeters(focus, p);
        if (d > maxPropDist) continue;
        const mesh =
          p.kind === 'lamp'
            ? this.lampMesh
            : p.kind === 'tree-pine'
              ? this.pineTreeMesh
              : this.broadTreeMesh;
        if (!mesh) continue;
        this.drawMeshAt(gl, mainMatrix, mesh, p.lat, p.lon, p.bearing, p.scale, envAmbient, 1.0, nightLights);
        drawn++;
      }
    }

    // 2. Representative ambient corridor vehicles (Balanced & Ultra only, never on Lite)
    if (
      showAmbientTraffic &&
      qualityTier !== 'lite' &&
      zoom >= 14.2 &&
      this.ambientCars.length > 0 &&
      this.state.route
    ) {
      const cap = qualityTier === 'ultra' ? this.ambientCars.length : 3;
      for (let i = 0; i < cap; i++) {
        const ac = this.ambientCars[i];
        ac.distAlong += ac.speedMps * dt;
        const sample = this.sampleRouteAtDistance(ac.distAlong);
        if (!sample) continue;
        const lanePt = offsetLatLon(sample.lat, sample.lon, sample.heading + 90, ac.laneOffset);
        if (carPosition && haversineMeters(carPosition, lanePt) < 16) continue;
        const mesh = this.ensureAmbientCarMesh(gl, ac.color);
        this.drawMeshAt(
          gl,
          mainMatrix,
          mesh,
          lanePt.lat,
          lanePt.lon,
          sample.heading,
          1.15,
          envAmbient,
          0.96,
          nightLights,
          undefined,
          isDark ? 0.2 : 0.26
        );
      }
      this.map.triggerRepaint();
    }

    // 3. Primary user vehicle in high-detail REAL 3D + smooth GPS heading + Night Headlight Beams
    if (carPosition && vehicleIconId !== 'arrow-classic') {
      // Smooth shortest-angle heading interpolation for natural cornering rotation
      if (this.displayHeading === null) {
        this.displayHeading = carHeading;
      } else {
        const delta = ((carHeading - this.displayHeading + 540) % 360) - 180;
        if (Math.abs(delta) > 0.15) {
          const factor = 1 - Math.exp(-dt * 10.5);
          this.displayHeading = (this.displayHeading + delta * factor + 360) % 360;
          this.map.triggerRepaint();
        } else {
          this.displayHeading = carHeading;
        }
      }
      const smoothedHeading = this.displayHeading;

      // Enlarged road-clear scale for crisp visibility while driving (proportional to lane even at deep zoom)
      const baseScale = Math.min(14.5, Math.max(1.85, 3.85 * Math.pow(1.38, 16.0 - zoom)));
      const kindMultiplier =
        vehicleIconId === 'truck-lkw'
          ? 0.78
          : vehicleIconId === 'motorcycle' || vehicleIconId === 'pedestrian' || vehicleIconId === 'bicycle'
            ? 1.28
            : 1.0;
      const scaleFactor = baseScale * kindMultiplier;

      if (isDark) {
        this.drawNightHeadlightCones(
          gl,
          mainMatrix,
          carPosition.lat,
          carPosition.lon,
          smoothedHeading,
          Math.min(scaleFactor * 0.96, 4.2),
          vehicleIconId
        );
        gl.useProgram(this.program);
      }

      const carMesh = this.ensureCarMesh(gl);
      this.drawMeshAt(
        gl,
        mainMatrix,
        carMesh,
        carPosition.lat,
        carPosition.lon,
        smoothedHeading,
        scaleFactor,
        isDark ? 0.56 : 0.54,
        1.0,
        nightLights,
        undefined,
        isDark ? 0.28 : 0.36
      );
    }

    // Clean attribute state so MapLibre's internal passes are unaffected
    if (this.locPos >= 0) gl.disableVertexAttribArray(this.locPos);
    if (this.locNorm >= 0) gl.disableVertexAttribArray(this.locNorm);
    if (this.locCol >= 0) gl.disableVertexAttribArray(this.locCol);
    if (this.locEmit >= 0) gl.disableVertexAttribArray(this.locEmit);
  }
}
