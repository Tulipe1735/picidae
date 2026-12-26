"""Read-only checks. No API requests or VM boots."""
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
world = root / "runs/osworld-v2/OSWorld-V2"
home = Path.home()
failed = []

def check(name, test):
    try:
        if not test():
            raise ValueError("missing or incompatible")
        print("[PASS]", name)
    except Exception as error:
        failed.append(name)
        print("[FAIL]", name, error)

def output(*args):
    return subprocess.check_output(args, text=True).strip()

check("Linux x86_64", lambda: platform.system() == "Linux" and platform.machine() == "x86_64")
check("KVM read/write", lambda: os.access("/dev/kvm", os.R_OK | os.W_OK))
for tool in ("git", "qemu-img", "qemu-system-x86_64", "cargo", "uv", "node", "npm"):
    check(tool, lambda: shutil.which(tool))
check("Node >=22.18", lambda: tuple(map(int, output("node", "-v")[1:].split("."))) >= (22,18))
check("Node dependencies", lambda: subprocess.call(["node", "--input-type=module", "-e",
      "import '@modelcontextprotocol/sdk/client/index.js';import './src/task-program.ts'"]) == 0)
check("OSWorld revision", lambda: output("git","-C",world,"rev-parse","HEAD") == "3d778a3c9a34a079316f70df023b166700445792")
check("Python harness", lambda: subprocess.call([sys.executable, "-c",
      "import sys;sys.path.insert(0,sys.argv[1]);import harness, task_loader", str(root/"evals/osworld-v2")], cwd=world) == 0)
check("Linux worker", lambda: (home/".cache/picidae-guest/x86_64-unknown-linux-gnu/release/picidae-native").is_file())
check("VM image", lambda: (home/"osworld-v2-vm/osworld-v2-ubuntu-x86.qcow2").is_file())
for base, manifest in [(world/"evaluation_examples/task_class","tasks"),(home/"osworld-v2-assets","assets")]:
    check(manifest, lambda: all((base / line[66:]).is_file() for line in
          (root/"reproduce"/(manifest+".sha256")).read_text().splitlines()))
if os.getenv("WSL_DISTRO_NAME"):
    check("Windows Node and ego", lambda: subprocess.call(["node.exe", output("wslpath","-w",root/"evals/osworld-v2/ego-launch.mjs"), "--check"]) == 0)
else:
    for var in ("EGO_APP","EGO_BROWSER"):
        check(var, lambda: os.access(os.environ[var], os.X_OK))
for path in (root, Path("/tmp"), home):
    print(path, "free GiB", shutil.disk_usage(path).free >> 30)
print("RAM MiB", os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE") >> 20)
print("Model configuration:", "provided, not contacted" if os.getenv("PICIDAE_MODEL") and os.getenv("PICIDAE_ENDPOINT") else "unset (smoke only)")
sys.exit(bool(failed))
