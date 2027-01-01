import fs from 'node:fs';
import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

// Audio TTS requires apiVersion: "v1beta" (SDK 3.x defaults to v1).
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const LANG_TO_BCP47: Record<string, string> = {
  ar: 'ar-SA',
  tr: 'tr-TR',
  de: 'de-DE',
  en: 'en-US',
};

interface StudioVoiceDef {
  id: string;
  gender: 'male' | 'female';
  style: string;
}

// 10 real, genuinely distinct Gemini 3.8 TTS studio voices (5 male + 5 female).
// Verified live against gemini-3.8-flash-lite-tts across ar-SA, tr-TR, de-DE, and en-US.
const STUDIO_VOICES: Record<string, StudioVoiceDef> = {
  Charon: {
    id: 'Charon',
    gender: 'male',
    style: 'Deep, calm, authoritative highway navigation guide with a steady, measured pace and crisp enunciation',
  },
  Fenrir: {
    id: 'Fenrir',
    gender: 'male',
    style: 'Bold, resonant, deep male navigator with a confident, commanding road presence',
  },
  Puck: {
    id: 'Puck',
    gender: 'male',
    style: 'Bright, friendly, alert male co-pilot with crisp, articulate turn-by-turn cadence',
  },
  Orus: {
    id: 'Orus',
    gender: 'male',
    style: 'Firm, classical, broadcast-quality male announcer with sharp diction and concise phrasing',
  },
  Algenib: {
    id: 'Algenib',
    gender: 'male',
    style: 'Warm, mature, slightly gravelly veteran driver voice with a relaxed, reassuring tempo',
  },
  Kore: {
    id: 'Kore',
    gender: 'female',
    style: 'Clear, professional, balanced female studio guide with neutral, effortless articulation',
  },
  Zephyr: {
    id: 'Zephyr',
    gender: 'female',
    style: 'Light, bright, modern female assistant voice with brisk clarity for urban driving',
  },
  Aoede: {
    id: 'Aoede',
    gender: 'female',
    style: 'Smooth, articulate, expressive female voice with crisp, steady guidance delivery',
  },
  Leda: {
    id: 'Leda',
    gender: 'female',
    style: 'Youthful, warm, crisp female navigator with natural everyday clarity',
  },
  Sulafat: {
    id: 'Sulafat',
    gender: 'female',
    style: 'Warm, rich, soothing British female voice tailored for calm long-distance driving',
  },
};

// Direct 1:1 mapping for every catalog voice profile (4 distinct speakers per language: 2M + 2F).
const CATALOG_VOICE_TO_STUDIO: Record<string, { studioId: string; style: string; bcp47?: string }> = {
  // Arabic (2M + 2F — 4 distinct studio speakers)
  ar_kareem: {
    studioId: 'Charon',
    style: 'Clear, steady, calm Arabic male car navigation narrator speaking Modern Standard Arabic clearly',
    bcp47: 'ar-SA',
  },
  ar_clartts: {
    studioId: 'Orus',
    style: 'Crisp, classical, authoritative Arabic male broadcast navigator with firm articulation',
    bcp47: 'ar-SA',
  },
  ar_noura: {
    studioId: 'Kore',
    style: 'Warm, natural, calm Arabic female navigation guide with gentle, clear pronunciation',
    bcp47: 'ar-SA',
  },
  ar_dii: {
    studioId: 'Aoede',
    style: 'Bright, articulate, alert Arabic female co-pilot with crisp, confident cadence',
    bcp47: 'ar-SA',
  },
  // German (2M + 2F — 4 distinct studio speakers)
  de_thorsten: {
    studioId: 'Charon',
    style: 'Clear, calm, standard German male highway navigation announcer with steady pacing',
    bcp47: 'de-DE',
  },
  de_karlsson: {
    studioId: 'Fenrir',
    style: 'Deep, resonant, bold German male navigator voice with strong presence',
    bcp47: 'de-DE',
  },
  de_kerstin: {
    studioId: 'Kore',
    style: 'Friendly, clear, balanced German female navigation voice with crisp diction',
    bcp47: 'de-DE',
  },
  de_eva_k: {
    studioId: 'Zephyr',
    style: 'Light, brisk, youthful German female urban driving assistant with bright tone',
    bcp47: 'de-DE',
  },
  // English (2M + 2F — 4 distinct studio speakers)
  en_joe: {
    studioId: 'Fenrir',
    style: 'Warm, deep US English male highway navigator with a steady reassuring voice',
    bcp47: 'en-US',
  },
  en_john: {
    studioId: 'Puck',
    style: 'Articulate, alert, crisp US English male co-pilot with upbeat clarity',
    bcp47: 'en-US',
  },
  en_kristin: {
    studioId: 'Leda',
    style: 'Natural, warm, crisp US English female navigator for clear everyday driving',
    bcp47: 'en-US',
  },
  en_cori: {
    studioId: 'Sulafat',
    style: 'Crisp, smooth British English female navigation guide with calm polished delivery',
    bcp47: 'en-GB',
  },
  // Turkish (2M + 2F — 4 distinct studio speakers)
  tr_fahrettin: {
    studioId: 'Charon',
    style: 'Clear, calm, authoritative Turkish male navigation guide with steady pacing',
    bcp47: 'tr-TR',
  },
  tr_fettah: {
    studioId: 'Algenib',
    style: 'Warm, mature, resonant Turkish male navigator voice with reassuring road tone',
    bcp47: 'tr-TR',
  },
  tr_antalia: {
    studioId: 'Kore',
    style: 'Calm, balanced, clear Turkish female navigation guide with smooth diction',
    bcp47: 'tr-TR',
  },
  tr_ilkiz: {
    studioId: 'Leda',
    style: 'Bright, expressive, alert Turkish female navigator with lively clarity',
    bcp47: 'tr-TR',
  },
};

