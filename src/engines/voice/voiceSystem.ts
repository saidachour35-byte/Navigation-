import { Capacitor, registerPlugin } from '@capacitor/core';
import { ManeuverType, SupportedLanguage } from '../../types/navigation';
import { formatVoicePhrase, normalizeTtsText } from '../../i18n/translations';

export type VoiceGender = 'male' | 'female';
export type VoiceEngineKind = 'studio-tts' | 'android-native' | 'web-speech' | 'preview-wav' | 'none';

export interface VoiceProfile {
  id: string;
  lang: SupportedLanguage;
  locale: string;
  gender: VoiceGender;
  voiceSlot: 0 | 1;
  studioVoiceId: string;
  displayName: string;
  nativeName: string;
  subtitle: Record<SupportedLanguage, string>;
  previewUrl: string;
  sizeMb: number;
  license: string;
  nonCommercial?: boolean;
  stripPunctuation?: boolean;
  engineType: 'studio-tts';
}

export interface SpeakResult {
  ok: boolean;
  engine: VoiceEngineKind;
  previewSource?: 'offline-pack' | 'studio-tts' | 'native' | 'web-speech';
  error?: string;
}

export interface VoiceDownloadProgress {
  percent: number;
  loadedBytes: number;
  totalBytes: number;
}

interface NativeTtsPluginInterface {
  speak(options: {
    text: string;
    lang: string;
    rate?: number;
    pitch?: number;
    volume?: number;
    voiceName?: string;
    voiceGender?: VoiceGender;
    voiceSlot?: number;
  }): Promise<{ ok: boolean; error?: string }>;
  stop(): Promise<void>;
}

const AchourTts = registerPlugin<NativeTtsPluginInterface>('AchourTts');

const TTS_AUDIO_CACHE = 'achour-tts-audio-v3';
const MEMORY_CACHE_MAX = 32;

/**
 * Unified 16-Voice Navigation Catalog (4 languages × 4 genuinely distinct neural voices: 2M + 2F).
 * Every catalog ID maps 1-to-1 to a distinct Studio TTS speaker on `/api/tts`,
 * pre-rendered navigation sample `/voice-previews/<id>.wav`, and offline phrase pack.
 */
