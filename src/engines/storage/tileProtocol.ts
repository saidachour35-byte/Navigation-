import * as maplibregl from 'maplibre-gl';
import { PMTiles, Protocol } from 'pmtiles';
import { getPmtilesFile, getRasterTile, getVectorTile } from './offlineDb';
let initialized = false;
let pmtilesProtocol: Protocol | null = null;
const localPmtilesArchives = new Map<string, PMTiles>();
function throwIfAborted(abortController: AbortController): void {
  if (abortController.signal.aborted) {
    const error = new Error('Tile request aborted');
    error.name = 'AbortError';
    throw error;
  }
}

function createTileError(message: string, status = 404): Error {
  const error = new Error(message);
  (error as Error & { status: number }).status = status;
  return error;
}

/**
 * Registers:
 * 1) pmtiles:// protocol for real PMTiles archives.
 * 2) achour-offline:// protocol for downloaded vector tiles in IndexedDB.
 * 3) achour-raster:// protocol for downloaded aerial and DEM tiles.
 * 4) achour-pdok:// protocol for online PDOK orthophotos.
 */
export function registerMapProtocols(): void {
  if (initialized) return;
  initialized = true;

  // Point MapLibre GL v6 to the self-contained module worker served from /public.
  if (typeof window !== 'undefined') {
    const base = window.location.origin;
    maplibregl.setWorkerUrl(`${base}/maplibre-gl-worker.js`);
  }
pmtilesProtocol = new Protocol();
  maplibregl.addProtocol('pmtiles', pmtilesProtocol.tile);

  // Local vector tiles.
  maplibregl.addProtocol(
    'achour-offline',
    async (
      params: maplibregl.RequestParameters,
      abortController: AbortController
    ) => {
      throwIfAborted(abortController);

      const stripped = params.url.replace('achour-offline://', '');
      const [pathPart, queryPart] = stripped.split('?');
      const match = pathPart.match(/^(\d+)\/(\d+)\/(\d+)/);

      if (!match) {
        throw createTileError('Invalid offline vector tile URL');
      }

      const z = Number.parseInt(match[1], 10);
      const x = Number.parseInt(match[2], 10);
      const y = Number.parseInt(match[3], 10);

      // Always check IndexedDB first.
      const cached = await getVectorTile(z, x, y);

      throwIfAborted(abortController);

      if (cached && cached.byteLength > 0) {
        return { data: cached };
      }

      // Network fallback is optional and only allowed while online.
      const search = new URLSearchParams(queryPart || '');
      const fallbackUrl = search.get('fallback');

      if (
        fallbackUrl &&
        typeof navigator !== 'undefined' &&
        navigator.onLine
      ) {
        try {
          const response = await fetch(fallbackUrl, {
            signal: abortController.signal,
          });

          throwIfAborted(abortController);

          if (response.ok) {
            const data = await response.arrayBuffer();

            throwIfAborted(abortController);

            if (data.byteLength > 0) {
              return { data };
            }
          }
        } catch {
          throwIfAborted(abortController);
        }
      }

      throwIfAborted(abortController);

      throw createTileError(
        `Offline vector tile not cached: ${z}/${x}/${y}`
      );
    }
  );

  // Local raster tiles: aerial imagery and terrain DEM.
  maplibregl.addProtocol(
    'achour-raster',
    async (
      params: maplibregl.RequestParameters,
      abortController: AbortController
    ) => {
      throwIfAborted(abortController);

      const stripped = params.url.replace('achour-raster://', '');
      const match = stripped.match(/^(aerial|dem)\/(\d+)\/(\d+)\/(\d+)/);

      if (!match) {
        throw createTileError('Invalid raster tile URL');
      }

      const kind = match[1] as 'aerial' | 'dem';
      const z = Number.parseInt(match[2], 10);
      const x = Number.parseInt(match[3], 10);
      const y = Number.parseInt(match[4], 10);

      const cached = await getRasterTile(kind, z, x, y);

      throwIfAborted(abortController);

      if (cached && cached.byteLength > 0) {
        return { data: cached };
      }

      throw createTileError(
        `Offline raster tile not cached: ${kind}/${z}/${x}/${y}`
      );
    }
  );

  // Transparent 1x1 PNG for PDOK tiles outside the actual coverage area.
  const TRANSPARENT_PNG_1X1 = Uint8Array.from(
    atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    ),
    (c) => c.charCodeAt(0)
  ).buffer;

  // Online PDOK orthophotos.
  maplibregl.addProtocol(
    'achour-pdok',
    async (
      params: maplibregl.RequestParameters,
      abortController: AbortController
    ) => {
      throwIfAborted(abortController);

      const stripped = params.url.replace('achour-pdok://', '');
      const match = stripped.match(/^(\d+)\/(\d+)\/(\d+)/);

      if (!match) {
        return { data: TRANSPARENT_PNG_1X1.slice(0) };
      }

      const [, z, x, y] = match;

      const upstream =
        `https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/${z}/${x}/${y}.jpeg`;

      try {
        const response = await fetch(upstream, {
          signal: abortController.signal,
        });

        throwIfAborted(abortController);

        if (!response.ok) {
          return { data: TRANSPARENT_PNG_1X1.slice(0) };
        }

        const buffer = await response.arrayBuffer();

        throwIfAborted(abortController);

        // PDOK blank/out-of-coverage tiles are approximately 1,651 bytes.
        // Genuine orthophotos are substantially larger.
        if (buffer.byteLength <= 2400) {
          return { data: TRANSPARENT_PNG_1X1.slice(0) };
        }

        return { data: buffer };
      } catch {
        // Do not turn cancelled requests into successful transparent tiles.
        throwIfAborted(abortController);

        // A genuine network failure returns a transparent tile.
        return { data: TRANSPARENT_PNG_1X1.slice(0) };
      }
    }
  );
}
export async function registerLocalPmtilesArchive(id: string): Promise<void> {
  registerMapProtocols();

  if (!pmtilesProtocol) {
    throw new Error('PMTiles protocol is not initialized.');
  }

  if (localPmtilesArchives.has(id)) return;

  const stored = await getPmtilesFile(id);

  if (!stored) {
    throw new Error(`PMTiles file not found: ${id}`);
  }

  const source = {
    getKey: () => `achour-local://${id}`,

    async getBytes(
      offset: number,
      length: number,
      signal?: AbortSignal
    ) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const data = await stored.blob
        .slice(offset, offset + length)
        .arrayBuffer();

      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      return { data };
    },
  };

  const archive = new PMTiles(source);

  await archive.getHeader();

  pmtilesProtocol.add(archive);
  localPmtilesArchives.set(id, archive);
}
/**
 * Builds a clean offline-safe MapLibre vector style using local IndexedDB tiles
 * (3D extruded buildings, water, parks, roads) with zero external satellite layers.
 */
