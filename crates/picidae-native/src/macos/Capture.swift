// 公开单窗口流。每个 worker 只绑定一个窗口，系统回调不持有 Rust 缓冲区。
import Foundation
import ScreenCaptureKit
import CoreMedia
import CoreVideo

@_cdecl("picidae_capture_ready")
func captureReady() -> Int32 {
    if #available(macOS 14.2, *) { return CGPreflightScreenCaptureAccess() ? 1 : 0 }
    return -1
}

private final class Slot<T>: @unchecked Sendable {
    private let done = DispatchSemaphore(value: 0)
    private var value: T?
    func finish(_ result: T) {
        value = result
        done.signal()
    }
    func wait(_ timeout: Int) -> T? {
        done.wait(timeout: .now() + .milliseconds(timeout)) == .success ? value : nil
    }
}

// 不能把 idle 当作一张新图；未消费的内容帧被覆盖时，旧决策必须失效。
struct FrameClock {
    var content: UInt64 = 0
    var consumed: UInt64 = 0
    var tick: UInt64 = 0
    var skipped: Bool { content > consumed + 1 }
    mutating func accept(_ stamp: UInt64, pixels: Bool) -> Bool {
        guard stamp > 0, stamp >= tick, pixels || content > 0 else { return false }
        tick = stamp
        if pixels { content += 1 }
        return true
    }
}

