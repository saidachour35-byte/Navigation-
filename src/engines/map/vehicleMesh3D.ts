import { VehicleIconId } from '../../types/navigation';

export type VehiclePartMaterial =
  | 'body'
  | 'bodyDark'
  | 'bodyHighlight'
  | 'glass'
  | 'glassSky'
  | 'trim'
  | 'tire'
  | 'metal'
  | 'chrome'
  | 'brakeDisc'
  | 'headlight'
  | 'headlightHousing'
  | 'taillight'
  | 'taillightHousing'
  | 'amber'
  | 'seat'
  | 'skin'
  | 'shadow'
  | 'beam';

export interface VehicleBoxPart {
  /** Center in meters: x=right, y=forward, z=up from road surface */
  cx: number;
  cy: number;
  cz: number;
  /** Size in meters: sx=width, sy=length, sz=height */
  sx: number;
  sy: number;
  sz: number;
  /** Optional X-axis pitch in radians */
  pitchX?: number;
  /** Optional top width/length taper factor (0.5..1.0) */
  taperTopX?: number;
  taperTopY?: number;
  material: VehiclePartMaterial;
}

export interface MeshBuffers {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  emissive: Float32Array;
  vertexCount: number;
}

type Vec3 = [number, number, number];
type RGB = [number, number, number];

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function hexToRgb(hex: string): RGB {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return [0.02, 0.52, 0.78];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function scaleRgb(rgb: RGB, f: number): RGB {
  return [clamp01(rgb[0] * f), clamp01(rgb[1] * f), clamp01(rgb[2] * f)];
}

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function resolveMaterialColor(mat: VehiclePartMaterial, paintHex: string, isNight: boolean): RGB {
  const paint = hexToRgb(paintHex);
  switch (mat) {
    case 'body':
      return paint;
    case 'bodyDark':
      return scaleRgb(paint, 0.76);
    case 'bodyHighlight':
      return mixRgb(paint, [1, 1, 1], 0.14);
    case 'glass':
      return isNight ? [0.07, 0.12, 0.21] : [0.12, 0.2, 0.31];
    case 'glassSky':
      return isNight ? [0.11, 0.18, 0.3] : [0.28, 0.42, 0.58];
    case 'trim':
      return [0.11, 0.13, 0.16];
    case 'tire':
      return [0.07, 0.08, 0.1];
    case 'seat':
      return [0.13, 0.14, 0.16];
    case 'metal':
      return [0.68, 0.72, 0.78];
    case 'chrome':
      return [0.86, 0.89, 0.93];
    case 'brakeDisc':
      return [0.46, 0.5, 0.55];
    case 'headlightHousing':
      return isNight ? [0.92, 0.94, 0.98] : [0.22, 0.25, 0.3];
    case 'headlight':
      return isNight ? [1.0, 0.98, 0.88] : [0.84, 0.89, 0.95];
    case 'taillightHousing':
      return [0.22, 0.05, 0.06];
    case 'taillight':
      return isNight ? [1.0, 0.13, 0.12] : [0.58, 0.09, 0.11];
    case 'amber':
      return isNight ? [1.0, 0.62, 0.12] : [0.78, 0.44, 0.1];
    case 'skin':
      return [0.84, 0.67, 0.54];
    case 'shadow':
      return [0.015, 0.025, 0.045];
    case 'beam':
      return [1.0, 0.95, 0.78];
  }
}

function resolveMaterialEmissive(mat: VehiclePartMaterial, isNight: boolean): number {
  if (!isNight) return 0.0;
  if (mat === 'headlight' || mat === 'taillight') return 1.0;
  if (mat === 'amber') return 0.68;
  return 0.0;
}

class MeshBuilder {
  pos: number[] = [];
  norm: number[] = [];
  col: number[] = [];
  emit: number[] = [];

  constructor(private paintHex: string, private isNight: boolean, private skipShadow: boolean) {}

  private mat(m: VehiclePartMaterial): { c: RGB; e: number } {
    return {
      c: resolveMaterialColor(m, this.paintHex, this.isNight),
      e: resolveMaterialEmissive(m, this.isNight),
    };
  }

  triN(a: Vec3, b: Vec3, c: Vec3, na: Vec3, nb: Vec3, nc: Vec3, m: VehiclePartMaterial): void {
    if (this.skipShadow && m === 'shadow') return;
    const { c: col, e } = this.mat(m);
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this.norm.push(na[0], na[1], na[2], nb[0], nb[1], nb[2], nc[0], nc[1], nc[2]);
    this.col.push(col[0], col[1], col[2], col[0], col[1], col[2], col[0], col[1], col[2]);
    this.emit.push(e, e, e);
  }

  tri(a: Vec3, b: Vec3, c: Vec3, m: VehiclePartMaterial, refOut?: Vec3): void {
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    if (refOut && nx * refOut[0] + ny * refOut[1] + nz * refOut[2] < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const n: Vec3 = [nx, ny, nz];
    this.triN(a, b, c, n, n, n, m);
  }

  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, m: VehiclePartMaterial, n?: Vec3, refOut?: Vec3): void {
    if (n) {
      this.triN(a, b, c, n, n, n, m);
      this.triN(a, c, d, n, n, n, m);
      return;
    }
    this.tri(a, b, c, m, refOut);
    this.tri(a, c, d, m, refOut);
  }

  /** Smooth-shaded box with optional pitch around X, top taper, and front/back shift */
  box(
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    m: VehiclePartMaterial,
    opts?: {
      pitchX?: number;
      rollY?: number;
      yawZ?: number;
      taperTopX?: number;
      taperTopY?: number;
      shiftTopY?: number;
    }
  ): void {
    if (this.skipShadow && m === 'shadow') return;
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const hz = sz * 0.5;
    const tx = hx * (opts?.taperTopX ?? 1);
    const ty = hy * (opts?.taperTopY ?? 1);
    const sty = opts?.shiftTopY ?? 0;

    const pitch = opts?.pitchX ?? 0;
    const roll = opts?.rollY ?? 0;
    const yaw = opts?.yawZ ?? 0;
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const cw = Math.cos(yaw), sw = Math.sin(yaw);

    const xform = (lx: number, ly: number, lz: number): Vec3 => {
      // Pitch around X
      const y1 = ly * cp - lz * sp;
      const z1 = ly * sp + lz * cp;
      // Roll around Y
      const x2 = lx * cr + z1 * sr;
      const z2 = -lx * sr + z1 * cr;
      // Yaw around Z
      const x3 = x2 * cw - y1 * sw;
      const y3 = x2 * sw + y1 * cw;
      return [cx + x3, cy + y3, cz + z2];
    };

    const rotN = (nx: number, ny: number, nz: number): Vec3 => {
      const y1 = ny * cp - nz * sp;
      const z1 = ny * sp + nz * cp;
      const x2 = nx * cr + z1 * sr;
      const z2 = -nx * sr + z1 * cr;
      return [x2 * cw - y1 * sw, x2 * sw + y1 * cw, z2];
    };

    const b0 = xform(-hx, -hy, -hz);
    const b1 = xform(hx, -hy, -hz);
    const b2 = xform(hx, hy, -hz);
    const b3 = xform(-hx, hy, -hz);

    const t0 = xform(-tx, -ty + sty, hz);
    const t1 = xform(tx, -ty + sty, hz);
    const t2 = xform(tx, ty + sty, hz);
    const t3 = xform(-tx, ty + sty, hz);

    this.quad(t0, t1, t2, t3, m, rotN(0, 0, 1));
    this.quad(b0, b3, b2, b1, m, rotN(0, 0, -1));
    this.quad(b3, t3, t2, b2, m, rotN(0, 1, 0));
    this.quad(b0, b1, t1, t0, m, rotN(0, -1, 0));
    this.quad(b1, b2, t2, t1, m, rotN(1, 0, 0));
    this.quad(b0, t0, t3, b3, m, rotN(-1, 0, 0));
  }

  /** Smooth-shaded cylinder aligned along X, Y, or Z axis */
  cylinder(
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    length: number,
    axis: 'x' | 'y' | 'z',
    segments: number,
    m: VehiclePartMaterial,
    capMaterial?: VehiclePartMaterial,
    radiusEnd?: number
  ): void {
    const hl = length * 0.5;
    const r0 = radius;
    const r1 = radiusEnd ?? radius;
    const cMat = capMaterial ?? m;

    const pt = (s: number, angle: number, r: number): Vec3 => {
      const ca = Math.cos(angle) * r;
      const sa = Math.sin(angle) * r;
      if (axis === 'x') return [cx + s, cy + ca, cz + sa];
      if (axis === 'y') return [cx + ca, cy + s, cz + sa];
      return [cx + ca, cy + sa, cz + s];
    };
    const normR = (angle: number): Vec3 => {
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      if (axis === 'x') return [0, ca, sa];
      if (axis === 'y') return [ca, 0, sa];
      return [ca, sa, 0];
    };
    const cNeg: Vec3 =
      axis === 'x' ? [cx - hl, cy, cz] : axis === 'y' ? [cx, cy - hl, cz] : [cx, cy, cz - hl];
    const cPos: Vec3 =
      axis === 'x' ? [cx + hl, cy, cz] : axis === 'y' ? [cx, cy + hl, cz] : [cx, cy, cz + hl];
    const nNeg: Vec3 = axis === 'x' ? [-1, 0, 0] : axis === 'y' ? [0, -1, 0] : [0, 0, -1];
    const nPos: Vec3 = axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];

    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const p00 = pt(-hl, a0, r0);
      const p01 = pt(-hl, a1, r0);
      const p10 = pt(hl, a0, r1);
      const p11 = pt(hl, a1, r1);
      const nr0 = normR(a0);
      const nr1 = normR(a1);

      this.triN(p00, p01, p11, nr0, nr1, nr1, m);
      this.triN(p00, p11, p10, nr0, nr1, nr0, m);

      // End caps
      this.triN(cNeg, p01, p00, nNeg, nNeg, nNeg, cMat);
      this.triN(cPos, p10, p11, nPos, nPos, nPos, cMat);
    }
  }

  /** Connects two 3D points with a smooth cylindrical tube (forks, swingarm, exhaust, frame struts) */
  tube(a: Vec3, b: Vec3, rA: number, rB: number, segments: number, m: VehiclePartMaterial): void {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return;
    const fx = dx / len;
    const fy = dy / len;
    const fz = dz / len;

    // Pick orthogonal basis
    const ref: Vec3 = Math.abs(fz) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    let ux = fy * ref[2] - fz * ref[1];
    let uy = fz * ref[0] - fx * ref[2];
    let uz = fx * ref[1] - fy * ref[0];
    const uLen = Math.hypot(ux, uy, uz) || 1;
    ux /= uLen; uy /= uLen; uz /= uLen;
    const vx = fy * uz - fz * uy;
    const vy = fz * ux - fx * uz;
    const vz = fx * uy - fy * ux;

    const ringPt = (origin: Vec3, r: number, ang: number): { p: Vec3; n: Vec3 } => {
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const nx = ux * ca + vx * sa;
      const ny = uy * ca + vy * sa;
      const nz = uz * ca + vz * sa;
      return {
        p: [origin[0] + nx * r, origin[1] + ny * r, origin[2] + nz * r],
        n: [nx, ny, nz],
      };
    };

    const nA: Vec3 = [-fx, -fy, -fz];
    const nB: Vec3 = [fx, fy, fz];

    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const p00 = ringPt(a, rA, a0);
      const p01 = ringPt(a, rA, a1);
      const p10 = ringPt(b, rB, a0);
      const p11 = ringPt(b, rB, a1);
      this.triN(p00.p, p01.p, p11.p, p00.n, p01.n, p11.n, m);
      this.triN(p00.p, p11.p, p10.p, p00.n, p11.n, p10.n, m);
      this.triN(a, p01.p, p00.p, nA, nA, nA, m);
      this.triN(b, p10.p, p11.p, nB, nB, nB, m);
    }
  }

  /** Realistic wheel: wide pneumatic tire, dark inner barrel, metallic brake disc, alloy spoke rim & hub */
  wheel(
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    width: number,
    spokeCount: number,
    sideSign: 1 | -1
  ): void {
    // Outer tire tread cylinder (smooth 16-sided)
    this.cylinder(cx, cy, cz, radius, width, 'x', 16, 'tire', 'tire');

    // Outer recessed rim lip + alloy barrel
    const outerX = cx + sideSign * (width * 0.44);
    this.cylinder(
      outerX,
      cy,
      cz,
      radius * 0.67,
      0.045,
      'x',
      14,
      'chrome',
      'trim'
    );

    // Subtle brake disc behind spokes
    this.cylinder(
      cx + sideSign * (width * 0.25),
      cy,
      cz,
      radius * 0.48,
      0.025,
      'x',
      12,
      'brakeDisc',
      'brakeDisc'
    );

    // Alloy spokes connecting hub to rim edge
    const spokeX = cx + sideSign * (width * 0.47);
    const spokeLen = radius * 0.62;
    for (let i = 0; i < spokeCount; i++) {
      const ang = (i / spokeCount) * Math.PI * 2;
      const sy = cy + Math.cos(ang) * (spokeLen * 0.5);
      const sz = cz + Math.sin(ang) * (spokeLen * 0.5);
      this.tube(
        [spokeX, cy, cz],
        [spokeX, cy + Math.cos(ang) * spokeLen, cz + Math.sin(ang) * spokeLen],
        radius * 0.068,
        radius * 0.056,
        6,
        'metal'
      );
      void sy;
      void sz;
    }

    // Center hub cap
    this.cylinder(
      cx + sideSign * (width * 0.49),
      cy,
      cz,
      radius * 0.16,
      0.04,
      'x',
      10,
      'chrome',
      'trim'
    );
  }

  /**
   * Lofts a smooth rounded closed cross-section along Y stations to sculpt genuine
   * automotive bodies, hoods, fenders, roofs, and motorcycle fuel tanks.
   */
  loftY(
    stations: Array<{
      y: number;
      zCenter: number;
      halfW: number;
      halfH: number;
      /** Power exponent for superellipse rounding: 0.4=boxy SUV, 0.72=sleek sedan, 1.0=oval */
      roundness?: number;
      /** Optional width scale at the top crown */
      topTaper?: number;
      /** Optional vertical shoulder height offset */
      beltBias?: number;
    }>,
    ringSegs: number,
    m: VehiclePartMaterial,
    capMat?: VehiclePartMaterial
  ): void {
    const buildRing = (st: (typeof stations)[number]): { p: Vec3; n: Vec3 }[] => {
      const exp = st.roundness ?? 0.62;
      const topTaper = st.topTaper ?? 0.92;
      const beltBias = st.beltBias ?? 0;
      const pts: { p: Vec3; n: Vec3 }[] = [];
      for (let i = 0; i < ringSegs; i++) {
        const theta = (i / ringSegs) * Math.PI * 2;
        const ct = Math.cos(theta);
        const stSin = Math.sin(theta);
        const sx = Math.sign(ct) * Math.pow(Math.abs(ct), exp);
        const sz = Math.sign(stSin) * Math.pow(Math.abs(stSin), exp);
        const taper = sz > 0 ? 1 - sz * (1 - topTaper) : 1;
        const x = sx * st.halfW * taper;
        const z = st.zCenter + sz * st.halfH + (Math.abs(sx) > 0.5 && sz > -0.2 ? beltBias : 0);
        const nx = sx / Math.max(0.05, st.halfW);
        const nz = sz / Math.max(0.05, st.halfH);
        const nLen = Math.hypot(nx, nz) || 1;
        pts.push({ p: [x, st.y, z], n: [nx / nLen, 0, nz / nLen] });
      }
      return pts;
    };

    const rings = stations.map(buildRing);
    for (let s = 0; s < rings.length - 1; s++) {
      const r0 = rings[s];
      const r1 = rings[s + 1];
      for (let i = 0; i < ringSegs; i++) {
        const j = (i + 1) % ringSegs;
        // Blend ring normals with slight longitudinal slope hint
        const dy = stations[s + 1].y - stations[s].y;
        const slopeTilt = Math.max(-0.45, Math.min(0.45, dy * 0.08));
        const tweakN = (p0: Vec3, p1: Vec3, n: Vec3): Vec3 => {
          const dz = p1[2] - p0[2];
          const nx = n[0];
          const ny = n[1] - (dz / Math.max(0.25, Math.abs(dy))) * n[2] * 0.55;
          const nz = n[2];
          const l = Math.hypot(nx, ny, nz) || 1;
          void slopeTilt;
          return [nx / l, ny / l, nz / l];
        };
        const n00 = tweakN(r0[i].p, r1[i].p, r0[i].n);
        const n01 = tweakN(r0[j].p, r1[j].p, r0[j].n);
        const n10 = tweakN(r0[i].p, r1[i].p, r1[i].n);
        const n11 = tweakN(r0[j].p, r1[j].p, r1[j].n);
        this.triN(r0[i].p, r0[j].p, r1[j].p, n00, n01, n11, m);
        this.triN(r0[i].p, r1[j].p, r1[i].p, n00, n11, n10, m);
      }
    }

    // End caps
    const cMat = capMat ?? m;
    const first = stations[0];
    const last = stations[stations.length - 1];
    const cFirst: Vec3 = [0, first.y, first.zCenter];
    const cLast: Vec3 = [0, last.y, last.zCenter];
    const nFirst: Vec3 = first.y < last.y ? [0, -1, 0] : [0, 1, 0];
    const nLast: Vec3 = first.y < last.y ? [0, 1, 0] : [0, -1, 0];
    const rFirst = rings[0];
    const rLast = rings[rings.length - 1];
    for (let i = 0; i < ringSegs; i++) {
      const j = (i + 1) % ringSegs;
      this.triN(cFirst, rFirst[j].p, rFirst[i].p, nFirst, nFirst, nFirst, cMat);
      this.triN(cLast, rLast[i].p, rLast[j].p, nLast, nLast, nLast, cMat);
    }
  }

  /** Soft rounded oval ground contact shadow pad */
  shadowPad(rx: number, ry: number): void {
    if (this.skipShadow) return;
    const segs = 16;
    const z = 0.025;
    const c: Vec3 = [0, 0, z];
    const n: Vec3 = [0, 0, 1];
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const p0: Vec3 = [Math.cos(a0) * rx, Math.sin(a0) * ry, z];
      const p1: Vec3 = [Math.cos(a1) * rx, Math.sin(a1) * ry, z];
      this.triN(c, p0, p1, n, n, n, 'shadow');
    }
  }

  finish(): MeshBuffers {
    return {
      positions: new Float32Array(this.pos),
      normals: new Float32Array(this.norm),
      colors: new Float32Array(this.col),
      emissive: new Float32Array(this.emit),
      vertexCount: this.pos.length / 3,
    };
  }
}

