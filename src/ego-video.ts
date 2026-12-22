import { spawn } from 'node:child_process'
import { once } from 'node:events'

// Chromium emits a JPEG only on a visual change. Keep the last frame between changes.
export function recordSpace(file: string, width: number, height: number) {
  const encoder = spawn(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-probesize',
      '32',
      '-analyzeduration',
      '0',
      '-f',
      'image2pipe',
      '-framerate',
      '25',
      '-vcodec',
      'mjpeg',
      '-i',
      'pipe:0',
      '-vf',
      'scale=' + width + ':' + height + ',pad=ceil(iw/2)*2:ceil(ih/2)*2',
      '-an',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '17',
      '-movflags',
      '+faststart',
      '-n',
      file,
    ],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] },
  )
  let message = ''
  encoder.stderr.on('data', chunk => {
    message = (message + chunk).slice(-500)
  })
  encoder.stdin.on('error', err => {
    message ||= err.message
  })
  const done = once(encoder, 'close')
    .then(([code]) => code === 0)
    .catch(err => {
      message = err.message
      return false
    })
  let latest: Buffer | undefined
  let started = 0
  let sent = 0
  function tick(now = Date.now()) {
    if (!latest || encoder.stdin.destroyed) return
    const due = Math.floor((now - started) / 40) + 1
    while (sent < due && !encoder.stdin.writableNeedDrain) {
      sent++
      encoder.stdin.write(latest)
    }
  }
  const timer = setInterval(tick, 40)
  return {
    frame(data: string) {
      started ||= Date.now()
      latest = Buffer.from(data, 'base64')
    },
    async finish() {
      clearInterval(timer)
      const end = Date.now()
      tick(end)
      while (encoder.stdin.writableNeedDrain && !encoder.stdin.destroyed) {
        await Promise.race([once(encoder.stdin, 'drain'), done])
        if (encoder.stdin.destroyed || encoder.exitCode !== null) break
        tick(end)
      }
      encoder.stdin.end()
      if (!(await done) || !sent) throw Error('Ego recording failed: ' + message)
      return { started, frames: sent }
    },
  }
}
