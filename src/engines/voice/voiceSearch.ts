import { Capacitor } from '@capacitor/core';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';
import { SupportedLanguage } from '../../types/navigation';
import { speakTextWithStatus } from './voiceSystem';

const BCP47_DEFAULT: Record<SupportedLanguage, string> = {
  ar: 'ar-SA',
  tr: 'tr-TR',
  de: 'de-DE',
  en: 'en-US',
};

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isVoiceSearchSupported(): boolean {
  if (Capacitor.isNativePlatform()) return true;
  return getRecognitionCtor() !== null;
}

export interface VoiceListenHandle {
  stop: (deliverPartialIfAny?: boolean) => void;
}

async function ensureBrowserMicPermission(): Promise<'granted' | 'denied' | 'unavailable'> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return 'granted';
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) {
      track.stop();
    }
    return 'granted';
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      return 'denied';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'unavailable';
    }
    return 'granted';
  }
}

export interface VoiceListeningOptions {
  mode?: 'query' | 'confirm';
  silenceTimeoutMs?: number;
  maxSessionMs?: number;
  onInterim?: (text: string) => void;
  onResult: (finalText: string) => void;
  onError: (code: string) => void;
  onEnd?: () => void;
}

function startCapacitorNativeVoiceListening(
  lang: SupportedLanguage,
  options: VoiceListeningOptions
): VoiceListenHandle {
  const mode = options.mode ?? 'query';
  const silenceTimeoutMs = options.silenceTimeoutMs ?? (mode === 'confirm' ? 2000 : 2800);
  const maxSessionMs = options.maxSessionMs ?? (mode === 'confirm' ? 10000 : 25000);

  let cancelled = false;
  let delivered = false;
  let latestPartial = '';
  let silenceTimer: number | null = null;
  let sessionTimer: number | null = null;
  let removePartial: (() => Promise<void>) | null = null;
  let removeState: (() => Promise<void>) | null = null;

  const clearTimers = () => {
    if (silenceTimer !== null) {
      window.clearTimeout(silenceTimer);
      silenceTimer = null;
    }
    if (sessionTimer !== null) {
      window.clearTimeout(sessionTimer);
      sessionTimer = null;
    }
  };

  const cleanup = async () => {
    clearTimers();
    try {
      await removePartial?.();
    } catch {
      // ignore
    }
    try {
      await removeState?.();
    } catch {
      // ignore
    }
    removePartial = null;
    removeState = null;
  };

  const finishWithText = (txt: string) => {
    const clean = txt.trim();
    if (delivered || cancelled) return;
    delivered = true;
    void cleanup();
    void SpeechRecognition.stop().catch(() => {});
    if (clean) {
      options.onResult(clean);
    } else {
      options.onError('no-speech');
    }
    options.onEnd?.();
  };

  const resetSilenceTimer = (currentText: string) => {
    if (silenceTimer !== null) {
      window.clearTimeout(silenceTimer);
      silenceTimer = null;
    }
    if (currentText.trim() && !delivered && !cancelled) {
      silenceTimer = window.setTimeout(() => {
        finishWithText(latestPartial);
      }, silenceTimeoutMs);
    }
  };

  void (async () => {
    try {
      const avail = await SpeechRecognition.available();
      if (cancelled) return;
      if (!avail.available) {
        await cleanup();
        options.onError('service-unavailable');
        options.onEnd?.();
        return;
      }

      const perm = await SpeechRecognition.checkPermissions();
      if (cancelled) return;
      if (perm.speechRecognition !== 'granted') {
        const req = await SpeechRecognition.requestPermissions();
        if (cancelled) return;
        if (req.speechRecognition !== 'granted') {
          await cleanup();
          options.onError('permission-denied');
          options.onEnd?.();
          return;
        }
      }

      const pHandle = await SpeechRecognition.addListener('partialResults', (data) => {
        if (cancelled || delivered) return;
        const first = data.matches?.[0]?.trim() ?? '';
        if (first) {
          latestPartial = first;
          options.onInterim?.(first);
          if (mode === 'confirm') {
            const yn = parseYesNoResponse(first);
            if (yn === 'yes' || yn === 'no') {
              finishWithText(first);
              return;
            }
          }
          resetSilenceTimer(first);
        }
      });
      removePartial = () => pHandle.remove();

      const sHandle = await SpeechRecognition.addListener('listeningState', (data) => {
        if (cancelled || delivered) return;
        if (data.status === 'stopped') {
          finishWithText(latestPartial);
        }
      });
      removeState = () => sHandle.remove();

      sessionTimer = window.setTimeout(() => {
        if (!delivered && !cancelled) {
          finishWithText(latestPartial);
        }
      }, maxSessionMs);

      const res = await SpeechRecognition.start({
        language: BCP47_DEFAULT[lang],
        maxResults: 3,
        partialResults: true,
        popup: false,
      });

      if (cancelled || delivered) return;
      const directMatch = res?.matches?.[0]?.trim();
      if (directMatch) {
        finishWithText(directMatch);
      }
    } catch (err) {
      if (cancelled || delivered) return;
      await cleanup();
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (msg.includes('permission') || msg.includes('denied')) {
        options.onError('permission-denied');
      } else if (msg.includes('language') && (msg.includes('not supported') || msg.includes('unavailable'))) {
        options.onError('language-unavailable');
      } else if (msg.includes('network') || msg.includes('offline')) {
        options.onError('network');
      } else if (msg.includes('no match') || msg.includes('no speech') || msg.includes('silence')) {
        if (latestPartial.trim()) {
          finishWithText(latestPartial);
          return;
        }
        options.onError('no-speech');
      } else if (msg.includes('audio') || msg.includes('microphone') || msg.includes('record')) {
        options.onError('no-microphone');
      } else {
        options.onError('service-unavailable');
      }
      options.onEnd?.();
    }
  })();

  return {
    stop: (deliverPartialIfAny = false) => {
      clearTimers();
      if (deliverPartialIfAny && latestPartial.trim() && !delivered) {
        cancelled = false;
        void SpeechRecognition.stop().catch(() => {});
        finishWithText(latestPartial);
        return;
      }
      cancelled = true;
      void SpeechRecognition.stop().catch(() => {});
      void cleanup();
    },
  };
}

