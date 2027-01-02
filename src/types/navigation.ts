export type SupportedLanguage = 'ar' | 'tr' | 'de' | 'en';
export type ThemeMode = 'day' | 'night' | 'auto';
export type VehicleMode = 'car' | 'motorcycle' | 'bicycle' | 'pedestrian';
export type DistanceUnit = 'km' | 'mi';
export type CameraOrientation = 'heading-up' | 'north-up';
export type MapVisualStyleId = 'photorealistic' | 'hybrid-3d' | 'night-vision';
export type QualityTier = 'auto' | 'ultra' | 'balanced' | 'lite';
export type ResolvedQualityTier = 'ultra' | 'balanced' | 'lite';
export type StorageTarget = 'internal' | 'external';

export interface GeoPoint {
  lat: number;
  lon: number;
}

/** [west, south, east, north] */
export type BBox = [number, number, number, number];

export interface RoutingPreferences {
  vehicle: VehicleMode;
  avoidTolls: boolean;
  avoidFerries: boolean;
  avoidUnpaved: boolean;
  avoidMotorways: boolean;
}

export interface MapPreferences {
  visualStyle: MapVisualStyleId;
  qualityTier: QualityTier;
  show3DBuildings: boolean;
  show3DTerrain: boolean;
  showEnvironment3D: boolean; // Representative 3D trees & streetlamps
  showAmbientTraffic: boolean; // Subtle representative moving vehicles along corridor
  defaultPitch: number;
  orientation: CameraOrientation;
  units: DistanceUnit;
  performanceMode: boolean; // Legacy quick switch synced with qualityTier === 'lite'
  autoReroute: boolean;
  rerouteThresholdMeters: number;
  storageTarget: StorageTarget;
  visiblePoiCategories?: Partial<Record<PoiCategory, boolean>>;
}

export interface UiThemeColors {
  presetId: string;
  primary: string;
  interactive: string;
  route: string;
  surface: string;
}

export type VehicleIconId =
  | 'arrow-classic'
  | 'arrow-3d'
  | 'car-generic'
  | 'motorcycle'
  | 'bicycle'
  | 'pedestrian'
  | 'truck-lkw'
  | 'van'
  | 'car-compact'
  | 'car-mpv'
  | 'car-sport-sedan'
  | 'car-touring'
  | 'car-hatch'
  | 'car-crossover'
  | 'car-sedan'
  | 'car-suv';

export interface VehicleAppearance {
  iconId: VehicleIconId;
  color: string;
  autoMatchMode: boolean;
}

export interface VoicePreferences {
  enabled: boolean;
  language: SupportedLanguage;
  volume: number; // 0.0 to 1.0
  voiceName?: string;
  voiceLang?: string;
}

export interface AppSettings {
  language: SupportedLanguage;
  theme: ThemeMode;
  uiTheme: UiThemeColors;
  vehicleIcon: VehicleAppearance;
  map: MapPreferences;
  routing: RoutingPreferences;
  voice: VoicePreferences;
}

export type PoiCategory =
  | 'city'
  | 'street'
  | 'address'
  | 'fuel'
  | 'restaurant'
  | 'cafe'
  | 'shop'
  | 'supermarket'
  | 'parking'
  | 'pharmacy'
  | 'hospital'
  | 'hotel'
  | 'playground'
  | 'school'
  | 'hairdresser'
  | 'driving_school'
  | 'pedestrian'
  | 'poi';

export type PlaceResultSourceDetail =
  | 'offline-index'
  | 'history'
  | 'cache'
  | 'coords'
  | 'online';

export interface PlaceResult {
  id: string;
  name: string;
  subtitle: string;
  category: PoiCategory;
  lat: number;
  lon: number;
  houseNumber?: string;
  street?: string;
  postcode?: string;
  city?: string;
  brand?: string;
  operator?: string;
  openingHours?: string;
  osmTypeTag?: string;
  regionId?: string;
  source: 'offline' | 'online';
  /** Explicit provenance distinguishing real Offline-Index from Verlauf (saved/history), Cache, GPS coords, and Online */
  sourceDetail?: PlaceResultSourceDetail;
  /** Technical backend source label (e.g. local-sqlite, local-mbtiles, pmtiles-archive, local-idb, saved, recent, photon, nominatim) */
  sourceOrigin?: string;
}

