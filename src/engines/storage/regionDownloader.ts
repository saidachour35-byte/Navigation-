import {
  BBox,
  DownloadedRegionRecord,
  PoiCategory,
  RegionProgress,
  RegionUpdateInfo,
  StoredPlace,
  TrafficSignItem,
} from '../../types/navigation';
import {
  areAllOverpassHostsCooledDown,
  fetchBinaryAsset,
  isBrowserOnline,
  OsmRequestError,
  queryOverpassResilient,
  abortableDelay,
} from './osmHttpClient';
import {
  countTilesAtZoom,
  enumerateTilesBatch,
  MvtRegionDataBuilder,
  parseTileKey,
  planBaseRegionCoverage,
  selectUrbanHubTilesFromPlaces,
  TileCoord,
  tileKey,
} from './mvtExtractor';
import {
  bindValidatedLocalPmtilesArchive,
  inspectPmtilesBlob,
  readBlobBytesSafely,
  setActiveLocalPmtilesArchive,
  unregisterLocalPmtilesArchive,
} from './tileProtocol';
import {
  clearDownloadChunksForRegion,
  clearDownloadCursor,
  clearRegionUpdateEntry,
  clearStagedRegionUpdate,
  commitStagedRegionUpdate,
  computeSha256,
  countVectorTilesForRegion,
  DownloadCursor,
  DownloadCursorMeta,
  getAllRegions,
  getDownloadChunksForRegion,
  getDownloadCursor,
  getPlacesForRegion,
  getRasterTile,
  getRegionRecord,
  getRoadGraph,
  getStagedVectorTile,
  getStagedVectorTilesForRegion,
  getVectorTile,
  getVectorTilesForRegion,
  saveDownloadChunk,
  saveDownloadCursor,
  savePlacesBatch,
  savePmtilesFile,
  saveRasterTile,
  saveRegionRecord,
  saveRoadGraph,
  saveStagedGraph,
  saveStagedPlaces,
  saveStagedTrafficSigns,
  saveStagedVectorTile,
  saveSpeedSegmentsForRegion,
  saveTrafficSignsForRegion,
  saveVectorTile,
  supersedeRegionData,
  verifyRegionIntegrity,
} from './offlineDb';
import {
  extractSnapshotMetadataFromTemplate,
  OPENFREEMAP_TILEJSON_URL,
  RemoteMapSnapshot,
} from './mapUpdater';
import {
  buildAerialTileFetchUrl,
  resolveAerialSourceForBBox,
  TERRAIN_DEM_TILE_URL,
} from '../map/achourImagery';
import {
  extractSpeedSignsFromRoadGraph,
  extractTrafficSignsFromOverpassElements,
} from '../signs/trafficSignEngine';
import { extractSpeedSegmentsFromOverpassElements } from '../signs/speedLimitEngine';
import { formatBytes, lonLatToTile } from '../../utils/geo';
import { getCatalogRegionById, REGIONS_CATALOG } from './regionsCatalog';
import { findOverlappingRegionForPmtiles } from './regionalPackage';

const SNAPSHOT_CACHE_TTL_MS = 10 * 60 * 1000;
let cachedSnapshot: { data: RemoteMapSnapshot; fetchedAt: number } | null = null;
const activeControllers = new Map<string, AbortController>();

export function clearPartialDownloadCache(regionId: string): void {
  for (const key of [regionId, `update:${regionId}`]) {
    const ctrl = activeControllers.get(key);
    if (ctrl) {
      ctrl.abort('cancelled');
      activeControllers.delete(key);
    }
  }
  void clearDownloadChunksForRegion(regionId);
  void clearDownloadCursor(`update:${regionId}`);
  void clearStagedRegionUpdate(regionId);
}

export function pauseRegionDownload(regionId: string): void {
  const keys = [regionId, `update:${regionId}`];
  for (const key of keys) {
    const ctrl = activeControllers.get(key);
    if (ctrl) {
      ctrl.abort('paused');
      activeControllers.delete(key);
    }
  }
}

async function resolveVectorTileSnapshot(signal: AbortSignal): Promise<RemoteMapSnapshot> {
  if (cachedSnapshot && Date.now() - cachedSnapshot.fetchedAt < SNAPSHOT_CACHE_TTL_MS) {
    return cachedSnapshot.data;
  }
  try {
    const res = await fetch(OPENFREEMAP_TILEJSON_URL, { signal, cache: 'no-store' });
    if (res.ok) {
      const json = (await res.json()) as { tiles?: string[]; version?: string };
      if (json.tiles && json.tiles.length > 0) {
        const snapshot = extractSnapshotMetadataFromTemplate(
          json.tiles[0],
          res.headers.get('last-modified'),
          json.version
        );
        cachedSnapshot = { data: snapshot, fetchedAt: Date.now() };
        return snapshot;
      }
    }
  } catch {
    if (signal.aborted) throw new OsmRequestError('paused', 'paused');
  }
  const fallbackTemplate = 'https://tiles.openfreemap.org/planet/latest/{z}/{x}/{y}.pbf';
  return extractSnapshotMetadataFromTemplate(fallbackTemplate);
}

/**
 * Exports the resilient Overpass chunk fetcher (used for optional enrichment & direct diagnostics)
 * backed by the unified Preview/APK rate-limiter honoring HTTP Retry-After.
 */
export async function fetchOverpassChunk(
  query: string,
  signal: AbortSignal,
  onAttempt?: (endpoint: string, retryCount: number) => void
): Promise<{ elements: Record<string, unknown>[] }> {
  return queryOverpassResilient(query, signal, { onAttempt });
}

function mapOsmTagsToCategory(tags: Record<string, string>): PoiCategory | null {
  if (tags.amenity === 'fuel') return 'fuel';
  if (tags.amenity === 'restaurant' || tags.amenity === 'fast_food') return 'restaurant';
  if (tags.amenity === 'cafe') return 'cafe';
  if (tags.amenity === 'parking') return 'parking';
  if (tags.amenity === 'pharmacy') return 'pharmacy';
  if (tags.amenity === 'hospital' || tags.amenity === 'clinic' || tags.amenity === 'doctors') return 'hospital';
  if (tags.amenity === 'driving_school') return 'driving_school';
  if (
    tags.amenity === 'school' ||
    tags.amenity === 'kindergarten' ||
    tags.amenity === 'college' ||
    tags.amenity === 'university'
  ) {
    return 'school';
  }
  if (tags.leisure === 'playground') return 'playground';
  if (tags.shop === 'supermarket' || tags.shop === 'convenience' || tags.shop === 'greengrocer') {
    return 'supermarket';
  }
  if (tags.shop === 'hairdresser' || tags.shop === 'beauty') return 'hairdresser';
  if (tags.tourism === 'hotel' || tags.tourism === 'motel') return 'hotel';
  if (tags.shop) return 'shop';
  if ((tags.highway === 'pedestrian' || tags.place === 'square') && tags.name) return 'pedestrian';
  if (tags.place === 'city' || tags.place === 'town' || tags.place === 'village' || tags.place === 'suburb') {
    return 'city';
  }
  if (tags['addr:housenumber'] && tags['addr:street']) return 'address';
  if (tags.highway && tags.name) return 'street';
  return null;
}

function extractPlacesFromOverpass(
  regionId: string,
  elements: Record<string, unknown>[],
  fallbackCity: string
): StoredPlace[] {
  const results: StoredPlace[] = [];
  const seen = new Set<string>();

  for (const el of elements) {
    const tags = (el.tags ?? {}) as Record<string, string>;
    const category = mapOsmTagsToCategory(tags);
    if (!category) continue;

    let lat: number | undefined;
    let lon: number | undefined;
    if (typeof el.lat === 'number' && typeof el.lon === 'number') {
      lat = el.lat;
      lon = el.lon;
    } else if (el.center && typeof (el.center as { lat?: number; lon?: number }).lat === 'number') {
      lat = (el.center as { lat: number; lon: number }).lat;
      lon = (el.center as { lat: number; lon: number }).lon;
    }
    if (lat === undefined || lon === undefined) continue;

    const name =
      category === 'address'
        ? `${tags['addr:street']} ${tags['addr:housenumber']}`
        : tags.name || tags.brand || tags['addr:street'] || '';
    if (!name.trim()) continue;

    const dedupeKey = `${category}:${name.trim().toLowerCase()}:${Math.round(lat * 100)}:${Math.round(lon * 100)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const city = tags['addr:city'] || fallbackCity;
    const street = tags['addr:street'] || (category === 'street' ? name : undefined);
    const houseNumber = tags['addr:housenumber'];
    const tokens = [name, street, houseNumber, city, tags.cuisine, tags.brand, category]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    results.push({
      id: `${regionId}:ov:${el.type}:${el.id}`,
      regionId,
      name: name.trim(),
      nameLower: name.trim().toLowerCase(),
      street,
      houseNumber,
      city,
      category,
      lat,
      lon,
      searchTokens: tokens,
    });
  }

  return results;
}

function mergePlacesDeduplicated(primary: StoredPlace[], secondary: StoredPlace[]): StoredPlace[] {
  const out: StoredPlace[] = [...secondary];
  const seen = new Set<string>();
  for (const p of secondary) {
    seen.add(`${p.category}:${p.nameLower}:${Math.round(p.lat * 100)}:${Math.round(p.lon * 100)}`);
  }
  for (const p of primary) {
    const k = `${p.category}:${p.nameLower}:${Math.round(p.lat * 100)}:${Math.round(p.lon * 100)}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  }
  return out;
}

/**
 * Picks distributed raster tile coordinates across urban hubs + region center
 * instead of clamping everything to a single small box.
 */
