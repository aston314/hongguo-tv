package rocks.aston.hongguotv;

import org.junit.Test;

import static org.junit.Assert.*;

public final class SoftwareHevcFallbackMemoryTest {
    @Test public void remembersOnlyTheExactHevcProfileForThisMemoryInstance() {
        SoftwareHevcFallbackMemory memory = new SoftwareHevcFallbackMemory();
        assertFalse(memory.shouldUseSoftware("hvc1.1.6.L186"));
        assertTrue(memory.rememberSuccessfulFallback("HVC1.1.6.L186", "hvc1.1.6.L186"));
        assertTrue(memory.shouldUseSoftware("hvc1.1.6.L186"));
        assertFalse(memory.shouldUseSoftware("hvc1.1.6.L153"));
        assertFalse(memory.shouldUseSoftware("avc1.640028"));
        assertFalse(memory.shouldUseSoftware("video/hevc"));
        assertFalse(new SoftwareHevcFallbackMemory().shouldUseSoftware("hvc1.1.6.L186"));
    }

    @Test public void acceptsHevcTokenInCodecListAndRejectsUnboundedOrMalformedInput() {
        assertEquals("hev1.1.6.l186", SoftwareHevcFallbackMemory.profileKey("avc1.640028, HEV1.1.6.L186"));
        StringBuilder oversized = new StringBuilder();
        for (int i = 0; i < 30; i++) oversized.append("hvc1.1.6.L186");
        assertEquals("", SoftwareHevcFallbackMemory.profileKey(oversized.toString()));
        assertEquals("", SoftwareHevcFallbackMemory.profileKey("hvc1;token"));
    }

    @Test public void remembersBytevc1AliasOnlyAfterActualHevcConfirmation() {
        SoftwareHevcFallbackMemory memory = new SoftwareHevcFallbackMemory();
        assertFalse(memory.rememberSuccessfulFallback("bytevc1", "bytevc1"));
        assertFalse(memory.shouldUseSoftware("bytevc1"));
        assertTrue(memory.rememberSuccessfulFallback("bytevc1", "hvc1.1.6.L186"));
        assertTrue(memory.shouldUseSoftware("bytevc1"));
        assertTrue(memory.shouldUseSoftware("hvc1.1.6.L186"));
    }

    @Test public void memoryIsBoundedAndEvictsTheOldestProfile() {
        SoftwareHevcFallbackMemory memory = new SoftwareHevcFallbackMemory();
        for (int i = 0; i < 17; i++) {
            assertTrue(memory.rememberSuccessfulFallback("hvc1.1.6.l" + i, "hvc1.1.6.l" + i));
        }
        assertFalse(memory.shouldUseSoftware("hvc1.1.6.l0"));
        assertTrue(memory.shouldUseSoftware("hvc1.1.6.l16"));
    }
}
