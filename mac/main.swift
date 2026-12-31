import AppKit

let address = Bundle.main.object(forInfoDictionaryKey: "AgentDMServer") as? String ?? ""
guard let home = URL(string: address), home.host != nil else { fatalError("AgentDMServer in Info.plist is not an address") }
let delegate = App(home: home)
NSApplication.shared.delegate = delegate
NSApplication.shared.setActivationPolicy(.regular)
NSApplication.shared.run()
