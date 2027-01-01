package io.github.kanchingyg.agentdm;

import android.Manifest;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;

/** Opens the web app full screen in the phone's browser engine. */
public class LauncherActivity extends com.google.androidbrowserhelper.trusted.LauncherActivity {
    private static final String ASKED = "asked";

    /** Once, before the first launch: after a no, the app never asks again. */
    private boolean mustAsk() {
        return !ScreenshotService.canSeePhotos(this) && !ScreenshotService.prefs(this).getBoolean(ASKED, false);
    }

    @Override
    protected boolean shouldLaunchImmediately() {
        return !mustAsk();
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (isFinishing()) return;
        // A picture that is already on its way here needs no offer.
        if (Intent.ACTION_SEND.equals(getIntent().getAction()) || Intent.ACTION_SEND_MULTIPLE.equals(getIntent().getAction()))
            ScreenshotService.skipUntil(this, System.currentTimeMillis() / 1000);
        if (!mustAsk()) return;
        requestPermissions(Build.VERSION.SDK_INT >= 33
                ? new String[] { ScreenshotService.PHOTOS, Manifest.permission.POST_NOTIFICATIONS }
                : new String[] { ScreenshotService.PHOTOS }, 1);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        // Empty when the dialog was interrupted, so the next launch asks again.
        if (results.length > 0) ScreenshotService.prefs(this).edit().putBoolean(ASKED, true).apply();
        launchTwa();
    }

    /** The library takes only pictures another app handed over, and the offered one is read with this app's own permission. */
    @Override
    protected boolean isTrustedContentUri(Uri uri) {
        return super.isTrustedContentUri(uri) || ScreenshotService.wasOffered(this, uri);
    }

    /** The browser stays bound to this service while the app is on screen, which keeps it running. */
    @Override
    public void startActivity(Intent intent, Bundle options) {
        if (intent.hasExtra("android.support.customtabs.extra.SESSION"))
            intent.putExtra("android.support.customtabs.extra.KEEP_ALIVE", new Intent(this, ScreenshotService.class));
        super.startActivity(intent, options);
    }
}
