package work.bonifacio.feelmyrythm;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class CentralLoginRequestTest {
    public static void main(String[] args) throws Exception {
        Function<byte[], String> urlSafe = Base64.getUrlEncoder().withoutPadding()::encodeToString;
        CentralLoginRequest request = new CentralLoginRequest(1000, urlSafe);
        Matcher browser = Pattern.compile(
            "https://bonifacio\\.work/sso/mobile/authorize\\?client_id=feelmyrythm&state=([A-Za-z0-9_-]{43})" +
            "&code_challenge=([A-Za-z0-9_-]{43})&code_challenge_method=S256"
        ).matcher(request.authorizeUrl());
        assert browser.matches();
        assert !request.authorizeUrl().contains(request.codeVerifier());
        assert request.codeVerifier().matches("[A-Za-z0-9_-]{43}");
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(request.codeVerifier().getBytes(StandardCharsets.US_ASCII));
        assert browser.group(2).equals(urlSafe.apply(digest));
        String state = browser.group(1);
        String code = "a".repeat(43);
        String callback = "work.bonifacio.feelmyrythm:/sso/callback#code=" + code + "&state=" + state;
        assert request.consume(callback.replace(state, "b".repeat(43)), 1001) == null;
        assert request.consume(callback.replace(":/sso/", "://sso/"), 1001) == null;
        assert request.consume(callback.replace("#", "?"), 1001) == null;
        assert request.consume(callback.replace("code=", "state="), 1001) == null;
        assert request.consume(callback + "&state=" + state, 1001) == null;
        assert request.consume(callback.replace(code, code.substring(1)), 1001) == null;
        assert request.consume(callback + "&code=" + code, 1001) == null;
        assert request.consume(callback.replace("callback#", "callback/?return=other#"), 1001) == null;
        assert request.consume(callback.replace("work.bonifacio.feelmyrythm:", "feelmyrythm:"), 1001) == null;
        assert new CentralLoginRequest(1000, urlSafe).consume(callback, 1002) == null;
        String reversed = CentralLoginRequest.SCHEME + ":/sso/callback#state=" + state + "&code=" + code;
        assert code.equals(request.consume(reversed, 300999));
        assert request.consume(callback, 300999) == null;
        for (long invalidTime : new long[]{999, 301000}) {
            CentralLoginRequest expired = new CentralLoginRequest(1000, urlSafe);
            assert browser.reset(expired.authorizeUrl()).matches();
            String late = callback.replace(state, browser.group(1));
            assert expired.consume(late, invalidTime) == null;
            assert expired.consume(late, 1002) == null;
        }
        assert CentralLoginRequest.LOGOUT.equals("https://bonifacio.work/sso/logout");
        System.out.println("Android central login request and callback checks passed.");
    }
}