interface CachedAudio {
  data: string;
  mimeType: string;
}

// Bounded in-memory LRU cache to keep memory low and avoid redundant TTS synthesis calls.
const MAX_CACHE_ENTRIES = 120;
const ttsCache = new Map<string, CachedAudio>();
let liteQuotaCooldownUntil = 0;

function cacheGet(key: string): CachedAudio | undefined {
  const hit = ttsCache.get(key);
  if (!hit) return undefined;
  ttsCache.delete(key);
  ttsCache.set(key, hit);
  return hit;
}

function cacheSet(key: string, value: CachedAudio): void {
  if (ttsCache.has(key)) ttsCache.delete(key);
  ttsCache.set(key, value);
  if (ttsCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = ttsCache.keys().next().value;
    if (oldestKey !== undefined) {
      ttsCache.delete(oldestKey);
    }
  }
}

function parseRetrySeconds(message: string): number | undefined {
  const match = message.match(/retry\s+in\s+(\d+(?:\.\d+)?)s/i);
  if (match) return Math.max(1, Math.ceil(Number(match[1])));
  return undefined;
}

function normalizeLanguageKey(rawLang: unknown): { shortLang: string; bcp47?: string } {
  const cleaned = typeof rawLang === 'string' ? rawLang.trim().replace('_', '-') : 'en';
  const lower = cleaned.toLowerCase();
  const base = lower.split('-')[0];
  if (!LANG_TO_BCP47[base]) {
    return { shortLang: lower };
  }
  const exactKnown = lower === 'en-gb' ? 'en-GB' : LANG_TO_BCP47[base];
  return { shortLang: base, bcp47: exactKnown };
}

const app = express();
app.use(express.json({ limit: '64kb' }));

app.get('/api/tts/voices', (_req, res) => {
  res.json({
    ok: true,
    engine: 'gemini-3.8-flash-lite-tts',
    voices: Object.values(STUDIO_VOICES),
    catalogMap: CATALOG_VOICE_TO_STUDIO,
  });
});

