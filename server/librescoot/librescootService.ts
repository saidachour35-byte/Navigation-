import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  LIBRESCOOT_GITHUB_REPO,
  LIBRESCOOT_LATEST_FALLBACK_DATE,
  LIBRESCOOT_LATEST_FALLBACK_TAG,
  LIBRESCOOT_REGIONS,
  LIBRESCOOT_SOURCE_URL,
  LibrescootCatalogResponse,
  LibrescootLiveRegion,
  getLibrescootRegionById,
  normalizeLibrescootName,
} from '../../src/engines/storage/librescootCatalog';

export const LIBRESCOOT_MBTILES_DIR = path.resolve(process.cwd(), 'data', 'mbtiles');

interface GitHubAsset {
  name: string;
  size: number;
  updated_at?: string;
  browser_download_url: string;
  digest?: string | null;
}

interface GitHubRelease {
  tag_name: string;
  published_at: string;
  assets: GitHubAsset[];
}

// Verified snapshot from tiles-20261201T153128Z so offline/rate-limited environments still show real sizes & SHA-256 digests.
const VERIFIED_SNAPSHOT_ASSETS: Record<string, { size: number; sha256: string }> = {
  'tiles_nordrhein-westfalen.mbtiles': { size: 647036928, sha256: 'c64b9677420d0311e8fb643a5d974c9f7f31cb86d67709cd203392b40caa8d5c' },
  'tiles_bayern.mbtiles': { size: 594935808, sha256: 'c33f75ebe2e8907490d4d79b263b845364f90d1fb4773fe373bcf9f6b06260d7' },
  'tiles_baden-wuerttemberg.mbtiles': { size: 476119040, sha256: '3599e4b793af45b4ade3ee3424d5325334401d46bd9edf214383c703d5f85d20' },
  'tiles_niedersachsen.mbtiles': { size: 444203008, sha256: 'c27e8f2930649a8bcc69202d8035c09141d7d4228f3005d57228e11ed343cda3' },
  'tiles_hessen.mbtiles': { size: 270139392, sha256: 'f46affa22f1f4c351ac0081b294a4c6864da27fbb77a91223c340a03319d783a' },
  'tiles_rheinland-pfalz.mbtiles': { size: 217382912, sha256: 'a06b08322e779169beed3f3ec38782287dd0313420e5a5b044e3ec3f6b02696c' },
  'tiles_berlin_brandenburg.mbtiles': { size: 210567168, sha256: 'cd4b32d87b15e195c345f22e88867b6dc3020838c88c3197c812e16198083b63' },
  'tiles_sachsen.mbtiles': { size: 186843136, sha256: '83e0c102efc162de006d36be2405fa9909a299f0141be309b7e2931ea49e66ee' },
  'tiles_sachsen-anhalt.mbtiles': { size: 143523840, sha256: '4bd203baaab6243cdea2442b147419c0115090bfb72c00d94726c3117b07d8b2' },
  'tiles_schleswig-holstein.mbtiles': { size: 138936320, sha256: '51c93d8c7ab02e24588742f2e87584ee6b3957df17254e85273a8fdb612e76a8' },
  'tiles_thueringen.mbtiles': { size: 126222336, sha256: '9ca33386795df8bdf32fcd899bf2b928f877eb971ba5bc384c5ee52a4a1d30c6' },
  'tiles_mecklenburg-vorpommern.mbtiles': { size: 115081216, sha256: '7d7543dbfa9f4a043baacb7103367654e263510386b79b08bdb1503b93716446' },
  'tiles_saarland.mbtiles': { size: 44957696, sha256: '99a851301f4f0e22b85e294e2885b27b0b268c1d3633b6faa89dcbccf70278b7' },
  'tiles_hamburg.mbtiles': { size: 30277632, sha256: '2b3ae63d1dff28a2bcef45b57727496c563f8a1eecd30debad78f12a7aeff2d1' },
  'tiles_bremen.mbtiles': { size: 16449536, sha256: 'fc1768f7694fc257729de2aecd13b8b07ee32ff89a67b4480050a3d2adbf99a5' },
  'tiles_netherlands.mbtiles': { size: 889192448, sha256: '2986775b51d76e626c86c6c52a2911218300d76dca65d514e7a4196016494517' },
  'tiles_belgium.mbtiles': { size: 584646656, sha256: '4ebb11b79035fae8a94c1f449d5d20c83613b289028ee2445ba2de8df6ff65d7' },
  'tiles_luxembourg.mbtiles': { size: 39321600, sha256: '761b8d8eb99be64337e5f3d5a6d6866f90e291abf829c52048b90e60ce2811d9' },
  'tiles_ile-de-france.mbtiles': { size: 174653440, sha256: '521f3634c4a5e67ce8c6b656c3b54c25d483f1bae16e7f8e8af12d8e312fd284' },
  'tiles_alsace.mbtiles': { size: 83886080, sha256: '2adb796db0629be4cca50d468f04176879e9f73ca03c67a02e8c4712e498176d' },
  'tiles_vienna.mbtiles': { size: 39190528, sha256: '15b5ff3f49219ad2eb349e99b122839421c41662337165c09e948ea8244c177f' },
  'tiles_graz.mbtiles': { size: 25165824, sha256: '36b8f0c198d646784d8a9563a1638c70761fcda32917512ea816dcd3a1006db7' },
  'tiles_zurich.mbtiles': { size: 98172928, sha256: '24eecff4f2cca338c184a43a43d97dcd44e71ff05b1b9c5fc2f387f545e55db4' },
  'tiles_islas-baleares.mbtiles': { size: 31981568, sha256: 'c01f27945386a6151751dff0e3e1847b9c286399f7e5480edca72072b8599ac0' },
  'tiles_italy-nord-ovest.mbtiles': { size: 406781952, sha256: '832190f1d39fc48104e9e7e0ca90bf691d93f4481593f0140fd35d8688867ca0' },
};

