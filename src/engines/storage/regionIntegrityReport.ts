import type { DownloadedRegionRecord, VerificationReport } from '../../types/navigation';

export type ComponentHealthStatus = 'valid' | 'incomplete' | 'unavailable' | 'unverified';
export type CoverageHealthStatus = 'complete' | 'partial' | 'unknown';
export type RegionOverallMode =
  | 'full-navigation'
  | 'map-and-search'
  | 'map-only'
  | 'incomplete-or-unverified';

export interface EvaluatedRegionIntegrity {
  overallMode: RegionOverallMode;
  visualMap: {
    status: ComponentHealthStatus;
    fileSizeBytes: number | null;
    tileCount: number | null;
    zoomRange: [number, number] | null;
    layers: string[] | null;
    shaMatched: boolean | null;
    sampleTileOk: boolean | null;
    boundsValid: boolean | null;
  };
  searchIndex: {
    status: ComponentHealthStatus;
    placesCount: number | null;
    streetsCount: number | null;
    postcodesCount: number | null;
    poisCount: number | null;
    fts5Ok: boolean | null;
  };
  houseNumbers: {
    status: ComponentHealthStatus;
    count: number | null;
    hasAddressLayer: boolean | null;
    source: 'sqlite-addresses' | 'mvt-extracted' | 'tile-layer-only' | 'none' | 'unknown';
  };
  buildings: {
    status: ComponentHealthStatus;
    hasBuildingsLayer: boolean | null;
  };
  routingDb: {
    status: ComponentHealthStatus;
    sqliteSizeBytes: number | null;
    quickCheckOk: boolean | null;
    tablesOk: boolean | null;
    indexesOk: boolean | null;
    fts5Ok: boolean | null;
    shaMatched: boolean | null;
    roadWaysCount: number | null;
    roadSegmentsCount: number | null;
    turnRestrictionsCount: number | null;
    graphNodesCount: number | null;
    graphEdgesCount: number | null;
  };
  glyphs: {
    status: ComponentHealthStatus;
    count: number | null;
  };
  coverage: {
    status: CoverageHealthStatus;
  };
}

export interface EvaluateRegionIntegrityOptions {
  companionSqliteCheck?: VerificationReport['sqliteCheck'] | null;
  companionSqliteSizeBytes?: number | null;
  storedGlyphsCount?: number | null;
}

/**
 * Evaluates each component of an offline map/navigation region strictly and independently
 * without fabricating default numbers or assuming unverified fields are valid/complete.
 */
