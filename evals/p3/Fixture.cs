using System;
using System.Drawing;
using System.Threading;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using System.Web.Script.Serialization;

// Only this process receives input. No cursor movement, foreground activation or global hooks.
class Fixture : Form {
    [DllImport("user32.dll")] static extern void NotifyWinEvent(uint id, IntPtr hwnd, int obj, int child);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr key, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint direction);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int w,int h,uint flags);
    static long TopSurface(Form a,Form b){
        // Both surfaces have identical bounds. Resolve their relative Z order
        // without ever choosing a window belonging to another program.
        for(var p=GetWindow(a.Handle,0);p!=IntPtr.Zero;p=GetWindow(p,2))
            if(p==a.Handle || p==b.Handle)return p.ToInt64();
        throw new Exception("Missing test surfaces");
    }
    protected override bool ShowWithoutActivation {get{return true;}}
    protected override CreateParams CreateParams {
        get { var p=base.CreateParams; p.ExStyle |= 0x08000000 | 0x80; return p; }
    }
    public Fixture(string name) {
        Text=name; ShowInTaskbar=false; FormBorderStyle=FormBorderStyle.None;
        StartPosition=FormStartPosition.Manual; Location=new Point(-15000,-15000);
        ClientSize=new Size(400,220); BackColor=Color.White;
    }
    static bool moved,broken,conflict,feedback;
    static int hits,bad,other,mouse,moves,swaps,ticks,front;
    static string result,mode;
    static Color blue=Color.FromArgb(20,85,210);
    static JavaScriptSerializer json=new JavaScriptSerializer();
    static void Print(object data){Console.WriteLine(json.Serialize(data)); Console.Out.Flush();}
    [STAThread] static void Main(){
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        var target=new Fixture("P3 Agent");
        var cover=new Fixture("P3 Cover");
        var btn=new Button {Text="Save",AccessibleName="Save",BackColor=blue,ForeColor=Color.White,
             UseVisualStyleBackColor=false,FlatStyle=FlatStyle.Flat,Bounds=new Rectangle(35,60,120,70)};
        var surface=new Panel {Dock=DockStyle.Fill};
        var obstruction=new Panel {Dock=DockStyle.Fill};
        target.Controls.Add(surface);
        cover.Controls.Add(obstruction);
        target.Controls.Add(btn);
        btn.BringToFront();
        Action submit=delegate{
            if(conflict)bad++;
            hits++; result=broken?"Rejected":"Saved";
            target.Refresh();
        };
        btn.Click+=delegate{submit();};
        surface.Paint+=(s,e)=>{
            if(!btn.Visible){
                using(var b=new SolidBrush(feedback && hits>0 ? Color.DarkGreen : blue))
                    e.Graphics.FillRectangle(b,moved?240:35,60,120,70);
                e.Graphics.FillRectangle(Brushes.DarkOrange,moved?35:240,60,120,70);
                e.Graphics.DrawString("Save",target.Font,Brushes.White,moved?275:70,85);
            }
            e.Graphics.DrawString(result??"Waiting",target.Font,Brushes.Black,35,160);
        };
        surface.MouseDown+=(s,e)=>{
            if(new Rectangle(moved?240:35,60,120,70).Contains(e.Location))submit();
            else {bad++;result="Wrong";target.Refresh();}
        };
        obstruction.MouseDown+=delegate{other++;};
        var editors=new Fixture[]{new Fixture("P3 A"),new Fixture("P3 B")};
        var fields=new TextBox[2];
        var sent=new string[2];
        for(int i=0;i<2;i++){
            fields[i]=new TextBox {Width=300};
            editors[i].Controls.Add(fields[i]);editors[i].Location=new Point(-14000,-15000+240*i);
            editors[i].MouseMove+=delegate{moves++;};
            editors[i].Show();
        }
        target.Show();cover.Show();
        var timer=new System.Windows.Forms.Timer{Interval=25};
        int last=0;
        timer.Tick+=delegate{
            int i=(mode=="switch"||mode=="edit")?(ticks/3)%2:0;
            if(i!=last){swaps++;last=i;NotifyWinEvent(3,editors[i].Handle,0,0);}
            if(mode=="mouse"||mode=="edit"){
                mouse++;
                SendMessage(editors[i].Handle,0x200,IntPtr.Zero,(IntPtr)((100<<16)+20+ticks%200));
            }
            if(mode!="mouse"){
                char ch=(char)('a'+ticks%26);
                if(mode=="edit" && ticks%5==4 && sent[i].Length>0){
                    sent[i]=sent[i].Substring(0,sent[i].Length-1);
                    SendMessage(fields[i].Handle,0x102,(IntPtr)8,IntPtr.Zero);
                }else{
                    sent[i]+=ch;
                    SendMessage(fields[i].Handle,0x102,(IntPtr)ch,IntPtr.Zero);
                }
            }
            if(GetForegroundWindow()==target.Handle)front++;
            ticks++;
        };
        Print(new {target=target.Handle.ToInt64(),cover=cover.Handle.ToInt64()});
        new Thread(()=>{
            string line;
            while((line=Console.ReadLine())!=null){
                string cmd=line;
                target.Invoke(new Action(()=>{
                    var a=cmd.Split(' ');
                    if(a[0]=="start"){
                        timer.Stop();mode=a[1];btn.Visible=a[2]=="uia";broken=a[3]=="bug";
                        feedback=a.Length>5 && a[5]=="feedback";
                        if(!SetWindowPos(cover.Handle,a[4]=="overlap"?IntPtr.Zero:target.Handle,0,0,0,0,0x13))
                            throw new Exception("Cannot order surfaces");
                        moved=conflict=false;hits=bad=other=mouse=moves=swaps=ticks=front=last=0;
                        result="Waiting";
                        for(int i=0;i<2;i++){fields[i].Clear();sent[i]="";}
                        target.Refresh();timer.Start();
                    }
                    if(cmd=="move"){moved=true;target.Refresh();}
                    if(cmd=="take"){conflict=true;NotifyWinEvent(3,target.Handle,0,0);}
                    if(cmd=="stop")timer.Stop();
                    Print(new {hits,bad,other,result,ticks,front,mouse,moves,swaps,sent,top=TopSurface(target,cover),
                          received=new[]{fields[0].Text,fields[1].Text}});
                }));
            }
            target.BeginInvoke(new Action(Application.ExitThread));
        }) {IsBackground=true}.Start();
        Application.Run();
    }
}
