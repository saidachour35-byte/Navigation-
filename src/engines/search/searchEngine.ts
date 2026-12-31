import { Capacitor } from '@capacitor/core';
import { GeoPoint, PlaceResult, PoiCategory, StoredPlace } from '../../types/navigation';
import { formatDistance, haversineMeters } from '../../utils/geo';
import { getAllStoredPlaces } from '../storage/offlineDb';
import { getSavedPlaces } from '../storage/savedPlacesStore';
import { getLocalPmtilesSummary } from '../storage/tileProtocol';

export interface SearchOptions {
  query: string;
  category?: PoiCategory | 'all';
  near?: GeoPoint | null;
  limit?: number;
  /** Only set to true when the user explicitly requests local-only offline search. */
  offlineOnly?: boolean;
  /** @deprecated No longer forces offline from flaky navigator.onLine. Use offlineOnly for explicit local mode. */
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
  usedStreetFallback?: boolean;
  fallbackQuery?: string;
  providerErrors?: string[];
}

// Realistic mobile/5G timeout; per-provider soft cooldown avoids one slow provider blocking the fallback.
const SEARCH_TIMEOUT_MS = 8_000;
const PROVIDER_COOLDOWN_MS = 4_000;

const providerCooldownUntil: Record<'photon' | 'nominatim', number> = {
  photon: 0,
  nominatim: 0,
};

function canAttemptProvider(provider: 'photon' | 'nominatim'): boolean {
  return Date.now() >= providerCooldownUntil[provider];
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function formatFetchError(err: unknown): string {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return 'AbortError / Timeout';
  }
  if (err instanceof Error) {
    return `${err.name}: ${err.message}`;
  }
  return String(err);
}

