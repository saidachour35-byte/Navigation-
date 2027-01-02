import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Compass,
  Flag,
  List,
  LocateFixed,
  MapPin,
  Mic,
  Navigation,
  Search,
  Square,
  X,
} from 'lucide-react';
import {
  ActiveDrawer,
  BBox,
  DownloadedRegionRecord,
  GeoPoint,
  GpsState,
  PlaceResult,
  RegionProgress,
  RegionUpdateInfo,
  RouteOption,
  RouteSpeedSpan,
  SpeedLimitSegment,
  StoredRoadGraph,
  SupportedLanguage,
  TrafficSignItem,
} from './types/navigation';
import { TRANSLATIONS } from './i18n/translations';
import { resolveQualityTier, useSettings } from './hooks/useSettings';
import { MapViewport, MapViewportHandle } from './components/MapViewport';
import { SearchDrawer } from './components/SearchDrawer';
import { RegionsDrawer } from './components/RegionsDrawer';
import { LibrescootMapsSection } from './components/LibrescootMapsSection';
import {
  LibrescootLiveRegion,
  fetchLibrescootCatalog,
} from './engines/storage/librescootCatalog';
import {
  checkLibrescootUpdates,
  deleteLibrescootRegion,
  downloadAndInstallLibrescootRegion,
} from './engines/storage/librescootClient';
import { SettingsDrawer } from './components/SettingsDrawer';
import { RouteStepsDrawer } from './components/RouteStepsDrawer';
import { HighwaySignBanner } from './components/HighwaySignBanner';
import { AutobahnExitSplitPanel } from './components/AutobahnExitSplitPanel';
import { VoiceSearchCard, VoiceSearchPhase } from './components/VoiceSearchModal';
import { OFFICIAL_LOGO_URL, SplashScreen } from './components/SplashScreen';
import { resolveEffectiveVehicleIcon } from './components/VehicleIcons';
import {
  deleteRegionComplete,
  getAllDownloadCursors,
  getAllRegions,
  getAllRoadGraphs,
  getAllSpeedSegments,
  getAllStoredPlaces,
  getAllTrafficSigns,
  getDownloadCursor,
  getStorageEstimate,
  loadRegionUpdatesMap,
  loadUpdatesLastCheckedAt,
  mergeLiveSpeedSegments,
  saveTrafficSignsForRegion,
  verifyRegionIntegrity,
} from './engines/storage/offlineDb';
import {
  checkInstalledRegionUpdates,
  UPDATE_CHECK_INTERVAL_MS,
} from './engines/storage/mapUpdater';
import { getCatalogRegionById } from './engines/storage/regionsCatalog';
import {
  alignAndMergeSignsWithRoute,
  buildCorridorBBox,
  buildRouteTrafficSigns,
  extractSpeedSignsFromRoadGraph,
  fetchOverpassTrafficSigns,
} from './engines/signs/trafficSignEngine';
import {
  createSpeedLimitStabilizer,
  extractSpeedSegmentsFromLocalPmtilesNear,
  fetchOverpassSpeedSegments,
  fetchValhallaFreeDriveMatch,
  fetchValhallaRouteSpeedSpans,
  resolveLiveSpeedLimit,
} from './engines/signs/speedLimitEngine';
import {
  fetchOverpassPois,
  MapPoiFeature,
  storedPlacesToMapPois,
} from './engines/pois/poiEngine';
import {
  fetchOverpassBuildings,
  OsmBuildingFeature,
} from './engines/map/buildings3D';
import {
  clearPartialDownloadCache,
  downloadOfflineRegionBundle,
  importLocalPmtilesFile,
  pauseRegionDownload,
  repairMissingRegionChunks,
  updateInstalledRegionAtomically,
} from './engines/storage/regionDownloader';
import {
  subscribeLocalPmtilesChange,
  unregisterLocalPmtilesArchive,
} from './engines/storage/tileProtocol';
import {
  activatePersistedServerPmtiles,
  clearActiveExtractJobId,
  deleteResumableDownload,
  downloadAndActivateRegionalPackage,
  findReadyServerPackage,
  getActiveServerExtractionJobForRegion,
  getAllResumableDownloadStates,
  getSavedActiveExtractJobId,
  getServerExtractionJob,
  listSavedActiveExtractJobs,
  pollServerExtractionJob,
  startServerExtractionJob,
} from './engines/storage/serverPackageClient';
import { deleteLocalSqliteDatabase } from './engines/storage/localSqliteClient';
import { computeRoutes } from './engines/routing/routingEngine';
import { GpsWatchHandle, getSingleGpsFix, startGpsWatch } from './engines/navigation/gpsTracker';
import {
  announceManeuver,
  announceReroute,
  speakTextWithStatus,
  stopSpeaking,
  unlockAudioPlayback,
} from './engines/voice/voiceSystem';
import {
  extractVoiceSearchQuery,
  parseYesNoResponse,
  speakAndWait,
  startVoiceListening,
  VoiceListenHandle,
} from './engines/voice/voiceSearch';
import { searchPlaces } from './engines/search/searchEngine';
import {
  closestPointOnRoute,
  distanceAlongRouteMeters,
  formatDistance,
  formatDuration,
  formatEta,
  haversineMeters,
  lonLatToTile,
} from './utils/geo';

const FALLBACK_CAR_POSITION = { lat: 50.938, lon: 6.957 };

