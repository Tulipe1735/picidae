// 单独编译的探针只能向自身发固定的合成事件。没有外部 PID、剪贴板或全局输入接口。
import AppKit
import Darwin

@MainActor
enum EventLab {
    static func probe(window: NSWindow, keyboard: Bool, inspectSymbols: Bool) -> [String: Any] {
        var result: [String: Any] = [
            "target": window.title, "windowId": window.windowNumber, "kind": keyboard ? "key" : "click",
            "posted": [String](), "recipient": "self", "privateDelivery": false
        ]
        if inspectSymbols {
            result["skyLight"] = symbols()
        }
        guard window.title == "Picidae A", window.isVisible, !window.isMiniaturized, !NSApp.isActive,
              NSApp.windows.contains(where: { $0.title == "Picidae B" && $0.isVisible }),
              CGPreflightPostEventAccess() else { return result }
        let pair: [CGEvent?]
        if keyboard {
            pair = [true, false].map { CGEvent(keyboardEventSource: nil, virtualKey: 7, keyDown: $0) }
        } else {
            let origin = window.convertPoint(toScreen: NSPoint(x: 70, y: 36))
            let point = CGPoint(x: origin.x, y: CGDisplayBounds(CGMainDisplayID()).height - origin.y)
            pair = [CGEventType.leftMouseDown, .leftMouseUp].map { type in
                let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)
                event?.setIntegerValueField(.mouseEventClickState, value: 1)
                event?.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(window.windowNumber))
                event?.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(window.windowNumber))
                return event
            }
        }
        guard let down = pair[0], let up = pair[1], !NSApp.isActive else { return result }
        var attempts: [String] = []
        for event in [down, up] {
            event.flags = []
            attempts.append(String(DispatchTime.now().uptimeNanoseconds))
            event.postToPid(getpid())
        }
        result["posted"] = attempts
        return result
    }

    // 仅清点符号，不调用或依赖其未公开的 ABI。
    private static func symbols() -> [String: Bool] {
        guard let library = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY | RTLD_LOCAL)
        else { return [:] }
        defer { dlclose(library) }
        let names = ["SLEventPostToPid", "CGEventSetWindowLocation", "SLEventSetIntegerValueField"]
        return Dictionary(uniqueKeysWithValues: names.map { ($0, dlsym(library, $0) != nil) })
    }
}
