import { useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import * as maplibregl from 'maplibre-gl';
import {
  BBox,
  GeoPoint,
  MapPreferences,
  PlaceResult,
  PoiCategory,
  ResolvedQualityTier,
  RouteManeuver,
  RouteOption,
  TrafficSignItem,
  VehicleIconId,
} from '../types/navigation';
import {
  getLocalPmtilesSummary,
  getRegisteredProtocolNames,
  refreshOfflineRasterAvailability,
  registerMapProtocols,
  subscribeLocalPmtilesChange,
} from '../engines/storage/tileProtocol';
import { buildAchourMapStyle } from '../engines/map/achourImagery';
import { OsmBuildingFeature } from '../engines/map/buildings3D';
import { buildVehicleSvgMarkup } from './VehicleIcons';
import { TrafficSigns3DLayer } from './TrafficSigns3DLayer';
import { World3DLayer } from './World3DLayer';
import { closestPointOnRoute, haversineMeters } from '../utils/geo';
import {
  MapPoiFeature,
  PoiIconId,
  mapPoisToGeoJson,
  poiPropertiesToPlaceResult,
} from '../engines/pois/poiEngine';

function darkenHexColor(hex: string, factor: number): string {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (full.length !== 6) return '#0a469a';
  const r = Math.max(0, Math.min(255, Math.round(parseInt(full.slice(0, 2), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(full.slice(2, 4), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(full.slice(4, 6), 16) * factor)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

const VEC_POI_CLASS_BY_CATEGORY: Array<{ category: PoiCategory; classes: string[] }> = [
  { category: 'fuel', classes: ['fuel'] },
  { category: 'supermarket', classes: ['grocery', 'supermarket'] },
  { category: 'shop', classes: ['shop', 'shopping_centre', 'mall', 'bakery'] },
  { category: 'restaurant', classes: ['restaurant', 'fast_food'] },
  { category: 'cafe', classes: ['cafe'] },
  { category: 'hospital', classes: ['hospital', 'doctors'] },
  { category: 'pharmacy', classes: ['pharmacy'] },
  { category: 'hotel', classes: ['lodging', 'hotel'] },
  { category: 'parking', classes: ['parking'] },
  { category: 'school', classes: ['school', 'college', 'university'] },
  { category: 'playground', classes: ['playground'] },
  { category: 'hairdresser', classes: ['hairdresser'] },
  { category: 'poi', classes: ['bank'] },
];

function syncVectorPoiCategoryFilter(
  map: maplibregl.Map,
  visible?: Partial<Record<PoiCategory, boolean>>
): void {
  if (!map.getLayer('achour-vec-pois-layer')) return;
  const useProtomaps = getLocalPmtilesSummary().vectorSchema === 'protomaps';
  const poiClassExpr: maplibregl.ExpressionSpecification = ['get', useProtomaps ? 'kind' : 'class'];
  const allowedClasses: string[] = [];
  for (const entry of VEC_POI_CLASS_BY_CATEGORY) {
    if (!visible || visible[entry.category] !== false) {
      allowedClasses.push(...entry.classes);
    }
  }
  try {
    map.setFilter('achour-vec-pois-layer', [
      'all',
      ['has', 'name'],
      ['in', poiClassExpr, ['literal', allowedClasses]],
      [
        '>=',
        ['zoom'],
        [
          'match',
          poiClassExpr,
          'fuel',
          12.6,
          'hospital',
          13.0,
          'mall',
          13.2,
          'shopping_centre',
          13.2,
          'school',
          13.6,
          'grocery',
          13.7,
          'supermarket',
          13.7,
          'playground',
          14.2,
          'parking',
          14.3,
          'lodging',
          14.4,
          'hotel',
          14.4,
          'pharmacy',
          14.4,
          'hairdresser',
          14.8,
          15.0,
        ],
      ],
    ]);
  } catch {
    // Ignore transient style load state
  }
}

export interface MapViewportHandle {
  flyTo: (center: [number, number], zoom?: number, pitch?: number, bearing?: number) => void;
  fitBounds: (bbox: BBox, padding?: number) => void;
  fitCoordinates: (coords: [number, number][]) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetNorth: () => void;
  setPitch: (pitch: number) => void;
  resumeAutoFollow: () => void;
  getVisibleBBox: () => BBox | null;
  getCenter: () => GeoPoint;
}

interface MapViewportProps {
  effectiveTheme: 'day' | 'night';
  isOnline: boolean;
  mapPrefs: MapPreferences;
  qualityTier: ResolvedQualityTier;
  carPosition: GeoPoint | null;
  initialCenter?: GeoPoint;
  carHeading: number;
  carSpeedKmh: number;
  isNavigating: boolean;
  junctionZoomActive: boolean;
  activeManeuver: RouteManeuver | null;
  distanceToNextTurn: number;
  followCar: boolean;
  selectedPlace: PlaceResult | null;
  routes: RouteOption[];
  selectedRouteId: string | null;
  trafficSigns: TrafficSignItem[];
  mapPois: MapPoiFeature[];
  osmBuildings: OsmBuildingFeature[];
  routeColor: string;
  vehicleIconId: VehicleIconId;
  vehicleColor: string;
  onUserPan: () => void;
  onManualZoomChange?: (isManual: boolean) => void;
  onMapLongPressOrClick: (pt: GeoPoint) => void;
  onSelectMapPoi?: (place: PlaceResult) => void;
  onBearingChange: (bearing: number) => void;
  onPitchChange: (pitch: number) => void;
  onRouteLineClick?: (routeId: string) => void;
  onViewportMoveEnd?: (center: GeoPoint) => void;
}

// Achour Navigation uses its own buildAchourMapStyle() combining real open-licensed
// aerial orthophotos (Europe Sentinel-2, NL PDOK 8cm, DE DOP 10-20cm) + AWS Terrarium DEM
// + Achour custom vector road/bridge/tunnel/building styling — never stock external styles.

function renderCarMarkerInner(
  el: HTMLElement,
  iconId: VehicleIconId,
  color: string
): void {
  const isArrow = iconId === 'arrow-classic' || iconId === 'arrow-3d';
  const ringBg = isArrow ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.22)';
  el.innerHTML = `
    <div style="
      position: relative;
      width: 50px;
      height: 50px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 9999px;
      background: ${ringBg};
      filter: drop-shadow(0 5px 10px rgba(15, 23, 42, 0.42));
    ">
      ${buildVehicleSvgMarkup(iconId, color, isArrow ? 38 : 42)}
    </div>
  `;
}

function createCarMarkerElement(iconId: VehicleIconId, color: string): HTMLDivElement {
  const wrap = document.createElement('div');
  wrap.className = 'achour-car-marker';
  wrap.style.width = '52px';
  wrap.style.height = '52px';
  wrap.style.display = 'flex';
  wrap.style.alignItems = 'center';
  wrap.style.justifyContent = 'center';
  wrap.style.pointerEvents = 'none';
  renderCarMarkerInner(wrap, iconId, color);
  return wrap;
}

function createDestinationMarkerElement(): HTMLDivElement {
  const wrap = document.createElement('div');
  wrap.style.width = '36px';
  wrap.style.height = '44px';
  wrap.style.pointerEvents = 'none';
  wrap.innerHTML = `
    <svg width="36" height="44" viewBox="0 0 36 44" fill="none" xmlns="http://www.w3.org/2000/svg" style="filter: drop-shadow(0 4px 8px rgba(0,0,0,0.35));">
      <path d="M18 2C9.71573 2 3 8.71573 3 17C3 27.5 18 42 18 42C18 42 33 27.5 33 17C33 8.71573 26.2843 2 18 2Z" fill="#dc2626" stroke="#ffffff" stroke-width="2.5"/>
      <circle cx="18" cy="17" r="5.5" fill="#ffffff"/>
    </svg>
  `;
  return wrap;
}

function isStyleReady(map: maplibregl.Map): boolean {
  try {
    const st = map.getStyle();
    return Boolean(st && Array.isArray(st.layers) && st.layers.length > 0);
  } catch {
    return false;
  }
}

function ensure3DBuildingsLayer(
  map: maplibregl.Map,
  show3D: boolean,
  isDark: boolean,
  performanceMode: boolean,
  detailedBuildingsActive = false
): void {
  if (!isStyleReady(map)) return;
  const customId = 'achour-3d-buildings';
  if (map.getLayer(customId)) {
    try {
      map.setLayoutProperty(
        customId,
        'visibility',
        show3D && !performanceMode ? 'visible' : 'none'
      );
      map.setPaintProperty(
        customId,
        'fill-extrusion-color',
        isDark
          ? [
              'case',
              ['==', ['slice', ['coalesce', ['get', 'colour'], ''], 0, 1], '#'],
              ['get', 'colour'],
              [
                'interpolate',
                ['linear'],
                ['coalesce', ['get', 'render_height'], ['get', 'height'], 8],
                0,
                '#304769',
                12,
                '#3d567c',
                24,
                '#4d73a8',
                55,
                '#6893cc',
              ],
            ]
          : [
              'case',
              ['==', ['slice', ['coalesce', ['get', 'colour'], ''], 0, 1], '#'],
              ['get', 'colour'],
              [
                'interpolate',
                ['linear'],
                ['coalesce', ['get', 'render_height'], ['get', 'height'], 8],
                0,
                '#e0cfb7',
                12,
                '#c6d1de',
                24,
                '#6489b0',
                55,
                '#406894',
              ],
            ]
      );
      map.setPaintProperty(
        customId,
        'fill-extrusion-opacity',
        detailedBuildingsActive
          ? [
              'interpolate',
              ['linear'],
              ['zoom'],
              13.5,
              isDark ? 0.88 : 0.9,
              14.1,
              0.0,
            ]
          : isDark
            ? 0.88
            : 0.9
      );
    } catch {
      // Ignore if layer immutable during transition
    }
  }
}

function computeAutoNavZoom(
  speedKmh: number,
  junctionZoomActive: boolean,
  distanceToNextTurn: number,
  vehicleIconId: VehicleIconId
): number {
  if (junctionZoomActive) {
    // Progressive 3D junction close-up as driver approaches exit bifurcation
    if (distanceToNextTurn <= 180) return 18.0;
    if (distanceToNextTurn <= 350) return 17.75;
    return 17.5;
  }
  if (vehicleIconId === 'pedestrian') return 17.8;
  if (vehicleIconId === 'bicycle') return 17.3;
  // Smooth turn-approach zoom-in even on normal city/rural turns (not only motorway junctions)
  if (distanceToNextTurn > 0 && distanceToNextTurn <= 160) return 17.9;
  if (distanceToNextTurn > 160 && distanceToNextTurn <= 320 && speedKmh < 85) return 17.5;
  // Speed-adaptive highway vs city close driving zoom
  if (speedKmh >= 120) return 15.7;
  if (speedKmh >= 95) return 16.15;
  if (speedKmh >= 65) return 16.65;
  if (speedKmh >= 35) return 17.2;
  return 17.65;
}

function computeNavPadding(
  container: HTMLElement | null,
  pitch: number,
  junctionZoomActive = false
): maplibregl.PaddingOptions {
  if (!container || pitch < 22) {
    return { top: 0, bottom: 0, left: 0, right: 0 };
  }
  const h = container.clientHeight || 680;
  // During 3D Autobahn exit approach, push car slightly lower so diverging ramps & gantries fill upper 70%
  const ratio = junctionZoomActive ? 0.41 : 0.34;
  return {
    top: Math.round(Math.min(340, Math.max(120, h * ratio))),
    bottom: junctionZoomActive ? 18 : 24,
    left: 0,
    right: 0,
  };
}

function buildTraveledGradient(
  fraction: number,
  traveledColor: string
): maplibregl.ExpressionSpecification {
  const p = Math.max(0.0005, Math.min(0.994, fraction));
  const pFade = Math.min(0.9995, p + 0.006);
  return [
    'interpolate',
    ['linear'],
    ['line-progress'],
    0,
    traveledColor,
    p,
    traveledColor,
    pFade,
    'rgba(0,0,0,0)',
    1,
    'rgba(0,0,0,0)',
  ];
}

function updateRouteLayerPaint(
  map: maplibregl.Map,
  isDark: boolean,
  routeColor: string,
  traveledFraction = 0,
  showTraveled = false
): void {
  if (!isStyleReady(map)) return;
  try {
    if (map.getLayer('achour-route-alt')) {
      map.setPaintProperty('achour-route-alt', 'line-color', isDark ? '#64748b' : '#94a3b8');
    }
    if (map.getLayer('achour-route-traveled')) {
      const tColor = isDark ? '#334155' : '#94a3b8';
      map.setPaintProperty(
        'achour-route-traveled',
        'line-gradient',
        buildTraveledGradient(showTraveled ? traveledFraction : 0.0001, tColor)
      );
      map.setPaintProperty('achour-route-traveled', 'line-opacity', showTraveled ? 0.94 : 0);
    }
    if (map.getLayer('achour-route-casing')) {
      map.setPaintProperty(
        'achour-route-casing',
        'line-color',
        darkenHexColor(routeColor, isDark ? 0.42 : 0.58)
      );
    }
    if (map.getLayer('achour-route-edge')) {
      map.setPaintProperty('achour-route-edge', 'line-opacity', isDark ? 0.88 : 0.96);
    }
    if (map.getLayer('achour-route-main')) {
      map.setPaintProperty('achour-route-main', 'line-color', routeColor);
    }
    if (map.getLayer('achour-route-junctions')) {
      map.setPaintProperty('achour-route-junctions', 'circle-color', [
        'match',
        ['get', 'kind'],
        'junction',
        darkenHexColor(routeColor, 0.72),
        '#ffffff',
      ]);
      map.setPaintProperty('achour-route-junctions', 'circle-stroke-color', [
        'match',
        ['get', 'kind'],
        'junction',
        '#ffffff',
        routeColor,
      ]);
    }
    if (map.getLayer('achour-route-junction-labels')) {
      map.setPaintProperty(
        'achour-route-junction-labels',
        'text-halo-color',
        darkenHexColor(routeColor, 0.72)
      );
    }
  } catch {
    // Ignore transient style reload state
  }
}

function sanitizeLineCoordinates(coords: [number, number][]): [number, number][] {
  return coords.filter(
    (c) =>
      Array.isArray(c) &&
      c.length >= 2 &&
      Number.isFinite(c[0]) &&
      Number.isFinite(c[1]) &&
      c[1] >= -90 &&
      c[1] <= 90 &&
      c[0] >= -180 &&
      c[0] <= 180
  );
}

function computeRoutesSignature(routes: RouteOption[], selectedRouteId: string | null): string {
  const active = routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null;
  if (!active || active.coordinates.length < 2) return 'none';
  const c0 = active.coordinates[0];
  const c1 = active.coordinates[1];
  const cMid = active.coordinates[Math.floor(active.coordinates.length / 2)];
  const cN = active.coordinates[active.coordinates.length - 1];
  return `${routes.map((r) => r.id).join(',')}|${active.id}|${active.engine}|${Math.round(active.distanceMeters)}|${Math.round(active.durationSeconds)}|${active.coordinates.length}|${c0[0].toFixed(6)},${c0[1].toFixed(6)};${c1[0].toFixed(6)},${c1[1].toFixed(6)};${cMid[0].toFixed(6)},${cMid[1].toFixed(6)}->${cN[0].toFixed(6)},${cN[1].toFixed(6)}`;
}

function syncRouteLayers(
  map: maplibregl.Map,
  routes: RouteOption[],
  selectedRouteId: string | null,
  isDark: boolean,
  routeColor: string,
  forceDataRefresh: boolean,
  onRouteClickCb?: (routeId: string) => void
): void {
  if (!isStyleReady(map)) return;

  const beforeLabelId = map.getLayer('achour-road-labels')
    ? 'achour-road-labels'
    : map.getLayer('achour-place-labels')
      ? 'achour-place-labels'
      : undefined;

  const activeRoute = routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null;
  const activeCoords = activeRoute ? sanitizeLineCoordinates(activeRoute.coordinates) : [];

  const activeGeojson = {
    type: 'FeatureCollection' as const,
    features:
      activeRoute && activeCoords.length >= 2
        ? [
            {
              type: 'Feature' as const,
              properties: {
                id: activeRoute.id,
                offline: activeRoute.engine === 'offline-graph' ? 1 : 0,
              },
              geometry: {
                type: 'LineString' as const,
                coordinates: activeCoords,
              },
            },
          ]
        : [],
  };

  const altGeojson = {
    type: 'FeatureCollection' as const,
    features: routes
      .filter((r) => r.id !== activeRoute?.id)
      .map((r) => ({
        r,
        coords: sanitizeLineCoordinates(r.coordinates),
      }))
      .filter((item) => item.coords.length >= 2)
      .map(({ r, coords }) => ({
        type: 'Feature' as const,
        properties: { id: r.id },
        geometry: { type: 'LineString' as const, coordinates: coords },
      })),
  };

  // Dedicated STATIC primary route GeoJSON source (with lineMetrics: true).
  // NEVER rewritten on GPS movement or paint/theme changes — prevents MapLibre worker & terrain drape flicker!
  const existingActive = map.getSource('achour-route-active-src') as
    | maplibregl.GeoJSONSource
    | undefined;
  if (existingActive) {
    if (forceDataRefresh) existingActive.setData(activeGeojson);
  } else {
    map.addSource('achour-route-active-src', {
      type: 'geojson',
      data: activeGeojson,
      lineMetrics: true,
      tolerance: 0.05,
      buffer: 128,
    });
  }

  const existingAlt = map.getSource('achour-route-alt-src') as maplibregl.GeoJSONSource | undefined;
  if (existingAlt) {
    if (forceDataRefresh) existingAlt.setData(altGeojson);
  } else {
    map.addSource('achour-route-alt-src', {
      type: 'geojson',
      data: altGeojson,
      tolerance: 0.35,
    });
  }

  // Dedicated STATIC traveled-tail source with lineMetrics: true.
  // Progress along route is updated strictly via GPU line-gradient expression (zero GeoJSON setData during driving!).
  const existingTraveled = map.getSource('achour-route-traveled-src') as
    | maplibregl.GeoJSONSource
    | undefined;
  if (existingTraveled) {
    if (forceDataRefresh) existingTraveled.setData(activeGeojson);
  } else {
    map.addSource('achour-route-traveled-src', {
      type: 'geojson',
      data: activeGeojson,
      lineMetrics: true,
      tolerance: 0.05,
      buffer: 128,
    });
  }

  // Real maneuver nodes (exits, forks, roundabouts, sharp turns) + route origin marker
  const existingMan = map.getSource('achour-route-maneuvers') as
    | maplibregl.GeoJSONSource
    | undefined;
  if (!existingMan || forceDataRefresh) {
    const maneuverFeatures: {
      type: 'Feature';
      properties: { kind: string; label: string };
      geometry: { type: 'Point'; coordinates: [number, number] };
    }[] = [];
    if (activeRoute && activeCoords.length >= 2) {
      const startCoord = activeCoords[0];
      maneuverFeatures.push({
        type: 'Feature',
        properties: { kind: 'origin', label: '' },
        geometry: { type: 'Point', coordinates: startCoord },
      });
      for (const man of activeRoute.maneuvers) {
        if (man.type === 'depart' || man.type === 'arrive' || man.type === 'straight') continue;
        if (!Number.isFinite(man.location.lon) || !Number.isFinite(man.location.lat)) continue;
        const isMajor =
          Boolean(man.isJunction) ||
          man.type === 'off-ramp' ||
          man.type === 'on-ramp' ||
          man.type === 'roundabout';
        const label = man.exits ? man.exits : man.type === 'roundabout' ? '↻' : '';
        maneuverFeatures.push({
          type: 'Feature',
          properties: {
            kind: isMajor ? 'junction' : 'turn',
            label,
          },
          geometry: { type: 'Point', coordinates: [man.location.lon, man.location.lat] },
        });
      }
    }
    const maneuverGeojson = {
      type: 'FeatureCollection' as const,
      features: maneuverFeatures,
    };
    if (existingMan) {
      existingMan.setData(maneuverGeojson);
    } else {
      map.addSource('achour-route-maneuvers', {
        type: 'geojson',
        data: maneuverGeojson,
      });
    }
  }

  // Alternative route layer
  if (!map.getLayer('achour-route-alt')) {
    map.addLayer(
      {
        id: 'achour-route-alt',
        type: 'line',
        source: 'achour-route-alt-src',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': isDark ? '#64748b' : '#94a3b8',
          'line-width': 6,
          'line-opacity': 0.78,
        },
      },
      beforeLabelId
    );
    if (onRouteClickCb) {
      map.on('click', 'achour-route-alt', (e: maplibregl.MapLayerMouseEvent) => {
        const rid = e.features?.[0]?.properties?.id;
        if (typeof rid === 'string') onRouteClickCb(rid);
      });
    }
  }

  // Selected route outer shadow (darkened from chosen route color)
  if (!map.getLayer('achour-route-casing')) {
    map.addLayer(
      {
        id: 'achour-route-casing',
        type: 'line',
        source: 'achour-route-active-src',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': darkenHexColor(routeColor, isDark ? 0.42 : 0.58),
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 9, 16, 17, 18, 24],
          'line-opacity': 0.94,
        },
      },
      beforeLabelId
    );
  }

  // Sharp white inner edge mirroring the Autobahn guidance ribbon
  if (!map.getLayer('achour-route-edge')) {
    map.addLayer(
      {
        id: 'achour-route-edge',
        type: 'line',
        source: 'achour-route-active-src',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 6.5, 16, 13, 18, 19],
          'line-opacity': isDark ? 0.88 : 0.96,
        },
      },
      beforeLabelId
    );
  }

  // Vivid active guidance ribbon (never touches GeoJSON worker during movement)
  if (!map.getLayer('achour-route-main')) {
    map.addLayer(
      {
        id: 'achour-route-main',
        type: 'line',
        source: 'achour-route-active-src',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': routeColor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4.5, 16, 9.5, 18, 14.5],
          'line-opacity': 1,
        },
      },
      beforeLabelId
    );
  }

  // Separate traveled-tail overlay using GPU line-gradient on static source (ZERO worker re-tiling flicker)
  if (!map.getLayer('achour-route-traveled')) {
    map.addLayer(
      {
        id: 'achour-route-traveled',
        type: 'line',
        source: 'achour-route-traveled-src',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-gradient': buildTraveledGradient(0.0001, isDark ? '#334155' : '#94a3b8'),
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4.5, 16, 9.5, 18, 14.5],
          'line-opacity': 0,
        },
      },
      beforeLabelId
    );
  }

  // Origin ring marker
  if (!map.getLayer('achour-route-origin')) {
    map.addLayer(
      {
        id: 'achour-route-origin',
        type: 'circle',
        source: 'achour-route-maneuvers',
        filter: ['==', ['get', 'kind'], 'origin'],
        paint: {
          'circle-radius': 6.5,
          'circle-color': '#10b981',
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#ffffff',
        },
      },
      beforeLabelId
    );
  }

  // Real exit / fork / roundabout / turn nodes along the route
  if (!map.getLayer('achour-route-junctions')) {
    map.addLayer({
      id: 'achour-route-junctions',
      type: 'circle',
      source: 'achour-route-maneuvers',
      filter: ['in', ['get', 'kind'], ['literal', ['junction', 'turn']]],
      minzoom: 10.5,
      paint: {
        'circle-radius': ['match', ['get', 'kind'], 'junction', 7.5, 4.5],
        'circle-color': ['match', ['get', 'kind'], 'junction', darkenHexColor(routeColor, 0.72), '#ffffff'],
        'circle-stroke-width': ['match', ['get', 'kind'], 'junction', 2.2, 1.8],
        'circle-stroke-color': ['match', ['get', 'kind'], 'junction', '#ffffff', routeColor],
      },
    });
  }

  // Exit number / roundabout symbol label directly on major route junctions
  if (!map.getLayer('achour-route-junction-labels')) {
    map.addLayer({
      id: 'achour-route-junction-labels',
      type: 'symbol',
      source: 'achour-route-maneuvers',
      filter: ['all', ['==', ['get', 'kind'], 'junction'], ['!=', ['get', 'label'], '']],
      minzoom: 11.5,
      layout: {
        'text-font': ['Noto Sans Regular'],
        'text-field': ['get', 'label'],
        'text-size': 10,
        'text-offset': [0, -1.5],
        'text-anchor': 'bottom',
      },
      paint: {
        'text-color': '#ffffff',
        'text-halo-color': darkenHexColor(routeColor, 0.72),
        'text-halo-width': 2.6,
      },
    });
  }
}

