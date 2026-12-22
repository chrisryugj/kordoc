/**
 * dual EMF 에 함께 적힌 EMF+ 레코드에서 그림의 원본만 읽는다 (Microsoft [MS-EMFPLUS] 공개 명세).
 * GDI+ 는 그림을 EMF 레코드로 줄여 적는다: PNG·JPEG 은 1비트 가림판과 색을 줄인 비트맵으로, 아이콘(EMF+ 만 든 EMF)은 첫 경로만 적거나 비워 둔다.
 * 한글은 EMF+ 원본으로 그린다(rhwp wmf_fill_shapes 한컴 PDF 2·3쪽 지구본·톱니바퀴·로봇 팔). 선·도형·글은 EMF 레코드로 그리므로 여기서 읽지 않는다.
 */

import { probeImageSize } from "../hwpx/gen-image.js"
import { isEmf } from "../image/emf.js"
import { MAX_PIXELS } from "../image/transcode.js"
import { meet, num, pieces, xy, type Box } from "./emf-canvas.js"
import { mulAffine, type Affine } from "./shape-geometry.js"
import { MAX_SAVED_STATES, type WmfBudget } from "./wmf-svg.js"

/** EMF+ 주석의 서명 "EMF+" */
export const EMF_PLUS = 0x2b464d45
/** 나눠 적은 개체 하나의 조각 수 상한(GDI+ 는 64KB 씩 나눈다) */
const MAX_PARTS = 4096

/** 그림 개체 하나. view 는 원본 좌표에서 보이는 상자, pixels 는 PNG·JPEG 의 화소 수(아이콘은 0), free 는 다음에 실을 때 글자 상한에 세지 않는 글자 수 */
interface Picture { body: string; view: Box; pixels: number; free: number }
/** 그림 원본: SVG 조각 pic.body 의 view 상자를 단위 정사각형 → 장치 화소 행렬 m 자리에 놓는다 */
export interface Original { pic: Picture; view: Box; m: Affine }

/** 자료 읽기. 자료 밖은 0 이다 */
class Bytes {
  private readonly v: DataView
  constructor(readonly d: Uint8Array) { this.v = new DataView(d.buffer, d.byteOffset, d.byteLength) }
  u16(k: number): number { return k + 2 <= this.d.length ? this.v.getUint16(k, true) : 0 }
  i16(k: number): number { return k + 2 <= this.d.length ? this.v.getInt16(k, true) : 0 }
  u32(k: number): number { return k + 4 <= this.d.length ? this.v.getUint32(k, true) : 0 }
  f32(k: number): number { return k + 4 <= this.d.length ? this.v.getFloat32(k, true) : 0 }
  floats(k: number, n: number): number[] { return Array.from({ length: n }, (_, i) => this.f32(k + i * 4)) }
}

/** EMF+ 레코드를 차례로 읽으며 개체 표와 좌표 변환을 들고 다닌다 */
class Reader {
  /** 종류(1 붓, 2 펜, 3 경로, 5 그림 …) × 256 + 번호 */
  readonly objects = new Map<number, Bytes>()
  private readonly saved = new Map<number, [Affine, number]>()
  private world: Affine = [1, 0, 0, 1, 0, 0]
  /** 쪽 배율. 장치 화소가 아닌 쪽 단위와 묶음(container) 안의 좌표계는 모른다(NaN) */
  private page = 1
  private parts: Uint8Array[] = []
  private id = 0
  private rest = 0

  /** 세계 좌표 → 장치 화소 */
  get m(): Affine { return mulAffine([this.page, 0, 0, this.page, 0, 0], this.world) }

