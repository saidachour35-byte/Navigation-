import { PlaceResult } from '../../types/navigation';

export type SavedPlaceType = 'home' | 'work' | 'school' | 'favorite';

export interface SavedPlace {
  id: string;
  name: string;
  lat: number;
  lon: number;
  address?: string;
  type: SavedPlaceType;
  updatedAt?: number;
}

export interface SavedPlacesState {
  home: PlaceResult | null;
  work: PlaceResult | null;
  school: PlaceResult | null;
  favorites: PlaceResult[];
  recent: PlaceResult[];
}

export interface SavePlaceInput {
  id?: string;
  name: string;
  address?: string;
  lat: number;
  lon: number;
  category: SavedPlaceType;
  place?: PlaceResult;
}

export interface SavePlaceResult {
  ok: boolean;
  error?: 'invalid_name' | 'invalid_coordinates' | 'not_found';
  state: SavedPlacesState;
  saved?: SavedPlace;
}

const STORAGE_KEY = 'achour_saved_places_v1';

const DEFAULT_STATE: SavedPlacesState = {
  home: null,
  work: null,
  school: null,
  favorites: [],
  recent: [],
};

export function isValidPlaceCoordinates(lat: unknown, lon: unknown): boolean {
  if (typeof lat !== 'number' || typeof lon !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return false;
  // Reject placeholder (0, 0) coordinates
  if (Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6) return false;
  return true;
}

function normalizeText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim();
}

export function isValidSavedPlace(
  place: { name?: unknown; lat?: unknown; lon?: unknown } | null | undefined
): boolean {
  if (!place) return false;
  const name = normalizeText(place.name);
  if (name.length === 0) return false;
  return isValidPlaceCoordinates(place.lat, place.lon);
}

function formatCoordsFallback(lat: number, lon: number): string {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

function sanitizePlaceResult(raw: unknown): PlaceResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<PlaceResult> & { address?: unknown };
  const name = normalizeText(candidate.name);
  if (!name || !isValidPlaceCoordinates(candidate.lat, candidate.lon)) {
    return null;
  }
  const lat = candidate.lat as number;
  const lon = candidate.lon as number;
  const subtitle =
    normalizeText(candidate.subtitle) ||
    normalizeText(candidate.address) ||
    formatCoordsFallback(lat, lon);
  const id =
    normalizeText(candidate.id) || `saved_${lat.toFixed(5)}_${lon.toFixed(5)}_${name.slice(0, 12)}`;

  return {
    id,
    name,
    subtitle,
    lat,
    lon,
    category: candidate.category ?? 'poi',
    source: candidate.source ?? 'offline',
    street: candidate.street,
    houseNumber: candidate.houseNumber,
    city: candidate.city,
    postcode: candidate.postcode,
    brand: candidate.brand,
    openingHours: candidate.openingHours,
    osmTypeTag: candidate.osmTypeTag,
  };
}