function updateHighwayRampEmphasis(
  map: maplibregl.Map,
  isDark: boolean,
  junctionZoomActive: boolean
): void {
  if (!isStyleReady(map) || !map.getLayer('achour-ramps-highlight')) return;
  try {
    map.setPaintProperty(
      'achour-ramps-highlight',
      'line-color',
      junctionZoomActive ? (isDark ? '#60a5fa' : '#3b82f6') : isDark ? '#38bdf8' : '#2563eb'
    );
    map.setPaintProperty(
      'achour-ramps-highlight',
      'line-width',
      junctionZoomActive
        ? ['interpolate', ['linear'], ['zoom'], 13, 3, 16, 7.5, 18, 12]
        : ['interpolate', ['linear'], ['zoom'], 13, 1.5, 16, 4.5]
    );
    map.setPaintProperty('achour-ramps-highlight', 'line-opacity', junctionZoomActive ? 0.62 : 0.36);
  } catch {
    // Ignore transient transition errors
  }
}

/**
 * Adds subtle motorway ramp emphasis without duplicating bridge/tunnel layers
 * already owned by `buildAchourMapStyle`.
 */
function ensureHighwayContextLayers(
  map: maplibregl.Map,
  isDark: boolean,
  junctionZoomActive = false
): void {
  if (!isStyleReady(map)) return;
  const style = map.getStyle();
  if (!style || !style.sources) return;

  const vectorSourceEntry = Object.entries(style.sources).find(
    ([, src]) => (src as { type?: string }).type === 'vector'
  );
  if (!vectorSourceEntry) return;
  const sourceId = vectorSourceEntry[0];
  const beforeId = map.getLayer('achour-route-alt') ? 'achour-route-alt' : undefined;

  if (!map.getLayer('achour-ramps-highlight')) {
    try {
      map.addLayer(
        {
          id: 'achour-ramps-highlight',
          type: 'line',
          source: sourceId,
          'source-layer': 'transportation',
          filter: ['all', ['==', ['get', 'ramp'], 1], ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary']]]],
          minzoom: 13,
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': isDark ? '#38bdf8' : '#2563eb',
            'line-width': ['interpolate', ['linear'], ['zoom'], 13, 1.5, 16, 4.5],
            'line-opacity': 0.36,
          },
        },
        beforeId
      );
    } catch {
      // Source may lack ramp attribute
    }
  }
  updateHighwayRampEmphasis(map, isDark, junctionZoomActive);
}

