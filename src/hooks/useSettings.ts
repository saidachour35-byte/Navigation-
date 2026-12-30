import { useCallback, useEffect, useState } from 'react';
import {
  AppSettings,
  PoiCategory,
  QualityTier,
  ResolvedQualityTier,
  UiThemeColors,
} from '../types/navigation';
import { TRANSLATIONS } from '../i18n/translations';
import { DEFAULT_VOICE_ID, sanitizeStoredVoiceId } from '../engines/voice/voiceSystem';

const STORAGE_KEY = 'achour_nav_settings_v2';

export interface ThemePreset {
  id: string;
  label: string;
  colors: Omit<UiThemeColors, 'presetId'>;
}

export const UI_THEME_PRESETS: ThemePreset[] = [
  {
    id: 'autobahn',
    label: 'Autobahn Blue',
    colors: { primary: '#0b4da2', interactive: '#0284c7', route: '#0284c7', surface: '#ffffff' },
  },
  {
    id: 'cobalt-night',
    label: 'Cobalt Night',
    colors: { primary: '#1e3a8a', interactive: '#2563eb', route: '#3b82f6', surface: '#f8faff' },
  },
  {
    id: 'azure-sky',
    label: 'Azure Sky',
    colors: { primary: '#0369a1', interactive: '#0ea5e9', route: '#0ea5e9', surface: '#f7fcff' },
  },
  {
    id: 'glacial-cyan',
    label: 'Glacial Cyan',
    colors: { primary: '#0e7490', interactive: '#06b6d4', route: '#0891b2', surface: '#f5feff' },
  },
  {
    id: 'royal-sapphire',
    label: 'Royal Sapphire',
    colors: { primary: '#172554', interactive: '#1d4ed8', route: '#2563eb', surface: '#f8fafc' },
  },
  {
    id: 'emerald',
    label: 'Emerald',
    colors: { primary: '#065f46', interactive: '#059669', route: '#10b981', surface: '#f8faf9' },
  },
  {
    id: 'forest-night',
    label: 'Forest Night',
    colors: { primary: '#14532d', interactive: '#16a34a', route: '#22c55e', surface: '#f7fbf8' },
  },
  {
    id: 'crimson',
    label: 'Crimson',
    colors: { primary: '#991b1b', interactive: '#dc2626', route: '#e11d48', surface: '#fffafa' },
  },
  {
    id: 'rose-sport',
    label: 'Rose Sport',
    colors: { primary: '#831843', interactive: '#db2777', route: '#ec4899', surface: '#fff8fb' },
  },
  {
    id: 'indigo',
    label: 'Indigo',
    colors: { primary: '#312e81', interactive: '#4f46e5', route: '#6366f1', surface: '#fafaff' },
  },
  {
    id: 'violet-pulse',
    label: 'Violet',
    colors: { primary: '#4c1d95', interactive: '#7c3aed', route: '#8b5cf6', surface: '#fbfaff' },
  },
  {
    id: 'amber',
    label: 'Copper',
    colors: { primary: '#92400e', interactive: '#d97706', route: '#f59e0b', surface: '#fffdf7' },
  },
  {
    id: 'amber-cockpit',
    label: 'Night Cockpit',
    colors: { primary: '#7c2d12', interactive: '#ea580c', route: '#f97316', surface: '#fffaf5' },
  },
  {
    id: 'slate',
    label: 'Alpine Carbon',
    colors: { primary: '#1e293b', interactive: '#334155', route: '#0ea5e9', surface: '#f8fafc' },
  },
];

export const DEFAULT_VISIBLE_POI_CATEGORIES: Partial<Record<PoiCategory, boolean>> = {
  fuel: true,
  supermarket: true,
  restaurant: true,
  cafe: true,
  pharmacy: true,
  hospital: true,
  parking: true,
  hotel: true,
  shop: true,
  playground: true,
  school: true,
  hairdresser: true,
  driving_school: true,
  pedestrian: true,
  poi: true,
};