@available(macOS 14.2, *)
private final class WindowFeed: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let pid: Int32
    let title: String
    let windowID: CGWindowID
    let points: CGSize
    let scale: CGFloat
    let width: Int
    let height: Int
    private let condition = NSCondition()
    private var clock = FrameClock()
    private var latest: CVPixelBuffer?
    private var error: Int32 = 0
    private var active = true
    private var scaleMatches = true
    private var idle = 0
    private var duplicates = 0
    private var polls = 0
    private var copies = 0
    private var skips = 0
    private var checks = 0
    private let startNs = DispatchTime.now().uptimeNanoseconds
    private var stream: SCStream!
    private let queue = DispatchQueue(label: "picidae.window.frames", qos: .userInitiated)

    init?(window: SCWindow, pid: Int32, title: String, filter: SCContentFilter) {
        let size = filter.contentRect.size
        let factor = CGFloat(filter.pointPixelScale)
        guard factor.isFinite, (1...4).contains(factor),
              let w = Int(exactly: (size.width * factor).rounded(.up)),
              let h = Int(exactly: (size.height * factor).rounded(.up)),
              w > 0, h > 0, w <= 16384, h <= 16384, w * h <= 16777216 else { return nil }
        self.pid = pid
        self.title = title
        windowID = window.windowID
        points = size
        scale = factor
        width = w
        height = h
        super.init()
        let config = SCStreamConfiguration()
        config.width = w
        config.height = h
        config.minimumFrameInterval = CMTime(value: 1, timescale: 20)
        config.queueDepth = 3
        config.showsCursor = false
        config.capturesAudio = false
        if #available(macOS 15, *) { config.captureMicrophone = false }
        config.ignoreShadowsSingleWindow = true
        config.ignoreGlobalClipSingleWindow = true
        config.includeChildWindows = false
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.colorSpaceName = CGColorSpace.sRGB
        stream = SCStream(filter: filter, configuration: config, delegate: self)
    }

    func start() -> Int32 {
        let started = Slot<Int32>()
        do {
            try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        } catch { return Int32((error as NSError).code) }
        stream.startCapture { error in started.finish(Int32((error as NSError?)?.code ?? 0)) }
        return started.wait(2000) ?? 6
    }

    // 完整帧也可能逐字节相同。只合并完全相同的像素，任何变化仍交给 ChangeGate。
    private func identical(_ next: CVPixelBuffer) -> Bool {
        guard let old = latest, CVPixelBufferLockBaseAddress(old, .readOnly) == kCVReturnSuccess else { return false }
        defer { CVPixelBufferUnlockBaseAddress(old, .readOnly) }
        guard CVPixelBufferLockBaseAddress(next, .readOnly) == kCVReturnSuccess else { return false }
        defer { CVPixelBufferUnlockBaseAddress(next, .readOnly) }
        guard let a = CVPixelBufferGetBaseAddress(old), let b = CVPixelBufferGetBaseAddress(next) else { return false }
        let s1 = CVPixelBufferGetBytesPerRow(old), s2 = CVPixelBufferGetBytesPerRow(next)
        for y in 0..<height {
            if memcmp(a.advanced(by: y * s1), b.advanced(by: y * s2), width * 4) != 0 { return false }
        }
        return true
    }

    private func fail(_ code: Int32) {
        condition.lock()
        if active && error == 0 { error = code }
        latest = nil
        condition.broadcast()
        condition.unlock()
    }

    func stream(_ stream: SCStream, didStopWithError failure: Error) {
        fail(Int32((failure as NSError).code))
    }

    func streamDidBecomeInactive(_ stream: SCStream) { fail(9) }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                          as? [[SCStreamFrameInfo: Any]])?.first,
              let code = info[.status] as? Int, let status = SCFrameStatus(rawValue: code) else { return fail(7) }
        let stamp = (info[.displayTime] as? NSNumber)?.uint64Value ?? 0
        switch status {
        case .started, .complete:
            guard CMSampleBufferDataIsReady(sample), let pixels = sample.imageBuffer,
                  CVPixelBufferGetPixelFormatType(pixels) == kCVPixelFormatType_32BGRA,
                  CVPixelBufferGetWidth(pixels) == width, CVPixelBufferGetHeight(pixels) == height,
                  CVPixelBufferGetBytesPerRow(pixels) >= width * 4 else { return fail(7) }
            condition.lock()
            defer { condition.unlock() }
            guard active, error == 0 else { return }
            let actualScale = (info[.scaleFactor] as? NSNumber)?.doubleValue
            let same = identical(pixels)
            guard clock.accept(stamp, pixels: !same) else { return }
            scaleMatches = actualScale == nil || actualScale == Double(scale)
            if same { duplicates += 1 } else { latest = pixels }
            condition.broadcast()
        case .idle:
            condition.lock()
            defer { condition.unlock() }
            guard active, error == 0 else { return }
            idle += 1
            if clock.accept(stamp, pixels: false) { condition.broadcast() }
        default:
            fail(9)
        }
    }

    // CG 只查询绑定窗口的元数据。重用流时重新校验归属、可见性和桌面几何。
    func validate(_ rect: CGRect) -> Int32 {
        guard let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, windowID) as? [[String: Any]],
              rows.count == 1, let row = rows.first,
              row[kCGWindowNumber as String] as? UInt32 == windowID,
              row[kCGWindowOwnerPID as String] as? Int32 == pid,
              row[kCGWindowLayer as String] as? Int == 0,
              row[kCGWindowIsOnscreen as String] as? Bool == true,
              let bounds = row[kCGWindowBounds as String] as? NSDictionary,
              let frame = CGRect(dictionaryRepresentation: bounds)
        else { return 3 }
        if let name = row[kCGWindowName as String] as? String, name != title { return 3 }
        return frame == rect ? 0 : 4
    }

    func read(poll: Bool, size: UnsafeMutablePointer<UInt32>, bytes: UnsafeMutablePointer<UnsafeMutableRawPointer?>) -> Int32 {
        let barrier = mach_absolute_time()
        let deadline = Date().addingTimeInterval(1.0)
        condition.lock()
        if poll { polls += 1 } else { checks += 1 }
        // 周期轮询不等待、不拷贝旧帧。准备、提交和慢 AX 查询后必须有新的系统帧证据。
        while !poll && active && error == 0 && (latest == nil || clock.tick < barrier) {
            if !condition.wait(until: deadline) { break }
        }
        if !active || error != 0 {
            let status = error
            condition.unlock()
            return status == 0 ? 9 : status
        }
        if !scaleMatches {
            condition.unlock()
            return 4
        }
        if poll && clock.content == clock.consumed {
            condition.unlock()
            return 8
        }
        guard let image = latest, poll || clock.tick >= barrier else {
            condition.unlock()
            return 6
        }
        if clock.skipped { skips += 1 }
        size[2] = clock.skipped ? 1 : 0
        clock.consumed = clock.content
        copies += 1
        condition.unlock()

        guard CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { return 7 }
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
        guard let src = CVPixelBufferGetBaseAddress(image), let dst = malloc(width * height * 4) else { return 7 }
        let stride = CVPixelBufferGetBytesPerRow(image)
        for y in 0..<height {
            memcpy(dst.advanced(by: y * width * 4), src.advanced(by: y * stride), width * 4)
        }
        size[0] = UInt32(width)
        size[1] = UInt32(height)
        bytes.pointee = dst
        return 0
    }

    func current() -> Bool {
        condition.lock()
        defer { condition.unlock() }
        return active && error == 0 && scaleMatches && latest != nil && clock.content == clock.consumed
    }

    func failure() -> Int32 {
        condition.lock()
        defer { condition.unlock() }
        return error
    }

    func stop(reason: String) -> Bool {
        condition.lock()
        active = false
        latest = nil
        condition.broadcast()
        var record: [String: Any] = [
            "event":"stop", "windowId": windowID, "startedNs": String(startNs), "reason":reason,
            "contentFrames":clock.content, "duplicates":duplicates, "idle":idle, "polls":polls, "checks":checks,
            "copies":copies, "skippedReads":skips, "error":error
        ]
        condition.unlock()
        let stopped = Slot<Int32>()
        stream.stopCapture { error in stopped.finish(Int32((error as NSError?)?.code ?? 0)) }
        let status = stopped.wait(500) ?? 6
        try? stream.removeStreamOutput(self, type: .screen)
        record["stopCode"] = status
        StreamHost.shared.log(record)
        return status == 0
    }
}

