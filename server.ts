import fs from 'node:fs';
import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import {
  ALLOWED_OFFLINE_REGIONS,
  buildLivePolygonRegionPlan,
  getExtractionJob,
  listExtractedPackages,
  resolveSafePackageFile,
  startExtractionJob,
  verifyExtractedPackageOnDisk,
} from './server/offlinePipeline/pipelineManager.ts';
import {
  discoverLatestOpenFreeMapPlanetPmtiles,
  OPENFREEMAP_FILES_INDEX_URL,
  OPENFREEMAP_TILEJSON_URL,
} from './server/offlinePipeline/openFreeMapDiscovery.ts';
import { searchExtractedOsmSqlite } from './server/offlinePipeline/osmRegionalExtractor.ts';
import {
  computeSqliteRoute,
  verifyRouterConstraintsOnSqlite,
} from './server/offlinePipeline/sqliteRouter.ts';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import {
  getLibrescootCatalog,
  isAllowedLibrescootRedirectUrl,
  readServerMbtilesMetadata,
  readServerMbtilesTileRaw,
  resolveLibrescootDownloadTarget,
  resolveSafeMbtilesPath,
  searchServerLibrescootMbtiles,
} from './server/librescoot/librescootService.ts';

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
// Phase 1 Offline Regional Extraction Endpoints (REAL Execution Pipeline)
// - Visual map: discovers official OpenFreeMap Planet PMTiles via
//   btrfs.openfreemap.com/files.txt and extracts regional `.pmtiles` v3
//   using HTTP Byte-Range requests clipped to Geofabrik `.poly` borders.
// - Search/Address/POI/Routing: downloads real Geofabrik `.osm.pbf`,
//   parses in pure TypeScript, and writes standalone SQLite + FTS5 DB.
// Full Planet (~88 GB) is NEVER downloaded to the phone or server disk.
// =====================================================================
const activeRegionJobs = new Map<string, string>();
const ALLOWED_DOWNLOAD_KINDS = new Set(['pmtiles', 'sqlite', 'manifest', 'poly']);
const DOWNLOAD_CONTENT_TYPES: Record<string, string> = {
  pmtiles: 'application/octet-stream',
  sqlite: 'application/vnd.sqlite3',
  manifest: 'application/json; charset=utf-8',
  poly: 'text/plain; charset=utf-8',
};

app.get('/api/offline/sources', async (req, res) => {
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  try {
    const release = await discoverLatestOpenFreeMapPlanetPmtiles(forceRefresh);
    res.json({
      ok: true,
      architecture: 'separated-visual-and-osm-data',
      downloadsPlanetToPhone: false,
      capabilities: {
        nativePbfParser: true,
        nodeSqliteFts5: true,
        pmtilesRangeExtractor: true,
        polygonBoundaryClipping: true,
        cliBinariesPresent: false,
      },
      sources: {
        visualMap: {
          provider: 'OpenFreeMap',
          discoveryIndexUrl: OPENFREEMAP_FILES_INDEX_URL,
          tileJsonUrl: OPENFREEMAP_TILEJSON_URL,
          tileJsonNote: 'Discovery metadata only — NOT a downloadable PMTiles archive.',
          planetPmtilesUrl: release.planetPmtilesUrl,
          planetMbtilesUrl: release.planetMbtilesUrl,
          version: release.version,
          osmDate: release.osmDate,
          fileSizeBytes: release.fileSizeBytes,
          sha256Expected: release.sha256Expected,
          lastModified: release.lastModified,
          acceptsRanges: release.acceptsRanges,
          pmtilesHeader: release.pmtilesHeader,
          vectorLayers: release.vectorLayers,
          extractionMethod:
            'Pure-Node HTTP Byte-Range extraction from official Planet PMTiles into standalone regional .pmtiles v3 clipped to Geofabrik .poly boundary.',
        },
        searchAndRouting: {
          provider: 'OpenStreetMap / Geofabrik',
          geofabrikRootUrl: 'https://download.geofabrik.de/',
          format: 'osm.pbf -> standalone SQLite + FTS5',
          datasets: [
            'places (city/town/village/suburb/neighbourhood)',
            'addresses (addr:street, addr:place, standalone housenumber, addr:interpolation, associatedStreet/street relations)',
            'POIs & commercial services (nodes, way centroids, relation centers)',
            'road ways/segments (osm_way_id, from/to osm_node_id, maxspeed, oneway, lanes, surface, access, turn:lanes, destination)',
            'turn restrictions (type=restriction) and route relations (type=route)',
          ],
        },
      },
      supportedRegionIds: Object.keys(ALLOWED_OFFLINE_REGIONS),
    });
  } catch (err) {
    res.status(502).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to discover OpenFreeMap release',
    });
  }
});

