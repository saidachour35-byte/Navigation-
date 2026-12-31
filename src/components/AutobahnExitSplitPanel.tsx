import { useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import {
  ArrowUp,
  CornerUpLeft,
  CornerUpRight,
  MoveUpLeft,
  MoveUpRight,
  Undo2,
} from 'lucide-react';
import {
  DistanceUnit,
  LaneInfo,
  MapPreferences,
  ResolvedQualityTier,
  RouteManeuver,
  RouteOption,
  TrafficSignItem,
} from '../types/navigation';
import { Translations } from '../i18n/translations';
import { buildAchourMapStyle } from '../engines/map/achourImagery';
import {
  getLocalPmtilesSummary,
  registerMapProtocols,
  subscribeLocalPmtilesChange,
} from '../engines/storage/tileProtocol';
import { TrafficSigns3DLayer } from './TrafficSigns3DLayer';
import { bearingDegrees, formatDistance, haversineMeters } from '../utils/geo';
import { ManeuverIcon } from './ManeuverIcon';

interface AutobahnExitSplitPanelProps {
  maneuver: RouteManeuver;
  route: RouteOption;
  distanceMeters: number;
  units: DistanceUnit;
  effectiveTheme: 'day' | 'night';
  isOnline: boolean;
  mapPrefs: MapPreferences;
  qualityTier: ResolvedQualityTier;
  routeColor: string;
  trafficSigns: TrafficSignItem[];
  t: Translations;
}

function ExitLaneArrow({ lane }: { lane: LaneInfo }) {
  const primary = lane.indications[0] || 'straight';
  const color = lane.valid ? 'text-white' : 'text-white/35';
  const cls = `w-4 h-4 sm:w-5 sm:h-5 ${color}`;
  if (primary === 'sharp left' || primary === 'left') return <CornerUpLeft className={cls} strokeWidth={2.5} />;
  if (primary === 'slight left') return <MoveUpLeft className={cls} strokeWidth={2.5} />;
  if (primary === 'sharp right' || primary === 'right') return <CornerUpRight className={cls} strokeWidth={2.5} />;
  if (primary === 'slight right') return <MoveUpRight className={cls} strokeWidth={2.5} />;
  if (primary === 'uturn' || primary === 'reverse') return <Undo2 className={cls} strokeWidth={2.5} />;
  return <ArrowUp className={cls} strokeWidth={2.5} />;
}

function projectPoint(lat: number, lon: number, bearingDeg: number, meters: number): [number, number] {
  const rad = (bearingDeg * Math.PI) / 180;
  const dLat = (meters * Math.cos(rad)) / 111320;
  const dLon = (meters * Math.sin(rad)) / (111320 * Math.cos((lat * Math.PI) / 180));
  return [lon + dLon, lat + dLat];
}

function sliceRouteAroundManeuver(
  coords: [number, number][],
  coordIdx: number,
  metersBefore: number,
  metersAfter: number
): [number, number][] {
  if (coords.length < 2) return coords;
  const idx = Math.max(0, Math.min(coords.length - 1, coordIdx));

  let startIdx = idx;
  let backDist = 0;
  while (startIdx > 0 && backDist < metersBefore) {
    backDist += haversineMeters(
      { lon: coords[startIdx - 1][0], lat: coords[startIdx - 1][1] },
      { lon: coords[startIdx][0], lat: coords[startIdx][1] }
    );
    startIdx--;
  }

  let endIdx = idx;
  let fwdDist = 0;
  while (endIdx < coords.length - 1 && fwdDist < metersAfter) {
    fwdDist += haversineMeters(
      { lon: coords[endIdx][0], lat: coords[endIdx][1] },
      { lon: coords[endIdx + 1][0], lat: coords[endIdx + 1][1] }
    );
    endIdx++;
  }

  return coords.slice(startIdx, endIdx + 1);
}

function createDirectionalChevronImage(fillColor: string): ImageData | null {
  const size = 40;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, size, size);
  ctx.beginPath();
  ctx.moveTo(20, 4);
  ctx.lineTo(34, 30);
  ctx.lineTo(20, 23);
  ctx.lineTo(6, 30);
  ctx.closePath();
  ctx.fillStyle = fillColor;
  ctx.fill();
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = '#0f172a';
  ctx.stroke();

  return ctx.getImageData(0, 0, size, size);
}

