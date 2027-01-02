import * as maplibregl from 'maplibre-gl';
import {
  BBox,
  MapVisualStyleId,
  ResolvedQualityTier,
} from '../../types/navigation';

export interface AerialSourceSpec {
  id: string;
  label: string;
  countryCode: string;
  regionHint?: string;
  license: string;
  offlineAllowed: boolean;
  resolutionCm: number;
  /** [west, south, east, north] */
  bounds: BBox;
  minzoom: number;
  maxzoom: number;
  /** Tile template for MapLibre raster source (may contain {bbox-epsg-3857} or {z}/{x}/{y}) */
  tileUrl: string;
  isWms?: boolean;
  attribution: string;
}

/**
 * Verified free, open-licensed, CORS-enabled aerial orthophoto sources covering
 * Europe (Sentinel-2 mosaic) with high-resolution national/state orthophoto priority
 * for Germany (10–20 cm DOP) and the Netherlands (8–25 cm PDOK Luchtfoto HR).
 *
 * ZERO paid/restricted Google Photorealistic 3D Tiles — every priority source
 * permits local offline caching under open-government licenses (CC0 / dl-de).
 */
export const AERIAL_SOURCES: AerialSourceSpec[] = [
  {
    id: 'world-imagery',
    label: 'Esri World Imagery',
    countryCode: 'GLOBAL',
    license: 'Free public tiles (attribution required)',
    offlineAllowed: false,
    resolutionCm: 30,
    bounds: [-180, -85.051129, 180, 85.051129],
    minzoom: 0,
    maxzoom: 19,
    tileUrl:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri',
  },
  {
    id: 'eu-sentinel2',
    label: 'EOX Sentinel-2 Cloudless 2024',
    countryCode: 'EU',
    license: 'CC BY 4.0',
    offlineAllowed: false, // Streaming base; check EOX commercial bulk terms before full offline repackaging
    resolutionCm: 1000,
    bounds: [-25, 34, 46, 72],
    minzoom: 0,
    maxzoom: 14,
    tileUrl:
      'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg',
    attribution: 'Sentinel-2 cloudless by EOX (CC BY 4.0)',
  },
  {
    id: 'nl-pdok-hr',
    label: 'PDOK Luchtfoto HR (NL)',
    countryCode: 'NL',
    license: 'CC0 1.0',
    offlineAllowed: true,
    resolutionCm: 8,
    bounds: [3.35, 50.74, 7.23, 53.56],
    minzoom: 12,
    maxzoom: 20,
    tileUrl:
      'https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/{z}/{x}/{y}.jpeg',
    attribution: '© PDOK / Beeldmateriaal Nederland (CC0)',
  },
  {
    id: 'de-nrw-dop10',
    label: 'Geobasis NRW DOP10',
    countryCode: 'DE',
    regionHint: 'de-nw',
    license: 'dl-de/zero-2-0',
    offlineAllowed: true,
    resolutionCm: 10,
    bounds: [5.86, 50.32, 9.47, 52.54],
    minzoom: 13,
    maxzoom: 21,
    tileUrl:
      'https://www.wms.nrw.de/geobasis/wms_nw_dop?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=nw_dop_rgb&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=512&HEIGHT=512&FORMAT=image/png&TRANSPARENT=TRUE',
    isWms: true,
    attribution: '© Geobasis NRW (dl-de/zero-2-0)',
  },
  {
    id: 'de-by-dop20',
    label: 'LDBV Bayern DOP20',
    countryCode: 'DE',
    regionHint: 'de-by',
    license: 'dl-de/by-2-0',
    offlineAllowed: true,
    resolutionCm: 20,
    bounds: [8.97, 47.27, 13.84, 50.57],
    minzoom: 12,
    maxzoom: 19,
    tileUrl:
      'https://geoservices.bayern.de/od/wms/dop/v1/dop20?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=by_dop20c&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=512&HEIGHT=512&FORMAT=image/jpeg',
    isWms: true,
    attribution: '© Bayerische Vermessungsverwaltung (dl-de/by-2-0)',
  },
  {
    id: 'de-ni-dop20',
    label: 'LGLN Niedersachsen DOP20',
    countryCode: 'DE',
    regionHint: 'de-ni',
    license: 'dl-de/by-2-0',
    offlineAllowed: true,
    resolutionCm: 20,
    bounds: [6.65, 51.29, 11.60, 53.90],
    minzoom: 12,
    maxzoom: 19,
    tileUrl:
      'https://opendata.lgln.niedersachsen.de/doorman/noauth/dop_wms?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1&LAYERS=ni_dop20&STYLES=&SRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=512&HEIGHT=512&FORMAT=image/jpeg',
    isWms: true,
    attribution: '© LGLN Niedersachsen (dl-de/by-2-0)',
  },
  {
    id: 'de-he-dop20',
    label: 'HVBG Hessen DOP20',
    countryCode: 'DE',
    regionHint: 'de-he',
    license: 'dl-de/by-2-0',
    offlineAllowed: true,
    resolutionCm: 20,
    bounds: [7.77, 49.39, 10.24, 51.66],
    minzoom: 12,
    maxzoom: 19,
    tileUrl:
      'https://www.gds-srv.hessen.de/cgi-bin/lika-services/ogc-free-images.ows?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=he_dop20_rgb&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=512&HEIGHT=512&FORMAT=image/jpeg',
    isWms: true,
    attribution: '© HVBG Hessen (dl-de/by-2-0)',
  },
  {
    id: 'de-bebb-dop20',
    label: 'LGB Berlin/Brandenburg DOP20c',
    countryCode: 'DE',
    regionHint: 'de-bb',
    license: 'dl-de/by-2-0',
    offlineAllowed: true,
    resolutionCm: 20,
    bounds: [11.26, 51.35, 14.77, 53.56],
    minzoom: 12,
    maxzoom: 19,
    tileUrl:
      'https://isk.geobasis-bb.de/mapproxy/dop20c/service/wms?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=bebb_dop20c&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=512&HEIGHT=512&FORMAT=image/jpeg',
    isWms: true,
    attribution: '© GeoBasis-DE/LGB (dl-de/by-2-0)',
  },
];