// 一个 worker 只有一个绑定窗口。中止线程也能唤醒等帧者，停止后的迟到回调不再发布图像。
@available(macOS 14.2, *)
private final class StreamHost: @unchecked Sendable {
    static let shared = StreamHost()
    private let lock = NSLock()
    private var feed: WindowFeed?
    private var ended = false
    private let audit: FileHandle? = {
        guard let path = ProcessInfo.processInfo.environment["PICIDAE_STREAM_AUDIT"] else { return nil }
        let fd = open(path, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0o600)
        return fd < 0 ? nil : FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }()

    func log(_ fields: [String: Any]) {
        guard let audit else { return }
        var row = fields
        row["atNs"] = String(DispatchTime.now().uptimeNanoseconds)
        if var data = try? JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]) {
            data.append(10)
            try? audit.write(contentsOf: data)
        }
    }

    func close(terminal: Bool) -> Bool {
        // 启流可能正在等系统回调。中止已经发布，清理不能无限等待初始化锁。
        guard lock.lock(before: Date().addingTimeInterval(0.5)) else { return false }
        defer { lock.unlock() }
        ended = ended || terminal
        guard let old = feed else { return true }
        feed = nil
        if old.failure() != 0 { ended = true }
        return old.stop(reason: terminal ? "end" : "idle")
    }

    func current() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return feed?.current() == true
    }

    func bind(pid: Int32, title: String, rect: CGRect, id: UInt32) -> (WindowFeed?, Int32) {
        lock.lock()
        defer { lock.unlock() }
        guard !ended else { return (nil,9) }
        if let old = feed {
            guard old.pid == pid, old.title == title, old.windowID == id else { return (nil,3) }
            let issue = old.failure()
            if issue != 0 { return (nil, issue) }
            if old.points == rect.size { return (old,0) }
            feed = nil
            guard old.stop(reason:"resize") else { return (nil,9) }
        }
        guard captureReady() == 1 else { return (nil,1) }
        guard !CGDisplayBounds(CGMainDisplayID()).isEmpty else { return (nil,2) }
        let result = Slot<(SCShareableContent?,Int32)>()
        SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, error in
            result.finish((content, Int32((error as NSError?)?.code ?? 0)))
        }
        guard let (content,code) = result.wait(2000) else { return (nil,2) }
        guard let content else { return (nil,code == 0 ? 2 : code) }
        let matches = content.windows.filter {
            $0.owningApplication?.processID == pid && $0.title == title && $0.windowLayer == 0
        }
        guard matches.count == 1, let window = matches.first, window.isOnScreen,
              window.windowID != 0, id == 0 || window.windowID == id else { return (nil,3) }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        guard window.frame == rect, filter.contentRect.size == rect.size else { return (nil,4) }
        guard let next = WindowFeed(window: window, pid: pid, title: title, filter: filter) else { return (nil,5) }
        let status = next.start()
        log(["event":"start", "windowId":window.windowID, "width":next.width, "height":next.height,
             "scale":next.scale, "code":status])
        if status != 0 {
            _ = next.stop(reason:"failedStart")
            return (nil,status)
        }
        feed = next
        return (next,0)
    }
}

@_cdecl("picidae_stream_close")
func closeStream(_ terminal: Int32) -> Int32 {
    guard #available(macOS 14.2, *) else { return 0 }
    return StreamHost.shared.close(terminal: terminal != 0) ? 0 : 9
}

@_cdecl("picidae_stream_current")
func currentStream() -> Int32 {
    guard #available(macOS 14.2, *) else { return 0 }
    return StreamHost.shared.current() ? 1 : 0
}

@_cdecl("picidae_capture")
func capture(_ pid: Int32, _ title: UnsafePointer<CChar>, _ rect: UnsafePointer<Int32>,
             _ windowID: UnsafeMutablePointer<UInt32>, _ size: UnsafeMutablePointer<UInt32>,
             _ bytes: UnsafeMutablePointer<UnsafeMutableRawPointer?>, _ poll: Int32) -> Int32 {
    guard #available(macOS 14.2, *) else { return 1 }
    return autoreleasepool {
        let expected = CGRect(x: Int(rect[0]), y: Int(rect[1]), width: Int(rect[2]), height: Int(rect[3]))
        let (feed,code) = StreamHost.shared.bind(pid:pid,title:String(cString:title),rect:expected,id:windowID.pointee)
        guard let feed else { return code }
        if poll == 0 {
            let status = feed.validate(expected)
            if status != 0 { return status }
        }
        windowID.pointee = feed.windowID
        return feed.read(poll:poll != 0,size:size,bytes:bytes)
    }
}
