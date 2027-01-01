# agent DM for Android

The web app in its own window, as a Trusted Web Activity. It runs on the phone's browser engine (Chrome), so a web deploy updates it. A new APK is only needed when something in this folder changes.

Not published yet: the built APK is `agent-dm.apk` in this folder, and the server does not serve it. To publish it there, move it to `../public/` and deploy.

Version 1.2 offers to send a screenshot taken in the app, or up to 2 minutes before opening it. It asks for the photos permission once, and looks only while the app is on screen. 1.2 has a new signing key: uninstall 1.1 before installing it. 1.3 hands the browser its own copy of the screenshot, because in 1.2 the picture did not reach the chat; it is not signed yet, so `agent-dm.apk` is still 1.2.

## Build

Needs JDK 17 or newer and the Android SDK (platform 36). Raise `versionCode` in `app/build.gradle` first.

```sh
export ANDROID_HOME=... AGENTDM_KEYSTORE=/path/agentdm.keystore AGENTDM_KEYSTORE_PASSWORD=...
./gradlew assembleRelease
cp app/build/outputs/apk/release/app-release.apk agent-dm.apk
```

The signing key is never in this repo. Its fingerprint is in `public/.well-known/assetlinks.json`: with another key the phone refuses the update and Chrome shows its address bar.

Another server: change the address in `app/src/main/res/values/values.xml`, and use your own package name and key.
