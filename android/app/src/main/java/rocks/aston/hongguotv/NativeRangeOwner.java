package rocks.aston.hongguotv;

import java.util.Collections;
import java.util.Map;
import java.util.UUID;

/** An opaque MediaItem key and distinct one-load proof. Not supplied by JS. */
final class NativeRangeOwner {
    static final String HEADER = "X-Hongguo-Native-Range-Owner";
    final CoreEndpoint endpoint;
    final String url, token, key, proof;

    private NativeRangeOwner(CoreEndpoint endpoint, String url, String token) {
        this.endpoint = endpoint;
        this.url = url;
        this.token = token;
        this.key = "hongguo-range-" + random();
        this.proof = random();
    }

    private static String random() { return UUID.randomUUID().toString().replace("-", ""); }

    static NativeRangeOwner create(CoreEndpoint endpoint, String uri) {
        // Not just any loopback server: this must be the exact child endpoint
        // that CoreService owns. Existing MediaUrlPolicy remains unchanged.
        if (endpoint == null || !MediaUrlPolicy.valid(uri)) return null;
        String prefix = endpoint.url + "minireel-proxy/media/";
        if (!uri.startsWith(prefix)) return null;
        String name = uri.substring(prefix.length());
        if (!name.matches("[a-f0-9]{24}\\.mp4")) return null;
        return new NativeRangeOwner(endpoint, uri, name.substring(0, 24));
    }

    Map<String,String> headers(CoreEndpoint current, String dataSpecKey, String uri, boolean get) {
        if (!get || endpoint != current || !key.equals(dataSpecKey) || !url.equals(uri)) return Collections.emptyMap();
        return Collections.singletonMap(HEADER, proof);
    }
}