interface CarSpec {
  width: number;
  length: number;
  groundClear: number;
  beltZ: number;
  roofZ: number;
  hoodLen: number;
  rearDeckLen: number;
  cabinFrontY: number;
  cabinRearY: number;
  windshieldTopY: number;
  rearGlassTopY: number;
  wheelRadius: number;
  wheelBase: number;
  wheelWidth: number;
  roundness: number;
  roofRails?: boolean;
  spoiler?: boolean;
  rearSpare?: boolean;
  suvCladding?: boolean;
}

function buildRealisticCar(mb: MeshBuilder, s: CarSpec): void {
  const hw = s.width * 0.5;
  const hl = s.length * 0.5;
  const wheelY = s.wheelBase * 0.5;
  const bodyMidZ = (s.groundClear + s.beltZ) * 0.5;
  const bodyHH = (s.beltZ - s.groundClear) * 0.5;

  // Ground contact shadow
  mb.shadowPad(hw * 1.18, hl * 1.07);

  // Dark underbody floorpan & lower rocker cladding
  mb.loftY(
    [
      { y: -hl * 0.96, zCenter: s.groundClear + 0.14, halfW: hw * 0.88, halfH: 0.13, roundness: 0.45 },
      { y: -hl * 0.55, zCenter: s.groundClear + 0.12, halfW: hw * 0.96, halfH: 0.13, roundness: 0.35 },
      { y: hl * 0.55, zCenter: s.groundClear + 0.12, halfW: hw * 0.96, halfH: 0.13, roundness: 0.35 },
      { y: hl * 0.96, zCenter: s.groundClear + 0.15, halfW: hw * 0.86, halfH: 0.13, roundness: 0.45 },
    ],
    14,
    'trim'
  );

  // Main sculpted lower body shell (curved nose -> wide fenders -> tapered rear bumper)
  mb.loftY(
    [
      { y: -hl, zCenter: bodyMidZ + 0.04, halfW: hw * 0.72, halfH: bodyHH * 0.68, roundness: s.roundness * 1.15, topTaper: 0.9 },
      { y: -hl * 0.91, zCenter: bodyMidZ + 0.03, halfW: hw * 0.93, halfH: bodyHH * 0.95, roundness: s.roundness, topTaper: 0.92 },
      { y: -hl * 0.58, zCenter: bodyMidZ + 0.03, halfW: hw * 1.01, halfH: bodyHH * 1.02, roundness: s.roundness, topTaper: 0.91 },
      { y: 0, zCenter: bodyMidZ, halfW: hw * 0.98, halfH: bodyHH * 1.0, roundness: s.roundness, topTaper: 0.9 },
      { y: hl * 0.52, zCenter: bodyMidZ - 0.01, halfW: hw * 1.0, halfH: bodyHH * 0.99, roundness: s.roundness, topTaper: 0.91 },
      { y: hl * 0.86, zCenter: bodyMidZ - 0.04, halfW: hw * 0.9, halfH: bodyHH * 0.88, roundness: s.roundness * 1.05, topTaper: 0.89 },
      { y: hl, zCenter: bodyMidZ - 0.08, halfW: hw * 0.68, halfH: bodyHH * 0.62, roundness: s.roundness * 1.2, topTaper: 0.86 },
    ],
    18,
    'body',
    'bodyDark'
  );

  // Sculpted hood power dome crease
  mb.loftY(
    [
      { y: s.cabinFrontY - 0.06, zCenter: s.beltZ - 0.02, halfW: hw * 0.74, halfH: 0.1, roundness: 0.68, topTaper: 0.88 },
      { y: hl * 0.58, zCenter: s.beltZ - 0.055, halfW: hw * 0.68, halfH: 0.085, roundness: 0.72, topTaper: 0.86 },
      { y: hl * 0.9, zCenter: s.beltZ - 0.14, halfW: hw * 0.58, halfH: 0.055, roundness: 0.78, topTaper: 0.84 },
    ],
    12,
    'bodyHighlight'
  );

  // Dark recessed wheel well arches + optional SUV fender cladding
  for (const sx of [-1, 1] as const) {
    for (const sy of [-1, 1] as const) {
      mb.cylinder(
        sx * (hw - 0.12),
        sy * wheelY,
        s.wheelRadius + 0.02,
        s.wheelRadius * 1.13,
        0.24,
        'x',
        12,
        'trim'
      );
      if (s.suvCladding) {
        mb.cylinder(
          sx * (hw - 0.01),
          sy * wheelY,
          s.wheelRadius + 0.05,
          s.wheelRadius * 1.17,
          0.08,
          'x',
          12,
          'trim'
        );
      }
    }
  }

  // Sloped panoramic greenhouse (angled front windshield, flush side windows, sloped rear window)
  const ghMidZ = (s.beltZ + s.roofZ) * 0.5 - 0.02;
  const ghHH = (s.roofZ - s.beltZ) * 0.5 + 0.02;
  mb.loftY(
    [
      { y: s.cabinRearY, zCenter: s.beltZ + 0.02, halfW: hw * 0.82, halfH: 0.06, roundness: 0.45, topTaper: 0.96 },
      { y: s.rearGlassTopY, zCenter: ghMidZ, halfW: hw * 0.76, halfH: ghHH * 0.98, roundness: 0.48, topTaper: 0.9 },
      { y: (s.rearGlassTopY + s.windshieldTopY) * 0.5, zCenter: ghMidZ + 0.02, halfW: hw * 0.78, halfH: ghHH * 1.0, roundness: 0.46, topTaper: 0.89 },
      { y: s.windshieldTopY, zCenter: ghMidZ, halfW: hw * 0.76, halfH: ghHH * 0.98, roundness: 0.48, topTaper: 0.89 },
      { y: s.cabinFrontY, zCenter: s.beltZ + 0.02, halfW: hw * 0.84, halfH: 0.06, roundness: 0.45, topTaper: 0.94 },
    ],
    14,
    'glass',
    'glassSky'
  );

  // Subtle sky reflection sheen panel along upper front windshield
  mb.box(
    0,
    (s.cabinFrontY + s.windshieldTopY) * 0.5 + 0.015,
    (s.beltZ + s.roofZ) * 0.5 + 0.01,
    s.width * 0.58,
    Math.hypot(s.cabinFrontY - s.windshieldTopY, s.roofZ - s.beltZ) * 0.74,
    0.03,
    'glassSky',
    {
      pitchX: -Math.atan2(s.roofZ - s.beltZ, Math.max(0.2, s.cabinFrontY - s.windshieldTopY)),
    }
  );

  // Painted roof cap with curved crown
  const roofCenterY = (s.rearGlassTopY + s.windshieldTopY) * 0.5;
  const roofLen = Math.max(0.8, s.windshieldTopY - s.rearGlassTopY);
  mb.loftY(
    [
      { y: s.rearGlassTopY - 0.06, zCenter: s.roofZ - 0.01, halfW: hw * 0.65, halfH: 0.045, roundness: 0.58, topTaper: 0.94 },
      { y: roofCenterY, zCenter: s.roofZ + 0.018, halfW: hw * 0.68, halfH: 0.055, roundness: 0.6, topTaper: 0.94 },
      { y: s.windshieldTopY + 0.04, zCenter: s.roofZ - 0.005, halfW: hw * 0.66, halfH: 0.045, roundness: 0.58, topTaper: 0.94 },
    ],
    12,
    'body'
  );

  // A, B, and C pillars for crisp automotive realism
  for (const sx of [-1, 1] as const) {
    // A-pillar
    mb.tube(
      [sx * hw * 0.81, s.cabinFrontY - 0.02, s.beltZ + 0.02],
      [sx * hw * 0.67, s.windshieldTopY, s.roofZ - 0.02],
      0.042,
      0.038,
      6,
      'body'
    );
    // B-pillar
    mb.tube(
      [sx * hw * 0.8, roofCenterY + 0.08, s.beltZ + 0.02],
      [sx * hw * 0.68, roofCenterY + 0.05, s.roofZ - 0.02],
      0.038,
      0.035,
      6,
      'trim'
    );
    // C-pillar
    mb.tube(
      [sx * hw * 0.79, s.cabinRearY + 0.04, s.beltZ + 0.02],
      [sx * hw * 0.66, s.rearGlassTopY, s.roofZ - 0.02],
      0.055,
      0.045,
      6,
      'body'
    );
  }

  // Shark-fin roof antenna
  mb.box(0, s.rearGlassTopY + 0.24, s.roofZ + 0.085, 0.05, 0.19, 0.1, 'bodyDark', {
    taperTopX: 0.35,
    taperTopY: 0.45,
    shiftTopY: -0.04,
  });

  // Sculpted side mirrors on angled stalks
  for (const sx of [-1, 1] as const) {
    mb.tube(
      [sx * hw * 0.84, s.cabinFrontY - 0.16, s.beltZ + 0.02],
      [sx * (hw + 0.1), s.cabinFrontY - 0.2, s.beltZ + 0.09],
      0.026,
      0.024,
      6,
      'trim'
    );
    mb.box(sx * (hw + 0.13), s.cabinFrontY - 0.21, s.beltZ + 0.11, 0.19, 0.12, 0.1, 'body', {
      taperTopX: 0.85,
      taperTopY: 0.78,
    });
    // Mirror turn indicator strip
    mb.box(sx * (hw + 0.14), s.cabinFrontY - 0.145, s.beltZ + 0.1, 0.13, 0.015, 0.018, 'amber');
  }

  // Subtle door handles
  for (const sx of [-1, 1] as const) {
    mb.box(sx * (hw * 0.96), 0.12, s.beltZ - 0.14, 0.04, 0.19, 0.036, 'bodyHighlight');
    mb.box(sx * (hw * 0.96), -0.78, s.beltZ - 0.12, 0.04, 0.19, 0.036, 'bodyHighlight');
  }

  // Optional brushed aluminum roof rails
  if (s.roofRails) {
    for (const sx of [-1, 1] as const) {
      mb.tube(
        [sx * hw * 0.56, s.rearGlassTopY + 0.08, s.roofZ + 0.08],
        [sx * hw * 0.56, s.windshieldTopY - 0.06, s.roofZ + 0.08],
        0.026,
        0.026,
        8,
        'metal'
      );
      for (const py of [s.rearGlassTopY + 0.18, s.windshieldTopY - 0.16]) {
        mb.box(sx * hw * 0.56, py, s.roofZ + 0.04, 0.04, 0.09, 0.06, 'trim');
      }
    }
  }

  // Optional rear lip spoiler (Sport Sedan)
  if (s.spoiler) {
    mb.box(0, -hl + 0.18, s.beltZ + 0.06, s.width * 0.76, 0.16, 0.045, 'trim', {
      taperTopX: 0.92,
      pitchX: 0.18,
    });
  }

  // Optional rear 4x4 spare wheel cover
  if (s.rearSpare) {
    mb.cylinder(0, -hl - 0.08, s.groundClear + 0.78, 0.36, 0.24, 'y', 14, 'bodyDark', 'trim');
  }

  // Front grille frame, dark slat mesh, lower air intake & LED projector headlights
  const frontZ = s.groundClear + (s.beltZ - s.groundClear) * 0.56;
  mb.box(0, hl - 0.03, frontZ - 0.06, s.width * 0.44, 0.08, 0.24, 'chrome');
  mb.box(0, hl - 0.015, frontZ - 0.06, s.width * 0.4, 0.08, 0.2, 'trim');
  // Lower bumper air intake
  mb.box(0, hl - 0.04, s.groundClear + 0.17, s.width * 0.56, 0.09, 0.12, 'trim');
  // Subtle front emblem badge (generic metallic bar, no trademarks)
  mb.box(0, hl + 0.02, frontZ - 0.02, 0.12, 0.02, 0.04, 'chrome');

  for (const sx of [-1, 1] as const) {
    // Headlight outer dark housing
    mb.box(sx * hw * 0.66, hl - 0.09, frontZ + 0.04, s.width * 0.23, 0.14, 0.13, 'headlightHousing', {
      taperTopX: 0.9,
      yawZ: -sx * 0.14,
    });
    // Headlight bright LED projector lens
    mb.box(sx * hw * 0.65, hl - 0.04, frontZ + 0.04, s.width * 0.2, 0.065, 0.085, 'headlight', {
      yawZ: -sx * 0.14,
    });
    // Lower bumper fog/DRL accent
    mb.box(sx * hw * 0.72, hl - 0.1, s.groundClear + 0.22, 0.14, 0.05, 0.05, 'headlight', {
      yawZ: -sx * 0.18,
    });

    // Rear taillight housing
    mb.box(sx * hw * 0.66, -hl + 0.06, frontZ + 0.12, s.width * 0.27, 0.12, 0.14, 'taillightHousing', {
      yawZ: sx * 0.1,
    });
    // Rear LED brake/tail lamp
    mb.box(sx * hw * 0.65, -hl + 0.015, frontZ + 0.12, s.width * 0.24, 0.055, 0.09, 'taillight', {
      yawZ: sx * 0.1,
    });
    // Dual chrome exhaust tips inside rear diffuser
    mb.cylinder(sx * hw * 0.44, -hl + 0.02, s.groundClear + 0.15, 0.052, 0.14, 'y', 10, 'chrome', 'trim');
  }
  // Full-width wraparound rear LED lightbar accent
  mb.box(0, -hl + 0.02, frontZ + 0.12, s.width * 0.56, 0.045, 0.052, 'taillight');

  // Rear diffuser valance & plate recess
  mb.box(0, -hl + 0.02, s.groundClear + 0.15, s.width * 0.78, 0.12, 0.16, 'trim');
  mb.box(0, -hl + 0.005, s.groundClear + 0.42, 0.52, 0.03, 0.12, 'chrome');

  // 4 realistic cylindrical pneumatic tires + multi-spoke alloy rims + brake discs
  for (const sx of [-1, 1] as const) {
    for (const sy of [-1, 1] as const) {
      mb.wheel(
        sx * (hw - s.wheelWidth * 0.44),
        sy * wheelY,
        s.wheelRadius,
        s.wheelRadius,
        s.wheelWidth,
        7,
        sx
      );
    }
  }
  void roofLen;
}

