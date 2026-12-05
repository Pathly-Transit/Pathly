import Foundation
import UIKit

/// Shared with the app through this app group (src/widgets/widgetBridge.ios.ts writes these keys).
let pathlyAppGroup = "group.com.mpaxos.pathly"
/// The app's bundle id: Firebase's API key may only accept calls that name it.
let pathlyBundleId = "com.mpaxos.pathly"

/// One line at one stop, in one direction. Mirrors WidgetRow in src/widgets/widgetModel.ts.
struct WidgetRow: Codable, Hashable {
  let agencyId: String
  let routeId: String
  let direction1StopId: String
  let direction0StopId: String
  let directionId: Int
  let stopName: String
  let toward: String
  let badge: String
  let badgeShape: String
  let color: String
  let textColor: String

  var key: String { "\(agencyId):\(routeId):\(directionId):\(directionId == 1 ? direction1StopId : direction0StopId)" }
}

struct WidgetDeparture: Codable {
  /// Milliseconds since 1970, as JavaScript keeps time.
  let at: Double
  let live: Bool
  var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

struct WidgetSnapshot: Codable {
  struct Row: Codable {
    let key: String
    let departures: [WidgetDeparture]
  }
  let updatedAt: Double
  let rows: [Row]
  var updated: Date { Date(timeIntervalSince1970: updatedAt / 1000) }
}

struct WidgetAuth: Codable {
  var refreshToken: String
  let apiKey: String
  let projectId: String
}

/// The app group's copy of the rows, settings, times and sign-in.
enum WidgetStore {
  static var defaults: UserDefaults? { UserDefaults(suiteName: pathlyAppGroup) }

  private static func decode<T: Decodable>(_ key: String) -> T? {
    guard let text = defaults?.string(forKey: key), let data = text.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(T.self, from: data)
  }

  private static func encode<T: Encodable>(_ value: T, _ key: String) {
    guard let data = try? JSONEncoder().encode(value), let text = String(data: data, encoding: .utf8) else { return }
    defaults?.set(text, forKey: key)
  }

  static var rows: [WidgetRow] { decode("widget.rows") ?? [] }
  /// How many times each wide row shows (1 to 3).
  static var times: Int {
    let value = defaults?.integer(forKey: "widget.times") ?? 0
    return (1...3).contains(value) ? value : 2
  }
  static var snapshot: WidgetSnapshot? { decode("widget.snapshot") }
  static var auth: WidgetAuth? { decode("widget.auth") }
  /// The rider's own Pathling as a PNG, drawn by the app (src/widgets/WidgetPathlingImage.ios.tsx).
  static var pathlingImage: UIImage? {
    guard let base64 = defaults?.string(forKey: "widget.pathling"), let data = Data(base64Encoded: base64) else { return nil }
    return UIImage(data: data)
  }

  static func save(_ snapshot: WidgetSnapshot) { encode(snapshot, "widget.snapshot") }
  static func save(_ auth: WidgetAuth) { encode(auth, "widget.auth") }
}

/// Live minutes are trusted this long after a refresh; then times show as gray clock times.
let widgetFreshSeconds: TimeInterval = 3 * 60
/// Further out than this, a time shows as a clock time even when fresh.
private let maxMinutes = 59

struct WidgetTime: Hashable {
  let text: String
  let live: Bool
}

private let clockFormatter: DateFormatter = {
  let formatter = DateFormatter()
  formatter.locale = Locale(identifier: "en_US_POSIX")
  formatter.dateFormat = "h:mm"
  return formatter
}()
private let periodFormatter: DateFormatter = {
  let formatter = DateFormatter()
  formatter.locale = Locale(identifier: "en_US_POSIX")
  formatter.dateFormat = "a"
  return formatter
}()

/// "2:14 PM", or "2:14" without the period.
func widgetClock(_ date: Date, withPeriod: Bool = true) -> String {
  let clock = clockFormatter.string(from: date)
  return withPeriod ? "\(clock) \(periodFormatter.string(from: date))" : clock
}

private func upcoming(_ row: WidgetRow, _ snapshot: WidgetSnapshot, _ now: Date) -> [WidgetDeparture] {
  let departures = snapshot.rows.first(where: { $0.key == row.key })?.departures ?? []
  return departures.filter { $0.date >= now.addingTimeInterval(-30) }
}

private func minutesUntil(_ date: Date, from now: Date) -> Int { max(0, Int((date.timeIntervalSince(now) / 60).rounded())) }

/// A wide row's times: fresh ones as minutes ("4, 13, 25 min"), green when live; once old, gray clock times.
/// The same rule as widgetRowView in src/widgets/widgetModel.ts.
func widgetRowTimes(_ row: WidgetRow, _ snapshot: WidgetSnapshot?, now: Date, count: Int) -> (times: [WidgetTime], empty: String?) {
  guard let snapshot else { return ([], "Open Pathly") }
  let departures = Array(upcoming(row, snapshot, now).prefix(count))
  if departures.isEmpty { return ([], "None soon") }
  let fresh = now.timeIntervalSince(snapshot.updated) < widgetFreshSeconds
  let minutes = departures.map { minutesUntil($0.date, from: now) }
  let asMinutes = fresh && minutes.allSatisfy { $0 <= maxMinutes }
  let last = departures.count - 1
  let times = departures.enumerated().map { index, departure in
    let text = asMinutes
      ? (index == last ? "\(minutes[index]) min" : "\(minutes[index]),")
      : (index == last ? widgetClock(departure.date) : "\(widgetClock(departure.date, withPeriod: false)),")
    return WidgetTime(text: text, live: fresh && departure.live)
  }
  return (times, nil)
}

/// The small widget: the next departure big, and under it the next two times or when it updated.
struct WidgetSmallContent {
  let big: String?
  let period: String?
  let live: Bool
  let detail: String
}

func widgetSmallContent(_ row: WidgetRow?, _ snapshot: WidgetSnapshot?, now: Date) -> WidgetSmallContent {
  guard let row else { return WidgetSmallContent(big: nil, period: nil, live: false, detail: "Star a line in Pathly to see it here.") }
  guard let snapshot else { return WidgetSmallContent(big: nil, period: nil, live: false, detail: "Open Pathly to load times.") }
  let departures = upcoming(row, snapshot, now)
  guard let next = departures.first else { return WidgetSmallContent(big: nil, period: nil, live: false, detail: "No departures soon.") }
  let fresh = now.timeIntervalSince(snapshot.updated) < widgetFreshSeconds
  let minutes = minutesUntil(next.date, from: now)
  if fresh && next.live && minutes <= maxMinutes {
    return WidgetSmallContent(big: "\(minutes) min", period: nil, live: true, detail: "Updated at \(widgetClock(snapshot.updated))")
  }
  let then = departures.dropFirst().prefix(2).map { widgetClock($0.date, withPeriod: false) }
  return WidgetSmallContent(
    big: widgetClock(next.date, withPeriod: false),
    period: periodFormatter.string(from: next.date),
    live: false,
    detail: then.isEmpty ? "Updated at \(widgetClock(snapshot.updated))" : "then \(then.joined(separator: ", "))"
  )
}
