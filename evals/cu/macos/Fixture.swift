import AppKit
import SwiftUI

private typealias Record = [String: Any]

private func uptime() -> String { String(DispatchTime.now().uptimeNanoseconds) }

@MainActor
private func makeWindow(_ title: String, right: Bool = false, lower: Bool = false) -> NSWindow {
    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1024, height: 768)
    let frame = NSRect(x: (right ? screen.midX : screen.minX) + 16,
                       y: screen.maxY - (lower ? 412 : 206),
                       width: min(400, screen.width / 2 - 32), height: 154)
    let window = NSWindow(contentRect: frame, styleMask: [.titled, .closable],
                          backing: .buffered, defer: false)
    window.title = title
    window.isReleasedWhenClosed = false
    return window
}

@MainActor
private protocol TargetDocument: AnyObject {
    var window: NSWindow { get }
    func focusField()
    func close()
    func state() -> Record
}

@MainActor
private final class Document: NSObject, NSTextFieldDelegate, TargetDocument {
    let window: NSWindow
    let field = NSTextField(string: "")
    private let result = NSTextField(labelWithString: "Waiting")
    private var previews = 0
    private var closedAt: String?
    private let originalNumber: Int
    private var lastText = ""
    private var changes: [Record] = []

    init(_ name: String) {
        window = makeWindow("Picidae " + name, lower: name == "B")
        originalNumber = window.windowNumber
        super.init()
        let content = window.contentView!
        let label = NSTextField(labelWithString: "Title")
        label.frame = NSRect(x: 20, y: 111, width: 100, height: 20)
        field.frame = NSRect(x: 20, y: 74, width: content.bounds.width - 40, height: 26)
        field.setAccessibilityLabel("Title")
        field.setAccessibilityTitle("Title")
        field.delegate = self
        let button = NSButton(title: "Preview", target: self, action: #selector(preview))
        button.setAccessibilityLabel("Preview")
        button.setAccessibilityTitle("Preview")
        button.frame = NSRect(x: 14, y: 19, width: 112, height: 34)
        result.frame = NSRect(x: 138, y: 26, width: content.bounds.width - 154, height: 20)
        result.setAccessibilityValue(result.stringValue)
        for view in [label, field, button, result] { content.addSubview(view) }
        window.initialFirstResponder = field
    }

    func focusField() { window.makeFirstResponder(field) }

    // AX 写值不一定产生编辑通知，读状态和预览时也核对实际值。
    private func observeText(_ source: String) -> String {
        let text = field.stringValue
        if lastText != text {
            lastText = text
            changes.append(["kind": "text", "source": source, "atNs": uptime(), "length": text.count])
        }
        return text
    }

    func controlTextDidChange(_ notification: Notification) {
        _ = observeText("notification")
    }

    @objc private func preview() {
        let text = observeText("preview")
        previews += 1
        changes.append(["kind": "preview", "atNs": uptime(), "length": text.count])
        result.stringValue = "Ready " + text
        result.setAccessibilityValue(result.stringValue)
    }

    func close() {
        closedAt = uptime()
        window.close()
    }

    func state() -> Record {
        let text = observeText("status")
        let editor = field.currentEditor()
        let focused = window.firstResponder === field || (editor != nil && window.firstResponder === editor)
        return ["title": window.title, "windowId": originalNumber, "text": text,
                "closedAt": closedAt as Any? ?? NSNull(), "visible": window.isVisible,
                "firstResponder": focused, "previews": previews, "status": result.stringValue,
                "changes": changes]
    }
}

// 每个文档独立保存 SwiftUI 绑定值，避免用 AX 回读结果替代实际业务状态。
@MainActor
@Observable
private final class SwiftForm {
    var text = "" {
        didSet {
            guard oldValue != text else { return }
            changes.append(["kind": "text", "source": "binding", "atNs": uptime(), "length": text.count])
        }
    }
    var status = "Waiting"
    var focusRequest = 0
    @ObservationIgnored private(set) var previews = 0
    @ObservationIgnored private(set) var changes: [Record] = []

