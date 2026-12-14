/** 65회차 .ppt 시험용 픽스처: [MS-PPT]·[MS-ODRAW] 레코드를 그 자리에서 짠다 (OLE2 는 cfb 패키지로 감싼다) */
import CFB from "cfb"

export const u8 = (...vs: number[]) => Buffer.from(vs)
export const u16 = (...vs: number[]) => { const b = Buffer.alloc(2 * vs.length); vs.forEach((v, i) => b.writeUInt16LE(v & 0xffff, i * 2)); return b }
export const u32 = (...vs: number[]) => { const b = Buffer.alloc(4 * vs.length); vs.forEach((v, i) => b.writeUInt32LE(v >>> 0, i * 4)); return b }
export const cat = (...bs: Buffer[]) => Buffer.concat(bs)
export const utf16 = (s: string) => Buffer.from(s, "utf16le")

/** 레코드 머리(ver 4비트 + instance 12비트, type, len) + 데이터 */
export const rec = (type: number, data: Buffer, ver = 0, instance = 0) => cat(u16((instance << 4) | ver, type), u32(data.length), data)
/** 그릇 레코드 */
export const box = (type: number, kids: Buffer[], instance = 0) => rec(type, cat(...kids), 0xf, instance)

// TextTypeEnum
export const TITLE = 0, BODY = 1, NOTES = 2, OTHER = 4

/** 글 하나: TextHeaderAtom + TextCharsAtom + 뒤따르는 레코드(StyleTextPropAtom·메타 글자) */
export const text = (type: number, s: string, ...after: Buffer[]) => [rec(0x0f9f, u32(type)), rec(0x0fa0, utf16(s)), ...after]
export const outlineRef = (i: number) => [rec(0x0f9e, u32(i))]
export const placeholder = (id: number) => rec(0x0bc3, cat(u32(0), u8(id, 0, 0, 0)))
/** 꼬리표 "___PPT9" 안 레코드들 */
export const pp9Tags = (records: Buffer[]) => box(0x1388, [box(0x138a, [rec(0x0fba, utf16("___PPT9")), rec(0x138b, cat(...records))])])

/** 문단 run·글자 run (기본은 아무 속성도 없는 표지 0) */
export const pf = (count: number, lvl = 0, props = u32(0)) => cat(u32(count), u16(lvl), props)
export const cf = (count: number, props = u32(0)) => cat(u32(count), props)
export const style = (...runs: Buffer[]) => rec(0x0fa1, cat(...runs))
/** 글머리 켬·끔을 적은 TextPFException */
export const bullet = (on: boolean) => cat(u32(1), u16(on ? 1 : 0))
/** StyleTextProp9 항목: 자동 번호 [체계, 시작 번호] 또는 없음 */
export const prop9 = (...items: ([number, number] | null)[]) =>
  rec(0x0fac, cat(...items.map(n => cat(n ? cat(u32(0x3000000), u16(1, n[0], n[1])) : u32(0), u32(0, 0)))))

/** 속성표(OfficeArtFOPT 0xF00B): [속성 번호, 값 또는 복합 속성 바이트] */
export const fopt = (...props: [number, number | Buffer][]) => rec(0xf00b, cat(
  ...props.map(([id, v]) => (typeof v === "number" ? cat(u16(id), u32(v)) : cat(u16(id | 0x8000), u32(v.length)))),
  ...props.flatMap(([, v]) => (typeof v === "number" ? [] : [v]))), 3, props.length)

export interface Shape { fopt?: Buffer; data?: Buffer[]; box?: Buffer[] }
export const shape = (s: Shape) => box(0xf004, [
  rec(0xf00a, u32(1024, 0xa00), 2, 1),
  ...(s.fopt ? [s.fopt] : []),
  ...(s.data ? [box(0xf011, s.data)] : []),
  ...(s.box ? [box(0xf00d, s.box)] : []),
])
export const textBox = (s: string, ...after: Buffer[]) => shape({ box: text(OTHER, s, ...after) })
const group = box(0xf004, [rec(0xf009, Buffer.alloc(16), 1), rec(0xf00a, u32(1, 0x5), 2)])
export const drawing = (shapes: Buffer[]) => box(0x040c, [box(0xf002, [box(0xf003, [group, ...shapes])])])

/** FBSE: Pictures 스트림의 foDelay 자리를 가리킨다 */
export const fbse = (kind: number, foDelay: number) =>
  rec(0xf007, cat(u8(kind, kind), Buffer.alloc(16, 9), u16(0xff), u32(0, 1, foDelay), Buffer.alloc(4)), 2, kind)

