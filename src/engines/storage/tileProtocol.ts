import * as maplibregl from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { getRasterTile, getVectorTile, saveVectorTile } from './offlineDb';

let initialized = false;

/**
 * Registers:
 * 1) `pmtiles://` protocol for real PMTiles archives (HTTP range or local File)
 * 2) `achour-offline://` protocol that serves downloaded vector .pbf tiles from IndexedDB
 * 3) `achour-raster://` protocol that serves downloaded aerial orthophotos & Terrarium DEM
 *    tiles directly from IndexedDB for offline photorealistic 3D navigation.
 */
export function registerMapProtocols(): void {
  if (initialized) return;
  initialized = true;

  // Point MapLibre GL v6 to the self-contained module worker served from /public
  // so Vite's .vite/deps pre-bundling never breaks the relative worker URL.
  if (typeof window !== 'undefined') {
    const base = window.location.origin;
    maplibregl.setWorkerUrl(`${base}/maplibre-gl-worker.js`);
  }

  const pmtilesProtocol = new Protocol();
  maplibregl.addProtocol('pmtiles', pmtilesProtocol.tile);

  maplibregl.addProtocol(
    'achour-offline',
    async (params: maplibregl.RequestParameters, abortController: AbortController) => {
      // URL format: achour-offline://{z}/{x}/{y}.pbf?fallback=https://...
      if (abortController?.signal?.aborted) {
        const abortErr = new Error('Aborted');
        (abortErr as unknown as { status: number }).status = 499;
        throw abortErr;
      }
      const stripped = params.url.replace('achour-offline://', '');
      const [pathPart, queryPart] = stripped.split('?');
      const match = pathPart.match(/^(\d+)\/(\d+)\/(\d+)/);
      if (!match) {
        return { data: new ArrayBuffer(0) };
      }
      const z = parseInt(match[1], 10);
      const x = parseInt(match[2], 10);
      const y = parseInt(match[3], 10);

      // 1. Check local IndexedDB first (true offline hit)
      const cached = await getVectorTile(z, x, y);
      if (abortController?.signal?.aborted) {
        const abortErr = new Error('Aborted');
        (abortErr as unknown as { status: number }).status = 499;
        throw abortErr;
      }
      if (cached && cached.byteLength > 0) {
        return { data: cached };
      }

      // 2. If not in IndexedDB, try live fetch from OpenFreeMap public vector tiles if browser has network connection
      if (navigator.onLine) {
        try {
          const liveUrl = `https://tiles.openfreemap.org/planet/${z}/${x}/${y}.pbf`;
          const res = await fetch(liveUrl, { signal: abortController.signal });
          if (res.ok) {
            const buf = await res.arrayBuffer();
            if (buf && buf.byteLength > 0) {
              saveVectorTile(z, x, y, 'auto-cache', buf).catch(() => {});
              return { data: buf };
            }
          }
        } catch {
          // Network fetch failed
        }
      }

      // 3. Fallback URL if provided in query params
      const search = new URLSearchParams(queryPart || '');
      const fallbackUrl = search.get('fallback');
      if (fallbackUrl && navigator.onLine) {
        try {
          const res = await fetch(fallbackUrl, { signal: abortController.signal });
          if (res.ok) {
            return { data: await res.arrayBuffer() };
          }
        } catch {
          // Offline or aborted
        }
      }

      // 4. Return graceful empty ArrayBuffer so MapLibre renders background without blanking out
      return { data: new ArrayBuffer(0) };
    }
  );

  maplibregl.addProtocol(
    'achour-raster',
    async (params: maplibregl.RequestParameters, abortController: AbortController) => {
      if (abortController?.signal?.aborted) {
        const abortErr = new Error('Aborted');
        (abortErr as unknown as { status: number }).status = 499;
        throw abortErr;
      }
      // URL format: achour-raster://(aerial|dem)/{z}/{x}/{y}.(jpg|png)
      const stripped = params.url.replace('achour-raster://', '');
      const match = stripped.match(/^(aerial|dem)\/(\d+)\/(\d+)\/(\d+)/);
      if (!match) {
        return { data: new ArrayBuffer(0) };
      }
      const kind = match[1] as 'aerial' | 'dem';
      const z = parseInt(match[2], 10);
      const x = parseInt(match[3], 10);
      const y = parseInt(match[4], 10);
      const cached = await getRasterTile(kind, z, x, y);
      if (abortController?.signal?.aborted) {
        const abortErr = new Error('Aborted');
        (abortErr as unknown as { status: number }).status = 499;
        throw abortErr;
      }
      if (cached && cached.byteLength > 0) {
        return { data: cached };
      }

      if (navigator.onLine) {
        try {
          const liveUrl =
            kind === 'dem'
              ? `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`
              : `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
          const res = await fetch(liveUrl, { signal: abortController.signal });
          if (res.ok) {
            const buf = await res.arrayBuffer();
            if (buf && buf.byteLength > 0) {
              return { data: buf };
            }
          }
        } catch {
          // Fallback
        }
      }
      return { data: new ArrayBuffer(0) };
    }
  );

  // PDOK's rectangular NL bounding box overlaps western Germany (Cologne, Düsseldorf, Aachen, etc.)
  // where PDOK returns HTTP 200 with a solid blank ~1,651-byte JPEG placeholder instead of 404.
  // Replacing blank placeholder tiles with a 1x1 transparent PNG lets the underlying Esri World Imagery
  // photorealistic layer stay fully visible across Germany & border regions while keeping crisp 8cm
  // PDOK orthophotos everywhere inside the real Netherlands (~15-45 KB per tile).
  const TRANSPARENT_PNG_1X1 = Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
    (c) => c.charCodeAt(0)
  ).buffer;

  maplibregl.addProtocol(
    'achour-pdok',
    async (params: maplibregl.RequestParameters, abortController: AbortController) => {
      const stripped = params.url.replace('achour-pdok://', '');
      const match = stripped.match(/^(\d+)\/(\d+)\/(\d+)/);
      if (!match) {
        return { data: TRANSPARENT_PNG_1X1.slice(0) };
      }
      const [, z, x, y] = match;
      const upstream = `https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/${z}/${x}/${y}.jpeg`;
      try {
        const res = await fetch(upstream, { signal: abortController.signal });
        if (!res.ok) {
          return { data: TRANSPARENT_PNG_1X1.slice(0) };
        }
        const buf = await res.arrayBuffer();
        // PDOK blank white/out-of-coverage tiles are ~1,651 bytes; genuine orthophotos are far larger.
        if (buf.byteLength <= 2400) {
          return { data: TRANSPARENT_PNG_1X1.slice(0) };
        }
        return { data: buf };
      } catch {
        return { data: TRANSPARENT_PNG_1X1.slice(0) };
      }
    }
  );
}

/**
 * Builds a clean offline-safe MapLibre vector style using local IndexedDB tiles
 * (3D extruded buildings, water, parks, roads) with zero external satellite layers.
 */
export function buildOfflineVectorStyle(theme: 'day' | 'night', show3DBuildings: boolean): maplibregl.StyleSpecification {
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
    { id: 'bg', type: 'background', paint: { 'background-color': bg } },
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
      paint: { 'fill-color': park, 'fill-opacity': 0.8 },
    },
    {
      id: 'landuse-residential',
      type: 'fill',
      source: 'offline_osm',
      'source-layer': 'landuse',
      filter: ['==', ['get', 'class'], 'residential'],
      paint: { 'fill-color': isDark ? '#131d31' : '#e4e1d9', 'fill-opacity': 0.7 },
    },
    {
      id: 'road-minor',
      type: 'line',
      source: 'offline_osm',
      'source-layer': 'transportation',
      filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'track', 'path']]],
      paint: {
        'line-color': roadMinor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 16, 4.5],
      },
    },
    {
      id: 'road-major',
      type: 'line',
      source: 'offline_osm',
      'source-layer': 'transportation',
      filter: ['in', ['get', 'class'], ['literal', ['primary', 'secondary', 'tertiary', 'trunk']]],
      paint: {
        'line-color': roadMajor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 15, 7],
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
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.5, 15, 8.5],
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
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 12],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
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
      paint: { 'fill-color': buildingColor, 'fill-opacity': 0.75 },
    });
  }

  layers.push({
    id: 'place-labels-offline',
    type: 'symbol',
    source: 'offline_osm',
    'source-layer': 'place',
    layout: {
      'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
      'text-size': ['interpolate', ['linear'], ['zoom'], 6, 11, 14, 15],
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