export function startVoiceListening(
  lang: SupportedLanguage,
  options: VoiceListeningOptions
): VoiceListenHandle | null {
  if (Capacitor.isNativePlatform()) {
    return startCapacitorNativeVoiceListening(lang, options);
  }

  const Ctor = getRecognitionCtor();
  if (!Ctor) {
    options.onError('unsupported');
    return null;
  }

  const mode = options.mode ?? 'query';
  const silenceTimeoutMs = options.silenceTimeoutMs ?? (mode === 'confirm' ? 2000 : 2800);
  const maxSessionMs = options.maxSessionMs ?? (mode === 'confirm' ? 10000 : 25000);

  let aborted = false;
  let delivered = false;
  let errored = false;
  let finalAccumulated = '';
  let latestTranscript = '';
  let rec: SpeechRecognitionLike | null = null;
  let silenceTimer: number | null = null;
  let sessionTimer: number | null = null;

  const clearTimers = () => {
    if (silenceTimer !== null) {
      window.clearTimeout(silenceTimer);
      silenceTimer = null;
    }
    if (sessionTimer !== null) {
      window.clearTimeout(sessionTimer);
      sessionTimer = null;
    }
  };

  const finishWithResult = (txt: string) => {
    const clean = txt.trim();
    if (delivered || aborted) return;
    delivered = true;
    clearTimers();
    try {
      rec?.stop();
    } catch {
      // ignore
    }
    if (clean) {
      options.onResult(clean);
    } else {
      options.onError('no-speech');
    }
    options.onEnd?.();
  };

  const resetSilenceTimer = (currentText: string) => {
    if (silenceTimer !== null) {
      window.clearTimeout(silenceTimer);
      silenceTimer = null;
    }
    if (currentText.trim() && !delivered && !aborted) {
      silenceTimer = window.setTimeout(() => {
        finishWithResult(latestTranscript);
      }, silenceTimeoutMs);
    }
  };

  const normalizeWebError = (raw: string): string => {
    const code = (raw || '').toLowerCase();
    if (code === 'not-allowed' || code === 'service-not-allowed') return 'permission-denied';
    if (code === 'audio-capture') return 'no-microphone';
    if (code === 'network') return 'network';
    if (code === 'no-speech') return 'no-speech';
    return code || 'service-unavailable';
  };

  void (async () => {
    const perm = await ensureBrowserMicPermission();
    if (aborted) return;
    if (perm === 'denied') {
      errored = true;
      options.onError('permission-denied');
      options.onEnd?.();
      return;
    }
    if (perm === 'unavailable') {
      errored = true;
      options.onError('no-microphone');
      options.onEnd?.();
      return;
    }

    rec = new Ctor();
    rec.lang = BCP47_DEFAULT[lang];
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    // Keep continuous listening enabled so natural pauses between street and house number don't abort recognition
    rec.continuous = true;

    rec.onresult = (event) => {
      if (aborted || delivered) return;
      let interim = '';
      let chunkFinal = '';
      for (let i = 0; i < event.results.length; i++) {
        const r = event.results[i];
        const txt = r?.[0]?.transcript ?? '';
        if (r?.isFinal) {
          chunkFinal += ' ' + txt;
        } else {
          interim += ' ' + txt;
        }
      }
      if (chunkFinal.trim()) {
        finalAccumulated = (finalAccumulated + ' ' + chunkFinal).trim();
      }
      const combined = (finalAccumulated + ' ' + interim).trim();
      if (combined) {
        latestTranscript = combined;
        options.onInterim?.(combined);
      }

      if (mode === 'confirm' && combined) {
        const yn = parseYesNoResponse(combined);
        if (yn === 'yes' || yn === 'no') {
          finishWithResult(combined);
          return;
        }
      }

      resetSilenceTimer(combined);
    };

    rec.onerror = (event) => {
      if (aborted || delivered) return;
      if (event.error === 'aborted' && latestTranscript.trim()) {
        finishWithResult(latestTranscript);
        return;
      }
      if (event.error === 'aborted') return;
      if (event.error === 'no-speech' && latestTranscript.trim()) {
        finishWithResult(latestTranscript);
        return;
      }
      errored = true;
      clearTimers();
      options.onError(normalizeWebError(event.error));
    };

    rec.onend = () => {
      clearTimers();
      if (!aborted && !delivered && !errored) {
        if (latestTranscript.trim()) {
          finishWithResult(latestTranscript);
        } else {
          options.onError('no-speech');
          options.onEnd?.();
        }
      }
    };

    sessionTimer = window.setTimeout(() => {
      if (!delivered && !aborted) {
        finishWithResult(latestTranscript);
      }
    }, maxSessionMs);

    try {
      rec.start();
    } catch {
      errored = true;
      clearTimers();
      options.onError('service-unavailable');
      options.onEnd?.();
    }
  })();

  return {
    stop: (deliverPartialIfAny = false) => {
      clearTimers();
      if (deliverPartialIfAny && latestTranscript.trim() && !delivered) {
        finishWithResult(latestTranscript);
        return;
      }
      aborted = true;
      try {
        rec?.abort();
      } catch {
        // ignore
      }
    },
  };
}

