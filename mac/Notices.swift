/// A chat as the check found it. `sender` and `text` come only with a message that was not known yet.
struct Row {
  let id: String, title: String, last: Int, sender: String, text: String
}
extension Row {
  init?(_ data: [String: Any]) {
    guard let id = data["id"] as? String, let last = data["last"] as? Int else { return nil }
    self.init(id: id, title: data["title"] as? String ?? "", last: last, sender: data["sender"] as? String ?? "", text: data["text"] as? String ?? "")
  }
}

/// Which chats have something unread, and which messages deserve a notice.
struct Notices {
  /// The last message read in each chat. Kept between runs; nil before the first one.
  private(set) var seen: [String: Int]?
  /// The last message already looked at here, read or not, so it is never announced twice.
  private var told: [String: Int]?
  private(set) var unread = 0

  init(seen: [String: Int]?) { self.seen = seen }
  var known: [String: Int]? { told ?? seen }

  /// `watching` are the chats on screen right now. Returns the rows to announce: none on the first look, which only counts.
  mutating func take(_ rows: [Row], watching: Set<String>) -> [Row] {
    let first = told == nil
    var read = seen ?? Dictionary(rows.map { ($0.id, $0.last) }, uniquingKeysWith: max)
    let before = told ?? [:]
    var fresh: [Row] = []
    for row in rows {
      if watching.contains(row.id) || row.sender == "Owner" { read[row.id] = row.last } // writing, from any device, means having read
      else if !first, row.last > before[row.id] ?? 0, !row.sender.isEmpty { fresh.append(row) }
    }
    let ids = Set(rows.map(\.id))
    seen = read.filter { ids.contains($0.key) }
    told = Dictionary(rows.map { ($0.id, $0.last) }, uniquingKeysWith: max)
    unread = rows.filter { $0.last > read[$0.id] ?? 0 }.count
    return fresh
  }
}
