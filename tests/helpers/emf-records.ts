/** 시험용 EMF·WMF·EMF+ 레코드를 만드는 도우미 (Microsoft [MS-EMF]·[MS-WMF]·[MS-EMFPLUS] 공개 명세의 자리대로) */

import assert from "node:assert/strict"
import { inflateSync } from "node:zlib"
import { encodePng } from "../../src/image/transcode.js"
import { emfToSvg } from "../../src/render/emf-svg.js"

export const i32 = (...a: number[]): Uint8Array => new Uint8Array(new Int32Array(a).buffer)
export const i16 = (...a: number[]): Uint8Array => new Uint8Array(new Int16Array(a).buffer)
export const f32 = (...a: number[]): Uint8Array => new Uint8Array(new Float32Array(a).buffer)
export const cat = (...a: Uint8Array[]): Uint8Array => { const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { out.set(x, o); o += x.length } return out }

/** 레코드 하나: 종류 + 크기 + 인자(4바이트 정수들 또는 바이트, 4바이트로 맞춘다) */
export function rec(type: number, args: number[] | Uint8Array = []): Uint8Array {
  const body = args instanceof Uint8Array ? args : i32(...args)
  const size = 8 + Math.ceil(body.length / 4) * 4, out = new Uint8Array(size), v = new DataView(out.buffer)
  v.setUint32(0, type, true); v.setUint32(4, size, true)
  out.set(body, 8)
  return out
}

/** 기준 장치 1mm = 10화소, frame 1000 × 500 화소인 EMF */
export function emf(records: Uint8Array[], frame: number[] = [0, 0, 10000, 5000], bounds: number[] = [0, 0, 1000, 500]): Uint8Array {
  const head = new Uint8Array(88), v = new DataView(head.buffer), body = cat(...records, rec(14, [0, 0, 20]))
  v.setUint32(0, 1, true); v.setUint32(4, 88, true)
  bounds.forEach((b, k) => v.setInt32(8 + k * 4, b, true)); frame.forEach((b, k) => v.setInt32(24 + k * 4, b, true))
  v.setUint32(40, 0x464d4520, true); v.setUint32(44, 0x10000, true); v.setUint32(48, 88 + body.length, true)
  v.setUint32(52, records.length + 2, true); v.setUint16(56, 8, true)
  v.setInt32(72, 1000, true); v.setInt32(76, 1000, true); v.setInt32(80, 100, true); v.setInt32(84, 100, true)
  return cat(head, body)
}

export const select = (h: number): Uint8Array => rec(37, [h])
export const NULL_BRUSH = 0x80000005 | 0, NULL_PEN = 0x80000008 | 0
/** 0x00BBGGRR */
export const RED = 0x0000ff, GREEN = 0x00ff00, BLUE = 0xff0000
export const brush = (h: number, color: number, style = 0, hatch = 0): Uint8Array => cat(rec(39, [h, style, color, hatch]), select(h))
/** 굵기 w 의 논리 단위 펜(EXTCREATEPEN PS_GEOMETRIC) */
export const pen = (h: number, color: number, w: number, style = 0x10000, dashes: number[] = []): Uint8Array =>
  cat(rec(95, [h, 0, 0, 0, 0, style, w, 0, color, 0, dashes.length, ...dashes]), select(h))
export const world = (...m: number[]): Uint8Array => rec(35, f32(...m))
export const box = [0, 0, -1, -1]
export const poly16 = (type: number, ...pts: number[]): Uint8Array => rec(type, cat(i32(...box, pts.length / 2), i16(...pts)))
export const poly32 = (type: number, ...pts: number[]): Uint8Array => rec(type, [...box, pts.length / 2, ...pts])
export const svgOf = (records: Uint8Array[], ...a: number[][]): string => { const s = emfToSvg(emf(records, ...a)); assert.ok(s, "그림이 없다"); return s }
export const paths = (svg: string): string[] => [...svg.matchAll(/<path d="([^"]*)"/g)].map(m => m[1])

