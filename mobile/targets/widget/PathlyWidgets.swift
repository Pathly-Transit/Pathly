import AppIntents
import SwiftUI
import WidgetKit

@main
struct PathlyWidgets: WidgetBundle {
  var body: some Widget {
    PathlySmallWidget()
    PathlyWideWidget()
  }
}

// MARK: - Timeline

struct PathlyEntry: TimelineEntry {
  let date: Date
  let rows: [WidgetRow]
  let times: Int
  let snapshot: WidgetSnapshot?
}

/// One entry a minute for the next hour, so minutes count down and old times turn to clock times
/// without new data; iOS asks again in about 15 minutes, and then the widget fetches new times.
struct PathlyProvider: TimelineProvider {
  /// Times older than this are fetched again when iOS reloads the widget.
  private let staleAfter: TimeInterval = 5 * 60

  func placeholder(in context: Context) -> PathlyEntry {
    PathlyEntry(date: Date(), rows: [], times: 2, snapshot: nil)
  }

  func getSnapshot(in context: Context, completion: @escaping (PathlyEntry) -> Void) {
    completion(PathlyEntry(date: Date(), rows: WidgetStore.rows, times: WidgetStore.times, snapshot: WidgetStore.snapshot))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<PathlyEntry>) -> Void) {
    Task {
      var snapshot = WidgetStore.snapshot
      if snapshot.map({ Date().timeIntervalSince($0.updated) > staleAfter }) ?? true {
        snapshot = await LiveTimes.refresh() ?? snapshot
      }
      let rows = WidgetStore.rows
      let times = WidgetStore.times
      let now = Date()
      let start = Calendar.current.dateInterval(of: .minute, for: now)?.start ?? now
      let entries = (0..<60).map { minute in
        PathlyEntry(date: minute == 0 ? now : start.addingTimeInterval(Double(minute) * 60), rows: rows, times: times, snapshot: snapshot)
      }
      completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(15 * 60))))
    }
  }
}

/// The Refresh button: fetches new times in the widget itself, then WidgetKit redraws it.
struct RefreshTimesIntent: AppIntent {
  static let title: LocalizedStringResource = "Refresh live times"
  static let isDiscoverable = false

  func perform() async throws -> some IntentResult {
    await LiveTimes.refresh(force: true)
    return .result()
  }
}

// MARK: - Widgets

struct PathlySmallWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "PathlySmall", provider: PathlyProvider()) { entry in
      SmallView(entry: entry).containerBackground(for: .widget) { WidgetBackdrop() }
    }
    .configurationDisplayName("Next departure")
    .description("Your first line at its stop. Pick it in Pathly's Settings.")
    .supportedFamilies([.systemSmall])
    .contentMarginsDisabled()
  }
}

struct PathlyWideWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "PathlyWide", provider: PathlyProvider()) { entry in
      WideView(entry: entry).containerBackground(for: .widget) { WidgetBackdrop() }
    }
    .configurationDisplayName("Your lines")
    .description("Up to three lines with their next times. Pick them in Pathly's Settings.")
    .supportedFamilies([.systemMedium])
    .contentMarginsDisabled()
  }
}

// MARK: - Colors and pieces