export const DEFAULT_SETTINGS: AppSettings = {
  language: 'de',
  theme: 'auto',
  uiTheme: {
    presetId: 'autobahn',
    ...UI_THEME_PRESETS[0].colors,
  },
  vehicleIcon: {
    iconId: 'car-crossover',
    color: '#0284c7',
    autoMatchMode: true,
  },
  map: {
    visualStyle: 'photorealistic',
    qualityTier: 'auto',
    show3DBuildings: true,
    show3DTerrain: true,
    showEnvironment3D: true,
    showAmbientTraffic: true,
    defaultPitch: 56,
    orientation: 'heading-up',
    units: 'km',
    performanceMode: false,
    autoReroute: true,
    rerouteThresholdMeters: 55,
    storageTarget: 'internal',
    visiblePoiCategories: { ...DEFAULT_VISIBLE_POI_CATEGORIES },
  },
  routing: {
    vehicle: 'car',
    avoidTolls: false,
    avoidFerries: false,
    avoidUnpaved: true,
    avoidMotorways: false,
  },
  voice: {
    enabled: true,
    language: 'de',
    volume: 0.9,
    voiceName: DEFAULT_VOICE_ID,
    voiceLang: 'de',
  },
};

function hexToRgbTuple(hex: string): [number, number, number] {
  const normalized = hex.trim().replace('#', '');
  const full =
    normalized.length === 3
      ? normalized
          .split('')
          .map((c) => c + c)
          .join('')
      : normalized;
  const parsed = Number.parseInt(full, 16);
  if (Number.isNaN(parsed) || full.length !== 6) return [2, 132, 199];
  return [(parsed >> 16) & 255, (parsed >> 8) & 255, parsed & 255];
}

