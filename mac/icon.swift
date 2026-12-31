// Draws AppIcon.icns. Only needed when the design changes: ./build.sh icon
import AppKit

func color(_ hex: Int, _ alpha: CGFloat = 1) -> NSColor {
  NSColor(srgbRed: CGFloat(hex >> 16) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: alpha)
}
let D = ["###.", "#..#", "#..#", "#..#", "###."]
let M = ["#...#", "##.##", "#.#.#", "#...#", "#...#"]

extension NSBezierPath {
  /// NSBezierPath.cgPath only exists from macOS 14.
  var cgShape: CGPath {
    let path = CGMutablePath()
    var p = [NSPoint](repeating: .zero, count: 3)
    for i in 0..<elementCount {
      switch element(at: i, associatedPoints: &p) {
      case .moveTo: path.move(to: p[0])
      case .lineTo: path.addLine(to: p[0])
      case .closePath: path.closeSubpath()
      default: path.addCurve(to: p[2], control1: p[0], control2: p[1])
      }
    }
    return path
  }
}

/// Everything is laid out on Apple's 1024 grid: an 824 tile with its shadow.
func draw() {
  let tile = NSRect(x: 100, y: 100, width: 824, height: 824)
  let shape = NSBezierPath(roundedRect: tile, xRadius: 186, yRadius: 186)
  NSGraphicsContext.saveGraphicsState()
  let shadow = NSShadow()
  shadow.shadowColor = color(0x000000, 0.35); shadow.shadowBlurRadius = 24; shadow.shadowOffset = NSSize(width: 0, height: -10)
  shadow.set()
  color(0x161412).setFill(); shape.fill()
  NSGraphicsContext.restoreGraphicsState()

  NSGraphicsContext.saveGraphicsState()
  shape.addClip()
  NSGradient(starting: color(0x2b2a29), ending: color(0x0b0b0b))!.draw(in: tile, angle: -90)

  // One solid shape, as large as its neighbours in the Dock. The letters are cut out of it, with no gaps between their pixels.
  let mark = NSBezierPath(roundedRect: NSRect(x: 187, y: 356, width: 650, height: 440), xRadius: 118, yRadius: 118)
  let tail = NSBezierPath()
  tail.move(to: NSPoint(x: 292, y: 420))
  tail.line(to: NSPoint(x: 292, y: 262))
  tail.curve(to: NSPoint(x: 326, y: 246), controlPoint1: NSPoint(x: 292, y: 240), controlPoint2: NSPoint(x: 312, y: 234))
  tail.line(to: NSPoint(x: 470, y: 366)); tail.line(to: NSPoint(x: 470, y: 420)); tail.close()
  let cream = NSGradient(starting: color(0xffffff), ending: color(0xe6e1d9))!
  NSGraphicsContext.saveGraphicsState()
  let both = CGMutablePath(); both.addPath(mark.cgShape); both.addPath(tail.cgShape)
  NSGraphicsContext.current!.cgContext.addPath(both); NSGraphicsContext.current!.cgContext.clip()
  cream.draw(in: NSRect(x: 187, y: 240, width: 650, height: 556), angle: -90)
  NSGraphicsContext.restoreGraphicsState()

  let w: CGFloat = 50, h: CGFloat = 52, top: CGFloat = 576 + 2.5 * h
  color(0x111010).setFill()
  for (rows, x) in [(D, 512 - 5 * w), (M, 512)] {
    for (r, row) in rows.enumerated() { for (c, pixel) in row.enumerated() where pixel == "#" {
      NSRect(x: x + CGFloat(c) * w, y: top - CGFloat(r + 1) * h, width: w + 0.5, height: h + 0.5).fill()
    } }
  }
  NSGraphicsContext.restoreGraphicsState()

  let edge = NSBezierPath(roundedRect: tile.insetBy(dx: 3, dy: 3), xRadius: 183, yRadius: 183)
  edge.lineWidth = 6
  color(0xffffff, 0.12).setStroke(); edge.stroke()
}

func png(_ size: Int) -> Data {
  let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
  let fit = NSAffineTransform(); fit.scale(by: CGFloat(size) / 1024); fit.concat()
  draw()
  NSGraphicsContext.current!.flushGraphics()
  return bitmap.representation(using: .png, properties: [:])!
}
let folder = CommandLine.arguments[1]
for points in [16, 32, 128, 256, 512] { for scale in [1, 2] {
  try! png(points * scale).write(to: URL(fileURLWithPath: "\(folder)/icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"))
} }
