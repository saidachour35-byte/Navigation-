import type { GeoPoint, PlaceResult } from '../../types/navigation';
import type { LocalMbtilesIntegrityReport, LocalMbtilesSummary } from './localMbtilesWorker';

export type { LocalMbtilesIntegrityReport, LocalMbtilesSummary };

interface PendingCall {
  resolve: (value: any) => void;
  reject: (reason?: any) => void;
  onProgress?: (progress: { writtenBytes: number; totalBytes: number }) => void;
}

let worker: Worker | null = null;
let callSeq = 1;
const pending = new Map<number, PendingCall>();
let cachedList: LocalMbtilesSummary[] | null = null;

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!worker) {
    worker = new Worker(new URL('./localMbtilesWorker.ts', import.meta.url), {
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
        call.reject(new Error(msg.error || 'Local MBTiles worker error'));
      }
    };
    worker.onerror = (err) => {
      const error = new Error(err.message || 'Local MBTiles worker crashed');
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

export async function importLocalMbtilesFromResumable(params: {
  regionId: string;
  source: 'opfs' | 'idb-chunks';
  fileName: string;
  pkgKey: string;
  chunkCount: number;
  totalBytes: number;
  deleteStagingAfter?: boolean;
  onProgress?: (writtenBytes: number, totalBytes: number) => void;
}): Promise<LocalMbtilesSummary> {
  const summary = await invoke<LocalMbtilesSummary>(
    'import',
    {
      regionId: params.regionId,
      source: params.source,
      fileName: params.fileName,
      pkgKey: params.pkgKey,
      chunkCount: params.chunkCount,
      totalBytes: params.totalBytes,
      deleteStagingAfter: params.deleteStagingAfter ?? true,
    },
    params.onProgress ? (p) => params.onProgress?.(p.writtenBytes, p.totalBytes) : undefined
  );
  cachedList = null;
  return summary;
}

export async function listLocalMbtilesDatabases(forceRefresh = false): Promise<LocalMbtilesSummary[]> {
  if (!forceRefresh && cachedList) return cachedList;
  try {
    const list = await invoke<LocalMbtilesSummary[]>('list');
    cachedList = list;
    return list;
  } catch {
    return [];
  }
}

export async function getLocalMbtilesTile(
  regionId: string,
  z: number,
  x: number,
  y: number
): Promise<ArrayBuffer | null> {
  try {
    return await invoke<ArrayBuffer | null>('getTile', { regionId, z, x, y });
  } catch {
    return null;
  }
}

export async function searchLocalMbtilesAddresses(params: {
  query: string;
  near?: GeoPoint | null;
  limit?: number;
  activeRegionIds?: string[];
}): Promise<{ results: PlaceResult[]; dbCount: number; streetsTotal: number; placesTotal: number }> {
  try {
    return await invoke<{ results: PlaceResult[]; dbCount: number; streetsTotal: number; placesTotal: number }>(
      'search',
      params
    );
  } catch (err) {
    console.warn('[LocalMBTiles] address search failed:', err);
    return { results: [], dbCount: 0, streetsTotal: 0, placesTotal: 0 };
  }
}

export async function verifyLocalMbtilesIntegrity(regionId: string): Promise<LocalMbtilesIntegrityReport> {
  return invoke<LocalMbtilesIntegrityReport>('verify', { regionId });
}

export async function deleteLocalMbtilesDatabase(regionId: string): Promise<boolean> {
  cachedList = null;
  try {
    return await invoke<boolean>('delete', { regionId });
  } catch {
    return false;
  }
}