export function evaluateRegionIntegrityReport(
  rec: DownloadedRegionRecord,
  options: EvaluateRegionIntegrityOptions = {}
): EvaluatedRegionIntegrity {
  const pmCheck = rec.verificationReport?.pmtilesCheck;
  const sqCheck = options.companionSqliteCheck ?? rec.verificationReport?.sqliteCheck ?? null;

  const layers = Array.isArray(rec.pmtilesLayers) ? rec.pmtilesLayers : null;
  const zoomRange =
    Array.isArray(rec.pmtilesZoomRange) && rec.pmtilesZoomRange.length === 2
      ? rec.pmtilesZoomRange
      : pmCheck && Number.isFinite(pmCheck.minZoom) && Number.isFinite(pmCheck.maxZoom)
        ? ([pmCheck.minZoom, pmCheck.maxZoom] as [number, number])
        : null;

  const rawFileSize = rec.pmtilesSizeBytes ?? (rec.sizeBytes > 0 ? rec.sizeBytes : null);
  const tileCount = pmCheck?.addressedTiles ?? (rec.tileCount > 0 ? rec.tileCount : null);

  // 1. Geographic coverage — NEVER treat `undefined` as complete
  let coverageStatus: CoverageHealthStatus;
  if (rec.isPartialBundle === true || rec.coverageComplete === false) {
    coverageStatus = 'partial';
  } else if (rec.coverageComplete === true) {
    coverageStatus = 'complete';
  } else {
    coverageStatus = 'unknown';
  }

  // 2. Visual Map component
  let visualMapStatus: ComponentHealthStatus;
  if (pmCheck) {
    const shaOk = pmCheck.expectedSha256 ? pmCheck.shaMatched === true : pmCheck.shaMatched !== false;
    if (pmCheck.ok && pmCheck.sampleTileOk && pmCheck.boundsValid && pmCheck.addressedTiles > 0 && shaOk) {
      visualMapStatus = 'valid';
    } else {
      visualMapStatus = 'incomplete';
    }
  } else if (rec.tileCount === 0 && !rawFileSize) {
    visualMapStatus = 'unavailable';
  } else {
    visualMapStatus = 'unverified';
  }

  // 3. Buildings layer
  let hasBuildingsLayer: boolean | null = null;
  let buildingsStatus: ComponentHealthStatus;
  if (layers === null || layers.length === 0) {
    buildingsStatus = 'unverified';
  } else {
    hasBuildingsLayer = layers.includes('buildings') || layers.includes('building');
    buildingsStatus = hasBuildingsLayer ? 'valid' : 'unavailable';
  }

  // 4. SQLite Routing Database (strictly requires real SQLite integrity + routing tables + indexes + FTS5 + ways/segments + SHA)
  const effectiveSqliteSize =
    options.companionSqliteSizeBytes ??
    (typeof rec.sqliteSizeBytes === 'number' && rec.sqliteSizeBytes > 0 ? rec.sqliteSizeBytes : null);

  const graphNodesCount = rec.roadNodeCount > 0 ? rec.roadNodeCount : null;
  const graphEdgesCount = rec.roadEdgeCount > 0 ? rec.roadEdgeCount : null;

  let routingStatus: ComponentHealthStatus;
  if (sqCheck) {
    const hasRoutingData = sqCheck.roadWaysCount > 0 && sqCheck.roadSegmentsCount > 0;
    const structureValid =
      sqCheck.ok === true &&
      sqCheck.quickCheckOk === true &&
      sqCheck.tablesOk === true &&
      sqCheck.indexesOk === true &&
      sqCheck.fts5Ok === true &&
      hasRoutingData;

    if (!structureValid || sqCheck.shaMatched === false) {
      routingStatus = 'incomplete';
    } else if (sqCheck.shaMatched !== true) {
      // Structure passed, but SHA-256 against official fingerprint was not verified (`null`)
      routingStatus = 'unverified';
    } else {
      routingStatus = 'valid';
    }
  } else if (effectiveSqliteSize !== null || (rec.roadEdgeCount > 0 && rec.extractionMode === 'osm-pbf-backend')) {
    // SQLite size/edge counts exist without any `sqliteCheck` verification report — never mark valid!
    routingStatus = 'unverified';
  } else {
    routingStatus = 'unavailable';
  }

  // 5. Search Index (separated from visual map, house numbers, and routing DB)
  const embedded = rec.embeddedGeocodingCounts;
  const placesCount = sqCheck
    ? sqCheck.placesCount
    : embedded
      ? embedded.places
      : null;
  const streetsCount = embedded ? embedded.streets : null;
  const postcodesCount = embedded ? embedded.postcodes : null;
  const poisCount = sqCheck ? sqCheck.poisCount : null;
  const fts5Ok = sqCheck ? sqCheck.fts5Ok : null;

  let searchStatus: ComponentHealthStatus;
  if (sqCheck) {
    if (sqCheck.quickCheckOk && sqCheck.tablesOk && sqCheck.fts5Ok && (sqCheck.placesCount > 0 || sqCheck.poisCount > 0)) {
      searchStatus = 'valid';
    } else if (!sqCheck.fts5Ok && !sqCheck.tablesOk && sqCheck.placesCount === 0 && sqCheck.poisCount === 0) {
      searchStatus = 'unavailable';
    } else {
      searchStatus = 'incomplete';
    }
  } else if (embedded) {
    if (embedded.hasGeocodingTables && (embedded.places > 0 || embedded.streets > 0)) {
      if (rec.searchIndexStatus === 'failed') {
        searchStatus = 'incomplete';
      } else if (rec.searchIndexStatus === 'partial') {
        searchStatus = 'incomplete';
      } else if (rec.searchIndexStatus === 'rebuilt') {
        searchStatus = 'valid';
      } else {
        searchStatus = 'unverified';
      }
    } else {
      searchStatus = 'unavailable';
    }
  } else if (rec.searchIndexStatus === 'failed' || rec.searchIndexStatus === 'partial') {
    searchStatus = 'incomplete';
  } else if (rec.searchIndexStatus === 'metadata-only') {
    searchStatus = 'unavailable';
  } else {
    searchStatus = 'unverified';
  }

  // 6. House Numbers / Addresses (strictly separated)
  const hasAddressLayer =
    layers && layers.length > 0 ? layers.includes('addresses') || layers.includes('housenumber') : null;

  let houseNumbersStatus: ComponentHealthStatus;
  let houseNumberCount: number | null = null;
  let houseNumberSource: EvaluatedRegionIntegrity['houseNumbers']['source'] = 'unknown';

  if (sqCheck) {
    houseNumberCount = sqCheck.addressesCount;
    if (sqCheck.quickCheckOk && sqCheck.tablesOk && sqCheck.addressesCount > 0) {
      houseNumbersStatus = 'valid';
      houseNumberSource = 'sqlite-addresses';
    } else if (sqCheck.addressesCount === 0 && !hasAddressLayer) {
      houseNumbersStatus = 'unavailable';
      houseNumberSource = 'none';
    } else {
      houseNumbersStatus = 'incomplete';
      houseNumberSource = sqCheck.addressesCount > 0 ? 'sqlite-addresses' : hasAddressLayer ? 'tile-layer-only' : 'none';
    }
  } else if (typeof rec.housenumberCount === 'number' && rec.housenumberCount > 0 && visualMapStatus === 'valid') {
    houseNumberCount = rec.housenumberCount;
    houseNumbersStatus = 'valid';
    houseNumberSource = 'mvt-extracted';
  } else if (hasAddressLayer === true) {
    // Only exists inside z14 vector tiles, not indexed in SQLite addresses table
    houseNumberCount = null;
    houseNumbersStatus = 'incomplete';
    houseNumberSource = 'tile-layer-only';
  } else if (hasAddressLayer === false) {
    houseNumberCount = 0;
    houseNumbersStatus = 'unavailable';
    houseNumberSource = 'none';
  } else {
    houseNumberCount = null;
    houseNumbersStatus = 'unverified';
    houseNumberSource = 'unknown';
  }

  // 7. Stored Offline Font Glyphs
  const glyphsCount = typeof options.storedGlyphsCount === 'number' ? options.storedGlyphsCount : null;
  const glyphsStatus: ComponentHealthStatus =
    glyphsCount === null ? 'unverified' : glyphsCount > 0 ? 'valid' : 'unavailable';

  // 8. Overall honest capability badge — NEVER show full navigation unless every core gate genuinely passes
  let overallMode: RegionOverallMode;
  const allCoreGatesPass =
    visualMapStatus === 'valid' &&
    coverageStatus === 'complete' &&
    searchStatus === 'valid' &&
    houseNumbersStatus === 'valid' &&
    routingStatus === 'valid';

  if (allCoreGatesPass) {
    overallMode = 'full-navigation';
  } else if (
    visualMapStatus === 'valid' &&
    routingStatus === 'unavailable' &&
    coverageStatus === 'complete' &&
    searchStatus === 'valid'
  ) {
    overallMode = 'map-and-search';
  } else if (
    visualMapStatus === 'valid' &&
    routingStatus === 'unavailable' &&
    coverageStatus !== 'partial' &&
    searchStatus !== 'incomplete'
  ) {
    overallMode = 'map-only';
  } else {
    overallMode = 'incomplete-or-unverified';
  }

  return {
    overallMode,
    visualMap: {
      status: visualMapStatus,
      fileSizeBytes: rawFileSize,
      tileCount,
      zoomRange,
      layers,
      shaMatched: pmCheck?.shaMatched ?? null,
      sampleTileOk: pmCheck?.sampleTileOk ?? null,
      boundsValid: pmCheck?.boundsValid ?? null,
    },
    searchIndex: {
      status: searchStatus,
      placesCount,
      streetsCount,
      postcodesCount,
      poisCount,
      fts5Ok,
    },
    houseNumbers: {
      status: houseNumbersStatus,
      count: houseNumberCount,
      hasAddressLayer,
      source: houseNumberSource,
    },
    buildings: {
      status: buildingsStatus,
      hasBuildingsLayer,
    },
    routingDb: {
      status: routingStatus,
      sqliteSizeBytes: effectiveSqliteSize,
      quickCheckOk: sqCheck ? sqCheck.quickCheckOk : null,
      tablesOk: sqCheck ? sqCheck.tablesOk : null,
      indexesOk: sqCheck ? sqCheck.indexesOk : null,
      fts5Ok: sqCheck ? sqCheck.fts5Ok : null,
      shaMatched: sqCheck ? sqCheck.shaMatched : null,
      roadWaysCount: sqCheck ? sqCheck.roadWaysCount : null,
      roadSegmentsCount: sqCheck ? sqCheck.roadSegmentsCount : null,
      turnRestrictionsCount: sqCheck ? sqCheck.turnRestrictionsCount : null,
      graphNodesCount,
      graphEdgesCount,
    },
    glyphs: {
      status: glyphsStatus,
      count: glyphsCount,
    },
    coverage: {
      status: coverageStatus,
    },
  };
}