app.get('/api/offline/region-plan', async (req, res) => {
  const regionId = String(req.query.regionId || '').trim();
  if (!ALLOWED_OFFLINE_REGIONS[regionId]) {
    res.status(400).json({
      ok: false,
      error: `Unsupported regionId. Allowed values: ${Object.keys(ALLOWED_OFFLINE_REGIONS).join(', ')}`,
    });
    return;
  }
  try {
    const plan = await buildLivePolygonRegionPlan(regionId);
    res.json({ ok: true, ...plan });
  } catch (err) {
    res.status(502).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to build live polygon region plan',
    });
  }
});

app.post('/api/offline/extract', (req, res) => {
  const body = (req.body || {}) as {
    regionId?: unknown;
    layers?: unknown;
    visualMinZoom?: unknown;
    visualMaxZoom?: unknown;
    maxVisualTilesCap?: unknown;
    forceDownload?: unknown;
  };
  const regionId = typeof body.regionId === 'string' ? body.regionId.trim() : '';
  const region = ALLOWED_OFFLINE_REGIONS[regionId];
  if (!region) {
    res.status(400).json({
      ok: false,
      error: `Unsupported regionId. Allowed values: ${Object.keys(ALLOWED_OFFLINE_REGIONS).join(', ')}`,
    });
    return;
  }

  const existingJobId = activeRegionJobs.get(regionId);
  if (existingJobId) {
    const existingJob = getExtractionJob(existingJobId);
    if (existingJob && (existingJob.status === 'queued' || existingJob.status === 'running')) {
      res.status(409).json({
        ok: false,
        error: `Extraction already running for region ${regionId}.`,
        job: existingJob,
      });
      return;
    }
    activeRegionJobs.delete(regionId);
  }

  let layers: Array<'visual' | 'osm'> | undefined;
  if (Array.isArray(body.layers)) {
    const valid = body.layers.filter((l): l is 'visual' | 'osm' => l === 'visual' || l === 'osm');
    if (valid.length === 0) {
      res.status(400).json({ ok: false, error: 'layers must include "visual" and/or "osm".' });
      return;
    }
    layers = Array.from(new Set(valid));
  }

  const parseZoom = (val: unknown, fallback: number): number | null => {
    if (val === undefined || val === null || val === '') return fallback;
    const n = Number(val);
    if (!Number.isInteger(n) || n < 0 || n > 15) return null;
    return n;
  };

  const visualMinZoom = parseZoom(body.visualMinZoom, region.zoomRange[0]);
  const visualMaxZoom = parseZoom(body.visualMaxZoom, region.zoomRange[1]);
  if (visualMinZoom === null || visualMaxZoom === null || visualMinZoom > visualMaxZoom) {
    res.status(400).json({ ok: false, error: 'Invalid visualMinZoom / visualMaxZoom range.' });
    return;
  }

  let maxVisualTilesCap: number | undefined;
  if (body.maxVisualTilesCap !== undefined && body.maxVisualTilesCap !== null && body.maxVisualTilesCap !== '') {
    const n = Number(body.maxVisualTilesCap);
    if (!Number.isInteger(n) || n < 1 || n > 500_000) {
      res.status(400).json({ ok: false, error: 'maxVisualTilesCap must be an integer between 1 and 500000.' });
      return;
    }
    maxVisualTilesCap = n;
  }

  const job = startExtractionJob({
    regionId,
    layers,
    visualMinZoom,
    visualMaxZoom,
    maxVisualTilesCap,
    forceDownload: body.forceDownload === true,
  });
  activeRegionJobs.set(regionId, job.jobId);
  res.status(202).json({ ok: true, job });
});

