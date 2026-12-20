$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public class Probe : Form {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int cmd);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    delegate bool WindowEnum(IntPtr hwnd,IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowEnum cb,IntPtr param);
    int losses;
    TextBox field = new TextBox();
    public Probe() {
        Text="Picidae focus test";
        field.Dock=DockStyle.Fill;
        field.Multiline=true;
        field.ReadOnly=true;
        field.Text="Measuring foreground focus. No keystrokes recorded.";
        Controls.Add(field);
        Deactivate += delegate {losses++;};
        Shown += delegate {
            var thread=new System.Threading.Thread(Read);
            thread.IsBackground=true;
            thread.Start();
        };
    }
    void Read() {
        string command;
        while((command=Console.ReadLine())!=null){
            if(command=="stop")break;
            Invoke((Action)(()=>{
                if(command=="arm"){ShowWindow(Handle,9);keybd_event(0x12,0,0,UIntPtr.Zero);keybd_event(0x12,0,2,UIntPtr.Zero);BringWindowToTop(Handle);SetForegroundWindow(Handle);Activate();field.Focus();SetFocus(field.Handle);losses=0;}
                uint wanted=0;
                uint.TryParse(command,out wanted);
                int visible=0;
                if(wanted>0)EnumWindows((h,p)=>{
                    uint owner;
                    GetWindowThreadProcessId(h,out owner);
                    if(owner==wanted && IsWindowVisible(h))visible++;
                    return true;
                },IntPtr.Zero);
                uint pid=0;
                var active=GetForegroundWindow();
                GetWindowThreadProcessId(active,out pid);
                Console.WriteLine("{0},{1},{2},{3}",active==Handle && field.Focused?1:0,losses,visible,pid==wanted?1:0);
            }));
        }
        BeginInvoke((Action)Close);
    }
    public static void Run(){ Application.Run(new Probe()); }
}
'@
[Probe]::Run()