const CACHE_TTL_MS = 5 * 60 * 1000;
let cachedRelease: { data: LibrescootCatalogResponse; expiresAt: number } | null = null;

function isSafeLibrescootUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return (
      parsed.hostname === 'github.com' &&
      parsed.pathname.startsWith(`/${LIBRESCOOT_GITHUB_REPO}/releases/download/`)
    );
  } catch {
    return false;
  }
}

export function resolveSafeMbtilesPath(assetName: string): string | null {
  if (!/^tiles_[a-z0-9_-]+\.mbtiles$/i.test(assetName)) return null;
  const resolved = path.resolve(LIBRESCOOT_MBTILES_DIR, assetName);
  if (!resolved.startsWith(LIBRESCOOT_MBTILES_DIR + path.sep)) return null;
  return fs.existsSync(resolved) ? resolved : null;
}

function stripShaPrefix(digest?: string | null): string | null {
  if (!digest) return null;
  const clean = digest.trim().replace(/^sha256:/i, '').toLowerCase();
  return /^[a-f0-9]{64}$/.test(clean) ? clean : null;
}

function buildCatalogFromAssets(
  releaseTag: string,
  publishedAt: string,
  assetsByName: Map<string, { size: number; sha256: string | null; url: string }>,
  fromCache: boolean
): LibrescootCatalogResponse {
  const regions: LibrescootLiveRegion[] = LIBRESCOOT_REGIONS.map((entry) => {
    const asset = entry.assetName ? assetsByName.get(entry.assetName) : undefined;
    const available = Boolean(asset && asset.size > 0 && isSafeLibrescootUrl(asset.url));
    const localPath = entry.assetName ? resolveSafeMbtilesPath(entry.assetName) : null;
    return {
      ...entry,
      available,
      releaseTag: available ? releaseTag : null,
      publishedAt: available ? publishedAt : null,
      fileSizeBytes: asset?.size ?? null,
      sha256: asset?.sha256 ?? null,
      downloadUrl: available ? asset!.url : null,
      cachedOnServer: Boolean(localPath),
    };
  });

  return {
    ok: true,
    sourceUrl: LIBRESCOOT_SOURCE_URL,
    releaseTag,
    publishedAt,
    fetchedAt: new Date().toISOString(),
    fromCache,
    regions,
  };
}

