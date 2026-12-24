// FotosEsp32CameraView.swift
//
// Zero-disk, zero-JS-bridge GPU MJPEG frame sink and ExpoView for direct LAN
// QuicVC ME32 ESP32-CAM playback on iOS.

import ExpoModulesCore
import ImageIO
import UIKit

/// Decodes incoming JPEG frames off the main thread using Apple's hardware
/// ImageIO decoder (coalescing intermediate frames so latency stays minimal)
/// and presents the resulting `CGImage` directly onto the active `FotosEsp32CameraView`.
final class Esp32LiveFrameSink {
    static let shared = Esp32LiveFrameSink()

    private let lock = NSLock()
    private let decodeQueue = DispatchQueue(
        label: "fotos.esp32.camera.decode",
        qos: .userInteractive
    )
    private weak var activeView: FotosEsp32CameraView?
    private var pendingJpeg: Data?
    private var decodeScheduled = false
    private var currentFrontImage: CGImage?

    private init() {}

    func attachView(_ view: FotosEsp32CameraView) {
        lock.lock()
        activeView = view
        let front = currentFrontImage
        let hasPending = pendingJpeg != nil
        lock.unlock()

        if let front {
            view.present(front)
        }
        if hasPending {
            scheduleDecode()
        }
    }

    func detachView(_ view: FotosEsp32CameraView) {
        lock.lock()
        if activeView === view {
            activeView = nil
        }
        lock.unlock()
    }

    func submitJpeg(_ data: Data) {
        guard data.count >= 4 else { return }
        lock.lock()
        pendingJpeg = data
        let shouldSchedule = !decodeScheduled
        if shouldSchedule {
            decodeScheduled = true
        }
        lock.unlock()

        if shouldSchedule {
            runDecodeLoop()
        }
    }

    func clear() {
        lock.lock()
        pendingJpeg = nil
        currentFrontImage = nil
        let view = activeView
        lock.unlock()

        view?.present(nil)
    }

    private func scheduleDecode() {
        lock.lock()
        guard !decodeScheduled else {
            lock.unlock()
            return
        }
        decodeScheduled = true
        lock.unlock()
        runDecodeLoop()
    }

    private func runDecodeLoop() {
        decodeQueue.async { [self] in
            while true {
                lock.lock()
                let nextJpeg = pendingJpeg
                pendingJpeg = nil
                let view = activeView
                if nextJpeg == nil {
                    decodeScheduled = false
                    lock.unlock()
                    return
                }
                lock.unlock()

                guard let jpeg = nextJpeg, let view else { continue }
                guard let image = Self.decodeJpeg(jpeg) else { continue }

                lock.lock()
                currentFrontImage = image
                lock.unlock()

                view.present(image)
            }
        }
    }

    private static func decodeJpeg(_ data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else {
            return nil
        }
        let options: [CFString: Any] = [
            kCGImageSourceShouldCacheImmediately: true,
        ]
        return CGImageSourceCreateImageAtIndex(source, 0, options as CFDictionary)
    }
}

/// Hardware-composited CoreAnimation view for zero-disk direct LAN QuicVC MJPEG playback.
final class FotosEsp32CameraView: ExpoView {
    private let frameLayer: CALayer = {
        let l = CALayer()
        l.backgroundColor = UIColor.black.cgColor
        l.contentsGravity = .resizeAspect
        l.masksToBounds = true
        l.zPosition = 1
        return l
    }()

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = .black
        clipsToBounds = true
        layer.addSublayer(frameLayer)
    }

    func setObjectFit(_ fit: String?) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        frameLayer.contentsGravity = (fit == "cover") ? .resizeAspectFill : .resizeAspect
        CATransaction.commit()
    }

    func present(_ cgImage: CGImage?) {
        let apply = { [weak self] in
            guard let self else { return }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            if self.frameLayer.superlayer !== self.layer {
                self.layer.addSublayer(self.frameLayer)
            }
            self.frameLayer.frame = self.bounds
            self.frameLayer.contents = cgImage
            CATransaction.commit()
        }
        if Thread.isMainThread {
            apply()
        } else {
            DispatchQueue.main.async(execute: apply)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if frameLayer.superlayer !== layer {
            layer.addSublayer(frameLayer)
        }
        frameLayer.frame = bounds
        CATransaction.commit()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            Esp32LiveFrameSink.shared.attachView(self)
        } else {
            Esp32LiveFrameSink.shared.detachView(self)
        }
    }
}
