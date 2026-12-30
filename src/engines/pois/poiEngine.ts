import { BBox, PlaceResult, PoiCategory, StoredPlace } from '../../types/navigation';
import { haversineMeters } from '../../utils/geo';

export type PoiIconId =
  | 'poi-fuel'
  | 'poi-shop'
  | 'poi-supermarket'
  | 'poi-food'
  | 'poi-cafe'
  | 'poi-hospital'
  | 'poi-pharmacy'
  | 'poi-parking'
  | 'poi-hotel'
  | 'poi-playground'
  | 'poi-school'
  | 'poi-hairdresser'
  | 'poi-driving-school'
  | 'poi-pedestrian'
  | 'poi-building';

export interface MapPoiFeature {
  id: string;
  name: string;
  displayName: string;
  brand?: string;
  operator?: string;
  category: PoiCategory;
  iconId: PoiIconId;
  osmTypeTag: string;
  priorityRank: number;
  minZoom: number;
  street?: string;
  houseNumber?: string;
  postcode?: string;
  city?: string;
  openingHours?: string;
  lat: number;
  lon: number;
  source: 'osm' | 'offline';
}

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

function classifyOsmTags(tags: Record<string, string>): {
  category: PoiCategory;
  iconId: PoiIconId;
  osmTypeTag: string;
  priorityRank: number;
  minZoom: number;
} {
  const amenity = (tags.amenity || '').trim().toLowerCase();
  const shop = (tags.shop || '').trim().toLowerCase();
  const tourism = (tags.tourism || '').trim().toLowerCase();
  const leisure = (tags.leisure || '').trim().toLowerCase();
  const highway = (tags.highway || '').trim().toLowerCase();
  const place = (tags.place || '').trim().toLowerCase();
  const building = (tags.building || '').trim().toLowerCase();

  if (amenity === 'fuel') {
    return {
      category: 'fuel',
      iconId: 'poi-fuel',
      osmTypeTag: 'amenity=fuel',
      priorityRank: 1,
      minZoom: 12.2,
    };
  }
  if (amenity === 'hospital' || amenity === 'clinic' || amenity === 'doctors') {
    return {
      category: 'hospital',
      iconId: 'poi-hospital',
      osmTypeTag: `amenity=${amenity}`,
      priorityRank: 2,
      minZoom: 12.8,
    };
  }
  if (amenity === 'driving_school') {
    return {
      category: 'driving_school',
      iconId: 'poi-driving-school',
      osmTypeTag: 'amenity=driving_school',
      priorityRank: 3,
      minZoom: 13.8,
    };
  }
  if (
    amenity === 'school' ||
    amenity === 'kindergarten' ||
    amenity === 'college' ||
    amenity === 'university'
  ) {
    return {
      category: 'school',
      iconId: 'poi-school',
      osmTypeTag: `amenity=${amenity}`,
      priorityRank: 2,
      minZoom: 13.5,
    };
  }
  if (leisure === 'playground') {
    return {
      category: 'playground',
      iconId: 'poi-playground',
      osmTypeTag: 'leisure=playground',
      priorityRank: 3,
      minZoom: 13.9,
    };
  }
  if (shop === 'supermarket' || shop === 'convenience' || shop === 'greengrocer') {
    return {
      category: 'supermarket',
      iconId: 'poi-supermarket',
      osmTypeTag: `shop=${shop}`,
      priorityRank: 2,
      minZoom: 13.3,
    };
  }
  if (shop === 'hairdresser' || shop === 'beauty') {
    return {
      category: 'hairdresser',
      iconId: 'poi-hairdresser',
      osmTypeTag: `shop=${shop}`,
      priorityRank: 3,
      minZoom: 14.3,
    };
  }
  if (shop === 'mall' || shop === 'department_store') {
    return {
      category: 'shop',
      iconId: 'poi-shop',
      osmTypeTag: `shop=${shop}`,
      priorityRank: 2,
      minZoom: 12.8,
    };
  }
  if (amenity === 'pharmacy') {
    return {
      category: 'pharmacy',
      iconId: 'poi-pharmacy',
      osmTypeTag: 'amenity=pharmacy',
      priorityRank: 3,
      minZoom: 14.0,
    };
  }
  if (amenity === 'parking') {
    return {
      category: 'parking',
      iconId: 'poi-parking',
      osmTypeTag: 'amenity=parking',
      priorityRank: 3,
      minZoom: 14.0,
    };
  }
  if (tourism === 'hotel' || tourism === 'motel') {
    return {
      category: 'hotel',
      iconId: 'poi-hotel',
      osmTypeTag: `tourism=${tourism}`,
      priorityRank: 3,
      minZoom: 14.2,
    };
  }
  if (highway === 'pedestrian' || place === 'square') {
    return {
      category: 'pedestrian',
      iconId: 'poi-pedestrian',
      osmTypeTag: highway === 'pedestrian' ? 'highway=pedestrian' : 'place=square',
      priorityRank: 3,
      minZoom: 14.0,
    };
  }
  if (shop) {
    return {
      category: 'shop',
      iconId: 'poi-shop',
      osmTypeTag: `shop=${shop}`,
      priorityRank: 3,
      minZoom: 14.5,
    };
  }
  if (amenity === 'cafe') {
    return {
      category: 'cafe',
      iconId: 'poi-cafe',
      osmTypeTag: 'amenity=cafe',
      priorityRank: 4,
      minZoom: 14.5,
    };
  }
  if (amenity === 'restaurant' || amenity === 'fast_food') {
    return {
      category: 'restaurant',
      iconId: 'poi-food',
      osmTypeTag: `amenity=${amenity}`,
      priorityRank: 4,
      minZoom: 14.4,
    };
  }
  if (amenity === 'bank') {
    return {
      category: 'poi',
      iconId: 'poi-building',
      osmTypeTag: 'amenity=bank',
      priorityRank: 4,
      minZoom: 14.8,
    };
  }
  if (tourism === 'attraction') {
    return {
      category: 'poi',
      iconId: 'poi-building',
      osmTypeTag: 'tourism=attraction',
      priorityRank: 4,
      minZoom: 14.6,
    };
  }
  return {
    category: 'poi',
    iconId: 'poi-building',
    osmTypeTag: building ? `building=${building}` : 'building=yes',
    priorityRank: 5,
    minZoom: 15.1,
  };
}

