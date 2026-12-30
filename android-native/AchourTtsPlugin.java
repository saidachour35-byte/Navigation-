package com.achour.navigation;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Native Android Text-to-Speech bridge for Achour Navigation.
 * Targets Android 8.1+ (API 27) phones and car head units.
 * Handles engine initialization queue, offline voice detection, navigation
 * audio attributes, transient ducking audio focus, and explicit error reporting.
 */
@CapacitorPlugin(name = "AchourTts")
public class AchourTtsPlugin extends Plugin implements TextToSpeech.OnInitListener {

    private static final long INIT_TIMEOUT_MS = 5000L;

    private final Object initLock = new Object();
    private final List<Runnable> pendingTasks = new ArrayList<>();
    private final ConcurrentHashMap<String, PluginCall> activeCalls = new ConcurrentHashMap<>();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private TextToSpeech tts;
    private boolean initializing = false;
    private boolean ready = false;
    private String initError = null;

    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private AudioAttributes audioAttributes;

    @Override
    public void load() {
        super.load();
        Context ctx = getContext();
        if (ctx != null) {
            audioManager = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        }
        audioAttributes = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
        ensureTtsInitialized();
    }

    private void ensureTtsInitialized() {
        synchronized (initLock) {
            if (ready || initializing) {
                return;
            }
            Context ctx = getContext();
            if (ctx == null) {
                initError = "Android context is unavailable for Text-to-Speech.";
                drainPendingTasks();
                return;
            }
            initializing = true;
            initError = null;
            mainHandler.post(() -> {
                try {
                    tts = new TextToSpeech(ctx.getApplicationContext(), this);
                } catch (Exception ex) {
                    synchronized (initLock) {
                        initializing = false;
                        ready = false;
                        initError = "Failed to start Android Text-to-Speech: " + ex.getMessage();
                    }
                    drainPendingTasks();
                }
            });

            mainHandler.postDelayed(() -> {
                boolean timedOut = false;
                synchronized (initLock) {
                    if (initializing && !ready) {
                        initializing = false;
                        initError = "Android Text-to-Speech engine timed out during initialization.";
                        timedOut = true;
                    }
                }
                if (timedOut) {
                    drainPendingTasks();
                }
            }, INIT_TIMEOUT_MS);
        }
    }