export const VOICES_CATALOG: VoiceProfile[] = [
  // ===================== ARABIC (ar: 2 Male + 2 Female) =====================
  {
    id: 'ar_kareem',
    lang: 'ar',
    locale: 'ar-JO',
    gender: 'male',
    voiceSlot: 0,
    studioVoiceId: 'Charon',
    displayName: 'Kareem',
    nativeName: 'كريم (Kareem)',
    subtitle: {
      ar: 'صوت رجالي عميق وهادئ للإرشاد اليومي (Charon)',
      de: 'Tiefe, ruhige arabische Männerstimme (Charon)',
      en: 'Deep, steady Arabic male narrator (Charon)',
      tr: 'Derin, sakin Arapça erkek sesi (Charon)',
    },
    previewUrl: '/voice-previews/ar_kareem.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
  {
    id: 'ar_clartts',
    lang: 'ar',
    locale: 'ar-SA',
    gender: 'male',
    voiceSlot: 1,
    studioVoiceId: 'Orus',
    displayName: 'Tariq (ClarTTS)',
    nativeName: 'طارق (Tariq)',
    subtitle: {
      ar: 'نبرة رجالية رصينة واضحة النطق للطرق السريعة (Orus)',
      de: 'Präzise, markante arabische Männerstimme (Orus)',
      en: 'Crisp, articulate Arabic male voice (Orus)',
      tr: 'Net, vurgulu Arapça erkek sesi (Orus)',
    },
    previewUrl: '/voice-previews/ar_clartts.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
  {
    id: 'ar_noura',
    lang: 'ar',
    locale: 'ar-AE',
    gender: 'female',
    voiceSlot: 0,
    studioVoiceId: 'Kore',
    displayName: 'Noura',
    nativeName: 'نورة (Noura)',
    subtitle: {
      ar: 'صوت نسائي دافئ ومتزن للقيادة داخل المدن (Kore)',
      de: 'Warme, natürliche arabische Frauenstimme (Kore)',
      en: 'Warm, natural Arabic female voice (Kore)',
      tr: 'Sıcak, doğal Arapça kadın sesi (Kore)',
    },
    previewUrl: '/voice-previews/ar_noura.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
  {
    id: 'ar_dii',
    lang: 'ar',
    locale: 'ar-SA',
    gender: 'female',
    voiceSlot: 1,
    studioVoiceId: 'Aoede',
    displayName: 'Salma',
    nativeName: 'سلمى (Salma)',
    subtitle: {
      ar: 'صوت نسائي مشرق وعالي الوضوح (Aoede)',
      de: 'Helle, sehr deutliche arabische Frauenstimme (Aoede)',
      en: 'Bright, expressive Arabic female voice (Aoede)',
      tr: 'Canlı, net Arapça kadın sesi (Aoede)',
    },
    previewUrl: '/voice-previews/ar_dii.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },

  // ===================== GERMAN (de: 2 Male + 2 Female) =====================
  {
    id: 'de_thorsten',
    lang: 'de',
    locale: 'de-DE',
    gender: 'male',
    voiceSlot: 0,
    studioVoiceId: 'Charon',
    displayName: 'Thorsten',
    nativeName: 'Thorsten',
    subtitle: {
      ar: 'صوت ألماني رجالي قياسي عميق وهادئ (Charon)',
      de: 'Klare, ruhige Standard-Männerstimme (Charon)',
      en: 'Clear, calm German male voice (Charon)',
      tr: 'Net, sakin Almanca erkek sesi (Charon)',
    },
    previewUrl: '/voice-previews/de_thorsten.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
  {
    id: 'de_karlsson',
    lang: 'de',
    locale: 'de-DE',
    gender: 'male',
    voiceSlot: 1,
    studioVoiceId: 'Fenrir',
    displayName: 'Karlsson',
    nativeName: 'Karlsson',
    subtitle: {
      ar: 'صوت ألماني رجالي قوي وحازم للقيادة (Fenrir)',
      de: 'Kraftvolle, markante Männerstimme (Fenrir)',
      en: 'Energetic, resonant German male voice (Fenrir)',
      tr: 'Güçlü, dinamik Almanca erkek sesi (Fenrir)',
    },
    previewUrl: '/voice-previews/de_karlsson.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
  {
    id: 'de_kerstin',
    lang: 'de',
    locale: 'de-DE',
    gender: 'female',
    voiceSlot: 0,
    studioVoiceId: 'Kore',
    displayName: 'Kerstin',
    nativeName: 'Kerstin',
    subtitle: {
      ar: 'صوت ألماني نسائي متزن وواضح (Kore)',
      de: 'Freundliche, klare Frauenstimme (Kore)',
      en: 'Friendly, crisp German female voice (Kore)',
      tr: 'Samimi, net Almanca kadın sesi (Kore)',
    },
    previewUrl: '/voice-previews/de_kerstin.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
  {
    id: 'de_eva_k',
    lang: 'de',
    locale: 'de-DE',
    gender: 'female',
    voiceSlot: 1,
    studioVoiceId: 'Zephyr',
    displayName: 'Eva K.',
    nativeName: 'Eva K.',
    subtitle: {
      ar: 'صوت ألماني نسائي ناعم وسريع الاستجابة (Zephyr)',
      de: 'Leichte, moderne Frauenstimme (Zephyr)',
      en: 'Light, modern German female voice (Zephyr)',
      tr: 'Akıcı, modern Almanca kadın sesi (Zephyr)',
    },
    previewUrl: '/voice-previews/de_eva_k.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },

  // ===================== ENGLISH (en: 2 Male + 2 Female) =====================
  {
    id: 'en_joe',
    lang: 'en',
    locale: 'en-US',
    gender: 'male',
    voiceSlot: 0,
    studioVoiceId: 'Fenrir',
    displayName: 'Joe (US)',
    nativeName: 'Joe (US)',
    subtitle: {
      ar: 'صوت إنجليزي أمريكي رجالي عميق وواضح (Fenrir)',
      de: 'Tiefe, dynamische US-Männerstimme (Fenrir)',
      en: 'Rich, confident US male narrator (Fenrir)',
      tr: 'Derin, güçlü ABD erkek sesi (Fenrir)',
    },
    previewUrl: '/voice-previews/en_joe.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
  {
    id: 'en_john',
    lang: 'en',
    locale: 'en-US',
    gender: 'male',
    voiceSlot: 1,
    studioVoiceId: 'Puck',
    displayName: 'John (US)',
    nativeName: 'John (US)',
    subtitle: {
      ar: 'صوت إنجليزي أمريكي رجالي حيوي وسريع الوضوح (Puck)',
      de: 'Lebhafte, deutliche US-Männerstimme (Puck)',
      en: 'Upbeat, crisp US male voice (Puck)',
      tr: 'Canlı, anlaşılır ABD erkek sesi (Puck)',
    },
    previewUrl: '/voice-previews/en_john.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
  {
    id: 'en_kristin',
    lang: 'en',
    locale: 'en-US',
    gender: 'female',
    voiceSlot: 0,
    studioVoiceId: 'Leda',
    displayName: 'Kristin (US)',
    nativeName: 'Kristin (US)',
    subtitle: {
      ar: 'صوت إنجليزي نسائي طبيعي ومريح (Leda)',
      de: 'Natürliche, sanfte Frauenstimme (Leda)',
      en: 'Natural, composed female voice (Leda)',
      tr: 'Doğal, yumuşak İngilizce kadın sesi (Leda)',
    },
    previewUrl: '/voice-previews/en_kristin.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
  {
    id: 'en_cori',
    lang: 'en',
    locale: 'en-GB',
    gender: 'female',
    voiceSlot: 1,
    studioVoiceId: 'Sulafat',
    displayName: 'Cori (UK)',
    nativeName: 'Cori (UK)',
    subtitle: {
      ar: 'صوت إنجليزي نسائي واضح ودافئ (Sulafat)',
      de: 'Warme, ausdrucksstarke Frauenstimme (Sulafat)',
      en: 'Warm, articulate female navigator (Sulafat)',
      tr: 'Sıcak, net İngilizce kadın sesi (Sulafat)',
    },
    previewUrl: '/voice-previews/en_cori.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },

  // ===================== TURKISH (tr: 2 Male + 2 Female) =====================
  {
    id: 'tr_fahrettin',
    lang: 'tr',
    locale: 'tr-TR',
    gender: 'male',
    voiceSlot: 0,
    studioVoiceId: 'Charon',
    displayName: 'Fahrettin',
    nativeName: 'Fahrettin',
    subtitle: {
      ar: 'صوت تركي رجالي واضح وهادئ للملاحة (Charon)',
      de: 'Klare, ruhige türkische Männerstimme (Charon)',
      en: 'Clear, calm Turkish male navigator (Charon)',
      tr: 'Net, sakin Türkçe erkek sesi (Charon)',
    },
    previewUrl: '/voice-previews/tr_fahrettin.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
  {
    id: 'tr_fettah',
    lang: 'tr',
    locale: 'tr-TR',
    gender: 'male',
    voiceSlot: 1,
    studioVoiceId: 'Algenib',
    displayName: 'Fettah',
    nativeName: 'Fettah',
    subtitle: {
      ar: 'صوت تركي رجالي عميق ورصين (Algenib)',
      de: 'Kräftige türkische Männerstimme (Algenib)',
      en: 'Gravelly, authoritative Turkish male voice (Algenib)',
      tr: 'Tok ve güçlü Türkçe erkek sesi (Algenib)',
    },
    previewUrl: '/voice-previews/tr_fettah.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
  {
    id: 'tr_antalia',
    lang: 'tr',
    locale: 'tr-TR',
    gender: 'female',
    voiceSlot: 0,
    studioVoiceId: 'Kore',
    displayName: 'Antalia',
    nativeName: 'Antalia',
    subtitle: {
      ar: 'صوت تركي نسائي هادئ ودقيق النطق (Kore)',
      de: 'Ruhige, deutliche türkische Frauenstimme (Kore)',
      en: 'Calm, firm Turkish female voice (Kore)',
      tr: 'Sakin, akıcı Türkçe kadın sesi (Kore)',
    },
    previewUrl: '/voice-previews/tr_antalia.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
  {
    id: 'tr_ilkiz',
    lang: 'tr',
    locale: 'tr-TR',
    gender: 'female',
    voiceSlot: 1,
    studioVoiceId: 'Leda',
    displayName: 'İlkiz',
    nativeName: 'İlkiz',
    subtitle: {
      ar: 'صوت تركي نسائي مشرق وسلس (Leda)',
      de: 'Helle, flüssige türkische Frauenstimme (Leda)',
      en: 'Bright, natural Turkish female voice (Leda)',
      tr: 'Canlı, doğal Türkçe kadın sesi (Leda)',
    },
    previewUrl: '/voice-previews/tr_ilkiz.wav?v=3',
    sizeMb: 2.2,
    license: 'Studio Neural',
    engineType: 'studio-tts',
  },
];

export const DEFAULT_VOICE_ID = 'de_thorsten';

const DEFAULT_VOICE_BY_LANG: Record<SupportedLanguage, string> = {
  ar: 'ar_kareem',
  de: 'de_thorsten',
  en: 'en_joe',
  tr: 'tr_fahrettin',
};

const DEFAULT_FEMALE_BY_LANG: Record<SupportedLanguage, string> = {
  ar: 'ar_noura',
  de: 'de_kerstin',
  en: 'en_kristin',
  tr: 'tr_antalia',
};

export function getDefaultVoiceForLanguage(lang: SupportedLanguage): string {
  return DEFAULT_VOICE_BY_LANG[lang] ?? DEFAULT_VOICE_ID;
}

export function getVoicesForLanguage(lang: SupportedLanguage): VoiceProfile[] {
  return VOICES_CATALOG.filter((v) => v.lang === lang);
}

export function getVoiceById(voiceId?: string | null): VoiceProfile | undefined {
  if (!voiceId) return undefined;
  return VOICES_CATALOG.find((v) => v.id === voiceId);
}

export function sanitizeStoredVoiceId(
  voiceId?: string | null,
  lang: SupportedLanguage = 'de'
): string {
  if (!voiceId) return getDefaultVoiceForLanguage(lang);
  if (VOICES_CATALOG.some((v) => v.id === voiceId)) return voiceId;

  if (voiceId.startsWith('piper:')) {
    if (voiceId.includes('ar_JO-kareem')) return 'ar_kareem';
    if (voiceId.includes('clartts')) return 'ar_clartts';
    if (voiceId.includes('thorsten')) return 'de_thorsten';
    if (voiceId.includes('karlsson')) return 'de_karlsson';
    if (voiceId.includes('kerstin')) return 'de_kerstin';
    if (voiceId.includes('eva_k')) return 'de_eva_k';
    if (voiceId.includes('joe')) return 'en_joe';
    if (voiceId.includes('john')) return 'en_john';
    if (voiceId.includes('kristin')) return 'en_kristin';
    if (voiceId.includes('cori')) return 'en_cori';
    if (voiceId.includes('fahrettin')) return 'tr_fahrettin';
    if (voiceId.includes('fettah')) return 'tr_fettah';
    if (
      voiceId.includes('amy') ||
      voiceId.includes('lessac') ||
      voiceId.includes('kathleen') ||
      voiceId.includes('alba') ||
      voiceId.includes('ramona')
    ) {
      return DEFAULT_FEMALE_BY_LANG[lang];
    }
    return getDefaultVoiceForLanguage(lang);
  }

  const bare = voiceId.startsWith('studio:') ? voiceId.slice(7) : voiceId;
  const studioMatch = VOICES_CATALOG.find((v) => v.lang === lang && v.studioVoiceId === bare);
  if (studioMatch) return studioMatch.id;

  const legacyFemale = ['Kore', 'Zephyr', 'Aoede', 'Leda', 'Sulafat'];
  if (legacyFemale.includes(bare)) {
    return DEFAULT_FEMALE_BY_LANG[lang];
  }

  return getDefaultVoiceForLanguage(lang);
}

export function getVoiceDisplayName(profile: VoiceProfile, lang: SupportedLanguage): string {
  return lang === 'ar' ? profile.nativeName : profile.displayName;
}

export function getPreviewPhrase(lang: SupportedLanguage): string {
  switch (lang) {
    case 'ar':
      return 'بعد مِئَتَي مِتر، انعطف يساراً، ثم تابع السير على الطريق.';
    case 'de':
      return 'In 200 Metern biegen Sie links ab. Folgen Sie anschließend der Straße.';
    case 'tr':
      return '200 metre sonra sola dönün, ardından Atatürk Caddesi boyunca devam edin.';
    case 'en':
    default:
      return 'In 200 meters, turn left, then continue along Main Street.';
  }
}

function hasNativeTts(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('AchourTts');
  } catch {
    return false;
  }
}

// --- Web Audio API context & unlock ---
let sharedAudioCtx: AudioContext | null = null;
let activeSourceNode: AudioBufferSourceNode | null = null;
let activeHtmlAudio: HTMLAudioElement | null = null;
let activeObjectUrl: string | null = null;
let activeFetchController: AbortController | null = null;
let playbackGeneration = 0;

function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') return sharedAudioCtx;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    sharedAudioCtx = new Ctor();
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function unlockAudioPlayback(): void {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const buf = ctx.createBuffer(1, 1, 22050);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    // ignore unlock failures in restricted contexts
  }
}

function stopActivePlaybackOnly(): void {
  playbackGeneration += 1;
  if (activeFetchController) {
    try {
      activeFetchController.abort();
    } catch {
      // ignore
    }
    activeFetchController = null;
  }
  if (activeSourceNode) {
    try {
      activeSourceNode.onended = null;
      activeSourceNode.stop();
      activeSourceNode.disconnect();
    } catch {
      // ignore
    }
    activeSourceNode = null;
  }
  if (activeHtmlAudio) {
    try {
      activeHtmlAudio.onended = null;
      activeHtmlAudio.onerror = null;
      activeHtmlAudio.pause();
      activeHtmlAudio.removeAttribute('src');
      activeHtmlAudio.load();
    } catch {
      // ignore
    }
    activeHtmlAudio = null;
  }
  if (activeObjectUrl) {
    try {
      URL.revokeObjectURL(activeObjectUrl);
    } catch {
      // ignore
    }
    activeObjectUrl = null;
  }
}

async function playArrayBufferAudio(
  wavBytes: ArrayBuffer,
  volume: number,
  engine: VoiceEngineKind,
  previewSource: SpeakResult['previewSource'],
  expectedGen?: number
): Promise<SpeakResult> {
  if (expectedGen !== undefined && playbackGeneration !== expectedGen) {
    return { ok: true, engine, previewSource };
  }
  const gen = expectedGen ?? playbackGeneration + 1;
  if (expectedGen === undefined) {
    stopActivePlaybackOnly();
    playbackGeneration = gen;
  }
  const clampedVol = Math.max(0, Math.min(1, volume));

  const ctx = getOrCreateAudioContext();
  if (ctx) {
    try {
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      if (playbackGeneration !== gen) {
        return { ok: true, engine, previewSource };
      }
      const copy = wavBytes.slice(0);
      const audioBuf = await ctx.decodeAudioData(copy);
      if (playbackGeneration !== gen) {
        return { ok: true, engine, previewSource };
      }
      return await new Promise<SpeakResult>((resolve) => {
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = audioBuf;
        gain.gain.value = clampedVol;
        source.connect(gain);
        gain.connect(ctx.destination);
        activeSourceNode = source;
        let settled = false;
        const finish = (ok: boolean, error?: string) => {
          if (settled) return;
          settled = true;
          if (activeSourceNode === source) activeSourceNode = null;
          try {
            gain.disconnect();
          } catch {
            // ignore
          }
          resolve({ ok, engine, previewSource, error });
        };
        source.onended = () => finish(true);
        source.start(0);
      });
    } catch {
      // Fall back to HTMLAudioElement below
    }
  }

  if (playbackGeneration !== gen) {
    return { ok: true, engine, previewSource };
  }

  const blob = new Blob([wavBytes], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  activeObjectUrl = url;
  return new Promise<SpeakResult>((resolve) => {
    const audio = new Audio(url);
    audio.volume = clampedVol;
    activeHtmlAudio = audio;
    let settled = false;
    const done = (ok: boolean, error?: string) => {
      if (settled) return;
      settled = true;
      if (activeHtmlAudio === audio) activeHtmlAudio = null;
      if (activeObjectUrl === url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
        activeObjectUrl = null;
      }
      resolve({ ok, engine, previewSource, error });
    };
    audio.onended = () => done(true);
    audio.onerror = () => done(false, 'Audio playback failed.');
    const p = audio.play();
    if (p && typeof p.catch === 'function') {
      p.catch((err) => done(false, err instanceof Error ? err.message : 'Audio blocked.'));
    }
  });
}

// --- CacheStorage + Bounded Memory LRU for Studio TTS Audio ---
const memoryAudioCache = new Map<string, ArrayBuffer>();

function setMemoryCachedAudio(key: string, bytes: ArrayBuffer): void {
  if (memoryAudioCache.has(key)) memoryAudioCache.delete(key);
  memoryAudioCache.set(key, bytes);
  if (memoryAudioCache.size > MEMORY_CACHE_MAX) {
    const oldest = memoryAudioCache.keys().next().value;
    if (oldest) memoryAudioCache.delete(oldest);
  }
}

function fnv1aHash(str: string): string {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function buildPhraseCacheUrl(voiceId: string, cleanText: string): string {
  return `/__tts_cache__/${voiceId}/${fnv1aHash(cleanText)}.wav`;
}

function buildOfflineManifestUrl(voiceId: string): string {
  return `/__tts_manifest__/${voiceId}.json`;
}

function isValidWavBytes(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 48) return false;
  const view = new Uint8Array(buf, 0, 12);
  // RIFF .... WAVE
  return (
    view[0] === 0x52 &&
    view[1] === 0x49 &&
    view[2] === 0x46 &&
    view[3] === 0x46 &&
    view[8] === 0x57 &&
    view[9] === 0x41 &&
    view[10] === 0x56 &&
    view[11] === 0x45
  );
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function readCachedPhraseWav(voiceId: string, cleanText: string): Promise<ArrayBuffer | null> {
  const cacheUrl = buildPhraseCacheUrl(voiceId, cleanText);
  const mem = memoryAudioCache.get(cacheUrl);
  if (mem && isValidWavBytes(mem)) {
    setMemoryCachedAudio(cacheUrl, mem);
    return mem;
  }

  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await window.caches.open(TTS_AUDIO_CACHE);
      const hit = await cache.match(cacheUrl);
      if (hit && hit.ok) {
        const bytes = await hit.arrayBuffer();
        if (isValidWavBytes(bytes)) {
          setMemoryCachedAudio(cacheUrl, bytes);
          return bytes;
        }
      }
    } catch {
      // ignore cache read failure
    }
  }
  return null;
}

async function writeCachedPhraseWav(
  voiceId: string,
  cleanText: string,
  bytes: ArrayBuffer
): Promise<void> {
  if (!isValidWavBytes(bytes)) return;
  const cacheUrl = buildPhraseCacheUrl(voiceId, cleanText);
  setMemoryCachedAudio(cacheUrl, bytes);
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await window.caches.open(TTS_AUDIO_CACHE);
      await cache.put(
        cacheUrl,
        new Response(bytes.slice(0), {
          headers: { 'Content-Type': 'audio/wav' },
        })
      );
    } catch {
      // ignore quota failures
    }
  }
}

async function synthesizeViaStudioApi(
  profile: VoiceProfile,
  cleanText: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; wavBytes?: ArrayBuffer; error?: string }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, error: 'Offline' };
  }

  try {
    const res = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: cleanText,
        lang: profile.lang,
        voice: profile.id,
      }),
      signal,
    });
    const data = (await res.json().catch(() => null)) as
      | { ok?: boolean; audioBase64?: string; error?: string }
      | null;

    if (!res.ok || !data?.ok || !data.audioBase64) {
      return { ok: false, error: data?.error || `TTS HTTP ${res.status}` };
    }

    const wavBytes = base64ToArrayBuffer(data.audioBase64);
    if (!isValidWavBytes(wavBytes)) {
      return { ok: false, error: 'Invalid audio stream returned by TTS server.' };
    }
    return { ok: true, wavBytes };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, error: 'Cancelled' };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'TTS request failed.',
    };
  }
}

// --- Offline Phrase Pack Storage ---
function buildOfflineStarterPhrases(lang: SupportedLanguage): string[] {
  const maneuvers: ManeuverType[] = [
    'left',
    'right',
    'slight-left',
    'slight-right',
    'sharp-left',
    'sharp-right',
    'uturn',
    'roundabout',
    'merge',
    'off-ramp',
    'straight',
  ];
  const phrases = new Set<string>();
  phrases.add(getPreviewPhrase(lang));
  for (const m of maneuvers) {
    phrases.add(formatVoicePhrase(lang, m, 200, ''));
  }
  phrases.add(formatVoicePhrase(lang, 'left', 500, ''));
  phrases.add(formatVoicePhrase(lang, 'right', 500, ''));
  phrases.add(formatVoicePhrase(lang, 'left', 30, ''));
  phrases.add(formatVoicePhrase(lang, 'right', 30, ''));
  phrases.add(formatVoicePhrase(lang, 'arrive', 0, ''));
  phrases.add(getReroutePhrase(lang));
  return Array.from(phrases);
}

export async function isVoiceDownloaded(voiceId: string): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window)) return false;
  try {
    const cache = await window.caches.open(TTS_AUDIO_CACHE);
    const manifest = await cache.match(buildOfflineManifestUrl(voiceId));
    return Boolean(manifest && manifest.ok);
  } catch {
    return false;
  }
}

export async function getDownloadedOfflineVoiceIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  if (typeof window === 'undefined' || !('caches' in window)) return ids;
  try {
    const cache = await window.caches.open(TTS_AUDIO_CACHE);
    for (const v of VOICES_CATALOG) {
      const m = await cache.match(buildOfflineManifestUrl(v.id));
      if (m && m.ok) ids.add(v.id);
    }
  } catch {
    // ignore
  }
  return ids;
}

export async function prewarmPiperRuntime(voiceId?: string): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  const profile = voiceId ? getVoiceById(voiceId) : undefined;
  if (!profile) return;
  try {
    const cache = await window.caches.open(TTS_AUDIO_CACHE);
    if (!(await cache.match(profile.previewUrl))) {
      const res = await fetch(profile.previewUrl);
      if (res.ok) await cache.put(profile.previewUrl, res);
    }
  } catch {
    // ignore
  }
}

export async function downloadOfflineVoice(
  voiceId: string,
  onProgress?: (p: VoiceDownloadProgress) => void
): Promise<{ ok: boolean; error?: string }> {
  const profile = getVoiceById(voiceId);
  if (!profile) return { ok: false, error: 'Unknown voice ID.' };
  if (typeof window === 'undefined' || !('caches' in window)) {
    return { ok: false, error: 'Offline audio cache is unavailable in this browser.' };
  }

  const phrases = buildOfflineStarterPhrases(profile.lang);
  const totalSteps = phrases.length + 1;
  const estimatedBytes = Math.round(profile.sizeMb * 1024 * 1024);

  onProgress?.({ percent: 2, loadedBytes: 0, totalBytes: estimatedBytes });

  try {
    const cache = await window.caches.open(TTS_AUDIO_CACHE);

    // 1. Cache the pre-rendered navigation preview sample
    try {
      const previewRes = await fetch(profile.previewUrl);
      if (previewRes.ok) {
        const previewBuf = await previewRes.clone().arrayBuffer();
        if (isValidWavBytes(previewBuf)) {
          await cache.put(profile.previewUrl, previewRes);
          await writeCachedPhraseWav(profile.id, normalizeTtsText(getPreviewPhrase(profile.lang), profile.lang), previewBuf);
        }
      }
    } catch {
      // continue to synthesize phrases via Studio API
    }

    let cachedCount = 0;
    let totalBytesCached = 0;

    for (let i = 0; i < phrases.length; i += 1) {
      const clean = normalizeTtsText(phrases[i], profile.lang, {
        stripPunctuation: Boolean(profile.stripPunctuation),
      });
      if (!clean) continue;

      const existing = await readCachedPhraseWav(profile.id, clean);
      if (existing) {
        cachedCount += 1;
        totalBytesCached += existing.byteLength;
      } else {
        const synth = await synthesizeViaStudioApi(profile, clean);
        if (synth.ok && synth.wavBytes) {
          await writeCachedPhraseWav(profile.id, clean, synth.wavBytes);
          cachedCount += 1;
          totalBytesCached += synth.wavBytes.byteLength;
        }
      }

      const pct = Math.min(98, Math.round(((i + 2) / totalSteps) * 100));
      onProgress?.({
        percent: pct,
        loadedBytes: totalBytesCached,
        totalBytes: estimatedBytes,
      });
    }

    if (cachedCount === 0) {
      return {
        ok: false,
        error: 'Could not download offline navigation phrases. Check your internet connection.',
      };
    }

    await cache.put(
      buildOfflineManifestUrl(profile.id),
      new Response(
        JSON.stringify({
          id: profile.id,
          lang: profile.lang,
          downloadedAt: Date.now(),
          phraseCount: cachedCount,
          sizeBytes: totalBytesCached,
        }),
        { headers: { 'Content-Type': 'application/json' } }
      )
    );

    onProgress?.({
      percent: 100,
      loadedBytes: totalBytesCached,
      totalBytes: Math.max(totalBytesCached, estimatedBytes),
    });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to download offline voice pack.',
    };
  }
}

