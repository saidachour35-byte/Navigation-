import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';
import { GeoPoint } from '../../types/navigation';
import { bearingDegrees, haversineMeters } from '../../utils/geo';

export type GpsFixSource =
  | 'capacitor-high'
  | 'capacitor-balanced'
  | 'capacitor-watch'
  | 'browser-single'
  | 'browser-watch';

export interface GpsFix {
  position: GeoPoint;
  heading: number;
  speedKmh: number;
  accuracyMeters: number | null;
  timestamp: number;
  source: GpsFixSource;
}

export interface GpsWatchHandle {
  stop: () => void;
}

const LAST_GPS_STORAGE_KEY = 'achour_last_gps_v1';

function buildFixFromCoords(
  lat: number,
  lon: number,
  rawHeading: number | null | undefined,
  rawSpeedMps: number | null | undefined,
  accuracy: number | null | undefined,
  timestamp: number | undefined,
  source: GpsFixSource
): GpsFix | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const ts = timestamp || Date.now();
  const acc = typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy > 0 ? accuracy : null;
  return {
    position: { lat, lon },
    heading:
      typeof rawHeading === 'number' && Number.isFinite(rawHeading) && rawHeading >= 0 && rawHeading < 360
        ? rawHeading
        : 0,
    speedKmh:
      typeof rawSpeedMps === 'number' && Number.isFinite(rawSpeedMps) && rawSpeedMps > 0.35
        ? Math.round(rawSpeedMps * 3.6)
        : 0,
    accuracyMeters: acc,
    timestamp: ts,
    source,
  };
}

function logGpsFix(fix: GpsFix): void {
  const ageMs = Math.max(0, Date.now() - fix.timestamp);
  console.info('[GPS] Fix:', {
    source: fix.source,
    timestamp: new Date(fix.timestamp).toISOString(),
    ageMs,
    accuracy: fix.accuracyMeters !== null ? Math.round(fix.accuracyMeters) : null,
    lat: Number(fix.position.lat.toFixed(6)),
    lon: Number(fix.position.lon.toFixed(6)),
    speedKmh: fix.speedKmh,
    heading: Math.round(fix.heading),
  });
}

/**
 * Safely reads the last persisted real GPS fix from localStorage as an
 * offline cold-start fallback when satellites are still locking.
 */
export function getLastKnownCachedPosition(): GeoPoint | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_GPS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GeoPoint>;
    if (
      typeof parsed.lat === 'number' &&
      typeof parsed.lon === 'number' &&
      Number.isFinite(parsed.lat) &&
      Number.isFinite(parsed.lon) &&
      Math.abs(parsed.lat) <= 90 &&
      Math.abs(parsed.lon) <= 180
    ) {
      return { lat: parsed.lat, lon: parsed.lon };
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

/**
 * Requests a single real GPS fix explicitly via `@capacitor/geolocation` on native Android
 * (running balanced + high-accuracy concurrently so cold-start car head units lock fast),
 * falling back to `navigator.geolocation` on web.
 * Works completely offline without requiring internet or Airplane Mode.
 */
export async function getSingleGpsFix(timeoutMs = 7000): Promise<GpsFix | null> {
  if (Capacitor.isNativePlatform()) {
    try {
      const perm = await Geolocation.checkPermissions();
      let locStatus = perm.location;
      if (locStatus !== 'granted' && perm.coarseLocation !== 'granted') {
        const req = await Geolocation.requestPermissions({
          permissions: ['location', 'coarseLocation'],
        });
        locStatus = req.location;
        if (locStatus !== 'granted' && req.coarseLocation !== 'granted') {
          console.warn('[GPS] Permission denied during getSingleGpsFix');
          return null;
        }
      }

      const raceAttempt = (
        enableHighAccuracy: boolean,
        timeout: number,
        maximumAge: number,
        source: GpsFixSource
      ): Promise<GpsFix> =>
        Geolocation.getCurrentPosition({ enableHighAccuracy, timeout, maximumAge }).then((pos) => {
          const fix = pos?.coords
            ? buildFixFromCoords(
                pos.coords.latitude,
                pos.coords.longitude,
                pos.coords.heading,
                pos.coords.speed,
                pos.coords.accuracy,
                pos.timestamp,
                source
              )
            : null;
          if (!fix) throw new Error('Invalid coordinates');
          return fix;
        });

      const results = await Promise.any([
        raceAttempt(true, timeoutMs, 10000, 'capacitor-high'),
        raceAttempt(false, Math.min(4000, timeoutMs), 60000, 'capacitor-balanced'),
      ]).catch(() => null);

      if (results) {
        logGpsFix(results);
        return results;
      }
    } catch {
      return null;
    }
    return null;
  }

  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return null;
  }

  return await new Promise<GpsFix | null>((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!pos?.coords) {
          resolve(null);
          return;
        }
        const fix = buildFixFromCoords(
          pos.coords.latitude,
          pos.coords.longitude,
          pos.coords.heading,
          pos.coords.speed,
          pos.coords.accuracy,
          pos.timestamp,
          'browser-single'
        );
        if (fix) logGpsFix(fix);
        resolve(fix);
      },
      () => resolve(null),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 15000 }
    );
  });
}

