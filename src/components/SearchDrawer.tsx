import { useState, useEffect, useRef } from 'react';
import {
  Search,
  X,
  MapPin,
  Home,
  Briefcase,
  Star,
  Clock,
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  Pencil,
  Trash2,
  Check,
  Fuel,
  Utensils,
  ShoppingCart,
  Hospital,
  ParkingSquare,
  Trees,
  Scissors,
  GraduationCap,
  Hotel,
  Pill,
  Mic,
} from 'lucide-react';
import { PlaceResult, GeoPoint, PoiCategory, SupportedLanguage } from '../types/navigation';
import { Translations } from '../i18n/translations';
import { searchPlaces, SearchResponse } from '../engines/search/searchEngine';
import {
  getSavedPlaces,
  getRecentDestinations,
  addRecentDestination,
  findSavedPlaceForResult,
  saveSavedPlaceEntry,
  updateSavedPlaceEntry,
  deleteSavedPlaceEntry,
  isValidPlaceCoordinates,
  SavedPlace,
  SavedPlaceType,
} from '../engines/storage/savedPlacesStore';

interface SearchDrawerProps {
  open: boolean;
  onClose: () => void;
  t: Translations;
  lang?: SupportedLanguage;
  near: GeoPoint | null;
  isOnline?: boolean;
  externalQuery?: { text: string; seq: number } | null;
  onSelectPlace: (place: PlaceResult, rawQuery?: string) => void;
  onStartVoiceSearch?: () => void;
  voiceListening?: boolean;
}

interface SavedPlacesCopy {
  sectionTitle: string;
  emptyHint: string;
  savePlace: string;
  saved: string;
  edit: string;
  delete: string;
  confirmDelete: string;
  cancel: string;
  save: string;
  customNameLabel: string;
  customNamePlaceholder: string;
  addressLabel: string;
  categoryLabel: string;
  invalidNameError: string;
  invalidCoordsError: string;
  offlineIndexBadge: string;
  offlineIndexHint: (count: number) => string;
  offlineEmptyIndex: string;
  missingHouseNumbers: string;
  categories: Record<SavedPlaceType, string>;
}

