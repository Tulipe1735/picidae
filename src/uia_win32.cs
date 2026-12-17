using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Automation;

class Uia {
    [StructLayout(LayoutKind.Sequential)]
    struct Rect {
        public int left, top, right, bottom;
        public int[] Bounds { get { return new[] {left, top, right-left, bottom-top}; } }
    }
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern int MapWindowPoints(IntPtr from, IntPtr to, ref Rect rect, uint points);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);

    public class Point { public int x, y; }
    public class Request {
        public string command, op, target, value;
        public Point point;
    }
    static IntPtr hwnd;
    static NativeUIA.IUIAutomation2 client;

    static Rect Guard() {
        Rect rect;
        var front = GetForegroundWindow();
        if (front == hwnd) throw new Exception("User takeover");
        if (front == IntPtr.Zero || !IsWindowVisible(hwnd) || IsIconic(hwnd) || !GetWindowRect(hwnd, out rect))
            throw new Exception("Window unavailable");
        return rect;
    }
    class Node {
        public NativeUIA.IUIAutomationElement element;
        public string name;
        public ControlType role;
        public int[] box;
        public bool editable, enabled;
        public bool Inside(Rect r) {
            return box[0] >= 0 && box[1] >= 0 && box[2] > 0 && box[3] > 0 &&
                box[0]+box[2] <= r.right-r.left && box[1]+box[3] <= r.bottom-r.top;
        }
        public bool Covers(Point p) {
            return p.x >= box[0] && p.x < box[0]+box[2] && p.y >= box[1] && p.y < box[1]+box[3];
        }
    }
    static IEnumerable<Node> Controls(Rect r) {
        // Native equivalent of AutomationElement.FromHandle. Keep the entire tree on
        // the same no-focus COM client, including retrieval of action patterns.
        var root = client.ElementFromHandle(hwnd);
        Rect clientRect;
        if (!GetClientRect(hwnd, out clientRect)) throw new Exception("Client bounds unavailable");
        MapWindowPoints(hwnd, IntPtr.Zero, ref clientRect, 2);
        var elements = root.FindAll((NativeUIA.TreeScope)TreeScope.Descendants, client.CreateTrueCondition());
        for (int i=0; i<elements.Length; i++) {
            var el = elements.GetElement(i);
            var role = ControlType.LookupById(el.CurrentControlType);
            bool edit = role == ControlType.Edit || role == ControlType.Document;
            if (!edit && role != ControlType.Button && role != ControlType.CheckBox &&
                role != ControlType.MenuItem && role != ControlType.ListItem && role != ControlType.Text) continue;
            var b = el.CurrentBoundingRectangle;
            if (b.bottom <= clientRect.top || b.top >= clientRect.bottom ||
                b.right <= clientRect.left || b.left >= clientRect.right) continue;
            yield return new Node {element=el, role=role, name=el.CurrentName, editable=edit,
                enabled=el.CurrentIsEnabled != 0 && el.CurrentIsOffscreen == 0,
                box=new[] {b.left-r.left,b.top-r.top,b.right-b.left,b.bottom-b.top}};
        }
    }
    static object Read() {
        Rect r = Guard();
        var fields = new Dictionary<string,string>();
        var labels = new List<string>();
        bool found = false;
        foreach (Node n in Controls(r)) {
            if (!n.Inside(r) || n.element.CurrentIsOffscreen != 0) continue;
            found = true;
            if (n.role == ControlType.Text) labels.Add(n.name);
            if (n.editable && n.element.CurrentIsPassword == 0) {
                var reader = n.element.GetCurrentPattern(ValuePattern.Pattern.Id) as NativeUIA.IUIAutomationValuePattern;
                if (reader != null) fields.Add(n.name, reader.CurrentValue);
            }
        }
        return new {hasA11y=found, fields, text=String.Join("\n",labels)};
    }
    static object ResolveAndAct(Request q) {
        Rect r = Guard();
        var named = new List<Node>();
        var hits = new List<Node>();
        bool fill = q.op == "fill";
        if (!fill && q.op != "click" || fill && q.value == null) throw new Exception("Invalid action");
        foreach (Node n in Controls(r)) {
            if (n.role == ControlType.Text) continue;
            if (n.editable == fill && n.name == q.target) named.Add(n);
            if (q.point != null && n.Covers(q.point)) hits.Add(n);
        }
        Func<string,object> reject = reason => new {decision=q.point == null ? "fallback" : "blocked",
            reason, windowRect=r.Bounds};
        if (q.point != null && (hits.Count > 1 || hits.Count == 1 && hits[0].editable != fill ||
                named.Count == 1 && !named[0].Covers(q.point)))
            return reject("Point disagrees with UIA control");
        var matches = q.point == null ? named : hits;
        if (matches.Count == 0 && named.Count == 0)
            return new {decision="fallback", reason="No matching UIA control", windowRect=r.Bounds};
        if (matches.Count != 1) return reject("Ambiguous UIA control");
        var node = matches[0];
        if (!node.enabled || !node.Inside(r)) return reject("Inactive or clipped UIA control");
        var el = node.element;
        Action act;
        object p;
        if (fill) {
            var writer = el.GetCurrentPattern(ValuePattern.Pattern.Id) as NativeUIA.IUIAutomationValuePattern;
            if (writer == null || writer.CurrentIsReadOnly != 0) return reject("No writable ValuePattern");
            act = () => writer.SetValue(q.value);
        } else if ((p=el.GetCurrentPattern(InvokePattern.Pattern.Id)) != null)
            act = ((NativeUIA.IUIAutomationInvokePattern)p).Invoke;
        else if ((p=el.GetCurrentPattern(TogglePattern.Pattern.Id)) != null)
            act = ((NativeUIA.IUIAutomationTogglePattern)p).Toggle;
        else if ((p=el.GetCurrentPattern(SelectionItemPattern.Pattern.Id)) != null)
            act = ((NativeUIA.IUIAutomationSelectionItemPattern)p).Select;
        else return reject("No supported click pattern");
        var box = el.CurrentBoundingRectangle;
        if (box.left-r.left != node.box[0] || box.top-r.top != node.box[1] || box.right-box.left != node.box[2] ||
            box.bottom-box.top != node.box[3] || el.CurrentIsEnabled == 0 || el.CurrentIsOffscreen != 0 ||
            client.AutoSetFocus != 0 || !Guard().Equals(r))
            return reject("UIA target changed");
        var timer = Stopwatch.StartNew();
        act();
        return new {decision="dispatched", box=node.box, windowRect=r.Bounds, dispatchMs=timer.ElapsedMilliseconds};
    }
    static void Main(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        client = (NativeUIA.IUIAutomation2)new NativeUIA.CUIAutomation8();
        client.AutoSetFocus = 0;
        hwnd = new IntPtr(long.Parse(args[0]));
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        var json = new JavaScriptSerializer();
        string line;
        while ((line=Console.ReadLine()) != null) {
            try {
                var q = json.Deserialize<Request>(line);
                if (q.command != "read" && q.command != "resolve_and_act") throw new Exception("Unknown command");
                Console.WriteLine(json.Serialize(q.command == "read" ? Read() : ResolveAndAct(q)));
            } catch (Exception e) {
                Console.WriteLine(json.Serialize(new {error=e.Message}));
            }
        }
    }
}