function buildDistributedRasterTiles(
  bbox: BBox,
  center: [number, number],
  places: StoredPlace[],
  zoom: number,
  perHubRadius: number,
  maxTotal: number,
  maxHubs = 12
): TileCoord[] {
  const [west, south, east, north] = bbox;
  const anchors: { lon: number; lat: number }[] = [{ lon: center[0], lat: center[1] }];
  const cities = places.filter(
    (p) =>
      p.category === 'city' &&
      p.lon >= west &&
      p.lon <= east &&
      p.lat >= south &&
      p.lat <= north
  );

  // Greedy farthest-point spread across cities so all sub-regions/corridors (e.g. Rhine/Dormagen/Ruhr/Westphalia)
  // receive aerial hub coverage instead of clustering in the first 6 MVT features.
  const remaining = [...cities];
  while (anchors.length < maxHubs && remaining.length > 0) {
    let bestIdx = 0;
    let bestMinD2 = -1;
    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      let minD2 = Infinity;
      for (const a of anchors) {
        const dl = (cand.lon - a.lon) * 0.63;
        const dt = cand.lat - a.lat;
        const d2 = dl * dl + dt * dt;
        if (d2 < minD2) minD2 = d2;
      }
      if (minD2 > bestMinD2) {
        bestMinD2 = minD2;
        bestIdx = i;
      }
    }
    const picked = remaining.splice(bestIdx, 1)[0];
    anchors.push({ lon: picked.lon, lat: picked.lat });
  }

  const seen = new Set<string>();
  const out: TileCoord[] = [];
  for (const a of anchors) {
    const t = lonLatToTile(a.lon, a.lat, zoom);
    for (let dx = -perHubRadius; dx <= perHubRadius; dx++) {
      for (let dy = -perHubRadius; dy <= perHubRadius; dy++) {
        const coord = { z: zoom, x: t.x + dx, y: t.y + dy };
        const k = tileKey(coord);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(coord);
        if (out.length >= maxTotal) return out;
      }
    }
  }
  return out;
}

