import AppKit
import SwiftUI

// 业务模型独立于 AX 和评分清单。仅 M2 构建在原文档 A 下方增加控件。
@MainActor
@Observable
final class CatalogModel {
    var notes = ""
    var checked = false
    var flag = false
    var selection: String? = "Alpha"
    var rebuilt = false
    var commands: [String] = []
    var rows: [String] { rebuilt ? ["Beta", "Alpha"] : ["Alpha", "Beta"] }
}

private struct SwiftCatalog: View {
    @Bindable var model: CatalogModel

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            TextEditor(text: $model.notes).frame(height: 46)
                .accessibilityLabel("Notes").accessibilityIdentifier("notes")
            HStack {
                Toggle("Agree", isOn: $model.checked).toggleStyle(.checkbox).accessibilityIdentifier("agree")
                Toggle("Sync", isOn: $model.flag).toggleStyle(.switch).labelsHidden().accessibilityLabel("Sync").accessibilityIdentifier("sync")
                Menu("Tools") { Button("Export") { model.commands.append("export") }.accessibilityIdentifier("export") }
                    .accessibilityIdentifier("tools")
            }
            List(model.rows, id: \.self, selection: $model.selection) { item in
                Text(item).accessibilityIdentifier(item.lowercased()).tag(item)
            }.frame(height: 76).accessibilityLabel("Entries").accessibilityIdentifier("entries")
            HStack {
                ForEach(model.rebuilt ? ["right", "left"] : ["left", "right"], id: \.self) { id in
                    Button("Twin") { model.commands.append(id) }.accessibilityIdentifier(id)
                }
                Button("Replace") { model.commands.append("replace") }.accessibilityIdentifier("replace")
            }.id(model.rebuilt)
            HStack {
                Button("Disabled") { model.commands.append("disabled") }.disabled(true).accessibilityIdentifier("disabled")
                TextField("Locked", text: .constant("fixed")).disabled(true)
                    .accessibilityLabel("Locked").accessibilityIdentifier("locked")
                Button { model.commands.append("unnamed") } label: { Color.blue.frame(width: 25, height: 15) }
                    .accessibilityLabel("").accessibilityIdentifier("unnamed")
            }
            HStack {
                Canvas { ctx, size in ctx.fill(Path(CGRect(origin: .zero, size: size)), with: .color(.purple)) }
                    .frame(width: 60, height: 22).accessibilityHidden(true)
                HStack { Text("North"); Text("South") }
                    .accessibilityElement(children: .combine).accessibilityIdentifier("combined")
                HStack { Text("East"); Text("West") }
                    .accessibilityElement(children: .ignore).accessibilityLabel("Region").accessibilityIdentifier("region")
            }
        }.padding(12)
    }
}

private final class PaintedView: NSView {
    override func draw(_ dirtyRect: NSRect) {
        NSColor.systemPurple.setFill()
        bounds.fill()
    }
}

@MainActor
final class Catalog: NSObject, NSTableViewDataSource, NSTableViewDelegate {
    private let model = CatalogModel()
    private let notes = NSTextView()
    private let check = NSButton(checkboxWithTitle: "Agree", target: nil, action: nil)
    private let toggle = NSSwitch()
    private let table = NSTableView()
    private let panel = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 340))
    private var dynamic: [NSButton] = []
    private let swift: Bool

    init(window: NSWindow, swift: Bool) {
        self.swift = swift
        super.init()
        let top = window.frame.maxY
        let old = window.contentView!
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 494))
        window.contentView = root
        window.setContentSize(root.bounds.size)
        window.setFrameTopLeftPoint(NSPoint(x: window.frame.minX, y: top))
        old.frame = NSRect(x: 0, y: 340, width: 400, height: 154)
        old.autoresizingMask = []
        root.addSubview(old)
        root.addSubview(panel)
        if swift {
            let view = NSHostingView(rootView: SwiftCatalog(model: model))
            view.frame = panel.bounds
            panel.addSubview(view)
            return
        }
        notes.setAccessibilityEnabled(true)
        add(notes, "notes", "Notes", 12, 278, 370, 51)
        add(check, "agree", "Agree", 12, 238, 108)
        add(toggle, "sync", "Sync", 132, 238, 50)
        let menu = NSPopUpButton()
        menu.addItems(withTitles: ["Tools", "Export"])
        menu.item(at: 1)?.setAccessibilityIdentifier("export")
        menu.item(at: 1)?.target = self
        menu.item(at: 1)?.action = #selector(exportItem)
        add(menu, "tools", "Tools", 242, 238, 136)
        let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("items"))
        column.width = 350
        table.addTableColumn(column)
        table.headerView = nil
        table.delegate = self
        table.dataSource = self
        table.rowHeight = 24
        add(table, "entries", "Entries", 12, 169, 370, 63)
        table.reloadData()
        table.selectRowIndexes(IndexSet(integer: 0), byExtendingSelection: false)
        buttons()
        let disabled = NSButton(title: "Disabled", target: self, action: #selector(press))
        disabled.isEnabled = false
        add(disabled, "disabled", "Disabled", 12, 82, 110)
        let locked = NSTextField(string: "fixed")
        locked.isEditable = false
        locked.isSelectable = true
        add(locked, "locked", "Locked", 132, 82, 130)
        let unnamed = NSButton(title: "", target: self, action: #selector(press))
        add(unnamed, "unnamed", "", 290, 82, 62)
        let canvas = PaintedView(frame: NSRect(x: 12, y: 29, width: 88, height: 32))
        canvas.setAccessibilityElement(false)
        panel.addSubview(canvas)
    }

    private func add(_ view: NSView, _ id: String, _ title: String, _ x: Int, _ y: Int, _ w: Int, _ h: Int = 31) {
        view.frame = NSRect(x: x, y: y, width: w, height: h)
        view.setAccessibilityIdentifier(id)
        if !title.isEmpty { view.setAccessibilityLabel(title) }
        panel.addSubview(view)
    }
    private func buttons() {
        for button in dynamic { button.removeFromSuperview() }
        dynamic.removeAll()
        for (index,id) in (model.rebuilt ? ["right", "left", "replace"] : ["left", "right", "replace"]).enumerated() {
            let name = id == "replace" ? "Replace" : "Twin"
            let button = NSButton(title: name, target: self, action: #selector(press))
            add(button, id, name, 12 + 124 * index, 128, 110)
            dynamic.append(button)
        }
    }
    @objc private func press(_ sender: NSButton) { model.commands.append(sender.accessibilityIdentifier()) }
    @objc private func exportItem() { model.commands.append("export") }

    func numberOfRows(in tableView: NSTableView) -> Int { model.rows.count }
    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        let name = model.rows[row]
        let label = NSTextField(labelWithString: name)
        label.setAccessibilityIdentifier(name.lowercased())
        label.setAccessibilityLabel(name)
        return label
    }
    func rebuild() {
        model.rebuilt.toggle()
        if !swift {
            buttons()
            table.reloadData()
            table.selectRowIndexes(IndexSet(integer: 1), byExtendingSelection: false)
        }
    }
    var state: [String: Any] {
        ["notes": swift ? model.notes : notes.string,
         "agree": swift ? model.checked : check.state == .on, "sync": swift ? model.flag : toggle.state == .on,
         "commands": model.commands, "rebuilt": model.rebuilt, "rows": model.rows]
    }
}
