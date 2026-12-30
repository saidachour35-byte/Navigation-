import { X } from 'lucide-react';
import { DistanceUnit, RouteOption } from '../types/navigation';
import { Translations } from '../i18n/translations';
import { formatDistance } from '../utils/geo';
import { ManeuverIcon } from './ManeuverIcon';

interface RouteStepsDrawerProps {
  open: boolean;
  onClose: () => void;
  route: RouteOption | null;
  currentIndex: number;
  units: DistanceUnit;
  t: Translations;
}

export function RouteStepsDrawer({
  open,
  onClose,
  route,
  currentIndex,
  units,
  t,
}: RouteStepsDrawerProps) {
  if (!open || !route) return null;

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-end pointer-events-none">
      <div
        className="absolute inset-0 bg-slate-950/35 pointer-events-auto"
        onClick={onClose}
      />
      <aside className="relative pointer-events-auto w-full sm:max-w-md h-full bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xl flex flex-col border-s border-slate-200 dark:border-slate-800">
        <div className="safe-top px-5 pb-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">{t.routeSteps}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-data mt-0.5">
              {formatDistance(route.distanceMeters, units)} · {route.engine === 'offline-graph' ? t.engineOfflineGraph : t.engineOnlineOsrm}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="w-12 h-12 shrink-0 flex items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <ol className="flex-1 overflow-y-auto panel-scroll divide-y divide-slate-100 dark:divide-slate-800">
          {route.maneuvers.map((m, idx) => {
            const active = idx === currentIndex;
            const past = idx < currentIndex;
            return (
              <li
                key={m.id}
                style={active ? { backgroundColor: 'var(--ui-soft)' } : undefined}
                className={`px-5 py-4 flex items-center gap-4 ${past ? 'opacity-50' : ''}`}
              >
                <div
                  style={active ? { backgroundColor: 'var(--ui-interactive)' } : undefined}
                  className={`w-11 h-11 shrink-0 rounded-xl flex items-center justify-center ${
                    active
                      ? 'text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <ManeuverIcon type={m.type} className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {t.maneuvers[m.type]}
                  </div>
                  {m.streetName && (
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {m.streetName}
                    </div>
                  )}
                </div>
                {m.distanceMeters > 0 && (
                  <span className="font-data text-xs font-medium text-slate-600 dark:text-slate-300 shrink-0">
                    {formatDistance(m.distanceMeters, units)}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      </aside>
    </div>
  );
}