/**
 * Ultra-detailed realistic 3D sport-touring motorcycle (no boxy cartoon rider).
 * Includes real wide pneumatic tires, hollow alloy rims, brake discs, telescopic forks,
 * handlebars with mirrors, aerodynamic fairing & windscreen, sculpted fuel tank,
 * exposed engine block, trellis frame, swingarm, stepped leather saddle, swept exhaust,
 * bright projector LED headlight & red tail lamp.
 */
function buildRealisticMotorcycle(mb: MeshBuilder): void {
  const fY = 0.74;
  const rY = -0.74;
  const fR = 0.31;
  const rR = 0.32;

  // Ground contact shadow
  mb.shadowPad(0.46, 1.18);

  // Real front & rear wide pneumatic tires + spoke alloy rims + brake discs
  mb.wheel(0, fY, fR, fR, 0.13, 6, 1);
  mb.wheel(0, fY, fR, fR, 0.13, 6, -1);
  mb.wheel(0, rY, rR, rR, 0.19, 6, 1);
  mb.wheel(0, rY, rR, rR, 0.19, 6, -1);

  // Front mudguard fender arching over front wheel
  mb.loftY(
    [
      { y: fY - 0.18, zCenter: fR + 0.32, halfW: 0.08, halfH: 0.025, roundness: 0.8 },
      { y: fY, zCenter: fR + 0.355, halfW: 0.09, halfH: 0.03, roundness: 0.8 },
      { y: fY + 0.22, zCenter: fR + 0.29, halfW: 0.075, halfH: 0.024, roundness: 0.8 },
    ],
    10,
    'bodyDark'
  );

  // Dual angled telescopic front forks + lower fork clamps
  for (const sx of [-1, 1] as const) {
    mb.tube([sx * 0.105, fY, fR], [sx * 0.11, 0.42, 0.92], 0.026, 0.032, 8, 'chrome');
  }
  mb.box(0, 0.44, 0.9, 0.28, 0.09, 0.045, 'trim');
  mb.box(0, 0.5, 0.72, 0.27, 0.07, 0.04, 'trim');

  // Rear aluminum swingarm connecting chassis pivot to rear axle
  for (const sx of [-1, 1] as const) {
    mb.tube([sx * 0.125, rY, rR], [sx * 0.135, -0.14, 0.4], 0.03, 0.036, 8, 'metal');
  }

  // Exposed dark metallic engine block, crankcase, radiator & silver cylinder heads
  mb.box(0, 0.02, 0.42, 0.3, 0.56, 0.34, 'trim', { taperTopX: 0.88 });
  mb.cylinder(0, 0.06, 0.36, 0.11, 0.36, 'x', 10, 'metal', 'trim');
  mb.box(0, 0.33, 0.52, 0.29, 0.07, 0.24, 'trim', { pitchX: -0.25 }); // Radiator

  // Trellis frame side spars
  for (const sx of [-1, 1] as const) {
    mb.tube([sx * 0.14, 0.4, 0.86], [sx * 0.17, -0.05, 0.62], 0.022, 0.022, 6, 'metal');
    mb.tube([sx * 0.17, -0.05, 0.62], [sx * 0.14, -0.14, 0.42], 0.022, 0.022, 6, 'metal');
  }

  // Sculpted painted multi-station fuel tank
  mb.loftY(
    [
      { y: -0.12, zCenter: 0.78, halfW: 0.13, halfH: 0.11, roundness: 0.85 },
      { y: 0.08, zCenter: 0.86, halfW: 0.22, halfH: 0.16, roundness: 0.9, topTaper: 0.82 },
      { y: 0.28, zCenter: 0.87, halfW: 0.2, halfH: 0.145, roundness: 0.88, topTaper: 0.8 },
      { y: 0.44, zCenter: 0.81, halfW: 0.14, halfH: 0.1, roundness: 0.85 },
    ],
    14,
    'body',
    'bodyDark'
  );
  // Fuel cap accent
  mb.cylinder(0, 0.18, 1.02, 0.048, 0.02, 'z', 10, 'chrome', 'trim');

  // Side aerodynamic lower fairings
  for (const sx of [-1, 1] as const) {
    mb.box(sx * 0.19, 0.34, 0.62, 0.06, 0.44, 0.34, 'body', {
      yawZ: -sx * 0.08,
      pitchX: -0.18,
      taperTopY: 0.85,
    });
    mb.box(sx * 0.18, 0.1, 0.56, 0.05, 0.36, 0.16, 'bodyDark', {
      yawZ: sx * 0.08,
    });
  }

  // Aerodynamic front nose cowl fairing
  mb.loftY(
    [
      { y: 0.4, zCenter: 0.84, halfW: 0.2, halfH: 0.13, roundness: 0.78 },
      { y: 0.62, zCenter: 0.87, halfW: 0.19, halfH: 0.125, roundness: 0.82, topTaper: 0.82 },
      { y: 0.8, zCenter: 0.82, halfW: 0.12, halfH: 0.085, roundness: 0.9 },
    ],
    12,
    'body'
  );

  // Tinted slanted windscreen visor
  mb.box(0, 0.58, 1.06, 0.28, 0.34, 0.025, 'glassSky', {
    pitchX: -0.78,
    taperTopX: 0.78,
  });

  // Instrument dash cluster
  mb.box(0, 0.48, 0.98, 0.15, 0.08, 0.045, 'trim', { pitchX: -0.5 });

  // Handlebars, grips & dual mirrors on stalks
  for (const sx of [-1, 1] as const) {
    mb.tube([sx * 0.08, 0.43, 0.93], [sx * 0.37, 0.35, 0.97], 0.017, 0.016, 6, 'metal');
    mb.tube([sx * 0.32, 0.36, 0.96], [sx * 0.41, 0.335, 0.97], 0.021, 0.021, 6, 'trim');
    // Mirror stalk + aerodynamic housing
    mb.tube([sx * 0.24, 0.42, 0.96], [sx * 0.34, 0.48, 1.13], 0.009, 0.009, 5, 'trim');
    mb.box(sx * 0.38, 0.48, 1.14, 0.12, 0.055, 0.068, 'trim', { yawZ: -sx * 0.2 });
  }

  // Stepped rider + passenger saddle
  mb.loftY(
    [
      { y: -0.6, zCenter: 0.85, halfW: 0.12, halfH: 0.05, roundness: 0.75 },
      { y: -0.36, zCenter: 0.78, halfW: 0.145, halfH: 0.055, roundness: 0.75 },
      { y: -0.1, zCenter: 0.74, halfW: 0.15, halfH: 0.055, roundness: 0.8 },
    ],
    10,
    'seat'
  );

  // Sculpted sport tail cowl & undertray
  mb.loftY(
    [
      { y: -0.82, zCenter: 0.84, halfW: 0.075, halfH: 0.05, roundness: 0.85 },
      { y: -0.58, zCenter: 0.82, halfW: 0.14, halfH: 0.075, roundness: 0.8 },
      { y: -0.32, zCenter: 0.75, halfW: 0.15, halfH: 0.075, roundness: 0.78 },
    ],
    10,
    'body'
  );

  // Rear license fender stalk
  mb.box(0, -0.89, 0.66, 0.11, 0.12, 0.22, 'trim', { pitchX: 0.55 });
  mb.box(0, -0.94, 0.58, 0.15, 0.02, 0.1, 'chrome', { pitchX: 0.55 });

  // Swept chrome/titanium exhaust header + muffler canister on right flank
  mb.tube([0.1, 0.2, 0.28], [0.16, -0.25, 0.26], 0.024, 0.028, 6, 'metal');
  mb.tube([0.16, -0.25, 0.26], [0.19, -0.66, 0.44], 0.044, 0.052, 10, 'chrome');
  mb.cylinder(0.195, -0.69, 0.455, 0.036, 0.06, 'y', 8, 'trim', 'trim');

  // Projector LED front headlight + outer ring (glows bright xenon at night, clear glass in day)
  mb.box(0, 0.78, 0.82, 0.19, 0.08, 0.11, 'headlightHousing');
  mb.box(0, 0.815, 0.82, 0.16, 0.045, 0.075, 'headlight');
  // Dual front amber turn signals
  for (const sx of [-1, 1] as const) {
    mb.box(sx * 0.21, 0.62, 0.77, 0.055, 0.045, 0.032, 'amber');
  }

  // Integrated rear LED tail/brake lamp (glows bright ruby red at night, dark ruby in day)
  mb.box(0, -0.82, 0.835, 0.14, 0.05, 0.055, 'taillightHousing');
  mb.box(0, -0.84, 0.835, 0.125, 0.032, 0.04, 'taillight');
}

