import { GeoPoint, PlaceResult, PoiCategory, StoredPlace } from '../../types/navigation';
import { formatDistance, haversineMeters } from '../../utils/geo';
import { getAllStoredPlaces } from '../storage/offlineDb';
import { getLocalPmtilesSummary } from '../storage/tileProtocol';

export interface SearchOptions {
  query: string;
  category?: PoiCategory | 'all';
  near?: GeoPoint | null;
  limit?: number;
  allowOnline?: boolean;
  lang?: string;
}

export interface SearchResponse {
  results: PlaceResult[];
  offlineCount: number;
  onlineCount: number;
  onlineError: boolean;
  offlineMode: boolean;
  localIndexTotal: number;
  localHouseNumbersCount: number;
  pmtilesHasHouseNumberLayer: boolean;
  queryHasHouseNumber: boolean;
  missingHouseNumbersNotice: boolean;
}

// Short timeout + reachability circuit breaker (zero navigator.onLine / Airplane Mode reliance)
const SEARCH_TIMEOUT_MS = 3_500;
const SEARCH_BACKOFF_MS = 12_000;
let searchBlockedUntilMs = 0;

function canAttemptSearchNetwork(): boolean {
  return Date.now() >= searchBlockedUntilMs;
}

async function fetchSearchJson(url: string, init: RequestInit, outerSignal?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });
  const timer = globalThis.setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (res.ok || res.status === 404) {
      searchBlockedUntilMs = 0;
    }
    return res;
  } catch (err) {
    if (!outerSignal?.aborted) {
      searchBlockedUntilMs = Date.now() + SEARCH_BACKOFF_MS;
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

function normalizeQuery(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

function looksLikeCoordinatePair(text: string): boolean {
  return /^\s*-?\d+(?:\.\d+)?\s*[,;\s]\s*-?\d+(?:\.\d+)?\s*$/.test(text);
}

function queryRequestsHouseNumber(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || looksLikeCoordinatePair(trimmed)) return false;
  // Matches patterns like "Hauptstraße 12", "Berliner Str 45a", "شارع 12"
  return /\p{L}.*\b\d+[a-zA-Z]?\b/u.test(trimmed);
}

function scoreOfflinePlace(
  place: StoredPlace,
  queryNorm: string,
  near: GeoPoint | null | undefined
): number {
  let score = 0;
  if (queryNorm) {
    const nameNorm = normalizeQuery(place.nameLower);
    const tokensNorm = normalizeQuery(place.searchTokens);
    const houseNorm = place.houseNumber ? normalizeQuery(place.houseNumber) : '';
    if (nameNorm === queryNorm) score += 120;
    else if (nameNorm.startsWith(queryNorm)) score += 90;
    else if (nameNorm.includes(queryNorm)) score += 65;
    else if (tokensNorm.includes(queryNorm)) score += 40;
    else {
      const parts = queryNorm.split(' ').filter(Boolean);
      const matched = parts.filter((p) => tokensNorm.includes(p)).length;
      if (matched === 0) return -1;
      score += (matched / parts.length) * 35;
      if (houseNorm && parts.includes(houseNorm)) {
        score += 30;
      }
    }
  } else {
    // Category browse mode
    score = 50;
  }

  if (near) {
    const dist = haversineMeters(near, { lat: place.lat, lon: place.lon });
    score += Math.max(0, 30 - dist / 1000);
  }

  return score;
}

export async function searchOfflinePlaces(
  options: SearchOptions,
  preloaded?: StoredPlace[]
): Promise<PlaceResult[]> {
  const { query, category = 'all', near, limit = 20 } = options;
  const queryNorm = normalizeQuery(query);
  const all = preloaded ?? (await getAllStoredPlaces());
  if (all.length === 0) return [];

  const scored: { place: StoredPlace; score: number }[] = [];

  for (const place of all) {
    if (category !== 'all' && place.category !== category) continue;
    const score = scoreOfflinePlace(place, queryNorm, near);
    if (score >= 0) {
      scored.push({ place, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  return scored.slice(0, limit).map(({ place }) => {
    const subtitleParts: string[] = [];
    if (place.street && place.category !== 'street' && place.category !== 'address') {
      subtitleParts.push(place.houseNumber ? `${place.street} ${place.houseNumber}` : place.street);
    }
    if (place.city) subtitleParts.push(place.city);
    if (near) {
      subtitleParts.push(formatDistance(haversineMeters(near, { lat: place.lat, lon: place.lon }), 'km'));
    }
    return {
      id: place.id,
      name: place.name,
      subtitle: subtitleParts.join(' · '),
      category: place.category,
      lat: place.lat,
      lon: place.lon,
      houseNumber: place.houseNumber,
      street: place.street,
      city: place.city,
      regionId: place.regionId,
      source: 'offline',
    };
  });
}

function photonCategory(props: Record<string, string | undefined>): PoiCategory {
  const key = props.osm_key;
  const val = props.osm_value;
  if (key === 'amenity' && val === 'fuel') return 'fuel';
  if (key === 'amenity' && (val === 'restaurant' || val === 'fast_food')) return 'restaurant';
  if (key === 'amenity' && val === 'cafe') return 'cafe';
  if (key === 'amenity' && val === 'parking') return 'parking';
  if (key === 'amenity' && val === 'pharmacy') return 'pharmacy';
  if (key === 'amenity' && (val === 'hospital' || val === 'clinic' || val === 'doctors')) return 'hospital';
  if (key === 'amenity' && val === 'driving_school') return 'driving_school';
  if (
    key === 'amenity' &&
    (val === 'school' || val === 'kindergarten' || val === 'college' || val === 'university')
  ) {
    return 'school';
  }
  if (key === 'leisure' && val === 'playground') return 'playground';
  if (key === 'tourism' && (val === 'hotel' || val === 'motel')) return 'hotel';
  if (key === 'shop' && (val === 'supermarket' || val === 'convenience' || val === 'greengrocer')) {
    return 'supermarket';
  }
  if (key === 'shop' && (val === 'hairdresser' || val === 'beauty')) return 'hairdresser';
  if (key === 'shop') return 'shop';
  if ((key === 'highway' && val === 'pedestrian') || (key === 'place' && val === 'square')) {
    return 'pedestrian';
  }
  if (key === 'place') return 'city';
  if (props.housenumber && props.street) return 'address';
  if (key === 'highway') return 'street';
  return 'poi';
}

const CATEGORY_QUERY_MAP: Record<Exclude<PoiCategory, 'city' | 'street' | 'address' | 'poi'>, string> = {
  fuel: 'fuel',
  restaurant: 'restaurant',
  cafe: 'cafe',
  shop: 'shop',
  supermarket: 'supermarket',
  parking: 'parking',
  pharmacy: 'pharmacy',
  hospital: 'hospital',
  hotel: 'hotel',
  playground: 'playground',
  school: 'school',
  hairdresser: 'hairdresser',
  driving_school: 'driving school',
  pedestrian: 'pedestrian zone',
};

export async function searchOnlinePhoton(
  options: SearchOptions,
  signal?: AbortSignal
): Promise<PlaceResult[]> {
  if (!canAttemptSearchNetwork()) return [];
  const { query, category = 'all', near, limit = 12, lang = 'en' } = options;

  let q = query.trim();
  if (!q && category !== 'all' && category in CATEGORY_QUERY_MAP) {
    q = CATEGORY_QUERY_MAP[category as keyof typeof CATEGORY_QUERY_MAP];
  }
  if (!q) return [];

  const supportedPhotonLang = ['de', 'en', 'fr'].includes(lang) ? lang : 'en';
  const params = new URLSearchParams({
    q,
    limit: String(limit),
    lang: supportedPhotonLang,
  });
  if (near) {
    params.set('lat', near.lat.toFixed(5));
    params.set('lon', near.lon.toFixed(5));
  }

  const res = await fetchSearchJson(`https://photon.komoot.io/api/?${params.toString()}`, {}, signal);
  if (!res.ok) return [];
  const data = (await res.json()) as {
    features?: {
      geometry: { coordinates: [number, number] };
      properties: Record<string, string | undefined>;
    }[];
  };

  return (data.features ?? []).map((f, idx) => {
    const props = f.properties;
    const [lon, lat] = f.geometry.coordinates;
    const cat = photonCategory(props);
    const name =
      props.name ||
      (props.street ? `${props.street}${props.housenumber ? ` ${props.housenumber}` : ''}` : '') ||
      props.city ||
      'OSM Place';
    const subParts = [
      props.street && props.name !== props.street
        ? `${props.street}${props.housenumber ? ` ${props.housenumber}` : ''}`
        : '',
      props.city || props.town || props.village || '',
      props.country || '',
    ].filter(Boolean);
    if (near) {
      subParts.push(formatDistance(haversineMeters(near, { lat, lon }), 'km'));
    }

    return {
      id: `online:${props.osm_type ?? 'N'}:${props.osm_id ?? idx}:${lat.toFixed(4)}`,
      name,
      subtitle: subParts.join(' · '),
      category: cat,
      lat,
      lon,
      houseNumber: props.housenumber,
      street: props.street,
      city: props.city,
      source: 'online',
    };
  });
}

async function searchOnlineNominatim(
  options: SearchOptions,
  signal?: AbortSignal
): Promise<PlaceResult[]> {
  if (!canAttemptSearchNetwork()) return [];
  const { query, category = 'all', near, limit = 12, lang = 'en' } = options;

  let q = query.trim();
  if (!q && category !== 'all' && category in CATEGORY_QUERY_MAP) {
    q = CATEGORY_QUERY_MAP[category as keyof typeof CATEGORY_QUERY_MAP];
  }
  if (!q) return [];

  const params = new URLSearchParams({
    format: 'jsonv2',
    addressdetails: '1',
    q,
    limit: String(Math.min(12, limit)),
    'accept-language': lang || 'en',
  });
  if (near) {
    // Soft bias box (~0.5 deg around user)
    params.set(
      'viewbox',
      `${(near.lon - 0.5).toFixed(3)},${(near.lat + 0.5).toFixed(3)},${(near.lon + 0.5).toFixed(3)},${(near.lat - 0.5).toFixed(3)}`
    );
  }

  const res = await fetchSearchJson(
    `https://nominatim.openstreetmap.org/search?${params.toString()}`,
    { headers: { Accept: 'application/json' } },
    signal
  );
  if (!res.ok) return [];
  const rows = (await res.json()) as {
    osm_type?: string;
    osm_id?: number;
    lat: string;
    lon: string;
    name?: string;
    display_name?: string;
    category?: string;
    type?: string;
    address?: Record<string, string | undefined>;
  }[];

  return (rows ?? []).map((row, idx) => {
    const lat = parseFloat(row.lat);
    const lon = parseFloat(row.lon);
    const addr = row.address ?? {};
    const street = addr.road || addr.pedestrian || addr.footway;
    const houseNumber = addr.house_number;
    const city = addr.city || addr.town || addr.village || addr.municipality;
    const name =
      row.name ||
      (street ? `${street}${houseNumber ? ` ${houseNumber}` : ''}` : '') ||
      (row.display_name ? row.display_name.split(',')[0].trim() : 'OSM Place');
    const subParts = [
      street && name !== street ? `${street}${houseNumber ? ` ${houseNumber}` : ''}` : '',
      city || '',
      addr.country || '',
    ].filter(Boolean);
    if (near && Number.isFinite(lat) && Number.isFinite(lon)) {
      subParts.push(formatDistance(haversineMeters(near, { lat, lon }), 'km'));
    }

    const cat = photonCategory({
      osm_key: row.category,
      osm_value: row.type,
      street,
      housenumber: houseNumber,
    });

    return {
      id: `nom:${row.osm_type ?? 'N'}:${row.osm_id ?? idx}:${lat.toFixed(4)}`,
      name,
      subtitle: subParts.join(' · '),
      category: cat,
      lat,
      lon,
      houseNumber,
      street,
      city,
      source: 'online',
    };
  });
}

export async function searchPlaces(
  options: SearchOptions,
  signal?: AbortSignal
): Promise<SearchResponse> {
  const allLocal = await getAllStoredPlaces();
  const offlineResults = await searchOfflinePlaces(options, allLocal);
  const localHouseNumbersCount = allLocal.reduce((n, p) => n + (p.houseNumber ? 1 : 0), 0);
  const pmSummary = getLocalPmtilesSummary();
  const pmtilesHasHouseNumberLayer = pmSummary.archives.some((a) =>
    a.vectorLayers.includes('housenumber')
  );
  const queryHasHouseNumber = queryRequestsHouseNumber(options.query);

  let onlineResults: PlaceResult[] = [];
  let onlineError = false;
  let offlineMode = options.allowOnline === false || !canAttemptSearchNetwork();

  const shouldTryOnline =
    !offlineMode &&
    (offlineResults.length < 5 || (options.query.trim().length >= 3 && offlineResults.length < 10));

  if (shouldTryOnline) {
    try {
      onlineResults = await searchOnlinePhoton(options, signal);
    } catch {
      onlineError = true;
      onlineResults = [];
    }
    // Fallback to OpenStreetMap Nominatim when Photon returns empty or fails
    if (onlineResults.length === 0 && canAttemptSearchNetwork() && (!signal || !signal.aborted)) {
      try {
        const nomResults = await searchOnlineNominatim(options, signal);
        if (nomResults.length > 0) {
          onlineResults = nomResults;
          onlineError = false;
        }
      } catch {
        onlineError = true;
      }
    }
    if (onlineError && onlineResults.length === 0) {
      offlineMode = true;
    }
  }

  // When offline, strictly restrict results to the verified local index (never return stale/misleading online hits)
  const merged: PlaceResult[] = [...offlineResults];
  if (!offlineMode) {
    for (const onItem of onlineResults) {
      const duplicate = merged.some(
        (ex) =>
          ex.name.toLowerCase() === onItem.name.toLowerCase() &&
          haversineMeters({ lat: ex.lat, lon: ex.lon }, { lat: onItem.lat, lon: onItem.lon }) < 80
      );
      if (!duplicate) {
        merged.push(onItem);
      }
    }
  }

  const matchedHouseNumber = merged.some((r) => Boolean(r.houseNumber));
  const missingHouseNumbersNotice =
    offlineMode &&
    queryHasHouseNumber &&
    !matchedHouseNumber &&
    (localHouseNumbersCount === 0 || !pmtilesHasHouseNumberLayer);

  return {
    results: merged.slice(0, options.limit ?? 20),
    offlineCount: offlineResults.length,
    onlineCount: offlineMode ? 0 : onlineResults.length,
    onlineError,
    offlineMode,
    localIndexTotal: allLocal.length,
    localHouseNumbersCount,
    pmtilesHasHouseNumberLayer,
    queryHasHouseNumber,
    missingHouseNumbersNotice,
  };
}