/**
 * Unified real GPS watcher:
 * - On native Android Capacitor APK: uses `@capacitor/geolocation` explicitly with
 *   checkPermissions -> requestPermissions, parallel fast balanced + high-accuracy initial
 *   fixes, and a continuous `watchPosition` that NEVER stops or emits "No GPS" on transient
 *   offline/tunnel/timeout errors.
 * - In browser preview / mobile web: uses `navigator.geolocation`.
 */
export async function startGpsWatch(
  onFix: (fix: GpsFix) => void,
  onError: (message: string, code: 'denied' | 'unavailable') => void,
  reason = 'mount'
): Promise<GpsWatchHandle> {
  const platform = Capacitor.isNativePlatform() ? 'capacitor-native' : 'web';
  console.info('[GPS] Start/Restart watch:', { platform, reason });

  let prevPoint: GeoPoint | null = null;
  let lastHeading = 0;
    let lastAccuracy = Infinity;
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryHandle: GpsWatchHandle | null = null;

  const processCoords = (
    lat: number,
    lon: number,
    rawHeading: number | null | undefined,
    rawSpeedMps: number | null | undefined,
    accuracy: number | null | undefined,
    timestamp: number,
    source: GpsFixSource
  ) => {
    if (stopped) return;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return;

    const acc = typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy > 0 ? accuracy : null;
    // Only reject extreme tower outlier jumps (>500m) when we already have a tight GNSS lock (<35m)
    if (prevPoint && acc !== null && acc > 500 && lastAccuracy < 35) {
      console.info('[GPS] Dropped extreme outlier:', {
        source,
        accuracy: Math.round(acc),
        lastAccuracy: Math.round(lastAccuracy),
      });
      return;
    }

    const curr: GeoPoint = { lat, lon };
    const speedKmh =
      typeof rawSpeedMps === 'number' && Number.isFinite(rawSpeedMps) && rawSpeedMps > 0.35
        ? Math.round(rawSpeedMps * 3.6)
        : 0;

    let outPoint = curr;
    let heading =
      typeof rawHeading === 'number' && Number.isFinite(rawHeading) && rawHeading >= 0 && rawHeading < 360
        ? rawHeading
        : lastHeading;

    if (prevPoint) {
      const moved = haversineMeters(prevPoint, curr);
      // Suppress stationary GPS jitter (< 1.8m while stopped)
      if (moved < 1.8 && speedKmh < 2 && acc !== null && acc > 10) {
        outPoint = prevPoint;
      } else {
        // Gentle blend for mediocre/intermittent fixes (80-250m) instead of discarding them
        if (acc !== null && acc > 80 && acc <= 250 && moved > 5) {
          outPoint = {
            lat: prevPoint.lat + (curr.lat - prevPoint.lat) * 0.45,
            lon: prevPoint.lon + (curr.lon - prevPoint.lon) * 0.45,
          };
        } else if (acc !== null && acc > 35 && moved > 5 && moved < 60) {
          outPoint = {
            lat: prevPoint.lat + (curr.lat - prevPoint.lat) * 0.55,
            lon: prevPoint.lon + (curr.lon - prevPoint.lon) * 0.55,
          };
        }
        if (moved >= 2.5) {
          if (
            !Number.isFinite(rawHeading ?? NaN) ||
            (rawHeading ?? -1) < 0 ||
            (rawSpeedMps ?? 0) < 0.8
          ) {
            heading = bearingDegrees(prevPoint, outPoint);
          }
          prevPoint = outPoint;
        }
      }
    } else {
      prevPoint = curr;
    }

    if (acc !== null) {
      lastAccuracy = Math.min(acc, lastAccuracy * 1.15);
    }
    lastHeading = heading;

    const fix: GpsFix = {
      position: outPoint,
      heading,
      speedKmh,
      accuracyMeters: acc,
      timestamp: timestamp || Date.now(),
      source,
    };
    logGpsFix(fix);
    onFix(fix);
  };

  if (Capacitor.isNativePlatform()) {
    try {
      const perm = await Geolocation.checkPermissions();
      let locStatus = perm.location;
      if (locStatus !== 'granted' && perm.coarseLocation !== 'granted') {
        const req = await Geolocation.requestPermissions({ permissions: ['location', 'coarseLocation'] });
        locStatus = req.location;
        if (locStatus !== 'granted' && req.coarseLocation !== 'granted') {
          console.warn('[GPS] Permission denied by user on Capacitor native');
          onError('Location permission denied', 'denied');
          return { stop: () => {} };
        }
      }

      // Fire fast balanced/cached OS fix in parallel with high-accuracy GNSS so Android car
      // head units lock in <1s instead of waiting 10s sequentially.
      void Geolocation.getCurrentPosition({
        enableHighAccuracy: false,
        timeout: 4000,
        maximumAge: 60000,
      })
        .then((pos) => {
          if (pos && !stopped && !prevPoint) {
            processCoords(
              pos.coords.latitude,
              pos.coords.longitude,
              pos.coords.heading,
              pos.coords.speed,
              pos.coords.accuracy,
              pos.timestamp,
              'capacitor-balanced'
            );
          }
        })
        .catch((err) => {
          console.info('[GPS] Transient error (kept alive):', {
            source: 'capacitor-balanced',
            message: err instanceof Error ? err.message : String(err),
          });
        });

      void Geolocation.getCurrentPosition({
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 10000,
      })
        .then((pos) => {
          if (pos && !stopped) {
            processCoords(
              pos.coords.latitude,
              pos.coords.longitude,
              pos.coords.heading,
              pos.coords.speed,
              pos.coords.accuracy,
              pos.timestamp,
              'capacitor-high'
            );
          }
        })
        .catch((err) => {
          console.info('[GPS] Transient error (kept alive):', {
            source: 'capacitor-high',
            message: err instanceof Error ? err.message : String(err),
          });
        });

      const watchId = await Geolocation.watchPosition(
        { enableHighAccuracy: true, timeout: 25000, maximumAge: 2000 },
        (pos, err) => {
          if (stopped) return;
          if (err) {
            const msg = (err.message || '').toLowerCase();
            const isDenied = msg.includes('denied') || msg.includes('permission');
            if (isDenied) {
              console.warn('[GPS] Watch permission denied:', err.message);
              onError(err.message || 'GPS permission denied', 'denied');
              return;
            }
            // Never stop the watch or raise "No GPS" on transient offline/timeout errors
            console.info('[GPS] Transient error (kept alive):', {
              source: 'capacitor-watch',
              message: err.message || 'transient timeout',
              hasLock: Boolean(prevPoint),
            });
            if (!prevPoint) {
              void Geolocation.getCurrentPosition({
                enableHighAccuracy: false,
                timeout: 4000,
                maximumAge: 60000,
              })
                .then((fallbackPos) => {
                  if (fallbackPos && !stopped && !prevPoint) {
                    processCoords(
                      fallbackPos.coords.latitude,
                      fallbackPos.coords.longitude,
                      fallbackPos.coords.heading,
                      fallbackPos.coords.speed,
                      fallbackPos.coords.accuracy,
                      fallbackPos.timestamp,
                      'capacitor-balanced'
                    );
                  }
                })
                .catch(() => {});
            }
            return;
          }
          if (pos) {
            processCoords(
              pos.coords.latitude,
              pos.coords.longitude,
              pos.coords.heading,
              pos.coords.speed,
              pos.coords.accuracy,
              pos.timestamp,
              'capacitor-watch'
            );
          }
        }
      );
      return {
        stop: () => {
          console.info('[GPS] Watch stopped:', { platform, reason });
          stopped = true;
          void Geolocation.clearWatch({ id: watchId }).catch(() => {});
        },
      };
        } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lower = msg.toLowerCase();

      if (lower.includes('denied') || lower.includes('permission')) {
        onError(msg, 'denied');
        return { stop: () => {} };
      }

      if (!stopped) {
        retryTimer = setTimeout(async () => {
          if (stopped) return;

          const handle = await startGpsWatch(
            onFix,
            onError,
            `${reason}-retry`
          );

          if (stopped) {
            handle.stop();
          } else {
            retryHandle = handle;
          }
        }, 5000);
      }

      return {
        stop: () => {
          stopped = true;

          if (retryTimer !== null) {
            clearTimeout(retryTimer);
            retryTimer = null;
          }

          retryHandle?.stop();
          retryHandle = null;
        },
      };
    }

  } if (typeof navigator === 'undefined' || !navigator.geolocation) {
    console.info('[GPS] Geolocation API unavailable in this environment');
    return { stop: () => {} };
  }

  const watchId = navigator.geolocation.watchPosition(
    (pos) => {
      processCoords(
        pos.coords.latitude,
        pos.coords.longitude,
        pos.coords.heading,
        pos.coords.speed,
        pos.coords.accuracy,
        pos.timestamp,
        'browser-watch'
      );
    },
    (err) => {
      if (err.code === 1) {
        console.warn('[GPS] Browser watch permission denied:', err.message);
        onError(err.message || 'GPS permission denied', 'denied');
        return;
      }
      // Keep watch running silently on transient browser timeouts / unavailable errors
      console.info('[GPS] Transient error (kept alive):', {
        source: 'browser-watch',
        code: err.code,
        message: err.message || 'transient timeout',
        hasLock: Boolean(prevPoint),
      });
    },
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 25000 }
  );

  return {
    stop: () => {
      console.info('[GPS] Watch stopped:', { platform, reason });
      stopped = true;
      navigator.geolocation.clearWatch(watchId);
    },
  };
}