export const TERRAIN_DEM_TILE_URL =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

export const OPENMAPTILES_VECTOR_SOURCE_URL = 'https://tiles.openfreemap.org/planet';

function bboxIntersects(a: BBox, b: BBox): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

/**
 * Selects the highest-resolution open-licensed aerial orthophoto source overlapping
 * the given bounding box (for downloading real aerial tiles offline).
 */
export function resolveAerialSourceForBBox(bbox: BBox): AerialSourceSpec {
  const highResMatches = AERIAL_SOURCES.filter(
    (s) => s.id !== 'eu-sentinel2' && s.offlineAllowed && bboxIntersects(s.bounds, bbox)
  );
  if (highResMatches.length === 0) {
    return AERIAL_SOURCES[0];
  }
  // Pick sharpest resolution (lowest cm/pixel)
  return highResMatches.sort((a, b) => a.resolutionCm - b.resolutionCm)[0];
}

/** Converts standard XYZ tile indices into Web Mercator EPSG:3857 BBOX string for WMS GetMap */
export function tileToWebMercatorBBox(z: number, x: number, y: number): string {
  const world = 20037508.342789244;
  const n = Math.pow(2, z);
  const res = (world * 2) / n;
  const minX = -world + x * res;
  const maxX = -world + (x + 1) * res;
  const maxY = world - y * res;
  const minY = world - (y + 1) * res;
  return `${minX.toFixed(2)},${minY.toFixed(2)},${maxX.toFixed(2)},${maxY.toFixed(2)}`;
}

/** Resolves a concrete fetch URL for a single aerial tile (XYZ, TMS, or WMS GetMap) */
export function buildAerialTileFetchUrl(
  spec: AerialSourceSpec,
  z: number,
  x: number,
  y: number
): string {
  if (spec.isWms) {
    const bboxStr = tileToWebMercatorBBox(z, x, y);
    return spec.tileUrl.replace('{bbox-epsg-3857}', bboxStr);
  }
  return spec.tileUrl
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));
}

export interface AchourStyleOptions {
  visualStyle: MapVisualStyleId;
  effectiveTheme: 'day' | 'night';
  /** @deprecated Connectivity no longer alters the map style. Retained for caller compatibility. */
  isOnline?: boolean;
  qualityTier: ResolvedQualityTier;
  show3DBuildings: boolean;
  show3DTerrain: boolean;
  offlineVectorMinZoom?: number;
  offlineVectorMaxZoom?: number;
  offlineVectorSchema?: 'openmaptiles' | 'protomaps' | 'librescoot' | 'unknown';
  hasOfflineVector?: boolean;
  hasOfflineAerial?: boolean;
  hasOfflineDem?: boolean;
  tileCacheBust?: number | string;
}

/**
 * Builds the SINGLE permanent **Achour Navigation 3D Map Style**.
 *
 * ZERO dependence on `navigator.onLine`, Airplane Mode, or style swapping:
 *   1. Vector tiles ALWAYS flow through `achour-offline://` (local PMTiles -> IDB -> LRU -> reachable network -> sparse parent 404).
 *   2. Aerial orthophotos & Terrarium DEM ALWAYS flow through `achour-raster://` (local PMTiles -> IDB -> LRU -> reachable network -> transparent 404).
 *   3. Glyphs ALWAYS flow through `achour-glyphs://` (LRU -> reachable network -> immediate 404 so MapLibre uses local TinySDF).
 *   4. Landuse / park / wood vector layers sit BELOW `achour-aerial-primary`, so missing aerial tiles
 *      transparently reveal the full-color Achour vector base underneath — per tile, zero flash, zero `setStyle`.
 *   5. Roads and height-graded 3D buildings stay crisp and legible at all zooms without fading out.
 */
