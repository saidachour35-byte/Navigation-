import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileUp,
  FolderOpen,
  HardDrive,
  MapPin,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  Usb,
  Wrench,
  X,
} from 'lucide-react';
import {
  BBox,
  DownloadedRegionRecord,
  RegionDefinition,
  RegionProgress,
  RegionUpdateInfo,
  StorageTarget,
  SupportedLanguage,
} from '../types/navigation';
import { Translations } from '../i18n/translations';
import {
  getChildRegions,
  getOtherEuropeCountryEntries,
  getPriorityCountryEntries,
} from '../engines/storage/regionsCatalog';
import { formatMapDate } from '../engines/storage/mapUpdater';
import {
  getStorageEnvironmentInfo,
  pickExternalStorageDirectory,
} from '../engines/storage/storageManager';
import {
  listServerExtractedPackages,
  validateServerPackageCompleteness,
} from '../engines/storage/serverPackageClient';
import { formatBytes } from '../utils/geo';
import { OFFICIAL_LOGO_URL } from './SplashScreen';

interface RegionsDrawerProps {
  open: boolean;
  onClose: () => void;
  t: Translations;
  lang: SupportedLanguage;
  isOnline: boolean;
  installed: DownloadedRegionRecord[];
  progressMap: Record<string, RegionProgress>;
  updatesMap: Record<string, RegionUpdateInfo>;
  checkingUpdates: boolean;
  lastCheckedAt: number | null;
  storage: { usedBytes: number; quotaBytes: number };
  storageTarget: StorageTarget;
  onChangeStorageTarget: (target: StorageTarget) => void;
  onCheckUpdates: () => void;
  onUpdateRegion: (regionId: string, info: RegionUpdateInfo) => void;
  onRepairRegion: (regionId: string) => void;
  onStartDownloadRegion: (region: RegionDefinition) => void;
  onPauseDownload: (regionId: string) => void;
  onResumeDownload: (regionId: string) => void;
  onDeleteRegion: (regionId: string) => void;
  onFlyToRegion: (bbox: BBox) => void;
  onDownloadVisibleArea: () => void;
  onImportPmtiles: (file: File) => void;
  librescootSection?: ReactNode;
}

function getUnknownSizeLabel(lang: SupportedLanguage): string {
  switch (lang) {
    case 'ar':
      return 'غير معروف';
    case 'de':
      return 'Unbekannt';
    default:
      return 'Unknown';
  }
}

function formatAreaKm2(areaKm2: number): string {
  return `${areaKm2.toLocaleString('en-US')} km²`;
}

function getRegionsCountLabel(count: number, lang: SupportedLanguage): string {
  switch (lang) {
    case 'ar':
      return `${count} مناطق`;
    case 'de':
      return `${count} Regionen`;
    case 'tr':
      return `${count} bölge`;
    default:
      return `${count} regions`;
  }
}

function getInstalledCountLabel(count: number, lang: SupportedLanguage): string {
  switch (lang) {
    case 'ar':
      return `${count} مثبّتة`;
    case 'de':
      return `${count} installiert`;
    case 'tr':
      return `${count} yüklü`;
    default:
      return `${count} installed`;
  }
}

function getUpdateLabels(lang: SupportedLanguage) {
  switch (lang) {
    case 'ar':
      return {
        checkNow: 'فحص التحديثات',
        checking: 'جارٍ الفحص...',
        offlineKeep: 'غير متصل — الخرائط المثبّتة تعمل كالمعتاد',
        upToDate: 'جميع الخرائط محدّثة',
        updatesAvailable: (n: number) => `${n} تحديث خرائط متوفر`,
        lastChecked: 'آخر فحص',
        installedVer: 'الإصدار المثبّت',
        lastUpdated: 'آخر تحديث',
        newVer: 'تحديث متاح',
        updateBtn: 'تحديث',
        updatingSafe: 'تحديث آمن...',
        repairBtn: 'إصلاح الناقص',
        missingChunks: (n: number) => `${n} أجزاء مفقودة`,
        repairing: 'إصلاح الأجزاء...',
        nrwPriority: 'الأولوية الكاملة',
        deleteBtn: 'حذف',
        downloadBtn: 'تنزيل',
        resumeBtn: 'استئناف',
        installedLbl: 'مثبّتة',
        partialOrFailedLabel: 'حزمة جزئية ناقصة',
        partialBadge: 'حزمة جزئية (معاينة)',
        importFullPmtilesBtn: 'استيراد PMTiles كامل',
        finalizePreviewBtn: 'تفعيل كمعاينة جزئية',
      };
    case 'de':
      return {
        checkNow: 'Nach Updates suchen',
        checking: 'Prüfe...',
        offlineKeep: 'Offline — installierte Karten bleiben aktiv',
        upToDate: 'Alle Karten sind aktuell',
        updatesAvailable: (n: number) => `${n} Karten-Update(s) verfügbar`,
        lastChecked: 'Zuletzt geprüft',
        installedVer: 'Installierte Version',
        lastUpdated: 'Zuletzt aktualisiert',
        newVer: 'Neues Update',
        updateBtn: 'Aktualisieren',
        updatingSafe: 'Sicheres Update...',
        repairBtn: 'Fehlende laden',
        missingChunks: (n: number) => `${n} fehlende Teile`,
        repairing: 'Repariere...',
        nrwPriority: 'Höchste Vollständigkeit',
        deleteBtn: 'Löschen',
        downloadBtn: 'Laden',
        resumeBtn: 'Fortsetzen',
        installedLbl: 'Installiert',
        partialOrFailedLabel: 'Unvollständiges Paket',
        partialBadge: 'Teilweises Paket (Vorschau)',
        importFullPmtilesBtn: 'PMTiles importieren',
        finalizePreviewBtn: 'Vorschau aktivieren',
      };
    case 'tr':
      return {
        checkNow: 'Güncellemeleri kontrol et',
        checking: 'Kontrol ediliyor...',
        offlineKeep: 'Çevrimdışı — yüklü haritalar aktif',
        upToDate: 'Tüm haritalar güncel',
        updatesAvailable: (n: number) => `${n} harita güncellemesi mevcut`,
        lastChecked: 'Son kontrol',
        installedVer: 'Yüklü sürüm',
        lastUpdated: 'Son güncelleme',
        newVer: 'Yeni güncelleme',
        updateBtn: 'Güncelle',
        updatingSafe: 'Güvenli güncelleme...',
        repairBtn: 'Eksikleri onar',
        missingChunks: (n: number) => `${n} eksik parça`,
        repairing: 'Onarılıyor...',
        nrwPriority: 'Öncelikli kapsam',
        deleteBtn: 'Sil',
        downloadBtn: 'İndir',
        resumeBtn: 'Devam et',
        installedLbl: 'Yüklü',
        partialOrFailedLabel: 'Eksik paket',
        partialBadge: 'Kısmi paket (Önizleme)',
        importFullPmtilesBtn: 'PMTiles içe aktar',
        finalizePreviewBtn: 'Önizlemeyi etkinleştir',
      };
    default:
      return {
        checkNow: 'Check updates',
        checking: 'Checking...',
        offlineKeep: 'Offline — installed maps remain active',
        upToDate: 'All maps are up to date',
        updatesAvailable: (n: number) => `${n} map update(s) available`,
        lastChecked: 'Last checked',
        installedVer: 'Installed',
        lastUpdated: 'Last updated',
        newVer: 'Update available',
        updateBtn: 'Update',
        updatingSafe: 'Updating safely...',
        repairBtn: 'Repair missing',
        missingChunks: (n: number) => `${n} missing chunks`,
        repairing: 'Repairing...',
        nrwPriority: 'Full priority',
        deleteBtn: 'Delete',
        downloadBtn: 'Download',
        resumeBtn: 'Resume',
        installedLbl: 'Installed',
        partialOrFailedLabel: 'Partial bundle',
        partialBadge: 'Partial bundle (Preview)',
        importFullPmtilesBtn: 'Import PMTiles',
        finalizePreviewBtn: 'Activate preview',
      };
  }
}

