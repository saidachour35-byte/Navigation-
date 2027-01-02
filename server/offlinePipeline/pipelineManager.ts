import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PMTiles, RangeResponse, Source } from 'pmtiles';
import {
  AllowedOfflineRegion,
  ExtractionJobStatus,
  PackageClass,
  VerifiedRegionalManifest,
} from './types';
import { discoverLatestOpenFreeMapPlanetPmtiles } from './openFreeMapDiscovery';
import {
  buildBboxPolygonBoundary,
  computePolygonCoverageReport,
  isPointInRegionPolygon,
  loadOrDownloadRegionPolygon,
} from './polyBoundary';
import { extractRegionalPmtilesFromPlanet } from './pmtilesRegionalExtractor';
import { extractRegionalOsmPbfToSqlite, searchExtractedOsmSqlite } from './osmRegionalExtractor';
import {
  extractRegionIncrementallyToSingleSqlite,
  NRW_GEOFABRIK_SUBREGIONS,
} from './incrementalSqliteExtractor';
import { computeFileSha256 } from './osmPbfParser';

export const OFFLINE_DATA_ROOT = path.resolve(process.cwd(), 'data', 'offline');

import { REGIONS_CATALOG } from '../../src/engines/storage/regionsCatalog';

const catalogById = new Map(REGIONS_CATALOG.map((reg) => [reg.id, reg]));

function buildAllowedOfflineRegions(): Record<string, AllowedOfflineRegion> {
  const entries: Array<[string, AllowedOfflineRegion]> = [];
  for (const reg of REGIONS_CATALOG) {
    let pbfUrl: string | undefined = reg.geofabrikPbfUrl;
    let sourceScope: 'standalone' | 'parent-country' = 'standalone';
    let parentRegionId: string | undefined;
    let boundarySource: 'geofabrik-poly' | 'region-bbox' = 'geofabrik-poly';

    if (!pbfUrl) {
      const parent = reg.parentId ? catalogById.get(reg.parentId) : undefined;
      if (!parent || !parent.geofabrikPbfUrl) {
        throw new Error(
          `Catalog region "${reg.id}" has neither a standalone geofabrikPbfUrl nor a valid parent country PBF URL.`
        );
      }
      pbfUrl = parent.geofabrikPbfUrl;
      sourceScope = 'parent-country';
      parentRegionId = parent.id;
      boundarySource = 'region-bbox';
    }

    const polyUrl =
      sourceScope === 'standalone'
        ? pbfUrl.replace('-latest.osm.pbf', '.poly')
        : `local-bbox://${reg.id}`;

    entries.push([
      reg.id,
      {
        id: reg.id,
        name: reg.name.en || reg.id,
        countryCode: reg.countryCode,
        bbox: reg.bbox,
        center: reg.center,
        zoomRange: reg.pmtilesTileZoomRange || [0, 14],
        geofabrikPbfUrl: pbfUrl,
        geofabrikPolyUrl: polyUrl,
        sourceScope,
        ...(parentRegionId ? { parentRegionId } : {}),
        boundarySource,
        areaKm2: reg.areaKm2,
      },
    ]);
  }
  return Object.fromEntries(entries);
}

export const ALLOWED_OFFLINE_REGIONS: Record<string, AllowedOfflineRegion> = buildAllowedOfflineRegions();

async function resolveRegionPolygon(region: AllowedOfflineRegion, regionDir: string) {
  if (region.boundarySource === 'region-bbox') {
    return buildBboxPolygonBoundary(region.id, region.name, region.bbox, regionDir);
  }
  return loadOrDownloadRegionPolygon(region.id, region.geofabrikPolyUrl, regionDir);
}

