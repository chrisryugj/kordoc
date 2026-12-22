/** 65차 리뷰 HWP5 재현 공용: 문단·컨트롤·번호 정의 레코드를 시험 안에서 짜 HWP5 CFB 로 묶는다 */
import { createRequire } from "node:module"
import { deflateRawSync } from "node:zlib"
import JSZip from "jszip"

export const CFB = createRequire(import.meta.url)("cfb")

export const rec = (tagId: number, level: number, data: Buffer): Buffer => {
  const big = data.length >= 0xfff
  const h = Buffer.alloc(big ? 8 : 4)
  h.writeUInt32LE((tagId | (level << 10) | ((big ? 0xfff : data.length) << 20)) >>> 0, 0)
  if (big) h.writeUInt32LE(data.length, 4)
  return Buffer.concat([h, data])
}
export const wstr = (s: string): Buffer => Buffer.from(s, "utf16le")
export const u16 = (...v: number[]): Buffer => { const b = Buffer.alloc(v.length * 2); v.forEach((x, i) => b.writeUInt16LE(x & 0xffff, i * 2)); return b }
export const u32 = (...v: number[]): Buffer => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4)); return b }
const idBytes = (id: string): Buffer => Buffer.from(id.split("").reverse().join(""), "latin1")

/** 문단 글 조각: 글, 또는 컨트롤(글자 코드 + 컨트롤 id + 데이터 + 자식 레코드) */
export type Piece = string | { ch: number; id: string; data?: Buffer; kids?: (level: number) => Buffer }
export type Para = (level: number) => Buffer
export interface ParaOpts { level?: number; shape?: number; deleted?: Array<[number, number]>; tail?: Buffer }

/** 문단 하나 → 레코드. deleted 는 변경 추적으로 지운 WCHAR 구간, tail 은 문단 뒤에 붙일 자식 레코드(구역 끝 메모 목록 등) */
export function para(pieces: Piece[], o: ParaOpts = {}): Buffer {
  const lv = o.level ?? 0, text: Buffer[] = [], ctrls: Buffer[] = []
  for (const p of pieces) {
    if (typeof p === "string") { text.push(wstr(p)); continue }
    text.push(Buffer.concat([u16(p.ch), idBytes(p.id), Buffer.alloc(8), u16(p.ch)]))
    if (p.ch === 4) continue // 필드 끝: CTRL_HEADER 없음
    ctrls.push(rec(0x47, lv + 1, Buffer.concat([idBytes(p.id), p.data ?? Buffer.alloc(0)])))
    if (p.kids) ctrls.push(p.kids(lv + 2))
  }
  const body = Buffer.concat([...text, u16(13)])
  const head = Buffer.alloc(24)
  head.writeUInt32LE(body.length / 2, 0)
  head.writeUInt16LE(o.shape ?? 0, 8)
  head.writeUInt16LE(1, 12)
  const ranges = (o.deleted ?? []).map(([s, e]) => u32(s, e, 0x11 << 24))
  return Buffer.concat([rec(0x42, lv, head), rec(0x43, lv + 1, body), rec(0x44, lv + 1, u32(0, 0)),
    ...(ranges.length ? [rec(0x46, lv + 1, Buffer.concat(ranges))] : []), ...ctrls, o.tail ?? Buffer.alloc(0)])
}
/** 글 목록: LIST_HEADER + 문단들(같은 수준) */
export const list = (level: number, paras: Piece[][]): Buffer =>
  Buffer.concat([rec(0x48, level, Buffer.concat([u16(paras.length), Buffer.alloc(14)])), ...paras.map(p => para(p, { level }))])

export const headfoot = (id: "head" | "foot", ...paras: Piece[][]): Piece => ({ ch: 16, id, data: u32(0, 1), kids: lv => list(lv, paras) })
/** 자동 번호: 종류(0 쪽·1 각주·6 전체 쪽수 …), 번호 모양, 저장 번호, 사용자 기호 */
export const atno = (type: number, num: number, o: { format?: number; user?: string; before?: string; after?: string } = {}): Piece =>
  ({ ch: 18, id: "atno", data: Buffer.concat([u32(type | ((o.format ?? 0) << 4)), u16(num, code(o.user), code(o.before), code(o.after))]) })
const code = (s: string | undefined): number => (s ? s.charCodeAt(0) : 0)
export const footnote = (num: number, text: Piece[], o: { user?: string; end?: boolean } = {}): Piece =>
  ({ ch: 17, id: o.end ? "en  " : "fn  ", data: Buffer.concat([u16(num, code(o.user), 0, 0x29), u32(0)]), kids: lv => list(lv, [text]) })
