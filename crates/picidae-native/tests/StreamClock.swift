// 不启动应用、不申请权限、不访问窗口。验证供 Swift 回调与 Rust 样本消费共用的版本规则。
import Foundation

private final class Driver: @unchecked Sendable {
    private let lock = NSLock()
    private var ready: StreamLifecycle.Completion?
    private var count = 0
    let requested = DispatchSemaphore(value: 0)
    let stopping = DispatchSemaphore(value: 0)

    func start(_ complete: @escaping StreamLifecycle.Completion) {
        lock.lock()
        ready = complete
        lock.unlock()
        requested.signal()
    }

    func completeStart(_ code: Int32) {
        lock.lock()
        let callback = ready
        ready = nil
        lock.unlock()
        precondition(callback != nil)
        callback?(code)
    }

    func stop(_ complete: @escaping StreamLifecycle.Completion) {
        lock.lock()
        count += 1
        lock.unlock()
        complete(0)
        stopping.signal()
    }

    var attempts: Int {
        lock.lock()
        defer { lock.unlock() }
        return count
    }
}

@main
struct StreamClockChecks {
    static func main() {
        var clock = FrameClock()
        precondition(!clock.accept(0, pixels: true))
        precondition(!clock.accept(1, pixels: false))
        precondition(clock.accept(10, pixels: true))
        precondition(!clock.skipped && clock.content == 1)
        clock.consumed = clock.content
        precondition(!clock.accept(9, pixels: true))
        precondition(clock.tick == 10)
        precondition(clock.accept(12, pixels: false))
        precondition(clock.tick == 12 && clock.consumed == clock.content)
        precondition(clock.accept(14, pixels: true))
        precondition(!clock.skipped)
        // A → B → A 两次变化发生在消费之间，不能只用末帧判断稳定。
        precondition(clock.accept(15, pixels: true))
        precondition(clock.skipped)
        precondition(clock.accept(16, pixels: false) && clock.skipped)
        clock.consumed = clock.content
        precondition(!clock.skipped && clock.content == 3)

        let id = StreamIdentity(pid: 12, title: "A", id: 34)
        let initial = StreamBinding(identity: id, rect: CGRect(x: 100, y: 200, width: 400, height: 180), scale: 2)
        let shifted = CGRect(x: -400, y: 200, width: 400, height: 180)
        let moved = StreamBinding(identity: id, rect: shifted, scale: 2)
        let one = StreamBinding(identity: id, rect: shifted, scale: 1)
        precondition(initial.compare(moved, scaleChanged: false) == .same)
        precondition(initial.compare(one, scaleChanged: false) == .rescale)
        precondition(one.compare(initial, scaleChanged: false) == .rescale)
        precondition(initial.compare(initial, scaleChanged: true) == .rescale)
        let resize = StreamBinding(identity: id, rect: shifted.insetBy(dx: 8, dy: 8), scale: 2)
        precondition(initial.compare(resize, scaleChanged: false) == .resize)
        for other in [StreamIdentity(pid: 13, title: "A", id: 34), StreamIdentity(pid: 12, title: "B", id: 34),
                      StreamIdentity(pid: 12, title: "A", id: 35)] {
            let replacement = StreamBinding(identity: other, rect: shifted, scale: 1)
            precondition(initial.compare(replacement, scaleChanged: true) == .reject)
        }

        // 启动前中止不能再发出任何系统请求。
        let cancelled = StreamLifecycle()
        precondition(!cancelled.stop { _ in preconditionFailure() }.requested)
        precondition(cancelled.start { _ in preconditionFailure() }.0 == 9)
        let declined = StreamLifecycle()
        precondition(declined.start { $0(-3817) }.0 == -3817)
        precondition(declined.stop { _ in preconditionFailure() }.startCode == -3817)
        precondition(declined.start { _ in preconditionFailure() }.0 == 9)

        for timedOut in [false, true] {
            let cycle = StreamLifecycle()
            let driver = Driver()
            let released = DispatchSemaphore(value: 0)
            DispatchQueue.global().async {
                precondition(cycle.start(driver.start).0 == 9)
                released.signal()
            }
            precondition(driver.requested.wait(timeout: .now() + 2) == .success)
            if !timedOut {
                DispatchQueue.global().async {
                    // 若 close 持有锁等待回调，start 将不能被唤醒。
                    precondition(released.wait(timeout: .now() + 2) == .success)
                    driver.completeStart(0)
                }
            }
            let result = cycle.stop(timeout: timedOut ? 0.01 : 1, driver.stop)
            precondition(result.requested)
            if timedOut {
                precondition(released.wait(timeout: .now() + 1) == .success)
                precondition(result.startCode == 6 && result.stopCode == 6 && result.callbackNs == nil)
                precondition(driver.attempts == 0)
                driver.completeStart(0)
            } else {
                precondition(result.startCode == 0 && result.stopCode == 0 && result.callbackNs != nil)
            }
            precondition(driver.stopping.wait(timeout: .now() + 1) == .success)
            precondition(cycle.stop(driver.stop).stopCode == result.stopCode)
            precondition(driver.attempts == 1)
        }
        let active = StreamLifecycle()
        precondition(active.start { $0(0) }.0 == 0)
        let failed = active.stop { $0(-3808) }
        precondition(failed.stopCode == -3808)
        precondition(active.stop { _ in preconditionFailure() }.stopCode == -3808)
        // 停流函数自身阻塞时，调用方仍应按时返回，迟到成功不能追改判定。
        let slow = StreamLifecycle()
        let latch = DispatchSemaphore(value: 0)
        let finished = DispatchSemaphore(value: 0)
        precondition(slow.start { $0(0) }.0 == 0)
        let status = slow.stop(timeout: 0.01) { done in
            precondition(latch.wait(timeout: .now() + 1) == .success)
            done(0)
            finished.signal()
        }
        precondition(status.stopCode == 6)
        latch.signal()
        precondition(finished.wait(timeout: .now() + 1) == .success)
        precondition(slow.stop { _ in preconditionFailure() }.stopCode == 6)
    }
}
