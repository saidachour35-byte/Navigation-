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
  let startSettled = false;
  let latestPartial = '';
  let silenceTimer: number | null = null;
  let sessionTimer: number | null = null;
  let stopGraceTimer: number | null = null;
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
    if (stopGraceTimer !== null) {
      window.clearTimeout(stopGraceTimer);
      stopGraceTimer = null;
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

  const pickBestMatch = (matches?: string[]): { text: string; isConfirmVerdict: boolean } => {
    const candidates = (matches ?? []).map((m) => m.trim()).filter(Boolean);
    if (candidates.length === 0) return { text: '', isConfirmVerdict: false };
    if (mode === 'confirm') {
      for (const candidate of candidates) {
        const yn = parseYesNoResponse(candidate);
        if (yn === 'yes' || yn === 'no') {
          return { text: candidate, isConfirmVerdict: true };
        }
      }
    }
    return { text: candidates[0], isConfirmVerdict: false };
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

      await SpeechRecognition.removeAllListeners().catch(() => {});
      if (cancelled) return;

      const pHandle = await SpeechRecognition.addListener('partialResults', (data) => {
        if (cancelled || delivered) return;
        const picked = pickBestMatch(data.matches);
        if (picked.text) {
          latestPartial = picked.text;
          options.onInterim?.(picked.text);
          if (picked.isConfirmVerdict) {
            finishWithText(picked.text);
            return;
          }
          resetSilenceTimer(picked.text);
        }
      });
      removePartial = () => pHandle.remove();

      const sHandle = await SpeechRecognition.addListener('listeningState', (data) => {
        if (cancelled || delivered) return;
        if (data.status === 'stopped') {
          if (latestPartial.trim()) {
            finishWithText(latestPartial);
          } else if (startSettled) {
            finishWithText('');
          } else if (stopGraceTimer === null) {
            // Android often emits 'stopped' right before SpeechRecognition.start resolves with matches
            stopGraceTimer = window.setTimeout(() => {
              stopGraceTimer = null;
              if (!delivered && !cancelled) {
                finishWithText(latestPartial);
              }
            }, 450);
          }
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
      startSettled = true;
      if (stopGraceTimer !== null) {
        window.clearTimeout(stopGraceTimer);
        stopGraceTimer = null;
      }

      if (cancelled || delivered) return;
      const directPicked = pickBestMatch(res?.matches);
      if (directPicked.text) {
        finishWithText(directPicked.text);
      } else if (latestPartial.trim()) {
        finishWithText(latestPartial);
      } else {
        finishWithText('');
      }
    } catch (err) {
      startSettled = true;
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
    rec.maxAlternatives = mode === 'confirm' ? 3 : 1;
    // Keep continuous listening enabled so natural pauses between street and house number don't abort recognition
    rec.continuous = true;

    rec.onresult = (event) => {
      if (aborted || delivered) return;
      let interim = '';
      let chunkFinal = '';
      const altTexts: string[] = [];
      for (let i = 0; i < event.results.length; i++) {
        const r = event.results[i];
        const txt = r?.[0]?.transcript ?? '';
        if (r?.isFinal) {
          chunkFinal += ' ' + txt;
        } else {
          interim += ' ' + txt;
        }
        if (mode === 'confirm' && r) {
          const altLen = (r as unknown as { length?: number }).length ?? 1;
          for (let a = 0; a < altLen; a++) {
            const altTxt = (r as unknown as Record<number, SpeechRecognitionAlternativeLike | undefined>)[a]?.transcript?.trim();
            if (altTxt) altTexts.push(altTxt);
          }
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

      if (mode === 'confirm') {
        const candidates = [combined, ...altTexts].filter(Boolean);
        for (const cand of candidates) {
          const yn = parseYesNoResponse(cand);
          if (yn === 'yes' || yn === 'no') {
            finishWithResult(cand);
            return;
          }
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

const VOICE_COMMAND_PREFIXES: string[] = [
  // German
  'starte navigation nach',
  'starte navigation zu',
  'navigation starten nach',
  'navigation starten zu',
  'navigiere mich nach',
  'navigiere mich zu',
  'navigiere nach',
  'navigiere zu',
  'navigation nach',
  'navigation zu',
  'fahre mich nach',
  'fahre mich zu',
  'fahr mich nach',
  'fahr mich zu',
  'fahre nach',
  'fahre zu',
  'fahr nach',
  'fahr zu',
  'route nach',
  'route zu',
  'suche nach',
  'suche',
  'adresse',
  'ziel',
  'bitte',
  // Arabic
  'ابدأ الملاحة إلى',
  'ابدأ الملاحة الى',
  'ابدا الملاحة إلى',
  'ابدا الملاحة الى',
  'الملاحة إلى',
  'الملاحة الى',
  'توجه إلى',
  'توجه الى',
  'اتجه إلى',
  'اتجه الى',
  'اذهب إلى',
  'اذهب الى',
  'خذني إلى',
  'خذني الى',
  'وديني إلى',
  'وديني الى',
  'وديني على',
  'روح إلى',
  'روح الى',
  'روح على',
  'ابحث عن',
  'العنوان',
  // Turkish
  'navigasyonu başlat',
  'navigasyonu baslat',
  'rotayı başlat',
  'rotayi baslat',
  'beni götür',
  'beni gotur',
  'götür',
  'gotur',
  'git',
  'ara',
  // English
  'start navigation to',
  'navigate me to',
  'navigate to',
  'navigation to',
  'drive me to',
  'drive to',
  'take me to',
  'directions to',
  'route to',
  'go to',
  'search for',
  'find',
].sort((a, b) => b.length - a.length);

/**
 * Strips spoken assistant command prefixes ("navigiere zu ...", "اذهب إلى ...")
 * while keeping the clean destination string (street, house number, city).
 */
export function extractVoiceSearchQuery(raw: string): string {
  let text = raw
    .replace(/[“”"'`«»]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';

  let changed = true;
  while (changed) {
    changed = false;
    const lower = text.toLowerCase();
    for (const prefix of VOICE_COMMAND_PREFIXES) {
      if (lower === prefix) break;
      if (lower.startsWith(prefix + ' ') || lower.startsWith(prefix + ':') || lower.startsWith(prefix + ',')) {
        const candidate = text.slice(prefix.length).replace(/^[:,\-–—.\s]+/, '').trim();
        if (candidate.replace(/\s+/g, '').length >= 2) {
          text = candidate;
          changed = true;
          break;
        }
      }
    }
  }
  return text.replace(/^[.,!?:;\s]+|[.,!?;:\s]+$/g, '').trim();
}

const YES_PHRASES = [
  'los gehts',
  'los geht s',
  'auf gehts',
  'auf geht s',
  'route starten',
  'navigation starten',
  'alles klar',
  'ja bitte',
  'ja starten',
  'ja genau',
  'ja klar',
  'ja sicher',
  'sehr gerne',
  'على بركة الله',
  'توكل على الله',
  'ابدأ الملاحة',
  'ابدا الملاحة',
  'نعم ابدأ',
  'نعم ابدا',
  'ايوه ابدأ',
  'ايوه ابدا',
];

const NO_PHRASES = [
  'nein danke',
  'nicht starten',
  'navigation abbrechen',
  'route abbrechen',
  'auf keinen fall',
  'lieber nicht',
  'لا شكرا',
  'لا شكراً',
  'الغاء الملاحة',
  'إلغاء الملاحة',
  'مش عايز',
];

const YES_WORDS = new Set([
  'نعم',
  'اي',
  'إي',
  'ايه',
  'ايوه',
  'أيوه',
  'أيوة',
  'ايوا',
  'أيوا',
  'آه',
  'اه',
  'أجل',
  'اجل',
  'بلى',
  'حسنا',
  'حسناً',
  'طيب',
  'هيا',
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
  'jawohl',
  'jupp',
  'jap',
  'jo',
  'genau',
  'richtig',
  'stimmt',
  'klar',
  'sicher',
  'natürlich',
  'natuerlich',
  'einverstanden',
  'bitte',
  'mach',
  'starte',
  'starten',
  'navigieren',
  'navigiere',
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
]);

const NO_WORDS = new Set([
  'لا',
  'لأ',
  'كلا',
  'إلغاء',
  'الغاء',
  'الغي',
  'الغ',
  'إلغ',
  'توقف',
  'خلاص',
  'مش',
  'مو',
  'hayır',
  'hayir',
  'iptal',
  'dur',
  'nein',
  'nee',
  'nö',
  'noe',
  'ne',
  'nicht',
  'abbruch',
  'abbrechen',
  'falsch',
  'beenden',
  'schließen',
  'schliessen',
  'stopp',
  'no',
  'nope',
  'cancel',
  'stop',
  'never',
]);

export function parseYesNoResponse(text: string): 'yes' | 'no' | 'unknown' {
  const norm = text
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/[.,!?؟،؛:"'’`()\-–—]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return 'unknown';

  const padded = ` ${norm} `;
  for (const phrase of NO_PHRASES) {
    if (padded.includes(` ${phrase.replace(/ß/g, 'ss')} `)) return 'no';
  }
  for (const phrase of YES_PHRASES) {
    if (padded.includes(` ${phrase.replace(/ß/g, 'ss')} `)) return 'yes';
  }

  const tokens = norm.split(' ').filter(Boolean);
  for (const tok of tokens) {
    if (NO_WORDS.has(tok)) return 'no';
  }
  for (const tok of tokens) {
    if (YES_WORDS.has(tok)) return 'yes';
  }
  return 'unknown';
}