function mergeMetadata(a: MapPoiFeature, b: MapPoiFeature): MapPoiFeature {
  return {
    ...a,
    name: a.name.length >= b.name.length ? a.name : b.name,
    displayName: a.displayName.length >= b.displayName.length ? a.displayName : b.displayName,
    brand: a.brand || b.brand,
    operator: a.operator || b.operator,
    street: a.street || b.street,
    houseNumber: a.houseNumber || b.houseNumber,
    postcode: a.postcode || b.postcode,
    city: a.city || b.city,
    openingHours: a.openingHours || b.openingHours,
    priorityRank: Math.min(a.priorityRank, b.priorityRank),
    minZoom: Math.min(a.minZoom, b.minZoom),
  };
}

/**
 * Extracts strictly authentic OSM POIs from Overpass elements.
 * Never invents names or brands on unnamed buildings/facilities.
 */
export function extractPoisFromOverpassElements(
  elements: Record<string, unknown>[]
): MapPoiFeature[] {
  const rawList: MapPoiFeature[] = [];

  for (const el of elements) {
    const tags = (el.tags ?? {}) as Record<string, string>;
    const elType = String(el.type ?? '');
    const elId = String(el.id ?? '');
    if (!elId) continue;

    const rawName = (tags.name || tags['name:latin'] || '').trim();
    const rawBrand = (tags.brand || '').trim();
    const primaryName = rawName || rawBrand;
    if (!primaryName) continue; // Strict rule: never fabricate a name when OSM has none

    const center = el.center as { lat?: number; lon?: number } | undefined;
    const lat = typeof el.lat === 'number' ? el.lat : center?.lat;
    const lon = typeof el.lon === 'number' ? el.lon : center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;

    const meta = classifyOsmTags(tags);
    rawList.push({
      id: `osm-poi-${elType}-${elId}`,
      name: primaryName,
      displayName: primaryName,
      brand: rawBrand || undefined,
      operator: tags.operator?.trim() || undefined,
      category: meta.category,
      iconId: meta.iconId,
      osmTypeTag: meta.osmTypeTag,
      priorityRank: meta.priorityRank,
      minZoom: meta.minZoom,
      street: tags['addr:street']?.trim() || undefined,
      houseNumber: tags['addr:housenumber']?.trim() || undefined,
      postcode: tags['addr:postcode']?.trim() || undefined,
      city: tags['addr:city']?.trim() || tags['addr:town']?.trim() || tags['addr:village']?.trim() || undefined,
      openingHours: tags.opening_hours?.trim() || undefined,
      lat,
      lon,
      source: 'osm',
    });
  }

  // Deduplicate node + building polygon pairs mapped for the same POI within 55m
  rawList.sort((a, b) => a.priorityRank - b.priorityRank);
  const kept: MapPoiFeature[] = [];
  for (const item of rawList) {
    const itemKey = item.name.toLowerCase();
    const dupIdx = kept.findIndex(
      (k) =>
        k.category === item.category &&
        (k.name.toLowerCase() === itemKey ||
          (k.brand && item.brand && k.brand.toLowerCase() === item.brand.toLowerCase())) &&
        haversineMeters({ lat: k.lat, lon: k.lon }, { lat: item.lat, lon: item.lon }) < 55
    );
    if (dupIdx >= 0) {
      kept[dupIdx] = mergeMetadata(kept[dupIdx], item);
    } else {
      kept.push(item);
    }
  }

  return kept;
}

