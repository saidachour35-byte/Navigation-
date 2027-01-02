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
        subtitle: 'ملفات جاهزة من downloads.librescoot.org مع بحث عناوين مدمج',
        release: 'الإصدار',
        refresh: 'تحديث القائمة',
        loading: 'جارٍ تحميل قائمة خرائط Librescoot...',
        featured: 'المنطقة الرئيسية الموصى بها',
        germanyStates: 'ألمانيا — جميع الولايات (16 ولاية في 15 ملفاً)',
        netherlandsAndTurkey: 'هولندا وتركيا',
        otherEurope: 'مناطق أوروبية أخرى متاحة',
        download: 'تنزيل',
        pause: 'إيقاف مؤقت',
        resume: 'متابعة',
        update: 'تحديث',
        delete: 'حذف',
        view: 'عرض',
        installed: 'مثبّت ومتحقق منه',
        updateAvailable: 'تحديث متاح',
        unavailable: 'غير متوفر حالياً',
        verifying: 'جارٍ التحقق من SHA-256 وSQLite...',
        paused: 'متوقف مؤقتاً',
        error: 'فشل التنزيل',
        offlineNote: 'غير متصل — الخرائط المثبّتة تعمل بالكامل بدون إنترنت.',
        routingNote: 'محرك التوجيه الأوفلاين وقاعدة بيانات الطرق الحالية تبقى كما هي.',
        serverCached: 'جاهز محلياً على الخادم',
      };
    case 'tr':
      return {
        title: 'Librescoot Çevrimdışı Haritalar (MBTiles)',
        subtitle: 'downloads.librescoot.org hazır dosyaları — yerleşik adres arama dahil',
        release: 'Sürüm',
        refresh: 'Listeyi yenile',
        loading: 'Librescoot harita listesi yükleniyor...',
        featured: 'Önerilen ana bölge',
        germanyStates: 'Almanya — Tüm Eyaletler (15 dosyada 16 eyalet)',
        netherlandsAndTurkey: 'Hollanda ve Türkiye',
        otherEurope: 'Diğer Avrupa bölgeleri',
        download: 'İndir',
        pause: 'Duraklat',
        resume: 'Devam et',
        update: 'Güncelle',
        delete: 'Sil',
        view: 'Göster',
        installed: 'Yüklü ve doğrulandı',
        updateAvailable: 'Güncelleme var',
        unavailable: 'Şu anda mevcut değil',
        verifying: 'SHA-256 ve SQLite doğrulanıyor...',
        paused: 'Duraklatıldı',
        error: 'İndirme hatası',
        offlineNote: 'Çevrimdışı — yüklü haritalar internet olmadan çalışır.',
        routingNote: 'Mevcut çevrimdışı rota motoru ve yol veritabanı korunur.',
        serverCached: 'Sunucuda hazır',
      };
    case 'de':
      return {
        title: 'Librescoot Offline-Karten (MBTiles)',
        subtitle: 'Fertige Pakete von downloads.librescoot.org inkl. Adresssuche',
        release: 'Version',
        refresh: 'Liste aktualisieren',
        loading: 'Librescoot-Kartenliste wird geladen...',
        featured: 'Empfohlene Hauptregion',
        germanyStates: 'Deutschland — Alle Bundesländer (15 Dateien)',
        netherlandsAndTurkey: 'Niederlande & Türkei',
        otherEurope: 'Weitere europäische Regionen',
        download: 'Laden',
        pause: 'Pause',
        resume: 'Fortsetzen',
        update: 'Aktualisieren',
        delete: 'Löschen',
        view: 'Zeigen',
        installed: 'Installiert & geprüft',
        updateAvailable: 'Update verfügbar',
        unavailable: 'Derzeit nicht verfügbar',
        verifying: 'SHA-256 & SQLite werden geprüft...',
        paused: 'Pausiert',
        error: 'Fehler beim Download',
        offlineNote: 'Offline — installierte Karten funktionieren vollständig ohne Internet.',
        routingNote: 'Bestehende Offline-Routing-Engine bleibt unverändert erhalten.',
        serverCached: 'Auf Server zwischengespeichert',
      };
    default:
      return {
        title: 'Librescoot Offline Maps (MBTiles)',
        subtitle: 'Ready-made files from downloads.librescoot.org with built-in address search',
        release: 'Release',
        refresh: 'Refresh list',
        loading: 'Loading Librescoot catalog...',
        featured: 'Featured primary region',
        germanyStates: 'Germany — All States (16 states in 15 files)',
        netherlandsAndTurkey: 'Netherlands & Turkey',
        otherEurope: 'Other available European regions',
        download: 'Download',
        pause: 'Pause',
        resume: 'Resume',
        update: 'Update',
        delete: 'Delete',
        view: 'View',
        installed: 'Installed & verified',
        updateAvailable: 'Update available',
        unavailable: 'Currently unavailable',
        verifying: 'Verifying SHA-256 & SQLite...',
        paused: 'Paused',
        error: 'Download failed',
        offlineNote: 'Offline — installed maps work completely without internet.',
        routingNote: 'Existing offline routing engine and road database remain unchanged.',
        serverCached: 'Ready on local server',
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
  const [showOtherEu, setShowOtherEu] = useState(false);
  const [showGermanStates, setShowGermanStates] = useState(true);
  const labels = getLabels(lang);

  const installedById = new Map<string, DownloadedRegionRecord>();
  for (const rec of installed) {
    if (rec.sourceType === 'librescoot-mbtiles') {
      installedById.set(rec.id, rec);
    }
  }

  const featuredNrw = regions.find((r) => r.id === 'ls-de-nw') ?? null;
  const deFullNote = regions.find((r) => r.id === 'ls-de-full') ?? null;
  const deStates = regions.filter((r) => r.countryCode === 'DE' && r.tier === 'state' && r.id !== 'ls-de-nw');
  const nlAndTr = regions.filter((r) => r.id === 'ls-nl-full' || r.id === 'ls-tr-full');
  const otherEu = regions.filter(
    (r) => r.countryCode !== 'DE' && r.id !== 'ls-nl-full' && r.id !== 'ls-tr-full'
  );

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
          className="rounded-xl border border-amber-200/80 dark:border-amber-800/50 bg-amber-50/70 dark:bg-amber-950/25 p-3 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-slate-900 dark:text-slate-100">{name}</span>
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300">
              {labels.unavailable}
            </span>
          </div>
          {region.unavailableNote && (
            <p className="text-xs leading-relaxed text-amber-900/80 dark:text-amber-200/80">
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
              {region.assetName && <span className="font-mono text-[11px] opacity-80">{region.assetName}</span>}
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
          <div className="space-y-1">
            <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  isError ? 'bg-rose-500' : isPaused ? 'bg-amber-500' : 'bg-sky-500'
                }`}
                style={{ width: `${Math.max(2, Math.min(100, prog.progress))}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                {isError
                  ? prog.error || labels.error
                  : isVerifying
                    ? prog.statusMessage || labels.verifying
                    : isPaused
                      ? `${labels.paused} · ${prog.statusMessage || ''}`
                      : prog.statusMessage || `${prog.progress}%`}
              </span>
              <span>{prog.progress}%</span>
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
        <div className="text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 rounded-lg px-3 py-2">
          {error}
        </div>
      )}

      {loading && regions.length === 0 ? (
        <p className="text-xs text-slate-500 dark:text-slate-400">{labels.loading}</p>
      ) : (
        <div className="space-y-4">
          {featuredNrw && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-300">
                {labels.featured}
              </div>
              {renderCard(featuredNrw, true)}
            </div>
          )}

          <div className="space-y-2">
            <button
              type="button"
              onClick={() => setShowGermanStates((v) => !v)}
              className="w-full flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              <span>{labels.germanyStates}</span>
              {showGermanStates ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {showGermanStates && (
              <div className="space-y-2">
                {deFullNote && !deFullNote.available && renderCard(deFullNote)}
                {deStates.map((r) => renderCard(r))}
              </div>
            )}
          </div>

          {nlAndTr.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                {labels.netherlandsAndTurkey}
              </div>
              <div className="space-y-2">{nlAndTr.map((r) => renderCard(r))}</div>
            </div>
          )}

          {otherEu.length > 0 && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setShowOtherEu((v) => !v)}
                className="w-full flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                <span>
                  {labels.otherEurope} ({otherEu.length})
                </span>
                {showOtherEu ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {showOtherEu && <div className="space-y-2">{otherEu.map((r) => renderCard(r))}</div>}
            </div>
          )}
        </div>
      )}

      <p className="text-[11px] text-slate-500 dark:text-slate-400">{labels.routingNote}</p>
    </section>
  );
}
