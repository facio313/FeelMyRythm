package work.bonifacio.feelmyrythm;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import androidx.core.content.ContextCompat;

public class NativeAudioPlaybackService extends Service {
    private static final String CHANNEL_ID = "metronome_playback";
    private static final int NOTIFICATION_ID = 3107;
    private static final String ACTION_START = "work.bonifacio.feelmyrythm.audio.START";
    private static final String ACTION_STOP = "work.bonifacio.feelmyrythm.audio.STOP";
    private static final String EXTRA_SESSION = "session";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable monitor = this::checkPlayback;
    private MediaSession mediaSession;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private AudioManager.OnAudioFocusChangeListener focusListener;
    private long session;
    private int lastStartId;

    static void start(Context context, long session) {
        Intent intent = new Intent(context, NativeAudioPlaybackService.class)
            .setAction(ACTION_START).putExtra(EXTRA_SESSION, session);
        ContextCompat.startForegroundService(context, intent);
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, NativeAudioPlaybackService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) createNotificationChannel();
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        lastStartId = startId;
        long requested = intent == null ? 0 : intent.getLongExtra(EXTRA_SESSION, 0);
        String action = intent == null ? null : intent.getAction();
        if (ACTION_STOP.equals(action) && requested == session) {
            stopPlayback("mediaControl");
        } else if (ACTION_START.equals(action) && NativeAudioPlugin.isStarting(requested)) {
            releaseControls();
            session = requested;
            try {
                mediaSession = new MediaSession(this, "FeelMyRythmMetronome");
                mediaSession.setCallback(new MediaSession.Callback() {
                    @Override
                    public void onStop() {
                        if (session == requested) stopPlayback("mediaControl");
                    }

                    @Override
                    public void onPause() {
                        onStop();
                    }
                }, handler);
                mediaSession.setPlaybackState(new PlaybackState.Builder()
                    .setActions(PlaybackState.ACTION_STOP | PlaybackState.ACTION_PAUSE |
                        PlaybackState.ACTION_PLAY_PAUSE)
                    .setState(PlaybackState.STATE_PLAYING, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
                    .build());
                mediaSession.setActive(true);
                startForeground(NOTIFICATION_ID, buildNotification());
                if (!requestAudioFocus(requested) || !NativeAudioPlugin.grantFocus(requested)) {
                    stopPlayback("audioFocusLoss");
                } else {
                    checkPlayback();
                }
            } catch (RuntimeException error) {
                stopPlayback("serviceStopped");
            }
        } else if (session == 0) {
            stopSelfResult(startId);
        }
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public void onDestroy() {
        NativeAudioPlugin.stopFromService(session, "serviceStopped");
        releaseControls();
        super.onDestroy();
    }

    private Notification buildNotification() {
        Intent launchIntent = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (launchIntent == null) launchIntent = new Intent(this, MainActivity.class);
        PendingIntent contentIntent = PendingIntent.getActivity(
            this, 0, launchIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        PendingIntent stopIntent = PendingIntent.getService(
            this,
            (int) session,
            new Intent(this, NativeAudioPlaybackService.class)
                .setAction(ACTION_STOP).putExtra(EXTRA_SESSION, session),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);
        return builder
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("FeelMyRythm")
            .setContentText("메트로놈 재생 중")
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .addAction(new Notification.Action.Builder(
                Icon.createWithResource(this, R.drawable.ic_stop),
                "정지",
                stopIntent
            ).build())
            .setStyle(new Notification.MediaStyle()
                .setMediaSession(mediaSession.getSessionToken()).setShowActionsInCompactView(0))
            .build();
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.O)
    private void createNotificationChannel() {
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "메트로놈 재생",
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("백그라운드 메트로놈 재생 상태");
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    private boolean requestAudioFocus(long requested) {
        focusListener = change -> {
            if (session != requested) return;
            if (change == AudioManager.AUDIOFOCUS_GAIN) {
                NativeAudioPlugin.setFocusMuted(requested, false);
            } else if (change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT ||
                       change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
                NativeAudioPlugin.setFocusMuted(requested, true);
            } else if (change == AudioManager.AUDIOFOCUS_LOSS) {
                stopPlayback("audioFocusLoss");
            }
        };
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AudioAttributes attributes = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build();
            focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(attributes)
                .setOnAudioFocusChangeListener(focusListener, handler)
                .build();
            return audioManager.requestAudioFocus(focusRequest) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        }
        return audioManager.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC,
            AudioManager.AUDIOFOCUS_GAIN) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
    }

    private void releaseControls() {
        handler.removeCallbacks(monitor);
        session = 0;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
            audioManager.abandonAudioFocusRequest(focusRequest);
            focusRequest = null;
        } else if (focusListener != null) {
            audioManager.abandonAudioFocus(focusListener);
        }
        focusListener = null;
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
    }

    // Watch platform status and the explicit timeline deadline; audio is scheduled by Oboe.
    private void checkPlayback() {
        long delayMs = NativeAudioPlugin.checkPlayback(session);
        if (delayMs < 0) stopPlayback("serviceStopped");
        else handler.postDelayed(monitor, delayMs);
    }

    private void stopPlayback(String reason) {
        NativeAudioPlugin.stopFromService(session, reason);
        releaseControls();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelfResult(lastStartId);
    }
}