/**
 * Fetches genuine OSM named buildings, shops, fuel stations, restaurants & services
 * for the active viewport/corridor via Overpass API.
 */
export async function fetchOverpassPois(
  bbox: BBox,
  signal?: AbortSignal
): Promise<MapPoiFeature[]> {
  const [rawW, rawS, rawE, rawN] = bbox;
  const cLat = (rawS + rawN) / 2;
  const cLon = (rawW + rawE) / 2;
  const halfLat = Math.min(0.032, Math.max(0.008, (rawN - rawS) / 2));
  const halfLon = Math.min(0.045, Math.max(0.01, (rawE - rawW) / 2));
  const s = (cLat - halfLat).toFixed(5);
  const w = (cLon - halfLon).toFixed(5);
  const n = (cLat + halfLat).toFixed(5);
  const e = (cLon + halfLon).toFixed(5);

  const query = `[out:json][timeout:12];
    (
      nwr["amenity"~"^(fuel|restaurant|cafe|fast_food|pharmacy|hospital|clinic|doctors|parking|bank|school|kindergarten|driving_school)$"](${s},${w},${n},${e});
      nwr["leisure"="playground"](${s},${w},${n},${e});
      nwr["shop"](${s},${w},${n},${e});
      nwr["tourism"~"^(hotel|motel|attraction)$"](${s},${w},${n},${e});
      way["highway"="pedestrian"]["name"](${s},${w},${n},${e});
      nwr["place"="square"]["name"](${s},${w},${n},${e});
      way["building"]["name"](${s},${w},${n},${e});
      node["building"]["name"](${s},${w},${n},${e});
    );
    out center tags 340;`;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    if (signal?.aborted) return [];
    const reqCtrl = new AbortController();
    const timer = window.setTimeout(() => reqCtrl.abort('timeout'), 11000);
    const onParent = () => reqCtrl.abort('parent');
    signal?.addEventListener('abort', onParent, { once: true });

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Accept: 'application/json',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: reqCtrl.signal,
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { elements?: Record<string, unknown>[] };
      if (!Array.isArray(data.elements)) continue;
      return extractPoisFromOverpassElements(data.elements);
    } catch {
      if (signal?.aborted) return [];
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onParent);
    }
  }
  return [];
}