// Same-origin geocoding proxy (avoids browser CORS / ISP / ad-blocker blocks against Photon & Nominatim)
app.get('/api/search', async (req, res) => {
  const providerRaw = String(req.query.provider || 'photon').toLowerCase();
  const provider = providerRaw === 'nominatim' ? 'nominatim' : 'photon';
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const lang = typeof req.query.lang === 'string' ? req.query.lang.trim().toLowerCase() : 'en';
  const limitNum = Math.max(1, Math.min(20, Number.parseInt(String(req.query.limit || '12'), 10) || 12));
  const latNum = req.query.lat !== undefined ? Number.parseFloat(String(req.query.lat)) : NaN;
  const lonNum = req.query.lon !== undefined ? Number.parseFloat(String(req.query.lon)) : NaN;
  const hasNear =
    Number.isFinite(latNum) &&
    Number.isFinite(lonNum) &&
    Math.abs(latNum) <= 90 &&
    Math.abs(lonNum) <= 180;

  if (!q) {
    res.status(400).json({ ok: false, error: 'Missing query parameter q.' });
    return;
  }
  if (q.length > 200) {
    res.status(400).json({ ok: false, error: 'Query too long.' });
    return;
  }

  let upstreamUrl: string;
  if (provider === 'photon') {
    const supportedPhotonLang = ['de', 'en', 'fr'].includes(lang) ? lang : 'en';
    const params = new URLSearchParams({
      q,
      limit: String(limitNum),
      lang: supportedPhotonLang,
    });
    if (hasNear) {
      params.set('lat', latNum.toFixed(5));
      params.set('lon', lonNum.toFixed(5));
    }
    upstreamUrl = `https://photon.komoot.io/api/?${params.toString()}`;
  } else {
    const safeLang = /^[a-z]{2}(?:-[a-z]{2})?$/i.test(lang) ? lang : 'en';
    const params = new URLSearchParams({
      format: 'jsonv2',
      addressdetails: '1',
      q,
      limit: String(Math.min(12, limitNum)),
      'accept-language': safeLang,
    });
    if (hasNear) {
      params.set(
        'viewbox',
        `${(lonNum - 0.5).toFixed(3)},${(latNum + 0.5).toFixed(3)},${(lonNum + 0.5).toFixed(3)},${(latNum - 0.5).toFixed(3)}`
      );
    }
    upstreamUrl = `https://nominatim.openstreetmap.org/search?${params.toString()}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7_000);
  try {
    const upstreamRes = await fetch(upstreamUrl, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'AchourNavigation/1.0 (https://achour-navigation.local)',
      },
    });
    const text = await upstreamRes.text();
    if (!upstreamRes.ok) {
      res.status(upstreamRes.status).json({
        ok: false,
        provider,
        status: upstreamRes.status,
        error: text.slice(0, 240) || upstreamRes.statusText,
      });
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.status(200).send(text);
  } catch (err) {
    const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    console.warn(`[achour-server] /api/search (${provider}) failed:`, msg);
    res.status(502).json({ ok: false, provider, error: msg });
  } finally {
    clearTimeout(timer);
  }
});

app.post('/api/tts', async (req, res) => {
  const body = (req.body || {}) as {
    text?: unknown;
    lang?: unknown;
    voice?: unknown;
  };

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const { shortLang, bcp47: resolvedLang } = normalizeLanguageKey(body.lang);
  const rawVoice = typeof body.voice === 'string' ? body.voice.trim() : '';
  const voiceKey = rawVoice.startsWith('studio:') ? rawVoice.slice(7) : rawVoice;

  if (!text) {
    res.status(400).json({ ok: false, error: 'Missing text to synthesize.' });
    return;
  }
  if (text.length > 400) {
    res.status(400).json({ ok: false, error: 'Text exceeds maximum length (400 characters).' });
    return;
  }

  if (!resolvedLang) {
    res.status(400).json({ ok: false, error: `Unsupported language: ${shortLang}` });
    return;
  }

  const catalogSpec = CATALOG_VOICE_TO_STUDIO[voiceKey];
  const studioId = catalogSpec?.studioId || voiceKey;
  const voiceDef = STUDIO_VOICES[studioId];
  if (!voiceDef) {
    res.status(400).json({ ok: false, error: `Unknown studio voice: ${voiceKey}` });
    return;
  }

  const bcp47 = catalogSpec?.bcp47 || resolvedLang;
  const effectiveStyle = catalogSpec?.style || voiceDef.style;
  const cacheKey = `${voiceKey}::${voiceDef.id}::${bcp47}::${text}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    res.json({
      ok: true,
      audioBase64: cached.data,
      mimeType: cached.mimeType,
      voice: voiceKey,
      studioVoice: voiceDef.id,
      lang: bcp47,
      cached: true,
    });
    return;
  }

  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({
      ok: false,
      error: 'Studio TTS service is not configured on this server.',
    });
    return;
  }

  const synthesizeWithModel = async (modelId: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts') => {
    return audioAi.interactions.create({
      model: modelId,
      input: [
        {
          type: 'text',
          text,
          annotations: [
            {
              type: 'speech_metadata',
              style: effectiveStyle,
            },
          ],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [
          {
            language: bcp47,
            voice: voiceDef.id,
          },
        ],
      },
      store: false,
    });
  };

  const modelsToTry: Array<'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts'> =
    Date.now() < liteQuotaCooldownUntil
      ? ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts']
      : ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];

  let lastErr: unknown = null;
  for (const modelId of modelsToTry) {
    try {
      const interaction = await synthesizeWithModel(modelId);
      const audio = interaction.output_audio;
      if (!audio?.data) {
        lastErr = new Error('TTS model returned no audio data.');
        continue;
      }

      const mimeType = audio.mime_type || 'audio/wav';
      cacheSet(cacheKey, { data: audio.data, mimeType });

      res.json({
        ok: true,
        audioBase64: audio.data,
        mimeType,
        voice: voiceKey,
        studioVoice: voiceDef.id,
        model: modelId,
        lang: bcp47,
        cached: false,
      });
      return;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err || 'TTS request failed');
      const isRateLimit = /429|rate limit|resource_exhausted/i.test(msg);
      if (isRateLimit && modelId === 'gemini-3.8-flash-lite-tts') {
        liteQuotaCooldownUntil = Date.now() + 15 * 60 * 1000;
        continue;
      }
      if (!isRateLimit) {
        break;
      }
    }
  }

  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr || 'TTS request failed');
  const isRateLimit = /429|rate limit|resource_exhausted/i.test(msg);
  const isAuthError = /403|permission_denied|api_key_invalid/i.test(msg);
  const retryAfterSec = parseRetrySeconds(msg);

  if (isRateLimit) {
    res.status(429).json({
      ok: false,
      error: retryAfterSec
        ? `Rate limit reached. Please wait ${retryAfterSec}s and try again.`
        : 'Rate limit reached. Please wait a few seconds and try again.',
      retryAfterSec,
    });
    return;
  }

  if (isAuthError) {
    res.status(403).json({
      ok: false,
      error: 'TTS service authorization failed. Please verify the server configuration.',
    });
    return;
  }

  res.status(502).json({
    ok: false,
    error: `Studio TTS error: ${msg}`,
  });
});

