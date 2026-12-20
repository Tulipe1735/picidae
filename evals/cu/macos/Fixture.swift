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
    #if CATALOG
    let actual = title == "Picidae A" ? NSRect(x: frame.minX, y: frame.minY - 340, width: 400, height: 494) : frame
    #else
    let actual = frame
    #endif
    let window = NSWindow(contentRect: actual, styleMask: [.titled, .closable],
                          backing: .buffered, defer: false)
    if ProcessInfo.processInfo.environment["PICIDAE_FIXTURE_VARIANT"] == "minimize" {
        window.styleMask.insert(.miniaturizable)
    }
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

private final class CanvasButton: NSView {
    var onClick: (() -> Void)?
    override func draw(_ dirtyRect: NSRect) {
        NSColor.systemPurple.setFill()
        bounds.fill()
        ("Painted" as NSString).draw(at: NSPoint(x: 22, y: 8), withAttributes: [.foregroundColor: NSColor.white])
    }
    override func mouseDown(with event: NSEvent) { onClick?() }
}

// 慢查询只在实验显式布防后触发。应用在处理真实 AX 读请求期间主动切入。
@MainActor
private final class ProbeButton: NSButton {
    var duringQuery: (() -> Void)?
    override func accessibilityTitle() -> String? {
        if let callback = duringQuery {
            duringQuery = nil
            callback()
        }
        return super.accessibilityTitle()
    }
}

@MainActor
private final class Document: NSObject, NSTextFieldDelegate, TargetDocument {
    let window: NSWindow
    private var field = NSTextField(string: "")
    let button = ProbeButton()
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
        field.setAccessibilityIdentifier("Title")
        field.delegate = self
        button.title = "Preview"
        button.bezelStyle = .rounded
        button.target = self
        button.action = #selector(preview)
        button.setAccessibilityIdentifier("preview")
        button.setAccessibilityLabel("Preview")
        button.setAccessibilityTitle("Preview")
        button.frame = NSRect(x: 14, y: 19, width: 112, height: 34)
        result.frame = NSRect(x: 138, y: 26, width: content.bounds.width - 154, height: 20)
        result.setAccessibilityValue(result.stringValue)
        for view in [label, field, button, result] { content.addSubview(view) }
        if name == "A", let variant = ProcessInfo.processInfo.environment["PICIDAE_FIXTURE_VARIANT"] {
            if ["ambiguous", "qualified", "labelled"].contains(variant) {
                let other = NSButton(title: "Preview", target: self, action: #selector(otherPreview))
                other.setAccessibilityIdentifier("other")
                other.frame = NSRect(x: 265, y: 19, width: 112, height: 34)
                content.addSubview(other)
                if variant == "labelled" {
                    for (tag, x) in [("#preview", 38), ("#other", 298)] {
                        let hint = NSTextField(labelWithString: tag)
                        hint.frame = NSRect(x: x, y: 52, width: 88, height: 18)
                        content.addSubview(hint)
                    }
                }
            }
            if variant == "canvas" {
                let view = CanvasButton(frame: NSRect(x: 265, y: 19, width: 112, height: 34))
                view.onClick = { [weak self] in self?.otherPreview() }
                view.setAccessibilityElement(false)
                content.addSubview(view)
            }
        }
        window.initialFirstResponder = field
    }

    @objc private func otherPreview() {
        changes.append(["kind": "other", "atNs": uptime()])
    }

    func replaceField() {
        let old = field
        field = NSTextField(string: "")
        field.frame = old.frame
        field.setAccessibilityLabel("Title")
        field.setAccessibilityTitle("Title")
        field.setAccessibilityIdentifier("Title")
        field.delegate = self
        window.contentView?.replaceSubview(old, with: field)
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
    private var composingAt: [String] = []
    private var markedTransitions: [Record] = []
    private var lastMarked = false
    private var localKeyDowns = 0
    private var transferAttempts = 0
    var onResign: (() -> Void)?

    // 仅统计本编辑器收到的事件，不读键码、剪贴板和拖放载荷。
    override func keyDown(with event: NSEvent) {
        localKeyDowns += 1
        super.keyDown(with: event)
        observeMarkedText()
    }

    override func paste(_ sender: Any?) { transferAttempts += 1 }
    override func pasteAsPlainText(_ sender: Any?) { transferAttempts += 1 }
    override func pasteAsRichText(_ sender: Any?) { transferAttempts += 1 }
    override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        transferAttempts += 1
        return false
    }

    // 更新通知和起止边界分开保留。没有结束事件的区间不能推断组字已经提交。
    private func observeMarkedText() {
        let active = hasMarkedText()
        guard active != lastMarked else { return }
        lastMarked = active
        markedTransitions.append(["atNs": uptime(), "active": active])
    }