export default function App() {
  const { settings, effectiveTheme, updateSettings } = useSettings();
  const t = TRANSLATIONS[settings.language];
  const mapRef = useRef<MapViewportHandle | null>(null);

  const [showSplash, setShowSplash] = useState(true);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [drawer, setDrawer] = useState<ActiveDrawer>('none');
  const [bearing, setBearing] = useState(0);
  const [pitch, setPitch] = useState(settings.map.defaultPitch);
  const [followCar, setFollowCar] = useState(false);
  const [manualZoomActive, setManualZoomActive] = useState(false);

  // Offline regions & update tracking state
  const [installedRegions, setInstalledRegions] = useState<DownloadedRegionRecord[]>([]);
  const [progressMap, setProgressMap] = useState<Record<string, RegionProgress>>({});
  const [updatesMap, setUpdatesMap] = useState<Record<string, RegionUpdateInfo>>(() =>
    loadRegionUpdatesMap()
  );
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(() =>
    loadUpdatesLastCheckedAt()
  );
  const [storage, setStorage] = useState<{ usedBytes: number; quotaBytes: number }>({
    usedBytes: 0,
    quotaBytes: 0,
  });
  const downloadMetaRef = useRef<
    Map<
      string,
      {
        name: string;
        bbox: BBox;
        center: [number, number];
        version: string;
        zoomRange: [number, number];
        sourceType: 'osm-bundle' | 'custom-area';
        regionTier?: 'country' | 'state' | 'custom';
      }
    >
  >(new Map());
  const serverDownloadAbortRef = useRef<Map<string, AbortController>>(new Map());
  const serverPackagesHydratedRef = useRef(false);
  const librescootAbortRef = useRef<Map<string, AbortController>>(new Map());
  const [librescootRegions, setLibrescootRegions] = useState<LibrescootLiveRegion[]>([]);
  const [librescootReleaseTag, setLibrescootReleaseTag] = useState<string | null>(null);
  const [librescootLoading, setLibrescootLoading] = useState(false);
  const [librescootError, setLibrescootError] = useState<string | null>(null);
  const [librescootUpdatesMap, setLibrescootUpdatesMap] = useState<
    Record<string, { availableTag: string; availableDate: string; fileSizeBytes: number | null }>
  >({});

  // Only count updates that belong to active, visible installed records (never phantom/superseded/cross-engine IDs)
  const activeLegacyUpdatesMap = useMemo(() => {
    const eligible = new Set(
      installedRegions
        .filter(
          (r) =>
            r.sourceType !== 'pmtiles-file' &&
            r.sourceType !== 'librescoot-mbtiles' &&
            !r.supersededById &&
            r.isActiveSource !== false
        )
        .map((r) => r.id)
    );
    const out: Record<string, RegionUpdateInfo> = {};
    for (const [id, info] of Object.entries(updatesMap)) {
      if (eligible.has(id)) out[id] = info;
    }
    return out;
  }, [installedRegions, updatesMap]);

  const totalAvailableUpdatesCount = useMemo(() => {
    const installedLibrescootIds = new Set(
      installedRegions
        .filter((r) => r.sourceType === 'librescoot-mbtiles' && !r.supersededById && r.isActiveSource !== false)
        .map((r) => r.id)
    );
    let lsCount = 0;
    for (const id of Object.keys(librescootUpdatesMap)) {
      if (installedLibrescootIds.has(id)) lsCount++;
    }
    return Object.keys(activeLegacyUpdatesMap).length + lsCount;
  }, [installedRegions, activeLegacyUpdatesMap, librescootUpdatesMap]);

  // Search selection & routing state
  const [selectedPlace, setSelectedPlace] = useState<PlaceResult | null>(null);
  const [routes, setRoutes] = useState<RouteOption[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);

  // Persist last known real GPS anchor so the selected 3D vehicle is always visible immediately on launch
  const [standbyPosition, setStandbyPosition] = useState<GeoPoint | null>(() => {
    try {
      const raw = localStorage.getItem('achour_last_gps_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<GeoPoint>;
        if (typeof parsed.lat === 'number' && typeof parsed.lon === 'number') {
          if (Math.abs(parsed.lat - 50.938) < 0.005 && Math.abs(parsed.lon - 6.957) < 0.005) {
            return null; // Reject legacy default
          }
          return { lat: parsed.lat, lon: parsed.lon };
        }
      }
    } catch {
      // Ignore storage read failure
    }
    return null;
  });
  const [viewportCenter, setViewportCenter] = useState<GeoPoint>(() => standbyPosition ?? { lat: 50.938, lon: 6.957 });

  // GPS & navigation state
  const [gps, setGps] = useState<GpsState>({
    active: false,
    isSimulated: false,
    position: null,
    heading: 0,
    speedKmh: 0,
    accuracyMeters: null,
    timestamp: null,
    permissionError: null,
  });
  const gpsHandleRef = useRef<GpsWatchHandle | null>(null);
  const gpsExplicitRequestRef = useRef<boolean>(false);
  const initialGpsCenteredRef = useRef<boolean>(false);
  const initialStandbyRef = useRef<GeoPoint | null>(standbyPosition);
  const defaultPitchRef = useRef<number>(settings.map.defaultPitch);
  defaultPitchRef.current = settings.map.defaultPitch;
  const latestVoiceRef = useRef(settings.voice);
  latestVoiceRef.current = settings.voice;
  const gpsCopyRef = useRef({ denied: t.gpsDenied, unavailable: t.gpsUnavailable });
  gpsCopyRef.current = { denied: t.gpsDenied, unavailable: t.gpsUnavailable };
  const [isNavigating, setIsNavigating] = useState(false);
  const isNavigatingRef = useRef<boolean>(false);
  isNavigatingRef.current = isNavigating;
  const [isRerouting, setIsRerouting] = useState(false);
  const [hasArrived, setHasArrived] = useState(false);
  const [currentManeuverIndex, setCurrentManeuverIndex] = useState(0);
  const [distanceToNextTurn, setDistanceToNextTurn] = useState(0);
  const [remainingDist, setRemainingDist] = useState(0);
  const [remainingSec, setRemainingSec] = useState(0);
  const announcedStepRef = useRef<Map<string, Set<number>>>(new Map());
  const lastRerouteRef = useRef<number>(0);
  const routeOriginWasFallbackRef = useRef<boolean>(false);
  const routeRequestSeqRef = useRef<number>(0);
  const lastSelectedQueryRef = useRef<string | null>(null);

  // Voice Search state & refs
  const [voicePhase, setVoicePhase] = useState<VoiceSearchPhase>('idle');
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceInjectedQuery, setVoiceInjectedQuery] = useState<{ text: string; seq: number } | null>(null);
  const [voiceTargetPlace, setVoiceTargetPlace] = useState<PlaceResult | null>(null);
  const voiceListenRef = useRef<VoiceListenHandle | null>(null);
  const voiceSessionRef = useRef<number>(0);
  const voiceRoutePromiseRef = useRef<Promise<RouteOption | null> | null>(null);
  const voiceResolvedRouteRef = useRef<RouteOption | null>(null);

  // Real 3D OSM Traffic Signs (offline IndexedDB + live Overpass corridor cache)
  const [osmTrafficSigns, setOsmTrafficSigns] = useState<TrafficSignItem[]>([]);
  const lastSignFetchKeyRef = useRef<string>('');
  const signFetchAbortRef = useRef<AbortController | null>(null);

  // Real Speed Limits (Valhalla trace_attributes + Overpass ways + offline segments/graphs/PMTiles)
  const [speedSegments, setSpeedSegments] = useState<SpeedLimitSegment[]>([]);
  const [roadGraphs, setRoadGraphs] = useState<StoredRoadGraph[]>([]);
  const [routeSpeedSpansMap, setRouteSpeedSpansMap] = useState<Record<string, RouteSpeedSpan[]>>({});
  const [liveRouteSegmentIndex, setLiveRouteSegmentIndex] = useState<number | null>(null);
  const [liveRouteOffDist, setLiveRouteOffDist] = useState<number | null>(null);
  const speedLimitStabilizerRef = useRef(createSpeedLimitStabilizer());
  const speedFetchAbortRef = useRef<AbortController | null>(null);
  const lastSpeedFetchKeyRef = useRef<string>('');
  const lastValhallaRouteKeyRef = useRef<string>('');
  const valhallaFreeDriveAbortRef = useRef<AbortController | null>(null);
  const lastValhallaFreeDriveAtRef = useRef<number>(0);
  const freeDriveTrailRef = useRef<{ lat: number; lon: number; ts: number }[]>([]);
  const lastPmtilesSpeedTileKeyRef = useRef<string>('');
  const [localPmtilesTick, setLocalPmtilesTick] = useState(0);

  // Real OSM & offline POIs (fuel stations, shops, restaurants, named buildings)
  const [osmPois, setOsmPois] = useState<MapPoiFeature[]>([]);
  const [offlinePois, setOfflinePois] = useState<MapPoiFeature[]>([]);
  const [inspectedPoi, setInspectedPoi] = useState<PlaceResult | null>(null);
  const lastPoiFetchKeyRef = useRef<string>('');
  const poiFetchAbortRef = useRef<AbortController | null>(null);

  // Real OSM 3D Buildings (height, building:levels, roof:levels, roof:shape, colours)
  const [osmBuildings, setOsmBuildings] = useState<OsmBuildingFeature[]>([]);
  const lastBldgFetchKeyRef = useRef<string>('');
  const bldgFetchAbortRef = useRef<AbortController | null>(null);

  const selectedRoute = useMemo(
    () => routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null,
    [routes, selectedRouteId]
  );

  const refreshRegions = useCallback(async () => {
    try {
      const [regs, est, cursors] = await Promise.all([
        getAllRegions(),
        getStorageEstimate(),
        getAllDownloadCursors(),
      ]);
      setInstalledRegions(regs);
      setStorage(est);

      const installedIds = new Set(regs.map((r) => r.id));
      const unfinishedCursors = cursors.filter(
        (c) =>
          (c.isUpdate && installedIds.has(c.regionId.replace(/^update:/, ''))) ||
          (!c.isUpdate && !installedIds.has(c.regionId))
      );
      if (unfinishedCursors.length > 0) {
        for (const c of unfinishedCursors) {
          if (c.meta && !downloadMetaRef.current.has(c.regionId)) {
            downloadMetaRef.current.set(c.regionId, c.meta);
          }
        }
        setProgressMap((prev) => {
          const next = { ...prev };
          for (const c of unfinishedCursors) {
            const uiRegionId = c.isUpdate ? c.regionId.replace(/^update:/, '') : c.regionId;
            const existing = next[uiRegionId];
            if (existing && (existing.status === 'downloading' || existing.status === 'verifying')) {
              continue;
            }
            const plannedLen = Math.max(c.plannedTileKeys?.length ?? 0, c.completedTileKeys.length);
            const pct =
              c.progress ??
              (plannedLen > 0
                ? Math.min(92, Math.round((c.completedTileKeys.length / plannedLen) * 88))
                : 0);
            next[uiRegionId] = {
              regionId: uiRegionId,
              status: c.status === 'error' ? 'error' : 'paused',
              phase: c.phase ?? 'tiles',
              progress: pct,
              downloadedBytes: c.downloadedBytes,
              totalEstimateBytes: c.downloadedBytes,
              tileDone: c.completedTileKeys.length,
              tileTotal: plannedLen,
              isUpdate: Boolean(c.isUpdate),
              ...(c.lastError ? { error: c.lastError } : {}),
            };
          }
          return next;
        });
      }

      // Hydrate resumable server-package downloads (PMTiles + SQLite) & reactivate persisted PMTiles after restart
      const resumableStates = await getAllResumableDownloadStates();
      if (resumableStates.length > 0) {
        const byRegion = new Map<string, { pm?: typeof resumableStates[number]; sq?: typeof resumableStates[number] }>();
        for (const st of resumableStates) {
          const entry = byRegion.get(st.regionId) ?? {};
          if (st.kind === 'pmtiles') entry.pm = st;
          else entry.sq = st;
          byRegion.set(st.regionId, entry);
        }

        if (!serverPackagesHydratedRef.current) {
          serverPackagesHydratedRef.current = true;
          for (const [rid, pair] of byRegion.entries()) {
            if (pair.pm?.status === 'completed' && installedIds.has(rid)) {
              void activatePersistedServerPmtiles(rid).catch(() => undefined);
            }
          }
        }

        setProgressMap((prev) => {
          const next = { ...prev };
          for (const [rid, pair] of byRegion.entries()) {
            if (installedIds.has(rid)) continue;
            const existing = next[rid];
            if (existing && (existing.status === 'downloading' || existing.status === 'verifying')) {
              continue;
            }
            const pmDone = pair.pm?.downloadedBytes ?? 0;
            const pmTot = pair.pm?.totalBytes ?? 0;
            const sqDone = pair.sq?.downloadedBytes ?? 0;
            const sqTot = pair.sq?.totalBytes ?? 0;
            const totalDone = pmDone + sqDone;
            const totalExp = pmTot + sqTot;
            if (totalExp <= 0) continue;
            const hasErr = pair.pm?.status === 'error' || pair.sq?.status === 'error';
            next[rid] = {
              regionId: rid,
              status: hasErr ? 'error' : 'paused',
              phase: pair.pm?.status === 'completed' ? 'roads' : 'tiles',
              progress: Math.min(92, Math.round((totalDone / totalExp) * 90)),
              downloadedBytes: totalDone,
              totalEstimateBytes: totalExp,
              tileDone: 0,
              tileTotal: 0,
              activeEndpoint: 'server-package',
              ...(pair.sq?.error || pair.pm?.error ? { error: pair.sq?.error || pair.pm?.error } : {}),
            };
          }
          return next;
        });
      }

      // Hydrate any persisted server-side extraction jobs so users can resume polling
      const savedJobs = listSavedActiveExtractJobs();
      if (savedJobs.length > 0) {
        const jobStatuses = await Promise.all(
          savedJobs.map(async ({ regionId, jobId }) => {
            if (installedIds.has(regionId)) {
              clearActiveExtractJobId(regionId);
              return null;
            }
            const job = await getServerExtractionJob(jobId).catch(() => null);
            if (!job) {
              clearActiveExtractJobId(regionId);
              return null;
            }
            return { regionId, job };
          })
        );
        setProgressMap((prev) => {
          const next = { ...prev };
          for (const item of jobStatuses) {
            if (!item) continue;
            const { regionId, job } = item;
            if (next[regionId]?.status === 'downloading' || next[regionId]?.status === 'verifying') {
              continue;
            }
            next[regionId] = {
              regionId,
              status: job.status === 'failed' ? 'error' : 'paused',
              phase: 'extract',
              progress: Math.max(0, Math.min(99, job.progress || 0)),
              downloadedBytes: 0,
              totalEstimateBytes: 0,
              tileDone: 0,
              tileTotal: 0,
              activeEndpoint: 'server-extract',
              statusMessage: job.message,
              ...(job.status === 'failed' ? { error: job.error || job.message } : {}),
            };
          }
          return next;
        });
      }
    } catch {
      // IndexedDB unavailable in restricted environments
    }
  }, []);

  useEffect(() => {
    void refreshRegions();
  }, [refreshRegions]);

  const refreshLibrescootCatalog = useCallback(async () => {
    setLibrescootLoading(true);
    setLibrescootError(null);
    try {
      const cat = await fetchLibrescootCatalog();
      setLibrescootRegions(cat.regions);
      setLibrescootReleaseTag(cat.releaseTag);
      const { updatesByRegionId } = await checkLibrescootUpdates(installedRegions).catch(() => ({
        catalogRegions: cat.regions,
        updatesByRegionId: {},
      }));
      setLibrescootUpdatesMap(updatesByRegionId);
    } catch (err) {
      setLibrescootError(err instanceof Error ? err.message : 'Failed to load Librescoot catalog');
    } finally {
      setLibrescootLoading(false);
    }
  }, [installedRegions]);

  useEffect(() => {
    if (drawer === 'regions' && librescootRegions.length === 0 && !librescootLoading) {
      void refreshLibrescootCatalog();
    }
  }, [drawer, librescootRegions.length, librescootLoading, refreshLibrescootCatalog]);

  const handleStartLibrescootDownload = useCallback(
    async (region: LibrescootLiveRegion, isUpdate = false) => {
      const prevCtrl = librescootAbortRef.current.get(region.id);
      if (prevCtrl) prevCtrl.abort();
      const ctrl = new AbortController();
      librescootAbortRef.current.set(region.id, ctrl);

      setProgressMap((prev) => ({
        ...prev,
        [region.id]: {
          regionId: region.id,
          status: 'downloading',
          phase: 'tiles',
          progress: 1,
          downloadedBytes: 0,
          totalEstimateBytes: region.fileSizeBytes ?? 0,
          tileDone: 0,
          tileTotal: 0,
          isUpdate,
          activeEndpoint: 'downloads.librescoot.org',
        },
      }));

      try {
        await downloadAndInstallLibrescootRegion({
          region,
          lang: settings.language,
          signal: ctrl.signal,
          isUpdate,
          onProgress: (p) => {
            setProgressMap((prev) => ({ ...prev, [p.regionId]: p }));
          },
        });
        setProgressMap((prev) => {
          const next = { ...prev };
          delete next[region.id];
          return next;
        });
        setLibrescootUpdatesMap((prev) => {
          const next = { ...prev };
          delete next[region.id];
          return next;
        });
        await refreshRegions();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          setProgressMap((prev) => {
            const cur = prev[region.id];
            if (!cur) return prev;
            return { ...prev, [region.id]: { ...cur, status: 'paused' } };
          });
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        setProgressMap((prev) => ({
          ...prev,
          [region.id]: {
            regionId: region.id,
            status: 'error',
            phase: 'tiles',
            progress: prev[region.id]?.progress ?? 0,
            downloadedBytes: prev[region.id]?.downloadedBytes ?? 0,
            totalEstimateBytes: region.fileSizeBytes ?? 0,
            tileDone: 0,
            tileTotal: 0,
            error: msg,
          },
        }));
      } finally {
        if (librescootAbortRef.current.get(region.id) === ctrl) {
          librescootAbortRef.current.delete(region.id);
        }
      }
    },
    [refreshRegions, settings.language]
  );

  const handlePauseLibrescootDownload = useCallback((regionId: string) => {
    const ctrl = librescootAbortRef.current.get(regionId);
    if (ctrl) {
      ctrl.abort();
      librescootAbortRef.current.delete(regionId);
    }
    setProgressMap((prev) => {
      const cur = prev[regionId];
      if (!cur) return prev;
      return { ...prev, [regionId]: { ...cur, status: 'paused' } };
    });
  }, []);

  const handleDeleteLibrescootRegion = useCallback(
    async (regionId: string, assetName?: string | null) => {
      const ctrl = librescootAbortRef.current.get(regionId);
      if (ctrl) {
        ctrl.abort();
        librescootAbortRef.current.delete(regionId);
      }
      await deleteLibrescootRegion(regionId, assetName);
      setProgressMap((prev) => {
        const next = { ...prev };
        delete next[regionId];
        return next;
      });
      setLibrescootUpdatesMap((prev) => {
        const next = { ...prev };
        delete next[regionId];
        return next;
      });
      await refreshRegions();
    },
    [refreshRegions]
  );

  // Transient offline toast notification state (shows for ~2 seconds then auto-hides)
  const [offlineToastVisible, setOfflineToastVisible] = useState(false);
  const [pmtilesErrorToast, setPmtilesErrorToast] = useState<string | null>(null);
  const prevIsOnlineRef = useRef(isOnline);

  // Network online/offline tracking with 2-second transient toast
  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      setOfflineToastVisible(false);
      prevIsOnlineRef.current = true;
    };
    const onOffline = () => {
      setIsOnline(false);
      if (prevIsOnlineRef.current) {
        setOfflineToastVisible(true);
        const timer = window.setTimeout(() => setOfflineToastVisible(false), 2000);
        return () => window.clearTimeout(timer);
      }
      prevIsOnlineRef.current = false;
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Offline-first periodic map update check (NEVER auto-downloads updates!)
  const runUpdateCheck = useCallback(
    async (force = false) => {
      if (installedRegions.length === 0) {
        setUpdatesMap({});
        return;
      }
      setCheckingUpdates(true);
      try {
        const res = await checkInstalledRegionUpdates(installedRegions, { force });
        setUpdatesMap(res.updatesMap);
        setLastCheckedAt(res.checkedAt);
      } catch {
        // Stay completely quiet when offline or unreachable
      } finally {
        setCheckingUpdates(false);
      }
    },
    [installedRegions]
  );

  useEffect(() => {
    if (!isOnline || installedRegions.length === 0) return;
    const initialTimer = window.setTimeout(() => {
      void runUpdateCheck(false);
    }, 3200);
    const interval = window.setInterval(() => {
      void runUpdateCheck(true);
    }, UPDATE_CHECK_INTERVAL_MS);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [isOnline, installedRegions.length, runUpdateCheck]);

  // Auto-start passive real GPS watcher ONCE on mount (never restarts on language, network, setStyle, or renders)
  useEffect(() => {
    let cancelled = false;
    if (initialStandbyRef.current) {
      console.info('[GPS] Fix:', {
        source: 'cached-boot',
        timestamp: new Date().toISOString(),
        ageMs: null,
        accuracy: null,
        lat: Number(initialStandbyRef.current.lat.toFixed(6)),
        lon: Number(initialStandbyRef.current.lon.toFixed(6)),
        speedKmh: 0,
        heading: 0,
      });
    }
    void (async () => {
      if (gpsHandleRef.current) return;
      const handle = await startGpsWatch(
        (fix) => {
          if (cancelled) return;
          setStandbyPosition(fix.position);
          try {
            localStorage.setItem('achour_last_gps_v1', JSON.stringify(fix.position));
          } catch {
            // Ignore quota errors
          }
          setGps({
            active: true,
            isSimulated: false,
            position: fix.position,
            heading: fix.heading,
            speedKmh: fix.speedKmh,
            accuracyMeters: fix.accuracyMeters,
            timestamp: fix.timestamp,
            permissionError: null,
          });
          if (!initialGpsCenteredRef.current) {
            initialGpsCenteredRef.current = true;
            const prevAnchor = initialStandbyRef.current;
            const alreadyNear =
              prevAnchor !== null && haversineMeters(prevAnchor, fix.position) <= 300;
            if (!alreadyNear) {
              mapRef.current?.flyTo(
                [fix.position.lon, fix.position.lat],
                15.8,
                Math.max(48, defaultPitchRef.current)
              );
            }
          }
        },
        (_msg, code) => {
          if (cancelled || code !== 'denied') return;
          setGps((prev) => ({
            ...prev,
            active: false,
            permissionError: gpsCopyRef.current.denied,
          }));
        },
        'mount'
      );
      if (cancelled) {
        handle.stop();
      } else {
        gpsHandleRef.current = handle;
      }
    })();

    return () => {
      cancelled = true;
      gpsHandleRef.current?.stop();
      gpsHandleRef.current = null;
      voiceListenRef.current?.stop();
      signFetchAbortRef.current?.abort();
      speedFetchAbortRef.current?.abort();
      valhallaFreeDriveAbortRef.current?.abort();
      poiFetchAbortRef.current?.abort();
      bldgFetchAbortRef.current?.abort();
      stopSpeaking();
    };
  }, []);

  const calculateRouteTo = useCallback(
    async (
      dest: PlaceResult,
      explicitOrigin?: GeoPoint,
      options?: { fitCamera?: boolean; searchQuery?: string; originHeading?: number }
    ): Promise<RouteOption | null> => {
      const reqSeq = ++routeRequestSeqRef.current;
      const shouldFit = options?.fitCamera !== false;
      setRouteLoading(true);
      setRouteError(null);
      setHasArrived(false);

            const rawGps = explicitOrigin ?? gps.position;
      const gpsAgeMs =
        gps.position && gps.timestamp != null
          ? Date.now() - gps.timestamp
          : Infinity;
      const originSource = explicitOrigin
        ? 'explicit'
        : rawGps
          ? 'gps'
          : 'none';

      if (import.meta.env.DEV) {
        console.log('rawGps:', rawGps);
        console.log('gpsAgeMs:', gpsAgeMs);
        console.log('originSource:', originSource);
      }

      let origin =
        explicitOrigin ??
        (gps.position && gps.timestamp != null && gpsAgeMs <= 15000
          ? gps.position
          : undefined);

      let resolvedHeading =
        typeof options?.originHeading === 'number' &&
        Number.isFinite(options.originHeading)
          ? options.originHeading
          : gps.speedKmh >= 4 && Number.isFinite(gps.heading)
            ? gps.heading
            : undefined;

      let resolvedFromRealGps = Boolean(origin);

      if (!origin) {
        const freshFix = await getSingleGpsFix(7000);

        if (reqSeq !== routeRequestSeqRef.current) return null;

        if (freshFix) {
          origin = freshFix.position;
          resolvedFromRealGps = true;

          setStandbyPosition(freshFix.position);

          setGps({
            active: true,
            isSimulated: false,
            position: freshFix.position,
            heading: freshFix.heading,
            speedKmh: freshFix.speedKmh,
            accuracyMeters: freshFix.accuracyMeters,
            timestamp: freshFix.timestamp,
            permissionError: null,
          });

          if (
            freshFix.speedKmh >= 4 &&
            Number.isFinite(freshFix.heading)
          ) {
            resolvedHeading = freshFix.heading;
          }
        }
      }

      if (!origin) {
        if (reqSeq === routeRequestSeqRef.current) {
          setRouteLoading(false);
          setRouteError('بانتظار تحديد الموقع الحالي');
          setGps((prev) => ({
            ...prev,
            permissionError: 'بانتظار تحديد الموقع الحالي',
          }));
        }
        return null;
      }
      routeOriginWasFallbackRef.current = !resolvedFromRealGps;

      if (import.meta.env.DEV) {
        console.info('[Routing] Dispatching destination:', {
          query: options?.searchQuery ?? lastSelectedQueryRef.current ?? dest.name,
          matchedName: dest.name,
          city: dest.city ?? null,
          coords: [dest.lon, dest.lat],
        });
      }

      try {
        const res = await computeRoutes({
          origin,
          originHeading: resolvedHeading,
          destination: { lat: dest.lat, lon: dest.lon },
          preferences: settings.routing,
          preferOffline: !isOnline,
        });
        if (reqSeq !== routeRequestSeqRef.current) return null;
        setRoutes(res.routes);
        setSelectedRouteId(res.routes[0]?.id ?? null);
        setLiveRouteSegmentIndex(0);
        setLiveRouteOffDist(0);
        speedLimitStabilizerRef.current.reset();
        const firstRoute = res.routes[0] ?? null;
        const startManeuverIdx =
          firstRoute && firstRoute.maneuvers.length > 1 && firstRoute.maneuvers[0].type === 'depart'
            ? 1
            : 0;
        setCurrentManeuverIndex(startManeuverIdx);
        announcedStepRef.current.clear();

        if (firstRoute) {
          setRemainingDist(firstRoute.distanceMeters);
          setRemainingSec(firstRoute.durationSeconds);
          const initialDist =
            startManeuverIdx === 1
              ? firstRoute.maneuvers[0]?.distanceMeters ||
                distanceAlongRouteMeters(
                  firstRoute.coordinates,
                  0,
                  0,
                  firstRoute.maneuvers[1]?.coordinateIndex ?? 0
                )
              : firstRoute.maneuvers[0]?.distanceMeters ?? 0;
          setDistanceToNextTurn(initialDist);
          if (shouldFit && !isNavigatingRef.current) {
            mapRef.current?.fitCoordinates(firstRoute.coordinates);
          }
          return firstRoute;
        }
        return null;
      } catch (err) {
        if (reqSeq !== routeRequestSeqRef.current) return null;
        const detail = err instanceof Error ? err.message : String(err);
        console.warn('[Routing] Route calculation failed:', detail);
        setRoutes([]);
        setSelectedRouteId(null);
        setRouteError(detail ? `${t.routeError} (${detail})` : t.routeError);
        return null;
      } finally {
        if (reqSeq === routeRequestSeqRef.current) {
          setRouteLoading(false);
        }
      }
    },
    [
      gps.position,
      gps.heading,
      gps.speedKmh,
      standbyPosition,
      settings.routing,
      isOnline,
      t.routeError,
      t.gpsUnavailable,
    ]
  );

  // Progress & voice cue evaluator for both real GPS and route simulation
  const handleNavigationProgress = useCallback(
    (pos: GeoPoint, isSimulatedMove: boolean) => {
      if (!isNavigating || !selectedRoute || !selectedPlace) return;

      const match = closestPointOnRoute(pos, selectedRoute.coordinates);
      setLiveRouteSegmentIndex(match.segmentIndex);
      setLiveRouteOffDist(match.distanceMeters);
      const speedMps = Math.max(
        4,
        selectedRoute.distanceMeters / Math.max(1, selectedRoute.durationSeconds)
      );
      setRemainingDist(match.remainingMeters);
      setRemainingSec(match.remainingMeters / speedMps);

      // Arrival detection
      const distToDest = haversineMeters(pos, { lat: selectedPlace.lat, lon: selectedPlace.lon });
      if (distToDest < 35) {
        if (!hasArrived) {
          setHasArrived(true);
          if (settings.voice.enabled) {
            announceManeuver(settings.voice.language, 'arrive', 0, '', settings.voice.volume, settings.voice.voiceName);
          }
        }
        return;
      }

      // Advance maneuver index based on route progress (skipping depart immediately)
      let nextIdx =
        currentManeuverIndex === 0 && selectedRoute.maneuvers.length > 1
          ? 1
          : currentManeuverIndex;
      for (let i = Math.max(1, nextIdx); i < selectedRoute.maneuvers.length; i++) {
        const m = selectedRoute.maneuvers[i];
        const dAlong = distanceAlongRouteMeters(
          selectedRoute.coordinates,
          match.segmentIndex,
          match.t,
          m.coordinateIndex
        );
        if (i === nextIdx && dAlong < 28 && i < selectedRoute.maneuvers.length - 1) {
          nextIdx = i + 1;
          break;
        }
        if (m.coordinateIndex > match.segmentIndex) {
          nextIdx = i;
          break;
        }
      }
      if (nextIdx !== currentManeuverIndex) {
        setCurrentManeuverIndex(nextIdx);
      }

      const activeManeuver = selectedRoute.maneuvers[nextIdx];
      if (activeManeuver) {
        const distTurn = distanceAlongRouteMeters(
          selectedRoute.coordinates,
          match.segmentIndex,
          match.t,
          activeManeuver.coordinateIndex
        );
        setDistanceToNextTurn(distTurn);

        const voiceNow = latestVoiceRef.current;
        if (voiceNow.enabled) {
          let thresholds = announcedStepRef.current.get(activeManeuver.id);
          if (!thresholds) {
            thresholds = new Set<number>();
            announcedStepRef.current.set(activeManeuver.id, thresholds);
          }
          // Check tightest gate first (60m -> 200m -> 500m) and mark wider gates consumed so
          // turns <410m or high-speed GPS steps never skip or replay announcements out of order.
          for (const gate of [60, 200, 500] as const) {
            if (distTurn <= gate) {
              if (!thresholds.has(gate)) {
                for (const g of [60, 200, 500]) {
                  if (g >= gate) thresholds.add(g);
                }
                announceManeuver(
                  voiceNow.language,
                  activeManeuver.type,
                  distTurn,
                  activeManeuver.streetName,
                  voiceNow.volume,
                  voiceNow.voiceName
                );
              }
              break;
            }
          }
        }
      }

      // First real GPS lock after starting from fallback map center -> recalculate from real driver GPS
      const accuracyOk = gps.accuracyMeters === null || gps.accuracyMeters <= 250;
      if (
        !isSimulatedMove &&
        routeOriginWasFallbackRef.current &&
        selectedRoute.coordinates.length > 0 &&
        accuracyOk &&
        Date.now() - lastRerouteRef.current > 4000
      ) {
        const routeStart = {
          lon: selectedRoute.coordinates[0][0],
          lat: selectedRoute.coordinates[0][1],
        };
        if (haversineMeters(pos, routeStart) > 150) {
          lastRerouteRef.current = Date.now();
          routeOriginWasFallbackRef.current = false;
          setIsRerouting(true);
          void calculateRouteTo(selectedPlace, pos, { fitCamera: false }).finally(() =>
            setIsRerouting(false)
          );
          return;
        }
        routeOriginWasFallbackRef.current = false;
      }

      // Automatic off-route rerouting for real GPS (keeps camera locked on driver!)
      if (
        !isSimulatedMove &&
        accuracyOk &&
        settings.map.autoReroute &&
        match.distanceMeters > settings.map.rerouteThresholdMeters &&
        Date.now() - lastRerouteRef.current > 8000
      ) {
        lastRerouteRef.current = Date.now();
        setIsRerouting(true);
        if (latestVoiceRef.current.enabled) {
          const v = latestVoiceRef.current;
          announceReroute(v.language, v.volume, v.voiceName);
        }
        void calculateRouteTo(selectedPlace, pos, { fitCamera: false }).finally(() =>
          setIsRerouting(false)
        );
      }
    },
    [
      isNavigating,
      selectedRoute,
      selectedPlace,
      currentManeuverIndex,
      hasArrived,
      settings.voice,
      settings.map.autoReroute,
      settings.map.rerouteThresholdMeters,
      gps.accuracyMeters,
      calculateRouteTo,
    ]
  );

  // Auto-calculate route when real GPS position first locks if user already picked a place
  const selectedPlaceRef = useRef<PlaceResult | null>(null);
  selectedPlaceRef.current = selectedPlace;
  const selectedRouteRef = useRef<RouteOption | null>(null);
  selectedRouteRef.current = selectedRoute;

  useEffect(() => {
    if (gps.position && selectedPlaceRef.current && !selectedRouteRef.current && !isNavigating) {
      void calculateRouteTo(selectedPlaceRef.current);
    }
  }, [gps.position, calculateRouteTo, isNavigating]);

  // Run progress updates whenever real GPS position changes (when NOT in Demo mode)
  useEffect(() => {
    if (isNavigating && gps.position) {
      handleNavigationProgress(gps.position, gps.isSimulated);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gps.position, gps.isSimulated, isNavigating]);

  const handleResumeAutoFollow = useCallback(() => {
    setFollowCar(true);
    setManualZoomActive(false);
    mapRef.current?.resumeAutoFollow();
  }, []);

  const handleLocateMe = useCallback(async () => {
    unlockAudioPlayback();
    const anchor = gps.position ?? standbyPosition;

    if (isNavigating && anchor) {
      handleResumeAutoFollow();
      return;
    }

    gpsExplicitRequestRef.current = true;
    setFollowCar(true);
    setManualZoomActive(false);

    // Always recenter immediately on the real GPS lock or last known cached position — even offline
    if (anchor) {
      if (gps.position) {
        mapRef.current?.resumeAutoFollow();
      } else {
        mapRef.current?.flyTo(
          [anchor.lon, anchor.lat],
          16.4,
          Math.max(48, settings.map.defaultPitch)
        );
      }
    }

    // Request a fresh explicit @capacitor/geolocation fix when no live fix is currently active
    if (!gps.position) {
      void getSingleGpsFix(6000).then((fix) => {
        if (!fix) return;
        setStandbyPosition(fix.position);
        try {
          localStorage.setItem('achour_last_gps_v1', JSON.stringify(fix.position));
        } catch {
          // Ignore quota errors
        }
        setGps({
          active: true,
          isSimulated: false,
          position: fix.position,
          heading: fix.heading,
          speedKmh: fix.speedKmh,
          accuracyMeters: fix.accuracyMeters,
          timestamp: fix.timestamp,
          permissionError: null,
        });
        if (!isNavigatingRef.current) {
          mapRef.current?.flyTo(
            [fix.position.lon, fix.position.lat],
            16.4,
            Math.max(48, settings.map.defaultPitch)
          );
        }
      });
    }

    if (gpsHandleRef.current) {
      return;
    }

    const handle = await startGpsWatch(
      (fix) => {
        setStandbyPosition(fix.position);
        try {
          localStorage.setItem('achour_last_gps_v1', JSON.stringify(fix.position));
        } catch {
          // Ignore quota errors
        }
        setGps({
          active: true,
          isSimulated: false,
          position: fix.position,
          heading: fix.heading,
          speedKmh: fix.speedKmh,
          accuracyMeters: fix.accuracyMeters,
          timestamp: fix.timestamp,
          permissionError: null,
        });
      },
      (_msg, code) => {
        if (code !== 'denied') return;
        setGps((prev) => ({
          ...prev,
          active: false,
          permissionError: gpsCopyRef.current.denied,
        }));
      },
      'locate-me-no-handle'
    );
    gpsHandleRef.current = handle;
  }, [
    gps.position,
    handleResumeAutoFollow,
    isNavigating,
    settings.map.defaultPitch,
    standbyPosition,
  ]);

  const handleSelectPlace = useCallback(
    (place: PlaceResult, rawQuery?: string) => {
      unlockAudioPlayback();
      const trimmedQuery = rawQuery?.trim() || null;
      lastSelectedQueryRef.current = trimmedQuery;
      setRoutes([]);
      setSelectedRouteId(null);
      setSelectedPlace(place);
      setFollowCar(false);
      setIsNavigating(false);
      setHasArrived(false);
      mapRef.current?.flyTo([place.lon, place.lat], 16.0, settings.map.defaultPitch);
      if (gps.position) {
        void calculateRouteTo(place, undefined, { searchQuery: trimmedQuery ?? undefined });
      } else {
        void handleLocateMe();
        setRouteError(t.gpsLocating);
      }
    },
    [calculateRouteTo, settings.map.defaultPitch, gps.position, handleLocateMe, t.gpsLocating]
  );

  const handleSelectMapPoi = useCallback(
    (place: PlaceResult) => {
      if (drawer !== 'none') return;
      if (isNavigating) {
        setInspectedPoi(place);
        return;
      }
      setInspectedPoi(null);
      handleSelectPlace(place);
    },
    [drawer, handleSelectPlace, isNavigating]
  );

  const handleMapClick = useCallback(
    (pt: GeoPoint) => {
      if (drawer !== 'none') return;
      if (isNavigating) {
        setInspectedPoi(null);
        return;
      }
      const dropped: PlaceResult = {
        id: `pin-${pt.lat.toFixed(5)}-${pt.lon.toFixed(5)}`,
        name: `${pt.lat.toFixed(4)}, ${pt.lon.toFixed(4)}`,
        subtitle: t.categories.poi,
        category: 'poi',
        lat: pt.lat,
        lon: pt.lon,
        source: isOnline ? 'online' : 'offline',
      };
      lastSelectedQueryRef.current = null;
      setRoutes([]);
      setSelectedRouteId(null);
      setSelectedPlace(dropped);
      setHasArrived(false);
      void calculateRouteTo(dropped);
    },
    [isNavigating, drawer, t.categories.poi, isOnline, calculateRouteTo]
  );

  const startNavigation = useCallback(
    async (routeOverride?: RouteOption) => {
      unlockAudioPlayback();
      let activeRoute = routeOverride ?? selectedRoute;
      if (!activeRoute) return;
      if (routeOverride) {
        setRoutes((prev) => (prev.some((r) => r.id === routeOverride.id) ? prev : [routeOverride, ...prev]));
        setSelectedRouteId(routeOverride.id);
      }

      if (!routeOverride) {
        let liveOrigin = gps.position;
        let liveHeading =
          gps.speedKmh >= 4 && Number.isFinite(gps.heading) ? gps.heading : undefined;
        if (!liveOrigin) {
          const singleFix = await getSingleGpsFix(3500);
          if (singleFix) {
            liveOrigin = singleFix.position;
            if (singleFix.speedKmh >= 4 && Number.isFinite(singleFix.heading)) {
              liveHeading = singleFix.heading;
            }
            setStandbyPosition(singleFix.position);
          }
        }
        if (!liveOrigin) {
          setRouteError(t.gpsUnavailable);
          void handleLocateMe();
          return;
        }

        // Verify the preview route actually starts on the user's current road;
        // if fallback origin was used or user is >25m off-route / >45m from start, re-snap from liveOrigin now.
        const match = closestPointOnRoute(liveOrigin, activeRoute.coordinates);
        const startPt = activeRoute.coordinates[0]
          ? { lon: activeRoute.coordinates[0][0], lat: activeRoute.coordinates[0][1] }
          : null;
        const distFromStart = startPt ? haversineMeters(liveOrigin, startPt) : Infinity;

        if (
          selectedPlace &&
          (routeOriginWasFallbackRef.current ||
            match.distanceMeters > 25 ||
            distFromStart > 45)
        ) {
          const resnapped = await calculateRouteTo(selectedPlace, liveOrigin, {
            fitCamera: false,
            searchQuery: lastSelectedQueryRef.current ?? undefined,
            originHeading: liveHeading,
          });
          if (resnapped) {
            activeRoute = resnapped;
          }
        }
      }

      const startIdx =
        activeRoute.maneuvers.length > 1 && activeRoute.maneuvers[0].type === 'depart'
          ? 1
          : 0;
      const firstUpcoming = activeRoute.maneuvers[startIdx];
      const initialTurnDist =
        startIdx === 1
          ? activeRoute.maneuvers[0]?.distanceMeters ||
            distanceAlongRouteMeters(
              activeRoute.coordinates,
              0,
              0,
              firstUpcoming?.coordinateIndex ?? 0
            )
          : firstUpcoming?.distanceMeters ?? 0;

      isNavigatingRef.current = true;
      setIsNavigating(true);
      setHasArrived(false);
      setFollowCar(true);
      setManualZoomActive(false);
      setLiveRouteSegmentIndex(0);
      setLiveRouteOffDist(0);
      setCurrentManeuverIndex(startIdx);
      setDistanceToNextTurn(initialTurnDist);
      announcedStepRef.current.clear();

      const voiceNow = latestVoiceRef.current;
      if (firstUpcoming && voiceNow.enabled) {
        const consumed = new Set<number>();
        for (const g of [60, 200, 500]) {
          if (initialTurnDist <= g) consumed.add(g);
        }
        if (consumed.size > 0) {
          announcedStepRef.current.set(firstUpcoming.id, consumed);
        }
        announceManeuver(
          voiceNow.language,
          firstUpcoming.type,
          initialTurnDist,
          firstUpcoming.streetName,
          voiceNow.volume,
          voiceNow.voiceName
        );
      }

      if (!gps.active) {
        void handleLocateMe();
      }
    },
    [
      selectedRoute,
      selectedPlace,
      gps.position,
      gps.heading,
      gps.speedKmh,
      gps.active,
      calculateRouteTo,
      handleLocateMe,
      t.gpsUnavailable,
    ]
  );

  const cancelVoiceSearch = useCallback(
    (speakCancelNotice = false) => {
      voiceSessionRef.current += 1;
      voiceListenRef.current?.stop(false);
      voiceListenRef.current = null;
      voiceRoutePromiseRef.current = null;
      voiceResolvedRouteRef.current = null;
      stopSpeaking();
      setVoicePhase('idle');
      setVoiceTranscript('');
      setVoiceError(null);
      setVoiceTargetPlace(null);

      if (speakCancelNotice && settings.voice.enabled) {
        const cancelMsg =
          settings.language === 'ar'
            ? 'تم إلغاء الملاحة.'
            : settings.language === 'de'
              ? 'Navigation abgebrochen.'
              : settings.language === 'tr'
                ? 'Navigasyon iptal edildi.'
                : 'Navigation cancelled.';
        void speakTextWithStatus(
          cancelMsg,
          settings.language,
          settings.voice.volume,
          settings.voice.language === settings.language ? settings.voice.voiceName : undefined
        );
      }
    },
    [settings.language, settings.voice]
  );

  const handleStopVoiceListening = useCallback(() => {
    if (voicePhase !== 'listening-query' && voicePhase !== 'listening-confirm') return;
    if (voiceTranscript.trim()) {
      voiceListenRef.current?.stop(true);
    } else {
      cancelVoiceSearch(false);
    }
  }, [cancelVoiceSearch, voicePhase, voiceTranscript]);

  const handleConfirmVoiceNavigation = useCallback(
    async (placeOverride?: PlaceResult) => {
      const place = placeOverride ?? voiceTargetPlace;
      if (!place) {
        cancelVoiceSearch(false);
        return;
      }
      const pendingPromise = voiceRoutePromiseRef.current;
      let resolvedRoute = voiceResolvedRouteRef.current;

      voiceSessionRef.current += 1;
      voiceListenRef.current?.stop(false);
      voiceListenRef.current = null;
      voiceRoutePromiseRef.current = null;
      voiceResolvedRouteRef.current = null;
      stopSpeaking();
      setVoicePhase('idle');
      setVoiceTranscript('');
      setVoiceError(null);
      setVoiceTargetPlace(null);
      setDrawer('none');

      if (settings.voice.enabled) {
        void speakTextWithStatus(
          t.voiceStartingNav,
          settings.language,
          settings.voice.volume,
          settings.voice.language === settings.language ? settings.voice.voiceName : undefined
        );
      }

      if (!resolvedRoute && pendingPromise) {
        resolvedRoute = await pendingPromise.catch(() => null);
      }
      if (!resolvedRoute) {
        resolvedRoute = await calculateRouteTo(place, undefined, {
          fitCamera: false,
          searchQuery: lastSelectedQueryRef.current ?? place.name,
        });
      }
      if (resolvedRoute) {
        await startNavigation(resolvedRoute);
      }
    },
    [
      calculateRouteTo,
      cancelVoiceSearch,
      settings.language,
      settings.voice,
      startNavigation,
      t.voiceStartingNav,
      voiceTargetPlace,
    ]
  );

  const handleStartVoiceSearch = useCallback(() => {
    if (voicePhase === 'listening-query' || voicePhase === 'listening-confirm') {
      handleStopVoiceListening();
      return;
    }

    const sessionId = ++voiceSessionRef.current;
    voiceListenRef.current?.stop(false);
    voiceListenRef.current = null;
    voiceRoutePromiseRef.current = null;
    voiceResolvedRouteRef.current = null;
    stopSpeaking();
    setVoiceTranscript('');
    setVoiceError(null);
    setVoiceTargetPlace(null);
    setVoicePhase('listening-query');

    const mapVoiceError = (code: string) => {
      if (code === 'permission-denied') return t.voicePermissionDenied;
      if (code === 'no-microphone') return t.voiceNoMicrophone;
      if (code === 'network') return t.voiceNetworkError;
      if (code === 'no-speech') return t.voiceNoSpeech;
      if (code === 'language-unavailable') {
        return settings.language === 'ar'
          ? 'حزمة اللغة المطلوبة غير مثبتة للتعرف على الكلام على هذا الجهاز.'
          : settings.language === 'de'
            ? 'Das benötigte Sprachpaket für die Spracherkennung ist auf diesem Gerät nicht installiert.'
            : settings.language === 'tr'
              ? 'Bu dil için cihazda konuşma tanıma paketi yüklü değil.'
              : 'The selected language pack is not installed for speech recognition on this device.';
      }
      if (code === 'service-unavailable' || code === 'unsupported') return t.voiceServiceUnavailable;
      return t.voiceUnavailable;
    };

    const handle = startVoiceListening(settings.language, {
      mode: 'query',
      silenceTimeoutMs: 2800,
      onInterim: (text) => {
        if (voiceSessionRef.current !== sessionId) return;
        setVoiceTranscript(text);
      },
      onResult: async (spokenText) => {
        if (voiceSessionRef.current !== sessionId) return;
        voiceListenRef.current = null;
        const rawClean = spokenText.trim();
        const searchQuery = extractVoiceSearchQuery(rawClean) || rawClean;
        if (!searchQuery) {
          setVoiceError(t.voiceNoSpeech);
          setVoicePhase('error');
          return;
        }

        lastSelectedQueryRef.current = searchQuery;
        setVoiceInjectedQuery((prev) => ({ text: searchQuery, seq: (prev?.seq ?? 0) + 1 }));
        setVoiceTranscript(searchQuery);
        setVoicePhase('searching');

        try {
          const searchRes = await searchPlaces({
            query: searchQuery,
            near: gps.position ?? standbyPosition,
            limit: 5,
            offlineOnly: isOnline === false,
            lang: settings.language,
          });

          if (voiceSessionRef.current !== sessionId) return;

          if (!searchRes.results || searchRes.results.length === 0) {
            setVoicePhase('not-found');
            if (settings.voice.enabled) {
              await speakAndWait(
                t.voiceNotFound,
                settings.language,
                settings.voice.volume,
                settings.voice.language === settings.language ? settings.voice.voiceName : undefined
              );
            }
            return;
          }

          const bestPlace = searchRes.results[0];
          setVoiceTargetPlace(bestPlace);
          setSelectedPlace(bestPlace);
          setRoutes([]);
          setSelectedRouteId(null);
          setFollowCar(false);
          setIsNavigating(false);
          setHasArrived(false);
          mapRef.current?.flyTo([bestPlace.lon, bestPlace.lat], 16.0, settings.map.defaultPitch);

          // Calculate route preview immediately and track its promise so confirm-start always has the resolved route
          voiceResolvedRouteRef.current = null;
          const routePromise = calculateRouteTo(bestPlace, undefined, { searchQuery })
            .then((resolved) => {
              if (voiceSessionRef.current === sessionId) {
                voiceResolvedRouteRef.current = resolved;
              }
              return resolved;
            })
            .catch(() => null);
          voiceRoutePromiseRef.current = routePromise;

          setVoicePhase('confirming');

          // Confirmation dialogue in user's UI language
          const placeDisplayName = bestPlace.name || searchQuery;
          const confirmPrompt =
            settings.language === 'ar'
              ? `وجدت ${placeDisplayName}. هل تريد الانطلاق؟`
              : settings.language === 'de'
                ? `Ich habe ${placeDisplayName} gefunden. Möchtest du die Navigation starten?`
                : settings.language === 'tr'
                  ? `${placeDisplayName} bulundu. Navigasyonu başlatmak istiyor musunuz?`
                  : `Found ${placeDisplayName}. Would you like to start navigation?`;

          if (settings.voice.enabled) {
            await speakAndWait(
              confirmPrompt,
              settings.language,
              settings.voice.volume,
              settings.voice.language === settings.language ? settings.voice.voiceName : undefined
            );
            // Allow Android audio focus / speaker output to settle before opening the confirm mic
            await new Promise((resolve) => window.setTimeout(resolve, 320));
          }

          if (voiceSessionRef.current !== sessionId) return;

          const startConfirmListening = (retried: boolean) => {
            if (voiceSessionRef.current !== sessionId) return;
            setVoicePhase('listening-confirm');

            const confirmHandle = startVoiceListening(settings.language, {
              mode: 'confirm',
              silenceTimeoutMs: 2200,
              onInterim: (interimText) => {
                if (voiceSessionRef.current !== sessionId) return;
                setVoiceTranscript(interimText);
                const verdict = parseYesNoResponse(interimText);
                if (verdict === 'yes') {
                  confirmHandle?.stop(false);
                  void handleConfirmVoiceNavigation(bestPlace);
                } else if (verdict === 'no') {
                  confirmHandle?.stop(false);
                  cancelVoiceSearch(true);
                }
              },
              onResult: (finalText) => {
                if (voiceSessionRef.current !== sessionId) return;
                voiceListenRef.current = null;
                setVoiceTranscript(finalText);
                const verdict = parseYesNoResponse(finalText);
                if (verdict === 'yes') {
                  void handleConfirmVoiceNavigation(bestPlace);
                } else if (verdict === 'no') {
                  cancelVoiceSearch(true);
                } else if (!retried) {
                  window.setTimeout(() => startConfirmListening(true), 250);
                } else {
                  setVoicePhase('confirming');
                }
              },
              onError: (errCode) => {
                if (voiceSessionRef.current !== sessionId) return;
                voiceListenRef.current = null;
                if (!retried && (errCode === 'no-speech' || errCode === 'service-unavailable')) {
                  window.setTimeout(() => startConfirmListening(true), 300);
                  return;
                }
                setVoicePhase('confirming');
              },
            });

            if (voiceSessionRef.current === sessionId) {
              voiceListenRef.current = confirmHandle;
            } else {
              confirmHandle?.stop(false);
            }
          };

          startConfirmListening(false);
        } catch {
          if (voiceSessionRef.current !== sessionId) return;
          setVoicePhase('not-found');
        }
      },
      onError: (code) => {
        if (voiceSessionRef.current !== sessionId) return;
        voiceListenRef.current = null;
        setVoiceError(mapVoiceError(code));
        setVoicePhase('error');
      },
    });

    if (voiceSessionRef.current === sessionId) {
      voiceListenRef.current = handle;
    } else {
      handle?.stop(false);
    }
  }, [
    calculateRouteTo,
    cancelVoiceSearch,
    gps.position,
    handleConfirmVoiceNavigation,
    handleStopVoiceListening,
    isOnline,
    settings.language,
    settings.map.defaultPitch,
    settings.voice,
    standbyPosition,
    t.voiceNetworkError,
    t.voiceNoMicrophone,
    t.voiceNoSpeech,
    t.voiceNotFound,
    t.voicePermissionDenied,
    t.voiceServiceUnavailable,
    t.voiceUnavailable,
    voicePhase,
  ]);

  const stopNavigation = useCallback(() => {
    routeRequestSeqRef.current += 1;
    lastSelectedQueryRef.current = null;
    voiceRoutePromiseRef.current = null;
    voiceResolvedRouteRef.current = null;
    setVoiceInjectedQuery((prev) => ({ text: '', seq: (prev?.seq ?? 0) + 1 }));
    setIsNavigating(false);
    setFollowCar(false);
    setHasArrived(false);
    stopSpeaking();
    setRoutes([]);
    setSelectedRouteId(null);
    setSelectedPlace(null);
    setInspectedPoi(null);
    setRouteError(null);
    setCurrentManeuverIndex(0);
  }, []);

  // Offline chunked visible-area download & exact resume handlers
  const handleDownloadVisibleArea = useCallback(async () => {
    const bbox = mapRef.current?.getVisibleBBox();
    const center = mapRef.current?.getCenter();
    if (!bbox || !center) return;
    const id = `custom-${Date.now()}`;
    const name = `${center.lat.toFixed(3)}, ${center.lon.toFixed(3)}`;
    const meta = {
      name,
      bbox,
      center: [center.lon, center.lat] as [number, number],
      version: '2026.12',
      zoomRange: [11, 14] as [number, number],
      sourceType: 'custom-area' as const,
    };
    downloadMetaRef.current.set(id, meta);
    try {
      await downloadOfflineRegionBundle({
        regionId: id,
        ...meta,
        onProgress: (p) => {
          setProgressMap((prev) => ({ ...prev, [p.regionId]: p }));
        },
      });
      downloadMetaRef.current.delete(id);
      await refreshRegions();
    } catch (err) {
      if (err instanceof Error && err.message === 'paused') return;
    }
  }, [refreshRegions]);

  const handleStartDownloadRegion = useCallback(
    async (regionDef: {
      id: string;
      tier?: 'city' | 'state' | 'country';
      name: Record<SupportedLanguage, string>;
      bbox: BBox;
      center: [number, number];
      version: string;
      pmtilesTileZoomRange?: [number, number];
    }) => {
      const id = regionDef.id;
      const name = regionDef.name[settings.language] || regionDef.name.en;
      const zoomRange: [number, number] =
        regionDef.pmtilesTileZoomRange ?? (regionDef.tier === 'country' ? [5, 14] : [6, 14]);
      const meta = {
        name,
        bbox: regionDef.bbox,
        center: regionDef.center,
        version: regionDef.version,
        zoomRange,
        sourceType: 'osm-bundle' as const,
        regionTier: regionDef.tier === 'city' ? ('state' as const) : (regionDef.tier ?? ('state' as const)),
      };
      downloadMetaRef.current.set(id, meta);

      const prevCtrl = serverDownloadAbortRef.current.get(id);
      if (prevCtrl) prevCtrl.abort();
      const controller = new AbortController();
      serverDownloadAbortRef.current.set(id, controller);

      try {
        // 1. Check if a COMPLETE, verified server package (PMTiles + SQLite) already exists
        let serverPkg = await findReadyServerPackage(id, regionDef.bbox).catch(() => null);

        // 2. If not ready, start (or reattach to) server-side extraction via POST /api/offline/extract
        if (!serverPkg) {
          setProgressMap((prev) => ({
            ...prev,
            [id]: {
              regionId: id,
              status: 'downloading',
              phase: 'extract',
              progress: 1,
              downloadedBytes: 0,
              totalEstimateBytes: 0,
              tileDone: 0,
              tileTotal: 0,
              activeEndpoint: 'server-extract',
              statusMessage: `Starting full server extraction for ${name}...`,
            },
          }));

          let job =
            (await getActiveServerExtractionJobForRegion(id)) ??
            (await startServerExtractionJob(id, {
              layers: ['visual', 'osm'],
              visualMinZoom: zoomRange[0],
              visualMaxZoom: zoomRange[1],
            }));

          if (job.status === 'queued' || job.status === 'running') {
            job = await pollServerExtractionJob({
              jobId: job.jobId,
              regionId: id,
              signal: controller.signal,
              onUpdate: (u) => {
                setProgressMap((prev) => ({
                  ...prev,
                  [id]: {
                    regionId: id,
                    status: 'downloading',
                    phase: 'extract',
                    progress: Math.max(1, Math.min(99, Math.round(u.progress || 0))),
                    downloadedBytes: 0,
                    totalEstimateBytes: 0,
                    tileDone: 0,
                    tileTotal: 0,
                    activeEndpoint: 'server-extract',
                    statusMessage: u.message,
                  },
                }));
              },
            });
          } else if (job.status === 'failed') {
            clearActiveExtractJobId(id);
            throw new Error(job.error || job.message || `Extraction failed for ${name}`);
          }

          // Re-verify the completed package strictly (never accept partial previews as complete!)
          serverPkg = await findReadyServerPackage(id, regionDef.bbox);
          if (!serverPkg) {
            throw new Error(
              `Server extraction for ${name} finished without a complete PMTiles + SQLite package (partial preview rejected).`
            );
          }
        }

        // 3. Download BOTH PMTiles & SQLite via resumable HTTP Range chunks, verify SHA-256 & bounds, and install
        await downloadAndActivateRegionalPackage({
          pkg: serverPkg,
          displayName: name,
          version: regionDef.version,
          signal: controller.signal,
          onProgress: (p) => {
            setProgressMap((prev) => ({ ...prev, [p.regionId]: p }));
          },
        });
        downloadMetaRef.current.delete(id);
        await refreshRegions();
      } catch (err) {
        if (
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err instanceof Error && err.message === 'paused')
        ) {
          setProgressMap((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            return {
              ...prev,
              [id]: { ...cur, status: 'paused' },
            };
          });
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        setProgressMap((prev) => ({
          ...prev,
          [id]: {
            regionId: id,
            status: 'error',
            phase: prev[id]?.phase ?? 'extract',
            progress: prev[id]?.progress ?? 0,
            downloadedBytes: prev[id]?.downloadedBytes ?? 0,
            totalEstimateBytes: prev[id]?.totalEstimateBytes ?? 0,
            tileDone: prev[id]?.tileDone ?? 0,
            tileTotal: prev[id]?.tileTotal ?? 0,
            activeEndpoint: prev[id]?.activeEndpoint ?? 'server-extract',
            error: msg,
          },
        }));
      } finally {
        if (serverDownloadAbortRef.current.get(id) === controller) {
          serverDownloadAbortRef.current.delete(id);
        }
      }
    },
    [refreshRegions, settings.language]
  );

  const handleUpdateRegion = useCallback(
    async (regionId: string, info: RegionUpdateInfo) => {
      const serverPkg = await findReadyServerPackage(regionId);
      if (!serverPkg) {
        setProgressMap((prev) => ({
          ...prev,
          [regionId]: {
            regionId,
            status: 'error',
            phase: 'verify',
            progress: 0,
            downloadedBytes: 0,
            totalEstimateBytes: 0,
            tileDone: 0,
            tileTotal: 0,
            error: 'Update package not available on server.',
          },
        }));
        return;
      }
      const cat = getCatalogRegionById(regionId);
      const controller = new AbortController();
      serverDownloadAbortRef.current.set(regionId, controller);
      try {
        await downloadAndActivateRegionalPackage({
          pkg: serverPkg,
          displayName: cat ? cat.name[settings.language] || cat.name.en : serverPkg.regionName,
          version: info.availableVersion,
          signal: controller.signal,
          onProgress: (p) => {
            setProgressMap((prev) => ({ ...prev, [p.regionId]: p }));
          },
        });
        setUpdatesMap((prev) => {
          const next = { ...prev };
          delete next[regionId];
          return next;
        });
        setProgressMap((prev) => {
          const next = { ...prev };
          delete next[regionId];
          return next;
        });
        await refreshRegions();
      } catch (err) {
        if (err instanceof Error && err.message === 'paused') return;
      } finally {
        serverDownloadAbortRef.current.delete(regionId);
      }
    },
    [refreshRegions, settings.language]
  );

  const handleRepairRegion = useCallback(
    async (regionId: string) => {
      try {
        await repairMissingRegionChunks(regionId, (p) => {
          setProgressMap((prev) => ({ ...prev, [p.regionId]: p }));
        });
        setProgressMap((prev) => {
          const next = { ...prev };
          delete next[regionId];
          return next;
        });
        await refreshRegions();
      } catch {
        // Error already displayed on row progress bar
      }
    },
    [refreshRegions]
  );

  const handleResumeDownload = useCallback(
    async (regionId: string) => {
      // First check if there is a paused atomic update for this installed region
      const updateCursor = await getDownloadCursor(`update:${regionId}`);
      if (updateCursor?.isUpdate && updateCursor.targetSnapshotVersion && updateCursor.tileTemplate) {
        await handleUpdateRegion(regionId, {
          regionId,
          installedVersion: '',
          availableVersion: updateCursor.targetSnapshotVersion,
          availableDate: updateCursor.targetReleaseDate || new Date().toISOString().slice(0, 10),
          tileTemplate: updateCursor.tileTemplate,
          checkedAt: Date.now(),
        });
        return;
      }

      let meta = downloadMetaRef.current.get(regionId);
      if (!meta) {
        const cursor = await getDownloadCursor(regionId);
        if (cursor?.meta) {
          meta = cursor.meta;
          downloadMetaRef.current.set(regionId, meta);
        }
      }
      if (!meta) {
        const cat = getCatalogRegionById(regionId);
        if (cat) {
          meta = {
            name: cat.name[settings.language] || cat.name.en,
            bbox: cat.bbox,
            center: cat.center,
            version: cat.version,
            zoomRange: cat.pmtilesTileZoomRange,
            sourceType: 'osm-bundle',
            regionTier: cat.tier === 'country' ? 'country' : 'state',
          };
          downloadMetaRef.current.set(regionId, meta);
        }
      }
      const cat = getCatalogRegionById(regionId);
      const savedJobId = getSavedActiveExtractJobId(regionId);

      // 1. Resume any active server-side extraction job (or saved job) first
      if (cat && (savedJobId || (await getActiveServerExtractionJobForRegion(regionId)))) {
        const activeJob =
          (await getActiveServerExtractionJobForRegion(regionId)) ??
          (savedJobId ? await getServerExtractionJob(savedJobId).catch(() => null) : null);
        if (activeJob && (activeJob.status === 'queued' || activeJob.status === 'running')) {
          await handleStartDownloadRegion(cat);
          return;
        }
        if (savedJobId) {
          clearActiveExtractJobId(regionId);
        }
      }

      // 2. Resume downloadable complete server-extracted package (PMTiles + SQLite)
      const serverPkg = await findReadyServerPackage(regionId, cat?.bbox);
      if (serverPkg) {
        const prevCtrl = serverDownloadAbortRef.current.get(regionId);
        if (prevCtrl) prevCtrl.abort();
        const controller = new AbortController();
        serverDownloadAbortRef.current.set(regionId, controller);
        try {
          await downloadAndActivateRegionalPackage({
            pkg: serverPkg,
            displayName: cat ? cat.name[settings.language] || cat.name.en : serverPkg.regionName,
            version: cat?.version,
            signal: controller.signal,
            onProgress: (p) => {
              setProgressMap((prev) => ({ ...prev, [p.regionId]: p }));
            },
          });
          downloadMetaRef.current.delete(regionId);
          await refreshRegions();
        } catch (err) {
          if (err instanceof Error && err.message === 'paused') return;
        } finally {
          if (serverDownloadAbortRef.current.get(regionId) === controller) {
            serverDownloadAbortRef.current.delete(regionId);
          }
        }
        return;
      }

      // 3. For catalog regions without a ready full package, start server extraction — NEVER partial tile fallback
      if (cat) {
        await handleStartDownloadRegion(cat);
        return;
      }

      // 4. Only custom visible-area previews may resume via downloadOfflineRegionBundle
      if (!meta || meta.sourceType !== 'custom-area') return;
      try {
        await downloadOfflineRegionBundle({
          regionId,
          ...meta,
          onProgress: (p) => {
            setProgressMap((prev) => ({ ...prev, [p.regionId]: p }));
          },
        });
        downloadMetaRef.current.delete(regionId);
        await refreshRegions();
      } catch (err) {
        if (err instanceof Error && err.message === 'paused') return;
      }
    },
    [handleStartDownloadRegion, handleUpdateRegion, refreshRegions, settings.language]
  );

  const handlePauseDownload = useCallback((regionId: string) => {
    const ctrl = serverDownloadAbortRef.current.get(regionId);
    if (ctrl) {
      ctrl.abort();
      serverDownloadAbortRef.current.delete(regionId);
    }
    pauseRegionDownload(regionId);
  }, []);

  const handleDeleteRegion = useCallback(
    async (regionId: string) => {
      const ctrl = serverDownloadAbortRef.current.get(regionId);
      if (ctrl) {
        ctrl.abort();
        serverDownloadAbortRef.current.delete(regionId);
      }
      clearActiveExtractJobId(regionId);
      clearPartialDownloadCache(regionId);
      downloadMetaRef.current.delete(regionId);
      await Promise.all([
        deleteRegionComplete(regionId),
        deleteResumableDownload(regionId),
        deleteLocalSqliteDatabase(regionId),
      ]);
      unregisterLocalPmtilesArchive(regionId);
      unregisterLocalPmtilesArchive(`server-pkg-${regionId}`);
      setProgressMap((prev) => {
        const next = { ...prev };
        delete next[regionId];
        return next;
      });
      setUpdatesMap((prev) => {
        const next = { ...prev };
        delete next[regionId];
        return next;
      });
      await refreshRegions();
    },
    [refreshRegions]
  );

  const handleVerifyRegion = useCallback(
    async (regionId: string) => {
      await verifyRegionIntegrity(regionId);
      await refreshRegions();
    },
    [refreshRegions]
  );

  const handleImportPmtiles = useCallback(
    async (file: File) => {
      try {
        setPmtilesErrorToast(null);
        const record = await importLocalPmtilesFile(file);
        await refreshRegions();
        const isWorldBounds =
          record.bbox[0] <= -179 &&
          record.bbox[1] <= -84 &&
          record.bbox[2] >= 179 &&
          record.bbox[3] >= 84;
        if (!isWorldBounds) {
          setFollowCar(false);
          mapRef.current?.fitBounds(record.bbox, 48);
        }
      } catch (err) {
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Invalid or unreadable PMTiles file.';
        setPmtilesErrorToast(msg);
        window.setTimeout(() => {
          setPmtilesErrorToast((cur) => (cur === msg ? null : cur));
        }, 4500);
      }
    },
    [refreshRegions]
  );

  const handleFlyToRegion = useCallback((bbox: BBox) => {
    setFollowCar(false);
    mapRef.current?.fitBounds(bbox, 48);
  }, []);

  const toggle3D = useCallback(() => {
    const nextPitch = pitch > 18 ? 0 : Math.max(48, settings.map.defaultPitch);
    setPitch(nextPitch);
    mapRef.current?.setPitch(nextPitch);
  }, [pitch, settings.map.defaultPitch]);

  const activeCarPosition = gps.position ?? standbyPosition ?? FALLBACK_CAR_POSITION;
  const activeCarHeading = gps.heading;
  const activeSpeedKmh = gps.speedKmh;

  // Load real cached offline traffic signs, road graphs & speed segments immediately on startup & after downloads
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [storedSigns, graphs, storedSpeedSegs] = await Promise.all([
          getAllTrafficSigns(),
          getAllRoadGraphs(),
          getAllSpeedSegments(),
        ]);
        if (!cancelled) {
          setRoadGraphs(graphs);
          if (storedSpeedSegs.length > 0) {
            setSpeedSegments((prev) => {
              const byId = new Map<string, SpeedLimitSegment>();
              for (const seg of prev) byId.set(seg.id, seg);
              for (const seg of storedSpeedSegs) byId.set(seg.id, seg);
              return Array.from(byId.values()).slice(-1200);
            });
          }
        }
        let combined = storedSigns;
        if (storedSigns.length === 0 && graphs.length > 0) {
          // Fallback for regions downloaded before v2 traffic_signs store existed
          combined = graphs.flatMap((g) => extractSpeedSignsFromRoadGraph(g));
        }
        if (!cancelled && combined.length > 0) {
          setOsmTrafficSigns((prev) => {
            const seen = new Set(prev.map((s) => s.id));
            const merged = [...prev];
            for (const s of combined) {
              if (!seen.has(s.id)) merged.push(s);
            }
            return merged;
          });
        }
      } catch {
        // IndexedDB unavailable
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [installedRegions.length]);

  // Load offline downloaded region POIs immediately on startup & after downloads
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const places = await getAllStoredPlaces();
        if (!cancelled) {
          setOfflinePois(storedPlacesToMapPois(places));
        }
      } catch {
        // IndexedDB unavailable
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [installedRegions.length]);

  // Fetch genuine OSM traffic signs around active vehicle OR browsed viewport when panning freely
  const signFocusLat = followCar && gps.position ? gps.position.lat : viewportCenter.lat;
  const signFocusLon = followCar && gps.position ? gps.position.lon : viewportCenter.lon;

  useEffect(() => {
    if (!isOnline) return;
    const focus: GeoPoint = { lat: signFocusLat, lon: signFocusLon };
    const fetchKey = `${selectedRouteId ?? 'free'}:${Math.round(selectedRoute?.distanceMeters ?? 0)}:${Math.round(focus.lat * 40)}:${Math.round(focus.lon * 40)}`;
    if (lastSignFetchKeyRef.current === fetchKey) return;

    const timer = window.setTimeout(() => {
      lastSignFetchKeyRef.current = fetchKey;
      signFetchAbortRef.current?.abort();
      const ctrl = new AbortController();
      signFetchAbortRef.current = ctrl;
      const bbox = buildCorridorBBox(selectedRoute, focus, 0.032);

      fetchOverpassTrafficSigns(bbox, ctrl.signal)
        .then((fresh) => {
          if (ctrl.signal.aborted || fresh.length === 0) return;
          setOsmTrafficSigns((prev) => {
            const byId = new Map<string, TrafficSignItem>();
            for (const item of prev) byId.set(item.id, item);
            for (const item of fresh) byId.set(item.id, item);
            // Keep memory bounded on 1 GB RAM head units
            const arr = Array.from(byId.values());
            return arr.length > 420 ? arr.slice(arr.length - 420) : arr;
          });
          // Cache fetched corridor signs into IndexedDB under a rotating cache key so offline driving sees them too
          void saveTrafficSignsForRegion('live-corridor-cache', fresh.slice(0, 180)).catch(() => {});
        })
        .catch(() => {
          // Offline / mirror busy — keep already-cached & route-derived signs visible
        });
    }, selectedRoute ? 180 : 520);

    return () => {
      window.clearTimeout(timer);
    };
  }, [isOnline, selectedRoute, selectedRouteId, signFocusLat, signFocusLon]);

  // Fetch genuine OSM directional speed-limit segments via Overpass when online & persist for offline use
  useEffect(() => {
    if (!isOnline) return;
    const focus: GeoPoint = { lat: signFocusLat, lon: signFocusLon };
    const fetchKey = `${selectedRouteId ?? 'free'}:${Math.round(focus.lat * 55)}:${Math.round(focus.lon * 55)}`;
    if (lastSpeedFetchKeyRef.current === fetchKey) return;

    const timer = window.setTimeout(() => {
      speedFetchAbortRef.current?.abort();
      const ctrl = new AbortController();
      speedFetchAbortRef.current = ctrl;
      const bbox = buildCorridorBBox(selectedRoute, focus, 0.022);

      fetchOverpassSpeedSegments(bbox, ctrl.signal)
        .then((fresh) => {
          if (ctrl.signal.aborted || fresh.length === 0) return;
          lastSpeedFetchKeyRef.current = fetchKey;
          setSpeedSegments((prev) => {
            const byId = new Map<string, SpeedLimitSegment>();
            for (const seg of prev) byId.set(seg.id, seg);
            for (const seg of fresh) byId.set(seg.id, seg);
            const arr = Array.from(byId.values());
            return arr.length > 1200 ? arr.slice(arr.length - 1200) : arr;
          });
          void mergeLiveSpeedSegments(fresh).catch(() => {});
        })
        .catch(() => {
          // Keep cached offline speed segments on transient Overpass timeout
        });
    }, selectedRoute ? 240 : 600);

    return () => {
      window.clearTimeout(timer);
    };
  }, [isOnline, selectedRoute, selectedRouteId, signFocusLat, signFocusLon]);

  // Fetch exact Valhalla OSM carriageway speed spans along the active route when online
  useEffect(() => {
    if (!isOnline || !selectedRoute || selectedRoute.coordinates.length < 2) return;
    const c0 = selectedRoute.coordinates[0];
    const cN = selectedRoute.coordinates[selectedRoute.coordinates.length - 1];
    const routeKey = `${selectedRoute.id}:${Math.round(selectedRoute.distanceMeters)}:${c0[0].toFixed(4)},${c0[1].toFixed(4)}->${cN[0].toFixed(4)},${cN[1].toFixed(4)}`;
    if (lastValhallaRouteKeyRef.current === routeKey) return;

    const ctrl = new AbortController();
    fetchValhallaRouteSpeedSpans(selectedRoute, ctrl.signal)
      .then(({ spans, segments }) => {
        if (ctrl.signal.aborted) return;
        if (spans.length > 0 || segments.length > 0) {
          lastValhallaRouteKeyRef.current = routeKey;
        }
        if (spans.length > 0) {
          setRouteSpeedSpansMap((prev) => ({ ...prev, [selectedRoute.id]: spans }));
        }
        if (segments.length > 0) {
          setSpeedSegments((prev) => {
            const byId = new Map<string, SpeedLimitSegment>();
            for (const seg of prev) byId.set(seg.id, seg);
            for (const seg of segments) byId.set(seg.id, seg);
            const arr = Array.from(byId.values());
            return arr.length > 1200 ? arr.slice(arr.length - 1200) : arr;
          });
          void mergeLiveSpeedSegments(segments).catch(() => {});
        }
      })
      .catch(() => {
        // Valhalla optional enhancement
      });

    return () => {
      ctrl.abort();
    };
  }, [isOnline, selectedRoute]);

  // Track short GPS breadcrumb trail for online free-drive Valhalla map matching
  useEffect(() => {
    if (!gps.position) return;
    const now = Date.now();
    const trail = freeDriveTrailRef.current;
    const last = trail[trail.length - 1];
    if (!last || haversineMeters(last, gps.position) >= 12) {
      trail.push({ lat: gps.position.lat, lon: gps.position.lon, ts: now });
      if (trail.length > 8) trail.shift();
    }

    if (
      isOnline &&
      !selectedRoute &&
      gps.active &&
      trail.length >= 2 &&
      now - lastValhallaFreeDriveAtRef.current > 9000
    ) {
      lastValhallaFreeDriveAtRef.current = now;
      valhallaFreeDriveAbortRef.current?.abort();
      const ctrl = new AbortController();
      valhallaFreeDriveAbortRef.current = ctrl;
      fetchValhallaFreeDriveMatch([...trail], ctrl.signal)
        .then((seg) => {
          if (ctrl.signal.aborted || !seg) return;
          setSpeedSegments((prev) => {
            const byId = new Map<string, SpeedLimitSegment>();
            for (const item of prev) byId.set(item.id, item);
            byId.set(seg.id, seg);
            return Array.from(byId.values()).slice(-1200);
          });
          void mergeLiveSpeedSegments([seg]).catch(() => {});
        })
        .catch(() => {});
    }
  }, [gps.position, gps.active, isOnline, selectedRoute]);

  // Re-trigger PMTiles speed-segment extraction when local PMTiles archives register/update
  useEffect(() => {
    return subscribeLocalPmtilesChange(() => {
      setLocalPmtilesTick((n) => n + 1);
    });
  }, []);

  // Read any maxspeed tags and local road classifications directly from loaded local PMTiles tiles around current vehicle position
  useEffect(() => {
    if (!activeCarPosition) return;
    const tile = lonLatToTile(activeCarPosition.lon, activeCarPosition.lat, 14);
    const tileKey = `${localPmtilesTick}:14/${tile.x}/${tile.y}`;
    if (lastPmtilesSpeedTileKeyRef.current === tileKey) return;

    let cancelled = false;
    extractSpeedSegmentsFromLocalPmtilesNear(activeCarPosition)
      .then((pmSegs) => {
        if (cancelled) return;
        lastPmtilesSpeedTileKeyRef.current = tileKey;
        if (pmSegs.length === 0) return;
        setSpeedSegments((prev) => {
          const byId = new Map<string, SpeedLimitSegment>();
          for (const seg of prev) byId.set(seg.id, seg);
          for (const seg of pmSegs) byId.set(seg.id, seg);
          return Array.from(byId.values()).slice(-1200);
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activeCarPosition, localPmtilesTick]);

  // Fetch genuine OSM POIs (fuel stations, shops, restaurants, named buildings) near viewport or driving focus
  useEffect(() => {
    if (!isOnline) return;
    const focus: GeoPoint = { lat: signFocusLat, lon: signFocusLon };
    const fetchKey = `${Math.round(focus.lat * 45)}:${Math.round(focus.lon * 45)}`;
    if (lastPoiFetchKeyRef.current === fetchKey) return;

    const timer = window.setTimeout(() => {
      lastPoiFetchKeyRef.current = fetchKey;
      poiFetchAbortRef.current?.abort();
      const ctrl = new AbortController();
      poiFetchAbortRef.current = ctrl;
      const bbox: BBox = [
        focus.lon - 0.032,
        focus.lat - 0.024,
        focus.lon + 0.032,
        focus.lat + 0.024,
      ];

      fetchOverpassPois(bbox, ctrl.signal)
        .then((fresh) => {
          if (ctrl.signal.aborted || fresh.length === 0) return;
          setOsmPois((prev) => {
            const byId = new Map<string, MapPoiFeature>();
            for (const item of prev) byId.set(item.id, item);
            for (const item of fresh) byId.set(item.id, item);
            const arr = Array.from(byId.values());
            if (arr.length <= 500) return arr;
            arr.sort((a, b) => a.priorityRank - b.priorityRank);
            return arr.slice(0, 500);
          });
        })
        .catch(() => {
          // Keep offline/cached POIs cleanly
        });
    }, 550);

    return () => {
      window.clearTimeout(timer);
    };
  }, [isOnline, signFocusLat, signFocusLon]);

  const resolvedQualityTier = useMemo(
    () => resolveQualityTier(settings.map.qualityTier, settings.map.performanceMode),
    [settings.map.qualityTier, settings.map.performanceMode]
  );

  // Fetch genuine OSM 3D building heights, levels, and roof shapes near focus
  useEffect(() => {
    if (!isOnline || !settings.map.show3DBuildings || resolvedQualityTier === 'lite') {
      return;
    }
    const focus: GeoPoint = { lat: signFocusLat, lon: signFocusLon };
    const fetchKey = `${Math.round(focus.lat * 200)}:${Math.round(focus.lon * 200)}`;
    if (lastBldgFetchKeyRef.current === fetchKey) return;

    const timer = window.setTimeout(() => {
      lastBldgFetchKeyRef.current = fetchKey;
      bldgFetchAbortRef.current?.abort();
      const ctrl = new AbortController();
      bldgFetchAbortRef.current = ctrl;
      const bbox: BBox = [
        focus.lon - 0.0044,
        focus.lat - 0.0036,
        focus.lon + 0.0044,
        focus.lat + 0.0036,
      ];

      fetchOverpassBuildings(bbox, ctrl.signal)
        .then((fresh) => {
          if (ctrl.signal.aborted || fresh.length === 0) return;
          setOsmBuildings((prev) => {
            const byId = new Map<string, OsmBuildingFeature>();
            for (const b of prev) byId.set(b.id, b);
            for (const b of fresh) byId.set(b.id, b);
            const arr = Array.from(byId.values());
            if (arr.length <= 360) return arr;
            arr.sort(
              (a, b) =>
                haversineMeters(focus, { lat: a.centerLat, lon: a.centerLon }) -
                haversineMeters(focus, { lat: b.centerLat, lon: b.centerLon })
            );
            return arr.slice(0, 360);
          });
        })
        .catch(() => {
          // Offline / mirror busy — vector-tile 3D buildings remain seamlessly visible
        });
    }, 1150);

    return () => {
      window.clearTimeout(timer);
    };
  }, [isOnline, settings.map.show3DBuildings, resolvedQualityTier, signFocusLat, signFocusLon]);

  const mapPois = useMemo(() => {
    const visibleMap = settings.map.visiblePoiCategories;
    const isCatVisible = (cat: string) => (visibleMap ? visibleMap[cat as keyof typeof visibleMap] !== false : true);
    if (osmPois.length === 0) return offlinePois.filter((p) => isCatVisible(p.category));
    if (offlinePois.length === 0) return osmPois.filter((p) => isCatVisible(p.category));
    const byKey = new Map<string, MapPoiFeature>();
    for (const p of offlinePois) {
      if (!isCatVisible(p.category)) continue;
      byKey.set(`${p.name.toLowerCase()}:${Math.round(p.lat * 1000)}:${Math.round(p.lon * 1000)}`, p);
    }
    for (const p of osmPois) {
      if (!isCatVisible(p.category)) continue;
      byKey.set(`${p.name.toLowerCase()}:${Math.round(p.lat * 1000)}:${Math.round(p.lon * 1000)}`, p);
    }
    return Array.from(byKey.values());
  }, [osmPois, offlinePois, settings.map.visiblePoiCategories]);

  // Synchronously derive route-attached signs (gantries, exit boards, road shields, lane boards)
  // and align all real OSM signs to the active route direction (never invents missing values!)
  const trafficSigns = useMemo(() => {
    const routeSigns = selectedRoute ? buildRouteTrafficSigns(selectedRoute) : [];
    return alignAndMergeSignsWithRoute(routeSigns, osmTrafficSigns, selectedRoute);
  }, [selectedRoute, osmTrafficSigns]);

  const displaySpeed =
    settings.map.units === 'mi'
      ? Math.round(activeSpeedKmh * 0.621371)
      : activeSpeedKmh;

  const activeManeuver = selectedRoute?.maneuvers[currentManeuverIndex] ?? null;
  const nextManeuver = selectedRoute?.maneuvers[currentManeuverIndex + 1] ?? null;
  const etaMs = remainingSec > 0 ? Date.now() + remainingSec * 1000 : null;
  const currentRoadRef =
    selectedRoute?.maneuvers[Math.max(0, currentManeuverIndex - 1)]?.roadRef ??
    activeManeuver?.roadRef ??
    null;

  const routeSegMatch = useMemo(() => {
    if (!selectedRoute || !activeCarPosition || selectedRoute.coordinates.length < 2) return null;
    return closestPointOnRoute(activeCarPosition, selectedRoute.coordinates);
  }, [selectedRoute, activeCarPosition]);

  const activeRouteWithSpans = useMemo(() => {
    if (!selectedRoute) return null;
    const extraSpans = routeSpeedSpansMap[selectedRoute.id];
    return extraSpans && extraSpans.length > 0
      ? { ...selectedRoute, speedSpans: extraSpans }
      : selectedRoute;
  }, [selectedRoute, routeSpeedSpansMap]);

  const resolvedSpeedLimit = useMemo(() => {
    const candidate = resolveLiveSpeedLimit({
      carPosition: activeCarPosition,
      carHeading: activeCarHeading,
      carSpeedKmh: activeSpeedKmh,
      activeRoute: activeRouteWithSpans,
      routeSegmentIndex: liveRouteSegmentIndex ?? routeSegMatch?.segmentIndex ?? null,
      routeOffDistanceMeters: liveRouteOffDist ?? routeSegMatch?.distanceMeters ?? null,
      activeManeuver,
      currentRoadRef,
      speedSegments,
      roadGraphs,
      trafficSigns,
      isOnline,
    });
    return speedLimitStabilizerRef.current.update(candidate);
  }, [
    activeCarPosition,
    activeCarHeading,
    activeSpeedKmh,
    activeRouteWithSpans,
    liveRouteSegmentIndex,
    liveRouteOffDist,
    routeSegMatch,
    activeManeuver,
    currentRoadRef,
    speedSegments,
    roadGraphs,
    trafficSigns,
    isOnline,
  ]);

  const postedMaxspeedKmh =
    resolvedSpeedLimit.status === 'known' && resolvedSpeedLimit.speedValue !== null
      ? settings.map.units === 'mi' && resolvedSpeedLimit.unit === 'km/h'
        ? Math.round((resolvedSpeedLimit.speedValue * 0.621371) / 5) * 5
        : resolvedSpeedLimit.speedValue
      : null;
  const isUnlimitedSpeed = resolvedSpeedLimit.status === 'unlimited';
  const junctionZoomActive = Boolean(
    isNavigating &&
      activeManeuver?.isJunction &&
      distanceToNextTurn >= 0 &&
      distanceToNextTurn <= 680
  );
  const isAutobahnExitManeuver = Boolean(
    activeManeuver &&
      activeManeuver.type !== 'depart' &&
      (activeManeuver.type === 'off-ramp' ||
        ((activeManeuver.type === 'fork-right' || activeManeuver.type === 'fork-left') &&
          /^(A|Autobahn)\s?\d+/i.test(activeManeuver.roadRef ?? currentRoadRef ?? '')) ||
        (activeManeuver.isJunction &&
          activeManeuver.type !== 'roundabout' &&
          Boolean(activeManeuver.exits) &&
          /^(A|Autobahn)\s?\d+/i.test(activeManeuver.roadRef ?? currentRoadRef ?? '')))
  );
  const exitSplitActive = Boolean(
    isNavigating &&
      selectedRoute &&
      !hasArrived &&
      isAutobahnExitManeuver &&
      activeSpeedKmh >= 20 &&
      distanceToNextTurn >= 0 &&
      distanceToNextTurn <= 320
  );

  const effectiveVehicleIcon = useMemo(
    () =>
      resolveEffectiveVehicleIcon(
        settings.vehicleIcon.iconId,
        settings.routing.vehicle,
        settings.vehicleIcon.autoMatchMode
      ),
    [settings.vehicleIcon.iconId, settings.routing.vehicle, settings.vehicleIcon.autoMatchMode]
  );

  const rawNearLat = gps.position?.lat ?? viewportCenter.lat;
  const rawNearLon = gps.position?.lon ?? viewportCenter.lon;
  const nearLatBucket = Math.round(rawNearLat * 200);
  const nearLonBucket = Math.round(rawNearLon * 200);
  const searchNear = useMemo<GeoPoint>(
    () => ({
      lat: nearLatBucket / 200,
      lon: nearLonBucket / 200,
    }),
    [nearLatBucket, nearLonBucket]
  );

  return (
    <div dir="ltr" className="relative w-full h-full flex flex-row overflow-hidden bg-slate-200 dark:bg-slate-950">
      {showSplash && <SplashScreen onDone={() => setShowSplash(false)} />}

      {/* Left / Main Navigation Map Pane + Scoped Driving HUD */}
      <div
        dir={t.dir}
        className={`relative h-full min-w-0 overflow-hidden transition-[width] duration-300 ease-out ${
          exitSplitActive ? 'w-[52%]' : 'w-full'
        }`}
      >
        {/* Full-Screen / Left-Pane 3D Interactive Map */}
        <MapViewport
          ref={mapRef}
          effectiveTheme={effectiveTheme}
          isOnline={isOnline}
          mapPrefs={settings.map}
          qualityTier={resolvedQualityTier}
          carPosition={activeCarPosition}
          initialCenter={standbyPosition ?? FALLBACK_CAR_POSITION}
          carHeading={activeCarHeading}
          carSpeedKmh={activeSpeedKmh}
          isNavigating={isNavigating}
          junctionZoomActive={junctionZoomActive}
          activeManeuver={activeManeuver}
          distanceToNextTurn={distanceToNextTurn}
          followCar={followCar}
          selectedPlace={selectedPlace}
          routes={routes}
          selectedRouteId={selectedRouteId}
          trafficSigns={trafficSigns}
          mapPois={mapPois}
          osmBuildings={osmBuildings}
          routeColor={settings.uiTheme.route}
          vehicleIconId={effectiveVehicleIcon}
          vehicleColor={settings.vehicleIcon.color}
          onUserPan={() => setFollowCar(false)}
          onManualZoomChange={setManualZoomActive}
          onMapLongPressOrClick={handleMapClick}
          onSelectMapPoi={handleSelectMapPoi}
          onBearingChange={setBearing}
          onPitchChange={setPitch}
          onRouteLineClick={(rid) => setSelectedRouteId(rid)}
          onViewportMoveEnd={setViewportCenter}
        />

        {/* Top Floating Zone: Autobahn Overhead Sign Banner OR Clean Search Bar with Official Logo */}
        <div className="absolute top-0 inset-x-0 z-20 safe-top safe-x pointer-events-none flex flex-col gap-2">
        {isNavigating && activeManeuver ? (
          <HighwaySignBanner
            maneuver={activeManeuver}
            nextManeuver={nextManeuver}
            distanceMeters={distanceToNextTurn}
            units={settings.map.units}
            isRerouting={isRerouting}
            voiceEnabled={settings.voice.enabled}
            onToggleVoice={() => {
              const nextEnabled = !settings.voice.enabled;
              if (nextEnabled) {
                unlockAudioPlayback();
              } else {
                stopSpeaking();
              }
              updateSettings((prev) => ({
                ...prev,
                voice: { ...prev.voice, enabled: nextEnabled },
              }));
            }}
            t={t}
          />
        ) : (
          <div className="max-w-3xl w-full mx-auto flex items-center gap-2.5 pointer-events-auto">
            {/* Official Achour Logo acts as the Settings button (shows subtle badge when map updates exist) */}
            <button
              type="button"
              onClick={() => setDrawer('settings')}
              aria-label={t.openSettings}
              title={t.openSettings}
              style={{
                backgroundColor: 'var(--ui-control-bg)',
                borderColor: 'var(--ui-control-border)',
                color: 'var(--ui-control-text)',
              }}
              className="relative w-14 h-14 p-0.5 shrink-0 rounded-2xl backdrop-blur-md shadow-lg border flex items-center justify-center hover:opacity-95 transition-all"
            >
              <span className="w-full h-full rounded-[13px] overflow-hidden flex items-center justify-center">
                <img
                  src={OFFICIAL_LOGO_URL}
                  alt="Achour Navigation"
                  className="w-full h-full object-contain"
                />
              </span>
              {totalAvailableUpdatesCount > 0 && (
                <span
                  aria-label="Map updates available"
                  className="absolute -top-1 -end-1 min-w-[20px] h-5 px-1 rounded-full bg-amber-500 text-slate-950 text-[11px] font-bold font-data flex items-center justify-center shadow ring-2 ring-white dark:ring-slate-900"
                >
                  {totalAvailableUpdatesCount}
                </span>
              )}
            </button>

            <div
              style={{
                backgroundColor: 'var(--ui-control-bg)',
                borderColor: 'var(--ui-control-border)',
                color: 'var(--ui-control-text)',
              }}
              className="flex-1 h-14 ps-4 pe-1.5 rounded-2xl backdrop-blur-md shadow-lg border flex items-center gap-1.5 min-w-0 transition-all"
            >
              <button
                type="button"
                onClick={() => setDrawer('search')}
                className="flex-1 h-full flex items-center gap-2.5 min-w-0 text-start hover:opacity-95 transition-opacity"
              >
                <span
                  style={{
                    color: selectedPlace ? 'var(--ui-control-text)' : 'var(--ui-control-muted)',
                  }}
                  className="text-base truncate flex-1 text-start"
                >
                  {selectedPlace ? selectedPlace.name : t.searchPlaceholder}
                </span>
                <Search className="w-5 h-5 shrink-0" style={{ color: 'var(--ui-control-text)' }} />
              </button>

              <span
                aria-hidden="true"
                className="w-px h-6 shrink-0 rounded-full opacity-35"
                style={{ backgroundColor: 'var(--ui-control-text)' }}
              />

              <button
                type="button"
                onClick={handleStartVoiceSearch}
                aria-label={t.voiceSearchLabel}
                title={t.voiceSearchLabel}
                style={
                  voicePhase === 'listening-query' || voicePhase === 'listening-confirm'
                    ? {
                        backgroundColor: 'var(--ui-control-active-bg)',
                        color: 'var(--ui-control-active-text)',
                        boxShadow: '0 0 0 3px var(--ui-control-ring)',
                      }
                    : {
                        color: 'var(--ui-control-text)',
                      }
                }
                className={`w-11 h-11 shrink-0 rounded-xl flex items-center justify-center hover:bg-white/15 active:scale-95 transition-all ${
                  voicePhase === 'listening-query' || voicePhase === 'listening-confirm'
                    ? 'animate-pulse'
                    : ''
                }`}
              >
                <Mic className="w-5 h-5" />
              </button>
            </div>
          </div>
        )}

        {voicePhase !== 'idle' && (
          <VoiceSearchCard
            phase={voicePhase}
            transcript={voiceTranscript}
            matchedName={voiceTargetPlace ? voiceTargetPlace.name : null}
            errorMessage={voiceError}
            onConfirmStart={() => void handleConfirmVoiceNavigation()}
            onStopListening={handleStopVoiceListening}
            onRetry={handleStartVoiceSearch}
            onCancel={() => cancelVoiceSearch(voicePhase === 'confirming' || voicePhase === 'listening-confirm')}
            t={t}
          />
        )}


        {offlineToastVisible && (
          <div className="pointer-events-auto mx-auto px-3.5 py-1.5 rounded-xl bg-amber-600 text-white text-xs font-medium shadow transition-opacity duration-300">
            {t.offlineNetworkBanner}
          </div>
        )}

        {gps.permissionError && (
          <div className="pointer-events-auto mx-auto px-3.5 py-1.5 rounded-xl bg-red-600 text-white text-xs font-medium shadow flex items-center gap-2">
            <span>{gps.permissionError}</span>
            <button
              type="button"
              onClick={() => setGps((p) => ({ ...p, permissionError: null }))}
              aria-label={t.close}
              className="p-0.5 hover:opacity-80"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Automotive Side Map Controls (NO Satellite, NO clutter) */}
      <div className="absolute end-3 sm:end-4 top-1/2 -translate-y-1/2 z-20 flex flex-col gap-2.5">
        <button
          type="button"
          onClick={() => mapRef.current?.resetNorth()}
          aria-label={t.resetNorth}
          title={t.resetNorth}
          style={{
            backgroundColor: 'var(--ui-control-bg)',
            borderColor: 'var(--ui-control-border)',
            color: 'var(--ui-control-text)',
          }}
          className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl backdrop-blur-md shadow-lg border flex items-center justify-center hover:opacity-95 transition-all"
        >
          <Compass
            className="w-5 h-5 sm:w-6 sm:h-6 transition-transform duration-150"
            style={{ color: 'var(--ui-control-text)', transform: `rotate(${-bearing}deg)` }}
          />
        </button>

        <button
          type="button"
          onClick={toggle3D}
          aria-label={t.toggle3D}
          title={t.toggle3D}
          style={
            pitch > 18
              ? {
                  backgroundColor: 'var(--ui-control-active-bg)',
                  borderColor: 'var(--ui-control-active-border)',
                  color: 'var(--ui-control-active-text)',
                  boxShadow: '0 0 0 2px var(--ui-control-ring)',
                }
              : {
                  backgroundColor: 'var(--ui-control-bg)',
                  borderColor: 'var(--ui-control-border)',
                  color: 'var(--ui-control-text)',
                }
          }
          className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl backdrop-blur-md shadow-lg border text-sm font-bold flex items-center justify-center hover:opacity-95 transition-all"
        >
          {pitch > 18 ? '3D' : '2D'}
        </button>

        <button
          type="button"
          onClick={handleLocateMe}
          aria-label={t.locateMe}
          title={t.locateMe}
          style={
            followCar && !manualZoomActive
              ? {
                  backgroundColor: 'var(--ui-control-active-bg)',
                  borderColor: 'var(--ui-control-active-border)',
                  color: 'var(--ui-control-active-text)',
                  boxShadow: '0 0 0 2px var(--ui-control-ring)',
                }
              : {
                  backgroundColor: 'var(--ui-control-bg)',
                  borderColor: 'var(--ui-control-border)',
                  color: 'var(--ui-control-text)',
                }
          }
          className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl backdrop-blur-md shadow-lg border flex items-center justify-center hover:opacity-95 transition-all"
        >
          <LocateFixed className="w-5 h-5 sm:w-6 sm:h-6" />
        </button>
      </div>

      {/* One-tap Re-center / Resume Auto-Follow button when user manually zoomed or panned during navigation */}
      {isNavigating && !hasArrived && (!followCar || manualZoomActive) && (
        <div className="absolute inset-x-0 z-20 flex justify-center pointer-events-none bottom-24 sm:bottom-24">
          <button
            type="button"
            onClick={handleResumeAutoFollow}
            style={{
              backgroundColor: 'var(--ui-control-active-bg)',
              borderColor: 'var(--ui-control-active-border)',
              color: 'var(--ui-control-active-text)',
              boxShadow: '0 8px 24px rgba(0,0,0,0.28), 0 0 0 2px var(--ui-control-ring)',
            }}
            className="pointer-events-auto min-h-[46px] px-4 rounded-2xl text-sm font-bold border flex items-center gap-2 hover:opacity-95 transition-all"
          >
            <LocateFixed className="w-4 h-4 shrink-0" />
            <span>{t.resumeAutoFollow}</span>
          </button>
        </div>
      )}

      {/* Real Legal Speed Limit Sign (known numeric, unlimited Autobahn DE-282, or honest '—' fallback) + Live Speedometer */}
      {(gps.active || isNavigating) && (
        <div className="absolute start-3 sm:start-4 z-20 flex flex-col items-center gap-2.5 bottom-28 sm:bottom-24">
          {postedMaxspeedKmh !== null ? (
            <div
              className={`w-16 h-16 sm:w-18 sm:h-18 rounded-full bg-white text-slate-950 border-[6px] ${
                resolvedSpeedLimit.isTemporary ? 'border-[#d97706]' : 'border-[#dc2626]'
              } shadow-xl flex items-center justify-center font-data text-2xl font-bold leading-none`}
              aria-label={`Speed limit ${postedMaxspeedKmh}`}
              title={resolvedSpeedLimit.conditionalNote || resolvedSpeedLimit.rawTag || undefined}
            >
              {postedMaxspeedKmh}
            </div>
          ) : isUnlimitedSpeed ? (
            <div
              className="w-16 h-16 sm:w-18 sm:h-18 rounded-full bg-white text-slate-800 border-[4px] border-slate-400 shadow-xl flex items-center justify-center font-data text-xl font-bold leading-none relative overflow-hidden"
              aria-label={t.speedLimitUnlimited}
              title={t.speedLimitUnlimited}
            >
              <span
                aria-hidden="true"
                className="absolute inset-0 opacity-20"
                style={{
                  backgroundImage:
                    'repeating-linear-gradient(-45deg, #334155 0px, #334155 2px, transparent 2px, transparent 6px)',
                }}
              />
              <span className="relative z-10">∞</span>
            </div>
          ) : (
            <div
              style={{
                backgroundColor: 'var(--ui-control-bg)',
                borderColor: 'var(--ui-control-border)',
                color: 'var(--ui-control-muted)',
              }}
              className="w-16 h-16 sm:w-18 sm:h-18 rounded-full backdrop-blur-md border-[4px] shadow-lg flex items-center justify-center font-data text-xl font-bold leading-none"
              aria-label={t.speedLimitUnknown}
              title={t.speedLimitNoDataNote}
            >
              —
            </div>
          )}
          <div
            style={{
              backgroundColor: 'var(--ui-control-bg)',
              borderColor: 'var(--ui-control-border)',
              color: 'var(--ui-control-text)',
            }}
            className="w-16 h-16 sm:w-18 sm:h-18 rounded-2xl backdrop-blur-md shadow-xl border flex flex-col items-center justify-center"
          >
            <span className="font-data text-2xl font-bold leading-none">
              {displaySpeed}
            </span>
            <span
              style={{ color: 'var(--ui-control-muted)' }}
              className="text-[11px] font-medium mt-0.5"
            >
              {settings.map.units === 'mi' ? 'mph' : t.speedLabel}
            </span>
          </div>
        </div>
      )}

      {/* Arrival Banner */}
      {hasArrived && selectedPlace && (
        <div className="absolute inset-x-4 bottom-28 z-30 max-w-md mx-auto rounded-2xl bg-emerald-700 text-white p-5 shadow-2xl flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-lg font-bold">{t.arrivedTitle}</div>
            <div className="text-sm text-emerald-100 truncate">{selectedPlace.name}</div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={stopNavigation}
              className="min-h-[44px] px-4 rounded-xl bg-white text-emerald-800 font-semibold text-sm"
            >
              {t.close}
            </button>
          </div>
        </div>
      )}

      {/* Inspected POI Card when tapping a fuel station, shop or building while actively navigating */}
      {isNavigating && inspectedPoi && !hasArrived && (
        <div className="absolute inset-x-0 z-30 safe-x pointer-events-none bottom-28 sm:bottom-24">
          <div
            style={{ backgroundColor: 'var(--ui-surface-glass, rgba(255,255,255,0.97))' }}
            className="pointer-events-auto max-w-md mx-auto rounded-2xl backdrop-blur-md text-slate-900 dark:text-slate-100 shadow-2xl border border-slate-200/80 dark:border-slate-700/80 p-3.5 space-y-2.5"
          >
            <div className="flex items-start justify-between gap-2.5">
              <div className="min-w-0 flex-1">
                <div className="text-sm sm:text-base font-bold truncate">{inspectedPoi.name}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {t.categories[inspectedPoi.category]}
                  </span>
                  {inspectedPoi.brand && inspectedPoi.brand !== inspectedPoi.name && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        {t.brandLabel}: {inspectedPoi.brand}
                      </span>
                    </>
                  )}
                  {activeCarPosition && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-data">
                        {formatDistance(
                          haversineMeters(activeCarPosition, {
                            lat: inspectedPoi.lat,
                            lon: inspectedPoi.lon,
                          }),
                          settings.map.units
                        )}
                      </span>
                    </>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectedPoi(null)}
                aria-label={t.close}
                className="w-9 h-9 shrink-0 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center hover:bg-slate-200 dark:hover:bg-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {(inspectedPoi.street || inspectedPoi.city || inspectedPoi.openingHours) && (
              <div className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
                {(inspectedPoi.street || inspectedPoi.city) && (
                  <div className="flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                    <span className="truncate">
                      {[
                        [inspectedPoi.street, inspectedPoi.houseNumber].filter(Boolean).join(' '),
                        [inspectedPoi.postcode, inspectedPoi.city].filter(Boolean).join(' '),
                      ]
                        .filter(Boolean)
                        .join(', ')}
                    </span>
                  </div>
                )}
                {inspectedPoi.openingHours && (
                  <div className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                    <span className="font-data truncate">{inspectedPoi.openingHours}</span>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                const next = inspectedPoi;
                setInspectedPoi(null);
                handleSelectPlace(next);
              }}
              style={{ backgroundColor: 'var(--ui-interactive)' }}
              className="w-full min-h-[42px] px-4 rounded-xl hover:opacity-95 text-white text-sm font-bold flex items-center justify-center gap-2 transition-opacity"
            >
              <Navigation className="w-4 h-4" />
              <span>{t.setNewDestination}</span>
            </button>
          </div>
        </div>
      )}

      {/* Active Navigation Minimal Highway HUD (matching reference corners without a cluttered bottom bar) */}
      {isNavigating && selectedRoute && !hasArrived && (
        <div className="absolute inset-x-0 bottom-0 z-20 safe-bottom safe-x pointer-events-none flex flex-col gap-2">
          <div className="max-w-3xl w-full mx-auto flex items-end justify-between gap-3">
            {/* Start Corner: Flag + Distance + Duration */}
            <div
              style={{
                backgroundColor: 'var(--ui-control-bg)',
                borderColor: 'var(--ui-control-border)',
                color: 'var(--ui-control-text)',
              }}
              className="pointer-events-auto rounded-2xl backdrop-blur-md shadow-xl border px-4 py-2.5 flex items-center gap-3"
            >
              <Flag className="w-5 h-5 shrink-0" style={{ color: 'var(--ui-control-text)' }} />
              <div className="leading-tight">
                <div className="font-data text-lg sm:text-xl font-bold whitespace-nowrap">
                  {formatDistance(remainingDist, settings.map.units)}
                </div>
                <div
                  style={{ color: 'var(--ui-control-muted)' }}
                  className="font-data text-xs font-semibold whitespace-nowrap"
                >
                  {formatDuration(remainingSec)}
                </div>
              </div>
            </div>

            {/* End Corner: ETA + Steps + End button */}
            <div
              style={{
                backgroundColor: 'var(--ui-control-bg)',
                borderColor: 'var(--ui-control-border)',
                color: 'var(--ui-control-text)',
              }}
              className="pointer-events-auto rounded-2xl backdrop-blur-md shadow-xl border px-3.5 py-2.5 flex items-center gap-2.5"
            >
              {etaMs && (
                <div
                  style={{ borderColor: 'var(--ui-control-border)' }}
                  className="leading-tight pe-2 border-e"
                >
                  <div className="font-data text-lg sm:text-xl font-bold whitespace-nowrap">
                    {formatEta(etaMs)}
                  </div>
                  <div
                    style={{ color: 'var(--ui-control-muted)' }}
                    className="text-[11px] font-medium whitespace-nowrap"
                  >
                    {t.arrivalShort}
                  </div>
                </div>
              )}
              <button
                type="button"
                onClick={() => setDrawer('route-steps')}
                aria-label={t.routeSteps}
                style={{
                  backgroundColor: 'var(--ui-control-active-bg)',
                  borderColor: 'var(--ui-control-active-border)',
                  color: 'var(--ui-control-active-text)',
                }}
                className="w-11 h-11 rounded-xl border flex items-center justify-center hover:opacity-95 transition-opacity"
              >
                <List className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={stopNavigation}
                aria-label={t.stopNavigation}
                className="w-11 h-11 rounded-xl bg-red-600 hover:bg-red-700 flex items-center justify-center text-white"
              >
                <Square className="w-4 h-4 fill-current" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pre-Navigation Route Preview Card */}
      {!isNavigating && (selectedPlace || routeLoading || routeError) && !hasArrived && (
        <div className="absolute inset-x-0 bottom-0 z-20 safe-bottom safe-x pointer-events-none">
          <div
            style={{ backgroundColor: 'var(--ui-surface-glass, rgba(255,255,255,0.96))' }}
            className="pointer-events-auto max-w-2xl mx-auto rounded-2xl backdrop-blur-md text-slate-900 dark:text-slate-100 shadow-2xl border border-slate-200/80 dark:border-slate-700/80 p-4 space-y-3"
          >
            {/* Destination Title & Close */}
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-base sm:text-lg font-bold truncate">
                  {selectedPlace?.name}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  {routeLoading && <span>{t.calculatingRoute}</span>}
                  {!routeLoading && routeError && (
                    <span className="text-red-600 dark:text-red-400 font-medium">
                      {routeError}
                    </span>
                  )}
                  {!routeLoading && selectedRoute && (
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      {t.vehicleNames[settings.routing.vehicle]}
                    </span>
                  )}
                </div>

                {/* Authentic OSM POI details (rendered strictly when fields exist in OSM) */}
                {selectedPlace &&
                  (selectedPlace.brand ||
                    selectedPlace.street ||
                    selectedPlace.city ||
                    selectedPlace.openingHours ||
                    selectedPlace.osmTypeTag) && (
                    <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1 text-xs text-slate-600 dark:text-slate-300">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">
                          {t.categories[selectedPlace.category]}
                        </span>
                        {selectedPlace.brand && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              {t.brandLabel}: {selectedPlace.brand}
                            </span>
                          </>
                        )}
                        {selectedPlace.osmTypeTag && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-data text-[11px] text-slate-400">
                              {selectedPlace.osmTypeTag}
                            </span>
                          </>
                        )}
                      </div>
                      {(selectedPlace.street || selectedPlace.city) && (
                        <div className="flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                          <span className="truncate">
                            {[
                              [selectedPlace.street, selectedPlace.houseNumber]
                                .filter(Boolean)
                                .join(' '),
                              [selectedPlace.postcode, selectedPlace.city]
                                .filter(Boolean)
                                .join(' '),
                            ]
                              .filter(Boolean)
                              .join(', ')}
                          </span>
                        </div>
                      )}
                      {selectedPlace.openingHours && (
                        <div className="flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                          <span className="font-data truncate">{selectedPlace.openingHours}</span>
                        </div>
                      )}
                    </div>
                  )}
              </div>
              <button
                type="button"
                onClick={stopNavigation}
                aria-label={t.close}
                className="w-11 h-11 shrink-0 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center hover:bg-slate-200 dark:hover:bg-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Key Trip Metrics (Distance, Duration, ETA) */}
            {selectedRoute && (
              <div className="flex items-center justify-between gap-4 py-1 border-y border-slate-100 dark:border-slate-800">
                <div className="flex items-baseline gap-2">
                  <span
                    className="font-data text-2xl font-bold"
                    style={{ color: 'var(--ui-interactive)' }}
                  >
                    {formatDuration(isNavigating ? remainingSec : selectedRoute.durationSeconds)}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {t.remainingLabel}
                  </span>
                </div>
                <div className="font-data text-base font-semibold text-slate-800 dark:text-slate-200">
                  {formatDistance(
                    isNavigating ? remainingDist : selectedRoute.distanceMeters,
                    settings.map.units
                  )}
                </div>
                {etaMs && (
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {t.etaLabel}
                    </span>
                    <span className="font-data text-base font-semibold text-slate-900 dark:text-white">
                      {formatEta(etaMs)}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Alternative Routes Selector */}
            {!isNavigating && routes.length > 1 && (
              <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
                {routes.map((r, idx) => {
                  const active = r.id === selectedRouteId;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        setSelectedRouteId(r.id);
                        setRemainingDist(r.distanceMeters);
                        setRemainingSec(r.durationSeconds);
                      }}
                      style={active ? { backgroundColor: 'var(--ui-interactive)' } : undefined}
                      className={`min-h-[42px] px-3.5 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 flex items-center gap-2 transition-colors ${
                        active
                          ? 'text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <span>{idx === 0 ? t.primaryRoute : `${t.alternativeLabel} ${idx}`}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-data">{formatDuration(r.durationSeconds)}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Automotive Primary Actions */}
            {selectedRoute && (
              <div className="flex flex-wrap items-center gap-2.5">
                {!isNavigating ? (
                  <button
                    type="button"
                    onClick={() => startNavigation()}
                    style={{ backgroundColor: 'var(--ui-interactive)' }}
                    className="flex-1 min-w-[140px] min-h-[52px] px-5 rounded-xl hover:opacity-95 text-white text-base font-bold flex items-center justify-center gap-2 transition-opacity"
                  >
                    <Navigation className="w-5 h-5" />
                    <span>{t.startNavigation}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopNavigation}
                    className="flex-1 min-h-[52px] px-5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-base font-bold flex items-center justify-center gap-2"
                  >
                    <Square className="w-4 h-4 fill-current" />
                    <span>{t.stopNavigation}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setDrawer('route-steps')}
                  className="min-h-[52px] px-4 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-sm font-semibold flex items-center justify-center gap-2"
                >
                  <List className="w-5 h-5" />
                  <span>{t.routeSteps}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      </div>

      {/* Right Split-Screen Pane: Real 3D Autobahn Exit Miniature Map (auto-opens <= 320m, closes after exit) */}
      {exitSplitActive && activeManeuver && selectedRoute && (
        <div dir={t.dir} className="w-[48%] h-full shrink-0">
          <AutobahnExitSplitPanel
            maneuver={activeManeuver}
            route={selectedRoute}
            distanceMeters={distanceToNextTurn}
            units={settings.map.units}
            effectiveTheme={effectiveTheme}
            isOnline={isOnline}
            mapPrefs={settings.map}
            qualityTier={resolvedQualityTier}
            routeColor={settings.uiTheme.route}
            trafficSigns={trafficSigns}
            t={t}
          />
        </div>
      )}

      {/* Drawers */}
      <SearchDrawer
        open={drawer === 'search'}
        onClose={() => setDrawer('none')}
        t={t}
        lang={settings.language}
        near={searchNear}
        isOnline={isOnline}
        externalQuery={voiceInjectedQuery}
        onSelectPlace={handleSelectPlace}
        onStartVoiceSearch={() => {
          setDrawer('none');
          handleStartVoiceSearch();
        }}
        voiceListening={voicePhase === 'listening-query' || voicePhase === 'listening-confirm'}
      />

      <RegionsDrawer
        open={drawer === 'regions'}
        onClose={() => setDrawer('none')}
        t={t}
        lang={settings.language}
        isOnline={isOnline}
        installed={installedRegions}
        progressMap={progressMap}
        updatesMap={activeLegacyUpdatesMap}
        checkingUpdates={checkingUpdates}
        lastCheckedAt={lastCheckedAt}
        storage={storage}
        storageTarget={settings.map.storageTarget}
        onChangeStorageTarget={(nextTarget) =>
          updateSettings((prev) => ({
            ...prev,
            map: { ...prev.map, storageTarget: nextTarget },
          }))
        }
        onCheckUpdates={() => void runUpdateCheck(true)}
        onUpdateRegion={(rid, info) => void handleUpdateRegion(rid, info)}
        onRepairRegion={(rid) => void handleRepairRegion(rid)}
        onPauseDownload={handlePauseDownload}
        onResumeDownload={handleResumeDownload}
        onDeleteRegion={handleDeleteRegion}
        onStartDownloadRegion={handleStartDownloadRegion}
        onFlyToRegion={handleFlyToRegion}
        onDownloadVisibleArea={handleDownloadVisibleArea}
        onImportPmtiles={handleImportPmtiles}
        librescootSection={
          <LibrescootMapsSection
            lang={settings.language}
            isOnline={isOnline}
            regions={librescootRegions}
            releaseTag={librescootReleaseTag}
            loading={librescootLoading}
            error={librescootError}
            installed={installedRegions}
            progressMap={progressMap}
            updatesMap={librescootUpdatesMap}
            onRefreshCatalog={() => void refreshLibrescootCatalog()}
            onStartDownload={(region, isUpdate) => void handleStartLibrescootDownload(region, isUpdate)}
            onPauseDownload={handlePauseLibrescootDownload}
            onResumeDownload={(region) => void handleStartLibrescootDownload(region, false)}
            onDeleteRegion={(rid, assetName) => void handleDeleteLibrescootRegion(rid, assetName)}
            onFlyToRegion={handleFlyToRegion}
          />
        }
      />

      <SettingsDrawer
        open={drawer === 'settings'}
        onClose={() => setDrawer('none')}
        settings={settings}
        onUpdateSettings={updateSettings}
        onOpenRegions={() => setDrawer('regions')}
        availableUpdatesCount={totalAvailableUpdatesCount}
        t={t}
        lang={settings.language}
      />

      <RouteStepsDrawer
        open={drawer === 'route-steps'}
        onClose={() => setDrawer('none')}
        route={selectedRoute}
        currentIndex={currentManeuverIndex}
        units={settings.map.units}
        t={t}
      />
      {pmtilesErrorToast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[120] max-w-[90vw] px-4 py-2.5 rounded-xl bg-red-600 text-white text-sm font-medium shadow-lg border border-red-400/40">
          {pmtilesErrorToast}
        </div>
      )}
    </div>
  );
}
