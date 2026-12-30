import { LaneInfo, TrafficSignItem } from '../../types/navigation';

export type SignGeometryShape = 'board' | 'circle' | 'octagon' | 'triangle-up' | 'triangle-down' | 'diamond';

export interface SignVisualSpec {
  textureKey: string;
  shape: SignGeometryShape;
  widthM: number;
  heightM: number;
  bottomZ: number;
  thicknessM: number;
  canvasWidth: number;
  canvasHeight: number;
  render: () => HTMLCanvasElement;
}

const FONT_STACK = '"DIN Alternate", "Inter", "Segoe UI", system-ui, sans-serif';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  return [c, ctx];
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawCircleSign(
  fill: string,
  ring: string,
  ringWidth: number,
  drawInner: (ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) => void
): HTMLCanvasElement {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const cx = S / 2;
  const cy = S / 2;
  const r = S / 2 - 4;
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = ring;
  ctx.lineWidth = ringWidth;
  ctx.beginPath();
  ctx.arc(cx, cy, r - ringWidth / 2, 0, Math.PI * 2);
  ctx.stroke();
  drawInner(ctx, cx, cy, r - ringWidth);
  return c;
}

function drawWarningTriangle(
  drawSymbol: (ctx: CanvasRenderingContext2D, cx: number, cy: number) => void
): HTMLCanvasElement {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const pTop: [number, number] = [S / 2, 16];
  const pLeft: [number, number] = [18, S - 22];
  const pRight: [number, number] = [S - 18, S - 22];

  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(pTop[0], pTop[1]);
    ctx.lineTo(pRight[0], pRight[1]);
    ctx.lineTo(pLeft[0], pLeft[1]);
    ctx.closePath();
  };

  ctx.lineJoin = 'round';
  trace();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#cc1111';
  ctx.lineWidth = 26;
  ctx.stroke();

  drawSymbol(ctx, S / 2, S * 0.63);
  return c;
}

function drawExitSymbol(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  ctx.save();
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineWidth = Math.max(3, size * 0.14);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Main vertical line
  ctx.beginPath();
  ctx.moveTo(x + size * 0.25, y + size * 0.85);
  ctx.lineTo(x + size * 0.25, y + size * 0.15);
  ctx.stroke();
  // Diagonal exit ramp branching top-right
  ctx.beginPath();
  ctx.moveTo(x + size * 0.25, y + size * 0.62);
  ctx.lineTo(x + size * 0.78, y + size * 0.18);
  ctx.stroke();
  // Arrowhead
  ctx.beginPath();
  ctx.moveTo(x + size * 0.56, y + size * 0.16);
  ctx.lineTo(x + size * 0.84, y + size * 0.14);
  ctx.lineTo(x + size * 0.78, y + size * 0.42);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawDirectionalArrow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  dir: NonNullable<TrafficSignItem['arrowDir']>,
  scale: number,
  color = '#ffffff'
) {
  ctx.save();
  ctx.translate(cx, cy);
  if (dir === 'slight-right') ctx.rotate(0.55);
  else if (dir === 'right') ctx.rotate(Math.PI / 2);
  else if (dir === 'slight-left') ctx.rotate(-0.55);
  else if (dir === 'left') ctx.rotate(-Math.PI / 2);

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, -scale * 0.7);
  ctx.lineTo(scale * 0.42, -scale * 0.15);
  ctx.lineTo(scale * 0.16, -scale * 0.15);
  ctx.lineTo(scale * 0.16, scale * 0.65);
  ctx.lineTo(-scale * 0.16, scale * 0.65);
  ctx.lineTo(-scale * 0.16, -scale * 0.15);
  ctx.lineTo(-scale * 0.42, -scale * 0.15);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawLaneArrow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  indication: string,
  valid: boolean,
  size: number
) {
  const ind = indication.toLowerCase();
  let dir: NonNullable<TrafficSignItem['arrowDir']> = 'straight';
  if (ind.includes('sharp left') || ind === 'left') dir = 'left';
  else if (ind.includes('slight left') || ind.includes('merge to left')) dir = 'slight-left';
  else if (ind.includes('sharp right') || ind === 'right') dir = 'right';
  else if (ind.includes('slight right') || ind.includes('merge to right')) dir = 'slight-right';

  const color = valid ? '#ffffff' : 'rgba(203, 213, 225, 0.58)';
  drawDirectionalArrow(ctx, cx, cy, dir, size, color);
}