    override func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        super.setMarkedText(string, selectedRange: selectedRange, replacementRange: replacementRange)
        observeMarkedText()
        if hasMarkedText() { composingAt.append(uptime()) }
    }

    override func unmarkText() {
        super.unmarkText()
        observeMarkedText()
    }

    override func insertText(_ string: Any, replacementRange: NSRange) {
        super.insertText(string, replacementRange: replacementRange)
        observeMarkedText()
    }

    override func becomeFirstResponder() -> Bool {
        guard super.becomeFirstResponder() else { return false }
        events.append(["event": "gain", "atNs": uptime()])
        return true
    }

    override func resignFirstResponder() -> Bool {
        guard super.resignFirstResponder() else { return false }
        losses += 1
        onResign?()
        events.append(["event": "loss", "atNs": uptime()])
        return true
    }

    var evidence: Record {
        ["editorFocusLosses": losses, "editorFocusEvents": events, "composingAt": composingAt,
         "markedTransitions": markedTransitions, "localKeyDowns": localKeyDowns, "transferAttempts": transferAttempts]
    }
}

@MainActor
private final class Fixture: NSObject, NSApplicationDelegate, NSWindowDelegate, NSTextViewDelegate {
    let role: String
    private let phrase: String?
    private let pid = ProcessInfo.processInfo.processIdentifier
    private var documents: [String: any TargetDocument] = [:]
    private var typist: NSWindow?
    private var distraction: NSWindow?
    private var editor: Editor?
    private var started = false
    private var prompt: NSTextField?
    private var startButton: NSButton?
    private var typingReadyAt: String?
    private var generatedKeyDowns = 0
    private var changes: [Record] = []
    private var focusEvents: [Record] = []
    private var focusLosses = 0
    private let targetPID = Int32(ProcessInfo.processInfo.environment["PICIDAE_TARGET_PID"] ?? "")
    private var workerPID: Int32?
    private var timeline: [Record] = []
    private var eventsPipe: FileHandle?

    // 只保存与本轮子进程的归属关系，不读取外部窗口标题、应用名称或输入内容。
    private func owner(_ app: NSRunningApplication?) -> String {
        guard let id = app?.processIdentifier, id > 0 else { return "unknown" }
        if id == pid { return "typist" }
        if id == targetPID { return "target" }
        if id == workerPID { return "worker" }
        return "other"
    }

    private func note(_ event: String, activated: NSRunningApplication? = nil) {
        guard role == "typist" else { return }
        let keyRole = NSApp.keyWindow.map { $0 === typist ? "typist" : "ownAuxiliary" } ?? "none"
        var record: Record = ["atNs": uptime(), "event": event, "keyRole": keyRole,
                              "front": owner(NSWorkspace.shared.frontmostApplication),
                              "active": NSApp.isActive, "key": typist?.isKeyWindow == true,
                              "editor": typist?.firstResponder === editor]
        if event == "activated" {
            record["owner"] = owner(activated)
            if owner(activated) == "other", let activated {
                record["externalPolicy"] = activated.activationPolicy == .regular ? "regular" : "nonRegular"
                // 只匹配固定系统组件，其他应用一律匿名，不持久化标识或进程号。
                switch activated.bundleIdentifier {
                case "com.apple.controlcenter": record["systemSurface"] = "controlCenter"
                case "com.apple.dock": record["systemSurface"] = "dock"
                case "com.apple.WindowManager": record["systemSurface"] = "windowManager"
                case "com.apple.systemuiserver": record["systemSurface"] = "systemUI"
                case "com.apple.notificationcenterui": record["systemSurface"] = "notificationCenter"
                case let id? where id.hasPrefix("com.apple.inputmethod.") || id.hasPrefix("com.apple.TextInput"):
                    record["systemSurface"] = "textInput"
                case let id? where id.hasPrefix("com.apple.screencapture") || id.hasPrefix("com.apple.replay"):
                    record["systemSurface"] = "screenCapture"
                case "com.apple.UserNotificationCenter": record["systemSurface"] = "com.apple.UserNotificationCenter"
                case let id? where id.hasPrefix("com.apple."): record["systemSurface"] = "otherApple"
                default: record["systemSurface"] = "unclassified"
                }
            }
        }
        timeline.append(record)
        // 独立管道避免在途推理或同步输入回复阻塞失焦通知。
        if let eventsPipe, var data = try? JSONSerialization.data(withJSONObject: record) {
            data.append(0x0a)
            do { try eventsPipe.write(contentsOf: data) }
            catch { try? eventsPipe.close() }
        }
    }

    @objc private func activated(_ notification: Notification) {
        note("activated", activated: notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)
    }

    func applicationDidBecomeActive(_ notification: Notification) { note("becameActive") }
    func applicationDidResignActive(_ notification: Notification) { note("resignedActive") }
    private var cover: NSView?
    private var originalFrame: NSRect?
    private var slow: [String] = []
    private var reopened: (any TargetDocument)?
    private var marked: [Record] = []
    #if CATALOG
    private var catalog: Catalog?
    #endif

