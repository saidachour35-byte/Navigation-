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

function startCapacitorNativeVoiceListening(
  lang: SupportedLanguage,
  callbacks: {
    onInterim?: (text: string) => void;
    onResult: (finalText: string) => void;
    onError: (code: string) => void;
    onEnd?: () => void;
  }
): VoiceListenHandle {
  let cancelled = false;
  let delivered = false;
  let latestPartial = '';
  let removePartial: (() => Promise<void>) | null = null;
  let removeState: (() => Promise<void>) | null = null;

  const cleanup = async () => {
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
    if (clean) {
      callbacks.onResult(clean);
    } else {
      callbacks.onError('no-speech');
    }
    callbacks.onEnd?.();
  };

  void (async () => {
    try {
      const avail = await SpeechRecognition.available();
      if (cancelled) return;
      if (!avail.available) {
        await cleanup();
        callbacks.onError('service-unavailable');
        callbacks.onEnd?.();
        return;
      }

      const perm = await SpeechRecognition.checkPermissions();
      if (cancelled) return;
      if (perm.speechRecognition !== 'granted') {
        const req = await SpeechRecognition.requestPermissions();
        if (cancelled) return;
        if (req.speechRecognition !== 'granted') {
          await cleanup();
          callbacks.onError('permission-denied');
          callbacks.onEnd?.();
          return;
        }
      }

      const pHandle = await SpeechRecognition.addListener('partialResults', (data) => {
        if (cancelled || delivered) return;
        const first = data.matches?.[0]?.trim() ?? '';
        if (first) {
          latestPartial = first;
          callbacks.onInterim?.(first);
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
        callbacks.onError('permission-denied');
      } else if (msg.includes('language') && (msg.includes('not supported') || msg.includes('unavailable'))) {
        callbacks.onError('language-unavailable');
      } else if (msg.includes('network') || msg.includes('offline')) {
        callbacks.onError('network');
      } else if (msg.includes('no match') || msg.includes('no speech') || msg.includes('silence')) {
        if (latestPartial.trim()) {
          finishWithText(latestPartial);
          return;
        }
        callbacks.onError('no-speech');
      } else if (msg.includes('audio') || msg.includes('microphone') || msg.includes('record')) {
        callbacks.onError('no-microphone');
      } else {
        callbacks.onError('service-unavailable');
      }
      callbacks.onEnd?.();
    }
  })();

  return {
    stop: (deliverPartialIfAny = false) => {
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
  callbacks: {
    onInterim?: (text: string) => void;
    onResult: (finalText: string) => void;
    onError: (code: string) => void;
    onEnd?: () => void;
  }
): VoiceListenHandle | null {
  if (Capacitor.isNativePlatform()) {
    return startCapacitorNativeVoiceListening(lang, callbacks);
  }

  const Ctor = getRecognitionCtor();
  if (!Ctor) {
    callbacks.onError('unsupported');
    return null;
  }

  let aborted = false;
  let delivered = false;
  let errored = false;
  let latestTranscript = '';
  let rec: SpeechRecognitionLike | null = null;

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
      callbacks.onError('permission-denied');
      callbacks.onEnd?.();
      return;
    }
    if (perm === 'unavailable') {
      errored = true;
      callbacks.onError('no-microphone');
      callbacks.onEnd?.();
      return;
    }

    rec = new Ctor();
    rec.lang = BCP47_DEFAULT[lang];
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.continuous = false;

    rec.onresult = (event) => {
      if (aborted) return;
      let interim = '';
      let finalText = '';
      for (let i = 0; i < event.results.length; i++) {
        const r = event.results[i];
        const txt = r?.[0]?.transcript ?? '';
        if (r?.isFinal) {
          finalText += txt;
        } else {
          interim += txt;
        }
      }
      const combined = (finalText || interim).trim();
      if (combined) {
        latestTranscript = combined;
      }
      if (interim.trim() && callbacks.onInterim) {
        callbacks.onInterim(interim.trim());
      }
      if (finalText.trim() && !delivered) {
        delivered = true;
        callbacks.onResult(finalText.trim());
      }
    };

    rec.onerror = (event) => {
      if (aborted || delivered) return;
      if (event.error === 'aborted' && latestTranscript.trim()) {
        delivered = true;
        callbacks.onResult(latestTranscript.trim());
        return;
      }
      if (event.error === 'aborted') return;
      errored = true;
      callbacks.onError(normalizeWebError(event.error));
    };

    rec.onend = () => {
      if (!aborted && !delivered && !errored) {
        if (latestTranscript.trim()) {
          delivered = true;
          callbacks.onResult(latestTranscript.trim());
        } else {
          callbacks.onError('no-speech');
        }
      }
      callbacks.onEnd?.();
    };

    try {
      rec.start();
    } catch {
      errored = true;
      callbacks.onError('service-unavailable');
      callbacks.onEnd?.();
    }
  })();

  return {
    stop: (deliverPartialIfAny = false) => {
      if (deliverPartialIfAny && latestTranscript.trim() && !delivered) {
        delivered = true;
        try {
          rec?.stop();
        } catch {
          // ignore
        }
        callbacks.onResult(latestTranscript.trim());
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