function categoryToOfflineVisual(category: PoiCategory): {
  iconId: PoiIconId;
  priorityRank: number;
  minZoom: number;
  osmTypeTag: string;
} {
  switch (category) {
    case 'fuel':
      return { iconId: 'poi-fuel', priorityRank: 1, minZoom: 12.2, osmTypeTag: 'amenity=fuel' };
    case 'hospital':
      return { iconId: 'poi-hospital', priorityRank: 2, minZoom: 12.8, osmTypeTag: 'amenity=hospital' };
    case 'supermarket':
      return { iconId: 'poi-supermarket', priorityRank: 2, minZoom: 13.3, osmTypeTag: 'shop=supermarket' };
    case 'school':
      return { iconId: 'poi-school', priorityRank: 2, minZoom: 13.5, osmTypeTag: 'amenity=school' };
    case 'playground':
      return { iconId: 'poi-playground', priorityRank: 3, minZoom: 13.9, osmTypeTag: 'leisure=playground' };
    case 'driving_school':
      return { iconId: 'poi-driving-school', priorityRank: 3, minZoom: 13.8, osmTypeTag: 'amenity=driving_school' };
    case 'hairdresser':
      return { iconId: 'poi-hairdresser', priorityRank: 3, minZoom: 14.3, osmTypeTag: 'shop=hairdresser' };
    case 'pedestrian':
      return { iconId: 'poi-pedestrian', priorityRank: 3, minZoom: 14.0, osmTypeTag: 'highway=pedestrian' };
    case 'shop':
      return { iconId: 'poi-shop', priorityRank: 3, minZoom: 13.8, osmTypeTag: 'shop=yes' };
    case 'pharmacy':
      return { iconId: 'poi-pharmacy', priorityRank: 3, minZoom: 14.0, osmTypeTag: 'amenity=pharmacy' };
    case 'parking':
      return { iconId: 'poi-parking', priorityRank: 3, minZoom: 14.0, osmTypeTag: 'amenity=parking' };
    case 'hotel':
      return { iconId: 'poi-hotel', priorityRank: 3, minZoom: 14.2, osmTypeTag: 'tourism=hotel' };
    case 'cafe':
      return { iconId: 'poi-cafe', priorityRank: 4, minZoom: 14.5, osmTypeTag: 'amenity=cafe' };
    case 'restaurant':
      return { iconId: 'poi-food', priorityRank: 4, minZoom: 14.4, osmTypeTag: 'amenity=restaurant' };
    default:
      return { iconId: 'poi-building', priorityRank: 5, minZoom: 15.0, osmTypeTag: 'poi' };
  }
}

/**
 * Converts downloaded offline region StoredPlace entries into map POI markers
 * (filtering out streets/cities/addresses that belong in search, keeping actual POIs).
 */
export function storedPlacesToMapPois(places: StoredPlace[]): MapPoiFeature[] {
  const out: MapPoiFeature[] = [];
  for (const p of places) {
    if (!p.name || p.category === 'street' || p.category === 'city' || p.category === 'address') {
      continue;
    }
    const vis = categoryToOfflineVisual(p.category);
    out.push({
      id: `offline-poi-${p.id}`,
      name: p.name,
      displayName: p.name,
      category: p.category,
      iconId: vis.iconId,
      osmTypeTag: vis.osmTypeTag,
      priorityRank: vis.priorityRank,
      minZoom: vis.minZoom,
      street: p.street,
      houseNumber: p.houseNumber,
      city: p.city,
      lat: p.lat,
      lon: p.lon,
      source: 'offline',
    });
  }
  return out;
}

export function mapPoisToGeoJson(pois: MapPoiFeature[]) {
  const sorted = [...pois].sort((a, b) => a.priorityRank - b.priorityRank);
  return {
    type: 'FeatureCollection' as const,
    features: sorted.map((p) => ({
      type: 'Feature' as const,
      properties: {
        id: p.id,
        name: p.name,
        displayName: p.displayName,
        brand: p.brand ?? '',
        operator: p.operator ?? '',
        category: p.category,
        iconId: p.iconId,
        osmTypeTag: p.osmTypeTag,
        priorityRank: p.priorityRank,
        minZoom: p.minZoom,
        street: p.street ?? '',
        houseNumber: p.houseNumber ?? '',
        postcode: p.postcode ?? '',
        city: p.city ?? '',
        openingHours: p.openingHours ?? '',
        source: p.source,
      },
      geometry: {
        type: 'Point' as const,
        coordinates: [p.lon, p.lat] as [number, number],
      },
    })),
  };
}