function buildRealisticTruck(mb: MeshBuilder): void {
  mb.shadowPad(1.48, 4.45);
  // Chassis rails
  mb.box(0, 0.2, 0.62, 2.15, 7.6, 0.36, 'trim');
  // Sculpted cab
  mb.loftY(
    [
      { y: 1.78, zCenter: 1.75, halfW: 1.22, halfH: 1.15, roundness: 0.38, topTaper: 0.92 },
      { y: 3.1, zCenter: 1.78, halfW: 1.23, halfH: 1.18, roundness: 0.38, topTaper: 0.91 },
      { y: 3.92, zCenter: 1.62, halfW: 1.16, halfH: 1.0, roundness: 0.45, topTaper: 0.88 },
    ],
    14,
    'body',
    'bodyDark'
  );
  // Cab roof fairing
  mb.box(0, 2.45, 3.06, 2.16, 1.35, 0.38, 'bodyHighlight', { taperTopX: 0.9, shiftTopY: -0.25 });
  // Windshield & grille
  mb.box(0, 3.9, 2.02, 2.08, 0.12, 0.72, 'glassSky', { pitchX: -0.1 });
  mb.box(0, 3.98, 1.15, 1.56, 0.1, 0.56, 'trim');
  for (let i = -1; i <= 1; i++) {
    mb.box(0, 4.02, 1.15 + i * 0.16, 1.48, 0.03, 0.04, 'chrome');
  }
  // Cargo box trailer
  mb.box(0, -1.15, 2.15, 2.52, 5.55, 2.95, 'metal', { taperTopX: 0.99 });
  // Side mirrors
  for (const sx of [-1, 1] as const) {
    mb.box(sx * 1.38, 3.55, 2.05, 0.14, 0.18, 0.48, 'trim');
    mb.box(sx * 0.94, 3.99, 0.86, 0.34, 0.08, 0.16, 'headlight');
    mb.box(sx * 0.98, -3.93, 0.8, 0.36, 0.07, 0.15, 'taillight');
    for (const wy of [2.95, -0.2, -2.5, -3.45]) {
      mb.wheel(sx * 1.12, wy, 0.46, 0.46, 0.32, 6, sx);
    }
  }
}