function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgbTuple(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function blendHex(hexA: string, hexB: string, ratioB: number): string {
  const [r1, g1, b1] = hexToRgbTuple(hexA);
  const [r2, g2, b2] = hexToRgbTuple(hexB);
  const t = Math.max(0, Math.min(1, ratioB));
  const r = Math.round(r1 + (r2 - r1) * t);
  const g = Math.round(g1 + (g2 - g1) * t);
  const b = Math.round(b1 + (b2 - b1) * t);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgbTuple(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function getContrastTextColor(hex: string): string {
  return relativeLuminance(hex) > 0.45 ? '#0f172a' : '#ffffff';
}

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const mergedVoice = { ...DEFAULT_SETTINGS.voice, ...(parsed.voice ?? {}) };
    const voiceLang = mergedVoice.language || parsed.language || DEFAULT_SETTINGS.language;
    mergedVoice.voiceName = sanitizeStoredVoiceId(mergedVoice.voiceName, voiceLang);
    mergedVoice.language = voiceLang;
    mergedVoice.voiceLang = voiceLang;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      uiTheme: { ...DEFAULT_SETTINGS.uiTheme, ...(parsed.uiTheme ?? {}) },
      vehicleIcon: { ...DEFAULT_SETTINGS.vehicleIcon, ...(parsed.vehicleIcon ?? {}) },
      map: {
        ...DEFAULT_SETTINGS.map,
        ...(parsed.map ?? {}),
        visiblePoiCategories: {
          ...DEFAULT_VISIBLE_POI_CATEGORIES,
          ...(parsed.map?.visiblePoiCategories ?? {}),
        },
      },
      routing: { ...DEFAULT_SETTINGS.routing, ...(parsed.routing ?? {}) },
      voice: mergedVoice,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function resolveEffectiveTheme(mode: AppSettings['theme']): 'day' | 'night' {
  if (mode === 'day' || mode === 'night') return mode;
  const hour = new Date().getHours();
  if (typeof window !== 'undefined' && window.matchMedia) {
    if (window.matchMedia('(prefers-color-scheme: dark)').matches) return 'night';
  }
  return hour >= 19 || hour < 6 ? 'night' : 'day';
}

export function detectDeviceMemoryGB(): number | null {
  if (typeof navigator === 'undefined') return null;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return typeof mem === 'number' && Number.isFinite(mem) ? mem : null;
}

export function resolveQualityTier(
  tier: QualityTier,
  performanceMode: boolean
): ResolvedQualityTier {
  if (performanceMode || tier === 'lite') return 'lite';
  if (tier === 'ultra' || tier === 'balanced') return tier;
  const mem = detectDeviceMemoryGB();
  if (mem !== null) {
    if (mem <= 1.5) return 'lite';
    if (mem >= 4) return 'ultra';
  }
  return 'balanced';
}

export function useSettings() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [effectiveTheme, setEffectiveTheme] = useState<'day' | 'night'>(() =>
    resolveEffectiveTheme(loadSettings().theme)
  );

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // Ignore quota errors on settings
    }
  }, [settings]);

  // Sync HTML lang & RTL/LTR direction
  useEffect(() => {
    const t = TRANSLATIONS[settings.language];
    document.documentElement.lang = settings.language;
    document.documentElement.dir = t.dir;
  }, [settings.language]);

  // Sync custom UI colors (Android 8.1+ WebView-safe computed RGBA vars alongside hex vars).
  // Completely decoupled from the map engine & day/night lighting:
  // - Map day/night stays driven strictly by `effectiveTheme`.
  // - ALL floating map control buttons adopt the user's chosen UI theme color in both day & night,
  //   softly dimmed at night for comfortable night driving.
  useEffect(() => {
    const root = document.documentElement.style;
    const isNight = effectiveTheme === 'night';
    const surfaceHex = isNight ? '#0f172a' : settings.uiTheme.surface;
    const controlBaseHex = isNight
      ? blendHex(settings.uiTheme.interactive, '#0b1120', 0.14)
      : settings.uiTheme.interactive;
    const controlActiveHex = controlBaseHex;
    const controlText = getContrastTextColor(controlBaseHex);
    const controlMuted =
      controlText === '#ffffff' ? 'rgba(255, 255, 255, 0.88)' : 'rgba(15, 23, 42, 0.78)';
    const controlBorder =
      controlText === '#ffffff'
        ? 'rgba(255, 255, 255, 0.42)'
        : 'rgba(15, 23, 42, 0.22)';
    const controlActiveText = controlText;
    const controlActiveBorder =
      controlActiveText === '#ffffff' ? 'rgba(255, 255, 255, 0.72)' : 'rgba(15, 23, 42, 0.36)';

    root.setProperty('--ui-primary', settings.uiTheme.primary);
    root.setProperty('--ui-interactive', settings.uiTheme.interactive);
    root.setProperty('--ui-route', settings.uiTheme.route);
    root.setProperty('--ui-surface', surfaceHex);
    root.setProperty('--ui-soft', hexToRgba(settings.uiTheme.interactive, isNight ? 0.22 : 0.11));
    root.setProperty('--ui-soft-border', hexToRgba(settings.uiTheme.interactive, isNight ? 0.5 : 0.35));
    root.setProperty('--ui-primary-soft', hexToRgba(settings.uiTheme.primary, isNight ? 0.26 : 0.13));
    root.setProperty('--ui-surface-glass', hexToRgba(surfaceHex, isNight ? 0.9 : 0.95));
    root.setProperty('--ui-control-bg', hexToRgba(controlBaseHex, isNight ? 0.94 : 0.97));
    root.setProperty('--ui-control-border', controlBorder);
    root.setProperty('--ui-control-text', controlText);
    root.setProperty('--ui-control-muted', controlMuted);
    root.setProperty('--ui-control-active-bg', hexToRgba(controlActiveHex, isNight ? 0.94 : 0.97));
    root.setProperty('--ui-control-active-border', controlActiveBorder);
    root.setProperty('--ui-control-active-text', controlActiveText);
    root.setProperty('--ui-control-ring', hexToRgba(settings.uiTheme.interactive, isNight ? 0.48 : 0.38));
  }, [settings.uiTheme, effectiveTheme]);

  // Sync Tailwind v4 .dark class
  useEffect(() => {
    const apply = () => {
      const resolved = resolveEffectiveTheme(settings.theme);
      setEffectiveTheme(resolved);
      document.documentElement.classList.toggle('dark', resolved === 'night');
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) {
        metaTheme.setAttribute('content', resolved === 'night' ? '#0b1120' : '#f1f5f9');
      }
    };
    apply();

    if (settings.theme === 'auto' && typeof window !== 'undefined' && window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const handler = () => apply();
      mq.addEventListener('change', handler);
      const timer = window.setInterval(apply, 60000);
      return () => {
        mq.removeEventListener('change', handler);
        window.clearInterval(timer);
      };
    }
  }, [settings.theme]);

  const updateSettings = useCallback(
    (updater: (prev: AppSettings) => AppSettings) => {
      setSettings((prev) => updater(prev));
    },
    []
  );

  return { settings, effectiveTheme, updateSettings };
}
