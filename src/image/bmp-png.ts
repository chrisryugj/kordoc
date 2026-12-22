/**
 * 압축 안 된 BMP → PNG(무손실). transcode.ts bmpToPng 는 화소를 RGBA 로 다 펴고 스캔라인을 또 한 벌 만든 뒤 한꺼번에 눌러 72MB BMP 하나에
 * 200MB 남짓을 더 쥔다. 여기서는 BMP 행을 조각(PIECE)씩 PNG 스캔라인으로 옮겨 바로 누른다: 더 드는 것은 조각 하나와 눌린 결과뿐이다.
 *
 * 코퍼스 문서의 BMP 951MB 실측(M4): 필터 Up·압축 1단계가 원본의 13%·240MB/s, 필터 없이 6단계(bmpToPng 와 같은 단계)는 12%·80MB/s.
 */

import { constants, deflateRawSync } from "zlib"
import { assemblePng } from "./transcode.js"

/** 한 번에 누르는 스캔라인 바이트 */
const PIECE = 256 * 1024
/** 너비 상한(bmpToRgba 와 같다) */
const MAX_WIDTH = 0x7fff

/** 앞 바이트들의 Adler-32(seed)에 이어 계산한다. 나머지는 합이 int32 를 넘지 않는 3,800바이트마다 구한다 */
function adler32(seed: number, b: Uint8Array, end: number): number {
  let lo = seed & 0xffff, hi = seed >>> 16
  for (let i = 0; i < end;) {
    for (const stop = Math.min(end, i + 3800); i < stop; i++) { lo += b[i]; hi += lo }
    lo %= 65521; hi %= 65521
  }
  return ((hi << 16) | lo) >>> 0
}

/**
 * 행을 그대로 옮길 수 있는 BMP(40바이트 머리·BI_RGB, 1·4·8·24·32비트)를 PNG 로 바꾼다. 32비트의 넷째 바이트는 버린다: 브라우저가 투명도로
 * 보지 않고 한컴 PDF 도 불투명하게 찍는다. 세 색이 모두 같은 그림은 회색 PNG 다. 그 밖의 BMP(V4·V5 머리·압축·16비트)와 잘린 파일은 null.
 * 눌린 스캔라인이 maxBytes 를 넘으면(줄어들지 않는 그림) 그 자리에서 그만두고 null
 */
export function bmpRowsToPng(bmp: Uint8Array, maxBytes = Infinity): Uint8Array | null {
  if (bmp.length < 54 || bmp[0] !== 0x42 || bmp[1] !== 0x4d) return null
  const dv = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength)
  const start = dv.getUint32(10, true), width = dv.getInt32(18, true), signed = dv.getInt32(22, true), bits = dv.getUint16(28, true)
  const height = Math.abs(signed)
  if (dv.getUint32(14, true) !== 40 || dv.getUint32(30, true) !== 0 || ![1, 4, 8, 24, 32].includes(bits)) return null
  if (start < 54 || width <= 0 || width > MAX_WIDTH || height === 0) return null
  const stride = ((width * bits + 31) >>> 5) * 4
  if (start + stride * height > bmp.length) return null // 잘린 파일
  /** PNG 는 위 행부터다. 높이가 양수인 BMP 는 아래 행부터 적혀 있다 */
  const rowAt = (y: number): number => start + (signed < 0 ? y : height - 1 - y) * stride

  let palette: Uint8Array | undefined
  if (bits <= 8) {
    const count = Math.min(dv.getUint32(46, true) || 1 << bits, 1 << bits, (start - 54) >> 2)
    if (count <= 0) return null
    palette = new Uint8Array(3 << bits) // 색표에 없는 번호는 검정
    for (let k = 0, at = 54; k < count; k++, at += 4) palette.set([bmp[at + 2], bmp[at + 1], bmp[at]], k * 3)
  }

  const step = bits >> 3
  const isGray = (): boolean => {
    for (let y = 0; y < height; y++) for (let x = 0, s = rowAt(y); x < width; x++, s += step) if (bmp[s] !== bmp[s + 1] || bmp[s] !== bmp[s + 2]) return false
    return true
  }
  const gray = !palette && isGray()
  const line = palette ? (width * bits + 7) >> 3 : gray ? width : width * 3
  const rows = Math.max(1, Math.floor(PIECE / (line + 1)))
  const raw = new Uint8Array(Math.min(rows, height) * (line + 1))
  const src = Buffer.from(bmp.buffer, bmp.byteOffset, bmp.byteLength)
  // zlib 스트림 = 머리 2바이트 + raw deflate 조각들(조각마다 바이트 경계에서 끊는다) + Adler-32
  const idat: Uint8Array[] = [Uint8Array.of(0x78, 0x01)]
  let adler = 1, size = 0
  for (let y = 0; y < height;) {
    let at = 0
    for (const end = Math.min(height, y + rows); y < end; y++) {
      let s = rowAt(y)
      if (palette) {
        raw[at++] = 0
        raw.set(bmp.subarray(s, s + line), at)
        at += line
        continue
      }
      // 필터 Up: 앞 행과의 차. 첫 행의 앞 행은 0 이다
      raw[at++] = 2
      let up = y > 0 ? rowAt(y - 1) : -1
      if (up >= 0 && src.compare(src, up, up + width * step, s, s + width * step) === 0) { raw.fill(0, at, at + line); at += line; continue }
      const next = at + line
      if (gray) {
        if (up < 0) for (; at < next; at++, s += step) raw[at] = bmp[s]
        else for (; at < next; at++, s += step, up += step) raw[at] = bmp[s] - bmp[up]
      } else if (up < 0) for (; at < next; at += 3, s += step) { raw[at] = bmp[s + 2]; raw[at + 1] = bmp[s + 1]; raw[at + 2] = bmp[s] }
      else for (; at < next; at += 3, s += step, up += step) { raw[at] = bmp[s + 2] - bmp[up + 2]; raw[at + 1] = bmp[s + 1] - bmp[up + 1]; raw[at + 2] = bmp[s] - bmp[up] }
    }
    adler = adler32(adler, raw, at)
    const piece = deflateRawSync(raw.subarray(0, at), { level: 1, finishFlush: y < height ? constants.Z_SYNC_FLUSH : constants.Z_FINISH })
    if ((size += piece.length) > maxBytes) return null
    idat.push(piece)
  }
  idat.push(Uint8Array.of(adler >>> 24, adler >>> 16, adler >>> 8, adler))
  return assemblePng(width, height, idat, palette ? bits : 8, palette ? 3 : gray ? 0 : 2, palette)
}
