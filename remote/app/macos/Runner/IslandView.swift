import SwiftUI

/// What the island shows, and how large it is in each of its forms.
final class IslandModel: ObservableObject {
  enum Mode { case closed, alert, list }

  /// Room for the shadow, and the most that is ever drawn.
  static let shade: CGFloat = 26
  static let full = CGSize(width: 400 + 2 * shade + 2 * shoulder, height: 620)
  static let shoulder: CGFloat = 8
  private static let row: CGFloat = 52, gap: CGFloat = 2, most: CGFloat = 372

  @Published var mode = Mode.closed
  @Published var notch = CGSize(width: 185, height: 32)
  @Published var rows: [Row] = []
  @Published var counts = ""
  @Published var alert: News?
  /// Counts the openings, so that the rings fill each time.
  @Published var round = 0
  var open: (String?) -> Void = { _ in }

  var listHeight: CGFloat { min(Self.most, CGFloat(rows.count) * Self.row + CGFloat(max(0, rows.count - 1)) * Self.gap) }

  func size(_ mode: Mode) -> CGSize {
    switch mode {
    case .closed: return notch
    case .alert: return CGSize(width: 360, height: notch.height + 68)
    case .list: return CGSize(width: 400, height: notch.height + 6 + 30 + listHeight + 44)
    }
  }

  /// Apple's springs: smooth when the user opens it, with a little bounce for news.
  func spring(bounce: Bool) -> Animation {
    NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? .easeOut(duration: 0.16) : .spring(response: 0.48, dampingFraction: bounce ? 0.72 : 1)
  }
}

struct Ring: Equatable {
  let percent: Double?
  let level, state: String

  init(_ content: [String: Any]) {
    percent = (content["percent"] as? NSNumber)?.doubleValue
    level = content["level"] as? String ?? "normal"
    state = content["state"] as? String ?? "idle"
  }

  /// By the thresholds of its session; nil for the usual colour.
  var tint: NSColor? { level == "high" ? NSColor(srgb: 0xFF453A) : level == "warm" ? NSColor(srgb: 0xFFD60A) : nil }
  var arc: Color { percent == nil ? .clear : tint.map { Color(nsColor: $0) } ?? .white.opacity(0.92) }

  /// The rings as the menu bar shows them, next to each other; the logo's shape while nobody works.
  static func picture(_ rings: [Ring]) -> NSImage {
    let side: CGFloat = 16, gap: CGFloat = 5, count = CGFloat(max(1, rings.count))
    // Drawn again whenever the menu bar turns light or dark.
    let image = NSImage(size: NSSize(width: count * side + (count - 1) * gap, height: side), flipped: false) { _ in
      guard !rings.isEmpty else {
        drawMark(side)
        return true
      }
      for (index, ring) in rings.enumerated() { ring.draw(at: NSPoint(x: CGFloat(index) * (side + gap), y: 0), side) }
      return true
    }
    image.isTemplate = rings.isEmpty
    return image
  }

  private func draw(at origin: NSPoint, _ side: CGFloat) {
    let unit = side / 44, middle = NSPoint(x: origin.x + side / 2, y: origin.y + side / 2), track = NSBezierPath(), dot = 8.5 * unit
    track.appendArc(withCenter: middle, radius: 19 * unit, startAngle: 0, endAngle: 360)
    track.lineWidth = 6 * unit
    NSColor.labelColor.withAlphaComponent(0.22).setStroke()
    track.stroke()
    if let percent, percent > 0 {
      let arc = NSBezierPath()
      arc.appendArc(withCenter: middle, radius: 19 * unit, startAngle: 90, endAngle: 90 - 3.6 * min(100, percent), clockwise: true)
      arc.lineWidth = 6 * unit
      arc.lineCapStyle = .round
      (tint ?? NSColor.labelColor.withAlphaComponent(0.9)).setStroke()
      arc.stroke()
    }
    Tone.native(state).setFill()
    NSBezierPath(ovalIn: NSRect(x: middle.x - dot, y: middle.y - dot, width: 2 * dot, height: 2 * dot)).fill()
  }