/** 24비트 위아래 뒤집힌(bottom-up) DIB: 화소는 위 줄부터 [r,g,b] */
export function dib(rows: number[][][]): { bmi: Uint8Array; bits: Uint8Array } {
  const w = rows[0].length, h = rows.length, stride = Math.ceil(w * 3 / 4) * 4, bits = new Uint8Array(stride * h), bmi = new Uint8Array(40), v = new DataView(bmi.buffer)
  v.setUint32(0, 40, true); v.setInt32(4, w, true); v.setInt32(8, h, true); v.setUint16(12, 1, true); v.setUint16(14, 24, true)
  rows.forEach((row, y) => row.forEach(([r, g, b], x) => bits.set([b, g, r], (h - 1 - y) * stride + x * 3)))
  return { bmi, bits }
}
export const W = [255, 255, 255], K = [0, 0, 0], R = [255, 0, 0], G = [0, 255, 0]
/** STRETCHDIBITS: 대상 상자, 원본 상자(기본 전체), 래스터 연산 */
export function stretch(px: number[][][], dst: number[], rop = 0x00cc0020, src = [0, 0, px[0].length, px.length]): Uint8Array {
  const { bmi, bits } = dib(px)
  return rec(81, cat(i32(...box, dst[0], dst[1], src[0], src[1], src[2], src[3], 80, bmi.length, 80 + bmi.length, bits.length, 0, rop, dst[2], dst[3]), bmi, bits))
}
/** SVG 안 PNG 들의 화소([r,g,b,a] 의 줄 목록) */
export function pngs(svg: string): number[][][][] {
  return [...svg.matchAll(/href="data:image\/png;base64,([^"]+)"/g)].map(m => {
    const png = Buffer.from(m[1], "base64"), w = png.readUInt32BE(16), h = png.readUInt32BE(20), idat: Buffer[] = []
    for (let o = 8; o + 12 <= png.length;) { const n = png.readUInt32BE(o); if (png.toString("latin1", o + 4, o + 8) === "IDAT") idat.push(png.subarray(o + 8, o + 8 + n)); o += 12 + n }
    const raw = inflateSync(Buffer.concat(idat))
    return Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => [...raw.subarray(y * (w * 4 + 1) + 1 + x * 4, y * (w * 4 + 1) + 5 + x * 4)]))
  })
}

export const font = (h: number, height: number, o: { turn?: number; weight?: number; face?: string; italic?: boolean; underline?: boolean; strike?: boolean; charset?: number } = {}): Uint8Array => {
  const b = new Uint8Array(4 + 92), v = new DataView(b.buffer)
  v.setUint32(0, h, true); v.setInt32(4, height, true); v.setInt32(12, o.turn ?? 0, true); v.setInt32(16, o.turn ?? 0, true); v.setInt32(20, o.weight ?? 400, true)
  b[24] = o.italic ? 1 : 0; b[25] = o.underline ? 1 : 0; b[26] = o.strike ? 1 : 0; b[27] = o.charset ?? 129
  ;[...(o.face ?? "굴림")].forEach((c, k) => v.setUint16(32 + k * 2, c.charCodeAt(0), true))
  return cat(rec(82, b), select(h))
}
/** EXTTEXTOUTW: 기준점, 글, 글자 간격(기본 10), 옵션, 상자, 그래픽 모드 */
export const text = (x: number, y: number, s: string, dx: number[] = Array(s.length).fill(10), opt = 0, rect = [0, 0, 0, 0], gm = 2): Uint8Array => {
  const chars = cat(i16(...[...Array(s.length).keys()].map(k => s.charCodeAt(k))), new Uint8Array(s.length % 2 ? 2 : 0))
  return rec(84, cat(i32(...box, gm), f32(1, 1), i32(x, y, s.length, 76, opt, ...rect, dx.length ? 76 + chars.length : 0), chars, i32(...dx)))
}

