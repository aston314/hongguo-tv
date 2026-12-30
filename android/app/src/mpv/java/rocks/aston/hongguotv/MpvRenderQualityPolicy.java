package rocks.aston.hongguotv;

/** Balanced GPU scaling on modern, non-low-RAM devices; legacy TV path stays cheap. */
final class MpvRenderQualityPolicy {
    private MpvRenderQualityPolicy() {}
    // Some TV vendors never set isLowRamDevice even with 1–2 GiB of RAM.
    // A cheap scaler is the conservative default for that entire class.
    private static final long LOW_MEMORY_CEILING = 2L * 1024 * 1024 * 1024;
    static boolean enhanced(int sdk, boolean lowRam, long totalMemBytes) {
        return sdk >= 29 && !lowRam && totalMemBytes > LOW_MEMORY_CEILING;
    }
    static String upscale(boolean enhanced) { return enhanced ? "lanczos" : "bilinear"; }
    static String downscale(boolean enhanced) { return enhanced ? "hermite" : "bilinear"; }
    static String correctDownscaling(boolean enhanced) { return enhanced ? "yes" : "no"; }
}
