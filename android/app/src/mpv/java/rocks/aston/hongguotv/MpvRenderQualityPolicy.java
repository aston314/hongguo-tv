package rocks.aston.hongguotv;

/** Balanced GPU scaling on modern, non-low-RAM devices; legacy TV path stays cheap. */
final class MpvRenderQualityPolicy {
    private MpvRenderQualityPolicy() {}
    static boolean enhanced(int sdk, boolean lowRam) { return sdk >= 29 && !lowRam; }
    static String upscale(boolean enhanced) { return enhanced ? "lanczos" : "bilinear"; }
    static String downscale(boolean enhanced) { return enhanced ? "hermite" : "bilinear"; }
    static String correctDownscaling(boolean enhanced) { return enhanced ? "yes" : "no"; }
}
