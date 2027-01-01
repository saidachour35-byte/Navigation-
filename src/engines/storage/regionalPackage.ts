import {
  BBox,
  DownloadedRegionRecord,
  OsmAddressRecord,
  OsmPoiRecord,
  PoiCategory,
  RegionalPackageManifest,
  RegionDefinition,
} from '../../types/navigation';
import { lonLatToTile } from '../../utils/geo';

/**
 * Verified official open-data sources for separated offline navigation packages:
 * - Visual map (vector tiles): OpenFreeMap (Planetiler -> MBTiles / PMTiles / Btrfs)
 * - Search, addresses, POIs & routing graph: OpenStreetMap raw extracts via Geofabrik (`.osm.pbf`)
 *
 * The mobile/browser client NEVER downloads the full Planet archive. Regional extracts
 * are produced server-side / via CLI (`pmtiles extract`, `osmium`) and imported or served
 * as independent regional packages.
 */
export const VERIFIED_OFFLINE_SOURCES = {
  openFreeMapPlanetTileJsonUrl: 'https://tiles.openfreemap.org/planet',
  openFreeMapOfficialUrl: 'https://openfreemap.org/',
  openFreeMapGitHubUrl: 'https://github.com/hyperknot/openfreemap',
  openStreetMapUrl: 'https://www.openstreetmap.org/',
  geofabrikRootUrl: 'https://download.geofabrik.de/',
  osmPlanetUrl: 'https://planet.openstreetmap.org/',
  nrwGeofabrikPbfUrl: 'https://download.geofabrik.de/europe/germany/nordrhein-westfalen-latest.osm.pbf',
} as const;

export function countTilesForZoom(bbox: BBox, z: number): number {
  const [west, south, east, north] = bbox;
  const nw = lonLatToTile(west, north, z);
  const se = lonLatToTile(east, south, z);
  return (Math.abs(se.x - nw.x) + 1) * (Math.abs(se.y - nw.y) + 1);
}

export function computeFullCoverageCountsByZoom(
  bbox: BBox,
  zoomRange: [number, number]
): { byZoom: Record<number, number>; total: number } {
  const zMin = Math.max(0, Math.min(zoomRange[0], zoomRange[1]));
  const zMax = Math.min(14, Math.max(zoomRange[0], zoomRange[1]));
  const byZoom: Record<number, number> = {};
  let total = 0;
  for (let z = zMin; z <= zMax; z++) {
    const count = countTilesForZoom(bbox, z);
    byZoom[z] = count;
    total += count;
  }
  return { byZoom, total };
}

/**
 * Computes intersection-over-union and target-coverage ratios between two geographic bounding boxes.
 */
export function computeBBoxOverlap(
  a: BBox,
  b: BBox
): { iou: number; coversB: number; coversA: number } {
  const ix0 = Math.max(a[0], b[0]);
  const iy0 = Math.max(a[1], b[1]);
  const ix1 = Math.min(a[2], b[2]);
  const iy1 = Math.min(a[3], b[3]);
  if (ix1 <= ix0 || iy1 <= iy0) {
    return { iou: 0, coversB: 0, coversA: 0 };
  }
  const inter = (ix1 - ix0) * (iy1 - iy0);
  const areaA = Math.max(1e-9, (a[2] - a[0]) * (a[3] - a[1]));
  const areaB = Math.max(1e-9, (b[2] - b[0]) * (b[3] - b[1]));
  const union = Math.max(1e-9, areaA + areaB - inter);
  return {
    iou: inter / union,
    coversB: inter / areaB,
    coversA: inter / areaA,
  };
}

/**
 * Finds the best matching installed or catalog region superseded by an imported PMTiles file.
 * Prioritizes exact state/region match (e.g. `de_nordrhein_westfalen_20260320.pmtiles` -> `de-nw`)
 * over huge country-level bboxes (like `de-full`).
 */