app.get('/api/offline/jobs/active/:regionId', (req, res) => {
  const regionId = String(req.params.regionId || '').trim();
  if (!ALLOWED_OFFLINE_REGIONS[regionId]) {
    res.status(400).json({ ok: false, error: 'Unsupported regionId.' });
    return;
  }
  const jobId = activeRegionJobs.get(regionId);
  const job = jobId ? getExtractionJob(jobId) : undefined;
  if (!job || (job.status !== 'queued' && job.status !== 'running')) {
    if (jobId) activeRegionJobs.delete(regionId);
    res.json({ ok: true, job: null });
    return;
  }
  res.json({ ok: true, job });
});

app.get('/api/offline/jobs/:jobId', (req, res) => {
  const jobId = String(req.params.jobId || '').trim();
  if (!/^job-[a-z0-9-]+$/i.test(jobId)) {
    res.status(400).json({ ok: false, error: 'Invalid jobId format.' });
    return;
  }
  const job = getExtractionJob(jobId);
  if (!job) {
    res.status(404).json({ ok: false, error: 'Job not found.' });
    return;
  }
  res.json({ ok: true, job });
});

app.get('/api/offline/packages', (_req, res) => {
  res.json({ ok: true, packages: listExtractedPackages() });
});

app.get('/api/offline/packages/:regionId/verify', async (req, res) => {
  const regionId = String(req.params.regionId || '').trim();
  if (!ALLOWED_OFFLINE_REGIONS[regionId]) {
    res.status(400).json({ ok: false, error: 'Unsupported regionId.' });
    return;
  }
  try {
    const report = await verifyExtractedPackageOnDisk(regionId);
    res.json(report);
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Package verification failed',
    });
  }
});

app.get('/api/offline/packages/:regionId/search', (req, res) => {
  const regionId = String(req.params.regionId || '').trim();
  if (!ALLOWED_OFFLINE_REGIONS[regionId]) {
    res.status(400).json({ ok: false, error: 'Unsupported regionId.' });
    return;
  }
  const q = String(req.query.q || '').trim();
  if (!q || q.length > 120) {
    res.status(400).json({ ok: false, error: 'Query parameter q must be between 1 and 120 characters.' });
    return;
  }
  const rawType = String(req.query.type || 'all').trim();
  const type = rawType === 'address' || rawType === 'poi' ? rawType : 'all';
  const rawLimit = Number(req.query.limit ?? 15);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.floor(rawLimit))) : 15;

  const sqlitePath = resolveSafePackageFile(regionId, 'sqlite');
  if (!sqlitePath) {
    res.status(404).json({ ok: false, error: `No extracted SQLite database found for region ${regionId}.` });
    return;
  }

  try {
    const results = searchExtractedOsmSqlite({ sqliteDbPath: sqlitePath, query: q, type, limit });
    res.json({ ok: true, regionId, query: q, type, count: results.length, results });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Offline SQLite search failed',
    });
  }
});

app.get('/api/offline/packages/:regionId/route', (req, res) => {
  const regionId = String(req.params.regionId || '').trim();
  if (!ALLOWED_OFFLINE_REGIONS[regionId]) {
    res.status(400).json({ ok: false, error: 'Unsupported regionId.' });
    return;
  }
  const fromLat = Number(req.query.fromLat);
  const fromLon = Number(req.query.fromLon);
  const toLat = Number(req.query.toLat);
  const toLon = Number(req.query.toLon);
  if (
    !Number.isFinite(fromLat) || !Number.isFinite(fromLon) ||
    !Number.isFinite(toLat) || !Number.isFinite(toLon) ||
    Math.abs(fromLat) > 90 || Math.abs(toLat) > 90 ||
    Math.abs(fromLon) > 180 || Math.abs(toLon) > 180
  ) {
    res.status(400).json({ ok: false, error: 'Valid numeric fromLat, fromLon, toLat, toLon are required.' });
    return;
  }
  const sqlitePath = resolveSafePackageFile(regionId, 'sqlite');
  if (!sqlitePath) {
    res.status(404).json({ ok: false, error: `No extracted SQLite database found for region ${regionId}.` });
    return;
  }
  try {
    const result = computeSqliteRoute({
      sqliteDbPath: sqlitePath,
      originLat: fromLat,
      originLon: fromLon,
      destLat: toLat,
      destLon: toLon,
    });
    res.status(result.ok ? 200 : 404).json(result);
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Offline SQLite routing failed',
    });
  }
});

