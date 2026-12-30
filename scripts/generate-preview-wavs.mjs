import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const publicDir = path.join(root, 'public', 'voice-previews');
const distDir = path.join(root, 'dist', 'voice-previews');
const androidDir = path.join(root, 'android', 'app', 'src', 'main', 'assets', 'public', 'voice-previews');

const TTS_ENDPOINT = process.env.TTS_ENDPOINT || 'http://127.0.0.1:3000/api/tts';

const PREVIEWS = [
  { id: 'ar_kareem', lang: 'ar', text: 'بعد مِئَتَي مِتر، انعطف يساراً، ثم تابع السير على الطريق.' },
  { id: 'ar_clartts', lang: 'ar', text: 'بعد مِئَتَي مِتر، انعطف يساراً، ثم تابع السير على الطريق.' },
  { id: 'ar_noura', lang: 'ar', text: 'بعد مِئَتَي مِتر، انعطف يساراً، ثم تابع السير على الطريق.' },
  { id: 'ar_dii', lang: 'ar', text: 'بعد مِئَتَي مِتر، انعطف يساراً، ثم تابع السير على الطريق.' },
  { id: 'de_thorsten', lang: 'de', text: 'In 200 Metern biegen Sie links ab. Folgen Sie anschließend der Straße.' },
  { id: 'de_karlsson', lang: 'de', text: 'In 200 Metern biegen Sie links ab. Folgen Sie anschließend der Straße.' },
  { id: 'de_kerstin', lang: 'de', text: 'In 200 Metern biegen Sie links ab. Folgen Sie anschließend der Straße.' },
  { id: 'de_eva_k', lang: 'de', text: 'In 200 Metern biegen Sie links ab. Folgen Sie anschließend der Straße.' },
  { id: 'en_joe', lang: 'en', text: 'In 200 meters, turn left, then continue along Main Street.' },
  { id: 'en_john', lang: 'en', text: 'In 200 meters, turn left, then continue along Main Street.' },
  { id: 'en_kristin', lang: 'en', text: 'In 200 meters, turn left, then continue along Main Street.' },
  { id: 'en_cori', lang: 'en', text: 'In 200 meters, turn left, then continue along Main Street.' },
  { id: 'tr_fahrettin', lang: 'tr', text: '200 metre sonra sola dönün, ardından Atatürk Caddesi boyunca devam edin.' },
  { id: 'tr_fettah', lang: 'tr', text: '200 metre sonra sola dönün, ardından Atatürk Caddesi boyunca devam edin.' },
  { id: 'tr_antalia', lang: 'tr', text: '200 metre sonra sola dönün, ardından Atatürk Caddesi boyunca devam edin.' },
  { id: 'tr_ilkiz', lang: 'tr', text: '200 metre sonra sola dönün, ardından Atatürk Caddesi boyunca devam edin.' },
];

function isValidWav(buf) {
  return (
    buf.length > 48 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  );
}

async function generateOne(item) {
  const outPath = path.join(publicDir, `${item.id}.wav`);
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      const res = await fetch(TTS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: item.text, lang: item.lang, voice: item.id }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok || !data?.audioBase64) {
        if (res.status === 429) {
          const waitMs = Math.max(12000, ((data?.retryAfterSec || 15) + 2) * 1000);
          console.log(`[generate-preview-wavs] Rate limited on ${item.id} (attempt ${attempt}/6), waiting ${waitMs}ms...`);
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      const wavBuf = Buffer.from(data.audioBase64, 'base64');
      if (!isValidWav(wavBuf)) {
        throw new Error('Returned payload was not a valid RIFF/WAVE file');
      }
      fs.writeFileSync(outPath, wavBuf);
      console.log(`[generate-preview-wavs] ${item.id}.wav (${wavBuf.length} bytes, voice=${data.voice})`);
      return true;
    } catch (err) {
      if (attempt === 6) {
        console.error(`[generate-preview-wavs] FAILED ${item.id}: ${err.message}`);
        return false;
      }
      await new Promise((r) => setTimeout(r, 2500 * attempt));
    }
  }
  return false;
}

const filterIds = new Set(process.argv.slice(2).map((s) => s.trim()).filter(Boolean));
const targets = filterIds.size > 0 ? PREVIEWS.filter((p) => filterIds.has(p.id)) : PREVIEWS;

fs.mkdirSync(publicDir, { recursive: true });
let okCount = 0;
for (let i = 0; i < targets.length; i += 1) {
  const item = targets[i];
  const ok = await generateOne(item);
  if (ok) okCount += 1;
  if (i < targets.length - 1) {
    await new Promise((r) => setTimeout(r, 1500));
  }
}

const files = fs.readdirSync(publicDir).filter((f) => f.endsWith('.wav'));
if (fs.existsSync(path.dirname(distDir))) {
  fs.mkdirSync(distDir, { recursive: true });
  for (const f of files) {
    fs.copyFileSync(path.join(publicDir, f), path.join(distDir, f));
  }
}
if (fs.existsSync(path.dirname(androidDir))) {
  fs.mkdirSync(androidDir, { recursive: true });
  for (const f of files) {
    fs.copyFileSync(path.join(publicDir, f), path.join(androidDir, f));
  }
}

console.log(`[generate-preview-wavs] Generated ${okCount}/${targets.length} authentic navigation preview WAVs.`);
if (okCount !== targets.length) {
  process.exitCode = 1;
}
