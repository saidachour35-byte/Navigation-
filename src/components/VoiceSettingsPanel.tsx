import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  HardDrive,
  Square,
  Trash2,
  Volume2,
} from 'lucide-react';
import { AppSettings, SupportedLanguage } from '../types/navigation';
import { LANGUAGE_NAMES } from '../i18n/translations';
import {
  deleteOfflineVoice,
  downloadOfflineVoice,
  getDefaultVoiceForLanguage,
  getDownloadedOfflineVoiceIds,
  getVoiceDisplayName,
  getVoicesForLanguage,
  previewVoice,
  sanitizeStoredVoiceId,
  stopSpeaking,
  unlockAudioPlayback,
  VoiceProfile,
} from '../engines/voice/voiceSystem';

interface VoiceSettingsPanelProps {
  settings: AppSettings;
  onUpdateSettings: (updater: (prev: AppSettings) => AppSettings) => void;
  lang: SupportedLanguage;
}

const VOICE_LANGUAGES: SupportedLanguage[] = ['de', 'ar', 'en', 'tr'];

const UI_COPY: Record<
  SupportedLanguage,
  {
    enableGuidance: string;
    voiceLanguage: string;
    volume: string;
    all: string;
    male: string;
    female: string;
    badgeReady: string;
    badgeNotDownloaded: string;
    badgeActive: string;
    btnDownload: string;
    btnSelect: string;
    btnActive: string;
    btnPreview: string;
    btnStop: string;
    noteUnified: (count: number, downloadedCount: number) => string;
    msgActivated: (name: string, downloaded: boolean) => string;
    msgDownloaded: (name: string) => string;
    msgDeleted: (name: string) => string;
    msgPreviewLocal: (name: string) => string;
    msgPreviewOnline: (name: string) => string;
  }
