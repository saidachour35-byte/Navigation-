import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  MapPin,
  Pause,
  Play,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { BBox, DownloadedRegionRecord, RegionProgress, SupportedLanguage } from '../types/navigation';
import type { LibrescootLiveRegion } from '../engines/storage/librescootCatalog';
import { formatBytes } from '../utils/geo';

export interface LibrescootMapsSectionProps {
  lang: SupportedLanguage;
  isOnline: boolean;
  regions: LibrescootLiveRegion[];
  releaseTag: string | null;
  loading: boolean;
  error: string | null;
  installed: DownloadedRegionRecord[];
  progressMap: Record<string, RegionProgress>;
  updatesMap: Record<string, { availableTag: string; availableDate: string; fileSizeBytes: number | null }>;
  onRefreshCatalog: () => void;
  onStartDownload: (region: LibrescootLiveRegion, isUpdate?: boolean) => void;
  onPauseDownload: (regionId: string) => void;
  onResumeDownload: (region: LibrescootLiveRegion) => void;
  onDeleteRegion: (regionId: string, assetName?: string | null) => void;
  onFlyToRegion: (bbox: BBox) => void;
}

function getLabels(lang: SupportedLanguage) {
  switch (lang) {
    case 'ar':
      return {
        title: 'خرائط Librescoot الأوفلاين (MBTiles)',
        subtitle: 'المصدر الموحد للخرائط الجاهزة من downloads.librescoot.org مع بحث عناوين مدمج',
        release: 'الإصدار',
        refresh: 'تحديث القائمة',
        loading: 'جارٍ تحميل قائمة خرائط Librescoot...',
        featured: 'المنطقة الرئيسية الموصى بها',
        germanyStates: 'ألمانيا — ولايات منفصلة (14 ملفاً + NRW = جميع الولايات الـ16)',
        fullCountries: 'الدول الكاملة المتاحة للتنزيل',
        regionalExtracts: 'مقتطفات إقليمية جزئية (ليست دولاً كاملة)',
        plannedUnavailable: 'مخطط لها / غير متوفرة حالياً على Librescoot',
        plannedHint: 'لا توجد لها ملفات MBTiles منشورة حالياً. ستظهر تلقائياً ضمن الدول المتاحة عند نشرها.',
        availableBadge: 'متاح',
        download: 'تنزيل',
        pause: 'إيقاف مؤقت',
        resume: 'متابعة',
        update: 'تحديث',
        delete: 'حذف',
        view: 'عرض',
        installed: 'مثبّت ومتحقق منه',
        updateAvailable: 'تحديث متاح',
        unavailable: 'غير متوفر حالياً',
        verifying: 'جارٍ التحقق من SHA-256 وSQLite والبلاطات...',
        paused: 'متوقف مؤقتاً',
        error: 'فشل التنزيل',
        offlineNote: 'غير متصل — الخرائط المثبّتة تعمل بالكامل بدون إنترنت.',
        routingNote: 'محرك التوجيه الأوفلاين وقاعدة بيانات الطرق الحالية تبقى كما هي.',
        serverCached: 'جاهز محلياً على الخادم',
        emptySection: 'لا توجد ملفات متاحة في هذا القسم حالياً.',
      };
    case 'tr':
      return {
        title: 'Librescoot Çevrimdışı Haritalar (MBTiles)',
        subtitle: 'downloads.librescoot.org için tek birleşik katalog — yerleşik adres arama dahil',
        release: 'Sürüm',
        refresh: 'Listeyi yenile',
        loading: 'Librescoot harita listesi yükleniyor...',
        featured: 'Önerilen ana bölge',
        germanyStates: 'Almanya — Ayrı Eyaletler (14 dosya + NRW = tüm 16 eyalet)',
        fullCountries: 'İndirilebilir tam ülkeler',
        regionalExtracts: 'Kısmi bölgesel çıkarımlar (tam ülke değildir)',
        plannedUnavailable: 'Planlanan / Librescoot üzerinde şu anda yok',
        plannedHint: 'Bu bölgeler için henüz yayınlanmış MBTiles dosyası yok. Yayınlandığında otomatik açılır.',
        availableBadge: 'Mevcut',
        download: 'İndir',
        pause: 'Duraklat',
        resume: 'Devam et',
        update: 'Güncelle',
        delete: 'Sil',
        view: 'Göster',
        installed: 'Yüklü ve doğrulandı',
        updateAvailable: 'Güncelleme var',
        unavailable: 'Şu anda mevcut değil',
        verifying: 'SHA-256, SQLite ve tile içeriği doğrulanıyor...',
        paused: 'Duraklatıldı',
        error: 'İndirme hatası',
        offlineNote: 'Çevrimdışı — yüklü haritalar internet olmadan çalışır.',
        routingNote: 'Mevcut çevrimdışı rota motoru ve yol veritabanı korunur.',
        serverCached: 'Sunucuda hazır',
        emptySection: 'Bu bölümde şu anda indirilebilir dosya yok.',
      };
    case 'de':
      return {
        title: 'Librescoot Offline-Karten (MBTiles)',
        subtitle: 'Einheitlicher Katalog von downloads.librescoot.org inkl. Adresssuche',
        release: 'Version',
        refresh: 'Liste aktualisieren',
        loading: 'Librescoot-Kartenliste wird geladen...',
        featured: 'Empfohlene Hauptregion',
        germanyStates: 'Deutschland — Einzelne Bundesländer (14 Dateien + NRW = alle 16)',
        fullCountries: 'Verfügbare vollständige Länder',
        regionalExtracts: 'Regionale Teilauszüge (keine ganzen Länder)',
        plannedUnavailable: 'Geplant / derzeit nicht bei Librescoot verfügbar',
        plannedHint: 'Für diese Gebiete existiert noch keine veröffentlichte MBTiles-Datei. Sobald verfügbar, erscheinen sie automatisch oben.',
        availableBadge: 'Verfügbar',
        download: 'Laden',
        pause: 'Pause',
        resume: 'Fortsetzen',
        update: 'Aktualisieren',
        delete: 'Löschen',
        view: 'Zeigen',
        installed: 'Installiert & geprüft',
        updateAvailable: 'Update verfügbar',
        unavailable: 'Derzeit nicht verfügbar',
        verifying: 'SHA-256, SQLite & Vector-Tiles werden geprüft...',
        paused: 'Pausiert',
        error: 'Fehler beim Download',
        offlineNote: 'Offline — installierte Karten funktionieren vollständig ohne Internet.',
        routingNote: 'Bestehende Offline-Routing-Engine bleibt unverändert erhalten.',
        serverCached: 'Auf Server zwischengespeichert',
        emptySection: 'Aktuell keine verfügbaren Dateien in diesem Bereich.',
      };
    default:
      return {
        title: 'Librescoot Offline Maps (MBTiles)',
        subtitle: 'Unified catalog from downloads.librescoot.org with built-in address search',
        release: 'Release',
        refresh: 'Refresh list',
        loading: 'Loading Librescoot catalog...',
        featured: 'Featured primary region',
        germanyStates: 'Germany — Separate States (14 files + NRW = all 16 states)',
        fullCountries: 'Available full countries',
        regionalExtracts: 'Regional extracts (NOT full countries)',
        plannedUnavailable: 'Planned / currently unavailable on Librescoot',
        plannedHint: 'No published MBTiles file exists for these regions yet. They will move to available countries automatically when published.',
        availableBadge: 'Available',
        download: 'Download',
        pause: 'Pause',
        resume: 'Resume',
        update: 'Update',
        delete: 'Delete',
        view: 'View',
        installed: 'Installed & verified',
        updateAvailable: 'Update available',
        unavailable: 'Currently unavailable',
        verifying: 'Verifying SHA-256, SQLite & vector tiles...',
        paused: 'Paused',
        error: 'Download failed',
        offlineNote: 'Offline — installed maps work completely without internet.',
        routingNote: 'Existing offline routing engine and road database remain unchanged.',
        serverCached: 'Ready on local server',
        emptySection: 'No downloadable files currently in this section.',
      };
  }
}

