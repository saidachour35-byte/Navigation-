import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PbfReader } from 'pbf';
import { fetchAllowlistedGeofabrik } from './polyBoundary';

export interface OsmNodeItem {
  id: number;
  lat: number;
  lon: number;
  tags: Record<string, string>;
}

export interface OsmWayItem {
  id: number;
  refs: number[];
  tags: Record<string, string>;
}

export interface OsmRelationMember {
  type: 'node' | 'way' | 'relation';
  ref: number;
  role: string;
}

export interface OsmRelationItem {
  id: number;
  members: OsmRelationMember[];
  tags: Record<string, string>;
}

export interface OsmPbfCallbacks {
  onNode?: (node: OsmNodeItem) => void;
  onWay?: (way: OsmWayItem) => void;
  onRelation?: (relation: OsmRelationItem) => void;
  onHeader?: (info: { bbox?: [number, number, number, number]; source?: string }) => void;
  onBlobProgress?: (bytesRead: number, totalBytes: number) => void;
}

/**
 * Downloads a Geofabrik `.osm.pbf` file atomically to disk with redirect allowlisting and SHA-256 checksum.
 * Reuses cached file if present and size matches upstream `Content-Length`.
 */
export async function downloadGeofabrikOsmPbf(params: {
  pbfUrl: string;
  regionId: string;
  outputDir: string;
  forceDownload?: boolean;
  onProgress?: (downloadedBytes: number, totalBytes: number) => void;
}): Promise<{
  filePath: string;
  resolvedUrl: string;
  sizeBytes: number;
  lastModified: string | null;
  sha256: string;
  reusedCache: boolean;
}> {
  fs.mkdirSync(params.outputDir, { recursive: true });
  const filePath = path.join(params.outputDir, `${params.regionId}-latest.osm.pbf`);

  // Probe resolved URL, final size, and last-modified first
  const head = await fetchAllowlistedGeofabrik(params.pbfUrl, { method: 'HEAD', timeoutMs: 20_000 });
  if (!head.response.ok) {
    throw new Error(`HTTP ${head.response.status} probing Geofabrik PBF ${head.resolvedUrl}`);
  }
  const expectedLength = Number(head.response.headers.get('content-length') || 0);
  const lastModified = head.response.headers.get('last-modified');

  if (!params.forceDownload && fs.existsSync(filePath)) {
    const stat = fs.statSync(filePath);
    if (expectedLength > 0 && stat.size === expectedLength) {
      const sha256 = await computeFileSha256(filePath);
      return {
        filePath,
        resolvedUrl: head.resolvedUrl,
        sizeBytes: stat.size,
        lastModified,
        sha256,
        reusedCache: true,
      };
    }
  }

  const get = await fetchAllowlistedGeofabrik(head.resolvedUrl, { method: 'GET', timeoutMs: 60_000 });
  if (!get.response.ok || !get.response.body) {
    throw new Error(`HTTP ${get.response.status} downloading Geofabrik PBF ${get.resolvedUrl}`);
  }

  const tmpPath = `${filePath}.tmp`;
  const out = fs.createWriteStream(tmpPath);
  const hash = crypto.createHash('sha256');
  const reader = get.response.body.getReader();
  let downloaded = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        hash.update(buf);
        if (!out.write(buf)) {
          await new Promise<void>((resolve) => out.once('drain', resolve));
        }
        downloaded += buf.length;
        if (params.onProgress && (downloaded % (2 * 1024 * 1024) < buf.length || downloaded === expectedLength)) {
          params.onProgress(downloaded, expectedLength);
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve());
      out.on('error', reject);
    });
  } catch (err) {
    out.destroy();
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }

  fs.renameSync(tmpPath, filePath);
  const stat = fs.statSync(filePath);
  return {
    filePath,
    resolvedUrl: get.resolvedUrl,
    sizeBytes: stat.size,
    lastModified,
    sha256: hash.digest('hex'),
    reusedCache: false,
  };
}

export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (c) => hash.update(c));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function readExactSync(fd: number, length: number, position: number): Buffer {
  const buf = Buffer.alloc(length);
  let totalRead = 0;
  while (totalRead < length) {
    const n = fs.readSync(fd, buf, totalRead, length - totalRead, position + totalRead);
    if (n <= 0) break;
    totalRead += n;
  }
  return totalRead === length ? buf : buf.subarray(0, totalRead);
}