function computeExitCameraFraming(route: RouteOption, maneuver: RouteManeuver): {
  center: [number, number];
  bearing: number;
  zoom: number;
  pitch: number;
} {
  const coords = route.coordinates;
  const idx = Math.max(1, Math.min(coords.length - 1, maneuver.coordinateIndex));

  let approachBearing = maneuver.junctionGeometry?.incomingBearing;
  if (approachBearing === undefined && idx >= 1) {
    const backIdx = Math.max(0, idx - 3);
    approachBearing = bearingDegrees(
      { lon: coords[backIdx][0], lat: coords[backIdx][1] },
      { lon: coords[idx][0], lat: coords[idx][1] }
    );
  }
  const safeApproach = approachBearing ?? 0;

  let takenBearing = maneuver.junctionGeometry?.takenBearing;
  if (takenBearing === undefined && idx + 1 < coords.length) {
    const fwdIdx = Math.min(coords.length - 1, idx + 3);
    takenBearing = bearingDegrees(
      { lon: coords[idx][0], lat: coords[idx][1] },
      { lon: coords[fwdIdx][0], lat: coords[fwdIdx][1] }
    );
  }
  const safeTaken = takenBearing ?? safeApproach;

  // Frame slightly ahead of the gore point along a gentle blend toward the diverging ramp
  let delta = ((safeTaken - safeApproach + 540) % 360) - 180;
  delta = Math.max(-42, Math.min(42, delta));
  const cameraBearing = (safeApproach + delta * 0.25 + 360) % 360;
  const center = projectPoint(maneuver.location.lat, maneuver.location.lon, cameraBearing, 72);

  return {
    center,
    bearing: cameraBearing,
    zoom: 16.35,
    pitch: 64,
  };
}

/**
 * Right-pane split-screen 3D Autobahn Exit miniature map.
 * Displays the actual geographic highway junction (mainline carriageway, exit gore split,
 * ramp curvature, bridges, tunnels, 3D buildings, and real OSM/OSRM signage & lanes)
 * without any fake moving demo car.
 */