    @Override
    public void onInit(int status) {
        synchronized (initLock) {
            initializing = false;
            if (status == TextToSpeech.SUCCESS && tts != null) {
                ready = true;
                initError = null;
                try {
                    tts.setAudioAttributes(audioAttributes);
                } catch (Exception ignored) {
                    // Continue with default stream attributes if head unit rejects guidance usage
                }
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override
                    public void onStart(String utteranceId) {
                        // Speech started
                    }

                    @Override
                    public void onDone(String utteranceId) {
                        abandonNavAudioFocus();
                        PluginCall call = activeCalls.remove(utteranceId);
                        if (call != null) {
                            JSObject ret = new JSObject();
                            ret.put("ok", true);
                            call.resolve(ret);
                        }
                    }

                    @Override
                    public void onError(String utteranceId) {
                        handleUtteranceError(utteranceId, "Android Text-to-Speech playback error.");
                    }

                    @Override
                    public void onError(String utteranceId, int errorCode) {
                        handleUtteranceError(utteranceId, describeTtsError(errorCode));
                    }

                    @Override
                    public void onStop(String utteranceId, boolean interrupted) {
                        abandonNavAudioFocus();
                        PluginCall call = activeCalls.remove(utteranceId);
                        if (call != null) {
                            JSObject ret = new JSObject();
                            ret.put("ok", true);
                            call.resolve(ret);
                        }
                    }
                });
            } else {
                ready = false;
                initError = "Android Text-to-Speech engine failed to initialize (status " + status + ").";
            }
        }
        drainPendingTasks();
    }

    private void handleUtteranceError(String utteranceId, String message) {
        abandonNavAudioFocus();
        PluginCall call = activeCalls.remove(utteranceId);
        if (call != null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", message);
            call.resolve(ret);
        }
    }

    private String describeTtsError(int code) {
        switch (code) {
            case TextToSpeech.ERROR_NETWORK:
                return "Network error while synthesizing online voice.";
            case TextToSpeech.ERROR_NETWORK_TIMEOUT:
                return "Network timeout while synthesizing online voice.";
            case TextToSpeech.ERROR_NOT_INSTALLED_YET:
                return "Voice language pack is not installed on this device.";
            case TextToSpeech.ERROR_OUTPUT:
                return "Audio output error on device speaker/head unit.";
            case TextToSpeech.ERROR_SERVICE:
                return "Android Text-to-Speech service error.";
            case TextToSpeech.ERROR_SYNTHESIS:
                return "Text-to-Speech synthesis failed for this phrase.";
            case TextToSpeech.ERROR_INVALID_REQUEST:
                return "Invalid Text-to-Speech request.";
            default:
                return "Android Text-to-Speech error (code " + code + ").";
        }
    }

    private void runWhenReady(Runnable task) {
        synchronized (initLock) {
            if (ready) {
                task.run();
                return;
            }
            if (initError != null && !initializing) {
                // Retry once in case TTS service was installed or awakened
                ensureTtsInitialized();
                if (initializing) {
                    pendingTasks.add(task);
                    return;
                }
                task.run();
                return;
            }
            pendingTasks.add(task);
        }
        ensureTtsInitialized();
    }

    private void drainPendingTasks() {
        List<Runnable> copy;
        synchronized (initLock) {
            copy = new ArrayList<>(pendingTasks);
            pendingTasks.clear();
        }
        for (Runnable r : copy) {
            r.run();
        }
    }

    private void requestNavAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (focusRequest == null) {
                    focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                            .setAudioAttributes(audioAttributes)
                            .setWillPauseWhenDucked(false)
                            .setAcceptsDelayedFocusGain(false)
                            .build();
                }
                audioManager.requestAudioFocus(focusRequest);
            } else {
                audioManager.requestAudioFocus(
                        null,
                        AudioManager.STREAM_MUSIC,
                        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                );
            }
        } catch (Exception ignored) {
            // Do not block speech if head unit denies focus call
        }
    }

    private void abandonNavAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (focusRequest != null) {
                    audioManager.abandonAudioFocusRequest(focusRequest);
                }
            } else {
                audioManager.abandonAudioFocus(null);
            }
        } catch (Exception ignored) {
            // ignore
        }
    }

    private Locale parseLocale(String langTag) {
        if (langTag == null || langTag.trim().isEmpty()) {
            return Locale.getDefault();
        }
        String normalized = langTag.trim().replace('_', '-');
        Locale locale = Locale.forLanguageTag(normalized);
        if (locale.getLanguage() == null || locale.getLanguage().isEmpty()) {
            return Locale.getDefault();
        }
        return locale;
    }

    private String inferVoiceGender(Voice voice) {
        if (voice == null) return "neutral";
        String name = voice.getName() == null ? "" : voice.getName().toLowerCase(Locale.ROOT);
        if (name.contains("female") || name.contains("-f-") || name.contains("woman")) {
            return "female";
        }
        if (name.contains("male") || name.contains("-m-") || name.contains("man")) {
            return "male";
        }
        return "neutral";
    }

    private boolean isOfflineVoice(Voice voice) {
        if (voice == null) return false;
        try {
            return !voice.isNetworkConnectionRequired();
        } catch (Exception ignored) {
            return false;
        }
    }

    private Voice findBestVoice(String preferredVoiceName, String preferredGender, int voiceSlot, Locale targetLocale) {
        if (tts == null) return null;
        Set<Voice> voices;
        try {
            voices = tts.getVoices();
        } catch (Exception ignored) {
            return null;
        }
        if (voices == null || voices.isEmpty()) return null;

        if (preferredVoiceName != null && !preferredVoiceName.trim().isEmpty()) {
            String wanted = preferredVoiceName.trim();
            for (Voice v : voices) {
                if (v.getName() != null && v.getName().equalsIgnoreCase(wanted)) {
                    return v;
                }
            }
        }

        String langPrefix = targetLocale.getLanguage().toLowerCase(Locale.ROOT);
        List<Voice> offlineMatching = new ArrayList<>();
        List<Voice> anyMatching = new ArrayList<>();
        for (Voice v : voices) {
            Locale vLocale = v.getLocale();
            if (vLocale == null) continue;
            if (!vLocale.getLanguage().toLowerCase(Locale.ROOT).equals(langPrefix)) {
                continue;
            }
            anyMatching.add(v);
            if (isOfflineVoice(v)) {
                offlineMatching.add(v);
            }
        }

        List<Voice> pool = !offlineMatching.isEmpty() ? offlineMatching : anyMatching;
        if (pool.isEmpty()) return null;

        if (preferredGender != null && !preferredGender.trim().isEmpty()) {
            String wantedGender = preferredGender.trim().toLowerCase(Locale.ROOT);
            List<Voice> genderPool = new ArrayList<>();
            for (Voice v : pool) {
                if (inferVoiceGender(v).equalsIgnoreCase(wantedGender)) {
                    genderPool.add(v);
                }
            }
            if (!genderPool.isEmpty()) {
                int idx = Math.abs(voiceSlot) % genderPool.size();
                return genderPool.get(idx);
            }
        }

        int fallbackIdx = Math.abs(voiceSlot) % pool.size();
        return pool.get(fallbackIdx);
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "");
        if (text == null || text.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
            return;
        }

        String langTag = call.getString("lang", "en-US");
        Float rate = call.getFloat("rate", 1.0f);
        Float pitch = call.getFloat("pitch", 1.0f);
        Float volume = call.getFloat("volume", 1.0f);
        String voiceName = call.getString("voiceName", null);
        String voiceGender = call.getString("voiceGender", null);
        Integer voiceSlotObj = call.getInt("voiceSlot", 0);
        int voiceSlot = voiceSlotObj != null ? voiceSlotObj : 0;

        runWhenReady(() -> {
            if (!ready || tts == null) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", initError != null ? initError : "Android Text-to-Speech is not ready.");
                call.resolve(ret);
                return;
            }

            try {
                Locale locale = parseLocale(langTag);
                Voice selected = findBestVoice(voiceName, voiceGender, voiceSlot, locale);
                if (selected != null) {
                    tts.setVoice(selected);
                } else {
                    int langResult = tts.setLanguage(locale);
                    if (langResult == TextToSpeech.LANG_MISSING_DATA
                            || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                        JSObject ret = new JSObject();
                        ret.put("ok", false);
                        ret.put("error", langResult == TextToSpeech.LANG_MISSING_DATA
                                ? "Voice data missing for " + langTag + ". Please download the language pack in Android TTS settings."
                                : "Language not supported by Android TTS engine: " + langTag);
                        call.resolve(ret);
                        return;
                    }
                }

                float safeRate = Math.max(0.5f, Math.min(2.0f, rate != null ? rate : 1.0f));
                float safePitch = Math.max(0.5f, Math.min(2.0f, pitch != null ? pitch : 1.0f));
                float safeVol = Math.max(0.0f, Math.min(1.0f, volume != null ? volume : 1.0f));

                tts.setSpeechRate(safeRate);
                tts.setPitch(safePitch);

                // Resolve any previous interrupted call cleanly
                for (String key : new ArrayList<>(activeCalls.keySet())) {
                    PluginCall prev = activeCalls.remove(key);
                    if (prev != null) {
                        JSObject okPrev = new JSObject();
                        okPrev.put("ok", true);
                        prev.resolve(okPrev);
                    }
                }

                requestNavAudioFocus();

                String utteranceId = "achour_" + UUID.randomUUID().toString();
                activeCalls.put(utteranceId, call);

                Bundle params = new Bundle();
                params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, safeVol);

                int queued = tts.speak(text.trim(), TextToSpeech.QUEUE_FLUSH, params, utteranceId);
                if (queued != TextToSpeech.SUCCESS) {
                    activeCalls.remove(utteranceId);
                    abandonNavAudioFocus();
                    JSObject ret = new JSObject();
                    ret.put("ok", false);
                    ret.put("error", "Android Text-to-Speech failed to queue speech.");
                    call.resolve(ret);
                }
            } catch (Exception ex) {
                abandonNavAudioFocus();
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", "Android Text-to-Speech exception: " + ex.getMessage());
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (tts != null) {
            try {
                tts.stop();
            } catch (Exception ignored) {
                // ignore
            }
        }
        abandonNavAudioFocus();
        for (String key : new ArrayList<>(activeCalls.keySet())) {
            PluginCall prev = activeCalls.remove(key);
            if (prev != null) {
                JSObject okPrev = new JSObject();
                okPrev.put("ok", true);
                prev.resolve(okPrev);
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void getVoices(PluginCall call) {
        String filterLang = call.getString("lang", null);
        String filterPrefix = null;
        if (filterLang != null && !filterLang.trim().isEmpty()) {
            filterPrefix = parseLocale(filterLang).getLanguage().toLowerCase(Locale.ROOT);
        }
        final String prefix = filterPrefix;

        runWhenReady(() -> {
            JSArray out = new JSArray();
            if (ready && tts != null) {
                try {
                    Set<Voice> voices = tts.getVoices();
                    if (voices != null) {
                        for (Voice v : voices) {
                            Locale vLocale = v.getLocale();
                            if (vLocale == null) continue;
                            String vLang = vLocale.toLanguageTag();
                            if (prefix != null && !vLocale.getLanguage().toLowerCase(Locale.ROOT).equals(prefix)) {
                                continue;
                            }
                            boolean offline = isOfflineVoice(v);
                            JSObject item = new JSObject();
                            item.put("name", v.getName());
                            item.put("lang", vLang);
                            item.put("localService", offline);
                            item.put("requiresNetwork", !offline);
                            item.put("gender", inferVoiceGender(v));
                            out.put(item);
                        }
                    }
                } catch (Exception ignored) {
                    // Return whatever could be collected
                }
            }
            JSObject ret = new JSObject();
            ret.put("voices", out);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void isLanguageAvailable(PluginCall call) {
        String langTag = call.getString("lang", "en-US");
        Locale locale = parseLocale(langTag);

        runWhenReady(() -> {
            JSObject ret = new JSObject();
            if (!ready || tts == null) {
                ret.put("available", false);
                ret.put("localService", false);
                ret.put("status", initError != null ? initError : "Android TTS not initialized");
                call.resolve(ret);
                return;
            }

            try {
                int avail = tts.isLanguageAvailable(locale);
                boolean available = avail == TextToSpeech.LANG_AVAILABLE
                        || avail == TextToSpeech.LANG_COUNTRY_AVAILABLE
                        || avail == TextToSpeech.LANG_COUNTRY_VAR_AVAILABLE;
                boolean hasOfflineVoice = false;

                Set<Voice> voices = tts.getVoices();
                if (voices != null) {
                    String prefix = locale.getLanguage().toLowerCase(Locale.ROOT);
                    for (Voice v : voices) {
                        if (v.getLocale() != null
                                && v.getLocale().getLanguage().toLowerCase(Locale.ROOT).equals(prefix)
                                && isOfflineVoice(v)) {
                            hasOfflineVoice = true;
                            available = true;
                            break;
                        }
                    }
                }

                String statusText;
                switch (avail) {
                    case TextToSpeech.LANG_COUNTRY_VAR_AVAILABLE:
                    case TextToSpeech.LANG_COUNTRY_AVAILABLE:
                    case TextToSpeech.LANG_AVAILABLE:
                        statusText = "available";
                        break;
                    case TextToSpeech.LANG_MISSING_DATA:
                        statusText = "Language voice data is not installed on device.";
                        break;
                    case TextToSpeech.LANG_NOT_SUPPORTED:
                        statusText = "Language is not supported by the installed TTS engine.";
                        break;
                    default:
                        statusText = "unknown";
                }

                ret.put("available", available);
                ret.put("localService", hasOfflineVoice);
                ret.put("status", statusText);
                call.resolve(ret);
            } catch (Exception ex) {
                ret.put("available", false);
                ret.put("localService", false);
                ret.put("status", "TTS check error: " + ex.getMessage());
                call.resolve(ret);
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        abandonNavAudioFocus();
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Exception ignored) {
                // ignore
            }
            tts = null;
        }
        activeCalls.clear();
        super.handleOnDestroy();
    }
}