export function resolveSafeRegionDir(regionId: string, createIfMissing = true): string {
  const region = ALLOWED_OFFLINE_REGIONS[regionId];
  if (!region) {
    throw new Error(`Unsupported regionId: ${regionId}`);
  }
  if (createIfMissing) {
    fs.mkdirSync(OFFLINE_DATA_ROOT, { recursive: true });
  }
  const target = path.resolve(OFFLINE_DATA_ROOT, region.id);
  if (!target.startsWith(OFFLINE_DATA_ROOT + path.sep)) {
    throw new Error('Resolved path escapes offline data directory');
  }
  if (createIfMissing) {
    fs.mkdirSync(target, { recursive: true });
  }
  return target;
}

export function resolveSafePackageFile(regionId: string, kind: 'pmtiles' | 'sqlite' | 'manifest' | 'poly'): string | null {
  const dir = resolveSafeRegionDir(regionId, false);
  const fileName =
    kind === 'pmtiles'
      ? `${regionId}.pmtiles`
      : kind === 'sqlite'
        ? `${regionId}.sqlite`
        : kind === 'poly'
          ? `${regionId}.poly`
          : 'manifest.json';
  const target = path.resolve(dir, fileName);
  if (!target.startsWith(dir + path.sep)) {
    throw new Error('Resolved file path escapes region directory');
  }
  return fs.existsSync(target) ? target : null;
}

const jobs = new Map<string, ExtractionJobStatus>();

export function getExtractionJob(jobId: string): ExtractionJobStatus | undefined {
  return jobs.get(jobId);
}

export function getRegionManifest(regionId: string): VerifiedRegionalManifest | null {
  const manifestPath = resolveSafePackageFile(regionId, 'manifest');
  if (!manifestPath) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as VerifiedRegionalManifest;
    const pmPath = resolveSafePackageFile(regionId, 'pmtiles');
    const sqPath = resolveSafePackageFile(regionId, 'sqlite');
    const pmExists = Boolean(pmPath && fs.statSync(pmPath).size > 0);
    const sqExists = Boolean(sqPath && fs.statSync(sqPath).size > 0);
    if (!pmExists || !sqExists) {
      return {
        ...manifest,
        packageClass: 'partial-preview',
        visualMap: pmExists ? manifest.visualMap : null,
        osmDatabase: sqExists ? manifest.osmDatabase : null,
      };
    }
    return manifest;
  } catch {
    return null;
  }
}

export function listExtractedPackages(): VerifiedRegionalManifest[] {
  if (!fs.existsSync(OFFLINE_DATA_ROOT)) return [];
  const out: VerifiedRegionalManifest[] = [];
  for (const id of Object.keys(ALLOWED_OFFLINE_REGIONS)) {
    const manifest = getRegionManifest(id);
    if (manifest) out.push(manifest);
  }
  return out;
}

/**
 * Starts a REAL background extraction job that downloads/reads:
 * 1. Real Geofabrik `.poly` administrative border
 * 2. Real OpenFreeMap Planet PMTiles via HTTP Byte-Range Requests -> writes standalone `.pmtiles` v3 archive
 * 3. Real Geofabrik `.osm.pbf` -> parses in pure TS -> writes standalone FTS5 SQLite DB (`addresses`, `pois`, `road_ways`, `road_segments`, `turn_restrictions`, `route_relations`)
 */
