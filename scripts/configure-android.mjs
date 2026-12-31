import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const androidDir = path.join(root, 'android');

if (!fs.existsSync(androidDir)) {
  console.error('[configure-android] Missing android/ directory. Run "npx cap add android" first.');
  process.exit(1);
}

// 1. Copy AchourTtsPlugin.java into Android source tree
const pluginSrc = path.join(root, 'android-native', 'AchourTtsPlugin.java');
const pkgDir = path.join(androidDir, 'app', 'src', 'main', 'java', 'com', 'achour', 'navigation');
const pluginDst = path.join(pkgDir, 'AchourTtsPlugin.java');

if (!fs.existsSync(pluginSrc)) {
  console.error('[configure-android] Missing android-native/AchourTtsPlugin.java');
  process.exit(1);
}

fs.mkdirSync(pkgDir, { recursive: true });
fs.copyFileSync(pluginSrc, pluginDst);
console.log('[configure-android] Copied AchourTtsPlugin.java ->', path.relative(root, pluginDst));

// 2. Write MainActivity.java with:
//    - Native AchourTtsPlugin registration
//    - Locked Landscape orientation (sensorLandscape — supports left/right flip for car mounts)
//    - Permanent sticky Full Screen / Immersive Mode hiding status bar (clock, battery, signal) & nav bar
//    - Screen keep-awake flag during navigation
const mainActivityPath = path.join(pkgDir, 'MainActivity.java');
const mainActivityCode = `package com.achour.navigation;

import android.content.pm.ActivityInfo;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AchourTtsPlugin.class);
        super.onCreate(savedInstanceState);

        // Lock orientation to landscape (allows 180-deg flip for car head units / mounts)
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);

        // Keep display awake while navigating
        Window window = getWindow();
        if (window != null) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            window.addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
        }

        enableImmersiveFullscreen();
    }

    @Override
    public void onResume() {
        super.onResume();
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        enableImmersiveFullscreen();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            enableImmersiveFullscreen();
        }
    }

    private void enableImmersiveFullscreen() {
        Window window = getWindow();
        if (window == null) return;

        View decorView = window.getDecorView();
        if (decorView == null) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false);
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                );
            }
        } else {
            @SuppressWarnings("deprecation")
            final int flags = View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
            decorView.setSystemUiVisibility(flags);
            decorView.setOnSystemUiVisibilityChangeListener(visibility -> {
                if ((visibility & View.SYSTEM_UI_FLAG_FULLSCREEN) == 0) {
                    decorView.postDelayed(() -> decorView.setSystemUiVisibility(flags), 1500);
                }
            });
        }
    }
}
`;
fs.writeFileSync(mainActivityPath, mainActivityCode, 'utf8');
console.log('[configure-android] Updated MainActivity.java (TTS plugin + sensorLandscape + sticky immersive fullscreen)');

// 3. Patch AndroidManifest.xml with required permissions, Android 11+ <queries>, and locked sensorLandscape
const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
if (!fs.existsSync(manifestPath)) {
  console.error('[configure-android] Missing AndroidManifest.xml');
  process.exit(1);
}

let manifest = fs.readFileSync(manifestPath, 'utf8');

// Enforce sensorLandscape and full configChanges on MainActivity
manifest = manifest.replace(
  /<activity([\s\S]*?)android:name="\.MainActivity"([\s\S]*?)>/,
  (fullMatch) => {
    let tag = fullMatch;
    if (/android:screenOrientation="[^"]*"/.test(tag)) {
      tag = tag.replace(/android:screenOrientation="[^"]*"/, 'android:screenOrientation="sensorLandscape"');
    } else {
      tag = tag.replace(
        'android:name=".MainActivity"',
        'android:name=".MainActivity"\n            android:screenOrientation="sensorLandscape"'
      );
    }
    const desiredConfig =
      'orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode';
    if (/android:configChanges="[^"]*"/.test(tag)) {
      tag = tag.replace(/android:configChanges="[^"]*"/, `android:configChanges="${desiredConfig}"`);
    } else {
      tag = tag.replace(
        'android:name=".MainActivity"',
        `android:name=".MainActivity"\n            android:configChanges="${desiredConfig}"`
      );
    }
    return tag;
  }
);
console.log('[configure-android] Locked MainActivity to sensorLandscape in AndroidManifest.xml');

