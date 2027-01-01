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

export const ALLOWED_OFFLINE_REGIONS: Record<string, AllowedOfflineRegion> = {
  'de-hb': {
    id: 'de-hb',
    name: 'Bremen',
    countryCode: 'DE',
    bbox: [8.481, 53.011, 8.99, 53.61],
    center: [8.801, 53.079],
    zoomRange: [0, 14],
    geofabrikPbfUrl: 'https://download.geofabrik.de/europe/germany/bremen-latest.osm.pbf',
    geofabrikPolyUrl: 'https://download.geofabrik.de/europe/germany/bremen.poly',
    areaKm2: 419,
  },
  'de-nw': {
    id: 'de-nw',
    name: 'North Rhine-Westphalia (Nordrhein-Westfalen)',
    countryCode: 'DE',
    bbox: [5.866, 50.323, 9.461, 52.531],
    center: [7.66, 51.43],
    zoomRange: [0, 14],
    geofabrikPbfUrl: 'https://download.geofabrik.de/europe/germany/nordrhein-westfalen-latest.osm.pbf',
    geofabrikPolyUrl: 'https://download.geofabrik.de/europe/germany/nordrhein-westfalen.poly',
    areaKm2: 34112,
  },
  'de-by': {
    id: 'de-by',
    name: 'Bavaria (Bayern)',
    countryCode: 'DE',
    bbox: [8.976, 47.27, 13.84, 50.564],
    center: [11.497, 48.79],
    zoomRange: [0, 14],
    geofabrikPbfUrl: 'https://download.geofabrik.de/europe/germany/bayern-latest.osm.pbf',
    geofabrikPolyUrl: 'https://download.geofabrik.de/europe/germany/bayern.poly',
    areaKm2: 70542,
  },
  'de-bw': {
    id: 'de-bw',
    name: 'Baden-Württemberg',
    countryCode: 'DE',
    bbox: [7.511, 47.532, 10.495, 49.791],
    center: [9.05, 48.66],
    zoomRange: [0, 14],
    geofabrikPbfUrl: 'https://download.geofabrik.de/europe/germany/baden-wuerttemberg-latest.osm.pbf',
    geofabrikPolyUrl: 'https://download.geofabrik.de/europe/germany/baden-wuerttemberg.poly',
    areaKm2: 35748,
  },
  'de-ni': {
    id: 'de-ni',
    name: 'Lower Saxony (Niedersachsen)',
    countryCode: 'DE',
    bbox: [6.654, 51.295, 11.598, 53.894],
    center: [9.84, 52.63],
    zoomRange: [0, 14],
    geofabrikPbfUrl: 'https://download.geofabrik.de/europe/germany/niedersachsen-latest.osm.pbf',
    geofabrikPolyUrl: 'https://download.geofabrik.de/europe/germany/niedersachsen.poly',
    areaKm2: 47710,
  },
  'de-full': {
    id: 'de-full',
    name: 'Germany (Full)',
    countryCode: 'DE',
    bbox: [5.866, 47.27, 15.042, 55.058],
    center: [10.451, 51.165],
    zoomRange: [5, 14],
    geofabrikPbfUrl: 'https://download.geofabrik.de/europe/germany-latest.osm.pbf',
    geofabrikPolyUrl: 'https://download.geofabrik.de/europe/germany.poly',
    areaKm2: 357592,
  },
};

export function resolveSafeRegionDir(regionId: string): string {
  const region = ALLOWED_OFFLINE_REGIONS[regionId];
  if (!region) {
    throw new Error(`Unsupported regionId: ${regionId}`);
  }
  fs.mkdirSync(OFFLINE_DATA_ROOT, { recursive: true });
  const target = path.resolve(OFFLINE_DATA_ROOT, region.id);
  if (!target.startsWith(OFFLINE_DATA_ROOT + path.sep)) {
    throw new Error('Resolved path escapes offline data directory');
  }
  fs.mkdirSync(target, { recursive: true });
  return target;
}

export function resolveSafePackageFile(regionId: string, kind: 'pmtiles' | 'sqlite' | 'manifest' | 'poly'): string | null {
  const dir = resolveSafeRegionDir(regionId);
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
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as VerifiedRegionalManifest;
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
      job.message = `Downloading real administrative .poly boundary for ${region.name}...`;
      const regionDir = resolveSafeRegionDir(region.id);
      const polygon = await loadOrDownloadRegionPolygon(region.id, region.geofabrikPolyUrl, regionDir);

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
          osmDatabase = await extractRegionalOsmPbfToSqlite({
            regionId: region.id,
            pbfUrl: region.geofabrikPbfUrl,
            outputDir: regionDir,
            polygon,
            forceDownload: params.forceDownload,
            onProgress: (stage, pct, message) => {
              job.stage = stage;
              job.progress = layers.has('visual') ? 48 + Math.round((pct / 100) * 50) : pct;
              job.message = message;
            },
          });
        }
      }

      const packageClass: PackageClass =
        visualMap?.packageClass === 'full-regional-package' &&
        osmDatabase?.packageClass === 'full-regional-package'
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
  const regionDir = resolveSafeRegionDir(regionId);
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
        const poly = await loadOrDownloadRegionPolygon(regionId, region.geofabrikPolyUrl, regionDir);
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
    loadOrDownloadRegionPolygon(region.id, region.geofabrikPolyUrl, regionDir),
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