export function findOverlappingRegionForPmtiles(
  fileName: string,
  pmtilesBBox: BBox,
  installedRegions: DownloadedRegionRecord[],
  catalogRegions: RegionDefinition[]
): { catalogMatch?: RegionDefinition; installedMatches: DownloadedRegionRecord[] } {
  const lowerName = fileName.toLowerCase().replace(/[_-]+/g, ' ');

  const isWorldBounds =
    pmtilesBBox[0] <= -179 &&
    pmtilesBBox[1] <= -84 &&
    pmtilesBBox[2] >= 179 &&
    pmtilesBBox[3] >= 84;

  // Name hints for exact state matching (e.g., nordrhein westfalen / nrw)
  const nameMatchesCatalog = (reg: RegionDefinition): boolean => {
    const de = reg.name.de.toLowerCase().replace(/[_-]+/g, ' ');
    const en = reg.name.en.toLowerCase().replace(/[_-]+/g, ' ');
    if (lowerName.includes(de) || lowerName.includes(en)) return true;
    if (reg.id === 'de-nw' && (lowerName.includes('nordrhein') || /\bnrw\b/.test(lowerName))) {
      return true;
    }
    return false;
  };

  let catalogMatch: RegionDefinition | undefined;
  let bestScore = 0;
  for (const reg of catalogRegions) {
    const nameHit = nameMatchesCatalog(reg);
    if (isWorldBounds && !nameHit) continue;
    const overlap = computeBBoxOverlap(pmtilesBBox, reg.bbox);
    const score = (nameHit ? 2.0 : 0) + overlap.iou + (reg.tier === 'state' ? 0.25 : 0);
    if ((nameHit && overlap.coversB >= 0.4) || overlap.iou >= 0.55 || (overlap.coversB >= 0.85 && overlap.coversA >= 0.35)) {
      if (score > bestScore) {
        bestScore = score;
        catalogMatch = reg;
      }
    }
  }

  const installedMatches = installedRegions.filter((rec) => {
    if (rec.supersededById) return false;
    if (catalogMatch && rec.id === catalogMatch.id) return true;
    if (catalogMatch && rec.replacesRegionId === catalogMatch.id) return true;
    if (isWorldBounds) return false;
    const overlap = computeBBoxOverlap(pmtilesBBox, rec.bbox);
    return overlap.iou >= 0.55 || (rec.sourceType === 'pmtiles-file' && overlap.iou >= 0.6);
  });

  return { catalogMatch, installedMatches };
}

/**
 * Builds the separated 4-layer offline package manifest for a region:
 * 1. Visual Map (`pmtiles` extracted from OpenFreeMap / compatible vector planet)
 * 2. Address Index (independent raw OSM `addr:*` records from Geofabrik `.osm.pbf`)
 * 3. POI / Commercial Index (independent raw OSM commercial & service records)
 * 4. Routing Graph (independent raw OSM ways/nodes/relations/turn restrictions)
 */
export function buildRegionalPackageManifest(
  region: Pick<RegionDefinition, 'id' | 'name' | 'bbox' | 'countryCode' | 'geofabrikPbfUrl' | 'pmtilesTileZoomRange'>,
  activePmtiles?: DownloadedRegionRecord
): RegionalPackageManifest {
  const bboxStr = region.bbox.map((n) => n.toFixed(4)).join(',');
  const slug = region.id.replace(/[^a-z0-9_-]/gi, '_');
  const [zMin, zMax] = region.pmtilesTileZoomRange;
  const { byZoom, total } = computeFullCoverageCountsByZoom(region.bbox, [zMin, zMax]);
  const pbfUrl = region.geofabrikPbfUrl;
  const pbfFile = pbfUrl ? pbfUrl.split('/').pop() || `${slug}-latest.osm.pbf` : `${slug}-latest.osm.pbf`;

  const hasLocalPmtiles = Boolean(activePmtiles && activePmtiles.sourceType === 'pmtiles-file');

  return {
    regionId: region.id,
    regionName: region.name.en,
    bbox: region.bbox,
    countryCode: region.countryCode,
    visualMap: {
      format: 'pmtiles',
      sourceName: hasLocalPmtiles
        ? activePmtiles?.activeFileName || activePmtiles?.name || 'Local PMTiles'
        : 'OpenFreeMap Planet / Regional PMTiles',
      sourceUrl: VERIFIED_OFFLINE_SOURCES.openFreeMapPlanetTileJsonUrl,
      officialSiteUrl: VERIFIED_OFFLINE_SOURCES.openFreeMapOfficialUrl,
      downloadsPlanetToDevice: false,
      zoomRange: [zMin, zMax],
      extractCommandTemplate: `pmtiles extract <openfreemap-planet.pmtiles> ${slug}.pmtiles --bbox=${bboxStr} --minzoom=${zMin} --maxzoom=${zMax}`,
      status: hasLocalPmtiles ? 'local-pmtiles-active' : 'regional-extract-required',
    },
    addressIndex: {
      sourceName: 'OpenStreetMap (Geofabrik .osm.pbf)',
      osmExtractUrl: pbfUrl,
      dependsOnMvtHousenumberLayer: false,
      schema: 'osm-addr-v1',
      extractCommandTemplate: pbfUrl
        ? `osmium tags-filter ${pbfFile} nwr/addr:housenumber nwr/addr:street -o ${slug}-addresses.osm.pbf`
        : undefined,
      status: pbfUrl ? 'osm-pbf-planned' : 'mvt-fallback-only',
    },
    poiIndex: {
      sourceName: 'OpenStreetMap (Geofabrik .osm.pbf)',
      osmExtractUrl: pbfUrl,
      includesCommercialAndServices: true,
      schema: 'osm-poi-v1',
      extractCommandTemplate: pbfUrl
        ? `osmium tags-filter ${pbfFile} nwr/amenity nwr/shop nwr/craft nwr/office nwr/healthcare nwr/tourism nwr/leisure nwr/public_transport -o ${slug}-pois.osm.pbf`
        : undefined,
      status: pbfUrl ? 'osm-pbf-planned' : 'mvt-fallback-only',
    },
    routingGraph: {
      sourceName: 'OpenStreetMap (Geofabrik .osm.pbf)',
      osmExtractUrl: pbfUrl,
      includesWayIdsAndRelations: true,
      includesTurnRestrictions: true,
      schema: 'osm-routing-v1',
      extractCommandTemplate: pbfUrl
        ? `osmium tags-filter ${pbfFile} w/highway w/route=ferry r/type=restriction r/type=route -o ${slug}-routing.osm.pbf`
        : undefined,
      status: pbfUrl ? 'osm-pbf-planned' : 'mvt-preview-only',
    },
    fullCoverageTileCountsByZoom: byZoom,
    totalFullCoverageTiles: total,
    notes: [
      'Visual map tiles (OpenFreeMap) are separated from search addresses, POIs, and routing graph data.',
      'Full planet archive is never downloaded to the phone; regional extraction runs via server/CLI tools.',
      'Raw OpenFreeMap Planet PMTiles build URLs are discovered weekly from OpenFreeMap release buckets (see openfreemap.org / github.com/hyperknot/openfreemap).',
    ],
  };
}

