export interface LibrescootRegionEntry {
  /** Stable internal region ID */
  id: string;
  /** Exact asset filename stem on Librescoot (e.g. tiles_nordrhein-westfalen.mbtiles) */
  assetName: string | null;
  countryCode: string;
  tier: 'country' | 'state';
  parentId?: string;
  /** True for NRW (first/default featured region) */
  featured?: boolean;
  /** True for Germany states + Netherlands */
  priority?: boolean;
  /** Localized display names */
  name: { ar: string; tr: string; de: string; en: string };
  /** Geographic bounds [west, south, east, north] */
  bbox: [number, number, number, number];
  /** Default center [lon, lat] */
  center: [number, number];
  /** Zoom range inside Librescoot MBTiles */
  zoomRange: [number, number];
  /** Covers these existing catalog region IDs (e.g. berlin_brandenburg covers de-be + de-bb) */
  coversRegionIds: string[];
  /** Honest static note when no standalone asset exists on Librescoot */
  unavailableNote?: { ar: string; tr: string; de: string; en: string };
}

export interface LibrescootLiveRegion extends LibrescootRegionEntry {
  available: boolean;
  releaseTag: string | null;
  publishedAt: string | null;
  fileSizeBytes: number | null;
  sha256: string | null;
  downloadUrl: string | null;
  cachedOnServer: boolean;
}

export interface LibrescootCatalogResponse {
  ok: boolean;
  sourceUrl: string;
  releaseTag: string;
  publishedAt: string;
  fetchedAt: string;
  fromCache: boolean;
  regions: LibrescootLiveRegion[];
}

export const LIBRESCOOT_SOURCE_URL = 'https://downloads.librescoot.org/';
export const LIBRESCOOT_GITHUB_REPO = 'librescoot/osm-tiles';
export const LIBRESCOOT_LATEST_FALLBACK_TAG = 'tiles-20261201T153128Z';
export const LIBRESCOOT_LATEST_FALLBACK_DATE = '2026-12-01T20:39:16Z';

/**
 * Verified catalog of Librescoot OSM Tiles regions.
 *
 * Honesty note: Only entries with real published `.mbtiles` assets in
 * `github.com/librescoot/osm-tiles/releases` are marked downloadable.
 * Germany Full (single file) and Turkey are NOT yet published by Librescoot
 * and are dynamically detected as soon as an asset appears in a live release.
 */