    init(role: String, phrase: String?) {
        self.role = role
        self.phrase = phrase
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if role == "target" || role == "swiftui" {
            for name in ["A", "B"] {
                let doc: any TargetDocument = role == "swiftui" ? SwiftDocument(name) : Document(name)
                documents[name] = doc
                #if CATALOG
                if name == "A" { catalog = Catalog(window: doc.window, swift: role == "swiftui") }
                #endif
                doc.window.delegate = self
                doc.window.orderFront(nil)
            }
        } else {
            if targetPID != nil {
                eventsPipe = FileHandle(fileDescriptor: 3, closeOnDealloc: true)
                NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(activated(_:)),
                    name: NSWorkspace.didActivateApplicationNotification, object: nil)
            }
            let window = makeWindow("Picidae Typist", right: true)
            let content = window.contentView!
            var editorBounds = content.bounds
            if let phrase {
                // 提示内容独立于编辑框，避免把预期文本计入实际输入。
                let hint = NSTextField(wrappingLabelWithString: "正在准备测试窗口，请稍候\n" + phrase)
                hint.font = .monospacedSystemFont(ofSize: 14, weight: .regular)
                hint.frame = NSRect(x: 12, y: content.bounds.height - 72,
                                    width: content.bounds.width - 108, height: 64)
                content.addSubview(hint)
                prompt = hint
                let start = NSButton(title: "开始", target: self, action: #selector(beginTyping(_:)))
                start.isEnabled = false
                startButton = start
                start.frame = NSRect(x: content.bounds.width - 90, y: content.bounds.height - 50,
                                     width: 80, height: 34)
                content.addSubview(start)
                editorBounds.size.height -= 78
            }
            let view = Editor(frame: editorBounds)
            view.onResign = { [weak self] in self?.note("editorLoss") }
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
        guard phrase != nil, let editor, let typist, !started, sender.isEnabled, isForeground else { return }
        editor.isEditable = true
        guard typist.makeFirstResponder(editor) else { return }
        started = true
        sender.isHidden = true
        prompt?.stringValue = "正在确认编辑焦点，请等输入提示"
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
        note("keyGain")
        focusEvents.append(["event": "gain", "window": window.title, "atNs": uptime()])
    }

    func windowDidResignKey(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        focusLosses += 1
        note("keyLoss")
        if role == "typist" {
            for delay in [0.01, 0.06] {
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { self.note("keyCheck") }
            }
        }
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
            if kind == .keyDown { generatedKeyDowns += 1 }
            NSApp.sendEvent(event)
        }
        return nil
    }

