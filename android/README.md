# agent DM for Android

The web app in its own window, as a Trusted Web Activity. It runs on the phone's browser engine (Chrome), so a web deploy updates it. A new APK is only needed when something in this folder changes.

Download: `/agent-dm.apk` on the server.

## Build

Needs JDK 17 or newer and the Android SDK (platform 36). Raise `versionCode` in `app/build.gradle` first.

```sh
export ANDROID_HOME=... AGENTDM_KEYSTORE=/path/agentdm.keystore AGENTDM_KEYSTORE_PASSWORD=...
./gradlew assembleRelease
cp app/build/outputs/apk/release/app-release.apk ../public/agent-dm.apk
```

The signing key is never in this repo. Its fingerprint is in `public/.well-known/assetlinks.json`: with another key the phone refuses the update and Chrome shows its address bar.

Another server: change the address in `app/src/main/res/values/values.xml`, and use your own package name and key.
