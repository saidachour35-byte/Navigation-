import * as maplibregl from 'maplibre-gl';
import { GeoPoint, TrafficSignItem } from '../types/navigation';
import { resolveSignVisualSpec, SignGeometryShape, SignVisualSpec } from '../engines/signs/signTextures';
import { haversineMeters } from '../utils/geo';

interface ShapeMesh {
  frontPos: WebGLBuffer;
  frontUv: WebGLBuffer;
  frontCount: number;
  bodyPos: WebGLBuffer;
  bodyNorm: WebGLBuffer;
  bodyCount: number;
}

interface TextureEntry {
  tex: WebGLTexture;
  lastUsedFrame: number;
}

export interface TrafficSignsLayerOptions {
  isDark: boolean;
  performanceMode: boolean;
  carPosition: GeoPoint | null;
  followCar?: boolean;
}

const SOLID_VS = `
attribute vec3 a_pos;
attribute vec3 a_norm;
uniform mat4 u_mvp;
varying vec3 v_norm;
void main() {
  v_norm = a_norm;
  gl_Position = u_mvp * vec4(a_pos, 1.0);
}
`;

const SOLID_FS = `
precision mediump float;
varying vec3 v_norm;
uniform vec4 u_color;
uniform float u_ambient;
void main() {
  vec3 lightDir = normalize(vec3(0.45, 0.72, 0.52));
  float diff = abs(dot(normalize(v_norm), lightDir));
  float shade = u_ambient + (1.0 - u_ambient) * diff;
  gl_FragColor = vec4(u_color.rgb * shade, u_color.a);
}
`;

const FACE_VS = `
attribute vec3 a_pos;
attribute vec2 a_uv;
uniform mat4 u_mvp;
varying vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = u_mvp * vec4(a_pos, 1.0);
}
`;

const FACE_FS = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_brightness;
void main() {
  vec4 c = texture2D(u_tex, v_uv);
  if (c.a < 0.08) discard;
  gl_FragColor = vec4(c.rgb * u_brightness, c.a);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.error('[Achour TrafficSigns3DLayer] Shader compile error:', gl.getShaderInfoLog(sh));
  }
  return sh;
}

function createProgram(gl: WebGLRenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const prog = gl.createProgram()!;
  gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.error('[Achour TrafficSigns3DLayer] Program link error:', gl.getProgramInfoLog(prog));
  }
  return prog;
}