const requiredPermissions = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.WAKE_LOCK',
  'android.permission.FOREGROUND_SERVICE',
];

const missingPerms = requiredPermissions.filter(
  (perm) => !manifest.includes(`android:name="${perm}"`)
);

if (missingPerms.length > 0) {
  const permBlock = missingPerms
    .map((perm) => `    <uses-permission android:name="${perm}" />`)
    .join('\n');
  manifest = manifest.replace('</manifest>', `${permBlock}\n</manifest>`);
  console.log('[configure-android] Added permissions:', missingPerms.join(', '));
}

const requiredIntents = [
  'android.intent.action.TTS_SERVICE',
  'android.speech.RecognitionService',
];

const missingIntents = requiredIntents.filter((action) => !manifest.includes(action));
if (missingIntents.length > 0) {
  const intentEntries = missingIntents
    .map((action) => `        <intent>\n            <action android:name="${action}" />\n        </intent>`)
    .join('\n');
  if (manifest.includes('<queries>')) {
    manifest = manifest.replace('<queries>', `<queries>\n${intentEntries}`);
  } else {
    manifest = manifest.replace(
      '</manifest>',
      `    <queries>\n${intentEntries}\n    </queries>\n</manifest>`
    );
  }
  console.log('[configure-android] Added <queries> intents:', missingIntents.join(', '));
}

// Mark GPS/microphone hardware optional so car head units without mic still install cleanly
const optionalFeatures = [
  'android.hardware.location.gps',
  'android.hardware.microphone',
];
const missingFeatures = optionalFeatures.filter((f) => !manifest.includes(`android:name="${f}"`));
if (missingFeatures.length > 0) {
  const featureBlock = missingFeatures
    .map((f) => `    <uses-feature android:name="${f}" android:required="false" />`)
    .join('\n');
  manifest = manifest.replace('</manifest>', `${featureBlock}\n</manifest>`);
  console.log('[configure-android] Added optional hardware features:', missingFeatures.join(', '));
}

fs.writeFileSync(manifestPath, manifest, 'utf8');

// 4. Patch res/values/styles.xml for immediate windowFullscreen from frame 0 (before JS loads)
const stylesPath = path.join(androidDir, 'app', 'src', 'main', 'res', 'values', 'styles.xml');
if (fs.existsSync(stylesPath)) {
  let styles = fs.readFileSync(stylesPath, 'utf8');
  const ensureFullscreenInStyle = (xml, styleName) => {
    const regex = new RegExp(`(<style\\s+name="${styleName.replace(/\./g, '\\.')}"[^>]*>)([\\s\\S]*?)(<\\/style>)`);
    return xml.replace(regex, (m, openTag, body, closeTag) => {
      let nextBody = body;
      if (!nextBody.includes('android:windowFullscreen')) {
        nextBody += `\n        <item name="android:windowFullscreen">true</item>`;
      } else {
        nextBody = nextBody.replace(
          /<item\s+name="android:windowFullscreen">[^<]*<\/item>/,
          '<item name="android:windowFullscreen">true</item>'
        );
      }
      if (!nextBody.includes('android:windowContentOverlay')) {
        nextBody += `\n        <item name="android:windowContentOverlay">@null</item>`;
      }
      return `${openTag}${nextBody}\n    ${closeTag}`;
    });
  };
  styles = ensureFullscreenInStyle(styles, 'AppTheme.NoActionBar');
  styles = ensureFullscreenInStyle(styles, 'AppTheme.NoActionBarLaunch');
  fs.writeFileSync(stylesPath, styles, 'utf8');
  console.log('[configure-android] Patched styles.xml with windowFullscreen=true');
}

