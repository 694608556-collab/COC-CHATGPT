package coc.logbook;

import java.net.URI;
import java.net.URLDecoder;
import java.util.Locale;

/** Same rule as shared/sea-source.ts: bind to the provider and the first
 * decoded key, never to a display spelling or the credential fragment. */
final class SeaSource {
    private SeaSource() {}

    static String identity(String link) {
        if (link == null) return null;
        try {
            URI url = new URI(link.trim());
            String scheme = url.getScheme(), host = url.getHost(), query = url.getRawQuery();
            int port = url.getPort();
            if (!("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme))
                    || !("log.weizaima.com".equalsIgnoreCase(host) || "log.dice.zone".equalsIgnoreCase(host))
                    || url.getRawUserInfo() != null || query == null
                    || (port != -1 && port != ("https".equalsIgnoreCase(scheme) ? 443 : 80))) return null;
            for (String part : query.split("&")) {
                String[] pair = part.split("=", 2);
                if (!"key".equals(URLDecoder.decode(pair[0], "UTF-8"))) continue;
                String key = pair.length == 2 ? URLDecoder.decode(pair[1], "UTF-8").trim() : "";
                return key.isEmpty() ? null : host.toLowerCase(Locale.ROOT) + "/" + key;
            }
        } catch (Exception invalid) {
            // Do not include the URL or fragment in diagnostics.
        }
        return null;
    }

    static boolean same(String left, String right) {
        if (left == null || right == null) return false;
        if (left.equals(right)) return true;
        String id = identity(left);
        return id != null && id.equals(identity(right));
    }
}
