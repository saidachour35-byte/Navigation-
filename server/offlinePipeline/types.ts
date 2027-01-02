export type BBox = [number, number, number, number];

export interface AllowedOfflineRegion {
  id: string;
  name: string;
  countryCode: string;
  bbox: BBox;
  center: [number, number];
  zoomRange: [number, number];
  geofabrikPbfUrl: string;
  geofabrikPolyUrl: string;
  sourceScope: 'standalone' | 'parent-country';
  parentRegionId?: string;
  boundarySource: 'geofabrik-poly' | 'region-bbox';
  areaKm2: number;
}

export interface OpenFreeMapPlanetRelease {
  version: string;
  done: boolean;
  osmDate: string | null;
  tileJsonUrl: string;
  planetPmtilesUrl: string;
  planetMbtilesUrl: string | null;
  sha256Expected: string | null;
  fileSizeBytes: number | null;
  lastModified: string | null;
  acceptsRanges: boolean;
  pmtilesHeader?: {
    specVersion: number;
    tileType: number;
    tileCompression: number;
    internalCompression: number;
    minZoom: number;
    maxZoom: number;
    numAddressedTiles: number;
    numTileEntries: number;
    bounds: BBox;
  };
  vectorLayers?: string[];
  discoveredAt: string;
}

export interface PolyRing {
  id: string;
  exclude: boolean;
  coords: Array<[number, number]>; // [lon, lat]
  bbox: BBox;
}

export interface RegionPolygonBoundary {
  regionId: string;
  name: string;
  sourceUrl: string;
  rings: PolyRing[];
  bbox: BBox;
  outerVertexCount: number;
  holeCount: number;
  rawBytes: number;
}

export interface PolygonTileCoverageReport {
  bboxTileCountsByZoom: Record<number, number>;
  polygonTileCountsByZoom: Record<number, number>;
  totalBboxTiles: number;
  totalPolygonTiles: number;
  reductionPercent: number;
  boundarySamplesChecked: number;
  boundarySamplesInside: number;
}

export type PackageClass = 'full-regional-package' | 'partial-preview';

export interface PmtilesExtractionReport {
  regionId: string;
  outputPath: string;
  fileSizeBytes: number;
  sha256: string;
  sourcePlanetUrl: string;
  sourcePlanetVersion: string;
  sourceOsmDate: string | null;
  zoomRangeRequested: [number, number];
  zoomRangeExtracted: [number, number];
  requiredPolygonTiles: number;
  extractedTiles: number;
  uniqueTilePayloads: number;
  missingTiles: number;
  failedTiles: number;
  coveragePercent: number;
  packageClass: PackageClass;
  verifiedByReadback: boolean;
  readbackSampleCount: number;
  readbackPassedCount: number;
  headerSummary: {
    specVersion: number;
    minZoom: number;
    maxZoom: number;
    numAddressedTiles: number;
    numTileEntries: number;
    bounds: BBox;
  };
  extractedAt: string;
  warnings: string[];
}

export interface OsmExtractionStats {
  sourcePbfUrl: string;
  resolvedPbfUrl: string;
  pbfFilePath: string;
  pbfFileSizeBytes: number;
  pbfLastModified: string | null;
  pbfSha256: string;
  sqliteDbPath: string;
  sqliteFileSizeBytes: number;
  sqliteSha256: string;
  nodesTotal: number;
  waysTotal: number;
  relationsTotal: number;
  placesCount: number;
  adminBoundariesCount: number;
  addressesDirectCount: number;
  addressesPlaceCount: number;
  addressesStandaloneCount: number;
  addressesInterpolatedCount: number;
  addressesFromRelationsCount: number;
  addressesTotalCount: number;
  addressesWithCityCount: number;
  addressesWithPostcodeCount: number;
  addressesWithSuburbCount: number;
  poisCount: number;
  poisFromNodesCount: number;
  poisFromWaysCount: number;
  poisFromRelationsCount: number;
  roadWaysCount: number;
  roadSegmentsCount: number;
  roadWaysWithMaxspeedCount: number;
  roadWaysWithOnewayCount: number;
  roadWaysWithLanesCount: number;
  roadWaysWithSurfaceCount: number;
  turnRestrictionsCount: number;
  routeRelationsCount: number;
  associatedStreetRelationsCount: number;
  fts5Enabled: boolean;
  boundaryPointsChecked: number;
  boundaryPointsInside: number;
  durationMs: number;
  extractedAt: string;
  packageClass: PackageClass;
  warnings: string[];
}

export interface VerifiedRegionalManifest {
  regionId: string;
  regionName: string;
  countryCode: string;
  bbox: BBox;
  polygonBoundary: {
    sourceUrl: string;
    outerRings: number;
    holes: number;
    vertices: number;
  } | null;
  packageClass: PackageClass;
  visualMap: PmtilesExtractionReport | null;
  osmDatabase: OsmExtractionStats | null;
  updatedAt: string;
}

export interface ExtractionJobStatus {
  jobId: string;
  regionId: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  stage: string;
  progress: number; // 0..100
  message: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  manifest?: VerifiedRegionalManifest;
}
