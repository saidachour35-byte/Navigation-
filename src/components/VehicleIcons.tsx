import { SupportedLanguage, VehicleIconId, VehicleMode } from '../types/navigation';

export interface VehicleIconSpec {
  id: VehicleIconId;
  group: 'basic' | 'car-style';
  label: Record<SupportedLanguage, string>;
  subtitle?: Record<SupportedLanguage, string>;
}

export const VEHICLE_ICON_CATALOG: VehicleIconSpec[] = [
  // Basic navigation markers
  {
    id: 'arrow-classic',
    group: 'basic',
    label: { ar: 'سهم تقليدي', tr: 'Klasik ok', de: 'Klassischer Pfeil', en: 'Classic arrow' },
  },
  {
    id: 'arrow-3d',
    group: 'basic',
    label: { ar: 'سهم ثلاثي الأبعاد', tr: '3D ok', de: '3D-Pfeil', en: '3D arrow' },
  },
  {
    id: 'car-generic',
    group: 'basic',
    label: { ar: 'سيارة عامة', tr: 'Standart otomobil', de: 'Standard-PKW', en: 'Generic car' },
  },
  {
    id: 'motorcycle',
    group: 'basic',
    label: { ar: 'دراجة نارية', tr: 'Motosiklet', de: 'Motorrad', en: 'Motorcycle' },
  },
  {
    id: 'bicycle',
    group: 'basic',
    label: { ar: 'دراجة هوائية', tr: 'Bisiklet', de: 'Fahrrad', en: 'Bicycle' },
  },
  {
    id: 'pedestrian',
    group: 'basic',
    label: { ar: 'شخص يمشي', tr: 'Yaya', de: 'Fußgänger', en: 'Pedestrian' },
  },
  {
    id: 'truck-lkw',
    group: 'basic',
    label: { ar: 'شاحنة LKW', tr: 'Kamyon (LKW)', de: 'LKW', en: 'Truck (LKW)' },
  },
  {
    id: 'van',
    group: 'basic',
    label: { ar: 'فان / نقل صغير', tr: 'Minibüs / Van', de: 'Transporter / Van', en: 'Cargo Van' },
  },
  // Body styles inspired by real vehicle segments (original silhouettes, no trademarks)
  {
    id: 'car-compact',
    group: 'car-style',
    label: { ar: 'سيارة مدينة صغيرة', tr: 'Küçük şehir otomobili', de: 'Kleinwagen', en: 'Compact City Car' },
    subtitle: { ar: 'فئة Spark', tr: 'Spark sınıfı', de: 'z. B. Spark-Klasse', en: 'Spark class' },
  },
  {
    id: 'car-mpv',
    group: 'car-style',
    label: { ar: 'عائلية MPV', tr: 'Aile MPV', de: 'Familien-Van / MPV', en: 'Family MPV' },
    subtitle: { ar: 'فئة Galaxy', tr: 'Galaxy sınıfı', de: 'z. B. Galaxy-Klasse', en: 'Galaxy class' },
  },
  {
    id: 'car-sport-sedan',
    group: 'car-style',
    label: { ar: 'سيدان رياضية', tr: 'Spor sedan', de: 'Sportlimousine', en: 'Sport Sedan' },
    subtitle: { ar: 'فئة BMW Sedan', tr: 'BMW sedan sınıfı', de: 'BMW-Limousinen-Klasse', en: 'Executive sport class' },
  },
  {
    id: 'car-touring',
    group: 'car-style',
    label: { ar: 'ستيشن تورينغ', tr: 'Touring station', de: 'Kombi / Touring', en: 'Touring Estate' },
    subtitle: { ar: 'فئة BMW Touring', tr: 'Touring sınıfı', de: 'Touring-Klasse', en: 'Touring class' },
  },
  {
    id: 'car-hatch',
    group: 'car-style',
    label: { ar: 'هاتشباك عصرية', tr: 'Modern hatchback', de: 'Schrägheck', en: 'Modern Hatchback' },
    subtitle: { ar: 'فئة Hyundai i20/i30', tr: 'Hyundai i20/i30 sınıfı', de: 'Hyundai-Kompaktklasse', en: 'Compact hatch class' },
  },
  {
    id: 'car-crossover',
    group: 'car-style',
    label: { ar: 'كروس أوفر', tr: 'Crossover SUV', de: 'Kompakt-SUV', en: 'Crossover SUV' },
    subtitle: { ar: 'فئة Hyundai Tucson', tr: 'Tucson sınıfı', de: 'Tucson-Klasse', en: 'Crossover class' },
  },
  {
    id: 'car-sedan',
    group: 'car-style',
    label: { ar: 'ليموزين / سيدان', tr: 'Limuzin / Sedan', de: 'Limousine', en: 'Executive Sedan' },
  },
  {
    id: 'car-suv',
    group: 'car-style',
    label: { ar: 'دفع رباعي SUV / جيب', tr: 'SUV / Arazi', de: 'Geländewagen / SUV', en: 'Full SUV / 4x4' },
  },
];