export type ManeuverType =
  | 'depart'
  | 'straight'
  | 'slight-left'
  | 'left'
  | 'sharp-left'
  | 'slight-right'
  | 'right'
  | 'sharp-right'
  | 'uturn'
  | 'roundabout'
  | 'off-ramp'
  | 'on-ramp'
  | 'fork-left'
  | 'fork-right'
  | 'merge'
  | 'arrive';

export interface LaneInfo {
  indications: string[]; // Real OSM/OSRM indications: e.g. 'left', 'slight right', 'straight', 'right'
  valid: boolean;
}

export interface JunctionGeometry {
  incomingBearing: number;
  takenBearing: number;
  /** Signed relative angle of the taken branch relative to incoming heading (-180..+180) */
  takenDeltaDeg: number;
  /** Real outgoing branches from OSM/OSRM intersection bearings */
  branches: { deltaDeg: number; isTaken: boolean }[];
}

export interface RouteManeuver {
  id: string;
  type: ManeuverType;
  streetName: string;
  /** Real road shield reference from OSM/OSRM (e.g. "A3", "A57", "B9") */
  roadRef?: string;
  /** Real highway exit number/code from OSM/OSRM (e.g. "33", "28b") */
  exits?: string;
  /** Real signpost destination labels from OSM/OSRM (e.g. ["Mannheim", "Heidelberg"]) */
  destinations?: string[];
  /** Real lane guidance arrows from OSM/OSRM turn:lanes */
  lanes?: LaneInfo[];
  /** Real intersection branch angles derived strictly from OSM/OSRM */
  junctionGeometry?: JunctionGeometry;
  /** True for motorway exits, forks, merges, roundabouts where auto-zoom engages */
  isJunction?: boolean;
  /** Real explicit posted speed limit from OSM maxspeed tag ONLY (never estimated) */
  postedMaxspeedKmh?: number;
  distanceMeters: number;
  durationSeconds: number;
  location: GeoPoint;
  coordinateIndex: number;
}

export interface RouteOption {
  id: string;
  summary: string;
  coordinates: [number, number][]; // [lon, lat]
  distanceMeters: number;
  durationSeconds: number;
  maneuvers: RouteManeuver[];
  engine: 'offline-graph' | 'online-osrm';
  isPrimary: boolean;
  hasToll?: boolean;
  hasFerry?: boolean;
  /** Real OSM speed limit spans aligned to route coordinates (from Valhalla OSM + Overpass/Offline) */
  speedSpans?: RouteSpeedSpan[];
}

export interface RouteRequest {
  origin: GeoPoint;
  originHeading?: number;
  destination: GeoPoint;
  preferences: RoutingPreferences;
  preferOffline: boolean;
}

export type RegionTier = 'city' | 'state' | 'country';

export interface RegionDefinition {
  id: string;
  name: Record<SupportedLanguage, string>;
  country: Record<SupportedLanguage, string>;
  /** Country group key (e.g. 'DE', 'TR', 'NL', 'FR', 'AT', 'BE', ...) */
  countryCode: string;
  /** Parent country region ID for states/administrative regions */
  parentId?: string;
  tier: RegionTier;
  bbox: BBox;
  center: [number, number]; // [lon, lat]
  defaultZoom: number;
  /** Approximate geographic coverage in square kilometers */
  areaKm2: number;

