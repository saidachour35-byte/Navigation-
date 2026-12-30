import { ManeuverType, PoiCategory, SupportedLanguage, VehicleMode } from '../types/navigation';

export interface Translations {
  appName: string;
  dir: 'rtl' | 'ltr';
  searchPlaceholder: string;
  searchTitle: string;
  noResults: string;
  searching: string;
  offlineLabel: string;
  onlineLabel: string;
  offlineReady: string;
  onlineOnly: string;
  clearSearch: string;
  close: string;
  back: string;
  cancel: string;
  save: string;
  delete: string;
  update: string;
  retry: string;
  verify: string;
  verified: string;
  unverified: string;
  download: string;
  pause: string;
  resume: string;
  installed: string;
  downloading: string;
  paused: string;
  verifying: string;
  errorLabel: string;
  downloadCurrentArea: string;
  importPmtiles: string;
  regionsTitle: string;
  regionsSubtitle: string;
  storageUsed: string;
  storageFree: string;
  installedRegions: string;
  availableRegions: string;
  cityPacks: string;
  countryPacks: string;
  bundleContentsNote: string;
  fullPackBrowserNote: string;
  tilesPhase: string;
  roadsPhase: string;
  placesPhase: string;
  verifyPhase: string;
  tileCountLabel: string;
  poiCountLabel: string;
  roadCountLabel: string;
  checksumLabel: string;
  settingsTitle: string;
  languageSetting: string;
  voiceLanguageSetting: string;
  voiceEnabledSetting: string;
  voiceVolumeSetting: string;
  testVoice: string;
  voiceAvailable: string;
  voiceMissingPack: string;
  themeSetting: string;
  themeDay: string;
  themeNight: string;
  themeAuto: string;
  mapSettingsSection: string;
  routingSettingsSection: string;
  voiceSettingsSection: string;
  performanceMode: string;
  performanceModeHint: string;
  buildings3D: string;
  tiltAngle: string;
  orientation: string;
  headingUp: string;
  northUp: string;
  units: string;
  unitKm: string;
  unitMi: string;
  vehicleMode: string;
  vehicleNames: Record<VehicleMode, string>;
  avoidTolls: string;
  avoidFerries: string;
  avoidUnpaved: string;
  avoidMotorways: string;
  autoReroute: string;
  startNavigation: string;
  stopNavigation: string;
  previewDrive: string;
  stopPreview: string;
  calculatingRoute: string;
  routeError: string;
  noOfflineGraphNote: string;
  alternativeRoutes: string;
  routeSteps: string;
  primaryRoute: string;
  alternativeLabel: string;
  etaLabel: string;
  remainingLabel: string;
  speedLabel: string;
  rerouting: string;
  arrivedTitle: string;
  arrivedSubtitle: string;
  locateMe: string;
  resumeAutoFollow: string;
  gpsActive: string;
  gpsLocating: string;
  gpsDenied: string;
  gpsUnavailable: string;
  previewModeBanner: string;
  offlineNetworkBanner: string;
  resetNorth: string;
  toggle3D: string;
  zoomIn: string;
  zoomOut: string;
  openMaps: string;
  openSettings: string;
  muteVoice: string;
  unmuteVoice: string;
  setAsOrigin: string;
  routeHere: string;
  manageOfflineMaps: string;
  poiVisibilityLabel: string;
  categories: Record<PoiCategory, string>;
  engineOfflineGraph: string;
  engineOnlineOsrm: string;
  capacitorNote: string;
  emptyInstalledRegions: string;
  noMapsInstalledWarning: string;
  exitLabel: string;
  arrivalShort: string;
  autobahnPresetsTitle: string;
  appearanceSection: string;
  appearanceIndependentNote: string;
  uiPresetsLabel: string;
  primaryColorLabel: string;
  interactiveColorLabel: string;
  routeColorLabel: string;
  surfaceColorLabel: string;
  resetColorsLabel: string;
  vehicleIconSection: string;
  basicIconsGroup: string;
  carStylesGroup: string;
  vehicleColorLabel: string;
  customColorLabel: string;
  autoMatchModeLabel: string;
  autoMatchModeHint: string;
  livePreviewLabel: string;
  demoNavButton: string;
  startDemo: string;
  pauseDemo: string;
  resumeDemo: string;
  restartDemo: string;
  exitDemo: string;
  demoLoadingRoute: string;
  demoBadgeSimulated: string;
  demoBadgeRealData: string;
  demoBadgeOfflineData: string;
  demoPausedLabel: string;
  demoJunctionApproach: string;
  demoNextLabel: string;
  skipToExit: string;
  junctionViewLabel: string;
  junctionOsmSourceTag: string;
  hideJunctionView: string;
  showJunctionView: string;
  demoPresetA3: string;
  demoPresetA57: string;
  voiceSearchLabel: string;
  voiceListening: string;
  voiceSearching: string;
  voiceConfirmQuestion: string;
  voiceListeningConfirm: string;
  voiceConfirmYes: string;
  voiceConfirmNo: string;
  voiceNotFound: string;
  voiceUnavailable: string;
  voicePermissionDenied: string;
  voiceServiceUnavailable: string;
  voiceNoMicrophone: string;
  voiceNetworkError: string;
  voiceNoSpeech: string;
  voiceStopListening: string;
  voiceStartingNav: string;
  mapStyleLabel: string;
  mapStylePhotorealistic: string;
  mapStyleHybrid3D: string;
  mapStyleNightVision: string;
  qualityTierLabel: string;
  qualityAuto: string;
  qualityUltra: string;
  qualityBalanced: string;
  qualityLite: string;
  qualityDetectedNote: string;
  terrain3DLabel: string;
  environment3DLabel: string;
  environment3DHint: string;
  ambientTrafficLabel: string;
  ambientTrafficHint: string;
  vehicle3DPreviewTitle: string;
  vehicle3DDragHint: string;
  storageTargetLabel: string;
  storageInternal: string;
  storageExternal: string;
  storageExternalHint: string;
  storageChooseFolder: string;
  priorityRegionsTitle: string;
  priorityRegionsSubtitle: string;
  europeRegionsTitle: string;
  aerialLayerLabel: string;
  demLayerLabel: string;
  vectorLayerLabel: string;
  aerialPhase: string;
  demPhase: string;
  aerialLicenseNote: string;
  representativeBadge: string;
  realDataBadge: string;
  brandLabel: string;
  addressLabel: string;
  hoursLabel: string;
  typeLabel: string;
  setNewDestination: string;
  speedLimitUnknown: string;
  speedLimitUnlimited: string;
  speedLimitKindSign: string;
  speedLimitKindStatutory: string;
  speedLimitKindZone: string;
  speedLimitKindTemporary: string;
  speedLimitSourceTitle: string;
  speedLimitNoDataNote: string;
  speedLimitOfflineTag: string;
  speedLimitOnlineTag: string;
  // Multi-page settings sections
  secLanguage: string;
  secMapAppearance: string;
  secAppColors: string;
  secDisplay: string;
  secNavigation: string;
  secRoutePreferences: string;
  secSpeedLimits: string;
  secOfflineMaps: string;
  secVehicle: string;
  secPrivacy: string;
  secAbout: string;
  // Saved places
  savedHome: string;
  savedWork: string;
  savedFavorites: string;
  savedRecent: string;
  setHomeAction: string;
  setWorkAction: string;
  addFavoriteAction: string;
  removeFavoriteAction: string;
  clearRecentAction: string;
  gpsPermissionLabel: string;
  micPermissionLabel: string;
  permissionGranted: string;
  permissionDenied: string;
  permissionPrompt: string;
  permissionGpsReason: string;
  permissionMicReason: string;
  appVersionLabel: string;
  mapDataVersionLabel: string;
  routingEngineLabel: string;
  licensesLabel: string;
  checkUpdatesLabel: string;
  updatesUpToDate: string;
  maneuvers: Record<ManeuverType, string>;
}

export const LANGUAGE_NAMES: Record<SupportedLanguage, string> = {
  ar: 'العربية',
  tr: 'Türkçe',
  de: 'Deutsch',
  en: 'English',
};