function buildRealisticBicycle(mb: MeshBuilder): void {
  mb.shadowPad(0.32, 0.95);
  mb.wheel(0, 0.56, 0.34, 0.34, 0.045, 8, 1);
  mb.wheel(0, 0.56, 0.34, 0.34, 0.045, 8, -1);
  mb.wheel(0, -0.56, 0.34, 0.34, 0.045, 8, 1);
  mb.wheel(0, -0.56, 0.34, 0.34, 0.045, 8, -1);
  // Frame diamond tubes
  mb.tube([0, -0.56, 0.34], [0, -0.05, 0.32], 0.018, 0.02, 6, 'body');
  mb.tube([0, -0.56, 0.34], [0, -0.14, 0.72], 0.016, 0.018, 6, 'body');
  mb.tube([0, -0.05, 0.32], [0, -0.18, 0.86], 0.02, 0.02, 6, 'body');
  mb.tube([0, -0.05, 0.32], [0, 0.38, 0.74], 0.02, 0.02, 6, 'body');
  mb.tube([0, -0.14, 0.72], [0, 0.36, 0.84], 0.018, 0.018, 6, 'body');
  // Fork & handlebar
  mb.tube([0, 0.56, 0.34], [0, 0.36, 0.94], 0.019, 0.02, 6, 'metal');
  mb.tube([-0.29, 0.35, 0.96], [0.29, 0.35, 0.96], 0.014, 0.014, 6, 'metal');
  // Saddle
  mb.box(0, -0.2, 0.9, 0.14, 0.25, 0.045, 'seat', { taperTopX: 0.75 });
  // Small front LED lamp & rear red reflector
  mb.box(0, 0.42, 0.92, 0.06, 0.05, 0.05, 'headlight');
  mb.box(0, -0.32, 0.84, 0.05, 0.04, 0.04, 'taillight');
}

