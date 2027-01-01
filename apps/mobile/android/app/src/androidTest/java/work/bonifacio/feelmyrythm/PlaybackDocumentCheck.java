package work.bonifacio.feelmyrythm;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.WebViewListener;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** Keep one native plugin instance across a real reload of the installed WebView. */
final class PlaybackDocumentCheck {
    private static final class Probe extends PluginCall {
        private final CountDownLatch response = new CountDownLatch(1);
        private String error;

        Probe(String method, JSObject data) {
            super(null, "NativeAudio", CALLBACK_ID_DANGLING, method, data);
        }

        @Override public void resolve() { response.countDown(); }
        @Override public void resolve(JSObject data) { response.countDown(); }

        @Override
        public void reject(String message, String code, Exception cause, JSObject data) {
            error = message;
            response.countDown();
        }

        void expect(String rejectedWith) throws InterruptedException {
            assertTrue("Missing native playback response", response.await(15, TimeUnit.SECONDS));
            assertEquals(rejectedWith, error);
        }
    }

    static void verify(ActivityScenario<MainActivity> activity) throws InterruptedException {
        AtomicReference<NativeAudioPlugin> current = new AtomicReference<>();
        activity.onActivity(app -> current.set(
            (NativeAudioPlugin) app.getBridge().getPlugin("NativeAudio").getInstance()));
        NativeAudioPlugin audio = current.get();
        Bridge bridge = audio.getBridge();
        Probe start = new Probe("start", new JSObject().put("volume", 0.0).put("playbackId", 3003));
        bridge.execute(() -> audio.start(start));
        start.expect(null);

        JSObject silence = new JSObject().put("clicks", new JSArray());
        Probe before = new Probe("scheduleClicks", silence);
        bridge.execute(() -> {
            audio.removeAllListeners();
            audio.scheduleClicks(before);
        });
        before.expect(null);

        CountDownLatch started = new CountDownLatch(1);
        WebViewListener listener = new WebViewListener() {
            @Override public void onPageStarted(WebView view) { started.countDown(); }
        };
        activity.onActivity(app -> {
            bridge.addWebViewListener(listener);
            bridge.getWebView().reload();
        });
        assertTrue("The installed page did not reload", started.await(10, TimeUnit.SECONDS));
        activity.onActivity(app -> bridge.removeWebViewListener(listener));
        Probe after = new Probe("scheduleClicks", silence);
        bridge.execute(() -> audio.scheduleClicks(after));
        after.expect("Native audio stopped before scheduling");
    }
}