export const TRANSLATIONS: Record<SupportedLanguage, Translations> = {
  ar: {
    appName: 'Achour Navigation',
    dir: 'rtl',
    searchPlaceholder: 'ابحث عن مدينة أو شارع أو محطة وقود...',
    searchTitle: 'البحث الجغرافي',
    noResults: 'لا توجد نتائج مطابقة.',
    searching: 'جارٍ البحث...',
    offlineLabel: 'دون إنترنت',
    onlineLabel: 'عبر الإنترنت',
    offlineReady: 'جاهز للعمل دون إنترنت',
    onlineOnly: 'متاح عبر الإنترنت',
    clearSearch: 'مسح البحث',
    close: 'إغلاق',
    back: 'رجوع',
    cancel: 'إلغاء',
    save: 'حفظ',
    delete: 'حذف',
    update: 'تحديث',
    retry: 'إعادة المحاولة',
    verify: 'التحقق من السلامة',
    verified: 'تم التحقق',
    unverified: 'غير متحقق',
    download: 'تنزيل',
    pause: 'إيقاف مؤقت',
    resume: 'استكمال',
    installed: 'محمّل',
    downloading: 'جارٍ التنزيل',
    paused: 'متوقف مؤقتاً',
    verifying: 'جارٍ التحقق...',
    errorLabel: 'تعذر الإكمال',
    downloadCurrentArea: 'تنزيل المنطقة الظاهرة حالياً',
    importPmtiles: 'استيراد ملف PMTiles',
    regionsTitle: 'إدارة الخرائط دون إنترنت',
    regionsSubtitle: 'هرمية الدول والمناطق الإدارية (الولايات الألمانية الـ16 وتركيا وأوروبا)',
    storageUsed: 'المساحة المستخدمة',
    storageFree: 'المتاحة على الجهاز',
    installedRegions: 'الخرائط المحمّلة',
    availableRegions: 'المناطق المتاحة للتنزيل',
    cityPacks: 'مناطق جاهزة للتنزيل الفوري',
    countryPacks: 'الدول والمناطق الإدارية',
    bundleContentsNote: 'تُخزَّن ملفات الخريطة وشبكة الطرق وقاعدة البحث محلياً داخل الجهاز مع بصمة تحقق SHA-256.',
    fullPackBrowserNote: 'بسبب قيود مساحة المتصفح وخوادم التجزئة، تُنزّل الدول والولايات الكاملة بصيغة Geofabrik .osm.pbf عبر نسخة Android APK. يمكنك هنا تنزيل المنطقة الظاهرة حالياً على أجزاء صغيرة مع استئناف تلقائي.',
    tilesPhase: 'تنزيل مربعات الخريطة',
    roadsPhase: 'تنزيل شبكة الطرق للتوجيه',
    placesPhase: 'بناء قاعدة البحث والعناوين',
    verifyPhase: 'فحص سلامة الملفات (SHA-256)',
    tileCountLabel: 'مربع خريطة',
    poiCountLabel: 'مكان وعنوان',
    roadCountLabel: 'وصلة طريق',
    checksumLabel: 'SHA-256',
    settingsTitle: 'الإعدادات',
    languageSetting: 'لغة التطبيق',
    voiceLanguageSetting: 'لغة التوجيه الصوتي',
    voiceEnabledSetting: 'تفعيل التوجيه الصوتي',
    voiceVolumeSetting: 'مستوى الصوت',
    testVoice: 'معاينة الصوت',
    voiceAvailable: 'تم العثور على صوت محلي على الجهاز',
    voiceMissingPack: 'قد يتطلب حزمة صوت Android محلية للعمل دون إنترنت',
    themeSetting: 'المظهر',
    themeDay: 'نهاري',
    themeNight: 'ليلي',
    themeAuto: 'تلقائي',
    mapSettingsSection: 'إعدادات الخريطة',
    routingSettingsSection: 'إعدادات المسارات',
    voiceSettingsSection: 'التوجيه الصوتي',
    performanceMode: 'الوضع الخفيف (1GB RAM)',
    performanceModeHint: 'يقلل استهلاك الذاكرة والرسوميات لشاشات السيارات القديمة (Android 8.1+)',
    buildings3D: 'المباني ثلاثية الأبعاد',
    tiltAngle: 'زاوية ميل الخريطة',
    orientation: 'اتجاه الخريطة',
    headingUp: 'مع اتجاه السيارة',
    northUp: 'الشمال للأعلى',
    units: 'وحدة المسافة والسرعة',
    unitKm: 'كم / كم/س',
    unitMi: 'ميل / ميل/س',
    vehicleMode: 'وسيلة التنقل',
    vehicleNames: {
      car: 'سيارة',
      motorcycle: 'دراجة نارية',
      bicycle: 'دراجة هوائية',
      pedestrian: 'مشاة',
    },
    avoidTolls: 'تجنب الطرق المدفوعة',
    avoidFerries: 'تجنب العبارات',
    avoidUnpaved: 'تجنب الطرق غير المعبدة',
    avoidMotorways: 'تجنب الطرق السريعة',
    autoReroute: 'إعادة حساب المسار تلقائياً',
    startNavigation: 'بدء الملاحة',
    stopNavigation: 'إنهاء الملاحة',
    previewDrive: 'محاكاة القيادة',
    stopPreview: 'إيقاف المحاكاة',
    calculatingRoute: 'جارٍ حساب المسار...',
    routeError: 'تعذر حساب مسار بين النقطتين المحددتين.',
    noOfflineGraphNote: 'لا تغطي الخرائط المحمّلة كامل المسار؛ تم استخدام خادم OSRM عبر الإنترنت.',
    alternativeRoutes: 'مسارات بديلة',
    routeSteps: 'الخطوات',
    primaryRoute: 'المسار الأسرع',
    alternativeLabel: 'مسار بديل',
    etaLabel: 'الوصول',
    remainingLabel: 'المتبقي',
    speedLabel: 'كم/س',
    rerouting: 'جارٍ إعادة التوجيه...',
    arrivedTitle: 'وصلت إلى وجهتك',
    arrivedSubtitle: 'تم إتمام الرحلة بنجاح.',
    locateMe: 'تحديد موقعي',
    resumeAutoFollow: 'العودة للتتبع التلقائي',
    gpsActive: 'GPS نشط',
    gpsLocating: 'جارٍ تحديد موقعك عبر GPS...',
    gpsDenied: 'تم رفض إذن تحديد الموقع في المتصفح.',
    gpsUnavailable: 'إشارة GPS غير متوفرة حالياً.',
    previewModeBanner: 'وضع محاكاة القيادة',
    offlineNetworkBanner: 'لا يوجد اتصال بالإنترنت — يتم الاعتماد على البيانات المحمّلة محلياً',
    resetNorth: 'توجيه للشمال',
    toggle3D: 'ثلاثي الأبعاد',
    zoomIn: 'تكبير',
    zoomOut: 'تصغير',
    openMaps: 'الخرائط',
    openSettings: 'الإعدادات',
    muteVoice: 'كتم الصوت',
    unmuteVoice: 'تشغيل الصوت',
    setAsOrigin: 'تعيين كنقطة انطلاق',
    routeHere: 'التوجيه إلى هنا',
    manageOfflineMaps: 'إدارة الخرائط المحمّلة',
    poiVisibilityLabel: 'نقاط الاهتمام الظاهرة على الخريطة',
    categories: {
      city: 'مدن وبلدات',
      street: 'شوارع',
      address: 'عناوين',
      fuel: 'وقود',
      restaurant: 'مطاعم',
      cafe: 'مقاهي',
      shop: 'متاجر',
      supermarket: 'سوبر ماركت',
      parking: 'مواقف',
      pharmacy: 'صيدليات',
      hospital: 'مستشفيات',
      hotel: 'فنادق',
      playground: 'ملاعب أطفال',
      school: 'مدارس',
      hairdresser: 'حلاق / صالون',
      driving_school: 'مدرسة قيادة',
      pedestrian: 'منطقة مشاة',
      poi: 'أماكن',
    },
    engineOfflineGraph: 'محرك محلي دون إنترنت',
    engineOnlineOsrm: 'توجيه عبر OSRM (متصل)',
    capacitorNote: 'المشروع مهيأ لتصدير Android APK عبر Capacitor (Android 8.1+ / API 27).',
    emptyInstalledRegions: 'لم يتم تنزيل أي منطقة بعد. نزّل منطقة من القائمة أدناه للعمل دون إنترنت.',
    noMapsInstalledWarning: 'لتشغيل البحث والتوجيه دون إنترنت بالكامل، نزّل منطقتك من مدير الخرائط.',
    exitLabel: 'مخرج',
    arrivalShort: 'الوصول',
    autobahnPresetsTitle: 'تجربة مسارات طريق سريع حقيقية (OSRM / OSM)',
    appearanceSection: 'تخصيص ألوان الواجهة',
    appearanceIndependentNote: 'ألوان الواجهة مستقلة تماماً عن ألوان طرق الخريطة.',
    uiPresetsLabel: 'قوالب جاهزة',
    primaryColorLabel: 'اللون الأساسي واللوحات',
    interactiveColorLabel: 'الأزرار والعناصر التفاعلية',
    routeColorLabel: 'لون خط المسار',
    surfaceColorLabel: 'لون البطاقات والنوافذ',
    resetColorsLabel: 'إعادة الألوان الافتراضية',
    vehicleIconSection: 'أيقونة السيارة والملاحة',
    basicIconsGroup: 'أيقونات أساسية',
    carStylesGroup: 'فئات السيارات',
    vehicleColorLabel: 'لون المركبة',
    customColorLabel: 'لون مخصص',
    autoMatchModeLabel: 'مطابقة الأيقونة مع وسيلة التنقل',
    autoMatchModeHint: 'تتحول تلقائياً إلى دراجة أو مشاة عند تغيير وسيلة التوجيه',
    livePreviewLabel: 'معاينة مباشرة',
    demoNavButton: 'تجربة الملاحة (Demo)',
    startDemo: 'Start Demo',
    pauseDemo: 'Pause',
    resumeDemo: 'Resume',
    restartDemo: 'Restart',
    exitDemo: 'Exit Demo',
    demoLoadingRoute: 'جارٍ تحميل مسار حقيقي من OSM/OSRM...',
    demoBadgeSimulated: 'حركة تجريبية (بدون GPS)',
    demoBadgeRealData: 'بيانات طرق ومخارج حقيقية (OSRM / OSM)',
    demoBadgeOfflineData: 'بيانات طرق محلية محمّلة (OSM)',
    demoPausedLabel: 'التجربة متوقفة مؤقتاً',
    demoJunctionApproach: 'تكبير تلقائي للتقاطع/المخرج',
    demoNextLabel: 'التالي',
    skipToExit: 'انتقال للمخرج',
    junctionViewLabel: 'مشهد المخرج 3D',
    junctionOsmSourceTag: 'مشهد 3D مبني على بيانات OSM',
    hideJunctionView: 'إخفاء المشهد',
    showJunctionView: 'عرض مشهد المخرج',
    demoPresetA3: 'تجربة A3 (مخرج 34)',
    demoPresetA57: 'تجربة A57 (تقاطع A46)',
    voiceSearchLabel: 'بحث صوتي',
    voiceListening: 'تحدّث الآن وقل اسم العنوان...',
    voiceSearching: 'جارٍ البحث عن العنوان وحساب المسار...',
    voiceConfirmQuestion: 'هل تريد بدء الملاحة إلى هذه الوجهة؟',
    voiceListeningConfirm: 'قل "نعم" للبدء أو "لا" للإلغاء...',
    voiceConfirmYes: 'نعم، ابدأ',
    voiceConfirmNo: 'إلغاء',
    voiceNotFound: 'لم أجد عنواناً مطابقاً. حاول التحدث بوضوح أكثر.',
    voiceUnavailable: 'البحث الصوتي غير متوفر في هذا المتصفح أو تم رفض إذن الميكروفون.',
    voicePermissionDenied: 'تم رفض صلاحية الميكروفون. فعّل إذن الميكروفون من إعدادات المتصفح أو التطبيق.',
    voiceServiceUnavailable: 'خدمة التعرف على الصوت غير متوفرة حالياً على هذا الجهاز أو المتصفح.',
    voiceNoMicrophone: 'لم يتم العثور على ميكروفون نشط على هذا الجهاز.',
    voiceNetworkError: 'تعذر الاتصال بخدمة التعرف على الصوت. تحقق من الاتصال بالإنترنت.',
    voiceNoSpeech: 'لم يُسمع صوت. اضغط لإعادة المحاولة.',
    voiceStopListening: 'إيقاف الاستماع',
    voiceStartingNav: 'حسناً، جارٍ بدء الملاحة الآن.',
    mapStyleLabel: 'نمط الخريطة ثلاثية الأبعاد',
    mapStylePhotorealistic: 'جوية واقعية',
    mapStyleHybrid3D: 'هجينة واضحة',
    mapStyleNightVision: 'قيادة ليلية',
    qualityTierLabel: 'نظام الجودة المتكيف',
    qualityAuto: 'تلقائي',
    qualityUltra: 'فائقة (4GB+)',
    qualityBalanced: 'متوازنة',
    qualityLite: 'خفيفة (1GB)',
    qualityDetectedNote: 'ذاكرة الجهاز المكتشفة',
    terrain3DLabel: 'التضاريس والتلال ثلاثية الأبعاد',
    environment3DLabel: 'الأشجار وأعمدة الإنارة (تمثيلية)',
    environment3DHint: 'عناصر بيئية ثلاثية الأبعاد قرب ممر القيادة لزيادة الوضوح دون التأثير على البيانات الحقيقية.',
    ambientTrafficLabel: 'حركة مركبات تمثيلية على المسار',
    ambientTrafficHint: 'مركبات خفيفة توضيحية على الطرق السريعة (تُخفى تلقائياً في الوضع الخفيف).',
    vehicle3DPreviewTitle: 'معاينة السيارة ثلاثية الأبعاد',
    vehicle3DDragHint: 'اسحب لتدوير المجسم',
    storageTargetLabel: 'مكان تخزين الخرائط',
    storageInternal: 'الذاكرة الداخلية',
    storageExternal: 'SD / USB خارجي',
    storageExternalHint: 'في متصفح المعاينة تُحفظ البيانات محلياً؛ في APK يدعم Android التخزين الخارجي عبر SAF.',
    storageChooseFolder: 'اختيار مجلد خارجي',
    priorityRegionsTitle: 'الأولوية الفوتوغرافية: ألمانيا وهولندا',
    priorityRegionsSubtitle: 'صور جوية حقيقية مفتوحة الترخيص (DOP 10–20 سم في ألمانيا، PDOK 8–25 سم في هولندا) + تضاريس + توجيه.',
    europeRegionsTitle: 'بقية دول أوروبا',
    aerialLayerLabel: 'صور جوية',
    demLayerLabel: 'تضاريس DEM',
    vectorLayerLabel: 'طرق ومبانٍ وبحث',
    aerialPhase: 'جارٍ تنزيل الصور الجوية...',
    demPhase: 'جارٍ تنزيل بيانات التضاريس...',
    aerialLicenseNote: 'مصادر مفتوحة قابلة للتخزين دون إنترنت',
    representativeBadge: 'تمثيلي',
    realDataBadge: 'بيانات حقيقية',
    brandLabel: 'العلامة التجارية',
    addressLabel: 'العنوان',
    hoursLabel: 'ساعات العمل',
    typeLabel: 'النوع',
    setNewDestination: 'توجيه إلى هنا',
    speedLimitUnknown: 'غير معروف',
    speedLimitUnlimited: 'بلا حد أقصى',
    speedLimitKindSign: 'بإشارة طريق',
    speedLimitKindStatutory: 'قانوني عام',
    speedLimitKindZone: 'منطقة سرعة',
    speedLimitKindTemporary: 'قيد مؤقت',
    speedLimitSourceTitle: 'مصدر حد السرعة القانوني',
    speedLimitNoDataNote: 'لا تتوفر بيانات maxspeed مؤكدة لهذا المقطع حالياً.',
    speedLimitOfflineTag: 'محمّل دون إنترنت',
    speedLimitOnlineTag: 'بيانات حية',
    secLanguage: 'اللغة',
    secMapAppearance: 'شكل الخريطة',
    secAppColors: 'ألوان التطبيق',
    secDisplay: 'الشاشة',
    secNavigation: 'الملاحة',
    secRoutePreferences: 'تفضيلات المسار',
    secSpeedLimits: 'حدود السرعة',
    secOfflineMaps: 'الخرائط دون إنترنت',
    secVehicle: 'المركبة',
    secPrivacy: 'الخصوصية والصلاحيات',
    secAbout: 'حول التطبيق',
    savedHome: 'المنزل',
    savedWork: 'العمل',
    savedFavorites: 'المفضلات',
    savedRecent: 'الوجهات الأخيرة',
    setHomeAction: 'تعيين كمنزل',
    setWorkAction: 'تعيين كعمل',
    addFavoriteAction: 'حفظ في المفضلات',
    removeFavoriteAction: 'إزالة من المفضلات',
    clearRecentAction: 'مسح السجل الأخير',
    gpsPermissionLabel: 'صلاحية تحديد الموقع (GPS)',
    micPermissionLabel: 'صلاحية الميكروفون',
    permissionGranted: 'تم السماح',
    permissionDenied: 'مرفوض',
    permissionPrompt: 'قيد الانتظار',
    permissionGpsReason: 'يُستخدم لتحديد موقعك الحالي بدقة وتوجيهك أثناء القيادة.',
    permissionMicReason: 'يُستخدم للبحث الصوتي عن العناوين والأماكن بسرعة وسهولة.',
    appVersionLabel: 'إصدار التطبيق',
    mapDataVersionLabel: 'إصدار بيانات الخرائط',
    routingEngineLabel: 'محرك التوجيه',
    licensesLabel: 'التراخيص ومصادر البيانات',
    checkUpdatesLabel: 'فحص التحديثات',
    updatesUpToDate: 'الخرائط وتطبيقات النظام محدثة بالكامل.',
    maneuvers: {
      depart: 'انطلق',
      straight: 'تابع إلى الأمام',
      'slight-left': 'انحرف قليلاً يساراً',
      left: 'انعطف يساراً',
      'sharp-left': 'انعطف بحدة يساراً',
      'slight-right': 'انحرف قليلاً يميناً',
      right: 'انعطف يميناً',
      'sharp-right': 'انعطف بحدة يميناً',
      uturn: 'استدر للخلف',
      roundabout: 'ادخل الدوار',
      'off-ramp': 'اسلك مخرج الطريق السريع',
      'on-ramp': 'ادخل إلى الطريق السريع',
      'fork-left': 'الزم التفرّع الأيسر',
      'fork-right': 'الزم التفرّع الأيمن',
      merge: 'اندمج مع المسار',
      arrive: 'وصلت إلى الوجهة',
    },
  },
  tr: {
    appName: 'Achour Navigation',
    dir: 'ltr',
    searchPlaceholder: 'Şehir, sokak veya akaryakıt istasyonu ara...',
    searchTitle: 'Coğrafi Arama',
    noResults: 'Eşleşen sonuç bulunamadı.',
    searching: 'Aranıyor...',
    offlineLabel: 'Çevrimdışı',
    onlineLabel: 'Çevrimiçi',
    offlineReady: 'Çevrimdışı kullanıma hazır',
    onlineOnly: 'Çevrimiçi erişim',
    clearSearch: 'Aramayı temizle',
    close: 'Kapat',
    back: 'Geri',
    cancel: 'İptal',
    save: 'Kaydet',
    delete: 'Sil',
    update: 'Güncelle',
    retry: 'Tekrar Dene',
    verify: 'Doğrula',
    verified: 'Doğrulandı',
    unverified: 'Doğrulanmadı',
    download: 'İndir',
    pause: 'Duraklat',
    resume: 'Devam Et',
    installed: 'İndirildi',
    downloading: 'İndiriliyor',
    paused: 'Duraklatıldı',
    verifying: 'Doğrulanıyor...',
    errorLabel: 'Hata oluştu',
    downloadCurrentArea: 'Görünen alanı indir',
    importPmtiles: 'PMTiles dosyası ekle',
    regionsTitle: 'Çevrimdışı Harita Yöneticisi',
    regionsSubtitle: 'Ülkeler ve idari bölgeler (16 Almanya eyaleti, Türkiye ve Avrupa)',
    storageUsed: 'Kullanılan alan',
    storageFree: 'Kullanılabilir alan',
    installedRegions: 'İndirilen Haritalar',
    availableRegions: 'İndirilebilir Bölgeler',
    cityPacks: 'Anında indirilebilir bölgeler',
    countryPacks: 'Ülkeler ve İdari Bölgeler',
    bundleContentsNote: 'Harita karoları, yol ağı ve arama veritabanı SHA-256 doğrulaması ile cihazda saklanır.',
    fullPackBrowserNote: 'Tarayıcı depolama sınırları nedeniyle tam ülke/eyalet Geofabrik .osm.pbf paketleri Android APK içindir. Burada görünen alanı küçük parçalar halinde indirebilirsiniz.',
    tilesPhase: 'Harita karoları indiriliyor',
    roadsPhase: 'Rota yol ağı indiriliyor',
    placesPhase: 'Yerel arama dizini oluşturuluyor',
    verifyPhase: 'Dosya bütünlüğü kontrol ediliyor (SHA-256)',
    tileCountLabel: 'harita karosu',
    poiCountLabel: 'yer ve adres',
    roadCountLabel: 'yol segmenti',
    checksumLabel: 'SHA-256',
    settingsTitle: 'Ayarlar',
    languageSetting: 'Uygulama Dili',
    voiceLanguageSetting: 'Sesli Yönlendirme Dili',
    voiceEnabledSetting: 'Sesli Yönlendirme',
    voiceVolumeSetting: 'Ses Seviyesi',
    testVoice: 'Sesi Önizle',
    voiceAvailable: 'Cihazda yerel ses bulundu',
    voiceMissingPack: 'Çevrimdışı için Android yerel ses paketi gerekebilir',
    themeSetting: 'Görünüm',
    themeDay: 'Gündüz',
    themeNight: 'Gece',
    themeAuto: 'Otomatik',
    mapSettingsSection: 'Harita Ayarları',
    routingSettingsSection: 'Rota Ayarları',
    voiceSettingsSection: 'Sesli Yönlendirme',
    performanceMode: 'Hafif Mod (1GB RAM)',
    performanceModeHint: 'Eski araç ekranları (Android 8.1+) için bellek ve grafik yükünü azaltır',
    buildings3D: '3D Binalar',
    tiltAngle: 'Harita Eğim Açısı',
    orientation: 'Harita Yönü',
    headingUp: 'Gidiş yönü yukarı',
    northUp: 'Kuzey yukarı',
    units: 'Mesafe ve Hız Birimi',
    unitKm: 'km / km/s',
    unitMi: 'mil / mph',
    vehicleMode: 'Ulaşım Türü',
    vehicleNames: {
      car: 'Araba',
      motorcycle: 'Motosiklet',
      bicycle: 'Bisiklet',
      pedestrian: 'Yaya',
    },
    avoidTolls: 'Ücretli yollardan kaçın',
    avoidFerries: 'Feribotlardan kaçın',
    avoidUnpaved: 'Asfaltsız yollardan kaçın',
    avoidMotorways: 'Otoyollardan kaçın',
    autoReroute: 'Otomatik yeniden rota',
    startNavigation: 'Navigasyonu Başlat',
    stopNavigation: 'Navigasyonu Bitir',
    previewDrive: 'Sürüş Önizleme',
    stopPreview: 'Önizlemeyi Durdur',
    calculatingRoute: 'Rota hesaplanıyor...',
    routeError: 'Seçilen noktalar arasında rota oluşturulamadı.',
    noOfflineGraphNote: 'İndirilen haritalar tüm rotayı kapsamıyor; çevrimiçi OSRM kullanıldı.',
    alternativeRoutes: 'Alternatif Rotalar',
    routeSteps: 'Adımlar',
    primaryRoute: 'En hızlı rota',
    alternativeLabel: 'Alternatif',
    etaLabel: 'Varış',
    remainingLabel: 'Kalan',
    speedLabel: 'km/s',
    rerouting: 'Yeniden rota oluşturuluyor...',
    arrivedTitle: 'Hedefe ulaştınız',
    arrivedSubtitle: 'Yolculuk tamamlandı.',
    locateMe: 'Konumumu bul',
    resumeAutoFollow: 'Otomatik takibe dön',
    gpsActive: 'GPS aktif',
    gpsLocating: 'GPS konumu alınıyor...',
    gpsDenied: 'Tarayıcıda konum izni reddedildi.',
    gpsUnavailable: 'GPS sinyali şu anda kullanılamıyor.',
    previewModeBanner: 'Sürüş simülasyon modu',
    offlineNetworkBanner: 'İnternet bağlantısı yok — indirilen yerel veriler kullanılıyor',
    resetNorth: 'Kuzeye hizala',
    toggle3D: '3D görünüm',
    zoomIn: 'Yakınlaştır',
    zoomOut: 'Uzaklaştır',
    openMaps: 'Haritalar',
    openSettings: 'Ayarlar',
    muteVoice: 'Sesi kapat',
    unmuteVoice: 'Sesi aç',
    setAsOrigin: 'Başlangıç yap',
    routeHere: 'Buraya rota',
    manageOfflineMaps: 'İndirilen Haritaları Yönet',
    poiVisibilityLabel: 'Haritada Gösterilecek Yerler',
    categories: {
      city: 'Şehirler',
      street: 'Sokaklar',
      address: 'Adresler',
      fuel: 'Akaryakıt',
      restaurant: 'Restoran',
      cafe: 'Kafe',
      shop: 'Mağaza',
      supermarket: 'Süpermarket',
      parking: 'Otopark',
      pharmacy: 'Eczane',
      hospital: 'Hastane',
      hotel: 'Otel',
      playground: 'Oyun Alanı',
      school: 'Okul',
      hairdresser: 'Kuaför',
      driving_school: 'Sürücü Kursu',
      pedestrian: 'Yaya Bölgesi',
      poi: 'Yerler',
    },
    engineOfflineGraph: 'Yerel çevrimdışı motor',
    engineOnlineOsrm: 'Çevrimiçi OSRM rotası',
    capacitorNote: 'Proje Capacitor ile Android APK (Android 8.1+ / API 27) üretimi için hazırdır.',
    emptyInstalledRegions: 'Henüz bölge indirilmedi. Çevrimdışı kullanım için aşağıdan bir bölge indirin.',
    noMapsInstalledWarning: 'Tam çevrimdışı arama ve rota için Haritalar yöneticisinden bölgenizi indirin.',
    exitLabel: 'Çıkış',
    arrivalShort: 'Varış',
    autobahnPresetsTitle: 'Gerçek otoyol rotalarını dene (OSRM / OSM)',
    appearanceSection: 'Arayüz Renkleri',
    appearanceIndependentNote: 'Arayüz renkleri harita yol renklerinden tamamen bağımsızdır.',
    uiPresetsLabel: 'Hazır temalar',
    primaryColorLabel: 'Ana renk ve tabelalar',
    interactiveColorLabel: 'Düğmeler ve vurgular',
    routeColorLabel: 'Rota çizgisi rengi',
    surfaceColorLabel: 'Kart ve panel rengi',
    resetColorsLabel: 'Varsayılana sıfırla',
    vehicleIconSection: 'Araç ve Navigasyon Simgesi',
    basicIconsGroup: 'Temel simgeler',
    carStylesGroup: 'Araç gövde tipleri',
    vehicleColorLabel: 'Araç rengi',
    customColorLabel: 'Özel renk',
    autoMatchModeLabel: 'Ulaşım türüne göre otomatik eşle',
    autoMatchModeHint: 'Bisiklet veya yaya moduna geçildiğinde simge otomatik değişir',
    livePreviewLabel: 'Canlı önizleme',
    demoNavButton: 'Demo Navigation',
    startDemo: 'Start Demo',
    pauseDemo: 'Pause',
    resumeDemo: 'Resume',
    restartDemo: 'Restart',
    exitDemo: 'Exit Demo',
    demoLoadingRoute: 'Gerçek OSM/OSRM rotası yükleniyor...',
    demoBadgeSimulated: 'Simüle hareket (GPS kapalı)',
    demoBadgeRealData: 'Gerçek yol ve çıkış verisi (OSRM / OSM)',
    demoBadgeOfflineData: 'Yerel çevrimdışı yol verisi (OSM)',
    demoPausedLabel: 'Demo duraklatıldı',
    demoJunctionApproach: 'Kavşak/çıkış otomatik yakınlaştırma',
    demoNextLabel: 'Sonraki',
    skipToExit: 'Çıkışa atla',
    junctionViewLabel: '3D Çıkış Görünümü',
    junctionOsmSourceTag: 'OSM verisine dayalı 3D sahne',
    hideJunctionView: 'Görünümü gizle',
    showJunctionView: 'Çıkış görünümü',
    demoPresetA3: 'Demo A3 (Çıkış 34)',
    demoPresetA57: 'Demo A57 (A46 ayrımı)',
    voiceSearchLabel: 'Sesli arama',
    voiceListening: 'Şimdi adresi söyleyin...',
    voiceSearching: 'Adres aranıyor ve rota hesaplanıyor...',
    voiceConfirmQuestion: 'Bu hedefe navigasyon başlatılsın mı?',
    voiceListeningConfirm: 'Başlamak için "evet", iptal için "hayır" deyin...',
    voiceConfirmYes: 'Evet, Başla',
    voiceConfirmNo: 'İptal',
    voiceNotFound: 'Eşleşen adres bulunamadı.',
    voiceUnavailable: 'Bu tarayıcıda sesli arama kullanılamıyor veya mikrofon izni reddedildi.',
    voicePermissionDenied: 'Mikrofon izni reddedildi. Lütfen tarayıcı veya uygulama ayarlarından izin verin.',
    voiceServiceUnavailable: 'Ses tanıma hizmeti şu anda bu cihazda veya tarayıcıda kullanılamıyor.',
    voiceNoMicrophone: 'Bu cihazda kullanılabilir mikrofon bulunamadı.',
    voiceNetworkError: 'Ses tanıma ağına bağlanılamadı. İnternet bağlantısını kontrol edin.',
    voiceNoSpeech: 'Ses algılanamadı. Tekrar deneyin.',
    voiceStopListening: 'Dinlemeyi durdur',
    voiceStartingNav: 'Tamam, navigasyon başlatılıyor.',
    mapStyleLabel: '3D Harita Stili',
    mapStylePhotorealistic: 'Gerçekçi Hava',
    mapStyleHybrid3D: 'Hibrit 3D',
    mapStyleNightVision: 'Gece Sürüşü',
    qualityTierLabel: 'Uyarlanabilir Kalite',
    qualityAuto: 'Otomatik',
    qualityUltra: 'Ultra (4GB+)',
    qualityBalanced: 'Dengeli',
    qualityLite: 'Hafif (1GB)',
    qualityDetectedNote: 'Algılanan cihaz belleği',
    terrain3DLabel: '3D Arazi ve Yükselti',
    environment3DLabel: 'Ağaçlar ve Sokak Lambaları (Temsili)',
    environment3DHint: 'Sürüş koridorunda görsel netlik sağlayan hafif 3D çevre öğeleri.',
    ambientTrafficLabel: 'Temsili Çevre Araçları',
    ambientTrafficHint: 'Otoyollarda görsel trafik akışı (Hafif modda otomatik kapanır).',
    vehicle3DPreviewTitle: '3D Araç Önizleme',
    vehicle3DDragHint: 'Döndürmek için sürükleyin',
    storageTargetLabel: 'Harita Depolama Konumu',
    storageInternal: 'Dahili Hafıza',
    storageExternal: 'SD / USB Harici',
    storageExternalHint: 'Önizlemede yerel saklanır; Android APK içinde SAF ile harici disk desteklenir.',
    storageChooseFolder: 'Harici Klasör Seç',
    priorityRegionsTitle: 'Öncelikli Fotogerçekçi: Almanya & Hollanda',
    priorityRegionsSubtitle: 'Açık lisanslı hava fotoğrafları (Almanya DOP 10–20 cm, Hollanda PDOK 8–25 cm) + arazi + rota.',
    europeRegionsTitle: 'Diğer Avrupa Ülkeleri',
    aerialLayerLabel: 'Hava foto',
    demLayerLabel: 'DEM arazi',
    vectorLayerLabel: 'Yol & bina',
    aerialPhase: 'Hava fotoğrafları indiriliyor...',
    demPhase: 'Arazi verileri indiriliyor...',
    aerialLicenseNote: 'Çevrimdışı önbelleğe uygun açık veri',
    representativeBadge: 'Temsili',
    realDataBadge: 'Gerçek veri',
    brandLabel: 'Marka',
    addressLabel: 'Adres',
    hoursLabel: 'Çalışma saatleri',
    typeLabel: 'Tür',
    setNewDestination: 'Buraya yönlendir',
    speedLimitUnknown: 'Bilinmiyor',
    speedLimitUnlimited: 'Sınırsız',
    speedLimitKindSign: 'Trafik levhası',
    speedLimitKindStatutory: 'Genel kural',
    speedLimitKindZone: 'Hız bölgesi',
    speedLimitKindTemporary: 'Geçici kısıt',
    speedLimitSourceTitle: 'Yasal hız sınırı kaynağı',
    speedLimitNoDataNote: 'Bu yol kesimi için doğrulanmış maxspeed verisi yok.',
    speedLimitOfflineTag: 'Çevrimdışı paket',
    speedLimitOnlineTag: 'Canlı veri',
    secLanguage: 'Dil',
    secMapAppearance: 'Harita Görünümü',
    secAppColors: 'Uygulama Renkleri',
    secDisplay: 'Ekran',
    secNavigation: 'Navigasyon',
    secRoutePreferences: 'Rota Tercihleri',
    secSpeedLimits: 'Hız Sınırları',
    secOfflineMaps: 'Çevrimdışı Haritalar',
    secVehicle: 'Araç',
    secPrivacy: 'Gizlilik ve İzinler',
    secAbout: 'Hakkında',
    savedHome: 'Ev',
    savedWork: 'İş',
    savedFavorites: 'Favoriler',
    savedRecent: 'Son Aramalar',
    setHomeAction: 'Ev olarak kaydet',
    setWorkAction: 'İş olarak kaydet',
    addFavoriteAction: 'Favorilere ekle',
    removeFavoriteAction: 'Favorilerden çıkar',
    clearRecentAction: 'Geçmişi temizle',
    gpsPermissionLabel: 'Konum İzni (GPS)',
    micPermissionLabel: 'Mikrofon İzni',
    permissionGranted: 'İzin verildi',
    permissionDenied: 'Reddedildi',
    permissionPrompt: 'Bekliyor',
    permissionGpsReason: 'Sürüş sırasında konumunuzu takip etmek ve rehberlik etmek için kullanılır.',
    permissionMicReason: 'Sesli adres ve yer araması yapmak için kullanılır.',
    appVersionLabel: 'Uygulama Sürümü',
    mapDataVersionLabel: 'Harita Veri Sürümü',
    routingEngineLabel: 'Yönlendirme Motoru',
    licensesLabel: 'Lisanslar ve Veri Kaynakları',
    checkUpdatesLabel: 'Güncellemeleri Denetle',
    updatesUpToDate: 'Haritalar ve sistem günceldir.',
    maneuvers: {
      depart: 'Yola çıkın',
      straight: 'Düz devam edin',
      'slight-left': 'Hafif sola dönün',
      left: 'Sola dönün',
      'sharp-left': 'Keskin sola dönün',
      'slight-right': 'Hafif sağa dönün',
      right: 'Sağa dönün',
      'sharp-right': 'Keskin sağa dönün',
      uturn: 'U dönüşü yapın',
      roundabout: 'Döner kavşağa girin',
      'off-ramp': 'Otoyol çıkışından ayrılın',
      'on-ramp': 'Otoyola katılın',
      'fork-left': 'Sol ayrımdan devam edin',
      'fork-right': 'Sağ ayrımdan devam edin',
      merge: 'Yola katılın',
      arrive: 'Hedefe ulaştınız',
    },
  },
  de: {
    appName: 'Achour Navigation',
    dir: 'ltr',
    searchPlaceholder: 'Stadt, Straße oder Tankstelle suchen...',
    searchTitle: 'Suche',
    noResults: 'Keine passenden Ergebnisse gefunden.',
    searching: 'Suche läuft...',
    offlineLabel: 'Offline',
    onlineLabel: 'Online',
    offlineReady: 'Offline bereit',
    onlineOnly: 'Online verfügbar',
    clearSearch: 'Suche löschen',
    close: 'Schließen',
    back: 'Zurück',
    cancel: 'Abbrechen',
    save: 'Speichern',
    delete: 'Löschen',
    update: 'Aktualisieren',
    retry: 'Erneut versuchen',
    verify: 'Prüfen',
    verified: 'Geprüft',
    unverified: 'Ungeprüft',
    download: 'Herunterladen',
    pause: 'Pausieren',
    resume: 'Fortsetzen',
    installed: 'Installiert',
    downloading: 'Lädt herunter',
    paused: 'Pausiert',
    verifying: 'Wird geprüft...',
    errorLabel: 'Fehler',
    downloadCurrentArea: 'Aktuellen Kartenausschnitt laden',
    importPmtiles: 'PMTiles importieren',
    regionsTitle: 'Offline-Kartenverwaltung',
    regionsSubtitle: 'Länder und Verwaltungsregionen (16 Bundesländer, Türkei & Europa)',
    storageUsed: 'Belegter Speicher',
    storageFree: 'Freier Speicher',
    installedRegions: 'Installierte Karten',
    availableRegions: 'Verfügbare Regionen',
    cityPacks: 'Sofort ladbare Regionen',
    countryPacks: 'Länder & Verwaltungsregionen',
    bundleContentsNote: 'Kartenkacheln, Routing-Graphen und Suchdaten werden mit SHA-256 lokal gespeichert.',
    fullPackBrowserNote: 'Vollständige Geofabrik-.osm.pbf-Länderpakete sind für die Android-APK vorgesehen. Im Browser können Sie den sichtbaren Bereich in kleinen, fortsetzbaren Chunks laden.',
    tilesPhase: 'Kartenkacheln laden',
    roadsPhase: 'Straßennetz laden',
    placesPhase: 'Suchindex erstellen',
    verifyPhase: 'Integrität prüfen (SHA-256)',
    tileCountLabel: 'Kacheln',
    poiCountLabel: 'Orte & Adressen',
    roadCountLabel: 'Straßensegmente',
    checksumLabel: 'SHA-256',
    settingsTitle: 'Einstellungen',
    languageSetting: 'App-Sprache',
    voiceLanguageSetting: 'Sprache der Ansagen',
    voiceEnabledSetting: 'Sprachführung',
    voiceVolumeSetting: 'Lautstärke',
    testVoice: 'Stimme anhören',
    voiceAvailable: 'Lokale Gerätestimme gefunden',
    voiceMissingPack: 'Benötigt ggf. Android Offline-Sprachpaket',
    themeSetting: 'Darstellung',
    themeDay: 'Tag',
    themeNight: 'Nacht',
    themeAuto: 'Automatisch',
    mapSettingsSection: 'Karteneinstellungen',
    routingSettingsSection: 'Routenoptionen',
    voiceSettingsSection: 'Sprachführung',
    performanceMode: 'Leichtmodus (1 GB RAM)',
    performanceModeHint: 'Reduziert Speicher- und Grafiklast für ältere Autoradios (Android 8.1+)',
    buildings3D: '3D-Gebäude',
    tiltAngle: 'Kartenneigung',
    orientation: 'Ausrichtung',
    headingUp: 'In Fahrtrichtung',
    northUp: 'Norden oben',
    units: 'Einheiten',
    unitKm: 'km / km/h',
    unitMi: 'mi / mph',
    vehicleMode: 'Verkehrsmittel',
    vehicleNames: {
      car: 'Auto',
      motorcycle: 'Motorrad',
      bicycle: 'Fahrrad',
      pedestrian: 'Fußgänger',
    },
    avoidTolls: 'Mautstraßen meiden',
    avoidFerries: 'Fähren meiden',
    avoidUnpaved: 'Unbefestigte Wege meiden',
    avoidMotorways: 'Autobahnen meiden',
    autoReroute: 'Automatische Neuberechnung',
    startNavigation: 'Navigation starten',
    stopNavigation: 'Navigation beenden',
    previewDrive: 'Fahrt simulieren',
    stopPreview: 'Simulation stoppen',
    calculatingRoute: 'Route wird berechnet...',
    routeError: 'Keine Route zwischen den gewählten Punkten gefunden.',
    noOfflineGraphNote: 'Strecke liegt außerhalb der Offline-Daten; Online-OSRM genutzt.',
    alternativeRoutes: 'Alternativrouten',
    routeSteps: 'Abbiegehinweise',
    primaryRoute: 'Schnellste Route',
    alternativeLabel: 'Alternative',
    etaLabel: 'Ankunft',
    remainingLabel: 'Rest',
    speedLabel: 'km/h',
    rerouting: 'Route wird neu berechnet...',
    arrivedTitle: 'Ziel erreicht',
    arrivedSubtitle: 'Die Fahrt ist abgeschlossen.',
    locateMe: 'Mein Standort',
    resumeAutoFollow: 'Automatisch folgen',
    gpsActive: 'GPS aktiv',
    gpsLocating: 'GPS-Standort wird ermittelt...',
    gpsDenied: 'Standortberechtigung im Browser verweigert.',
    gpsUnavailable: 'Kein GPS-Signal verfügbar.',
    previewModeBanner: 'Fahrt-Simulationsmodus',
    offlineNetworkBanner: 'Keine Internetverbindung — lokale Daten werden genutzt',
    resetNorth: 'Nach Norden',
    toggle3D: '3D-Ansicht',
    zoomIn: 'Vergrößern',
    zoomOut: 'Verkleinern',
    openMaps: 'Karten',
    openSettings: 'Einstellungen',
    muteVoice: 'Stummschalten',
    unmuteVoice: 'Ton an',
    setAsOrigin: 'Als Start festlegen',
    routeHere: 'Hierher navigieren',
    manageOfflineMaps: 'Offline-Karten verwalten',
    poiVisibilityLabel: 'Sichtbare Orte auf der Karte',
    categories: {
      city: 'Städte',
      street: 'Straßen',
      address: 'Adressen',
      fuel: 'Tankstellen',
      restaurant: 'Restaurants',
      cafe: 'Cafés',
      shop: 'Geschäfte',
      supermarket: 'Supermärkte',
      parking: 'Parkplätze',
      pharmacy: 'Apotheken',
      hospital: 'Krankenhaus',
      hotel: 'Hotels',
      playground: 'Spielplätze',
      school: 'Schulen',
      hairdresser: 'Friseure',
      driving_school: 'Fahrschulen',
      pedestrian: 'Fußgängerzonen',
      poi: 'Orte',
    },
    engineOfflineGraph: 'Lokale Offline-Engine',
    engineOnlineOsrm: 'Online-OSRM',
    capacitorNote: 'Das Projekt ist für Android APK via Capacitor (Android 8.1+ / API 27) vorbereitet.',
    emptyInstalledRegions: 'Noch keine Region heruntergeladen. Laden Sie eine Region für die Offline-Nutzung.',
    noMapsInstalledWarning: 'Für volle Offline-Suche und Navigation laden Sie Ihre Region herunter.',
    exitLabel: 'Ausfahrt',
    arrivalShort: 'Ankunft',
    autobahnPresetsTitle: 'Echte Autobahn-Routen testen (OSRM / OSM)',
    appearanceSection: 'Erscheinungsbild & Farben',
    appearanceIndependentNote: 'UI-Farben sind vollständig unabhängig von den Straßenfarben der Karte.',
    uiPresetsLabel: 'Farbvorlagen',
    primaryColorLabel: 'Primärfarbe & Schilder',
    interactiveColorLabel: 'Schaltflächen & Akzente',
    routeColorLabel: 'Routenlinie',
    surfaceColorLabel: 'Karten & Flächen',
    resetColorsLabel: 'Standardfarben zurücksetzen',
    vehicleIconSection: 'Fahrzeug- & Navigationssymbol',
    basicIconsGroup: 'Standardsymbole',
    carStylesGroup: 'Fahrzeugklassen',
    vehicleColorLabel: 'Fahrzeugfarbe',
    customColorLabel: 'Eigene Farbe',
    autoMatchModeLabel: 'Automatisch an Verkehrsmittel anpassen',
    autoMatchModeHint: 'Wechselt automatisch zu Fahrrad oder Fußgänger',
    livePreviewLabel: 'Live-Vorschau',
    demoNavButton: 'Demo Navigation',
    startDemo: 'Start Demo',
    pauseDemo: 'Pause',
    resumeDemo: 'Resume',
    restartDemo: 'Restart',
    exitDemo: 'Exit Demo',
    demoLoadingRoute: 'Echte OSM/OSRM-Route wird geladen...',
    demoBadgeSimulated: 'Simulierte Bewegung (ohne GPS)',
    demoBadgeRealData: 'Echte Straßen- & Ausfahrtdaten (OSRM / OSM)',
    demoBadgeOfflineData: 'Lokale Offline-Straßendaten (OSM)',
    demoPausedLabel: 'Demo pausiert',
    demoJunctionApproach: 'Automatischer Kreuzungs-Zoom',
    demoNextLabel: 'Danach',
    skipToExit: 'Zur Ausfahrt',
    junctionViewLabel: '3D-Ausfahrtsansicht',
    junctionOsmSourceTag: '3D-Szene aus OSM-Daten',
    hideJunctionView: 'Ansicht ausblenden',
    showJunctionView: 'Ausfahrtsansicht',
    demoPresetA3: 'Demo A3 (Ausfahrt 34)',
    demoPresetA57: 'Demo A57 (Kreuz A46)',
    voiceSearchLabel: 'Sprachsuche',
    voiceListening: 'Sprechen Sie jetzt die Zieladresse...',
    voiceSearching: 'Adresse wird gesucht und Route berechnet...',
    voiceConfirmQuestion: 'Möchten Sie die Navigation dorthin starten?',
    voiceListeningConfirm: 'Sagen Sie „Ja“ zum Starten oder „Nein“ zum Abbrechen...',
    voiceConfirmYes: 'Ja, starten',
    voiceConfirmNo: 'Abbrechen',
    voiceNotFound: 'Keine passende Adresse gefunden.',
    voiceUnavailable: 'Sprachsuche nicht verfügbar oder Mikrofon verweigert.',
    voicePermissionDenied: 'Mikrofonberechtigung verweigert. Bitte in den Browser- oder App-Einstellungen erlauben.',
    voiceServiceUnavailable: 'Spracherkennung ist auf diesem Gerät oder Browser derzeit nicht verfügbar.',
    voiceNoMicrophone: 'Kein Mikrofon auf diesem Gerät gefunden.',
    voiceNetworkError: 'Verbindung zum Spracherkennungsdienst fehlgeschlagen.',
    voiceNoSpeech: 'Keine Sprache erkannt. Bitte erneut versuchen.',
    voiceStopListening: 'Zuhören beenden',
    voiceStartingNav: 'Okay, Navigation wird gestartet.',
    mapStyleLabel: '3D-Kartenstil',
    mapStylePhotorealistic: 'Luftbild 3D',
    mapStyleHybrid3D: 'Hybrid 3D',
    mapStyleNightVision: 'Nachtfahrt',
    qualityTierLabel: 'Adaptive Qualität',
    qualityAuto: 'Auto',
    qualityUltra: 'Ultra (4GB+)',
    qualityBalanced: 'Ausgewogen',
    qualityLite: 'Leicht (1GB)',
    qualityDetectedNote: 'Erkannter Gerätespeicher',
    terrain3DLabel: '3D-Gelände & Höhenmodell',
    environment3DLabel: 'Bäume & Straßenlampen (Symbolisch)',
    environment3DHint: 'Leichte 3D-Umgebungsobjekte entlang des Fahrkorridors.',
    ambientTrafficLabel: 'Symbolischer Umgebungsverkehr',
    ambientTrafficHint: 'Dezente Fahrzeuge auf Autobahnen (im Leichtmodus ausgeblendet).',
    vehicle3DPreviewTitle: '3D-Fahrzeugvorschau',
    vehicle3DDragHint: 'Zum Drehen ziehen',
    storageTargetLabel: 'Kartenspeicherort',
    storageInternal: 'Interner Speicher',
    storageExternal: 'SD / USB Extern',
    storageExternalHint: 'Im Browser lokal gespeichert; in der Android-APK wird externer Speicher über SAF unterstützt.',
    storageChooseFolder: 'Externen Ordner wählen',
    priorityRegionsTitle: 'Priorität Fotorealistisch: Deutschland & Niederlande',
    priorityRegionsSubtitle: 'Offene Luftbilder (DE DOP 10–20 cm, NL PDOK 8–25 cm) + Gelände + Offline-Routing.',
    europeRegionsTitle: 'Übriges Europa',
    aerialLayerLabel: 'Luftbild',
    demLayerLabel: 'DEM-Gelände',
    vectorLayerLabel: 'Straßen & Gebäude',
    aerialPhase: 'Luftbilder werden geladen...',
    demPhase: 'Geländedaten werden geladen...',
    aerialLicenseNote: 'Offene Daten, lokal speicherbar',
    representativeBadge: 'Symbolisch',
    realDataBadge: 'Echtdaten',
    brandLabel: 'Marke',
    addressLabel: 'Adresse',
    hoursLabel: 'Öffnungszeiten',
    typeLabel: 'Typ',
    setNewDestination: 'Hierher navigieren',
    speedLimitUnknown: 'Unbekannt',
    speedLimitUnlimited: 'Unbegrenzt',
    speedLimitKindSign: 'Beschildert',
    speedLimitKindStatutory: 'Gesetzlich',
    speedLimitKindZone: 'Tempo-Zone',
    speedLimitKindTemporary: 'Temporär',
    speedLimitSourceTitle: 'Quelle des Tempolimits',
    speedLimitNoDataNote: 'Keine bestätigten maxspeed-Daten für diesen Abschnitt.',
    speedLimitOfflineTag: 'Offline-Daten',
    speedLimitOnlineTag: 'Live-Daten',
    secLanguage: 'Sprache',
    secMapAppearance: 'Kartendarstellung',
    secAppColors: 'App-Farben',
    secDisplay: 'Anzeige',
    secNavigation: 'Navigation',
    secRoutePreferences: 'Routeneinstellungen',
    secSpeedLimits: 'Tempolimits',
    secOfflineMaps: 'Offline-Karten',
    secVehicle: 'Fahrzeug',
    secPrivacy: 'Datenschutz & Berechtigungen',
    secAbout: 'Über',
    savedHome: 'Zuhause',
    savedWork: 'Arbeit',
    savedFavorites: 'Favoriten',
    savedRecent: 'Letzte Ziele',
    setHomeAction: 'Als Zuhause speichern',
    setWorkAction: 'Als Arbeit speichern',
    addFavoriteAction: 'Zu Favoriten hinzufügen',
    removeFavoriteAction: 'Aus Favoriten entfernen',
    clearRecentAction: 'Verlauf löschen',
    gpsPermissionLabel: 'Standortberechtigung (GPS)',
    micPermissionLabel: 'Mikrofonberechtigung',
    permissionGranted: 'Erlaubt',
    permissionDenied: 'Abgelehnt',
    permissionPrompt: 'Ausstehend',
    permissionGpsReason: 'Wird verwendet, um Ihre Position präzise zu verfolgen und Sie zu führen.',
    permissionMicReason: 'Wird für die sprachgesteuerte Adresssuche verwendet.',
    appVersionLabel: 'App-Version',
    mapDataVersionLabel: 'Karten-Datenversion',
    routingEngineLabel: 'Routing-Engine',
    licensesLabel: 'Lizenzen & Datenquellen',
    checkUpdatesLabel: 'Auf Updates prüfen',
    updatesUpToDate: 'Karten und System sind auf dem neuesten Stand.',
    maneuvers: {
      depart: 'Losfahren',
      straight: 'Geradeaus weiterfahren',
      'slight-left': 'Leicht links abbiegen',
      left: 'Links abbiegen',
      'sharp-left': 'Scharf links abbiegen',
      'slight-right': 'Leicht rechts abbiegen',
      right: 'Rechts abbiegen',
      'sharp-right': 'Scharf rechts abbiegen',
      uturn: 'Bitte wenden',
      roundabout: 'In den Kreisverkehr einfahren',
      'off-ramp': 'Ausfahrt nehmen',
      'on-ramp': 'Auf die Autobahn auffahren',
      'fork-left': 'Links halten an der Gabelung',
      'fork-right': 'Rechts halten an der Gabelung',
      merge: 'Einfädeln',
      arrive: 'Ziel erreicht',
    },
  },
  en: {
    appName: 'Achour Navigation',
    dir: 'ltr',
    searchPlaceholder: 'Search city, street, or fuel station...',
    searchTitle: 'Search',
    noResults: 'No matching results found.',
    searching: 'Searching...',
    offlineLabel: 'Offline',
    onlineLabel: 'Online',
    offlineReady: 'Ready offline',
    onlineOnly: 'Online available',
    clearSearch: 'Clear search',
    close: 'Close',
    back: 'Back',
    cancel: 'Cancel',
    save: 'Save',
    delete: 'Delete',
    update: 'Update',
    retry: 'Retry',
    verify: 'Verify',
    verified: 'Verified',
    unverified: 'Unverified',
    download: 'Download',
    pause: 'Pause',
    resume: 'Resume',
    installed: 'Installed',
    downloading: 'Downloading',
    paused: 'Paused',
    verifying: 'Verifying...',
    errorLabel: 'Error',
    downloadCurrentArea: 'Download visible area',
    importPmtiles: 'Import PMTiles',
    regionsTitle: 'Offline Map Manager',
    regionsSubtitle: 'Countries & administrative regions (16 German states, Turkey & Europe)',
    storageUsed: 'Storage used',
    storageFree: 'Available space',
    installedRegions: 'Downloaded Maps',
    availableRegions: 'Available Regions',
    cityPacks: 'Instant region bundles',
    countryPacks: 'Countries & Administrative Regions',
    bundleContentsNote: 'Map tiles, routing graph, and geocoding database are stored locally with SHA-256 verification.',
    fullPackBrowserNote: 'Full country/state Geofabrik .osm.pbf archives are intended for the Android APK build. In the browser preview, download the visible area in small resumable chunks.',
    tilesPhase: 'Downloading map tiles',
    roadsPhase: 'Downloading road graph',
    placesPhase: 'Indexing local places & streets',
    verifyPhase: 'Verifying integrity (SHA-256)',
    tileCountLabel: 'map tiles',
    poiCountLabel: 'places & addresses',
    roadCountLabel: 'road segments',
    checksumLabel: 'SHA-256',
    settingsTitle: 'Settings',
    languageSetting: 'App Language',
    voiceLanguageSetting: 'Voice Language',
    voiceEnabledSetting: 'Voice Guidance',
    voiceVolumeSetting: 'Volume',
    testVoice: 'Preview Voice',
    voiceAvailable: 'Local device voice detected',
    voiceMissingPack: 'May require Android offline TTS voice pack',
    themeSetting: 'Appearance',
    themeDay: 'Day',
    themeNight: 'Night',
    themeAuto: 'Auto',
    mapSettingsSection: 'Map Settings',
    routingSettingsSection: 'Route Options',
    voiceSettingsSection: 'Voice Guidance',
    performanceMode: 'Lite Mode (1GB RAM)',
    performanceModeHint: 'Reduces memory and GPU load for older car head units (Android 8.1+)',
    buildings3D: '3D Buildings',
    tiltAngle: 'Default Tilt Angle',
    orientation: 'Map Orientation',
    headingUp: 'Heading up',
    northUp: 'North up',
    units: 'Units',
    unitKm: 'km / km/h',
    unitMi: 'mi / mph',
    vehicleMode: 'Travel Mode',
    vehicleNames: {
      car: 'Car',
      motorcycle: 'Motorcycle',
      bicycle: 'Bicycle',
      pedestrian: 'Walking',
    },
    avoidTolls: 'Avoid tolls',
    avoidFerries: 'Avoid ferries',
    avoidUnpaved: 'Avoid unpaved roads',
    avoidMotorways: 'Avoid motorways',
    autoReroute: 'Auto reroute',
    startNavigation: 'Start Navigation',
    stopNavigation: 'End Navigation',
    previewDrive: 'Simulate Drive',
    stopPreview: 'Stop Simulation',
    calculatingRoute: 'Calculating route...',
    routeError: 'Unable to calculate a route between these points.',
    noOfflineGraphNote: 'Trip extends outside downloaded road graphs; used online OSRM.',
    alternativeRoutes: 'Alternative Routes',
    routeSteps: 'Steps',
    primaryRoute: 'Fastest route',
    alternativeLabel: 'Alternative',
    etaLabel: 'ETA',
    remainingLabel: 'Left',
    speedLabel: 'km/h',
    rerouting: 'Rerouting...',
    arrivedTitle: 'You have arrived',
    arrivedSubtitle: 'Trip complete.',
    locateMe: 'Locate me',
    resumeAutoFollow: 'Resume auto-follow',
    gpsActive: 'GPS active',
    gpsLocating: 'Locating via GPS...',
    gpsDenied: 'Location permission was denied in the browser.',
    gpsUnavailable: 'GPS signal is currently unavailable.',
    previewModeBanner: 'Drive simulation mode',
    offlineNetworkBanner: 'No internet connection — using downloaded local data',
    resetNorth: 'Reset north',
    toggle3D: '3D view',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    openMaps: 'Maps',
    openSettings: 'Settings',
    muteVoice: 'Mute voice',
    unmuteVoice: 'Unmute voice',
    setAsOrigin: 'Set as start',
    routeHere: 'Route here',
    manageOfflineMaps: 'Manage Offline Maps',
    poiVisibilityLabel: 'Visible Map Places (POIs)',
    categories: {
      city: 'Cities',
      street: 'Streets',
      address: 'Addresses',
      fuel: 'Fuel',
      restaurant: 'Restaurants',
      cafe: 'Cafes',
      shop: 'Shops',
      supermarket: 'Supermarkets',
      parking: 'Parking',
      pharmacy: 'Pharmacy',
      hospital: 'Hospital',
      hotel: 'Hotel',
      playground: 'Playgrounds',
      school: 'Schools',
      hairdresser: 'Hairdressers',
      driving_school: 'Driving Schools',
      pedestrian: 'Pedestrian Zones',
      poi: 'Places',
    },
    engineOfflineGraph: 'Local offline engine',
    engineOnlineOsrm: 'Online OSRM',
    capacitorNote: 'Configured for Android APK export via Capacitor (Android 8.1+ / API 27).',
    emptyInstalledRegions: 'No regions downloaded yet. Download a region below for offline use.',
    noMapsInstalledWarning: 'Download your region in Offline Maps for full offline search and routing.',
    exitLabel: 'Exit',
    arrivalShort: 'Arrival',
    autobahnPresetsTitle: 'Test real motorway routes (OSRM / OSM)',
    appearanceSection: 'UI Colors & Appearance',
    appearanceIndependentNote: 'Interface colors remain strictly independent from map road colors.',
    uiPresetsLabel: 'Presets',
    primaryColorLabel: 'Primary & sign banners',
    interactiveColorLabel: 'Buttons & highlights',
    routeColorLabel: 'Route line color',
    surfaceColorLabel: 'Cards & surfaces',
    resetColorsLabel: 'Reset default colors',
    vehicleIconSection: 'Vehicle & Navigation Icon',
    basicIconsGroup: 'Basic markers',
    carStylesGroup: 'Car body styles',
    vehicleColorLabel: 'Vehicle color',
    customColorLabel: 'Custom color',
    autoMatchModeLabel: 'Auto-match travel mode',
    autoMatchModeHint: 'Switches to bicycle or pedestrian icon automatically when mode changes',
    livePreviewLabel: 'Live preview',
    demoNavButton: 'Demo Navigation',
    startDemo: 'Start Demo',
    pauseDemo: 'Pause',
    resumeDemo: 'Resume',
    restartDemo: 'Restart',
    exitDemo: 'Exit Demo',
    demoLoadingRoute: 'Loading real OSM/OSRM route...',
    demoBadgeSimulated: 'Simulated movement (no GPS)',
    demoBadgeRealData: 'Real road & exit data (OSRM / OSM)',
    demoBadgeOfflineData: 'Local offline road data (OSM)',
    demoPausedLabel: 'Demo paused',
    demoJunctionApproach: 'Auto junction/exit zoom active',
    demoNextLabel: 'Next',
    skipToExit: 'Skip to Exit',
    junctionViewLabel: '3D Exit View',
    junctionOsmSourceTag: '3D scene from OSM geometry',
    hideJunctionView: 'Hide view',
    showJunctionView: 'Show Exit View',
    demoPresetA3: 'Demo A3 (Exit 34)',
    demoPresetA57: 'Demo A57 (A46 Split)',
    voiceSearchLabel: 'Voice search',
    voiceListening: 'Speak your destination address...',
    voiceSearching: 'Searching address and calculating route...',
    voiceConfirmQuestion: 'Would you like to start navigation here?',
    voiceListeningConfirm: 'Say "Yes" to start or "No" to cancel...',
    voiceConfirmYes: 'Yes, Start',
    voiceConfirmNo: 'Cancel',
    voiceNotFound: 'No matching address found.',
    voiceUnavailable: 'Voice search is unavailable or microphone access was denied.',
    voicePermissionDenied: 'Microphone permission was denied. Enable microphone access in browser or app settings.',
    voiceServiceUnavailable: 'Speech recognition service is unavailable on this device or browser.',
    voiceNoMicrophone: 'No active microphone was found on this device.',
    voiceNetworkError: 'Speech recognition network error. Check your internet connection.',
    voiceNoSpeech: 'No speech detected. Try again.',
    voiceStopListening: 'Stop listening',
    voiceStartingNav: 'Okay, starting navigation now.',
    mapStyleLabel: '3D Map Style',
    mapStylePhotorealistic: 'Aerial 3D',
    mapStyleHybrid3D: 'Hybrid 3D',
    mapStyleNightVision: 'Night Drive',
    qualityTierLabel: 'Adaptive Quality',
    qualityAuto: 'Auto',
    qualityUltra: 'Ultra (4GB+)',
    qualityBalanced: 'Balanced',
    qualityLite: 'Lite (1GB)',
    qualityDetectedNote: 'Detected device RAM',
    terrain3DLabel: '3D Terrain & Elevation',
    environment3DLabel: 'Trees & Streetlamps (Representative)',
    environment3DHint: 'Lightweight 3D roadside props along the driving corridor.',
    ambientTrafficLabel: 'Representative Corridor Traffic',
    ambientTrafficHint: 'Subtle ambient vehicles on motorways (auto-hidden on Lite tier).',
    vehicle3DPreviewTitle: '3D Vehicle Preview',
    vehicle3DDragHint: 'Drag to rotate',
    storageTargetLabel: 'Map Storage Target',
    storageInternal: 'Internal Storage',
    storageExternal: 'SD / USB External',
    storageExternalHint: 'Stored locally in browser preview; Android APK supports external storage via SAF.',
    storageChooseFolder: 'Choose External Folder',
    priorityRegionsTitle: 'Photorealistic Priority: Germany & Netherlands',
    priorityRegionsSubtitle: 'Open-license orthophotos (DE DOP 10–20 cm, NL PDOK 8–25 cm) + DEM terrain + offline routing.',
    europeRegionsTitle: 'Rest of Europe',
    aerialLayerLabel: 'Aerial',
    demLayerLabel: 'DEM terrain',
    vectorLayerLabel: 'Roads & buildings',
    aerialPhase: 'Downloading aerial orthophotos...',
    demPhase: 'Downloading terrain elevation...',
    aerialLicenseNote: 'Open-licensed data, offline cacheable',
    representativeBadge: 'Representative',
    realDataBadge: 'Real data',
    brandLabel: 'Brand',
    addressLabel: 'Address',
    hoursLabel: 'Opening hours',
    typeLabel: 'Type',
    setNewDestination: 'Route here',
    speedLimitUnknown: 'Unknown',
    speedLimitUnlimited: 'No limit',
    speedLimitKindSign: 'Posted sign',
    speedLimitKindStatutory: 'Statutory',
    speedLimitKindZone: 'Speed zone',
    speedLimitKindTemporary: 'Temporary',
    speedLimitSourceTitle: 'Speed limit data source',
    speedLimitNoDataNote: 'No verified maxspeed data is mapped for this road segment.',
    speedLimitOfflineTag: 'Offline pack',
    speedLimitOnlineTag: 'Live OSM',
    secLanguage: 'Language',
    secMapAppearance: 'Map Appearance',
    secAppColors: 'App Colors',
    secDisplay: 'Display',
    secNavigation: 'Navigation',
    secRoutePreferences: 'Route Preferences',
    secSpeedLimits: 'Speed Limits',
    secOfflineMaps: 'Offline Maps',
    secVehicle: 'Vehicle',
    secPrivacy: 'Privacy & Permissions',
    secAbout: 'About',
    savedHome: 'Home',
    savedWork: 'Work',
    savedFavorites: 'Favorites',
    savedRecent: 'Recent Destinations',
    setHomeAction: 'Save as Home',
    setWorkAction: 'Save as Work',
    addFavoriteAction: 'Add to Favorites',
    removeFavoriteAction: 'Remove from Favorites',
    clearRecentAction: 'Clear History',
    gpsPermissionLabel: 'GPS Location Permission',
    micPermissionLabel: 'Microphone Permission',
    permissionGranted: 'Granted',
    permissionDenied: 'Denied',
    permissionPrompt: 'Prompt',
    permissionGpsReason: 'Used to track your precise location and provide turn-by-turn navigation.',
    permissionMicReason: 'Used for voice-activated address search.',
    appVersionLabel: 'App Version',
    mapDataVersionLabel: 'Map Data Version',
    routingEngineLabel: 'Routing Engine',
    licensesLabel: 'Licenses & Data Sources',
    checkUpdatesLabel: 'Check for Updates',
    updatesUpToDate: 'Maps and system data are fully up to date.',
    maneuvers: {
      depart: 'Head out',
      straight: 'Continue straight',
      'slight-left': 'Keep left',
      left: 'Turn left',
      'sharp-left': 'Sharp left',
      'slight-right': 'Keep right',
      right: 'Turn right',
      'sharp-right': 'Sharp right',
      uturn: 'Make a U-turn',
      roundabout: 'Enter the roundabout',
      'off-ramp': 'Take the motorway exit',
      'on-ramp': 'Take the motorway ramp',
      'fork-left': 'Keep left at the fork',
      'fork-right': 'Keep right at the fork',
      merge: 'Merge onto the road',
      arrive: 'Arrive at destination',
    },
  },
};