/** 4x4 column-major matrix multiply in Float64 to completely eliminate WebGL float32 jitter */
function mulMat4(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  out: Float64Array
): void {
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

/** Writes a translation+scale transform into an existing Float64Array box matrix (in local sign space) */
function makeLocalBoxMatrix(
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  out: Float64Array
): void {
  out[0] = sx; out[1] = 0; out[2] = 0; out[3] = 0;
  out[4] = 0; out[5] = sy; out[6] = 0; out[7] = 0;
  out[8] = 0; out[9] = 0; out[10] = sz; out[11] = 0;
  out[12] = cx; out[13] = cy; out[14] = cz; out[15] = 1;
}

/** Returns 2D contour points in local (x, z) range [-0.5..0.5] CCW for extruded sign shapes */
function buildShapeContour(shape: SignGeometryShape): [number, number][] {
  if (shape === 'board') {
    return [
      [-0.5, -0.5],
      [0.5, -0.5],
      [0.5, 0.5],
      [-0.5, 0.5],
    ];
  }
  if (shape === 'diamond') {
    return [
      [0, -0.49],
      [0.49, 0],
      [0, 0.49],
      [-0.49, 0],
    ];
  }
  if (shape === 'triangle-up') {
    return [
      [-0.48, -0.42],
      [0.48, -0.42],
      [0, 0.46],
    ];
  }
  if (shape === 'triangle-down') {
    return [
      [-0.48, 0.42],
      [0, -0.46],
      [0.48, 0.42],
    ];
  }
  if (shape === 'octagon') {
    const pts: [number, number][] = [];
    for (let i = 0; i < 8; i++) {
      const ang = (i * Math.PI) / 4 + Math.PI / 8;
      pts.push([Math.cos(ang) * 0.49, Math.sin(ang) * 0.49]);
    }
    return pts;
  }
  // circle (20-segment disc for smooth silhouette on mobile GPUs)
  const pts: [number, number][] = [];
  const segs = 20;
  for (let i = 0; i < segs; i++) {
    const ang = (i * Math.PI * 2) / segs;
    pts.push([Math.cos(ang) * 0.495, Math.sin(ang) * 0.495]);
  }
  return pts;
}

function buildShapeMesh(gl: WebGLRenderingContext, shape: SignGeometryShape): ShapeMesh {
  const contour = buildShapeContour(shape);
  const frontPosArr: number[] = [];
  const frontUvArr: number[] = [];
  const bodyPosArr: number[] = [];
  const bodyNormArr: number[] = [];

  if (shape === 'board') {
    // Crisp quad UV mapping across entire canvas (0..1) offset clearly ahead of backplate (0.5) to eliminate Z-fighting
    const fQuad: [number, number, number, number][] = [
      [-0.5, -0.5, 0, 1],
      [0.5, -0.5, 1, 1],
      [0.5, 0.5, 1, 0],
      [-0.5, -0.5, 0, 1],
      [0.5, 0.5, 1, 0],
      [-0.5, 0.5, 0, 0],
    ];
    for (const [x, z, u, v] of fQuad) {
      frontPosArr.push(x, 0.72, z);
      frontUvArr.push(u, v);
    }
  } else {
    // Triangle fan from (0, 0) for circles/octagons/triangles/diamonds
    for (let i = 0; i < contour.length; i++) {
      const a = contour[i];
      const b = contour[(i + 1) % contour.length];
      frontPosArr.push(0, 0.72, 0, a[0], 0.72, a[1], b[0], 0.72, b[1]);
      // Map local x ∈ [-0.5..0.5] → u ∈ [0..1]; local z ∈ [-0.5..0.5] → v ∈ [1..0] (canvas Y downward)
      frontUvArr.push(0.5, 0.5, a[0] + 0.5, 0.5 - a[1], b[0] + 0.5, 0.5 - b[1]);
    }
  }

  // Back plate (dark metallic aluminum face at y = -0.5)
  for (let i = 0; i < contour.length; i++) {
    const a = contour[i];
    const b = contour[(i + 1) % contour.length];
    bodyPosArr.push(0, -0.5, 0, b[0], -0.5, b[1], a[0], -0.5, a[1]);
    bodyNormArr.push(0, -1, 0, 0, -1, 0, 0, -1, 0);
  }

  // Extruded aluminum side rim connecting front (+0.5) and back (-0.5)
  for (let i = 0; i < contour.length; i++) {
    const a = contour[i];
    const b = contour[(i + 1) % contour.length];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1;
    const nx = dz / len;
    const nz = -dx / len;
    bodyPosArr.push(
      a[0], -0.5, a[1],
      b[0], -0.5, b[1],
      b[0], 0.5, b[1],
      a[0], -0.5, a[1],
      b[0], 0.5, b[1],
      a[0], 0.5, a[1]
    );
    for (let k = 0; k < 6; k++) {
      bodyNormArr.push(nx, 0, nz);
    }
  }

  const frontPos = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, frontPos);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(frontPosArr), gl.STATIC_DRAW);

  const frontUv = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, frontUv);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(frontUvArr), gl.STATIC_DRAW);

  const bodyPos = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, bodyPos);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(bodyPosArr), gl.STATIC_DRAW);

  const bodyNorm = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, bodyNorm);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(bodyNormArr), gl.STATIC_DRAW);

  return {
    frontPos,
    frontUv,
    frontCount: frontPosArr.length / 3,
    bodyPos,
    bodyNorm,
    bodyCount: bodyPosArr.length / 3,
  };
}

function buildUnitCube(gl: WebGLRenderingContext): { pos: WebGLBuffer; norm: WebGLBuffer; count: number } {
  const faces: { n: [number, number, number]; v: [number, number, number][] }[] = [
    { n: [0, 1, 0], v: [[-0.5, 0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] },
    { n: [0, -1, 0], v: [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [0.5, -0.5, 0.5]] },
    { n: [1, 0, 0], v: [[0.5, 0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5]] },
    { n: [-1, 0, 0], v: [[-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [-0.5, 0.5, 0.5], [-0.5, -0.5, 0.5]] },
    { n: [0, 0, 1], v: [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]] },
    { n: [0, 0, -1], v: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]] },
  ];
  const posArr: number[] = [];
  const normArr: number[] = [];
  for (const f of faces) {
    const [v0, v1, v2, v3] = f.v;
    posArr.push(...v0, ...v1, ...v2, ...v0, ...v2, ...v3);
    for (let i = 0; i < 6; i++) normArr.push(...f.n);
  }
  const pos = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, pos);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(posArr), gl.STATIC_DRAW);

  const norm = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, norm);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(normArr), gl.STATIC_DRAW);

  return { pos, norm, count: posArr.length / 3 };
}

