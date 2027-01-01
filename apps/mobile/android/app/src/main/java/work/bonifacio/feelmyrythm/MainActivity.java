package work.bonifacio.feelmyrythm;

import android.content.Intent;
import android.media.AudioManager;
import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    private final CentralAuthPlugin centralAuth = new CentralAuthPlugin();

    private static boolean isLoginReturn(Intent intent) {
        return intent != null && CentralLoginRequest.SCHEME.equals(intent.getScheme());
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // A cold return has no in-memory verifier. Never store it as a launch URL.
        if (isLoginReturn(getIntent())) setIntent(new Intent(this, MainActivity.class));
        if (CentralLoginRequest.SCHEME.equals(getPackageName())) bridgeBuilder.addPluginInstance(centralAuth);
        registerPlugin(SecureStoragePlugin.class);
        registerPlugin(FileExportPlugin.class);
        registerPlugin(NativeAudioPlugin.class);
        bridgeBuilder.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView view) {
                // Run after plugin calls already queued by the previous document.
                getBridge().execute(() -> NativeAudioPlugin.stopForDocumentChange(view));
            }
        });
        super.onCreate(savedInstanceState);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        if (isLoginReturn(intent)) {
            if (Intent.ACTION_VIEW.equals(intent.getAction())) centralAuth.receive(intent.getDataString());
            super.onNewIntent(new Intent(this, MainActivity.class));
            return;
        }
        super.onNewIntent(intent);
    }
}