function buildRealisticPedestrian(mb: MeshBuilder): void {
  mb.shadowPad(0.42, 0.42);
  // Legs
  mb.tube([-0.11, 0.05, 0.02], [-0.1, 0, 0.86], 0.075, 0.095, 8, 'trim');
  mb.tube([0.11, -0.05, 0.02], [0.1, 0, 0.86], 0.075, 0.095, 8, 'trim');
  // Torso
  mb.loftY(
    [
      { y: 0, zCenter: 1.18, halfW: 0.22, halfH: 0.34, roundness: 0.75 },
      { y: 0.08, zCenter: 1.18, halfW: 0.18, halfH: 0.29, roundness: 0.8 },
      { y: -0.08, zCenter: 1.18, halfW: 0.18, halfH: 0.29, roundness: 0.8 },
    ],
    10,
    'body'
  );
  // Head
  mb.cylinder(0, 0, 1.68, 0.14, 0.26, 'z', 10, 'skin', 'skin');
}

function buildSleek3DArrow(mb: MeshBuilder): void {
  mb.shadowPad(1.25, 1.75);
  // Sculpted beveled navigation chevron
  const tip: Vec3 = [0, 1.9, 0.42];
  const tailC: Vec3 = [0, -0.58, 0.44];
  const wingL: Vec3 = [-1.25, -1.28, 0.28];
  const wingR: Vec3 = [1.25, -1.28, 0.28];
  const ridge: Vec3 = [0, 0.15, 0.92];
  const baseL: Vec3 = [-1.22, -1.26, 0.14];
  const baseR: Vec3 = [1.22, -1.26, 0.14];
  const baseTip: Vec3 = [0, 1.88, 0.16];
  const baseTail: Vec3 = [0, -0.56, 0.14];

  mb.tri(ridge, tip, wingL, 'bodyHighlight');
  mb.tri(ridge, wingR, tip, 'body');
  mb.tri(ridge, wingL, tailC, 'bodyDark');
  mb.tri(ridge, tailC, wingR, 'bodyDark');
  mb.quad(wingL, tip, baseTip, baseL, 'chrome');
  mb.quad(tip, wingR, baseR, baseTip, 'chrome');
  mb.quad(wingL, baseL, baseTail, tailC, 'trim');
  mb.quad(tailC, baseTail, baseR, wingR, 'trim');
  // Subtle LED nose highlight
  mb.box(0, 1.55, 0.34, 0.18, 0.36, 0.08, 'headlight');
}