/**
 * Genuine 3D WebGL traffic sign layer rendered directly inside MapLibre's 3D scene
 * using zero extra dependencies and zero extra WebGL contexts (1 GB RAM Android safe).
 */
export class TrafficSigns3DLayer implements maplibregl.CustomLayerInterface {
  id = 'achour-3d-traffic-signs';
  type = 'custom' as const;
  renderingMode = '3d' as const;

  private map: maplibregl.Map | null = null;
  private gl: WebGLRenderingContext | null = null;
  private solidProg: WebGLProgram | null = null;
  private faceProg: WebGLProgram | null = null;
  private solidLocs: {
    pos: number;
    norm: number;
    mvp: WebGLUniformLocation | null;
    color: WebGLUniformLocation | null;
    ambient: WebGLUniformLocation | null;
  } | null = null;
  private faceLocs: {
    pos: number;
    uv: number;
    mvp: WebGLUniformLocation | null;
    tex: WebGLUniformLocation | null;
    brightness: WebGLUniformLocation | null;
  } | null = null;

  private cube: { pos: WebGLBuffer; norm: WebGLBuffer; count: number } | null = null;
  private shapes = new Map<SignGeometryShape, ShapeMesh>();
  private textures = new Map<string, TextureEntry>();
  private frameCounter = 0;

  private signs: TrafficSignItem[] = [];
  private options: TrafficSignsLayerOptions = {
    isDark: false,
    performanceMode: false,
    carPosition: null,
  };

  // Reusable Float64 / Float32 scratch matrices (zero GC pressure per frame)
  private worldMat = new Float64Array(16);
  private localMat = new Float64Array(16);
  private combinedMat = new Float64Array(16);
  private mvpMat = new Float64Array(16);
  private mvp32 = new Float32Array(16);

  updateSigns(signs: TrafficSignItem[], options: TrafficSignsLayerOptions): void {
    this.signs = signs;
    this.options = options;
    this.map?.triggerRepaint();
  }

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
    this.gl = gl;

    this.solidProg = createProgram(gl, SOLID_VS, SOLID_FS);
    this.solidLocs = {
      pos: gl.getAttribLocation(this.solidProg, 'a_pos'),
      norm: gl.getAttribLocation(this.solidProg, 'a_norm'),
      mvp: gl.getUniformLocation(this.solidProg, 'u_mvp'),
      color: gl.getUniformLocation(this.solidProg, 'u_color'),
      ambient: gl.getUniformLocation(this.solidProg, 'u_ambient'),
    };

    this.faceProg = createProgram(gl, FACE_VS, FACE_FS);
    this.faceLocs = {
      pos: gl.getAttribLocation(this.faceProg, 'a_pos'),
      uv: gl.getAttribLocation(this.faceProg, 'a_uv'),
      mvp: gl.getUniformLocation(this.faceProg, 'u_mvp'),
      tex: gl.getUniformLocation(this.faceProg, 'u_tex'),
      brightness: gl.getUniformLocation(this.faceProg, 'u_brightness'),
    };

