package rocks.aston.hongguotv;

/** Bounds retained VOD samples, not process PSS or the active media cache. */
final class PlaybackMemoryPolicy {
    static final int MIN_BUFFER_MS = 30_000, MAX_BUFFER_MS = 300_000;
    static final int START_BUFFER_MS = 1_000, RESUME_BUFFER_MS = 2_000;
    static final long BACKGROUND_GRACE_MS = 15_000;
    static final int RUNNING_LOW = 10, RUNNING_CRITICAL = 15, BACKGROUND = 40;

    private PlaybackMemoryPolicy() {}
    static boolean constrained(boolean lowRam, int heapMiB) {
        return lowRam || heapMiB <= 128;
    }
    // Some 1–2 GiB TV devices omit Android's low-RAM flag. Use the real
    // device class for optional artwork and idle-player retention only.
    static boolean constrainedDevice(boolean lowRam, long totalMemBytes, int heapMiB) {
        return constrained(lowRam, heapMiB) || totalMemBytes <= 0 || totalMemBytes <= 2L * 1024 * 1024 * 1024;
    }
    static int targetBytes(boolean lowRam, int heapMiB) {
        return (constrained(lowRam, heapMiB) ? 12 : 16) * 1024 * 1024;
    }
    static int backBufferMs(boolean lowRam, int heapMiB) {
        return constrained(lowRam, heapMiB) ? 15_000 : 60_000;
    }
    static boolean trimSpeculation(int level) {
        // UI_HIDDEN (20) alone is a normal lifecycle event, not low memory.
        return level == RUNNING_LOW || level == RUNNING_CRITICAL || level >= BACKGROUND;
    }
    static boolean mayReleaseStopped(boolean stopped, boolean destroyed,
                                     boolean sameOwner, boolean transferring) {
        return stopped && !destroyed && sameOwner && !transferring;
    }
}