const CAR_SPECS: Partial<Record<VehicleIconId, CarSpec>> = {
  'car-crossover': {
    width: 1.92,
    length: 4.55,
    groundClear: 0.22,
    beltZ: 0.98,
    roofZ: 1.64,
    hoodLen: 1.25,
    rearDeckLen: 0.55,
    cabinFrontY: 0.96,
    windshieldTopY: 0.32,
    rearGlassTopY: -1.42,
    cabinRearY: -1.96,
    wheelRadius: 0.36,
    wheelBase: 2.74,
    wheelWidth: 0.26,
    roundness: 0.54,
    roofRails: true,
    suvCladding: true,
  },
  'car-suv': {
    width: 2.04,
    length: 4.88,
    groundClear: 0.26,
    beltZ: 1.08,
    roofZ: 1.84,
    hoodLen: 1.32,
    rearDeckLen: 0.4,
    cabinFrontY: 1.05,
    windshieldTopY: 0.45,
    rearGlassTopY: -1.78,
    cabinRearY: -2.14,
    wheelRadius: 0.4,
    wheelBase: 2.94,
    wheelWidth: 0.29,
    roundness: 0.42,
    roofRails: true,
    rearSpare: true,
    suvCladding: true,
  },
  'car-mpv': {
    width: 1.96,
    length: 4.8,
    groundClear: 0.18,
    beltZ: 0.92,
    roofZ: 1.68,
    hoodLen: 0.95,
    rearDeckLen: 0.38,
    cabinFrontY: 1.38,
    windshieldTopY: 0.6,
    rearGlassTopY: -1.82,
    cabinRearY: -2.18,
    wheelRadius: 0.34,
    wheelBase: 2.86,
    wheelWidth: 0.25,
    roundness: 0.52,
    roofRails: true,
  },
  'car-sport-sedan': {
    width: 1.9,
    length: 4.72,
    groundClear: 0.14,
    beltZ: 0.84,
    roofZ: 1.38,
    hoodLen: 1.45,
    rearDeckLen: 0.72,
    cabinFrontY: 0.84,
    windshieldTopY: 0.12,
    rearGlassTopY: -1.04,
    cabinRearY: -1.68,
    wheelRadius: 0.33,
    wheelBase: 2.84,
    wheelWidth: 0.26,
    roundness: 0.62,
    spoiler: true,
  },
  'car-touring': {
    width: 1.9,
    length: 4.78,
    groundClear: 0.15,
    beltZ: 0.86,
    roofZ: 1.44,
    hoodLen: 1.42,
    rearDeckLen: 0.42,
    cabinFrontY: 0.86,
    windshieldTopY: 0.16,
    rearGlassTopY: -1.68,
    cabinRearY: -2.12,
    wheelRadius: 0.33,
    wheelBase: 2.84,
    wheelWidth: 0.25,
    roundness: 0.58,
    roofRails: true,
  },
  'car-sedan': {
    width: 1.88,
    length: 4.66,
    groundClear: 0.15,
    beltZ: 0.86,
    roofZ: 1.42,
    hoodLen: 1.36,
    rearDeckLen: 0.68,
    cabinFrontY: 0.86,
    windshieldTopY: 0.16,
    rearGlassTopY: -1.02,
    cabinRearY: -1.66,
    wheelRadius: 0.33,
    wheelBase: 2.78,
    wheelWidth: 0.25,
    roundness: 0.6,
  },
  'car-hatch': {
    width: 1.82,
    length: 4.18,
    groundClear: 0.15,
    beltZ: 0.86,
    roofZ: 1.44,
    hoodLen: 1.05,
    rearDeckLen: 0.32,
    cabinFrontY: 0.9,
    windshieldTopY: 0.24,
    rearGlassTopY: -1.42,
    cabinRearY: -1.86,
    wheelRadius: 0.31,
    wheelBase: 2.58,
    wheelWidth: 0.23,
    roundness: 0.58,
  },
  'car-compact': {
    width: 1.72,
    length: 3.7,
    groundClear: 0.15,
    beltZ: 0.85,
    roofZ: 1.46,
    hoodLen: 0.82,
    rearDeckLen: 0.28,
    cabinFrontY: 0.88,
    windshieldTopY: 0.28,
    rearGlassTopY: -1.26,
    cabinRearY: -1.64,
    wheelRadius: 0.29,
    wheelBase: 2.38,
    wheelWidth: 0.22,
    roundness: 0.62,
  },
  van: {
    width: 2.1,
    length: 5.26,
    groundClear: 0.2,
    beltZ: 1.15,
    roofZ: 2.18,
    hoodLen: 0.85,
    rearDeckLen: 0.24,
    cabinFrontY: 1.78,
    windshieldTopY: 1.05,
    rearGlassTopY: -2.35,
    cabinRearY: -2.52,
    wheelRadius: 0.38,
    wheelBase: 3.28,
    wheelWidth: 0.27,
    roundness: 0.38,
  },
  'car-generic': {
    width: 1.88,
    length: 4.54,
    groundClear: 0.16,
    beltZ: 0.88,
    roofZ: 1.48,
    hoodLen: 1.26,
    rearDeckLen: 0.55,
    cabinFrontY: 0.88,
    windshieldTopY: 0.22,
    rearGlassTopY: -1.16,
    cabinRearY: -1.76,
    wheelRadius: 0.33,
    wheelBase: 2.72,
    wheelWidth: 0.24,
    roundness: 0.58,
  },
};

