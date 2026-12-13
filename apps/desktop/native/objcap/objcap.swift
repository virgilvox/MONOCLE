// Apple Object Capture (RealityKit PhotogrammetrySession) from the command line.
//
//   objcap INPUT_DIR OUTPUT [--detail preview|reduced|medium|full|raw]
//          [--ordering unordered|sequential] [--sensitivity normal|high]
//          [--no-masking] [--masks MASK_DIR]
//
// OUTPUT ending in .usdz writes one USDZ; otherwise OUTPUT is a folder for
// the model files (baked_mesh.obj, .mtl and PNG maps). Progress and results
// are printed as JSON lines, one object per line with an "event" key; the
// sidecar reads them (sidecar/monocle_sidecar/photogrammetry/object_capture.py).
// With --masks, each photo's mask is MASK_DIR/<photo name without extension>.png.
//
// Built by scripts/build-objcap.mjs for macOS 12 or later; the app passes its
// path to the sidecar as MONOCLE_OBJCAP_PATH.

import CoreGraphics
import CoreVideo
import Foundation
import ImageIO
import RealityKit

/// Draws the image file into a new pixel buffer of the given format.
func pixelBuffer(_ url: URL, format: OSType, gray: Bool) -> CVPixelBuffer? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
    let width = image.width, height = image.height
    var buffer: CVPixelBuffer?
    let attrs = [kCVPixelBufferCGImageCompatibilityKey: true,
                 kCVPixelBufferCGBitmapContextCompatibilityKey: true] as CFDictionary
    guard CVPixelBufferCreate(nil, width, height, format, attrs, &buffer) == kCVReturnSuccess,
          let out = buffer else { return nil }
    CVPixelBufferLockBaseAddress(out, [])
    defer { CVPixelBufferUnlockBaseAddress(out, []) }
    let space = gray ? CGColorSpaceCreateDeviceGray() : CGColorSpaceCreateDeviceRGB()
    let info = gray ? CGImageAlphaInfo.none.rawValue
                    : CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    guard let context = CGContext(data: CVPixelBufferGetBaseAddress(out), width: width, height: height,
                                  bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(out),
                                  space: space, bitmapInfo: info) else { return nil }
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return out
}

/// Samples from INPUT_DIR images with same-named masks from MASK_DIR.
func maskedSamples(input: URL, masks: URL) -> [PhotogrammetrySample] {
    let names = ((try? FileManager.default.contentsOfDirectory(atPath: input.path)) ?? [])
        .filter { ["png", "jpg", "jpeg", "heic"].contains(($0 as NSString).pathExtension.lowercased()) }
        .sorted()
    var samples: [PhotogrammetrySample] = []
    for (index, name) in names.enumerated() {
        guard let image = pixelBuffer(input.appendingPathComponent(name),
                                      format: kCVPixelFormatType_32BGRA, gray: false) else { continue }
        var sample = PhotogrammetrySample(id: index, image: image)
        let stem = (name as NSString).deletingPathExtension
        let maskURL = masks.appendingPathComponent(stem + ".png")
        if FileManager.default.fileExists(atPath: maskURL.path) {
            sample.objectMask = pixelBuffer(maskURL, format: kCVPixelFormatType_OneComponent8, gray: true)
        }
        samples.append(sample)
    }
    return samples
}

func emit(_ fields: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: fields),
       let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

@main
struct ObjCap {
    static func main() async {
        let args = CommandLine.arguments
        guard args.count >= 3 else {
            emit(["event": "error", "message": "usage: objcap INPUT_DIR OUTPUT [options]"])
            exit(2)
        }
        let input = URL(fileURLWithPath: args[1], isDirectory: true)
        let output = URL(fileURLWithPath: args[2])
        var detail = PhotogrammetrySession.Request.Detail.medium
        var config = PhotogrammetrySession.Configuration()
        var masks: URL?
        var index = 3
        while index < args.count {
            let flag = args[index]
            let value = index + 1 < args.count ? args[index + 1] : ""
            switch flag {
            case "--detail":
                let names: [String: PhotogrammetrySession.Request.Detail] = [
                    "preview": .preview, "reduced": .reduced, "medium": .medium, "full": .full, "raw": .raw,
                ]
                guard let chosen = names[value] else {
                    emit(["event": "error", "message": "unknown detail \(value)"]); exit(2)
                }
                detail = chosen
                index += 2
            case "--ordering":
                config.sampleOrdering = value == "sequential" ? .sequential : .unordered
                index += 2
            case "--sensitivity":
                config.featureSensitivity = value == "high" ? .high : .normal
                index += 2
            case "--masks":
                masks = URL(fileURLWithPath: value, isDirectory: true)
                index += 2
            case "--no-masking":
                config.isObjectMaskingEnabled = false
                index += 1
            default:
                emit(["event": "error", "message": "unknown option \(flag)"])
                exit(2)
            }
        }
        let started = Date()
        do {
            let session: PhotogrammetrySession
            if let masks = masks {
                let samples = maskedSamples(input: input, masks: masks)
                emit(["event": "samples", "count": samples.count,
                      "masked": samples.filter { $0.objectMask != nil }.count])
                session = try PhotogrammetrySession(input: samples, configuration: config)
            } else {
                session = try PhotogrammetrySession(input: input, configuration: config)
            }
            let watcher = Task {
                for try await out in session.outputs {
                    switch out {
                    case .requestProgress(_, let fraction):
                        emit(["event": "progress", "fraction": fraction])
                    case .invalidSample(let id, let reason):
                        emit(["event": "invalidSample", "id": id, "reason": reason])
                    case .skippedSample(let id):
                        emit(["event": "skippedSample", "id": id])
                    case .automaticDownsampling:
                        emit(["event": "automaticDownsampling"])
                    case .requestError(_, let error):
                        emit(["event": "error", "message": String(describing: error)])
                    case .requestComplete(_, let result):
                        if case .modelFile(let url) = result {
                            emit(["event": "complete", "path": url.path,
                                  "seconds": Date().timeIntervalSince(started)])
                        }
                    case .processingComplete:
                        emit(["event": "done", "seconds": Date().timeIntervalSince(started)])
                        return
                    case .processingCancelled:
                        emit(["event": "cancelled"])
                        return
                    case .inputComplete:
                        emit(["event": "inputComplete"])
                    @unknown default:
                        break
                    }
                }
            }
            try session.process(requests: [.modelFile(url: output, detail: detail)])
            try await watcher.value
        } catch {
            emit(["event": "error", "message": String(describing: error)])
            exit(1)
        }
    }
}
