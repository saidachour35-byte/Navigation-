import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Compression, FetchSource, PMTiles, RangeResponse, Source, zxyToTileId } from 'pmtiles';
import { OpenFreeMapPlanetRelease, PmtilesExtractionReport, RegionPolygonBoundary } from './types';
import { enumeratePolygonTilesAtZoom } from './polyBoundary';

interface TileEntryRecord {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

function writeVarint(value: number, out: number[]): void {
  let v = value;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    // Use division instead of >>> 7 so >32-bit Hilbert tileIds stay exact
    v = Math.floor(v / 128);
  }
  out.push(v);
}

function serializeDirectory(entries: TileEntryRecord[]): Buffer {
  const bytes: number[] = [];
  writeVarint(entries.length, bytes);

  let lastId = 0;
  for (const e of entries) {
    const delta = e.tileId - lastId;
    writeVarint(delta, bytes);
    lastId = e.tileId;
  }
  for (const e of entries) {
    writeVarint(e.runLength, bytes);
  }
  for (const e of entries) {
    writeVarint(e.length, bytes);
  }
  for (let i = 0; i < entries.length; i++) {
    if (i > 0 && entries[i].offset === entries[i - 1].offset + entries[i - 1].length) {
      writeVarint(0, bytes);
    } else {
      writeVarint(entries[i].offset + 1, bytes);
    }
  }
  return Buffer.from(bytes);
}

function buildPmtilesHeaderBuffer(params: {
  rootDirOffset: number;
  rootDirLength: number;
  metadataOffset: number;
  metadataLength: number;
  leafDirsOffset: number;
  leafDirsLength: number;
  tileDataOffset: number;
  tileDataLength: number;
  numAddressedTiles: number;
  numTileEntries: number;
  numTileContents: number;
  minZoom: number;
  maxZoom: number;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  centerZoom: number;
  centerLon: number;
  centerLat: number;
  tileType: number;
}): Buffer {
  const buf = Buffer.alloc(127);
  buf.write('PMTiles', 0, 'ascii');
  buf.writeUInt8(3, 7);
  buf.writeBigUInt64LE(BigInt(params.rootDirOffset), 8);
  buf.writeBigUInt64LE(BigInt(params.rootDirLength), 16);
  buf.writeBigUInt64LE(BigInt(params.metadataOffset), 24);
  buf.writeBigUInt64LE(BigInt(params.metadataLength), 32);
  buf.writeBigUInt64LE(BigInt(params.leafDirsOffset), 40);
  buf.writeBigUInt64LE(BigInt(params.leafDirsLength), 48);
  buf.writeBigUInt64LE(BigInt(params.tileDataOffset), 56);
  buf.writeBigUInt64LE(BigInt(params.tileDataLength), 64);
  buf.writeBigUInt64LE(BigInt(params.numAddressedTiles), 72);
  buf.writeBigUInt64LE(BigInt(params.numTileEntries), 80);
  buf.writeBigUInt64LE(BigInt(params.numTileContents), 88);
  buf.writeUInt8(1, 96); // clustered
  buf.writeUInt8(Compression.Gzip, 97); // internalCompression
  buf.writeUInt8(Compression.Gzip, 98); // tileCompression
  buf.writeUInt8(params.tileType, 99);
  buf.writeUInt8(params.minZoom, 100);
  buf.writeUInt8(params.maxZoom, 101);
  buf.writeInt32LE(Math.round(params.minLon * 1e7), 102);
  buf.writeInt32LE(Math.round(params.minLat * 1e7), 106);
  buf.writeInt32LE(Math.round(params.maxLon * 1e7), 110);
  buf.writeInt32LE(Math.round(params.maxLat * 1e7), 114);
  buf.writeUInt8(params.centerZoom, 118);
  buf.writeInt32LE(Math.round(params.centerLon * 1e7), 119);
  buf.writeInt32LE(Math.round(params.centerLat * 1e7), 123);
  return buf;
}

/**
 * Node filesystem-backed PMTiles `Source` for reading back & verifying extracted `.pmtiles` files.
 */
class NodeFsSource implements Source {
  private readonly fd: number;
  private readonly key: string;
  constructor(filePath: string) {
    this.key = filePath;
    this.fd = fs.openSync(filePath, 'r');
  }
  getKey(): string {
    return this.key;
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(this.fd, buf, 0, length, offset);
    const slice = buf.subarray(0, bytesRead);
    return {
      data: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength),
    };
  }
  close(): void {
    try {
      fs.closeSync(this.fd);
    } catch {
      // ignore
    }
  }
}