  /** all 의 o ~ end 에 있는 레코드마다 [종류, 깃발, 자료]. 개체와 변환 레코드는 받아 두고 낸다 */
  *records(all: Bytes, o: number, end: number): Generator<[number, number, Bytes]> {
    while (o + 12 <= end) {
      const type = all.u16(o), flags = all.u16(o + 2), size = all.u32(o + 4), n = all.u32(o + 8)
      if (size < 12 || size > end - o || n > size - 12) return
      const r = new Bytes(all.d.subarray(o + 12, o + 12 + n))
      switch (type) {
        case 0x4008: this.keep(flags, r); break
        case 0x4025: if (this.saved.size < MAX_SAVED_STATES) this.saved.set(r.u32(0), [this.world, this.page]); else this.page = NaN; break // SAVE
        case 0x4026: { const s = this.saved.get(r.u32(0)); this.saved.delete(r.u32(0)); if (s) [this.world, this.page] = s; break } // RESTORE
        case 0x4027: case 0x4028: this.page = NaN; break // BEGINCONTAINER
        case 0x402a: this.world = r.floats(0, 6) as Affine; break
        case 0x402b: this.world = [1, 0, 0, 1, 0, 0]; break
        case 0x402c: this.turn(flags, r.floats(0, 6) as Affine); break
        case 0x402d: this.turn(flags, [1, 0, 0, 1, r.f32(0), r.f32(4)]); break
        case 0x402e: this.turn(flags, [r.f32(0), 0, 0, r.f32(4), 0, 0]); break
        case 0x402f: { const a = r.f32(0) * Math.PI / 180; this.turn(flags, [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]); break }
        case 0x4030: this.page = (flags & 255) === 2 ? r.f32(0) : NaN; break // SETPAGETRANSFORM
      }
      yield [type, flags, r]
      o += size
    }
  }

  /** 세계 변환의 앞(깃발 0x2000 이면 뒤)에 x 를 곱한다 */
  private turn(flags: number, x: Affine): void { this.world = flags & 0x2000 ? mulAffine(x, this.world) : mulAffine(this.world, x) }

  /** 개체를 표에 넣는다. 나눠 적은 개체(깃발 0x8000)는 조각마다 앞 4바이트에 전체 크기가 있다 */
  private keep(flags: number, r: Bytes): void {
    const id = flags & 0x7fff, cut = flags !== id, part = cut ? r.d.subarray(4) : r.d
    if (id !== this.id || !this.parts.length) { this.parts = []; this.id = id; this.rest = cut ? r.u32(0) : part.length }
    this.parts.push(part)
    this.rest -= part.length
    if (this.rest <= 0) this.objects.set(id, new Bytes(this.parts.length > 1 ? Buffer.concat(this.parts) : part))
    else if (cut && this.parts.length < MAX_PARTS) return
    this.parts = []
  }
}

/** 그리는 레코드인가(CLEAR ~ DRAWSTRING, DRAWDRIVERSTRING, STROKEFILLPATH) */
const draws = (type: number): boolean => (type >= 0x4009 && type <= 0x401c) || type === 0x4036 || type === 0x4037

/** EMF 의 EMF+ 주석(o ~ end)을 차례로 받아, 주석이 그림 하나로 끝나고 원본으로 그릴 수 있으면 그 원본을 돌려주는 함수. 아니면 null(EMF 레코드로 그린다) */
export function plusOriginals(d: Uint8Array, budget: WmfBudget): (o: number, end: number) => Original | null {
  const all = new Bytes(d), reader = new Reader(), pictures = new WeakMap<Bytes, Picture | null>()
  const place = (flags: number, r: Bytes): Original | null => {
    const obj = reader.objects.get(0x500 | (flags & 255))
    // 효과를 건 그림과 상대 좌표 점은 읽지 않는다
    if (!obj || flags & 0x2800 || r.u32(4) !== 2 || r.u32(24) !== 3) return null
    let pic = pictures.get(obj)
    if (pic === undefined) pictures.set(obj, pic = readPicture(obj, budget))
    if (!pic || pic.pixels > budget.pixels.left) return null
    budget.pixels.left -= pic.pixels
    // 왼쪽 위·오른쪽 위·왼쪽 아래 점
    const [x0, y0, x1, y1, x2, y2] = flags & 0x4000 ? Array.from({ length: 6 }, (_, k) => r.i16(28 + k * 2)) : r.floats(28, 6), [x, y, w, h] = r.floats(8, 4)
    const view = meet([x, y, x + w, y + h], pic.view), [l, t, right, bottom] = view
    // 원본 상자가 그림 밖으로 나간 만큼은 대상에서도 비운다
    const m = mulAffine(mulAffine(reader.m, [x1 - x0, y1 - y0, x2 - x0, y2 - y0, x0, y0]), [(right - l) / w, 0, 0, (bottom - t) / h, (l - x) / w, (t - y) / h])
    return w > 0 && h > 0 && right > l && bottom > t && m.every(Number.isFinite) ? { pic, view, m } : null
  }
  return (o, end) => {
    let found: Original | null = null, n = 0
    for (const [type, flags, r] of reader.records(all, o, end)) {
      found = null
      if (draws(type) && !n++ && type === 0x401b) found = place(flags, r) // DRAWIMAGEPOINTS
    }
    return found
  }
}

