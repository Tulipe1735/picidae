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
    private let lock = NSLock()
    private var value: T?
    func finish(_ result: T) {
        lock.lock()
        defer { lock.unlock() }
        guard value == nil else { return }
        value = result
        done.signal()
    }
    func wait(_ timeout: Int) -> T? {
        done.wait(timeout: .now() + .milliseconds(timeout)) == .success ? value : nil
    }
}

// 按确认过的 PID、标题和窗口号锁定，空闲停流和重建都不能重选同名窗口。
struct StreamIdentity: Equatable {
    let pid: Int32
    let title: String
    let id: UInt32
}

struct StreamBinding {
    let identity: StreamIdentity
    let rect: CGRect
    let scale: CGFloat

    enum Change { case same, resize, rescale, reject }
    func compare(_ next: Self, scaleChanged: Bool) -> Change {
        guard identity == next.identity, identity.id != 0 else { return .reject }
        if scaleChanged || scale != next.scale { return .rescale }
        return rect.size == next.rect.size ? .same : .resize
    }
}

// 先锁存终止意图，再调系统 API。启动尚未返回时，由迟到的成功回调负责停流。
final class StreamLifecycle: @unchecked Sendable {
    typealias Completion = @Sendable (Int32) -> Void
    typealias Operation = @Sendable (@escaping Completion) -> Void
    struct Status {
        let requested: Bool
        let startCode: Int32
        let callbackNs: UInt64?
        let stopCode: Int32
    }
    private let condition = NSCondition()
    private var requested = false
    private var closing = false
    private var startCode: Int32?
    private var callbackNs: UInt64?
    private var stopCode: Int32?
    private var deferredStop: Operation?

