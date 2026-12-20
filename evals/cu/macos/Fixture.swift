import AppKit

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
private final class Document: NSObject, NSTextFieldDelegate {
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
    private var documents: [String: Document] = [:]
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
        if role == "target" {
            for name in ["A", "B"] {
                let doc = Document(name)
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
        let window: NSWindow
        let responder: NSView
        if let doc = documents[document] {
            window = doc.window
            responder = doc.field
        } else if let typist, let editor {
            window = typist
            responder = editor
        } else { return }
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(responder)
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
        case "focusB" where role == "target": focus(document: "B")
        case "closeA" where role == "target": documents["A"]?.close()
        case "type":
            if let error = type(request["text"] as? String ?? "") { return reply(["error": error]) }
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
        do {
            var data = try JSONSerialization.data(withJSONObject: row)
            data.append(0x0a)
            try FileHandle.standardOutput.write(contentsOf: data)
        } catch { NSApp.terminate(nil) }
    }
}

let arguments = CommandLine.arguments
guard arguments.count == 3 || arguments.count == 5,
      arguments[1] == "--role", ["target", "typist"].contains(arguments[2]),
      arguments.count == 3 || (arguments[2] == "typist" && arguments[3] == "--phrase" && !arguments[4].isEmpty)
else {
    FileHandle.standardError.write(Data("Usage: Fixture --role target|typist [--phrase TEXT]\n".utf8))
    exit(2)
}
let app = NSApplication.shared
private let fixture = Fixture(role: arguments[2], phrase: arguments.count == 5 ? arguments[4] : nil)
app.setActivationPolicy(.regular)
app.delegate = fixture
app.run()
