import { deflateSync, inflateSync } from 'node:zlib'

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makeChunk(type: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(data.length, 0)
  header.write(type, 4, 4, 'ascii')
  const crcInput = Buffer.concat([header.subarray(4), data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([header, data, crcBuf])
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

export interface DecodedRgba {
  width: number
  height: number
  data: Uint8Array
}

export function decodePngRgba(png: Buffer): DecodedRgba {
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIG)) {
    throw Error('Invalid PNG signature')
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idatChunks: Buffer[] = []

  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.subarray(offset + 4, offset + 8).toString('ascii')
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > png.length) throw Error('Truncated PNG chunk')
    const chunkData = png.subarray(dataStart, dataEnd)
    if (type === 'IHDR') {
      width = chunkData.readUInt32BE(0)
      height = chunkData.readUInt32BE(4)
      bitDepth = chunkData[8]
      colorType = chunkData[9]
      interlace = chunkData[12]
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData)
    } else if (type === 'IEND') {
      break
    }
    offset = dataEnd + 4
  }

  if (!width || !height) throw Error('Missing PNG IHDR')
  if (bitDepth !== 8 || interlace !== 0) {
    throw Error(`Unsupported PNG format (bitDepth=${bitDepth}, interlace=${interlace})`)
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0
  if (!channels) throw Error(`Unsupported PNG colorType=${colorType}`)

  const raw = inflateSync(Buffer.concat(idatChunks))
  const stride = width * channels
  if (raw.length < height * (stride + 1)) throw Error('Truncated PNG image data')

  const recon = new Uint8Array(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const rowStart = y * (stride + 1) + 1
    const outStart = y * stride
    for (let i = 0; i < stride; i++) {
      const xByte = raw[rowStart + i]
      const a = i >= channels ? recon[outStart + i - channels] : 0
      const b = y > 0 ? recon[outStart - stride + i] : 0
      const c = i >= channels && y > 0 ? recon[outStart - stride + i - channels] : 0
      let val: number
      if (filter === 0) val = xByte
      else if (filter === 1) val = (xByte + a) & 0xff
      else if (filter === 2) val = (xByte + b) & 0xff
      else if (filter === 3) val = (xByte + ((a + b) >> 1)) & 0xff
      else if (filter === 4) val = (xByte + paeth(a, b, c)) & 0xff
      else throw Error(`Unsupported PNG filter=${filter}`)
      recon[outStart + i] = val
    }
  }

  const rgba = new Uint8Array(width * height * 4)
  for (let p = 0; p < width * height; p++) {
    const dst = p * 4
    const src = p * channels
    if (channels === 4) {
      rgba[dst] = recon[src]
      rgba[dst + 1] = recon[src + 1]
      rgba[dst + 2] = recon[src + 2]
      rgba[dst + 3] = recon[src + 3]
    } else if (channels === 3) {
      rgba[dst] = recon[src]
      rgba[dst + 1] = recon[src + 1]
      rgba[dst + 2] = recon[src + 2]
      rgba[dst + 3] = 255
    } else if (channels === 2) {
      rgba[dst] = recon[src]
      rgba[dst + 1] = recon[src]
      rgba[dst + 2] = recon[src]
      rgba[dst + 3] = recon[src + 1]
    } else {
      rgba[dst] = recon[src]
      rgba[dst + 1] = recon[src]
      rgba[dst + 2] = recon[src]
      rgba[dst + 3] = 255
    }
  }
  return { width, height, data: rgba }
}

export function encodePngRgba(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const stride = width * 4
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // Filter: None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  }
  const compressed = deflateSync(raw, { level: 6 })
  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ])
}

export interface ZoomRegion {
  x: number
  y: number
  width: number
  height: number
  outputWidth?: number
}

export interface CoordinateMapping {
  originX: number
  originY: number
  cropWidth: number
  cropHeight: number
  outputWidth: number
  outputHeight: number
  scaleX: number
  scaleY: number
  originalWidth: number
  originalHeight: number
}

export interface ZoomScreenshotResult {
  png: Buffer
  mapping: CoordinateMapping
}

export function zoomScreenshot(png: Buffer, region: ZoomRegion): ZoomScreenshotResult {
  const { width: origW, height: origH, data } = decodePngRgba(png)
  const { x, y, width, height } = region
  const outputWidth = region.outputWidth ?? 1024
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0
  ) {
    throw Error('Invalid zoom crop bounds')
  }
  if (x + width > origW || y + height > origH) {
    throw Error(`Zoom crop exceeds original ${origW}x${origH} screenshot`)
  }
  if (!Number.isInteger(outputWidth) || outputWidth < 1 || outputWidth > 2048) {
    throw Error('Zoom outputWidth must be an integer between 1 and 2048')
  }
  const outputHeight = Math.max(1, Math.round((height * outputWidth) / width))
  if (outputHeight > 2048) {
    throw Error('Zoom output height exceeds 2048 pixels')
  }

  const out = new Uint8Array(outputWidth * outputHeight * 4)
  const scaleX = width / outputWidth
  const scaleY = height / outputHeight

  for (let oy = 0; oy < outputHeight; oy++) {
    const sy = y + (oy + 0.5) * scaleY - 0.5
    const y0 = Math.max(y, Math.min(y + height - 1, Math.floor(sy)))
    const y1 = Math.max(y, Math.min(y + height - 1, y0 + 1))
    const fy = Math.max(0, Math.min(1, sy - y0))
    for (let ox = 0; ox < outputWidth; ox++) {
      const sx = x + (ox + 0.5) * scaleX - 0.5
      const x0 = Math.max(x, Math.min(x + width - 1, Math.floor(sx)))
      const x1 = Math.max(x, Math.min(x + width - 1, x0 + 1))
      const fx = Math.max(0, Math.min(1, sx - x0))

      const i00 = (y0 * origW + x0) * 4
      const i10 = (y0 * origW + x1) * 4
      const i01 = (y1 * origW + x0) * 4
      const i11 = (y1 * origW + x1) * 4
      const dst = (oy * outputWidth + ox) * 4
      for (let c = 0; c < 4; c++) {
        const top = data[i00 + c] * (1 - fx) + data[i10 + c] * fx
        const bot = data[i01 + c] * (1 - fx) + data[i11 + c] * fx
        out[dst + c] = Math.round(top * (1 - fy) + bot * fy)
      }
    }
  }

  return {
    png: encodePngRgba(outputWidth, outputHeight, out),
    mapping: {
      originX: x,
      originY: y,
      cropWidth: width,
      cropHeight: height,
      outputWidth,
      outputHeight,
      scaleX,
      scaleY,
      originalWidth: origW,
      originalHeight: origH,
    },
  }
}

export function mapZoomPoint(cropX: number, cropY: number, mapping: CoordinateMapping): { x: number; y: number } {
  const x = Math.round(mapping.originX + cropX * mapping.scaleX)
  const y = Math.round(mapping.originY + cropY * mapping.scaleY)
  return {
    x: Math.max(0, Math.min(mapping.originalWidth - 1, x)),
    y: Math.max(0, Math.min(mapping.originalHeight - 1, y)),
  }
}
