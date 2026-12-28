package rocks.aston.hongguotv;

import org.junit.Test;
import static org.junit.Assert.*;

public final class MpvRenderQualityPolicyTest {
    @Test public void modernNonLowRamUsesBalancedQuality() {
        boolean enhanced=MpvRenderQualityPolicy.enhanced(30,false);
        assertTrue(enhanced);
        assertEquals("lanczos",MpvRenderQualityPolicy.upscale(enhanced));
        assertEquals("hermite",MpvRenderQualityPolicy.downscale(enhanced));
        assertEquals("yes",MpvRenderQualityPolicy.correctDownscaling(enhanced));
    }

    @Test public void oldOrLowRamKeepsExistingFastScalers() {
        assertFalse(MpvRenderQualityPolicy.enhanced(28,false));
        assertFalse(MpvRenderQualityPolicy.enhanced(30,true));
        assertEquals("bilinear",MpvRenderQualityPolicy.upscale(false));
        assertEquals("bilinear",MpvRenderQualityPolicy.downscale(false));
        assertEquals("no",MpvRenderQualityPolicy.correctDownscaling(false));
    }
}