/**
 * Rich OpenStreetMap tag mapper for independent POI/commercial/service extraction.
 * Covers shops, crafts, offices, healthcare, tourism, leisure, transit, and amenities
 * without dropping commercial places to fit MVT visual tile categories.
 */
export function mapFullOsmTagsToPoiCategory(
  tags: Record<string, string | undefined>
): { category: PoiCategory; subcategory: string } | null {
  const amenity = (tags.amenity || '').toLowerCase();
  const shop = (tags.shop || '').toLowerCase();
  const craft = (tags.craft || '').toLowerCase();
  const office = (tags.office || '').toLowerCase();
  const healthcare = (tags.healthcare || '').toLowerCase();
  const tourism = (tags.tourism || '').toLowerCase();
  const leisure = (tags.leisure || '').toLowerCase();
  const railway = (tags.railway || '').toLowerCase();
  const publicTransport = (tags.public_transport || '').toLowerCase();

  if (amenity === 'fuel' || amenity === 'charging_station') {
    return { category: 'fuel', subcategory: amenity };
  }
  if (amenity === 'restaurant' || amenity === 'fast_food' || amenity === 'food_court' || amenity === 'biergarten') {
    return { category: 'restaurant', subcategory: amenity };
  }
  if (amenity === 'cafe' || amenity === 'ice_cream') {
    return { category: 'cafe', subcategory: amenity };
  }
  if (amenity === 'parking' || amenity === 'parking_space' || amenity === 'parking_entrance') {
    return { category: 'parking', subcategory: amenity };
  }
  if (amenity === 'pharmacy' || healthcare === 'pharmacy') {
    return { category: 'pharmacy', subcategory: 'pharmacy' };
  }
  if (
    amenity === 'hospital' ||
    amenity === 'clinic' ||
    amenity === 'doctors' ||
    amenity === 'dentist' ||
    healthcare.length > 0
  ) {
    return { category: 'hospital', subcategory: healthcare || amenity };
  }
  if (amenity === 'driving_school') {
    return { category: 'driving_school', subcategory: amenity };
  }
  if (amenity === 'school' || amenity === 'kindergarten' || amenity === 'college' || amenity === 'university') {
    return { category: 'school', subcategory: amenity };
  }
  if (leisure === 'playground') {
    return { category: 'playground', subcategory: 'playground' };
  }
  if (
    shop === 'supermarket' ||
    shop === 'convenience' ||
    shop === 'greengrocer' ||
    shop === 'organic' ||
    shop === 'discount'
  ) {
    return { category: 'supermarket', subcategory: shop };
  }
  if (shop === 'hairdresser' || shop === 'beauty' || shop === 'barber') {
    return { category: 'hairdresser', subcategory: shop };
  }
  if (tourism === 'hotel' || tourism === 'motel' || tourism === 'hostel' || tourism === 'guest_house' || tourism === 'apartment') {
    return { category: 'hotel', subcategory: tourism };
  }
  if (shop) return { category: 'shop', subcategory: shop };
  if (craft) return { category: 'shop', subcategory: `craft:${craft}` };
  if (office) return { category: 'poi', subcategory: `office:${office}` };
  if (amenity) return { category: 'poi', subcategory: `amenity:${amenity}` };
  if (tourism) return { category: 'poi', subcategory: `tourism:${tourism}` };
  if (leisure) return { category: 'poi', subcategory: `leisure:${leisure}` };
  if (railway === 'station' || railway === 'halt' || publicTransport === 'station') {
    return { category: 'poi', subcategory: railway || publicTransport };
  }
  return null;
}