    func preview() {
        previews += 1
        changes.append(["kind": "preview", "atNs": uptime(), "length": text.count])
        status = "Ready " + text
    }
}

private struct SwiftFormView: View {
    @Bindable var form: SwiftForm
    @FocusState private var editing: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            TextField("Title", text: $form.text)
                .textFieldStyle(.roundedBorder)
                .accessibilityLabel("Title")
                .accessibilityIdentifier("Title")
                .focused($editing)
                .onChange(of: form.focusRequest, initial: true) {
                    if form.focusRequest > 0 { editing = true }
                }
            HStack(spacing: 18) {
                Button("Preview", action: form.preview)
                    .accessibilityIdentifier("Preview")
                Text(form.status)
                    .accessibilityIdentifier("Status")
                    .accessibilityValue(Text(form.status))
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

@MainActor
private final class SwiftDocument: TargetDocument {
    let window: NSWindow
    private let form = SwiftForm()
    private let originalNumber: Int
    private var closedAt: String?

    init(_ name: String) {
        window = makeWindow("Picidae " + name, lower: name == "B")
        originalNumber = window.windowNumber
        window.contentView = NSHostingView(rootView: SwiftFormView(form: form))
    }

    func focusField() { form.focusRequest += 1 }

    func close() {
        closedAt = uptime()
        window.close()
    }

    func state() -> Record {
        // 标题是此窗口唯一的可编辑控件。以真实编辑器为准，不能把聚焦请求当作成功。
        let editor = window.firstResponder as? NSTextView
        let focused = editor?.window === window && editor?.isEditable == true
        return ["title": window.title, "windowId": originalNumber, "text": form.text,
                "closedAt": closedAt as Any? ?? NSNull(), "visible": window.isVisible,
                "firstResponder": focused, "previews": form.previews, "status": form.status,
                "changes": form.changes]
    }
}

// 仅观察焦点，输入和文本编辑仍走 NSTextView 的标准响应链。
@MainActor
private final class Editor: NSTextView {
    private var events: [Record] = []
    private var losses = 0

    override func becomeFirstResponder() -> Bool {
        guard super.becomeFirstResponder() else { return false }
        events.append(["event": "gain", "atNs": uptime()])
        return true
    }

    override func resignFirstResponder() -> Bool {
        guard super.resignFirstResponder() else { return false }
        losses += 1
        events.append(["event": "loss", "atNs": uptime()])
        return true
    }

    var evidence: Record { ["editorFocusLosses": losses, "editorFocusEvents": events] }
}

@MainActor
private final class Fixture: NSObject, NSApplicationDelegate, NSWindowDelegate, NSTextViewDelegate {
    let role: String
    private let phrase: String?
    private let pid = ProcessInfo.processInfo.processIdentifier
    private var documents: [String: any TargetDocument] = [:]
    private var typist: NSWindow?
    private var editor: Editor?
    private var started = false
    private var prompt: NSTextField?
    private var changes: [Record] = []
    private var focusEvents: [Record] = []
    private var focusLosses = 0

    init(role: String, phrase: String?) {
        self.role = role
        self.phrase = phrase
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if role == "target" || role == "swiftui" {
            for name in ["A", "B"] {
                let doc: any TargetDocument = role == "swiftui" ? SwiftDocument(name) : Document(name)
                documents[name] = doc
                doc.window.delegate = self
                doc.window.orderFront(nil)
            }
        } else {
            let window = makeWindow("Picidae Typist", right: true)
            let content = window.contentView!
            var editorBounds = content.bounds
            if let phrase {
                // 提示内容独立于编辑框，避免把预期文本计入实际输入。
                let hint = NSTextField(wrappingLabelWithString: "切换到英文输入法后点「开始」\n" + phrase)
                hint.font = .monospacedSystemFont(ofSize: 14, weight: .regular)
                hint.frame = NSRect(x: 12, y: content.bounds.height - 72,
                                    width: content.bounds.width - 108, height: 64)
                content.addSubview(hint)
                prompt = hint
                let start = NSButton(title: "开始", target: self, action: #selector(beginTyping(_:)))
                start.frame = NSRect(x: content.bounds.width - 90, y: content.bounds.height - 50,
                                     width: 80, height: 34)
                content.addSubview(start)
                editorBounds.size.height -= 78
            }
            let view = Editor(frame: editorBounds)
            view.isEditable = phrase == nil
            view.isRichText = false
            view.textContainerInset = NSSize(width: 12, height: 12)
            view.isAutomaticTextReplacementEnabled = false
            view.isAutomaticSpellingCorrectionEnabled = false
            view.isAutomaticQuoteSubstitutionEnabled = false
            view.isAutomaticDashSubstitutionEnabled = false
            view.delegate = self
            content.addSubview(view)
            window.initialFirstResponder = view
            window.delegate = self
            typist = window
            editor = view
        }
        // B 持有应用内输入焦点，便于发现仅按 PID 投递造成的跨窗口误输。
        focus(document: "B")
        DispatchQueue.main.async {
            self.reply(["ready": true])
            DispatchQueue.global(qos: .userInitiated).async {
                while let line = readLine() {
                    DispatchQueue.main.async { self.handle(line) }
                }
                DispatchQueue.main.async { NSApp.terminate(nil) }
            }
        }
    }

    @objc private func beginTyping(_ sender: NSButton) {
        guard let phrase, let editor, let typist, !started else { return }
        editor.isEditable = true
        guard typist.makeFirstResponder(editor) else { return }
        started = true
        sender.isHidden = true
        prompt?.stringValue = "请手打下方文字，无需回车\n" + phrase
    }

    private func focus(document: String) {
        if let doc = documents[document] {
            doc.window.makeKeyAndOrderFront(nil)
            doc.focusField()
        } else if let typist, let editor {
            typist.makeKeyAndOrderFront(nil)
            typist.makeFirstResponder(editor)
        } else { return }
        // 先指定正确的 key window，避免重新激活进程时临时回到文档 B。
        NSApp.activate(ignoringOtherApps: true)
    }

    func windowDidBecomeKey(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        focusEvents.append(["event": "gain", "window": window.title, "atNs": uptime()])
    }

    func windowDidResignKey(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        focusLosses += 1
        focusEvents.append(["event": "loss", "window": window.title, "atNs": uptime()])
    }

    func textDidChange(_ notification: Notification) {
        // 输入法组字期间已有 string，但还不能作为一次正式输入计入重叠证据。
        guard let editor, !editor.hasMarkedText() else { return }
        changes.append(["kind": "text", "atNs": uptime(), "length": editor.string.count])
    }

    private var isForeground: Bool {
        NSApp.isActive && NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
    }

    private func type(_ text: String) -> String? {
        // 美式 ANSI 键位按虚拟键码排列，空位对应非打印键。
        let plain = Array("asdfhgzxcv\0bqweryt123465=97-80]ou[ip\0lj'k;\\,/nm.\0 `".utf8)
        let shifted = Array("ASDFHGZXCV\0BQWERYT!@#$^%+(&_*)}OU{IP\0LJ\"K:|<?NM>\0 ~".utf8)
        guard let typist, let editor, text.utf8.count == 1, let byte = text.utf8.first,
              (32...126).contains(byte), let code = plain.firstIndex(of: byte) ?? shifted.firstIndex(of: byte)
        else { return "Expected one printable ASCII character for typist" }
        for kind in [NSEvent.EventType.keyDown, .keyUp] {
            guard isForeground, NSApp.keyWindow === typist, typist.isKeyWindow, typist.firstResponder === editor
            else { return "Typist is not the foreground editor" }
            guard let event = NSEvent.keyEvent(with: kind, location: .zero,
                                               modifierFlags: plain[code] == byte ? [] : [.shift],
                                               timestamp: ProcessInfo.processInfo.systemUptime,
                                               windowNumber: typist.windowNumber, context: nil, characters: text,
                                               charactersIgnoringModifiers: text, isARepeat: false, keyCode: UInt16(code))
            else { return "Cannot construct local key event" }
            NSApp.sendEvent(event)
        }
        return nil
    }

    private func handle(_ line: String) {
        guard let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? Record,
              let command = request["command"] as? String else { return reply(["error": "Invalid command"]) }
        switch command {
        case "status": break
        case "focus": focus(document: "A")
        case "focusB" where documents["B"] != nil: focus(document: "B")
        case "closeA" where documents["A"] != nil: documents["A"]?.close()
        case "type":
            if let error = type(request["text"] as? String ?? "") { return reply(["error": error]) }
        case "typeBurst":
            // 高频组逐键经过正常编辑器，批量确认，避免把不断增长的历史记录重复传输。
            guard let editor, let text = request["text"] as? String, (1...8).contains(text.utf8.count) else {
                return reply(["error": "Invalid burst"])
            }
            for char in text {
                if let error = type(String(char)) { return reply(["error": error]) }
            }
            return write(["role": role, "pid": pid, "composing": editor.hasMarkedText(),
                          "length": changes.last?["length"] as? Int ?? 0])
        case "close":
            reply()
            NSApp.terminate(nil)
            return
        default: return reply(["error": "Unknown command"])
        }
        reply()
    }

    private func reply(_ extra: Record = [:]) {
        var row = extra
        for (key, doc) in documents { row[key] = doc.state() }
        if let typist, let editor {
            row["started"] = started
            row["composing"] = editor.hasMarkedText()
            row["title"] = typist.title
            row["windowId"] = typist.windowNumber
            row["firstResponder"] = typist.firstResponder === editor
            row["text"] = editor.string
            row["changes"] = changes
            row.merge(editor.evidence) { _, value in value }
        }
        row["role"] = role
        row["pid"] = pid
        row["active"] = isForeground
        row["keyWindow"] = NSApp.keyWindow?.title as Any? ?? NSNull()
        row["focusLosses"] = focusLosses
        row["focusEvents"] = focusEvents
        row["atNs"] = uptime()
        write(row)
    }

    private func write(_ row: Record) {
        do {
            var data = try JSONSerialization.data(withJSONObject: row)
            data.append(0x0a)
            try FileHandle.standardOutput.write(contentsOf: data)
        } catch { NSApp.terminate(nil) }
    }
}

let arguments = CommandLine.arguments
// 不同 libuv 版本可能选择包含休眠时长的时钟。为测试程序提供成对的 Darwin 时钟采样。
if arguments == [arguments[0], "--clock"] {
    let begin = DispatchTime.now().uptimeNanoseconds
    let raw = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)
    let end = DispatchTime.now().uptimeNanoseconds
    print("\(begin) \(raw) \(end)")
    exit(0)
}
// 只在测试进程启动前等候，避免抢走正在使用的键盘。试验期间持续输入不受此限制。
if arguments == [arguments[0], "--wait-for-idle"] {
    for _ in 0..<120 {
        if CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown) > 1.5 {
            exit(0)
        }
        Thread.sleep(forTimeInterval: 0.25)
    }
    FileHandle.standardError.write(Data("Test windows not opened: keyboard is busy\n".utf8))
    exit(1)
}
guard arguments.count == 3 || arguments.count == 5,
      arguments[1] == "--role", ["target", "swiftui", "typist"].contains(arguments[2]),
      arguments.count == 3 || (arguments[2] == "typist" && arguments[3] == "--phrase" && !arguments[4].isEmpty)
else {
    FileHandle.standardError.write(Data("Usage: Fixture --role target|swiftui|typist [--phrase TEXT]\n".utf8))
    exit(2)
}
let app = NSApplication.shared
private let fixture = Fixture(role: arguments[2], phrase: arguments.count == 5 ? arguments[4] : nil)
app.setActivationPolicy(.regular)
app.delegate = fixture
app.run()