  /** Verified open-data aerial source label (e.g. Geobasis NRW DOP10, PDOK Luchtfoto HR) */
  aerialSourceName?: string;
  /** Verified license identifier (e.g. dl-de/zero-2-0, CC0, CC BY 4.0) */
  aerialLicense?: string;
  /** True only when source terms explicitly allow local offline caching */
  aerialOfflineAllowed?: boolean;
  /** True for Germany & Netherlands priority photorealistic coverage */
  isPriorityRegion?: boolean;
  /** Reference Geofabrik OSM PBF path for native Android APK pipeline */
  geofabrikPbfUrl?: string;
  /** True only when the region is small enough for direct chunked browser download */
  browserDownloadable: boolean;
  version: string;
  pmtilesTileZoomRange: [number, number];
}

export type DownloadStatus =
  | 'not-installed'
  | 'downloading'
  | 'paused'
  | 'verifying'
  | 'partial'
  | 'installed'
  | 'error'
  | 'update-available';

export interface RegionUpdateInfo {
  regionId: string;
  installedVersion: string;
  installedDate?: string;
  availableVersion: string;
  availableDate: string;
  tileTemplate: string;
  checkedAt: number;
  hasMissingChunks?: boolean;
}

export interface VerificationReport {
  ok: boolean;
  verifiedAt: number;
  packageVersion: string;
  activeFileName?: string;
  pmtilesCheck?: {
    ok: boolean;
    sha256: string;
    expectedSha256?: string;
    shaMatched: boolean | null;
    minZoom: number;
    maxZoom: number;
    boundsValid: boolean;
    addressedTiles: number;
    sampleTileOk: boolean;
    sampleZoom?: number;
  };
  sqliteCheck?: {
    ok: boolean;
    sha256?: string;
    expectedSha256?: string;
    shaMatched: boolean | null;
    quickCheckOk: boolean;
    tablesOk: boolean;
    indexesOk: boolean;
    fts5Ok: boolean;
    addressesCount: number;
    poisCount: number;
    placesCount: number;
    roadWaysCount: number;
    roadSegmentsCount: number;
    turnRestrictionsCount: number;
  };
  failureReasons: string[];
}

export interface DownloadedRegionRecord {
  id: string;
  name: string;
  bbox: BBox;
  center: [number, number];
  version: string;
  installedAt: number;
  lastUpdatedAt?: number;
  snapshotVersion?: string;
  installedDataDate?: string;
  missingTileCount?: number;
  missingTileKeys?: string[];
  isPriorityState?: boolean;
  isPartialBundle?: boolean;
  partialReason?: string;
  sizeBytes: number;
  pmtilesSizeBytes?: number;
  sqliteSizeBytes?: number;
  tileCount: number;
  aerialTileCount?: number;
  demTileCount?: number;
  poiCount: number;
  roadNodeCount: number;
  roadEdgeCount: number;
  sha256: string;
  pmtilesSha256?: string;
  sqliteSha256?: string;
  verified: boolean;
  verificationReport?: VerificationReport;
  storageTarget?: StorageTarget;
  aerialSourceName?: string;
  sourceType: 'osm-bundle' | 'custom-area' | 'pmtiles-file' | 'librescoot-mbtiles';
  /** Metadata extracted from imported PMTiles archives (persisted across restarts) */
  pmtilesTileType?: 'mvt' | 'mlt' | 'png' | 'jpeg' | 'webp' | 'avif' | 'unknown';
  pmtilesSchema?: 'openmaptiles' | 'protomaps' | 'librescoot' | 'unknown';
  pmtilesZoomRange?: [number, number];
  pmtilesLayers?: string[];
  /** Explicit active source & replacement tracking (so imported PMTiles cleanly supersedes partial bundles) */
  activeFileName?: string;
  replacesRegionId?: string;
  supersededById?: string;
  isActiveSource?: boolean;
  persistedInIdb?: boolean;
  /** Honest search index rebuild status for imported/downloaded archives */
  searchIndexStatus?: 'rebuilt' | 'partial' | 'metadata-only' | 'failed';
  searchIndexDetail?: string;
  searchIndexedZoom?: number;
  searchIndexedTiles?: number;
  housenumberCount?: number;
  /** Phase 1 extraction mode & coverage honesty flags */
  extractionMode?: 'regional-pmtiles' | 'osm-pbf-backend' | 'browser-tile-preview' | 'librescoot-mbtiles';
  coverageComplete?: boolean;
  /** Exact measured counts from embedded MBTiles geocoding tables (zero fabricated values) */
  embeddedGeocodingCounts?: {
    places: number;
    streets: number;
    postcodes: number;
    hasGeocodingTables: boolean;
  };
}