export async function downloadOfflineRegionBundle(params: {
  regionId: string;
  name: string;
  bbox: BBox;
  center: [number, number];
  version: string;
  zoomRange: [number, number];
  sourceType?: 'osm-bundle' | 'custom-area';
  regionTier?: 'country' | 'state' | 'custom';
  isPriorityState?: boolean;
  onProgress: (p: RegionProgress) => void;
}): Promise<DownloadedRegionRecord> {
  const { regionId, name, bbox, center, version, zoomRange, onProgress } = params;
  const isCountryBundle = params.sourceType === 'osm-bundle';
  const regionTier: 'country' | 'state' | 'custom' =
    params.regionTier ?? (isCountryBundle ? 'country' : 'custom');
  const isPriorityState = params.isPriorityState ?? regionId === 'de-nw';

  // Abort any previous active run for the same region cleanly
  const prevCtrl = activeControllers.get(regionId);
  if (prevCtrl) prevCtrl.abort('superseded');

  const controller = new AbortController();
  activeControllers.set(regionId, controller);
  const { signal } = controller;

  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    try {
      void navigator.storage.persist();
    } catch {
      // ignore if unsupported
    }
  }

  const meta: DownloadCursorMeta = {
    name,
    bbox,
    center,
    version,
    zoomRange,
    sourceType: params.sourceType ?? 'custom-area',
    regionTier,
    isPriorityState,
  };

  const plan = planBaseRegionCoverage(bbox, center, zoomRange, regionTier, isPriorityState);
  if (isCountryBundle && !plan.isFullCoverage) {
    throw new OsmRequestError(
      'network',
      `Full regional package required for ${name}: browser tile plan covers only ${plan.totalFullCoverageTiles > 0 ? Math.round(plan.coverageRatio * 100) : 0}% (${plan.allPlannedTiles.length}/${plan.totalFullCoverageTiles} tiles). Use the server extraction pipeline (/api/offline/extract) for complete PMTiles + SQLite coverage.`
    );
  }
  const existingCursor = await getDownloadCursor(regionId);

  const completedTiles = new Set<string>(existingCursor?.completedTileKeys ?? []);
  const emptyTiles = new Set<string>();
  const failedTileKeys = new Set<string>(existingCursor?.missingTileKeys ?? []);
  const completedAerial = new Set<string>(existingCursor?.completedAerialKeys ?? []);
  const completedDem = new Set<string>(existingCursor?.completedDemKeys ?? []);
  const completedRoadChunks = new Set<string>(existingCursor?.completedRoadChunkKeys ?? []);
  const completedPoiChunks = new Set<string>(existingCursor?.completedPoiChunkKeys ?? []);

  // Reconcile planned tile list across pause/resume (preserves dynamically discovered hubs!)
  const plannedSet = new Set<string>(plan.allPlannedTiles.map(tileKey));
  const plannedTiles: TileCoord[] = [...plan.allPlannedTiles];
  if (existingCursor?.plannedTileKeys) {
    for (const k of existingCursor.plannedTileKeys) {
      if (!plannedSet.has(k)) {
        const parsed = parseTileKey(k);
        if (parsed) {
          plannedSet.add(k);
          plannedTiles.push(parsed);
        }
      }
    }
  }

  // On resume, verify completed tile keys actually exist in IndexedDB so corrupted/evicted entries re-fetch cleanly
  if (existingCursor && completedTiles.size > 0) {
    for (const k of Array.from(completedTiles)) {
      const parsed = parseTileKey(k);
      if (!parsed) {
        completedTiles.delete(k);
        continue;
      }
      const exists = await getVectorTile(parsed.z, parsed.x, parsed.y);
      if (!exists || exists.byteLength === 0) {
        completedTiles.delete(k);
      }
    }
  }

  let totalBytes = existingCursor?.downloadedBytes ?? 0;
  let lastProgress = existingCursor?.progress ?? 0;
  let lastPhase: RegionProgress['phase'] = existingCursor?.phase ?? 'tiles';
    let totalEstimateBytes = totalBytes;
  let snapshotVersion = existingCursor?.targetSnapshotVersion;
  let releaseDate = existingCursor?.targetReleaseDate;

  const persistCursor = async (
    status: DownloadCursor['status'],
    phase: RegionProgress['phase'],
    progress: number,
    lastError?: string
  ) => {
    lastProgress = progress;
    lastPhase = phase;
    const cursor: DownloadCursor = {
      regionId,
      meta,
      completedTileKeys: Array.from(completedTiles),
      completedAerialKeys: Array.from(completedAerial),
      completedDemKeys: Array.from(completedDem),
      completedRoadChunkKeys: Array.from(completedRoadChunks),
      completedPoiChunkKeys: Array.from(completedPoiChunks),
      plannedTileKeys: Array.from(plannedSet),
      missingTileKeys: Array.from(failedTileKeys),
      ...(snapshotVersion ? { targetSnapshotVersion: snapshotVersion } : {}),
      ...(releaseDate ? { targetReleaseDate: releaseDate } : {}),
      status,
      phase,
      progress,
      ...(lastError ? { lastError } : {}),
      downloadedBytes: totalBytes,
      updatedAt: Date.now(),
    };
    await saveDownloadCursor(cursor);
  };

  await persistCursor('downloading', lastPhase, lastProgress);

  const downloadTileBatch = async (
    tilesQueue: TileCoord[],
    template: string,
    progressStartPct: number,
    progressSpanPct: number
  ) => {
    const pending = tilesQueue.filter((t) => !completedTiles.has(tileKey(t)) && !emptyTiles.has(tileKey(t)));
    const concurrency = 6;
    let consecutiveNetFails = 0;

    for (let i = 0; i < pending.length; i += concurrency) {
      if (signal.aborted) throw new OsmRequestError('paused', 'paused');
      if (!isBrowserOnline()) {
        throw new OsmRequestError('offline', 'Internet connection lost during map download.');
      }

      const batch = pending.slice(i, i + concurrency);
      let batchNetErrors = 0;
      let batchRateLimitMs = 0;

      await Promise.all(
        batch.map(async (t) => {
          const k = tileKey(t);
          const alreadyCached = await getVectorTile(t.z, t.x, t.y);
          if (alreadyCached && alreadyCached.byteLength > 0) {
            await saveVectorTile(t.z, t.x, t.y, regionId, alreadyCached);
            completedTiles.add(k);
            failedTileKeys.delete(k);
            return;
          }

          const url = template
            .replace('{z}', String(t.z))
            .replace('{x}', String(t.x))
            .replace('{y}', String(t.y));

          for (let attempt = 0; attempt < 2; attempt++) {
            if (signal.aborted) throw new OsmRequestError('paused', 'paused');
            const res = await fetchBinaryAsset(url, signal);
            if (res.data && res.data.byteLength > 0) {
              await saveVectorTile(t.z, t.x, t.y, regionId, res.data);
              totalBytes += res.data.byteLength;
              completedTiles.add(k);
              failedTileKeys.delete(k);
              return;
            }
            if (res.status === 404 || res.status === 204) {
              // Empty tile outside valid landmass/zoom pyramid
              emptyTiles.add(k);
              failedTileKeys.delete(k);
              return;
            }
            if (res.errorKind === 'offline') {
              batchNetErrors++;
              failedTileKeys.add(k);
              return;
            }
            if (res.errorKind === 'rate-limited') {
              batchRateLimitMs = Math.max(batchRateLimitMs, res.retryAfterMs ?? 5000);
              if (attempt === 0 && batchRateLimitMs <= 10_000) {
                await abortableDelay(batchRateLimitMs, signal);
                continue;
              }
              failedTileKeys.add(k);
              return;
            }
            if (attempt === 0) {
              await abortableDelay(450, signal);
            } else {
              batchNetErrors++;
              failedTileKeys.add(k);
            }
          }
        })
      );

      if (batchNetErrors === batch.length) {
        consecutiveNetFails++;
        if (!isBrowserOnline() || consecutiveNetFails >= 2) {
          throw new OsmRequestError(
            'offline',
            'Connection dropped while downloading map tiles. Tap Resume when back online.'
          );
        }
      } else {
        consecutiveNetFails = 0;
      }

      if (batchRateLimitMs > 10_000) {
        const sec = Math.ceil(batchRateLimitMs / 1000);
        throw new OsmRequestError(
          'rate-limited',
          `Tile server rate-limited (HTTP 429). Please wait ~${sec}s and tap Resume.`,
          { status: 429, retryAfterSec: sec }
        );
      }

      const ratio = completedTiles.size / Math.max(1, plannedTiles.length - emptyTiles.size);
      const pct = Math.min(progressStartPct + progressSpanPct, Math.round(progressStartPct + ratio * progressSpanPct));
      await persistCursor('downloading', 'tiles', pct);

      onProgress({
        regionId,
        status: 'downloading',
        phase: 'tiles',
        progress: pct,
        downloadedBytes: totalBytes,
        totalEstimateBytes,
        tileDone: completedTiles.size,
        tileTotal: plannedTiles.length - emptyTiles.size,
        missingTileCount: failedTileKeys.size,
        activeEndpoint: 'tiles.openfreemap.org',
      });
    }
  };

  try {
    // Phase 1: Resolve live snapshot metadata & download FULL-BBOX base vector tiles
    const snapshot = await resolveVectorTileSnapshot(signal);
    const template = snapshot.tileTemplate;
    snapshotVersion = snapshot.snapshotVersion;
    releaseDate = snapshot.releaseDate;

    await downloadTileBatch(plannedTiles, template, 0, 42);

    if (plannedTiles.length > 0 && completedTiles.size === 0) {
      throw new OsmRequestError(
        'network',
        'Could not download map tiles (check internet connection or tile server availability).'
      );
    }

    // Phase 2: Build REAL connected OSM Road Graph & Places across the FULL bbox from cached MVT tiles,
    // plus dynamically expand urban & rural hub detail tiles (z12/z14) across ALL quadrants!
    onProgress({
      regionId,
      status: 'downloading',
      phase: 'roads',
      progress: 45,
      downloadedBytes: totalBytes,
      totalEstimateBytes,
      tileDone: completedTiles.size,
      tileTotal: plannedTiles.length - emptyTiles.size,
      activeEndpoint: 'Vector Tile Graph Builder',
    });

    const cachedBaseTiles = await getVectorTilesForRegion(regionId);
    const builder = new MvtRegionDataBuilder({
      regionId,
      regionName: name,
      bbox,
      graphZoom: plan.graphZoom,
      regionTier,
      isPriorityState,
    });

    // Sort lower zooms first so place city centers & road names register before detail edge construction
    cachedBaseTiles.sort((a, b) => a.z - b.z);
    for (const tileEntry of cachedBaseTiles) {
      if (signal.aborted) throw new OsmRequestError('paused', 'paused');
      builder.ingestTile(tileEntry, tileEntry.bytes);
    }

    // Dynamically expand hub detail tiles across all quadrants (6x6 = up to 28 hubs for NRW!)
    const discoveredHubTiles = selectUrbanHubTilesFromPlaces(
      builder.getPlacesSnapshot(),
      bbox,
      regionTier,
      plannedSet,
      isPriorityState
    );
    if (discoveredHubTiles.length > 0) {
      plannedTiles.push(...discoveredHubTiles);
      await downloadTileBatch(discoveredHubTiles, template, 46, 16);

      // Ingest newly fetched hub detail tiles into Places + Shields + secondary/tertiary/minor edges
      for (const coord of discoveredHubTiles) {
        if (signal.aborted) throw new OsmRequestError('paused', 'paused');
        const bytes = await getVectorTile(coord.z, coord.x, coord.y);
        if (bytes && bytes.byteLength > 0) {
          builder.ingestTile(coord, bytes);
        }
      }
    }

    const { graph, edgeCount, places: mvtPlaces, shields: mvtShields } = builder.finalize();
    if (edgeCount === 0 || graph.nodes.length === 0) {
      throw new OsmRequestError(
        'network',
        'No routable roads were found in the downloaded tiles. Please check your selection and try again.'
      );
    }

    await saveRoadGraph(graph);
    await persistCursor('downloading', 'roads', 68);

    // Phase 1b: Optional Open-Licensed High-Res Aerial Orthophotos across distributed region hubs
    const aerialSource = resolveAerialSourceForBBox(bbox);
    const maxAerialTiles = isPriorityState ? 112 : regionTier === 'custom' ? 54 : 36;
    const aerialTiles = aerialSource.offlineAllowed
      ? buildDistributedRasterTiles(
          bbox,
          center,
          mvtPlaces,
          14,
          1,
          maxAerialTiles,
          isPriorityState ? 14 : 7
        )
      : [];
    let aerialDone = completedAerial.size;
    if (aerialTiles.length > 0) {
      for (let i = 0; i < aerialTiles.length; i += 4) {
        if (signal.aborted) throw new OsmRequestError('paused', 'paused');
        const batch = aerialTiles.slice(i, i + 4);
        await Promise.all(
          batch.map(async (t) => {
            const k = tileKey(t);
            if (completedAerial.has(k)) return;
            const cached = await getRasterTile('aerial', t.z, t.x, t.y);
            if (cached && cached.byteLength > 200) {
              await saveRasterTile('aerial', t.z, t.x, t.y, regionId, cached);
              completedAerial.add(k);
              aerialDone++;
              return;
            }
            const url = buildAerialTileFetchUrl(aerialSource, t.z, t.x, t.y);
            const res = await fetchBinaryAsset(url, signal, { timeoutMs: 10000 });
            if (res.data && res.data.byteLength > 200) {
              await saveRasterTile('aerial', t.z, t.x, t.y, regionId, res.data);
              totalBytes += res.data.byteLength;
              completedAerial.add(k);
              aerialDone++;
            }
          })
        );
        await persistCursor('downloading', 'aerial', 68 + Math.round((aerialDone / Math.max(1, aerialTiles.length)) * 10));
        onProgress({
          regionId,
          status: 'downloading',
          phase: 'aerial',
          progress: 68 + Math.round((aerialDone / Math.max(1, aerialTiles.length)) * 10),
          downloadedBytes: totalBytes,
          totalEstimateBytes,
          tileDone: completedTiles.size,
          tileTotal: plannedTiles.length - emptyTiles.size,
          aerialDone,
          aerialTotal: aerialTiles.length,
          activeEndpoint: aerialSource.label,
        });
      }
    }

    // Phase 1c: AWS Open Data Terrarium DEM elevation tiles across region hubs (with resume tracking)
    const demTiles = buildDistributedRasterTiles(bbox, center, mvtPlaces, 11, 1, 24);
    let demDone = completedDem.size;
    for (let i = 0; i < demTiles.length; i += 4) {
      if (signal.aborted) throw new OsmRequestError('paused', 'paused');
      const batch = demTiles.slice(i, i + 4);
      await Promise.all(
        batch.map(async (t) => {
          const k = tileKey(t);
          if (completedDem.has(k)) return;
          const cached = await getRasterTile('dem', t.z, t.x, t.y);
          if (cached && cached.byteLength > 200) {
            await saveRasterTile('dem', t.z, t.x, t.y, regionId, cached);
            completedDem.add(k);
            demDone++;
            return;
          }
          const url = TERRAIN_DEM_TILE_URL.replace('{z}', String(t.z))
            .replace('{x}', String(t.x))
            .replace('{y}', String(t.y));
          const res = await fetchBinaryAsset(url, signal, { timeoutMs: 10000 });
          if (res.data && res.data.byteLength > 200) {
            await saveRasterTile('dem', t.z, t.x, t.y, regionId, res.data);
            totalBytes += res.data.byteLength;
            completedDem.add(k);
            demDone++;
          }
        })
      );
      await persistCursor('downloading', 'dem', 78 + Math.round((demDone / Math.max(1, demTiles.length)) * 6));
      onProgress({
        regionId,
        status: 'downloading',
        phase: 'dem',
        progress: 78 + Math.round((demDone / Math.max(1, demTiles.length)) * 6),
        downloadedBytes: totalBytes,
        totalEstimateBytes,
        tileDone: completedTiles.size,
        tileTotal: plannedTiles.length,
        aerialDone,
        aerialTotal: aerialTiles.length,
        demDone,
        demTotal: demTiles.length,
        activeEndpoint: 'AWS Terrarium DEM',
      });
    }

    // Phase 3: Save MVT places + strictly rate-limited OPTIONAL Overpass enrichment (small hub traffic signs / POIs only!)
    // Public Overpass is NEVER the primary bulk data source and NEVER blocks NRW/Germany installation on HTTP 429.
    let extraPlaces: StoredPlace[] = [];
    const signElements: Record<string, unknown>[] = [];
    const persistedPoiChunks = await getDownloadChunksForRegion(regionId, 'places');
    const persistedSignChunks = await getDownloadChunksForRegion(regionId, 'signs');

    // Limit optional Overpass enrichment to center hub (+ 1 small custom POI query if custom-area)
    const enrichmentBoxes: BBox[] =
      regionTier === 'custom'
        ? [
            [
              Math.max(bbox[0], center[0] - 0.03),
              Math.max(bbox[1], center[1] - 0.02),
              Math.min(bbox[2], center[0] + 0.03),
              Math.min(bbox[3], center[1] + 0.02),
            ],
          ]
        : [
            [
              center[0] - 0.025,
              center[1] - 0.018,
              center[0] + 0.025,
              center[1] + 0.018,
            ],
          ];

    onProgress({
      regionId,
      status: 'downloading',
      phase: 'places',
      progress: 86,
      downloadedBytes: totalBytes,
      totalEstimateBytes,
      tileDone: completedTiles.size,
      tileTotal: plannedTiles.length,
    });

    for (let idx = 0; idx < enrichmentBoxes.length; idx++) {
      if (signal.aborted) throw new OsmRequestError('paused', 'paused');
      const chunkId = `enrich-${idx}`;
      const [w, s, e, n] = enrichmentBoxes[idx];

      // Optional Overpass traffic signs query (skipped cleanly if cached or Overpass is in cooldown)
      const cachedSignEls = persistedSignChunks.get(chunkId);
      if (cachedSignEls) {
        signElements.push(...cachedSignEls);
      } else if (isBrowserOnline() && !areAllOverpassHostsCooledDown()) {
        const signQuery = `[out:json][timeout:10];(node["highway"="motorway_junction"](${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)});node["highway"~"^(stop|give_way)$"](${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)});node["traffic_sign"]["traffic_sign"!="DE:224"]["highway"!="bus_stop"](${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)});way["highway"~"^(motorway|motorway_link|trunk|primary|secondary)$"]["maxspeed"](${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}););out tags geom 250;`;
        try {
          const sData = await queryOverpassResilient(signQuery, signal, {
            maxAttempts: 2,
            maxCooldownWaitMs: 6000,
          });
          if (Array.isArray(sData.elements)) {
            signElements.push(...sData.elements);
            await saveDownloadChunk(regionId, 'signs', chunkId, sData.elements);
          }
        } catch (err) {
          if (err instanceof OsmRequestError && err.kind === 'paused') throw err;
          // Non-fatal: road graph & MVT highway shields cover offline signs cleanly
        }
      }

      if (regionTier === 'custom') {
        const cachedPoiEls = persistedPoiChunks.get(chunkId);
        if (cachedPoiEls) {
          extraPlaces = extraPlaces.concat(extractPlacesFromOverpass(regionId, cachedPoiEls, name));
          completedPoiChunks.add(chunkId);
        } else if (isBrowserOnline() && !areAllOverpassHostsCooledDown()) {
          const poiQuery = `[out:json][timeout:10];(nwr["amenity"~"^(fuel|restaurant|cafe|parking|pharmacy|hospital|school|driving_school)$"](${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)});nwr["shop"](${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}););out center tags 280;`;
          try {
            const pData = await queryOverpassResilient(poiQuery, signal, {
              maxAttempts: 2,
              maxCooldownWaitMs: 6000,
            });
            if (Array.isArray(pData.elements)) {
              await saveDownloadChunk(regionId, 'places', chunkId, pData.elements);
              completedPoiChunks.add(chunkId);
              extraPlaces = extraPlaces.concat(
                extractPlacesFromOverpass(regionId, pData.elements, name)
              );
              totalBytes += JSON.stringify(pData.elements).length;
            }
          } catch (err) {
            if (err instanceof OsmRequestError && err.kind === 'paused') throw err;
            // Non-fatal: MVT vector tiles already extracted regional places & POIs
          }
        }
      }
    }

    const mergedPlaces = mergePlacesDeduplicated(extraPlaces, mvtPlaces);
    await savePlacesBatch(regionId, mergedPlaces);

    const overpassSigns =
      signElements.length > 0
        ? extractTrafficSignsFromOverpassElements(signElements, regionId)
        : [];
    const graphSigns = extractSpeedSignsFromRoadGraph(graph);
    const mergedSigns: TrafficSignItem[] = [...overpassSigns, ...mvtShields, ...graphSigns];
    await saveTrafficSignsForRegion(regionId, mergedSigns);

    const regionSpeedSegments =
      signElements.length > 0
        ? extractSpeedSegmentsFromOverpassElements(signElements, regionId)
        : [];
    if (regionSpeedSegments.length > 0) {
      await saveSpeedSegmentsForRegion(regionId, regionSpeedSegments);
    }

    // Phase 4: Strict SHA-256 + Real Data Verification BEFORE clearing cursor
    onProgress({
      regionId,
      status: 'verifying',
      phase: 'verify',
      progress: 94,
      downloadedBytes: totalBytes,
      totalEstimateBytes: totalBytes,
      tileDone: completedTiles.size,
      tileTotal: plannedTiles.length,
    });

    const actualTileCount = await countVectorTilesForRegion(regionId);
    const savedGraph = await getRoadGraph(regionId);
    const savedPlaces = await getPlacesForRegion(regionId);
    const savedEdgeCount = savedGraph
      ? Object.values(savedGraph.adj).reduce((sum, list) => sum + list.length, 0)
      : 0;

    if (actualTileCount === 0 || savedEdgeCount === 0) {
      throw new OsmRequestError(
        'network',
        `Integrity check failed (${actualTileCount} tiles, ${savedEdgeCount} road edges). Please resume or retry.`
      );
    }

    const expectedNonEmpty = Math.max(1, plannedTiles.length - emptyTiles.size);
    const minAcceptableTiles =
      expectedNonEmpty > 10 ? Math.floor(expectedNonEmpty * 0.9) : expectedNonEmpty;
    const missingList = Array.from(failedTileKeys);
    const isPartialBundle =
      !plan.isFullCoverage ||
      missingList.length > 0 ||
      (regionId === 'de-nw' && (actualTileCount < 2500 || savedPlaces.length < 800));
    if (actualTileCount < minAcceptableTiles) {
      throw new OsmRequestError(
        'network',
        `Integrity check failed: ${actualTileCount} of ${expectedNonEmpty} tiles downloaded. Please resume or retry.`
      );
    }

    const manifest = JSON.stringify({
      id: regionId,
      version,
      tileCount: actualTileCount,
      poiCount: savedPlaces.length,
      roadNodeCount: savedGraph?.nodes.length ?? 0,
      roadEdgeCount: savedEdgeCount,
    });
    const sha256 = await computeSha256(manifest);
    const nowTs = Date.now();

    const record: DownloadedRegionRecord = {
      id: regionId,
      name,
      bbox,
      center,
      version,
      installedAt: nowTs,
      lastUpdatedAt: nowTs,
      ...(snapshotVersion ? { snapshotVersion } : {}),
      ...(releaseDate ? { installedDataDate: releaseDate } : {}),
      missingTileCount: missingList.length,
      ...(missingList.length > 0 ? { missingTileKeys: missingList } : {}),
      isPriorityState,
      isPartialBundle,
      partialReason: isPartialBundle
        ? `Partial preview: ${actualTileCount}/${plan.totalFullCoverageTiles || expectedNonEmpty} tiles (${formatBytes(totalBytes)}). Full coverage requires PMTiles + SQLite.`
        : undefined,
      sizeBytes: totalBytes,
      tileCount: actualTileCount,
      aerialTileCount: aerialDone,
      demTileCount: demDone,
      poiCount: savedPlaces.length,
      roadNodeCount: savedGraph?.nodes.length ?? 0,
      roadEdgeCount: savedEdgeCount,
      sha256,
      verified: !isPartialBundle && plan.isFullCoverage,
      aerialSourceName: aerialSource.offlineAllowed ? aerialSource.label : undefined,
      sourceType: params.sourceType ?? 'custom-area',
      isActiveSource: true,
      extractionMode: 'browser-tile-preview',
      coverageComplete: plan.isFullCoverage && missingList.length === 0,
    };

    await saveRegionRecord(record);
    const verification = await verifyRegionIntegrity(regionId);
    if (!verification.ok) {
      throw new OsmRequestError(
        'network',
        'Downloaded region failed SHA-256 verification. Please tap Resume to repair.'
      );
    }

    await clearDownloadCursor(regionId);
    clearRegionUpdateEntry(regionId);
    activeControllers.delete(regionId);

    onProgress({
      regionId,
      status: 'installed',
      phase: 'idle',
      progress: 100,
      downloadedBytes: totalBytes,
      totalEstimateBytes: totalBytes,
      tileDone: actualTileCount,
      tileTotal: expectedNonEmpty,
      missingTileCount: missingList.length,
    });

    return record;
  } catch (err) {
    activeControllers.delete(regionId);
    const isPaused =
      signal.aborted ||
      (err instanceof OsmRequestError && err.kind === 'paused') ||
      (err instanceof Error && (err.message === 'paused' || err.message === 'cancelled'));

    if (isPaused) {
      const pausePct = Math.max(
        lastProgress,
        Math.min(92, Math.round((completedTiles.size / Math.max(1, plannedTiles.length)) * 88))
      );
      await persistCursor('paused', lastPhase, pausePct).catch(() => {});
      onProgress({
        regionId,
        status: 'paused',
        phase: lastPhase,
        progress: pausePct,
        downloadedBytes: totalBytes,
        totalEstimateBytes,
        tileDone: completedTiles.size,
        tileTotal: plannedTiles.length,
      });
      throw new Error('paused');
    }

    const msg =
      err instanceof Error
        ? err.message
        : 'Download failed while saving offline map data.';
    const errPct = Math.max(
      lastProgress,
      Math.round((completedTiles.size / Math.max(1, plannedTiles.length)) * 88)
    );
    await persistCursor('error', lastPhase, errPct, msg).catch(() => {});

    onProgress({
      regionId,
      status: 'error',
      phase: lastPhase,
      progress: errPct,
      downloadedBytes: totalBytes,
      totalEstimateBytes,
      tileDone: completedTiles.size,
      tileTotal: plannedTiles.length,
      error: msg,
    });
    throw err;
  }
}