    // 系统调用即使同步阻塞，关流者也只等约定的期限。
    private func issueStop(_ end: @escaping Operation) {
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            end { [self] in didStop($0) }
        }
    }

    private func didStart(_ code: Int32) {
        let at = DispatchTime.now().uptimeNanoseconds
        condition.lock()
        guard startCode == nil else { condition.unlock(); return }
        startCode = code
        callbackNs = at
        let stop = deferredStop
        deferredStop = nil
        if closing && code != 0 && stopCode == nil { stopCode = 0 }
        condition.broadcast()
        condition.unlock()
        if code == 0, let stop { issueStop(stop) }
    }

    private func didStop(_ code: Int32) {
        condition.lock()
        if stopCode == nil { stopCode = code }
        condition.broadcast()
        condition.unlock()
    }

    func start(_ begin: Operation) -> (Int32, UInt64?) {
        condition.lock()
        guard !closing && !requested else { condition.unlock(); return (9, nil) }
        requested = true
        condition.unlock()
        begin { [self] in didStart($0) }
        let deadline = Date().addingTimeInterval(2)
        condition.lock()
        defer { condition.unlock() }
        while startCode == nil && !closing {
            if !condition.wait(until: deadline) { break }
        }
        return (closing ? 9 : (startCode ?? 6), callbackNs)
    }

    func stop(timeout: TimeInterval = 0.5, _ end: @escaping Operation) -> Status {
        let deadline = Date().addingTimeInterval(timeout)
        condition.lock()
        if !closing {
            closing = true
            condition.broadcast()
            if !requested { stopCode = 0 }
            else if startCode == nil { deferredStop = end }
            else if startCode != 0 { stopCode = 0 }
            else {
                condition.unlock()
                issueStop(end)
                condition.lock()
            }
        }
        defer { condition.unlock() }
        while stopCode == nil {
            if !condition.wait(until: deadline) { break }
        }
        if stopCode == nil { stopCode = 6 }
        return Status(requested: requested, startCode: startCode ?? 6, callbackNs: callbackNs, stopCode: stopCode ?? 6)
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
    private let lifecycle = StreamLifecycle()
    private let auditLock = NSLock()
    private var loggedStart = false
    private var loggedStop = false
    private var replaced = false
    private let queue = DispatchQueue(label: "picidae.window.frames", qos: .userInitiated)

    init?(window: SCWindow, pid: Int32, title: String, filter: SCContentFilter, replaced: Bool) {
        let size = filter.contentRect.size
        let factor = CGFloat(filter.pointPixelScale)
        guard factor.isFinite, (1...4).contains(factor),
              let w = Int(exactly: (size.width * factor).rounded(.up)),
              let h = Int(exactly: (size.height * factor).rounded(.up)),
              w > 0, h > 0, w <= 16384, h <= 16384, w * h <= 16777216 else { return nil }
        self.pid = pid
        self.title = title
        self.replaced = replaced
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
        let marker = ProcessInfo.processInfo.environment["PICIDAE_STREAM_START_MARKER"]
        let (status, callback) = lifecycle.start { [self] complete in
            do {
                try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            } catch { return complete(Int32((error as NSError).code)) }
            stream.startCapture { error in complete(Int32((error as NSError?)?.code ?? 0)) }
            if let marker, marker.hasPrefix("/") {
                let now = DispatchTime.now().uptimeNanoseconds
                let fd = open(marker, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0o600)
                if fd >= 0 {
                    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
                    try? handle.write(contentsOf: Data((String(now) + "\n").utf8))
                }
            }
        }
        if status != 9 { logStart(status, callback) }
        return status
    }

    private func logStart(_ code: Int32, _ callback: UInt64?) {
        auditLock.lock()
        defer { auditLock.unlock() }
        guard !loggedStart else { return }
        loggedStart = true
        StreamHost.shared.log(["event":"start", "windowId":windowID, "width":width, "height":height,
                               "scale":scale, "code":code, "startedCallbackNs":callback.map(String.init) as Any? ?? NSNull()])
    }

    // 完整帧也可能逐字节相同。只合并完全相同的像素，任何变化仍交给 ChangeGate。
    private func identical(_ next: CVPixelBuffer, previous: CVPixelBuffer?) -> Bool {
        guard let old = previous, CVPixelBufferLockBaseAddress(old, .readOnly) == kCVReturnSuccess else { return false }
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
        // 主动停流的普通晚到通知可丢弃。用户或系统明确终止时，整个会话禁止重启。
        let terminal = [-3801, -3817, -3821].contains(code)
        if terminal { StreamHost.shared.invalidate(code) }
        condition.lock()
        if (active || terminal) && error == 0 { error = code }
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
            // 回调队列串行，锁内只取引用。不得让 IOSurface 同步阻塞取消线程。
            condition.lock()
            let previous = latest
            condition.unlock()
            let same = identical(pixels, previous: previous)
            condition.lock()
            defer { condition.unlock() }
            guard active, error == 0 else { return }
            let actualScale = (info[.scaleFactor] as? NSNumber)?.doubleValue
            guard clock.accept(stamp, pixels: !same) else { return }
            if let actualScale, actualScale != Double(scale) { scaleMatches = false }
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
        while !poll && active && error == 0 && scaleMatches && (latest == nil || clock.tick < barrier) {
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
        size[2] = clock.skipped || replaced ? 1 : 0
        replaced = false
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

    func scaleChanged() -> Bool {
        condition.lock()
        defer { condition.unlock() }
        return !scaleMatches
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
        let status = lifecycle.stop { [self] complete in
            stream.stopCapture { [self] error in
                try? stream.removeStreamOutput(self, type: .screen)
                complete(Int32((error as NSError?)?.code ?? 0))
            }
        }
        guard status.requested else { return true }
        logStart(status.startCode, status.callbackNs)
        auditLock.lock()
        defer { auditLock.unlock() }
        guard !loggedStop else { return status.stopCode == 0 }
        loggedStop = true
        record["error"] = failure()
        record["stopCode"] = status.stopCode
        StreamHost.shared.log(record)
        return status.stopCode == 0
    }
}

// 一个 worker 只有一个绑定窗口。中止线程也能唤醒等帧者，停止后的迟到回调不再发布图像。
@available(macOS 14.2, *)
private final class StreamHost: @unchecked Sendable {
    static let shared = StreamHost()
    private let lock = NSLock()
    private var feed: WindowFeed?
    private var binding: StreamBinding?
    private var inventory: Slot<(SCShareableContent?,Int32)>?
    private var ended: Int32 = 0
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

    func invalidate(_ code: Int32) {
        lock.lock()
        ended = code
        let pending = inventory
        lock.unlock()
        pending?.finish((nil, code))
    }

    func close(terminal: Bool) -> Bool {
        lock.lock()
        if terminal && ended == 0 { ended = 9 }
        let pending = inventory
        let old = feed
        lock.unlock()
        pending?.finish((nil,9))
        guard let old else { return true }
        let ok = old.stop(reason: terminal ? "end" : "idle")
        let error = old.failure()
        lock.lock()
        if feed === old { feed = nil }
        if ended == 0 && (!ok || error != 0) { ended = error != 0 ? error : 9 }
        lock.unlock()
        return ok
    }

    func current() -> Bool {
        lock.lock()
        let current = ended == 0 ? feed : nil
        lock.unlock()
        return current?.current() == true
    }

    func bind(pid: Int32, title: String, rect: CGRect, id: UInt32, poll: Bool) -> (WindowFeed?, Int32) {
        // 只有 Rust 工作线程会发起绑定，中止线程可以随时锁存终止并唤醒等待者。
        lock.lock()
        guard ended == 0 else { let status = ended; lock.unlock(); return (nil,status) }
        let old = feed
        let known = binding
        lock.unlock()
        if let known {
            guard known.identity.pid == pid, known.identity.title == title,
                  id == 0 || known.identity.id == id else { return (nil,3) }
            if let old {
                let issue = old.failure()
                if issue != 0 { return (nil,issue) }
                // 窗口原点变化可能跨屏。即使点尺寸相同，也需重新确认过滤器的像素比例。
                if known.rect == rect && !old.scaleChanged() { return (old,0) }
                if poll { return (nil,4) }
            }
        }
        guard captureReady() == 1 else { return (nil,1) }
        guard !CGDisplayBounds(CGMainDisplayID()).isEmpty else { return (nil,2) }
        let result = Slot<(SCShareableContent?,Int32)>()
        lock.lock()
        guard ended == 0 else { let status = ended; lock.unlock(); return (nil,status) }
        inventory = result
        lock.unlock()
        SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, error in
            result.finish((content, Int32((error as NSError?)?.code ?? 0)))
        }
        let response = result.wait(2000)
        lock.lock()
        inventory = nil
        let stopped = ended
        lock.unlock()
        guard stopped == 0 else { return (nil,stopped) }
        guard let (content,code) = response else { return (nil,2) }
        guard let content else { return (nil,code == 0 ? 2 : code) }
        let matches = content.windows.filter {
            $0.owningApplication?.processID == pid && $0.title == title && $0.windowLayer == 0
        }
        guard matches.count == 1, let window = matches.first, window.isOnScreen,
              window.windowID != 0, id == 0 || window.windowID == id else { return (nil,3) }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        guard window.frame == rect, filter.contentRect.size == rect.size else { return (nil,4) }
        let identity = StreamIdentity(pid:pid, title:title, id:window.windowID)
        let candidate = StreamBinding(identity:identity, rect:rect, scale:CGFloat(filter.pointPixelScale))
        if let known {
            let change = known.compare(candidate, scaleChanged:old?.scaleChanged() == true)
            if change == .reject { return (nil,3) }
            if let old {
                if old.failure() != 0 { return (nil,old.failure()) }
                if change == .same {
                    lock.lock()
                    defer { lock.unlock() }
                    guard ended == 0 && feed === old else { return (nil,9) }
                    binding = candidate
                    return (old,0)
                }
                guard old.stop(reason:change == .resize ? "resize" : "scale") else {
                    invalidate(9)
                    return (nil,9)
                }
                if old.failure() != 0 { return (nil,old.failure()) }
            }
        }
        guard let next = WindowFeed(window:window, pid:pid, title:title, filter:filter, replaced:old != nil)
        else { return (nil,5) }
        // 先发布可取消的实例，再启动；系统回调或等待均不得持有宿主锁。
        lock.lock()
        guard ended == 0 && feed === old else { lock.unlock(); return (nil,9) }
        feed = next
        binding = candidate
        lock.unlock()
        let status = next.start()
        if status != 0 {
            _ = next.stop(reason:"failedStart")
            invalidate(status)
            return (nil,status)
        }
        lock.lock()
        defer { lock.unlock() }
        guard ended == 0 && feed === next else { return (nil,9) }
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
        let (feed,code) = StreamHost.shared.bind(pid:pid,title:String(cString:title),rect:expected,id:windowID.pointee,poll:poll != 0)
        guard let feed else { return code }
        windowID.pointee = feed.windowID
        if poll == 0 {
            let status = feed.validate(expected)
            if status != 0 { return status }
        }
        return feed.read(poll:poll != 0,size:size,bytes:bytes)
    }
}