export interface RegionProgress {
  regionId: string;
  status: DownloadStatus;
  phase: 'extract' | 'tiles' | 'aerial' | 'dem' | 'roads' | 'places' | 'verify' | 'idle';
  progress: number; // 0..100
  downloadedBytes: number;
  totalEstimateBytes: number;
  tileDone: number;
  tileTotal: number;
  aerialDone?: number;
  aerialTotal?: number;
  demDone?: number;
  demTotal?: number;
  chunkDone?: number;
  chunkTotal?: number;
  missingTileCount?: number;
  isUpdate?: boolean;
  isRepair?: boolean;
  activeEndpoint?: string;
  statusMessage?: string;
  retryCount?: number;
  error?: string;
}

export interface GpsState {
  active: boolean;
  isSimulated: boolean;
  position: GeoPoint | null;
  heading: number; // degrees 0..359
  speedKmh: number;
  accuracyMeters: number | null;
  timestamp: number | null;
  permissionError: string | null;
}

export interface ActiveNavigationState {
  isNavigating: boolean;
  destination: PlaceResult | null;
  routes: RouteOption[];
  selectedRouteId: string | null;
  currentManeuverIndex: number;
  distanceToNextTurnMeters: number;
  remainingDistanceMeters: number;
  remainingDurationSeconds: number;
  etaTimestamp: number | null;
  offRouteDistanceMeters: number;
  isRerouting: boolean;
  hasArrived: boolean;
}

/** Stored compact OSM road graph for genuine offline A* routing */
export interface GraphNode {
  id: number;
  lat: number;
  lon: number;
  /** Original OSM node ID when extracted from raw `.osm.pbf` data */
  osmNodeId?: number;
}

export interface GraphEdge {
  to: number;
  dist: number; // meters
  speedCar: number; // km/h (used internally for ETA calculation)
  /** Explicit posted OSM maxspeed tag ONLY — undefined when not mapped in OSM */
  postedMaxspeed?: number;
  flags: number; // bitmask: 1=toll, 2=ferry, 4=unpaved, 8=motorway, 16=bikeAllowed, 32=footAllowed, 64=carAllowed, 128=bridge, 256=tunnel
  name?: string;
  ref?: string;
  exits?: string;
  destination?: string;
  /** Original OSM metadata when extracted from raw `.osm.pbf` (absent in MVT preview graphs) */
  osmWayId?: number;
  fromOsmNodeId?: number;
  toOsmNodeId?: number;
  lanes?: number;
  surface?: string;
  access?: string;
  maxspeedTag?: string;
}

export type TurnRestrictionType =
  | 'no_left_turn'
  | 'no_right_turn'
  | 'no_straight_on'
  | 'no_u_turn'
  | 'only_left_turn'
  | 'only_right_turn'
  | 'only_straight_on'
  | 'other';

/** Turn restriction relation derived from raw OSM `type=restriction` relations */
export interface TurnRestrictionRelation {
  osmRelationId: number;
  type: TurnRestrictionType;
  fromWayId: number;
  viaNodeId?: number;
  viaWayId?: number;
  toWayId: number;
  except?: string;
}

export interface OsmRoutingGraphMeta {
  source: 'osm-pbf' | 'mvt-preview';
  osmExtractUrl?: string;
  hasWayIds: boolean;
  hasNodeIds: boolean;
  hasTurnRestrictions: boolean;
  restrictionCount: number;
  relationCount: number;
  warnings?: string[];
}

export interface StoredRoadGraph {
  regionId: string;
  bbox: BBox;
  nodes: GraphNode[];
  adj: Record<number, GraphEdge[]>;
  meta?: OsmRoutingGraphMeta;
  turnRestrictions?: TurnRestrictionRelation[];
}

