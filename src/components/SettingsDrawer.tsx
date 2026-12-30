import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bike,
  Car,
  CheckCircle2,
  ChevronRight,
  Footprints,
  Gauge,
  Globe,
  HardDrive,
  Info,
  Layers,
  Moon,
  Navigation,
  Palette,
  RotateCcw,
  Shield,
  Sliders,
  Sun,
  SunMoon,
  Volume2,
  X,
} from 'lucide-react';
import {
  AppSettings,
  MapVisualStyleId,
  PoiCategory,
  QualityTier,
  SupportedLanguage,
  ThemeMode,
  VehicleMode,
} from '../types/navigation';
import { LANGUAGE_NAMES, Translations } from '../i18n/translations';
import {
  DEFAULT_SETTINGS,
  DEFAULT_VISIBLE_POI_CATEGORIES,
  detectDeviceMemoryGB,
  resolveQualityTier,
  UI_THEME_PRESETS,
} from '../hooks/useSettings';
import { VoiceSettingsPanel } from './VoiceSettingsPanel';
import {
  getDefaultVoiceForLanguage,
  getVoicesForLanguage,
} from '../engines/voice/voiceSystem';
import { OFFICIAL_LOGO_URL } from './SplashScreen';
import { Vehicle3DPreview } from './Vehicle3DPreview';
import {
  VEHICLE_COLOR_SWATCHES,
  VEHICLE_ICON_CATALOG,
  VehiclePreviewIcon,
} from './VehicleIcons';

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  onUpdateSettings: (updater: (prev: AppSettings) => AppSettings) => void;
  onOpenRegions: () => void;
  availableUpdatesCount?: number;
  t: Translations;
  lang: SupportedLanguage;
}

type SettingsSectionId =
  | 'root'
  | 'language'
  | 'map-appearance'
  | 'app-colors'
  | 'display'
  | 'navigation'
  | 'route-preferences'
  | 'speed-limits'
  | 'vehicle'
  | 'privacy'
  | 'about';

const LANGUAGES: SupportedLanguage[] = ['ar', 'tr', 'de', 'en'];

const VEHICLES: { id: VehicleMode; icon: typeof Car }[] = [
  { id: 'car', icon: Car },
  { id: 'bicycle', icon: Bike },
  { id: 'pedestrian', icon: Footprints },
  { id: 'motorcycle', icon: Navigation },
];

const TOGGLEABLE_POI_CATEGORIES: PoiCategory[] = [
  'fuel',
  'supermarket',
  'restaurant',
  'cafe',
  'hospital',
  'pharmacy',
  'parking',
  'playground',
  'school',
  'hairdresser',
  'driving_school',
  'pedestrian',
  'shop',
  'hotel',
  'poi',
];