function describeFirstBytes(bytes: Uint8Array): { hex: string; ascii: string } {
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ');
  const ascii = Array.from(bytes)
    .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
    .join('');
  return { hex, ascii };
}

function classifyInvalidPmtilesHeader(fileName: string, fileSize: number, bytes: Uint8Array): string {
  const { hex, ascii } = describeFirstBytes(bytes);
  if (fileSize === 0 || bytes.length === 0) {
    return `الملف فارغ أو تعذرت قراءته من التخزين/USB (${fileName}, size=${fileSize}).`;
  }
  if (bytes.length < 7) {
    return `بداية الملف غير مكتملة (${bytes.length} بايت فقط من ${fileName}, hex: ${hex}).`;
  }
  // SQLite / MBTiles ("SQLite format 3")
  if (ascii.startsWith('SQLite')) {
    return `هذا الملف بتنسيق MBTiles/SQLite وليس PMTiles (${fileName}).`;
  }
  // GZIP stream (0x1f 0x8b)
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    return `الملف مضغوط بـ GZIP (${fileName}) — يجب فك ضغطه إلى .pmtiles أولاً.`;
  }
  // ZIP archive (PK\x03\x04)
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return `الملف أرشيف ZIP (${fileName}) — يجب استخراج ملف .pmtiles من داخله أولاً.`;
  }
  // HTML/XML/JSON error page downloaded instead of map archive
  if (bytes[0] === 0x3c || bytes[0] === 0x7b) {
    return `الملف يحتوي نص HTML/JSON وليس أرشيف خرائط PMTiles (${fileName}, ascii: "${ascii}").`;
  }
  return `Wrong magic number for PMTiles archive (${fileName}, size=${fileSize}, hex: ${hex}, ascii: "${ascii}")`;
}

