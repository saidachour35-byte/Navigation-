import { Capacitor } from '@capacitor/core';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { GeoPoint, PlaceResult, PoiCategory, StoredPlace } from '../../types/navigation';
import { formatDistance, haversineMeters, lonLatToTile, pointToSegmentDistance } from '../../utils/geo';
import { getActiveRegionIds, getAllStoredPlaces } from '../storage/offlineDb';
import { tileXYToLonLat } from '../storage/mvtExtractor';
import { getRecentDestinations, getSavedPlaces } from '../storage/savedPlacesStore';
import { getLocalDecodedVectorTile, getLocalPmtilesSummary } from '../storage/tileProtocol';
import { searchLocalSqlite } from '../storage/localSqliteClient';
import { searchLocalMbtilesAddresses } from '../storage/localMbtilesClient';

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
  /** Real local offline index results ONLY (SQLite, Librescoot MBTiles, IndexedDB region index, on-demand PMTiles) */
  offlineIndexResults: PlaceResult[];
  /** Saved places & recent destination history ONLY ("Verlauf") — never mixed into Offline-Index count */
  historyResults: PlaceResult[];
  /** Temporary cached results ONLY ("Cache") — never mixed into Offline-Index count */
  cacheResults: PlaceResult[];
  offlineCount: number;
  offlineIndexCount: number;
  historyCount: number;
  cacheCount: number;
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
  offlineIndexDiagnostic?: string;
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

