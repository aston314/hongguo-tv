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

    synchronized boolean rememberSuccessfulFallback(String codec) {
        String key = profileKey(codec);
        if (key.isEmpty()) return false;
        profiles.remove(key);
        profiles.add(key);
        while (profiles.size() > MAX_ENTRIES) {
            Iterator<String> iterator = profiles.iterator();
            if (iterator.hasNext()) {
                iterator.next();
                iterator.remove();
            }
        }
        return true;
    }

    static String profileKey(String codec) {
        if (codec == null || codec.length() > 256) return "";
        for (String part : codec.split(",")) {
            String value = part.trim().toLowerCase(Locale.US);
            if (value.length() <= 128 && value.matches("^(hvc1|hev1)\\.[a-z0-9]+(?:\\.[a-z0-9]+)*$")) {
                return value;
            }
        }
        return "";
    }
}