/**
 * Fetches live `.mbtiles` release metadata from `librescoot/osm-tiles` (source backing
 * https://downloads.librescoot.org/) with a 5-minute cache and verified fallback snapshot.
 */
export async function getLibrescootCatalog(forceRefresh = false): Promise<LibrescootCatalogResponse> {
  if (!forceRefresh && cachedRelease && Date.now() < cachedRelease.expiresAt) {
    return {
      ...cachedRelease.data,
      fromCache: true,
      regions: cachedRelease.data.regions.map((r) => ({
        ...r,
        cachedOnServer: Boolean(r.assetName && resolveSafeMbtilesPath(r.assetName)),
      })),
    };
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    const res = await fetch(`https://api.github.com/repos/${LIBRESCOOT_GITHUB_REPO}/releases/latest`, {
      headers: {
        'User-Agent': 'AchourNavigation/1.0',
        Accept: 'application/vnd.github+json',
      },
      signal: ctrl.signal,
    }).finally(() => clearTimeout(timer));

    if (res.ok) {
      const rel = (await res.json()) as GitHubRelease;
      const assetsByName = new Map<string, { size: number; sha256: string | null; url: string }>();
      for (const a of rel.assets || []) {
        if (!a.name.endsWith('.mbtiles')) continue;
        if (!isSafeLibrescootUrl(a.browser_download_url)) continue;
        assetsByName.set(a.name, {
          size: Number(a.size || 0),
          sha256: stripShaPrefix(a.digest),
          url: a.browser_download_url,
        });
      }
      if (assetsByName.size > 0) {
        const built = buildCatalogFromAssets(
          rel.tag_name || LIBRESCOOT_LATEST_FALLBACK_TAG,
          rel.published_at || LIBRESCOOT_LATEST_FALLBACK_DATE,
          assetsByName,
          false
        );
        cachedRelease = { data: built, expiresAt: Date.now() + CACHE_TTL_MS };
        return built;
      }
    }
  } catch {
    // Fall through to verified snapshot metadata
  }

  const fallbackAssets = new Map<string, { size: number; sha256: string | null; url: string }>();
  for (const [name, info] of Object.entries(VERIFIED_SNAPSHOT_ASSETS)) {
    fallbackAssets.set(name, {
      size: info.size,
      sha256: info.sha256,
      url: `https://github.com/${LIBRESCOOT_GITHUB_REPO}/releases/download/${LIBRESCOOT_LATEST_FALLBACK_TAG}/${name}`,
    });
  }
  const built = buildCatalogFromAssets(
    LIBRESCOOT_LATEST_FALLBACK_TAG,
    LIBRESCOOT_LATEST_FALLBACK_DATE,
    fallbackAssets,
    true
  );
  cachedRelease = { data: built, expiresAt: Date.now() + 60_000 };
  return built;
}

export async function resolveLibrescootDownloadTarget(regionId: string): Promise<LibrescootLiveRegion | null> {
  const entry = getLibrescootRegionById(regionId);
  if (!entry) return null;
  const catalog = await getLibrescootCatalog(false);
  return catalog.regions.find((r) => r.id === regionId) ?? null;
}

/**
 * Queries a server-cached Librescoot `.mbtiles` file's embedded geocoding tables
 * (`places`, `place_aliases`, `place_streets`, `place_postcodes`).
 */