/** WMF 레코드 하나: 크기(word) + 함수 번호 + 바이트 */
export function wrec(fn: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(6 + body.length + body.length % 2), v = new DataView(out.buffer)
  v.setUint32(0, out.length / 2, true); v.setUint16(4, fn, true); out.set(body, 6)
  return out
}
/** EMF 를 chunk 바이트씩 나눠 주석에 넣은 WMF(그 밖 레코드: 창 100 × 50 과 선 하나). 검사합은 WMF 의 word 합이 0 이 되게 적는다 */
export function wmfWith(data: Uint8Array, chunk = 200, edit?: (records: Uint8Array[]) => Uint8Array[]): Uint8Array {
  const head = new Uint8Array(18), hv = new DataView(head.buffer), n = Math.ceil(data.length / chunk)
  hv.setUint16(0, 1, true); hv.setUint16(2, 9, true); hv.setUint16(4, 0x300, true)
  let parts = Array.from({ length: n }, (_, k) => {
    const part = data.subarray(k * chunk, (k + 1) * chunk), b = new Uint8Array(38 + part.length), v = new DataView(b.buffer)
    v.setUint16(0, 15, true); v.setUint16(2, 34 + part.length, true); v.setUint32(4, 0x43464d57, true); v.setUint32(8, 1, true); v.setUint32(12, 0x10000, true)
    v.setUint32(22, n, true); v.setUint32(26, part.length, true); v.setUint32(30, data.length - k * chunk - part.length, true); v.setUint32(34, data.length, true)
    b.set(part, 38)
    return wrec(0x0626, b)
  })
  if (edit) parts = edit(parts)
  const out = cat(head, ...parts, wrec(0x020b, i16(0, 0)), wrec(0x020c, i16(50, 100)), wrec(0x0213, i16(50, 100)), wrec(0, new Uint8Array(0)))
  const v = new DataView(out.buffer)
  let sum = 0
  for (let o = 0; o + 2 <= out.length; o += 2) sum += v.getUint16(o, true)
  v.setUint16(18 + 6 + 16, -sum & 0xffff, true)
  return out
}

/** EMF+ 레코드 하나: 종류 + 깃발 + 크기 + 자료 크기 + 자료 */
export const prec = (type: number, flags: number, data: Uint8Array = new Uint8Array(0)): Uint8Array => cat(i16(type, flags), i32(12 + data.length, data.length), data)
/** EMF+ 레코드들을 담은 주석 */
export const plus = (...r: Uint8Array[]): Uint8Array => rec(70, cat(i32(4 + r.reduce((n, x) => n + x.length, 0), 0x2b464d45), ...r))
export const DUAL = plus(prec(0x4001, 1, new Uint8Array(16))), PLUS_VERSION = 0xdbc01002 | 0
/** 4바이트로 맞춘 자료 */
export const pad = (d: Uint8Array): Uint8Array => cat(d, new Uint8Array(-d.length & 3))
export const plusWorld = (...m: number[]): Uint8Array => prec(0x402a, 0, f32(...m))
/** 그림 개체의 자료: 압축 비트맵(PNG·JPEG), 메타파일(종류 4 = EMF+ 만 든 EMF) */
export const bitmapData = (file: Uint8Array, kind = 1): Uint8Array => pad(cat(i32(PLUS_VERSION, 1, 0, 0, 0, 0, kind), file))
export const metafileData = (file: Uint8Array, kind = 4): Uint8Array => pad(cat(i32(PLUS_VERSION, 2, kind, file.length), file))
export const image = (id: number, data: Uint8Array): Uint8Array => prec(0x4008, 0x500 | id, data)
/** DrawImagePoints: 왼쪽 위·오른쪽 위·왼쪽 아래 점(16비트), 원본 상자 */
export const drawImage = (id: number, pts: number[], src: number[], flags = 0x4000): Uint8Array => prec(0x401b, flags | id, cat(i32(0, 2), f32(...src), i32(3), flags & 0x4000 ? i16(...pts) : f32(...pts)))
export const PNG = pad(encodePng(2, 2, Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 9, 9, 9, 255)))
export const PNG_URI = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`
