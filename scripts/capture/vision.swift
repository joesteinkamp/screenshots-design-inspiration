// vision ocr <png>            -> JSON {codes, lines: [{text, box}]}, on device
// vision reread <png> <boxes> -> JSON list of lines read in each box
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
func emit(_ o: Any) { print(String(data: try! JSONSerialization.data(withJSONObject: o), encoding: .utf8)!) }

switch a[1] {
case "ocr":
  let codes = VNDetectBarcodesRequest()
  do { try VNImageRequestHandler(cgImage: img).perform([codes]) } catch { fail("barcode check failed") }
  emit(["codes": codes.results?.count ?? 0,
    "lines": read(draw(img, img.width >= 2000 ? 1 : 2)).map { ["text": $0.0, "box": [$0.1.minX, $0.1.minY, $0.1.width, $0.1.height]] }])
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
case "clean":
  guard a.count == 4, let d = CGImageDestinationCreateWithURL(URL(fileURLWithPath: a[3]) as CFURL, "public.png" as CFString, 1, nil)
  else { fail("bad output") }
  CGImageDestinationAddImage(d, draw(img, 1), nil)
  if !CGImageDestinationFinalize(d) { fail("write failed") }
default: fail("unknown command")
}