export const LIBRESCOOT_REGIONS: LibrescootRegionEntry[] = [
  // =========================================================
  // FEATURED: Nordrhein-Westfalen (NRW)
  // =========================================================
  {
    id: 'ls-de-nw',
    assetName: 'tiles_nordrhein-westfalen.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    featured: true,
    priority: true,
    name: {
      ar: 'شمال الراين-وستفاليا (NRW)',
      tr: 'Kuzey Ren-Vestfalya (NRW)',
      de: 'Nordrhein-Westfalen (NRW)',
      en: 'North Rhine-Westphalia (NRW)',
    },
    bbox: [5.866, 50.323, 9.461, 52.531],
    center: [7.661, 51.433],
    zoomRange: [0, 14],
    coversRegionIds: ['de-nw'],
  },

  // =========================================================
  // GERMANY — Country status + ALL 14 remaining state files (covers all 16 Bundesländer)
  // =========================================================
  {
    id: 'ls-de-full',
    assetName: null,
    countryCode: 'DE',
    tier: 'country',
    priority: true,
    name: {
      ar: 'ألمانيا كاملة (ملف واحد)',
      tr: 'Almanya (Tek Dosya)',
      de: 'Deutschland (Gesamtdatei)',
      en: 'Germany (Full Single File)',
    },
    bbox: [5.866, 47.270, 15.042, 55.058],
    center: [10.451, 51.165],
    zoomRange: [0, 14],
    coversRegionIds: ['de-full'],
    unavailableNote: {
      ar: 'لا ينشر Librescoot ملف ألمانيا كاملة كملف واحد حالياً؛ جميع الولايات الـ16 متاحة للتنزيل المستقل (برلين وبراندنبورغ في ملف واحد).',
      tr: 'Librescoot şu anda tek bir Almanya dosyası yayınlamıyor; 16 eyaletin tamamı ayrı ayrı indirilebilir.',
      de: 'Librescoot bietet derzeit keine einzelne Gesamtdatei für Deutschland an; alle 16 Bundesländer sind einzeln verfügbar (Berlin & Brandenburg kombiniert).',
      en: 'Librescoot does not currently publish a single combined Germany MBTiles file; all 16 states are downloadable separately (Berlin & Brandenburg combined).',
    },
  },
  {
    id: 'ls-de-by',
    assetName: 'tiles_bayern.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: { ar: 'بافاريا (Bayern)', tr: 'Bavyera (Bayern)', de: 'Bayern', en: 'Bavaria (Bayern)' },
    bbox: [8.976, 47.270, 13.840, 50.564],
    center: [11.498, 48.790],
    zoomRange: [0, 14],
    coversRegionIds: ['de-by'],
  },
  {
    id: 'ls-de-bw',
    assetName: 'tiles_baden-wuerttemberg.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: {
      ar: 'بادن-فورتمبيرغ',
      tr: 'Baden-Württemberg',
      de: 'Baden-Württemberg',
      en: 'Baden-Württemberg',
    },
    bbox: [7.511, 47.532, 10.495, 49.791],
    center: [9.054, 48.661],
    zoomRange: [0, 14],
    coversRegionIds: ['de-bw'],
  },
  {
    id: 'ls-de-ni',
    assetName: 'tiles_niedersachsen.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: {
      ar: 'سكسونيا السفلى (Niedersachsen)',
      tr: 'Aşağı Saksonya (Niedersachsen)',
      de: 'Niedersachsen',
      en: 'Lower Saxony (Niedersachsen)',
    },
    bbox: [6.654, 51.295, 11.598, 53.892],
    center: [9.845, 52.636],
    zoomRange: [0, 14],
    coversRegionIds: ['de-ni'],
  },
  {
    id: 'ls-de-he',
    assetName: 'tiles_hessen.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: { ar: 'هيسن (Hessen)', tr: 'Hessen', de: 'Hessen', en: 'Hesse (Hessen)' },
    bbox: [7.772, 49.395, 10.236, 51.658],
    center: [9.015, 50.652],
    zoomRange: [0, 14],
    coversRegionIds: ['de-he'],
  },
  {
    id: 'ls-de-rp',
    assetName: 'tiles_rheinland-pfalz.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: {
      ar: 'راينلاند-بالاتينات (Rheinland-Pfalz)',
      tr: 'Rheinland-Pfalz',
      de: 'Rheinland-Pfalz',
      en: 'Rhineland-Palatinate',
    },
    bbox: [6.112, 48.966, 8.508, 50.942],
    center: [7.310, 49.913],
    zoomRange: [0, 14],
    coversRegionIds: ['de-rp'],
  },
  {
    id: 'ls-de-bb-be',
    assetName: 'tiles_berlin_brandenburg.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: {
      ar: 'برلين وبراندنبورغ',
      tr: 'Berlin & Brandenburg',
      de: 'Berlin & Brandenburg',
      en: 'Berlin & Brandenburg',
    },
    bbox: [11.266, 51.359, 14.766, 53.559],
    center: [13.405, 52.520],
    zoomRange: [0, 14],
    coversRegionIds: ['de-be', 'de-bb'],
  },
  {
    id: 'ls-de-sn',
    assetName: 'tiles_sachsen.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: { ar: 'سكسونيا (Sachsen)', tr: 'Saksonya (Sachsen)', de: 'Sachsen', en: 'Saxony (Sachsen)' },
    bbox: [11.871, 50.171, 15.042, 51.685],
    center: [13.201, 51.104],
    zoomRange: [0, 14],
    coversRegionIds: ['de-sn'],
  },
  {
    id: 'ls-de-st',
    assetName: 'tiles_sachsen-anhalt.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: {
      ar: 'سكسونيا-أنهالت (Sachsen-Anhalt)',
      tr: 'Saksonya-Anhalt',
      de: 'Sachsen-Anhalt',
      en: 'Saxony-Anhalt',
    },
    bbox: [10.561, 50.938, 13.187, 53.042],
    center: [11.692, 51.950],
    zoomRange: [0, 14],
    coversRegionIds: ['de-st'],
  },
  {
    id: 'ls-de-sh',
    assetName: 'tiles_schleswig-holstein.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: {
      ar: 'شليسفيغ-هولشتاين',
      tr: 'Schleswig-Holstein',
      de: 'Schleswig-Holstein',
      en: 'Schleswig-Holstein',
    },
    bbox: [8.299, 53.359, 11.313, 55.058],
    center: [9.696, 54.219],
    zoomRange: [0, 14],
    coversRegionIds: ['de-sh'],
  },
  {
    id: 'ls-de-th',
    assetName: 'tiles_thueringen.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: { ar: 'تورينغن (Thüringen)', tr: 'Türingiya (Thüringen)', de: 'Thüringen', en: 'Thuringia (Thüringen)' },
    bbox: [9.877, 50.204, 12.654, 51.649],
    center: [11.029, 50.901],
    zoomRange: [0, 14],
    coversRegionIds: ['de-th'],
  },
  {
    id: 'ls-de-mv',
    assetName: 'tiles_mecklenburg-vorpommern.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: {
      ar: 'مكلنبورغ-فوربومرن',
      tr: 'Mecklenburg-Vorpommern',
      de: 'Mecklenburg-Vorpommern',
      en: 'Mecklenburg-Vorpommern',
    },
    bbox: [10.593, 53.110, 14.412, 54.685],
    center: [12.429, 53.612],
    zoomRange: [0, 14],
    coversRegionIds: ['de-mv'],
  },
  {
    id: 'ls-de-sl',
    assetName: 'tiles_saarland.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: { ar: 'سارلاند (Saarland)', tr: 'Saarland', de: 'Saarland', en: 'Saarland' },
    bbox: [6.357, 49.112, 7.405, 49.639],
    center: [6.996, 49.396],
    zoomRange: [0, 14],
    coversRegionIds: ['de-sl'],
  },
  {
    id: 'ls-de-hh',
    assetName: 'tiles_hamburg.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: { ar: 'هامبورغ (Hamburg)', tr: 'Hamburg', de: 'Hamburg', en: 'Hamburg' },
    bbox: [8.421, 53.395, 10.325, 53.964],
    center: [9.993, 53.551],
    zoomRange: [0, 14],
    coversRegionIds: ['de-hh'],
  },
  {
    id: 'ls-de-hb',
    assetName: 'tiles_bremen.mbtiles',
    countryCode: 'DE',
    tier: 'state',
    parentId: 'ls-de-full',
    priority: true,
    name: { ar: 'بريمن (Bremen)', tr: 'Bremen', de: 'Bremen', en: 'Bremen' },
    bbox: [8.481, 53.010, 8.991, 53.611],
    center: [8.802, 53.079],
    zoomRange: [0, 14],
    coversRegionIds: ['de-hb'],
  },

  // =========================================================
  // NETHERLANDS (Full Country)
  // =========================================================
  {
    id: 'ls-nl-full',
    assetName: 'tiles_netherlands.mbtiles',
    countryCode: 'NL',
    tier: 'country',
    priority: true,
    name: { ar: 'هولندا كاملة', tr: 'Hollanda (Tam)', de: 'Niederlande (Gesamt)', en: 'Netherlands (Full)' },
    bbox: [3.358, 50.750, 7.227, 53.555],
    center: [5.291, 52.133],
    zoomRange: [0, 14],
    coversRegionIds: ['nl-full'],
  },

  // =========================================================
  // TURKEY (Honest: NOT yet published on Librescoot; auto-detected when published)
  // =========================================================
  {
    id: 'ls-tr-full',
    assetName: 'tiles_turkey.mbtiles',
    countryCode: 'TR',
    tier: 'country',
    priority: true,
    name: { ar: 'تركيا كاملة', tr: 'Türkiye (Tam)', de: 'Türkei (Gesamt)', en: 'Turkey (Full)' },
    bbox: [25.668, 35.808, 44.817, 42.105],
    center: [35.243, 38.963],
    zoomRange: [0, 14],
    coversRegionIds: ['tr-full'],
    unavailableNote: {
      ar: 'لا يتوفر ملف خرائط MBTiles لتركيا على Librescoot حالياً. سيتم تفعيله تلقائياً بمجرد نشره.',
      tr: 'Librescoot üzerinde şu anda Türkiye için bir MBTiles dosyası bulunmuyor. Yayınlandığında otomatik olarak etkinleşecektir.',
      de: 'Für die Türkei ist auf Librescoot derzeit keine MBTiles-Datei verfügbar. Sie wird automatisch freigeschaltet, sobald sie veröffentlicht wird.',
      en: 'No MBTiles file for Turkey is currently published on Librescoot. It will activate automatically once published.',
    },
  },

  // =========================================================
  // OTHER AVAILABLE LIBRESCOOT EUROPEAN REGIONS
  // =========================================================
  {
    id: 'ls-be-full',
    assetName: 'tiles_belgium.mbtiles',
    countryCode: 'BE',
    tier: 'country',
    name: { ar: 'بلجيكا كاملة', tr: 'Belçika (Tam)', de: 'Belgien (Gesamt)', en: 'Belgium (Full)' },
    bbox: [2.545, 49.497, 6.408, 51.505],
    center: [4.469, 50.503],
    zoomRange: [0, 14],
    coversRegionIds: ['be-full'],
  },
  {
    id: 'ls-lu-full',
    assetName: 'tiles_luxembourg.mbtiles',
    countryCode: 'LU',
    tier: 'country',
    name: { ar: 'لوكسمبورغ كاملة', tr: 'Lüksemburg (Tam)', de: 'Luxemburg (Gesamt)', en: 'Luxembourg (Full)' },
    bbox: [5.73, 49.45, 6.53, 50.18],
    center: [6.13, 49.81],
    zoomRange: [0, 14],
    coversRegionIds: ['lu-full'],
  },
  {
    id: 'ls-fr-idf',
    assetName: 'tiles_ile-de-france.mbtiles',
    countryCode: 'FR',
    tier: 'state',
    name: { ar: 'إيل دو فرانس (باريس)', tr: 'Île-de-France', de: 'Île-de-France', en: 'Île-de-France' },
    bbox: [1.44, 48.12, 3.56, 49.24],
    center: [2.35, 48.85],
    zoomRange: [0, 14],
    coversRegionIds: ['fr-idf'],
  },
  {
    id: 'ls-fr-alsace',
    assetName: 'tiles_alsace.mbtiles',
    countryCode: 'FR',
    tier: 'state',
    name: { ar: 'الألزاس (Alsace)', tr: 'Alsas (Alsace)', de: 'Elsass (Alsace)', en: 'Alsace' },
    bbox: [6.84, 47.42, 8.23, 49.08],
    center: [7.55, 48.32],
    zoomRange: [0, 14],
    coversRegionIds: [],
  },
  {
    id: 'ls-at-vienna',
    assetName: 'tiles_vienna.mbtiles',
    countryCode: 'AT',
    tier: 'state',
    name: { ar: 'فيينا (Vienna)', tr: 'Viyana (Wien)', de: 'Wien', en: 'Vienna' },
    bbox: [16.18, 48.11, 16.58, 48.33],
    center: [16.37, 48.21],
    zoomRange: [0, 14],
    coversRegionIds: ['at-w'],
  },
  {
    id: 'ls-at-graz',
    assetName: 'tiles_graz.mbtiles',
    countryCode: 'AT',
    tier: 'state',
    name: { ar: 'غراتس (Graz)', tr: 'Graz', de: 'Graz', en: 'Graz' },
    bbox: [15.35, 46.99, 15.55, 47.15],
    center: [15.44, 47.07],
    zoomRange: [0, 14],
    coversRegionIds: [],
  },
  {
    id: 'ls-ch-zurich',
    assetName: 'tiles_zurich.mbtiles',
    countryCode: 'CH',
    tier: 'state',
    name: { ar: 'زيورخ (Zurich)', tr: 'Zürih (Zürich)', de: 'Zürich', en: 'Zurich' },
    bbox: [8.35, 47.15, 8.98, 47.69],
    center: [8.54, 47.37],
    zoomRange: [0, 14],
    coversRegionIds: ['ch-zh'],
  },
  {
    id: 'ls-es-baleares',
    assetName: 'tiles_islas-baleares.mbtiles',
    countryCode: 'ES',
    tier: 'state',
    name: { ar: 'جزر البليار (Baleares)', tr: 'Balear Adaları', de: 'Balearen', en: 'Balearic Islands' },
    bbox: [1.15, 38.64, 4.33, 40.10],
    center: [2.95, 39.61],
    zoomRange: [0, 14],
    coversRegionIds: [],
  },
  {
    id: 'ls-it-nord-ovest',
    assetName: 'tiles_italy-nord-ovest.mbtiles',
    countryCode: 'IT',
    tier: 'state',
    name: { ar: 'شمال غرب إيطاليا', tr: 'Kuzeybatı İtalya', de: 'Nordwestitalien', en: 'Northwest Italy' },
    bbox: [6.62, 43.77, 11.43, 46.64],
    center: [8.80, 45.10],
    zoomRange: [0, 14],
    coversRegionIds: [],
  },
];

