using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

class Fixture : Form {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    protected override bool ShowWithoutActivation { get { return true; } }

    [STAThread]
    static void Main() {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        var form = new Fixture { Text="CU Forms", StartPosition=FormStartPosition.Manual,
            Location=new Point(120,140), ClientSize=new Size(480,240), BackColor=Color.White,
            Font=new Font("Segoe UI",12) };
        var title = new TextBox { AccessibleName="Title", Location=new Point(26,68), Width=420 };
        var preview = new Button { Text="Preview", Location=new Point(26,133), Size=new Size(146,52) };
        var status = new Label { Text="Waiting", Location=new Point(196,144), AutoSize=true };
        preview.Click += delegate { status.Text="Ready " + title.Text; };
        form.Controls.AddRange(new Control[] {
            new Label { Text="Title", Location=new Point(26,24), AutoSize=true }, title, preview, status });
        form.Shown += delegate {
            Console.WriteLine(form.Handle);
            new Thread(() => {
                Console.ReadLine();
                if (form.IsHandleCreated) form.BeginInvoke(new Action(form.Close));
            }) { IsBackground=true }.Start();
        };
        Application.Run(form);
    }
}