  private static func drawMark(_ side: CGFloat) {
    let path = NSBezierPath()
    path.appendArc(withCenter: NSPoint(x: 25, y: 32), radius: 10, startAngle: 90, endAngle: 270)
    path.line(to: NSPoint(x: 30, y: 22))
    path.move(to: NSPoint(x: 30, y: 42))
    path.line(to: NSPoint(x: 25, y: 42))
    path.move(to: NSPoint(x: 34, y: 22))
    path.line(to: NSPoint(x: 39, y: 22))
    path.appendArc(withCenter: NSPoint(x: 39, y: 32), radius: 10, startAngle: -90, endAngle: 90)
    path.line(to: NSPoint(x: 34, y: 42))
    path.move(to: NSPoint(x: 25, y: 32))
    path.line(to: NSPoint(x: 39, y: 32))
    // The mark without its tile, as large as the other items.
    var place = AffineTransform(translationByX: side / 2, byY: side / 2)
    place.scale(side / 40)
    place.rotate(byDegrees: 35)
    place.translate(x: -32, y: -32)
    path.transform(using: place)
    path.lineWidth = 5 * side / 40
    path.lineCapStyle = .round
    path.lineJoinStyle = .round
    NSColor.black.setStroke()
    path.stroke()
  }
}

struct Row: Identifiable {
  let id, name, word, about: String
  let session: String?
  let ring: Ring

  init(_ content: [String: Any]) {
    id = content["address"] as? String ?? ""
    name = content["name"] as? String ?? content["title"] as? String ?? ""
    word = content["word"] as? String ?? ""
    session = content["session"] as? String
    ring = Ring(content)
    if ring.state == "idle", let at = (content["at"] as? NSNumber)?.doubleValue {
      about = [content["client"] as? String, Row.ago(at)].compactMap { $0 }.joined(separator: " · ")
    } else {
      about = content["about"] as? String ?? content["text"] as? String ?? ""
    }
  }

  private static func ago(_ at: Double) -> String {
    let minutes = Int(((Date().timeIntervalSince1970 * 1000 - at) / 60_000).rounded())
    return minutes < 1 ? "刚刚" : minutes < 60 ? "\(minutes) 分钟前" : "\(Int((Double(minutes) / 60).rounded())) 小时前"
  }
}

struct News {
  let kind, title, text, chip: String
  let address, session: String?
  let ring: Ring?

  init(_ content: [String: Any]) {
    kind = content["kind"] as? String ?? "done"
    title = content["title"] as? String ?? "Plexus"
    text = content["text"] as? String ?? ""
    chip = content["chip"] as? String ?? "需要你"
    address = content["address"] as? String
    session = content["session"] as? String
    // Someone who is not on the island has no ring.
    ring = content["percent"] is NSNumber || kind != "message" ? Ring(content) : nil
  }

  var tone: Color { kind == "message" ? Color(hex: 0x2EC4B0) : Tone.color(kind == "done" ? "idle" : kind) }
}

enum Tone {
  static func color(_ state: String) -> Color { Color(nsColor: native(state)) }

  static func native(_ state: String) -> NSColor {
    switch state {
    case "running": return NSColor(srgb: 0x0A84FF)
    case "attention": return NSColor(srgb: 0xFF9F0A)
    case "maintaining": return NSColor(srgb: 0xBF5AF2)
    case "quota": return NSColor(srgb: 0xFFD60A)
    case "idle": return NSColor(srgb: 0x30D158)
    default: return NSColor(srgb: 0x8E8E93)
    }
  }
}

extension NSColor {
  convenience init(srgb hex: UInt32) { self.init(srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1) }
}

extension Color {
  init(hex: UInt32) { self.init(nsColor: NSColor(srgb: hex)) }
  static let label = Color(hex: 0xF5F5F7)
  static let detail = Color(.sRGB, red: 235 / 255, green: 235 / 255, blue: 245 / 255).opacity(0.62)
}

// ——— The drawing ———

struct IslandView: View {
  @ObservedObject var model: IslandModel

  var body: some View {
    let size = model.size(model.mode), open = model.mode != .closed, shoulder = open ? IslandModel.shoulder : 0
    let shape = NotchShape(corner: open ? 26 : 10, shoulder: shoulder)
    ZStack(alignment: .top) {
      shape.fill(Color.black).shadow(color: .black.opacity(open ? 0.34 : 0), radius: 12, y: 6)
      ZStack(alignment: .top) {
        if model.mode == .alert, let alert = model.alert { AlertView(alert: alert, round: model.round).padding(.top, model.notch.height).transition(.layer) }
        if model.mode == .list { ListView(model: model).padding(.top, model.notch.height + 6).transition(.layer) }
      }
      .frame(width: size.width, height: size.height, alignment: .top)
      .clipShape(shape.inner)
    }
    .frame(width: size.width + 2 * shoulder, height: size.height)
    .frame(width: IslandModel.full.width, height: IslandModel.full.height, alignment: .top)
    .environment(\.colorScheme, .dark)
  }
}

