package work.bonifacio.feelmyrythm;

/** Owned by a single playback. Access is serialized by NativeAudioPlugin. */
final class NativePlayback {
    final long session;
    final int playbackId;
    final double startedAt;
    private boolean hasFocus;
    private boolean muted;
    private float volume;
    private double endTimeSec = Double.NaN;

    NativePlayback(long session, int playbackId, float volume, double startedAt) {
        this.session = session;
        this.playbackId = playbackId;
        this.volume = volume;
        this.startedAt = startedAt;
    }

    void grantFocus() { hasFocus = true; }

    void setVolume(float value) { volume = value; }

    void setMuted(boolean value) { muted = value; }

    float outputVolume() { return hasFocus && !muted ? volume : 0; }

    void schedule(Double explicitEnd, double lastClick) {
        // Isolated calibration clicks have no enclosing timeline.
        endTimeSec = explicitEnd != null ? explicitEnd : lastClick + 0.35;
    }

    void cancel() { endTimeSec = Double.NaN; }

    String stopReason(double now, boolean streamFailed) {
        if (streamFailed) return "streamError";
        return now >= endTimeSec ? "naturalEnd" : null;
    }

    long nextCheckMs(double now) {
        if (!Double.isFinite(endTimeSec)) return 125;
        return Math.max(1, Math.min(125, (long) Math.ceil((endTimeSec - now) * 1000)));
    }
}