export function buildAchourMapStyle(opts: AchourStyleOptions): maplibregl.StyleSpecification {
  const isNight = opts.effectiveTheme === 'night' || opts.visualStyle === 'night-vision';
  const showAerial =
    opts.visualStyle === 'photorealistic' || opts.visualStyle === 'hybrid-3d' || opts.visualStyle === 'night-vision';
  const isHybrid = opts.visualStyle === 'hybrid-3d';
  const useTerrain = opts.show3DTerrain && opts.qualityTier !== 'lite';
  const useProtomaps = opts.offlineVectorSchema === 'protomaps';
  const useLibrescoot = opts.offlineVectorSchema === 'librescoot';
  const maxAerialZoom = opts.qualityTier === 'lite' ? 18 : 19;
  const maxVectorZoom =
    opts.hasOfflineVector &&
    typeof opts.offlineVectorMaxZoom === 'number' &&
    Number.isFinite(opts.offlineVectorMaxZoom)
      ? Math.max(8, Math.min(16, opts.offlineVectorMaxZoom))
      : Math.max(14, opts.offlineVectorMaxZoom ?? 14);
  const bustQuery = opts.tileCacheBust !== undefined ? `?v=${encodeURIComponent(String(opts.tileCacheBust))}` : '';

  // Clean high-contrast base canvas revealed seamlessly wherever aerial tiles are absent
  const bg = isNight ? '#0f172a' : '#ebe8e1';

  const aerialSaturation: maplibregl.DataDrivenPropertyValueSpecification<number> = isNight
    ? -0.18
    : isHybrid
      ? -0.22
      : ['interpolate', ['linear'], ['zoom'], 15, 0.0, 19.5, 0.04];
  const aerialContrast: maplibregl.DataDrivenPropertyValueSpecification<number> = isNight
    ? ['interpolate', ['linear'], ['zoom'], 15, 0.08, 19.0, 0.14]
    : isHybrid
      ? -0.05
      : ['interpolate', ['linear'], ['zoom'], 14.5, 0.02, 18.0, 0.09, 19.5, 0.11];
  const aerialBrightnessMax = isNight ? 0.74 : isHybrid ? 0.88 : 1.0;
  const aerialBrightnessMin = isNight ? 0.05 : 0.0;
  const aerialOpacity = isHybrid ? 0.65 : isNight ? 0.88 : 1.0;

  // Unified crisp Achour navigation palette — clean asphalt/slate identity with ZERO white casings or orange/amber overlays
  const motorwayCore = isNight ? '#24344d' : isHybrid ? '#334155' : '#1e293b';
  const roadMajorCore = isNight ? '#334155' : isHybrid ? '#475569' : '#334155';
  const roadMinorCore = isNight ? '#1e293b' : '#475569';
  const roadOpacity = isHybrid ? 0.90 : isNight ? 0.92 : 0.88;

  const buildingColorDay = '#e0cfb7';
  const buildingColorMidDay = '#c6d1de';
  const buildingColorHighDay = '#6489b0';
  const buildingColorNight = '#304769';
  const buildingColorHighNight = '#4d73a8';

  const sources: Record<string, maplibregl.SourceSpecification> = {};

  // 1. Unified local-first vector source (never swaps URL on connectivity changes)
  sources.achour_vec = {
    type: 'vector',
    tiles: [`achour-offline://{z}/{x}/{y}.pbf${bustQuery}`],
    minzoom: 0,
    maxzoom: maxVectorZoom,
    sparse: true,
  };

  // 2. Unified local-first Terrain DEM source
  if (useTerrain) {
    sources.achour_dem = {
      type: 'raster-dem',
      tiles: [`achour-raster://dem/{z}/{x}/{y}.png${bustQuery}`],
      tileSize: 256,
      encoding: 'terrarium',
      maxzoom: 15,
      attribution: 'Terrain: AWS Open Data / Mapzen Terrarium',
    };
  }

  // 3. Unified local-first aerial imagery source
  if (showAerial) {
    sources.aerial_primary = {
      type: 'raster',
      tiles: [`achour-raster://aerial/{z}/{x}/{y}.jpg${bustQuery}`],
      tileSize: 256,
      minzoom: 0,
      maxzoom: 21,
      attribution: 'Tiles © Esri / Offline Orthophotos (CC0 / dl-de)',
    };
  }

  const layers: maplibregl.LayerSpecification[] = [
    {
      id: 'achour-bg',
      type: 'background',
      paint: { 'background-color': bg },
    },
    // Vector landuse/park/wood ALWAYS sit UNDER `achour-aerial-primary`.
    // Online (aerial present): photorealistic imagery covers them naturally.
    // Offline / tunnel / 404 (aerial absent): missing aerial tiles are transparent and reveal
    // this complete full-color Achour vector base underneath with zero `setStyle` or blank canvas.
    {
      id: 'achour-landuse-urban',
      type: 'fill',
      source: 'achour_vec',
      'source-layer': useLibrescoot ? 'land' : 'landuse',
      filter: useLibrescoot || useProtomaps
        ? [
            'in',
            ['get', 'kind'],
            [
              'literal',
              [
                'residential',
                'commercial',
                'industrial',
                'retail',
                'allotments',
                'cemetery',
                'education',
                'schoolyard',
                'religious',
                'garages',
                'brownfield',
                'construction',
                'sports_centre',
                'stadium',
              ],
            ],
          ]
        : ['in', ['get', 'class'], ['literal', ['residential', 'commercial', 'industrial', 'retail', 'suburb']]],
      minzoom: 10.5,
      paint: {
        'fill-color': isNight
          ? [
              'match',
              ['get', useLibrescoot || useProtomaps ? 'kind' : 'class'],
              'industrial',
              '#182438',
              'commercial',
              '#1c2b42',
              'retail',
              '#212d45',
              '#152236',
            ]
          : [
              'match',
              ['get', useLibrescoot || useProtomaps ? 'kind' : 'class'],
              'industrial',
              '#cfd4da',
              'commercial',
              '#dcd8d0',
              'retail',
              '#e3dad1',
              '#d7dbd6',
            ],
        'fill-opacity': 0.78,
      },
    },
    {
      id: 'achour-landcover-park',
      type: 'fill',
      source: 'achour_vec',
      'source-layer': useLibrescoot ? 'land' : useProtomaps ? 'landuse' : 'park',
      ...(useLibrescoot || useProtomaps
        ? {
            filter: [
              'in',
              ['get', 'kind'],
              [
                'literal',
                [
                  'park',
                  'nature_reserve',
                  'national_park',
                  'garden',
                  'golf_course',
                  'recreation_ground',
                  'pitch',
                  'playground',
                  'village_green',
                  'common',
                  'greenfield',
                  'flowerbed',
                  'miniature_golf',
                ],
              ],
            ] as maplibregl.FilterSpecification,
          }
        : {}),
      paint: {
        'fill-color': isNight ? '#1b4b3b' : '#3f7d4b',
        'fill-opacity': 0.56,
      },
    },
    {
      id: 'achour-landcover-wood',
      type: 'fill',
      source: 'achour_vec',
      'source-layer': useLibrescoot ? 'land' : useProtomaps ? 'landuse' : 'landcover',
      filter: useLibrescoot || useProtomaps
        ? [
            'in',
            ['get', 'kind'],
            ['literal', ['forest', 'wood', 'grass', 'grassland', 'meadow', 'farmland', 'scrub', 'heath', 'wetland', 'orchard', 'shrubbery']],
          ]
        : ['in', ['get', 'class'], ['literal', ['wood', 'forest', 'grass']]],
      paint: {
        'fill-color': isNight ? '#174032' : '#366f42',
        'fill-opacity': 0.5,
      },
    },
  ];

  // Aerial raster sits cleanly above base landuse/parks and below water/roads/3D buildings.
  // Zero fade duration eliminates flashing while driving through tunnels or dead zones.
  if (showAerial) {
    layers.push({
      id: 'achour-aerial-primary',
      type: 'raster',
      source: 'aerial_primary',
      paint: {
        'raster-opacity': aerialOpacity,
        'raster-saturation': aerialSaturation,
        'raster-contrast': aerialContrast,
        'raster-brightness-min': aerialBrightnessMin,
        'raster-brightness-max': aerialBrightnessMax,
        'raster-fade-duration': 0,
        'raster-resampling': 'linear',
      },
    });
  }

  // Balanced moonlit hillshade for hills & valleys, fading smoothly at close street zoom so aerial photos stay sharp
  if (useTerrain) {
    layers.push({
      id: 'achour-hillshade',
      type: 'hillshade',
      source: 'achour_dem',
      paint: {
        'hillshade-exaggeration': [
          'interpolate',
          ['linear'],
          ['zoom'],
          14.6,
          isNight ? 0.42 : 0.36,
          16.4,
          0.0,
        ],
        'hillshade-shadow-color': isNight ? '#071120' : '#1e293b',
        'hillshade-highlight-color': isNight ? '#6d8ec2' : '#fffdf8',
        'hillshade-accent-color': isNight ? '#1e3352' : '#334155',
      },
    });
  }

  // Crisp water geometry drawn above aerial so rivers (e.g. Rhine) and lakes stay unmistakable online & offline
  layers.push(
    {
      id: 'achour-water-fill',
      type: 'fill',
      source: 'achour_vec',
      'source-layer': useLibrescoot ? 'water_polygons' : 'water',
      ...(useProtomaps
        ? {
            filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]] as maplibregl.FilterSpecification,
          }
        : {}),
      paint: {
        'fill-color': isNight ? '#0e2842' : '#1b4f6e',
        'fill-opacity': isHybrid ? 0.68 : isNight ? 0.58 : 0.52,
      },
    },
    {
      id: 'achour-waterway-line',
      type: 'line',
      source: 'achour_vec',
      'source-layer': useLibrescoot ? 'water_lines' : useProtomaps ? 'water' : 'waterway',
      ...(useProtomaps
        ? {
            filter: ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString']]] as maplibregl.FilterSpecification,
          }
        : {}),
      minzoom: useLibrescoot ? 8 : 10,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': isNight ? '#103152' : '#1d5373',
        'line-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          10,
          ['match', ['get', useLibrescoot || useProtomaps ? 'kind' : 'class'], 'river', 1.8, 'canal', 1.2, 0.7],
          15,
          ['match', ['get', useLibrescoot || useProtomaps ? 'kind' : 'class'], 'river', 6.0, 'canal', 3.8, 1.8],
          19,
          ['match', ['get', useLibrescoot || useProtomaps ? 'kind' : 'class'], 'river', 11.5, 'canal', 7.0, 3.2],
        ],
        'line-opacity': isHybrid ? 0.64 : isNight ? 0.56 : 0.48,
      },
    },
    {
      id: 'achour-water-outline',
      type: 'line',
      source: 'achour_vec',
      'source-layer': useLibrescoot ? 'water_polygons' : 'water',
      ...(useProtomaps
        ? {
            filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]] as maplibregl.FilterSpecification,
          }
        : {}),
      minzoom: 10,
      paint: {
        'line-color': isNight ? '#1f4f78' : '#2e6c91',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.5, 15, 1.1, 19, 1.6],
        'line-opacity': 0.34,
      },
    }
  );

  // Gentle moonlit twilight wash over aerial photos at night (preserves terrain, lakes, parks & rooftops)
  if (isNight) {
    layers.push({
      id: 'achour-night-tint',
      type: 'background',
      paint: {
        'background-color': '#0d1b33',
        'background-opacity': 0.1,
      },
    });
  }

  // Crisp vector roads, casings, lane centerlines, bridges & tunnels aligned strictly to GPS/aerial
  const roadSourceLayer = useLibrescoot ? 'streets' : useProtomaps ? 'roads' : 'transportation';
  const roadNameSourceLayer = useLibrescoot ? 'street_labels' : useProtomaps ? 'roads' : 'transportation_name';
  const roadClassExpr: maplibregl.ExpressionSpecification = ['get', useLibrescoot || useProtomaps ? 'kind' : 'class'];
  const notTunnelExpr: maplibregl.ExpressionSpecification = useLibrescoot
    ? ['!=', ['get', 'tunnel'], true]
    : useProtomaps
      ? ['!=', ['get', 'is_tunnel'], true]
      : ['!=', ['get', 'brunnel'], 'tunnel'];
  const isTunnelExpr: maplibregl.ExpressionSpecification = useLibrescoot
    ? ['==', ['get', 'tunnel'], true]
    : useProtomaps
      ? ['==', ['get', 'is_tunnel'], true]
      : ['==', ['get', 'brunnel'], 'tunnel'];
  const isBridgeExpr: maplibregl.ExpressionSpecification = useLibrescoot
    ? ['==', ['get', 'bridge'], true]
    : useProtomaps
      ? ['==', ['get', 'is_bridge'], true]
      : ['==', ['get', 'brunnel'], 'bridge'];
  const minorClasses = useLibrescoot
    ? [
        'residential',
        'living_street',
        'service',
        'unclassified',
        'pedestrian',
        'track',
        'path',
        'cycleway',
        'footway',
        'steps',
      ]
    : useProtomaps
      ? ['minor_road', 'path', 'other']
      : ['minor', 'service', 'track', 'street', 'residential', 'living_street', 'pedestrian'];
  const majorClasses = useLibrescoot
    ? ['primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'trunk', 'trunk_link']
    : useProtomaps
      ? ['major_road']
      : ['primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'trunk', 'trunk_link'];
  const motorwayClasses = useLibrescoot
    ? ['motorway', 'motorway_link']
    : useProtomaps
      ? ['highway']
      : ['motorway', 'motorway_link'];

  // Clean casing-free Achour vector roads aligned strictly to GPS/aerial (Online & Offline)
  layers.push(
    {
      id: 'achour-road-minor',
      type: 'line',
      source: 'achour_vec',
      'source-layer': roadSourceLayer,
      filter: ['all', notTunnelExpr, ['in', roadClassExpr, ['literal', minorClasses]]],
      minzoom: 11.5,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': roadMinorCore,
        'line-width': ['interpolate', ['linear'], ['zoom'], 11.5, 0.8, 13, 1.2, 16, 5.2, 18, 11, 19.6, 16],
        'line-opacity': roadOpacity * 0.86,
      },
    },
    {
      id: 'achour-road-major',
      type: 'line',
      source: 'achour_vec',
      'source-layer': roadSourceLayer,
      filter: ['all', notTunnelExpr, ['in', roadClassExpr, ['literal', majorClasses]]],
      minzoom: 9,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': roadMajorCore,
        'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 14, 5.5, 16, 10.5, 18, 20, 19.6, 28],
        'line-opacity': roadOpacity,
      },
    },
    {
      id: 'achour-motorway-core',
      type: 'line',
      source: 'achour_vec',
      'source-layer': roadSourceLayer,
      filter: ['all', notTunnelExpr, ['in', roadClassExpr, ['literal', motorwayClasses]]],
      minzoom: 5,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': motorwayCore,
        'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.2, 12, 4.4, 16, 13, 18, 25],
        'line-opacity': isHybrid ? 0.96 : 0.94,
      },
    },
    // Recessed dashed tunnel corridor drawn clearly above ground surface layers
    {
      id: 'achour-tunnel-casing',
      type: 'line',
      source: 'achour_vec',
      'source-layer': roadSourceLayer,
      filter: isTunnelExpr,
      minzoom: 11.5,
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: {
        'line-color': isNight ? '#475569' : '#1e293b',
        'line-width': ['interpolate', ['linear'], ['zoom'], 11.5, 4.5, 16, 14, 18, 25],
        'line-dasharray': [2.2, 1.4],
        'line-opacity': isNight ? 0.66 : 0.64,
      },
    },
    {
      id: 'achour-tunnel-core',
      type: 'line',
      source: 'achour_vec',
      'source-layer': roadSourceLayer,
      filter: isTunnelExpr,
      minzoom: 11.5,
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: {
        'line-color': isNight ? '#0c1626' : '#0f172a',
        'line-width': ['interpolate', ['linear'], ['zoom'], 11.5, 2.8, 16, 10, 18, 19],
        'line-opacity': 0.84,
      },
    },
    // Subtle dashed lane divider on motorways when zoomed close
    {
      id: 'achour-motorway-lanes',
      type: 'line',
      source: 'achour_vec',
      'source-layer': roadSourceLayer,
      filter: useLibrescoot
        ? ['==', ['get', 'kind'], 'motorway']
        : useProtomaps
          ? ['==', ['get', 'kind'], 'highway']
          : ['==', ['get', 'class'], 'motorway'],
      minzoom: 14.5,
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: {
        'line-color': isNight ? '#64748b' : '#94a3b8',
        'line-width': ['interpolate', ['linear'], ['zoom'], 14.5, 0.7, 17, 1.3, 19, 2.0],
        'line-dasharray': [3, 4],
        'line-opacity': 0.42,
      },
    },
    // Elevated bridge deck (subtle dark rail + clean slate deck, zero white edge)
    {
      id: 'achour-bridge-casing',
      type: 'line',
      source: 'achour_vec',
      'source-layer': roadSourceLayer,
      filter: isBridgeExpr,
      minzoom: 12,
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: {
        'line-color': '#0f172a',
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 5.2, 16, 15.5, 18, 28],
        'line-opacity': 0.48,
      },
    },
    {
      id: 'achour-bridge-deck',
      type: 'line',
      source: 'achour_vec',
      'source-layer': roadSourceLayer,
      filter: isBridgeExpr,
      minzoom: 12,
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: {
        'line-color': isNight ? '#334155' : '#475569',
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 3.2, 16, 11.5, 18, 23],
        'line-opacity': isNight ? 0.76 : 0.78,
      },
    }
  );

  // Seamless OpenMapTiles fallback layers when Librescoot schema is active so panning outside
  // an installed MBTiles region (or mixing PMTiles/OpenFreeMap tiles) never drops roads/water.
  // Layer names between Librescoot (`streets`, `water_polygons`, `street_labels`) and OpenMapTiles
  // (`transportation`, `water`, `transportation_name`, `place`) are disjoint — zero duplicate rendering.
  if (useLibrescoot) {
    layers.push(
      {
        id: 'achour-water-fill-omt',
        type: 'fill',
        source: 'achour_vec',
        'source-layer': 'water',
        paint: {
          'fill-color': isNight ? '#0e2842' : '#1b4f6e',
          'fill-opacity': isHybrid ? 0.68 : isNight ? 0.58 : 0.52,
        },
      },
      {
        id: 'achour-waterway-line-omt',
        type: 'line',
        source: 'achour_vec',
        'source-layer': 'waterway',
        minzoom: 10,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': isNight ? '#103152' : '#1d5373',
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10,
            ['match', ['get', 'class'], 'river', 1.8, 'canal', 1.2, 0.7],
            15,
            ['match', ['get', 'class'], 'river', 6.0, 'canal', 3.8, 1.8],
            19,
            ['match', ['get', 'class'], 'river', 11.5, 'canal', 7.0, 3.2],
          ],
          'line-opacity': isHybrid ? 0.64 : isNight ? 0.56 : 0.48,
        },
      },
      {
        id: 'achour-road-minor-omt',
        type: 'line',
        source: 'achour_vec',
        'source-layer': 'transportation',
        filter: [
          'all',
          ['!=', ['get', 'brunnel'], 'tunnel'],
          ['in', ['get', 'class'], ['literal', ['minor', 'service', 'track', 'street', 'residential', 'living_street', 'pedestrian']]],
        ],
        minzoom: 11.5,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': roadMinorCore,
          'line-width': ['interpolate', ['linear'], ['zoom'], 11.5, 0.8, 13, 1.2, 16, 5.2, 18, 11, 19.6, 16],
          'line-opacity': roadOpacity * 0.86,
        },
      },
      {
        id: 'achour-road-major-omt',
        type: 'line',
        source: 'achour_vec',
        'source-layer': 'transportation',
        filter: [
          'all',
          ['!=', ['get', 'brunnel'], 'tunnel'],
          ['in', ['get', 'class'], ['literal', ['primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'trunk', 'trunk_link']]],
        ],
        minzoom: 9,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': roadMajorCore,
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 14, 5.5, 16, 10.5, 18, 20, 19.6, 28],
          'line-opacity': roadOpacity,
        },
      },
      {
        id: 'achour-motorway-core-omt',
        type: 'line',
        source: 'achour_vec',
        'source-layer': 'transportation',
        filter: [
          'all',
          ['!=', ['get', 'brunnel'], 'tunnel'],
          ['in', ['get', 'class'], ['literal', ['motorway', 'motorway_link']]],
        ],
        minzoom: 5,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': motorwayCore,
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.2, 12, 4.4, 16, 13, 18, 25],
          'line-opacity': isHybrid ? 0.96 : 0.94,
        },
      }
    );
  }

  // Crisp architectural building footprints + height-graded 3D extrusions (ALWAYS visible, never fades to 0!)
  const buildingSourceLayer = useLibrescoot || useProtomaps ? 'buildings' : 'building';
  const buildingHeightExpr: maplibregl.ExpressionSpecification = useLibrescoot || useProtomaps
    ? ['coalesce', ['get', 'render_height'], ['get', 'height'], 8]
    : ['coalesce', ['get', 'render_height'], 8];
  const buildingBaseExpr: maplibregl.ExpressionSpecification = useLibrescoot || useProtomaps
    ? ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], 0]
    : ['coalesce', ['get', 'render_min_height'], 0];

  layers.push({
    id: 'achour-buildings-outline',
    type: 'line',
    source: 'achour_vec',
    'source-layer': buildingSourceLayer,
    minzoom: 14.2,
    paint: {
      'line-color': isNight ? '#64748b' : '#475569',
      'line-width': ['interpolate', ['linear'], ['zoom'], 14.2, 0.55, 17, 1.0, 19.6, 1.4],
      'line-opacity': isNight ? 0.64 : 0.52,
    },
  });

  if (opts.show3DBuildings && opts.qualityTier !== 'lite') {
    layers.push({
      id: 'achour-3d-buildings',
      type: 'fill-extrusion',
      source: 'achour_vec',
      'source-layer': buildingSourceLayer,
      minzoom: 13.4,
      paint: {
        'fill-extrusion-color': [
          'case',
          ['==', ['slice', ['coalesce', ['get', 'colour'], ''], 0, 1], '#'],
          ['get', 'colour'],
          [
            'interpolate',
            ['linear'],
            buildingHeightExpr,
            0,
            isNight ? buildingColorNight : buildingColorDay,
            12,
            isNight ? '#3d567c' : buildingColorMidDay,
            24,
            isNight ? buildingColorHighNight : buildingColorHighDay,
            55,
            isNight ? '#6893cc' : '#406894',
          ],
        ],
        'fill-extrusion-height': [
          'interpolate',
          ['linear'],
          ['zoom'],
          13.4,
          0,
          14.0,
          buildingHeightExpr,
        ],
        'fill-extrusion-base': buildingBaseExpr,
        'fill-extrusion-opacity': isNight ? 0.88 : 0.9,
        'fill-extrusion-vertical-gradient': true,
      },
    });
  } else {
    layers.push({
      id: 'achour-buildings-flat',
      type: 'fill',
      source: 'achour_vec',
      'source-layer': buildingSourceLayer,
      minzoom: 14,
      paint: {
        'fill-color': isNight ? '#1e2f45' : '#cbd5e1',
        'fill-opacity': isHybrid ? 0.75 : 0.52,
      },
    });
  }

  // Crisp street, motorway ref & city labels (real OSM names) with unified glyphs & strong halos.
  // CRITICAL MapLibre GL Rule: Symbol collision placement executes in REVERSE `layers` order (top-most
  // layer in `layers[]` places FIRST). Therefore `achour-ls-suburb-labels`, `achour-housenumbers`,
  // and `achour-vec-pois-layer` MUST sit BELOW `achour-road-labels`, `achour-motorway-shields`, and
  // `achour-place-labels` so dense address/postcode points never collide out street names!
  const poiSourceLayer = useProtomaps ? 'pois' : 'poi';
  const poiClassExpr: maplibregl.ExpressionSpecification = ['get', useProtomaps ? 'kind' : 'class'];
  const placeSourceLayer = useProtomaps ? 'places' : 'place';
  const placeClassExpr: maplibregl.ExpressionSpecification = ['get', useProtomaps ? 'kind' : 'class'];
  const roadLabelSortKey: maplibregl.ExpressionSpecification = [
    'match',
    ['get', useLibrescoot || useProtomaps ? 'kind' : 'class'],
    'motorway',
    1,
    'trunk',
    1,
    'highway',
    1,
    'primary',
    2,
    'major_road',
    2,
    'secondary',
    2,
    'tertiary',
    3,
    'residential',
    4,
    'minor',
    4,
    'minor_road',
    4,
    'street',
    4,
    'living_street',
    4,
    'unclassified',
    4,
    'service',
    6,
    'pedestrian',
    6,
    8,
  ];

  // 1. Lowest symbol priority: sparse Librescoot postcode + suburb/city context (placed ONLY in open gaps)
  if (useLibrescoot) {
    layers.push({
      id: 'achour-ls-suburb-labels',
      type: 'symbol',
      source: 'achour_vec',
      'source-layer': 'addresses',
      minzoom: 14,
      filter: [
        'all',
        ['any', ['has', 'city'], ['has', 'suburb']],
        ['any', ['has', 'postcode'], ['has', 'suburb'], ['has', 'city']],
      ],
      layout: {
        'text-font': ['Noto Sans Regular'],
        'text-field': [
          'case',
          ['all', ['has', 'postcode'], ['has', 'suburb']],
          ['concat', ['get', 'postcode'], ' ', ['get', 'suburb']],
          ['all', ['has', 'postcode'], ['has', 'city']],
          ['concat', ['get', 'postcode'], ' ', ['get', 'city']],
          ['coalesce', ['get', 'suburb'], ['get', 'city']],
        ],
        'text-size': 10.5,
        'text-padding': 96,
        'text-optional': true,
      },
      paint: {
        'text-color': isNight ? '#cbd5e1' : '#334155',
        'text-halo-color': isNight ? 'rgba(9, 17, 30, 0.92)' : 'rgba(255, 255, 255, 0.94)',
        'text-halo-width': 1.8,
      },
    });
  }

  // 2. Low symbol priority: house numbers (z16+ for Librescoot, z16.4+ for OpenMapTiles; yields to street names)
  if (useLibrescoot) {
    layers.push({
      id: 'achour-housenumbers',
      type: 'symbol',
      source: 'achour_vec',
      'source-layer': 'addresses',
      filter: ['has', 'housenumber'],
      minzoom: 16.0,
      layout: {
        'text-font': ['Noto Sans Regular'],
        'text-field': ['to-string', ['get', 'housenumber']],
        'text-size': ['interpolate', ['linear'], ['zoom'], 16.0, 9.5, 17.5, 11.0, 19.6, 13],
        'text-anchor': 'center',
        'text-padding': 6,
      },
      paint: {
        'text-color': isNight ? '#ffffff' : '#1e293b',
        'text-halo-color': isNight ? 'rgba(15, 23, 42, 0.9)' : 'rgba(255, 255, 255, 0.94)',
        'text-halo-width': 1.8,
      },
    });
  } else if (!useProtomaps) {
    layers.push({
      id: 'achour-housenumbers',
      type: 'symbol',
      source: 'achour_vec',
      'source-layer': 'housenumber',
      filter: ['has', 'housenumber'],
      minzoom: 16.4,
      layout: {
        'text-font': ['Noto Sans Regular'],
        'text-field': ['to-string', ['get', 'housenumber']],
        'text-size': ['interpolate', ['linear'], ['zoom'], 16.4, 9.5, 18.2, 11.5, 19.6, 13],
        'text-anchor': 'center',
        'text-padding': 6,
      },
      paint: {
        'text-color': isNight ? '#ffffff' : '#1e293b',
        'text-halo-color': isNight ? 'rgba(15, 23, 42, 0.9)' : 'rgba(255, 255, 255, 0.94)',
        'text-halo-width': 1.8,
      },
    });
  }

  // 3. Vector POIs (below street names so busy shop labels never hide street names)
  if (!useLibrescoot) {
    layers.push({
      id: 'achour-vec-pois-layer',
      type: 'symbol',
      source: 'achour_vec',
      'source-layer': poiSourceLayer,
      minzoom: 12.6,
      filter: [
        'all',
        ['has', 'name'],
        [
          'in',
          poiClassExpr,
          [
            'literal',
            [
              'fuel',
              'grocery',
              'supermarket',
              'shop',
              'shopping_centre',
              'mall',
              'restaurant',
              'fast_food',
              'cafe',
              'hospital',
              'doctors',
              'pharmacy',
              'lodging',
              'hotel',
              'parking',
              'bank',
              'bakery',
              'school',
              'college',
              'university',
              'playground',
              'hairdresser',
            ],
          ],
        ],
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
      ],
      layout: {
        'text-font': ['Noto Sans Regular'],
        'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
        'text-size': ['interpolate', ['linear'], ['zoom'], 12.6, 10.5, 16, 12.5, 18, 13.5],
        'text-anchor': 'center',
        'text-max-width': 9,
        'text-padding': 6,
        'symbol-sort-key': [
          'match',
          poiClassExpr,
          'fuel',
          1,
          'hospital',
          2,
          'mall',
          2,
          'shopping_centre',
          2,
          'grocery',
          3,
          'supermarket',
          3,
          'school',
          3,
          5,
        ],
      },
      paint: {
        'text-color': isNight ? '#fde68a' : '#1e293b',
        'text-halo-color': isNight ? 'rgba(9, 17, 30, 0.94)' : 'rgba(255, 255, 255, 0.95)',
        'text-halo-width': 2.0,
      },
    });
  }

  // 4. HIGH PRIORITY: Primary street names (plus fallback companion layer for mixed OMT/Librescoot tiles)
  layers.push({
    id: 'achour-road-labels',
    type: 'symbol',
    source: 'achour_vec',
    'source-layer': roadNameSourceLayer,
    filter: ['any', ['has', 'name:latin'], ['has', 'name']],
    minzoom: 12,
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': 220,
      'text-font': ['Noto Sans Regular'],
      'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
      'text-size': ['interpolate', ['linear'], ['zoom'], 12, 10.5, 14, 11.5, 16, 13, 19.6, 15],
      'text-max-angle': 38,
      'text-padding': 2,
      'symbol-sort-key': roadLabelSortKey,
    },
    paint: {
      'text-color': isNight ? '#f8fafc' : '#0f172a',
      'text-halo-color': isNight ? 'rgba(9, 17, 30, 0.92)' : 'rgba(255, 255, 255, 0.94)',
      'text-halo-width': 2.1,
    },
  });

  if (useLibrescoot || !useProtomaps) {
    layers.push({
      id: useLibrescoot ? 'achour-road-labels-omt' : 'achour-road-labels-ls',
      type: 'symbol',
      source: 'achour_vec',
      'source-layer': useLibrescoot ? 'transportation_name' : 'street_labels',
      filter: ['any', ['has', 'name:latin'], ['has', 'name']],
      minzoom: 12,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 220,
        'text-font': ['Noto Sans Regular'],
        'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
        'text-size': ['interpolate', ['linear'], ['zoom'], 12, 10.5, 14, 11.5, 16, 13, 19.6, 15],
        'text-max-angle': 38,
        'text-padding': 2,
        'symbol-sort-key': [
          'match',
          ['get', useLibrescoot ? 'class' : 'kind'],
          'motorway',
          1,
          'trunk',
          1,
          'primary',
          2,
          'secondary',
          2,
          'tertiary',
          3,
          'residential',
          4,
          'minor',
          4,
          'street',
          4,
          'living_street',
          4,
          'unclassified',
          4,
          'service',
          6,
          'pedestrian',
          6,
          8,
        ],
      },
      paint: {
        'text-color': isNight ? '#f8fafc' : '#0f172a',
        'text-halo-color': isNight ? 'rgba(9, 17, 30, 0.92)' : 'rgba(255, 255, 255, 0.94)',
        'text-halo-width': 2.1,
      },
    });
  }

  // 5. Highest symbol priority: motorway shields + city/town place names (OMT / Protomaps)
  layers.push(
    {
      id: 'achour-motorway-shields',
      type: 'symbol',
      source: 'achour_vec',
      'source-layer': roadNameSourceLayer,
      filter: useLibrescoot
        ? ['all', ['has', 'ref'], ['in', ['get', 'kind'], ['literal', ['motorway', 'trunk', 'primary']]]]
        : useProtomaps
          ? ['all', ['has', 'ref'], ['in', ['get', 'kind'], ['literal', ['highway', 'major_road']]]]
          : ['all', ['has', 'ref'], ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary']]]],
      minzoom: 7,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 320,
        'text-font': ['Noto Sans Regular'],
        'text-field': ['get', 'ref'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 7, 9.5, 14, 11.5],
        'text-rotation-alignment': 'viewport',
      },
      paint: {
        'text-color': '#ffffff',
        'text-halo-color': '#0b4da2',
        'text-halo-width': 3.6,
      },
    },
    {
      id: 'achour-place-labels',
      type: 'symbol',
      source: 'achour_vec',
      'source-layer': placeSourceLayer,
      minzoom: 4,
      layout: {
        'text-font': ['Noto Sans Regular'],
        'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
        'text-size': [
          'interpolate',
          ['linear'],
          ['zoom'],
          5,
          ['match', placeClassExpr, 'city', 13, 'locality', 11, 10],
          12,
          ['match', placeClassExpr, 'city', 18, 'town', 14, 'locality', 15, 12],
          16,
          15,
        ],
        'text-anchor': 'center',
      },
      paint: {
        'text-color': '#ffffff',
        'text-halo-color': isNight ? 'rgba(4, 10, 20, 0.94)' : 'rgba(15, 23, 42, 0.88)',
        'text-halo-width': 2.2,
      },
    }
  );

  const style: maplibregl.StyleSpecification = {
    version: 8,
    name: `Achour Navigation ${opts.visualStyle} (${isNight ? 'Night' : 'Day'})`,
    glyphs: 'achour-glyphs://{fontstack}/{range}.pbf',
    sources,
    layers,
    light: {
      anchor: 'viewport',
      color: isNight ? '#bed2f2' : '#fff7eb',
      intensity: isNight ? 0.52 : 0.45,
      position: isNight ? [1.2, 210, 55] : [1.3, 145, 40],
    },
  };

  if (useTerrain) {
    style.terrain = {
      source: 'achour_dem',
      exaggeration: opts.qualityTier === 'ultra' ? 1.25 : 1.0,
    };
  }

  return style;
}