/** Independent OSM address record (decoupled from MVT visual `housenumber` layer) */
export interface OsmAddressRecord {
  osmId: number;
  osmType: 'node' | 'way' | 'relation';
  street: string;
  houseNumber: string;
  postcode?: string;
  city?: string;
  suburb?: string;
  countryCode?: string;
  lat: number;
  lon: number;
  source: 'osm-pbf' | 'mvt-preview';
}

/** Independent OSM POI/commercial/service record (decoupled from limited MVT `poi` layer) */
export interface OsmPoiRecord {
  osmId: number;
  osmType: 'node' | 'way' | 'relation';
  name: string;
  category: PoiCategory;
  subcategory: string;
  tags: Record<string, string>;
  street?: string;
  houseNumber?: string;
  postcode?: string;
  city?: string;
  phone?: string;
  website?: string;
  openingHours?: string;
  lat: number;
  lon: number;
  source: 'osm-pbf' | 'mvt-preview';
}

/** Separated 4-layer regional offline package manifest (Visual Map != Addresses != POIs != Routing) */
export interface RegionalPackageManifest {
  regionId: string;
  regionName: string;
  bbox: BBox;
  countryCode: string;
  visualMap: {
    format: 'pmtiles';
    sourceName: string;
    sourceUrl: string;
    officialSiteUrl: string;
    downloadsPlanetToDevice: false;
    zoomRange: [number, number];
    extractCommandTemplate: string;
    status: 'regional-extract-required' | 'local-pmtiles-active' | 'preview-tiles-only';
  };
  addressIndex: {
    sourceName: string;
    osmExtractUrl?: string;
    dependsOnMvtHousenumberLayer: false;
    schema: 'osm-addr-v1';
    extractCommandTemplate?: string;
    status: 'osm-pbf-planned' | 'mvt-fallback-only' | 'ready';
  };
  poiIndex: {
    sourceName: string;
    osmExtractUrl?: string;
    includesCommercialAndServices: true;
    schema: 'osm-poi-v1';
    extractCommandTemplate?: string;
    status: 'osm-pbf-planned' | 'mvt-fallback-only' | 'ready';
  };
  routingGraph: {
    sourceName: string;
    osmExtractUrl?: string;
    includesWayIdsAndRelations: true;
    includesTurnRestrictions: true;
    schema: 'osm-routing-v1';
    extractCommandTemplate?: string;
    status: 'osm-pbf-planned' | 'mvt-preview-only' | 'ready';
  };
  fullCoverageTileCountsByZoom: Record<number, number>;
  totalFullCoverageTiles: number;
  notes: string[];
}

/** Stored local POI / address record for genuine offline geocoding */
export interface StoredPlace {
  id: string;
  regionId: string;
  name: string;
  nameLower: string;
  street?: string;
  houseNumber?: string;
  city?: string;
  category: PoiCategory;
  lat: number;
  lon: number;
  searchTokens: string;
}

export type ActiveDrawer = 'none' | 'search' | 'regions' | 'settings' | 'route-steps';

export type TrafficSignKind =
  | 'speed-limit'
  | 'speed-limit-end'
  | 'highway-shield'
  | 'gantry-exit'
  | 'exit-board'
  | 'lane-board'
  | 'warning'
  | 'stop'
  | 'give-way'
  | 'no-entry'
  | 'no-vehicles'
  | 'no-overtaking'
  | 'priority-road'
  | 'priority-next'
  | 'autobahn-start'
  | 'autobahn-end'
  | 'motorroad-start'
  | 'motorroad-end'
  | 'city-limit'
  | 'pedestrian-crossing'
  | 'pedestrian-zone'
  | 'pedestrian-zone-end';

export type TrafficSignMount = 'pole' | 'twin-post' | 'gantry';

export type TrafficSignWarningCode =
  | 'danger'
  | 'crossroad'
  | 'curve-left'
  | 'curve-right'
  | 'double-curve'
  | 'roadworks'
  | 'traffic-light'
  | 'cyclists'
  | 'pedestrians'
  | 'children';