extension AnyTransition {
  /// Content comes in a little smaller and out of focus, and leaves quickly.
  static var layer: AnyTransition {
    .asymmetric(insertion: .modifier(active: Unfocused(amount: 1), identity: Unfocused(amount: 0)).animation(.spring(response: 0.48, dampingFraction: 1).delay(0.07)),
                removal: .opacity.animation(.easeOut(duration: 0.14)))
  }
}

struct Unfocused: ViewModifier {
  let amount: Double
  func body(content: Content) -> some View { content.opacity(1 - amount).blur(radius: 6 * amount).scaleEffect(1 - 0.1 * amount, anchor: .top) }
}

/// Hangs from the screen's edge: round below, and with a small curve into the edge above.
struct NotchShape: Shape {
  var corner, shoulder: CGFloat
  /// The same without the curves above, for what is inside.
  var inner: NotchShape { NotchShape(corner: corner, shoulder: 0) }

  var animatableData: AnimatablePair<CGFloat, CGFloat> {
    get { AnimatablePair(corner, shoulder) }
    set { (corner, shoulder) = (newValue.first, newValue.second) }
  }

  func path(in rect: CGRect) -> Path {
    let s = max(0, shoulder), r = max(0, min(corner, rect.height / 2)), left = rect.minX + s, right = rect.maxX - s
    return Path { path in
      path.move(to: CGPoint(x: rect.minX, y: rect.minY))
      path.addQuadCurve(to: CGPoint(x: left, y: rect.minY + s), control: CGPoint(x: left, y: rect.minY))
      path.addLine(to: CGPoint(x: left, y: rect.maxY - r))
      path.addQuadCurve(to: CGPoint(x: left + r, y: rect.maxY), control: CGPoint(x: left, y: rect.maxY))
      path.addLine(to: CGPoint(x: right - r, y: rect.maxY))
      path.addQuadCurve(to: CGPoint(x: right, y: rect.maxY - r), control: CGPoint(x: right, y: rect.maxY))
      path.addLine(to: CGPoint(x: right, y: rect.minY + s))
      path.addQuadCurve(to: CGPoint(x: rect.maxX, y: rect.minY), control: CGPoint(x: right, y: rect.minY))
      path.closeSubpath()
    }
  }
}

/// The arc is the context in use (public/context-ring.mjs). Small ones have the state as a dot, large ones the figure.
struct RingView: View {
  let ring: Ring
  let size: CGFloat
  var figure = false
  var delay = 0.0
  /// Another number fills it again from empty.
  var round = 0
  @State private var filled = 0.0

  var body: some View {
    let unit = size / 44, value = min(100, max(0, ring.percent ?? 0)) / 100
    ZStack {
      Circle().stroke(Color.white.opacity(0.16), lineWidth: 6 * unit).padding(3 * unit)
      Circle().trim(from: 0, to: figure ? filled : value).stroke(ring.arc, style: StrokeStyle(lineWidth: 6 * unit, lineCap: .round)).rotationEffect(.degrees(-90)).padding(3 * unit)
      if figure {
        Text(ring.percent.map { "\(Int($0.rounded()))" } ?? "–").font(.system(size: 9.5, weight: .semibold)).monospacedDigit().foregroundColor(.detail)
      } else {
        Circle().fill(Tone.color(ring.state)).frame(width: 17 * unit, height: 17 * unit)
      }
    }
    .frame(width: size, height: size)
    .onAppear { fill(to: value, afresh: true) }
    .onChange(of: round) { _ in fill(to: value, afresh: true) }
    .onChange(of: value) { fill(to: $0, afresh: false) }
    .accessibilityElement()
    .accessibilityLabel(ring.percent.map { "上下文 \(Int($0.rounded()))%" } ?? "上下文未知")
  }

  private func fill(to value: Double, afresh: Bool) {
    guard figure else { return }
    if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { return filled = value }
    if afresh { filled = 0 }
    withAnimation(.spring(response: 0.55, dampingFraction: 0.58).delay(afresh ? delay : 0)) { filled = value }
  }
}

struct Badge: View {
  let text: String
  let tone: Color
  var body: some View {
    Text(text).font(.system(size: 11, weight: .semibold)).foregroundColor(tone).lineLimit(1).fixedSize()
      .padding(.horizontal, 8).padding(.vertical, 3).background(Capsule().fill(tone.opacity(0.17)))
  }
}

struct AlertView: View {
  let alert: News
  let round: Int
  var body: some View {
    HStack(spacing: 12) {
      if let ring = alert.ring { RingView(ring: ring, size: 40, figure: true, delay: 0.15, round: round) } else { Mark(size: 36) }
      VStack(alignment: .leading, spacing: 1) {
        Text(alert.title).font(.system(size: 14, weight: .semibold)).foregroundColor(.label).lineLimit(1)
        Text(alert.text).font(.system(size: 12)).foregroundColor(.detail).lineLimit(1)
      }
      Spacer(minLength: 0)
      Badge(text: alert.chip, tone: alert.tone)
    }
    .padding(.leading, 18).padding(.trailing, 18)
    .frame(width: 360, height: 64)
  }
}

