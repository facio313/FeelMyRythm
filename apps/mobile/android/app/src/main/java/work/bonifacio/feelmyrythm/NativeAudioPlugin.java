package work.bonifacio.feelmyrythm;

import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.lang.ref.WeakReference;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONException;

@CapacitorPlugin(name = "NativeAudio")
public class NativeAudioPlugin extends Plugin {
    private static final Map<String, Integer> CLICK_KINDS = new HashMap<>();
    private static WeakReference<NativeAudioPlugin> activePlugin = new WeakReference<>(null);
    private static long nextSession;
    private final Handler main = new Handler(Looper.getMainLooper());
    private NativePlayback playback;
    private PluginCall starting;
    private double latencySec;
    private Runnable startupTimeout;

    static {
        CLICK_KINDS.put("downbeat", 0);
        CLICK_KINDS.put("beat", 1);
        CLICK_KINDS.put("sub", 2);
        CLICK_KINDS.put("countIn", 3);
        System.loadLibrary("native-audio");
    }

    @Override
    public void load() {
        synchronized (NativeAudioPlugin.class) {
            NativeAudioPlugin previous = activePlugin.get();
            if (previous != null) previous.release(null, true);
            activePlugin = new WeakReference<>(this);
        }
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (NativeAudioPlugin.class) {
            if (activePlugin.get() != this) return;
            release(null, true);
            activePlugin.clear();
        }
    }

    // A top-level navigation replaces the JS owner but can retain the same plugin.
    // Removing listeners or backgrounding the activity does not replace the document.
    static synchronized void stopForDocumentChange(WebView source) {
        NativeAudioPlugin plugin = activePlugin.get();
        if (plugin == null || plugin.getBridge().getWebView() != source) return;
        // Capacitor already reset the pending JS callbacks on navigation.
        plugin.starting = null;
        plugin.release(null, true);
    }

    @PluginMethod
    public void start(PluginCall call) {
        double startedAt = nativeTime();
        Double volume = boundedVolume(call);
        if (volume == null) return;
        Integer playbackId = call.getInt("playbackId");
        if (playbackId == null || playbackId < 1) {
            call.reject("playbackId is required");
            return;
        }
        synchronized (NativeAudioPlugin.class) {
            if (activePlugin.get() != this) {
                call.reject("Native audio bridge was replaced");
                return;
            }
            release(null, true);
            long session = ++nextSession;
            playback = new NativePlayback(session, playbackId, volume.floatValue(), startedAt);
            starting = call;
            try {
                latencySec = nativeStart(playback.outputVolume())[1];
                startupTimeout = () -> {
                    synchronized (NativeAudioPlugin.class) {
                        // A cancelled timeout can already be waiting for this lock.
                        if (owner(session) == this && starting != null) release("focusTimeout", true);
                    }
                };
                main.postDelayed(startupTimeout, 10_000);
                NativeAudioPlaybackService.start(getContext(), session);
            } catch (Exception error) {
                starting = null;
                release(null, true);
                call.reject("Native audio could not start", error);
            }
        }
    }

    @PluginMethod
    public void scheduleClicks(PluginCall call) {
        JSArray rawClicks = call.getArray("clicks");
        Double end = call.getDouble("endTimeSec");
        Double replaceFrom = call.getDouble("replaceFromSec");
        if (rawClicks == null || (end != null && !Double.isFinite(end)) ||
                (replaceFrom != null && !Double.isFinite(replaceFrom))) {
            call.reject("Clicks and finite schedule boundaries are required");
            return;
        }
        double[] times = new double[rawClicks.length()];
        int[] kinds = new int[rawClicks.length()];
        try {
            for (int index = 0; index < rawClicks.length(); index += 1) {
                JSObject raw = JSObject.fromJSONObject(rawClicks.getJSONObject(index));
                double atTimeSec = raw.getDouble("atTimeSec");
                Integer encodedKind = CLICK_KINDS.get(raw.getString("kind"));
                if (!Double.isFinite(atTimeSec) || encodedKind == null) {
                    call.reject("Every click requires a finite atTimeSec and valid kind");
                    return;
                }
                times[index] = atTimeSec;
                kinds[index] = encodedKind;
            }
            synchronized (NativeAudioPlugin.class) {
                if (playback == null || starting != null) {
                    call.reject("Native audio stopped before scheduling");
                    return;
                }
                double last = nativeSchedule(times, kinds, replaceFrom == null ? Double.NaN : replaceFrom);
                playback.schedule(end, last);
            }
            call.resolve();
        } catch (JSONException | IllegalStateException error) {
            call.reject("Clicks could not be scheduled", error);
        }
    }