export interface TrafficSignItem {
  id: string;
  regionId?: string;
  kind: TrafficSignKind;
  mount: TrafficSignMount;
  lat: number;
  lon: number;
  /** Direction of travel (degrees 0..359 clockwise from North) that the front face serves */
  bearing: number;
  /** Lateral offset in meters perpendicular to bearing (+ = right side of carriageway, 0 = overhead center) */
  lateralOffsetMeters: number;
  /** Real speed limit in km/h from OSM maxspeed or DE:274-* ONLY */
  speedKmh?: number;
  /** Real road reference from OSM ref (e.g. "A3", "A57", "B9") */
  roadRef?: string;
  /** Real highway exit number/ref from OSM motorway_junction or OSRM exits */
  exitNumber?: string;
  /** Real exit name or city/destination strings from OSM */
  destinations?: string[];
  /** Exit arrow direction derived strictly from geometry/OSM */
  arrowDir?: 'right' | 'left' | 'straight' | 'slight-right' | 'slight-left';
  /** Real lane guidance arrows strictly from OSM turn:lanes or OSRM intersections[].lanes */
  lanes?: LaneInfo[];
  /** Authentic warning pictogram type mapped from real OSM DE:1xx or hazard tags */
  warningCode?: TrafficSignWarningCode;
  /** True city/town name for DE:310 Ortstafel when present in OSM */
  label?: string;
  /** Source tag for auditing data provenance */
  source: 'osm-node' | 'osm-way' | 'osrm-route' | 'offline-graph';
  /** Raw OSM tag string for debugging/verification (e.g. "DE:274-120", "motorway_junction") */
  osmTag?: string;
  /** Optional priority score for LOD sorting when many signs are near the camera */
  priority: number;
  /** Optional region/route association for clean cache updates */
  routeId?: string;
  /** Distance along active route in meters if attached to a route */
  routeDistanceMeters?: number;
  /** Flag when sign heading is inferred from road tangent vs explicit OSM direction tag */
  headingKnown?: boolean;
}

export type SpeedLimitCategory =
  | 'sign'
  | 'statutory'
  | 'zone'
  | 'temporary'
  | 'unlimited'
  | 'unknown';

export interface SpeedLimitRule {
  speedKmh: number | null;
  unit: 'km/h' | 'mph';
  category: SpeedLimitCategory;
  rawTag: string;
  conditionalNote?: string;
  isConditionalActive?: boolean;
}

export interface SpeedLimitSegment {
  id: string;
  wayId?: number;
  regionId?: string;
  coords: [number, number][];
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  oneway: 'yes' | 'no' | '-1';
  highway: string;
  ref?: string;
  name?: string;
  forward: SpeedLimitRule | null;
  backward: SpeedLimitRule | null;
  isTemporaryZone?: boolean;
  source: 'osm-overpass' | 'valhalla-osm' | 'offline-region' | 'offline-graph';
  updatedAt: number;
}

export interface RouteSpeedSpan {
  beginCoordIndex: number;
  endCoordIndex: number;
  wayId?: number;
  roadClass?: string;
  roadName?: string;
  rule: SpeedLimitRule;
  source: 'valhalla-osm' | 'osm-overpass' | 'offline-graph';
}

export interface ResolvedSpeedLimitState {
  status: 'known' | 'unlimited' | 'unknown';
  speedValue: number | null;
  unit: 'km/h' | 'mph';
  category: SpeedLimitCategory;
  roadName: string | null;
  roadRef: string | null;
  highwayClass: string | null;
  conditionalNote: string | null;
  isTemporary: boolean;
  source:
    | 'route-valhalla-osm'
    | 'osm-way-live'
    | 'osm-sign-node'
    | 'offline-region'
    | 'offline-graph'
    | 'none';
  rawTag: string | null;
  confidence: 'high' | 'medium' | 'none';
  isOfflineData: boolean;
  updatedAt: number;
}