struct ListView: View {
  @ObservedObject var model: IslandModel
  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Mark(size: 16)
        Text("Plexus").font(.system(size: 13, weight: .semibold)).foregroundColor(.label)
        Spacer(minLength: 12)
        Text(model.counts).font(.system(size: 11)).monospacedDigit().foregroundColor(.detail).lineLimit(1)
      }
      .padding(.horizontal, 18).frame(height: 20).padding(.bottom, 10)
      ScrollView(.vertical, showsIndicators: false) {
        VStack(spacing: 2) {
          ForEach(Array(model.rows.enumerated()), id: \.element.id) { RowView(row: $1, delay: 0.11 + 0.045 * Double($0), round: model.round, open: model.open) }
        }
      }
      .frame(height: model.listHeight).padding(.horizontal, 10)
      OpenButton { model.open(nil) }.frame(height: 44)
    }
    .frame(width: 400)
  }
}

struct RowView: View {
  let row: Row
  let delay: Double
  let round: Int
  let open: (String?) -> Void
  @State private var over = false

  var body: some View {
    Button { open(row.session) } label: {
      HStack(spacing: 12) {
        RingView(ring: row.ring, size: 36, figure: true, delay: delay, round: round)
        VStack(alignment: .leading, spacing: 1) {
          Text(row.name).font(.system(size: 13, weight: .semibold)).foregroundColor(.label).lineLimit(1)
          Text(row.about).font(.system(size: 11.5)).foregroundColor(.detail).lineLimit(1)
        }
        Spacer(minLength: 0)
        if !row.word.isEmpty { Badge(text: row.word, tone: Tone.color(row.ring.state)) }
      }
      .padding(8).frame(height: 52)
      .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white.opacity(over ? 0.08 : 0)))
      .contentShape(Rectangle())
    }
    .buttonStyle(Pressed())
    .onHover { over = $0 }
  }
}

struct OpenButton: View {
  let action: () -> Void
  @State private var over = false
  var body: some View {
    Button(action: action) {
      Text("打开 Plexus").font(.system(size: 12, weight: .semibold)).foregroundColor(over ? .label : .detail)
        .padding(.horizontal, 14).padding(.vertical, 6).background(Capsule().fill(Color.white.opacity(over ? 0.08 : 0))).contentShape(Capsule())
    }
    .buttonStyle(Pressed())
    .onHover { over = $0 }
  }
}

struct Pressed: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.scaleEffect(configuration.isPressed ? 0.98 : 1).animation(.spring(response: 0.25, dampingFraction: 1), value: configuration.isPressed)
  }
}

/// The Plexus logo (public/logo.svg).
struct Mark: View {
  let size: CGFloat
  var body: some View {
    Canvas { context, canvas in
      context.scaleBy(x: canvas.width / 64, y: canvas.height / 64)
      context.fill(Path(roundedRect: CGRect(x: 1, y: 1, width: 62, height: 62), cornerRadius: 18), with: .linearGradient(Gradient(colors: [Color(hex: 0x328C7E), Color(hex: 0x195E55)]), startPoint: CGPoint(x: 8, y: 4), endPoint: CGPoint(x: 54, y: 64)))
      context.translateBy(x: 32, y: 32)
      context.rotate(by: .degrees(-35))
      context.translateBy(x: -32, y: -32)
      let line = StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round)
      let left = Path { $0.move(to: CGPoint(x: 30, y: 22)); $0.addLine(to: CGPoint(x: 25, y: 22)); $0.addArc(center: CGPoint(x: 25, y: 32), radius: 10, startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: true); $0.addLine(to: CGPoint(x: 30, y: 42)) }
      let right = Path { $0.move(to: CGPoint(x: 34, y: 22)); $0.addLine(to: CGPoint(x: 39, y: 22)); $0.addArc(center: CGPoint(x: 39, y: 32), radius: 10, startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: false); $0.addLine(to: CGPoint(x: 34, y: 42)) }
      context.stroke(left, with: .color(.white), style: line)
      context.stroke(right, with: .color(Color(hex: 0xC4EEE2)), style: line)
      context.stroke(Path { $0.move(to: CGPoint(x: 25, y: 32)); $0.addLine(to: CGPoint(x: 39, y: 32)) }, with: .color(.white), style: line)
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}