export function searchServerLibrescootMbtiles(
  assetName: string,
  query: string,
  limit = 15
): Array<{
  type: 'place' | 'street';
  name: string;
  city: string;
  postcode: string;
  lat: number;
  lon: number;
  addressCount: number;
}> {
  const filePath = resolveSafeMbtilesPath(assetName);
  if (!filePath) return [];
  const norm = normalizeLibrescootName(query);
  if (!norm) return [];
  const safeLimit = Math.max(1, Math.min(50, limit));

  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    const out: Array<{
      type: 'place' | 'street';
      name: string;
      city: string;
      postcode: string;
      lat: number;
      lon: number;
      addressCount: number;
    }> = [];

    const like = `${norm}%`;
    const places = db
      .prepare(
        `SELECT p.name, p.centroid_lat AS lat, p.centroid_lng AS lon, p.address_count AS ac
         FROM place_aliases a
         JOIN places p ON p.id = a.place_id
         WHERE a.alias_norm LIKE ?
         ORDER BY p.address_count DESC
         LIMIT ?`
      )
      .all(like, Math.min(6, safeLimit)) as Array<{ name: string; lat: number; lon: number; ac: number }>;

    for (const p of places) {
      out.push({
        type: 'place',
        name: p.name,
        city: p.name,
        postcode: '',
        lat: p.lat,
        lon: p.lon,
        addressCount: p.ac,
      });
    }

    const streets = db
      .prepare(
        `SELECT s.street_display AS street, p.name AS city,
                COALESCE(pc.postcode, '') AS postcode,
                COALESCE(pc.centroid_lat, s.centroid_lat) AS lat,
                COALESCE(pc.centroid_lng, s.centroid_lng) AS lon,
                s.address_count AS ac
         FROM place_streets s
         JOIN places p ON p.id = s.place_id
         LEFT JOIN place_postcodes pc ON pc.place_id = s.place_id AND pc.street_norm = s.street_norm
         WHERE s.street_norm LIKE ?
         ORDER BY s.address_count DESC
         LIMIT ?`
      )
      .all(like, safeLimit) as Array<{
      street: string;
      city: string;
      postcode: string;
      lat: number;
      lon: number;
      ac: number;
    }>;

    for (const s of streets) {
      out.push({
        type: 'street',
        name: s.street,
        city: s.city,
        postcode: s.postcode,
        lat: s.lat,
        lon: s.lon,
        addressCount: s.ac,
      });
    }

    return out.slice(0, safeLimit);
  } finally {
    db.close();
  }
}

export function isAllowedLibrescootRedirectUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'github.com' ||
      host === 'release-assets.githubusercontent.com' ||
      host === 'objects.githubusercontent.com' ||
      host.endsWith('.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

export function readServerMbtilesMetadata(assetName: string): Record<string, string> | null {
  const filePath = resolveSafeMbtilesPath(assetName);
  if (!filePath) return null;
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    const rows = db.prepare('SELECT name, value FROM metadata').all() as Array<{ name: string; value: string }>;
    const meta: Record<string, string> = {};
    for (const r of rows) {
      meta[r.name] = r.value;
    }
    const tileCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM tiles').get() as { cnt: number } | undefined;
    meta.__tile_count = String(tileCountRow?.cnt ?? 0);
    return meta;
  } finally {
    db.close();
  }
}

export function readServerMbtilesTileRaw(
  assetName: string,
  z: number,
  x: number,
  y: number
): Uint8Array | null {
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (z < 0 || z > 22) return null;
  const maxCoord = (1 << z) - 1;
  if (x < 0 || x > maxCoord || y < 0 || y > maxCoord) return null;
  const filePath = resolveSafeMbtilesPath(assetName);
  if (!filePath) return null;
  const tmsRow = (1 << z) - 1 - y;
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    const row = db
      .prepare('SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?')
      .get(z, x, tmsRow) as { tile_data: Uint8Array } | undefined;
    return row?.tile_data ?? null;
  } finally {
    db.close();
  }
}

