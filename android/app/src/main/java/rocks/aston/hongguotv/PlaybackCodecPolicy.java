package rocks.aston.hongguotv;

import java.util.ArrayList;
import java.util.List;

/** Keep unsupported codecs out while allowing the fallback to use device HEVC decoders. */
final class PlaybackCodecPolicy {
    private PlaybackCodecPolicy() {}
    static boolean allowsDecoder(String mime) {
        return mime != null && (!mime.startsWith("video/") || "video/avc".equals(mime) || "video/hevc".equals(mime));
    }
    static boolean platformSoftware(String name) {
        if (name == null) return false;
        String value = name.toLowerCase(java.util.Locale.ROOT);
        return value.startsWith("omx.google.") || value.startsWith("c2.android.")
            || value.startsWith("c2.google.");
    }
    static boolean shouldRetryHevcSoftwareFallback(boolean selectedHevcExceedsCapabilities,
            boolean firstFrameRendered, boolean alreadyTried, boolean hardwareHevc) {
        return !hardwareHevc && selectedHevcExceedsCapabilities && !firstFrameRendered && !alreadyTried;
    }
    static boolean excludesDecoderForSoftwareHevc(boolean forceSoftwareHevc, String mime, String name) {
        return forceSoftwareHevc && "video/hevc".equals(mime) && !platformSoftware(name);
    }
    static boolean preferSoftware(String mime, int sdk) {
        // Android 9 and earlier TV firmwares commonly expose an HEVC hardware
        // decoder that advances audio/clock but presents black video frames.
        // Prefer the platform software decoder there, while still allowing a
        // hardware decoder when no software implementation is advertised.
        return "video/hevc".equals(mime) && sdk >= 24 && sdk <= 28;
    }
    static boolean automaticHardwareFirst(String variant, int sdk, boolean compatibility) {
        // Preserve the proven legacy/compatibility decoder policy. Modern
        // standard playback must give a vendor decoder a real first attempt.
        return "standard".equals(variant) && sdk >= 29 && !compatibility;
    }
    static boolean shouldRetryModernHevc(boolean automatic, boolean selectedHevc,
            boolean firstFrame, boolean alreadyTried, boolean softwareInitialized,
            boolean actualFailure) {
        return automatic && selectedHevc && !firstFrame && !alreadyTried
                && !softwareInitialized && actualFailure;
    }
    static boolean supportsHardwareHevcPreference(int sdk) { return sdk >= 24 && sdk <= 28; }
    static <T> List<T> decoderOrder(String mime, int sdk, boolean hardwareHevc,
            List<T> hardware, List<T> software) {
        List<T> choices = new ArrayList<>();
        if (hardwareHevc && sdk >= 24
                && "video/hevc".equals(mime) && !hardware.isEmpty()) {
            // Media3 re-sorts by advertised format support after this selector.
            // Keep this explicit attempt on hardware even when a bogus level
            // makes a platform software decoder look more capable.
            choices.addAll(hardware);
        } else if (preferSoftware(mime, sdk)) {
            choices.addAll(software); choices.addAll(hardware);
        } else {
            choices.addAll(hardware); choices.addAll(software);
        }
        return choices;
    }
    static boolean allowsInMode(String mime, String name, boolean compatibility) {
        if (!allowsDecoder(mime)) return false;
        boolean affected = "video/avc".equals(mime) || "audio/mp4a-latm".equals(mime);
        // Media3 assumes ALL audio decoders are software-only below API 29.
        // That flag cannot distinguish an OEM AAC implementation from Android's.
        return !compatibility || !affected || platformSoftware(name);
    }
    static boolean pcmAudio(boolean compatibility, boolean live, int sdk) {
        return compatibility || !live && sdk <= 23;
    }
    static String failureKind(int code) {
        if (code >= 2000 && code < 3000) return "network";
        if (code >= 4000 && code < 5000) return "decoder";
        return "source";
    }
}