/**
 * Primary high-detail procedural 3D vehicle builder used by both MapLibre World3DLayer
 * and the Settings 3D turntable preview. Generates smooth-shaded cylindrical wheels,
 * curved lofted body shells, sloped glass, LED headlights & taillights, and zero trademarks.
 */
export function buildVehicleMesh(
  iconId: VehicleIconId,
  paintHex: string,
  isNight: boolean,
  skipShadow = false
): MeshBuffers {
  const mb = new MeshBuilder(paintHex, isNight, skipShadow);

  switch (iconId) {
    case 'motorcycle':
      buildRealisticMotorcycle(mb);
      break;
    case 'truck-lkw':
      buildRealisticTruck(mb);
      break;
    case 'bicycle':
      buildRealisticBicycle(mb);
      break;
    case 'pedestrian':
      buildRealisticPedestrian(mb);
      break;
    case 'arrow-3d':
    case 'arrow-classic':
      buildSleek3DArrow(mb);
      break;
    default:
      buildRealisticCar(mb, CAR_SPECS[iconId] ?? CAR_SPECS['car-generic']!);
      break;
  }

  return mb.finish();
}

/** Lightweight box-part builder retained for environmental props (streetlamps, etc.) */
export function buildMeshBuffers(
  parts: VehicleBoxPart[],
  paintHex: string,
  isNight: boolean,
  skipShadow = false
): MeshBuffers {
  const mb = new MeshBuilder(paintHex, isNight, skipShadow);
  for (const p of parts) {
    mb.box(p.cx, p.cy, p.cz, p.sx, p.sy, p.sz, p.material, {
      pitchX: p.pitchX,
      taperTopX: p.taperTopX,
      taperTopY: p.taperTopY,
    });
  }
  return mb.finish();
}

/** Builds a soft tree mesh (trunk + multi-tier foliage canopy) in local meters */
export function buildTreeMesh(isPine: boolean): MeshBuffers {
  const posList: number[] = [];
  const normList: number[] = [];
  const colList: number[] = [];

  const pushBox = (
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    taper: number,
    col: RGB
  ) => {
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const hz = sz * 0.5;
    const tx = hx * taper;
    const ty = hy * taper;
    const b0 = [cx - hx, cy - hy, cz - hz];
    const b1 = [cx + hx, cy - hy, cz - hz];
    const b2 = [cx + hx, cy + hy, cz - hz];
    const b3 = [cx - hx, cy + hy, cz - hz];
    const t0 = [cx - tx, cy - ty, cz + hz];
    const t1 = [cx + tx, cy - ty, cz + hz];
    const t2 = [cx + tx, cy + ty, cz + hz];
    const t3 = [cx - tx, cy + ty, cz + hz];
    const q = (v0: number[], v1: number[], v2: number[], v3: number[], n: number[]) => {
      posList.push(...v0, ...v1, ...v2, ...v0, ...v2, ...v3);
      normList.push(...n, ...n, ...n, ...n, ...n, ...n);
      for (let i = 0; i < 6; i++) colList.push(...col);
    };
    q(t0, t1, t2, t3, [0, 0, 1]);
    q(b0, b3, b2, b1, [0, 0, -1]);
    q(b3, t3, t2, b2, [0, 1, 0]);
    q(b0, b1, t1, t0, [0, -1, 0]);
    q(b1, b2, t2, t1, [1, 0, 0]);
    q(b0, t0, t3, b3, [-1, 0, 0]);
  };

  pushBox(0, 0, 2.1, 0.52, 0.52, 4.2, 0.72, [0.3, 0.21, 0.14]);
  if (isPine) {
    pushBox(0, 0, 4.8, 3.8, 3.8, 2.8, 0.35, [0.11, 0.33, 0.18]);
    pushBox(0, 0, 6.8, 2.9, 2.9, 2.6, 0.3, [0.14, 0.4, 0.22]);
    pushBox(0, 0, 8.6, 1.9, 1.9, 2.2, 0.12, [0.18, 0.46, 0.25]);
  } else {
    pushBox(0, 0, 5.1, 4.2, 4.2, 2.6, 0.85, [0.18, 0.45, 0.2]);
    pushBox(0.3, -0.2, 6.6, 3.2, 3.2, 2.2, 0.65, [0.24, 0.54, 0.24]);
  }

  return {
    positions: new Float32Array(posList),
    normals: new Float32Array(normList),
    colors: new Float32Array(colList),
    emissive: new Float32Array(posList.length / 3),
    vertexCount: posList.length / 3,
  };
}
