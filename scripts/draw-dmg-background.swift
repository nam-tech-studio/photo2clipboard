import AppKit
import Foundation

guard CommandLine.arguments.count == 2 else {
  fputs("Usage: draw-dmg-background.swift <output.png>\n", stderr)
  exit(64)
}

let outputURL = URL(fileURLWithPath: CommandLine.arguments[1])
let canvasSize = NSSize(width: 560, height: 380)

func color(_ red: CGFloat, _ green: CGFloat, _ blue: CGFloat, _ alpha: CGFloat = 1) -> NSColor {
  NSColor(calibratedRed: red / 255, green: green / 255, blue: blue / 255, alpha: alpha)
}

func drawCenteredText(
  _ text: String,
  y: CGFloat,
  height: CGFloat,
  fontSize: CGFloat,
  weight: NSFont.Weight,
  textColor: NSColor = color(48, 56, 65)
) {
  let paragraph = NSMutableParagraphStyle()
  paragraph.alignment = .center
  paragraph.lineBreakMode = .byTruncatingTail

  let attributes: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: fontSize, weight: weight),
    .foregroundColor: textColor,
    .paragraphStyle: paragraph,
  ]

  text.draw(in: NSRect(x: 24, y: y, width: 512, height: height), withAttributes: attributes)
}

func drawArrow() {
  let arrowColor = color(68, 76, 86, 0.75)
  arrowColor.setStroke()

  let body = NSBezierPath()
  body.lineWidth = 13
  body.lineCapStyle = .round
  body.move(to: NSPoint(x: 242, y: 150))
  body.line(to: NSPoint(x: 346, y: 150))
  body.stroke()

  let head = NSBezierPath()
  head.lineWidth = 13
  head.lineCapStyle = .round
  head.lineJoinStyle = .round
  head.move(to: NSPoint(x: 310, y: 112))
  head.line(to: NSPoint(x: 350, y: 150))
  head.line(to: NSPoint(x: 310, y: 188))
  head.stroke()
}

func drawMenuBarHint() {
  let barRect = NSRect(x: 188, y: 322, width: 184, height: 24)
  color(228, 233, 239).setFill()
  NSBezierPath(roundedRect: barRect, xRadius: 12, yRadius: 12).fill()

  let iconRect = NSRect(x: 346, y: 326, width: 16, height: 16)
  color(68, 76, 86, 0.7).setStroke()
  let icon = NSBezierPath(roundedRect: iconRect, xRadius: 4, yRadius: 4)
  icon.lineWidth = 2
  icon.stroke()

  let paragraph = NSMutableParagraphStyle()
  paragraph.alignment = .center
  let attributes: [NSAttributedString.Key: Any] = [
    .font: NSFont.monospacedSystemFont(ofSize: 8, weight: .bold),
    .foregroundColor: color(68, 76, 86, 0.8),
    .paragraphStyle: paragraph,
  ]
  "QR".draw(in: NSRect(x: 345, y: 328.5, width: 18, height: 10), withAttributes: attributes)
}

let image = NSImage(size: canvasSize, flipped: true) { bounds in
  color(247, 249, 251).setFill()
  NSBezierPath(rect: bounds).fill()

  drawCenteredText("1. Applicationsへドラッグして入れる", y: 22, height: 28, fontSize: 18, weight: .semibold)
  drawArrow()
  drawCenteredText("2. Applicationsからアプリを起動", y: 276, height: 24, fontSize: 15, weight: .medium)
  drawCenteredText("3. 画面上部のメニューバーのQRアイコンをクリック", y: 298, height: 24, fontSize: 14, weight: .regular, textColor: color(72, 80, 90))
  drawMenuBarHint()

  return true
}

guard
  let tiffData = image.tiffRepresentation,
  let bitmap = NSBitmapImageRep(data: tiffData),
  let pngData = bitmap.representation(using: .png, properties: [:])
else {
  fputs("Could not render DMG background\n", stderr)
  exit(1)
}

try pngData.write(to: outputURL)