// =====================================================================
// Phase 1 Offline Regional Extraction Endpoints (Read-only & Allowlisted)
// Separates visual map tiles (OpenFreeMap) from search/address/POI/routing
// sources (OpenStreetMap / Geofabrik .osm.pbf). Full Planet is NEVER
// downloaded to the phone.
// =====================================================================
const OFFLINE_ALLOWED_REGION_CATALOG: Record<
  string,
  {
    id: string;
    name: string;
    countryCode: string;
    bbox: [number, number, number, number];
    zoomRange: [number, number];
    geofabrikPbfUrl: string;
  }
> = {
  'de-full': {
    id: 'de-full',
    name: 'Germany (Full)',
    countryCode: 'DE',
    bbox: [5.866, 47.27, 15.042, 55.058],
    zoomRange: [5, 14],
    geofabrikPbfUrl: 'https://download.geofabrik.de/europe/germany-latest.osm.pbf',
  },
  'de-nw': {
    id: 'de-nw',
    name: 'North Rhine-Westphalia (Nordrhein-Westfalen)',
    countryCode: 'DE',
    bbox: [5.866, 50.323, 9.461, 52.531],
    zoomRange: [6, 14],
    geofabrikPbfUrl: 'https://download.geofabrik.de/europe/germany/nordrhein-westfalen-latest.osm.pbf',
  },
  'de-by': {
    id: 'de-by',
    name: 'Bavaria (Bayern)',
    countryCode: 'DE',
    bbox: [8.976, 47.27, 13.84, 50.564],
    zoomRange: [6, 14],
    geofabrikPbfUrl: 'https://download.geofabrik.de/europe/germany/bayern-latest.osm.pbf',
  },
  'de-bw': {
    id: 'de-bw',
    name: 'Baden-Württemberg',
    countryCode: 'DE',
    bbox: [7.511, 47.532, 10.495, 49.791],
    zoomRange: [6, 14],
    geofabrikPbfUrl: 'https://download.geofabrik.de/europe/germany/baden-wuerttemberg-latest.osm.pbf',
  },
  'de-ni': {
    id: 'de-ni',
    name: 'Lower Saxony (Niedersachsen)',
    countryCode: 'DE',
    bbox: [6.654, 51.295, 11.598, 53.894],
    zoomRange: [6, 14],
    geofabrikPbfUrl: 'https://download.geofabrik.de/europe/germany/niedersachsen-latest.osm.pbf',
  },
};

