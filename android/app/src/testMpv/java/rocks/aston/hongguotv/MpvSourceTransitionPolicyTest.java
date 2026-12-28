package rocks.aston.hongguotv;

import org.junit.Test;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public final class MpvSourceTransitionPolicyTest {
    private boolean eligible(MpvDecodeMode currentMode, MpvDecodeMode nextMode,
                             boolean ready, boolean sameBinding, boolean fenced,
                             boolean background) {
        return MpvSourceTransitionPolicy.mayReplaceInPlace(
            currentMode, nextMode, ready, sameBinding, fenced, background);
    }

    @Test public void onlySoftwareToSoftwareCanReplaceInPlace() {
        assertTrue(eligible(MpvDecodeMode.SOFTWARE, MpvDecodeMode.SOFTWARE,
            true, true, false, false));
        assertFalse(eligible(MpvDecodeMode.AUTOMATIC, MpvDecodeMode.AUTOMATIC,
            true, true, false, false));
        assertFalse(eligible(MpvDecodeMode.SOFTWARE, MpvDecodeMode.AUTOMATIC,
            true, true, false, false));
        assertFalse(eligible(MpvDecodeMode.AUTOMATIC, MpvDecodeMode.SOFTWARE,
            true, true, false, false));
    }

    @Test public void unhealthyOrChangingPlayerBindingKeepsStopFencePath() {
        assertFalse(eligible(MpvDecodeMode.SOFTWARE, MpvDecodeMode.SOFTWARE,
            false, true, false, false));
        assertFalse(eligible(MpvDecodeMode.SOFTWARE, MpvDecodeMode.SOFTWARE,
            true, false, false, false));
        assertFalse(eligible(MpvDecodeMode.SOFTWARE, MpvDecodeMode.SOFTWARE,
            true, true, true, false));
        assertFalse(eligible(MpvDecodeMode.SOFTWARE, MpvDecodeMode.SOFTWARE,
            true, true, false, true));
    }
    private boolean experiment(boolean debug,int sdk,String maker,String model,boolean disabled,
            boolean soft,boolean prepared,String decoder,String from,String to,int nextW,int nextH) {
        return MpvSourceTransitionPolicy.experimentalHardwareEligible(debug,sdk,maker,model,"darcy",disabled,soft,
            prepared,decoder,from,to,1924,1080,nextW,nextH);
    }
    @Test public void onlyPreparedEqualFormatShieldCopyCanTryHardwareReplacement() {
        assertTrue(experiment(true,30,"NVIDIA","SHIELD Android TV",false,false,true,
            "mediacodec-copy","hevc","bytevc1",1924,1080));
        assertTrue(experiment(false,30,"NVIDIA","SHIELD Android TV",false,false,true,"mediacodec-copy","hevc","bytevc1",1924,1080));
        assertFalse(experiment(true,28,"NVIDIA","SHIELD Android TV",false,false,true,"mediacodec-copy","hevc","bytevc1",1924,1080));
        assertFalse(experiment(true,30,"other","SHIELD Android TV",false,false,true,"mediacodec-copy","hevc","bytevc1",1924,1080));
        assertFalse(experiment(true,30,"NVIDIA","Other",false,false,true,"mediacodec-copy","hevc","bytevc1",1924,1080));
        assertFalse(experiment(true,30,"NVIDIA","SHIELD Android TV",true,false,true,"mediacodec-copy","hevc","bytevc1",1924,1080));
        assertFalse(experiment(true,30,"NVIDIA","SHIELD Android TV",false,true,true,"mediacodec-copy","hevc","bytevc1",1924,1080));
        assertFalse(experiment(true,30,"NVIDIA","SHIELD Android TV",false,false,false,"mediacodec-copy","hevc","bytevc1",1924,1080));
        assertFalse(experiment(true,30,"NVIDIA","SHIELD Android TV",false,false,true,"mediacodec","hevc","bytevc1",1924,1080));
        assertFalse(experiment(true,30,"NVIDIA","SHIELD Android TV",false,false,true,"mediacodec-copy","hevc","avc",1924,1080));
        assertFalse(experiment(true,30,"NVIDIA","SHIELD Android TV",false,false,true,"mediacodec-copy","hevc","bytevc1",1282,720));
    }

    @Test public void releaseIsLimitedToVerifiedShieldDeviceOsAndHevc1080p() {
        assertTrue(MpvSourceTransitionPolicy.experimentalHardwareEligible(false,30,"NVIDIA","SHIELD Android TV","darcy",false,false,true,"mediacodec-copy","hevc","hvc1",1920,1080,1920,1080));
        assertFalse(MpvSourceTransitionPolicy.experimentalHardwareEligible(false,30,"NVIDIA","SHIELD Android TV","mdarcy",false,false,true,"mediacodec-copy","hevc","hevc",1924,1080,1924,1080));
        assertFalse(MpvSourceTransitionPolicy.experimentalHardwareEligible(false,29,"NVIDIA","SHIELD Android TV","darcy",false,false,true,"mediacodec-copy","hevc","hevc",1924,1080,1924,1080));
        assertFalse(experiment(false,30,"NVIDIA","SHIELD Android TV",false,false,true,"mediacodec-copy","avc","h264",1924,1080));
        assertFalse(MpvSourceTransitionPolicy.experimentalHardwareEligible(false,30,"NVIDIA","SHIELD Android TV","darcy",false,false,true,"mediacodec-copy","hevc","hevc",3840,2160,3840,2160));
        assertFalse(experiment(false,30,"NVIDIA","SHIELD Android TV",true,false,true,"mediacodec-copy","hevc","hevc",1924,1080));
        assertFalse(experiment(false,30,"NVIDIA","SHIELD Android TV",false,false,false,"mediacodec-copy","hevc","hevc",1924,1080));
    }

    @Test public void debugHardwareStillRequiresHealthyBindingAndNoFenceOrBackground() {
        MpvDecodeMode auto=MpvDecodeMode.AUTOMATIC;
        assertTrue(MpvSourceTransitionPolicy.mayReplaceInPlace(auto,auto,true,true,false,false,true));
        assertFalse(MpvSourceTransitionPolicy.mayReplaceInPlace(auto,auto,false,true,false,false,true));
        assertFalse(MpvSourceTransitionPolicy.mayReplaceInPlace(auto,auto,true,false,false,false,true));
        assertFalse(MpvSourceTransitionPolicy.mayReplaceInPlace(auto,auto,true,true,true,false,true));
        assertFalse(MpvSourceTransitionPolicy.mayReplaceInPlace(auto,auto,true,true,false,true,true));
        assertFalse(MpvSourceTransitionPolicy.mayReplaceInPlace(auto,MpvDecodeMode.SOFTWARE,true,true,false,false,true));
    }
}