function decodeBlobHeader(buf: Buffer): { type: string; datasize: number } {
  const pbf = new PbfReader(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  const out = { type: '', datasize: 0 };
  pbf.readFields((tag, obj, p) => {
    if (tag === 1) obj.type = p.readString();
    else if (tag === 3) obj.datasize = p.readVarint();
  }, out);
  return out;
}

function decodeBlob(buf: Buffer): Buffer {
  const pbf = new PbfReader(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  const out: { raw: Uint8Array | null; zlibData: Uint8Array | null } = { raw: null, zlibData: null };
  pbf.readFields((tag, obj, p) => {
    if (tag === 1) obj.raw = p.readBytes();
    else if (tag === 3) obj.zlibData = p.readBytes();
    else if (tag === 4 || tag === 5 || tag === 6 || tag === 7) {
      throw new Error(`Unsupported OSM PBF blob compression field tag=${tag}`);
    }
  }, out);
  if (out.raw) {
    const r = out.raw;
    return Buffer.from(r.buffer, r.byteOffset, r.byteLength);
  }
  if (out.zlibData) {
    const z = out.zlibData;
    return zlib.inflateSync(Buffer.from(z.buffer, z.byteOffset, z.byteLength));
  }
  return Buffer.alloc(0);
}

function decodeHeaderBlock(buf: Buffer): { bbox?: [number, number, number, number]; source?: string } {
  const pbf = new PbfReader(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  const out: { bbox?: [number, number, number, number]; source?: string } = {};
  pbf.readFields((tag, obj, p) => {
    if (tag === 1) {
      let left = 0;
      let right = 0;
      let top = 0;
      let bottom = 0;
      const end = p.readVarint() + p.pos;
      while (p.pos < end) {
        const val = p.readVarint();
        const t = val >> 3;
        if (t === 1) left = p.readSVarint() / 1e9;
        else if (t === 2) right = p.readSVarint() / 1e9;
        else if (t === 3) top = p.readSVarint() / 1e9;
        else if (t === 4) bottom = p.readSVarint() / 1e9;
        else p.skip(val);
      }
      obj.bbox = [left, bottom, right, top];
    } else if (tag === 17) {
      obj.source = p.readString();
    }
  }, out);
  return out;
}

function decodeStringTable(p: PbfReader, end: number): string[] {
  const table: string[] = [];
  while (p.pos < end) {
    const val = p.readVarint();
    const t = val >> 3;
    if (t === 1) {
      table.push(p.readString());
    } else {
      p.skip(val);
    }
  }
  return table;
}

function readPackedSVarints(p: PbfReader): number[] {
  const end = p.readVarint() + p.pos;
  const out: number[] = [];
  while (p.pos < end) {
    out.push(p.readSVarint());
  }
  return out;
}

function readPackedVarints(p: PbfReader): number[] {
  const end = p.readVarint() + p.pos;
  const out: number[] = [];
  while (p.pos < end) {
    out.push(p.readVarint());
  }
  return out;
}

function decodeTagsFromKeyValArrays(keys: number[], vals: number[], stringTable: string[]): Record<string, string> {
  const tags: Record<string, string> = {};
  const len = Math.min(keys.length, vals.length);
  for (let i = 0; i < len; i++) {
    const k = stringTable[keys[i]];
    const v = stringTable[vals[i]];
    if (k !== undefined && v !== undefined) {
      tags[k] = v;
    }
  }
  return tags;
}

function decodePrimitiveGroup(
  p: PbfReader,
  groupEnd: number,
  stringTable: string[],
  granularity: number,
  latOffset: number,
  lonOffset: number,
  callbacks: OsmPbfCallbacks
): void {
  const wantNodes = Boolean(callbacks.onNode);
  const wantWays = Boolean(callbacks.onWay);
  const wantRels = Boolean(callbacks.onRelation);

  while (p.pos < groupEnd) {
    const fieldVal = p.readVarint();
    const tag = fieldVal >> 3;

    if (tag === 1) {
      // Single Node
      const msgEnd = p.readVarint() + p.pos;
      if (!wantNodes) {
        p.pos = msgEnd;
        continue;
      }
      let id = 0;
      let lat = 0;
      let lon = 0;
      let keys: number[] = [];
      let vals: number[] = [];
      while (p.pos < msgEnd) {
        const v = p.readVarint();
        const t = v >> 3;
        if (t === 1) id = p.readVarint();
        else if (t === 2) keys = readPackedVarints(p);
        else if (t === 3) vals = readPackedVarints(p);
        else if (t === 8) lat = p.readSVarint();
        else if (t === 9) lon = p.readSVarint();
        else p.skip(v);
      }
      callbacks.onNode?.({
        id,
        lat: 1e-9 * (latOffset + granularity * lat),
        lon: 1e-9 * (lonOffset + granularity * lon),
        tags: keys.length > 0 ? decodeTagsFromKeyValArrays(keys, vals, stringTable) : {},
      });
    } else if (tag === 2) {
      // DenseNodes
      const msgEnd = p.readVarint() + p.pos;
      if (!wantNodes) {
        p.pos = msgEnd;
        continue;
      }
      let ids: number[] = [];
      let lats: number[] = [];
      let lons: number[] = [];
      let keysVals: number[] = [];
      while (p.pos < msgEnd) {
        const v = p.readVarint();
        const t = v >> 3;
        if (t === 1) ids = readPackedSVarints(p);
        else if (t === 8) lats = readPackedSVarints(p);
        else if (t === 9) lons = readPackedSVarints(p);
        else if (t === 10) keysVals = readPackedVarints(p);
        else p.skip(v);
      }
      let idAcc = 0;
      let latAcc = 0;
      let lonAcc = 0;
      let kvIdx = 0;
      const kvLen = keysVals.length;
      for (let i = 0; i < ids.length; i++) {
        idAcc += ids[i];
        latAcc += lats[i];
        lonAcc += lons[i];
        const tags: Record<string, string> = {};
        if (kvLen > 0) {
          while (kvIdx < kvLen) {
            const kIdx = keysVals[kvIdx++];
            if (kIdx === 0) break;
            if (kvIdx >= kvLen) break;
            const vIdx = keysVals[kvIdx++];
            const k = stringTable[kIdx];
            const val = stringTable[vIdx];
            if (k !== undefined && val !== undefined) tags[k] = val;
          }
        }
        callbacks.onNode?.({
          id: idAcc,
          lat: 1e-9 * (latOffset + granularity * latAcc),
          lon: 1e-9 * (lonOffset + granularity * lonAcc),
          tags,
        });
      }
    } else if (tag === 3) {
      // Way
      const msgEnd = p.readVarint() + p.pos;
      if (!wantWays) {
        p.pos = msgEnd;
        continue;
      }
      let id = 0;
      let keys: number[] = [];
      let vals: number[] = [];
      let deltaRefs: number[] = [];
      while (p.pos < msgEnd) {
        const v = p.readVarint();
        const t = v >> 3;
        if (t === 1) id = p.readVarint();
        else if (t === 2) keys = readPackedVarints(p);
        else if (t === 3) vals = readPackedVarints(p);
        else if (t === 8) deltaRefs = readPackedSVarints(p);
        else p.skip(v);
      }
      const refs: number[] = new Array(deltaRefs.length);
      let refAcc = 0;
      for (let i = 0; i < deltaRefs.length; i++) {
        refAcc += deltaRefs[i];
        refs[i] = refAcc;
      }
      callbacks.onWay?.({
        id,
        refs,
        tags: keys.length > 0 ? decodeTagsFromKeyValArrays(keys, vals, stringTable) : {},
      });
    } else if (tag === 4) {
      // Relation
      const msgEnd = p.readVarint() + p.pos;
      if (!wantRels) {
        p.pos = msgEnd;
        continue;
      }
      let id = 0;
      let keys: number[] = [];
      let vals: number[] = [];
      let rolesSid: number[] = [];
      let memidsDelta: number[] = [];
      let types: number[] = [];
      while (p.pos < msgEnd) {
        const v = p.readVarint();
        const t = v >> 3;
        if (t === 1) id = p.readVarint();
        else if (t === 2) keys = readPackedVarints(p);
        else if (t === 3) vals = readPackedVarints(p);
        else if (t === 8) rolesSid = readPackedVarints(p);
        else if (t === 9) memidsDelta = readPackedSVarints(p);
        else if (t === 10) types = readPackedVarints(p);
        else p.skip(v);
      }
      const members: OsmRelationMember[] = [];
      let memAcc = 0;
      const mCount = Math.min(rolesSid.length, memidsDelta.length, types.length);
      for (let i = 0; i < mCount; i++) {
        memAcc += memidsDelta[i];
        const tCode = types[i];
        const mType: 'node' | 'way' | 'relation' =
          tCode === 0 ? 'node' : tCode === 1 ? 'way' : 'relation';
        members.push({
          type: mType,
          ref: memAcc,
          role: stringTable[rolesSid[i]] || '',
        });
      }
      callbacks.onRelation?.({
        id,
        members,
        tags: keys.length > 0 ? decodeTagsFromKeyValArrays(keys, vals, stringTable) : {},
      });
    } else {
      p.skip(fieldVal);
    }
  }
}

function decodePrimitiveBlock(buf: Buffer, callbacks: OsmPbfCallbacks): void {
  const p = new PbfReader(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  const blockEnd = buf.length;
  let stringTable: string[] = [];
  const groupRanges: Array<{ start: number; end: number }> = [];
  let granularity = 100;
  let latOffset = 0;
  let lonOffset = 0;

  // Read metadata & group byte offsets first so stringTable/granularity apply regardless of wire order
  while (p.pos < blockEnd) {
    const val = p.readVarint();
    const tag = val >> 3;
    if (tag === 1) {
      const len = p.readVarint();
      stringTable = decodeStringTable(p, p.pos + len);
    } else if (tag === 2) {
      const len = p.readVarint();
      const start = p.pos;
      const end = start + len;
      groupRanges.push({ start, end });
      p.pos = end;
    } else if (tag === 17) {
      granularity = p.readVarint();
    } else if (tag === 19) {
      latOffset = p.readVarint();
    } else if (tag === 20) {
      lonOffset = p.readVarint();
    } else {
      p.skip(val);
    }
  }

  for (const g of groupRanges) {
    p.pos = g.start;
    decodePrimitiveGroup(p, g.end, stringTable, granularity, latOffset, lonOffset, callbacks);
  }
}

/**
 * Streaming pure-TypeScript `.osm.pbf` reader (zero external `osmium`/`osmosis` binaries needed).
 */
export function parseOsmPbfFile(filePath: string, callbacks: OsmPbfCallbacks): void {
  const stat = fs.statSync(filePath);
  const totalBytes = stat.size;
  const fd = fs.openSync(filePath, 'r');
  let pos = 0;
  let blobCount = 0;

  try {
    while (pos < totalBytes) {
      const lenBuf = readExactSync(fd, 4, pos);
      if (lenBuf.length < 4) break;
      const headerLen = lenBuf.readUInt32BE(0);
      pos += 4;
      if (headerLen <= 0 || headerLen > 64 * 1024) {
        throw new Error(`Invalid OSM PBF BlobHeader length=${headerLen} at offset=${pos - 4}`);
      }
      const headerBuf = readExactSync(fd, headerLen, pos);
      pos += headerLen;
      const { type, datasize } = decodeBlobHeader(headerBuf);
      if (datasize < 0 || datasize > 64 * 1024 * 1024) {
        throw new Error(`Invalid OSM PBF Blob datasize=${datasize} at offset=${pos}`);
      }
      const blobBuf = readExactSync(fd, datasize, pos);
      pos += datasize;

      const raw = decodeBlob(blobBuf);
      if (type === 'OSMHeader') {
        callbacks.onHeader?.(decodeHeaderBlock(raw));
      } else if (type === 'OSMData') {
        decodePrimitiveBlock(raw, callbacks);
      }

      blobCount++;
      if (callbacks.onBlobProgress && (blobCount % 25 === 0 || pos >= totalBytes)) {
        callbacks.onBlobProgress(pos, totalBytes);
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}
