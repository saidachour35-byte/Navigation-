import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';
import { GeoPoint } from '../../types/navigation';
import { bearingDegrees, haversineMeters } from '../../utils/geo';

export interface GpsFix {
  position: GeoPoint;
  heading: number;
  speedKmh: number;
  accuracyMeters: number | null;
  timestamp: number;
}

export interface GpsWatchHandle {
  stop: () => void;
}

/**
 * Unified real GPS watcher:
 * - On native Android Capacitor APK: uses `@capacitor/geolocation` with checkPermissions -> requestPermissions,
 *   high-accuracy watch + fast cold-start fallback for car head units.
 * - In browser preview / mobile web: uses `navigator.geolocation`.
 * Filters wildly inaccurate fixes & stationary GPS drift to prevent car marker jumps.
 */
export async function startGpsWatch(
  onFix: (fix: GpsFix) => void,
  onError: (message: string, code: 'denied' | 'unavailable') => void
): Promise<GpsWatchHandle> {
  let prevPoint: GeoPoint | null = null;
  let lastHeading = 0;
  let lastAccuracy = Infinity;
  let stopped = false;

  const processCoords = (
    lat: number,
    lon: number,
    rawHeading: number | null | undefined,
    rawSpeedMps: number | null | undefined,
    accuracy: number | null | undefined,
    timestamp: number
  ) => {
    if (stopped) return;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return;

    const acc = typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy > 0 ? accuracy : null;
    // Reject wild cell-tower outlier jumps once we already have a decent GPS lock
    if (prevPoint && acc !== null && acc > 150 && lastAccuracy < 60) {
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
        // Gentle blend if accuracy is mediocre to prevent sudden visual jumps
        if (acc !== null && acc > 35 && moved > 5 && moved < 60) {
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

    onFix({
      position: outPoint,
      heading,
      speedKmh,
      accuracyMeters: acc,
      timestamp: timestamp || Date.now(),
    });
  };

  if (Capacitor.isNativePlatform()) {
    try {
      const perm = await Geolocation.checkPermissions();
      let locStatus = perm.location;
      if (locStatus !== 'granted' && perm.coarseLocation !== 'granted') {
        const req = await Geolocation.requestPermissions({ permissions: ['location', 'coarseLocation'] });
        locStatus = req.location;
        if (locStatus !== 'granted' && req.coarseLocation !== 'granted') {
          onError('Location permission denied', 'denied');
          return { stop: () => {} };
        }
      }

      // Trigger fast initial fix (helps Android car head units lock faster before continuous watch settles)
      void Geolocation.getCurrentPosition({
        enableHighAccuracy: true,
        timeout: 8000,
        maximumAge: 15000,
      })
        .then((pos) => {
          if (pos && !stopped) {
            processCoords(
              pos.coords.latitude,
              pos.coords.longitude,
              pos.coords.heading,
              pos.coords.speed,
              pos.coords.accuracy,
              pos.timestamp
            );
          }
        })
        .catch(() => {
          // Non-fatal; fallback to balanced initial fix if high accuracy timed out indoors
          void Geolocation.getCurrentPosition({
            enableHighAccuracy: false,
            timeout: 8000,
            maximumAge: 30000,
          })
            .then((pos) => {
              if (pos && !stopped && !prevPoint) {
                processCoords(
                  pos.coords.latitude,
                  pos.coords.longitude,
                  pos.coords.heading,
                  pos.coords.speed,
                  pos.coords.accuracy,
                  pos.timestamp
                );
              }
            })
            .catch(() => {});
        });

      const watchId = await Geolocation.watchPosition(
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 1000 },
        (pos, err) => {
          if (stopped) return;
          if (err) {
            const msg = (err.message || '').toLowerCase();
            const isDenied = msg.includes('denied') || msg.includes('permission');
            onError(err.message || 'GPS error', isDenied ? 'denied' : 'unavailable');
            return;
          }
          if (pos) {
            processCoords(
              pos.coords.latitude,
              pos.coords.longitude,
              pos.coords.heading,
              pos.coords.speed,
              pos.coords.accuracy,
              pos.timestamp
            );
          }
        }
      );
      return {
        stop: () => {
          stopped = true;
          void Geolocation.clearWatch({ id: watchId }).catch(() => {});
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'GPS unavailable';
      const lower = msg.toLowerCase();
      onError(msg, lower.includes('denied') || lower.includes('permission') ? 'denied' : 'unavailable');
      return { stop: () => {} };
    }
  }

  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    onError('Geolocation API unavailable', 'unavailable');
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
        pos.timestamp
      );
    },
    (err) => {
      onError(err.message || 'GPS unavailable', err.code === 1 ? 'denied' : 'unavailable');
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 }
  );

  return {
    stop: () => {
      stopped = true;
      navigator.geolocation.clearWatch(watchId);
    },
  };
}
