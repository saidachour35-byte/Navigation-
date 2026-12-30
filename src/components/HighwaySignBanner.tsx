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
  const color = lane.valid ? 'text-white' : 'text-white/35';
  const cls = `w-5 h-5 ${color}`;
  if (primary === 'sharp left' || primary === 'left') return <CornerUpLeft className={cls} strokeWidth={2.5} />;
  if (primary === 'slight left') return <MoveUpLeft className={cls} strokeWidth={2.5} />;
  if (primary === 'sharp right' || primary === 'right') return <CornerUpRight className={cls} strokeWidth={2.5} />;
  if (primary === 'slight right') return <MoveUpRight className={cls} strokeWidth={2.5} />;
  if (primary === 'uturn' || primary === 'reverse') return <Undo2 className={cls} strokeWidth={2.5} />;
  return <ArrowUp className={cls} strokeWidth={2.5} />;
}

/**
 * European Autobahn overhead-sign styled guidance banner matching the user's reference design.
 * Strictly renders real roadRef, exits, destinations, and lane arrows from OSM/OSRM —
 * omits any badge/lane element when the underlying map data does not provide it.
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
      {/* Main Autobahn Overhead Sign */}
      <div
        className="w-full rounded-2xl text-white shadow-2xl border-2 border-white/90 px-3.5 sm:px-4 py-3 flex items-center gap-3 sm:gap-4"
        style={{
          backgroundColor: 'var(--ui-primary, #0b4da2)',
          backgroundImage: 'linear-gradient(to bottom, rgba(255,255,255,0.06), rgba(0,0,0,0.22))',
        }}
      >
        {/* Primary maneuver arrow + distance */}
        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0 pe-3 border-e border-white/35">
          <ManeuverIcon type={maneuver.type} className="w-8 h-8 sm:w-9 sm:h-9 text-white" strokeWidth={2.6} />
          <div className="font-data text-2xl sm:text-3xl font-bold tracking-tight whitespace-nowrap">
            {formatDistance(distanceMeters, units)}
          </div>
        </div>

        {/* Real road shield / exit / destination or street */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            {maneuver.roadRef && (
              <span
                className="inline-flex items-center px-2 py-0.5 rounded border border-white/90 text-xs font-bold font-data tracking-wide shrink-0"
                style={{ backgroundColor: 'rgba(0, 0, 0, 0.28)' }}
              >
                {maneuver.roadRef}
              </span>
            )}
            {maneuver.exits && (
              <span className="text-xs font-semibold text-white/90 whitespace-nowrap shrink-0">
                {t.exitLabel} {maneuver.exits}
              </span>
            )}
            {isRerouting && (
              <span className="text-xs font-semibold text-amber-200 whitespace-nowrap">
                {t.rerouting}
              </span>
            )}
          </div>
          <div className="text-base sm:text-lg font-bold leading-tight truncate mt-0.5">
            {headingText}
          </div>
          {maneuver.destinations && maneuver.destinations.length > 0 && (
            <div className="text-xs text-white/85 truncate">
              {t.maneuvers[maneuver.type]}
            </div>
          )}
        </div>

        {/* Next maneuver indicator (when available) + voice mute button */}
        <div className="flex items-center gap-2 shrink-0">
          {nextManeuver && nextManeuver.type !== 'arrive' && (
            <div className="hidden sm:flex items-center justify-center w-10 h-10 rounded-xl bg-white/12">
              <ManeuverIcon type={nextManeuver.type} className="w-6 h-6 text-white" strokeWidth={2.5} />
            </div>
          )}
          <button
            type="button"
            onClick={onToggleVoice}
            aria-label={voiceEnabled ? t.muteVoice : t.unmuteVoice}
            className="w-11 h-11 rounded-xl bg-white/15 hover:bg-white/25 flex items-center justify-center text-white transition-colors"
          >
            {voiceEnabled ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5 text-white/70" />}
          </button>
        </div>
      </div>

      {/* Real OSM/OSRM Lane Guidance Strip — ONLY rendered when genuine lane data exists */}
      {hasRealLanes && (
        <div
          className="mt-1.5 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-white/75 shadow-lg"
          style={{
            backgroundColor: 'var(--ui-primary, #0b4da2)',
            backgroundImage: 'linear-gradient(to bottom, rgba(0,0,0,0.2), rgba(0,0,0,0.3))',
          }}
        >
          {maneuver.lanes!.map((lane, idx) => (
            <div
              key={idx}
              className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                lane.valid ? 'bg-white/25 ring-1 ring-white/70' : 'opacity-60'
              }`}
            >
              <LaneArrow lane={lane} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