function isGzipBuffer(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/**
 * Extracts a REAL standalone regional PMTiles v3 archive from the official OpenFreeMap Planet
 * PMTiles using HTTP Byte-Range Requests ONLY (never downloads the full ~88 GB planet file).
 *
 * Uses the region's real Geofabrik `.poly` administrative boundary to enumerate required tiles,
 * deduplicates identical payloads by SHA-256, writes a spec-compliant PMTiles v3 archive, and
 * immediately verifies it by reading back header, metadata, and sampled tiles with `pmtiles`.
 */
export async function extractRegionalPmtilesFromPlanet(params: {
  release: OpenFreeMapPlanetRelease;
  polygon: RegionPolygonBoundary;
  outputDir: string;
  minZoom: number;
  maxZoom: number;
  /** Optional safety cap on number of tiles to fetch (forces `partial-preview` if hit) */
  maxTilesCap?: number;
  concurrency?: number;
  onProgress?: (info: { done: number; total: number; zoom: number; message: string }) => void;
}): Promise<PmtilesExtractionReport> {
  const { release, polygon, outputDir } = params;
  if (!release.acceptsRanges || !release.pmtilesHeader) {
    throw new Error('OpenFreeMap Planet PMTiles does not expose HTTP Range Requests / valid header');
  }

  const zMin = Math.max(release.pmtilesHeader.minZoom, params.minZoom);
  const zMax = Math.min(release.pmtilesHeader.maxZoom, params.maxZoom);
  const maxTilesCap = params.maxTilesCap ?? Number.POSITIVE_INFINITY;
  const concurrency = Math.max(1, Math.min(20, params.concurrency ?? 8));

  fs.mkdirSync(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, `${polygon.regionId}.pmtiles`);
  const tmpPayloadPath = path.join(outputDir, `${polygon.regionId}.payloads.tmp`);

  const allRequiredTiles: Array<{ z: number; x: number; y: number }> = [];
  for (let z = zMin; z <= zMax; z++) {
    const zTiles = enumeratePolygonTilesAtZoom(polygon, z);
    allRequiredTiles.push(...zTiles);
  }

  const requiredPolygonTiles = allRequiredTiles.length;
  const truncatedByCap = allRequiredTiles.length > maxTilesCap;
  const targetTiles = truncatedByCap ? allRequiredTiles.slice(0, maxTilesCap) : allRequiredTiles;

  const source = new PMTiles(new FetchSource(release.planetPmtilesUrl));
  const sourceMeta = (await source.getMetadata().catch(() => ({}))) as Record<string, unknown>;

  const payloadFd = fs.openSync(tmpPayloadPath, 'w');
  let payloadCursor = 0;
  const contentOffsetByHash = new Map<string, { offset: number; length: number }>();
  const rawEntries: TileEntryRecord[] = [];
  const extractedCoords: Array<{ z: number; x: number; y: number }> = [];
  let missingTiles = 0;
  let failedTiles = 0;
  let done = 0;

  try {
    for (let i = 0; i < targetTiles.length; i += concurrency) {
      const batch = targetTiles.slice(i, i + concurrency);
      const results = await Promise.all(
        batch.map(async (coord) => {
          let lastErr: string | undefined;
          for (let attempt = 1; attempt <= 3; attempt++) {
            try {
              const tile = await source.getZxy(coord.z, coord.x, coord.y);
              if (!tile || !tile.data || tile.data.byteLength === 0) {
                return { coord, status: 'empty' as const };
              }
              const rawBuf = Buffer.from(tile.data);
              const gzBuf = isGzipBuffer(rawBuf) ? rawBuf : zlib.gzipSync(rawBuf, { level: 6 });
              return { coord, status: 'ok' as const, gzBuf };
            } catch (err) {
              lastErr = err instanceof Error ? err.message : String(err);
              if (attempt < 3) {
                await new Promise((res) => setTimeout(res, 150 * attempt));
              }
            }
          }
          return {
            coord,
            status: 'error' as const,
            error: lastErr || 'Unknown range fetch error',
          };
        })
      );

      for (const r of results) {
        done++;
        if (r.status === 'empty') {
          missingTiles++;
          continue;
        }
        if (r.status === 'error') {
          failedTiles++;
          continue;
        }
        const hash = crypto.createHash('sha256').update(r.gzBuf).digest('hex');
        let loc = contentOffsetByHash.get(hash);
        if (!loc) {
          loc = { offset: payloadCursor, length: r.gzBuf.length };
          fs.writeSync(payloadFd, r.gzBuf, 0, r.gzBuf.length, payloadCursor);
          payloadCursor += r.gzBuf.length;
          contentOffsetByHash.set(hash, loc);
        }
        rawEntries.push({
          tileId: zxyToTileId(r.coord.z, r.coord.x, r.coord.y),
          offset: loc.offset,
          length: loc.length,
          runLength: 1,
        });
        extractedCoords.push(r.coord);
      }

      if (params.onProgress && (done % 24 === 0 || done === targetTiles.length)) {
        const lastZ = batch[batch.length - 1]?.z ?? zMin;
        params.onProgress({
          done,
          total: targetTiles.length,
          zoom: lastZ,
          message: `Extracted ${rawEntries.length} tiles (z${lastZ}) via HTTP Range Requests from Planet PMTiles`,
        });
      }
    }
  } finally {
    fs.closeSync(payloadFd);
  }

  // Sort entries strictly by Hilbert tileId as required by PMTiles v3 spec
  rawEntries.sort((a, b) => a.tileId - b.tileId);

  // Merge adjacent identical contents into runLength entries
  const entries: TileEntryRecord[] = [];
  for (const e of rawEntries) {
    const prev = entries[entries.length - 1];
    if (
      prev &&
      prev.tileId + prev.runLength === e.tileId &&
      prev.offset === e.offset &&
      prev.length === e.length
    ) {
      prev.runLength += 1;
    } else {
      entries.push({ ...e });
    }
  }

  // Build gzipped metadata JSON
  const [minLon, minLat, maxLon, maxLat] = polygon.bbox;
  const centerLon = (minLon + maxLon) / 2;
  const centerLat = (minLat + maxLat) / 2;
  const extractedZooms = extractedCoords.map((c) => c.z);
  const actualMinZoom = extractedZooms.length > 0 ? Math.min(...extractedZooms) : zMin;
  const actualMaxZoom = extractedZooms.length > 0 ? Math.max(...extractedZooms) : zMax;

  const metadataObj = {
    ...sourceMeta,
    name: `${polygon.regionId} (OpenFreeMap extract ${release.version})`,
    format: 'pbf',
    minzoom: actualMinZoom,
    maxzoom: actualMaxZoom,
    bounds: `${minLon.toFixed(5)},${minLat.toFixed(5)},${maxLon.toFixed(5)},${maxLat.toFixed(5)}`,
    center: `${centerLon.toFixed(5)},${centerLat.toFixed(5)},${Math.min(actualMaxZoom, Math.max(actualMinZoom, 10))}`,
    source_planet_version: release.version,
    source_osm_date: release.osmDate,
    extraction_boundary: polygon.sourceUrl,
  };
  const gzMetadata = zlib.gzipSync(Buffer.from(JSON.stringify(metadataObj), 'utf8'));

  // Split into root + leaf directories if entries > 4096 (keeps root directory <16KB per PMTiles v3 spec)
  let gzRootDir: Buffer;
  let leafDirBuf = Buffer.alloc(0);
  if (entries.length <= 4096) {
    gzRootDir = zlib.gzipSync(serializeDirectory(entries));
  } else {
    const LEAF_SIZE = 4096;
    const rootEntries: TileEntryRecord[] = [];
    const leafChunks: Buffer[] = [];
    let leafOffset = 0;
    for (let i = 0; i < entries.length; i += LEAF_SIZE) {
      const slice = entries.slice(i, i + LEAF_SIZE);
      const gzLeaf = zlib.gzipSync(serializeDirectory(slice));
      rootEntries.push({
        tileId: slice[0].tileId,
        offset: leafOffset,
        length: gzLeaf.length,
        runLength: 0, // runLength === 0 designates a leaf directory pointer in PMTiles v3
      });
      leafChunks.push(gzLeaf);
      leafOffset += gzLeaf.length;
    }
    leafDirBuf = Buffer.concat(leafChunks);
    gzRootDir = zlib.gzipSync(serializeDirectory(rootEntries));
  }

  const rootDirOffset = 127;
  const metadataOffset = rootDirOffset + gzRootDir.length;
  const leafDirsOffset = metadataOffset + gzMetadata.length;
  const tileDataOffset = leafDirsOffset + leafDirBuf.length;

  const headerBuf = buildPmtilesHeaderBuffer({
    rootDirOffset,
    rootDirLength: gzRootDir.length,
    metadataOffset,
    metadataLength: gzMetadata.length,
    leafDirsOffset,
    leafDirsLength: leafDirBuf.length,
    tileDataOffset,
    tileDataLength: payloadCursor,
    numAddressedTiles: rawEntries.length,
    numTileEntries: entries.length,
    numTileContents: contentOffsetByHash.size,
    minZoom: actualMinZoom,
    maxZoom: actualMaxZoom,
    minLon,
    minLat,
    maxLon,
    maxLat,
    centerZoom: Math.min(actualMaxZoom, Math.max(actualMinZoom, 10)),
    centerLon,
    centerLat,
    tileType: release.pmtilesHeader.tileType || 1,
  });

  // Assemble final `.pmtiles` atomically via temp file + rename
  const tmpArchivePath = `${outputPath}.tmp`;
  const outFd = fs.openSync(tmpArchivePath, 'w');
  try {
    fs.writeSync(outFd, headerBuf);
    fs.writeSync(outFd, gzRootDir);
    fs.writeSync(outFd, gzMetadata);
    if (leafDirBuf.length > 0) fs.writeSync(outFd, leafDirBuf);
    const inFd = fs.openSync(tmpPayloadPath, 'r');
    try {
      const chunkBuf = Buffer.alloc(1024 * 1024);
      let readPos = 0;
      while (readPos < payloadCursor) {
        const bytesRead = fs.readSync(inFd, chunkBuf, 0, Math.min(chunkBuf.length, payloadCursor - readPos), readPos);
        if (bytesRead <= 0) break;
        fs.writeSync(outFd, chunkBuf, 0, bytesRead);
        readPos += bytesRead;
      }
    } finally {
      fs.closeSync(inFd);
    }
  } finally {
    fs.closeSync(outFd);
    try {
      fs.unlinkSync(tmpPayloadPath);
    } catch {
      // ignore
    }
  }
  fs.renameSync(tmpArchivePath, outputPath);

  // Immediately read back and verify using `pmtiles`'s own parser
  const verifySrc = new NodeFsSource(outputPath);
  const verifyPm = new PMTiles(verifySrc);
  let verifiedByReadback = false;
  let readbackSampleCount = 0;
  let readbackPassedCount = 0;
  let headerSummary: PmtilesExtractionReport['headerSummary'] = {
    specVersion: 3,
    minZoom: actualMinZoom,
    maxZoom: actualMaxZoom,
    numAddressedTiles: rawEntries.length,
    numTileEntries: entries.length,
    bounds: [minLon, minLat, maxLon, maxLat],
  };

  try {
    const vh = await verifyPm.getHeader();
    headerSummary = {
      specVersion: vh.specVersion,
      minZoom: vh.minZoom,
      maxZoom: vh.maxZoom,
      numAddressedTiles: vh.numAddressedTiles,
      numTileEntries: vh.numTileEntries,
      bounds: [vh.minLon, vh.minLat, vh.maxLon, vh.maxLat],
    };
    const sampleStep = Math.max(1, Math.floor(extractedCoords.length / 8));
    for (let i = 0; i < extractedCoords.length && readbackSampleCount < 8; i += sampleStep) {
      const c = extractedCoords[i];
      readbackSampleCount++;
      const got = await verifyPm.getZxy(c.z, c.x, c.y);
      if (got && got.data && got.data.byteLength > 0) {
        readbackPassedCount++;
      }
    }
    verifiedByReadback =
      vh.specVersion === 3 &&
      vh.numAddressedTiles === rawEntries.length &&
      (readbackSampleCount === 0 || readbackPassedCount === readbackSampleCount);
  } finally {
    verifySrc.close();
  }

  const stat = fs.statSync(outputPath);
  const sha256 = await sha256File(outputPath);

  const isFullZoomCoverage =
    !truncatedByCap &&
    zMax >= 14 &&
    missingTiles === 0 &&
    failedTiles === 0 &&
    rawEntries.length === requiredPolygonTiles &&
    verifiedByReadback;

  const warnings: string[] = [];
  if (truncatedByCap) {
    warnings.push(`Extraction stopped at safety cap (${maxTilesCap} tiles of ${requiredPolygonTiles} polygon tiles required).`);
  }
  if (zMax < 14) {
    warnings.push(`Visual archive covers up to z${zMax} (full street-level package requires z14).`);
  }
  if (missingTiles > 0) {
    warnings.push(`${missingTiles} polygon tile(s) were empty/missing in upstream Planet PMTiles.`);
  }
  if (failedTiles > 0) {
    warnings.push(`${failedTiles} tile(s) failed HTTP Range fetch.`);
  }
  if (!verifiedByReadback) {
    warnings.push('PMTiles readback verification did not pass for all sampled tiles.');
  }

  const coveragePercent =
    requiredPolygonTiles > 0
      ? Number(((rawEntries.length / requiredPolygonTiles) * 100).toFixed(2))
      : 0;

  return {
    regionId: polygon.regionId,
    outputPath,
    fileSizeBytes: stat.size,
    sha256,
    sourcePlanetUrl: release.planetPmtilesUrl,
    sourcePlanetVersion: release.version,
    sourceOsmDate: release.osmDate,
    zoomRangeRequested: [zMin, zMax],
    zoomRangeExtracted: [actualMinZoom, actualMaxZoom],
    requiredPolygonTiles,
    extractedTiles: rawEntries.length,
    uniqueTilePayloads: contentOffsetByHash.size,
    missingTiles,
    failedTiles,
    coveragePercent,
    packageClass: isFullZoomCoverage ? 'full-regional-package' : 'partial-preview',
    verifiedByReadback,
    readbackSampleCount,
    readbackPassedCount,
    headerSummary,
    extractedAt: new Date().toISOString(),
    warnings,
  };
}