async function fetchSearchJson(
  provider: 'photon' | 'nominatim',
  url: string,
  init: RequestInit,
  outerSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const onOuterAbort = () => controller.abort();
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, SEARCH_TIMEOUT_MS);

  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (res.ok) {
      providerCooldownUntil[provider] = 0;
    } else {
      console.warn(`[Search:${provider}] HTTP error`, {
        status: res.status,
        statusText: res.statusText,
        url,
      });
    }
    return res;
  } catch (err) {
    if (outerSignal?.aborted && !timedOut) {
      // Cancelled because user typed newer characters — do NOT penalize provider or log as failure
      throw err;
    }
    providerCooldownUntil[provider] = Date.now() + PROVIDER_COOLDOWN_MS;
    const reason = timedOut ? `Timeout after ${SEARCH_TIMEOUT_MS}ms` : formatFetchError(err);
    console.warn(`[Search:${provider}] Request failed (network/CORS/timeout):`, {
      provider,
      reason,
      url,
      navigatorOnLine: typeof navigator !== 'undefined' ? navigator.onLine : 'n/a',
    });
    throw new Error(reason);
  } finally {
    globalThis.clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

async function fetchProviderJson(
  provider: 'photon' | 'nominatim',
  directUrl: string,
  proxyParams: URLSearchParams,
  outerSignal?: AbortSignal
): Promise<Response> {
  // On web/preview, route through same-origin /api/search proxy first to eliminate CORS/ad-block/ISP issues
  if (!Capacitor.isNativePlatform()) {
    const proxyUrl = `/api/search?provider=${encodeURIComponent(provider)}&${proxyParams.toString()}`;
    try {
      const proxyRes = await fetchSearchJson(provider, proxyUrl, {}, outerSignal);
      if (proxyRes.ok) {
        return proxyRes;
      }
      // If proxy route doesn't exist (e.g. static host) or returned 5xx, try direct URL below
      if (proxyRes.status !== 404 && proxyRes.status < 500) {
        return proxyRes;
      }
    } catch (err) {
      if (isAbortError(err) && outerSignal?.aborted) {
        throw err;
      }
      // Proxy unreachable; clear brief cooldown so direct HTTPS attempt can proceed immediately
      providerCooldownUntil[provider] = 0;
    }
  }
  return fetchSearchJson(provider, directUrl, {}, outerSignal);
}

function normalizeQuery(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[.,;]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function parseCoordinatePair(text: string): GeoPoint | null {
  const match = text.trim().match(/^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (!match) return null;
  const lat = Number.parseFloat(match[1]);
  const lon = Number.parseFloat(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

function looksLikeCoordinatePair(text: string): boolean {
  return parseCoordinatePair(text) !== null;
}

function queryRequestsHouseNumber(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || looksLikeCoordinatePair(trimmed)) return false;
  // Matches patterns like "Hauptstraße 12", "Kölnerstr 7 Dormagen", "Berliner Str 45a", "شارع 12"
  return /\p{L}.*\b\d+[a-zA-Z]?\b/u.test(trimmed);
}

/**
 * Expands common German street abbreviations (e.g. "Kölnerstr 7 Dormagen" -> "Kölner Straße 7 Dormagen")
 * and cleans punctuation so Photon & Nominatim match reliably.
 */
function expandGermanStreetQuery(raw: string): string {
  return raw
    .trim()
    // Attached "-erstr" / "-erstr." -> "-er Straße" (e.g. Kölnerstr -> Kölner Straße, Berlinerstr -> Berliner Straße)
    .replace(/(\p{L}{2,}er)str\.?(?=\s|,|\d|$)/giu, '$1 Straße')
    // Other attached "...str" / "...str." -> "...straße" (e.g. Hauptstr. -> Hauptstraße)
    .replace(/(\p{L}{3,})str\.?(?=\s|,|\d|$)/giu, '$1straße')
    // Standalone "str." / "str" -> "Straße"
    .replace(/\bstr\.?(?=\s|,|\d|$)/giu, 'Straße')
    // Standalone "pl." -> "Platz"
    .replace(/\bpl\.(?=\s|,|\d|$)/giu, 'Platz')
    // Insert space between street letters and house number if stuck together (e.g. "Hauptstraße12" -> "Hauptstraße 12")
    .replace(/(\p{L})(\d+[a-zA-Z]?)\b/gu, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips house number (e.g. "Kölner Straße 7 Dormagen" -> "Kölner Straße, Dormagen")
 * for fallback when the exact house number is missing from geocoders or local index.
 */
function stripHouseNumber(query: string): string | null {
  const trimmed = query.trim().replace(/\s+/g, ' ');
  // Pattern 1: "<street> <number><letter?>, <city>" or "<street> <number><letter?> <city>"
  const withCity = trimmed.match(/^(.+?)\s+(\d+[a-zA-Z]?)(?:[-/]\d+[a-zA-Z]?)?\s*[,\s]\s*(.+)$/);
  if (withCity && /\p{L}/u.test(withCity[1]) && /\p{L}/u.test(withCity[3])) {
    return `${withCity[1].trim()}, ${withCity[3].trim()}`;
  }
  // Pattern 2: "<street> <number><letter?>"
  const streetOnly = trimmed.match(/^(.+?)\s+(\d+[a-zA-Z]?)(?:[-/]\d+[a-zA-Z]?)?$/);
  if (streetOnly && /\p{L}/u.test(streetOnly[1])) {
    return streetOnly[1].trim();
  }
  return null;
}

interface SearchCandidate {
  query: string;
  isStreetFallback: boolean;
}

function buildSearchCandidates(rawQuery: string): SearchCandidate[] {
  const trimmed = rawQuery.trim().replace(/\s+/g, ' ');
  if (!trimmed) return [];

  const seen = new Set<string>();
  const out: SearchCandidate[] = [];
  const push = (q: string, isStreetFallback: boolean) => {
    const clean = q.trim().replace(/\s+/g, ' ');
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) return;
    seen.add(key);
    out.push({ query: clean, isStreetFallback });
  };

  const expanded = expandGermanStreetQuery(trimmed);
  // Try expanded German form first when it actually normalized an abbreviation (e.g. Kölnerstr -> Kölner Straße)
  if (expanded.toLowerCase() !== trimmed.toLowerCase()) {
    push(expanded, false);
  }
  push(trimmed, false);

  const strippedExpanded = stripHouseNumber(expanded);
  if (strippedExpanded) {
    push(strippedExpanded, true);
    // Also include space-separated version for providers that prefer no comma
    push(strippedExpanded.replace(/,\s*/g, ' '), true);
  }

  const strippedRaw = stripHouseNumber(trimmed);
  if (strippedRaw) {
    push(strippedRaw, true);
  }

  return out;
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

function searchSavedPlacesOffline(query: string, near?: GeoPoint | null): PlaceResult[] {
  const queryNorm = normalizeQuery(query);
  if (!queryNorm) return [];
  const saved = getSavedPlaces();
  if (saved.length === 0) return [];
  const parts = queryNorm.split(' ').filter(Boolean);

  const hits: { item: PlaceResult; score: number }[] = [];
  for (const sp of saved) {
    const hay = normalizeQuery(`${sp.name} ${sp.address ?? ''} ${sp.type}`);
    let score = 0;
    if (normalizeQuery(sp.name) === queryNorm) score = 150;
    else if (hay.includes(queryNorm)) score = 100;
    else {
      const matched = parts.filter((p) => hay.includes(p)).length;
      if (matched === 0) continue;
      score = (matched / parts.length) * 60;
    }
    const subtitleParts: string[] = [];
    if (sp.address) subtitleParts.push(sp.address);
    if (near) {
      subtitleParts.push(formatDistance(haversineMeters(near, { lat: sp.lat, lon: sp.lon }), 'km'));
    }
    hits.push({
      score,
      item: {
        id: `saved:${sp.type}:${sp.id}`,
        name: sp.name,
        subtitle: subtitleParts.join(' · ') || `${sp.lat.toFixed(5)}, ${sp.lon.toFixed(5)}`,
        category: 'poi',
        lat: sp.lat,
        lon: sp.lon,
        source: 'offline',
      },
    });
  }

  hits.sort((a, b) => b.score - a.score);
  return hits.map((h) => h.item);
}

export async function searchOfflinePlaces(
  options: SearchOptions,
  preloaded?: StoredPlace[]
): Promise<PlaceResult[]> {
  const { query, category = 'all', near, limit = 20 } = options;
  const savedHits = category === 'all' ? searchSavedPlacesOffline(query, near) : [];
  const all = preloaded ?? (await getAllStoredPlaces());

  const scoredMap = new Map<string, { place: StoredPlace; score: number }>();
  if (all.length > 0) {
    const candidates = query.trim() ? buildSearchCandidates(query) : [{ query: '', isStreetFallback: false }];
    for (const cand of candidates) {
      const queryNorm = normalizeQuery(cand.query);
      const fallbackPenalty = cand.isStreetFallback ? -10 : 0;
      for (const place of all) {
        if (category !== 'all' && place.category !== category) continue;
        const rawScore = scoreOfflinePlace(place, queryNorm, near);
        if (rawScore >= 0) {
          const score = rawScore + fallbackPenalty;
          const existing = scoredMap.get(place.id);
          if (!existing || score > existing.score) {
            scoredMap.set(place.id, { place, score });
          }
        }
      }
    }
  }

  const scored = Array.from(scoredMap.values());
  scored.sort((a, b) => b.score - a.score);

  const indexResults: PlaceResult[] = scored.slice(0, limit).map(({ place }) => {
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

  const combined = [...savedHits];
  for (const r of indexResults) {
    const dup = combined.some(
      (ex) =>
        ex.name.toLowerCase() === r.name.toLowerCase() &&
        haversineMeters({ lat: ex.lat, lon: ex.lon }, { lat: r.lat, lon: r.lon }) < 50
    );
    if (!dup) combined.push(r);
  }
  return combined.slice(0, limit);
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
  if (!canAttemptProvider('photon')) {
    throw new Error('photon cooldown active');
  }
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

  const url = `https://photon.komoot.io/api/?${params.toString()}`;
  const res = await fetchProviderJson('photon', url, params, signal);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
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
  if (!canAttemptProvider('nominatim')) {
    throw new Error('nominatim cooldown active');
  }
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
  const proxyParams = new URLSearchParams({
    q,
    limit: String(Math.min(12, limit)),
    lang: lang || 'en',
  });
  if (near) {
    params.set(
      'viewbox',
      `${(near.lon - 0.5).toFixed(3)},${(near.lat + 0.5).toFixed(3)},${(near.lon + 0.5).toFixed(3)},${(near.lat - 0.5).toFixed(3)}`
    );
    proxyParams.set('lat', near.lat.toFixed(5));
    proxyParams.set('lon', near.lon.toFixed(5));
  }

  const url = `https://nominatim.openstreetmap.org/search?${params.toString()}`;
  const res = await fetchProviderJson('nominatim', url, proxyParams, signal);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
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
  const pmSummary = getLocalPmtilesSummary();
  const pmtilesHasHouseNumberLayer = pmSummary.archives.some((a) =>
    a.vectorLayers.includes('housenumber')
  );
  const queryHasHouseNumber = queryRequestsHouseNumber(options.query);

  // 0. Direct coordinate parsing (works instantaneously both online and offline)
  const parsedCoords = parseCoordinatePair(options.query);
  if (parsedCoords) {
    const coordResult: PlaceResult = {
      id: `coords:${parsedCoords.lat.toFixed(5)}:${parsedCoords.lon.toFixed(5)}`,
      name: `${parsedCoords.lat.toFixed(5)}, ${parsedCoords.lon.toFixed(5)}`,
      subtitle: options.near
        ? formatDistance(haversineMeters(options.near, parsedCoords), 'km')
        : 'GPS',
      category: 'poi',
      lat: parsedCoords.lat,
      lon: parsedCoords.lon,
      source: 'offline',
    };
    return {
      results: [coordResult],
      offlineCount: 1,
      onlineCount: 0,
      onlineError: false,
      offlineMode: false,
      localIndexTotal: 0,
      localHouseNumbersCount: 0,
      pmtilesHasHouseNumberLayer,
      queryHasHouseNumber: false,
      missingHouseNumbersNotice: false,
    };
  }

  const allLocal = await getAllStoredPlaces();
  const offlineResults = await searchOfflinePlaces(options, allLocal);
  const localHouseNumbersCount = allLocal.reduce((n, p) => n + (p.houseNumber ? 1 : 0), 0);

  // Only skip online when explicitly instructed via offlineOnly: true
  const explicitOfflineOnly = options.offlineOnly === true;
  let onlineResults: PlaceResult[] = [];
  let onlineSucceeded = false;
  let onlineError = false;
  let usedStreetFallback = false;
  let fallbackQuery: string | undefined;
  const providerErrors: string[] = [];

  if (!explicitOfflineOnly) {
    const isCategoryBrowse = !options.query.trim() && options.category && options.category !== 'all';
    const candidates: SearchCandidate[] = isCategoryBrowse
      ? [{ query: '', isStreetFallback: false }]
      : buildSearchCandidates(options.query);

    for (const cand of candidates) {
      if (signal?.aborted) break;
      const candOpts: SearchOptions = { ...options, query: cand.query };

      // 1) Try Photon first
      if (canAttemptProvider('photon')) {
        try {
          const hits = await searchOnlinePhoton(candOpts, signal);
          onlineSucceeded = true;
          if (hits.length > 0) {
            onlineResults = hits;
            if (cand.isStreetFallback) {
              usedStreetFallback = true;
              fallbackQuery = cand.query;
            }
            break;
          }
        } catch (err) {
          if (isAbortError(err) && signal?.aborted) throw err;
          const msg = `photon: ${formatFetchError(err)}`;
          providerErrors.push(msg);
          onlineError = true;
        }
      }

      if (signal?.aborted) break;

      // 2) Try Nominatim fallback independently (never blocked by Photon failures!)
      if (canAttemptProvider('nominatim')) {
        try {
          const hits = await searchOnlineNominatim(candOpts, signal);
          onlineSucceeded = true;
          if (hits.length > 0) {
            onlineResults = hits;
            onlineError = false;
            if (cand.isStreetFallback) {
              usedStreetFallback = true;
              fallbackQuery = cand.query;
            }
            break;
          }
        } catch (err) {
          if (isAbortError(err) && signal?.aborted) throw err;
          const msg = `nominatim: ${formatFetchError(err)}`;
          providerErrors.push(msg);
          onlineError = true;
        }
      }

      // If both providers are in cooldown / failed on first attempt, don't stall on remaining fallback candidates
      if (!canAttemptProvider('photon') && !canAttemptProvider('nominatim')) {
        break;
      }
    }

    if (providerErrors.length > 0 && !onlineSucceeded) {
      console.warn('[Search] All online providers failed — falling back to local index:', {
        query: options.query,
        providerErrors,
      });
    }
  }

  // Only treat search as offline mode if caller forced offlineOnly OR every online attempt actually failed
  const offlineMode = explicitOfflineOnly || (!onlineSucceeded && onlineError);

  // Merge results: online first when available, supplemented by saved/local places (deduplicated)
  const merged: PlaceResult[] = offlineMode ? [...offlineResults] : [...onlineResults];
  if (!offlineMode) {
    for (const offItem of offlineResults) {
      const duplicate = merged.some(
        (ex) =>
          ex.name.toLowerCase() === offItem.name.toLowerCase() &&
          haversineMeters({ lat: ex.lat, lon: ex.lon }, { lat: offItem.lat, lon: offItem.lon }) < 80
      );
      if (!duplicate) {
        merged.push(offItem);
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
    onlineError: !onlineSucceeded && onlineError,
    offlineMode,
    localIndexTotal: allLocal.length,
    localHouseNumbersCount,
    pmtilesHasHouseNumberLayer,
    queryHasHouseNumber,
    missingHouseNumbersNotice,
    usedStreetFallback,
    fallbackQuery,
    providerErrors: providerErrors.length > 0 ? providerErrors : undefined,
  };
}
