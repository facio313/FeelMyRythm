package work.bonifacio.feelmyrythm;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.KeyStoreException;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

@CapacitorPlugin(name = "SecureStorage")
public class SecureStoragePlugin extends Plugin {
    private static final String ANDROID_KEY_STORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "work.bonifacio.feelmyrythm.secure-storage";
    private static final String PREFERENCES = "fmr_secure_storage";

    @PluginMethod
    public void get(PluginCall call) {
        String key = required(call, "key");
        if (key == null) return;

        try {
            String encoded = preferences().getString(key, null);
            JSObject result = new JSObject();
            if (encoded == null) {
                result.put("value", JSONObject.NULL);
                call.resolve(result);
                return;
            }
            String[] parts = encoded.split("\\.", 2);
            byte[] iv;
            byte[] ciphertext;
            try {
                if (parts.length != 2) throw new IllegalArgumentException();
                iv = Base64.decode(parts[0], Base64.NO_WRAP);
                ciphertext = Base64.decode(parts[1], Base64.NO_WRAP);
                if (iv.length == 0 || ciphertext.length < 16) throw new IllegalArgumentException();
            } catch (IllegalArgumentException malformed) {
                call.reject("Secure value has invalid encoding", "FMR_INVALID_SECURE_VALUE");
                return;
            }
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, secretKey(false), new GCMParameterSpec(128, iv));
            cipher.updateAAD(key.getBytes(StandardCharsets.UTF_8));
            String value = new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
            result.put("value", value);
            call.resolve(result);
        } catch (AEADBadTagException error) {
            call.reject("Secure value did not pass verification", "FMR_INVALID_SECURE_VALUE");
        } catch (Exception error) {
            // A locked or temporarily unavailable Keystore must not destroy the session.
            call.reject("Secure value could not be decrypted", error);
        }
    }

    @PluginMethod
    public void set(PluginCall call) {
        String key = required(call, "key");
        String value = required(call, "value");
        if (key == null || value == null) return;

        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, secretKey(true));
            cipher.updateAAD(key.getBytes(StandardCharsets.UTF_8));
            String iv = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP);
            String ciphertext = Base64.encodeToString(
                cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)),
                Base64.NO_WRAP
            );
            if (!preferences().edit().putString(key, iv + "." + ciphertext).commit()) {
                throw new IllegalStateException("secure preferences commit failed");
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("Secure value could not be stored", error);
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String key = required(call, "key");
        if (key == null) return;
        try {
            if (preferences().edit().remove(key).commit()) {
                call.resolve();
                return;
            }
            call.reject("Secure value could not be removed");
        } catch (Exception error) {
            call.reject("Secure value could not be removed", error);
        }
    }

    private String required(PluginCall call, String name) {
        String value = call.getString(name);
        if (value == null || value.isEmpty()) {
            call.reject(name + " is required");
            return null;
        }
        return value;
    }

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    private synchronized SecretKey secretKey(boolean createIfMissing) throws Exception {
        KeyStore keyStore = KeyStore.getInstance(ANDROID_KEY_STORE);
        keyStore.load(null);
        if (!keyStore.containsAlias(KEY_ALIAS)) {
            if (!createIfMissing) throw new KeyStoreException("Secure storage key is unavailable");
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEY_STORE);
            generator.init(
                new KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setRandomizedEncryptionRequired(true)
                    .build()
            );
            generator.generateKey();
        }
        return (SecretKey) keyStore.getKey(KEY_ALIAS, null);
    }
}
