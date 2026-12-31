// ./build.sh test
func expect(_ ok: Bool, _ what: String) { if !ok { fatalError("failed: " + what) } }
func row(_ id: String, _ last: Int, _ sender: String = "") -> Row { Row(id: id, title: id, last: last, sender: sender, text: "") }

@main enum Test {
  static func main() {
    var n = Notices(seen: nil)
    expect(n.known == nil, "the first run knows nothing")
    expect(n.take([row("a", 5), row("b", 2)], watching: []).isEmpty && n.unread == 0, "the first run counts old messages as read")
    expect(n.take([row("a", 6, "Duet"), row("b", 2)], watching: []).map(\.id) == ["a"] && n.unread == 1, "a new message is announced")
    expect(n.take([row("a", 6), row("b", 2)], watching: []).isEmpty && n.unread == 1, "it is announced once and stays unread")
    expect(n.take([row("a", 6), row("b", 2)], watching: ["a"]).isEmpty && n.unread == 0, "opening the chat reads it")
    expect(n.take([row("a", 7, "Duet"), row("b", 2)], watching: ["a"]).isEmpty && n.unread == 0, "nothing for the chat on screen")
    expect(n.take([row("a", 7), row("b", 3, "Owner")], watching: []).isEmpty && n.unread == 0, "nothing for Owner's own message")
    expect(n.take([row("a", 7), row("b", 3), row("c", 1, "Grok Bot")], watching: []).map(\.id) == ["c"], "a new chat is announced")
    expect(n.take([row("a", 7)], watching: []).isEmpty && n.unread == 0 && n.seen == ["a": 7], "a deleted chat is forgotten")

    var later = Notices(seen: ["a": 7])
    expect(later.take([row("a", 9, "Duet")], watching: []).isEmpty && later.unread == 1, "what came while closed is a badge, not a burst of notices")
    print("ok")
  }
}
