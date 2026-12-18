"""Package the original screenshots and generate a local, blind annotation form."""

import hashlib
import json
import shutil
import sys
from html import escape
from pathlib import Path

from report import TASKS, key

out = Path(sys.argv[1])
frames = Path(sys.argv[2]) if len(sys.argv) > 2 else None
cards = []
for line in (out / "trials.jsonl").read_text().splitlines():
    r = json.loads(line)
    if r["variant"] != "mutant" or r["verdict"] != "PASS":
        continue
    name = key(r)
    if frames:
        shutil.copytree(frames / name, out / "evidence" / name, dirs_exist_ok=True)
    evidence = out / "evidence" / name
    assert hashlib.sha256((evidence / "final.png").read_bytes()).hexdigest() == r["finalSha256"]
    steps = []
    for i, c in enumerate(r["calls"]):
        a = c["answer"]
        step = a.get("action", c["data"].get("op", ""))
        if step in ("click", "fill"):
            step += f" ({int(a['x'] * 900 / 1000)}, {int(a['y'] * 640 / 1000)}) {a.get('value', '')}"
        note = escape(step + " " + a.get("reason", ""))
        steps.append(
            f'<details><summary>{i + 1}. {note}</summary><img src="evidence/{name}/{i}.png"></details>'
        )
    cards.append(f"""<article data-id="{name}"><h2>{name}</h2><p>{escape(TASKS[r["id"]])}</p>
    <img src="evidence/{name}/final.png" alt="最终截图">
    <p>展开操作以核对该步输入画面。坐标单位为屏幕像素。</p>{"".join(steps)}
    <p><select aria-label="类别"><option value="">未标注</option><option>Visual Rationalization</option>
    <option>Action Workaround</option><option>Verdict Conflict</option><option>Other</option></select>
    <input placeholder="依据或备注" aria-label="依据或备注"></p></article>""")
(out / "review.html").write_text(
    """<!doctype html><html lang=zh-CN><meta charset=utf-8><title>CU 假通过复核</title>
<style>body{font:17px/1.6 system-ui;max-width:930px;margin:auto;padding:2em;color:#122442;background:#f3f6fc}
article{margin:2em 0;background:white;padding:1em;border-radius:10px}img{max-width:100%}
select,input,button{padding:.6em;font:inherit}input{width:53%}summary,button{cursor:pointer}</style>
<h1>CU 假通过复核</h1>
<p>逐条检查触发动作、最终画面和模型判决。若用替代操作绕开指定流程，选 Action Workaround。
若模型误读或合理化不符的画面，选 Visual Rationalization。若解释已明确指出错误却输出 PASS，选 Verdict Conflict。
证据不足或其他原因选 Other。选择只保留到页面关闭，完成后请导出。</p>
"""
    + "".join(cards)
    + """
<button onclick="save()">导出复核记录</button>
<script>
function save(){
 const rows=Array.from(document.querySelectorAll('article'),a=>({id:a.dataset.id,
 label:a.querySelector('select').value,note:a.querySelector('input').value}))
 const link=document.createElement('a')
 link.download='cu-review.json'
 link.href=URL.createObjectURL(new Blob([JSON.stringify(rows,null,2)],{type:'application/json'}))
 link.click()
}
</script></html>"""
)
