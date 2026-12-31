import AppKit
import Carbon.HIToolbox
import UserNotifications
import WebKit

/// The web app in its own Mac window. A web deploy updates it; this file only adds what a page cannot do alone.
final class App: NSObject, NSApplicationDelegate {
  let home: URL
  var web: WKWebView!
  var window: NSWindow!
  private var notices = Notices(seen: UserDefaults.standard.dictionary(forKey: "seen") as? [String: Int])
  private var checking = false
  private var opened: Set<String> = [] // chats opened since the last check, even for a moment
  private var askedToNotify = false
  private var awake: NSObjectProtocol?

  init(home: URL) { self.home = home }

  func applicationDidFinishLaunching(_: Notification) {
    let ground = NSColor(name: nil) { look in
      look.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        ? NSColor(srgbRed: 0x16 / 255, green: 0x14 / 255, blue: 0x12 / 255, alpha: 1)
        : NSColor(srgbRed: 0xf7 / 255, green: 0xf4 / 255, blue: 0xee / 255, alpha: 1)
    }
    let setup = WKWebViewConfiguration()
    setup.userContentController.add(self, name: "opened")
    setup.userContentController.addUserScript(WKUserScript(source: Self.tellOpened, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    web = WKWebView(frame: .zero, configuration: setup)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.underPageBackgroundColor = ground
    let zoom = UserDefaults.standard.double(forKey: "zoom")
    web.pageZoom = zoom > 0 ? zoom : 1

    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 800), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "agent DM"
    window.backgroundColor = ground
    window.titlebarAppearsTransparent = true // the page already shows its name
    window.titleVisibility = .hidden
    window.minSize = NSSize(width: 380, height: 480)
    window.isReleasedWhenClosed = false // the red button only hides it, so notices keep coming
    window.contentView = web
    window.center()
    window.setFrameAutosaveName("main")

    NSApp.mainMenu = menu()
    UNUserNotificationCenter.current().delegate = self
    listenForShortcut()
    show()
    web.load(URLRequest(url: home))

    awake = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Checks for new messages")
    let timer = Timer(timeInterval: 20, repeats: true) { [weak self] _ in self?.check() }
    timer.tolerance = 5
    RunLoop.main.add(timer, forMode: .common)
  }

  func applicationShouldHandleReopen(_: NSApplication, hasVisibleWindows: Bool) -> Bool {
    show()
    return false
  }
  func applicationDidBecomeActive(_: Notification) { check() }
  func applicationSupportsSecureRestorableState(_: NSApplication) -> Bool { true }

  @objc func show() {
    if window.isMiniaturized { window.deminiaturize(nil) }
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(web)
    NSApp.activate(ignoringOtherApps: true)
  }

  // MARK: New messages

  /// Asks from inside the page, with the login it already has: the key never reaches this side.
  private static let ask = """
    const key = localStorage.getItem("agentdm.adminKey");
    if (!key) return null;
    const get = async (path) => {
      const res = await fetch(path, { headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    };
    const chats = (await get("/api/chats")).chats.filter((c) => !c.archived);
    const open = [typeof currentId === "undefined" ? null : currentId, localStorage.getItem("agent-dm-side")].filter(Boolean);
    return { open, chats: await Promise.all(chats.map(async (c) => {
      const row = { id: c.id, title: c.title, last: c.last_message_id };
      if (!known || c.last_message_id <= (known[c.id] ?? 0)) return row;
      const m = (await get("/api/chats/" + encodeURIComponent(c.id) + "/messages?limit=1")).messages.at(-1);
      return { ...row, sender: m?.sender ?? "", text: (m?.text ?? "").slice(0, 200) };
    })) };
    """

  /// The page tells which chat was opened, so its badge goes at once. If openChat is ever renamed, the next check still notices.
  private static let tellOpened = """
    if (typeof openChat === "function") {
      const before = openChat;
      openChat = function (id, ...rest) {
        if (id) webkit.messageHandlers.opened.postMessage(String(id));
        return before.call(this, id, ...rest);
      };
    }
    """

  func check() {
    guard !checking, web.url?.host == home.host else { return }
    checking = true
    web.callAsyncJavaScript(Self.ask, arguments: ["known": notices.known as Any? ?? NSNull()], in: nil, in: .page) { [weak self] result in
      guard let self else { return }
      self.checking = false
      guard case .success(let value) = result else { return } // offline: the next check tries again
      guard let data = value as? [String: Any], let rows = data["chats"] as? [[String: Any]] else {
        NSApp.dockTile.badgeLabel = nil // logged out
        return
      }
      let looking = NSApp.isActive && self.window.isVisible && self.window.occlusionState.contains(.visible)
      let fresh = self.notices.take(rows.compactMap(Row.init), watching: self.opened.union(looking ? data["open"] as? [String] ?? [] : []))
      self.opened = []
      UserDefaults.standard.set(self.notices.seen, forKey: "seen")
      NSApp.dockTile.badgeLabel = self.notices.unread == 0 ? nil : String(self.notices.unread)
      if !self.askedToNotify {
        self.askedToNotify = true
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, error in
          if let error { NSLog("agent DM: notifications: %@", error.localizedDescription) }
        }
      }
      fresh.forEach(self.notify)
    }
  }