export async function deleteOfflineVoice(voiceId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    for (const key of Array.from(memoryAudioCache.keys())) {
      if (key.includes(`/${voiceId}/`)) {
        memoryAudioCache.delete(key);
      }
    }
    if (typeof window !== 'undefined' && 'caches' in window) {
      const cache = await window.caches.open(TTS_AUDIO_CACHE);
      await cache.delete(buildOfflineManifestUrl(voiceId));
      const keys = await cache.keys();
      await Promise.all(
        keys
          .filter(
            (req) =>
              req.url.includes(`/${voiceId}/`) ||
              req.url.includes(`/voice-previews/${voiceId}.wav`)
          )
          .map((req) => cache.delete(req))
      );
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to delete offline voice.',
    };
  }
}

// --- Deterministic Fallback Engines (Offline & Uncached Phrases Only) ---
const BCP47_LOCALE: Record<SupportedLanguage, string> = {
  ar: 'ar-SA',
  de: 'de-DE',
  en: 'en-US',
  tr: 'tr-TR',
};

function computeSlotPitch(profile: VoiceProfile): number {
  if (profile.gender === 'female') {
    return profile.voiceSlot === 0 ? 1.04 : 1.12;
  }
  return profile.voiceSlot === 0 ? 0.94 : 1.01;
}

