import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { visualLocator } from '../src/grounding.mjs'
import { openNativeWindow, windowPerformer } from '../src/native.mjs'

const step = { op: 'fill', target: 'Title', value: 'local text' }
const point = { status: 'visible', x: 42, y: 21 }
const frame = seq => ({ seq, revision: seq, width: 100, height: 60, captureMs: 4, png: Buffer.from('image').toString('base64') })

test('grounding sends an isolated Responses request and rejects malformed output', async t => {
  assert.throws(() => visualLocator({ endpoint: 'http://external.invalid' }), /HTTPS/)
  let response
  const locate = visualLocator({ model: 'test' })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/v1/responses')
    assert.equal(options.redirect, 'error')
    const request = JSON.parse(options.body)
    assert.equal(request.store, false)
    assert.equal(request.model, 'test')
    assert.equal(request.text.format.strict, true)
    const [text, image] = request.input[0].content
    assert.deepEqual(JSON.parse(text.text), { op: 'fill', target: 'Title', width: 720, height: 480 })
    assert.equal(image.image_url, 'data:image/png;base64,cG5n')
    assert.doesNotMatch(options.body, /local text|secret-check/)
    return Response.json(response)
  })
  const call = () => locate({ ...step, checks: ['secret-check'], width: 720, height: 480, png: Buffer.from('png') })
  const part = { type: 'output_text', text: JSON.stringify(point) }
  response = { status: 'incomplete', output: [{ type: 'message', content: [part] }] }
  await assert.rejects(call(), /complete CU/)
  response.status = 'completed'
  assert.equal((await call()).x, 42)
  part.text = JSON.stringify({ ...point, op: 'press' })
  await assert.rejects(call(), /Invalid CU/)
})

test('tiered routing uses Tier 1 semantic fast path with zero VLM calls when available', async () => {
  const trace = []
  let vlmCalls = 0
  const perform = windowPerformer({
    trace,
    routing: 'tiered',
    locate: async () => {
      vlmCalls++
      return point
    },
    request: async (command, args) => {
      assert.equal(command, 'act_semantic')
      assert.equal(args.value, step.value)
      return { decision: 'dispatched', tier: 1, track: 'atspi', dispatchMs: 2, observed: 0 }
    },
  })
  await perform(step)
  assert.equal(vlmCalls, 0)
  assert.equal(trace.length, 1)
  assert.equal(trace[0].tier, 1)
  assert.equal(trace[0].decision, 'dispatched')
  assert.doesNotMatch(JSON.stringify(trace), /local text/)
})

test('tiered routing escalates to Tier 2 vision when Tier 1 returns fallback', async () => {
  const trace = []
  const commands = []
  const perform = windowPerformer({
    trace,
    routing: 'tiered',
    locate: async input => {
      assert.equal(input.value, undefined)
      return point
    },
    request: async (command, args) => {
      commands.push(command)
      if (command === 'act_semantic') return { decision: 'fallback', tier: 1, reason: 'Missing semantic control' }
      if (command === 'prepare') return frame(1)
      if (command === 'commit') {
        assert.equal(args.seq, 1)
        assert.equal(args.value, step.value)
        return { decision: 'dispatched', tier: 2, track: 'atspi', observed: 5 }
      }
      throw Error('Unexpected command')
    },
  })
  await perform(step)
  assert.deepEqual(commands, ['act_semantic', 'prepare', 'commit'])
  assert.deepEqual(trace.map(t => [t.tier, t.decision]), [[1, 'fallback'], [2, 'dispatched']])
})

test('vision routing re-observes a stale frame once and keeps input value local', async () => {
  let seq = 0
  const trace = []
  const perform = windowPerformer({
    trace,
    routing: 'vision',
    locate: async input => {
      assert.equal(input.value, undefined)
      assert.equal(input.png.toString(), 'image')
      return point
    },
    request: async (command, args) => {
      if (command === 'prepare') return frame(++seq)
      assert.equal(args.seq, seq)
      assert.equal(args.value, step.value)
      return { decision: seq === 1 ? 'stale' : 'dispatched', tier: 2 }
    },
  })
  await perform(step)
  assert.deepEqual(trace.map(t => t.decision), ['stale', 'dispatched'])
  assert.doesNotMatch(JSON.stringify(trace), /local text|aW1hZ2U=/)
})

