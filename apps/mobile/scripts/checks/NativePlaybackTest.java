package work.bonifacio.feelmyrythm;

public final class NativePlaybackTest {
    public static void main(String[] args) {
        NativePlayback first = new NativePlayback(1, 3, 0.6f, 1);
        assert first.outputVolume() == 0;
        first.grantFocus();
        assert first.outputVolume() == 0.6f;
        first.setMuted(true);
        first.setVolume(0.8f);
        assert first.outputVolume() == 0;
        first.schedule(9.0, 3.0);
        assert first.stopReason(3.35, false) == null;
        assert first.stopReason(8.999, false) == null;
        assert first.stopReason(9, false).equals("naturalEnd");
        first.cancel();
        assert first.stopReason(9.5, false) == null;
        first.schedule(13.0, Double.NaN);
        assert first.stopReason(11, false) == null;
        assert first.stopReason(11, true).equals("streamError");
        assert first.stopReason(13, false).equals("naturalEnd");
        assert first.nextCheckMs(13) == 1;
        NativePlayback second = new NativePlayback(2, 4, 0.7f, 15);
        second.grantFocus();
        assert second.outputVolume() == 0.7f;
        assert second.stopReason(15, false) == null;
        second.schedule(null, 20);
        assert second.stopReason(20.34, false) == null;
        assert second.stopReason(20.36, false).equals("naturalEnd");
        System.out.println("Verified Android playback focus, mute and end-of-timeline behavior.");
    }
}