export function startExtractionJob(params: {
  regionId: string;
  layers?: Array<'visual' | 'osm'>;
  visualMinZoom?: number;
  visualMaxZoom?: number;
  maxVisualTilesCap?: number;
  forceDownload?: boolean;
}): ExtractionJobStatus {
  const region = ALLOWED_OFFLINE_REGIONS[params.regionId];
  if (!region) {
    throw new Error(`Unsupported regionId. Allowed: ${Object.keys(ALLOWED_OFFLINE_REGIONS).join(', ')}`);
  }

  const jobId = `job-${region.id}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const job: ExtractionJobStatus = {
    jobId,
    regionId: region.id,
    status: 'queued',
    stage: 'queued',
    progress: 0,
    message: 'Job queued',
    startedAt: new Date().toISOString(),
  };
  jobs.set(jobId, job);

  const layers = params.layers && params.layers.length > 0 ? new Set(params.layers) : new Set<'visual' | 'osm'>(['visual', 'osm']);

  void (async () => {
    try {
      job.status = 'running';
      job.stage = 'polygon';
      job.progress = 3;
      job.message =
        region.boundarySource === 'region-bbox'
          ? `Preparing local clipping boundary for ${region.name} (parent: ${region.parentRegionId})...`
          : `Downloading real administrative .poly boundary for ${region.name}...`;
      const regionDir = resolveSafeRegionDir(region.id);
      const polygon = await resolveRegionPolygon(region, regionDir);

      const existing = getRegionManifest(region.id);
      let visualMap = existing?.visualMap ?? null;
      let osmDatabase = existing?.osmDatabase ?? null;

      if (layers.has('visual')) {
        job.stage = 'discover-planet';
        job.progress = 8;
        job.message = 'Discovering latest OpenFreeMap Planet PMTiles from btrfs.openfreemap.com/files.txt...';
        const release = await discoverLatestOpenFreeMapPlanetPmtiles();

        const zMin = Math.max(region.zoomRange[0], params.visualMinZoom ?? region.zoomRange[0]);
        const zMax = Math.min(region.zoomRange[1], params.visualMaxZoom ?? region.zoomRange[1]);

        visualMap = await extractRegionalPmtilesFromPlanet({
          release,
          polygon,
          outputDir: regionDir,
          minZoom: zMin,
          maxZoom: zMax,
          maxTilesCap: params.maxVisualTilesCap,
          onProgress: (info) => {
            job.stage = 'extract-pmtiles';
            job.progress = 10 + Math.round((info.done / Math.max(1, info.total)) * 38);
            job.message = info.message;
          },
        });
      }

      if (layers.has('osm')) {
        if (region.id === 'de-nw') {
          osmDatabase = await extractRegionIncrementallyToSingleSqlite({
            regionId: region.id,
            subregions: NRW_GEOFABRIK_SUBREGIONS,
            outputDir: regionDir,
            polygon,
            onProgress: (stage, pct, message) => {
              job.stage = stage;
              job.progress = layers.has('visual') ? 48 + Math.round((pct / 100) * 50) : pct;
              job.message = message;
            },
          });
        } else {
          const useParentClip = region.sourceScope === 'parent-country' && Boolean(region.parentRegionId);
          const pbfCacheDir = useParentClip
            ? resolveSafeRegionDir(region.parentRegionId!, true)
            : regionDir;
          osmDatabase = await extractRegionalOsmPbfToSqlite({
            regionId: region.id,
            pbfUrl: region.geofabrikPbfUrl,
            outputDir: regionDir,
            polygon,
            ...(useParentClip
              ? {
                  pbfCacheRegionId: region.parentRegionId,
                  pbfCacheDir,
                  clipToPolygon: true,
                }
              : {}),
            forceDownload: params.forceDownload,
            onProgress: (stage, pct, message) => {
              job.stage = stage;
              job.progress = layers.has('visual') ? 48 + Math.round((pct / 100) * 50) : pct;
              job.message = message;
            },
          });
        }
      }

      const boundaryAligned =
        !osmDatabase ||
        osmDatabase.boundaryPointsChecked === 0 ||
        osmDatabase.boundaryPointsInside / osmDatabase.boundaryPointsChecked >= 0.9;

      const packageClass: PackageClass =
        visualMap?.packageClass === 'full-regional-package' &&
        visualMap.coveragePercent >= 99 &&
        osmDatabase?.packageClass === 'full-regional-package' &&
        boundaryAligned
          ? 'full-regional-package'
          : 'partial-preview';

      const manifest: VerifiedRegionalManifest = {
        regionId: region.id,
        regionName: region.name,
        countryCode: region.countryCode,
        bbox: polygon.bbox,
        polygonBoundary: {
          sourceUrl: polygon.sourceUrl,
          outerRings: polygon.rings.filter((r) => !r.exclude).length,
          holes: polygon.rings.filter((r) => r.exclude).length,
          vertices: polygon.outerVertexCount,
        },
        packageClass,
        visualMap,
        osmDatabase,
        updatedAt: new Date().toISOString(),
      };

      const manifestPath = path.join(regionDir, 'manifest.json');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

      job.status = 'completed';
      job.stage = 'done';
      job.progress = 100;
      job.finishedAt = new Date().toISOString();
      job.message = `Extraction completed (${packageClass})`;
      job.manifest = manifest;
    } catch (err) {
      job.status = 'failed';
      job.stage = 'error';
      job.finishedAt = new Date().toISOString();
      job.error = err instanceof Error ? err.message : String(err);
      job.message = `Extraction failed: ${job.error}`;
    }
  })();

  return job;
}

class LocalVerifyFsSource implements Source {
  private readonly fd: number;
  constructor(private readonly filePath: string) {
    this.fd = fs.openSync(filePath, 'r');
  }
  getKey(): string {
    return this.filePath;
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(this.fd, buf, 0, length, offset);
    const slice = buf.subarray(0, n);
    return { data: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) };
  }
  close(): void {
    try {
      fs.closeSync(this.fd);
    } catch {
      // ignore
    }
  }
}

/**
 * Performs real on-disk verification of an extracted regional package (PMTiles header + SQLite tables + SHA-256 + polygon border check).
 */
export async function verifyExtractedPackageOnDisk(regionId: string): Promise<{
  ok: boolean;
  regionId: string;
  packageClass: PackageClass;
  pmtilesCheck: Record<string, unknown> | null;
  sqliteCheck: Record<string, unknown> | null;
  boundaryCheck: Record<string, unknown> | null;
  warnings: string[];
}> {
  const region = ALLOWED_OFFLINE_REGIONS[regionId];
  if (!region) {
    throw new Error(`Unsupported regionId: ${regionId}`);
  }
  const regionDir = resolveSafeRegionDir(regionId, false);
  const manifest = getRegionManifest(regionId);
  const warnings: string[] = [];

  const pmtilesPath = resolveSafePackageFile(regionId, 'pmtiles');
  let pmtilesCheck: Record<string, unknown> | null = null;
  if (pmtilesPath) {
    const stat = fs.statSync(pmtilesPath);
    const sha256 = await computeFileSha256(pmtilesPath);
    const src = new LocalVerifyFsSource(pmtilesPath);
    const pm = new PMTiles(src);
    try {
      const h = await pm.getHeader();
      const shaMatches = manifest?.visualMap ? manifest.visualMap.sha256 === sha256 : null;
      if (shaMatches === false) warnings.push('PMTiles SHA-256 mismatch vs manifest.');
      pmtilesCheck = {
        exists: true,
        fileSizeBytes: stat.size,
        sha256,
        shaMatchesManifest: shaMatches,
        specVersion: h.specVersion,
        minZoom: h.minZoom,
        maxZoom: h.maxZoom,
        numAddressedTiles: h.numAddressedTiles,
        numTileEntries: h.numTileEntries,
        bounds: [h.minLon, h.minLat, h.maxLon, h.maxLat],
        coveragePercent: manifest?.visualMap?.coveragePercent ?? null,
        packageClass: manifest?.visualMap?.packageClass ?? 'partial-preview',
      };
    } finally {
      src.close();
    }
  } else {
    warnings.push('No extracted .pmtiles archive found on disk.');
  }

  const sqlitePath = resolveSafePackageFile(regionId, 'sqlite');
  let sqliteCheck: Record<string, unknown> | null = null;
  let boundaryCheck: Record<string, unknown> | null = null;
  if (sqlitePath) {
    const stat = fs.statSync(sqlitePath);
    const sha256 = await computeFileSha256(sqlitePath);
    const shaMatches = manifest?.osmDatabase ? manifest.osmDatabase.sqliteSha256 === sha256 : null;
    if (shaMatches === false) warnings.push('SQLite SHA-256 mismatch vs manifest.');

    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const count = (tbl: string) =>
        Number((db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get() as { c: number }).c || 0);
      const addrByKind = db
        .prepare('SELECT source_kind AS kind, COUNT(*) AS c FROM addresses GROUP BY source_kind')
        .all() as Array<{ kind: string; c: number }>;
      const poiByCat = db
        .prepare('SELECT category, COUNT(*) AS c FROM pois GROUP BY category ORDER BY c DESC LIMIT 12')
        .all() as Array<{ category: string; c: number }>;
      const restrictionsByType = db
        .prepare('SELECT restriction_type AS type, COUNT(*) AS c FROM turn_restrictions GROUP BY restriction_type ORDER BY c DESC LIMIT 8')
        .all() as Array<{ type: string; c: number }>;
      const sampleSearch = searchExtractedOsmSqlite({
        sqliteDbPath: sqlitePath,
        query: region.name.split(' ')[0],
        limit: 3,
      });

      sqliteCheck = {
        exists: true,
        fileSizeBytes: stat.size,
        sha256,
        shaMatchesManifest: shaMatches,
        placesCount: count('places'),
        addressesCount: count('addresses'),
        addressesByKind: addrByKind,
        poisCount: count('pois'),
        topPoiCategories: poiByCat,
        roadWaysCount: count('road_ways'),
        roadSegmentsCount: count('road_segments'),
        turnRestrictionsCount: count('turn_restrictions'),
        turnRestrictionsByType: restrictionsByType,
        routeRelationsCount: count('route_relations'),
        sampleSearchCount: sampleSearch.length,
        sampleSearchTop: sampleSearch[0]?.display ?? null,
      };

      const polyPath = resolveSafePackageFile(regionId, 'poly');
      if (polyPath) {
        const poly = await resolveRegionPolygon(region, regionDir);
        const rows = db.prepare('SELECT lat, lon FROM addresses LIMIT 500').all() as Array<{ lat: number; lon: number }>;
        let inside = 0;
        for (const r of rows) {
          if (isPointInRegionPolygon(r.lon, r.lat, poly)) inside++;
        }
        boundaryCheck = {
          polyVertices: poly.outerVertexCount,
          holes: poly.holeCount,
          sampledAddresses: rows.length,
          insidePolygon: inside,
          insidePercent: rows.length > 0 ? Number(((inside / rows.length) * 100).toFixed(1)) : 0,
        };
      }
    } finally {
      db.close();
    }
  } else {
    warnings.push('No extracted .sqlite OSM database found on disk.');
  }

  const packageClass: PackageClass =
    manifest?.packageClass === 'full-regional-package' && pmtilesCheck && sqliteCheck
      ? 'full-regional-package'
      : 'partial-preview';

  return {
    ok: Boolean(pmtilesCheck || sqliteCheck) && warnings.filter((w) => w.includes('mismatch')).length === 0,
    regionId,
    packageClass,
    pmtilesCheck,
    sqliteCheck,
    boundaryCheck,
    warnings,
  };
}

export async function buildLivePolygonRegionPlan(regionId: string) {
  const region = ALLOWED_OFFLINE_REGIONS[regionId];
  if (!region) {
    throw new Error(`Unsupported regionId. Allowed: ${Object.keys(ALLOWED_OFFLINE_REGIONS).join(', ')}`);
  }
  const regionDir = resolveSafeRegionDir(regionId);
  const [release, polygon] = await Promise.all([
    discoverLatestOpenFreeMapPlanetPmtiles(),
    resolveRegionPolygon(region, regionDir),
  ]);
  const coverage = computePolygonCoverageReport(polygon, region.zoomRange);
  return {
    region,
    openFreeMapRelease: release,
    polygonBoundary: {
      sourceUrl: polygon.sourceUrl,
      outerRings: polygon.rings.filter((r) => !r.exclude).length,
      holes: polygon.rings.filter((r) => r.exclude).length,
      outerVertexCount: polygon.outerVertexCount,
      bbox: polygon.bbox,
      rawBytes: polygon.rawBytes,
    },
    coverage,
    existingManifest: getRegionManifest(regionId),
  };
}