/**
 * Extracts a structured independent `OsmAddressRecord` from raw OpenStreetMap tags.
 */
export function extractOsmAddressFromTags(params: {
  osmId: number;
  osmType: 'node' | 'way' | 'relation';
  tags: Record<string, string | undefined>;
  lat: number;
  lon: number;
}): OsmAddressRecord | null {
  const street = (params.tags['addr:street'] || params.tags['addr:place'] || '').trim();
  const houseNumber = (params.tags['addr:housenumber'] || '').trim();
  if (!houseNumber || !street) return null;

  const postcode = params.tags['addr:postcode']?.trim() || undefined;
  const city = params.tags['addr:city']?.trim() || undefined;
  const suburb = params.tags['addr:suburb']?.trim() || undefined;
  const countryCode = params.tags['addr:country']?.trim() || undefined;

  return {
    osmId: params.osmId,
    osmType: params.osmType,
    street,
    houseNumber,
    ...(postcode ? { postcode } : {}),
    ...(city ? { city } : {}),
    ...(suburb ? { suburb } : {}),
    ...(countryCode ? { countryCode } : {}),
    lat: Number(params.lat.toFixed(7)),
    lon: Number(params.lon.toFixed(7)),
    source: 'osm-pbf',
  };
}

/**
 * Extracts a structured independent `OsmPoiRecord` from raw OpenStreetMap tags.
 */
export function extractOsmPoiFromTags(params: {
  osmId: number;
  osmType: 'node' | 'way' | 'relation';
  tags: Record<string, string | undefined>;
  lat: number;
  lon: number;
}): OsmPoiRecord | null {
  const mapped = mapFullOsmTagsToPoiCategory(params.tags);
  if (!mapped) return null;
  const name = (
    params.tags.name ||
    params.tags['name:de'] ||
    params.tags['name:en'] ||
    params.tags.brand ||
    params.tags.operator ||
    ''
  ).trim();
  if (!name) return null;

  const cleanTags: Record<string, string> = {};
  for (const [k, v] of Object.entries(params.tags)) {
    if (typeof v === 'string' && v.trim()) {
      cleanTags[k] = v.trim();
    }
  }

  return {
    osmId: params.osmId,
    osmType: params.osmType,
    name,
    category: mapped.category,
    subcategory: mapped.subcategory,
    tags: cleanTags,
    ...(cleanTags['addr:street'] ? { street: cleanTags['addr:street'] } : {}),
    ...(cleanTags['addr:housenumber'] ? { houseNumber: cleanTags['addr:housenumber'] } : {}),
    ...(cleanTags['addr:postcode'] ? { postcode: cleanTags['addr:postcode'] } : {}),
    ...(cleanTags['addr:city'] ? { city: cleanTags['addr:city'] } : {}),
    ...(cleanTags.phone || cleanTags['contact:phone']
      ? { phone: cleanTags.phone || cleanTags['contact:phone'] }
      : {}),
    ...(cleanTags.website || cleanTags['contact:website']
      ? { website: cleanTags.website || cleanTags['contact:website'] }
      : {}),
    ...(cleanTags.opening_hours ? { openingHours: cleanTags.opening_hours } : {}),
    lat: Number(params.lat.toFixed(7)),
    lon: Number(params.lon.toFixed(7)),
    source: 'osm-pbf',
  };
}