export function SettingsDrawer({
  open,
  onClose,
  settings,
  onUpdateSettings,
  onOpenRegions,
  availableUpdatesCount = 0,
  t,
  lang,
}: SettingsDrawerProps) {
  const [activeSection, setActiveSection] = useState<SettingsSectionId>('root');

  const detectedRamGB = detectDeviceMemoryGB();
  const resolvedQuality = resolveQualityTier(settings.map.qualityTier, settings.map.performanceMode);
  const isDarkUi =
    settings.theme === 'night' ||
    (settings.theme === 'auto' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);

  if (!open) return null;

  const isRtl = t.dir === 'rtl';
  const BackIcon = isRtl ? ArrowRight : ArrowLeft;
  const visiblePoiMap = {
    ...DEFAULT_VISIBLE_POI_CATEGORIES,
    ...(settings.map.visiblePoiCategories ?? {}),
  };

  const renderRootList = () => (
    <div className="space-y-2">
      {/* Offline Maps shortcut card */}
      <button
        type="button"
        onClick={() => {
          onClose();
          onOpenRegions();
        }}
        style={{ backgroundColor: 'var(--ui-interactive)' }}
        className="w-full min-h-[56px] px-4 rounded-2xl text-white font-bold text-base shadow-md flex items-center justify-between gap-3 hover:opacity-95 transition-opacity mb-4"
      >
        <div className="flex items-center gap-3 min-w-0">
          <HardDrive className="w-5 h-5 shrink-0" />
          <span className="truncate">{t.secOfflineMaps || 'Offline Maps & Regions'}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {availableUpdatesCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-xs font-bold font-data">
              {availableUpdatesCount}
            </span>
          )}
          <ChevronRight className={`w-5 h-5 ${isRtl ? 'rotate-180' : ''}`} />
        </div>
      </button>

      {[
        { id: 'language' as const, label: t.secLanguage || 'Language', icon: Globe },
        { id: 'map-appearance' as const, label: t.secMapAppearance || 'Map Appearance', icon: Layers },
        { id: 'app-colors' as const, label: t.secAppColors || 'App Colors', icon: Palette },
        { id: 'display' as const, label: t.secDisplay || 'Display & Quality', icon: SunMoon },
        { id: 'navigation' as const, label: t.secNavigation || 'Navigation & Voice', icon: Volume2 },
        { id: 'route-preferences' as const, label: t.secRoutePreferences || 'Route Preferences', icon: Navigation },
        { id: 'speed-limits' as const, label: t.secSpeedLimits || 'Speed Limits', icon: Gauge },
        { id: 'vehicle' as const, label: t.secVehicle || 'Vehicle & 3D Model', icon: Car },
        { id: 'privacy' as const, label: t.secPrivacy || 'Privacy & Permissions', icon: Shield },
        { id: 'about' as const, label: t.secAbout || 'About Achour Navigation', icon: Info },
      ].map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          onClick={() => setActiveSection(id)}
          className="w-full min-h-[52px] px-4 rounded-xl bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-700/70 flex items-center justify-between gap-3 text-start transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center text-white shrink-0"
              style={{ backgroundColor: 'var(--ui-interactive)' }}
            >
              <Icon className="w-4 h-4" />
            </div>
            <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm truncate">
              {label}
            </span>
          </div>
          <ChevronRight className={`w-4 h-4 text-slate-400 shrink-0 ${isRtl ? 'rotate-180' : ''}`} />
        </button>
      ))}
    </div>
  );

  const renderSectionHeader = (title: string) => (
    <div className="flex items-center gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
      <button
        type="button"
        onClick={() => setActiveSection('root')}
        className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors"
        aria-label="Back"
      >
        <BackIcon className="w-4 h-4" />
      </button>
      <h3 className="font-bold text-slate-900 dark:text-slate-100 text-base">{title}</h3>
    </div>
  );

  const basicVehicles = VEHICLE_ICON_CATALOG.filter((item) => item.group === 'basic');
  const carStyleVehicles = VEHICLE_ICON_CATALOG.filter((item) => item.group === 'car-style');

  const selectVehicleIcon = (id: typeof settings.vehicleIcon.iconId) => {
    onUpdateSettings((prev) => ({
      ...prev,
      vehicleIcon: {
        ...prev.vehicleIcon,
        iconId: id,
        // Keep autoMatchMode on only if user picks the matching non-car icon; otherwise allow free custom choice
        autoMatchMode:
          prev.routing.vehicle !== 'car' && id !== prev.routing.vehicle
            ? false
            : prev.vehicleIcon.autoMatchMode,
      },
    }));
  };

  const renderSectionContent = () => {
    switch (activeSection) {
      case 'language':
        return (
          <div className="space-y-5">
            {renderSectionHeader(t.secLanguage || 'Language')}
            <div className="space-y-2 pt-1">
              {LANGUAGES.map((code) => {
                const active = settings.language === code;
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() =>
                      onUpdateSettings((prev) => {
                        const langVoices = getVoicesForLanguage(code);
                        const keepsCurrent =
                          prev.voice.voiceName &&
                          langVoices.some((v) => v.id === prev.voice.voiceName);
                        return {
                          ...prev,
                          language: code,
                          voice: {
                            ...prev.voice,
                            language: code,
                            voiceLang: code,
                            voiceName: keepsCurrent
                              ? prev.voice.voiceName
                              : getDefaultVoiceForLanguage(code),
                          },
                        };
                      })
                    }
                    style={active ? { backgroundColor: 'var(--ui-interactive)' } : undefined}
                    className={`w-full min-h-[48px] px-4 rounded-xl flex items-center justify-between font-medium text-sm transition-all ${
                      active
                        ? 'text-white font-bold shadow-md'
                        : 'bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200/80 dark:border-slate-700/70'
                    }`}
                  >
                    <span>{LANGUAGE_NAMES[code]}</span>
                    <span className="text-xs uppercase px-2 py-0.5 rounded bg-black/20 font-mono">
                      {code}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        );

      case 'map-appearance':
        return (
          <div className="space-y-5">
            {renderSectionHeader(t.secMapAppearance || 'Map Appearance')}
            <div className="space-y-4 pt-1 text-sm">
              <div className="space-y-2">
                <label className="font-semibold text-xs text-slate-600 dark:text-slate-400">
                  {t.mapStyleLabel || 'Map Style'}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'photorealistic' as MapVisualStyleId, label: t.mapStylePhotorealistic || 'Photographic' },
                    { id: 'hybrid-3d' as MapVisualStyleId, label: t.mapStyleHybrid3D || '3D Vector' },
                    {
                      id: 'night-vision' as MapVisualStyleId,
                      label:
                        t.mapStyleNightVision ||
                        (lang === 'de'
                          ? 'Nachtsicht'
                          : lang === 'ar'
                            ? 'ليلي'
                            : lang === 'tr'
                              ? 'Gece Görüşü'
                              : 'Night Vision'),
                    },
                  ].map((style) => {
                    const active = settings.map.visualStyle === style.id;
                    return (
                      <button
                        key={style.id}
                        type="button"
                        onClick={() =>
                          onUpdateSettings((prev) => ({
                            ...prev,
                            map: { ...prev.map, visualStyle: style.id },
                          }))
                        }
                        style={active ? { backgroundColor: 'var(--ui-interactive)' } : undefined}
                        className={`min-h-[46px] px-3 rounded-xl font-medium text-xs text-center transition-all ${
                          active
                            ? 'text-white font-bold shadow-sm'
                            : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        {style.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="font-medium">{t.autoReroute || 'Automatic Rerouting'}</span>
                  <input
                    type="checkbox"
                    checked={settings.map.autoReroute}
                    onChange={(e) =>
                      onUpdateSettings((prev) => ({
                        ...prev,
                        map: { ...prev.map, autoReroute: e.target.checked },
                      }))
                    }
                    style={{ accentColor: 'var(--ui-interactive)' }}
                    className="w-5 h-5 rounded"
                  />
                </label>
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="font-medium">{t.buildings3D || 'Show 3D Buildings'}</span>
                  <input
                    type="checkbox"
                    checked={settings.map.show3DBuildings}
                    onChange={(e) =>
                      onUpdateSettings((prev) => ({
                        ...prev,
                        map: { ...prev.map, show3DBuildings: e.target.checked },
                      }))
                    }
                    style={{ accentColor: 'var(--ui-interactive)' }}
                    className="w-5 h-5 rounded"
                  />
                </label>
              </div>

              {/* Visible Map POI Categories */}
              <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="font-semibold text-xs text-slate-600 dark:text-slate-400">
                  {t.poiVisibilityLabel}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {TOGGLEABLE_POI_CATEGORIES.map((cat) => {
                    const enabled = visiblePoiMap[cat] !== false;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() =>
                          onUpdateSettings((prev) => ({
                            ...prev,
                            map: {
                              ...prev.map,
                              visiblePoiCategories: {
                                ...DEFAULT_VISIBLE_POI_CATEGORIES,
                                ...(prev.map.visiblePoiCategories ?? {}),
                                [cat]: !enabled,
                              },
                            },
                          }))
                        }
                        style={
                          enabled
                            ? {
                                backgroundColor: 'var(--ui-soft)',
                                borderColor: 'var(--ui-interactive)',
                                color: 'var(--ui-interactive)',
                              }
                            : undefined
                        }
                        className={`min-h-[34px] px-2.5 py-1 rounded-xl border text-xs font-semibold transition-colors ${
                          enabled
                            ? ''
                            : 'border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 opacity-70'
                        }`}
                      >
                        {t.categories[cat] || cat}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        );

      case 'app-colors':
        return (
          <div className="space-y-5">
            {renderSectionHeader(t.secAppColors || 'App Colors')}
            <div className="space-y-4 pt-1 text-sm">
              <div
                style={{
                  backgroundColor: 'var(--ui-soft)',
                  borderColor: 'var(--ui-soft-border)',
                }}
                className="rounded-xl border px-3 py-2 text-xs text-slate-700 dark:text-slate-200 leading-snug"
              >
                {t.appearanceIndependentNote}
              </div>

              <div className="space-y-2">
                <label className="font-semibold text-xs text-slate-600 dark:text-slate-400">
                  {t.uiPresetsLabel || 'UI Color Palette'}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {UI_THEME_PRESETS.map((preset) => {
                    const active =
                      settings.uiTheme.presetId === preset.id ||
                      (settings.uiTheme.primary.toLowerCase() === preset.colors.primary.toLowerCase() &&
                        settings.uiTheme.interactive.toLowerCase() === preset.colors.interactive.toLowerCase());
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          onUpdateSettings((prev) => ({
                            ...prev,
                            uiTheme: {
                              presetId: preset.id,
                              ...preset.colors,
                            },
                          }))
                        }
                        style={
                          active
                            ? {
                                borderColor: 'var(--ui-interactive)',
                                backgroundColor: 'var(--ui-soft)',
                              }
                            : undefined
                        }
                        className={`min-h-[48px] px-3 py-2 rounded-xl flex items-center justify-between border transition-all ${
                          active
                            ? 'shadow-sm'
                            : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="flex -space-x-1 shrink-0">
                            <span
                              className="w-4 h-4 rounded-full border border-white/80 shadow-sm"
                              style={{ backgroundColor: preset.colors.primary }}
                            />
                            <span
                              className="w-4 h-4 rounded-full border border-white/80 shadow-sm"
                              style={{ backgroundColor: preset.colors.interactive }}
                            />
                            <span
                              className="w-4 h-4 rounded-full border border-white/80 shadow-sm"
                              style={{ backgroundColor: preset.colors.route }}
                            />
                          </div>
                          <span className="font-semibold text-xs text-slate-900 dark:text-slate-100 truncate">
                            {preset.label}
                          </span>
                        </div>
                        {active && (
                          <CheckCircle2
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: 'var(--ui-interactive)' }}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Custom Fine-Grained Color Pickers */}
              <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                <div className="grid grid-cols-2 gap-2.5">
                  {(
                    [
                      { key: 'primary', label: t.primaryColorLabel },
                      { key: 'interactive', label: t.interactiveColorLabel },
                      { key: 'route', label: t.routeColorLabel },
                      { key: 'surface', label: t.surfaceColorLabel },
                    ] as const
                  ).map((item) => (
                    <label
                      key={item.key}
                      className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 cursor-pointer"
                    >
                      <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 leading-tight">
                        {item.label}
                      </span>
                      <input
                        type="color"
                        value={settings.uiTheme[item.key]}
                        onChange={(e) => {
                          const val = e.target.value;
                          onUpdateSettings((prev) => ({
                            ...prev,
                            uiTheme: {
                              ...prev.uiTheme,
                              presetId: 'custom',
                              [item.key]: val,
                            },
                          }));
                        }}
                        className="w-8 h-8 rounded-lg border-0 bg-transparent cursor-pointer shrink-0 p-0"
                      />
                    </label>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings((prev) => ({
                      ...prev,
                      uiTheme: { ...DEFAULT_SETTINGS.uiTheme },
                    }))
                  }
                  className="w-full min-h-[42px] px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{t.resetColorsLabel}</span>
                </button>
              </div>
            </div>
          </div>
        );

      case 'display':
        return (
          <div className="space-y-5">
            {renderSectionHeader(t.secDisplay || 'Display & Quality')}
            <div className="space-y-4 pt-1 text-sm">
              <div className="space-y-2">
                <label className="font-semibold text-xs text-slate-600 dark:text-slate-400">
                  {t.themeSetting || 'Theme Mode'}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'night' as ThemeMode, label: t.themeNight || 'Night', icon: Moon },
                    { id: 'day' as ThemeMode, label: t.themeDay || 'Day', icon: Sun },
                    { id: 'auto' as ThemeMode, label: 'Auto', icon: SunMoon },
                  ].map((m) => {
                    const Icon = m.icon;
                    const active = settings.theme === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() =>
                          onUpdateSettings((prev) => ({
                            ...prev,
                            theme: m.id,
                          }))
                        }
                        style={active ? { backgroundColor: 'var(--ui-interactive)' } : undefined}
                        className={`min-h-[44px] px-3 rounded-xl font-medium text-xs flex items-center justify-center gap-1.5 ${
                          active
                            ? 'text-white font-bold shadow-sm'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{m.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <label className="font-semibold text-xs text-slate-600 dark:text-slate-400">
                  {t.qualityTierLabel || 'Rendering Quality Tier'}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'auto' as QualityTier, label: t.qualityAuto || 'Auto' },
                    { id: 'balanced' as QualityTier, label: t.qualityBalanced || 'Balanced' },
                    { id: 'ultra' as QualityTier, label: t.qualityUltra || 'Ultra 3D' },
                  ].map((q) => {
                    const active = settings.map.qualityTier === q.id;
                    return (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() =>
                          onUpdateSettings((prev) => ({
                            ...prev,
                            map: { ...prev.map, qualityTier: q.id },
                          }))
                        }
                        style={active ? { backgroundColor: 'var(--ui-interactive)' } : undefined}
                        className={`min-h-[44px] px-3 rounded-xl text-center font-medium text-xs ${
                          active
                            ? 'text-white font-bold shadow-sm'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        {q.label}
                      </button>
                    );
                  })}
                </div>
                {detectedRamGB !== null && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {t.qualityDetectedNote || 'Detected RAM'}: ~{detectedRamGB} GB (Active: {resolvedQuality})
                  </p>
                )}
              </div>
            </div>
          </div>
        );

      case 'navigation':
        return (
          <div className="space-y-5">
            {renderSectionHeader(t.secNavigation || 'Navigation & Voice')}
            <VoiceSettingsPanel
              settings={settings}
              onUpdateSettings={onUpdateSettings}
              lang={lang}
            />
          </div>
        );

      case 'route-preferences':
        return (
          <div className="space-y-5">
            {renderSectionHeader(t.secRoutePreferences || 'Route Preferences')}
            <div className="space-y-4 pt-1 text-sm">
              <div className="space-y-2">
                <label className="font-semibold">{t.vehicleMode || 'Travel Mode'}</label>
                <div className="grid grid-cols-2 gap-2">
                  {VEHICLES.map(({ id, icon: Icon }) => {
                    const active = settings.routing.vehicle === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() =>
                          onUpdateSettings((prev) => ({
                            ...prev,
                            routing: { ...prev.routing, vehicle: id },
                          }))
                        }
                        style={active ? { backgroundColor: 'var(--ui-interactive)' } : undefined}
                        className={`min-h-[46px] px-3 rounded-xl font-medium text-xs flex items-center gap-2 ${
                          active
                            ? 'text-white font-bold shadow-sm'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className="truncate">{t.vehicleNames?.[id] || id}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="font-medium">{t.avoidTolls || 'Avoid Tolls'}</span>
                  <input
                    type="checkbox"
                    checked={settings.routing.avoidTolls}
                    onChange={(e) =>
                      onUpdateSettings((prev) => ({
                        ...prev,
                        routing: { ...prev.routing, avoidTolls: e.target.checked },
                      }))
                    }
                    style={{ accentColor: 'var(--ui-interactive)' }}
                    className="w-5 h-5 rounded"
                  />
                </label>
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="font-medium">{t.avoidFerries || 'Avoid Ferries'}</span>
                  <input
                    type="checkbox"
                    checked={settings.routing.avoidFerries}
                    onChange={(e) =>
                      onUpdateSettings((prev) => ({
                        ...prev,
                        routing: { ...prev.routing, avoidFerries: e.target.checked },
                      }))
                    }
                    style={{ accentColor: 'var(--ui-interactive)' }}
                    className="w-5 h-5 rounded"
                  />
                </label>
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="font-medium">{t.avoidUnpaved || 'Avoid Unpaved Roads'}</span>
                  <input
                    type="checkbox"
                    checked={settings.routing.avoidUnpaved}
                    onChange={(e) =>
                      onUpdateSettings((prev) => ({
                        ...prev,
                        routing: { ...prev.routing, avoidUnpaved: e.target.checked },
                      }))
                    }
                    style={{ accentColor: 'var(--ui-interactive)' }}
                    className="w-5 h-5 rounded"
                  />
                </label>
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="font-medium">{t.avoidMotorways || 'Avoid Motorways'}</span>
                  <input
                    type="checkbox"
                    checked={settings.routing.avoidMotorways}
                    onChange={(e) =>
                      onUpdateSettings((prev) => ({
                        ...prev,
                        routing: { ...prev.routing, avoidMotorways: e.target.checked },
                      }))
                    }
                    style={{ accentColor: 'var(--ui-interactive)' }}
                    className="w-5 h-5 rounded"
                  />
                </label>
              </div>
            </div>
          </div>
        );

      case 'speed-limits':
        return (
          <div className="space-y-5">
            {renderSectionHeader(t.secSpeedLimits || 'Speed Limits')}
            <div className="space-y-4 pt-1 text-sm">
              <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-4 border border-slate-200/80 dark:border-slate-700/70 space-y-3">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-full bg-white text-slate-950 border-4 border-red-600 shadow-md flex items-center justify-center font-data text-lg font-bold">
                    120
                  </div>
                  <div>
                    <div className="font-bold text-slate-900 dark:text-slate-100">
                      {t.speedLimitKindSign || 'Legal Speed Limit Signs'}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t.realDataBadge || 'OSM maxspeed & Valhalla integration'}
                    </div>
                  </div>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {t.speedLimitNoDataNote || 'Displays real legal speed limit signs automatically based on your GPS position and road attributes.'}
                </p>
              </div>
            </div>
          </div>
        );

      case 'vehicle':
        return (
          <div className="space-y-5">
            {renderSectionHeader(t.secVehicle || 'Vehicle & 3D Model')}
            <div className="space-y-5 pt-1 text-sm">
              <Vehicle3DPreview
                iconId={settings.vehicleIcon.iconId}
                color={settings.vehicleIcon.color}
                isDark={isDarkUi}
                dragHint={t.vehicle3DDragHint || 'Drag to rotate 3D view'}
              />

              {/* Group 1: Car Body Styles (shown first so user immediately sees all restored cars) */}
              <div className="space-y-2">
                <label className="font-semibold text-xs text-slate-600 dark:text-slate-400">
                  {t.carStylesGroup || 'Car Body Styles'}
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {carStyleVehicles.map((item) => {
                    const active = settings.vehicleIcon.iconId === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => selectVehicleIcon(item.id)}
                        style={
                          active
                            ? {
                                borderColor: 'var(--ui-interactive)',
                                backgroundColor: 'var(--ui-soft)',
                              }
                            : undefined
                        }
                        className={`min-h-[68px] p-2.5 rounded-xl flex flex-col items-center justify-center gap-1 border transition-all ${
                          active
                            ? 'shadow-sm'
                            : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <VehiclePreviewIcon
                          iconId={item.id}
                          color={settings.vehicleIcon.color}
                          size={32}
                        />
                        <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate w-full text-center">
                          {item.label[lang] || item.label.en}
                        </span>
                        {item.subtitle && (
                          <span className="text-[10px] text-slate-500 dark:text-slate-400 truncate w-full text-center">
                            {item.subtitle[lang] || item.subtitle.en}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Group 2: Basic Navigation Markers & Other Vehicles */}
              <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <label className="font-semibold text-xs text-slate-600 dark:text-slate-400">
                  {t.basicIconsGroup || 'Basic Navigation Markers'}
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {basicVehicles.map((item) => {
                    const active = settings.vehicleIcon.iconId === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => selectVehicleIcon(item.id)}
                        style={
                          active
                            ? {
                                borderColor: 'var(--ui-interactive)',
                                backgroundColor: 'var(--ui-soft)',
                              }
                            : undefined
                        }
                        className={`min-h-[60px] p-2 rounded-xl flex flex-col items-center justify-center gap-1 border transition-all ${
                          active
                            ? 'shadow-sm'
                            : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <VehiclePreviewIcon
                          iconId={item.id}
                          color={settings.vehicleIcon.color}
                          size={28}
                        />
                        <span className="text-[10px] font-medium text-slate-700 dark:text-slate-300 truncate w-full text-center">
                          {item.label[lang] || item.label.en}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Vehicle Paint Color Swatches + Custom Color Picker */}
              <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <label className="font-semibold text-xs text-slate-600 dark:text-slate-400">
                  {t.vehicleColorLabel || 'Vehicle Paint Color'}
                </label>
                <div className="flex flex-wrap items-center gap-2.5">
                  {VEHICLE_COLOR_SWATCHES.map((swatch) => {
                    const selected =
                      settings.vehicleIcon.color.toLowerCase() === swatch.hex.toLowerCase();
                    return (
                      <button
                        key={swatch.id}
                        type="button"
                        onClick={() =>
                          onUpdateSettings((prev) => ({
                            ...prev,
                            vehicleIcon: {
                              ...prev.vehicleIcon,
                              color: swatch.hex,
                            },
                          }))
                        }
                        style={{
                          backgroundColor: swatch.hex,
                          boxShadow: selected ? '0 0 0 2px #fff, 0 0 0 4px var(--ui-interactive)' : undefined,
                        }}
                        className={`w-8 h-8 rounded-full border border-slate-300/60 dark:border-slate-600/60 transition-transform ${
                          selected ? 'scale-110' : 'hover:scale-105'
                        }`}
                        aria-label={swatch.id}
                      />
                    );
                  })}
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 cursor-pointer text-[11px] font-medium text-slate-700 dark:text-slate-200">
                    <input
                      type="color"
                      value={settings.vehicleIcon.color}
                      onChange={(e) => {
                        const hex = e.target.value;
                        onUpdateSettings((prev) => ({
                          ...prev,
                          vehicleIcon: {
                            ...prev.vehicleIcon,
                            color: hex,
                          },
                        }));
                      }}
                      className="w-5 h-5 rounded-full border-0 bg-transparent cursor-pointer p-0"
                    />
                    <span>{t.customColorLabel}</span>
                  </label>
                </div>
              </div>

              {/* Explicit Auto-Match Mode Toggle */}
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="font-semibold text-xs text-slate-900 dark:text-slate-100">
                      {t.autoMatchModeLabel}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                      {t.autoMatchModeHint}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.vehicleIcon.autoMatchMode}
                    onChange={(e) =>
                      onUpdateSettings((prev) => ({
                        ...prev,
                        vehicleIcon: {
                          ...prev.vehicleIcon,
                          autoMatchMode: e.target.checked,
                        },
                      }))
                    }
                    style={{ accentColor: 'var(--ui-interactive)' }}
                    className="w-5 h-5 rounded shrink-0 mt-0.5"
                  />
                </label>
              </div>
            </div>
          </div>
        );

      case 'privacy':
        return (
          <div className="space-y-5">
            {renderSectionHeader(t.secPrivacy || 'Privacy & Permissions')}
            <div className="space-y-4 pt-1 text-sm">
              <div className="p-4 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2">
                <div className="font-bold text-slate-900 dark:text-slate-100">
                  Location & GPS Privacy
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  Your GPS location is processed entirely on your device for turn-by-turn navigation and is never uploaded or tracked on any external servers.
                </p>
              </div>
            </div>
          </div>
        );

      case 'about':
        return (
          <div className="space-y-5">
            {renderSectionHeader(t.secAbout || 'About Achour Navigation')}
            <div className="space-y-4 pt-1 text-center">
              <div className="flex justify-center pt-2">
                <img
                  src={OFFICIAL_LOGO_URL}
                  alt="Achour Navigation Logo"
                  style={{ borderColor: 'var(--ui-soft-border)' }}
                  className="w-20 h-20 rounded-2xl shadow-xl object-cover border"
                />
              </div>
              <div className="space-y-1">
                <h4 className="font-black text-lg text-slate-900 dark:text-slate-100">
                  Achour Navigation 3D
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Version 4.8.2 · High-Performance Offline 3D Navigation
                </p>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed px-4">
                Professional offline-first vector map navigation engine featuring 3D buildings, photorealistic aerial textures, speed limit alerts, and advanced routing.
              </p>
            </div>
          </div>
        );

      case 'root':
      default:
        return renderRootList();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-200">
      <div
        dir={t.dir}
        className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
      >
        {/* Header */}
        <div className="p-4 px-6 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50/80 dark:bg-slate-900/90">
          <div className="flex items-center gap-2.5">
            <div
              className="w-8 h-8 rounded-xl flex items-center justify-center text-white shadow"
              style={{ backgroundColor: 'var(--ui-interactive)' }}
            >
              <Sliders className="w-4 h-4" />
            </div>
            <h2 className="font-bold text-slate-900 dark:text-slate-100 text-base">
              {t.settingsTitle || 'Settings'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content body */}
        <div className="flex-1 overflow-y-auto p-6">{renderSectionContent()}</div>
      </div>
    </div>
  );
}
