// Draws AppIcon.icns. Only needed when the design changes: ./build.sh icon
//
// The rules the icons beside it in the Dock share, measured from their files: an 824 tile on Apple's 1024 grid with
// continuous corners, a flat dark ground, light from straight above, an edge that glows softly at the top and bottom,
// a neutral white mark about 70% as wide as the tile, and shadows that fall straight down and stay short.
import SwiftUI

func gray(_ white: CGFloat, _ alpha: CGFloat = 1) -> CGColor { CGColor(srgbRed: white, green: white, blue: white, alpha: alpha) }
let D = ["###.", "#..#", "#..#", "#..#", "###."]
let M = ["#...#", "##.##", "#.#.#", "#...#", "#...#"]

/// The bubble and its tail, on the same coordinates as the logo in public/app.js, with y upwards.
let bubble: CGPath = {
  let path = CGMutablePath()
  path.move(to: CGPoint(x: 305, y: 796))
  path.addArc(tangent1End: CGPoint(x: 837, y: 796), tangent2End: CGPoint(x: 837, y: 356), radius: 118)
  path.addArc(tangent1End: CGPoint(x: 837, y: 356), tangent2End: CGPoint(x: 187, y: 356), radius: 118)
  path.addLine(to: CGPoint(x: 458, y: 356))
  path.addLine(to: CGPoint(x: 326, y: 246))
  path.addCurve(to: CGPoint(x: 292, y: 262), control1: CGPoint(x: 312, y: 234), control2: CGPoint(x: 292, y: 240))
  path.addLine(to: CGPoint(x: 292, y: 357))
  path.addArc(center: CGPoint(x: 305, y: 474), radius: 118, startAngle: 1.5 * .pi, endAngle: .pi, clockwise: true)
  path.addArc(tangent1End: CGPoint(x: 187, y: 796), tangent2End: CGPoint(x: 305, y: 796), radius: 118)
  path.closeSubpath()
  return path
}()
let word: CGPath = {
  let path = CGMutablePath()
  for (rows, x) in [(D, 262), (M, 512)] {
    for (r, row) in rows.enumerated() { for (c, pixel) in row.enumerated() where pixel == "#" {
      path.addRect(CGRect(x: x + c * 50, y: 706 - (r + 1) * 52, width: 50, height: 52))
    } }
  }
  return path
}()

/// `scale` is for shadows, which Core Graphics measures in pixels.
func draw(_ cg: CGContext, _ scale: CGFloat) {
  func inside(_ path: CGPath, _ body: () -> Void) { cg.saveGState(); cg.addPath(path); cg.clip(); body(); cg.restoreGState() }
  func fill(_ path: CGPath, _ color: CGColor, down: CGFloat = 0) {
    cg.saveGState(); cg.translateBy(x: 0, y: -down); cg.addPath(path); cg.setFillColor(color); cg.fillPath(); cg.restoreGState()
  }
  func fall(_ top: CGColor, _ bottom: CGColor, from: CGFloat, to: CGFloat) {
    let colors = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB)!, colors: [top, bottom] as CFArray, locations: [0, 1])!
    cg.drawLinearGradient(colors, start: CGPoint(x: 0, y: from), end: CGPoint(x: 0, y: to), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
  }
  func shadow(_ color: CGColor, blur: CGFloat, down: CGFloat, _ body: () -> Void) {
    cg.saveGState(); cg.setShadow(offset: CGSize(width: 0, height: -down * scale), blur: blur * scale, color: color); body(); cg.restoreGState()
  }
  /// Light or shade along the inner edge. A positive `down` puts it at the top.
  func edge(_ path: CGPath, _ color: CGColor, blur: CGFloat, down: CGFloat) {
    inside(path) { shadow(color, blur: blur, down: down) {
      cg.addRect(CGRect(x: -500, y: -500, width: 2024, height: 2024)); cg.addPath(path)
      cg.setFillColor(gray(0)); cg.fillPath(using: .evenOdd)
    } }
  }

  let tile = Path(roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerRadius: 185.4, style: .continuous).cgPath
  shadow(gray(0, 0.4), blur: 22, down: 9) { fill(tile, gray(0.05)) }
  inside(tile) { fall(gray(0.125), gray(0.05), from: 924, to: 100) }
  edge(tile, gray(1, 0.6), blur: 11, down: 7)
  edge(tile, gray(1, 0.36), blur: 11, down: -6)

  cg.saveGState()
  cg.translateBy(x: 512, y: 516); cg.scaleBy(x: 0.89, y: 0.89); cg.translateBy(x: -512, y: -521)
  shadow(gray(0, 0.75), blur: 26, down: 12) { fill(bubble, gray(0.6), down: 13) } // its thickness, seen from slightly above
  inside(bubble) { fall(gray(1), gray(0.87), from: 796, to: 240) }
  edge(bubble, gray(1), blur: 3, down: 3)
  fill(word, gray(1, 0.9), down: 4)
  inside(word) { fall(gray(0), gray(0.11), from: 706, to: 446) }
  cg.restoreGState()
}

for points in [16, 32, 128, 256, 512] { for scale in [1, 2] {
  let size = points * scale
  let cg = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  cg.scaleBy(x: CGFloat(size) / 1024, y: CGFloat(size) / 1024)
  draw(cg, CGFloat(size) / 1024)
  let png = NSBitmapImageRep(cgImage: cg.makeImage()!).representation(using: .png, properties: [:])!
  try! png.write(to: URL(fileURLWithPath: "\(CommandLine.arguments[1])/icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"))
} }