export function normalizeTtsText(
  text: string,
  lang: SupportedLanguage,
  options?: { stripPunctuation?: boolean }
): string {
  let clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';

  // Normalize punctuation for clear prosodic pauses across all TTS engines
  clean = clean
    .replace(/[«»""„‚]/g, '')
    .replace(/[–—]/g, ' ')
    .replace(/\s*\/\s*/g, lang === 'ar' ? ' ' : ' / ');

  if (lang === 'de') {
    clean = clean
      .replace(/\bStr\.(?=\s|$)/g, 'Straße')
      .replace(/([a-zäöüß])str\.(?=\s|$)/g, '$1straße')
      .replace(/\bPl\.(?=\s|$)/g, 'Platz')
      .replace(/\bHbf\.?(?=\s|$)/g, 'Hauptbahnhof')
      .replace(/\bAllee\b/gi, 'Allee');
  } else if (lang === 'en') {
    clean = clean
      .replace(/\bSt\.(?=\s|$)/g, 'Street')
      .replace(/\bAve\.(?=\s|$)/g, 'Avenue')
      .replace(/\bRd\.(?=\s|$)/g, 'Road')
      .replace(/\bBlvd\.(?=\s|$)/g, 'Boulevard')
      .replace(/\bDr\.(?=\s|$)/g, 'Drive');
  } else if (lang === 'tr') {
    clean = clean
      .replace(/\bCad\.(?=\s|$)/g, 'Caddesi')
      .replace(/\bSok\.(?=\s|$)/g, 'Sokak')
      .replace(/\bSk\.(?=\s|$)/g, 'Sokak')
      .replace(/\bMah\.(?=\s|$)/g, 'Mahallesi')
      .replace(/\bBulv?\.(?=\s|$)/g, 'Bulvarı');
  } else if (lang === 'ar') {
    // Keep clean natural Arabic punctuation pauses; expand common German/Latin road abbreviations if embedded in Arabic prompts
    clean = clean
      .replace(/\bStr\.(?=\s|$)/g, 'Straße')
      .replace(/([a-zäöüß])str\.(?=\s|$)/g, '$1straße')
      .replace(/\bPl\.(?=\s|$)/g, 'Platz')
      .replace(/\bkm\b/gi, 'كيلومتر')
      .replace(/\bm\b/g, 'متر')
      .replace(/,|\u060C/g, '،')
      .replace(/;|\u061B/g, '؛')
      .replace(/\?|\u061F/g, '؟')
      .replace(/\s+،\s*/g, '، ')
      .replace(/\s+([.؛؟!])/g, '$1');
  }

  if (options?.stripPunctuation) {
    clean = clean.replace(/[,،.;؛:!?؟()[\]{}"']/g, ' ').replace(/\s+/g, ' ').trim();
  }
  return clean;
}

export function formatVoicePhrase(
  lang: SupportedLanguage,
  type: ManeuverType,
  distanceMeters: number,
  streetName: string
): string {
  const street = streetName ? normalizeTtsText(streetName, lang) : '';
  const rounded = distanceMeters >= 1000
    ? `${(distanceMeters / 1000).toFixed(1)}`
    : `${Math.max(20, Math.round(distanceMeters / 10) * 10)}`;
  const isKm = distanceMeters >= 1000;

  if (type === 'arrive') {
    if (lang === 'ar') return 'لقد وصلت إلى وجهتك.';
    if (lang === 'tr') return 'Hedefinize ulaştınız.';
    if (lang === 'de') return 'Sie haben Ihr Ziel erreicht.';
    return 'You have arrived at your destination.';
  }

  const base = TRANSLATIONS[lang].maneuvers[type];

  if (distanceMeters < 45) {
    if (lang === 'ar') return street ? `${base} باتجاه ${street}.` : `${base}.`;
    if (lang === 'tr') return street ? `${street} yönüne ${base.toLowerCase()}.` : `${base}.`;
    if (lang === 'de') return street ? `Jetzt ${base.toLowerCase()} auf ${street}.` : `Jetzt ${base.toLowerCase()}.`;
    return street ? `${base} onto ${street}.` : `${base}.`;
  }

  if (lang === 'ar') {
    const numVal = Number(rounded);
    const spokenDist =
      !isKm && numVal === 200
        ? 'مِئَتَي'
        : !isKm && numVal === 500
          ? 'خمسمئة'
          : !isKm && numVal === 100
            ? 'مئة'
            : rounded;
    const unit = isKm ? 'كيلومتر' : 'مِتر';
    return street
      ? `بعد ${spokenDist} ${unit}، ${base} باتجاه ${street}.`
      : `بعد ${spokenDist} ${unit}، ${base}.`;
  }
  if (lang === 'tr') {
    const unit = isKm ? 'kilometre' : 'metre';
    return street
      ? `${rounded} ${unit} sonra ${street} yönüne ${base.toLowerCase()}.`
      : `${rounded} ${unit} sonra ${base.toLowerCase()}.`;
  }
  if (lang === 'de') {
    const unit = isKm ? 'Kilometern' : 'Metern';
    return street
      ? `Nach ${rounded} ${unit} ${base.toLowerCase()} auf ${street}.`
      : `Nach ${rounded} ${unit} ${base.toLowerCase()}.`;
  }
  const unit = isKm ? 'kilometers' : 'meters';
  return street
    ? `In ${rounded} ${unit}, ${base.toLowerCase()} onto ${street}.`
    : `In ${rounded} ${unit}, ${base.toLowerCase()}.`;
}
