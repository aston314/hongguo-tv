package rocks.aston.hongguotv;

import org.junit.Test;
import static org.junit.Assert.*;

public class PlaybackMemoryPolicyTest {
    @Test public void targetUsesLowRamFlagAndHeapClass() {
        assertEquals(12 * 1024 * 1024, PlaybackMemoryPolicy.targetBytes(true, 256));
        assertEquals(12 * 1024 * 1024, PlaybackMemoryPolicy.targetBytes(false, 128));
        assertEquals(16 * 1024 * 1024, PlaybackMemoryPolicy.targetBytes(false, 256));
        assertEquals(15_000, PlaybackMemoryPolicy.backBufferMs(false, 128));
        assertEquals(60_000, PlaybackMemoryPolicy.backBufferMs(false, 256));
        assertTrue(PlaybackMemoryPolicy.START_BUFFER_MS <= PlaybackMemoryPolicy.MIN_BUFFER_MS);
        assertTrue(PlaybackMemoryPolicy.RESUME_BUFFER_MS <= PlaybackMemoryPolicy.MIN_BUFFER_MS);
        assertTrue(PlaybackMemoryPolicy.MIN_BUFFER_MS <= PlaybackMemoryPolicy.MAX_BUFFER_MS);
    }
    @Test public void tvVendorsMayOmitLowRamFlag() {
        assertTrue(PlaybackMemoryPolicy.constrainedDevice(false, 2L * 1024 * 1024 * 1024, 256));
        assertTrue(PlaybackMemoryPolicy.constrainedDevice(true, 4L * 1024 * 1024 * 1024, 256));
        assertTrue(PlaybackMemoryPolicy.constrainedDevice(false, 0, 256));
        assertFalse(PlaybackMemoryPolicy.constrainedDevice(false, 3L * 1024 * 1024 * 1024, 256));
    }
    @Test public void ordinaryUiHiddenDoesNotDiscardSpeculation() {
        assertFalse(PlaybackMemoryPolicy.trimSpeculation(5));
        assertFalse(PlaybackMemoryPolicy.trimSpeculation(20));
        assertTrue(PlaybackMemoryPolicy.trimSpeculation(10));
        assertTrue(PlaybackMemoryPolicy.trimSpeculation(15));
        assertTrue(PlaybackMemoryPolicy.trimSpeculation(40));
        assertTrue(PlaybackMemoryPolicy.trimSpeculation(80));
    }
    @Test public void delayedReleaseMustStillOwnStoppedSessionAndNeverInterruptHandoff() {
        assertTrue(PlaybackMemoryPolicy.mayReleaseStopped(true, false, true, false));
        assertFalse(PlaybackMemoryPolicy.mayReleaseStopped(false, false, true, false));
        assertFalse(PlaybackMemoryPolicy.mayReleaseStopped(true, true, true, false));
        assertFalse(PlaybackMemoryPolicy.mayReleaseStopped(true, false, false, false));
        assertFalse(PlaybackMemoryPolicy.mayReleaseStopped(true, false, true, true));
    }
}
