package rocks.aston.hongguotv;

import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Locale;

/** Process-local memory of HEVC profiles that successfully needed software decode. */
final class SoftwareHevcFallbackMemory {
    private static final int MAX_ENTRIES = 16;
    private static final long TTL_MS = 10 * 60 * 1000L;
    private final LinkedHashMap<String, Long> profiles = new LinkedHashMap<>();

    synchronized boolean shouldUseSoftware(String codec, int width, int height, long now) {
        String key = key(codec, width, height);
        Long recorded = profiles.get(key);
        if (recorded == null) return false;
        if (now < recorded || now - recorded >= TTL_MS) {
            profiles.remove(key);
            return false;
        }
        return true;
    }

    /** Only exact parsed profile and coded dimensions after a real failure and a real software frame. */
    synchronized boolean rememberSuccessfulFallback(String upstreamCodec, String actualCodec,
            int width, int height, long now) {
        String sourceKey = key(upstreamCodec, width, height);
        String actualKey = key(actualCodec, width, height);
        if (sourceKey.isEmpty() || !sourceKey.equals(actualKey)) return false;
        profiles.remove(actualKey);
        profiles.put(actualKey, now);
        while (profiles.size() > MAX_ENTRIES) {
            Iterator<String> iterator = profiles.keySet().iterator();
            if (iterator.hasNext()) {
                iterator.next();
                iterator.remove();
            }
        }
        return true;
    }

    private static String key(String codec, int width, int height) {
        String profile = profileKey(codec);
        // Generic hvc1/hev1 and upstream bytevc1 do not encode a profile.
        if (!isHevcProfile(profile) || !profile.contains(".") ||
                width <= 0 || height <= 0 || width > 8192 || height > 8192) return "";
        return profile + ":" + width + "x" + height;
    }

    static String profileKey(String codec) {
        if (codec == null || codec.length() > 256) return "";
        for (String part : codec.split(",")) {
            String value = part.trim().toLowerCase(Locale.US);
            if (value.length() <= 128 && value.matches("^(hvc1|hev1)(?:\\.[a-z0-9]+(?:\\.[a-z0-9]+)*)?$")) {
                return value;
            }
            // play/info may use this upstream alias even though Media3
            // identifies the actual elementary stream as hvc1/hev1.
            if ("bytevc1".equals(value)) return value;
        }
        return "";
    }

    private static boolean isHevcProfile(String key) {
        return key != null && (key.startsWith("hvc1") || key.startsWith("hev1"));
    }
}