/** 그림 개체 → SVG 조각. PNG·JPEG 은 파일 그대로, EMF+ 만 든 EMF 는 경로로. 그 밖(화소로 적은 비트맵·WMF·EMF)은 null */
function readPicture(obj: Bytes, budget: WmfBudget): Picture | null {
  if (obj.u32(4) === 2) return obj.u32(8) === 4 ? readIcon(obj.d.subarray(16, 16 + obj.u32(12)), budget) : null
  const file = obj.d.subarray(28), type = file[0] === 0x89 && file[1] === 0x50 ? "png" : file[0] === 0xff && file[1] === 0xd8 ? "jpeg" : ""
  const size = type && obj.u32(4) === 1 && obj.u32(24) === 1 ? probeImageSize(file) : null, pixels = size ? size.w * size.h : 0
  if (!size || !pixels || pixels > MAX_PIXELS) return null
  // 화소의 가운데가 정수 좌표다
  const body = `<image x="-0.5" y="-0.5" width="${size.w}" height="${size.h}" preserveAspectRatio="none" href="data:image/${type};base64,${Buffer.from(file.buffer, file.byteOffset, file.length).toString("base64")}"/>`
  // 파일에 든 PNG·JPEG 을 그대로 싣는 글은 파일 크기에 매이므로 처음 한 번은 세지 않는다(rhwp 156793334 는 그림 24장의 글 243만 자 가운데 214만 자)
  return { body, view: [-0.5, -0.5, size.w - 0.5, size.h - 0.5], pixels, free: body.length }
}

/** EMF+ 만 든 EMF → 경로들. 단색으로 채우거나 단색 펜으로 긋는 경로 말고 다른 것을 그리거나, 그리다가 자르기를 바꾸면 null */
function readIcon(d: Uint8Array, budget: WmfBudget): Picture | null {
  if (!isEmf(d)) return null
  const all = new Bytes(d), reader = new Reader(), out = pieces()
  let view: Box = [-Infinity, -Infinity, Infinity, Infinity], cut = false
  for (let o = 0; o + 16 <= d.length && all.u32(o) !== 14;) {
    const size = all.u32(o + 4)
    if (size < 8 || size > d.length - o) return null
    if (all.u32(o) === 70 && all.u32(o + 12) === EMF_PLUS) for (const [type, flags, r] of reader.records(all, o + 16, o + Math.min(12 + all.u32(o + 8), size))) {
      // SETCLIPRECT(바꾸기·교집합)가 그리기 앞에 하나 있으면 아이콘 전체 상자다
      if (type === 0x4032 && !out.size() && view[0] === -Infinity && (flags & 0xf00) < 0x200 && reader.m.join() === "1,0,0,1,0,0") { const [x, y, w, h] = r.floats(0, 4); view = [x, y, x + w, y + h] }
      else if (type >= 0x4031 && type <= 0x4035) cut = true
      if (!draws(type)) continue
      const paint = cut ? null : type === 0x4014 && flags & 0x8000 ? fill(r.u32(0)) : type === 0x4015 ? stroke(reader.objects.get(0x200 | (r.u32(0) & 255)), reader.m) : null
      const path = reader.objects.get(0x300 | (flags & 255)), s = paint && path ? outline(path, reader.m, budget.chars) : null
      if (s === null) return null
      // 깃발 0x2000 은 명세에 없지만, 코퍼스에서 이 깃발이 있는 경로 937개는 모두 EMF 대체 레코드가 SETPOLYFILLMODE 2(감은 수)다
      const t = `<path d="${s}"${paint}${type === 0x4014 && !(path!.u32(8) & 0x2000) ? ` fill-rule="evenodd"` : ""}/>`
      budget.chars -= t.length
      out.add(t)
    }
    o += size
  }
  return out.size() ? { body: out.join(), view, pixels: 0, free: 0 } : null
}