function computeSlotRate(profile: VoiceProfile): number {
  const base = profile.lang === 'ar' ? 0.96 : 1.0;
  return profile.voiceSlot === 0 ? base : Math.min(1.06, base + 0.04);
}

async function speakNativeFallback(
  text: string,
  profile: VoiceProfile,
  volume: number
): Promise<SpeakResult> {
  if (!hasNativeTts()) return { ok: false, engine: 'none', error: 'Native TTS unavailable.' };
  try {
    const res = await AchourTts.speak({
      text,
      lang: profile.locale || BCP47_LOCALE[profile.lang],
      rate: computeSlotRate(profile),
      pitch: computeSlotPitch(profile),
      volume: Math.max(0, Math.min(1, volume)),
      voiceName: profile.id,
      voiceGender: profile.gender,
      voiceSlot: profile.voiceSlot,
    });
    return res?.ok
      ? { ok: true, engine: 'android-native', previewSource: 'native' }
      : { ok: false, engine: 'android-native', error: res?.error || 'Native TTS failed.' };
  } catch (err) {
    return {
      ok: false,
      engine: 'android-native',
      error: err instanceof Error ? err.message : 'Native TTS failed.',
    };
  }
}

function speakWebSpeechFallback(
  text: string,
  profile: VoiceProfile,
  volume: number
): Promise<SpeakResult> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return Promise.resolve({
      ok: false,
      engine: 'none',
      error: `TTS unavailable offline for ${profile.displayName}.`,
    });
  }

  return new Promise<SpeakResult>((resolve) => {
    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      const utt = new SpeechSynthesisUtterance(text);
      const targetLocale = profile.locale || BCP47_LOCALE[profile.lang];
      utt.lang = targetLocale;
      utt.volume = Math.max(0, Math.min(1, volume));
      utt.pitch = computeSlotPitch(profile);
      utt.rate = computeSlotRate(profile);

      const available = synth.getVoices();
      const langPrefix = profile.lang.toLowerCase();
      const matching = available
        .filter((v) => v.lang.toLowerCase().startsWith(langPrefix))
        .sort((a, b) => a.name.localeCompare(b.name));

      if (matching.length > 0) {
        const femaleHints = [
          'female', 'woman', 'katja', 'hedda', 'amira', 'salma', 'sara',
          'zira', 'libby', 'sonia', 'emel', 'yelda', 'anna', 'petra', 'samantha', 'karen', 'leyla',
        ];
        const maleHints = [
          'male', 'man', 'stefan', 'conrad', 'hamed', 'naayf', 'ryan',
          'guy', 'george', 'ahmet', 'tolga', 'daniel', 'markus', 'alex', 'tariq',
        ];
        const hints = profile.gender === 'female' ? femaleHints : maleHints;
        const genderMatches = matching.filter((v) =>
          hints.some((h) => v.name.toLowerCase().includes(h))
        );
        const pool = genderMatches.length > 0 ? genderMatches : matching;
        utt.voice = pool[profile.voiceSlot % pool.length];
      }

      let settled = false;
      const done = (ok: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        resolve({ ok, engine: 'web-speech', previewSource: 'web-speech', error });
      };
      utt.onend = () => done(true);
      utt.onerror = (ev) => done(false, ev.error || 'Web Speech synthesis failed.');
      synth.speak(utt);
    } catch (err) {
      resolve({
        ok: false,
        engine: 'web-speech',
        error: err instanceof Error ? err.message : 'Web Speech error.',
      });
    }
  });
}

