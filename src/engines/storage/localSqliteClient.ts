import type { GeoPoint, PlaceResult, PoiCategory, RouteOption, RoutingPreferences } from '../../types/navigation';
import type {
  LocalSqliteDbSummary,
  LocalSqliteIntegrityVerification,
  LocalSqliteRoutingVerification,
} from './localSqliteWorker';

export type {
  LocalSqliteDbSummary,
  LocalSqliteIntegrityVerification,
  LocalSqliteRoutingVerification,
};

interface PendingCall {
  resolve: (value: any) => void;
  reject: (reason?: any) => void;
  onProgress?: (progress: { writtenBytes: number; totalBytes: number }) => void;
}

let worker: Worker | null = null;
let callSeq = 1;
const pending = new Map<number, PendingCall>();
let cachedDbList: LocalSqliteDbSummary[] | null = null;

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!worker) {
    worker = new Worker(new URL('./localSqliteWorker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (
      event: MessageEvent<{
        id: number;
        ok?: boolean;
        result?: unknown;
        error?: string;
        progress?: { writtenBytes: number; totalBytes: number };
      }>
    ) => {
      const msg = event.data;
      const call = pending.get(msg.id);
      if (!call) return;
      if (msg.progress) {
        call.onProgress?.(msg.progress);
        return;
      }
      pending.delete(msg.id);
      if (msg.ok) {
        call.resolve(msg.result);
      } else {
        call.reject(new Error(msg.error || 'Local SQLite worker error'));
      }
    };
    worker.onerror = (err) => {
      const error = new Error(err.message || 'Local SQLite worker crashed');
      for (const call of pending.values()) {
        call.reject(error);
      }
      pending.clear();
      worker = null;
    };
  }
  return worker;
}

function invoke<T>(
  type: string,
  payload?: Record<string, unknown>,
  onProgress?: (progress: { writtenBytes: number; totalBytes: number }) => void
): Promise<T> {
  const w = getWorker();
  if (!w) {
    return Promise.reject(new Error('Web Workers are unavailable in this runtime.'));
  }
  const id = callSeq++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    w.postMessage({ id, type, payload });
  });
}

export async function importLocalSqliteFromResumable(params: {
  regionId: string;
  source: 'opfs' | 'idb-chunks';
  fileName: string;
  pkgKey: string;
  chunkCount: number;
  totalBytes: number;
  deleteStagingAfter?: boolean;
  onProgress?: (writtenBytes: number, totalBytes: number) => void;
}): Promise<LocalSqliteDbSummary> {
  const summary = await invoke<LocalSqliteDbSummary>(
    'import',
    {
      regionId: params.regionId,
      source: params.source,
      fileName: params.fileName,
      pkgKey: params.pkgKey,
      chunkCount: params.chunkCount,
      totalBytes: params.totalBytes,
      deleteStagingAfter: params.deleteStagingAfter ?? false,
    },
    params.onProgress ? (p) => params.onProgress?.(p.writtenBytes, p.totalBytes) : undefined
  );
  cachedDbList = null;
  return summary;
}

export async function listLocalSqliteDatabases(forceRefresh = false): Promise<LocalSqliteDbSummary[]> {
  if (!forceRefresh && cachedDbList) return cachedDbList;
  try {
    const list = await invoke<LocalSqliteDbSummary[]>('list');
    cachedDbList = list;
    return list;
  } catch {
    return [];
  }
}

export async function hasAnyLocalSqliteDatabase(): Promise<boolean> {
  const list = await listLocalSqliteDatabases();
  return list.length > 0;
}

export async function deleteLocalSqliteDatabase(regionId: string): Promise<boolean> {
  cachedDbList = null;
  try {
    return await invoke<boolean>('delete', { regionId });
  } catch {
    return false;
  }
}

export async function searchLocalSqlite(params: {
  query: string;
  category?: PoiCategory | 'all';
  near?: GeoPoint | null;
  limit?: number;
  activeRegionIds?: string[];
}): Promise<{ results: PlaceResult[]; dbCount: number; houseNumbersTotal: number }> {
  try {
    return await invoke<{ results: PlaceResult[]; dbCount: number; houseNumbersTotal: number }>('search', params);
  } catch (err) {
    console.warn('[LocalSQLite] search failed:', err);
    return { results: [], dbCount: 0, houseNumbersTotal: 0 };
  }
}

export async function computeLocalSqliteRoutes(
  origin: GeoPoint,
  destination: GeoPoint,
  preferences: RoutingPreferences,
  originHeading?: number,
  activeRegionIds?: string[]
): Promise<RouteOption[] | null> {
  try {
    return await invoke<RouteOption[] | null>('route', {
      origin,
      destination,
      preferences,
      originHeading,
      activeRegionIds,
    });
  } catch (err) {
    console.warn('[LocalSQLite] route failed:', err);
    return null;
  }
}

export async function verifyLocalSqliteRouting(regionId: string): Promise<LocalSqliteRoutingVerification> {
  return invoke<LocalSqliteRoutingVerification>('verifyRouting', { regionId });
}

export async function verifyLocalSqliteIntegrity(regionId: string): Promise<LocalSqliteIntegrityVerification> {
  return invoke<LocalSqliteIntegrityVerification>('verifySqlite', { regionId });
}
