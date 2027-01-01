package work.bonifacio.feelmyrythm;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class NativePlaybackTest {
    @Test
    public void tailSilenceAndCancellationBelongToTheirPlayback() {
        NativePlayback playback = new NativePlayback(1, 20, 0.8f, 42.0);
        playback.schedule(50.0, 45.0);
        assertNull(playback.stopReason(47, false));
        assertEquals("naturalEnd", playback.stopReason(50, false));
        playback.cancel();
        assertNull(playback.stopReason(51, false));
        assertEquals("streamError", playback.stopReason(51, true));
    }

    @Test
    public void newPlaybacksDoNotInheritVolumeLoss() {
        NativePlayback previous = new NativePlayback(1, 20, 0.8f, 42.0);
        previous.grantFocus();
        previous.setMuted(true);
        NativePlayback next = new NativePlayback(2, 21, 0.5f, 45.0);
        assertEquals(0, next.outputVolume(), 0);
        next.grantFocus();
        assertEquals(0.5, next.outputVolume(), 0);
        assertEquals(0, previous.outputVolume(), 0);
    }
}