const OFFLINE_ALLOWED_HOSTS = new Set(['tiles.openfreemap.org', 'download.geofabrik.de']);

function serverLonLatToTile(lon: number, lat: number, z: number): { x: number; y: number } {
  const n = Math.pow(2, z);
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n),
  };
}

function serverCountTilesByZoom(
  bbox: [number, number, number, number],
  zoomRange: [number, number]
): { byZoom: Record<number, number>; total: number } {
  const byZoom: Record<number, number> = {};
  let total = 0;
  const [w, s, e, n] = bbox;
  for (let z = zoomRange[0]; z <= zoomRange[1]; z++) {
    const nw = serverLonLatToTile(w, n, z);
    const se = serverLonLatToTile(e, s, z);
    const c = (Math.abs(se.x - nw.x) + 1) * (Math.abs(se.y - nw.y) + 1);
    byZoom[z] = c;
    total += c;
  }
  return { byZoom, total };
}

async function probeAllowlistedUpstream(
  rawUrl: string
): Promise<{ ok: boolean; status?: number; contentLength?: number; lastModified?: string; error?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'Invalid URL' };
  }
  if (parsed.protocol !== 'https:' || !OFFLINE_ALLOWED_HOSTS.has(parsed.hostname)) {
    return { ok: false, error: 'Host not in verified offline source allowlist' };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch(parsed.toString(), { method: 'HEAD', signal: ctrl.signal, redirect: 'manual' });
    const lenHeader = r.headers.get('content-length');
    return {
      ok: r.status >= 200 && r.status < 400,
      status: r.status,
      contentLength: lenHeader ? Number(lenHeader) : undefined,
      lastModified: r.headers.get('last-modified') ?? undefined,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

app.get('/api/offline/sources', (_req, res) => {
  res.json({
    ok: true,
    architecture: 'separated-visual-and-osm-data',
    downloadsPlanetToPhone: false,
    sources: {
      visualMap: {
        provider: 'OpenFreeMap',
        planetTileJsonUrl: 'https://tiles.openfreemap.org/planet',
        officialSiteUrl: 'https://openfreemap.org/',
        githubUrl: 'https://github.com/hyperknot/openfreemap',
        formats: ['pmtiles', 'mbtiles', 'btrfs'],
        extractionMethod: 'Regional bbox extract via `pmtiles extract` on server/desktop; never full planet download on phone.',
      },
      searchAndRouting: {
        provider: 'OpenStreetMap / Geofabrik',
        osmUrl: 'https://www.openstreetmap.org/',
        geofabrikRootUrl: 'https://download.geofabrik.de/',
        planetUrl: 'https://planet.openstreetmap.org/',
        format: 'osm.pbf',
        datasets: ['addresses (addr:*)', 'POIs & commercial services', 'road ways/nodes/relations/turn restrictions'],
      },
    },
    supportedRegionIds: Object.keys(OFFLINE_ALLOWED_REGION_CATALOG),
  });
});

app.get('/api/offline/region-plan', async (req, res) => {
  const regionId = String(req.query.regionId || '').trim();
  const region = OFFLINE_ALLOWED_REGION_CATALOG[regionId];
  if (!region) {
    res.status(400).json({
      ok: false,
      error: `Unsupported regionId. Allowed values: ${Object.keys(OFFLINE_ALLOWED_REGION_CATALOG).join(', ')}`,
    });
    return;
  }

  const counts = serverCountTilesByZoom(region.bbox, region.zoomRange);
  const [visualProbe, osmProbe] = await Promise.all([
    probeAllowlistedUpstream('https://tiles.openfreemap.org/planet'),
    probeAllowlistedUpstream(region.geofabrikPbfUrl),
  ]);

  const bboxStr = region.bbox.map((v) => v.toFixed(4)).join(',');
  const slug = region.id.replace(/[^a-z0-9_-]/gi, '_');
  const pbfFile = region.geofabrikPbfUrl.split('/').pop() || `${slug}-latest.osm.pbf`;

  res.json({
    ok: true,
    region: {
      id: region.id,
      name: region.name,
      countryCode: region.countryCode,
      bbox: region.bbox,
      zoomRange: region.zoomRange,
    },
    coverage: {
      fullCoverageTileCountsByZoom: counts.byZoom,
      totalFullCoverageTiles: counts.total,
      browserTileScrapingComplete: false,
    },
    upstreamChecks: {
      openFreeMapPlanetTileJson: visualProbe,
      geofabrikOsmPbf: osmProbe,
    },
    pipeline: {
      downloadsPlanetToPhone: false,
      serverNativeExtractorsImplemented: false,
      note: 'Phase 1 provides verified source metadata, exact bbox tile counts, and separated extraction plans. Native `.osm.pbf` / Planet PMTiles binary extraction requires installing `pmtiles` and `osmium` CLI tools in a server worker (deferred to next phase).',
      visualMapExtractCmd: `pmtiles extract <openfreemap-planet.pmtiles> ${slug}.pmtiles --bbox=${bboxStr} --minzoom=${region.zoomRange[0]} --maxzoom=${region.zoomRange[1]}`,
      addressesExtractCmd: `osmium tags-filter ${pbfFile} nwr/addr:housenumber nwr/addr:street -o ${slug}-addresses.osm.pbf`,
      poisExtractCmd: `osmium tags-filter ${pbfFile} nwr/amenity nwr/shop nwr/craft nwr/office nwr/healthcare nwr/tourism nwr/leisure nwr/public_transport -o ${slug}-pois.osm.pbf`,
      routingExtractCmd: `osmium tags-filter ${pbfFile} w/highway w/route=ferry r/type=restriction r/type=route -o ${slug}-routing.osm.pbf`,
    },
  });
});

async function startServer() {
  const publicDir = path.join(__dirname, 'public');
  app.use(
    '/tts-runtime',
    express.static(path.join(publicDir, 'tts-runtime'), {
      maxAge: '7d',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
        else if (filePath.endsWith('.js')) res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      },
    })
  );
  app.use(
    '/voice-previews',
    express.static(path.join(publicDir, 'voice-previews'), {
      maxAge: '7d',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.wav')) res.setHeader('Content-Type', 'audio/wav');
      },
    })
  );
  app.get('/voice-previews/:filename', (req, res) => {
    const filename = path.basename(req.params.filename || '');
    const filePath = path.join(publicDir, 'voice-previews', filename);
    if (fs.existsSync(filePath)) {
      res.setHeader('Content-Type', 'audio/wav');
      return res.sendFile(filePath);
    }
    res.status(404).json({ ok: false, error: 'Voice preview not found.' });
  });

  const distDir = path.join(__dirname, 'dist');
  const hasDist = fs.existsSync(distDir) && fs.existsSync(path.join(distDir, 'index.html'));
  if (!isProd && !hasDist) {
    try {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
      console.log('[achour-server] using Vite development middleware');
    } catch (e) {
      console.warn('[achour-server] Vite dev server failed to start, falling back to static dist if available:', e);
      if (hasDist) {
        app.use(express.static(distDir));
        app.get('*', (_req, res) => res.sendFile(path.join(distDir, 'index.html')));
      }
    }
  } else {
    if (!hasDist) {
      console.warn('[achour-server] Production mode or dist missing, attempting to serve static files from dist');
    }
    app.use(express.static(hasDist ? distDir : publicDir));
    app.get('*', (_req, res) => {
      const target = hasDist ? path.join(distDir, 'index.html') : path.join(publicDir, 'index.html');
      if (fs.existsSync(target)) {
        res.sendFile(target);
      } else {
        res.status(404).send('Achour Navigation build missing. Please run npm run build.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[achour-server] listening on http://0.0.0.0:${PORT} (${isProd ? 'prod' : 'dev'})`);
  });
}

startServer().catch((err) => {
  console.error('[achour-server] failed to start:', err);
  process.exit(1);
});
