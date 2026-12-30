/**
 * Capacitor configuration for building Achour Navigation Android APK.
 * Targets Android 8.1+ (API level 27) and phone + car head unit displays (7", 9", 10.1").
 *
 * Build steps:
 *   npm run build
 *   npm install -D @capacitor/cli @capacitor/android
 *   npx cap add android
 *   npx cap sync android
 *   npx cap open android
 */
const config = {
  appId: 'com.achour.navigation',
  appName: 'Achour Navigation',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    backgroundColor: '#0b1120',
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