function drawHighwayBadge(
  ctx: CanvasRenderingContext2D,
  refText: string,
  x: number,
  y: number,
  h: number
): number {
  const clean = refText.trim();
  const isAutobahn = /^A\s?\d+/i.test(clean);
  const isBundes = /^B\s?\d+/i.test(clean);
  ctx.save();
  ctx.font = `900 ${Math.round(h * 0.62)}px ${FONT_STACK}`;
  const tw = ctx.measureText(clean).width;
  const bw = Math.max(h * 1.45, tw + h * 0.56);

  drawRoundedRect(ctx, x, y, bw, h, h * 0.22);
  if (isAutobahn) {
    ctx.fillStyle = '#0051a2';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(3, h * 0.08);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
  } else if (isBundes) {
    ctx.fillStyle = '#ffd500';
    ctx.fill();
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = Math.max(3, h * 0.08);
    ctx.stroke();
    ctx.fillStyle = '#111827';
  } else {
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = Math.max(3, h * 0.08);
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(clean, x + bw / 2, y + h / 2 + h * 0.03);
  ctx.restore();
  return bw;
}

function drawRoadShieldTexture(refText: string): HTMLCanvasElement {
  const W = 256;
  const H = 160;
  const [c, ctx] = makeCanvas(W, H);
  const clean = refText.replace(/\s+/g, ' ').trim();
  const isAutobahn = /^A\s?\d+/i.test(clean);
  const isBundes = /^B\s?\d+/i.test(clean);

  drawRoundedRect(ctx, 8, 8, W - 16, H - 16, isAutobahn ? 36 : 20);
  if (isAutobahn) {
    ctx.fillStyle = '#0051a2';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 10;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
  } else if (isBundes) {
    ctx.fillStyle = '#ffd500';
    ctx.fill();
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 10;
    ctx.stroke();
    ctx.fillStyle = '#111827';
  } else {
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#1f2937';
    ctx.lineWidth = 10;
    ctx.stroke();
    ctx.fillStyle = '#111827';
  }

  ctx.font = `900 ${clean.length >= 5 ? 64 : 78}px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(clean, W / 2, H / 2 + 4);
  return c;
}

function drawExitBoardTexture(
  roadRef: string | undefined,
  exitNumber: string | undefined,
  destinations: string[] | undefined,
  arrowDir: NonNullable<TrafficSignItem['arrowDir']>,
  isOverhead: boolean
): HTMLCanvasElement {
  const W = 512;
  const H = isOverhead ? 224 : 256;
  const [c, ctx] = makeCanvas(W, H);

  drawRoundedRect(ctx, 6, 6, W - 12, H - 12, 22);
  ctx.fillStyle = '#004b93';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 11;
  ctx.stroke();

  let topY = 26;
  let curX = 28;
  if (exitNumber) {
    drawExitSymbol(ctx, curX, topY + 2, 42);
    curX += 50;
    drawRoundedRect(ctx, curX, topY, 74, 44, 10);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.fillStyle = '#004b93';
    ctx.font = `900 30px ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(exitNumber.slice(0, 5), curX + 37, topY + 23);
    curX += 90;
  }

  if (roadRef) {
    const bw = drawHighwayBadge(ctx, roadRef, curX, topY, 44);
    curX += bw + 14;
  }

  // Destination text lines (strictly real OSM strings!)
  const lines = (destinations && destinations.length > 0 ? destinations : [roadRef || '']).filter(Boolean).slice(0, 2);
  const textStartY = exitNumber || roadRef ? 96 : 64;
  const maxTextW = W - 138;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  lines.forEach((line, idx) => {
    const fontSize = lines.length === 1 ? 48 : 42;
    ctx.font = `800 ${fontSize}px ${FONT_STACK}`;
    let display = line;
    while (ctx.measureText(display).width > maxTextW && display.length > 6) {
      display = display.slice(0, -2) + '…';
    }
    ctx.fillText(display, 32, textStartY + idx * 54 + (lines.length === 1 ? 26 : 0));
  });

  // Large German-style white directional arrow on the right
  drawDirectionalArrow(ctx, W - 64, H / 2 + 6, arrowDir, 58, '#ffffff');
  return c;
}

