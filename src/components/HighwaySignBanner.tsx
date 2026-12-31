import {
  ArrowUp,
  CornerUpLeft,
  CornerUpRight,
  MoveUpLeft,
  MoveUpRight,
  Undo2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { DistanceUnit, LaneInfo, RouteManeuver } from '../types/navigation';
import { Translations } from '../i18n/translations';
import { formatDistance } from '../utils/geo';
import { ManeuverIcon } from './ManeuverIcon';

interface HighwaySignBannerProps {
  maneuver: RouteManeuver;
  nextManeuver?: RouteManeuver | null;
  distanceMeters: number;
  units: DistanceUnit;
  isRerouting: boolean;
  voiceEnabled: boolean;
  onToggleVoice: () => void;
  t: Translations;
}

function LaneArrow({ lane }: { lane: LaneInfo }) {
  const primary = lane.indications[0] || 'straight';
  const cls = 'w-5 h-5 transition-opacity';
  const style = {
    color: 'var(--ui-control-text, #ffffff)',
    opacity: lane.valid ? 1 : 0.38,
  };
  if (primary === 'sharp left' || primary === 'left') return <CornerUpLeft className={cls} style={style} strokeWidth={2.5} />;
  if (primary === 'slight left') return <MoveUpLeft className={cls} style={style} strokeWidth={2.5} />;
  if (primary === 'sharp right' || primary === 'right') return <CornerUpRight className={cls} style={style} strokeWidth={2.5} />;
  if (primary === 'slight right') return <MoveUpRight className={cls} style={style} strokeWidth={2.5} />;
  if (primary === 'uturn' || primary === 'reverse') return <Undo2 className={cls} style={style} strokeWidth={2.5} />;
  return <ArrowUp className={cls} style={style} strokeWidth={2.5} />;
}

/**
 * European Autobahn overhead-sign styled guidance banner synced with the app's UI icon theme colors.
 * Strictly renders real roadRef, exits, destinations, and lane arrows from OSM/OSRM.
 */
export function HighwaySignBanner({
  maneuver,
  nextManeuver,
  distanceMeters,
  units,
  isRerouting,
  voiceEnabled,
  onToggleVoice,
  t,
}: HighwaySignBannerProps) {
  const hasRealLanes = Array.isArray(maneuver.lanes) && maneuver.lanes.length > 0;
  const headingText =
    maneuver.destinations && maneuver.destinations.length > 0
      ? maneuver.destinations.join(' · ')
      : maneuver.streetName || t.maneuvers[maneuver.type];

  return (
    <div className="pointer-events-auto max-w-2xl w-full mx-auto flex flex-col items-center">
      {/* Main Top Guidance Banner synced directly with icon UI color variables */}
      <div
        className="w-full rounded-2xl backdrop-blur-md shadow-2xl border-2 px-3.5 sm:px-4 py-3 flex items-center gap-3 sm:gap-4 transition-colors"
        style={{
          backgroundColor: 'var(--ui-control-bg, var(--ui-interactive, #0284c7))',
          borderColor: 'var(--ui-control-border, rgba(255,255,255,0.42))',
          color: 'var(--ui-control-text, #ffffff)',
          backgroundImage: 'linear-gradient(180deg, rgba(255,255,255,0.08) 0%, rgba(0,0,0,0.14) 100%)',
        }}
      >
        {/* Primary maneuver arrow + distance */}
        <div
          className="flex items-center gap-2.5 sm:gap-3 shrink-0 pe-3 border-e"
          style={{ borderColor: 'var(--ui-control-border, rgba(255,255,255,0.35))' }}
        >
          <ManeuverIcon
            type={maneuver.type}
            className="w-8 h-8 sm:w-9 sm:h-9"
            strokeWidth={2.6}
          />
          <div className="font-data text-2xl sm:text-3xl font-bold tracking-tight whitespace-nowrap">
            {formatDistance(distanceMeters, units)}
          </div>
        </div>

        {/* Real road shield / exit / destination or street */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            {maneuver.roadRef && (
              <span
                className="inline-flex items-center px-2 py-0.5 rounded border text-xs font-bold font-data tracking-wide shrink-0"
                style={{
                  borderColor: 'var(--ui-control-border, rgba(255,255,255,0.7))',
                  backgroundColor: 'rgba(0, 0, 0, 0.16)',
                  color: 'var(--ui-control-text, #ffffff)',
                }}
              >
                {maneuver.roadRef}
              </span>
            )}
            {maneuver.exits && (
              <span
                className="text-xs font-semibold whitespace-nowrap shrink-0"
                style={{ color: 'var(--ui-control-muted, rgba(255,255,255,0.88))' }}
              >
                {t.exitLabel} {maneuver.exits}
              </span>
            )}
            {isRerouting && (
              <span className="text-xs font-semibold text-amber-300 whitespace-nowrap">
                {t.rerouting}
              </span>
            )}
          </div>
          <div className="text-base sm:text-lg font-bold leading-tight truncate mt-0.5">
            {headingText}
          </div>
          {maneuver.destinations && maneuver.destinations.length > 0 && (
            <div
              className="text-xs truncate"
              style={{ color: 'var(--ui-control-muted, rgba(255,255,255,0.88))' }}
            >
              {t.maneuvers[maneuver.type]}
            </div>
          )}
        </div>

        {/* Next maneuver indicator (when available) + voice mute button */}
        <div className="flex items-center gap-2 shrink-0">
          {nextManeuver && nextManeuver.type !== 'arrive' && (
            <div
              className="hidden sm:flex items-center justify-center w-10 h-10 rounded-xl border"
              style={{
                backgroundColor: 'rgba(255, 255, 255, 0.12)',
                borderColor: 'var(--ui-control-border, rgba(255,255,255,0.28))',
                color: 'var(--ui-control-text, #ffffff)',
              }}
            >
              <ManeuverIcon type={nextManeuver.type} className="w-6 h-6" strokeWidth={2.5} />
            </div>
          )}
          <button
            type="button"
            onClick={onToggleVoice}
            aria-label={voiceEnabled ? t.muteVoice : t.unmuteVoice}
            style={{
              backgroundColor: 'rgba(255, 255, 255, 0.14)',
              borderColor: 'var(--ui-control-border, rgba(255,255,255,0.32))',
              color: 'var(--ui-control-text, #ffffff)',
            }}
            className="w-11 h-11 rounded-xl border hover:opacity-90 flex items-center justify-center transition-opacity"
          >
            {voiceEnabled ? (
              <Volume2 className="w-5 h-5" />
            ) : (
              <VolumeX className="w-5 h-5 opacity-70" />
            )}
          </button>
        </div>
      </div>

      {/* Real OSM/OSRM Lane Guidance Strip — ONLY rendered when genuine lane data exists */}
      {hasRealLanes && (
        <div
          className="mt-1.5 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl backdrop-blur-md border shadow-lg transition-colors"
          style={{
            backgroundColor: 'var(--ui-control-bg, var(--ui-interactive, #0284c7))',
            borderColor: 'var(--ui-control-border, rgba(255,255,255,0.42))',
            color: 'var(--ui-control-text, #ffffff)',
            backgroundImage: 'linear-gradient(180deg, rgba(255,255,255,0.06) 0%, rgba(0,0,0,0.18) 100%)',
          }}
        >
          {maneuver.lanes!.map((lane, idx) => (
            <div
              key={idx}
              className="w-8 h-8 rounded-lg flex items-center justify-center"
              style={
                lane.valid
                  ? {
                      backgroundColor: 'rgba(255, 255, 255, 0.22)',
                      boxShadow: 'inset 0 0 0 1px var(--ui-control-border, rgba(255,255,255,0.6))',
                    }
                  : { opacity: 0.6 }
              }
            >
              <LaneArrow lane={lane} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