export const VEHICLE_COLOR_SWATCHES = [
  { id: 'white', hex: '#f8fafc' },
  { id: 'silver', hex: '#cbd5e1' },
  { id: 'gray', hex: '#64748b' },
  { id: 'graphite', hex: '#334155' },
  { id: 'black', hex: '#1e293b' },
  { id: 'blue', hex: '#0284c7' },
  { id: 'cobalt', hex: '#1d4ed8' },
  { id: 'teal', hex: '#0d9488' },
  { id: 'emerald', hex: '#059669' },
  { id: 'amber', hex: '#d97706' },
  { id: 'red', hex: '#dc2626' },
  { id: 'violet', hex: '#7c3aed' },
];

export function resolveEffectiveVehicleIcon(
  selectedIcon: VehicleIconId,
  travelMode: VehicleMode,
  autoMatchMode: boolean
): VehicleIconId {
  if (!autoMatchMode) return selectedIcon;
  if (travelMode === 'bicycle') return 'bicycle';
  if (travelMode === 'pedestrian') return 'pedestrian';
  if (travelMode === 'motorcycle') return 'motorcycle';
  return selectedIcon;
}

/**
 * Generates clean, original top-down SVG markup for both the Settings gallery
 * and the rotating MapLibre navigation marker. No corporate logos used.
 */
