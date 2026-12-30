package rocks.aston.hongguotv;

import org.junit.Test;
import static org.junit.Assert.*;

public final class MpvRenderQualityPolicyTest {
    @Test public void modernNonLowRamUsesBalancedQuality() {
        boolean enhanced=MpvRenderQualityPolicy.enhanced(30,false,4L * 1024 * 1024 * 1024);
        assertTrue(enhanced);
        assertEquals("lanczos",MpvRenderQualityPolicy.upscale(enhanced));
        assertEquals("hermite",MpvRenderQualityPolicy.downscale(enhanced));
        assertEquals("yes",MpvRenderQualityPolicy.correctDownscaling(enhanced));
    }

    @Test public void lowPhysicalMemoryUsesFastScalersEvenWhenVendorOmitsFlag() {
        assertFalse(MpvRenderQualityPolicy.enhanced(30,false,1536L * 1024 * 1024));
        assertFalse(MpvRenderQualityPolicy.enhanced(35,false,2L * 1024 * 1024 * 1024));
        assertFalse(MpvRenderQualityPolicy.enhanced(30,false,0));
        assertTrue(MpvRenderQualityPolicy.enhanced(30,false,3L * 1024 * 1024 * 1024));
    }

    @Test public void oldOrLowRamKeepsExistingFastScalers() {
        assertFalse(MpvRenderQualityPolicy.enhanced(28,false,4L * 1024 * 1024 * 1024));
        assertFalse(MpvRenderQualityPolicy.enhanced(30,true,4L * 1024 * 1024 * 1024));
        assertEquals("bilinear",MpvRenderQualityPolicy.upscale(false));
        assertEquals("bilinear",MpvRenderQualityPolicy.downscale(false));
        assertEquals("no",MpvRenderQualityPolicy.correctDownscaling(false));
    }
}
