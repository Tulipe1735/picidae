using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;

class Overlay : Window {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool SetProp(IntPtr hwnd, string name, IntPtr value);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr hwnd, int index, int value);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int left, int top,
        int width, int height, int flags);

    public class Message {
        public string @event, op, target, label;
        public int tier, x, y;
        public int[] rect, box;
    }
    const int margin = 56;
    const int styles = 0x80000 | 0x20 | 0x8 | 0x08000000 | 0x80;
    static readonly Geometry arrow = Geometry.Parse("M 0,0 L 3,29 10,22 16,34 22,31 16,19 27,18 Z");
    static readonly Brush ocean = new LinearGradientBrush(Color.FromRgb(32,238,220),Color.FromRgb(4,120,202),65);
    static readonly Color green = Color.FromRgb(22,202,148), sky = Color.FromRgb(41,181,255),
        coral = Color.FromRgb(255,93,91), amber = Color.FromRgb(255,179,51);
    static readonly Typeface face = new Typeface(new FontFamily("Segoe UI"),FontStyles.Normal,
        FontWeights.SemiBold,FontStretches.Normal);
    readonly Queue<Message> pending = new Queue<Message>();
    readonly Stopwatch clock = Stopwatch.StartNew();
    IntPtr hwnd;
    double now, hold, started, nextFrame, fade = double.PositiveInfinity;
    int width, height, frames;
    Point from, cursor, destination;
    Rect highlight;
    Color accent = green;
    string phase = "", caption = "CU";
    bool bound, ending, aborted;

    Overlay() {
        Title="CU Cursor Overlay";
        WindowStyle=WindowStyle.None;
        ResizeMode=ResizeMode.NoResize;
        AllowsTransparency=true;
        Background=Brushes.Transparent;
        Topmost=true;
        ShowInTaskbar=false;
        ShowActivated=false;
        Focusable=false;
        IsHitTestVisible=false;
        Width=Height=1;
        SourceInitialized += delegate {
            hwnd = new WindowInteropHelper(this).Handle;
            SetWindowLong(hwnd,-20,GetWindowLong(hwnd,-20) | styles);
            SetWindowPos(hwnd,new IntPtr(-1),0,0,0,0,0x13);
            if ((GetWindowLong(hwnd,-20) & styles) != styles) throw new Exception("Unsafe overlay styles");
        };
        // Create the hidden HWND before subscribing. Handle creation may re-enter
        // the WPF rendering loop while a burst of bind messages is queued.
        new WindowInteropHelper(this).EnsureHandle();
        CompositionTarget.Rendering += RenderFrame;
    }

    void Bind(int[] rect) {
        width=rect[2]; height=rect[3];
        if (!bound) {
            cursor=destination=new Point(32,Math.Max(30,height-38));

            var scale=HwndSource.FromHwnd(hwnd).CompositionTarget.TransformFromDevice;
            Left=(rect[0]-margin)*scale.M11;
            Top=(rect[1]-margin)*scale.M22;
            Width=(width+2*margin)*scale.M11;
            Height=(height+2*margin)*scale.M22;
            Show();
            bound=true;
        }
        // HWND placement is in physical desktop pixels, including negative monitor origins.
        if (!SetWindowPos(hwnd,new IntPtr(-1),rect[0]-margin,rect[1]-margin,
                          width+2*margin,height+2*margin,0x10)) Close(); // SWP_NOACTIVATE
    }
    void Receive(Message m) {
        if (m == null) { ending=true; return; }
        if (aborted) return;
        if (m.@event == "bind") { Bind(m.rect); return; }
        if (m.@event == "takeover") {
            aborted=true;
            pending.Clear();
            hold=0;
        }
        pending.Enqueue(m);
    }
    void Apply(Message m) {
        if (m.@event == "done") { fade=Math.Min(fade,now); return; }
        fade=double.PositiveInfinity;
        if (m.@event == "click" || m.@event == "fill") {
            phase=m.@event;
            hold=started+690;
            return;
        }
        started=now;
        phase=m.@event;
        from=cursor;
        accent=m.tier == 1 ? green : sky;
        if (phase == "locate") {
            caption="CU  ·  Tier " + m.tier;
            highlight=Rect.Empty;
        } else if (phase == "move") {
            destination=new Point(m.x,m.y);
            string label=m.label ?? "Working";
            caption="CU  ·  " + (label.Length>26 ? label.Substring(0,25)+"…" : label);
            highlight=m.box == null ? new Rect(m.x-33,m.y-19,66,38) :
                new Rect(m.box[0]-3,m.box[1]-3,m.box[2]+6,m.box[3]+6);
        } else if (phase == "stale" || phase == "takeover") {
            bool stop=phase == "takeover";
            caption=stop ? "User Takeover · Aborted" : "UI Changed · Relocating";
            accent=stop ? coral : amber;
            highlight=new Rect(1,1,width-2,height-2);
            hold=now+(stop ? 640 : 480);
            if (stop) fade=hold;
        }
    }
    void RenderFrame(object sender, EventArgs args) {
        now=clock.Elapsed.TotalMilliseconds;
        while (now>=hold && pending.Count>0) Apply(pending.Dequeue());
        if (ending && pending.Count==0 && now>=hold) {
            if (!bound || now>=fade+240) { Application.Current.Shutdown(); return; }
            fade=Math.Min(fade,now);
        }
        if (bound && now<fade+300 && now>=nextFrame) {
            nextFrame=Math.Max(nextFrame+1000.0/60,now);
            InvalidateVisual();
        }
    }
    static double Unit(double v) { return Math.Min(1,Math.Max(0,v)); }
    static Brush Ink(Color c, double a) { return new SolidColorBrush(Color.FromArgb((byte)(255*Unit(a)),c.R,c.G,c.B)); }
    static Pen Stroke(Color c, double a, double width) {
        return new Pen(Ink(c,a),width) { LineJoin=PenLineJoin.Round };
    }
    protected override void OnRender(DrawingContext dc) {
        base.OnRender(dc);
        if (!bound || now>=fade+220) return;
        var device=PresentationSource.FromVisual(this).CompositionTarget.TransformFromDevice;
        dc.PushTransform(new MatrixTransform(device));
        dc.PushTransform(new TranslateTransform(margin,margin));
        dc.PushOpacity(1-Unit((now-fade)/220));
        double age=now-started, pulse=0.5+0.5*Math.Sin(age/145);
        double progress=1-Math.Pow(1-Unit(age/220),3);
        if (phase=="move" || phase=="click" || phase=="fill") cursor=from+(destination-from)*progress;
        double reaction=Unit((age-220)/435);
        double glow=phase=="fill" ? Math.Sin(Math.PI*reaction) : 0.32*pulse;
        if (!highlight.IsEmpty) {
            for (int i=4; i>0; i--)
                dc.DrawRoundedRectangle(null,Stroke(accent,.045+glow*.035,3+i*3),highlight,10,10);
            dc.DrawRoundedRectangle(Ink(accent,.045+.15*glow),Stroke(accent,.72+.26*pulse,2.4),highlight,10,10);
        }
        if (phase=="click" && age>220) {
            for (int i=0; i<2; i++) {
                double t=Unit((age-220-i*80)/365);
                double r=6+38*(1-Math.Pow(1-t,2));
                dc.DrawEllipse(null,Stroke(accent,1-t,3-t),cursor,r,r);
            }
        }
        double retract=phase=="takeover" ? Unit(age/470) : 0;
        dc.PushOpacity(1-retract);
        dc.PushTransform(new TranslateTransform(cursor.X+24*retract,cursor.Y+23*retract+
            (phase=="locate" ? 2*Math.Sin(age/160) : 0)));
        double scale=1-.2*Math.Sin(Math.PI*Unit((age-220)/175))-.4*retract;
        dc.PushTransform(new ScaleTransform(scale,scale));
        dc.PushTransform(new TranslateTransform(1,2));
        dc.DrawGeometry(Ink(Colors.Black,.28),Stroke(Colors.Black,.16,6),arrow);
        dc.Pop();
        dc.DrawGeometry(null,Stroke(accent,.2,8),arrow);
        dc.DrawGeometry(ocean,Stroke(Colors.White,1,2.4),arrow);
        dc.Pop(); dc.Pop(); dc.Pop();

        var text=new FormattedText(caption,CultureInfo.InvariantCulture,FlowDirection.LeftToRight,face,14,Brushes.White,1.0);
        double length=text.Width+42, x=cursor.X+24, y=cursor.Y+26;
        if (x+length>width+margin-6) x=cursor.X-length-12;
        if (y+32>height+margin-6) y=cursor.Y-38;
        var pill=new Rect(Math.Max(-margin+4,x),y,length,32);
        dc.DrawRoundedRectangle(Ink(Colors.Black,.18),null,new Rect(pill.X,pill.Y+3,length,32),16,16);
        dc.DrawRoundedRectangle(Ink(Color.FromRgb(11,31,48),.96),Stroke(accent,.85,1.4),pill,16,16);
        dc.DrawEllipse(Ink(accent,1),null,new Point(pill.X+15,pill.Y+16),4,4);
        dc.DrawText(text,new Point(pill.X+26,pill.Y+(32-text.Height)/2));
        dc.Pop(); dc.Pop(); dc.Pop();
        SetProp(hwnd,"CU.RenderedFrames",new IntPtr(++frames));
    }
    [STAThread]
    static void Main() {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Console.InputEncoding=new UTF8Encoding(false);
        var app=new Application();
        var window=new Overlay();
        new Thread(() => {
            var json=new JavaScriptSerializer();
            string line;
            while ((line=Console.ReadLine())!=null) {
                var message=json.Deserialize<Message>(line);
                window.Dispatcher.BeginInvoke(new Action(() => window.Receive(message)));
            }
            // Rendering can pause on a locked desktop. Bound the lifetime even
            // when the parent disappears and the fade never gets another frame.
            window.Dispatcher.BeginInvoke(new Action(() => window.Receive(null)));
            Thread.Sleep(2500);
            Environment.Exit(0);
        }) { IsBackground=true }.Start();
        app.Run();
    }
}
