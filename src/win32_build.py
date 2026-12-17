"""Build .NET Framework helpers in the current Windows user's temporary directory."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def build(source, references):
    framework = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319"
    cache = Path(tempfile.gettempdir()) / "adaptive-verification-cu"
    cache.mkdir(exist_ok=True)
    exe = cache / (source.stem + ".exe")
    stamp = exe.with_suffix(".sha256")
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    native = cache / "NativeUIA.dll"
    if source.name == "uia_win32.cs":
        importer = build(source.with_name("uia_import.cs"), [])
        if not native.exists() or native.stat().st_mtime < importer.stat().st_mtime:
            subprocess.run([importer], cwd=cache, check=True, stdin=subprocess.DEVNULL,
                           stdout=sys.stderr, creationflags=subprocess.CREATE_NO_WINDOW)
        references = [*references, str(native.with_suffix(""))]
    if exe.exists() and stamp.exists() and stamp.read_text() == digest:
        return exe
    refs = ["/r:" + str(framework / (ref + ".dll")) for ref in ["System.Web.Extensions", *references]]
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        output = Path(tmp) / exe.name
        subprocess.run([framework / "csc.exe", "/nologo", "/nowarn:0649", "/optimize+", "/codepage:65001",
                        "/out:" + str(output), *refs, source], cwd=tmp, check=True,
                       stdin=subprocess.DEVNULL, stdout=sys.stderr, creationflags=subprocess.CREATE_NO_WINDOW)
        output.replace(exe)
        stamp.write_text(digest)
    return exe


if __name__ == "__main__":
    overlay = build(Path(__file__).with_name("overlay_win32.cs"),
                    ["WPF/WindowsBase", "WPF/PresentationCore", "WPF/PresentationFramework", "System.Xaml"])
    sys.exit(subprocess.call([overlay]))
