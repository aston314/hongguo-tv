package rocks.aston.hongguotv;

/** Software reuse is general; hardware reuse is restricted to verified device/format combinations. */
final class MpvSourceTransitionPolicy {
    private MpvSourceTransitionPolicy() {}

    static boolean mayReplaceInPlace(MpvDecodeMode currentMode, MpvDecodeMode nextMode,
                                     boolean currentSessionReady, boolean samePlayerAndSurface,
                                     boolean stopFenceActive, boolean background) {
        return mayReplaceInPlace(currentMode,nextMode,currentSessionReady,samePlayerAndSurface,stopFenceActive,background,false);
    }

    static boolean mayReplaceInPlace(MpvDecodeMode currentMode, MpvDecodeMode nextMode,
                                     boolean currentSessionReady, boolean samePlayerAndSurface,
                                     boolean stopFenceActive, boolean background, boolean experimentalHardware) {
        return (currentMode == MpvDecodeMode.SOFTWARE && nextMode == MpvDecodeMode.SOFTWARE
            || experimentalHardware && currentMode == MpvDecodeMode.AUTOMATIC && nextMode == MpvDecodeMode.AUTOMATIC)
            && currentSessionReady
            && samePlayerAndSurface
            && !stopFenceActive
            && !background;
    }
    /** Shield copy hardware, healthy prepared local successor; release is narrower than debug. */
    static boolean experimentalHardwareEligible(boolean debug,int sdk,String manufacturer,String model,String device,
            boolean disabled,boolean softwareFallback,boolean prepared,String hwdec,
            String previousCodec,String nextCodec,int previousWidth,int previousHeight,int nextWidth,int nextHeight) {
        if(sdk<29||disabled||softwareFallback||!prepared||!"NVIDIA".equalsIgnoreCase(manufacturer)
                ||model==null||!model.toLowerCase(java.util.Locale.ROOT).contains("shield")
                ||!"mediacodec-copy".equals(hwdec)||previousWidth<=0||previousHeight<=0
                ||previousWidth!=nextWidth||previousHeight!=nextHeight)return false;
        String previous=family(previousCodec), next=family(nextCodec);
        if(previous.isEmpty()||!previous.equals(next))return false;
        // Physical validation was on the darcy SHIELD, Android 11, HEVC
        // landscape 1080p. Keep the stable path within that device/format.
        return debug || sdk==30 && "darcy".equalsIgnoreCase(device)
                && "SHIELD Android TV".equalsIgnoreCase(model) && "hevc".equals(previous)
                && previousHeight==1080 && (previousWidth==1920||previousWidth==1924);
    }
    private static String family(String value) {
        if(value==null||value.length()>128)return "";
        value=value.trim().toLowerCase(java.util.Locale.ROOT);
        if(value.matches("bytevc1|hevc|h265|(?:hvc1|hev1)(?:\\.[a-z0-9]+)*"))return "hevc";
        if(value.matches("avc|h264|avc1(?:\\.[a-z0-9]+)*"))return "avc";
        return "";
    }
}