export function buildOfflineVectorStyle(
  theme: 'day' | 'night',
  show3DBuildings: boolean
): maplibregl.StyleSpecification {
  const isDark = theme === 'night';
  const bg = isDark ? '#0f172a' : '#ebe8e1';
  const water = isDark ? '#172554' : '#93c5fd';
  const park = isDark ? '#142d26' : '#cfe5cc';
  const roadMajor = isDark ? '#334155' : '#ffffff';
  const roadHighway = isDark ? '#475569' : '#f5d08a';
  const roadMinor = isDark ? '#1e293b' : '#f7f7f5';
  const buildingColor = isDark ? '#1e293b' : '#d8d4cc';
  const labelColor = isDark ? '#e2e8f0' : '#334155';
  const labelHalo = isDark ? '#0f172a' : '#ffffff';

  const layers: maplibregl.LayerSpecification[] = [
    {
      id: 'bg',
      type: 'background',
      paint: { 'background-color': bg },
    },
    {
      id: 'water',
      type: 'fill',
      source: 'offline_osm',
      'source-layer': 'water',
      paint: { 'fill-color': water },
    },
    {
      id: 'park',
      type: 'fill',
      source: 'offline_osm',
      'source-layer': 'park',
      paint: {
        'fill-color': park,
        'fill-opacity': 0.8,
      },
    },
    {
      id: 'landuse-residential',
      type: 'fill',
      source: 'offline_osm',
      'source-layer': 'landuse',
      filter: ['==', ['get', 'class'], 'residential'],
      paint: {
        'fill-color': isDark ? '#131d31' : '#e4e1d9',
        'fill-opacity': 0.7,
      },
    },
    {
      id: 'road-minor',
      type: 'line',
      source: 'offline_osm',
      'source-layer': 'transportation',
      filter: [
        'in',
        ['get', 'class'],
        ['literal', ['minor', 'service', 'track', 'path']],
      ],
      paint: {
        'line-color': roadMinor,
        'line-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          12,
          0.8,
          16,
          4.5,
        ],
      },
    },
    {
      id: 'road-major',
      type: 'line',
      source: 'offline_osm',
      'source-layer': 'transportation',
      filter: [
        'in',
        ['get', 'class'],
        ['literal', ['primary', 'secondary', 'tertiary', 'trunk']],
      ],
      paint: {
        'line-color': roadMajor,
        'line-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          10,
          1.5,
          15,
          7,
        ],
      },
    },
    {
      id: 'road-highway',
      type: 'line',
      source: 'offline_osm',
      'source-layer': 'transportation',
      filter: ['==', ['get', 'class'], 'motorway'],
      paint: {
        'line-color': roadHighway,
        'line-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          8,
          1.5,
          15,
          8.5,
        ],
      },
    },
  ];

  if (show3DBuildings) {
    layers.push({
      id: '3d-buildings-offline',
      type: 'fill-extrusion',
      source: 'offline_osm',
      'source-layer': 'building',
      minzoom: 13.5,
      paint: {
        'fill-extrusion-color': buildingColor,
        'fill-extrusion-height': [
          'coalesce',
          ['get', 'render_height'],
          12,
        ],
        'fill-extrusion-base': [
          'coalesce',
          ['get', 'render_min_height'],
          0,
        ],
        'fill-extrusion-opacity': 0.82,
      },
    });
  } else {
    layers.push({
      id: 'buildings-flat-offline',
      type: 'fill',
      source: 'offline_osm',
      'source-layer': 'building',
      minzoom: 13.5,
      paint: {
        'fill-color': buildingColor,
        'fill-opacity': 0.75,
      },
    });
  }

  layers.push({
    id: 'place-labels-offline',
    type: 'symbol',
    source: 'offline_osm',
    'source-layer': 'place',
    layout: {
      'text-field': [
        'coalesce',
        ['get', 'name:latin'],
        ['get', 'name'],
      ],
      'text-size': [
        'interpolate',
        ['linear'],
        ['zoom'],
        6,
        11,
        14,
        15,
      ],
    },
    paint: {
      'text-color': labelColor,
      'text-halo-color': labelHalo,
      'text-halo-width': 1.5,
    },
  });

  return {
    version: 8,
    sources: {
      offline_osm: {
        type: 'vector',
        tiles: ['achour-offline://{z}/{x}/{y}.pbf'],
        minzoom: 5,
        maxzoom: 14,
        sparse: true,
      },
    },
    layers,
  };
}
