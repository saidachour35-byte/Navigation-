import { Check, Mic, MicOff, Square, X } from 'lucide-react';
import { Translations } from '../i18n/translations';

export type VoiceSearchPhase =
  | 'idle'
  | 'listening-query'
  | 'searching'
  | 'confirming'
  | 'listening-confirm'
  | 'not-found'
  | 'error';

interface VoiceSearchCardProps {
  phase: VoiceSearchPhase;
  transcript: string;
  matchedName: string | null;
  errorMessage: string | null;
  onConfirmStart: () => void;
  onStopListening?: () => void;
  onRetry: () => void;
  onCancel: () => void;
  t: Translations;
}

export function VoiceSearchCard({
  phase,
  transcript,
  matchedName,
  errorMessage,
  onConfirmStart,
  onStopListening,
  onRetry,
  onCancel,
  t,
}: VoiceSearchCardProps) {
  if (phase === 'idle') return null;

  const isListening = phase === 'listening-query' || phase === 'listening-confirm';
  const showConfirm = phase === 'confirming' || phase === 'listening-confirm';

  return (
    <div
      style={{ backgroundColor: 'var(--ui-surface-glass)' }}
      className="pointer-events-auto max-w-2xl w-full mx-auto rounded-2xl backdrop-blur-md text-slate-900 dark:text-slate-100 shadow-2xl border border-slate-200/80 dark:border-slate-700/80 p-3.5 space-y-2.5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div
            className={`w-11 h-11 rounded-full shrink-0 flex items-center justify-center text-white ${
              isListening ? 'animate-pulse' : ''
            }`}
            style={{
              backgroundColor:
                phase === 'error' || phase === 'not-found'
                  ? '#dc2626'
                  : 'var(--ui-interactive)',
            }}
          >
            {phase === 'error' ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </div>

          <div className="min-w-0 flex-1">
            <div className="text-sm font-bold leading-snug">
              {phase === 'listening-query' && t.voiceListening}
              {phase === 'searching' && t.voiceSearching}
              {showConfirm && (matchedName || transcript)}
              {phase === 'not-found' && t.voiceNotFound}
              {phase === 'error' && (errorMessage || t.voiceUnavailable)}
            </div>
            {(transcript || showConfirm) && (
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                {phase === 'listening-confirm'
                  ? t.voiceListeningConfirm
                  : showConfirm
                    ? t.voiceConfirmQuestion
                    : `“${transcript}”`}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {phase === 'listening-query' && onStopListening && (
            <button
              type="button"
              onClick={onStopListening}
              className="h-9 px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold flex items-center gap-1.5 shrink-0"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>{t.voiceStopListening}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onCancel}
            aria-label={t.close}
            className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {showConfirm && (
        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            onClick={onConfirmStart}
            style={{ backgroundColor: 'var(--ui-interactive)' }}
            className="flex-1 min-h-[46px] px-4 rounded-xl hover:opacity-95 text-white text-sm font-bold flex items-center justify-center gap-2"
          >
            <Check className="w-4 h-4" />
            <span>{t.voiceConfirmYes}</span>
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[46px] px-4 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-sm font-semibold"
          >
            {t.voiceConfirmNo}
          </button>
        </div>
      )}

      {(phase === 'not-found' || phase === 'error') && (
        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            onClick={onRetry}
            style={{ backgroundColor: 'var(--ui-interactive)' }}
            className="min-h-[44px] px-4 rounded-xl text-white text-xs font-bold flex items-center gap-2"
          >
            <Mic className="w-4 h-4" />
            <span>{t.retry}</span>
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] px-4 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold"
          >
            {t.cancel}
          </button>
        </div>
      )}
    </div>
  );
}
