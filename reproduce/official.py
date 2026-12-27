"""Verify v2.1 using the pinned HF Git/LFS object identities. No grader imports."""

import hashlib
import json
import os
from pathlib import Path

HERE = Path(__file__).resolve().parent
WORLD = HERE.parent / "runs/osworld-v2/OSWorld-V2"
ASSETS = Path(
    os.environ.get("OSWORLD_FILE_BASE_URL", Path.home() / "osworld-v2-assets")
)
LOCK = json.loads((HERE / "osworld-assets.lock.json").read_text())


def identity(path):
    rel = path.relative_to(ASSETS).as_posix()
    key = hashlib.sha256(rel.encode()).hexdigest()
    if (
        key not in LOCK["items"]
        or path.is_symlink()
        or not path.resolve().is_relative_to(ASSETS.resolve())
    ):
        raise ValueError("Not a pinned OSWorld asset: " + rel)
    size, expected = LOCK["items"][key]
    h = (
        hashlib.sha256()
        if len(expected) == 64
        else hashlib.sha1(b"blob " + str(size).encode() + b"\0")
    )
    with path.open("rb") as f:
        while block := f.read(1024 * 1024):
            h.update(block)
    if path.stat().st_size != size or h.hexdigest() != expected:
        raise ValueError("Asset drift: " + rel)
    return dict(path=rel, object=expected, bytes=size)


def verify():
    release = WORLD / "benchmark_releases"
    info = json.loads((release / "osworld-v2.1.json").read_text())
    hashes = release / "osworld-v2.1.task_hashes.json"
    if (
        info["assets"]["commit"] != LOCK["revision"]
        or "sha256:"
        + hashlib.sha256(hashes.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        != info["task_hash_manifest"]["sha256"]
    ):
        raise ValueError("Wrong OSWorld release")
    files = json.loads(hashes.read_text())["files"]
    for name, entry in files.items():
        if (
            hashlib.sha256(
                (WORLD / "evaluation_examples/task_class" / name).read_bytes()
            ).hexdigest()
            != entry["sha256"]
        ):
            raise ValueError("Task drift: " + name)
    pending = set(LOCK["items"])
    for path in ASSETS.rglob("*"):
        rel = path.relative_to(ASSETS).as_posix()
        if rel.startswith(".cache/") or not path.is_file():
            continue
        identity(path)
        pending.remove(hashlib.sha256(rel.encode()).hexdigest())
    if pending:
        raise ValueError(f"{len(pending)} assets missing. Run make download-full")
    print("Verified", len(files), "tasks and", len(LOCK["items"]), "official assets")


if __name__ == "__main__":
    verify()
