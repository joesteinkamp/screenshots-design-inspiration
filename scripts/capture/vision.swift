// vision ocr <png>            -> JSON {codes, lines: [{text, box}], also: [text]}, on device
// vision reread <png> <boxes> -> JSON list of lines read in each box
// vision cover <png> <boxes>  -> paints each box grey, in place
// vision clean <png> <out>    -> re-encodes pixels only, dropping metadata
import AppKit
import Vision

func fail(_ m: String) -> Never { FileHandle.standardError.write((m + "\n").data(using: .utf8)!); exit(1) }
let a = CommandLine.arguments
guard a.count >= 3, let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: a[2]) as CFURL, nil),
  let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("unreadable image") }

func draw(_ i: CGImage, _ scale: Int) -> CGImage {
  let w = i.width * scale, h = i.height * scale
  guard let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { fail("no context") }
  c.interpolationQuality = .high
  c.draw(i, in: CGRect(x: 0, y: 0, width: w, height: h))
  guard let out = c.makeImage() else { fail("no image") }
  return out
}
func read(_ i: CGImage) -> [(String, CGRect)] {
  let r = VNRecognizeTextRequest()
  r.recognitionLevel = .accurate
  r.usesLanguageCorrection = false
  r.automaticallyDetectsLanguage = true
  do { try VNImageRequestHandler(cgImage: i).perform([r]) } catch { fail("ocr failed") }
  return (r.results ?? []).compactMap { o in o.topCandidates(1).first.map { ($0.string, o.boundingBox) } }
}
/// Recognition can skip most of a large page. Read it whole, then in overlapping
/// parts, and add every line the first reading has nothing for. Where both read a
/// line, `also` keeps the second version, so no reading of a private name is lost.
func readAll(_ i: CGImage) -> (lines: [(String, CGRect)], also: [String]) {
  var lines = read(i), also: [String] = []
  let w = Double(i.width), h = Double(i.height), cols = 3, rows = 3
  let tw = w / Double(cols) * 1.35, th = h / Double(rows) * 1.35
  for r in 0..<rows { for c in 0..<cols {
    let x = (w - tw) * Double(c) / Double(cols - 1), y = (h - th) * Double(r) / Double(rows - 1) // from the top
    let part = CGRect(x: x, y: y, width: tw, height: th).integral
    guard let p = i.cropping(to: part) else { fail("no part") }
    let pw = Double(p.width), ph = Double(p.height)
    for (s, b) in read(p) {
      // A line cut by an inner edge is read whole in the next part, unless it is too long for any part.
      let cut = (c > 0 && b.minX * pw < 4) || (c < cols - 1 && (1 - b.maxX) * pw < 4)
        || (r > 0 && (1 - b.maxY) * ph < 4) || (r < rows - 1 && b.minY * ph < 4)
      if cut && b.width < 0.25 { continue }
      let box = CGRect(x: (part.minX + b.minX * pw) / w, y: 1 - (part.minY + (1 - b.minY) * ph) / h, width: b.width * pw / w, height: b.height * ph / h)
      if !lines.contains(where: { $0.1.contains(CGPoint(x: box.midX, y: box.midY)) }) { lines.append((s, box)) } else { also.append(s) }
    }
  } }
  return (lines, also)
}
func emit(_ o: Any) { print(String(data: try! JSONSerialization.data(withJSONObject: o), encoding: .utf8)!) }

switch a[1] {
case "ocr":
  let codes = VNDetectBarcodesRequest()
  do { try VNImageRequestHandler(cgImage: img).perform([codes]) } catch { fail("barcode check failed") }
  let all = readAll(draw(img, img.width >= 2000 ? 1 : 2))
  emit(["codes": codes.results?.count ?? 0, "also": all.also,
    "lines": all.lines.map { ["text": $0.0, "box": [$0.1.minX, $0.1.minY, $0.1.width, $0.1.height]] }])
case "reread": // a[3]: JSON list of boxes; each is cut out, enlarged and read alone
  guard a.count == 4, let boxes = try? JSONSerialization.jsonObject(with: a[3].data(using: .utf8)!) as? [[Double]] else { fail("bad boxes") }
  let w = Double(img.width), h = Double(img.height)
  emit(boxes.map { b -> [String] in
    let pad = b[3] * h * 0.25
    let r = CGRect(x: b[0] * w - pad * 2, y: (1 - b[1] - b[3]) * h - pad, width: b[2] * w + pad * 4, height: b[3] * h + pad * 2)
    guard let c = img.cropping(to: r.integral) else { return [] }
    // Slivers of the rows above and below are not this line; they are checked as their own lines.
    return read(draw(c, 3)).filter { $0.1.midY > 1.0 / 6 && $0.1.midY < 5.0 / 6 }.map { $0.0 }
  })
case "cover": // a[3]: JSON list of boxes; paints each one grey, in place
  guard a.count == 4, let boxes = try? JSONSerialization.jsonObject(with: a[3].data(using: .utf8)!) as? [[Double]],
    let c = CGContext(data: nil, width: img.width, height: img.height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { fail("bad boxes") }
  let w = Double(img.width), h = Double(img.height)
  c.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
  c.setFillColor(CGColor(srgbRed: 0.5, green: 0.5, blue: 0.5, alpha: 1))
  for b in boxes {
    let pad = b[3] * h * 0.3
    c.fill(CGRect(x: b[0] * w - pad * 2, y: b[1] * h - pad, width: b[2] * w + pad * 4, height: b[3] * h + pad * 2).integral)
  }
  guard let out = c.makeImage(), let d = CGImageDestinationCreateWithURL(URL(fileURLWithPath: a[2]) as CFURL, "public.png" as CFString, 1, nil)
  else { fail("bad output") }
  CGImageDestinationAddImage(d, out, nil)
  if !CGImageDestinationFinalize(d) { fail("write failed") }
case "clean":
  guard a.count == 4, let d = CGImageDestinationCreateWithURL(URL(fileURLWithPath: a[3]) as CFURL, "public.png" as CFString, 1, nil)
  else { fail("bad output") }
  CGImageDestinationAddImage(d, draw(img, 1), nil)
  if !CGImageDestinationFinalize(d) { fail("write failed") }
default: fail("unknown command")
}
