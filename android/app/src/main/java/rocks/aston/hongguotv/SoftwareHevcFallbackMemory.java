package rocks.aston.hongguotv;

import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.Locale;

/** Process-local memory of HEVC profiles that successfully needed software decode. */
final class SoftwareHevcFallbackMemory {
    private static final int MAX_ENTRIES = 16;
    private final LinkedHashSet<String> profiles = new LinkedHashSet<>();

    synchronized boolean shouldUseSoftware(String codec) {
        String key = profileKey(codec);
        return !key.isEmpty() && profiles.contains(key);
    }

    /**
     * Remembers the upstream codec label only after Media3 has confirmed that
     * the stream is actually HEVC.  Some play/info responses call an HEVC
     * stream "bytevc1", while the parsed Media3 format exposes hvc1/hev1.
     */
    synchronized boolean rememberSuccessfulFallback(String upstreamCodec, String actualCodec) {
        String sourceKey = profileKey(upstreamCodec);
        String actualKey = profileKey(actualCodec);
        if (!isHevcProfile(actualKey) ||
                !(isHevcProfile(sourceKey) || "bytevc1".equals(sourceKey))) return false;
        remember(sourceKey);
        remember(actualKey);
        return true;
    }

    private void remember(String key) {
        profiles.remove(key);
        profiles.add(key);
        while (profiles.size() > MAX_ENTRIES) {
            Iterator<String> iterator = profiles.iterator();
            if (iterator.hasNext()) {
                iterator.next();
                iterator.remove();
            }
        }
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