    this.cube = buildUnitCube(gl);
    const shapeKinds: SignGeometryShape[] = [
      'board',
      'circle',
      'octagon',
      'triangle-up',
      'triangle-down',
      'diamond',
    ];
    for (const sk of shapeKinds) {
      this.shapes.set(sk, buildShapeMesh(gl, sk));
    }
  }

  onRemove(): void {
    const gl = this.gl;
    if (gl) {
      this.textures.forEach((entry) => gl.deleteTexture(entry.tex));
      this.textures.clear();
      this.shapes.forEach((m) => {
        gl.deleteBuffer(m.frontPos);
        gl.deleteBuffer(m.frontUv);
        gl.deleteBuffer(m.bodyPos);
        gl.deleteBuffer(m.bodyNorm);
      });
      this.shapes.clear();
      if (this.cube) {
        gl.deleteBuffer(this.cube.pos);
        gl.deleteBuffer(this.cube.norm);
      }
      if (this.solidProg) gl.deleteProgram(this.solidProg);
      if (this.faceProg) gl.deleteProgram(this.faceProg);
    }
    this.map = null;
    this.gl = null;
  }

  private getOrCreateTexture(spec: SignVisualSpec): WebGLTexture | null {
    const gl = this.gl;
    if (!gl) return null;

    const existing = this.textures.get(spec.textureKey);
    if (existing) {
      existing.lastUsedFrame = this.frameCounter;
      return existing.tex;
    }

    // LRU cap keeps GPU texture memory strictly bounded on 1 GB RAM Android devices
    const maxTextures = this.options.performanceMode ? 48 : 96;
    if (this.textures.size >= maxTextures) {
      let oldestKey = '';
      let oldestFrame = Infinity;
      this.textures.forEach((entry, k) => {
        if (entry.lastUsedFrame < oldestFrame) {
          oldestFrame = entry.lastUsedFrame;
          oldestKey = k;
        }
      });
      if (oldestKey) {
        const old = this.textures.get(oldestKey);
        if (old) gl.deleteTexture(old.tex);
        this.textures.delete(oldestKey);
      }
    }

    const canvas = spec.render();
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this.textures.set(spec.textureKey, { tex, lastUsedFrame: this.frameCounter });
    return tex;
  }

  private drawBox(
    gl: WebGLRenderingContext,
    projMatrix: ArrayLike<number>,
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    color: [number, number, number, number]
  ): void {
    const locs = this.solidLocs!;
    makeLocalBoxMatrix(cx, cy, cz, sx, sy, sz, this.localMat);
    mulMat4(this.worldMat, this.localMat, this.combinedMat);
    mulMat4(projMatrix, this.combinedMat, this.mvpMat);
    for (let i = 0; i < 16; i++) this.mvp32[i] = this.mvpMat[i];
    gl.uniformMatrix4fv(locs.mvp, false, this.mvp32);
    gl.uniform4f(locs.color, color[0], color[1], color[2], color[3]);
    gl.drawArrays(gl.TRIANGLES, 0, this.cube!.count);
  }

  render(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    options: maplibregl.CustomRenderMethodInput
  ): void {
    const map = this.map;
    if (!map || !this.solidProg || !this.faceProg || !this.cube || !this.solidLocs || !this.faceLocs) {
      return;
    }
    if (this.signs.length === 0) return;

    const zoom = map.getZoom();
    // LOD gate: hide micro street signs on country-level overview
    if (zoom < 11.4) return;

    this.frameCounter++;
    const mapCenter = map.getCenter();
    const center =
      this.options.followCar && this.options.carPosition
        ? this.options.carPosition
        : { lat: mapCenter.lat, lon: mapCenter.lng };
    const maxDistM = this.options.performanceMode ? 900 : 1750;
    const maxCount = this.options.performanceMode ? 28 : 64;
    const hasTerrain = Boolean(map.getTerrain());

    // Cull & sort signs by priority + distance
    const candidates: { sign: TrafficSignItem; dist: number; score: number }[] = [];
    for (const s of this.signs) {
      const d = haversineMeters(center, { lat: s.lat, lon: s.lon });
      if (d > maxDistM) continue;
      // Overhead gantries visible from slightly farther out
      if (d > 1050 && s.mount !== 'gantry' && s.kind !== 'exit-board') continue;
      candidates.push({ sign: s, dist: d, score: s.priority * 12 - d });
    }
    if (candidates.length === 0) return;
    candidates.sort((a, b) => b.score - a.score);
    const visible = candidates.slice(0, maxCount);

    // Distance-back-to-front draw for clean transparency & depth occlusion
    visible.sort((a, b) => b.dist - a.dist);

    // CRITICAL (MapLibre v6): defaultProjectionData.mainMatrix projects normalized
    // Mercator coordinates [0..1] (matching MercatorCoordinate.fromLngLat + meterInMercatorCoordinateUnits).
    // options.modelViewProjectionMatrix in v6 uses world-pixel space [0..worldSize] instead!
    const proj =
      (options.defaultProjectionData?.mainMatrix as ArrayLike<number> | undefined) ??
      options.modelViewProjectionMatrix;
    // Scale gently upward when zoomed out so signs remain clearly readable on mobile & car screens
    const zoomScale =
      zoom >= 17.5 ? 1.15 : Math.min(2.85, Math.max(1.15, Math.pow(1.36, 17.0 - zoom)));
    const isDark = this.options.isDark;
    const poleColor: [number, number, number, number] = isDark
      ? [0.62, 0.67, 0.74, 1]
      : [0.56, 0.61, 0.67, 1];
    const trussColor: [number, number, number, number] = isDark
      ? [0.54, 0.60, 0.68, 1]
      : [0.46, 0.52, 0.59, 1];
    const backplateColor: [number, number, number, number] = isDark
      ? [0.28, 0.32, 0.38, 1]
      : [0.36, 0.40, 0.46, 1];

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    for (const item of visible) {
      const sign = item.sign;
      const spec = resolveSignVisualSpec(sign);
      const mesh = this.shapes.get(spec.shape);
      if (!mesh) continue;

      const signBoost =
        sign.mount === 'gantry' || sign.kind === 'exit-board'
          ? Math.max(zoomScale, 1.38)
          : zoomScale;

      const terrainElev = hasTerrain ? (map.queryTerrainElevation([sign.lon, sign.lat]) ?? 0) : 0;
      const mc = maplibregl.MercatorCoordinate.fromLngLat({ lng: sign.lon, lat: sign.lat }, terrainElev);
      const meterUnit = mc.meterInMercatorCoordinateUnits();
      const rad = (sign.bearing * Math.PI) / 180;
      const cosB = Math.cos(rad);
      const sinB = Math.sin(rad);

      // Shift laterally along road-right direction (+ = right shoulder, 0 = overhead center)
      const shiftX = cosB * sign.lateralOffsetMeters * meterUnit;
      const shiftY = sinB * sign.lateralOffsetMeters * meterUnit;
      const sc = meterUnit * signBoost;

      // Local right-handed metric frame:
      // +lx = right edge of sign face (matches driver's right)
      // +ly = outward normal facing approaching driver (opposite travel direction)
      // +lz = vertical meters above road surface
      this.worldMat[0] = cosB * sc;
      this.worldMat[1] = sinB * sc;
      this.worldMat[2] = 0;
      this.worldMat[3] = 0;

      this.worldMat[4] = -sinB * sc;
      this.worldMat[5] = cosB * sc;
      this.worldMat[6] = 0;
      this.worldMat[7] = 0;

      this.worldMat[8] = 0;
      this.worldMat[9] = 0;
      this.worldMat[10] = sc;
      this.worldMat[11] = 0;

      this.worldMat[12] = mc.x + shiftX;
      this.worldMat[13] = mc.y + shiftY;
      this.worldMat[14] = mc.z ?? 0;
      this.worldMat[15] = 1;

      const boardCenterZ = spec.bottomZ + spec.heightM / 2;
      const simpleLod = item.dist > 360 || this.options.performanceMode;

      // --- Pass 1: Solid 3D galvanized steel poles, portal gantry trusses, backplates ---
      gl.useProgram(this.solidProg);
      gl.uniform1f(this.solidLocs.ambient, isDark ? 0.58 : 0.64);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cube.pos);
      gl.enableVertexAttribArray(this.solidLocs.pos);
      gl.vertexAttribPointer(this.solidLocs.pos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cube.norm);
      gl.enableVertexAttribArray(this.solidLocs.norm);
      gl.vertexAttribPointer(this.solidLocs.norm, 3, gl.FLOAT, false, 0, 0);

      if (sign.mount === 'gantry') {
        // Full 3D Autobahn Portal Gantry (two roadside steel legs + horizontal overhead truss beam!)
        const spanHalf = Math.max(7.8, spec.widthM * 0.72);
        const legHeight = spec.bottomZ + spec.heightM * 0.78;
        const beamZ = spec.bottomZ + spec.heightM * 0.52;

        // Left & Right vertical portal legs anchored at ground z=0
        this.drawBox(gl, proj, -spanHalf, -0.35, legHeight / 2, 0.52, 0.52, legHeight, trussColor);
        this.drawBox(gl, proj, spanHalf, -0.35, legHeight / 2, 0.52, 0.52, legHeight, trussColor);
        // Horizontal crossbeam spanning across all motorway lanes
        this.drawBox(gl, proj, 0, -0.35, beamZ, spanHalf * 2 + 0.52, 0.56, 0.58, trussColor);
        if (!simpleLod) {
          // Lower stiffening rail + rear mounting brackets for authentic highway truss silhouette
          this.drawBox(gl, proj, 0, -0.35, beamZ - 1.15, spanHalf * 2 + 0.52, 0.36, 0.32, poleColor);
          this.drawBox(gl, proj, -spec.widthM * 0.32, -0.18, boardCenterZ, 0.28, 0.42, spec.heightM * 0.7, poleColor);
          this.drawBox(gl, proj, spec.widthM * 0.32, -0.18, boardCenterZ, 0.28, 0.42, spec.heightM * 0.7, poleColor);
        }
      } else if (sign.mount === 'twin-post') {
        const postX = spec.widthM * 0.34;
        const postH = spec.bottomZ + spec.heightM * 0.85;
        this.drawBox(gl, proj, -postX, -0.22, postH / 2, 0.24, 0.24, postH, poleColor);
        this.drawBox(gl, proj, postX, -0.22, postH / 2, 0.24, 0.24, postH, poleColor);
      } else {
        // Standard roadside steel pole anchored at ground z=0
        const postH = spec.bottomZ + spec.heightM * 0.55;
        this.drawBox(gl, proj, 0, -0.16, postH / 2, 0.18, 0.18, postH, poleColor);
      }

      // 3D Extruded Aluminum Sign Plate Body (rear plate + side thickness rim)
      makeLocalBoxMatrix(0, 0, boardCenterZ, spec.widthM, spec.thicknessM, spec.heightM, this.localMat);
      mulMat4(this.worldMat, this.localMat, this.combinedMat);
      mulMat4(proj, this.combinedMat, this.mvpMat);
      for (let i = 0; i < 16; i++) this.mvp32[i] = this.mvpMat[i];

      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.bodyPos);
      gl.vertexAttribPointer(this.solidLocs.pos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.bodyNorm);
      gl.vertexAttribPointer(this.solidLocs.norm, 3, gl.FLOAT, false, 0, 0);
      gl.uniformMatrix4fv(this.solidLocs.mvp, false, this.mvp32);
      gl.uniform4f(
        this.solidLocs.color,
        backplateColor[0],
        backplateColor[1],
        backplateColor[2],
        backplateColor[3]
      );
      gl.drawArrays(gl.TRIANGLES, 0, mesh.bodyCount);
      gl.disableVertexAttribArray(this.solidLocs.pos);
      gl.disableVertexAttribArray(this.solidLocs.norm);

      // --- Pass 2: Textured Front Face (authentic German StVO artwork) ---
      const tex = this.getOrCreateTexture(spec);
      if (!tex) continue;

      gl.useProgram(this.faceProg);
      gl.uniformMatrix4fv(this.faceLocs.mvp, false, this.mvp32);
      gl.uniform1f(this.faceLocs.brightness, isDark ? 1.0 : 1.0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(this.faceLocs.tex, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.frontPos);
      gl.enableVertexAttribArray(this.faceLocs.pos);
      gl.vertexAttribPointer(this.faceLocs.pos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.frontUv);
      gl.enableVertexAttribArray(this.faceLocs.uv);
      gl.vertexAttribPointer(this.faceLocs.uv, 2, gl.FLOAT, false, 0, 0);

      gl.drawArrays(gl.TRIANGLES, 0, mesh.frontCount);
      gl.disableVertexAttribArray(this.faceLocs.pos);
      gl.disableVertexAttribArray(this.faceLocs.uv);
    }

    // Restore safe defaults for MapLibre subsequent layers
    gl.disableVertexAttribArray(this.solidLocs.pos);
    gl.disableVertexAttribArray(this.solidLocs.norm);
    gl.disableVertexAttribArray(this.faceLocs.pos);
    gl.disableVertexAttribArray(this.faceLocs.uv);
    gl.depthMask(true);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
}
