// 不启动应用、不申请权限、不访问窗口。验证供 Swift 回调与 Rust 样本消费共用的版本规则。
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
    }
}