function toPlaceResultFromInput(input: SavePlaceInput, forcedId?: string): PlaceResult | null {
  const name = normalizeText(input.name);
  if (!name || !isValidPlaceCoordinates(input.lat, input.lon)) return null;
  const address = normalizeText(input.address) || normalizeText(input.place?.subtitle);
  const subtitle = address || formatCoordsFallback(input.lat, input.lon);
  const generatedId =
    forcedId ||
    normalizeText(input.id) ||
    normalizeText(input.place?.id) ||
    `fav_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  return {
    id: generatedId,
    name,
    subtitle,
    lat: input.lat,
    lon: input.lon,
    category: input.place?.category ?? 'poi',
    source: input.place?.source ?? 'offline',
    street: input.place?.street,
    houseNumber: input.place?.houseNumber,
    city: input.place?.city,
    postcode: input.place?.postcode,
    brand: input.place?.brand,
    openingHours: input.place?.openingHours,
    osmTypeTag: input.place?.osmTypeTag,
  };
}

function sameCoordinates(a: { lat: number; lon: number }, b: { lat: number; lon: number }): boolean {
  return Math.abs(a.lat - b.lat) < 0.0001 && Math.abs(a.lon - b.lon) < 0.0001;
}

export function loadSavedPlaces(): SavedPlacesState {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_STATE };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw) as Partial<SavedPlacesState>;
    const favorites = Array.isArray(parsed.favorites)
      ? parsed.favorites.map(sanitizePlaceResult).filter((p): p is PlaceResult => p !== null)
      : [];
    const recent = Array.isArray(parsed.recent)
      ? parsed.recent.map(sanitizePlaceResult).filter((p): p is PlaceResult => p !== null)
      : [];
    return {
      home: sanitizePlaceResult(parsed.home),
      work: sanitizePlaceResult(parsed.work),
      school: sanitizePlaceResult(parsed.school),
      favorites,
      recent,
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function saveSavedPlaces(state: SavedPlacesState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // quota error
  }
}

export function toSavedPlace(place: PlaceResult, type: SavedPlaceType): SavedPlace {
  return {
    id: place.id,
    name: place.name,
    lat: place.lat,
    lon: place.lon,
    address: place.subtitle || formatCoordsFallback(place.lat, place.lon),
    type,
  };
}

export function getSavedPlaces(): SavedPlace[] {
  const state = loadSavedPlaces();
  const list: SavedPlace[] = [];
  if (state.home) {
    list.push(toSavedPlace(state.home, 'home'));
  }
  if (state.work) {
    list.push(toSavedPlace(state.work, 'work'));
  }
  if (state.school) {
    list.push(toSavedPlace(state.school, 'school'));
  }
  state.favorites.forEach((fav) => {
    list.push(toSavedPlace(fav, 'favorite'));
  });
  return list;
}

export function findSavedPlaceForResult(place: PlaceResult): SavedPlace | null {
  const all = getSavedPlaces();
  return (
    all.find((item) => item.id === place.id || sameCoordinates(item, place)) ?? null
  );
}

export function getRecentDestinations(): PlaceResult[] {
  const state = loadSavedPlaces();
  return state.recent;
}

export function setSavedHome(place: PlaceResult | null): SavedPlacesState {
  const current = loadSavedPlaces();
  const next = { ...current, home: place ? sanitizePlaceResult(place) : null };
  saveSavedPlaces(next);
  return next;
}

export function setSavedWork(place: PlaceResult | null): SavedPlacesState {
  const current = loadSavedPlaces();
  const next = { ...current, work: place ? sanitizePlaceResult(place) : null };
  saveSavedPlaces(next);
  return next;
}

export function setSavedSchool(place: PlaceResult | null): SavedPlacesState {
  const current = loadSavedPlaces();
  const next = { ...current, school: place ? sanitizePlaceResult(place) : null };
  saveSavedPlaces(next);
  return next;
}

export function addFavoritePlace(place: PlaceResult): SavedPlacesState {
  const sanitized = sanitizePlaceResult(place);
  const current = loadSavedPlaces();
  if (!sanitized) return current;
  const filtered = current.favorites.filter(
    (f) => f.id !== sanitized.id && !sameCoordinates(f, sanitized)
  );
  const next = { ...current, favorites: [sanitized, ...filtered].slice(0, 50) };
  saveSavedPlaces(next);
  return next;
}

export function removeFavoritePlace(placeId: string): SavedPlacesState {
  const current = loadSavedPlaces();
  const next = {
    ...current,
    favorites: current.favorites.filter((f) => f.id !== placeId),
  };
  saveSavedPlaces(next);
  return next;
}

export function saveSavedPlaceEntry(input: SavePlaceInput): SavePlaceResult {
  const current = loadSavedPlaces();
  const name = normalizeText(input.name);
  if (!name) {
    return { ok: false, error: 'invalid_name', state: current };
  }
  if (!isValidPlaceCoordinates(input.lat, input.lon)) {
    return { ok: false, error: 'invalid_coordinates', state: current };
  }

  const slotId =
    input.category === 'home'
      ? 'slot_home'
      : input.category === 'work'
        ? 'slot_work'
        : input.category === 'school'
          ? 'slot_school'
          : undefined;

  const entry = toPlaceResultFromInput(
    input,
    slotId || normalizeText(input.id) || normalizeText(input.place?.id) || undefined
  );
  if (!entry) {
    return { ok: false, error: 'invalid_coordinates', state: current };
  }

  let next: SavedPlacesState;
  if (input.category === 'home') {
    next = { ...current, home: entry };
  } else if (input.category === 'work') {
    next = { ...current, work: entry };
  } else if (input.category === 'school') {
    next = { ...current, school: entry };
  } else {
    const filtered = current.favorites.filter(
      (f) => f.id !== entry.id && !sameCoordinates(f, entry)
    );
    next = { ...current, favorites: [entry, ...filtered].slice(0, 50) };
  }

  saveSavedPlaces(next);
  return { ok: true, state: next, saved: toSavedPlace(entry, input.category) };
}

export function updateSavedPlaceEntry(
  target: { originalId: string; originalType: SavedPlaceType },
  updates: { name: string; address?: string; category: SavedPlaceType; lat?: number; lon?: number }
): SavePlaceResult {
  const current = loadSavedPlaces();
  let existing: PlaceResult | null = null;

  if (target.originalType === 'home') {
    existing = current.home;
  } else if (target.originalType === 'work') {
    existing = current.work;
  } else if (target.originalType === 'school') {
    existing = current.school;
  } else {
    existing = current.favorites.find((f) => f.id === target.originalId) ?? null;
  }

  if (!existing) {
    return { ok: false, error: 'not_found', state: current };
  }

  const name = normalizeText(updates.name);
  if (!name) {
    return { ok: false, error: 'invalid_name', state: current };
  }

  const lat = updates.lat !== undefined ? updates.lat : existing.lat;
  const lon = updates.lon !== undefined ? updates.lon : existing.lon;
  if (!isValidPlaceCoordinates(lat, lon)) {
    return { ok: false, error: 'invalid_coordinates', state: current };
  }

  const address =
    updates.address !== undefined ? normalizeText(updates.address) : existing.subtitle;
  const updatedId =
    updates.category === 'home'
      ? 'slot_home'
      : updates.category === 'work'
        ? 'slot_work'
        : updates.category === 'school'
          ? 'slot_school'
          : target.originalType === 'favorite'
            ? existing.id
            : `fav_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const updatedPlace: PlaceResult = {
    ...existing,
    id: updatedId,
    name,
    subtitle: address || formatCoordsFallback(lat, lon),
    lat,
    lon,
  };

  let next: SavedPlacesState = {
    home: target.originalType === 'home' ? null : current.home,
    work: target.originalType === 'work' ? null : current.work,
    school: target.originalType === 'school' ? null : current.school,
    favorites:
      target.originalType === 'favorite'
        ? current.favorites.filter((f) => f.id !== target.originalId)
        : [...current.favorites],
    recent: current.recent,
  };

  if (updates.category === 'home') {
    next = { ...next, home: updatedPlace };
  } else if (updates.category === 'work') {
    next = { ...next, work: updatedPlace };
  } else if (updates.category === 'school') {
    next = { ...next, school: updatedPlace };
  } else {
    const filtered = next.favorites.filter(
      (f) => f.id !== updatedPlace.id && !sameCoordinates(f, updatedPlace)
    );
    next = { ...next, favorites: [updatedPlace, ...filtered].slice(0, 50) };
  }

  saveSavedPlaces(next);
  return { ok: true, state: next, saved: toSavedPlace(updatedPlace, updates.category) };
}

export function deleteSavedPlaceEntry(target: {
  id: string;
  type: SavedPlaceType;
}): SavedPlacesState {
  const current = loadSavedPlaces();
  let next: SavedPlacesState;

  if (target.type === 'home') {
    next = { ...current, home: null };
  } else if (target.type === 'work') {
    next = { ...current, work: null };
  } else if (target.type === 'school') {
    next = { ...current, school: null };
  } else {
    next = {
      ...current,
      favorites: current.favorites.filter((f) => f.id !== target.id),
    };
  }

  saveSavedPlaces(next);
  return next;
}

export function addRecentDestination(place: PlaceResult): SavedPlacesState {
  const current = loadSavedPlaces();
  const sanitized = sanitizePlaceResult(place);
  if (!sanitized) return current;
  const filtered = current.recent.filter((r) => r.id !== sanitized.id);
  const next = { ...current, recent: [sanitized, ...filtered].slice(0, 15) };
  saveSavedPlaces(next);
  return next;
}

export function clearRecentDestinations(): SavedPlacesState {
  const current = loadSavedPlaces();
  const next = { ...current, recent: [] };
  saveSavedPlaces(next);
  return next;
}