// 5. Add values-v28/styles.xml for notch / display cutout edge-to-edge on Android 9+ without API 27 lint errors
//    Read the actual parent attributes from Capacitor's generated styles.xml to prevent resource-link mismatches.
const valuesV28Dir = path.join(androidDir, 'app', 'src', 'main', 'res', 'values-v28');
fs.mkdirSync(valuesV28Dir, { recursive: true });
let noActionBarParent = 'Theme.AppCompat.DayNight.NoActionBar';
let launchParent = 'Theme.SplashScreen';
let launchExtra = '        <item name="android:background">@drawable/splash</item>';
if (fs.existsSync(stylesPath)) {
  const stylesContent = fs.readFileSync(stylesPath, 'utf8');
  const p1 = stylesContent.match(/<style\s+name="AppTheme\.NoActionBar"\s+parent="([^"]+)"/);
  if (p1) noActionBarParent = p1[1];
  const p2 = stylesContent.match(/<style\s+name="AppTheme\.NoActionBarLaunch"\s+parent="([^"]+)"/);
  if (p2) launchParent = p2[1];
  if (!stylesContent.includes('@drawable/splash')) {
    launchExtra = '';
  }
}
fs.writeFileSync(
  path.join(valuesV28Dir, 'styles.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme.NoActionBar" parent="${noActionBarParent}">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:windowFullscreen">true</item>
        <item name="android:windowContentOverlay">@null</item>
        <item name="android:windowLayoutInDisplayCutoutMode">shortEdges</item>
        <item name="android:background">@null</item>
    </style>
    <style name="AppTheme.NoActionBarLaunch" parent="${launchParent}">
        <item name="android:windowFullscreen">true</item>
        <item name="android:windowContentOverlay">@null</item>
        <item name="android:windowLayoutInDisplayCutoutMode">shortEdges</item>
${launchExtra}
    </style>
</resources>
`,
  'utf8'
);
console.log('[configure-android] Wrote values-v28/styles.xml with shortEdges cutout mode');

// 6. Enforce minimum SDK 27 (Android 8.1+)
const variablesGradle = path.join(androidDir, 'variables.gradle');
if (fs.existsSync(variablesGradle)) {
  let gradle = fs.readFileSync(variablesGradle, 'utf8');
  if (!gradle.includes("androidxActivityVersion")) {
    gradle = gradle.replace("ext {", "ext {\n    androidxActivityVersion = '1.10.1'");
    fs.writeFileSync(variablesGradle, gradle, 'utf8');
  }
}
if (fs.existsSync(variablesGradle)) {
  let gradle = fs.readFileSync(variablesGradle, 'utf8');
  const match = gradle.match(/minSdkVersion\s*=\s*(\d+)/);
  if (match && Number(match[1]) < 27) {
    gradle = gradle.replace(/minSdkVersion\s*=\s*\d+/, 'minSdkVersion = 27');
    fs.writeFileSync(variablesGradle, gradle, 'utf8');
    console.log('[configure-android] Raised minSdkVersion to 27 (Android 8.1+)');
  } else {
    console.log('[configure-android] minSdkVersion already >= 27');
  }
}

// 7. Wire release signingConfig in generated android/app/build.gradle from CI environment variables
const appBuildGradlePath = path.join(androidDir, 'app', 'build.gradle');
if (fs.existsSync(appBuildGradlePath)) {
  let appGradle = fs.readFileSync(appBuildGradlePath, 'utf8');
  if (!appGradle.includes('signingConfigs {')) {
    const signingBlock = `    signingConfigs {
        release {
            def ksFile = System.getenv("KEYSTORE_FILE")
            if (ksFile != null && !ksFile.isEmpty() && file(ksFile).exists()) {
                storeFile file(ksFile)
                storePassword System.getenv("KEYSTORE_PASSWORD")
                keyAlias System.getenv("KEY_ALIAS")
                keyPassword System.getenv("KEY_PASSWORD")
            }
        }
    }
`;
    if (/^\s*buildTypes\s*\{/m.test(appGradle)) {
      appGradle = appGradle.replace(/^(\s*buildTypes\s*\{)/m, `${signingBlock}$1`);
    }
  }

  if (!appGradle.includes('signingConfig signingConfigs.release')) {
    appGradle = appGradle.replace(
      /(buildTypes\s*\{[\s\S]*?release\s*\{)/,
      `$1\n            if (System.getenv("KEYSTORE_FILE")) {\n                signingConfig signingConfigs.release\n            }`
    );
  }

  fs.writeFileSync(appBuildGradlePath, appGradle, 'utf8');
  console.log('[configure-android] Wired release signingConfig in android/app/build.gradle');
}

console.log('[configure-android] Done.');