test('takeover cancels a late model result even if the locator ignores abort', async () => {
  const control = new AbortController()
  const perform = windowPerformer({
    trace: [],
    routing: 'vision',
    signal: control.signal,
    request: async command => {
      assert.equal(command, 'prepare')
      return frame(1)
    },
    locate: async () => {
      control.abort(Error('User takeover'))
      return point
    },
  })
  await assert.rejects(perform(step), /User takeover/)
})

test('delivery errors are never retried and concurrent actions are refused', async () => {
  let sent = 0
  const perform = windowPerformer({
    trace: [],
    routing: 'vision',
    locate: async () => point,
    request: async command => {
      if (command === 'prepare') return frame(1)
      sent++
      throw Error('Delivery unknown')
    },
  })
  const first = perform(step)
  await Promise.all([
    assert.rejects(perform(step), /pending/),
    assert.rejects(first, /Delivery unknown/),
  ])
  assert.equal(sent, 1)
})

test('vision routing has a bounded refresh budget and rejects a blocked pixel fill', async () => {
  let attempts = 0
  const stalePerform = windowPerformer({
    trace: [],
    routing: 'vision',
    locate: async () => point,
    request: async command => {
      if (command === 'prepare') return frame(++attempts)
      return { decision: 'stale', tier: 2 }
    },
  })
  await assert.rejects(stalePerform(step), /repeatedly changed/)
  assert.equal(attempts, 2)

  const blockedPerform = windowPerformer({
    trace: [],
    routing: 'vision',
    locate: async () => point,
    request: async command => command === 'prepare'
      ? frame(1)
      : { decision: 'blocked', tier: 2, track: 'x11_pixel', reason: 'Unmappable character' },
  })
  await assert.rejects(blockedPerform(step), /Unmappable character/)
})

test('ChangeGate filters tiny blink noise while detecting resize, A->B->A restore, and target ROI change', t => {
  checkPython(t, `
from PIL import Image, ImageDraw
from native_x11 import ChangeGate, FrameRing

def blank(size=(350, 150), bg=(240, 240, 240)):
    return Image.new("RGB", size, bg)

gate = ChangeGate()
ring = FrameRing()

base = blank()
changed, mad = gate.observe(base)
ring.push(base, changed, mad)
assert ring.revision == 1

# Tiny 6x6 corner blink should be filtered as noise (no false stale)
blink = blank()
ImageDraw.Draw(blink).rectangle([340, 140, 345, 145], fill=(20, 20, 20))
changed, mad = gate.observe(blink)
ring.push(blink, changed, mad)
assert not changed and ring.revision == 1, f"Noise triggered false change: mad={mad}"

# Resize A -> B -> A must bump revision 1 -> 2 -> 3
wide = blank((490, 180))
changed, mad = gate.observe(wide)
ring.push(wide, changed, mad)
assert changed and ring.revision == 2

restored = blank((350, 150))
changed, mad = gate.observe(restored)
ring.push(restored, changed, mad)
assert changed and ring.revision == 3

# Target ROI change (small button label swap inside large window) caught by roi_changed
btn_a = blank((600, 400))
btn_b = blank((600, 400))
ImageDraw.Draw(btn_b).rectangle([90, 90, 150, 115], fill=(30, 30, 30))
roi_stale, roi_mad = gate.roi_changed(btn_a, btn_b, 120, 100)
assert roi_stale, f"ROI change missed: mad={roi_mad}"
`)
})

for (const delivery of ['confirmed_visual', 'uncertain']) {
  test(`no AT-SPI tree falls back to one pixel dispatch with ${delivery} delivery`, async () => {
    const trace = []
    const commands = []
    const perform = windowPerformer({
      trace,
      locate: async () => point,
      request: async (command, args) => {
        commands.push(command)
        if (command === 'act_semantic') return { decision: 'fallback', reason: 'No AT-SPI accessibility tree' }
        if (command === 'prepare') return frame(1)
        assert.equal(command, 'commit')
        assert.equal(args.value, step.value)
        return { decision: 'dispatched', track: 'x11_pixel', delivery, pointerUnchanged: true }
      },
    })
    const event = await perform(step)
    assert.deepEqual(commands, ['act_semantic', 'prepare', 'commit'])
    assert.equal(trace[0].reason, 'No AT-SPI accessibility tree')
    assert.equal(trace[1], event)
    assert.equal(event.tier, 2)
    assert.equal(event.track, 'x11_pixel')
    assert.equal(event.delivery, delivery)
    assert.equal(event.pointerUnchanged, true)
    assert.doesNotMatch(JSON.stringify(trace), /local text/)
  })
}

