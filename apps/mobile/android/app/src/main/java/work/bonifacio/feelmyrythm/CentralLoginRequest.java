package work.bonifacio.feelmyrythm;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** One in-memory authorization. The browser sees only the challenge and state. */
final class CentralLoginRequest {
    static final String SCHEME = "work.bonifacio.feelmyrythm";
    static final String LOGOUT = "https://bonifacio.work/sso/logout";
    static final long TTL_MS = 300_000L;
    private static final String AUTHORIZE =
        "https://bonifacio.work/sso/mobile/authorize?client_id=feelmyrythm";
    private static final Pattern CALLBACK = Pattern.compile(
        Pattern.quote(SCHEME + ":/sso/callback#") +
        "(code|state)=([A-Za-z0-9_-]{43})&(code|state)=([A-Za-z0-9_-]{43})"
    );
    private final String state;
    private final String verifier;
    private final String challenge;
    private final long started;
    private boolean used;
    private boolean expired;

    CentralLoginRequest(long now, Function<byte[], String> base64Url) throws NoSuchAlgorithmException {
        started = now;
        SecureRandom random = new SecureRandom();
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        state = base64Url.apply(bytes);
        random.nextBytes(bytes);
        verifier = base64Url.apply(bytes);
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII));
        challenge = base64Url.apply(digest);
    }

    String authorizeUrl() {
        return AUTHORIZE + "&state=" + state + "&code_challenge=" + challenge + "&code_challenge_method=S256";
    }

    String codeVerifier() {
        return verifier;
    }

    boolean hasExpired(long now) {
        if (now < started || now - started >= TTL_MS) expired = true;
        return expired;
    }

    String consume(String url, long now) {
        if (used || hasExpired(now)) return null;
        Matcher values = CALLBACK.matcher(url);
        if (!values.matches() || values.group(1).equals(values.group(3))) return null;
        boolean codeFirst = "code".equals(values.group(1));
        if (!state.equals(values.group(codeFirst ? 4 : 2))) return null;
        used = true;
        return values.group(codeFirst ? 2 : 4);
    }
}
