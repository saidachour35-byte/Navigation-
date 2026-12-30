import { useEffect, useRef } from 'react';
import { VehicleIconId } from '../types/navigation';
import { buildVehicleMesh } from '../engines/map/vehicleMesh3D';

interface Vehicle3DPreviewProps {
  iconId: VehicleIconId;
  color: string;
  isDark: boolean;
  dragHint: string;
}

const PREVIEW_VS = `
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

const PREVIEW_FS = `
precision mediump float;
varying vec3 v_norm;
varying vec3 v_col;
varying float v_emit;
uniform float u_ambient;
uniform float u_nightLights;
void main() {
  vec3 n = normalize(v_norm);
  vec3 lightDir = normalize(vec3(0.55, 0.45, 0.72));
  float diff = max(0.0, dot(n, lightDir));
  float sky = 0.5 + 0.5 * n.z;
  float shade = u_ambient + (1.0 - u_ambient) * (0.64 * diff + 0.36 * sky);
  float emitGain = u_nightLights * v_emit;
  vec3 h = normalize(lightDir + vec3(0.0, -0.4, 0.9));
  float spec = pow(max(0.0, dot(n, h)), 28.0) * 0.28 * (1.0 - emitGain);
  vec3 lit = v_col * mix(shade, 1.38, emitGain) + vec3(spec);
  gl_FragColor = vec4(clamp(lit, 0.0, 1.0), 1.0);
}
`;

function buildPerspectiveMatrix(yaw: number, pitch: number, aspect: number, dist: number): Float32Array {
  const fov = (36 * Math.PI) / 180;
  const f = 1 / Math.tan(fov / 2);
  const near = 0.2;
  const far = 60;
  const nf = 1 / (near - far);

  // Camera position looking at (0, 0, 0.7)
  const targetZ = 0.72;
  const ex = Math.sin(yaw) * Math.cos(pitch) * dist;
  const ey = -Math.cos(yaw) * Math.cos(pitch) * dist;
  const ez = Math.sin(pitch) * dist + targetZ;

  // Forward = normalize(target - eye)
  let fx = -ex;
  let fy = -ey;
  let fz = targetZ - ez;
  const fl = Math.hypot(fx, fy, fz);
  fx /= fl; fy /= fl; fz /= fl;

  // Right = normalize(forward x up(0,0,1))
  let rx = fy;
  let ry = -fx;
  let rz = 0;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl; ry /= rl;

  // Up = right x forward
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  const view = new Float32Array([
    rx, ux, -fx, 0,
    ry, uy, -fy, 0,
    rz, uz, -fz, 0,
    -(rx * ex + ry * ey + rz * ez),
    -(ux * ex + uy * ey + uz * ez),
    fx * ex + fy * ey + fz * ez,
    1,
  ]);

  const proj = new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);

  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        proj[0 * 4 + row] * view[col * 4 + 0] +
        proj[1 * 4 + row] * view[col * 4 + 1] +
        proj[2 * 4 + row] * view[col * 4 + 2] +
        proj[3 * 4 + row] * view[col * 4 + 3];
    }
  }
  return out;
}

/**
 * Interactive 3D vehicle turntable inside Settings Drawer.
 * Mounts ONLY while Settings is open and destroys its WebGL context immediately on close
 * so it adds zero memory pressure during active navigation.
 */
export function Vehicle3DPreview({ iconId, color, isDark, dragHint }: Vehicle3DPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const yawRef = useRef<number>(0.68);
  const draggingRef = useRef(false);
  const lastXRef = useRef(0);
  const stateRef = useRef({ iconId, color, isDark });
  stateRef.current = { iconId, color, isDark };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { antialias: true, alpha: true });
    if (!gl) return;

    const vs = gl.createShader(gl.VERTEX_SHADER)!;
    gl.shaderSource(vs, PREVIEW_VS);
    gl.compileShader(vs);
    const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
    gl.shaderSource(fs, PREVIEW_FS);
    gl.compileShader(fs);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);

    const locPos = gl.getAttribLocation(prog, 'a_pos');
    const locNorm = gl.getAttribLocation(prog, 'a_norm');
    const locCol = gl.getAttribLocation(prog, 'a_col');
    const locEmit = gl.getAttribLocation(prog, 'a_emit');
    const locMvp = gl.getUniformLocation(prog, 'u_mvp');
    const locAmbient = gl.getUniformLocation(prog, 'u_ambient');
    const locNightLights = gl.getUniformLocation(prog, 'u_nightLights');

    const posBuf = gl.createBuffer()!;
    const normBuf = gl.createBuffer()!;
    const colBuf = gl.createBuffer()!;
    const emitBuf = gl.createBuffer()!;
    let vertexCount = 0;
    let uploadedKey = '';

    let rafId = 0;
    const draw = () => {
      const { iconId: curIcon, color: curColor, isDark: dark } = stateRef.current;
      const key = `${curIcon}:${curColor}:${dark ? 1 : 0}`;
      if (key !== uploadedKey) {
        uploadedKey = key;
        const buffers = buildVehicleMesh(curIcon, curColor, dark, true);
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferData(gl.ARRAY_BUFFER, buffers.positions, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
        gl.bufferData(gl.ARRAY_BUFFER, buffers.normals, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
        gl.bufferData(gl.ARRAY_BUFFER, buffers.colors, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, emitBuf);
        gl.bufferData(gl.ARRAY_BUFFER, buffers.emissive, gl.STATIC_DRAW);
        vertexCount = buffers.vertexCount;
      }

      if (!draggingRef.current) {
        yawRef.current += 0.008;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);

      const dist = curIcon === 'truck-lkw' ? 11.8 : curIcon === 'van' ? 8.8 : curIcon === 'pedestrian' || curIcon === 'bicycle' || curIcon === 'motorcycle' ? 4.2 : 6.9;
      const mvp = buildPerspectiveMatrix(yawRef.current, 0.36, w / h, dist);

      gl.useProgram(prog);
      gl.uniformMatrix4fv(locMvp, false, mvp);
      gl.uniform1f(locAmbient, dark ? 0.42 : 0.48);
      gl.uniform1f(locNightLights, dark ? 1.0 : 0.0);

      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.enableVertexAttribArray(locPos);
      gl.vertexAttribPointer(locPos, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
      gl.enableVertexAttribArray(locNorm);
      gl.vertexAttribPointer(locNorm, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
      gl.enableVertexAttribArray(locCol);
      gl.vertexAttribPointer(locCol, 3, gl.FLOAT, false, 0, 0);

      if (locEmit >= 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, emitBuf);
        gl.enableVertexAttribArray(locEmit);
        gl.vertexAttribPointer(locEmit, 1, gl.FLOAT, false, 0, 0);
      }

      gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(rafId);
      gl.deleteBuffer(posBuf);
      gl.deleteBuffer(normBuf);
      gl.deleteBuffer(colBuf);
      gl.deleteBuffer(emitBuf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, []);

  return (
    <div className="relative h-44 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-700/80 bg-gradient-to-b from-slate-200/70 via-slate-100 to-slate-300/70 dark:from-slate-800 dark:via-slate-900 dark:to-slate-950 select-none">
      {/* Subtle turntable platform ring */}
      <div
        className="pointer-events-none absolute inset-x-10 bottom-5 h-7 rounded-full border blur-[1px]"
        style={{
          borderColor: 'var(--ui-soft-border)',
          backgroundColor: 'var(--ui-soft)',
        }}
        aria-hidden="true"
      />
      <canvas
        ref={canvasRef}
        className="w-full h-full cursor-grab active:cursor-grabbing touch-none"
        onPointerDown={(e) => {
          draggingRef.current = true;
          lastXRef.current = e.clientX;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          const dx = e.clientX - lastXRef.current;
          lastXRef.current = e.clientX;
          yawRef.current -= dx * 0.015;
        }}
        onPointerUp={() => {
          draggingRef.current = false;
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
        }}
      />
      <div className="pointer-events-none absolute bottom-2 inset-x-3 text-center text-[11px] font-medium text-slate-600 dark:text-slate-300">
        {dragHint}
      </div>
    </div>
  );
}