export function buildVehicleSvgMarkup(iconId: VehicleIconId, color: string, size = 44): string {
  const stroke = color.toLowerCase() === '#f8fafc' || color.toLowerCase() === '#cbd5e1' ? '#334155' : '#ffffff';
  const glass = '#0f172a';

  switch (iconId) {
    case 'arrow-classic':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M24 5L40 41L24 33L8 41L24 5Z" fill="${color}" stroke="${stroke}" stroke-width="2.5" stroke-linejoin="round"/>
      </svg>`;

    case 'arrow-3d':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M24 4L41 40L24 32L24 4Z" fill="${color}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <path d="M24 4L7 40L24 32L24 4Z" fill="${color}" fill-opacity="0.72" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <path d="M24 4L24 32" stroke="#ffffff" stroke-width="1.5" stroke-opacity="0.85"/>
      </svg>`;

    case 'motorcycle':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="21" y="5" width="6" height="10" rx="3" fill="#1e293b"/>
        <rect x="21" y="33" width="6" height="10" rx="3" fill="#1e293b"/>
        <path d="M13 15H35" stroke="#334155" stroke-width="2.8" stroke-linecap="round"/>
        <rect x="19" y="13" width="10" height="22" rx="5" fill="${color}" stroke="${stroke}" stroke-width="1.8"/>
        <circle cx="24" cy="21" r="4.2" fill="#e2e8f0" stroke="#0f172a" stroke-width="1.2"/>
        <rect x="22" y="8" width="4" height="2" rx="1" fill="#fef08a"/>
      </svg>`;

    case 'bicycle':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="22.5" y="5" width="3" height="12" rx="1.5" fill="#0f172a"/>
        <rect x="22.5" y="31" width="3" height="12" rx="1.5" fill="#0f172a"/>
        <path d="M12 14L36 14" stroke="#334155" stroke-width="2.6" stroke-linecap="round"/>
        <line x1="24" y1="10" x2="24" y2="38" stroke="${color}" stroke-width="3.6" stroke-linecap="round"/>
        <circle cx="24" cy="24" r="4.2" fill="${color}" stroke="${stroke}" stroke-width="1.5"/>
        <ellipse cx="24" cy="31" rx="3.4" ry="2.6" fill="#0f172a"/>
      </svg>`;

    case 'pedestrian':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <ellipse cx="24" cy="25" rx="11" ry="6.5" fill="${color}" stroke="${stroke}" stroke-width="2"/>
        <circle cx="24" cy="21" r="6" fill="#fde68a" stroke="#0f172a" stroke-width="1.5"/>
        <path d="M18 19C19 14.5 29 14.5 30 19" fill="${color}"/>
        <path d="M24 8L28 14H20L24 8Z" fill="${color}" stroke="${stroke}" stroke-width="1.2" stroke-linejoin="round"/>
      </svg>`;

    case 'truck-lkw':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="13" y="3" width="22" height="11" rx="3" fill="${color}" stroke="${stroke}" stroke-width="1.8"/>
        <rect x="15" y="5" width="18" height="4" rx="1.5" fill="${glass}" fill-opacity="0.82"/>
        <rect x="12" y="15" width="24" height="30" rx="2.5" fill="#e2e8f0" stroke="#334155" stroke-width="1.8"/>
        <line x1="15" y1="21" x2="33" y2="21" stroke="#94a3b8" stroke-width="1"/>
        <line x1="15" y1="28" x2="33" y2="28" stroke="#94a3b8" stroke-width="1"/>
        <line x1="15" y1="35" x2="33" y2="35" stroke="#94a3b8" stroke-width="1"/>
        <rect x="14" y="2.5" width="4" height="1.8" rx="0.8" fill="#fef08a"/>
        <rect x="30" y="2.5" width="4" height="1.8" rx="0.8" fill="#fef08a"/>
      </svg>`;

    case 'van':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="13" y="5" width="22" height="38" rx="5.5" fill="${color}" stroke="${stroke}" stroke-width="1.8"/>
        <rect x="15.5" y="10" width="17" height="6.5" rx="2" fill="${glass}" fill-opacity="0.85"/>
        <rect x="16" y="19" width="16" height="20" rx="2" fill="#ffffff" fill-opacity="0.16"/>
        <rect x="15" y="4.5" width="4.5" height="2" rx="1" fill="#fef08a"/>
        <rect x="28.5" y="4.5" width="4.5" height="2" rx="1" fill="#fef08a"/>
        <rect x="15" y="41.5" width="4.5" height="2" rx="1" fill="#ef4444"/>
        <rect x="28.5" y="41.5" width="4.5" height="2" rx="1" fill="#ef4444"/>
      </svg>`;

    case 'car-compact':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="14.5" y="9" width="19" height="30" rx="7.5" fill="${color}" stroke="${stroke}" stroke-width="1.8"/>
        <rect x="16.5" y="15" width="15" height="6.5" rx="2.5" fill="${glass}" fill-opacity="0.85"/>
        <rect x="17" y="29" width="14" height="5" rx="2" fill="${glass}" fill-opacity="0.72"/>
        <rect x="16" y="9" width="4" height="1.8" rx="0.9" fill="#fef08a"/>
        <rect x="28" y="9" width="4" height="1.8" rx="0.9" fill="#fef08a"/>
        <rect x="16.5" y="37.2" width="4" height="1.8" rx="0.9" fill="#ef4444"/>
        <rect x="27.5" y="37.2" width="4" height="1.8" rx="0.9" fill="#ef4444"/>
      </svg>`;

    case 'car-mpv':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="13" y="5" width="22" height="38" rx="6.5" fill="${color}" stroke="${stroke}" stroke-width="1.8"/>
        <rect x="15.5" y="11" width="17" height="7" rx="2.5" fill="${glass}" fill-opacity="0.86"/>
        <rect x="16" y="20" width="16" height="13" rx="2" fill="${glass}" fill-opacity="0.28"/>
        <rect x="16" y="35" width="16" height="4.5" rx="1.8" fill="${glass}" fill-opacity="0.75"/>
        <rect x="15" y="5" width="4.5" height="2" rx="1" fill="#fef08a"/>
        <rect x="28.5" y="5" width="4.5" height="2" rx="1" fill="#fef08a"/>
        <rect x="15" y="41.5" width="5" height="2" rx="1" fill="#ef4444"/>
        <rect x="28" y="41.5" width="5" height="2" rx="1" fill="#ef4444"/>
      </svg>`;

    case 'car-sport-sedan':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M16 7C16 5.2 19 4 24 4C29 4 32 5.2 32 7L34 16V35C34 39.5 31 43 24 43C17 43 14 39.5 14 35V16L16 7Z" fill="${color}" stroke="${stroke}" stroke-width="1.8"/>
        <path d="M17.5 16H30.5L29 22H19L17.5 16Z" fill="${glass}" fill-opacity="0.9"/>
        <path d="M18.5 31H29.5L28 36H20L18.5 31Z" fill="${glass}" fill-opacity="0.8"/>
        <line x1="20" y1="6.5" x2="22.5" y2="6.5" stroke="#0f172a" stroke-width="1.2"/>
        <line x1="25.5" y1="6.5" x2="28" y2="6.5" stroke="#0f172a" stroke-width="1.2"/>
        <rect x="15.5" y="6.2" width="4" height="1.8" rx="0.8" fill="#fef08a"/>
        <rect x="28.5" y="6.2" width="4" height="1.8" rx="0.8" fill="#fef08a"/>
        <rect x="16" y="40.5" width="4.5" height="1.8" rx="0.8" fill="#ef4444"/>
        <rect x="27.5" y="40.5" width="4.5" height="1.8" rx="0.8" fill="#ef4444"/>
      </svg>`;

    case 'car-touring':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="13.5" y="5" width="21" height="38" rx="6" fill="${color}" stroke="${stroke}" stroke-width="1.8"/>
        <rect x="16" y="13.5" width="16" height="6" rx="2" fill="${glass}" fill-opacity="0.88"/>
        <line x1="16" y1="21" x2="16" y2="38" stroke="#94a3b8" stroke-width="1.5" stroke-linecap="round"/>
        <line x1="32" y1="21" x2="32" y2="38" stroke="#94a3b8" stroke-width="1.5" stroke-linecap="round"/>
        <rect x="17" y="34.5" width="14" height="4.5" rx="1.8" fill="${glass}" fill-opacity="0.78"/>
        <rect x="15.5" y="5.2" width="4" height="1.8" rx="0.8" fill="#fef08a"/>
        <rect x="28.5" y="5.2" width="4" height="1.8" rx="0.8" fill="#fef08a"/>
        <rect x="15.5" y="41" width="5" height="1.8" rx="0.8" fill="#ef4444"/>
        <rect x="27.5" y="41" width="5" height="1.8" rx="0.8" fill="#ef4444"/>
      </svg>`;

    case 'car-crossover':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="12.5" y="6" width="23" height="36" rx="7" fill="${color}" stroke="${stroke}" stroke-width="1.8"/>
        <rect x="15" y="13.5" width="18" height="6.5" rx="2.2" fill="${glass}" fill-opacity="0.88"/>
        <rect x="16.5" y="21.5" width="15" height="9" rx="2" fill="${glass}" fill-opacity="0.32"/>
        <rect x="16" y="32.5" width="16" height="4.8" rx="2" fill="${glass}" fill-opacity="0.78"/>
        <rect x="14.5" y="6.2" width="4.8" height="2" rx="1" fill="#fef08a"/>
        <rect x="28.7" y="6.2" width="4.8" height="2" rx="1" fill="#fef08a"/>
        <rect x="15" y="39.8" width="5" height="2" rx="1" fill="#ef4444"/>
        <rect x="28" y="39.8" width="5" height="2" rx="1" fill="#ef4444"/>
      </svg>`;

    case 'car-suv':
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="11.5" y="5" width="25" height="38" rx="5.5" fill="${color}" stroke="${stroke}" stroke-width="1.9"/>
        <rect x="14" y="13" width="20" height="6.5" rx="1.8" fill="${glass}" fill-opacity="0.88"/>
        <rect x="14.5" y="21.5" width="19" height="14" rx="1.8" fill="#0f172a" fill-opacity="0.22"/>
        <rect x="19" y="41.5" width="10" height="3.2" rx="1.2" fill="#1e293b"/>
        <rect x="13.5" y="5.2" width="5" height="2" rx="0.9" fill="#fef08a"/>
        <rect x="29.5" y="5.2" width="5" height="2" rx="0.9" fill="#fef08a"/>
        <rect x="13.5" y="40.2" width="4.8" height="1.8" rx="0.8" fill="#ef4444"/>
        <rect x="29.7" y="40.2" width="4.8" height="1.8" rx="0.8" fill="#ef4444"/>
      </svg>`;

    case 'car-hatch':
    case 'car-sedan':
    case 'car-generic':
    default:
      return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="13.5" y="6" width="21" height="36" rx="7" fill="${color}" stroke="${stroke}" stroke-width="1.8"/>
        <rect x="16" y="13.5" width="16" height="6.2" rx="2.2" fill="${glass}" fill-opacity="0.88"/>
        <rect x="16.5" y="30.5" width="15" height="5" rx="2" fill="${glass}" fill-opacity="0.78"/>
        <rect x="15.5" y="6.2" width="4.5" height="1.8" rx="0.9" fill="#fef08a"/>
        <rect x="28" y="6.2" width="4.5" height="1.8" rx="0.9" fill="#fef08a"/>
        <rect x="16" y="40" width="4.5" height="1.8" rx="0.9" fill="#ef4444"/>
        <rect x="27.5" y="40" width="4.5" height="1.8" rx="0.9" fill="#ef4444"/>
      </svg>`;
  }
}

export function VehiclePreviewIcon({
  iconId,
  color,
  size = 44,
}: {
  iconId: VehicleIconId;
  color: string;
  size?: number;
}) {
  return (
    <span
      className="inline-flex items-center justify-center shrink-0"
      dangerouslySetInnerHTML={{ __html: buildVehicleSvgMarkup(iconId, color, size) }}
    />
  );
}
