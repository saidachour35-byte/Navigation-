import { StorageTarget } from '../../types/navigation';

export interface StorageEnvironmentInfo {
  isNativeCapacitor: boolean;
  supportsDirectoryPicker: boolean;
  selectedTarget: StorageTarget;
  externalFolderName: string | null;
}

const FOLDER_NAME_KEY = 'achour_external_folder_name';

export function isNativeCapacitorRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } };
  return Boolean(win.Capacitor?.isNativePlatform?.());
}

export function supportsBrowserDirectoryPicker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  );
}

export function getSavedExternalFolderName(): string | null {
  try {
    return localStorage.getItem(FOLDER_NAME_KEY);
  } catch {
    return null;
  }
}

/**
 * Prompts the user to pick an external folder (USB / SD card / local drive) when the browser
 * or WebView supports the File System Access API. Falls back gracefully with honest status.
 */
export async function pickExternalStorageDirectory(): Promise<{
  ok: boolean;
  folderName?: string;
  reason?: string;
}> {
  if (!supportsBrowserDirectoryPicker()) {
    return {
      ok: false,
      reason: isNativeCapacitorRuntime()
        ? 'Use Android SAF external storage directory in the native APK build.'
        : 'External folder picker requires Chromium desktop or Android APK (SAF).',
    };
  }
  try {
    const picker = (
      window as unknown as {
        showDirectoryPicker: (opts?: { mode?: string }) => Promise<{ name: string }>;
      }
    ).showDirectoryPicker;
    const handle = await picker({ mode: 'readwrite' });
    if (handle?.name) {
      try {
        localStorage.setItem(FOLDER_NAME_KEY, handle.name);
      } catch {
        // Ignore storage error
      }
      return { ok: true, folderName: handle.name };
    }
    return { ok: false, reason: 'No directory selected' };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, reason: 'cancelled' };
    }
    return { ok: false, reason: err instanceof Error ? err.message : 'Unable to open directory' };
  }
}

export function getStorageEnvironmentInfo(target: StorageTarget): StorageEnvironmentInfo {
  return {
    isNativeCapacitor: isNativeCapacitorRuntime(),
    supportsDirectoryPicker: supportsBrowserDirectoryPicker(),
    selectedTarget: target,
    externalFolderName: getSavedExternalFolderName(),
  };
}