> = {
  de: {
    enableGuidance: 'Sprachführung',
    voiceLanguage: 'Sprache der Ansagen',
    volume: 'Lautstärke',
    all: 'Alle',
    male: 'Männlich',
    female: 'Weiblich',
    badgeReady: 'Offline-Paket bereit',
    badgeNotDownloaded: 'Online-Stimme · Vorschau sofort',
    badgeActive: 'Aktiv',
    btnDownload: 'Offline laden',
    btnSelect: 'Auswählen',
    btnActive: 'Aktiv',
    btnPreview: 'Anhören',
    btnStop: 'Stopp',
    noteUnified: (count, dl) =>
      `${count} eigenständige Navigationsstimmen (2 männlich, 2 weiblich · ${dl}/${count} offline gespeichert). Die gewählte Stimme wird identisch für Vorschau und Live-Navigation genutzt.`,
    msgActivated: (name, dl) =>
      dl
        ? `${name} ist aktiv und spricht identisch online sowie offline.`
        : `${name} ist aktiv für Live-Navigation. Optional offline speichern für Tunnel/Funklöcher.`,
    msgDownloaded: (name) =>
      `${name}: Navigations-Sprachpaket wurde lokal gespeichert und aktiviert.`,
    msgDeleted: (name) => `${name} wurde aus dem Offline-Speicher entfernt.`,
    msgPreviewLocal: (name) => `${name} · aus Offline-Paket abgespielt`,
    msgPreviewOnline: (name) => `${name} · echte Navigationsansage abgespielt`,
  },
  ar: {
    enableGuidance: 'تفعيل التوجيه الصوتي',
    voiceLanguage: 'لغة التوجيه الصوتي',
    volume: 'مستوى الصوت',
    all: 'الكل',
    male: 'ذكوري',
    female: 'أنثوي',
    badgeReady: 'حزمة الملاحة جاهزة دون إنترنت',
    badgeNotDownloaded: 'صوت مباشر · المعاينة فورية',
    badgeActive: 'نشط',
    btnDownload: 'تنزيل دون إنترنت',
    btnSelect: 'اختيار',
    btnActive: 'معتمد',
    btnPreview: 'استماع',
    btnStop: 'إيقاف',
    noteUnified: (count, dl) =>
      `${count} أصوات ملاحة حقيقية متميزة (صوتان ذكوريان وصوتان أنثويان · محفوظ دون إنترنت: ${dl}/${count}). الصوت المختار يُستخدم بنفس النبرة في المعاينة وأثناء القيادة.`,
    msgActivated: (name, dl) =>
      dl
        ? `تم اعتماد ${name} للملاحة الصوتية ويعمل عبر الإنترنت ودون إنترنت.`
        : `تم اعتماد ${name} للملاحة الصوتية الفعلية. يمكنك تنزيل الحزمة للعمل دون إنترنت.`,
    msgDownloaded: (name) => `تم حفظ حزمة عبارات الملاحة لصوت ${name} وتفعيله للعمل دون إنترنت.`,
    msgDeleted: (name) => `تم حذف الحزمة المحفوظة لصوت ${name}.`,
    msgPreviewLocal: (name) => `${name} · معاينة ملاحة من الحزمة المحفوظة`,
    msgPreviewOnline: (name) => `${name} · معاينة ملاحة حقيقية بصوت التوجيه الفعلي`,
  },
  en: {
    enableGuidance: 'Voice Guidance',
    voiceLanguage: 'Voice Language',
    volume: 'Volume',
    all: 'All',
    male: 'Male',
    female: 'Female',
    badgeReady: 'Offline Pack Ready',
    badgeNotDownloaded: 'Live Neural Voice · Instant preview',
    badgeActive: 'Active',
    btnDownload: 'Save Offline',
    btnSelect: 'Select',
    btnActive: 'Active',
    btnPreview: 'Preview',
    btnStop: 'Stop',
    noteUnified: (count, dl) =>
      `${count} distinct navigation voices (2 male, 2 female · ${dl}/${count} saved offline). Both previews and turn-by-turn guidance use the exact selected voice.`,
    msgActivated: (name, dl) =>
      dl
        ? `${name} is active and speaks identically online and offline.`
        : `${name} selected for live turn-by-turn navigation. Save offline for areas without signal.`,
    msgDownloaded: (name) => `${name} navigation phrase pack saved locally and set active.`,
    msgDeleted: (name) => `${name} offline pack removed from local storage.`,
    msgPreviewLocal: (name) => `${name} · played from saved offline pack`,
    msgPreviewOnline: (name) => `${name} · authentic turn-by-turn navigation preview`,
  },
  tr: {
    enableGuidance: 'Sesli Yönlendirme',
    voiceLanguage: 'Yönlendirme Dili',
    volume: 'Ses Seviyesi',
    all: 'Tümü',
    male: 'Erkek',
    female: 'Kadın',
    badgeReady: 'Çevrimdışı Paket Hazır',
    badgeNotDownloaded: 'Canlı Nöral Ses · Anlık önizleme',
    badgeActive: 'Etkin',
    btnDownload: 'Çevrimdışı Kaydet',
    btnSelect: 'Seç',
    btnActive: 'Etkin',
    btnPreview: 'Dinle',
    btnStop: 'Durdur',
    noteUnified: (count, dl) =>
      `${count} gerçek navigasyon sesi (2 erkek, 2 kadın · ${dl}/${count} çevrimdışı kayıtlı). Seçtiğiniz ses hem önizlemede hem canlı sürüşte birebir kullanılır.`,
    msgActivated: (name, dl) =>
      dl
        ? `${name} etkin ve hem çevrimiçi hem çevrimdışı aynı sesle çalışır.`
        : `${name} canlı navigasyon için seçildi. İnternetsiz kullanım için paketi kaydedebilirsiniz.`,
    msgDownloaded: (name) => `${name} navigasyon ses paketi kaydedildi ve etkinleştirildi.`,
    msgDeleted: (name) => `${name} çevrimdışı paketi cihazdan kaldırıldı.`,
    msgPreviewLocal: (name) => `${name} · çevrimdışı paketten çalındı`,
    msgPreviewOnline: (name) => `${name} · gerçek navigasyon cümlesiyle önizleme`,
  },
};

