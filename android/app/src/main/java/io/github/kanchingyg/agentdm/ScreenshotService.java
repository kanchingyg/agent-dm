package io.github.kanchingyg.agentdm;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ContentUris;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.ContentObserver;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Binder;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.provider.MediaStore;
import android.util.Log;
import android.util.Size;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Offers to send a screenshot just taken, in the app or right before opening it. The browser binds to it while
 * the app is on screen (see LauncherActivity), so nothing is watched the rest of the time. The picture leaves
 * the phone only if the person taps the offer, picks a chat and sends it.
 */
public class ScreenshotService extends Service {
    static final String PHOTOS = Build.VERSION.SDK_INT >= 33
            ? Manifest.permission.READ_MEDIA_IMAGES : Manifest.permission.READ_EXTERNAL_STORAGE;
    private static final Uri IMAGES = MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
    private static final String CHANNEL = "screenshots";
    private static final String SKIP = "skip_until";
    private static final String OFFERED = "offered";
    private static final int RECENT_SECONDS = 120;

    private HandlerThread thread;
    private ContentObserver observer;

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("screenshots", MODE_PRIVATE);
    }

    static boolean canSeePhotos(Context context) {
        return context.checkSelfPermission(PHOTOS) == PackageManager.PERMISSION_GRANTED;
    }

    /** Screenshots up to this second were offered or shared already. */
    static void skipUntil(Context context, long seconds) {
        prefs(context).edit().putLong(SKIP, seconds).apply();
    }

    static boolean wasOffered(Context context, Uri picture) {
        return picture != null && picture.toString().equals(prefs(context).getString(OFFERED, null));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        if (!canSeePhotos(this)) return;
        thread = new HandlerThread("screenshots");
        thread.start();
        Handler handler = new Handler(thread.getLooper());
        observer = new ContentObserver(handler) {
            @Override
            public void onChange(boolean self) { offerLatest(); }
        };
        getContentResolver().registerContentObserver(IMAGES, true, observer);
        handler.post(this::offerLatest);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return new Binder();
    }

    @Override
    public void onDestroy() {
        if (observer != null) getContentResolver().unregisterContentObserver(observer);
        if (thread != null) thread.quitSafely();
        super.onDestroy();
    }

    private void offerLatest() {
        long after = Math.max(prefs(this).getLong(SKIP, 0), System.currentTimeMillis() / 1000 - RECENT_SECONDS);
        // The path, because phones disagree on the folder: Pictures/Screenshots or DCIM/Screenshots.
        try (Cursor found = getContentResolver().query(IMAGES,
                new String[] { MediaStore.Images.Media._ID, MediaStore.Images.Media.DATE_ADDED, MediaStore.Images.Media.MIME_TYPE },
                MediaStore.Images.Media.DATE_ADDED + " > ? AND " + MediaStore.Images.Media.DATA + " LIKE '%screenshot%'",
                new String[] { String.valueOf(after) },
                MediaStore.Images.Media.DATE_ADDED + " DESC")) {
            if (found == null || !found.moveToFirst()) return;
            skipUntil(this, found.getLong(1));
            offer(ContentUris.withAppendedId(IMAGES, found.getLong(0)), found.getString(2));
        } catch (RuntimeException e) {
            Log.w("agentdm", "Could not look for a screenshot", e); // the permission can be taken away at any time
        }
    }

    /**
     * A copy of this app's own, because the browser is not always let into the phone's gallery through this app.
     * Only the last one is kept. The web app knows it is a screenshot by the name.
     */
    private Uri copy(Uri picture, String type) throws IOException {
        File folder = new File(getCacheDir(), "screenshots");
        folder.mkdirs();
        File copy = new File(folder, "image/png".equals(type) ? "Screenshot.png" : "image/webp".equals(type) ? "Screenshot.webp" : "Screenshot.jpg");
        try (InputStream in = getContentResolver().openInputStream(picture); OutputStream out = new FileOutputStream(copy)) {
            if (in == null) throw new IOException("Nothing to read");
            byte[] part = new byte[65536];
            for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n);
        }
        return FileProvider.getUriForFile(this, getString(R.string.authority), copy);
    }

    private void offer(Uri taken, String type) {
        Uri picture;
        try {
            picture = copy(taken, type);
        } catch (IOException e) {
            Log.w("agentdm", "Could not read the screenshot", e);
            return;
        }
        prefs(this).edit().putString(OFFERED, picture.toString()).apply();
        NotificationManager notices = getSystemService(NotificationManager.class);
        notices.createNotificationChannel(
                new NotificationChannel(CHANNEL, getString(R.string.screenshots), NotificationManager.IMPORTANCE_HIGH));
        // The same way in as sharing from the gallery: the web app adds it to the chat that is open, or asks which one.
        Intent send = new Intent(this, LauncherActivity.class)
                .setAction(Intent.ACTION_SEND)
                .setType(type)
                .putExtra(Intent.EXTRA_STREAM, picture)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Notification.Builder notice = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(getString(R.string.send_screenshot))
                .setContentText(getString(R.string.pick_chat))
                .setContentIntent(PendingIntent.getActivity(this, 0, send,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
                .setAutoCancel(true)
                .setTimeoutAfter(RECENT_SECONDS * 1000L);
        if (Build.VERSION.SDK_INT >= 29) {
            try {
                Bitmap preview = getContentResolver().loadThumbnail(taken, new Size(512, 512), null);
                notice.setLargeIcon(preview).setStyle(new Notification.BigPictureStyle().bigPicture(preview).bigLargeIcon((Bitmap) null));
            } catch (IOException e) {
                Log.w("agentdm", "No preview of the screenshot", e); // offered without it
            }
        }
        notices.notify(CHANNEL, 1, notice.build());
    }
}
