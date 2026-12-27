#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
world=$root/runs/osworld-v2/OSWorld-V2
rev=3d778a3c9a34a079316f70df023b166700445792
export UV_PROJECT_ENVIRONMENT="$HOME/.venvs/osworld-v2"
export OSWORLD_BENCHMARK_RELEASE=osworld-v2.1
assets="$HOME/osworld-v2-assets"
vm="$HOME/osworld-v2-vm"
disk=osworld-v2-ubuntu-x86.qcow2

case "${1:-}" in
setup)
  for tool in git node npm cargo uv qemu-img qemu-system-x86_64 curl unzip; do command -v "$tool"; done
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); if(a<22||a===22&&b<18)throw Error("Node >=22.18 required")'
  npm ci --ignore-scripts
  bash evals/osworld-v2/build-worker.sh
  if [[ ! -e "$world" ]]; then
    git clone --no-checkout https://github.com/xlang-ai/OSWorld-V2.git "$world"
    git -C "$world" checkout --detach "$rev"
  fi
  [[ $(git -C "$world" rev-parse HEAD) == "$rev" ]] || { echo "Expected OSWorld-V2 $rev at $world"; exit 1; }
  cd "$world"
  uv sync --frozen
  ;;
download|download-full)
  [[ $(git -C "$world" rev-parse HEAD) == "$rev" ]]
  mkdir -p "$vm" "$assets"
  cd "$world"
  py="$UV_PROJECT_ENVIRONMENT/bin/python"
  "$py" scripts/tools/download_osworld_v2_tasks.py --benchmark-release osworld-v2.1
  args=(--allow-pattern 'shared/**')
  for id in $("$py" -c 'import json,sys; print(*json.load(open(sys.argv[1]))["tasks"])' "$root/reproduce/with-047.json"); do
    args+=(--allow-pattern "task_$id/**")
  done
  if [[ "$1" == download-full ]]; then args=(); fi
  "$py" scripts/tools/download_osworld_v2_assets.py --benchmark-release osworld-v2.1 --revision 384b3834faba5700a7b589e6cc181490c9808949 --target-dir "$assets" "${args[@]}"
  if [[ "$1" == download-full ]]; then "$py" "$root/reproduce/official.py"; fi
  cd "$vm"
  if [[ ! -f $disk ]]; then
    if ! unzip -tq "$disk.zip" >/dev/null 2>&1; then
      curl -fL --retry 5 -C - -o "$disk.zip" "https://huggingface.co/datasets/xlangai/v2-image/resolve/osworld-v2.1/$disk.zip"
    fi
    unzip -p "$disk.zip" "$disk" > "$disk.partial"
    echo "$(cut -d' ' -f1 "$root/reproduce/image.sha256")  $disk.partial" | sha256sum -c -
    mv -n "$disk.partial" "$disk"
  fi
  bash "$root/reproduce/setup.sh" verify
  ;;
verify)
  (cd "$world/evaluation_examples/task_class" && sha256sum --quiet -c "$root/reproduce/tasks.sha256")
  (cd "$assets" && sha256sum --quiet -c "$root/reproduce/assets.sha256")
  (cd "$vm" && sha256sum -c "$root/reproduce/image.sha256")
  ;;
*) echo "Usage: bash reproduce/setup.sh setup|download|verify"; exit 2;;
esac