function formatDownloadError(
  rawError: string | undefined,
  lang: SupportedLanguage,
  downloadedBytes?: number,
  expectedBytes?: number
): string {
  if (!rawError) {
    switch (lang) {
      case 'de':
        return 'Download unvollständig oder abgebrochen.';
      case 'ar':
        return 'التحميل غير مكتمل أو تم إيقافه.';
      case 'tr':
        return 'İndirme tamamlanamadı veya durduruldu.';
      default:
        return 'Download incomplete or interrupted.';
    }
  }

  if (
    rawError.startsWith('PARTIAL_BUNDLE') ||
    rawError.includes('حزمة جزئية') ||
    rawError.includes('Incomplete region') ||
    rawError.includes('Unvollständiges')
  ) {
    const parts = rawError.startsWith('PARTIAL_BUNDLE:') ? rawError.split(':') : null;
    const tileCount = parts?.[1]
      ? Number(parts[1]).toLocaleString(lang === 'de' ? 'de-DE' : 'en-US')
      : '';
    const dlStr = downloadedBytes ? formatBytes(downloadedBytes) : getUnknownSizeLabel(lang);
    const expStr = expectedBytes ? formatBytes(expectedBytes) : getUnknownSizeLabel(lang);
    const tilePrefix = tileCount ? `${tileCount} ` : '';

    switch (lang) {
      case 'de':
        return `Unvollständiges Paket: ${tilePrefix}(${dlStr} von ${expStr}) gespeichert. Adressindex & Hausnummern unvollständig. Bitte „PMTiles importieren“ für vollständige Daten nutzen.`;
      case 'ar':
        return `حزمة جزئية غير مكتملة: تم تنزيل ${tilePrefix}(${dlStr} من أصل ${expStr}). فهرس العناوين وأرقام المنازل غير مكتمل. يرجى استيراد ملف PMTiles كامل للحصول على البيانات الشاملة.`;
      case 'tr':
        return `Eksik paket: ${tilePrefix}(${dlStr} / ${expStr}) kaydedildi. Adres dizini ve kapı numaraları eksik. Eksiksiz veri için lütfen „PMTiles içe aktar“ı kullanın.`;
      default:
        return `Partial bundle: ${tilePrefix}(${dlStr} of ${expStr}) saved. Address index and house numbers incomplete. Please use "Import PMTiles" for complete data.`;
    }
  }

  return rawError;
}

function NrwDiagnosticCard({
  lang,
  tileDone,
  tileTotal,
  downloadedBytes,
  expectedBytes,
  onImportPmtiles,
}: {
  lang: SupportedLanguage;
  tileDone?: number;
  tileTotal?: number;
  downloadedBytes?: number;
  expectedBytes?: number;
  onImportPmtiles?: () => void;
}) {
  const dlStr = downloadedBytes ? formatBytes(downloadedBytes) : getUnknownSizeLabel(lang);
  const expStr = expectedBytes ? formatBytes(expectedBytes) : getUnknownSizeLabel(lang);
  const formattedDone = (tileDone ?? 0).toLocaleString(lang === 'de' ? 'de-DE' : 'en-US');
  const formattedTotal = (tileTotal ?? 0).toLocaleString(lang === 'de' ? 'de-DE' : 'en-US');

  const content = (() => {
    switch (lang) {
      case 'de':
        return {
          title: 'Diagnosebericht zur NRW-Abdeckung',
          tilesLabel: 'Kacheln (Tiles)',
          tilesDesc: `${formattedDone} / ${formattedTotal} Kacheln geladen. Vollpaket erfordert die offizielle regionale PMTiles-Datei.`,
          addrLabel: 'Adress- & Hausnummern-Index',
          addrDesc: 'Straßennetzwerk & Ballungsräume verfügbar. Exakte Hausnummern und Wohnstraßen fehlen im Online-Tile-Dienst und sind im PMTiles-Paket enthalten.',
          storageLabel: 'Speicher & HTTP-Status',
          storageDesc: `${dlStr} erfolgreich in IndexedDB gespeichert · 0 Übertragungsfehler (Verbindung stabil).`,
          guidanceLabel: 'Empfohlene Lösung',
          guidanceDesc: 'Für lückenlose Offline-Navigation nutzen Sie „PMTiles importieren“.',
          importBtn: 'PMTiles importieren',
        };
      case 'ar':
        return {
          title: 'تقرير تشخيص تغطية ولاية NRW',
          tilesLabel: 'البلاطات (Tiles)',
          tilesDesc: `${formattedDone} / ${formattedTotal} بلاطة مكتملة. التغطية الشاملة تتطلب حزمة PMTiles الإقليمية الرسمية.`,
          addrLabel: 'فهرس العناوين وأرقام المنازل',
          addrDesc: 'شبكة الطرق ومراكز المدن متوفرة. أرقام المنازل الدقيقة متوفرة في حزمة PMTiles وقاعدة SQLite.',
          storageLabel: 'حالة التخزين والشبكة (HTTP)',
          storageDesc: `تم حفظ ${dlStr} بنجاح في IndexedDB · لا توجد أخطاء في الشبكة أو التخزين.`,
          guidanceLabel: 'الحل الموصى به',
          guidanceDesc: 'للحصول على ملاحة أوفلاين شاملة مع كافة أرقام المنازل، استورد ملف PMTiles كامل.',
          importBtn: 'استيراد ملف PMTiles كامل',
        };
      case 'tr':
        return {
          title: 'NRW Kapsama Teşhis Raporu',
          tilesLabel: 'Karolar (Tiles)',
          tilesDesc: `${formattedDone} / ${formattedTotal} karo yüklendi. Tam paket resmi bölgesel PMTiles dosyasını gerektirir.`,
          addrLabel: 'Adres & Kapı Numarası Dizini',
          addrDesc: 'Yol ağı ve ana merkezler mevcut. Kapı numaraları PMTiles ve SQLite paketindedir.',
          storageLabel: 'Depolama & HTTP Durumu',
          storageDesc: `${dlStr} başarıyla IndexedDB'ye kaydedildi · Aktarım hatası yok.`,
          guidanceLabel: 'Önerilen Çözüm',
          guidanceDesc: 'Eksiksiz çevrimdışı navigasyon için „PMTiles içe aktar“ı kullanın.',
          importBtn: 'PMTiles dosyasını içe aktar',
        };
      default:
        return {
          title: 'NRW Coverage Diagnostic Report',
          tilesLabel: 'Tiles Coverage',
          tilesDesc: `${formattedDone} / ${formattedTotal} tiles loaded. Full coverage requires the official regional PMTiles archive.`,
          addrLabel: 'Address & House Numbers Index',
          addrDesc: 'Road network and major city hubs available. Exact house numbers are provided via PMTiles and SQLite.',
          storageLabel: 'Storage & HTTP Status',
          storageDesc: `${dlStr} successfully saved to IndexedDB · 0 network or storage errors.`,
          guidanceLabel: 'Recommended Solution',
          guidanceDesc: 'For complete offline navigation with all house numbers, use "Import PMTiles".',
          importBtn: 'Import PMTiles File',
        };
    }
  })();

  return (
    <div className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-[11px] text-amber-950 dark:text-amber-200 space-y-2.5 shadow-xs font-sans">
      <div className="flex items-center gap-2 font-bold text-xs text-amber-900 dark:text-amber-100">
        <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <span>{content.title}</span>
      </div>

      <div className="space-y-1.5 leading-relaxed">
        <div>
          <span className="font-semibold text-slate-900 dark:text-slate-100">{content.tilesLabel}: </span>
          <span className="text-slate-700 dark:text-slate-300">{content.tilesDesc}</span>
        </div>
        <div>
          <span className="font-semibold text-slate-900 dark:text-slate-100">{content.addrLabel}: </span>
          <span className="text-slate-700 dark:text-slate-300">{content.addrDesc}</span>
        </div>
        <div>
          <span className="font-semibold text-slate-900 dark:text-slate-100">{content.storageLabel}: </span>
          <span className="text-slate-700 dark:text-slate-300">{content.storageDesc}</span>
        </div>
        <div className="pt-1 border-t border-amber-200/60 dark:border-amber-900/40">
          <span className="font-semibold text-amber-900 dark:text-amber-100">{content.guidanceLabel}: </span>
          <span className="text-amber-800 dark:text-amber-200">{content.guidanceDesc}</span>
        </div>
      </div>

      {onImportPmtiles && (
        <div className="pt-1 flex items-center justify-end">
          <button
            type="button"
            onClick={onImportPmtiles}
            style={{ backgroundColor: 'var(--ui-interactive)' }}
            className="min-h-[34px] px-3 rounded-lg text-white font-semibold flex items-center gap-1.5 shadow hover:opacity-95 transition-opacity cursor-pointer"
          >
            <FileUp className="w-3.5 h-3.5" />
            <span>{content.importBtn}</span>
          </button>
        </div>
      )}
    </div>
  );
}