export function normalizeQuery(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/ß/g, 'ss')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[.,;/-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function foldGermanUmlauts(text: string): string {
  return normalizeQuery(text)
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u');
}

function cityMatchesQuery(candidateCity: string | undefined, targetCityNorm: string): boolean {
  if (!targetCityNorm || !candidateCity) return false;
  const candFold = foldGermanUmlauts(candidateCity);
  if (!candFold) return false;
  return (
    candFold === targetCityNorm ||
    candFold.includes(targetCityNorm) ||
    targetCityNorm.includes(candFold)
  );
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

export interface ParsedAddressQuery {
  raw: string;
  expanded: string;
  streetOnly: string;
  houseNumber?: string;
  city?: string;
}

function queryRequestsHouseNumber(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || looksLikeCoordinatePair(trimmed)) return false;
  // Matches patterns like "Hauptstraße 12", "KölnerStr 142 dormagen", "Berliner Str.45a", "شارع 12"
  return /\p{L}.*?\d+[a-zA-Z]?\b/u.test(trimmed);
}

/**
 * Expands common German street abbreviations (e.g. "KölnerStr 142 dormagen" -> "Kölner Straße 142 dormagen")
 * and normalizes Str./Strasse/Straße spacing so Photon, Nominatim, and offline MVT tiles match reliably.
 */
export function expandGermanStreetQuery(raw: string): string {
  return raw
    .trim()
    // Insert space between street letters and house number if stuck together (e.g. "Kölnerstr.142" or "Hauptstraße12" -> "Kölnerstr 142" / "Hauptstraße 12")
    .replace(/(\p{L})\.?(\d+[a-zA-Z]?)\b/gu, '$1 $2')
    // Attached "-erstr" / "-erstr." -> "-er Straße" (e.g. KölnerStr -> Kölner Straße, Berlinerstr. -> Berliner Straße)
    .replace(/(\p{L}{2,}er)str\.?(?=\s|,|\d|$)/giu, '$1 Straße')
    // Attached "...strasse" -> "...straße" for OSM street canonical match
    .replace(/(\p{L}{3,})strasse\b/giu, '$1straße')
    // Other attached "...str" / "...str." -> "...straße" (e.g. Hauptstr. -> Hauptstraße)
    .replace(/(\p{L}{3,})str\.?(?=\s|,|\d|$)/giu, '$1straße')
    // Standalone "str." / "str" / "strasse" -> "Straße"
    .replace(/\b(?:strasse|str\.?)(?=\s|,|\d|$)/giu, 'Straße')
    // Standalone "pl." -> "Platz"
    .replace(/\bpl\.(?=\s|,|\d|$)/giu, 'Platz')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Separates street name, house number, and optional city from free-text addresses
 * such as "KölnerStr 142 dormagen" or "Kölner Straße 142, 41539 Dormagen".
 */
export function parseStreetAndHouseNumber(raw: string): ParsedAddressQuery {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  const expanded = expandGermanStreetQuery(trimmed);

  // Pattern 1: "<street> <number><letter?>, <optional postal?> <city>"
  const withCity = expanded.match(
    /^(.+?)\s+(\d+[a-zA-Z]?)(?:[-/]\d+[a-zA-Z]?)?\s*[,\s]\s*(?:(\d{4,5})\s+)?(.+)$/
  );
  if (withCity && /\p{L}/u.test(withCity[1]) && /\p{L}/u.test(withCity[4])) {
    return {
      raw: trimmed,
      expanded,
      streetOnly: withCity[1].replace(/,\s*$/, '').trim(),
      houseNumber: withCity[2].trim(),
      city: withCity[4].trim(),
    };
  }

  // Pattern 2: "<street> <number><letter?>"
  const streetOnlyMatch = expanded.match(/^(.+?)\s+(\d+[a-zA-Z]?)(?:[-/]\d+[a-zA-Z]?)?$/);
  if (streetOnlyMatch && /\p{L}/u.test(streetOnlyMatch[1])) {
    return {
      raw: trimmed,
      expanded,
      streetOnly: streetOnlyMatch[1].replace(/,\s*$/, '').trim(),
      houseNumber: streetOnlyMatch[2].trim(),
    };
  }

  // Pattern 3: "<street>, <city>" (no house number)
  const commaParts = expanded.split(',').map((s) => s.trim()).filter(Boolean);
  if (commaParts.length >= 2 && /\p{L}/u.test(commaParts[0])) {
    return {
      raw: trimmed,
      expanded,
      streetOnly: commaParts[0],
      city: commaParts.slice(1).join(' ').replace(/\b\d{4,5}\b/g, '').trim() || undefined,
    };
  }

  return {
    raw: trimmed,
    expanded,
    streetOnly: expanded,
  };
}

/**
 * Strips house number (e.g. "Kölner Straße 142 dormagen" -> "Kölner Straße, dormagen")
 * for fallback when the exact house number is missing from geocoders or local index.
 */
function stripHouseNumber(query: string): string | null {
  const parsed = parseStreetAndHouseNumber(query);
  if (!parsed.houseNumber) return null;
  return parsed.city ? `${parsed.streetOnly}, ${parsed.city}` : parsed.streetOnly;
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
  const strasseVariant = expanded.replace(/straße/gi, 'Strasse');

  // Try expanded German form first when it actually normalized an abbreviation (e.g. KölnerStr -> Kölner Straße)
  if (expanded.toLowerCase() !== trimmed.toLowerCase()) {
    push(expanded, false);
  }
  if (strasseVariant.toLowerCase() !== expanded.toLowerCase()) {
    push(strasseVariant, false);
  }
  push(trimmed, false);

  const parsed = parseStreetAndHouseNumber(trimmed);
  if (parsed.houseNumber) {
    if (parsed.city) {
      push(`${parsed.streetOnly}, ${parsed.city}`, true);
      push(`${parsed.streetOnly} ${parsed.city}`, true);
      push(`${parsed.streetOnly.replace(/straße/gi, 'Strasse')}, ${parsed.city}`, true);
    } else {
      push(parsed.streetOnly, true);
    }
  } else {
    const strippedExpanded = stripHouseNumber(expanded);
    if (strippedExpanded) {
      push(strippedExpanded, true);
      push(strippedExpanded.replace(/,\s*/g, ' '), true);
    }
  }

  return out;
}

function scoreOfflinePlace(
  place: StoredPlace,
  queryNorm: string,
  near: GeoPoint | null | undefined,
  requiredStreetNorm?: string,
  requiredCityNorm?: string
): number {
  let score = 0;
  if (queryNorm) {
    const nameNorm = normalizeQuery(place.nameLower);
    const tokensNorm = normalizeQuery(place.searchTokens);
    const houseNorm = place.houseNumber ? normalizeQuery(place.houseNumber) : '';
    const nameFolded = foldGermanUmlauts(place.nameLower);
    const tokensFolded = foldGermanUmlauts(place.searchTokens);
    const queryFolded = foldGermanUmlauts(queryNorm);

    // When query specifies both a street and a city (e.g. "Kölnstraße 142, Dormagen"),
    // reject city-only token hits that do not match the requested street stem/name at all.
    if (requiredStreetNorm && requiredCityNorm && requiredStreetNorm !== requiredCityNorm) {
      if (place.category === 'city') return -1;
      const streetTarget = place.street ? normalizeQuery(place.street) : nameNorm;
      const streetStemScore = matchStreetTokensScore(streetTarget, requiredStreetNorm);
      const streetParts = foldGermanUmlauts(requiredStreetNorm)
        .split(' ')
        .filter((p) => p.length >= 2 && p !== 'strasse' && p !== 'str');
      const hasStreetToken = streetParts.some((p) => foldGermanUmlauts(streetTarget).includes(p));
      if (streetStemScore === 0 && !hasStreetToken) {
        return -1;
      }
      score += Math.round(streetStemScore * 0.45);
    }

    if (nameNorm === queryNorm) score += 130;
    else if (nameNorm.startsWith(queryNorm)) score += 95;
    else if (nameNorm.includes(queryNorm)) score += 70;
    else if (tokensNorm.includes(queryNorm)) score += 45;
    else {
      const parts = queryNorm.split(' ').filter(Boolean);
      const foldedParts = queryFolded.split(' ').filter(Boolean);
      const matched = parts.filter(
        (p, idx) => tokensNorm.includes(p) || tokensFolded.includes(foldedParts[idx] ?? p)
      ).length;
      if (matched === 0 && !nameFolded.includes(queryFolded) && score === 0) return -1;
      score += (matched / Math.max(1, parts.length)) * 38;
      if (houseNorm && parts.includes(houseNorm)) {
        score += 34;
      }
      if (place.category === 'street' && matched >= Math.max(1, parts.length - 1)) {
        score += 10;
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

function searchHistoryAndSavedOffline(
  query: string,
  near?: GeoPoint | null,
  requiredCityNorm?: string
): PlaceResult[] {
  const queryNorm = normalizeQuery(query);
  if (!queryNorm) return [];
  const saved = getSavedPlaces();
  const recents = getRecentDestinations();
  if (saved.length === 0 && recents.length === 0) return [];
  const parts = queryNorm.split(' ').filter(Boolean);

  const hits: { item: PlaceResult; score: number }[] = [];
  const seenKey = new Set<string>();

  const scoreAndPush = (
    name: string,
    address: string | undefined,
    extra: string,
    lat: number,
    lon: number,
    id: string,
    sourceOrigin: 'saved' | 'recent',
    category: PoiCategory = 'poi'
  ) => {
    const dedupKey = `${normalizeQuery(name)}|${lat.toFixed(4)}|${lon.toFixed(4)}`;
    if (seenKey.has(dedupKey)) return;
    const hay = normalizeQuery(`${name} ${address ?? ''} ${extra}`);
    if (requiredCityNorm && !foldGermanUmlauts(hay).includes(requiredCityNorm)) {
      return;
    }
    let score = 0;
    if (normalizeQuery(name) === queryNorm) score = 150;
    else if (hay.includes(queryNorm)) score = 100;
    else {
      const matched = parts.filter((p) => hay.includes(p)).length;
      if (matched === 0) return;
      score = (matched / parts.length) * 60;
    }
    seenKey.add(dedupKey);
    const subtitleParts: string[] = [];
    if (address) subtitleParts.push(address);
    if (near) {
      subtitleParts.push(formatDistance(haversineMeters(near, { lat, lon }), 'km'));
    }
    hits.push({
      score: sourceOrigin === 'saved' ? score + 5 : score,
      item: {
        id,
        name,
        subtitle: subtitleParts.join(' · ') || `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
        category,
        lat,
        lon,
        source: 'offline',
        sourceDetail: 'history',
        sourceOrigin,
      },
    });
  };

  for (const sp of saved) {
    scoreAndPush(sp.name, sp.address, sp.type, sp.lat, sp.lon, `saved:${sp.type}:${sp.id}`, 'saved');
  }
  for (const rec of recents) {
    scoreAndPush(
      rec.name,
      rec.subtitle,
      `${rec.street ?? ''} ${rec.city ?? ''}`,
      rec.lat,
      rec.lon,
      `recent:${rec.id}`,
      'recent',
      rec.category
    );
  }

  hits.sort((a, b) => b.score - a.score);
  return hits.map((h) => h.item);
}

/**
 * Searches ONLY the genuine local offline place index (IndexedDB StoredPlace entries).
 * Saved places / history ("Verlauf") are strictly EXCLUDED from this function so they can
 * never masquerade as NRW offline index matches.
 */
export async function searchOfflinePlaces(
  options: SearchOptions,
  preloaded?: StoredPlace[]
): Promise<PlaceResult[]> {
  const { query, category = 'all', near, limit = 20 } = options;
  const parsedQuery = query.trim() ? parseStreetAndHouseNumber(query) : null;
  const requiredCityNorm = parsedQuery?.city ? foldGermanUmlauts(parsedQuery.city) : '';

  const all = preloaded
    ? preloaded
    : await (async () => {
        const [places, activeIds] = await Promise.all([getAllStoredPlaces(), getActiveRegionIds()]);
        return activeIds.size > 0 ? places.filter((p) => activeIds.has(p.regionId)) : places;
      })();

  const requiredCityAnchors = requiredCityNorm
    ? all.filter((p) => p.category === 'city' && cityMatchesQuery(p.nameLower, requiredCityNorm))
    : [];

  const requiredStreetNorm = parsedQuery?.streetOnly ? normalizeQuery(parsedQuery.streetOnly) : '';
  const scoredMap = new Map<string, { place: StoredPlace; score: number }>();
  if (all.length > 0) {
    const candidates = query.trim() ? buildSearchCandidates(query) : [{ query: '', isStreetFallback: false }];
    for (const cand of candidates) {
      const queryNorm = normalizeQuery(cand.query);
      const fallbackPenalty = cand.isStreetFallback ? -10 : 0;
      for (const place of all) {
        if (category !== 'all' && place.category !== category) continue;

        if (requiredCityNorm) {
          if (place.category === 'city') {
            if (!cityMatchesQuery(place.nameLower, requiredCityNorm)) continue;
          } else if (place.city) {
            if (!cityMatchesQuery(place.city, requiredCityNorm)) continue;
          } else {
            const tokensFolded = foldGermanUmlauts(place.searchTokens);
            const hasToken = tokensFolded.includes(requiredCityNorm);
            const nearRequestedCity = requiredCityAnchors.some(
              (c) => haversineMeters({ lat: c.lat, lon: c.lon }, { lat: place.lat, lon: place.lon }) <= 12_000
            );
            if (!hasToken && !nearRequestedCity) continue;
          }
        }

        const rawScore = scoreOfflinePlace(
          place,
          queryNorm,
          near,
          requiredStreetNorm,
          requiredCityNorm
        );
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
      sourceDetail: 'offline-index',
      sourceOrigin: 'local-idb',
    };
  });

  return indexResults.slice(0, limit);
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
      sourceDetail: 'online',
      sourceOrigin: 'photon',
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
      sourceDetail: 'online',
      sourceOrigin: 'nominatim',
    };
  });
}

interface OnDemandPmtilesSearchResult {
  results: PlaceResult[];
  tileHasHouseNumberLayer: boolean;
  tileHouseNumbersSeen: number;
  matchedExactHouseNumber: boolean;
  usedStreetFallback: boolean;
}

function extractMvtFeatureName(props: Record<string, unknown>): string {
  for (const k of ['name', 'name:latin', 'name:de', 'name:en', 'name_int', 'ref']) {
    const v = props[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function matchStreetTokensScore(candidateName: string, streetNorm: string): number {
  const cNorm = normalizeQuery(candidateName);
  const cFold = foldGermanUmlauts(candidateName);
  const sFold = foldGermanUmlauts(streetNorm);
  if (!cNorm || !streetNorm) return 0;
  if (cNorm === streetNorm || cFold === sFold) return 140;
  if (cNorm.startsWith(streetNorm) || cFold.startsWith(sFold)) return 110;
  if (cNorm.includes(streetNorm) || cFold.includes(sFold)) return 90;
  const parts = sFold.split(' ').filter((p) => p.length >= 2);
  if (parts.length > 0) {
    const hits = parts.filter((p) => cFold.includes(p)).length;
    if (hits === parts.length) return 80;
    if (parts.length > 1 && hits >= parts.length - 1 && parts[0].length >= 4 && cFold.includes(parts[0])) {
      return 55;
    }
  }
  // German street adjective/noun stem match within a resolved city (e.g. "Kölnstraße" <-> "Kölner Straße")
  const sBase = sFold.replace(/\s*(?:strasse|str)$/, '').trim();
  const cBase = cFold.replace(/\s*(?:strasse|str)$/, '').trim();
  if (sBase.length >= 4 && cBase.length >= 4 && (cBase.startsWith(sBase) || sBase.startsWith(cBase))) {
    return 44;
  }
  return 0;
}

/**
 * Inspects local vector PMTiles / cached MVT tiles on-demand around `near` or a matched city
 * so large country archives (e.g. Germany PMTiles) can resolve residential streets and check
 * `vt.layers.housenumber` at z14 completely offline.
 */
async function searchLocalPmtilesOnDemand(
  parsed: ParsedAddressQuery,
  allLocal: StoredPlace[],
  near: GeoPoint | null | undefined,
  limit: number
): Promise<OnDemandPmtilesSearchResult> {
  const summary = getLocalPmtilesSummary();
  const hasAnyArchive = summary.hasVectorArchive || allLocal.length > 0;
  if (!hasAnyArchive || !parsed.streetOnly) {
    return {
      results: [],
      tileHasHouseNumberLayer: false,
      tileHouseNumbersSeen: 0,
      matchedExactHouseNumber: false,
      usedStreetFallback: false,
    };
  }

  const anchors: { pt: GeoPoint; cityName?: string; exact: boolean }[] = [];
  const cityNorm = parsed.city ? foldGermanUmlauts(parsed.city) : '';

  if (cityNorm) {
    const localCities = allLocal.filter((p) => p.category === 'city');
    for (const p of localCities) {
      const pFold = foldGermanUmlauts(p.nameLower);
      if (pFold === cityNorm) {
        anchors.push({ pt: { lat: p.lat, lon: p.lon }, cityName: p.name, exact: true });
      }
    }
    if (anchors.length === 0) {
      for (const p of localCities) {
        const pFold = foldGermanUmlauts(p.nameLower);
        if (pFold.includes(cityNorm) || cityNorm.includes(pFold)) {
          anchors.push({ pt: { lat: p.lat, lon: p.lon }, cityName: p.name, exact: false });
          if (anchors.length >= 2) break;
        }
      }
    }

    // If requested city wasn't in pre-indexed places, probe z10 -> z9 -> z8 -> z7 place tiles sorted nearest-first
    if (anchors.length === 0 && summary.hasVectorArchive) {
      const vecArchive = summary.archives.find((a) => a.tileType === 'mvt' || a.tileType === 'mlt');
      if (vecArchive) {
        const probeZooms = Array.from(
          new Set(
            [10, 9, 8, 7].map((z) => Math.min(vecArchive.maxZoom, Math.max(vecArchive.minZoom, z)))
          )
        );
        for (const probeZ of probeZooms) {
          const nw = lonLatToTile(vecArchive.bounds[0], vecArchive.bounds[3], probeZ);
          const se = lonLatToTile(vecArchive.bounds[2], vecArchive.bounds[1], probeZ);
          const refPt = near ?? {
            lat: (vecArchive.bounds[1] + vecArchive.bounds[3]) / 2,
            lon: (vecArchive.bounds[0] + vecArchive.bounds[2]) / 2,
          };
          const refTile = lonLatToTile(refPt.lon, refPt.lat, probeZ);
          const tileList: { tx: number; ty: number; d2: number }[] = [];
          const xMin = Math.min(nw.x, se.x);
          const xMax = Math.max(nw.x, se.x);
          const yMin = Math.min(nw.y, se.y);
          const yMax = Math.max(nw.y, se.y);
          for (let tx = xMin; tx <= xMax; tx++) {
            for (let ty = yMin; ty <= yMax; ty++) {
              const dx = tx - refTile.x;
              const dy = ty - refTile.y;
              tileList.push({ tx, ty, d2: dx * dx + dy * dy });
            }
          }
          tileList.sort((a, b) => a.d2 - b.d2);

          const maxProbeTiles = probeZ >= 10 ? 36 : probeZ >= 9 ? 64 : 110;
          for (const { tx, ty } of tileList.slice(0, maxProbeTiles)) {
            const raw = await getLocalDecodedVectorTile(probeZ, tx, ty);
            if (!raw) continue;
            try {
              const vt = new VectorTile(new PbfReader(new Uint8Array(raw)));
              const pl = vt.layers.place ?? vt.layers.places;
              if (!pl) continue;
              for (let i = 0; i < pl.length; i++) {
                const f = pl.feature(i);
                const props = f.properties as Record<string, unknown>;
                const name = extractMvtFeatureName(props);
                if (!name) continue;
                const fFold = foldGermanUmlauts(name);
                const isExact = fFold === cityNorm;
                const isPartial = isExact || fFold.includes(cityNorm);
                if (!isPartial) continue;
                const pt = f.loadGeometry()[0]?.[0];
                if (!pt) continue;
                const geo = tileXYToLonLat(probeZ, tx, ty, pt.x, pt.y, f.extent);
                anchors.push({ pt: { lat: geo.lat, lon: geo.lon }, cityName: name, exact: isExact });
                if (isExact) break;
              }
            } catch {
              // Ignore malformed tile
            }
            if (anchors.some((a) => a.exact) || anchors.length >= 2) break;
          }
          if (anchors.some((a) => a.exact) || anchors.length > 0) break;
        }
      }
    }

    // Never substitute `near` (e.g. Neuss) as `parsed.city` (e.g. Dormagen) when the requested city is unresolved
    if (anchors.length === 0) {
      return {
        results: [],
        tileHasHouseNumberLayer: false,
        tileHouseNumbersSeen: 0,
        matchedExactHouseNumber: false,
        usedStreetFallback: false,
      };
    }
  } else if (near) {
    anchors.push({ pt: near, exact: true });
  }

  if (anchors.length === 0) {
    return {
      results: [],
      tileHasHouseNumberLayer: false,
      tileHouseNumbersSeen: 0,
      matchedExactHouseNumber: false,
      usedStreetFallback: false,
    };
  }

  anchors.sort((a, b) => Number(b.exact) - Number(a.exact));

  const streetNorm = normalizeQuery(parsed.streetOnly);
  const queryHouseNorm = parsed.houseNumber ? parsed.houseNumber.toLowerCase().trim() : '';
  const detailZ = Math.min(14, Math.max(12, summary.maxZoom));

  let tileHasHouseNumberLayer = false;
  let tileHouseNumbersSeen = 0;

  interface MatchedStreetSegment {
    name: string;
    city?: string;
    score: number;
    pts: GeoPoint[];
    center: GeoPoint;
  }

  const matchedStreets: MatchedStreetSegment[] = [];
  const houseCandidates: Array<{ num: string; lat: number; lon: number; street?: string }> = [];
  const seenTiles = new Set<string>();

  for (const anchor of anchors.slice(0, 1)) {
    const centerTile = lonLatToTile(anchor.pt.lon, anchor.pt.lat, detailZ);
    const radius = detailZ >= 14 ? 2 : 1; // 5x5 at z14 covers ~7.5km x 7.5km across resolved city districts
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dy = -radius; dy <= radius; dy++) {
        const key = `${detailZ}/${centerTile.x + dx}/${centerTile.y + dy}`;
        if (seenTiles.has(key)) continue;
        seenTiles.add(key);

        const raw = await getLocalDecodedVectorTile(detailZ, centerTile.x + dx, centerTile.y + dy);
        if (!raw) continue;

        let vt: VectorTile;
        try {
          vt = new VectorTile(new PbfReader(new Uint8Array(raw)));
        } catch {
          continue;
        }

        const trName = vt.layers.transportation_name ?? vt.layers.roads;
        if (trName) {
          for (let i = 0; i < trName.length; i++) {
            const f = trName.feature(i);
            const name = extractMvtFeatureName(f.properties as Record<string, unknown>);
            if (!name) continue;
            const sc = matchStreetTokensScore(name, streetNorm);
            if (sc <= 0) continue;
            const geom = f.loadGeometry();
            const ring = geom[0];
            if (!ring || ring.length === 0) continue;
            const pts = ring.map((p) => {
              const g = tileXYToLonLat(detailZ, centerTile.x + dx, centerTile.y + dy, p.x, p.y, f.extent);
              return { lat: g.lat, lon: g.lon };
            });
            const mid = pts[Math.floor(pts.length / 2)];
            matchedStreets.push({
              name,
              city: anchor.cityName,
              score: sc,
              pts,
              center: mid,
            });
          }
        }

        const hnLayer = vt.layers.housenumber;
        if (hnLayer && hnLayer.length > 0) {
          tileHasHouseNumberLayer = true;
          tileHouseNumbersSeen += hnLayer.length;
          if (queryHouseNorm) {
            for (let i = 0; i < hnLayer.length; i++) {
              const f = hnLayer.feature(i);
              const props = f.properties as Record<string, unknown>;
              const rawNum =
                typeof props.housenumber === 'string' || typeof props.housenumber === 'number'
                  ? String(props.housenumber).trim()
                  : typeof props['addr:housenumber'] === 'string' || typeof props['addr:housenumber'] === 'number'
                    ? String(props['addr:housenumber']).trim()
                    : '';
              if (!rawNum) continue;
              if (rawNum.toLowerCase() !== queryHouseNorm) continue;
              const pt = f.loadGeometry()[0]?.[0];
              if (!pt) continue;
              const geo = tileXYToLonLat(detailZ, centerTile.x + dx, centerTile.y + dy, pt.x, pt.y, f.extent);
              const propStreet =
                typeof props.street === 'string'
                  ? props.street.trim()
                  : typeof props['addr:street'] === 'string'
                    ? props['addr:street'].trim()
                    : undefined;
              houseCandidates.push({ num: rawNum, lat: geo.lat, lon: geo.lon, street: propStreet });
            }
          }
        }
      }
    }
  }

  matchedStreets.sort((a, b) => b.score - a.score);
  const out: PlaceResult[] = [];
  let matchedExactHouseNumber = false;

  // 1) Try matching exact housenumber near matched street segments
  if (queryHouseNorm && houseCandidates.length > 0 && matchedStreets.length > 0) {
    for (const hn of houseCandidates) {
      let bestStreet: MatchedStreetSegment | null = null;
      let bestDist = Infinity;
      for (const st of matchedStreets) {
        if (hn.street && matchStreetTokensScore(hn.street, normalizeQuery(st.name)) <= 0) continue;
        for (let k = 0; k < st.pts.length - 1; k++) {
          const d = pointToSegmentDistance({ lat: hn.lat, lon: hn.lon }, st.pts[k], st.pts[k + 1]).dist;
          if (d < bestDist) {
            bestDist = d;
            bestStreet = st;
          }
        }
        if (st.pts.length === 1) {
          const d = haversineMeters({ lat: hn.lat, lon: hn.lon }, st.pts[0]);
          if (d < bestDist) {
            bestDist = d;
            bestStreet = st;
          }
        }
      }
      if (bestStreet && bestDist <= 140) {
        matchedExactHouseNumber = true;
        const subParts = [bestStreet.city || parsed.city || ''].filter(Boolean);
        if (near) {
          subParts.push(formatDistance(haversineMeters(near, { lat: hn.lat, lon: hn.lon }), 'km'));
        }
        out.push({
          id: `pmtiles-addr:${bestStreet.name}:${hn.num}:${hn.lat.toFixed(5)}:${hn.lon.toFixed(5)}`,
          name: `${bestStreet.name} ${hn.num}`,
          subtitle: subParts.join(' · '),
          category: 'address',
          lat: Number(hn.lat.toFixed(6)),
          lon: Number(hn.lon.toFixed(6)),
          houseNumber: hn.num,
          street: bestStreet.name,
          city: bestStreet.city || parsed.city,
          source: 'offline',
          sourceDetail: 'offline-index',
          sourceOrigin: 'pmtiles-archive',
        });
      }
    }
  }

  // 2) Add deduplicated matched street-level results (works as primary street fallback when housenumber missing)
  for (const st of matchedStreets) {
    const dup = out.some(
      (ex) =>
        ex.street?.toLowerCase() === st.name.toLowerCase() &&
        !ex.houseNumber &&
        haversineMeters({ lat: ex.lat, lon: ex.lon }, st.center) < 300
    );
    if (dup) continue;
    const subParts = [st.city || parsed.city || ''].filter(Boolean);
    if (near) {
      subParts.push(formatDistance(haversineMeters(near, st.center), 'km'));
    }
    out.push({
      id: `pmtiles-st:${st.name}:${st.center.lat.toFixed(5)}:${st.center.lon.toFixed(5)}`,
      name: st.name,
      subtitle: subParts.join(' · '),
      category: 'street',
      lat: Number(st.center.lat.toFixed(6)),
      lon: Number(st.center.lon.toFixed(6)),
      street: st.name,
      city: st.city || parsed.city,
      source: 'offline',
      sourceDetail: 'offline-index',
      sourceOrigin: 'pmtiles-archive',
    });
    if (out.length >= limit) break;
  }

  return {
    results: out.slice(0, limit),
    tileHasHouseNumberLayer,
    tileHouseNumbersSeen,
    matchedExactHouseNumber,
    usedStreetFallback: Boolean(parsed.houseNumber && !matchedExactHouseNumber && out.length > 0),
  };
}

export async function searchPlaces(
  options: SearchOptions,
  signal?: AbortSignal
): Promise<SearchResponse> {
  const pmSummary = getLocalPmtilesSummary();
  const pmtilesHasHouseNumberLayerMeta =
    pmSummary.vectorSchema === 'librescoot' ||
    pmSummary.archives.some((a) => a.vectorLayers.includes('housenumber') || a.vectorLayers.includes('addresses'));
  const parsedAddress = parseStreetAndHouseNumber(options.query);
  const queryHasHouseNumber = Boolean(parsedAddress.houseNumber) || queryRequestsHouseNumber(options.query);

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
      sourceDetail: 'coords',
      sourceOrigin: 'gps-coords',
    };
    return {
      results: [coordResult],
      offlineIndexResults: [coordResult],
      historyResults: [],
      cacheResults: [],
      offlineCount: 1,
      offlineIndexCount: 1,
      historyCount: 0,
      cacheCount: 0,
      onlineCount: 0,
      onlineError: false,
      offlineMode: false,
      localIndexTotal: 0,
      localHouseNumbersCount: 0,
      pmtilesHasHouseNumberLayer: pmtilesHasHouseNumberLayerMeta,
      queryHasHouseNumber: false,
      missingHouseNumbersNotice: false,
    };
  }

  const [rawLocal, activeRegionIds] = await Promise.all([
    getAllStoredPlaces(),
    getActiveRegionIds(),
  ]);
  const allLocal =
    activeRegionIds.size > 0
      ? rawLocal.filter((p) => activeRegionIds.has(p.regionId))
      : rawLocal;

  const [offlineIndexResultsFromIdb, localSqliteResp, localMbtilesResp] = await Promise.all([
    searchOfflinePlaces(options, allLocal),
    searchLocalSqlite({
      query: options.query,
      category: options.category ?? 'all',
      near: options.near,
      limit: options.limit ?? 20,
      activeRegionIds: activeRegionIds.size > 0 ? Array.from(activeRegionIds) : undefined,
    }),
    !options.category || options.category === 'all'
      ? searchLocalMbtilesAddresses({
          query: options.query,
          near: options.near,
          limit: options.limit ?? 20,
        })
      : Promise.resolve({ results: [] as PlaceResult[], dbCount: 0, streetsTotal: 0, placesTotal: 0 }),
  ]);
  const localHouseNumbersCount =
    allLocal.reduce((n, p) => n + (p.houseNumber ? 1 : 0), 0) +
    localSqliteResp.houseNumbersTotal +
    localMbtilesResp.streetsTotal;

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

  // Run on-demand local PMTiles z14/z12 lookup when in offline mode (or when online & pre-indexed local hits lack exact address/street)
  let onDemand: OnDemandPmtilesSearchResult = {
    results: [],
    tileHasHouseNumberLayer: false,
    tileHouseNumbersSeen: 0,
    matchedExactHouseNumber: false,
    usedStreetFallback: false,
  };
  if (offlineMode && options.query.trim().length >= 2 && (!options.category || options.category === 'all')) {
    onDemand = await searchLocalPmtilesOnDemand(
      parsedAddress,
      allLocal,
      options.near,
      options.limit ?? 20
    );
  }

  const pmtilesHasHouseNumberLayer =
    pmtilesHasHouseNumberLayerMeta || onDemand.tileHasHouseNumberLayer;

  // Strictly separate REAL Offline-Index hits from Verlauf (saved/recent history) and Cache hits
  const offlineIndexResults: PlaceResult[] = [];
  const pushUniqueToBucket = (bucket: PlaceResult[], item: PlaceResult) => {
    const duplicate = bucket.some(
      (ex) =>
        ex.name.toLowerCase() === item.name.toLowerCase() &&
        haversineMeters({ lat: ex.lat, lon: ex.lon }, { lat: item.lat, lon: item.lon }) < 80
    );
    if (!duplicate) bucket.push(item);
  };

  for (const mbItem of localMbtilesResp.results) {
    pushUniqueToBucket(offlineIndexResults, {
      ...mbItem,
      source: 'offline',
      sourceDetail: 'offline-index',
      sourceOrigin: 'local-mbtiles',
    });
  }
  for (const sqItem of localSqliteResp.results) {
    pushUniqueToBucket(offlineIndexResults, {
      ...sqItem,
      source: 'offline',
      sourceDetail: 'offline-index',
      sourceOrigin: 'local-sqlite',
    });
  }
  for (const pmItem of onDemand.results) {
    pushUniqueToBucket(offlineIndexResults, {
      ...pmItem,
      source: 'offline',
      sourceDetail: 'offline-index',
      sourceOrigin: 'pmtiles-archive',
    });
  }
  for (const offItem of offlineIndexResultsFromIdb) {
    pushUniqueToBucket(offlineIndexResults, {
      ...offItem,
      source: 'offline',
      sourceDetail: 'offline-index',
      sourceOrigin: 'local-idb',
    });
  }

  // Separate Verlauf (saved places + recent destinations) — NEVER counted as Offline-Index
  const requiredCityNormForHistory = parsedAddress.city ? foldGermanUmlauts(parsedAddress.city) : '';
  const historyResults =
    !options.category || options.category === 'all'
      ? searchHistoryAndSavedOffline(options.query, options.near, requiredCityNormForHistory)
      : [];

  // Cache bucket is strictly separated (currently no hidden response cache is injected into search results)
  const cacheResults: PlaceResult[] = [];

  // Merge results: online first when online; in offline mode genuine Offline-Index ALWAYS precedes Verlauf/Cache
  const merged: PlaceResult[] = offlineMode
    ? [...offlineIndexResults]
    : [...onlineResults];
  if (!offlineMode) {
    for (const offItem of offlineIndexResults) {
      pushUniqueToBucket(merged, offItem);
    }
  }
  for (const hItem of historyResults) {
    pushUniqueToBucket(merged, hItem);
  }
  for (const cItem of cacheResults) {
    pushUniqueToBucket(merged, cItem);
  }

  const matchedHouseNumber = offlineIndexResults.some((r) => Boolean(r.houseNumber)) ||
    (!offlineMode && onlineResults.some((r) => Boolean(r.houseNumber)));
  if (offlineMode && queryHasHouseNumber && !matchedHouseNumber && offlineIndexResults.length > 0) {
    usedStreetFallback = true;
    fallbackQuery =
      parsedAddress.city ? `${parsedAddress.streetOnly}, ${parsedAddress.city}` : parsedAddress.streetOnly;
  }

  const localIndexTotal =
    allLocal.length + localSqliteResp.houseNumbersTotal + localMbtilesResp.placesTotal + localMbtilesResp.streetsTotal;

  let offlineIndexDiagnostic: string | undefined;
  if (offlineMode && offlineIndexResults.length === 0 && options.query.trim().length >= 2) {
    const parts: string[] = [];
    parts.push(`SQLite DBs: ${localSqliteResp.houseNumbersTotal > 0 ? 'ready' : 'none/no match'}`);
    parts.push(
      `MBTiles geocoding: ${localMbtilesResp.dbCount > 0 ? `${localMbtilesResp.dbCount} DB (${localMbtilesResp.placesTotal} places, ${localMbtilesResp.streetsTotal} streets)` : 'none'}`
    );
    parts.push(
      `PMTiles: ${
        pmSummary.hasVectorArchive
          ? `${pmSummary.primaryVectorArchiveName ?? 'active'} (schema=${pmSummary.vectorSchema}, maxZ=${pmSummary.maxZoom}, housenumber=${pmtilesHasHouseNumberLayer ? 'yes' : 'no'})`
          : 'none'
      }`
    );
    parts.push(`IDB places: ${allLocal.length}`);
    offlineIndexDiagnostic = parts.join(' · ');
    console.info('[Search:offline] Zero matches in genuine Offline-Index:', {
      query: options.query,
      offlineIndexDiagnostic,
      historyMatchesCount: historyResults.length,
    });
  }

  // Explicitly document offline housenumber capability in console for transparency & diagnostics
  if (offlineMode && queryHasHouseNumber) {
    const conclusion = matchedHouseNumber
      ? 'Matched exact house number from local Offline-Index / PMTiles housenumber layer.'
      : !pmtilesHasHouseNumberLayer && localHouseNumbersCount === 0
        ? 'Local PMTiles/IndexedDB lacks a full street+housenumber address index; using normalized street-level fallback (separate address index needed for exact house numbers).'
        : 'Vector tiles at low/mid zoom or nearby blocks lack matching housenumber point; using street-level fallback.';
    console.info('[Search:offline] House-number index support check:', {
      query: options.query,
      parsed: parsedAddress,
      localIndexTotal,
      localHouseNumbersCount,
      pmtilesHasHouseNumberLayer,
      onDemandTileHouseNumbersSeen: onDemand.tileHouseNumbersSeen,
      matchedHouseNumber,
      usedStreetFallback,
      fallbackQuery,
      conclusion,
    });
  }

  const missingHouseNumbersNotice =
    offlineMode &&
    queryHasHouseNumber &&
    !matchedHouseNumber;

  return {
    results: merged.slice(0, options.limit ?? 20),
    offlineIndexResults: offlineIndexResults.slice(0, options.limit ?? 20),
    historyResults: historyResults.slice(0, options.limit ?? 20),
    cacheResults: cacheResults.slice(0, options.limit ?? 20),
    offlineCount: offlineIndexResults.length,
    offlineIndexCount: offlineIndexResults.length,
    historyCount: historyResults.length,
    cacheCount: cacheResults.length,
    onlineCount: offlineMode ? 0 : onlineResults.length,
    onlineError: !onlineSucceeded && onlineError,
    offlineMode,
    localIndexTotal,
    localHouseNumbersCount,
    pmtilesHasHouseNumberLayer,
    queryHasHouseNumber,
    missingHouseNumbersNotice,
    usedStreetFallback,
    fallbackQuery,
    offlineIndexDiagnostic,
    providerErrors: providerErrors.length > 0 ? providerErrors : undefined,
  };
}
