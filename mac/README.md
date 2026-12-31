# agent DM for Mac

The web app in its own window, on the WebKit that macOS already has: no Chromium, no dependencies. A web deploy updates it; build again only when something in this folder changes.

Needs macOS 13 or newer and the Command Line Tools (`xcode-select --install`), not Xcode.

```sh
./build.sh install   # builds it and puts it in /Applications
./build.sh test      # checks the notice rules
```

Another server: `AGENTDM_URL=https://your-server ./build.sh install`.

On top of the web app:

- Dock icon with the number of unread chats, and notifications that open the message. It checks every 20 seconds while it runs, also with the window closed. After Quit there are none.
- `Control-Option-D` shows or hides it from any app. `Cmd N` starts a chat, `Cmd F` searches, `Cmd +`, `Cmd -` and `Cmd 0` change the size.
- The Mac's own dialogs to attach and to save. Links to other sites open in your browser.

Log in once with the admin key. It stays in the app's own web storage, as in a browser.

The app is signed for the Mac that built it only. Copied to another Mac, Gatekeeper warns.
