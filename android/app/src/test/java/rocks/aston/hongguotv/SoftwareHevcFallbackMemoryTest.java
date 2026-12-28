package rocks.aston.hongguotv;

import org.junit.Test;
import static org.junit.Assert.*;

public final class SoftwareHevcFallbackMemoryTest {
    @Test public void remembersOnlyExactHevcProfileAndDimensions() {
        SoftwareHevcFallbackMemory memory = new SoftwareHevcFallbackMemory();
        assertFalse(memory.shouldUseSoftware("hvc1.1.6.L186",1924,1080,0));
        assertTrue(memory.rememberSuccessfulFallback("HVC1.1.6.L186","hvc1.1.6.L186",1924,1080,0));
        assertTrue(memory.shouldUseSoftware("hvc1.1.6.L186",1924,1080,1));
        assertFalse(memory.shouldUseSoftware("hvc1.1.6.L153",1924,1080,1));
        assertFalse(memory.shouldUseSoftware("hvc1.1.6.L186",1282,720,1));
        assertFalse(memory.shouldUseSoftware("hvc1.1.6.L186",1080,1924,1));
        assertFalse(memory.shouldUseSoftware("hvc1.1.6.L186",0,0,1));
        assertFalse(memory.shouldUseSoftware("avc1.640028",1924,1080,1));
        assertFalse(new SoftwareHevcFallbackMemory().shouldUseSoftware("hvc1.1.6.L186",1924,1080,1));
    }

    @Test public void acceptsHevcTokenInCodecListAndRejectsUnboundedOrMalformedInput() {
        assertEquals("hev1.1.6.l186", SoftwareHevcFallbackMemory.profileKey("avc1.640028, HEV1.1.6.L186"));
        StringBuilder oversized = new StringBuilder();
        for (int i = 0; i < 30; i++) oversized.append("hvc1.1.6.L186");
        assertEquals("", SoftwareHevcFallbackMemory.profileKey(oversized.toString()));
        assertEquals("", SoftwareHevcFallbackMemory.profileKey("hvc1;token"));
    }

    @Test public void aliasAndGenericOrMismatchedProfilesNeverPoisonOtherSources() {
        SoftwareHevcFallbackMemory memory = new SoftwareHevcFallbackMemory();
        assertFalse(memory.rememberSuccessfulFallback("bytevc1","hvc1.1.6.L186",1924,1080,1));
        assertFalse(memory.rememberSuccessfulFallback("hvc1","hvc1",1924,1080,1));
        assertFalse(memory.rememberSuccessfulFallback("hvc1.1.6.L186","hvc1.1.6.L153",1924,1080,1));
        assertFalse(memory.rememberSuccessfulFallback("hvc1.1.6.L186","hvc1.1.6.L186",0,1080,1));
        assertFalse(memory.shouldUseSoftware("bytevc1",1924,1080,1));
        assertFalse(memory.shouldUseSoftware("hvc1.1.6.L186",1924,1080,1));
    }

    @Test public void memoryIsBoundedAndExpiresAfterTenMinutes() {
        SoftwareHevcFallbackMemory memory = new SoftwareHevcFallbackMemory();
        for (int i = 0; i < 17; i++) {
            assertTrue(memory.rememberSuccessfulFallback("hvc1.1.6.l"+i,"hvc1.1.6.l"+i,1924,1080,100));
        }
        assertFalse(memory.shouldUseSoftware("hvc1.1.6.l0",1924,1080,101));
        assertTrue(memory.shouldUseSoftware("hvc1.1.6.l16",1924,1080,600099));
        assertFalse(memory.shouldUseSoftware("hvc1.1.6.l16",1924,1080,600100));
    }
}
