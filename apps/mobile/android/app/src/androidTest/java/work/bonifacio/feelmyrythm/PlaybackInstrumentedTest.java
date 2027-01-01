package work.bonifacio.feelmyrythm;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.SystemClock;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class PlaybackInstrumentedTest {
    private String readAsset(Context context, String path) throws IOException {
        try (BufferedReader input = new BufferedReader(new InputStreamReader(
                context.getAssets().open(path), StandardCharsets.UTF_8))) {
            StringBuilder result = new StringBuilder();
            String line;
            while ((line = input.readLine()) != null) result.append(line).append('\n');
            return result.toString();
        }
    }

    @Test
    public void installsTheSelectedAppAndPlaysThroughTheRealWebViewBridge() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        JSONObject target = new JSONObject(readAsset(context, "public/fmr-mobile.json"));
        assertEquals(target.getString("id"), context.getPackageName());
        String link = target.getString("scheme") + "://session/example-room";
        Intent invite = new Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(context.getPackageName());
        assertNotNull(invite.resolveActivity(context.getPackageManager()));
        assertEquals(MainActivity.class.getName(), invite.resolveActivity(context.getPackageManager()).getClassName());

        String script = readAsset(InstrumentationRegistry.getInstrumentation().getContext(), "playback.mjs");
        try (ActivityScenario<MainActivity> activity = ActivityScenario.launch(MainActivity.class)) {
            activity.onActivity(app -> {
                assertNotNull(app.getBridge().getPlugin("NativeAudio"));
                assertNotNull(app.getBridge().getPlugin("SecureStorage"));
                assertNotNull(app.getBridge().getPlugin("FileExport"));
            });
            long deadline = SystemClock.elapsedRealtime() + 45_000;
            AtomicReference<String> result = new AtomicReference<>();
            while (SystemClock.elapsedRealtime() < deadline) {
                CountDownLatch response = new CountDownLatch(1);
                activity.onActivity(app ->
                    app.getBridge().getWebView().evaluateJavascript(script, value -> {
                        result.set(value);
                        response.countDown();
                    }));
                assertTrue("No WebView response", response.await(5, TimeUnit.SECONDS));
                if ("\"passed\"".equals(result.get())) {
                    PlaybackDocumentCheck.verify(activity);
                    return;
                }
                if (result.get() != null && result.get().startsWith("\"failed:")) {
                    fail("Native playback failed at " + result.get());
                }
                SystemClock.sleep(200);
            }
            fail("The installed app did not complete the playback check");
        }
    }
}
