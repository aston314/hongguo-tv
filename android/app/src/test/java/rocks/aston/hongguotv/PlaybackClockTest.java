package rocks.aston.hongguotv;

import org.junit.Test;
import static org.junit.Assert.*;

public class PlaybackClockTest {
    @Test public void normalPlaybackAtAnySpeedIsNotRunaway() {
        for (double speed : new double[]{0.5, 1, 1.5, 2, 4}) {
            PlaybackClock clock = new PlaybackClock();
            assertFalse(clock.observe(0, 0, true, speed));
            assertFalse(clock.observe((long)(3000 * speed), 3000, true, speed));
            assertEquals(speed, clock.ratio(), 0.001);
        }
    }
    @Test public void genuineRunawayRemainsDetected() {
        for (double speed : new double[]{0.5, 1, 2}) {
            PlaybackClock clock = new PlaybackClock();
            assertFalse(clock.observe(0, 0, true, speed));
            assertTrue(clock.observe((long)(5400 * speed), 3000, true, speed));
        }
    }
    @Test public void newSpeedStartsNewWindow() {
        PlaybackClock clock = new PlaybackClock();
        assertFalse(clock.observe(0, 0, true, 1));
        assertFalse(clock.observe(6500, 3000, true, 2));
        assertFalse(clock.observe(12500, 6000, true, 2));
        assertEquals(2, clock.ratio(), 0.001);
    }
    @Test public void interruptionAndInvalidSpeedResetWindow() {
        PlaybackClock clock = new PlaybackClock();
        assertFalse(clock.observe(0, 0, true, 1));
        assertFalse(clock.observe(0, 1000, false, 1));
        assertFalse(clock.observe(50000, 9000, true, 1));
        assertFalse(clock.observe(50000, 10000, true, Double.NaN));
        assertFalse(clock.observe(51000, 12000, true, 1));
        clock.reset();
        assertFalse(clock.observe(90000, 16000, true, 1));
        assertFalse(clock.observe(93000, 19000, true, 1));
        assertEquals(1, clock.ratio(), 0.001);
    }
}
