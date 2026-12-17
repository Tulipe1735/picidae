using System;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
class Import : ITypeLibImporterNotifySink {
    [DllImport("oleaut32.dll", CharSet=CharSet.Unicode, PreserveSig=false)]
    static extern void LoadTypeLibEx(string file, int flags, out ITypeLib lib);
    public Assembly ResolveRef(object lib) { throw new Exception("Unexpected external dependency"); }
    public void ReportEvent(ImporterEventKind kind, int code, string msg) {}
    static void Main() {
        ITypeLib lib;
        LoadTypeLibEx(Environment.SystemDirectory + @"\UIAutomationCore.dll", 2, out lib);
        var module = new TypeLibConverter().ConvertTypeLibToAssembly(lib,"NativeUIA.dll",0,new Import(),null,null,"NativeUIA",null);
        module.Save("NativeUIA.dll");
    }
}
