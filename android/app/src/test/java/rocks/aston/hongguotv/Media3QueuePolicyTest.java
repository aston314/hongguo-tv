package rocks.aston.hongguotv;

import org.junit.Test;
import static org.junit.Assert.*;

public final class Media3QueuePolicyTest {
    @Test public void sameKnownStreamMayKeepTheExistingDecoderPolicy() {
        assertTrue(Media3QueuePolicy.compatible("bytevc1", "BYTEVC1", 1080, 1920, 1080, 1920, false, false));
        assertTrue(Media3QueuePolicy.compatible("hvc1.1.6.L186", "hvc1.1.6.L186", 720, 1280, 720, 1280, true, true));
        assertTrue(Media3QueuePolicy.compatible("avc1.640028", "avc1.640028", 1920, 1080, 1920, 1080, false, false));
    }

    @Test public void sourceChangesAndUnknownMetadataUseTheOriginalSwitchPath() {
        assertFalse(Media3QueuePolicy.compatible("bytevc1", "bytevc1", 1080, 1920, 720, 1280, false, false));
        assertFalse(Media3QueuePolicy.compatible("bytevc1", "h264", 1080, 1920, 1080, 1920, false, false));
        assertFalse(Media3QueuePolicy.compatible("hvc1.1.6.L186", "hvc1.1.6.L153", 1080, 1920, 1080, 1920, false, false));
        assertFalse(Media3QueuePolicy.compatible("bytevc1", "bytevc1", 1080, 1920, 1080, 1920, false, true));
        for(String codec : new String[]{null, "", "bytevc2", "unknown", "bytevc1,token"})
            assertFalse(Media3QueuePolicy.compatible(codec, codec, 1080, 1920, 1080, 1920, false, false));
        assertFalse(Media3QueuePolicy.compatible("bytevc1", "bytevc1", 0, 0, 0, 0, false, false));
    }
}