extension Color {
  init(hex: String) {
    let value = UInt64(hex.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0x0B4F9C
    self.init(red: Double((value >> 16) & 0xFF) / 255, green: Double((value >> 8) & 0xFF) / 255, blue: Double(value & 0xFF) / 255)
  }
}

/// The widget's own background, around the card the Pathling peeks over.
struct WidgetBackdrop: View {
  @Environment(\.colorScheme) private var scheme
  var body: some View { scheme == .dark ? Color(hex: "0E1622") : Color(hex: "E6F0FA") }
}

private struct Palette {
  let card, ink, muted, live, buttonBg, buttonInk, divider: Color
  static func of(_ scheme: ColorScheme) -> Palette {
    scheme == .dark
      ? Palette(card: Color(hex: "1B1C1F"), ink: Color(hex: "F2F4F7"), muted: Color(hex: "A0A8B4"), live: Color(hex: "4ADE80"), buttonBg: Color(hex: "22324A"), buttonInk: Color(hex: "8DBBFF"), divider: Color(hex: "2A2D33"))
      : Palette(card: .white, ink: Color(hex: "1F2937"), muted: Color(hex: "657386"), live: Color(hex: "15803D"), buttonBg: Color(hex: "E6F3FF"), buttonInk: Color(hex: "0B4F9C"), divider: Color(hex: "DCE7F2"))
  }
}

private func rounded(_ size: CGFloat, _ weight: Font.Weight = .heavy) -> Font { .system(size: size, weight: weight, design: .rounded) }

/// The Pathling's strip above the card.
private let strip: CGFloat = 22

/// The default Pathling (src/avatars), for before the app has sent the rider's own; drawn from its 128-point artwork: body, eyes and hair.
private struct PathlingShape: Shape {
  /// The body, or what's drawn in ink over it: hair and eyes.
  enum Part { case body, ink }
  let part: Part
  func path(in rect: CGRect) -> Path {
    let s = rect.width / 128
    func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: rect.minX + x * s, y: rect.minY + y * s) }
    var path = Path()
    switch part {
    case .body:
      path.move(to: p(76, 27))
      path.addCurve(to: p(108, 64), control1: p(96, 27), control2: p(108, 43))
      path.addCurve(to: p(59, 115), control1: p(108, 94), control2: p(87, 115))
      path.addCurve(to: p(23, 85), control1: p(36, 115), control2: p(23, 102))
      path.addCurve(to: p(39, 53), control1: p(23, 70), control2: p(34, 65))
      path.addCurve(to: p(76, 27), control1: p(44, 39), control2: p(52, 27))
      path.closeSubpath()
    case .ink:
      path.move(to: p(56, 31))
      path.addQuadCurve(to: p(91, 16), control: p(60, 9))
      path.addQuadCurve(to: p(74, 28), control: p(88, 29))
      path.addQuadCurve(to: p(82, 21), control: p(82, 23))
      path.addQuadCurve(to: p(56, 31), control: p(65, 22))
      path.closeSubpath()
      // The eyes.
      for x: CGFloat in [51, 83] {
        path.addEllipse(in: CGRect(x: rect.minX + (x - 5) * s, y: rect.minY + 54 * s, width: 10 * s, height: 10 * s))
      }
    }
    return path
  }
}

private struct Pathling: View {
  var body: some View {
    Group {
      if let image = WidgetStore.pathlingImage {
        Image(uiImage: image).resizable().interpolation(.high).scaledToFit()
      } else {
        ZStack {
          PathlingShape(part: .body).fill(Color(hex: "DFD3B6"))
          PathlingShape(part: .ink).fill(Color(hex: "242728"))
        }
      }
    }
    .frame(width: 44, height: 44)
    .accessibilityLabel("Your Pathling")
  }
}

private struct Badge: View {
  let row: WidgetRow
  var body: some View {
    let round = row.badgeShape == "circle"
    Text(row.badge)
      .font(rounded(round ? 14 : 12, .black))
      .foregroundStyle(Color(hex: row.textColor))
      .lineLimit(1)
      .minimumScaleFactor(0.7)
      .padding(.horizontal, round ? 0 : 6)
      .frame(minWidth: round ? 26 : 36)
      .frame(width: round ? 26 : nil, height: round ? 26 : 24)
      .background(Color(hex: row.color), in: RoundedRectangle(cornerRadius: round ? 13 : 6, style: .continuous))
  }
}

/// The card with the Pathling peeking over its top edge; `pill` sits in the strip at the right.
private struct Peeking<Content: View, Pill: View>: View {
  let palette: Palette
  @ViewBuilder let pill: () -> Pill
  @ViewBuilder let content: () -> Content

