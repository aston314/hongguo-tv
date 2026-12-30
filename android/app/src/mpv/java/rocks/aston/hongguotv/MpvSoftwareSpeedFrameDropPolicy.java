package rocks.aston.hongguotv;

/** Preserve the requested speed and decoder; only accelerate dropping in confirmed software decoding. */
final class MpvSoftwareSpeedFrameDropPolicy {
    private MpvSoftwareSpeedFrameDropPolicy() {}

    static boolean enabled(boolean outputReady, String actualDecoder, Double actualSpeed) {
        return outputReady && "no".equals(actualDecoder) && actualSpeed != null
            && !Double.isNaN(actualSpeed) && !Double.isInfinite(actualSpeed) && actualSpeed > 1.0;
    }

    static String option(boolean enabled) { return enabled ? "decoder+vo" : "vo"; }
}