/** 0xAARRGGBB 색의 칠 속성 */
const paintColor = (kind: string, c: number): string => ` ${kind}="#${(c & 0xffffff).toString(16).padStart(6, "0")}"${c >>> 24 < 255 ? ` ${kind}-opacity="${num((c >>> 24) / 255)}"` : ""}`
const fill = (c: number): string => paintColor("fill", c)

/** 단색 펜의 긋기 속성. 깃발이 적은 칸(끝 모양 둘·모서리·마이터 한도·점선 시작)만 차례로 있고 그 뒤가 붓이다. 점선·정렬·화살표 끝·펜 변환이 있으면 null */
function stroke(pen: Bytes | undefined, m: Affine): string | null {
  if (!pen || pen.u32(8) & ~0x9e || pen.u32(12)) return null // 단위 0 은 세계 좌표
  let at = 20
  const [start, end, join, miter] = [2, 4, 8, 16, 128].map(bit => (pen.u32(8) & bit ? (at += 4) - 4 : -1)), cap = start < 0 ? 0 : pen.u32(start)
  if (cap > 2 || cap !== (end < 0 ? 0 : pen.u32(end)) || pen.u32(at + 4)) return null // 붓 종류 0 이 단색
  const corner = join < 0 ? 0 : pen.u32(join)
  return ` fill="none"${paintColor("stroke", pen.u32(at + 8))} stroke-width="${num(pen.f32(16) * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1)}"${["", ` stroke-linecap="square"`, ` stroke-linecap="round"`][cap]}` +
    (corner === 2 ? ` stroke-linejoin="round"` : corner === 1 ? ` stroke-linejoin="bevel"` : ` stroke-miterlimit="${num(miter < 0 ? 10 : Math.max(1, pen.f32(miter)))}"`)
}

/** 경로 개체 → path 자료: 점들 뒤에 점마다 종류(0 시작, 1 선, 3 베지에, +0x80 닫기). 상대 좌표(깃발 0x800)와 모르는 좌표계(m 이 NaN)는 null */
function outline(p: Bytes, m: Affine, limit: number): string | null {
  const n = p.u32(4), flags = p.u32(8), step = flags & 0x4000 ? 4 : 8, kinds = 12 + n * step, s = pieces()
  if (flags & 0x800 || kinds + n > p.d.length || !m.every(Number.isFinite)) return null
  for (let i = 0, curve = 0; i < n; i++) {
    const o = 12 + i * step, [x, y] = step === 4 ? [p.i16(o), p.i16(o + 2)] : [p.f32(o), p.f32(o + 4)], kind = p.d[kinds + i] & 7
    s.add((kind === 0 ? "M" : kind === 1 ? "L" : curve++ % 3 ? " " : "C") + xy(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]) + (p.d[kinds + i] & 0x80 ? "Z" : ""))
    if (s.size() > limit) return null
  }
  return s.join()
}
