import {
  DownloadedRegionRecord,
  RegionUpdateInfo,
  SupportedLanguage,
} from '../../types/navigation';
import {
  loadRegionUpdatesMap,
  loadUpdatesLastCheckedAt,
  saveRegionUpdatesMap,
  saveUpdatesLastCheckedAt,
} from './offlineDb';

export const OPENFREEMAP_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';

/** Periodic background check interval (6 hours) — never auto-downloads updates. */
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface RemoteMapSnapshot {
  snapshotVersion: string;
  releaseDate: string; // YYYY-MM-DD
  tileTemplate: string;
  tileJsonVersion?: string;
}

/**
 * Extracts a deterministic snapshot identifier and ISO date from an OpenFreeMap tile URL,
 * e.g. `https://tiles.openfreemap.org/planet/20261227_080001_pt/{z}/{x}/{y}.pbf`.
 */
export function extractSnapshotMetadataFromTemplate(
  template: string,
  lastModifiedHeader?: string | null,
  tileJsonVersion?: string
): RemoteMapSnapshot {
  const m = template.match(/\/planet\/(\d{4})(\d{2})(\d{2})_(\d{6}_[a-z]+)\//i);
  if (m) {
    const [, yyyy, mm, dd, suffix] = m;
    return {
      snapshotVersion: `${yyyy}${mm}${dd}_${suffix}`,
      releaseDate: `${yyyy}-${mm}-${dd}`,
      tileTemplate: template,
      tileJsonVersion,
    };
  }

  if (lastModifiedHeader) {
    const parsed = Date.parse(lastModifiedHeader);
    if (Number.isFinite(parsed)) {
      const isoDate = new Date(parsed).toISOString().slice(0, 10);
      return {
        snapshotVersion: `${isoDate.replace(/-/g, '')}_${tileJsonVersion || 'latest'}`,
        releaseDate: isoDate,
        tileTemplate: template,
        tileJsonVersion,
      };
    }
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  return {
    snapshotVersion: tileJsonVersion ? `v${tileJsonVersion}` : todayIso.replace(/-/g, ''),
    releaseDate: todayIso,
    tileTemplate: template,
    tileJsonVersion,
  };
}

/**
 * Fetches the live OpenFreeMap TileJSON metadata (tiny JSON, CORS `*`).
 * Returns `null` cleanly when offline or unreachable — never throws during background checks.
 */
export async function fetchRemoteMapSnapshot(
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch
): Promise<RemoteMapSnapshot | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }

  const localCtrl = new AbortController();
  const timeout = globalThis.setTimeout(() => localCtrl.abort('timeout'), 8000);
  const onAbort = () => localCtrl.abort('cancelled');
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetchImpl(OPENFREEMAP_TILEJSON_URL, {
      method: 'GET',
      cache: 'no-store',
      signal: localCtrl.signal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      tiles?: string[];
      version?: string;
    };
    const template = json.tiles?.[0];
    if (!template || typeof template !== 'string') return null;

    return extractSnapshotMetadataFromTemplate(
      template,
      res.headers.get('last-modified'),
      json.version
    );
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Compares a single installed region record against the latest remote snapshot.
 * Returns `RegionUpdateInfo` ONLY when a newer dataset exists (or null if up to date / local file).
 */
export function compareRegionWithSnapshot(
  region: DownloadedRegionRecord,
  snapshot: RemoteMapSnapshot,
  checkedAt = Date.now()
): RegionUpdateInfo | null {
  if (
    region.sourceType === 'pmtiles-file' ||
    region.sourceType === 'librescoot-mbtiles' ||
    region.supersededById ||
    region.isActiveSource === false
  ) {
    return null;
  }

  const installedDate =
    region.installedDataDate ||
    (region.installedAt ? new Date(region.installedAt).toISOString().slice(0, 10) : undefined);

  const installedVersion = region.snapshotVersion || region.version;

  // Exact snapshot match -> up to date!
  if (region.snapshotVersion && region.snapshotVersion === snapshot.snapshotVersion) {
    return null;
  }

  // If both have YYYYMMDD-style snapshot IDs, only notify when remote is strictly newer
  const instMatch = region.snapshotVersion?.match(/^(\d{8})/);
  const remMatch = snapshot.snapshotVersion.match(/^(\d{8})/);
  if (instMatch && remMatch) {
    if (remMatch[1] <= instMatch[1] && region.snapshotVersion === snapshot.snapshotVersion) {
      return null;
    }
    if (remMatch[1] < instMatch[1]) {
      return null;
    }
  }

  // Legacy installed region without snapshotVersion: compare install date vs remote release date
  if (!region.snapshotVersion && installedDate && snapshot.releaseDate <= installedDate) {
    return null;
  }

  return {
    regionId: region.id,
    installedVersion,
    installedDate,
    availableVersion: snapshot.snapshotVersion,
    availableDate: snapshot.releaseDate,
    tileTemplate: snapshot.tileTemplate,
    checkedAt,
    hasMissingChunks: (region.missingTileCount ?? 0) > 0,
  };
}

export interface UpdateCheckResult {
  updatesMap: Record<string, RegionUpdateInfo>;
  checkedAt: number | null;
  online: boolean;
  snapshot: RemoteMapSnapshot | null;
}

/**
 * Checks all installed offline regions for newer map snapshots.
 * - Offline-first: returns persisted cached updates immediately with zero errors when offline.
 * - Never auto-downloads large region payloads; only stores update availability metadata.
 */
export async function checkInstalledRegionUpdates(
  installedRegions: DownloadedRegionRecord[],
  opts: {
    force?: boolean;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<UpdateCheckResult> {
  const cachedMap = loadRegionUpdatesMap();
  const cachedAt = loadUpdatesLastCheckedAt();

  // Prune any cached entries whose regions are no longer installed, superseded, or managed elsewhere (Librescoot/PMTiles)
  const eligibleById = new Map<string, DownloadedRegionRecord>();
  for (const r of installedRegions) {
    if (
      r.sourceType === 'pmtiles-file' ||
      r.sourceType === 'librescoot-mbtiles' ||
      r.supersededById ||
      r.isActiveSource === false
    ) {
      continue;
    }
    eligibleById.set(r.id, r);
  }
  const cleanedCached: Record<string, RegionUpdateInfo> = {};
  let pruned = false;
  for (const [id, info] of Object.entries(cachedMap)) {
    if (eligibleById.has(id)) {
      cleanedCached[id] = info;
    } else {
      pruned = true;
    }
  }
  if (pruned) {
    saveRegionUpdatesMap(cleanedCached);
  }

  if (installedRegions.length === 0) {
    saveRegionUpdatesMap({});
    return { updatesMap: {}, checkedAt: cachedAt, online: typeof navigator === 'undefined' ? true : navigator.onLine, snapshot: null };
  }

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  if (!isOnline) {
    return { updatesMap: cleanedCached, checkedAt: cachedAt, online: false, snapshot: null };
  }

  if (
    !opts.force &&
    cachedAt &&
    Date.now() - cachedAt < UPDATE_CHECK_INTERVAL_MS
  ) {
    return { updatesMap: cleanedCached, checkedAt: cachedAt, online: true, snapshot: null };
  }

  const snapshot = await fetchRemoteMapSnapshot(opts.signal, opts.fetchImpl);
  if (!snapshot) {
    return { updatesMap: cleanedCached, checkedAt: cachedAt, online: false, snapshot: null };
  }

  const now = Date.now();
  const nextMap: Record<string, RegionUpdateInfo> = {};
  for (const reg of installedRegions) {
    const info = compareRegionWithSnapshot(reg, snapshot, now);
    if (info) {
      nextMap[reg.id] = info;
    }
  }

  saveRegionUpdatesMap(nextMap);
  saveUpdatesLastCheckedAt(now);

  return {
    updatesMap: nextMap,
    checkedAt: now,
    online: true,
    snapshot,
  };
}

/** Formats an ISO date string (`YYYY-MM-DD`) or epoch timestamp for UI display */
export function formatMapDate(
  value: string | number | undefined,
  lang: SupportedLanguage
): string {
  if (!value) return '—';
  const date =
    typeof value === 'number'
      ? new Date(value)
      : new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(date.getTime())) return String(value);

  const locale =
    lang === 'ar' ? 'ar' : lang === 'de' ? 'de-DE' : lang === 'tr' ? 'tr-TR' : 'en-GB';
  try {
    return date.toLocaleDateString(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}
