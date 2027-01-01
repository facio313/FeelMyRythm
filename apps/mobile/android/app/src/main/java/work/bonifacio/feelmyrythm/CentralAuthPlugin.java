package work.bonifacio.feelmyrythm;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.security.NoSuchAlgorithmException;

@CapacitorPlugin(name = "CentralAuth")
public final class CentralAuthPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable timeout = () -> rejectPending("중앙 로그인 시간이 만료됐습니다.", "EXPIRED");
    private CentralLoginRequest request;
    private PluginCall pending;
    private boolean leftApp;

    @PluginMethod
    public void start(PluginCall call) {
        main.post(() -> {
            if (pending != null) {
                call.reject("진행 중인 중앙 로그인을 먼저 마치거나 취소해 주세요.", "BUSY");
                return;
            }
            try {
                request = new CentralLoginRequest(SystemClock.elapsedRealtime(),
                    bytes -> Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP));
                pending = call;
                leftApp = false;
                main.postDelayed(timeout, CentralLoginRequest.TTL_MS);
                launch(request.authorizeUrl());
            } catch (NoSuchAlgorithmException e) {
                call.reject("중앙 로그인을 준비할 수 없습니다.", "UNAVAILABLE");
            } catch (ActivityNotFoundException | SecurityException e) {
                rejectPending("시스템 브라우저를 열 수 없습니다.", "UNAVAILABLE");
            }
        });
    }

    // MainActivity consumes the private return scheme before Capacitor's App URL handlers.
    void receive(String url) {
        if (request == null || pending == null) return;
        long now = SystemClock.elapsedRealtime();
        if (request.hasExpired(now)) {
            timeout.run();
            return;
        }
        String code = request.consume(url, now);
        if (code == null) return;
        JSObject result = new JSObject();
        result.put("code", code);
        result.put("codeVerifier", request.codeVerifier());
        takePending().resolve(result);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        main.post(() -> {
            cancelPending();
            call.resolve();
        });
    }

    @PluginMethod
    public void logout(PluginCall call) {
        main.post(() -> {
            cancelPending();
            try {
                launch(CentralLoginRequest.LOGOUT);
                call.resolve();
            } catch (ActivityNotFoundException | SecurityException e) {
                call.reject("중앙 로그아웃 창을 열 수 없습니다.", "UNAVAILABLE");
            }
        });
    }

    private void launch(String url) {
        Intent browser = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        browser.addCategory(Intent.CATEGORY_BROWSABLE);
        getActivity().startActivity(browser);
    }

    private PluginCall takePending() {
        main.removeCallbacks(timeout);
        PluginCall current = pending;
        pending = null;
        request = null;
        leftApp = false;
        return current;
    }

    private void rejectPending(String message, String code) {
        if (pending != null) takePending().reject(message, code);
    }

    private void cancelPending() {
        rejectPending("중앙 로그인을 취소했습니다.", "CANCELED");
    }

    @Override
    protected void handleOnPause() {
        if (pending != null) leftApp = true;
    }

    @Override
    protected void handleOnResume() {
        // A valid redirect is dispatched synchronously in onNewIntent before onResume.
        if (leftApp && request != null) {
            // The Handler's uptime clock stops during deep sleep. Elapsed
            // realtime still enforces the deadline when the device wakes.
            if (request.hasExpired(SystemClock.elapsedRealtime())) timeout.run();
            else cancelPending();
        }
    }

    @Override
    protected void handleOnDestroy() {
        cancelPending();
    }
}