app.get('/api/offline/packages/:regionId/verify-routing', (req, res) => {
  const regionId = String(req.params.regionId || '').trim();
  if (!ALLOWED_OFFLINE_REGIONS[regionId]) {
    res.status(400).json({ ok: false, error: 'Unsupported regionId.' });
    return;
  }
  const sqlitePath = resolveSafePackageFile(regionId, 'sqlite');
  if (!sqlitePath) {
    res.status(404).json({ ok: false, error: `No extracted SQLite database found for region ${regionId}.` });
    return;
  }
  try {
    const report = verifyRouterConstraintsOnSqlite(sqlitePath);
    res.json({ ok: report.onewayTest.passed && report.restrictionTest.passed, regionId, ...report });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Routing constraint verification failed',
    });
  }
});

app.get('/api/offline/packages/:regionId/download/:kind', (req, res) => {
  const regionId = String(req.params.regionId || '').trim();
  const kind = String(req.params.kind || '').trim();
  if (!ALLOWED_OFFLINE_REGIONS[regionId]) {
    res.status(400).json({ ok: false, error: 'Unsupported regionId.' });
    return;
  }
  if (!ALLOWED_DOWNLOAD_KINDS.has(kind)) {
    res.status(400).json({ ok: false, error: 'Unsupported download kind.' });
    return;
  }
  const filePath = resolveSafePackageFile(regionId, kind as 'pmtiles' | 'sqlite' | 'manifest' | 'poly');
  if (!filePath) {
    res.status(404).json({ ok: false, error: `File ${kind} not found for region ${regionId}.` });
    return;
  }
  const fileName = path.basename(filePath);
  res.setHeader('Content-Type', DOWNLOAD_CONTENT_TYPES[kind] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(
    filePath,
    { acceptRanges: true, etag: true, lastModified: true, cacheControl: true, maxAge: 3600_000 },
    (err) => {
      if (err && !res.headersSent) {
        res.status(500).json({ ok: false, error: 'Failed to stream extracted package file.' });
      }
    }
  );
});

// ============================================================================
// Librescoot OSM Tiles (.mbtiles) Catalog, Resumable Range Proxy & Local APIs
// ============================================================================
app.get('/api/librescoot/catalog', async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const catalog = await getLibrescootCatalog(forceRefresh);
    res.json(catalog);
  } catch (err) {
    res.status(502).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to fetch Librescoot catalog.',
    });
  }
});

