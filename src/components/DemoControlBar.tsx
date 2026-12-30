import { FastForward, Pause, Play, RotateCcw, X } from 'lucide-react';
import { Translations } from '../i18n/translations';

export type DemoPhase = 'idle' | 'loading' | 'running' | 'paused' | 'arrived';

interface DemoControlBarProps {
  phase: DemoPhase;
  routeEngine: 'offline-graph' | 'online-osrm' | null;
  progressPct: number;
  junctionZoomActive: boolean;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onRestart: () => void;
  onExit: () => void;
  onSkipToExit?: () => void;
  hasNextExit?: boolean;
  t: Translations;
}

/**
 * Independent Demo Navigation test control bar.
 * Clearly distinguishes simulated vehicle movement from genuine OSM/OSRM road,
 * exit, road-reference, destination, and lane guidance data.
 */
export function DemoControlBar({
  phase,
  routeEngine,
  progressPct,
  junctionZoomActive,
  onStart,
  onPause,
  onResume,
  onRestart,
  onExit,
  onSkipToExit,
  hasNextExit,
  t,
}: DemoControlBarProps) {
  const realDataText =
    routeEngine === 'offline-graph' ? t.demoBadgeOfflineData : t.demoBadgeRealData;

  return (
    <div
      style={{ backgroundColor: 'var(--ui-surface-glass, rgba(255,255,255,0.95))' }}
      className="pointer-events-auto max-w-2xl w-full mx-auto rounded-2xl backdrop-blur-md text-slate-900 dark:text-slate-100 shadow-xl border border-slate-200/80 dark:border-slate-700/80 px-3 py-2.5 space-y-2"
    >
      {/* Transparent real-data vs simulated-movement strip */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px]">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
          <span className="inline-flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-300">
            <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
            {phase === 'paused' ? t.demoPausedLabel : t.demoBadgeSimulated}
          </span>
          {routeEngine && (
            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
              <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
              {realDataText}
            </span>
          )}
          {junctionZoomActive && phase === 'running' && (
            <span
              className="font-semibold"
              style={{ color: 'var(--ui-interactive)' }}
            >
              · {t.demoJunctionApproach}
            </span>
          )}
        </div>
        {phase !== 'loading' && (
          <span className="font-data text-[11px] font-semibold text-slate-500 dark:text-slate-400 shrink-0">
            {Math.round(progressPct)}%
          </span>
        )}
      </div>

      {/* Smooth route progress bar */}
      <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
        <div
          className="h-full transition-all duration-200"
          style={{
            width: `${Math.min(100, Math.max(0, progressPct))}%`,
            backgroundColor: phase === 'paused' ? '#d97706' : 'var(--ui-interactive)',
          }}
        />
      </div>

      {/* Exact requested Demo Navigation controls */}
      <div className="flex flex-wrap items-center gap-2">
        {phase === 'loading' && (
          <span className="text-xs font-medium text-slate-600 dark:text-slate-300 px-2 py-2 flex-1">
            {t.demoLoadingRoute}
          </span>
        )}

        {(phase === 'idle' || phase === 'arrived') && (
          <button
            type="button"
            onClick={onStart}
            style={{ backgroundColor: 'var(--ui-interactive)' }}
            className="min-h-[40px] px-3.5 rounded-xl hover:opacity-95 text-white text-xs font-bold flex items-center gap-1.5 transition-opacity"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>{t.startDemo}</span>
          </button>
        )}

        {phase === 'running' && (
          <button
            type="button"
            onClick={onPause}
            className="min-h-[40px] px-3.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center gap-1.5 transition-colors"
          >
            <Pause className="w-3.5 h-3.5 fill-current" />
            <span>{t.pauseDemo}</span>
          </button>
        )}

        {phase === 'paused' && (
          <button
            type="button"
            onClick={onResume}
            style={{ backgroundColor: 'var(--ui-interactive)' }}
            className="min-h-[40px] px-3.5 rounded-xl hover:opacity-95 text-white text-xs font-bold flex items-center gap-1.5 transition-opacity"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>{t.resumeDemo}</span>
          </button>
        )}

        {phase !== 'loading' && (
          <button
            type="button"
            onClick={onRestart}
            className="min-h-[40px] px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold flex items-center gap-1.5 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{t.restartDemo}</span>
          </button>
        )}

        {phase !== 'loading' && hasNextExit && onSkipToExit && (
          <button
            type="button"
            onClick={onSkipToExit}
            style={{
              backgroundColor: 'var(--ui-soft)',
              borderColor: 'var(--ui-soft-border)',
              color: 'var(--ui-interactive)',
            }}
            className="min-h-[40px] px-3 rounded-xl border text-xs font-semibold flex items-center gap-1.5 transition-opacity hover:opacity-90"
          >
            <FastForward className="w-3.5 h-3.5" />
            <span>{t.skipToExit}</span>
          </button>
        )}

        <button
          type="button"
          onClick={onExit}
          className="min-h-[40px] px-3 ms-auto rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
        >
          <X className="w-3.5 h-3.5" />
          <span>{t.exitDemo}</span>
        </button>
      </div>
    </div>
  );
}
