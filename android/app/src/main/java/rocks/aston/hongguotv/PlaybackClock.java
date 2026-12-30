package rocks.aston.hongguotv;

/** Check a VOD clock at the actual playback speed only across uninterrupted playback windows. */
final class PlaybackClock {
    private long mediaStart = -1, wallStart = -1;
    private double ratio;
    private double windowSpeed;
    void reset() { mediaStart = wallStart = -1; windowSpeed = 0; }
    double ratio() { return ratio; }
    boolean observe(long mediaMs, long wallMs, boolean running, double actualSpeed) {
        if (!running || mediaMs < 0 || wallMs < 0 || Double.isNaN(actualSpeed) || Double.isInfinite(actualSpeed) || actualSpeed <= 0) { reset(); return false; }
        if (wallStart < 0 || mediaMs < mediaStart || wallMs < wallStart || actualSpeed != windowSpeed) {
            mediaStart = mediaMs; wallStart = wallMs; windowSpeed = actualSpeed; return false;
        }
        long elapsed = wallMs - wallStart;
        if (elapsed < 3000) return false;
        ratio = (double)(mediaMs - mediaStart) / elapsed;
        mediaStart = mediaMs; wallStart = wallMs;
        return ratio / actualSpeed > 1.65;
    }
}