/**
 * Speaks a reply and resolves after audio finishes so follow-up voice
 * confirmation listening doesn't pick up the app's own TTS speaker output.
 */
export async function speakAndWait(
  text: string,
  lang: SupportedLanguage,
  volume: number,
  preferredVoiceName?: string
): Promise<void> {
  await speakTextWithStatus(text, lang, volume, preferredVoiceName);
}

const YES_WORDS = [
  'نعم',
  'اي',
  'إي',
  'ايه',
  'ايوه',
  'أيوه',
  'آه',
  'اه',
  'أجل',
  'ابدأ',
  'ابدا',
  'انطلق',
  'يلا',
  'ماشي',
  'تمام',
  'موافق',
  'اوكي',
  'اوك',
  'توكل',
  'evet',
  'tamam',
  'başla',
  'basla',
  'olur',
  'git',
  'ja',
  'starten',
  'los',
  'ok',
  'okay',
  'gerne',
  'yes',
  'yeah',
  'yep',
  'start',
  'go',
  'sure',
  'begin',
];

const NO_WORDS = [
  'لا',
  'كلا',
  'إلغاء',
  'الغاء',
  'الغي',
  'توقف',
  'خلاص',
  'مش',
  'مو',
  'hayır',
  'hayir',
  'iptal',
  'dur',
  'nein',
  'abbrechen',
  'stopp',
  'no',
  'nope',
  'cancel',
  'stop',
  'never',
];

export function parseYesNoResponse(text: string): 'yes' | 'no' | 'unknown' {
  const norm = text
    .toLowerCase()
    .replace(/[.,!?؟،؛:"'()]/g, ' ')
    .trim();
  const tokens = norm.split(/\s+/).filter(Boolean);

  for (const tok of tokens) {
    if (NO_WORDS.includes(tok)) return 'no';
  }
  for (const tok of tokens) {
    if (YES_WORDS.includes(tok)) return 'yes';
  }
  if (NO_WORDS.some((w) => norm === w)) return 'no';
  if (YES_WORDS.some((w) => norm.includes(w))) return 'yes';
  return 'unknown';
}