function mapVecClassToPoiCategory(vecClass: string): PoiCategory {
  const c = vecClass.toLowerCase();
  if (c === 'fuel') return 'fuel';
  if (c === 'hospital' || c === 'doctors' || c === 'clinic') return 'hospital';
  if (c === 'pharmacy') return 'pharmacy';
  if (c === 'parking') return 'parking';
  if (c === 'hotel' || c === 'lodging') return 'hotel';
  if (c === 'cafe') return 'cafe';
  if (c === 'restaurant' || c === 'fast_food') return 'restaurant';
  if (c === 'school' || c === 'kindergarten' || c === 'college' || c === 'university') return 'school';
  if (c === 'playground') return 'playground';
  if (c === 'hairdresser') return 'hairdresser';
  if (c === 'driving_school') return 'driving_school';
  if (c === 'pedestrian' || c === 'square') return 'pedestrian';
  if (c === 'grocery' || c === 'supermarket') return 'supermarket';
  if (c === 'shop' || c === 'mall' || c === 'shopping_centre' || c === 'bakery') {
    return 'shop';
  }
  return 'poi';
}

/**
 * Converts a tapped MapLibre feature from either `achour-osm-pois-layer` or
 * `achour-vec-pois-layer` into a rich `PlaceResult` with only authentic OSM attributes.
 */
export function poiPropertiesToPlaceResult(
  props: Record<string, unknown>,
  lon: number,
  lat: number,
  isOnline: boolean
): PlaceResult | null {
  const rawName = String(props.name ?? props['name:latin'] ?? props.brand ?? '').trim();
  if (!rawName) return null;

  const vecClass = typeof props.class === 'string' ? props.class : '';
  const vecSubclass = typeof props.subclass === 'string' ? props.subclass : '';
  const category =
    typeof props.category === 'string'
      ? (props.category as PoiCategory)
      : mapVecClassToPoiCategory(vecClass || vecSubclass);

  const brand = typeof props.brand === 'string' && props.brand.trim() ? props.brand.trim() : undefined;
  const operator =
    typeof props.operator === 'string' && props.operator.trim() ? props.operator.trim() : undefined;
  const street = typeof props.street === 'string' && props.street.trim() ? props.street.trim() : undefined;
  const houseNumber =
    typeof props.houseNumber === 'string' && props.houseNumber.trim()
      ? props.houseNumber.trim()
      : undefined;
  const postcode =
    typeof props.postcode === 'string' && props.postcode.trim() ? props.postcode.trim() : undefined;
  const city = typeof props.city === 'string' && props.city.trim() ? props.city.trim() : undefined;
  const openingHours =
    typeof props.openingHours === 'string' && props.openingHours.trim()
      ? props.openingHours.trim()
      : undefined;
  const osmTypeTag =
    typeof props.osmTypeTag === 'string' && props.osmTypeTag.trim()
      ? props.osmTypeTag.trim()
      : vecSubclass || vecClass || undefined;

  const streetPart = [street, houseNumber].filter(Boolean).join(' ');
  const cityPart = [postcode, city].filter(Boolean).join(' ');
  const subtitleParts = [brand && brand !== rawName ? brand : undefined, streetPart, cityPart].filter(
    Boolean
  );

  return {
    id:
      typeof props.id === 'string' && props.id
        ? props.id
        : `map-poi-${lat.toFixed(5)}-${lon.toFixed(5)}`,
    name: rawName,
    subtitle: subtitleParts.join(' · ') || osmTypeTag || category,
    category,
    lat,
    lon,
    street,
    houseNumber,
    postcode,
    city,
    brand,
    operator,
    openingHours,
    osmTypeTag,
    source: props.source === 'offline' || !isOnline ? 'offline' : 'online',
  };
}