    @PluginMethod
    public void cancelScheduledFrom(PluginCall call) {
        Double atTimeSec = call.getDouble("atTimeSec");
        if (atTimeSec == null || !Double.isFinite(atTimeSec)) {
            call.reject("atTimeSec must be finite");
            return;
        }
        synchronized (NativeAudioPlugin.class) {
            if (playback != null) {
                nativeCancelFrom(atTimeSec);
                playback.cancel();
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void setVolume(PluginCall call) {
        Double volume = boundedVolume(call);
        if (volume == null) return;
        synchronized (NativeAudioPlugin.class) {
            if (playback != null) {
                playback.setVolume(volume.floatValue());
                nativeSetVolume(playback.outputVolume());
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        synchronized (NativeAudioPlugin.class) { release(null, true); }
        call.resolve();
    }

    private static NativeAudioPlugin owner(long session) {
        NativeAudioPlugin plugin = activePlugin.get();
        return plugin != null && plugin.playback != null && plugin.playback.session == session ? plugin : null;
    }

    static synchronized boolean isStarting(long session) {
        NativeAudioPlugin plugin = owner(session);
        return plugin != null && plugin.starting != null;
    }

    static synchronized boolean grantFocus(long session) {
        NativeAudioPlugin plugin = owner(session);
        if (plugin == null || plugin.starting == null) return false;
        if (nativeStreamFailed()) {
            plugin.release("streamError", false);
            return false;
        }
        plugin.clearStartupTimeout();
        plugin.playback.grantFocus();
        nativeSetVolume(plugin.playback.outputVolume());
        JSObject result = new JSObject();
        result.put("startTimeSec", plugin.playback.startedAt);
        result.put("nativeTimeSec", nativeTime());
        result.put("outputLatencySec", plugin.latencySec);
        PluginCall pending = plugin.starting;
        plugin.starting = null;
        pending.resolve(result);
        return true;
    }

    static synchronized void setFocusMuted(long session, boolean muted) {
        NativeAudioPlugin plugin = owner(session);
        if (plugin == null) return;
        plugin.playback.setMuted(muted);
        nativeSetVolume(plugin.playback.outputVolume());
    }

    static synchronized long checkPlayback(long session) {
        NativeAudioPlugin plugin = owner(session);
        if (plugin == null) return -1;
        double time = nativeTime();
        String reason = plugin.playback.stopReason(time, nativeStreamFailed());
        if (reason == null) return plugin.playback.nextCheckMs(time);
        plugin.release(reason, false);
        return -1;
    }

    static synchronized void stopFromService(long session, String reason) {
        NativeAudioPlugin plugin = owner(session);
        if (plugin != null) plugin.release(reason, false);
    }

    private void clearStartupTimeout() {
        if (startupTimeout == null) return;
        main.removeCallbacks(startupTimeout);
        startupTimeout = null;
    }

    private void release(String reason, boolean stopService) {
        if (playback == null) return;
        int id = playback.playbackId;
        playback = null;
        clearStartupTimeout();
        nativeStop();
        if (stopService) NativeAudioPlaybackService.stop(getContext());
        if (starting != null) {
            PluginCall pending = starting;
            starting = null;
            pending.reject("Native audio could not acquire playback", reason == null ? "cancelled" : reason);
        } else if (reason != null) {
            JSObject event = new JSObject();
            event.put("reason", reason);
            event.put("playbackId", id);
            notifyListeners("stopped", event, false);
        }
    }

    private Double boundedVolume(PluginCall call) {
        Double volume = call.getDouble("volume");
        if (volume == null || !Double.isFinite(volume) || volume < 0 || volume > 1) {
            call.reject("volume must be between 0 and 1");
            return null;
        }
        return volume;
    }

    private static native double nativeTime();
    private static native double[] nativeStart(float volume);
    private static native double nativeSchedule(double[] times, int[] kinds, double replaceFrom);
    private static native boolean nativeStreamFailed();
    private static native double nativeCancelFrom(double cutoff);
    private static native void nativeSetVolume(float volume);
    private static native void nativeStop();
}