function drawLaneBoardTexture(lanes: LaneInfo[], roadRef?: string): HTMLCanvasElement {
  const W = 512;
  const H = 192;
  const [c, ctx] = makeCanvas(W, H);

  drawRoundedRect(ctx, 6, 6, W - 12, H - 12, 18);
  ctx.fillStyle = '#004b93';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 10;
  ctx.stroke();

  if (roadRef) {
    drawHighwayBadge(ctx, roadRef, 20, 18, 36);
  }

  const count = lanes.length;
  const usableW = W - 44;
  const laneW = usableW / Math.max(1, count);
  const centerY = roadRef ? 118 : 98;

  lanes.forEach((lane, idx) => {
    const lx = 22 + laneW * (idx + 0.5);

    // Subtle highlighted strip behind route-valid lanes
    if (lane.valid) {
      drawRoundedRect(ctx, 22 + laneW * idx + 6, roadRef ? 64 : 26, laneW - 12, roadRef ? 106 : 140, 12);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.28)';
      ctx.fill();
    }

    // Dashed vertical lane divider
    if (idx > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 4;
      ctx.setLineDash([12, 10]);
      ctx.beginPath();
      ctx.moveTo(22 + laneW * idx, roadRef ? 66 : 26);
      ctx.lineTo(22 + laneW * idx, H - 22);
      ctx.stroke();
      ctx.restore();
    }

    const inds = lane.indications.slice(0, 2);
    if (inds.length === 1) {
      drawLaneArrow(ctx, lx, centerY, inds[0], lane.valid, 46);
    } else {
      drawLaneArrow(ctx, lx - 16, centerY, inds[0], lane.valid, 36);
      drawLaneArrow(ctx, lx + 16, centerY, inds[1], lane.valid, 36);
    }
  });

  return c;
}

function drawAutobahnSymbolTexture(isEnd: boolean, isMotorroad: boolean): HTMLCanvasElement {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  drawRoundedRect(ctx, 8, 8, S - 16, S - 16, 20);
  ctx.fillStyle = '#0051a2';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 10;
  ctx.stroke();

  if (isMotorroad) {
    // Stylized white car silhouette (DE:331.1 Kraftfahrstraße)
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(58, 152);
    ctx.lineTo(74, 96);
    ctx.lineTo(182, 96);
    ctx.lineTo(198, 152);
    ctx.lineTo(208, 160);
    ctx.lineTo(208, 184);
    ctx.lineTo(48, 184);
    ctx.lineTo(48, 160);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#0051a2';
    ctx.fillRect(82, 108, 92, 34);
  } else {
    // Twin carriageways + overpass bridge (DE:330.1 Autobahn)
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(64, 214);
    ctx.lineTo(106, 44);
    ctx.lineTo(122, 44);
    ctx.lineTo(108, 214);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(192, 214);
    ctx.lineTo(150, 44);
    ctx.lineTo(134, 44);
    ctx.lineTo(148, 214);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#0051a2';
    ctx.fillRect(36, 114, 184, 30);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(42, 120, 172, 18);
  }

  if (isEnd) {
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 22;
    ctx.beginPath();
    ctx.moveTo(30, S - 30);
    ctx.lineTo(S - 30, 30);
    ctx.stroke();
  }
  return c;
}

