"""Real guest, synthetic session-scoped portal, no model endpoint."""
from pathlib import Path
import time
import tempfile
import uuid
from active_smoke import execute
from guest import QemuV2VM
from run_osworld_v2_30 import DATA, isolated_verification, save

page = """<body><div></div><script>
if (location.hash === '#submit') {
  sessionStorage.setItem('proposalForms',JSON.stringify([{status:'submitted'}]));
  localStorage.setItem('department','research');
  document.cookie='demo=retained; path=/';
  history.replaceState(null,'','/');
}
const n=Number(sessionStorage.getItem('loads')||0)+1;
sessionStorage.setItem('loads', String(n));
document.querySelector('div').innerText=JSON.parse(sessionStorage.proposalForms||'[{}]')[0].status
  +' '+localStorage.department+' '+document.cookie.includes('demo=retained')+' '+n;
</script></body>"""
intent = "Verify that the submitted proposal survives reload in this session."
program = dict(version=1, intent=intent, revision=0, parent=None, counterexamples=[],
               probes=[dict(backend="guest-tab", resource="current", target="sessionStorage:proposalForms")],
               conditions=[dict(kind="value", source="/browser/reload/sessionStorage/proposalForms/0/status",
                                requirement="Submitted", expected="submitted"),
                           dict(kind="exact", source="/browser/reload/text",
                                requirement="State survives reload", expected="submitted research true 2")])
if __name__ == "__main__":
    root = DATA / ("session-smoke-" + uuid.uuid4().hex)
    root.mkdir()
    print(root, flush=True)
    save(root / "program.json", program)
    vm = QemuV2VM(Path.home() / "osworld-v2-vm/osworld-v2-ubuntu-x86.qcow2", 2560)
    try:
        vm.start()
        time.sleep(3)
        execute(vm, """
            export DISPLAY=:0 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus
            mkdir /tmp/site
            echo "$1" >/tmp/site/index.html
            python3 -m http.server 8034 --directory /tmp/site >/tmp/site.log 2>&1 &
            socat tcp-listen:9222,fork tcp:localhost:1337 >/tmp/cdp.log 2>&1 &
            google-chrome --user-data-dir=/tmp/verifier-profile --no-first-run --no-default-browser-check --remote-debugging-port=1337 http://127.0.0.1:8034/#submit >/tmp/chrome.log 2>&1 &
            sleep 6
            curl -fsS http://127.0.0.1:9222/json/version
        """, page)
        config = dict(endpoint="http://127.0.0.1:1/v1", verifier_model="disabled", program=root / "program.json",
                      worker=Path.home() / ".cache/picidae-guest/x86_64-unknown-linux-gnu/release/picidae-native")
        # Prove that the retained overlay restores RAM, Chrome and session storage.
        with tempfile.TemporaryDirectory() as tmp:
            checkpoint = Path(tmp) / "final.qcow2"
            vm.checkpoint()
            vm.stop(retain=checkpoint)
            vm.start(restore=checkpoint)
        for i in range(2):
            result = isolated_verification(vm, intent, root, config)
            save(root / f"result-{i}.json", result)
            print(result, flush=True)
            assert result["verdict"] == "PASS"
            assert result["interactions"][0]["observations"]["frames"][0]["text"] == "submitted research true 1"
    finally:
        vm.stop()
