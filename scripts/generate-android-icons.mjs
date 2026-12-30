import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const sourceLogo = path.join(
  root,
  'public',
  'assets',
  'aistudio',
  'file_00000000e61c91f4a1bba21483aedf7c_0597be1e.png'
);
const resDir = path.join(root, 'android', 'app', 'src', 'main', 'res');
const BG_COLOR = '#0b1120';

if (!fs.existsSync(sourceLogo)) {
  console.error('[generate-android-icons] Logo asset not found:', path.relative(root, sourceLogo));
  process.exit(1);
}

if (!fs.existsSync(resDir)) {
  console.error('[generate-android-icons] Missing android res directory. Run "npx cap add android" first.');
  process.exit(1);
}

function detectImageMagick() {
  for (const bin of ['magick', 'convert']) {
    try {
      execFileSync(bin, ['-version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // try next
    }
  }
  return null;
}

const imBin = detectImageMagick();
if (!imBin) {
  console.error(
    '[generate-android-icons] ImageMagick ("magick" or "convert") is required to generate launcher icons.'
  );
  process.exit(1);
}

const LEGACY_SIZES = [
  { dir: 'mipmap-mdpi', size: 48 },
  { dir: 'mipmap-hdpi', size: 72 },
  { dir: 'mipmap-xhdpi', size: 96 },
  { dir: 'mipmap-xxhdpi', size: 144 },
  { dir: 'mipmap-xxxhdpi', size: 192 },
];

const ADAPTIVE_SIZES = [
  { dir: 'mipmap-mdpi', canvas: 108, logo: 72 },
  { dir: 'mipmap-hdpi', canvas: 162, logo: 108 },
  { dir: 'mipmap-xhdpi', canvas: 216, logo: 144 },
  { dir: 'mipmap-xxhdpi', canvas: 324, logo: 216 },
  { dir: 'mipmap-xxxhdpi', canvas: 432, logo: 288 },
];

// Generate legacy square & round launcher icons
for (const { dir, size } of LEGACY_SIZES) {
  const outDir = path.join(resDir, dir);
  fs.mkdirSync(outDir, { recursive: true });
  const logoSize = Math.round(size * 0.88);

  const squareOut = path.join(outDir, 'ic_launcher.png');
  execFileSync(imBin, [
    '-size',
    `${size}x${size}`,
    `xc:${BG_COLOR}`,
    '(',
    sourceLogo,
    '-resize',
    `${logoSize}x${logoSize}`,
    ')',
    '-gravity',
    'center',
    '-composite',
    squareOut,
  ]);

  const roundOut = path.join(outDir, 'ic_launcher_round.png');
  const radius = size / 2;
  execFileSync(imBin, [
    squareOut,
    '(',
    '-size',
    `${size}x${size}`,
    'xc:none',
    '-fill',
    'white',
    '-draw',
    `circle ${radius},${radius} ${radius},0`,
    ')',
    '-compose',
    'CopyOpacity',
    '-composite',
    roundOut,
  ]);
}

// Generate adaptive icon foreground layers (safe zone centered for circle/squircle masks)
for (const { dir, canvas, logo } of ADAPTIVE_SIZES) {
  const outDir = path.join(resDir, dir);
  fs.mkdirSync(outDir, { recursive: true });
  const fgOut = path.join(outDir, 'ic_launcher_foreground.png');
  execFileSync(imBin, [
    '-size',
    `${canvas}x${canvas}`,
    'xc:none',
    '(',
    sourceLogo,
    '-resize',
    `${logo}x${logo}`,
    ')',
    '-gravity',
    'center',
    '-composite',
    fgOut,
  ]);
}

// Adaptive icon XML definitions (Android 8.0+ / API 26+)
const anydpiDir = path.join(resDir, 'mipmap-anydpi-v26');
fs.mkdirSync(anydpiDir, { recursive: true });

const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
`;
fs.writeFileSync(path.join(anydpiDir, 'ic_launcher.xml'), adaptiveXml, 'utf8');
fs.writeFileSync(path.join(anydpiDir, 'ic_launcher_round.xml'), adaptiveXml, 'utf8');

// Background color resource
const valuesDir = path.join(resDir, 'values');
fs.mkdirSync(valuesDir, { recursive: true });
const bgXmlPath = path.join(valuesDir, 'ic_launcher_background.xml');
fs.writeFileSync(
  bgXmlPath,
  `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${BG_COLOR}</color>\n</resources>\n`,
  'utf8'
);

console.log('[generate-android-icons] Generated all mipmap, round, and adaptive icons from official Achour Navigation logo.');
