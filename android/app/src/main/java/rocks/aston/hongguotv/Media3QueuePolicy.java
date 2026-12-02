package rocks.aston.hongguotv;

import java.util.Locale;

/** Conservative eligibility for the first, same-format playlist experiment. */
final class Media3QueuePolicy {
    private Media3QueuePolicy() {}

    static boolean compatible(String currentCodec, String nextCodec, int width, int height,
            int nextWidth, int nextHeight, boolean currentSoftware, boolean nextSoftware) {
        String current = codec(currentCodec), next = codec(nextCodec);
        return !current.isEmpty() && current.equals(next) && width > 0 && height > 0
                && width == nextWidth && height == nextHeight && currentSoftware == nextSoftware;
    }

    private static String codec(String value) {
        if (value == null || value.length() > 128) return "";
        value = value.trim().toLowerCase(Locale.US);
        return value.matches("bytevc1|hevc|h265|h264|avc|(?:hvc1|hev1|avc1)(?:\\.[a-z0-9]+)*") ? value : "";
    }
}
