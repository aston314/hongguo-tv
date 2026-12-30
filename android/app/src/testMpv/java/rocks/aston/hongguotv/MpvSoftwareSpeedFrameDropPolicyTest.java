package rocks.aston.hongguotv;
import org.junit.Test;
import static org.junit.Assert.*;

public class MpvSoftwareSpeedFrameDropPolicyTest {
    @Test public void confirmedSoftwareAboveOneKeepsRequestedRate() {
        assertTrue(MpvSoftwareSpeedFrameDropPolicy.enabled(true, "no", 1.5));
        assertTrue(MpvSoftwareSpeedFrameDropPolicy.enabled(true, "no", 2.0));
        assertEquals("decoder+vo", MpvSoftwareSpeedFrameDropPolicy.option(true));
    }
    @Test public void ordinarySpeedAndHardwareStayDefault() {
        for (double speed : new double[]{0.5, 1, 1.5, 2, 4}) {
            assertFalse(MpvSoftwareSpeedFrameDropPolicy.enabled(true, "mediacodec-copy", speed));
            assertFalse(MpvSoftwareSpeedFrameDropPolicy.enabled(true, "", speed));
        }
        assertFalse(MpvSoftwareSpeedFrameDropPolicy.enabled(true, "no", 1.0));
        assertFalse(MpvSoftwareSpeedFrameDropPolicy.enabled(true, "no", 0.5));
        assertEquals("vo", MpvSoftwareSpeedFrameDropPolicy.option(false));
    }
    @Test public void sourceBoundaryAndUnknownRateAreNotEligible() {
        assertFalse(MpvSoftwareSpeedFrameDropPolicy.enabled(false, "no", 2.0));
        assertFalse(MpvSoftwareSpeedFrameDropPolicy.enabled(true, "no", null));
        assertFalse(MpvSoftwareSpeedFrameDropPolicy.enabled(true, "no", Double.NaN));
        assertFalse(MpvSoftwareSpeedFrameDropPolicy.enabled(true, "no", Double.POSITIVE_INFINITY));
    }
}