    private func handle(_ line: String) {
        guard let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? Record,
              let command = request["command"] as? String else { return reply(["error": "Invalid command"]) }
        let issuingPID = request["typist"] as? Int32
        if role != "typist" && ["focus","focusB","armSlow"].contains(command) {
            guard let issuingPID, NSWorkspace.shared.frontmostApplication?.processIdentifier == issuingPID
            else { return reply(["error":"Typist no longer frontmost"]) }
        }
        switch command {
        case "status": break
        case "enableStart":
            guard let startButton, let phrase, !started else { return reply(["error": "Manual input unavailable"]) }
            let language = phrase.utf8.count == phrase.count ? "英文" : "中文"
            prompt?.stringValue = "切换到" + language + "输入法后点「开始」\n请等输入提示，再手打下方文字\n" + phrase
            startButton.isEnabled = true
        case "readyForTyping":
            // 基线快照完成后才提示真人输入，避免将首字误判为试验前输入。
            guard let phrase, let typist, let editor, started, typingReadyAt == nil,
                  isForeground, typist.isKeyWindow, typist.firstResponder === editor,
                  editor.string.isEmpty, !editor.hasMarkedText(), changes.isEmpty
            else { return reply(["error": "Invalid manual input baseline"]) }
            typingReadyAt = uptime()
            let hint = phrase.utf8.count == phrase.count ? "请手打，保持连续输入" : "请手打，分词组字并逐次选词"
            prompt?.stringValue = hint + "，无需回车\n" + phrase
        case "watchWorker" where role == "typist":
            workerPID = request["worker"] as? Int32
            note("watch")
        case "focus":
            // 接管实验只允许从指定的自有进程切回，绝不覆盖外部前台。
            if role == "typist", let targetPID, NSWorkspace.shared.frontmostApplication?.processIdentifier != targetPID {
                return reply(["error": "Target no longer frontmost"])
            }
            focus(document: "A")
        case "focusB" where documents["B"] != nil: focus(document: "B")
        case "closeA" where documents["A"] != nil: documents["A"]?.close()
        #if EVENT_LAB
        case "eventProbe":
            guard let win = documents["A"]?.window, role == "target" else { return reply(["error": "No test window"]) }
            let result = EventLab.probe(window: win, keyboard: request["device"] as? String == "key",
                                        inspectSymbols: request["inspectSymbols"] as? Bool == true)
            return reply(["probe": result])
        #endif
        case "reopen":
            documents["A"]?.close()
            let fresh: any TargetDocument = role == "swiftui" ? SwiftDocument("A") : Document("A")
            fresh.window.delegate = self
            fresh.window.order(.below, relativeTo: documents["B"]?.window.windowNumber ?? 0)
            reopened = fresh
        case "mark", "commitText":
            guard let editor, isForeground, typist?.firstResponder === editor else {
                return reply(["error": "Typist lost editor before marked text"])
            }
            if command == "mark" {
                editor.setMarkedText("ni", selectedRange: NSRange(location: 2, length: 0),
                                     replacementRange: NSRange(location: NSNotFound, length: 0))
            } else {
                guard editor.hasMarkedText() else { return reply(["error": "Composition lost"]) }
                editor.insertText("你", replacementRange: editor.markedRange())
            }
            marked.append(["atNs": uptime(), "active": editor.hasMarkedText()])
        case "switchTestWindow" where role == "typist":
            // 仅负对照：在 Typist 自己的进程里转移 key window，不操作其他应用。
            guard isForeground, typist?.isKeyWindow == true else { return reply(["error": "Foreground already lost"]) }
            let panel = makeWindow("Picidae Focus Probe", right: true, lower: true)
            distraction = panel
            note("injectedSwitch")
            panel.makeKeyAndOrderFront(nil)
        case "armSlow":
            guard let doc = documents["A"] as? Document else { return reply(["error": "Expected AppKit"]) }
            doc.button.duringQuery = { [weak self] in
                guard NSWorkspace.shared.frontmostApplication?.processIdentifier == issuingPID else { return }
                self?.slow.append(uptime())
                self?.focus(document: "A")
                // 在 AX getter 尚未返回时让自有窗口处理激活事件，记录真实响应区间。
                let until = Date().addingTimeInterval(0.16)
                while Date() < until {
                    if let event = NSApp.nextEvent(matching: .any, until: until, inMode: .default, dequeue: true) {
                        NSApp.sendEvent(event)
                    }
                }
                self?.slow.append(uptime())
            }
        case "rebuild":
            #if CATALOG
            catalog?.rebuild()
            #else
            (documents["A"] as? Document)?.replaceField()
            #endif
        case "hide": NSApp.hide(nil)
        case "minimize": documents["A"]?.window.miniaturize(nil)
        case "move", "resize", "restore", "normal":
            guard let win = documents["A"]?.window, let content = win.contentView else { return }
            let old = originalFrame ?? win.frame
            originalFrame = old
            if command == "move" { win.setFrameOrigin(NSPoint(x: old.minX + 27, y: old.minY)) }
            if command == "resize" {
                win.setFrame(NSRect(x: old.minX, y: old.minY, width: old.width + 56, height: old.height), display: true)
            }
            if command == "restore" {
                let overlay = NSView(frame: content.bounds)
                overlay.wantsLayer = true
                overlay.layer?.backgroundColor = NSColor.systemOrange.cgColor
                content.addSubview(overlay)
                cover = overlay
            }
            if command == "normal" {
                cover?.removeFromSuperview()
                cover = nil
                win.setFrame(old, display: true)
            }
        case "occlude":
            if let a = documents["A"]?.window, let b = documents["B"]?.window {
                b.setFrame(a.frame, display: true)
                b.order(.above, relativeTo: a.windowNumber)
            }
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
            row["timeline"] = timeline
            row["front"] = owner(NSWorkspace.shared.frontmostApplication)
            row["started"] = started
            row["typingReadyAt"] = typingReadyAt as Any? ?? NSNull()
            row["generatedKeyDowns"] = generatedKeyDowns
            row["marked"] = marked
            row["composing"] = editor.hasMarkedText()
            row["title"] = typist.title
            row["windowId"] = typist.windowNumber
            row["firstResponder"] = typist.firstResponder === editor
            row["text"] = editor.string
            row["changes"] = changes
            row.merge(editor.evidence) { _, value in value }
        }
        if let w = documents["A"]?.window {
            row["hidden"] = NSApp.isHidden
            row["minimized"] = w.isMiniaturized
            row["covered"] = cover != nil
            row["frame"] = [w.frame.minX, w.frame.minY, w.frame.width, w.frame.height]
        }
        #if CATALOG
        if let catalog { row["catalog"] = catalog.state }
        #endif
        if let reopened { row["reopened"] = reopened.state() }
        if !slow.isEmpty { row["slowQuery"] = slow }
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