const POI_BADGE_SPECS: Array<{ id: PoiIconId; bg: string }> = [
  { id: 'poi-fuel', bg: '#ea580c' },
  { id: 'poi-shop', bg: '#2563eb' },
  { id: 'poi-supermarket', bg: '#0d9488' },
  { id: 'poi-food', bg: '#e11d48' },
  { id: 'poi-cafe', bg: '#92400e' },
  { id: 'poi-hospital', bg: '#dc2626' },
  { id: 'poi-pharmacy', bg: '#059669' },
  { id: 'poi-parking', bg: '#1d4ed8' },
  { id: 'poi-hotel', bg: '#4f46e5' },
  { id: 'poi-playground', bg: '#16a34a' },
  { id: 'poi-school', bg: '#d97706' },
  { id: 'poi-hairdresser', bg: '#db2777' },
  { id: 'poi-driving-school', bg: '#0284c7' },
  { id: 'poi-pedestrian', bg: '#0f766e' },
  { id: 'poi-building', bg: '#475569' },
];

function drawPoiBadgeImage(id: PoiIconId, bg: string): ImageData | null {
  const size = 48;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Rounded badge container with crisp white outline
  ctx.beginPath();
  ctx.roundRect(4, 4, 40, 40, 11);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (id) {
    case 'poi-fuel': {
      // Fuel pump body & nozzle
      ctx.fillRect(15, 14, 13, 20);
      ctx.fillStyle = bg;
      ctx.fillRect(17.5, 16.5, 8, 6);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(28, 19);
      ctx.lineTo(33, 19);
      ctx.lineTo(33, 30);
      ctx.lineTo(30, 30);
      ctx.stroke();
      break;
    }
    case 'poi-shop': {
      // Shopping bag
      ctx.fillRect(15, 19, 18, 15);
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(24, 19, 5, Math.PI, 0);
      ctx.stroke();
      break;
    }
    case 'poi-supermarket': {
      // Shopping cart
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(13, 16);
      ctx.lineTo(17, 16);
      ctx.lineTo(20, 27);
      ctx.lineTo(32, 27);
      ctx.lineTo(34, 19);
      ctx.lineTo(18, 19);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(21, 32, 2.2, 0, Math.PI * 2);
      ctx.arc(30, 32, 2.2, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'poi-food': {
      // Fork & knife silhouette
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(18, 14);
      ctx.lineTo(18, 34);
      ctx.moveTo(15, 14);
      ctx.lineTo(15, 21);
      ctx.lineTo(21, 21);
      ctx.lineTo(21, 14);
      ctx.moveTo(30, 14);
      ctx.lineTo(30, 34);
      ctx.stroke();
      ctx.fillRect(28, 14, 4, 11);
      break;
    }
    case 'poi-cafe': {
      // Coffee cup
      ctx.fillRect(15, 19, 14, 12);
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(29, 25, 4, -Math.PI / 2, Math.PI / 2);
      ctx.moveTo(13, 33);
      ctx.lineTo(31, 33);
      ctx.stroke();
      break;
    }
    case 'poi-hospital':
    case 'poi-pharmacy': {
      // Crisp white cross
      ctx.fillRect(21.5, 14, 5, 20);
      ctx.fillRect(14, 21.5, 20, 5);
      break;
    }
    case 'poi-parking': {
      ctx.font = 'bold 23px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('P', 24, 25);
      break;
    }
    case 'poi-hotel': {
      // Minimal bed glyph
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(13, 29);
      ctx.lineTo(35, 29);
      ctx.moveTo(13, 18);
      ctx.lineTo(13, 33);
      ctx.moveTo(35, 23);
      ctx.lineTo(35, 33);
      ctx.stroke();
      ctx.fillRect(16, 22, 6, 4.5);
      ctx.fillRect(23, 23.5, 10, 4.5);
      break;
    }
    case 'poi-playground': {
      // Swing set / slide silhouette
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(14, 33);
      ctx.lineTo(19, 16);
      ctx.lineTo(29, 16);
      ctx.lineTo(34, 33);
      ctx.moveTo(22, 16);
      ctx.lineTo(22, 27);
      ctx.moveTo(26, 16);
      ctx.lineTo(26, 27);
      ctx.stroke();
      ctx.fillRect(20.5, 26, 7, 2.5);
      break;
    }
    case 'poi-school': {
      // Graduation cap / school house
      ctx.beginPath();
      ctx.moveTo(24, 15);
      ctx.lineTo(35, 21);
      ctx.lineTo(24, 27);
      ctx.lineTo(13, 21);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(17, 24);
      ctx.lineTo(17, 31);
      ctx.lineTo(31, 31);
      ctx.lineTo(31, 24);
      ctx.stroke();
      break;
    }
    case 'poi-hairdresser': {
      // Scissors
      ctx.lineWidth = 2.3;
      ctx.beginPath();
      ctx.arc(18, 30, 3.3, 0, Math.PI * 2);
      ctx.arc(30, 30, 3.3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(20, 27.5);
      ctx.lineTo(31, 15);
      ctx.moveTo(28, 27.5);
      ctx.lineTo(17, 15);
      ctx.stroke();
      break;
    }
    case 'poi-driving-school': {
      // Steering wheel / L badge
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(24, 24, 9.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(15.5, 24);
      ctx.lineTo(32.5, 24);
      ctx.moveTo(24, 24);
      ctx.lineTo(24, 33);
      ctx.stroke();
      break;
    }
    case 'poi-pedestrian': {
      // Walking pedestrian glyph
      ctx.beginPath();
      ctx.arc(24, 15.5, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(24, 19);
      ctx.lineTo(24, 26);
      ctx.moveTo(19, 22.5);
      ctx.lineTo(29, 23.5);
      ctx.moveTo(24, 26);
      ctx.lineTo(19.5, 34);
      ctx.moveTo(24, 26);
      ctx.lineTo(28.5, 34);
      ctx.stroke();
      break;
    }
    case 'poi-building':
    default: {
      // Named landmark/building outline
      ctx.fillRect(16, 14, 16, 20);
      ctx.fillStyle = bg;
      for (const wy of [17.5, 23]) {
        ctx.fillRect(19, wy, 3.5, 3.5);
        ctx.fillRect(25.5, wy, 3.5, 3.5);
      }
      ctx.fillRect(22, 29, 4, 5);
      break;
    }
  }

  return ctx.getImageData(0, 0, size, size);
}

function registerPoiIcons(map: maplibregl.Map): void {
  for (const spec of POI_BADGE_SPECS) {
    if (map.hasImage(spec.id)) continue;
    const img = drawPoiBadgeImage(spec.id, spec.bg);
    if (img) {
      map.addImage(spec.id, img, { pixelRatio: 2 });
    }
  }
}

function syncPoiLayers(
  map: maplibregl.Map,
  pois: MapPoiFeature[],
  isDark: boolean
): void {
  if (!isStyleReady(map)) return;
  try {
    registerPoiIcons(map);
  } catch {
    // Continue gracefully if canvas context unavailable
  }

  const geojson = mapPoisToGeoJson(pois);
  const existing = map.getSource('achour-osm-pois') as maplibregl.GeoJSONSource | undefined;
  if (existing) {
    existing.setData(geojson);
  } else {
    map.addSource('achour-osm-pois', {
      type: 'geojson',
      data: geojson,
    });
  }

  const beforeId = map.getLayer('achour-place-labels') ? 'achour-place-labels' : undefined;

  if (!map.getLayer('achour-osm-pois-layer')) {
    map.addLayer(
      {
        id: 'achour-osm-pois-layer',
        type: 'symbol',
        source: 'achour-osm-pois',
        minzoom: 12.2,
        filter: ['>=', ['zoom'], ['get', 'minZoom']],
        layout: {
          'icon-image': ['get', 'iconId'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 12.2, 0.72, 16, 0.96, 19.6, 1.14],
          'icon-allow-overlap': false,
          'text-field': ['get', 'displayName'],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 12.2, 11, 16, 13, 19.6, 14],
          'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
          'text-radial-offset': 1.05,
          'text-max-width': 9,
          'text-optional': true,
          'text-padding': 6,
          'symbol-sort-key': ['get', 'priorityRank'],
        },
        paint: {
          'text-color': isDark ? '#f8fafc' : '#0f172a',
          'text-halo-color': isDark ? 'rgba(9, 17, 30, 0.95)' : 'rgba(255, 255, 255, 0.96)',
          'text-halo-width': 2.2,
        },
      },
      beforeId
    );
  } else {
    try {
      map.setPaintProperty('achour-osm-pois-layer', 'text-color', isDark ? '#f8fafc' : '#0f172a');
      map.setPaintProperty(
        'achour-osm-pois-layer',
        'text-halo-color',
        isDark ? 'rgba(9, 17, 30, 0.95)' : 'rgba(255, 255, 255, 0.96)'
      );
    } catch {
      // Ignore if layer immutable during transition
    }
  }
}

export const MapViewport = forwardRef<MapViewportHandle, MapViewportProps>(
  function MapViewport(
    {
      effectiveTheme,
      isOnline,
      mapPrefs,
      qualityTier,
      carPosition,
      initialCenter,
      carHeading,
      carSpeedKmh,
      isNavigating,
      junctionZoomActive,
      activeManeuver,
      distanceToNextTurn,
      followCar,
      selectedPlace,
      routes,
      selectedRouteId,
      trafficSigns,
      mapPois,
      osmBuildings,
      routeColor,
      vehicleIconId,
      vehicleColor,
      onUserPan,
      onManualZoomChange,
      onMapLongPressOrClick,
      onSelectMapPoi,
      onBearingChange,
      onPitchChange,
      onRouteLineClick,
      onViewportMoveEnd,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<maplibregl.Map | null>(null);
    const carMarkerRef = useRef<maplibregl.Marker | null>(null);
    const carMarkerElRef = useRef<HTMLDivElement | null>(null);
    const destMarkerRef = useRef<maplibregl.Marker | null>(null);
    const signsLayerRef = useRef<TrafficSigns3DLayer | null>(null);
    const worldLayerRef = useRef<World3DLayer | null>(null);
    const detailedBuildingsActiveRef = useRef<boolean>(false);
    const styleKeyRef = useRef<string>('');
    const lastPmtilesVersionRef = useRef<number>(-1);
    const pendingPmtilesReloadRef = useRef<boolean>(false);
    const [pmtilesTick, setPmtilesTick] = useState(0);
    const manualZoomRef = useRef<number | null>(null);
    const isUserZoomingRef = useRef<boolean>(false);
    const userZoomCooldownUntilRef = useRef<number>(0);
    const isProgrammaticMoveRef = useRef<boolean>(false);
    const programmaticTimerRef = useRef<number | null>(null);
    const prevNavigatingRef = useRef<boolean>(false);
    const prevJunctionZoomRef = useRef<boolean>(false);
    const routeSignatureRef = useRef<string>('none');
    const traveledFractionRef = useRef<{ routeId: string; fraction: number; active: boolean; ms: number }>({
      routeId: '',
      fraction: 0,
      active: false,
      ms: 0,
    });
    const lastCameraTargetRef = useRef<{
      lat: number;
      lon: number;
      bearing: number;
      pitch: number;
      zoom: number;
    } | null>(null);

    const latestPropsRef = useRef({
      effectiveTheme,
      isOnline,
      mapPrefs,
      qualityTier,
      routes,
      selectedRouteId,
      trafficSigns,
      mapPois,
      osmBuildings,
      carPosition,
      carHeading,
      carSpeedKmh,
      isNavigating,
      junctionZoomActive,
      activeManeuver,
      distanceToNextTurn,
      followCar,
      vehicleIconId,
      vehicleColor,
      routeColor,
      onUserPan,
      onManualZoomChange,
      onSelectMapPoi,
      onRouteLineClick,
      onViewportMoveEnd,
    });
    latestPropsRef.current = {
      effectiveTheme,
      isOnline,
      mapPrefs,
      qualityTier,
      routes,
      selectedRouteId,
      trafficSigns,
      mapPois,
      osmBuildings,
      carPosition,
      carHeading,
      carSpeedKmh,
      isNavigating,
      junctionZoomActive,
      activeManeuver,
      distanceToNextTurn,
      followCar,
      vehicleIconId,
      vehicleColor,
      routeColor,
      onUserPan,
      onManualZoomChange,
      onSelectMapPoi,
      onRouteLineClick,
      onViewportMoveEnd,
    };

    const beginProgrammaticMove = (durationMs: number) => {
      isProgrammaticMoveRef.current = true;
      if (programmaticTimerRef.current !== null) {
        window.clearTimeout(programmaticTimerRef.current);
      }
      programmaticTimerRef.current = window.setTimeout(() => {
        isProgrammaticMoveRef.current = false;
        programmaticTimerRef.current = null;
      }, durationMs);
    };

    useImperativeHandle(ref, () => ({
      flyTo: (center, zoom = 15.5, pitch, bearing) => {
        const m = mapRef.current;
        if (!m) return;
        const dur = mapPrefs.performanceMode ? 350 : 750;
        beginProgrammaticMove(dur + 60);
        m.stop();
        m.flyTo({
          center,
          zoom,
          pitch: pitch ?? m.getPitch(),
          bearing: bearing ?? m.getBearing(),
          padding: { top: 0, bottom: 0, left: 0, right: 0 },
          duration: dur,
          essential: true,
        });
      },
      fitBounds: (bbox, padding = 48) => {
        const m = mapRef.current;
        if (!m || latestPropsRef.current.isNavigating) return;
        beginProgrammaticMove(760);
        m.fitBounds(
          [
            [bbox[0], bbox[1]],
            [bbox[2], bbox[3]],
          ],
          { padding, duration: 700, pitch: m.getPitch() }
        );
      },
      fitCoordinates: (coords) => {
        const m = mapRef.current;
        if (!m || coords.length === 0 || latestPropsRef.current.isNavigating) return;
        const bounds = new maplibregl.LngLatBounds(coords[0], coords[0]);
        for (const c of coords) bounds.extend(c);
        beginProgrammaticMove(800);
        m.fitBounds(bounds, {
          padding: { top: 120, bottom: 210, left: 60, right: 60 },
          maxZoom: 16.5,
          pitch: 32,
          duration: 750,
        });
      },
      zoomIn: () => {
        const m = mapRef.current;
        if (!m) return;
        const base = manualZoomRef.current !== null && performance.now() < userZoomCooldownUntilRef.current
          ? manualZoomRef.current
          : m.getZoom();
        const nextZoom = Math.min(m.getMaxZoom(), base + 0.9);
        manualZoomRef.current = nextZoom;
        userZoomCooldownUntilRef.current = performance.now() + 340;
        beginProgrammaticMove(260);
        latestPropsRef.current.onManualZoomChange?.(true);
        m.easeTo({ zoom: nextZoom, duration: 220, essential: true });
      },
      zoomOut: () => {
        const m = mapRef.current;
        if (!m) return;
        const base = manualZoomRef.current !== null && performance.now() < userZoomCooldownUntilRef.current
          ? manualZoomRef.current
          : m.getZoom();
        const nextZoom = Math.max(m.getMinZoom(), base - 0.9);
        manualZoomRef.current = nextZoom;
        userZoomCooldownUntilRef.current = performance.now() + 340;
        beginProgrammaticMove(260);
        latestPropsRef.current.onManualZoomChange?.(true);
        m.easeTo({ zoom: nextZoom, duration: 220, essential: true });
      },
      resetNorth: () =>
        mapRef.current?.easeTo({ bearing: 0, duration: 300 }),
      setPitch: (pitch: number) =>
        mapRef.current?.easeTo({ pitch, duration: 320 }),
      resumeAutoFollow: () => {
        const m = mapRef.current;
        isUserZoomingRef.current = false;
        manualZoomRef.current = null;
        userZoomCooldownUntilRef.current = 0;
        latestPropsRef.current.onManualZoomChange?.(false);
        if (!m) return;
        const p = latestPropsRef.current;
        if (!p.carPosition) return;
        const targetZoom =
          p.isNavigating || p.carSpeedKmh >= 6
            ? computeAutoNavZoom(
                p.carSpeedKmh,
                p.junctionZoomActive,
                p.distanceToNextTurn,
                p.vehicleIconId
              )
            : 16.4;
        const targetPitch = p.isNavigating
          ? p.junctionZoomActive
            ? 65
            : Math.max(54, p.mapPrefs.defaultPitch)
          : Math.max(50, p.mapPrefs.defaultPitch);
        const targetBearing =
          p.isNavigating && p.mapPrefs.orientation === 'heading-up'
            ? p.carHeading
            : m.getBearing();
        const dur = p.mapPrefs.performanceMode ? 350 : 650;
        beginProgrammaticMove(dur + 60);
        m.stop();
        m.easeTo({
          center: [p.carPosition.lon, p.carPosition.lat],
          zoom: targetZoom,
          pitch: targetPitch,
          bearing: targetBearing,
          padding: computeNavPadding(containerRef.current, targetPitch, p.junctionZoomActive),
          duration: dur,
          essential: true,
        });
      },
      getVisibleBBox: () => {
        const m = mapRef.current;
        if (!m) return null;
        const b = m.getBounds();
        return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
      },
      getCenter: () => {
        const m = mapRef.current;
        if (!m) return { lat: 50.938, lon: 6.957 };
        const c = m.getCenter();
        return { lat: c.lat, lon: c.lng };
      },
    }));

    // Initialize MapLibre once
    useEffect(() => {
      if (!containerRef.current || mapRef.current) return;
      registerMapProtocols();

      const pmtilesSummary = getLocalPmtilesSummary();
      const makeStyleKey = (
        theme: 'day' | 'night',
        mp: MapPreferences,
        qt: ResolvedQualityTier,
        pm: typeof pmtilesSummary
      ) =>
        `${theme}-${mp.visualStyle}-${qt}-${mp.show3DBuildings ? 1 : 0}-${mp.show3DTerrain ? 1 : 0}-${pm.vectorSchema}`;

      const initialStyle = buildAchourMapStyle({
        visualStyle: mapPrefs.visualStyle,
        effectiveTheme,
        qualityTier,
        show3DBuildings: mapPrefs.show3DBuildings,
        show3DTerrain: mapPrefs.show3DTerrain,
        offlineVectorMinZoom: pmtilesSummary.minZoom,
        offlineVectorMaxZoom: pmtilesSummary.maxZoom,
        offlineVectorSchema: pmtilesSummary.vectorSchema,
        hasOfflineVector: pmtilesSummary.hasVectorArchive,
        hasOfflineAerial: pmtilesSummary.hasRasterAerial,
        hasOfflineDem: pmtilesSummary.hasRasterDem,
        tileCacheBust: pmtilesSummary.version,
      });
      styleKeyRef.current = makeStyleKey(effectiveTheme, mapPrefs, qualityTier, pmtilesSummary);
      lastPmtilesVersionRef.current = pmtilesSummary.version;
      pendingPmtilesReloadRef.current = false;
      const registeredProtocols = getRegisteredProtocolNames();
      console.info('[LOG 1] Protocols registered BEFORE MapLibre Map:', {
        achourOffline: registeredProtocols.includes('achour-offline'),
        achourRaster: registeredProtocols.includes('achour-raster'),
        achourGlyphs: registeredProtocols.includes('achour-glyphs'),
        pmtiles: registeredProtocols.includes('pmtiles'),
        all: registeredProtocols,
      });

      const dpr =
        qualityTier === 'lite'
          ? 1
          : Math.min(window.devicePixelRatio || 1, 2);

      const mountCenter: [number, number] = initialCenter
        ? [initialCenter.lon, initialCenter.lat]
        : [6.957, 50.938];

      const map = new maplibregl.Map({
        container: containerRef.current,
        style: initialStyle,
        center: mountCenter,
        zoom: 15.8,
        minZoom: 4,
        maxZoom: 19.6,
        pitch: mapPrefs.defaultPitch,
        bearing: 0,
        maxPitch: 70,
        touchZoomRotate: true,
        pixelRatio: dpr,
        attributionControl: { compact: true },
        canvasContextAttributes: { antialias: qualityTier !== 'lite' },
      });

      mapRef.current = map;

      const reapplyLayers = () => {
        const {
          effectiveTheme: t,
          mapPrefs: mp,
          qualityTier: qt,
          routes: r,
          selectedRouteId: sId,
          trafficSigns: ts,
          mapPois: mpPois,
          osmBuildings: ob,
          carPosition: cp,
          carHeading: ch,
          followCar: fc,
          junctionZoomActive: jza,
          activeManeuver: am,
          vehicleIconId: vId,
          vehicleColor: vCol,
          routeColor: rc,
          isOnline: isOnNow,
        } = latestPropsRef.current;
        const isDark = t === 'night' || mp.visualStyle === 'night-vision';
        ensure3DBuildingsLayer(
          map,
          mp.show3DBuildings,
          isDark,
          qt === 'lite',
          detailedBuildingsActiveRef.current
        );
        try {
          syncRouteLayers(map, r, sId, isDark, rc, true, (rid) =>
            latestPropsRef.current.onRouteLineClick?.(rid)
          );
          routeSignatureRef.current = computeRoutesSignature(r, sId);
          updateRouteLayerPaint(
            map,
            isDark,
            rc,
            traveledFractionRef.current.fraction,
            traveledFractionRef.current.active
          );
        } catch {
          // Will retry on next styledata/load
        }
        traveledFractionRef.current = { routeId: '', fraction: 0, active: false, ms: 0 };
        try {
          ensureHighwayContextLayers(map, isDark, jza);
        } catch {
          // Ignore optional context layer errors
        }
        try {
          syncPoiLayers(map, mpPois, isDark);
          syncVectorPoiCategoryFilter(map, mp.visiblePoiCategories);
        } catch {
          // Ignore POI layer errors so route & 3D layers stay intact
        }

        if (!map.getLayer('achour-3d-traffic-signs')) {
          const layer = new TrafficSigns3DLayer();
          signsLayerRef.current = layer;
          try {
            map.addLayer(layer);
          } catch {
            // Style may not yet be ready
          }
        }
        signsLayerRef.current?.updateSigns(ts, {
          isDark,
          performanceMode: qt === 'lite',
          carPosition: cp,
          followCar: fc,
        });

        if (!map.getLayer('achour-world-3d')) {
          const wLayer = new World3DLayer({
            onDetailedBuildingsActiveChange: (active) => {
              detailedBuildingsActiveRef.current = active;
              const lp = latestPropsRef.current;
              const darkNow = lp.effectiveTheme === 'night' || lp.mapPrefs.visualStyle === 'night-vision';
              ensure3DBuildingsLayer(
                map,
                lp.mapPrefs.show3DBuildings,
                darkNow,
                lp.qualityTier === 'lite',
                active
              );
            },
          });
          worldLayerRef.current = wLayer;
          try {
            map.addLayer(wLayer);
          } catch {
            // Style may not yet be ready
          }
        }
        const pmNow = getLocalPmtilesSummary();
        if (pendingPmtilesReloadRef.current || lastPmtilesVersionRef.current !== pmNow.version) {
          lastPmtilesVersionRef.current = pmNow.version;
          pendingPmtilesReloadRef.current = false;
          const bust = `?v=${pmNow.version}`;
          try {
            const vecSrc = map.getSource('achour_vec') as
              | (maplibregl.VectorTileSource & { minzoom?: number; maxzoom?: number })
              | undefined;
            if (vecSrc && typeof vecSrc.setTiles === 'function') {
              vecSrc.minzoom = 0;
              vecSrc.maxzoom = pmNow.hasVectorArchive
                ? Math.max(8, Math.min(16, pmNow.maxZoom))
                : Math.max(14, pmNow.maxZoom);
              vecSrc.setTiles([`achour-offline://{z}/{x}/{y}.pbf${bust}`]);
            }
            const aerialSrc = map.getSource('aerial_primary') as maplibregl.RasterTileSource | undefined;
            if (aerialSrc && typeof aerialSrc.setTiles === 'function') {
              aerialSrc.setTiles([`achour-raster://aerial/{z}/{x}/{y}.jpg${bust}`]);
            }
            const demSrc = map.getSource('achour_dem') as maplibregl.RasterDEMTileSource | undefined;
            if (demSrc && typeof demSrc.setTiles === 'function') {
              demSrc.setTiles([`achour-raster://dem/{z}/{x}/{y}.png${bust}`]);
            }
          } catch {
            // Keep existing style active without forcing full reload
          }
        }
        const activeRoute = r.find((item) => item.id === sId) ?? r[0] ?? null;
        worldLayerRef.current?.updateState({
          carPosition: cp,
          followCar: fc,
          carHeading: ch,
          vehicleIconId: vId,
          vehicleColor: vCol,
          isDark,
          visualStyle: mp.visualStyle,
          isOnline: isOnNow,
          hasOfflineAerial: pmNow.hasRasterAerial,
          qualityTier: qt,
          show3DBuildings: mp.show3DBuildings,
          showEnvironment3D: mp.showEnvironment3D,
          showAmbientTraffic: mp.showAmbientTraffic,
          route: activeRoute,
          activeManeuver: am,
          junctionZoomActive: jza,
          osmBuildings: ob,
        });
      };

      map.on('style.load', reapplyLayers);
      map.on('load', reapplyLayers);
      map.on('styledata', () => {
        const p = latestPropsRef.current;
        if (
          p.routes.length > 0 &&
          (!map.getSource('achour-route-active-src') ||
            !map.getLayer('achour-route-main') ||
            routeSignatureRef.current !== computeRoutesSignature(p.routes, p.selectedRouteId)) &&
          isStyleReady(map)
        ) {
          reapplyLayers();
        }
      });

      map.on('dragstart', (e) => {
        if (e.originalEvent) {
          latestPropsRef.current.onUserPan();
        }
      });
      map.on('zoomstart', (e) => {
        if (e.originalEvent && !isProgrammaticMoveRef.current) {
          isUserZoomingRef.current = true;
          userZoomCooldownUntilRef.current = performance.now() + 450;
          manualZoomRef.current = map.getZoom();
          latestPropsRef.current.onManualZoomChange?.(true);
        }
      });
      map.on('zoomend', (e) => {
        if (e.originalEvent && !isProgrammaticMoveRef.current) {
          isUserZoomingRef.current = false;
          userZoomCooldownUntilRef.current = performance.now() + 260;
          manualZoomRef.current = map.getZoom();
          latestPropsRef.current.onManualZoomChange?.(true);
        }
      });
      map.on('rotateend', () => onBearingChange(map.getBearing()));
      map.on('pitchend', () => onPitchChange(map.getPitch()));
      map.on('moveend', () => {
        const c = map.getCenter();
        latestPropsRef.current.onViewportMoveEnd?.({ lat: c.lat, lon: c.lng });
        map.triggerRepaint();
      });

      map.on('mousemove', (e: maplibregl.MapMouseEvent) => {
        const poiLayers = ['achour-osm-pois-layer', 'achour-vec-pois-layer'].filter((id) =>
          Boolean(map.getLayer(id))
        );
        if (poiLayers.length === 0) return;
        const hits = map.queryRenderedFeatures(e.point, { layers: poiLayers });
        map.getCanvas().style.cursor = hits.length > 0 ? 'pointer' : '';
      });

      map.on('click', (e: maplibregl.MapMouseEvent) => {
        const routeHits = map.getLayer('achour-route-alt')
          ? map.queryRenderedFeatures(e.point, { layers: ['achour-route-alt'] })
          : [];
        if (routeHits.length > 0) return;

        const poiLayers = ['achour-osm-pois-layer', 'achour-vec-pois-layer'].filter((id) =>
          Boolean(map.getLayer(id))
        );
        if (poiLayers.length > 0) {
          const bbox: [maplibregl.PointLike, maplibregl.PointLike] = [
            [e.point.x - 6, e.point.y - 6],
            [e.point.x + 6, e.point.y + 6],
          ];
          const poiHits = map.queryRenderedFeatures(bbox, { layers: poiLayers });
          if (poiHits.length > 0) {
            const hit = poiHits[0];
            const coords =
              hit.geometry.type === 'Point'
                ? (hit.geometry.coordinates as [number, number])
                : ([e.lngLat.lng, e.lngLat.lat] as [number, number]);
            const props = (hit.properties ?? {}) as Record<string, unknown>;
            const place = poiPropertiesToPlaceResult(
              props,
              coords[0],
              coords[1],
              latestPropsRef.current.isOnline
            );
            if (place) {
              latestPropsRef.current.onSelectMapPoi?.(place);
              return;
            }
          }
        }

        onMapLongPressOrClick({ lat: e.lngLat.lat, lon: e.lngLat.lng });
      });

      // Read-only error logging (NEVER calls setStyle; ignores AbortError and expected sparse 404 misses)
      let loggedFirstMapError = false;
      map.on('error', (e) => {
        const raw = (e as { error?: unknown; sourceId?: string } | null);
        const err = raw?.error as { status?: number; name?: string; message?: string } | string | undefined;
        if (!err) return;
        if (typeof err === 'object' && (err.name === 'AbortError' || err.status === 404)) return;
        if (!loggedFirstMapError) {
          loggedFirstMapError = true;
          console.error('[LOG 3] First unexpected map.on(error):', {
            message: typeof err === 'string' ? err : err.message,
            name: typeof err === 'object' ? err.name : undefined,
            status: typeof err === 'object' ? err.status : undefined,
            sourceId: raw?.sourceId,
          });
        }
      });

      const ro = new ResizeObserver(() => {
        map.resize();
      });
      if (containerRef.current) {
        ro.observe(containerRef.current);
      }

      return () => {
        ro.disconnect();
        carMarkerRef.current?.remove();
        destMarkerRef.current?.remove();
        signsLayerRef.current = null;
        worldLayerRef.current = null;
        map.remove();
        mapRef.current = null;
        carMarkerRef.current = null;
        destMarkerRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Re-render style cleanly when local PMTiles archives hydrate, import, or get removed
    useEffect(() => {
      const unsubscribe = subscribeLocalPmtilesChange(() => {
        setPmtilesTick((n) => n + 1);
      });
      void refreshOfflineRasterAvailability();
      return unsubscribe;
    }, []);

    useEffect(() => {
      void refreshOfflineRasterAvailability();
    }, [isOnline]);

    // Rebuild style ONLY for explicit visual changes (theme/style/quality/buildings/terrain/schema) —
    // NEVER on connectivity changes! Same-schema PMTiles imports/deletes reload tiles in place via `setTiles`.
    useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      const pm = getLocalPmtilesSummary();
      const nextKey = `${effectiveTheme}-${mapPrefs.visualStyle}-${qualityTier}-${mapPrefs.show3DBuildings ? 1 : 0}-${mapPrefs.show3DTerrain ? 1 : 0}-${pm.vectorSchema}`;
      const pmtilesChanged = lastPmtilesVersionRef.current !== pm.version;

      if (styleKeyRef.current === nextKey) {
        if (pmtilesChanged) {
          if (!isStyleReady(map)) {
            pendingPmtilesReloadRef.current = true;
            return;
          }
          lastPmtilesVersionRef.current = pm.version;
          pendingPmtilesReloadRef.current = false;
          const bust = `?v=${pm.version}`;
          let reloadedInPlace = false;
          try {
            const vecSrc = map.getSource('achour_vec') as
              | (maplibregl.VectorTileSource & { minzoom?: number; maxzoom?: number })
              | undefined;
            if (vecSrc && typeof vecSrc.setTiles === 'function') {
              vecSrc.minzoom = 0;
              vecSrc.maxzoom = pm.hasVectorArchive
                ? Math.max(8, Math.min(16, pm.maxZoom))
                : Math.max(14, pm.maxZoom);
              vecSrc.setTiles([`achour-offline://{z}/{x}/{y}.pbf${bust}`]);
              reloadedInPlace = true;
            }
            const aerialSrc = map.getSource('aerial_primary') as maplibregl.RasterTileSource | undefined;
            if (aerialSrc && typeof aerialSrc.setTiles === 'function') {
              aerialSrc.setTiles([`achour-raster://aerial/{z}/{x}/{y}.jpg${bust}`]);
            }
            const demSrc = map.getSource('achour_dem') as maplibregl.RasterDEMTileSource | undefined;
            if (demSrc && typeof demSrc.setTiles === 'function') {
              demSrc.setTiles([`achour-raster://dem/{z}/{x}/{y}.png${bust}`]);
            }
          } catch {
            reloadedInPlace = false;
          }
          if (reloadedInPlace) {
            map.triggerRepaint();
            return;
          }
        } else {
          return;
        }
      }

      styleKeyRef.current = nextKey;
      lastPmtilesVersionRef.current = pm.version;
      pendingPmtilesReloadRef.current = false;

      const nextStyle = buildAchourMapStyle({
        visualStyle: mapPrefs.visualStyle,
        effectiveTheme,
        qualityTier,
        show3DBuildings: mapPrefs.show3DBuildings,
        show3DTerrain: mapPrefs.show3DTerrain,
        offlineVectorMinZoom: pm.minZoom,
        offlineVectorMaxZoom: pm.maxZoom,
        offlineVectorSchema: pm.vectorSchema,
        hasOfflineVector: pm.hasVectorArchive,
        hasOfflineAerial: pm.hasRasterAerial,
        hasOfflineDem: pm.hasRasterDem,
        tileCacheBust: pm.version,
      });

      map.setStyle(nextStyle, { diff: false });
    }, [
      effectiveTheme,
      mapPrefs.visualStyle,
      mapPrefs.show3DBuildings,
      mapPrefs.show3DTerrain,
      qualityTier,
      pmtilesTick,
    ]);

    // Update 3D buildings toggle without reloading full style
    useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      ensure3DBuildingsLayer(
        map,
        mapPrefs.show3DBuildings,
        effectiveTheme === 'night' || mapPrefs.visualStyle === 'night-vision',
        qualityTier === 'lite',
        detailedBuildingsActiveRef.current
      );
    }, [mapPrefs.show3DBuildings, mapPrefs.visualStyle, qualityTier, effectiveTheme]);

    // Update highway ramp emphasis dynamically when entering/exiting Autobahn junction zone
    useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      const isDark = effectiveTheme === 'night' || mapPrefs.visualStyle === 'night-vision';
      updateHighwayRampEmphasis(map, isDark, junctionZoomActive);
    }, [junctionZoomActive, effectiveTheme, mapPrefs.visualStyle]);

    // Sync route GeoJSON sources whenever route geometry/selection or navigation state resets
    useEffect(() => {
      const map = mapRef.current;
      if (!map || !isStyleReady(map)) return;
      const nextSig = computeRoutesSignature(routes, selectedRouteId);
      const missingLayer = routes.length > 0 && !map.getLayer('achour-route-main');
      const needsDataRefresh =
        nextSig !== routeSignatureRef.current ||
        missingLayer ||
        (isNavigating && !prevNavigatingRef.current);

      const lp = latestPropsRef.current;
      const isDark = lp.effectiveTheme === 'night' || lp.mapPrefs.visualStyle === 'night-vision';
      try {
        syncRouteLayers(
          map,
          routes,
          selectedRouteId,
          isDark,
          lp.routeColor,
          needsDataRefresh,
          (rid) => latestPropsRef.current.onRouteLineClick?.(rid)
        );
        routeSignatureRef.current = nextSig;
        if (needsDataRefresh) {
          traveledFractionRef.current = { routeId: '', fraction: 0, active: false, ms: 0 };
          updateRouteLayerPaint(map, isDark, lp.routeColor, 0, false);
        }
      } catch {
        // Style transition in progress — styledata/style.load listener will reapply
      }
    }, [routes, selectedRouteId, isNavigating, pmtilesTick]);

    // Update route colors cleanly when theme or user route color changes (zero GeoJSON source updates)
    useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      const isDark = effectiveTheme === 'night' || mapPrefs.visualStyle === 'night-vision';
      updateRouteLayerPaint(
        map,
        isDark,
        routeColor,
        traveledFractionRef.current.fraction,
        traveledFractionRef.current.active
      );
    }, [effectiveTheme, mapPrefs.visualStyle, routeColor]);

    // Update traveled progress purely via GPU line-gradient on its static source — ZERO GeoJSON setData flicker!
    useEffect(() => {
      const map = mapRef.current;
      if (!map || !isStyleReady(map) || !map.getLayer('achour-route-traveled')) return;

      const activeRoute = routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null;
      const isDark = effectiveTheme === 'night' || mapPrefs.visualStyle === 'night-vision';
      const traveledColor = isDark ? '#334155' : '#94a3b8';

      if (!isNavigating || !activeRoute || !carPosition || activeRoute.coordinates.length < 2) {
        if (traveledFractionRef.current.active) {
          traveledFractionRef.current = { routeId: '', fraction: 0, active: false, ms: 0 };
          try {
            map.setPaintProperty('achour-route-traveled', 'line-opacity', 0);
          } catch {
            // Ignore transient state
          }
        }
        return;
      }

      const now = performance.now();
      const cache = traveledFractionRef.current;
      const match = closestPointOnRoute(carPosition, activeRoute.coordinates);
      const totalM = Math.max(1, activeRoute.distanceMeters);
      const traveledM = Math.max(0, totalM - match.remainingMeters);
      const fraction = Math.max(0.0005, Math.min(0.998, traveledM / totalM));

      const routeChanged = cache.routeId !== activeRoute.id;
      const forwardDelta = fraction - cache.fraction;
      // Only move traveled tail forward in meaningful steps so terrain drape / GPS noise never flickers the route line.
      const shouldSync =
        !cache.active ||
        routeChanged ||
        (now - cache.ms >= 3500 && forwardDelta >= 0.02);

      if (!shouldSync) return;

      try {
        map.setPaintProperty(
          'achour-route-traveled',
          'line-gradient',
          buildTraveledGradient(fraction, traveledColor)
        );
        if (!cache.active || routeChanged) {
          map.setPaintProperty('achour-route-traveled', 'line-opacity', 0.94);
        }
      } catch {
        // Ignore transient style state
      }
      traveledFractionRef.current = {
        routeId: activeRoute.id,
        fraction,
        active: true,
        ms: now,
      };
    }, [routes, selectedRouteId, carPosition, isNavigating, effectiveTheme, mapPrefs.visualStyle]);

    // Sync real OSM & offline POIs (fuel stations, supermarkets, shops, named buildings)
    useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      const isDark = effectiveTheme === 'night' || mapPrefs.visualStyle === 'night-vision';
      syncPoiLayers(map, mapPois, isDark);
      syncVectorPoiCategoryFilter(map, mapPrefs.visiblePoiCategories);
    }, [mapPois, effectiveTheme, mapPrefs.visualStyle, mapPrefs.visiblePoiCategories, pmtilesTick]);

    // Sync real 3D traffic signs inside the MapLibre WebGL scene
    useEffect(() => {
      const layer = signsLayerRef.current;
      if (!layer) return;
      layer.updateSigns(trafficSigns, {
        isDark: effectiveTheme === 'night' || mapPrefs.visualStyle === 'night-vision',
        performanceMode: qualityTier === 'lite',
        carPosition,
        followCar,
      });
    }, [trafficSigns, effectiveTheme, mapPrefs.visualStyle, qualityTier, carPosition, followCar]);

    // Sync real 3D vehicle, headlights, buildings, junction lane/chevron guides, trees, lamps & optional ambient traffic
    useEffect(() => {
      const layer = worldLayerRef.current;
      if (!layer) return;
      const activeRoute = routes.find((item) => item.id === selectedRouteId) ?? routes[0] ?? null;
      const isDark = effectiveTheme === 'night' || mapPrefs.visualStyle === 'night-vision';
      layer.updateState({
        carPosition,
        followCar,
        carHeading,
        vehicleIconId,
        vehicleColor,
        isDark,
        visualStyle: mapPrefs.visualStyle,
        isOnline,
        hasOfflineAerial: getLocalPmtilesSummary().hasRasterAerial,
        qualityTier,
        show3DBuildings: mapPrefs.show3DBuildings,
        showEnvironment3D: mapPrefs.showEnvironment3D,
        showAmbientTraffic: mapPrefs.showAmbientTraffic,
        route: activeRoute,
        activeManeuver,
        junctionZoomActive,
        osmBuildings,
      });
    }, [
      carPosition,
      followCar,
      carHeading,
      vehicleIconId,
      vehicleColor,
      effectiveTheme,
      mapPrefs.visualStyle,
      isOnline,
      pmtilesTick,
      mapPrefs.show3DBuildings,
      mapPrefs.showEnvironment3D,
      mapPrefs.showAmbientTraffic,
      qualityTier,
      routes,
      selectedRouteId,
      activeManeuver,
      junctionZoomActive,
      osmBuildings,
    ]);

    // Update destination marker
    useEffect(() => {
      const map = mapRef.current;
      if (!map) return;
      if (!selectedPlace) {
        destMarkerRef.current?.remove();
        destMarkerRef.current = null;
        return;
      }
      if (!destMarkerRef.current) {
        destMarkerRef.current = new maplibregl.Marker({
          element: createDestinationMarkerElement(),
          anchor: 'bottom',
        })
          .setLngLat([selectedPlace.lon, selectedPlace.lat])
          .addTo(map);
      } else {
        destMarkerRef.current.setLngLat([selectedPlace.lon, selectedPlace.lat]);
      }
    }, [selectedPlace]);

    // Update 2D fallback marker ONLY when user explicitly picks flat 'arrow-classic'
    useEffect(() => {
      if (vehicleIconId !== 'arrow-classic') {
        carMarkerRef.current?.remove();
        carMarkerRef.current = null;
        carMarkerElRef.current = null;
        return;
      }
      if (carMarkerElRef.current) {
        renderCarMarkerInner(carMarkerElRef.current, vehicleIconId, vehicleColor);
      }
    }, [vehicleIconId, vehicleColor]);

    // Smooth camera chase + smart auto-zoom + manual zoom respect
    useEffect(() => {
      const map = mapRef.current;
      if (!map || !carPosition) return;

      if (vehicleIconId === 'arrow-classic') {
        if (!carMarkerRef.current) {
          const el = createCarMarkerElement(vehicleIconId, vehicleColor);
          carMarkerElRef.current = el;
          carMarkerRef.current = new maplibregl.Marker({
            element: el,
            rotationAlignment: 'map',
            pitchAlignment: 'map',
          })
            .setLngLat([carPosition.lon, carPosition.lat])
            .setRotation(carHeading)
            .addTo(map);
        } else {
          carMarkerRef.current.setLngLat([carPosition.lon, carPosition.lat]);
          carMarkerRef.current.setRotation(carHeading);
        }
      }

      const navJustStarted = isNavigating && !prevNavigatingRef.current;
      const navJustStopped = !isNavigating && prevNavigatingRef.current;
      prevNavigatingRef.current = isNavigating;

      const junctionChanged = junctionZoomActive !== prevJunctionZoomRef.current;
      prevJunctionZoomRef.current = junctionZoomActive;

      if (navJustStarted || navJustStopped) {
        isUserZoomingRef.current = false;
        manualZoomRef.current = null;
        userZoomCooldownUntilRef.current = 0;
        latestPropsRef.current.onManualZoomChange?.(false);
        if (navJustStarted) {
          map.stop();
        }
      }

      if (followCar) {
        // Never abort an active user pinch/wheel/+/- zoom animation!
        if (!navJustStarted && (isUserZoomingRef.current || performance.now() < userZoomCooldownUntilRef.current)) {
          return;
        }

        let targetBearing =
          mapPrefs.orientation === 'heading-up' && (isNavigating || carSpeedKmh >= 6)
            ? carHeading
            : map.getBearing();
        if (
          junctionZoomActive &&
          mapPrefs.orientation === 'heading-up' &&
          activeManeuver?.junctionGeometry &&
          distanceToNextTurn <= 340
        ) {
          // Subtle anticipatory camera framing toward diverging exit/ramp while keeping mainline clearly visible
          const delta = Math.max(-35, Math.min(35, activeManeuver.junctionGeometry.takenDeltaDeg));
          targetBearing = (carHeading + delta * 0.28 + 360) % 360;
        }
        const currBearing = map.getBearing();
        let bearingDelta = ((targetBearing - currBearing + 540) % 360) - 180;
        const smoothedBearing =
          Math.abs(bearingDelta) < 2.2 ? currBearing : currBearing + bearingDelta;

        const targetPitch = isNavigating
          ? junctionZoomActive
            ? 65
            : carSpeedKmh >= 95
              ? Math.max(58, mapPrefs.defaultPitch)
              : Math.max(54, mapPrefs.defaultPitch)
          : carSpeedKmh >= 6
            ? Math.max(50, mapPrefs.defaultPitch)
            : map.getPitch();

        const easeOpts: maplibregl.EaseToOptions = {
          center: [carPosition.lon, carPosition.lat],
          bearing: smoothedBearing,
          pitch: targetPitch,
          padding:
            isNavigating || carSpeedKmh >= 6
              ? computeNavPadding(containerRef.current, targetPitch, junctionZoomActive)
              : { top: 0, bottom: 0, left: 0, right: 0 },
          duration:
            navJustStarted || junctionChanged
              ? 680
              : qualityTier === 'lite'
                ? 220
                : 380,
          easing: (t: number) => (navJustStarted || junctionChanged ? 1 - Math.pow(1 - t, 3) : t),
          essential: true,
        };

        // Automatically adjust zoom smoothly based on speed, road, and upcoming turn distance
        let targetZoom = map.getZoom();
        if ((isNavigating || carSpeedKmh >= 6) && manualZoomRef.current === null) {
          const desiredZoom = computeAutoNavZoom(
            carSpeedKmh,
            junctionZoomActive,
            distanceToNextTurn,
            vehicleIconId
          );
          const currentZoom = map.getZoom();
          const zoomDiff = Math.abs(desiredZoom - currentZoom);
          if (navJustStarted || junctionChanged) {
            easeOpts.zoom = desiredZoom;
            targetZoom = desiredZoom;
          } else if (zoomDiff > 0.28) {
            // Gently damp zoom steps so camera never jerks abruptly on speed fluctuations
            targetZoom = currentZoom + Math.sign(desiredZoom - currentZoom) * Math.min(0.42, zoomDiff * 0.55);
            easeOpts.zoom = targetZoom;
          }
        } else if (manualZoomRef.current !== null && Math.abs(manualZoomRef.current - map.getZoom()) > 0.12) {
          easeOpts.zoom = manualZoomRef.current;
          targetZoom = manualZoomRef.current;
        }

        // Skip redundant easeTo calls triggered by sub-meter GPS noise or countdown ticks so the route ribbon stays rock-solid.
        const prevCam = lastCameraTargetRef.current;
        const distM = prevCam
          ? Math.hypot(
              (carPosition.lat - prevCam.lat) * 111320,
              (carPosition.lon - prevCam.lon) * Math.cos((carPosition.lat * Math.PI) / 180) * 111320
            )
          : Infinity;
        const bearingChange = prevCam
          ? Math.abs(((smoothedBearing - prevCam.bearing + 540) % 360) - 180)
          : Infinity;
        const pitchChange = prevCam ? Math.abs(targetPitch - prevCam.pitch) : Infinity;
        const zoomChange = prevCam ? Math.abs(targetZoom - prevCam.zoom) : Infinity;

        if (
          navJustStarted ||
          navJustStopped ||
          junctionChanged ||
          distM >= 1.5 ||
          bearingChange >= 1.8 ||
          pitchChange >= 0.8 ||
          zoomChange >= 0.15
        ) {
          lastCameraTargetRef.current = {
            lat: carPosition.lat,
            lon: carPosition.lon,
            bearing: smoothedBearing,
            pitch: targetPitch,
            zoom: targetZoom,
          };
          beginProgrammaticMove((easeOpts.duration ?? 380) + 60);
          map.easeTo(easeOpts);
        }
      }
    }, [
      carPosition,
      carHeading,
      carSpeedKmh,
      vehicleIconId,
      vehicleColor,
      followCar,
      isNavigating,
      junctionZoomActive,
      activeManeuver,
      distanceToNextTurn,
      mapPrefs.orientation,
      mapPrefs.defaultPitch,
      qualityTier,
    ]);

    return (
      <div
        ref={containerRef}
        className="w-full h-full bg-slate-200 dark:bg-slate-950"
        aria-label="Achour Navigation 3D Map"
      />
    );
  }
);