export function LibrescootMapsSection({
  lang,
  isOnline,
  regions,
  releaseTag,
  loading,
  error,
  installed,
  progressMap,
  updatesMap,
  onRefreshCatalog,
  onStartDownload,
  onPauseDownload,
  onResumeDownload,
  onDeleteRegion,
  onFlyToRegion,
}: LibrescootMapsSectionProps) {
  const [showGermanStates, setShowGermanStates] = useState(true);
  const [showRegional, setShowRegional] = useState(false);
  const [showPlanned, setShowPlanned] = useState(false);
  const labels = getLabels(lang);

  const installedById = new Map<string, DownloadedRegionRecord>();
  for (const rec of installed) {
    if (rec.sourceType === 'librescoot-mbtiles') {
      installedById.set(rec.id, rec);
    }
  }

  // Strictly separate groups based on verified `available` flag + explicit catalog `group`
  // so full countries, German states, regional extracts, and unavailable placeholders never mix.
  const featuredRegions = regions.filter((r) => r.available && r.group === 'featured');
  const deStates = regions.filter((r) => r.available && r.group === 'de-state');
  const fullCountries = regions.filter(
    (r) => r.available && (r.group === 'country' || r.group === 'planned')
  );
  const regionalExtracts = regions.filter((r) => r.available && r.group === 'regional');
  const plannedUnavailable = regions.filter((r) => !r.available);

  const renderCard = (region: LibrescootLiveRegion, highlight = false) => {
    const rec = installedById.get(region.id);
    const prog = progressMap[region.id];
    const upd = updatesMap[region.id];
    const isDownloading = prog?.status === 'downloading';
    const isVerifying = prog?.status === 'verifying';
    const isPaused = prog?.status === 'paused';
    const isError = prog?.status === 'error';
    const name = region.name[lang] || region.name.en;
    const sizeText =
      region.fileSizeBytes && region.fileSizeBytes > 0 ? formatBytes(region.fileSizeBytes) : null;

    if (!region.available) {
      return (
        <div
          key={region.id}
          className="rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-slate-100/70 dark:bg-slate-900/50 p-3 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-slate-700 dark:text-slate-300">{name}</span>
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 shrink-0">
              {labels.unavailable}
            </span>
          </div>
          {region.unavailableNote && (
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              {region.unavailableNote[lang] || region.unavailableNote.en}
            </p>
          )}
        </div>
      );
    }

    return (
      <div
        key={region.id}
        className={`rounded-xl border p-3 space-y-2 transition-colors ${
          highlight
            ? 'border-sky-300/90 dark:border-sky-700/80 bg-sky-50/60 dark:bg-sky-950/25'
            : 'border-slate-200/80 dark:border-slate-700/70 bg-white dark:bg-slate-900/70'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{name}</span>
              {rec && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  {labels.installed}
                </span>
              )}
              {upd && (
                <span className="text-[11px] font-medium text-sky-700 dark:text-sky-300">
                  {labels.updateAvailable}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-2 flex-wrap text-xs text-slate-500 dark:text-slate-400">
              {sizeText && <span>{sizeText}</span>}
              {region.assetName && (
                <span className="font-mono text-[11px] opacity-80 break-all">{region.assetName}</span>
              )}
              {region.cachedOnServer && (
                <span className="text-emerald-600 dark:text-emerald-400">{labels.serverCached}</span>
              )}
            </div>
            {rec?.searchIndexDetail && (
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {rec.searchIndexDetail}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isDownloading ? (
              <button
                type="button"
                onClick={() => onPauseDownload(region.id)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-amber-500 hover:bg-amber-600 text-white"
              >
                <Pause className="w-3.5 h-3.5" />
                {labels.pause}
              </button>
            ) : isPaused ? (
              <button
                type="button"
                onClick={() => onResumeDownload(region)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-700 text-white"
              >
                <Play className="w-3.5 h-3.5" />
                {labels.resume}
              </button>
            ) : isVerifying ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                {prog?.progress ?? 90}%
              </span>
            ) : rec ? (
              <>
                <button
                  type="button"
                  onClick={() => onFlyToRegion(rec.bbox)}
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                  title={labels.view}
                >
                  <MapPin className="w-3.5 h-3.5" />
                </button>
                {upd && (
                  <button
                    type="button"
                    onClick={() => onStartDownload(region, true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-700 text-white"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    {labels.update}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onDeleteRegion(region.id, region.assetName)}
                  className="p-1.5 rounded-lg border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  title={labels.delete}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => onStartDownload(region, false)}
                disabled={!isOnline && !region.cachedOnServer}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-white disabled:opacity-45"
                style={{ backgroundColor: 'var(--ui-interactive)' }}
              >
                <Download className="w-3.5 h-3.5" />
                {labels.download}
              </button>
            )}
          </div>
        </div>

        {(isDownloading || isVerifying || isPaused || isError) && prog && (
          <div className="space-y-1.5">
            <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  isError ? 'bg-rose-500' : isPaused ? 'bg-amber-500' : 'bg-sky-500'
                }`}
                style={{ width: `${Math.max(2, Math.min(100, prog.progress))}%` }}
              />
            </div>
            <div className="flex items-start justify-between gap-2 text-[11px]">
              <span
                className={`min-w-0 break-words whitespace-pre-wrap leading-relaxed ${
                  isError
                    ? 'text-rose-700 dark:text-rose-300 font-medium'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {isError
                  ? prog.error || labels.error
                  : isVerifying
                    ? prog.statusMessage || labels.verifying
                    : isPaused
                      ? `${labels.paused} · ${prog.statusMessage || ''}`
                      : prog.statusMessage || `${prog.progress}%`}
              </span>
              <span className="shrink-0 font-mono text-slate-500 dark:text-slate-400">
                {prog.progress}%
              </span>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="rounded-2xl border border-sky-200/80 dark:border-sky-800/60 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">{labels.title}</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{labels.subtitle}</p>
          {releaseTag && (
            <p className="text-[11px] font-mono text-sky-700 dark:text-sky-300 mt-1">
              {labels.release}: {releaseTag}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onRefreshCatalog}
          disabled={loading}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {labels.refresh}
        </button>
      </div>

      {!isOnline && (
        <div className="flex items-center gap-2 text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/50 rounded-lg px-3 py-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{labels.offlineNote}</span>
        </div>
      )}

      {error && (
        <div className="text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 rounded-lg px-3 py-2 break-words">
          {error}
        </div>
      )}

      {(() => {
        const pendingUpdates = Object.entries(updatesMap)
          .map(([rid, upd]) => {
            const region = regions.find((r) => r.id === rid);
            const rec = installedById.get(rid);
            if (!region || !rec) return null;
            return { region, rec, upd };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
        if (pendingUpdates.length === 0) return null;
        return (
          <div className="rounded-xl border border-amber-300 dark:border-amber-700/80 bg-amber-50/90 dark:bg-amber-950/35 p-3 space-y-2">
            <div className="text-xs font-bold text-amber-950 dark:text-amber-200 flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                {labels.updateAvailable} ({pendingUpdates.length})
              </span>
            </div>
            <div className="space-y-1.5">
              {pendingUpdates.map(({ region, rec, upd }) => (
                <div
                  key={region.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-white/90 dark:bg-slate-900/70 border border-amber-200/80 dark:border-amber-800/60 px-2.5 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {region.name[lang] || region.name.en}
                    </div>
                    <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400 break-all">
                      {region.assetName || rec.activeFileName || region.id}
                    </div>
                    <div className="text-[11px] text-amber-800 dark:text-amber-300">
                      {rec.version || '?'} → {upd.availableTag}
                      {upd.fileSizeBytes && upd.fileSizeBytes > 0 ? ` · ${formatBytes(upd.fileSizeBytes)}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onStartDownload(region, true)}
                    disabled={!isOnline}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-600 text-slate-950 disabled:opacity-45 shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    {labels.update}
                  </button>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {loading && regions.length === 0 ? (
        <p className="text-xs text-slate-500 dark:text-slate-400">{labels.loading}</p>
      ) : (
        <div className="space-y-4">
          {/* 1. Featured: NRW */}
          {featuredRegions.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-300">
                {labels.featured}
              </div>
              <div className="space-y-2">{featuredRegions.map((r) => renderCard(r, true))}</div>
            </div>
          )}

          {/* 2. Germany — Separate States (remaining 14 files) */}
          {deStates.length > 0 && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setShowGermanStates((v) => !v)}
                className="w-full flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                <span className="text-start">{labels.germanyStates}</span>
                {showGermanStates ? (
                  <ChevronUp className="w-4 h-4 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 shrink-0" />
                )}
              </button>
              {showGermanStates && (
                <div className="space-y-2">{deStates.map((r) => renderCard(r))}</div>
              )}
            </div>
          )}

          {/* 3. Available Full Countries (NL, BE, LU + any future published planned country) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
              <span>
                {labels.fullCountries} ({fullCountries.length})
              </span>
            </div>
            {fullCountries.length > 0 ? (
              <div className="space-y-2">{fullCountries.map((r) => renderCard(r))}</div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400">{labels.emptySection}</p>
            )}
          </div>

          {/* 4. Regional Extracts (explicitly NOT full countries) */}
          {regionalExtracts.length > 0 && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setShowRegional((v) => !v)}
                className="w-full flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                <span className="text-start">
                  {labels.regionalExtracts} ({regionalExtracts.length})
                </span>
                {showRegional ? (
                  <ChevronUp className="w-4 h-4 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 shrink-0" />
                )}
              </button>
              {showRegional && (
                <div className="space-y-2">{regionalExtracts.map((r) => renderCard(r))}</div>
              )}
            </div>
          )}

          {/* 5. Planned / Currently Unavailable (collapsed by default, never downloadable) */}
          {plannedUnavailable.length > 0 && (
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700/70 space-y-2">
              <button
                type="button"
                onClick={() => setShowPlanned((v) => !v)}
                className="w-full flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <span className="text-start">
                  {labels.plannedUnavailable} ({plannedUnavailable.length})
                </span>
                {showPlanned ? (
                  <ChevronUp className="w-4 h-4 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 shrink-0" />
                )}
              </button>
              {showPlanned && (
                <div className="space-y-2">
                  <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    {labels.plannedHint}
                  </p>
                  {plannedUnavailable.map((r) => renderCard(r))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <p className="text-[11px] text-slate-500 dark:text-slate-400">{labels.routingNote}</p>
    </section>
  );
}