const SAVED_COPY: Record<SupportedLanguage, SavedPlacesCopy> = {
  ar: {
    sectionTitle: 'الأماكن المحفوظة والمفضلة',
    emptyHint: 'ابحث عن عنوان واضغط على أيقونة الحفظ لإضافته إلى المنزل أو العمل أو المدرسة أو المفضلة.',
    savePlace: 'حفظ المكان',
    saved: 'محفوظ',
    edit: 'تعديل',
    delete: 'حذف',
    confirmDelete: 'تأكيد الحذف',
    cancel: 'إلغاء',
    save: 'حفظ',
    customNameLabel: 'الاسم',
    customNamePlaceholder: 'أدخل اسماً مخصصاً للمكان',
    addressLabel: 'العنوان',
    categoryLabel: 'التصنيف',
    invalidNameError: 'يرجى إدخال اسم صالح للمكان.',
    invalidCoordsError: 'لا يمكن حفظ هذا المكان لعدم توفر إحداثيات جغرافية صحيحة.',
    offlineIndexBadge: 'محلي',
    offlineIndexHint: (count) =>
      `وضع بدون إنترنت: النتائج مقيّدة على الفهرس المحلي المتوفر (${count} مكان).`,
    offlineEmptyIndex:
      'وضع بدون إنترنت: لا يوجد فهرس أماكن محلي مفهرس لهذه المنطقة بعد. استخدم الأماكن المحفوظة أو الإحداثيات.',
    missingHouseNumbers:
      'تنبيه: أرقام المنازل التفصيلية غير متوفرة في ملف PMTiles / الفهرس المحلي الحالي. يمكنك البحث باسم الشارع أو المدينة.',
    categories: {
      home: 'المنزل',
      work: 'العمل',
      school: 'المدرسة',
      favorite: 'المفضلة',
    },
  },
  de: {
    sectionTitle: 'Gespeicherte Orte & Favoriten',
    emptyHint: 'Suche eine Adresse und tippe auf das Speichern-Symbol für Zuhause, Arbeit, Schule oder Favorit.',
    savePlace: 'Ort speichern',
    saved: 'Gespeichert',
    edit: 'Bearbeiten',
    delete: 'Löschen',
    confirmDelete: 'Löschen bestätigen',
    cancel: 'Abbrechen',
    save: 'Speichern',
    customNameLabel: 'Name',
    customNamePlaceholder: 'Eigenen Namen eingeben',
    addressLabel: 'Adresse',
    categoryLabel: 'Kategorie',
    invalidNameError: 'Bitte gib einen gültigen Namen ein.',
    invalidCoordsError: 'Dieser Ort hat keine gültigen Koordinaten und kann nicht gespeichert werden.',
    offlineIndexBadge: 'Offline',
    offlineIndexHint: (count) =>
      `Offline-Modus: Ergebnisse sind auf den lokalen Index beschränkt (${count} Orte).`,
    offlineEmptyIndex:
      'Offline-Modus: Für diese Region ist noch kein lokaler Suchindex vorhanden. Nutze Favoriten oder Koordinaten.',
    missingHouseNumbers:
      'Hinweis: Genaue Hausnummern sind in der aktuellen PMTiles-Datei bzw. im lokalen Index nicht enthalten. Suche nach Straßenname oder Ort.',
    categories: {
      home: 'Zuhause',
      work: 'Arbeit',
      school: 'Schule',
      favorite: 'Favorit',
    },
  },
  en: {
    sectionTitle: 'Saved & Favorite Places',
    emptyHint: 'Search for a place and tap the bookmark icon to save it as Home, Work, School, or a Favorite.',
    savePlace: 'Save place',
    saved: 'Saved',
    edit: 'Edit',
    delete: 'Delete',
    confirmDelete: 'Confirm delete',
    cancel: 'Cancel',
    save: 'Save',
    customNameLabel: 'Name',
    customNamePlaceholder: 'Enter a custom name',
    addressLabel: 'Address',
    categoryLabel: 'Category',
    invalidNameError: 'Please enter a valid place name.',
    invalidCoordsError: 'This place cannot be saved because its coordinates are invalid.',
    offlineIndexBadge: 'Offline',
    offlineIndexHint: (count) =>
      `Offline mode: results are restricted to the local index (${count} places).`,
    offlineEmptyIndex:
      'Offline mode: no local place index is stored yet. Use saved places or coordinates.',
    missingHouseNumbers:
      'Note: exact house numbers are not available in the current PMTiles archive / local index. Try searching by street name or city.',
    categories: {
      home: 'Home',
      work: 'Work',
      school: 'School',
      favorite: 'Favorite',
    },
  },
  tr: {
    sectionTitle: 'Kayıtlı ve Favori Yerler',
    emptyHint: 'Bir yer arayın ve Ev, İş, Okul veya Favori olarak kaydetmek için yer imi simgesine dokunun.',
    savePlace: 'Yeri kaydet',
    saved: 'Kayıtlı',
    edit: 'Düzenle',
    delete: 'Sil',
    confirmDelete: 'Silmeyi onayla',
    cancel: 'İptal',
    save: 'Kaydet',
    customNameLabel: 'Ad',
    customNamePlaceholder: 'Özel bir ad girin',
    addressLabel: 'Adres',
    categoryLabel: 'Kategori',
    invalidNameError: 'Lütfen geçerli bir yer adı girin.',
    invalidCoordsError: 'Geçerli koordinatlar olmadığı için bu yer kaydedilemez.',
    offlineIndexBadge: 'Çevrimdışı',
    offlineIndexHint: (count) =>
      `Çevrimdışı mod: sonuçlar yerel dizinle sınırlıdır (${count} yer).`,
    offlineEmptyIndex:
      'Çevrimdışı mod: henüz yerel yer dizini yok. Kayıtlı yerleri veya koordinatları kullanın.',
    missingHouseNumbers:
      'Uyarı: Mevcut PMTiles dosyasında / yerel dizinde bina numaraları bulunmuyor. Sokak adı veya şehirle arayın.',
    categories: {
      home: 'Ev',
      work: 'İş',
      school: 'Okul',
      favorite: 'Favori',
    },
  },
};

const QUICK_CATEGORIES: { id: PoiCategory; icon: typeof Fuel }[] = [
  { id: 'fuel', icon: Fuel },
  { id: 'supermarket', icon: ShoppingCart },
  { id: 'restaurant', icon: Utensils },
  { id: 'hospital', icon: Hospital },
  { id: 'pharmacy', icon: Pill },
  { id: 'parking', icon: ParkingSquare },
  { id: 'playground', icon: Trees },
  { id: 'driving_school', icon: GraduationCap },
  { id: 'hairdresser', icon: Scissors },
  { id: 'hotel', icon: Hotel },
];

const SAVED_CATEGORY_OPTIONS: { id: SavedPlaceType; icon: typeof Home }[] = [
  { id: 'home', icon: Home },
  { id: 'work', icon: Briefcase },
  { id: 'school', icon: GraduationCap },
  { id: 'favorite', icon: Star },
];

function getSavedCategoryIcon(type: SavedPlaceType) {
  switch (type) {
    case 'home':
      return Home;
    case 'work':
      return Briefcase;
    case 'school':
      return GraduationCap;
    default:
      return Star;
  }
}