/** 구역 정의 + 각주·미주 모양(번호 모양 코드) */
export const secd = (noteFormat = 0, endFormat = 0): Piece => ({
  ch: 2, id: "secd", data: Buffer.alloc(44),
  kids: lv => Buffer.concat([rec(0x49, lv, Buffer.alloc(40)), ...[noteFormat, endFormat].map(f => rec(0x4a, lv, Buffer.concat([u32(f), u16(0, 0, 0x29), Buffer.alloc(18)])))]),
})

export interface Numbering { formats: string[]; codes?: number[]; starts?: number[] }
export interface Shape { head?: number; level?: number; num?: number }
/** DocInfo: 문단 모양(머리 종류·수준·번호 id)·번호 정의, 글자 모양 하나 */
export function docInfo(o: { shapes?: Shape[]; numberings?: Numbering[]; sections?: number; extra?: Buffer[] } = {}): Buffer {
  const shapes = o.shapes ?? [{}], numberings = o.numberings ?? []
  const counts = Buffer.alloc(72)
  counts.writeInt32LE(1, 36); counts.writeInt32LE(numberings.length, 44); counts.writeInt32LE(shapes.length, 52)
  const cs = Buffer.alloc(74)
  // 장평·상대 크기 100%, 음영 없음. 0 이면 한컴처럼 글이 점으로 줄어 그려지지 않는다
  cs.fill(100, 14, 21); cs.fill(100, 28, 35); cs.writeUInt32LE(1000, 42); cs.writeUInt32LE(0xffffffff, 60)
  const out = [rec(0x10, 0, Buffer.concat([u16(o.sections ?? 1, 1, 1, 1, 1, 1, 1), u32(0, 0, 0)])), rec(0x11, 0, counts), ...(o.extra ?? []), rec(0x15, 1, cs)]
  for (const n of numberings) {
    const p = Array.from({ length: 7 }, (_, l) => { const f = n.formats[l] ?? ""; return Buffer.concat([u32((n.codes?.[l] ?? 0) << 5), u16(0, 0), u32(0xffffffff), u16(f.length), wstr(f)]) })
    out.push(rec(0x17, 1, Buffer.concat([...p, u16(1), ...Array.from({ length: 7 }, (_, l) => u32(n.starts?.[l] ?? 1))])))
  }
  for (const s of shapes) {
    const d = Buffer.alloc(58)
    d.writeUInt32LE((((s.head ?? 0) << 23) | ((s.level ?? 0) << 25)) >>> 0, 0)
    d.writeUInt16LE(s.num ?? 0, 30)
    d.writeUInt32LE(s.level ?? 0, 54) // 5.1 판부터 수준을 따로도 적는다(HWPX 변환이 읽는 자리)
    out.push(rec(0x19, 1, d))
  }
  return Buffer.concat(out)
}

export interface PackOpts { info?: Buffer; compressed?: boolean; flags?: number; extra?: Record<string, Buffer>; rawSections?: Buffer[]; rawInfo?: Buffer }
/** 구역 레코드 → HWP5 CFB 문서. rawSections·rawInfo 는 압축까지 끝난 스트림을 그대로 */
export function pack(sections: Buffer[], o: PackOpts = {}): Buffer {
  const fh = Buffer.alloc(256)
  fh.write("HWP Document File", 0, "ascii")
  fh.writeUInt32LE(0x05010100, 32)
  fh.writeUInt32LE((o.flags ?? 0) | (o.compressed ? 1 : 0), 36)
  const z = (b: Buffer): Buffer => (o.compressed ? deflateRawSync(b) : b)
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/FileHeader", fh)
  CFB.utils.cfb_add(cfb, "/DocInfo", o.rawInfo ?? z(o.info ?? docInfo({ sections: (o.rawSections ?? sections).length })))
  ;(o.rawSections ?? sections.map(z)).forEach((s, i) => CFB.utils.cfb_add(cfb, `/BodyText/Section${i}`, s))
  for (const [p, d] of Object.entries(o.extra ?? {})) CFB.utils.cfb_add(cfb, p, d)
  return Buffer.from(CFB.write(cfb, { type: "buffer" }))
}
/** HWPX 의 구역 XML 모두 */
export async function sectionXmls(hwpx: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(hwpx)
  return (await Promise.all(Object.keys(zip.files).filter(n => /section\d+\.xml$/.test(n)).sort().map(n => zip.file(n)!.async("string")))).join("")
}