export function getLibrescootRegionById(id: string): LibrescootRegionEntry | undefined {
  return LIBRESCOOT_REGIONS.find((r) => r.id === id);
}

/**
 * Normalizes place and street names identically to Librescoot `build_places.py::normalize()`
 * so lookups match `place_aliases.alias_norm` and `place_streets.street_norm`.
 */
export function normalizeLibrescootName(input: string): string {
  const out: string[] = [];
  for (const ch of input) {
    const u = ch.codePointAt(0) ?? 0;
    if (u === 0x00c4 || u === 0x00e4) out.push('ae');
    else if (u === 0x00d6 || u === 0x00f6) out.push('oe');
    else if (u === 0x00dc || u === 0x00fc) out.push('ue');
    else if (u === 0x00df) out.push('ss');
    else if (
      u === 0x00c0 || u === 0x00e0 || u === 0x00c1 || u === 0x00e1 ||
      u === 0x00c2 || u === 0x00e2 || u === 0x00c3 || u === 0x00e3 ||
      u === 0x00c5 || u === 0x00e5
    ) out.push('a');
    else if (u === 0x00c7 || u === 0x00e7) out.push('c');
    else if (
      u === 0x00c8 || u === 0x00e8 || u === 0x00c9 || u === 0x00e9 ||
      u === 0x00ca || u === 0x00ea || u === 0x00cb || u === 0x00eb
    ) out.push('e');
    else if (
      u === 0x00cc || u === 0x00ec || u === 0x00cd || u === 0x00ed ||
      u === 0x00ce || u === 0x00ee || u === 0x00cf || u === 0x00ef
    ) out.push('i');
    else if (u === 0x00d1 || u === 0x00f1) out.push('n');
    else if (
      u === 0x00d2 || u === 0x00f2 || u === 0x00d3 || u === 0x00f3 ||
      u === 0x00d4 || u === 0x00f4 || u === 0x00d5 || u === 0x00f5 ||
      u === 0x00d8 || u === 0x00f8
    ) out.push('o');
    else if (
      u === 0x00d9 || u === 0x00f9 || u === 0x00da || u === 0x00fa ||
      u === 0x00db || u === 0x00fb
    ) out.push('u');
    else if (u === 0x00dd || u === 0x00fd || u === 0x0178 || u === 0x00ff) out.push('y');
    else if (u === 0x0152 || u === 0x0153) out.push('oe');
    else if (u === 0x00c6 || u === 0x00e6) out.push('ae');
    else if (/[\p{L}\p{N}]/u.test(ch)) out.push(ch.toLowerCase());
    else if (ch === ' ' || ch === '-') out.push(ch);
  }
  let r = out.join('').replace(/\s+/g, ' ').trim();
  r = r.replace(/str /g, 'strasse ');
  if (r.endsWith('str')) r = r.slice(0, -3) + 'strasse';
  r = r.replace(/pl /g, 'platz ');
  if (r.endsWith('pl')) r = r.slice(0, -2) + 'platz';
  return r;
}

/**
 * Fetches the live Librescoot catalog from our server endpoint `/api/librescoot/catalog`.
 */
export async function fetchLibrescootCatalog(): Promise<LibrescootCatalogResponse> {
  const res = await fetch('/api/librescoot/catalog');
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching Librescoot catalog`);
  }
  return (await res.json()) as LibrescootCatalogResponse;
}