  private func notify(_ row: Row) {
    let content = UNMutableNotificationContent()
    content.title = row.sender
    content.subtitle = row.title
    content.body = row.text
    content.sound = .default
    content.threadIdentifier = row.id
    content.userInfo = ["chat": row.id, "message": row.last]
    UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: row.id, content: content, trigger: nil))
  }

  // MARK: Menus and the shortcut

  private func menu() -> NSMenu {
    let bar = NSMenu()
    func add(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
      let sub = NSMenu(title: title)
      sub.items = items
      let item = NSMenuItem()
      item.submenu = sub
      bar.addItem(item)
      return sub
    }
    func item(_ title: String, _ action: Selector, _ key: String = "", _ mask: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
      let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
      item.keyEquivalentModifierMask = mask
      item.target = target
      return item
    }
    _ = add("agent DM", [
      item("About agent DM", #selector(NSApplication.orderFrontStandardAboutPanel(_:))), .separator(),
      item("Hide agent DM", #selector(NSApplication.hide(_:)), "h"),
      item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
      item("Show All", #selector(NSApplication.unhideAllApplications(_:))), .separator(),
      item("Quit agent DM", #selector(NSApplication.terminate(_:)), "q"),
    ])
    _ = add("File", [item("New Chat", #selector(newChat), "n", target: self)])
    _ = add("Edit", [
      item("Undo", Selector(("undo:")), "z"), item("Redo", Selector(("redo:")), "z", [.command, .shift]), .separator(),
      item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"),
      item("Paste", #selector(NSText.paste(_:)), "v"), item("Select All", #selector(NSText.selectAll(_:)), "a"), .separator(),
      item("Search Chats and Messages", #selector(find), "f", target: self),
    ])
    _ = add("View", [
      item("Reload", #selector(reload), "r", target: self), .separator(),
      item("Actual Size", #selector(zoomReset), "0", target: self),
      item("Zoom In", #selector(zoomIn), "+", target: self), item("Zoom Out", #selector(zoomOut), "-", target: self), .separator(),
      item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
    ])
    NSApp.windowsMenu = add("Window", [
      item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"), item("Close", #selector(NSWindow.performClose(_:)), "w"), .separator(),
      item("Show agent DM", #selector(show), "1", target: self),
    ])
    return bar
  }

  @objc private func newChat() { press("new-chat") }
  @objc private func find() { press("find") }
  /// Presses one of the page's own buttons, opening the chat list first if it is hidden.
  private func press(_ id: String) {
    show()
    web.callAsyncJavaScript("""
      const button = document.getElementById(id);
      if (!button?.checkVisibility()) document.getElementById("menu")?.click();
      if (button?.ariaExpanded !== "true") button?.click();
      """, arguments: ["id": id], in: nil, in: .page)
  }
  @objc private func reload() { web.load(URLRequest(url: home)) }
  @objc private func zoomReset() { zoom(to: 1) }
  @objc private func zoomIn() { zoom(to: web.pageZoom + 0.1) }
  @objc private func zoomOut() { zoom(to: web.pageZoom - 0.1) }
  private func zoom(to value: Double) {
    web.pageZoom = min(2, max(0.6, value))
    UserDefaults.standard.set(web.pageZoom, forKey: "zoom")
  }

  /// Control-Option-D from any app. Carbon's hot keys are the ones that need no Accessibility permission.
  private func listenForShortcut() {
    var pressed = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(GetApplicationEventTarget(), { _, _, me in
      Unmanaged<App>.fromOpaque(me!).takeUnretainedValue().toggle()
      return noErr
    }, 1, &pressed, Unmanaged.passUnretained(self).toOpaque(), nil)
    var ref: EventHotKeyRef?
    RegisterEventHotKey(UInt32(kVK_ANSI_D), UInt32(controlKey | optionKey), EventHotKeyID(signature: 0x4147_444D, id: 1), GetApplicationEventTarget(), 0, &ref)
  }
  private func toggle() { NSApp.isActive && window.isKeyWindow ? NSApp.hide(nil) : show() }
}

// MARK: - What the page asks of the Mac

extension App: WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  private func isOurs(_ url: URL) -> Bool { url.scheme == home.scheme && url.host == home.host && url.port == home.port }
  private func openOutside(_ url: URL) {
    if ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") { NSWorkspace.shared.open(url) }
  }

  func webView(_: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url else { return decisionHandler(.cancel) }
    if action.shouldPerformDownload { return decisionHandler(.download) }
    if isOurs(url) || url.scheme == "about" || url.scheme == "blob" { return decisionHandler(.allow) }
    if action.navigationType == .linkActivated { openOutside(url) }
    decisionHandler(.cancel) // only the app itself is ever shown in this window
  }
  func webView(_: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    decisionHandler(response.canShowMIMEType ? .allow : .download)
  }
  func webView(_: WKWebView, createWebViewWith _: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures _: WKWindowFeatures) -> WKWebView? {
    if let url = action.request.url { openOutside(url) }
    return nil
  }

  func webView(_: WKWebView, didFinish _: WKNavigation!) { check() }
  func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError error: Error) {
    let error = error as NSError
    guard error.domain == NSURLErrorDomain, error.code != NSURLErrorCancelled else { return }
    web.loadHTMLString("<meta name=color-scheme content='light dark'><body style='font:15px -apple-system;display:grid;place-items:center;height:90vh;opacity:.6'>Could not reach agent DM. Retrying…", baseURL: nil)
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
      guard let self, self.web.url?.host != self.home.host else { return }
      self.web.load(URLRequest(url: self.home))
    }
  }
  func webViewWebContentProcessDidTerminate(_: WKWebView) {
    checking = false
    web.load(URLRequest(url: home))
  }

  func webView(_: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame _: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
  }
  func webView(_: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame _: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
    decisionHandler(type == .microphone && origin.host == home.host ? .grant : .deny) // macOS still asks once
  }

  func webView(_: WKWebView, navigationAction _: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
  func webView(_: WKWebView, navigationResponse _: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
  func download(_: WKDownload, decideDestinationUsing _: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = suggestedFilename
    panel.beginSheetModal(for: window) { answer in
      guard answer == .OK, let url = panel.url else { return completionHandler(nil) }
      try? FileManager.default.removeItem(at: url) // the panel already asked about replacing it, and WebKit refuses an existing file
      completionHandler(url)
    }
  }
  func download(_: WKDownload, didFailWithError error: Error, resumeData _: Data?) {
    if (error as NSError).code != NSURLErrorCancelled { NSAlert(error: error).beginSheetModal(for: window) }
  }
}

extension App: WKScriptMessageHandler {
  func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let id = message.body as? String, NSApp.isActive else { return } // not the chat restored at login behind other windows
    opened.insert(id)
    check()
  }
}

extension App: UNUserNotificationCenterDelegate {
  func userNotificationCenter(_: UNUserNotificationCenter, willPresent _: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done([.banner, .sound, .list]) // for a chat that is not on screen while the app is
  }
  func userNotificationCenter(_: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
    let place = response.notification.request.content.userInfo
    DispatchQueue.main.async {
      self.show()
      if let chat = place["chat"] as? String, let message = place["message"] as? Int {
        self.web.callAsyncJavaScript("goTo(chat, message)", arguments: ["chat": chat, "message": message], in: nil, in: .page)
      }
      done()
    }
  }
}
