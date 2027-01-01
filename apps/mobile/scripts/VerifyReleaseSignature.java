import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.CodeSigner;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.util.HexFormat;
import java.util.Locale;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Used by the package script and direct Gradle builds, including their final release files. */
public final class VerifyReleaseSignature {
    private static String required(String name) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) throw new IllegalArgumentException(name + " is required");
        return value;
    }

    private static String expected() {
        String value = required("FMR_ANDROID_CERT_SHA256").replaceAll("[: ]", "").toLowerCase(Locale.ROOT);
        if (!value.matches("[0-9a-f]{64}")) throw new IllegalArgumentException("Invalid FMR_ANDROID_CERT_SHA256");
        return value;
    }

    private static void verifyCertificate(Certificate certificate, String expected) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(certificate.getEncoded());
        if (!HexFormat.of().formatHex(digest).equals(expected))
            throw new SecurityException("Android certificate does not match FMR_ANDROID_CERT_SHA256");
    }

    private static void verifyStore(String expected) throws Exception {
        File storeFile = new File(required("FMR_ANDROID_KEYSTORE_PATH"));
        if (!storeFile.isAbsolute() || !storeFile.isFile())
            throw new IllegalArgumentException("Expected an absolute keystore file");
        KeyStore store = KeyStore.getInstance(storeFile, required("FMR_ANDROID_KEYSTORE_PASSWORD").toCharArray());
        var password = new KeyStore.PasswordProtection(required("FMR_ANDROID_KEY_PASSWORD").toCharArray());
        try {
            var entry = store.getEntry(required("FMR_ANDROID_KEY_ALIAS"), password);
            if (!(entry instanceof KeyStore.PrivateKeyEntry signing))
                throw new SecurityException("Expected a signing key at the configured alias");
            verifyCertificate(signing.getCertificate(), expected);
        } finally {
            password.destroy();
        }
    }

    private static void verifyBundle(File bundle, String expected) throws Exception {
        boolean hasConfig = false;
        boolean hasManifest = false;
        try (JarFile jar = new JarFile(bundle, true)) {
            var entries = jar.entries();
            while (entries.hasMoreElements()) {
                JarEntry entry = entries.nextElement();
                String name = entry.getName();
                if (entry.isDirectory() ||
                    name.matches("(?i)META-INF/(MANIFEST\\.MF|[^/]+\\.(SF|RSA|DSA|EC)|SIG-[^/]+)")) continue;
                // JarFile verifies content and populates signers only when the stream is fully consumed.
                try (InputStream input = jar.getInputStream(entry)) {
                    input.transferTo(OutputStream.nullOutputStream());
                }
                CodeSigner[] signers = entry.getCodeSigners();
                if (signers == null || signers.length != 1)
                    throw new SecurityException("Expected one signer for each Android bundle entry");
                verifyCertificate(signers[0].getSignerCertPath().getCertificates().get(0), expected);
                if (name.equals("BundleConfig.pb")) hasConfig = true;
                if (name.equals("base/manifest/AndroidManifest.xml")) hasManifest = true;
            }
        }
        if (!hasConfig || !hasManifest) throw new SecurityException("Incomplete signed Android bundle");
    }

    private static void verifyApk(File apk, File tool, String expected) throws Exception {
        String java = new File(System.getProperty("java.home"), "bin/java").getAbsolutePath();
        Process process = new ProcessBuilder(java, "-jar", tool.getAbsolutePath(), "verify",
            "--print-certs", apk.getAbsolutePath()).redirectErrorStream(true).start();
        String output;
        try (InputStream input = process.getInputStream()) {
            output = new String(input.readAllBytes(), StandardCharsets.UTF_8);
        }
        if (process.waitFor() != 0) throw new SecurityException("apksigner verification failed");
        Matcher digests = Pattern.compile(
            "(?im)^Signer #\\d+ certificate SHA-256 digest:\\h*([a-f0-9]{64})\\h*$"
        ).matcher(output);
        if (!digests.find() || !expected.equalsIgnoreCase(digests.group(1)) || digests.find())
            throw new SecurityException("Expected one APK signer matching FMR_ANDROID_CERT_SHA256");
    }

    public static void main(String[] args) throws Exception {
        String expected = expected();
        switch (args[0]) {
            case "store" -> verifyStore(expected);
            case "bundle" -> verifyBundle(new File(args[1]), expected);
            case "apk" -> verifyApk(new File(args[1]), new File(args[2]), expected);
            default -> throw new IllegalArgumentException("Expected store, bundle, or apk");
        }
        System.out.println("Verified Android release signing identity for " + args[0] + ".");
    }
}