export function VoiceSettingsPanel({
  settings,
  onUpdateSettings,
  lang,
}: VoiceSettingsPanelProps) {
  const c = UI_COPY[lang] || UI_COPY.de;
  const voiceLang = settings.voice.language;
  const activeVoiceId = sanitizeStoredVoiceId(settings.voice.voiceName, voiceLang);

  const [genderFilter, setGenderFilter] = useState<'all' | 'male' | 'female'>('all');
  const [downloadedIds, setDownloadedIds] = useState<Set<string>>(new Set());
  const [downloadingPct, setDownloadingPct] = useState<Record<string, number>>({});
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void getDownloadedOfflineVoiceIds().then((ids) => {
      if (alive) setDownloadedIds(ids);
    });
    return () => {
      alive = false;
      stopSpeaking();
    };
  }, []);

  const voicesInLang = getVoicesForLanguage(voiceLang);
  const maleCount = voicesInLang.filter((v) => v.gender === 'male').length;
  const femaleCount = voicesInLang.filter((v) => v.gender === 'female').length;
  const downloadedInLang = voicesInLang.filter((v) => downloadedIds.has(v.id)).length;
  const filteredVoices = voicesInLang.filter((v) =>
    genderFilter === 'all' ? true : v.gender === genderFilter
  );

  const selectVoice = (profile: VoiceProfile) => {
    unlockAudioPlayback();
    onUpdateSettings((prev) => ({
      ...prev,
      voice: {
        ...prev.voice,
        voiceName: profile.id,
        language: profile.lang,
        voiceLang: profile.lang,
      },
    }));
    setStatusMsg({
      kind: 'ok',
      text: c.msgActivated(getVoiceDisplayName(profile, lang), downloadedIds.has(profile.id)),
    });
  };

  const handlePreview = async (profile: VoiceProfile) => {
    unlockAudioPlayback();
    if (previewingId === profile.id) {
      stopSpeaking();
      setPreviewingId(null);
      return;
    }
    setPreviewingId(profile.id);
    setStatusMsg(null);
    const isDl = downloadedIds.has(profile.id);
    const res = await previewVoice(profile.id, voiceLang, settings.voice.volume, isDl);
    setPreviewingId((cur) => (cur === profile.id ? null : cur));
    const display = getVoiceDisplayName(profile, lang);
    if (res.ok) {
      setStatusMsg({
        kind: 'ok',
        text:
          res.previewSource === 'offline-pack'
            ? c.msgPreviewLocal(display)
            : c.msgPreviewOnline(display),
      });
    } else {
      setStatusMsg({
        kind: 'error',
        text: res.error || 'Voice playback failed.',
      });
    }
  };

  const handleDownload = async (profile: VoiceProfile) => {
    unlockAudioPlayback();
    setDownloadingPct((prev) => ({ ...prev, [profile.id]: 1 }));
    setStatusMsg(null);
    const res = await downloadOfflineVoice(profile.id, (p) => {
      setDownloadingPct((prev) => ({ ...prev, [profile.id]: p.percent }));
    });
    setDownloadingPct((prev) => {
      const next = { ...prev };
      delete next[profile.id];
      return next;
    });

    if (res.ok) {
      setDownloadedIds((prev) => {
        const next = new Set(prev);
        next.add(profile.id);
        return next;
      });
      onUpdateSettings((prev) => ({
        ...prev,
        voice: {
          ...prev.voice,
          voiceName: profile.id,
          language: profile.lang,
          voiceLang: profile.lang,
        },
      }));
      setStatusMsg({
        kind: 'ok',
        text: c.msgDownloaded(getVoiceDisplayName(profile, lang)),
      });
    } else {
      setStatusMsg({
        kind: 'error',
        text: res.error || 'Download failed.',
      });
    }
  };

  const handleDelete = async (profile: VoiceProfile) => {
    const res = await deleteOfflineVoice(profile.id);
    if (res.ok) {
      setDownloadedIds((prev) => {
        const next = new Set(prev);
        next.delete(profile.id);
        return next;
      });
      setStatusMsg({
        kind: 'ok',
        text: c.msgDeleted(getVoiceDisplayName(profile, lang)),
      });
    } else {
      setStatusMsg({
        kind: 'error',
        text: res.error || 'Delete failed.',
      });
    }
  };

  const switchVoiceLanguage = (code: SupportedLanguage) => {
    stopSpeaking();
    setPreviewingId(null);
    setStatusMsg(null);
    const langVoices = getVoicesForLanguage(code);
    const downloadedMatch = langVoices.find((v) => downloadedIds.has(v.id));
    const nextVoiceId = downloadedMatch?.id ?? getDefaultVoiceForLanguage(code);

    onUpdateSettings((prev) => ({
      ...prev,
      voice: {
        ...prev.voice,
        language: code,
        voiceLang: code,
        voiceName:
          prev.voice.voiceName && langVoices.some((v) => v.id === prev.voice.voiceName)
            ? prev.voice.voiceName
            : nextVoiceId,
      },
    }));
  };

  return (
    <div className="space-y-4 pt-1 text-sm">
      {/* Enable Voice Guidance */}
      <label className="flex items-center justify-between cursor-pointer">
        <span className="font-semibold">{c.enableGuidance}</span>
        <input
          type="checkbox"
          checked={settings.voice.enabled}
          onChange={(e) => {
            if (e.target.checked) unlockAudioPlayback();
            else stopSpeaking();
            onUpdateSettings((prev) => ({
              ...prev,
              voice: { ...prev.voice, enabled: e.target.checked },
            }));
          }}
          style={{ accentColor: 'var(--ui-interactive)' }}
          className="w-5 h-5 rounded"
        />
      </label>

      {settings.voice.enabled && (
        <div className="space-y-4 pt-2 border-t border-slate-200 dark:border-slate-800">
          {/* Voice Language */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-600 dark:text-slate-400">
              {c.voiceLanguage}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {VOICE_LANGUAGES.map((code) => {
                const active = voiceLang === code;
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => switchVoiceLanguage(code)}
                    style={active ? { backgroundColor: 'var(--ui-interactive)' } : undefined}
                    className={`min-h-[40px] px-3 rounded-xl text-xs font-semibold transition-colors ${
                      active
                        ? 'text-white shadow-sm'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    {LANGUAGE_NAMES[code]}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Volume */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
              <span>{c.volume}</span>
              <span className="font-data">{Math.round(settings.voice.volume * 100)}%</span>
            </div>
            <input
              type="range"
              min="0.1"
              max="1"
              step="0.05"
              value={settings.voice.volume}
              onChange={(e) =>
                onUpdateSettings((prev) => ({
                  ...prev,
                  voice: { ...prev.voice, volume: Number(e.target.value) },
                }))
              }
              style={{ accentColor: 'var(--ui-interactive)' }}
              className="w-full"
            />
          </div>

          {/* Gender Filter (All 4, Male 2, Female 2) */}
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900/70">
            {(
              [
                { id: 'all', label: `${c.all} (${voicesInLang.length})` },
                { id: 'male', label: `${c.male} (${maleCount})` },
                { id: 'female', label: `${c.female} (${femaleCount})` },
              ] as const
            ).map((tab) => {
              const selected = genderFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setGenderFilter(tab.id)}
                  style={selected ? { color: 'var(--ui-interactive)' } : undefined}
                  className={`min-h-[34px] px-2 rounded-lg text-[11px] font-semibold transition-colors ${
                    selected
                      ? 'bg-white dark:bg-slate-800 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Unified Summary */}
          <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug px-0.5">
            {c.noteUnified(voicesInLang.length, downloadedInLang)}
          </p>

          {/* Status Feedback Banner */}
          {statusMsg && (
            <div
              className={`text-xs px-3 py-2 rounded-xl ${
                statusMsg.kind === 'error'
                  ? 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800'
                  : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
              }`}
            >
              {statusMsg.text}
            </div>
          )}

          {/* Unified 4-Voice List */}
          <div className="space-y-2.5 max-h-[360px] overflow-y-auto panel-scroll pe-1">
            {filteredVoices.map((v) => {
              const isActive = activeVoiceId === v.id;
              const isDownloaded = downloadedIds.has(v.id);
              const dlPct = downloadingPct[v.id];
              const isDownloading = typeof dlPct === 'number';
              const isPreviewing = previewingId === v.id;
              const displayName = getVoiceDisplayName(v, lang);

              return (
                <div
                  key={v.id}
                  data-voice-id={v.id}
                  style={
                    isActive
                      ? {
                          borderColor: 'var(--ui-interactive)',
                          backgroundColor: 'var(--ui-soft)',
                        }
                      : undefined
                  }
                  className={`p-3 rounded-xl border space-y-2 transition-colors ${
                    isActive
                      ? ''
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                          {displayName}
                        </span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                            v.gender === 'male'
                              ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
                              : 'bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-200'
                          }`}
                        >
                          {v.gender === 'male' ? c.male : c.female}
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 font-data uppercase">
                          {v.locale}
                        </span>
                      </div>

                      <div className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
                        {v.subtitle[lang] || v.subtitle.en}
                      </div>

                      <div className="flex items-center gap-2 text-[10px] font-semibold">
                        {isDownloading ? (
                          <span style={{ color: 'var(--ui-interactive)' }} className="font-data">
                            {dlPct}%…
                          </span>
                        ) : isDownloaded ? (
                          <span className="text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>{c.badgeReady}</span>
                          </span>
                        ) : (
                          <span className="text-slate-500 dark:text-slate-400 inline-flex items-center gap-1 font-data">
                            <HardDrive className="w-3 h-3" />
                            <span>
                              {c.badgeNotDownloaded} · ~{v.sizeMb} MB
                            </span>
                          </span>
                        )}

                        {isActive && (
                          <span style={{ color: 'var(--ui-interactive)' }}>
                            · {c.badgeActive}
                          </span>
                        )}
                      </div>

                      {isDownloading && (
                        <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full transition-[width] duration-150"
                            style={{
                              width: `${Math.max(4, dlPct)}%`,
                              backgroundColor: 'var(--ui-interactive)',
                            }}
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Unified per-voice action bar */}
                  <div className="flex items-center gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void handlePreview(v)}
                      className="min-h-[36px] px-3 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-[11px] font-semibold flex items-center gap-1.5"
                    >
                      {isPreviewing ? (
                        <Square className="w-3 h-3 fill-current" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                      <span>{isPreviewing ? c.btnStop : c.btnPreview}</span>
                    </button>

                    {isDownloaded ? (
                      <>
                        <button
                          type="button"
                          onClick={() => selectVoice(v)}
                          disabled={isActive}
                          style={!isActive ? { backgroundColor: 'var(--ui-interactive)' } : undefined}
                          className={`flex-1 min-h-[36px] px-3 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-opacity ${
                            isActive
                              ? 'bg-emerald-600 text-white opacity-95'
                              : 'text-white hover:opacity-95'
                          }`}
                        >
                          {isActive && <CheckCircle2 className="w-3.5 h-3.5" />}
                          <span>{isActive ? c.btnActive : c.btnSelect}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(v)}
                          aria-label="Delete"
                          className="min-h-[36px] min-w-[36px] px-2 rounded-lg bg-red-50 dark:bg-red-950/40 hover:bg-red-100 text-red-600 dark:text-red-400 flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={isDownloading}
                          onClick={() => void handleDownload(v)}
                          className="flex-1 min-h-[36px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center justify-center gap-1.5 disabled:opacity-60"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{isDownloading ? `${dlPct}%` : c.btnDownload}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => selectVoice(v)}
                          disabled={isActive}
                          style={!isActive ? { backgroundColor: 'var(--ui-interactive)' } : undefined}
                          className={`min-h-[36px] px-3 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-opacity ${
                            isActive
                              ? 'bg-emerald-600 text-white opacity-95'
                              : 'text-white hover:opacity-95'
                          }`}
                        >
                          {isActive && <CheckCircle2 className="w-3.5 h-3.5" />}
                          <span>{isActive ? c.btnActive : c.btnSelect}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