export async function importLocalPmtilesFile(file: File): Promise<DownloadedRegionRecord> {
  const id = `pmtiles-${Date.now()}`;
  const installedAt = Date.now();
  const displayName = file.name.replace(/\.pmtiles$/i, '');

  // Safely read first 16 bytes (with Android/USB FileReader fallback) & log BEFORE validating/rejecting
  let head16Bytes = new Uint8Array(0);
  try {
    const head16Buf = await readBlobBytesSafely(file, 0, Math.min(file.size, 16));
    head16Bytes = new Uint8Array(head16Buf);
  } catch (err) {
    console.warn('[PMTiles Import] Failed to read first 16 bytes:', {
      name: file.name,
      size: file.size,
      type: file.type || '(empty)',
      error: err instanceof Error ? err.message : String(err),
    });
    throw new Error(
      `تعذرت قراءة بداية الملف من التخزين/USB (${file.name}, size=${file.size}). يرجى نسخ الملف إلى الذاكرة الداخلية للهاتف ثم إعادة المحاولة.`
    );
  }

  const { hex: first16Hex, ascii: first16Ascii } = describeFirstBytes(head16Bytes);
  console.info('[PMTiles Import] Inspecting file before validation:', {
    name: file.name,
    size: file.size,
    type: file.type || '(empty)',
    bytesRead: head16Bytes.length,
    first16Hex,
    first16Ascii,
  });

  // Check PMTiles magic bytes ("PM" = 0x50 0x4d, full v3 signature "PMTiles") before calling pmtiles parser
  const hasPmMagic =
    head16Bytes.length >= 7 &&
    head16Bytes[0] === 0x50 &&
    head16Bytes[1] === 0x4d;
  if (!hasPmMagic) {
    const reason = classifyInvalidPmtilesHeader(file.name, file.size, head16Bytes);
    console.warn('[PMTiles Import] Rejected invalid header:', {
      name: file.name,
      size: file.size,
      type: file.type || '(empty)',
      first16Hex,
      first16Ascii,
      reason,
    });
    throw new Error(reason);
  }

  // Validate real PMTiles header & metadata using the safe BlobSource (no double-read of huge USB files)
  const inspected = await inspectPmtilesBlob(id, file.name, file, installedAt);
  let addressedTileCount = 1;
  try {
    const header = await inspected.archive.getHeader();
    if (Number.isFinite(header.numAddressedTiles) && header.numAddressedTiles > 0) {
      addressedTileCount = header.numAddressedTiles;
    } else if (Number.isFinite(header.numTileEntries) && header.numTileEntries > 0) {
      addressedTileCount = header.numTileEntries;
    }
  } catch {
    // Keep safe default if header count is unavailable
  }

  let sha256 = '';
  try {
    const headBuf = await readBlobBytesSafely(file, 0, Math.min(file.size, 2 * 1024 * 1024));
    sha256 = await computeSha256(headBuf);
  } catch {
    // Non-fatal for very large USB files if hash read fails after valid header inspection
    sha256 = `${file.size}:${installedAt}`;
  }

  const storedEntry = {
    id,
    name: file.name,
    sizeBytes: file.size,
    blob: file,
    installedAt,
  };
  let persistedInIdb = false;
  let idbPersistError: string | undefined;
  try {
    await savePmtilesFile(storedEntry);
    persistedInIdb = true;
  } catch (err) {
    idbPersistError = err instanceof Error ? err.message : String(err);
    console.warn(
      '[PMTiles Import] IndexedDB save skipped/failed (e.g. multi-GB quota); binding archive live in memory for current session:',
      idbPersistError
    );
  }

  // Detect any overlapping catalog region (e.g. `de-nw` for `de_nordrhein_westfalen_20260320.pmtiles`)
  // and previously installed partial bundles/archives so the new PMTiles cleanly becomes the sole active source.
  const existingRegions = await getAllRegions();
  const { catalogMatch, installedMatches } = findOverlappingRegionForPmtiles(
    file.name,
    inspected.bounds,
    existingRegions,
    REGIONS_CATALOG
  );

  // Bind directly into the active map source and mark it explicitly prioritized over older archives/tiles
  const registered = bindValidatedLocalPmtilesArchive(inspected, {
    makeActive: true,
    persistedInIdb,
  });
  setActiveLocalPmtilesArchive(id, { persistedInIdb });

  // Supersede overlapping stale records (e.g. old `de-nw` 106.1 MB / 1124 tiles) so search, routing & map tiles never mix old data
  const replacedIds: string[] = [];
  for (const oldRec of installedMatches) {
    if (oldRec.id === id) continue;
    try {
      const res = await supersedeRegionData(oldRec.id, id);
      if (oldRec.sourceType === 'pmtiles-file') {
        unregisterLocalPmtilesArchive(oldRec.id);
      }
      replacedIds.push(oldRec.id);
      console.info('[PMTiles Import] Superseded old region:', {
        oldId: oldRec.id,
        oldSizeBytes: oldRec.sizeBytes,
        oldTileCount: oldRec.tileCount,
        clearedTiles: res.clearedTiles,
        markedInactive: res.markedInactive,
        activeId: id,
        activeFile: file.name,
      });
    } catch (err) {
      console.warn(
        '[PMTiles Import] Failed to clear superseded region data:',
        oldRec.id,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  let poiCount = 0;
  let housenumberCount = 0;
  let roadNodeCount = 0;
  let roadEdgeCount = 0;
  let searchIndexStatus: DownloadedRegionRecord['searchIndexStatus'] = 'metadata-only';
  let searchIndexDetail = '';
  let searchIndexedZoom: number | undefined;
  let searchIndexedTiles = 0;
  const hasHousenumberLayer = registered.vectorLayers.includes('housenumber');

  // Batched offline search & preview road-graph rebuild for OpenMapTiles-compatible vector PMTiles
  if (registered.tileType === 'mvt' && registered.schema !== 'protomaps') {
    try {
      const zMin = Math.max(0, registered.minZoom);
      const zMax = Math.max(zMin, registered.maxZoom);
      // Select the highest zoom whose full bbox grid can be indexed cleanly in batched browser passes
      // (z10..z12 for states like NRW; z14 housenumbers remain readable on demand from the active archive).
      let chosenZoom = zMin;
      for (let z = Math.min(zMax, 12); z >= zMin; z--) {
        const countAtZ = countTilesAtZoom(registered.bounds, z);
        if (countAtZ <= 600) {
          chosenZoom = z;
          break;
        }
      }
      const totalAtChosenZoom = countTilesAtZoom(registered.bounds, chosenZoom);
      searchIndexedZoom = chosenZoom;

      const builder = new MvtRegionDataBuilder({
        regionId: id,
        regionName: catalogMatch?.name.en || displayName,
        bbox: registered.bounds,
        graphZoom: chosenZoom,
        regionTier: catalogMatch?.tier === 'country' ? 'country' : 'state',
        isPriorityState: catalogMatch?.id === 'de-nw',
      });

      const BATCH_SIZE = 24;
      let offset = 0;
      let ingested = 0;
      let failedReads = 0;
      while (offset < totalAtChosenZoom) {
        const page = enumerateTilesBatch(registered.bounds, chosenZoom, offset, BATCH_SIZE);
        for (const coord of page.tiles) {
          try {
            const tile = await registered.archive.getZxy(coord.z, coord.x, coord.y);
            if (tile?.data && tile.data.byteLength > 0) {
              builder.ingestTile(coord, tile.data);
              ingested++;
            }
          } catch {
            failedReads++;
          }
        }
        offset += page.tiles.length;
        // Yield briefly to keep UI responsive during large multi-GB PMTiles indexing
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      searchIndexedTiles = ingested;

      if (ingested > 0) {
        const { graph, edgeCount, places, shields, stats } = builder.finalize();
        if (edgeCount > 0 && graph.nodes.length > 0) {
          await saveRoadGraph(graph);
          roadNodeCount = graph.nodes.length;
          roadEdgeCount = edgeCount;
        }
        if (places.length > 0) {
          await savePlacesBatch(id, places);
          poiCount = places.length;
        }
        housenumberCount = stats.housenumbersCount;
        if (shields.length > 0 || roadEdgeCount > 0) {
          const graphSigns = roadEdgeCount > 0 ? extractSpeedSignsFromRoadGraph(graph) : [];
          const combinedSigns = [...shields, ...graphSigns];
          if (combinedSigns.length > 0) {
            await saveTrafficSignsForRegion(id, combinedSigns);
          }
        }
        const zMaxNote =
          zMax > chosenZoom
            ? hasHousenumberLayer
              ? ` Higher zoom z${zMax} residential streets & housenumbers are NOT pre-indexed at z${chosenZoom} — they are only queried on demand from the active archive.`
              : ` Note: archive vector_layers do not list a housenumber layer; raw OSM .osm.pbf is required for complete house numbers.`
            : '';
        const routingLimitationNote =
          ` Offline routing note: PMTiles contains visual vector tiles only (${edgeCount} preview edges at z${chosenZoom}, NO turn restrictions/oneway topology). Full offline routing requires a separate regional SQLite DB built from OSM .osm.pbf.`;
        const errNote =
          failedReads > 0 || stats.tilesFailedDecode > 0
            ? ` (${failedReads} read errors, ${stats.tilesFailedDecode} decode errors)`
            : '';

        if (chosenZoom >= zMax && failedReads === 0 && stats.tilesFailedDecode === 0) {
          searchIndexStatus = 'rebuilt';
          searchIndexDetail = `Index rebuilt from ${ingested}/${totalAtChosenZoom} tiles at z${chosenZoom}: ${stats.citiesCount} cities, ${stats.streetsCount} streets, ${stats.poisCount} POIs, ${stats.housenumbersCount} housenumbers, ${edgeCount} preview road edges.${zMaxNote}${routingLimitationNote}`;
        } else {
          searchIndexStatus = 'partial';
          searchIndexDetail = `Index rebuilt at z${chosenZoom} (${ingested}/${totalAtChosenZoom} tiles): ${stats.citiesCount} cities, ${stats.streetsCount} streets, ${stats.poisCount} POIs, ${stats.housenumbersCount} housenumbers, ${edgeCount} preview road edges.${errNote}${zMaxNote}${routingLimitationNote}`;
        }
        console.info('[PMTiles Import] Capability check:', {
          file: file.name,
          schema: registered.schema,
          vectorLayers: registered.vectorLayers,
          streetSearchSource: registered.vectorLayers.includes('transportation_name') || registered.vectorLayers.includes('roads')
            ? `on-demand z${zMax} (pre-indexed at z${chosenZoom}: ${stats.streetsCount} streets)`
            : 'MISSING',
          housenumberIndex: hasHousenumberLayer
            ? `layer present in z${zMax} (pre-indexed at z${chosenZoom}: ${stats.housenumbersCount})`
            : 'MISSING (requires .osm.pbf / SQLite address index)',
          offlineRoutingSource: `PREVIEW_ONLY (${edgeCount} edges at z${chosenZoom}; full routing requires regional .sqlite built from .osm.pbf)`,
        });
      } else {
        searchIndexStatus = 'failed';
        searchIndexDetail = `No vector tiles could be read at z${chosenZoom} (${failedReads} errors). Map display uses live archive.`;
      }
    } catch (err) {
      searchIndexStatus = 'failed';
      searchIndexDetail = `Search index rebuild failed: ${err instanceof Error ? err.message : String(err)}`;
      console.warn('[PMTiles Import] Search index rebuild failed:', searchIndexDetail);
    }
  } else if (registered.tileType === 'mvt' && registered.schema === 'protomaps') {
    searchIndexStatus = 'metadata-only';
    searchIndexDetail =
      'Protomaps schema detected: map display is active, but offline pre-index rebuild currently parses OpenMapTiles/OpenFreeMap layers only. Search uses live archive or separate OSM index.';
  } else {
    searchIndexStatus = 'metadata-only';
    searchIndexDetail = `Non-vector archive (${registered.tileType}): active for map display only; no search index built.`;
  }

  if (!persistedInIdb && idbPersistError) {
    searchIndexDetail = `${searchIndexDetail} [Session only — IndexedDB save failed: ${idbPersistError}]`;
  }

  const replacesRegionId = catalogMatch?.id ?? replacedIds[0];

  const record: DownloadedRegionRecord = {
    id,
    name: displayName,
    activeFileName: file.name,
    ...(replacesRegionId ? { replacesRegionId } : {}),
    isActiveSource: true,
    persistedInIdb,
    bbox: registered.bounds,
    center: registered.center,
    version: 'local',
    installedAt,
    sizeBytes: file.size,
    tileCount: addressedTileCount,
    poiCount,
    housenumberCount,
    roadNodeCount,
    roadEdgeCount,
    sha256,
    verified: true,
    sourceType: 'pmtiles-file',
    pmtilesTileType: registered.tileType,
    pmtilesSchema: registered.schema,
    pmtilesZoomRange: [registered.minZoom, registered.maxZoom],
    pmtilesLayers: registered.vectorLayers,
    searchIndexStatus,
    searchIndexDetail,
    searchIndexedZoom,
    searchIndexedTiles,
    extractionMode: 'regional-pmtiles',
    coverageComplete: registered.tileType === 'mvt' && registered.maxZoom >= 14,
  };

  await saveRegionRecord(record);
  console.info('[PMTiles Import] Active archive ready:', {
    id: record.id,
    activeFileName: record.activeFileName,
    sizeBytes: record.sizeBytes,
    sizeFormatted: formatBytes(record.sizeBytes),
    replacesRegionId: record.replacesRegionId,
    replacedOldIds: replacedIds,
    persistedInIdb: record.persistedInIdb,
    searchIndexStatus: record.searchIndexStatus,
    searchIndexedZoom: record.searchIndexedZoom,
    searchIndexedTiles: record.searchIndexedTiles,
    poiCount: record.poiCount,
    housenumberCount: record.housenumberCount,
    roadEdgeCount: record.roadEdgeCount,
    hasHousenumberLayer,
  });
  return record;
}

/**
 * Re-downloads ONLY missing/failed chunks recorded on an installed region
 * without re-downloading all tiles or wiping working data.
 */
export async function repairMissingRegionChunks(
  regionId: string,
  onProgress: (p: RegionProgress) => void
): Promise<DownloadedRegionRecord> {
  const existing = await getRegionRecord(regionId);
  if (!existing) {
    throw new Error('Region not installed.');
  }
  const missingKeys = existing.missingTileKeys ?? [];
  if (missingKeys.length === 0) {
    return existing;
  }

  const prevCtrl = activeControllers.get(regionId);
  if (prevCtrl) prevCtrl.abort('superseded');
  const controller = new AbortController();
  activeControllers.set(regionId, controller);
  const { signal } = controller;

  const isPriorityState = existing.isPriorityState ?? regionId === 'de-nw';
  const regionTier: 'country' | 'state' | 'custom' =
    existing.sourceType === 'custom-area'
      ? 'custom'
      : isPriorityState
        ? 'state'
        : existing.id.endsWith('-full')
          ? 'country'
          : 'state';

  const remainingMissing: string[] = [];
  let recoveredCount = 0;
  let addedBytes = 0;

  try {
    const snapshot = await resolveVectorTileSnapshot(signal);
    const coords = missingKeys
      .map(parseTileKey)
      .filter((c): c is TileCoord => c !== null);

    const concurrency = 6;
    for (let i = 0; i < coords.length; i += concurrency) {
      if (signal.aborted) throw new OsmRequestError('paused', 'paused');
      if (!isBrowserOnline()) {
        throw new OsmRequestError('offline', 'Internet connection lost while repairing missing tiles.');
      }

      const batch = coords.slice(i, i + concurrency);
      await Promise.all(
        batch.map(async (t) => {
          const k = tileKey(t);
          const cached = await getVectorTile(t.z, t.x, t.y);
          if (cached && cached.byteLength > 0) {
            await saveVectorTile(t.z, t.x, t.y, regionId, cached);
            recoveredCount++;
            return;
          }
          const url = snapshot.tileTemplate
            .replace('{z}', String(t.z))
            .replace('{x}', String(t.x))
            .replace('{y}', String(t.y));
          const res = await fetchBinaryAsset(url, signal);
          if (res.data && res.data.byteLength > 0) {
            await saveVectorTile(t.z, t.x, t.y, regionId, res.data);
            addedBytes += res.data.byteLength;
            recoveredCount++;
          } else if (res.status === 404 || res.status === 204) {
            // Legitimately empty tile; clear from missing list
          } else {
            remainingMissing.push(k);
          }
        })
      );

      onProgress({
        regionId,
        status: 'downloading',
        phase: 'tiles',
        progress: Math.round(((i + batch.length) / Math.max(1, coords.length)) * 75),
        downloadedBytes: existing.sizeBytes + addedBytes,
        totalEstimateBytes: existing.sizeBytes + addedBytes,
        tileDone: recoveredCount,
        tileTotal: coords.length,
        isRepair: true,
        activeEndpoint: 'Repairing missing chunks',
      });
    }

    // Rebuild graph, places & signs only if new tiles were recovered
    const allTiles = await getVectorTilesForRegion(regionId);
    allTiles.sort((a, b) => a.z - b.z);
    const plan = planBaseRegionCoverage(
      existing.bbox,
      existing.center,
      [6, 14],
      regionTier,
      isPriorityState
    );
    const builder = new MvtRegionDataBuilder({
      regionId,
      regionName: existing.name,
      bbox: existing.bbox,
      graphZoom: plan.graphZoom,
      regionTier,
      isPriorityState,
    });
    for (const tile of allTiles) {
      if (signal.aborted) throw new OsmRequestError('paused', 'paused');
      builder.ingestTile(tile, tile.bytes);
    }

    const { graph, edgeCount, places, shields } = builder.finalize();
    if (edgeCount > 0 && graph.nodes.length > 0) {
      await saveRoadGraph(graph);
      await savePlacesBatch(regionId, places);
      const graphSigns = extractSpeedSignsFromRoadGraph(graph);
      await saveTrafficSignsForRegion(regionId, [...shields, ...graphSigns]);
    }

    const actualTileCount = await countVectorTilesForRegion(regionId);
    const savedPlaces = await getPlacesForRegion(regionId);
    const savedGraph = await getRoadGraph(regionId);
    const savedEdgeCount = savedGraph
      ? Object.values(savedGraph.adj).reduce((sum, list) => sum + list.length, 0)
      : existing.roadEdgeCount;

    const manifest = JSON.stringify({
      id: regionId,
      version: existing.version,
      tileCount: actualTileCount,
      poiCount: savedPlaces.length,
      roadNodeCount: savedGraph?.nodes.length ?? existing.roadNodeCount,
      roadEdgeCount: savedEdgeCount,
    });
    const sha256 = await computeSha256(manifest);

    const updated: DownloadedRegionRecord = {
      ...existing,
      lastUpdatedAt: Date.now(),
      tileCount: actualTileCount,
      poiCount: savedPlaces.length,
      roadNodeCount: savedGraph?.nodes.length ?? existing.roadNodeCount,
      roadEdgeCount: savedEdgeCount,
      sizeBytes: existing.sizeBytes + addedBytes,
      missingTileCount: remainingMissing.length,
      ...(remainingMissing.length > 0 ? { missingTileKeys: remainingMissing } : { missingTileKeys: undefined }),
      sha256,
      verified: true,
    };

    await saveRegionRecord(updated);
    await verifyRegionIntegrity(regionId);
    activeControllers.delete(regionId);

    onProgress({
      regionId,
      status: 'installed',
      phase: 'idle',
      progress: 100,
      downloadedBytes: updated.sizeBytes,
      totalEstimateBytes: updated.sizeBytes,
      tileDone: actualTileCount,
      tileTotal: actualTileCount + remainingMissing.length,
      missingTileCount: remainingMissing.length,
      isRepair: true,
    });
    return updated;
  } catch (err) {
    activeControllers.delete(regionId);
    onProgress({
      regionId,
      status: signal.aborted ? 'paused' : 'error',
      phase: 'tiles',
      progress: 0,
      downloadedBytes: existing.sizeBytes + addedBytes,
      totalEstimateBytes: existing.sizeBytes,
      tileDone: recoveredCount,
      tileTotal: missingKeys.length,
      isRepair: true,
      error: err instanceof Error ? err.message : 'Repair failed',
    });
    throw err;
  }
}

/**
 * Performs a ZERO-RISK atomic update for an already-installed region.
 *
 * - Downloads new snapshot tiles strictly into `tiles_staging`.
 * - Reuses existing cached tiles when snapshot version is unchanged (incremental!).
 * - Supports Pause/Resume via cursor `update:${regionId}`.
 * - Keeps the LIVE installed map 100% intact & usable offline if paused, offline, or failed.
 * - Verifies SHA-256 + non-empty road graph before atomically swapping into live stores.
 */
export async function updateInstalledRegionAtomically(
  regionId: string,
  updateInfo: RegionUpdateInfo,
  onProgress: (p: RegionProgress) => void
): Promise<DownloadedRegionRecord> {
  const existing = await getRegionRecord(regionId);
  if (!existing) {
    throw new Error('Cannot update a region that is not installed.');
  }

  const cursorKey = `update:${regionId}`;
  const prevCtrl = activeControllers.get(cursorKey);
  if (prevCtrl) prevCtrl.abort('superseded');
  const controller = new AbortController();
  activeControllers.set(cursorKey, controller);
  const { signal } = controller;

  const isPriorityState = existing.isPriorityState ?? regionId === 'de-nw';
  const regionTier: 'country' | 'state' | 'custom' =
    existing.sourceType === 'custom-area'
      ? 'custom'
      : isPriorityState
        ? 'state'
        : existing.id.endsWith('-full')
          ? 'country'
          : 'state';

  const existingCursor = await getDownloadCursor(cursorKey);
  const isSameTargetSnapshot =
    !existingCursor?.targetSnapshotVersion ||
    existingCursor.targetSnapshotVersion === updateInfo.availableVersion;

  if (existingCursor && !isSameTargetSnapshot) {
    await clearStagedRegionUpdate(regionId);
    await clearDownloadCursor(cursorKey);
  }

  const plan = planBaseRegionCoverage(
    existing.bbox,
    existing.center,
    [6, 14],
    regionTier,
    isPriorityState
  );
  const activeCursor = isSameTargetSnapshot ? existingCursor : undefined;
  const completedTiles = new Set<string>(activeCursor?.completedTileKeys ?? []);
  const emptyTiles = new Set<string>();
  const failedTileKeys = new Set<string>(activeCursor?.missingTileKeys ?? []);
  const plannedSet = new Set<string>(plan.allPlannedTiles.map(tileKey));
  const plannedTiles: TileCoord[] = [...plan.allPlannedTiles];

  if (activeCursor?.plannedTileKeys) {
    for (const k of activeCursor.plannedTileKeys) {
      if (!plannedSet.has(k)) {
        const parsed = parseTileKey(k);
        if (parsed) {
          plannedSet.add(k);
          plannedTiles.push(parsed);
        }
      }
    }
  }

  // Verify resumed staged tiles actually exist
  if (activeCursor && completedTiles.size > 0) {
    for (const k of Array.from(completedTiles)) {
      const parsed = parseTileKey(k);
      if (!parsed) {
        completedTiles.delete(k);
        continue;
      }
      const staged = await getStagedVectorTile(regionId, parsed.z, parsed.x, parsed.y);
      if (!staged || staged.byteLength === 0) {
        completedTiles.delete(k);
      }
    }
  }

  const reuseLiveTiles = existing.snapshotVersion === updateInfo.availableVersion;
  let totalBytes = activeCursor?.downloadedBytes ?? 0;
  let lastProgress = activeCursor?.progress ?? 0;
  let lastPhase: RegionProgress['phase'] = activeCursor?.phase ?? 'tiles';
  let totalEstimateBytes = existing.sizeBytes || totalBytes;

  const persistCursor = async (
    status: DownloadCursor['status'],
    phase: RegionProgress['phase'],
    progress: number,
    lastError?: string
  ) => {
    lastProgress = progress;
    lastPhase = phase;
    await saveDownloadCursor({
      regionId: cursorKey,
      meta: {
        name: existing.name,
        bbox: existing.bbox,
        center: existing.center,
        version: updateInfo.availableVersion,
        zoomRange: [6, 14],
        sourceType: existing.sourceType === 'custom-area' ? 'custom-area' : 'osm-bundle',
        regionTier,
        isPriorityState,
        isUpdate: true,
        targetSnapshotVersion: updateInfo.availableVersion,
        targetReleaseDate: updateInfo.availableDate,
        tileTemplate: updateInfo.tileTemplate,
      },
      completedTileKeys: Array.from(completedTiles),
      completedRoadChunkKeys: [],
      completedPoiChunkKeys: [],
      plannedTileKeys: Array.from(plannedSet),
      missingTileKeys: Array.from(failedTileKeys),
      targetSnapshotVersion: updateInfo.availableVersion,
      targetReleaseDate: updateInfo.availableDate,
      tileTemplate: updateInfo.tileTemplate,
      isUpdate: true,
      status,
      phase,
      progress,
      ...(lastError ? { lastError } : {}),
      downloadedBytes: totalBytes,
      updatedAt: Date.now(),
    });
  };

  await persistCursor('downloading', lastPhase, lastProgress);

  const downloadStagedBatch = async (
    queue: TileCoord[],
    progressStart: number,
    progressSpan: number
  ) => {
    const pending = queue.filter((t) => !completedTiles.has(tileKey(t)) && !emptyTiles.has(tileKey(t)));
    const concurrency = 6;
    let consecutiveNetFails = 0;

    for (let i = 0; i < pending.length; i += concurrency) {
      if (signal.aborted) throw new OsmRequestError('paused', 'paused');
      if (!isBrowserOnline()) {
        throw new OsmRequestError('offline', 'Connection lost during update. Your existing map remains ready.');
      }

      const batch = pending.slice(i, i + concurrency);
      let batchNetErrors = 0;
      let batchRateLimitMs = 0;

      await Promise.all(
        batch.map(async (t) => {
          const k = tileKey(t);
          const alreadyStaged = await getStagedVectorTile(regionId, t.z, t.x, t.y);
          if (alreadyStaged && alreadyStaged.byteLength > 0) {
            completedTiles.add(k);
            failedTileKeys.delete(k);
            return;
          }

          // Smart reuse when source snapshot ID matches installed tiles
          if (reuseLiveTiles) {
            const liveTile = await getVectorTile(t.z, t.x, t.y);
            if (liveTile && liveTile.byteLength > 0) {
              await saveStagedVectorTile(regionId, t.z, t.x, t.y, liveTile);
              completedTiles.add(k);
              failedTileKeys.delete(k);
              return;
            }
          }

          const url = updateInfo.tileTemplate
            .replace('{z}', String(t.z))
            .replace('{x}', String(t.x))
            .replace('{y}', String(t.y));

          for (let attempt = 0; attempt < 2; attempt++) {
            if (signal.aborted) throw new OsmRequestError('paused', 'paused');
            const res = await fetchBinaryAsset(url, signal);
            if (res.data && res.data.byteLength > 0) {
              await saveStagedVectorTile(regionId, t.z, t.x, t.y, res.data);
              totalBytes += res.data.byteLength;
              completedTiles.add(k);
              failedTileKeys.delete(k);
              return;
            }
            if (res.status === 404 || res.status === 204) {
              emptyTiles.add(k);
              failedTileKeys.delete(k);
              return;
            }
            if (res.errorKind === 'offline') {
              batchNetErrors++;
              failedTileKeys.add(k);
              return;
            }
            if (res.errorKind === 'rate-limited') {
              batchRateLimitMs = Math.max(batchRateLimitMs, res.retryAfterMs ?? 5000);
              if (attempt === 0 && batchRateLimitMs <= 10_000) {
                await abortableDelay(batchRateLimitMs, signal);
                continue;
              }
              failedTileKeys.add(k);
              return;
            }
            if (attempt === 0) await abortableDelay(450, signal);
            else {
              batchNetErrors++;
              failedTileKeys.add(k);
            }
          }
        })
      );

      if (batchNetErrors === batch.length) {
        consecutiveNetFails++;
        if (!isBrowserOnline() || consecutiveNetFails >= 2) {
          throw new OsmRequestError(
            'offline',
            'Network disconnected during update. Tap Resume when online — your current map is unaffected.'
          );
        }
      } else {
        consecutiveNetFails = 0;
      }

      if (batchRateLimitMs > 10_000) {
        const sec = Math.ceil(batchRateLimitMs / 1000);
        throw new OsmRequestError(
          'rate-limited',
          `Tile server rate-limited (HTTP 429). Retry after ~${sec}s.`,
          { status: 429, retryAfterSec: sec }
        );
      }

      const ratio = completedTiles.size / Math.max(1, plannedTiles.length - emptyTiles.size);
      const pct = Math.min(progressStart + progressSpan, Math.round(progressStart + ratio * progressSpan));
      await persistCursor('downloading', 'tiles', pct);

      onProgress({
        regionId,
        status: 'downloading',
        phase: 'tiles',
        progress: pct,
        downloadedBytes: totalBytes,
        totalEstimateBytes,
        tileDone: completedTiles.size,
        tileTotal: plannedTiles.length - emptyTiles.size,
        missingTileCount: failedTileKeys.size,
        isUpdate: true,
        activeEndpoint: 'Staging update (safe mode)',
      });
    }
  };

  try {
    await downloadStagedBatch(plannedTiles, 0, 52);

    const stagedBase = await getStagedVectorTilesForRegion(regionId);
    if (stagedBase.length === 0) {
      throw new OsmRequestError(
        'network',
        'No updated map tiles downloaded. Existing installed map kept intact.'
      );
    }

    onProgress({
      regionId,
      status: 'downloading',
      phase: 'roads',
      progress: 56,
      downloadedBytes: totalBytes,
      totalEstimateBytes,
      tileDone: completedTiles.size,
      tileTotal: plannedTiles.length - emptyTiles.size,
      isUpdate: true,
      activeEndpoint: 'Building updated road graph',
    });

    const builder = new MvtRegionDataBuilder({
      regionId,
      regionName: existing.name,
      bbox: existing.bbox,
      graphZoom: plan.graphZoom,
      regionTier,
      isPriorityState,
    });
    stagedBase.sort((a, b) => a.z - b.z);
    for (const tile of stagedBase) {
      if (signal.aborted) throw new OsmRequestError('paused', 'paused');
      builder.ingestTile(tile, tile.bytes);
    }

    const hubTiles = selectUrbanHubTilesFromPlaces(
      builder.getPlacesSnapshot(),
      existing.bbox,
      regionTier,
      plannedSet,
      isPriorityState
    );
    if (hubTiles.length > 0) {
      plannedTiles.push(...hubTiles);
      totalEstimateBytes = Math.max(totalEstimateBytes, totalBytes);
      await downloadStagedBatch(hubTiles, 58, 22);
      for (const coord of hubTiles) {
        if (signal.aborted) throw new OsmRequestError('paused', 'paused');
        const bytes = await getStagedVectorTile(regionId, coord.z, coord.x, coord.y);
        if (bytes && bytes.byteLength > 0) {
          builder.ingestTile(coord, bytes);
        }
      }
    }

    const { graph, edgeCount, places, shields } = builder.finalize();
    if (edgeCount === 0 || graph.nodes.length === 0) {
      throw new OsmRequestError(
        'network',
        'Updated road graph was empty. Live map was NOT replaced.'
      );
    }

    const graphSigns = extractSpeedSignsFromRoadGraph(graph);
    await saveStagedGraph(graph);
    await saveStagedPlaces(regionId, places);
    await saveStagedTrafficSigns(regionId, [...shields, ...graphSigns]);
    await persistCursor('downloading', 'verify', 88);

    // Verify staged dataset strictly before atomic swap
    onProgress({
      regionId,
      status: 'verifying',
      phase: 'verify',
      progress: 92,
      downloadedBytes: totalBytes,
      totalEstimateBytes: totalBytes,
      tileDone: completedTiles.size,
      tileTotal: plannedTiles.length - emptyTiles.size,
      isUpdate: true,
    });

    const stagedAll = await getStagedVectorTilesForRegion(regionId);
    const expectedNonEmpty = Math.max(1, plannedTiles.length - emptyTiles.size);
    const minAcceptable = expectedNonEmpty > 10 ? Math.floor(expectedNonEmpty * 0.9) : expectedNonEmpty;
    if (stagedAll.length < minAcceptable) {
      throw new OsmRequestError(
        'network',
        `Update incomplete (${stagedAll.length}/${expectedNonEmpty} tiles). Live map kept untouched — tap Resume to finish.`
      );
    }

    const manifest = JSON.stringify({
      id: regionId,
      version: updateInfo.availableVersion,
      tileCount: stagedAll.length,
      poiCount: places.length,
      roadNodeCount: graph.nodes.length,
      roadEdgeCount: edgeCount,
    });
    const sha256 = await computeSha256(manifest);
    const missingList = Array.from(failedTileKeys);
    const nowTs = Date.now();

    const nextRecord: DownloadedRegionRecord = {
      ...existing,
      version: updateInfo.availableVersion,
      snapshotVersion: updateInfo.availableVersion,
      installedDataDate: updateInfo.availableDate,
      lastUpdatedAt: nowTs,
      sizeBytes: Math.max(totalBytes, stagedAll.reduce((s, t) => s + t.bytes.byteLength, 0)),
      tileCount: stagedAll.length,
      poiCount: places.length,
      roadNodeCount: graph.nodes.length,
      roadEdgeCount: edgeCount,
      missingTileCount: missingList.length,
      ...(missingList.length > 0 ? { missingTileKeys: missingList } : { missingTileKeys: undefined }),
      isPriorityState,
      sha256,
      verified: true,
    };

    // ATOMIC SWAP: promotes staged tiles, graph, places, signs, and metadata in ONE transaction
    await commitStagedRegionUpdate(regionId, nextRecord);
    await clearDownloadCursor(cursorKey);
    activeControllers.delete(cursorKey);

    onProgress({
      regionId,
      status: 'installed',
      phase: 'idle',
      progress: 100,
      downloadedBytes: nextRecord.sizeBytes,
      totalEstimateBytes: nextRecord.sizeBytes,
      tileDone: stagedAll.length,
      tileTotal: expectedNonEmpty,
      missingTileCount: missingList.length,
      isUpdate: true,
    });

    return nextRecord;
  } catch (err) {
    activeControllers.delete(cursorKey);
    const isPaused =
      signal.aborted ||
      (err instanceof OsmRequestError && err.kind === 'paused') ||
      (err instanceof Error && (err.message === 'paused' || err.message === 'cancelled'));

    if (isPaused) {
      const pausePct = Math.max(
        lastProgress,
        Math.min(90, Math.round((completedTiles.size / Math.max(1, plannedTiles.length)) * 84))
      );
      await persistCursor('paused', lastPhase, pausePct).catch(() => {});
      onProgress({
        regionId,
        status: 'paused',
        phase: lastPhase,
        progress: pausePct,
        downloadedBytes: totalBytes,
        totalEstimateBytes,
        tileDone: completedTiles.size,
        tileTotal: plannedTiles.length - emptyTiles.size,
        isUpdate: true,
      });
      throw new Error('paused');
    }

    const msg = err instanceof Error ? err.message : 'Update failed. Your existing map remains ready.';
    const errPct = Math.max(
      lastProgress,
      Math.round((completedTiles.size / Math.max(1, plannedTiles.length)) * 84)
    );
    await persistCursor('error', lastPhase, errPct, msg).catch(() => {});

    onProgress({
      regionId,
      status: 'error',
      phase: lastPhase,
      progress: errPct,
      downloadedBytes: totalBytes,
      totalEstimateBytes,
      tileDone: completedTiles.size,
      tileTotal: plannedTiles.length - emptyTiles.size,
      isUpdate: true,
      error: msg,
    });
    throw err;
  }
}