function drawCityLimitTexture(label?: string): HTMLCanvasElement {
  const W = 384;
  const H = 192;
  const [c, ctx] = makeCanvas(W, H);
  drawRoundedRect(ctx, 6, 6, W - 12, H - 12, 18);
  ctx.fillStyle = '#ffcc00';
  ctx.fill();
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 10;
  ctx.stroke();

  ctx.fillStyle = '#111827';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const text = (label && label.trim()) || '';
  if (!text) return c;
  ctx.font = `800 ${text.length > 13 ? 42 : 52}px ${FONT_STACK}`;
  let display = text;
  while (ctx.measureText(display).width > W - 44 && display.length > 5) {
    display = display.slice(0, -2) + '…';
  }
  ctx.fillText(display, W / 2, H / 2 + 4);
  return c;
}

function drawWarningSymbol(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  code: NonNullable<TrafficSignItem['warningCode']>
) {
  ctx.save();
  ctx.strokeStyle = '#111827';
  ctx.fillStyle = '#111827';
  ctx.lineWidth = 14;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (code === 'curve-left' || code === 'curve-right') {
    const dir = code === 'curve-right' ? 1 : -1;
    ctx.beginPath();
    ctx.moveTo(cx - dir * 18, cy + 44);
    ctx.quadraticCurveTo(cx - dir * 20, cy - 22, cx + dir * 28, cy - 22);
    ctx.stroke();
  } else if (code === 'double-curve') {
    ctx.beginPath();
    ctx.moveTo(cx - 22, cy + 44);
    ctx.bezierCurveTo(cx + 28, cy + 16, cx - 28, cy - 10, cx + 22, cy - 38);
    ctx.stroke();
  } else if (code === 'roadworks') {
    // Stylized worker & dirt mound
    ctx.beginPath();
    ctx.arc(cx - 12, cy - 24, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx - 12, cy - 10);
    ctx.lineTo(cx - 22, cy + 28);
    ctx.moveTo(cx - 12, cy - 4);
    ctx.lineTo(cx + 12, cy + 18);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 6, cy + 42);
    ctx.lineTo(cx + 22, cy + 10);
    ctx.lineTo(cx + 46, cy + 42);
    ctx.closePath();
    ctx.fill();
  } else if (code === 'traffic-light') {
    drawRoundedRect(ctx, cx - 18, cy - 42, 36, 84, 8);
    ctx.fill();
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.arc(cx, cy - 22, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.arc(cx, cy, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#22c55e';
    ctx.beginPath();
    ctx.arc(cx, cy + 22, 9, 0, Math.PI * 2);
    ctx.fill();
  } else if (code === 'crossroad') {
    ctx.lineWidth = 18;
    ctx.beginPath();
    ctx.moveTo(cx - 32, cy - 32);
    ctx.lineTo(cx + 32, cy + 32);
    ctx.moveTo(cx + 32, cy - 32);
    ctx.lineTo(cx - 32, cy + 32);
    ctx.stroke();
  } else if (code === 'cyclists') {
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(cx - 22, cy + 22, 16, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 22, cy + 22, 16, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 22, cy + 22);
    ctx.lineTo(cx - 2, cy - 4);
    ctx.lineTo(cx + 22, cy + 22);
    ctx.stroke();
  } else if (code === 'pedestrians') {
    // Pedestrian on zebra stripes (DE:133)
    ctx.beginPath();
    ctx.arc(cx, cy - 26, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 16);
    ctx.lineTo(cx, cy + 12);
    ctx.moveTo(cx - 14, cy - 4);
    ctx.lineTo(cx + 14, cy + 4);
    ctx.moveTo(cx, cy + 12);
    ctx.lineTo(cx - 12, cy + 34);
    ctx.moveTo(cx, cy + 12);
    ctx.lineTo(cx + 12, cy + 34);
    ctx.stroke();
    [-28, -10, 10, 28].forEach((xOff) => {
      ctx.fillRect(cx + xOff - 4, cy + 38, 8, 12);
    });
  } else if (code === 'children') {
    // Two running children silhouettes (DE:136)
    ctx.beginPath();
    ctx.arc(cx - 16, cy - 20, 8, 0, Math.PI * 2);
    ctx.arc(cx + 16, cy - 10, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(cx - 16, cy - 11);
    ctx.lineTo(cx - 16, cy + 16);
    ctx.moveTo(cx - 16, cy + 16);
    ctx.lineTo(cx - 26, cy + 38);
    ctx.moveTo(cx - 16, cy + 16);
    ctx.lineTo(cx - 4, cy + 36);
    ctx.moveTo(cx - 16, cy);
    ctx.lineTo(cx + 4, cy + 6);
    ctx.moveTo(cx + 16, cy - 2);
    ctx.lineTo(cx + 16, cy + 20);
    ctx.moveTo(cx + 16, cy + 20);
    ctx.lineTo(cx + 6, cy + 38);
    ctx.moveTo(cx + 16, cy + 20);
    ctx.lineTo(cx + 26, cy + 38);
    ctx.stroke();
  } else {
    // Exclamation danger (DE:101)
    ctx.fillRect(cx - 9, cy - 46, 18, 56);
    ctx.beginPath();
    ctx.arc(cx, cy + 28, 10, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function drawPedestrianCrossingTexture(): HTMLCanvasElement {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  drawRoundedRect(ctx, 8, 8, S - 16, S - 16, 18);
  ctx.fillStyle = '#0051a2';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 10;
  ctx.stroke();

  // Inner white triangle (DE:350)
  ctx.beginPath();
  ctx.moveTo(S / 2, 34);
  ctx.lineTo(S - 32, S - 32);
  ctx.lineTo(32, S - 32);
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  // Zebra crosswalk bars + pedestrian silhouette
  ctx.fillStyle = '#111827';
  [70, 96, 122, 148, 174].forEach((x) => {
    ctx.fillRect(x, 194, 14, 22);
  });
  ctx.beginPath();
  ctx.arc(S / 2, 114, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 11;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(S / 2, 128);
  ctx.lineTo(S / 2, 162);
  ctx.moveTo(S / 2 - 16, 142);
  ctx.lineTo(S / 2 + 16, 148);
  ctx.moveTo(S / 2, 162);
  ctx.lineTo(S / 2 - 16, 190);
  ctx.moveTo(S / 2, 162);
  ctx.lineTo(S / 2 + 16, 190);
  ctx.stroke();
  return c;
}

function drawPedestrianZoneTexture(isEnd: boolean): HTMLCanvasElement {
  const W = 256;
  const H = 320;
  const [c, ctx] = makeCanvas(W, H);
  drawRoundedRect(ctx, 8, 8, W - 16, H - 16, 18);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = isEnd ? '#475569' : '#0f172a';
  ctx.lineWidth = 10;
  ctx.stroke();

  const cx = W / 2;
  const cy = 126;
  ctx.fillStyle = isEnd ? '#64748b' : '#0051a2';
  ctx.beginPath();
  ctx.arc(cx, cy, 78, 0, Math.PI * 2);
  ctx.fill();

  // Pedestrians inside circle
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(cx - 18, cy - 36, 11, 0, Math.PI * 2);
  ctx.arc(cx + 20, cy - 12, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx - 18, cy - 22);
  ctx.lineTo(cx - 18, cy + 20);
  ctx.moveTo(cx - 18, cy + 20);
  ctx.lineTo(cx - 32, cy + 52);
  ctx.moveTo(cx - 18, cy + 20);
  ctx.lineTo(cx - 4, cy + 52);
  ctx.moveTo(cx - 18, cy - 6);
  ctx.lineTo(cx + 20, cy + 4);
  ctx.moveTo(cx + 20, cy - 2);
  ctx.lineTo(cx + 20, cy + 28);
  ctx.moveTo(cx + 20, cy + 28);
  ctx.lineTo(cx + 10, cy + 52);
  ctx.moveTo(cx + 20, cy + 28);
  ctx.lineTo(cx + 30, cy + 52);
  ctx.stroke();

  ctx.fillStyle = isEnd ? '#64748b' : '#0f172a';
  ctx.font = `900 36px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ZONE', W / 2, 260);

  if (isEnd) {
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 20;
    ctx.beginPath();
    ctx.moveTo(26, H - 26);
    ctx.lineTo(W - 26, 26);
    ctx.stroke();
  }
  return c;
}

export function resolveSignVisualSpec(sign: TrafficSignItem): SignVisualSpec {
  switch (sign.kind) {
    case 'speed-limit': {
      const spd = sign.speedKmh ?? 0;
      return {
        textureKey: `spd:${spd}`,
        shape: 'circle',
        widthM: 2.9,
        heightM: 2.9,
        bottomZ: 3.3,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () =>
          drawCircleSign('#ffffff', '#cc1111', 28, (ctx, cx, cy) => {
            ctx.fillStyle = '#111827';
            ctx.font = `900 ${spd >= 100 ? 96 : 116}px ${FONT_STACK}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(spd), cx, cy + 6);
          }),
      };
    }

    case 'speed-limit-end':
      return {
        textureKey: 'spd-end',
        shape: 'circle',
        widthM: 2.75,
        heightM: 2.75,
        bottomZ: 3.3,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () =>
          drawCircleSign('#ffffff', '#374151', 16, (ctx, cx, cy, r) => {
            ctx.strokeStyle = '#1f2937';
            ctx.lineWidth = 10;
            [-24, -8, 8, 24].forEach((offset) => {
              ctx.beginPath();
              ctx.moveTo(cx - r * 0.72 + offset, cy + r * 0.72);
              ctx.lineTo(cx + r * 0.72, cy - r * 0.72 + offset);
              ctx.stroke();
            });
          }),
      };

    case 'highway-shield': {
      const refText = sign.roadRef || '';
      return {
        textureKey: `shield:${refText}`,
        shape: 'board',
        widthM: 3.3,
        heightM: 2.1,
        bottomZ: 3.35,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 160,
        render: () => drawRoadShieldTexture(refText),
      };
    }

    case 'gantry-exit': {
      const key = `gantry:${sign.roadRef || ''}:${sign.exitNumber || ''}:${(sign.destinations || []).join('|')}:${sign.arrowDir || 'slight-right'}`;
      return {
        textureKey: key,
        shape: 'board',
        widthM: 11.6,
        heightM: 5.0,
        bottomZ: 6.5,
        thicknessM: 0.36,
        canvasWidth: 512,
        canvasHeight: 224,
        render: () =>
          drawExitBoardTexture(sign.roadRef, sign.exitNumber, sign.destinations, sign.arrowDir || 'slight-right', true),
      };
    }

    case 'exit-board': {
      const key = `exitb:${sign.roadRef || ''}:${sign.exitNumber || ''}:${(sign.destinations || []).join('|')}:${sign.arrowDir || 'slight-right'}`;
      return {
        textureKey: key,
        shape: 'board',
        widthM: 7.6,
        heightM: 3.8,
        bottomZ: 3.1,
        thicknessM: 0.28,
        canvasWidth: 512,
        canvasHeight: 256,
        render: () =>
          drawExitBoardTexture(sign.roadRef, sign.exitNumber, sign.destinations, sign.arrowDir || 'slight-right', false),
      };
    }

    case 'lane-board': {
      const lanes = sign.lanes ?? [];
      const key = `lanes:${sign.roadRef || ''}:${lanes.map((l) => `${l.indications.join('+')}:${l.valid ? 1 : 0}`).join('|')}`;
      return {
        textureKey: key,
        shape: 'board',
        widthM: 9.8,
        heightM: 3.7,
        bottomZ: 6.5,
        thicknessM: 0.32,
        canvasWidth: 512,
        canvasHeight: 192,
        render: () => drawLaneBoardTexture(lanes, sign.roadRef),
      };
    }

    case 'stop':
      return {
        textureKey: 'stop',
        shape: 'octagon',
        widthM: 2.9,
        heightM: 2.9,
        bottomZ: 3.25,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () => {
          const S = 256;
          const [c, ctx] = makeCanvas(S, S);
          const cx = S / 2;
          const cy = S / 2;
          const r = S / 2 - 8;
          ctx.beginPath();
          for (let i = 0; i < 8; i++) {
            const ang = (i * Math.PI) / 4 + Math.PI / 8;
            const px = cx + Math.cos(ang) * r;
            const py = cy + Math.sin(ang) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fillStyle = '#cc1111';
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 10;
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
          ctx.font = `900 72px ${FONT_STACK}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('STOP', cx, cy + 5);
          return c;
        },
      };

    case 'give-way':
      return {
        textureKey: 'give-way',
        shape: 'triangle-down',
        widthM: 2.85,
        heightM: 2.6,
        bottomZ: 3.25,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () => {
          const S = 256;
          const [c, ctx] = makeCanvas(S, S);
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(18, 22);
          ctx.lineTo(S - 18, 22);
          ctx.lineTo(S / 2, S - 18);
          ctx.closePath();
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.strokeStyle = '#cc1111';
          ctx.lineWidth = 28;
          ctx.stroke();
          return c;
        },
      };

    case 'no-entry':
      return {
        textureKey: 'no-entry',
        shape: 'circle',
        widthM: 2.85,
        heightM: 2.85,
        bottomZ: 3.25,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () =>
          drawCircleSign('#cc1111', '#ffffff', 6, (ctx, cx, cy) => {
            ctx.fillStyle = '#ffffff';
            drawRoundedRect(ctx, cx - 84, cy - 22, 168, 44, 6);
            ctx.fill();
          }),
      };

    case 'no-vehicles':
      return {
        textureKey: 'no-vehicles',
        shape: 'circle',
        widthM: 2.75,
        heightM: 2.75,
        bottomZ: 3.25,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () => drawCircleSign('#ffffff', '#cc1111', 30, () => {}),
      };

    case 'no-overtaking':
      return {
        textureKey: 'no-overtaking',
        shape: 'circle',
        widthM: 2.8,
        heightM: 2.8,
        bottomZ: 3.25,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () =>
          drawCircleSign('#ffffff', '#cc1111', 28, (ctx, cx, cy) => {
            // Red car on left (overtaking)
            ctx.fillStyle = '#cc1111';
            drawRoundedRect(ctx, cx - 58, cy - 16, 48, 34, 8);
            ctx.fill();
            ctx.fillRect(cx - 50, cy - 32, 32, 18);
            // Black car on right
            ctx.fillStyle = '#111827';
            drawRoundedRect(ctx, cx + 10, cy - 16, 48, 34, 8);
            ctx.fill();
            ctx.fillRect(cx + 18, cy - 32, 32, 18);
          }),
      };

    case 'priority-road':
      return {
        textureKey: 'priority-road',
        shape: 'diamond',
        widthM: 2.75,
        heightM: 2.75,
        bottomZ: 3.25,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () => {
          const S = 256;
          const [c, ctx] = makeCanvas(S, S);
          const trace = (pad: number) => {
            ctx.beginPath();
            ctx.moveTo(S / 2, pad);
            ctx.lineTo(S - pad, S / 2);
            ctx.lineTo(S / 2, S - pad);
            ctx.lineTo(pad, S / 2);
            ctx.closePath();
          };
          trace(10);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.strokeStyle = '#111827';
          ctx.lineWidth = 8;
          ctx.stroke();
          trace(44);
          ctx.fillStyle = '#ffcc00';
          ctx.fill();
          ctx.strokeStyle = '#111827';
          ctx.lineWidth = 4;
          ctx.stroke();
          return c;
        },
      };

    case 'priority-next':
      return {
        textureKey: 'priority-next',
        shape: 'triangle-up',
        widthM: 2.8,
        heightM: 2.6,
        bottomZ: 3.25,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () =>
          drawWarningTriangle((ctx, cx, cy) => {
            ctx.strokeStyle = '#111827';
            ctx.lineWidth = 18;
            ctx.beginPath();
            ctx.moveTo(cx, cy + 44);
            ctx.lineTo(cx, cy - 34);
            ctx.moveTo(cx - 28, cy + 6);
            ctx.lineTo(cx + 28, cy + 6);
            ctx.stroke();
          }),
      };

    case 'autobahn-start':
      return {
        textureKey: 'autobahn-start',
        shape: 'board',
        widthM: 2.9,
        heightM: 2.9,
        bottomZ: 3.3,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () => drawAutobahnSymbolTexture(false, false),
      };

    case 'autobahn-end':
      return {
        textureKey: 'autobahn-end',
        shape: 'board',
        widthM: 2.9,
        heightM: 2.9,
        bottomZ: 3.3,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () => drawAutobahnSymbolTexture(true, false),
      };

    case 'motorroad-start':
      return {
        textureKey: 'motorroad-start',
        shape: 'board',
        widthM: 2.85,
        heightM: 2.85,
        bottomZ: 3.3,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () => drawAutobahnSymbolTexture(false, true),
      };

    case 'motorroad-end':
      return {
        textureKey: 'motorroad-end',
        shape: 'board',
        widthM: 2.85,
        heightM: 2.85,
        bottomZ: 3.3,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () => drawAutobahnSymbolTexture(true, true),
      };

    case 'city-limit':
      return {
        textureKey: `city:${sign.label || ''}`,
        shape: 'board',
        widthM: 4.2,
        heightM: 2.1,
        bottomZ: 3.0,
        thicknessM: 0.24,
        canvasWidth: 384,
        canvasHeight: 192,
        render: () => drawCityLimitTexture(sign.label),
      };

    case 'pedestrian-crossing':
      return {
        textureKey: 'pedestrian-crossing',
        shape: 'board',
        widthM: 2.75,
        heightM: 2.75,
        bottomZ: 3.2,
        thicknessM: 0.22,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () => drawPedestrianCrossingTexture(),
      };

    case 'pedestrian-zone':
      return {
        textureKey: 'pedestrian-zone',
        shape: 'board',
        widthM: 2.5,
        heightM: 3.1,
        bottomZ: 3.1,
        thicknessM: 0.22,
        canvasWidth: 256,
        canvasHeight: 320,
        render: () => drawPedestrianZoneTexture(false),
      };

    case 'pedestrian-zone-end':
      return {
        textureKey: 'pedestrian-zone-end',
        shape: 'board',
        widthM: 2.5,
        heightM: 3.1,
        bottomZ: 3.1,
        thicknessM: 0.22,
        canvasWidth: 256,
        canvasHeight: 320,
        render: () => drawPedestrianZoneTexture(true),
      };

    case 'warning':
    default: {
      const code = sign.warningCode ?? 'danger';
      return {
        textureKey: `warn:${code}`,
        shape: 'triangle-up',
        widthM: 2.9,
        heightM: 2.65,
        bottomZ: 3.25,
        thicknessM: 0.24,
        canvasWidth: 256,
        canvasHeight: 256,
        render: () => drawWarningTriangle((ctx, cx, cy) => drawWarningSymbol(ctx, cx, cy, code)),
      };
    }
  }
}