app.get('/api/librescoot/proxy/:regionId', async (req, res) => {
  const regionId = String(req.params.regionId || '').trim();
  const target = await resolveLibrescootDownloadTarget(regionId).catch(() => null);
  if (!target || !target.available || !target.assetName || !target.downloadUrl) {
    res.status(404).json({ ok: false, error: 'Librescoot MBTiles asset unavailable for this region.' });
    return;
  }

  if (target.sha256) {
    res.setHeader('X-Librescoot-Sha256', target.sha256);
  }
  if (target.releaseTag) {
    res.setHeader('X-Librescoot-Release', target.releaseTag);
  }
  if (target.fileSizeBytes) {
    res.setHeader('X-Librescoot-Size', String(target.fileSizeBytes));
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // 1. Serve instantaneously from server-cached `.mbtiles` if already present
  const localPath = resolveSafeMbtilesPath(target.assetName);
  if (localPath) {
    res.setHeader('Content-Type', 'application/vnd.sqlite3');
    res.setHeader('X-Librescoot-Source', 'server-cache');
    res.sendFile(
      localPath,
      { acceptRanges: true, etag: true, lastModified: true, cacheControl: true, maxAge: 3600_000 },
      (err) => {
        if (err && !res.headersSent) {
          res.status(500).json({ ok: false, error: 'Failed to stream cached MBTiles file.' });
        }
      }
    );
    return;
  }

  // 2. Otherwise stream with HTTP Range pass-through from official GitHub Release CDN
  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
  const validRange = /^bytes=\d*-\d*$/i.test(rangeHeader) ? rangeHeader : '';

  const abortCtrl = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) abortCtrl.abort();
  };
  req.on('close', onClose);

  try {
    let currentUrl = target.downloadUrl;
    let upstream: Response | null = null;
    for (let hops = 0; hops < 5; hops++) {
      if (!isAllowedLibrescootRedirectUrl(currentUrl)) {
        res.status(502).json({ ok: false, error: 'Blocked disallowed redirect target.' });
        return;
      }
      const headers: Record<string, string> = {
        'User-Agent': 'AchourNavigation/1.0',
      };
      if (validRange) headers.Range = validRange;
      const resp = await fetch(currentUrl, {
        headers,
        redirect: 'manual',
        signal: abortCtrl.signal,
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) {
          res.status(502).json({ ok: false, error: 'Redirect missing Location header.' });
          return;
        }
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      upstream = resp;
      break;
    }

    if (!upstream || (!upstream.ok && upstream.status !== 206)) {
      res.status(upstream?.status === 416 ? 416 : 502).json({
        ok: false,
        error: `Upstream Librescoot download failed with status ${upstream?.status ?? 'unknown'}.`,
      });
      return;
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', 'application/vnd.sqlite3');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Librescoot-Source', 'github-release');
    for (const h of ['content-length', 'content-range', 'etag', 'last-modified']) {
      const val = upstream.headers.get(h);
      if (val) res.setHeader(h, val);
    }

    if (!upstream.body) {
      res.end();
      return;
    }
    const nodeStream = Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream);
    nodeStream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    nodeStream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Proxy download failed.',
      });
    }
  } finally {
    req.off('close', onClose);
  }
});

app.get('/api/librescoot/local/:regionId/metadata', async (req, res) => {
  const regionId = String(req.params.regionId || '').trim();
  const target = await resolveLibrescootDownloadTarget(regionId).catch(() => null);
  if (!target || !target.assetName) {
    res.status(404).json({ ok: false, error: 'Region not found.' });
    return;
  }
  const meta = readServerMbtilesMetadata(target.assetName);
  if (!meta) {
    res.status(404).json({ ok: false, error: 'MBTiles file is not cached on server.' });
    return;
  }
  res.json({ ok: true, regionId, assetName: target.assetName, metadata: meta });
});

app.get('/api/librescoot/local/:regionId/tile/:z/:x/:y.pbf', async (req, res) => {
  const regionId = String(req.params.regionId || '').trim();
  const z = Number(req.params.z);
  const x = Number(req.params.x);
  const y = Number(req.params.y);
  const target = await resolveLibrescootDownloadTarget(regionId).catch(() => null);
  if (!target || !target.assetName) {
    res.status(404).end();
    return;
  }
  const raw = readServerMbtilesTileRaw(target.assetName, z, x, y);
  if (!raw || raw.byteLength === 0) {
    res.status(404).end();
    return;
  }
  try {
    const isGzip = raw.byteLength >= 2 && raw[0] === 0x1f && raw[1] === 0x8b;
    const out = isGzip ? zlib.gunzipSync(raw) : Buffer.from(raw);
    res.setHeader('Content-Type', 'application/x-protobuf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(out);
  } catch {
    res.status(500).end();
  }
});

app.get('/api/librescoot/local/:regionId/search', async (req, res) => {
  const regionId = String(req.params.regionId || '').trim();
  const q = String(req.query.q || '').trim();
  if (!q || q.length > 120) {
    res.status(400).json({ ok: false, error: 'Query parameter q must be 1..120 characters.' });
    return;
  }
  const rawLimit = Number(req.query.limit ?? 15);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.floor(rawLimit))) : 15;
  const target = await resolveLibrescootDownloadTarget(regionId).catch(() => null);
  if (!target || !target.assetName || !resolveSafeMbtilesPath(target.assetName)) {
    res.status(404).json({ ok: false, error: 'MBTiles file is not cached on server.' });
    return;
  }
  try {
    const results = searchServerLibrescootMbtiles(target.assetName, q, limit);
    res.json({ ok: true, regionId, query: q, count: results.length, results });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Server MBTiles search failed.',
    });
  }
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