export function SearchDrawer({
  open,
  onClose,
  t,
  lang,
  near,
  isOnline: _isOnline,
  externalQuery,
  onSelectPlace,
  onStartVoiceSearch,
  voiceListening,
}: SearchDrawerProps) {
  const resolvedLang: SupportedLanguage = lang ?? (t.dir === 'rtl' ? 'ar' : 'de');
  const copy = SAVED_COPY[resolvedLang];

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PlaceResult[]>([]);
  const [searchMeta, setSearchMeta] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [savedPlaces, setSavedPlaces] = useState<SavedPlace[]>([]);
  const [recentDestinations, setRecentDestinations] = useState<PlaceResult[]>([]);
  const [activeCategory, setActiveCategory] = useState<PoiCategory | null>(null);

  // Inline save form state for a search result
  const [savingPlaceId, setSavingPlaceId] = useState<string | null>(null);
  const [saveCategory, setSaveCategory] = useState<SavedPlaceType>('favorite');
  const [saveName, setSaveName] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);

  // Inline edit/delete state for saved places
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editCategory, setEditCategory] = useState<SavedPlaceType>('favorite');
  const [editName, setEditName] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const reqSeqRef = useRef(0);

  const cancelPendingSearch = () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
  };

  const refreshStoredLists = () => {
    setSavedPlaces(getSavedPlaces());
    setRecentDestinations(getRecentDestinations());
  };

  useEffect(() => {
    if (open) {
      refreshStoredLists();
      setSavingPlaceId(null);
      setEditingKey(null);
      setConfirmDeleteKey(null);
      setSaveError(null);
      setEditError(null);
      setTimeout(() => inputRef.current?.focus(), 100);
    } else {
      cancelPendingSearch();
    }
    return () => cancelPendingSearch();
  }, [open]);

  const executeSearch = async (text: string) => {
    cancelPendingSearch();
    const seq = ++reqSeqRef.current;
    const controller = new AbortController();
    searchAbortRef.current = controller;
    setLoading(true);
    try {
      const res = await searchPlaces(
        {
          query: text,
          near,
          lang: resolvedLang,
          offlineOnly: _isOnline === false,
        },
        controller.signal
      );
      if (seq !== reqSeqRef.current || controller.signal.aborted) return;
      setResults(res.results);
      setSearchMeta(res);
    } catch (err) {
      if (controller.signal.aborted || seq !== reqSeqRef.current) return;
      console.error('[SearchDrawer] Search error:', err);
      setResults([]);
      setSearchMeta(null);
    } finally {
      if (seq === reqSeqRef.current) {
        searchAbortRef.current = null;
        setLoading(false);
      }
    }
  };

  const handleSearchText = (text: string, immediate = false) => {
    setQuery(text);
    setActiveCategory(null);
    setSavingPlaceId(null);
    setSaveError(null);
    cancelPendingSearch();
    if (!text || text.trim().length < 2) {
      reqSeqRef.current++;
      setResults([]);
      setSearchMeta(null);
      setLoading(false);
      return;
    }
    if (immediate) {
      void executeSearch(text);
      return;
    }
    setLoading(true);
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void executeSearch(text);
    }, 250);
  };

  useEffect(() => {
    if (!externalQuery) return;
    if (externalQuery.text.trim()) {
      handleSearchText(externalQuery.text, true);
    } else {
      cancelPendingSearch();
      reqSeqRef.current++;
      setQuery('');
      setResults([]);
      setSearchMeta(null);
      setActiveCategory(null);
      setSavingPlaceId(null);
      setSaveError(null);
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalQuery?.seq, externalQuery?.text]);

  const handleCategorySearch = async (category: PoiCategory) => {
    cancelPendingSearch();
    const seq = ++reqSeqRef.current;
    const controller = new AbortController();
    searchAbortRef.current = controller;
    setActiveCategory(category);
    setSavingPlaceId(null);
    setSaveError(null);
    setLoading(true);
    try {
      const res = await searchPlaces(
        {
          query: '',
          category,
          near,
          lang: resolvedLang,
          offlineOnly: _isOnline === false,
        },
        controller.signal
      );
      if (seq !== reqSeqRef.current || controller.signal.aborted) return;
      setResults(res.results);
      setSearchMeta(res);
    } catch (err) {
      if (controller.signal.aborted || seq !== reqSeqRef.current) return;
      console.error('[SearchDrawer] Category search error:', err);
      setResults([]);
      setSearchMeta(null);
    } finally {
      if (seq === reqSeqRef.current) {
        searchAbortRef.current = null;
        setLoading(false);
      }
    }
  };

  const openSaveFormForResult = (place: PlaceResult) => {
    if (savingPlaceId === place.id) {
      setSavingPlaceId(null);
      setSaveError(null);
      return;
    }
    const existing = findSavedPlaceForResult(place);
    setSavingPlaceId(place.id);
    setSaveCategory(existing?.type ?? 'favorite');
    setSaveName(existing?.name ?? place.name);
    setSaveError(null);
  };

  const commitSaveResult = (place: PlaceResult) => {
    const trimmed = saveName.trim();
    if (!trimmed) {
      setSaveError(copy.invalidNameError);
      return;
    }
    if (!isValidPlaceCoordinates(place.lat, place.lon)) {
      setSaveError(copy.invalidCoordsError);
      return;
    }
    const address = place.subtitle || `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}`;
    const res = saveSavedPlaceEntry({
      name: trimmed,
      address,
      lat: place.lat,
      lon: place.lon,
      category: saveCategory,
      place,
    });
    if (!res.ok) {
      setSaveError(res.error === 'invalid_name' ? copy.invalidNameError : copy.invalidCoordsError);
      return;
    }
    refreshStoredLists();
    setSavingPlaceId(null);
    setSaveError(null);
  };

  const getSavedKey = (sp: SavedPlace) => `${sp.type}:${sp.id}`;

  const openEditForm = (sp: SavedPlace) => {
    const key = getSavedKey(sp);
    if (editingKey === key) {
      setEditingKey(null);
      setEditError(null);
      return;
    }
    setConfirmDeleteKey(null);
    setEditingKey(key);
    setEditCategory(sp.type);
    setEditName(sp.name);
    setEditAddress(sp.address ?? '');
    setEditError(null);
  };

  const commitEdit = (sp: SavedPlace) => {
    const trimmed = editName.trim();
    if (!trimmed) {
      setEditError(copy.invalidNameError);
      return;
    }
    const res = updateSavedPlaceEntry(
      { originalId: sp.id, originalType: sp.type },
      {
        name: trimmed,
        address: editAddress.trim(),
        category: editCategory,
        lat: sp.lat,
        lon: sp.lon,
      }
    );
    if (!res.ok) {
      setEditError(res.error === 'invalid_name' ? copy.invalidNameError : copy.invalidCoordsError);
      return;
    }
    refreshStoredLists();
    setEditingKey(null);
    setEditError(null);
  };

  const handleDeleteSaved = (sp: SavedPlace) => {
    deleteSavedPlaceEntry({ id: sp.id, type: sp.type });
    refreshStoredLists();
    setConfirmDeleteKey(null);
    if (editingKey === getSavedKey(sp)) {
      setEditingKey(null);
    }
  };

  const handleChooseSavedPlace = (sp: SavedPlace) => {
    if (!isValidPlaceCoordinates(sp.lat, sp.lon)) return;
    const target: PlaceResult = {
      id: sp.id,
      name: sp.name,
      lat: sp.lat,
      lon: sp.lon,
      subtitle: sp.address || `${sp.lat.toFixed(5)}, ${sp.lon.toFixed(5)}`,
      category: 'poi',
      source: 'offline',
    };
    addRecentDestination(target);
    onSelectPlace(target);
    onClose();
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 backdrop-blur-sm p-4 md:p-8 animate-in fade-in duration-200">
      <div
        dir={t.dir}
        className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header Search Bar */}
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/90 flex items-center gap-3">
          <div className="relative flex-1">
            <Search className="absolute start-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => handleSearchText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSearchText(query, true);
                }
              }}
              placeholder={t.searchPlaceholder || 'Search places, coordinates, or autobahn...'}
              style={{ outlineColor: 'var(--ui-interactive)' }}
              className={`w-full bg-white dark:bg-slate-800/90 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 rounded-xl ps-12 py-3 text-base focus:outline-2 transition-all shadow-inner ${
                onStartVoiceSearch ? (query ? 'pe-20' : 'pe-12') : 'pe-10'
              }`}
            />
            <div className="absolute end-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    cancelPendingSearch();
                    reqSeqRef.current++;
                    setQuery('');
                    setResults([]);
                    setSearchMeta(null);
                    setActiveCategory(null);
                    setSavingPlaceId(null);
                    setSaveError(null);
                    setLoading(false);
                  }}
                  aria-label={t.close}
                  className="p-1.5 text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
              {onStartVoiceSearch && (
                <button
                  type="button"
                  onClick={onStartVoiceSearch}
                  aria-label={t.voiceSearchLabel}
                  title={t.voiceSearchLabel}
                  className={`p-1.5 rounded-lg transition-colors ${
                    voiceListening
                      ? 'bg-blue-600 text-white animate-pulse'
                      : 'text-slate-500 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-700/70'
                  }`}
                >
                  <Mic className="w-5 h-5" />
                </button>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="p-3 bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Categories / Quick Filters */}
        <div className="px-4 py-3 bg-slate-100/70 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800/80 flex items-center gap-2 overflow-x-auto no-scrollbar">
          {QUICK_CATEGORIES.map((cat) => {
            const Icon = cat.icon;
            const isSelected = activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => void handleCategorySearch(cat.id)}
                style={
                  isSelected
                    ? { backgroundColor: 'var(--ui-interactive)', borderColor: 'var(--ui-interactive)' }
                    : undefined
                }
                className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all border ${
                  isSelected
                    ? 'text-white shadow-sm'
                    : 'bg-white dark:bg-slate-800/80 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700/60'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{t.categories[cat.id] || cat.id}</span>
              </button>
            );
          })}
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-5 panel-scroll">
          {loading && (
            <div
              className="flex items-center justify-center py-12 gap-3"
              style={{ color: 'var(--ui-interactive)' }}
            >
              <div
                className="w-6 h-6 border-2 border-t-transparent rounded-full animate-spin"
                style={{ borderColor: 'var(--ui-interactive)', borderTopColor: 'transparent' }}
              />
              <span className="text-sm font-medium">{t.searching || 'Searching maps...'}</span>
            </div>
          )}

          {/* Clear offline local-index & house-number notices (only shown on genuine online failure / offlineMode) */}
          {!loading && searchMeta?.offlineMode && (query.trim().length >= 2 || activeCategory !== null) && (
            <div className="space-y-2">
              <div className="px-3 py-2 rounded-xl border border-slate-300/90 dark:border-slate-700 bg-slate-100/90 dark:bg-slate-800/80 text-xs text-slate-700 dark:text-slate-200 leading-relaxed space-y-1">
                <div>
                  {searchMeta.offlineIndexCount > 0
                    ? copy.offlineIndexHint(searchMeta.localIndexTotal)
                    : resolvedLang === 'ar'
                      ? 'وضع بدون إنترنت: لم يتم العثور على نتيجة حقيقية داخل Offline-Index المحلي لهذا البحث.'
                      : resolvedLang === 'de'
                        ? 'Offline-Modus: Kein echter Treffer im lokalen Offline-Index für diese Suche gefunden.'
                        : resolvedLang === 'tr'
                          ? 'Çevrimdışı mod: Bu arama için yerel Offline-Index içinde gerçek sonuç bulunamadı.'
                          : 'Offline mode: no real match found in the local Offline-Index for this query.'}
                </div>
                {searchMeta.offlineIndexCount === 0 && searchMeta.historyCount > 0 && (
                  <div className="text-amber-800 dark:text-amber-300 font-medium">
                    {resolvedLang === 'ar'
                      ? 'النتائج المعروضة أدناه قادمة من المحفوظات/السجل (Verlauf) وليست من فهرس NRW المحلي.'
                      : resolvedLang === 'de'
                        ? 'Die unten angezeigten Treffer stammen nur aus dem Verlauf/Favoriten — nicht aus dem lokalen NRW Offline-Index.'
                        : resolvedLang === 'tr'
                          ? 'Aşağıdaki sonuçlar yalnızca geçmiş/favorilerden (Verlauf) geliyor — yerel NRW dizininden değil.'
                          : 'Matches shown below come only from saved history (Verlauf) — not from the local NRW Offline-Index.'}
                  </div>
                )}
                {searchMeta.offlineIndexDiagnostic && (
                  <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 break-words">
                    {searchMeta.offlineIndexDiagnostic}
                  </div>
                )}
              </div>
              {searchMeta.missingHouseNumbersNotice && (
                <div
                  className={`px-3 py-2 rounded-xl border text-xs leading-relaxed ${
                    searchMeta.offlineIndexCount > 0
                      ? 'border-amber-300/80 dark:border-amber-800/70 bg-amber-50/90 dark:bg-amber-950/35 text-amber-900 dark:text-amber-200'
                      : 'border-red-300/80 dark:border-red-800/80 bg-red-50/90 dark:bg-red-950/40 text-red-800 dark:text-red-200'
                  }`}
                >
                  {copy.missingHouseNumbers}
                </div>
              )}
            </div>
          )}

          {/* Subtle notice when exact house number wasn't found and street+city fallback returned results */}
          {!loading &&
            searchMeta?.usedStreetFallback &&
            searchMeta?.fallbackQuery &&
            (searchMeta?.offlineIndexCount ?? 0) > 0 && (
              <div className="px-3 py-2 rounded-xl border border-sky-200 dark:border-sky-800/70 bg-sky-50/90 dark:bg-sky-950/40 text-xs text-sky-900 dark:text-sky-200 leading-relaxed">
                {resolvedLang === 'ar'
                  ? `لم يتم العثور على رقم المنزل المحدد، تم عرض نتائج الشارع: ${searchMeta.fallbackQuery}`
                  : resolvedLang === 'de'
                    ? `Hausnummer nicht gefunden – Ergebnisse für Straße: ${searchMeta.fallbackQuery}`
                    : resolvedLang === 'tr'
                      ? `Bina numarası bulunamadı – sokak sonuçları: ${searchMeta.fallbackQuery}`
                      : `House number not found — showing street results: ${searchMeta.fallbackQuery}`}
              </div>
            )}

          {/* Search Results strictly grouped by source: Offline-Index / Online / Verlauf / Cache */}
          {!loading && results.length > 0 && (() => {
            const getSourceBadge = (place: PlaceResult) => {
              const detail =
                place.sourceDetail ?? (place.source === 'online' ? 'online' : 'offline-index');
              if (detail === 'history') {
                return {
                  label: 'Verlauf',
                  cls: 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800',
                };
              }
              if (detail === 'cache') {
                return {
                  label: 'Cache',
                  cls: 'bg-slate-200 text-slate-800 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-600',
                };
              }
              if (detail === 'coords') {
                return {
                  label: 'GPS',
                  cls: 'bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-200 dark:border-indigo-800',
                };
              }
              if (detail === 'online') {
                return {
                  label: 'Online',
                  cls: 'bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-950/60 dark:text-sky-200 dark:border-sky-800',
                };
              }
              return {
                label: 'Offline-Index',
                cls: 'bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800',
              };
            };

            const offlineIdxList = searchMeta?.offlineIndexResults ?? [];
            const historyList = searchMeta?.historyResults ?? [];
            const cacheList = searchMeta?.cacheResults ?? [];
            const onlineList = results.filter((r) => (r.sourceDetail ?? (r.source === 'online' ? 'online' : 'offline-index')) === 'online');

            const sections: Array<{
              key: string;
              title: string;
              badgeLabel: string;
              badgeCls: string;
              items: PlaceResult[];
            }> = [];

            if (onlineList.length > 0 && !searchMeta?.offlineMode) {
              sections.push({
                key: 'online',
                title: 'Online',
                badgeLabel: 'Online',
                badgeCls: 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-200',
                items: onlineList,
              });
            }
            if (offlineIdxList.length > 0) {
              sections.push({
                key: 'offline-index',
                title: 'Offline-Index',
                badgeLabel: 'Offline-Index',
                badgeCls: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200',
                items: offlineIdxList,
              });
            }
            if (historyList.length > 0) {
              sections.push({
                key: 'history',
                title: 'Verlauf',
                badgeLabel: 'Verlauf',
                badgeCls: 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200',
                items: historyList,
              });
            }
            if (cacheList.length > 0) {
              sections.push({
                key: 'cache',
                title: 'Cache',
                badgeLabel: 'Cache',
                badgeCls: 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200',
                items: cacheList,
              });
            }

            if (sections.length === 0) {
              sections.push({
                key: 'all',
                title: t.searchTitle || 'Results',
                badgeLabel: searchMeta?.offlineMode ? 'Offline-Index' : 'Online',
                badgeCls: 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200',
                items: results,
              });
            }

            return (
              <div className="space-y-4">
                {sections.map((section) => (
                  <div key={section.key} className="space-y-2">
                    <div className="flex items-center justify-between px-1">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        {section.title} ({section.items.length})
                      </h3>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${section.badgeCls}`}>
                        {section.badgeLabel}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {section.items.map((place) => {
                        const alreadySaved = findSavedPlaceForResult(place);
                        const isSavingThis = savingPlaceId === place.id;
                        const canSaveCoords = isValidPlaceCoordinates(place.lat, place.lon);
                        const srcBadge = getSourceBadge(place);
                  return (
                    <div
                      key={place.id}
                      className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/60 rounded-xl overflow-hidden transition-all"
                    >
                      <div className="flex items-center gap-1.5 pe-2">
                        <button
                          type="button"
                          onClick={() => {
                            addRecentDestination(place);
                            onSelectPlace(place, query.trim() || undefined);
                            onClose();
                          }}
                          className="flex-1 min-w-0 text-start p-3 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-3 group"
                        >
                          <div
                            style={{ backgroundColor: 'var(--ui-soft)', color: 'var(--ui-interactive)' }}
                            className="p-2.5 rounded-lg transition-colors shrink-0"
                          >
                            <MapPin className="w-4 h-4" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {place.name}
                              </span>
                              <span
                                title={place.sourceOrigin || srcBadge.label}
                                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border shrink-0 ${srcBadge.cls}`}
                              >
                                {srcBadge.label}
                              </span>
                            </div>
                            <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              {place.subtitle || `${place.lat.toFixed(4)}, ${place.lon.toFixed(4)}`}
                            </div>
                          </div>
                          <ArrowRight
                            className="w-4 h-4 shrink-0 transition-transform group-hover:translate-x-0.5"
                            style={{ color: 'var(--ui-interactive)' }}
                          />
                        </button>

                        <button
                          type="button"
                          onClick={() => openSaveFormForResult(place)}
                          disabled={!canSaveCoords}
                          aria-label={alreadySaved ? copy.saved : copy.savePlace}
                          title={alreadySaved ? copy.saved : copy.savePlace}
                          style={
                            alreadySaved || isSavingThis
                              ? {
                                  backgroundColor: 'var(--ui-soft)',
                                  color: 'var(--ui-interactive)',
                                  borderColor: 'var(--ui-soft-border)',
                                }
                              : undefined
                          }
                          className={`p-2.5 rounded-lg border shrink-0 transition-colors disabled:opacity-40 ${
                            alreadySaved || isSavingThis
                              ? ''
                              : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
                          }`}
                        >
                          {alreadySaved ? (
                            <BookmarkCheck className="w-4 h-4" />
                          ) : (
                            <Bookmark className="w-4 h-4" />
                          )}
                        </button>
                      </div>

                      {isSavingThis && (
                        <div className="px-3 pb-3 pt-2 border-t border-slate-200/80 dark:border-slate-700/70 bg-white/80 dark:bg-slate-900/70 space-y-2.5">
                          <div>
                            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
                              {copy.categoryLabel}
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                              {SAVED_CATEGORY_OPTIONS.map((opt) => {
                                const OptIcon = opt.icon;
                                const active = saveCategory === opt.id;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => setSaveCategory(opt.id)}
                                    style={
                                      active
                                        ? {
                                            backgroundColor: 'var(--ui-control-active-bg)',
                                            borderColor: 'var(--ui-control-active-border)',
                                            color: 'var(--ui-control-active-text)',
                                          }
                                        : undefined
                                    }
                                    className={`flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-semibold border transition-colors ${
                                      active
                                        ? ''
                                        : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                                    }`}
                                  >
                                    <OptIcon className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{copy.categories[opt.id]}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div>
                            <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                              {copy.customNameLabel}
                            </label>
                            <input
                              type="text"
                              value={saveName}
                              onChange={(e) => {
                                setSaveName(e.target.value);
                                if (saveError) setSaveError(null);
                              }}
                              placeholder={copy.customNamePlaceholder}
                              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                            />
                          </div>

                          <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2">
                            <span className="truncate max-w-full">
                              {place.subtitle || `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}`}
                            </span>
                            <span className="font-data shrink-0">
                              {place.lat.toFixed(5)}, {place.lon.toFixed(5)}
                            </span>
                          </div>

                          {saveError && (
                            <p className="text-xs font-medium text-red-600 dark:text-red-400">
                              {saveError}
                            </p>
                          )}

                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setSavingPlaceId(null);
                                setSaveError(null);
                              }}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200"
                            >
                              {copy.cancel}
                            </button>
                            <button
                              type="button"
                              onClick={() => commitSaveResult(place)}
                              style={{
                                backgroundColor: 'var(--ui-control-active-bg)',
                                color: 'var(--ui-control-active-text)',
                              }}
                              className="px-4 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>{copy.save}</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            );
          })()}

          {!loading && (query.trim().length >= 2 || activeCategory !== null) && results.length === 0 && (
            <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
              {t.noResults}
            </div>
          )}

          {/* Recent Destinations */}
          {!loading && query.length === 0 && activeCategory === null && recentDestinations.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-1 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" />
                {t.savedRecent || 'Recent Destinations'}
              </h3>
              <div className="space-y-1.5">
                {recentDestinations.slice(0, 5).map((dest) => (
                  <button
                    key={dest.id}
                    type="button"
                    onClick={() => {
                      onSelectPlace(dest);
                      onClose();
                    }}
                    className="w-full text-start p-2.5 bg-slate-50 dark:bg-slate-800/30 hover:bg-slate-100 dark:hover:bg-slate-800/70 border border-slate-200/80 dark:border-slate-800 rounded-xl transition-all flex items-center gap-3 group"
                  >
                    <Clock
                      className="w-4 h-4 shrink-0"
                      style={{ color: 'var(--ui-interactive)' }}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-200 truncate">
                        {dest.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {dest.subtitle || `${dest.lat.toFixed(3)}, ${dest.lon.toFixed(3)}`}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Saved & Favorite Places (occupying the freed bottom section cleanly) */}
          {!loading && query.length === 0 && activeCategory === null && (
            <div className="space-y-2.5 pt-1 border-t border-slate-200/80 dark:border-slate-800">
              <div className="flex items-center justify-between px-1 pt-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Star className="w-3.5 h-3.5" style={{ color: 'var(--ui-interactive)' }} />
                  <span>{copy.sectionTitle}</span>
                </h3>
                {savedPlaces.length > 0 && (
                  <span className="text-[11px] font-data text-slate-400">
                    {savedPlaces.length}
                  </span>
                )}
              </div>

              {savedPlaces.length === 0 ? (
                <div className="p-4 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/30 text-center text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  {copy.emptyHint}
                </div>
              ) : (
                <div className="space-y-2">
                  {savedPlaces.map((sp) => {
                    const key = getSavedKey(sp);
                    const Icon = getSavedCategoryIcon(sp.type);
                    const isEditing = editingKey === key;
                    const isConfirmingDelete = confirmDeleteKey === key;

                    return (
                      <div
                        key={key}
                        className="bg-slate-50 dark:bg-slate-800/45 border border-slate-200 dark:border-slate-700/60 rounded-xl overflow-hidden transition-all"
                      >
                        <div className="flex items-center gap-1.5 pe-2">
                          <button
                            type="button"
                            onClick={() => handleChooseSavedPlace(sp)}
                            className="flex-1 min-w-0 p-3 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-3 text-start"
                          >
                            <div
                              style={{
                                backgroundColor: 'var(--ui-soft)',
                                color: 'var(--ui-interactive)',
                              }}
                              className="p-2.5 rounded-lg shrink-0"
                            >
                              <Icon className="w-4 h-4" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm truncate">
                                  {sp.name}
                                </span>
                                <span
                                  style={{
                                    backgroundColor: 'var(--ui-soft)',
                                    color: 'var(--ui-interactive)',
                                  }}
                                  className="text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0"
                                >
                                  {copy.categories[sp.type]}
                                </span>
                              </div>
                              <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                {sp.address || `${sp.lat.toFixed(5)}, ${sp.lon.toFixed(5)}`}
                              </div>
                            </div>
                          </button>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => openEditForm(sp)}
                              aria-label={copy.edit}
                              title={copy.edit}
                              style={
                                isEditing
                                  ? {
                                      backgroundColor: 'var(--ui-soft)',
                                      color: 'var(--ui-interactive)',
                                    }
                                  : undefined
                              }
                              className="p-2 rounded-lg text-slate-500 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-700 transition-colors"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>

                            {isConfirmingDelete ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteSaved(sp)}
                                  aria-label={copy.confirmDelete}
                                  title={copy.confirmDelete}
                                  className="p-2 rounded-lg bg-red-600 text-white hover:bg-red-700 transition-colors"
                                >
                                  <Check className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteKey(null)}
                                  aria-label={copy.cancel}
                                  title={copy.cancel}
                                  className="p-2 rounded-lg bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingKey(null);
                                  setConfirmDeleteKey(key);
                                }}
                                aria-label={copy.delete}
                                title={copy.delete}
                                className="p-2 rounded-lg text-slate-500 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>

                        {isEditing && (
                          <div className="px-3 pb-3 pt-2 border-t border-slate-200/80 dark:border-slate-700/70 bg-white/80 dark:bg-slate-900/70 space-y-2.5">
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                              {SAVED_CATEGORY_OPTIONS.map((opt) => {
                                const OptIcon = opt.icon;
                                const active = editCategory === opt.id;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => setEditCategory(opt.id)}
                                    style={
                                      active
                                        ? {
                                            backgroundColor: 'var(--ui-control-active-bg)',
                                            borderColor: 'var(--ui-control-active-border)',
                                            color: 'var(--ui-control-active-text)',
                                          }
                                        : undefined
                                    }
                                    className={`flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-semibold border transition-colors ${
                                      active
                                        ? ''
                                        : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                                    }`}
                                  >
                                    <OptIcon className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{copy.categories[opt.id]}</span>
                                  </button>
                                );
                              })}
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                                  {copy.customNameLabel}
                                </label>
                                <input
                                  type="text"
                                  value={editName}
                                  onChange={(e) => {
                                    setEditName(e.target.value);
                                    if (editError) setEditError(null);
                                  }}
                                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                                  {copy.addressLabel}
                                </label>
                                <input
                                  type="text"
                                  value={editAddress}
                                  onChange={(e) => setEditAddress(e.target.value)}
                                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                                />
                              </div>
                            </div>

                            <div className="text-[11px] font-data text-slate-400">
                              {sp.lat.toFixed(5)}, {sp.lon.toFixed(5)}
                            </div>

                            {editError && (
                              <p className="text-xs font-medium text-red-600 dark:text-red-400">
                                {editError}
                              </p>
                            )}

                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingKey(null);
                                  setEditError(null);
                                }}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200"
                              >
                                {copy.cancel}
                              </button>
                              <button
                                type="button"
                                onClick={() => commitEdit(sp)}
                                style={{
                                  backgroundColor: 'var(--ui-control-active-bg)',
                                  color: 'var(--ui-control-active-text)',
                                }}
                                className="px-4 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5"
                              >
                                <Check className="w-3.5 h-3.5" />
                                <span>{copy.save}</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
