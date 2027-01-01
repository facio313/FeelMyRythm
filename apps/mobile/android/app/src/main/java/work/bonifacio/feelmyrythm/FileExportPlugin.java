package work.bonifacio.feelmyrythm;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.util.Log;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.UUID;

/** Stage a private, bounded-chunk copy before asking the user for a destination. */
@CapacitorPlugin(name = "FileExport")
public final class FileExportPlugin extends Plugin {
    private File folder;
    private File staged;
    private String id;
    private String filename;
    private long size;
    private boolean choosing;

    @Override
    public void load() {
        folder = new File(getContext().getCacheDir(), "fmr-exports");
        File[] abandoned = folder.listFiles();
        if (abandoned != null) {
            for (File file : abandoned) {
                if (file.getName().startsWith("draft-") && file.isFile()) deleteCopy(file);
            }
        }
    }

    private static String contentType(String name) {
        if (name == null || name.isEmpty() || name.startsWith(".") || name.contains("/") ||
                name.contains("\\") || name.indexOf(0) != -1) return null;
        if (name.endsWith(".pdf")) return "application/pdf";
        if (name.endsWith(".musicxml")) return "application/vnd.recordare.musicxml+xml";
        if (name.endsWith(".zip")) return "application/zip";
        if (name.endsWith(".json")) return "application/json";
        return null;
    }

    @PluginMethod
    public synchronized void begin(PluginCall call) {
        String name = call.getString("name");
        Integer bytes = call.getInt("size");
        if (staged != null || contentType(name) == null || bytes == null || bytes < 1) {
            call.reject("Cannot start file export");
            return;
        }
        try {
            if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("No cache directory");
            staged = File.createTempFile("draft-", ".tmp", folder);
            id = UUID.randomUUID().toString();
            filename = name;
            size = bytes;
            JSObject result = new JSObject();
            result.put("id", id);
            call.resolve(result);
        } catch (IOException error) {
            clear();
            call.reject("Cannot prepare a temporary file");
        }
    }

    private boolean owns(PluginCall call) {
        return call != null && id != null && id.equals(call.getString("id"));
    }

    @PluginMethod
    public synchronized void append(PluginCall call) {
        String data = call.getString("data");
        if (!owns(call) || choosing || data == null || data.length() > 256 * 1024) {
            call.reject("Invalid file chunk");
            return;
        }
        try {
            byte[] bytes = Base64.decode(data, Base64.NO_WRAP);
            if (bytes.length == 0 || staged.length() + bytes.length > size) throw new IOException("Invalid length");
            try (FileOutputStream stream = new FileOutputStream(staged, true)) {
                stream.write(bytes);
            }
            call.resolve();
        } catch (IOException | IllegalArgumentException error) {
            clear();
            call.reject("Cannot write file chunk");
        }
    }

    @PluginMethod
    public synchronized void save(PluginCall call) {
        if (!owns(call) || choosing || staged.length() != size) {
            call.reject("File export is incomplete");
            return;
        }
        choosing = true;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(contentType(filename))
            .putExtra(Intent.EXTRA_TITLE, filename);
        getActivity().runOnUiThread(() -> {
            try {
                startActivityForResult(call, intent, "destination");
            } catch (RuntimeException error) {
                synchronized (this) { clear(); }
                call.reject("Cannot open system file picker");
            }
        });
    }

    @ActivityCallback
    private void destination(PluginCall call, ActivityResult result) {
        getBridge().execute(() -> writeDestination(call, result));
    }

    private synchronized void writeDestination(PluginCall call, ActivityResult result) {
        if (call == null) {
            clear();
            return;
        }
        if (!owns(call) || !choosing) {
            call.reject("File export is no longer active");
            return;
        }
        try {
            JSObject response = new JSObject();
            if (result.getResultCode() == Activity.RESULT_CANCELED) {
                response.put("saved", false);
            } else {
                Uri uri = result.getData() == null ? null : result.getData().getData();
                if (result.getResultCode() != Activity.RESULT_OK || uri == null || !"content".equals(uri.getScheme())) {
                    throw new IOException("No user-selected file");
                }
                try (FileInputStream input = new FileInputStream(staged);
                     OutputStream output = getContext().getContentResolver().openOutputStream(uri, "w")) {
                    if (output == null) throw new IOException("No output stream");
                    byte[] bytes = new byte[64 * 1024];
                    int count;
                    long written = 0;
                    while ((count = input.read(bytes)) != -1) {
                        output.write(bytes, 0, count);
                        written += count;
                    }
                    if (written != size) throw new IOException("Incomplete file");
                }
                response.put("saved", true);
            }
            call.resolve(response);
        } catch (IOException | RuntimeException error) {
            call.reject("Cannot save file");
        } finally {
            clear();
        }
    }

    @PluginMethod
    public synchronized void discard(PluginCall call) {
        if (owns(call) && !choosing) clear();
        call.resolve();
    }

    @Override
    protected synchronized void handleOnDestroy() { clear(); }

    private static void deleteCopy(File file) {
        if (file.exists() && !file.delete()) Log.w("FileExport", "Temporary copy cleanup failed");
    }

    private void clear() {
        if (staged != null) deleteCopy(staged);
        staged = null;
        id = null;
        filename = null;
        choosing = false;
    }
}