export interface Slide {
  shapes: Buffer[]
  /** 슬라이드 목록에서 이 슬라이드 뒤에 오는 레코드들 */
  list?: Buffer[]
  /** 노트 슬라이드의 도형들 */
  notes?: Buffer[]
}
export interface DeckOptions {
  /** 주 마스터의 TextMasterStyleAtom 들 */
  master?: Buffer[]
  /** DocumentTextInfoContainer 안 레코드들 */
  environment?: Buffer[]
  bstore?: Buffer[]
  pictures?: Buffer
  /** DocumentAtom.firstSlideNumber */
  firstSlideNumber?: number
  /** 슬라이드 레코드 종류를 망가뜨릴 슬라이드(0부터) */
  broken?: number
}

/** persist 1 = 문서, 2.. = 슬라이드, 그 뒤 노트, 끝이 주 마스터 */
export function deck(slides: Slide[], o: DeckOptions = {}): ArrayBuffer {
  const MAIN = 0x80000000
  const noted = slides.map((s, i) => (s.notes ? i : -1)).filter(i => i >= 0)
  const mainPersist = 2 + slides.length + noted.length
  const entry = (persistId: number, id: number) => rec(0x03f3, u32(persistId, 0, 0, id, 0))
  const slideAtom = (master: number) => rec(0x03ef, cat(Buffer.alloc(12), u32(master, 0), Buffer.alloc(4)), 2)
  const parts: Buffer[] = []
  const offsets: [number, number][] = []
  let at = 0
  const put = (b: Buffer, id?: number) => { if (id !== undefined) offsets.push([id, at]); parts.push(b); at += b.length }
  put(box(0x03e8, [
    rec(0x03e9, cat(Buffer.alloc(32), u16(o.firstSlideNumber ?? 1), Buffer.alloc(6)), 1),
    ...(o.environment ? [box(0x03f2, o.environment)] : []),
    ...(o.bstore ? [box(0x040b, [box(0xf000, [box(0xf001, o.bstore, Math.min(o.bstore.length, 4095))])])] : []),
    box(0x0ff0, [entry(mainPersist, MAIN)], 1),
    box(0x0ff0, slides.flatMap((s, i) => [entry(2 + i, 256 + i), ...(s.list ?? [])]), 0),
    ...(noted.length ? [box(0x0ff0, noted.map((_, k) => entry(2 + slides.length + k, 512 + k)), 2)] : []),
  ]), 1)
  slides.forEach((s, i) => put(box(i === o.broken ? 0x0fff : 0x03ee, [slideAtom(MAIN), drawing(s.shapes)]), 2 + i))
  noted.forEach((i, k) => put(box(0x03f0, [rec(0x03f1, u32(256 + i, 0), 1), drawing(slides[i].notes!)]), 2 + slides.length + k))
  put(box(0x03f8, [slideAtom(0), ...(o.master ?? [])]), mainPersist)
  const dirAt = at
  put(rec(0x1772, cat(...offsets.map(([id, off]) => u32(id | (1 << 20), off)))))
  const editAt = at
  put(rec(0x0ff5, cat(u32(0), u8(0, 0, 0, 3), u32(0, dirAt, 1, 100), Buffer.alloc(4))))
  return cfbFile(cat(...parts), editAt, o.pictures)
}

/** 슬라이드 레코드 n 개가 서로 겹쳐 끝의 그림 그릇 하나를 함께 가리키는 파일 */
export function overlapped(n: number, draw: Buffer): ArrayBuffer {
  const doc = box(0x03e8, [rec(0x03e9, Buffer.alloc(40), 1), box(0x0ff0, Array.from({ length: n }, (_, i) => rec(0x03f3, u32(2 + i, 0, 0, 256 + i, 0))), 0)])
  // 슬라이드 머리 8바이트 + 다음 머리들을 덮는 모르는 레코드의 머리 8바이트
  const heads = Array.from({ length: n }, (_, i) => cat(u16(0xf, 0x03ee), u32(16 * (n - i) - 8 + draw.length), u16(0, 0x0bad), u32(16 * (n - i - 1))))
  const dirAt = doc.length + 16 * n + draw.length
  const dir = rec(0x1772, cat(u32(1 | (1 << 20), 0), ...heads.map((_, i) => u32((2 + i) | (1 << 20), doc.length + i * 16))))
  return cfbFile(cat(doc, ...heads, draw, dir, rec(0x0ff5, cat(u32(0), u8(0, 0, 0, 3), u32(0, dirAt, 1, 100), Buffer.alloc(4)))), dirAt + dir.length)
}

export function cfbFile(doc: Buffer, editAt: number, pictures?: Buffer): ArrayBuffer {
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/PowerPoint Document", doc)
  CFB.utils.cfb_add(cfb, "/Current User", rec(0x0ff6, cat(u32(0x14, 0xe391c05f, editAt), u8(0, 0, 0xf4, 3, 3, 0, 0, 0), u32(8))))
  if (pictures) CFB.utils.cfb_add(cfb, "/Pictures", pictures)
  const out = Buffer.from(CFB.write(cfb, { type: "buffer" }) as Uint8Array)
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer
}