  var body: some View {
    ZStack(alignment: .topLeading) {
      Pathling().offset(x: 14, y: 2)
      HStack { Spacer(); pill() }.padding(.trailing, 12).padding(.top, 4).frame(height: strip)
      content()
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(palette.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .padding(.top, strip)
        .padding([.horizontal, .bottom], 6)
    }
  }
}

private struct RefreshIcon: View {
  let color: Color
  let size: CGFloat
  var body: some View {
    Image(systemName: "arrow.clockwise").font(.system(size: size, weight: .heavy)).foregroundStyle(color)
  }
}

// MARK: - Small

struct SmallView: View {
  let entry: PathlyEntry
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let palette = Palette.of(scheme)
    let row = entry.rows.first
    let content = widgetSmallContent(row, entry.snapshot, now: entry.date)
    Peeking(palette: palette, pill: { EmptyView() }) {
      VStack(alignment: .leading, spacing: 4) {
        if let row {
          HStack(spacing: 6) {
            Badge(row: row)
            Text(row.toward).font(rounded(11, .bold)).foregroundStyle(palette.muted).lineLimit(1)
          }
          Text(row.stopName).font(rounded(12, .heavy)).foregroundStyle(palette.ink).lineLimit(1)
        }
        Spacer(minLength: 0)
        if let big = content.big {
          HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(big).font(rounded(26, .black)).foregroundStyle(content.live ? palette.live : palette.ink).minimumScaleFactor(0.7)
            if let period = content.period { Text(period).font(rounded(12, .heavy)).foregroundStyle(palette.ink) }
          }
          .invalidatableContent()
        }
        HStack(spacing: 4) {
          Text(content.detail).font(rounded(10, .bold)).foregroundStyle(palette.muted).lineLimit(2).minimumScaleFactor(0.8)
          Spacer(minLength: 0)
          Button(intent: RefreshTimesIntent()) {
            RefreshIcon(color: palette.buttonInk, size: 12)
              .frame(width: 28, height: 28)
              .background(palette.buttonBg, in: Circle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Refresh live times")
        }
      }
    }
  }
}

// MARK: - Wide

struct WideView: View {
  let entry: PathlyEntry
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let palette = Palette.of(scheme)
    Peeking(palette: palette, pill: {
      Button(intent: RefreshTimesIntent()) {
        HStack(spacing: 4) {
          Text(entry.snapshot.map { widgetClock($0.updated) } ?? "Refresh").font(rounded(11, .heavy))
          RefreshIcon(color: palette.buttonInk, size: 10)
        }
        .foregroundStyle(palette.buttonInk)
        .padding(.horizontal, 9)
        .frame(height: 20)
        .background(palette.card, in: Capsule())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Refresh live times")
    }) {
      if entry.rows.isEmpty {
        Text("Star a line in Pathly, or pick rows in Settings, to see it here.")
          .font(rounded(13, .bold)).foregroundStyle(palette.muted)
      } else {
        VStack(spacing: 0) {
          ForEach(Array(entry.rows.prefix(3).enumerated()), id: \.offset) { index, row in
            let line = widgetRowTimes(row, entry.snapshot, now: entry.date, count: entry.times)
            if index > 0 { palette.divider.frame(height: 1) }
            HStack(spacing: 10) {
              Badge(row: row).frame(width: 44)
              VStack(alignment: .leading, spacing: 0) {
                Text(row.stopName).font(rounded(13, .heavy)).foregroundStyle(palette.ink).lineLimit(1)
                Text(row.toward).font(rounded(11, .bold)).foregroundStyle(palette.muted).lineLimit(1)
              }
              Spacer(minLength: 4)
              HStack(spacing: 4) {
                if let empty = line.empty {
                  Text(empty).font(rounded(12, .bold)).foregroundStyle(palette.muted)
                }
                ForEach(Array(line.times.enumerated()), id: \.offset) { _, time in
                  Text(time.text).font(rounded(15, .black)).foregroundStyle(time.live ? palette.live : palette.muted)
                }
              }
              .invalidatableContent()
            }
            .frame(maxHeight: .infinity)
          }
        }
      }
    }
  }
}