function isLegacyLavfWav(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 64 || buf.byteLength > 200_000) return false;
  const view = new Uint8Array(buf, 0, Math.min(buf.byteLength, 256));
  const sampleRate = new DataView(buf).getUint32(24, true);
  if (sampleRate !== 22050) return false;
  // Detect old ffmpeg-encoded sample clips ('Lavf')
  for (let i = 0; i <= view.length - 4; i += 1) {
    if (view[i] === 0x4c && view[i + 1] === 0x61 && view[i + 2] === 0x76 && view[i + 3] === 0x66) {
      return true;
    }
  }
  return false;
}

async function fetchPreviewAudioBytes(previewUrl: string): Promise<ArrayBuffer> {
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await window.caches.open(TTS_AUDIO_CACHE);
      const cached = await cache.match(previewUrl);
      if (cached && cached.ok) {
        const buf = await cached.arrayBuffer();
        if (isValidWavBytes(buf) && !isLegacyLavfWav(buf)) return buf;
        await cache.delete(previewUrl);
      }
      const res = await fetch(previewUrl);
      if (!res.ok) throw new Error(`Preview audio HTTP ${res.status}`);
      const buf = await res.clone().arrayBuffer();
      if (!isValidWavBytes(buf) || isLegacyLavfWav(buf)) {
        throw new Error('Invalid or legacy preview WAV payload');
      }
      await cache.put(previewUrl, res);
      return buf;
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.startsWith('Preview audio HTTP') || err.message.includes('legacy'))
      ) {
        throw err;
      }
    }
  }
  const res = await fetch(previewUrl);
  if (!res.ok) throw new Error(`Preview audio HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  if (!isValidWavBytes(buf) || isLegacyLavfWav(buf)) {
    throw new Error('Invalid or legacy preview WAV payload');
  }
  return buf;
}

/**
 * Plays a real navigation phrase preview using the exact selected Studio speaker:
 *  - Plays `/voice-previews/<id>.wav` (verified authentic navigation sample for this exact voice).
 *  - If absent or legacy, checks cached phrase WAV, then synthesizes live via `/api/tts` with `voice: profile.id`.
 *  - If offline or rate-limited, speaks the exact same navigation sentence via native Android TTS or Web Speech
 *    using the selected voice's gender/slot (never playing unrelated legacy clips).
 */
export async function previewVoice(
  voiceId: string,
  _lang: SupportedLanguage,
  volume: number,
  isDownloaded?: boolean
): Promise<SpeakResult> {
  stopSpeaking();
  const gen = playbackGeneration;
  const profile = getVoiceById(voiceId);
  if (!profile) {
    return { ok: false, engine: 'none', error: 'Voice not found.' };
  }

  const downloaded = isDownloaded ?? (await isVoiceDownloaded(profile.id));

  try {
    const wavBytes = await fetchPreviewAudioBytes(profile.previewUrl);
    return playArrayBufferAudio(
      wavBytes,
      volume,
      'preview-wav',
      downloaded ? 'offline-pack' : 'studio-tts',
      gen
    );
  } catch {
    // Fallback to cached or live Studio TTS generation of the exact navigation preview phrase
    const phrase = normalizeTtsText(getPreviewPhrase(profile.lang), profile.lang, {
      stripPunctuation: Boolean(profile.stripPunctuation),
    });
    const cached = await readCachedPhraseWav(profile.id, phrase);
    if (cached && !isLegacyLavfWav(cached)) {
      return playArrayBufferAudio(cached, volume, 'studio-tts', 'offline-pack', gen);
    }

    const controller = new AbortController();
    activeFetchController = controller;
    const synth = await synthesizeViaStudioApi(profile, phrase, controller.signal);
    if (activeFetchController === controller) activeFetchController = null;
    if (synth.ok && synth.wavBytes) {
      await writeCachedPhraseWav(profile.id, phrase, synth.wavBytes);
      return playArrayBufferAudio(synth.wavBytes, volume, 'studio-tts', 'studio-tts', gen);
    }

    // Never fall silent or play unrelated clips when Studio TTS is temporarily rate-limited/offline:
    // speak the exact same navigation sentence via Android Native TTS or browser Web Speech.
    if (hasNativeTts()) {
      const nativeRes = await speakNativeFallback(phrase, profile, volume);
      if (nativeRes.ok) return nativeRes;
    }
    const webRes = await speakWebSpeechFallback(phrase, profile, volume);
    if (webRes.ok) return webRes;

    return {
      ok: false,
      engine: 'preview-wav',
      error:
        typeof navigator !== 'undefined' && navigator.onLine === false
          ? 'Offline: connect once or download this voice pack first.'
          : synth.error || 'Could not load voice preview.',
    };
  }
}

/**
 * Speaks a live navigation prompt using the exact selected user voice:
 *  1. Checks local memory LRU + CacheStorage (including pre-downloaded offline phrases).
 *  2. Online: calls `/api/tts` with `voice: profile.id` (exact same speaker as the preview!),
 *     caches the WAV, and plays it via Web Audio API / HTMLAudioElement.
 *  3. Offline & uncached fallback: invokes Android `AchourTts` or Web Speech with explicit
 *     `voiceName`, `voiceGender`, and `voiceSlot` so distinct voices remain separated.
 */
export async function speakTextWithStatus(
  text: string,
  lang: SupportedLanguage,
  volume: number,
  preferredVoiceId?: string
): Promise<SpeakResult> {
  const cleanRaw = text.trim();
  if (!cleanRaw) return { ok: true, engine: 'none' };

  const clampedVol = Math.max(0, Math.min(1, volume));
  const resolvedId = sanitizeStoredVoiceId(preferredVoiceId, lang);
  const profile =
    getVoiceById(resolvedId) ??
    getVoiceById(getDefaultVoiceForLanguage(lang)) ??
    VOICES_CATALOG[0];

  stopSpeaking();
  const gen = playbackGeneration;

  const cleanText = normalizeTtsText(cleanRaw, profile.lang || lang, {
    stripPunctuation: Boolean(profile.stripPunctuation),
  });
  if (!cleanText) return { ok: true, engine: 'none' };

  // 1. Offline CacheStorage / Memory hit (instant & works 100% offline for downloaded packs)
  const cachedWav = await readCachedPhraseWav(profile.id, cleanText);
  if (playbackGeneration !== gen) return { ok: true, engine: 'studio-tts' };
  if (cachedWav) {
    return playArrayBufferAudio(cachedWav, clampedVol, 'studio-tts', 'offline-pack', gen);
  }

  // 2. Live Studio Neural TTS API (`POST /api/tts` using the exact selected voice profile)
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    const controller = new AbortController();
    activeFetchController = controller;
    const timeoutId = setTimeout(() => controller.abort(), 7500);
    const synth = await synthesizeViaStudioApi(profile, cleanText, controller.signal);
    clearTimeout(timeoutId);
    if (activeFetchController === controller) activeFetchController = null;

    if (playbackGeneration !== gen) return { ok: true, engine: 'studio-tts' };

    if (synth.ok && synth.wavBytes) {
      await writeCachedPhraseWav(profile.id, cleanText, synth.wavBytes);
      return playArrayBufferAudio(synth.wavBytes, clampedVol, 'studio-tts', 'studio-tts', gen);
    }
  }

  // 3. Offline / Uncached Fallback (Native Android TTS -> Browser Web Speech)
  if (playbackGeneration !== gen) return { ok: true, engine: 'none' };
  if (hasNativeTts()) {
    const nativeRes = await speakNativeFallback(cleanText, profile, clampedVol);
    if (nativeRes.ok) return nativeRes;
  }

  return speakWebSpeechFallback(cleanText, profile, clampedVol);
}

export function stopSpeaking(): void {
  stopActivePlaybackOnly();
  if (hasNativeTts()) {
    void AchourTts.stop().catch(() => {});
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

export function announceManeuver(
  lang: SupportedLanguage,
  type: ManeuverType,
  distanceMeters: number,
  streetName: string,
  volume: number,
  preferredVoiceId?: string
): void {
  const phrase = formatVoicePhrase(lang, type, distanceMeters, streetName);
  void speakTextWithStatus(phrase, lang, volume, preferredVoiceId);
}

function getReroutePhrase(lang: SupportedLanguage): string {
  const phrases: Record<SupportedLanguage, string> = {
    ar: 'جارٍ إعادة حساب المسار',
    tr: 'Rota yeniden hesaplanıyor',
    de: 'Route wird neu berechnet',
    en: 'Rerouting',
  };
  return phrases[lang] || phrases.en;
}

export function announceReroute(
  lang: SupportedLanguage,
  volume: number,
  preferredVoiceId?: string
): void {
  void speakTextWithStatus(getReroutePhrase(lang), lang, volume, preferredVoiceId);
}
