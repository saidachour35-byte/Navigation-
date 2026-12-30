import { useEffect, useState } from 'react';

export const OFFICIAL_LOGO_URL =
  '/assets/aistudio/file_00000000e61c91f4a1bba21483aedf7c_0597be1e.png';

interface SplashScreenProps {
  onDone: () => void;
}

/**
 * Brief startup splash displaying the unmodified official Achour Navigation logo.
 * Users can tap anywhere to dismiss immediately.
 */
export function SplashScreen({ onDone }: SplashScreenProps) {
  const [fading, setFading] = useState(false);

  useEffect(() => {
    const fadeTimer = window.setTimeout(() => setFading(true), 950);
    const doneTimer = window.setTimeout(onDone, 1300);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
    };
  }, [onDone]);

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="Achour Navigation"
      onClick={onDone}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onDone();
      }}
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center bg-gradient-to-b from-[#06214f] via-[#0b3e8c] to-[#041533] transition-opacity duration-350 ${
        fading ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <img
        src={OFFICIAL_LOGO_URL}
        alt="Achour Navigation"
        className="w-48 h-48 sm:w-56 sm:h-56 object-contain drop-shadow-[0_18px_40px_rgba(0,0,0,0.45)]"
      />
      <div className="mt-5 text-white/85 text-sm font-medium tracking-wide">
        Achour Navigation
      </div>
    </div>
  );
}