function checkPython(t, script) {
  const cwd = fileURLToPath(new URL('../src', import.meta.url))
  const check = spawnSync('/usr/bin/python3', ['-B', '-c', script], { cwd, encoding: 'utf8' })
  if (/No module named '(PIL|Xlib)'/.test(check.stderr)) return t.skip('Requires Pillow and python-xlib')
  assert.equal(check.status, 0, check.stderr)
}

test('pixel input maps Shift levels and rejects the full fill before even clicking', t => {
  checkPython(t, `
from unittest.mock import patch
from pixel_x11 import X, InvalidInput, map_character, send_text

class Keymap:
    levels = {38: "aA", 10: "1!", 47: ";:", 65: " "}
    def keysym_to_keycode(self, sym):
        return next((k for k, chars in self.levels.items() if chr(sym) in chars), 0)
    def keycode_to_keysym(self, code, level):
        return ord(self.levels[code][level])

conn = Keymap()
assert [map_character(conn, c) for c in "aA1!;: "] == [
    (38, 0), (38, X.ShiftMask), (10, 0), (10, X.ShiftMask),
    (47, 0), (47, X.ShiftMask), (65, 0)]
with patch("pixel_x11.send_click") as click:
    for text in ("aaé", "aA!😊", "a?", "a" + chr(10)):
        try:
            send_text(conn, None, None, 0, 0, text)
        except InvalidInput as error:
            assert "Unmappable" in str(error)
        else:
            raise AssertionError(text)
    click.assert_not_called()
`)
})

test('pixel hit testing selects the deepest visible child in reverse stacking order', t => {
  checkPython(t, `
from types import SimpleNamespace as Obj
from pixel_x11 import X, resolve_subwindow

def child(x, y, *children, visible=True):
    return Obj(query_tree=lambda: Obj(children=children),
               get_attributes=lambda: Obj(map_state=X.IsViewable if visible else X.IsUnmapped),
               get_geometry=lambda: Obj(x=x, y=y, width=80, height=80, border_width=1))

leaf = child(4, 2)
window = child(0, 0, child(0, 0), child(10, 20, leaf), child(0, 0, visible=False), child(60, 60))
root = Obj(translate_coords=lambda win, x, y: Obj(x=x+200, y=y+90))
target, *coords = resolve_subwindow(None, root, window, 30, 35)
assert target is leaf and coords == [14, 11, 230, 125]
`)
})

test('pixel commit checks actual ROI and whole-window changes and requires settlement', t => {
  checkPython(t, `
from types import SimpleNamespace as Obj
from unittest.mock import patch
from PIL import Image, ImageDraw
from native_x11 import Window, ChangeGate, FrameRing

blank = Image.new("RGB", (600, 400), "white")
roi = blank.copy()
ImageDraw.Draw(roi).rectangle((95, 95, 105, 105), fill="black")
far = blank.copy()
ImageDraw.Draw(far).rectangle((300, 200, 500, 300), fill="black")
point = {"x": 100, "y": 100}

def run(images, op="click", value=None):
    w = Window.__new__(Window)
    w.frame = w.pending = None
    w.gate, w.ring = ChangeGate(), FrameRing()
    w.guard = lambda **kw: None
    w.window = Obj(id=1)
    w.find_window = lambda: w.window
    w.conn = None
    w.root = Obj(query_pointer=lambda: Obj(root_x=1, root_y=2))
    w.capture_image = iter([blank, blank, *images]).__next__
    assert w.read() == {"hasA11y": False, "fields": {}, "text": ""}
    assert w.act_semantic(op, "Title")["reason"] == "No AT-SPI accessibility tree"
    seq = w.prepare(op, "Title")["seq"]
    with patch("native_x11.send_click") as click:
        result = w.commit(seq, point, value)
        assert click.call_count == int(op == "click")
    assert w.ring.latest_image is None and w.pending is None
    assert result["track"] == "x11_pixel"
    return result

assert run([blank] * 10)["delivery"] == "uncertain"
assert run([roi, blank] * 5)["delivery"] == "uncertain"
assert run([blank, roi, roi, roi])["delivery"] == "confirmed_visual"
assert run([far] * 3)["delivery"] == "confirmed_visual"
assert run([], "fill", "é")["decision"] == "blocked"
`)
})