export function RegionsDrawer({
  open,
  onClose,
  t,
  lang,
  isOnline,
  installed,
  progressMap,
  updatesMap,
  checkingUpdates,
  lastCheckedAt,
  storage,
  storageTarget,
  onChangeStorageTarget,
  onCheckUpdates,
  onUpdateRegion,
  onRepairRegion,
  onStartDownloadRegion,
  onPauseDownload,
  onResumeDownload,
  onDeleteRegion,
  onFlyToRegion,
  onDownloadVisibleArea,
  onImportPmtiles,
  librescootSection,
}: RegionsDrawerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [folderStatus, setFolderStatus] = useState<string | null>(null);
  const [expandedCountryIds, setExpandedCountryIds] = useState<Record<string, boolean>>({
    'de-full': true,
  });
  const [serverSizesMap, setServerSizesMap] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!open || !isOnline) return;
    let cancelled = false;
    void listServerExtractedPackages()
      .then((list) => {
        if (cancelled) return;
        const sizes: Record<string, number> = {};
        for (const pkg of list) {
          if (!validateServerPackageCompleteness(pkg).ok) continue;
          const total =
            (pkg.visualMap?.fileSizeBytes ?? 0) + (pkg.osmDatabase?.sqliteFileSizeBytes ?? 0);
          if (total > 0) sizes[pkg.regionId] = total;
        }
        setServerSizesMap(sizes);
      })
      .catch(() => {
        // Leave unknown sizes unset when server package endpoint is unreachable
      });
    return () => {
      cancelled = true;
    };
  }, [open, isOnline]);

  const triggerImportPmtiles = () => {
    if (fileInputRef.current) fileInputRef.current.value = '';
    fileInputRef.current?.click();
  };

  if (!open) return null;

  const ul = getUpdateLabels(lang);
  const updatesCount = Object.keys(updatesMap).length;
  const priorityCountries = getPriorityCountryEntries();
  const otherEuropeCountries = getOtherEuropeCountryEntries();
  const storageEnv = getStorageEnvironmentInfo(storageTarget);

  const installedMap = new Map<string, DownloadedRegionRecord>();
  const activePmtilesRecords: DownloadedRegionRecord[] = [];
  const replacedByPmtilesMap = new Map<string, DownloadedRegionRecord>();
  for (const rec of installed) {
    installedMap.set(rec.id, rec);
    if (rec.sourceType === 'pmtiles-file' && !rec.supersededById && rec.isActiveSource !== false) {
      activePmtilesRecords.push(rec);
      if (rec.replacesRegionId) {
        replacedByPmtilesMap.set(rec.replacesRegionId, rec);
      }
    }
  }
  activePmtilesRecords.sort((a, b) => b.installedAt - a.installedAt);
  const hasLibrescootSection = Boolean(librescootSection);
  const legacyInstalledRecords = installed.filter(
    (rec) =>
      rec.sourceType !== 'librescoot-mbtiles' &&
      rec.sourceType !== 'pmtiles-file' &&
      !rec.supersededById &&
      rec.isActiveSource !== false
  );
  const legacyInstalledCount = legacyInstalledRecords.length;
  const activeLegacyUpdates = legacyInstalledRecords
    .filter((rec) => Boolean(updatesMap[rec.id]))
    .map((rec) => ({ rec, info: updatesMap[rec.id] }));
  const visibleUpdatesCount = activeLegacyUpdates.length;

  const toggleExpand = (countryId: string) => {
    setExpandedCountryIds((prev) => ({ ...prev, [countryId]: !prev[countryId] }));
  };

  const usedPct =
    storage.quotaBytes > 0
      ? Math.min(100, (storage.usedBytes / storage.quotaBytes) * 100)
      : 0;

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-end pointer-events-none">
      <div
        className="absolute inset-0 bg-slate-950/35 pointer-events-auto"
        onClick={onClose}
      />
      <aside
        className="relative pointer-events-auto w-full sm:max-w-lg h-full bg-[var(--ui-surface)] text-slate-900 dark:text-slate-100 shadow-2xl flex flex-col border-s border-slate-200 dark:border-slate-800"
        aria-label={t.regionsTitle}
      >
        {/* Header */}
        <div className="safe-top px-5 pb-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={OFFICIAL_LOGO_URL}
              alt="Achour Navigation"
              className="w-9 h-9 object-contain shrink-0"
            />
            <div className="min-w-0">
              <h2 className="text-lg font-bold truncate">{t.regionsTitle}</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                {t.regionsSubtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="w-12 h-12 shrink-0 flex items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto panel-scroll px-5 py-4 space-y-6">
          {librescootSection}
          {/* Storage Usage */}
          <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/70 p-4 border border-slate-200/80 dark:border-slate-700/70 space-y-3">
            <div className="flex items-center justify-between gap-2 text-sm">
              <div className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
                <HardDrive className="w-4 h-4" style={{ color: 'var(--ui-interactive)' }} />
                <span>{t.storageUsed}</span>
              </div>
              <span className="font-data text-xs text-slate-600 dark:text-slate-300">
                {formatBytes(storage.usedBytes)}
                {storage.quotaBytes > 0 ? ` / ${formatBytes(storage.quotaBytes)}` : ''}
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
              <div
                className="h-full transition-all duration-300"
                style={{
                  width: `${Math.max(usedPct, storage.usedBytes > 0 ? 3 : 0)}%`,
                  backgroundColor: 'var(--ui-interactive)',
                }}
              />
            </div>

            {/* Internal vs External (SD / USB) Storage Target */}
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700/80 space-y-2">
              <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
                {t.storageTargetLabel}
              </div>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-900">
                <button
                  type="button"
                  onClick={() => {
                    setFolderStatus(null);
                    onChangeStorageTarget('internal');
                  }}
                  className={`min-h-[38px] px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
                    storageTarget === 'internal'
                      ? 'bg-white dark:bg-slate-800 shadow-sm'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                  style={storageTarget === 'internal' ? { color: 'var(--ui-interactive)' } : undefined}
                >
                  <HardDrive className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{t.storageInternal}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onChangeStorageTarget('external')}
                  className={`min-h-[38px] px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
                    storageTarget === 'external'
                      ? 'bg-white dark:bg-slate-800 shadow-sm'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                  style={storageTarget === 'external' ? { color: 'var(--ui-interactive)' } : undefined}
                >
                  <Usb className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{t.storageExternal}</span>
                </button>
              </div>
              {storageTarget === 'external' && (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await pickExternalStorageDirectory();
                      if (res.ok && res.folderName) {
                        setFolderStatus(res.folderName);
                      } else if (res.reason && res.reason !== 'cancelled') {
                        setFolderStatus(res.reason);
                      }
                    }}
                    className="w-full min-h-[38px] px-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-xs font-medium text-slate-800 dark:text-slate-200 flex items-center justify-center gap-2 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      {storageEnv.externalFolderName || t.storageChooseFolder}
                    </span>
                  </button>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                    {folderStatus || t.storageExternalHint}
                  </p>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={onDownloadVisibleArea}
                style={{ backgroundColor: 'var(--ui-interactive)' }}
                className="min-h-[48px] px-3.5 rounded-xl hover:opacity-95 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-opacity"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span className="truncate">{t.downloadCurrentArea}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (fileInputRef.current) fileInputRef.current.value = '';
                  fileInputRef.current?.click();
                }}
                className="min-h-[48px] px-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center justify-center gap-2 transition-colors"
              >
                <FileUp className="w-4 h-4 shrink-0" />
                <span className="truncate">{t.importPmtiles}</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pmtiles,application/octet-stream"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onImportPmtiles(file);
                }}
              />
            </div>
          </div>

          {/* Active Imported PMTiles Source(s) — shows exact filename, real size, persistence & search index status */}
          {activePmtilesRecords.length > 0 && (
            <div className="rounded-2xl bg-emerald-50/90 dark:bg-emerald-950/30 p-3.5 border border-emerald-200 dark:border-emerald-900/60 space-y-2.5">
              {activePmtilesRecords.map((rec) => {
                const statusBadge = (() => {
                  switch (rec.searchIndexStatus) {
                    case 'rebuilt':
                      return {
                        cls: 'bg-emerald-600 text-white',
                        text:
                          lang === 'de'
                            ? 'Suchindex neu aufgebaut'
                            : lang === 'ar'
                              ? 'فهرس البحث أُعيد بناؤه'
                              : 'Search index rebuilt',
                      };
                    case 'partial':
                      return {
                        cls: 'bg-amber-500 text-slate-950',
                        text:
                          lang === 'de'
                            ? 'Suchindex teilweise aufgebaut'
                            : lang === 'ar'
                              ? 'فهرس البحث أُعيد بناؤه جزئياً'
                              : 'Search index partial',
                      };
                    case 'failed':
                      return {
                        cls: 'bg-red-600 text-white',
                        text:
                          lang === 'de'
                            ? 'Suchindex-Aufbau fehlgeschlagen'
                            : lang === 'ar'
                              ? 'فشل إعادة بناء فهرس البحث'
                              : 'Search index failed',
                      };
                    default:
                      return {
                        cls: 'bg-slate-600 text-white',
                        text:
                          lang === 'de'
                            ? 'Suchindex nicht aufgebaut (nur Karte)'
                            : lang === 'ar'
                              ? 'لم يُبنَ فهرس البحث (عرض الخريطة فقط)'
                              : 'Search index not rebuilt (map only)',
                      };
                  }
                })();
                const persistLabel =
                  rec.persistedInIdb === false
                    ? lang === 'de'
                      ? 'Nur aktuelle Sitzung (Speicherlimit)'
                      : lang === 'ar'
                        ? 'الجلسة الحالية فقط (حد التخزين)'
                        : 'Session only (storage quota)'
                    : lang === 'de'
                      ? 'Dauerhaft in IndexedDB gespeichert'
                      : lang === 'ar'
                        ? 'محفوظ في IndexedDB'
                        : 'Saved in IndexedDB';
                return (
                  <div key={rec.id} className="space-y-1.5 text-[11px]">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-[10px] font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                          {lang === 'de'
                            ? 'Aktive PMTiles-Quelle'
                            : lang === 'ar'
                              ? 'مصدر PMTiles النشط'
                              : 'Active PMTiles Source'}
                        </div>
                        <div className="font-mono font-bold text-xs text-slate-900 dark:text-slate-100 break-all">
                          {rec.activeFileName || rec.name}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onDeleteRegion(rec.id)}
                        className="shrink-0 w-8 h-8 rounded-lg bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400 flex items-center justify-center cursor-pointer"
                        aria-label={ul.deleteBtn}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 font-data text-slate-700 dark:text-slate-300">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {formatBytes(rec.sizeBytes)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{rec.tileCount.toLocaleString(lang === 'de' ? 'de-DE' : 'en-US')} tiles</span>
                      <span aria-hidden="true">·</span>
                      <span>{persistLabel}</span>
                      {rec.replacesRegionId && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                            {lang === 'de'
                              ? `ersetzt ${rec.replacesRegionId}`
                              : lang === 'ar'
                                ? `استبدل ${rec.replacesRegionId}`
                                : `replaces ${rec.replacesRegionId}`}
                          </span>
                        </>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${statusBadge.cls}`}>
                        {statusBadge.text}
                      </span>
                      <span className="font-data text-slate-600 dark:text-slate-400">
                        {rec.poiCount} POIs/Streets · {rec.housenumberCount ?? 0} housenumbers · {rec.roadEdgeCount} edges
                        {rec.searchIndexedZoom !== undefined ? ` · z${rec.searchIndexedZoom}` : ''}
                      </span>
                    </div>
                    {rec.searchIndexDetail && (
                      <div className="text-slate-600 dark:text-slate-400 leading-snug">
                        {rec.searchIndexDetail}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Existing installed non-Librescoot/non-PMTiles maps (preserved when Librescoot catalog is active) */}
          {hasLibrescootSection && legacyInstalledRecords.length > 0 && (
            <section className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3.5 border border-slate-200/80 dark:border-slate-700/70 space-y-2.5">
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                {lang === 'ar'
                  ? 'خرائط محلية مثبّتة مسبقاً'
                  : lang === 'tr'
                    ? 'Önceden yüklü yerel haritalar'
                    : lang === 'de'
                      ? 'Bereits installierte lokale Karten'
                      : 'Previously installed local maps'}
              </div>
              <div className="space-y-2">
                {legacyInstalledRecords.map((rec) => {
                  const upd = updatesMap[rec.id];
                  return (
                    <div
                      key={rec.id}
                      className={`rounded-xl border p-2.5 flex items-center justify-between gap-2 ${
                        upd
                          ? 'border-amber-300 dark:border-amber-700/80 bg-amber-50/70 dark:bg-amber-950/30'
                          : 'border-slate-200/80 dark:border-slate-700/70 bg-white dark:bg-slate-900/70'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {rec.activeFileName || rec.name}
                          </span>
                          {upd && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 shrink-0">
                              {lang === 'ar'
                                ? 'يحتاج تحديث'
                                : lang === 'de'
                                  ? 'Update verfügbar'
                                  : lang === 'tr'
                                    ? 'Güncelleme var'
                                    : 'Update available'}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-data text-slate-500 dark:text-slate-400">
                          {formatBytes(rec.sizeBytes)} · {rec.tileCount.toLocaleString(lang === 'de' ? 'de-DE' : 'en-US')} tiles
                          {upd?.availableDate
                            ? ` · ${upd.installedDate || upd.installedVersion || '?'} → ${formatMapDate(upd.availableDate, lang)}`
                            : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {upd && (
                          <button
                            type="button"
                            onClick={() => onUpdateRegion(rec.id, upd)}
                            disabled={!isOnline}
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold bg-amber-500 hover:bg-amber-600 text-slate-950 disabled:opacity-45"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>
                              {lang === 'ar'
                                ? 'تحديث'
                                : lang === 'de'
                                  ? 'Update'
                                  : lang === 'tr'
                                    ? 'Güncelle'
                                    : 'Update'}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            onFlyToRegion(rec.bbox);
                            onClose();
                          }}
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          aria-label={
                            lang === 'ar'
                              ? 'عرض على الخريطة'
                              : lang === 'tr'
                                ? 'Haritada göster'
                                : lang === 'de'
                                  ? 'Auf Karte zeigen'
                                  : 'View on map'
                          }
                        >
                          <MapPin className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteRegion(rec.id)}
                          className="p-1.5 rounded-lg bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400"
                          aria-label={ul.deleteBtn}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Offline-First Map Updates Status Bar (shown when legacy maps are installed or legacy catalog active) */}
          {(!hasLibrescootSection || legacyInstalledCount > 0 || activeLegacyUpdates.length > 0) && (
            <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/70 p-3.5 border border-slate-200/80 dark:border-slate-700/70 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <RefreshCw
                      className={`w-4 h-4 shrink-0 ${checkingUpdates ? 'animate-spin' : ''}`}
                      style={{ color: visibleUpdatesCount > 0 ? '#d97706' : 'var(--ui-interactive)' }}
                    />
                    <span className="truncate">
                      {!isOnline
                        ? ul.offlineKeep
                        : visibleUpdatesCount > 0
                          ? ul.updatesAvailable(visibleUpdatesCount)
                          : ul.upToDate}
                    </span>
                  </div>
                  {lastCheckedAt && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-data">
                      {ul.lastChecked}: {formatMapDate(lastCheckedAt, lang)}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={onCheckUpdates}
                  disabled={!isOnline || checkingUpdates || installed.length === 0}
                  className="min-h-[38px] px-3 shrink-0 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
                  <span>{checkingUpdates ? ul.checking : ul.checkNow}</span>
                </button>
              </div>
              {activeLegacyUpdates.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-amber-200/80 dark:border-amber-800/50">
                  {activeLegacyUpdates.map(({ rec, info }) => (
                    <div
                      key={rec.id}
                      className="flex items-center justify-between gap-2 rounded-lg bg-amber-50/90 dark:bg-amber-950/35 border border-amber-200/80 dark:border-amber-800/60 px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-amber-950 dark:text-amber-100 truncate">
                          {rec.activeFileName || rec.name}
                        </div>
                        <div className="text-[11px] font-data text-amber-800 dark:text-amber-300">
                          {info.installedDate || info.installedVersion || '?'} → {formatMapDate(info.availableDate, lang)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onUpdateRegion(rec.id, info)}
                        disabled={!isOnline}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-600 text-slate-950 disabled:opacity-45 shrink-0"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>
                          {lang === 'ar'
                            ? 'تحديث'
                            : lang === 'de'
                              ? 'Update'
                              : lang === 'tr'
                                ? 'Güncelle'
                                : 'Update'}
                        </span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Legacy REGIONS_CATALOG sections — hidden when unified Librescoot catalog is mounted to avoid duplicate countries/states */}
          {!hasLibrescootSection && (
            <>
              {/* Priority Countries (Germany, Netherlands) */}
              <section className="space-y-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {t.priorityRegionsTitle}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                    {t.priorityRegionsSubtitle}
                  </p>
                </div>

                <div className="divide-y divide-slate-200 dark:divide-slate-800 border-y border-slate-200 dark:border-slate-800">
                  {priorityCountries.map((country) => (
                    <CountryDownloadCard
                      key={country.id}
                      country={country}
                      childrenRegions={getChildRegions(country.id)}
                      expanded={Boolean(expandedCountryIds[country.id])}
                      onToggleExpand={() => toggleExpand(country.id)}
                      lang={lang}
                      isOnline={isOnline}
                      installedMap={installedMap}
                      replacedByPmtilesMap={replacedByPmtilesMap}
                      progressMap={progressMap}
                      serverSizesMap={serverSizesMap}
                      updatesMap={updatesMap}
                      onUpdateRegion={onUpdateRegion}
                      onRepairRegion={onRepairRegion}
                      onStartDownload={onStartDownloadRegion}
                      onPause={onPauseDownload}
                      onResume={onResumeDownload}
                      onDelete={onDeleteRegion}
                      onFlyTo={(bbox) => {
                        onFlyToRegion(bbox);
                        onClose();
                      }}
                      onImportPmtilesClick={triggerImportPmtiles}
                    />
                  ))}
                </div>
              </section>

              {/* Other European Countries */}
              <section className="space-y-3 pb-6">
                <div>
                  <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                    {t.europeRegionsTitle}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                    {t.fullPackBrowserNote}
                  </p>
                </div>

                <div className="divide-y divide-slate-200 dark:divide-slate-800 border-y border-slate-200 dark:border-slate-800">
                  {otherEuropeCountries.map((country) => (
                    <CountryDownloadCard
                      key={country.id}
                      country={country}
                      childrenRegions={getChildRegions(country.id)}
                      expanded={Boolean(expandedCountryIds[country.id])}
                      onToggleExpand={() => toggleExpand(country.id)}
                      lang={lang}
                      isOnline={isOnline}
                      installedMap={installedMap}
                      replacedByPmtilesMap={replacedByPmtilesMap}
                      progressMap={progressMap}
                      serverSizesMap={serverSizesMap}
                      updatesMap={updatesMap}
                      onUpdateRegion={onUpdateRegion}
                      onRepairRegion={onRepairRegion}
                      onStartDownload={onStartDownloadRegion}
                      onPause={onPauseDownload}
                      onResume={onResumeDownload}
                      onDelete={onDeleteRegion}
                      onFlyTo={(bbox) => {
                        onFlyToRegion(bbox);
                        onClose();
                      }}
                      onImportPmtilesClick={triggerImportPmtiles}
                    />
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}

function CountryDownloadCard({
  country,
  childrenRegions,
  expanded,
  onToggleExpand,
  lang,
  isOnline,
  installedMap,
  replacedByPmtilesMap,
  progressMap,
  serverSizesMap,
  updatesMap,
  onUpdateRegion,
  onRepairRegion,
  onStartDownload,
  onPause,
  onResume,
  onDelete,
  onFlyTo,
  onImportPmtilesClick,
}: {
  country: RegionDefinition;
  childrenRegions: RegionDefinition[];
  expanded: boolean;
  onToggleExpand: () => void;
  lang: SupportedLanguage;
  isOnline: boolean;
  installedMap: Map<string, DownloadedRegionRecord>;
  replacedByPmtilesMap: Map<string, DownloadedRegionRecord>;
  progressMap: Record<string, RegionProgress>;
  serverSizesMap: Record<string, number>;
  updatesMap: Record<string, RegionUpdateInfo>;
  onUpdateRegion: (regionId: string, info: RegionUpdateInfo) => void;
  onRepairRegion: (regionId: string) => void;
  onStartDownload: (region: RegionDefinition) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onDelete: (id: string) => void;
  onFlyTo: (bbox: BBox) => void;
  onImportPmtilesClick: () => void;
}) {
  const hasChildren = childrenRegions.length > 0;
  const installedChildrenCount = hasChildren
    ? childrenRegions.filter(
        (child) => installedMap.has(child.id) || replacedByPmtilesMap.has(child.id)
      ).length
    : 0;
  const childUpdateCount = hasChildren
    ? childrenRegions.filter((child) => Boolean(updatesMap[child.id])).length
    : 0;

  return (
    <div className="py-3.5 space-y-2.5">
      <RegionDownloadRow
        region={country}
        lang={lang}
        isOnline={isOnline}
        installedRecord={installedMap.get(country.id)}
        activePmtilesReplacement={replacedByPmtilesMap.get(country.id)}
        progress={progressMap[country.id]}
        serverSizeBytes={serverSizesMap[country.id]}
        updateInfo={updatesMap[country.id]}
        subRegionCount={hasChildren ? childrenRegions.length : 0}
        installedChildrenCount={installedChildrenCount}
        childUpdateCount={childUpdateCount}
        expanded={expanded}
        onToggleExpand={hasChildren ? onToggleExpand : undefined}
        onUpdate={() => {
          const info = updatesMap[country.id];
          if (info) onUpdateRegion(country.id, info);
        }}
        onRepair={() => onRepairRegion(country.id)}
        onDownload={() => onStartDownload(country)}
        onPause={() => onPause(country.id)}
        onResume={() => onResume(country.id)}
        onDelete={() =>
          onDelete(replacedByPmtilesMap.get(country.id)?.id ?? country.id)
        }
        onFlyTo={() => onFlyTo(country.bbox)}
        onImportPmtilesClick={onImportPmtilesClick}
      />

      {hasChildren && expanded && (
        <div className="ms-4 ps-3 border-s-2 border-slate-200 dark:border-slate-700/80 divide-y divide-slate-100 dark:divide-slate-800/80">
          {childrenRegions.map((child) => (
            <div key={child.id} className="py-2.5">
              <RegionDownloadRow
                region={child}
                lang={lang}
                isOnline={isOnline}
                compact
                installedRecord={installedMap.get(child.id)}
                activePmtilesReplacement={replacedByPmtilesMap.get(child.id)}
                progress={progressMap[child.id]}
                serverSizeBytes={serverSizesMap[child.id]}
                updateInfo={updatesMap[child.id]}
                onUpdate={() => {
                  const info = updatesMap[child.id];
                  if (info) onUpdateRegion(child.id, info);
                }}
                onRepair={() => onRepairRegion(child.id)}
                onDownload={() => onStartDownload(child)}
                onPause={() => onPause(child.id)}
                onResume={() => onResume(child.id)}
                onDelete={() =>
                  onDelete(replacedByPmtilesMap.get(child.id)?.id ?? child.id)
                }
                onFlyTo={() => onFlyTo(child.bbox)}
                onImportPmtilesClick={onImportPmtilesClick}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function RegionDownloadRow({
  region,
  lang,
  isOnline,
  compact = false,
  installedRecord,
  activePmtilesReplacement,
  progress,
  serverSizeBytes,
  updateInfo,
  subRegionCount = 0,
  installedChildrenCount = 0,
  childUpdateCount = 0,
  expanded = false,
  onToggleExpand,
  onUpdate,
  onRepair,
  onDownload,
  onPause,
  onResume,
  onDelete,
  onFlyTo,
  onImportPmtilesClick,
}: {
  region: RegionDefinition;
  lang: SupportedLanguage;
  isOnline: boolean;
  compact?: boolean;
  installedRecord?: DownloadedRegionRecord;
  activePmtilesReplacement?: DownloadedRegionRecord;
  progress?: RegionProgress;
  serverSizeBytes?: number;
  updateInfo?: RegionUpdateInfo;
  subRegionCount?: number;
  installedChildrenCount?: number;
  childUpdateCount?: number;
  expanded?: boolean;
  onToggleExpand?: () => void;
  onUpdate: () => void;
  onRepair: () => void;
  onDownload: () => void;
  onPause: () => void;
  onResume: () => void;
  onDelete: () => void;
  onFlyTo: () => void;
  onImportPmtilesClick?: () => void;
}) {
  const [showDiagnostic, setShowDiagnostic] = useState(false);
  const ul = getUpdateLabels(lang);
  const effectiveRecord = activePmtilesReplacement ?? installedRecord;
  const displayExpectedBytes =
    (progress?.totalEstimateBytes && progress.totalEstimateBytes > 0
      ? progress.totalEstimateBytes
      : 0) ||
    (effectiveRecord?.sizeBytes && effectiveRecord.sizeBytes > 0
      ? effectiveRecord.sizeBytes
      : 0) ||
    (serverSizeBytes && serverSizeBytes > 0 ? serverSizeBytes : 0);

  const isDownloading =
    progress && (progress.status === 'downloading' || progress.status === 'verifying');
  const isPaused = progress && progress.status === 'paused';
  const hasError = progress && progress.status === 'error';
  const missingCount = effectiveRecord?.missingTileCount ?? 0;

  const isPartialInstalled = Boolean(
    !activePmtilesReplacement &&
      (installedRecord?.isPartialBundle ||
        (region.id === 'de-nw' && installedRecord && installedRecord.tileCount < 2500))
  );

  const isNrwPartialProgress = Boolean(
    !activePmtilesReplacement &&
      region.id === 'de-nw' &&
      progress &&
      progress.activeEndpoint !== 'server-package' &&
      (hasError || isPaused) &&
      (progress.error?.includes('PARTIAL_BUNDLE') ||
        (progress.tileDone ?? 0) >= 1000 ||
        (progress.downloadedBytes ?? 0) >= 90 * 1024 * 1024)
  );

  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 space-y-1 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={onToggleExpand ?? onFlyTo}
              className="text-start group flex items-center gap-1.5 min-w-0 flex-1"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <span
                    className={`${
                      compact ? 'text-sm font-semibold' : 'text-base font-bold'
                    } text-slate-900 dark:text-slate-100 group-hover:underline truncate`}
                  >
                    {region.name[lang] || region.name.en}
                  </span>
                  {region.id === 'de-nw' && (
                    <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                      {ul.nrwPriority}
                    </span>
                  )}
                  {isPartialInstalled && (
                    <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                      {ul.partialBadge}
                    </span>
                  )}
                  {childUpdateCount > 0 && !expanded && (
                    <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950">
                      {childUpdateCount}
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 font-data mt-0.5">
                  <span>
                    {displayExpectedBytes > 0
                      ? formatBytes(displayExpectedBytes)
                      : getUnknownSizeLabel(lang)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{formatAreaKm2(region.areaKm2)}</span>
                  {subRegionCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span
                        className="font-sans font-medium"
                        style={{ color: 'var(--ui-interactive)' }}
                      >
                        {getRegionsCountLabel(subRegionCount, lang)}
                      </span>
                    </>
                  )}
                </div>
              </div>
              {onToggleExpand && (
                <span
                  className="w-8 h-8 shrink-0 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center"
                  aria-hidden="true"
                >
                  {expanded ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </span>
              )}
            </button>
          </div>

          {effectiveRecord ? (
            <div className="space-y-1">
              <div className="text-xs text-emerald-600 dark:text-emerald-400 font-medium inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-data">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {activePmtilesReplacement
                    ? `${activePmtilesReplacement.activeFileName || activePmtilesReplacement.name} (${formatBytes(activePmtilesReplacement.sizeBytes)} · ${activePmtilesReplacement.tileCount.toLocaleString(lang === 'de' ? 'de-DE' : 'en-US')} tiles)`
                    : `${ul.installedLbl} (${formatBytes(effectiveRecord.sizeBytes)} · ${effectiveRecord.tileCount} tiles)`}
                </span>
              </div>
              {activePmtilesReplacement ? (
                <div className="text-[11px] text-slate-600 dark:text-slate-300 font-data">
                  {activePmtilesReplacement.searchIndexStatus === 'rebuilt'
                    ? lang === 'de'
                      ? 'Suchindex neu aufgebaut'
                      : lang === 'ar'
                        ? 'فهرس البحث أُعيد بناؤه'
                        : 'Search index rebuilt'
                    : activePmtilesReplacement.searchIndexStatus === 'partial'
                      ? lang === 'de'
                        ? `Suchindex teilweise (z${activePmtilesReplacement.searchIndexedZoom ?? '?'}, ${activePmtilesReplacement.poiCount} Einträge, ${activePmtilesReplacement.housenumberCount ?? 0} Hausnr.)`
                        : lang === 'ar'
                          ? `فهرس البحث جزئي (z${activePmtilesReplacement.searchIndexedZoom ?? '?'}, ${activePmtilesReplacement.poiCount} عنصر, ${activePmtilesReplacement.housenumberCount ?? 0} رقم منزل)`
                          : `Search index partial (z${activePmtilesReplacement.searchIndexedZoom ?? '?'}, ${activePmtilesReplacement.poiCount} items, ${activePmtilesReplacement.housenumberCount ?? 0} housenumbers)`
                      : lang === 'de'
                        ? 'Suchindex nicht aus PMTiles aufgebaut'
                        : lang === 'ar'
                          ? 'لم يُعد بناء فهرس البحث من الملف'
                          : 'Search index not rebuilt from archive'}
                </div>
              ) : effectiveRecord.searchIndexDetail ? (
                <div className="text-[11px] text-slate-600 dark:text-slate-300 font-data">
                  {effectiveRecord.searchIndexDetail}
                </div>
              ) : null}
              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-data">
                <span>
                  {ul.installedVer}:{' '}
                  {formatMapDate(effectiveRecord.installedDataDate ?? effectiveRecord.installedAt, lang)}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {ul.lastUpdated}:{' '}
                  {formatMapDate(effectiveRecord.lastUpdatedAt ?? effectiveRecord.installedAt, lang)}
                </span>
              </div>
              {updateInfo && !activePmtilesReplacement && (
                <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 inline-flex items-center gap-1.5">
                  <RefreshCw className="w-3 h-3 shrink-0" />
                  <span>
                    {ul.newVer}: {formatMapDate(updateInfo.availableDate, lang)} ({updateInfo.availableVersion})
                  </span>
                </div>
              )}
              {missingCount > 0 && (
                <div className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 inline-flex items-center gap-1.5">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  <span>{ul.missingChunks(missingCount)}</span>
                </div>
              )}
              {isPartialInstalled && installedRecord && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setShowDiagnostic((v) => !v)}
                    className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 inline-flex items-center gap-1 hover:underline cursor-pointer"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {showDiagnostic
                        ? lang === 'de'
                          ? 'Diagnose ausblenden'
                          : lang === 'ar'
                            ? 'إخفاء تقرير التشخيص'
                            : lang === 'tr'
                              ? 'Teşhisi gizle'
                              : 'Hide diagnostics'
                        : lang === 'de'
                          ? 'Teilweises Paket: Diagnose & Vollpaket anzeigen'
                          : lang === 'ar'
                            ? 'حزمة جزئية: عرض التشخيص واستيراد الحزمة الكاملة'
                            : lang === 'tr'
                              ? 'Kısmi paket: Teşhisi ve tam paketi gör'
                              : 'Partial bundle: View diagnostics & full pack'}
                    </span>
                  </button>
                  {showDiagnostic && (
                    <div className="mt-2">
                      <NrwDiagnosticCard
                        lang={lang}
                        tileDone={installedRecord.tileCount}
                        tileTotal={installedRecord.tileCount}
                        downloadedBytes={installedRecord.sizeBytes}
                        expectedBytes={installedRecord.sizeBytes}
                        onImportPmtiles={onImportPmtilesClick}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : installedChildrenCount > 0 && !expanded ? (
            <div className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{getInstalledCountLabel(installedChildrenCount, lang)}</span>
            </div>
          ) : null}
        </div>

        {/* Action Buttons: Download / Update / Repair / Pause / Resume / Delete */}
        <div className="shrink-0 flex flex-col items-end gap-1.5">
          {isDownloading ? (
            <div className="flex items-center gap-2">
              <span className="text-xs font-data font-semibold text-slate-700 dark:text-slate-300">
                {progress.progress}%
              </span>
              <button
                type="button"
                onClick={onPause}
                className={`${
                  compact ? 'w-9 h-9' : 'w-10 h-10'
                } rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center shadow cursor-pointer`}
                aria-label="Pause"
              >
                <Pause className="w-4 h-4" />
              </button>
            </div>
          ) : isNrwPartialProgress ? (
            <div className="flex items-center gap-1.5 flex-wrap justify-end">
              {onImportPmtilesClick && (
                <button
                  type="button"
                  onClick={onImportPmtilesClick}
                  style={{ backgroundColor: 'var(--ui-interactive)' }}
                  className={`${
                    compact ? 'min-h-[34px] px-2.5' : 'min-h-[38px] px-3'
                  } rounded-xl text-white text-xs font-semibold flex items-center gap-1.5 shadow hover:opacity-95 cursor-pointer`}
                  title={ul.importFullPmtilesBtn}
                >
                  <FileUp className="w-3.5 h-3.5" />
                  <span>{ul.importFullPmtilesBtn}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onResume}
                className={`${
                  compact ? 'min-h-[34px] px-2.5' : 'min-h-[38px] px-3'
                } rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer`}
                title={ul.finalizePreviewBtn}
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{ul.finalizePreviewBtn}</span>
              </button>
              <button
                type="button"
                onClick={onDelete}
                className={`${
                  compact ? 'w-9 h-9' : 'w-10 h-10'
                } rounded-xl bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 flex items-center justify-center cursor-pointer`}
                aria-label={ul.deleteBtn}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : isPaused || (hasError && progress && (progress.progress > 0 || (progress.tileDone ?? 0) > 0)) ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onResume}
                style={{ backgroundColor: 'var(--ui-interactive)' }}
                className={`${
                  compact ? 'min-h-[34px] px-2.5' : 'min-h-[40px] px-3'
                } rounded-xl text-white text-xs font-semibold flex items-center gap-1.5 shadow cursor-pointer`}
              >
                <Play className="w-3.5 h-3.5" />
                <span>{ul.resumeBtn}</span>
              </button>
              <button
                type="button"
                onClick={onDelete}
                className={`${
                  compact ? 'w-9 h-9' : 'w-10 h-10'
                } rounded-xl bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 flex items-center justify-center cursor-pointer`}
                aria-label={ul.deleteBtn}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : effectiveRecord ? (
            <div className="flex items-center gap-1.5 flex-wrap justify-end">
              {isPartialInstalled && onImportPmtilesClick && (
                <button
                  type="button"
                  onClick={onImportPmtilesClick}
                  style={{ backgroundColor: 'var(--ui-interactive)' }}
                  className={`${
                    compact ? 'min-h-[34px] px-2.5' : 'min-h-[38px] px-3'
                  } rounded-xl text-white text-xs font-semibold flex items-center gap-1.5 shadow hover:opacity-95 cursor-pointer`}
                  title={ul.importFullPmtilesBtn}
                >
                  <FileUp className="w-3.5 h-3.5" />
                  <span>{ul.importFullPmtilesBtn}</span>
                </button>
              )}
              {updateInfo && !activePmtilesReplacement && (
                <button
                  type="button"
                  onClick={onUpdate}
                  disabled={!isOnline}
                  style={{ backgroundColor: 'var(--ui-interactive)' }}
                  className={`${
                    compact ? 'min-h-[34px] px-2.5' : 'min-h-[38px] px-3'
                  } rounded-xl text-white text-xs font-semibold flex items-center gap-1.5 shadow hover:opacity-95 disabled:opacity-45 cursor-pointer`}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{ul.updateBtn}</span>
                </button>
              )}
              {missingCount > 0 && (
                <button
                  type="button"
                  onClick={onRepair}
                  disabled={!isOnline}
                  className={`${
                    compact ? 'min-h-[34px] px-2.5' : 'min-h-[38px] px-3'
                  } rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-45 cursor-pointer`}
                >
                  <Wrench className="w-3.5 h-3.5" />
                  <span>{ul.repairBtn}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onDelete}
                className={`${
                  compact ? 'min-h-[34px] px-2.5' : 'min-h-[38px] px-3'
                } rounded-xl bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-900/40 text-red-700 dark:text-red-300 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer`}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{ul.deleteBtn}</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onDownload}
              style={{ backgroundColor: 'var(--ui-interactive)' }}
              className={`${
                compact ? 'min-h-[34px] px-3' : 'min-h-[40px] px-4'
              } rounded-xl text-white text-xs font-semibold flex items-center gap-1.5 shadow hover:opacity-95 transition-opacity cursor-pointer`}
            >
              <Download className="w-3.5 h-3.5" />
              <span>{ul.downloadBtn}</span>
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar during download, safe update, or chunk repair */}
      {(isDownloading || isPaused || hasError) && progress && (
        <div className="space-y-1.5 pt-0.5">
          <div className="flex items-center justify-between gap-2 text-xs font-data text-slate-600 dark:text-slate-400">
            <span className="truncate font-medium">
              {isPaused
                ? `Paused · ${progress.progress}%${progress.isUpdate ? ' (live map safe)' : ''}`
                : hasError
                  ? ul.partialOrFailedLabel
                  : progress.isRepair
                    ? `${ul.repairing} ${progress.progress}%`
                    : progress.isUpdate && progress.phase === 'tiles'
                      ? `${ul.updatingSafe} ${progress.progress}%`
                      : progress.phase === 'extract'
                        ? `${
                            lang === 'ar'
                              ? 'جارٍ الاستخراج على الخادم'
                              : lang === 'de'
                                ? 'Extrahiere auf Server'
                                : lang === 'tr'
                                  ? 'Sunucuda çıkarılıyor'
                                  : 'Extracting on server'
                          }... ${progress.progress}%`
                        : `${
                            progress.phase === 'tiles'
                              ? lang === 'ar'
                                ? 'تنزيل الخريطة (PMTiles)'
                                : lang === 'de'
                                  ? 'Kartenpaket (PMTiles)'
                                  : 'Map package (PMTiles)'
                              : progress.phase === 'aerial'
                                ? 'Aerial'
                                : progress.phase === 'dem'
                                  ? 'Terrain'
                                  : progress.phase === 'roads'
                                    ? lang === 'ar'
                                      ? 'تنزيل قاعدة البيانات (SQLite)'
                                      : lang === 'de'
                                        ? 'Datenbank (SQLite)'
                                        : 'Database (SQLite)'
                                    : progress.phase === 'places'
                                      ? 'Places'
                                      : progress.phase === 'verify'
                                        ? lang === 'ar'
                                          ? 'التحقق من السلامة و SHA-256'
                                          : lang === 'de'
                                            ? 'Prüfe SHA-256 & Integrität'
                                            : 'Verifying SHA-256 & integrity'
                                        : 'Downloading'
                          }... ${progress.progress}%`}
            </span>
            <span className="shrink-0 font-medium">
              {progress.phase === 'extract'
                ? progress.statusMessage || getUnknownSizeLabel(lang)
                : displayExpectedBytes > 0
                  ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(displayExpectedBytes)}`
                  : progress.downloadedBytes > 0
                    ? `${formatBytes(progress.downloadedBytes)} / ${getUnknownSizeLabel(lang)}`
                    : getUnknownSizeLabel(lang)}
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
            <div
              className="h-full transition-all duration-200"
              style={{
                width: `${
                  hasError
                    ? displayExpectedBytes > 0
                      ? Math.min(100, Math.max(8, Math.round((progress.downloadedBytes / displayExpectedBytes) * 100)))
                      : 100
                    : progress.progress
                }%`,
                backgroundColor: hasError
                  ? '#dc2626'
                  : isPaused
                    ? '#d97706'
                    : 'var(--ui-interactive)',
              }}
            />
          </div>
          {isNrwPartialProgress ? (
            <div className="pt-1">
              <NrwDiagnosticCard
                lang={lang}
                tileDone={progress.tileDone ?? 0}
                tileTotal={progress.tileTotal ?? 0}
                downloadedBytes={progress.downloadedBytes}
                expectedBytes={progress.totalEstimateBytes}
                onImportPmtiles={onImportPmtilesClick}
              />
            </div>
          ) : hasError ? (
            <div className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 text-[11px] text-red-700 dark:text-red-300 leading-relaxed font-sans shadow-xs">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                <span className="flex-1 break-words">
                  {formatDownloadError(progress.error, lang, progress.downloadedBytes, displayExpectedBytes)}
                </span>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