export function AutobahnExitSplitPanel({
  maneuver,
  route,
  distanceMeters,
  units,
  effectiveTheme,
  isOnline,
  mapPrefs,
  qualityTier,
  routeColor,
  trafficSigns,
  t,
}: AutobahnExitSplitPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const signsLayerRef = useRef<TrafficSigns3DLayer | null>(null);
  const styleKeyRef = useRef<string>('');

  const isDark = effectiveTheme === 'night' || mapPrefs.visualStyle === 'night-vision';
  const isBundesstrasse = Boolean(maneuver.roadRef && /^B\s?\d+/i.test(maneuver.roadRef));

  const exitSignsNearby = useMemo(() => {
    return trafficSigns.filter(
      (s) =>
        haversineMeters(
          { lat: s.lat, lon: s.lon },
          { lat: maneuver.location.lat, lon: maneuver.location.lon }
        ) <= 450
    );
  }, [trafficSigns, maneuver.location.lat, maneuver.location.lon]);

  const speedLimitHere = useMemo(() => {
    if (typeof maneuver.postedMaxspeedKmh === 'number') return maneuver.postedMaxspeedKmh;
    const nearSpeed = exitSignsNearby.find(
      (s) => s.kind === 'speed-limit' && typeof s.speedKmh === 'number'
    );
    return nearSpeed?.speedKmh ?? null;
  }, [maneuver.postedMaxspeedKmh, exitSignsNearby]);

  const routeSlice = useMemo(
    () => sliceRouteAroundManeuver(route.coordinates, maneuver.coordinateIndex, 280, 420),
    [route.coordinates, maneuver.coordinateIndex]
  );

  const nonTakenBranches = useMemo(() => {
    if (!maneuver.junctionGeometry) return [];
    const { incomingBearing, branches } = maneuver.junctionGeometry;
    return branches
      .filter((b) => !b.isTaken && Math.abs(b.deltaDeg) < 75)
      .map((b) => {
        const brg = (incomingBearing + b.deltaDeg + 360) % 360;
        const p1: [number, number] = [maneuver.location.lon, maneuver.location.lat];
        const p2 = projectPoint(maneuver.location.lat, maneuver.location.lon, brg, 190);
        return [p1, p2] as [number, number][];
      });
  }, [maneuver.junctionGeometry, maneuver.location.lat, maneuver.location.lon]);

  const framing = useMemo(() => computeExitCameraFraming(route, maneuver), [route, maneuver]);

  const latestRef = useRef({
    routeSlice,
    nonTakenBranches,
    routeColor,
    isDark,
    qualityTier,
    exitSignsNearby,
  });
  latestRef.current = {
    routeSlice,
    nonTakenBranches,
    routeColor,
    isDark,
    qualityTier,
    exitSignsNearby,
  };

  // Sync overlay GeoJSONs & 3D exit signs on the miniature exit map
  const applyExitOverlays = (map: maplibregl.Map) => {
    const cur = latestRef.current;
    try {
      if (!map.hasImage('achour-exit-chevron')) {
        const img = createDirectionalChevronImage('#ffffff');
        if (img) map.addImage('achour-exit-chevron', img, { pixelRatio: 2 });
      }
    } catch {
      // Ignore duplicate or context issues
    }

    const activeData = {
      type: 'FeatureCollection' as const,
      features:
        cur.routeSlice.length >= 2
          ? [
              {
                type: 'Feature' as const,
                properties: { role: 'exit-path' },
                geometry: { type: 'LineString' as const, coordinates: cur.routeSlice },
              },
            ]
          : [],
    };

    const branchData = {
      type: 'FeatureCollection' as const,
      features: cur.nonTakenBranches.map((coords) => ({
        type: 'Feature' as const,
        properties: { role: 'mainline-other' },
        geometry: { type: 'LineString' as const, coordinates: coords },
      })),
    };

    const existingExitSrc = map.getSource('achour-exit-mini-path') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (existingExitSrc) {
      existingExitSrc.setData(activeData);
    } else {
      map.addSource('achour-exit-mini-path', { type: 'geojson', data: activeData });
    }

    const existingBranchSrc = map.getSource('achour-exit-mini-branches') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (existingBranchSrc) {
      existingBranchSrc.setData(branchData);
    } else {
      map.addSource('achour-exit-mini-branches', { type: 'geojson', data: branchData });
    }

    // Highlight real motorway/trunk ramps from vector tiles so bifurcation stands out clearly
    const style = map.getStyle();
    const vecEntry = style?.sources
      ? Object.entries(style.sources).find(([, s]) => (s as { type?: string }).type === 'vector')
      : null;
    if (vecEntry && !map.getLayer('achour-exit-mini-ramps')) {
      try {
        map.addLayer({
          id: 'achour-exit-mini-ramps',
          type: 'line',
          source: vecEntry[0],
          'source-layer': 'transportation',
          filter: [
            'all',
            ['==', ['get', 'ramp'], 1],
            ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary']]],
          ],
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': cur.isDark ? '#60a5fa' : '#2563eb',
            'line-width': ['interpolate', ['linear'], ['zoom'], 14, 4, 17, 11],
            'line-opacity': 0.55,
          },
        });
      } catch {
        // Ignore if vector tile lacks ramp property
      }
    }

    if (!map.getLayer('achour-exit-mini-other-branch')) {
      map.addLayer({
        id: 'achour-exit-mini-other-branch',
        type: 'line',
        source: 'achour-exit-mini-branches',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': cur.isDark ? '#94a3b8' : '#475569',
          'line-width': 7,
          'line-dasharray': [2, 1.5],
          'line-opacity': 0.72,
        },
      });
    }

    if (!map.getLayer('achour-exit-mini-casing')) {
      map.addLayer({
        id: 'achour-exit-mini-casing',
        type: 'line',
        source: 'achour-exit-mini-path',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': 16,
          'line-opacity': 0.96,
        },
      });
    }

    if (!map.getLayer('achour-exit-mini-line')) {
      map.addLayer({
        id: 'achour-exit-mini-line',
        type: 'line',
        source: 'achour-exit-mini-path',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': cur.routeColor,
          'line-width': 11,
          'line-opacity': 1,
        },
      });
    } else {
      map.setPaintProperty('achour-exit-mini-line', 'line-color', cur.routeColor);
    }

    if (!map.getLayer('achour-exit-mini-chevrons') && map.hasImage('achour-exit-chevron')) {
      map.addLayer({
        id: 'achour-exit-mini-chevrons',
        type: 'symbol',
        source: 'achour-exit-mini-path',
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 36,
          'icon-image': 'achour-exit-chevron',
          'icon-size': 0.62,
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });
    }

    if (!map.getLayer('achour-exit-mini-signs-3d')) {
      const sLayer = new TrafficSigns3DLayer();
      signsLayerRef.current = sLayer;
      try {
        map.addLayer(sLayer);
      } catch {
        // Ignore transient style state
      }
    }
    signsLayerRef.current?.updateSigns(cur.exitSignsNearby, {
      isDark: cur.isDark,
      performanceMode: cur.qualityTier === 'lite',
      carPosition: maneuver.location,
      followCar: true,
    });
  };

  const [pmtilesTick, setPmtilesTick] = useState(0);

  useEffect(() => {
    return subscribeLocalPmtilesChange(() => {
      setPmtilesTick((n) => n + 1);
    });
  }, []);

  // Mount dedicated 3D Exit MapLibre viewport
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    registerMapProtocols();

    const pm = getLocalPmtilesSummary();
    const style = buildAchourMapStyle({
      visualStyle: mapPrefs.visualStyle,
      effectiveTheme,
      qualityTier: qualityTier === 'ultra' ? 'balanced' : qualityTier,
      show3DBuildings: mapPrefs.show3DBuildings,
      show3DTerrain: mapPrefs.show3DTerrain,
      offlineVectorMinZoom: pm.minZoom,
      offlineVectorMaxZoom: pm.maxZoom,
      offlineVectorSchema: pm.vectorSchema,
      hasOfflineAerial: pm.hasRasterAerial,
      hasOfflineDem: pm.hasRasterDem,
      tileCacheBust: pm.version,
    });
    styleKeyRef.current = `${effectiveTheme}-${mapPrefs.visualStyle}-${qualityTier}-${mapPrefs.show3DBuildings ? 1 : 0}-${mapPrefs.show3DTerrain ? 1 : 0}-${pm.vectorSchema}`;

    const miniMap = new maplibregl.Map({
      container: containerRef.current,
      style,
      center: framing.center,
      zoom: framing.zoom,
      pitch: framing.pitch,
      bearing: framing.bearing,
      maxPitch: 70,
      interactive: false,
      attributionControl: false,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 1.75),
    });
    mapRef.current = miniMap;

    const onReady = () => applyExitOverlays(miniMap);
    miniMap.on('style.load', onReady);
    miniMap.on('load', onReady);
    miniMap.on('error', (e) => {
      const err = (e as { error?: { status?: number; name?: string } } | null)?.error;
      if (!err) return;
      if (err.name === 'AbortError' || err.status === 404) return;
    });

    const ro = new ResizeObserver(() => {
      miniMap.resize();
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      signsLayerRef.current = null;
      miniMap.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Rebuild style only on explicit visual changes (theme/style/quality/buildings/terrain/schema) —
  // NEVER on connectivity changes!
  useEffect(() => {
    const miniMap = mapRef.current;
    if (!miniMap) return;
    const pm = getLocalPmtilesSummary();
    const nextKey = `${effectiveTheme}-${mapPrefs.visualStyle}-${qualityTier}-${mapPrefs.show3DBuildings ? 1 : 0}-${mapPrefs.show3DTerrain ? 1 : 0}-${pm.vectorSchema}`;
    if (styleKeyRef.current === nextKey) {
      if (pmtilesTick > 0) {
        const bust = `?v=${pm.version}`;
        try {
          const vecSrc = miniMap.getSource('achour_vec') as maplibregl.VectorTileSource | undefined;
          if (vecSrc && typeof vecSrc.setTiles === 'function') {
            vecSrc.setTiles([`achour-offline://{z}/{x}/{y}.pbf${bust}`]);
          }
          const aerialSrc = miniMap.getSource('aerial_primary') as maplibregl.RasterTileSource | undefined;
          if (aerialSrc && typeof aerialSrc.setTiles === 'function') {
            aerialSrc.setTiles([`achour-raster://aerial/{z}/{x}/{y}.jpg${bust}`]);
          }
          const demSrc = miniMap.getSource('achour_dem') as maplibregl.RasterDEMTileSource | undefined;
          if (demSrc && typeof demSrc.setTiles === 'function') {
            demSrc.setTiles([`achour-raster://dem/{z}/{x}/{y}.png${bust}`]);
          }
        } catch {
          // Ignore transient style state
        }
      }
      return;
    }
    styleKeyRef.current = nextKey;
    miniMap.setStyle(
      buildAchourMapStyle({
        visualStyle: mapPrefs.visualStyle,
        effectiveTheme,
        qualityTier: qualityTier === 'ultra' ? 'balanced' : qualityTier,
        show3DBuildings: mapPrefs.show3DBuildings,
        show3DTerrain: mapPrefs.show3DTerrain,
        offlineVectorMinZoom: pm.minZoom,
        offlineVectorMaxZoom: pm.maxZoom,
        offlineVectorSchema: pm.vectorSchema,
        hasOfflineAerial: pm.hasRasterAerial,
        hasOfflineDem: pm.hasRasterDem,
        tileCacheBust: pm.version,
      }),
      { diff: false }
    );
  }, [effectiveTheme, mapPrefs.visualStyle, mapPrefs.show3DBuildings, mapPrefs.show3DTerrain, qualityTier, pmtilesTick]);

  // Reframe cleanly onto the actual exit maneuver when approaching a new exit
  useEffect(() => {
    const miniMap = mapRef.current;
    if (!miniMap) return;
    miniMap.jumpTo({
      center: framing.center,
      zoom: framing.zoom,
      pitch: framing.pitch,
      bearing: framing.bearing,
    });
    if (miniMap.isStyleLoaded()) {
      applyExitOverlays(miniMap);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maneuver.id, route.id, framing.center[0], framing.center[1], framing.bearing, routeColor, isDark]);

  // Update nearby real OSM signs as they load
  useEffect(() => {
    signsLayerRef.current?.updateSigns(exitSignsNearby, {
      isDark,
      performanceMode: qualityTier === 'lite',
      carPosition: maneuver.location,
      followCar: true,
    });
  }, [exitSignsNearby, isDark, qualityTier, maneuver.location]);

  const primaryTitle =
    maneuver.destinations && maneuver.destinations.length > 0
      ? maneuver.destinations.join(' · ')
      : maneuver.streetName || t.maneuvers[maneuver.type];

  const signBgClass = isBundesstrasse
    ? 'bg-amber-400 text-slate-950 border-slate-900'
    : 'text-white border-white/90';

  return (
    <section
      aria-label={t.junctionViewLabel}
      className="relative w-full h-full flex flex-col border-s-2 border-white/80 dark:border-slate-700 bg-slate-900 overflow-hidden shadow-2xl"
    >
      {/* Top Authentic Autobahn Exit Signboard (strictly real OSM/OSRM fields only) */}
      <div className="relative z-10 p-2 sm:p-3 bg-slate-950/90 border-b border-white/15">
        <div
          className={`rounded-xl border-2 px-3 py-2.5 shadow-lg ${signBgClass}`}
          style={
            isBundesstrasse
              ? undefined
              : {
                  backgroundColor: '#0b4da2',
                  backgroundImage: 'linear-gradient(to bottom, #0f5cc4, #093b80)',
                }
          }
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <ManeuverIcon
                type={maneuver.type}
                className={`w-6 h-6 sm:w-7 sm:h-7 shrink-0 ${isBundesstrasse ? 'text-slate-950' : 'text-white'}`}
                strokeWidth={2.6}
              />
              <span className="font-data text-lg sm:text-2xl font-bold whitespace-nowrap">
                {formatDistance(distanceMeters, units)}
              </span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap justify-end">
              {maneuver.roadRef && (
                <span
                  className={`px-2 py-0.5 rounded border text-xs font-bold font-data ${
                    isBundesstrasse
                      ? 'bg-slate-950 text-amber-300 border-slate-950'
                      : 'bg-[#07336e] text-white border-white/90'
                  }`}
                >
                  {maneuver.roadRef}
                </span>
              )}
              {maneuver.exits && (
                <span
                  className={`px-2 py-0.5 rounded text-xs font-bold font-data ${
                    isBundesstrasse
                      ? 'bg-white text-slate-950 border border-slate-900'
                      : 'bg-white text-[#0b4da2]'
                  }`}
                >
                  {t.exitLabel} {maneuver.exits}
                </span>
              )}
              {speedLimitHere !== null && (
                <span className="w-7 h-7 rounded-full bg-white text-slate-950 border-[3px] border-red-600 flex items-center justify-center font-data text-[11px] font-bold">
                  {speedLimitHere}
                </span>
              )}
            </div>
          </div>

          <div className="mt-1.5 text-sm sm:text-base font-bold leading-snug line-clamp-2">
            {primaryTitle}
          </div>

          {maneuver.streetName &&
            maneuver.destinations &&
            maneuver.destinations.length > 0 &&
            maneuver.streetName !== primaryTitle && (
              <div className="text-[11px] sm:text-xs opacity-85 truncate mt-0.5">
                {maneuver.streetName}
              </div>
            )}

          {Array.isArray(maneuver.lanes) && maneuver.lanes.length > 0 && (
            <div className="mt-2 pt-1.5 border-t border-white/25 flex items-center gap-1 flex-wrap">
              {maneuver.lanes.map((lane, idx) => (
                <div
                  key={idx}
                  className={`w-7 h-7 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center ${
                    lane.valid
                      ? 'bg-emerald-500/85 ring-1 ring-white text-white'
                      : 'bg-black/25 opacity-60'
                  }`}
                >
                  <ExitLaneArrow lane={lane} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Live 3D Geographic Exit Mini-Map */}
      <div className="relative flex-1 min-h-0 w-full">
        <div ref={containerRef} className="w-full h-full" />

        {/* Honest OSM source tag & real maneuver action */}
        <div className="pointer-events-none absolute bottom-2.5 inset-x-2.5 flex items-center justify-between gap-2">
          <span className="px-2.5 py-1 rounded-lg bg-slate-950/80 backdrop-blur-sm border border-white/20 text-[11px] font-semibold text-white">
            {t.junctionViewLabel}
          </span>
          <span
            style={{ color: 'var(--ui-interactive, #38bdf8)' }}
            className="px-2 py-1 rounded-lg bg-slate-950/80 backdrop-blur-sm border border-white/15 text-[10px] font-medium"
          >
            {route.engine === 'offline-graph' ? 'OSM Offline' : 'OSM · OSRM'}
          </span>
        </div>
      </div>
    </section>
  );
}