test('shared perception stays independent of the desktop and preserves the X11 imports', t => {
  checkPython(t, `
import sys, time
from change_gate import ChangeGate, FrameRing, ms_since
from PIL import Image
assert not {"Xlib", "pixel_win32", "gi"}.intersection(sys.modules)
import native_x11
assert (native_x11.ChangeGate, native_x11.FrameRing, native_x11.ms_since) == (ChangeGate, FrameRing, ms_since)
ring, gate = FrameRing(capacity=2), ChangeGate()
for color in ("white", "black", "white", "white"):
    image = Image.new("RGB", (64, 64), color)
    ring.push(image, *gate.observe(image))
assert ring.revision == 3 and [item["seq"] for item in ring.history] == [3, 4]
assert ring.latest_image is image
ring.release_image()
assert ring.latest_image is None and ms_since(time.perf_counter()) >= 0
`)
})

test('Win32 fills validate every character before clicking and post only to the resolved child', t => {
  checkPython(t, `
from unittest.mock import patch, call
from pixel_win32 import InvalidInput, send_text
with patch("pixel_win32.send_click", return_value=42) as click, patch("pixel_win32.post") as post:
    for text in (None, 123, "oké", "ok😊", "bad\\n", "bad\\t", "bad\\x7f", "bad\\x00"):
        try:
            send_text(1, 2, 3, text)
        except InvalidInput:
            pass
        else:
            raise AssertionError(text)
    click.assert_not_called()
    post.assert_not_called()
    send_text(1, 2, 3, "A ~")
    click.assert_called_once_with(1, 2, 3)
    assert post.call_args_list == [call(42, 0xB1, 0, -1), call(42, 0x102, 8, 1)] + [
        call(42, 0x102, ord(c), 1) for c in "A ~"]
`)
})

test('native platform and routing validation precede worker creation', () => {
  assert.throws(() => openNativeWindow({ platform: 'wayland' }), /platform/)
  for (const platform of ['x11', 'win32']) {
    assert.throws(() => openNativeWindow({ platform, routing: 'unknown' }), /routing/)
    assert.throws(() => openNativeWindow({ platform, routing: 'vision' }), /locator/)
  }
})

test('overlay binds physical bounds and shows semantic action feedback without the fill value', async () => {
  const effects = []
  const box = [10, 12, 50, 20]
  const windowRect = [-300, 140, 480, 240]
  await windowPerformer({
    emitOverlay: event => effects.push(event),
    request: async () => ({ decision: 'dispatched', box, windowRect, track: 'uia' }),
  })(step)
  assert.deepEqual(effects.map(e => e.event), ['locate', 'bind', 'move', 'fill', 'done'])
  assert.deepEqual(effects[1].rect, windowRect)
  assert.deepEqual(effects[2], { event: 'move', x: 35, y: 22, tier: 1, box, label: 'Fill Title' })
  assert.doesNotMatch(JSON.stringify(effects), /local text/)
})

test('overlay only plays click after a fresh vision dispatch and ignores display failures', async () => {
  const effects = []
  let seq = 0
  const perform = windowPerformer({
    routing: 'vision', locate: async () => point,
    emitOverlay(event) {
      effects.push(event)
      if (event.event === 'click') throw Error('broken overlay pipe')
      if (event.event === 'move') return Promise.reject(Error('overlay exited'))
    },
    request: async command => command === 'prepare' ? frame(++seq)
      : { decision: seq === 1 ? 'stale' : 'dispatched', reason: 'window_changed' },
  })
  assert.equal((await perform({ op: 'click', target: 'Preview' })).decision, 'dispatched')
  assert.deepEqual(effects.map(e => e.event), ['locate', 'stale', 'locate', 'move', 'click', 'done'])
  assert.equal(effects[3].x, point.x)
  assert.equal(effects[3].tier, 2)
})

test('overlay reports takeover immediately and never plays a late action', async () => {
  const effects = []
  const controller = new AbortController()
  const perform = windowPerformer({
    routing: 'vision', signal: controller.signal,
    emitOverlay: e => effects.push(e.event),
    request: async () => frame(1),
    locate: async () => {
      controller.abort(Error('User takeover'))
      assert.deepEqual(effects, ['locate', 'takeover'])
      return point
    },
  })
  await assert.rejects(perform(step), /User takeover/)
  assert.deepEqual(effects, ['locate', 'takeover', 'done'])
})
