/** 52차 리뷰 HWP→HWPX 변환기 재현 공용: HWP5 레코드·문단·CFB 문서를 시험 안에서 합성한다 */
import { createRequire } from "node:module"
import { deflateRawSync } from "node:zlib"
import { buildHwp3, PREAMBLE, para as hwp3Para } from "./review51-hwp3.js"

const CFB = createRequire(import.meta.url)("cfb")

export const rec = (tagId: number, level: number, data: Buffer): Buffer => {
  if (data.length >= 0xfff) {
    const h = Buffer.alloc(8)
    h.writeUInt32LE(((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (0xfff << 20)) >>> 0, 0)
    h.writeUInt32LE(data.length, 4)
    return Buffer.concat([h, data])
  }
  const h = Buffer.alloc(4)
  h.writeUInt32LE(((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (data.length << 20)) >>> 0, 0)
  return Buffer.concat([h, data])
}
export const utf16 = (s: string): Buffer => Buffer.from(s, "utf16le")

/** 확장 컨트롤 글자(8 WCHAR): 컨트롤 id 4글자 */
export function ctrlChar(code: number, id: string): Buffer {
  const b = Buffer.alloc(16)
  b.writeUInt16LE(code, 0)
  b.write(id.split("").reverse().join(""), 2, "latin1")
  b.writeUInt16LE(code, 14)
  return b
}
/** CTRL_HEADER 데이터 앞 4바이트(컨트롤 id 거꾸로) */
export const ctrlIdBytes = (id: string): Buffer => Buffer.from(id.split("").reverse().join(""), "latin1")

/** 문단: 글(끝 CR 제외), 수준, 더 붙일 자식 레코드, 글자 모양 구간 [위치, id], 컨트롤 마스크 */
export function para(text: Buffer, level = 0, kids: Buffer[] = [], runs: Array<[number, number]> = [[0, 0]], ctrlMask = 0): Buffer {
  const body = Buffer.concat([text, Buffer.from([0x0d, 0])])
  const header = Buffer.alloc(24)
  header.writeUInt32LE(body.length / 2, 0)
  header.writeUInt32LE(ctrlMask, 4)
  header.writeUInt16LE(runs.length & 0xffff, 12)
  const cs = Buffer.alloc(8 * runs.length)
  runs.forEach(([p, id], i) => { cs.writeUInt32LE(p, i * 8); cs.writeUInt32LE(id, i * 8 + 4) })
  return Buffer.concat([rec(0x42, level, header), rec(0x43, level + 1, body), rec(0x44, level + 1, cs), ...kids])
}

export interface PackOpts { docInfo?: Buffer; rawDocInfo?: Buffer; compressed?: boolean; extra?: Record<string, Buffer>; rawSections?: Buffer[] }

/** 구역 레코드 바이트 → HWP5 CFB 문서 */
export function packHwp5(sections: Buffer[], o: PackOpts = {}): Buffer {
  const fileHeader = Buffer.alloc(256)
  fileHeader.write("HWP Document File", 0, "ascii")
  fileHeader.writeUInt32LE(0x05010100, 32)
  fileHeader.writeUInt32LE(o.compressed ? 1 : 0, 36)
  const z = (b: Buffer) => (o.compressed ? deflateRawSync(b) : b)
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/FileHeader", fileHeader)
  CFB.utils.cfb_add(cfb, "/DocInfo", o.rawDocInfo ?? z(o.docInfo ?? Buffer.alloc(0)))
  const secs = o.rawSections ?? sections.map(z)
  secs.forEach((s, i) => CFB.utils.cfb_add(cfb, `/BodyText/Section${i}`, s))
  for (const [p, d] of Object.entries(o.extra ?? {})) CFB.utils.cfb_add(cfb, p, d)
  return Buffer.from(CFB.write(cfb, { type: "buffer" }))
}

/** BORDER_FILL 그러데이션 채우기: 색 수 num, 실제로 적은 색 colors(색 수가 2 를 넘으면 색 위치 칸도 앞에 둔다) */
export function gradationBorderFill(num: number, colors: number[] = []): Buffer {
  const head = Buffer.alloc(32 + 4 + 1 + 16 + 4)
  let o = 32
  head.writeUInt32LE(4, o); o += 4 // 채우기 종류: 그러데이션
  head.writeUInt8(1, o); o += 1 // 유형
  o += 16 // 각도·중심 x·y·번짐
  head.writeInt32LE(num, o)
  const pos = Buffer.alloc(colors.length > 2 ? 4 * colors.length : 0)
  const cols = Buffer.alloc(4 * colors.length)
  colors.forEach((c, i) => { cols.writeUInt32LE(c, 4 * i); if (pos.length) pos.writeUInt32LE(i * 50, 4 * i) })
  // 추가 정보 길이 0, 그러데이션 투명도
  return rec(0x14, 0, Buffer.concat([head, pos, cols, Buffer.alloc(4), Buffer.from([0])]))
}
/** 테두리 하나(그러데이션) 든 문서 */
export const gradationDoc = (num: number, colors: number[] = []): Buffer => packHwp5([para(utf16("본문"))], { docInfo: gradationBorderFill(num, colors) })

/** 사각형 그리기 개체 앵커 문단: 행렬 쌍 수 n, 실제로 적은 쌍 written, 행렬 뒤(선·채우기·그림자) tail */
export function rectGso(n: number, written = 0, tail = Buffer.alloc(0)): Buffer {
  const ctrl = Buffer.concat([ctrlIdBytes("gso "), Buffer.alloc(42)])
  ctrl.writeUInt32LE(1, 4) // 글자처럼
  const comp = Buffer.concat([Buffer.alloc(8 + 44 + 48 + 96 * written), tail])
  comp.write("cer$cer$", 0, "latin1")
  comp.writeUInt16LE(n, 50)
  return para(ctrlChar(11, "gso "), 0, [rec(0x47, 1, ctrl), rec(0x4c, 2, comp)], [[0, 0]], 1 << 11)
}
/** 그리기 개체 행렬 뒤: 선(색·굵기·속성·윤곽) 다음 그러데이션 채우기, 색 수 num */
export function gradationTail(num: number): Buffer {
  const b = Buffer.alloc(13 + 4 + 1 + 16 + 4 + 4 + 1)
  b.writeUInt32LE(4, 13)
  b.writeInt32LE(num, 13 + 4 + 1 + 16)
  return b
}
export const matrixDoc = (count: number, n = 0xffff, written = 0): Buffer =>
  packHwp5([Buffer.concat(Array.from({ length: count }, () => rectGso(n, written)))], { compressed: true })

/** 메모 필드(%unk "MEMO/…") CTRL_HEADER: 메모 번호 n */
function memoField(n: number, level: number): Buffer {
  const cmd = utf16(`MEMO/0/${n}/0/0/작성자/`)
  const len = Buffer.alloc(2)
  len.writeUInt16LE(cmd.length / 2)
  return rec(0x47, level, Buffer.concat([ctrlIdBytes("%unk"), Buffer.alloc(4), Buffer.alloc(1), len, cmd, Buffer.from([1, 0, 0, 0])]))
}
/** 메모 필드 k 개를 든 문단 글(필드 시작 3 + 글 + 필드 끝 4) */
const memoText = (k: number): Buffer =>
  Buffer.concat(Array.from({ length: k }, () => Buffer.concat([ctrlChar(3, "%unk"), utf16("가"), ctrlChar(4, "\0\0\0\0")])))
/**
 * 메모 사슬: 본문이 메모 1 을, 메모 i 글이 메모 i+1 을 fanout 번 가리킨다. 마지막 메모는 글 "메모 끝 글".
 * selfLoop 면 메모 1 글이 메모 1 을 가리킨다
 */
export function memoChain(depth: number, fanout = 2, selfLoop = false): Buffer {
  const memoKids: Buffer[] = []
  for (let i = 1; i <= depth; i++) {
    memoKids.push(rec(0x5d, 1, Buffer.from([i, 0, 0, 0])), rec(0x48, 1, Buffer.alloc(6)))
    const target = selfLoop ? i : i + 1
    if (selfLoop || i < depth) memoKids.push(para(memoText(fanout), 1, Array.from({ length: fanout }, () => memoField(target, 2)), [[0, 0]], 1 << 3))
    else memoKids.push(para(utf16("메모 끝 글"), 1))
    if (selfLoop) break
  }
  return packHwp5([para(memoText(1), 0, [memoField(1, 1), ...memoKids], [[0, 0]], 1 << 3)], { compressed: true })
}

/** 책갈피 컨트롤 CTRL_DATA 를 data 그대로 둔 문서 */
export function bookmarkDoc(data: Buffer): Buffer {
  const top = para(Buffer.concat([utf16("책갈피 앞 글"), ctrlChar(22, "bokm")]), 0, [rec(0x47, 1, ctrlIdBytes("bokm")), rec(0x57, 2, data)])
  return packHwp5([Buffer.concat([top, para(utf16("둘째 문단"))])], { compressed: true })
}
/** 묶음 머리 + 항목 하나(id 0x4000, 종류 type)까지만 있고 값이 없는 매개변수 묶음 */
export const truncatedParamSet = (type: number): Buffer => {
  const d = Buffer.alloc(10)
  d.writeUInt32LE(1, 2)
  d.writeUInt16LE(0x4000, 6)
  d.writeUInt16LE(type, 8)
  return d
}
/** 묶음 안 묶음 levels 겹 */
export const deepParamSet = (levels: number): Buffer => {
  const one = truncatedParamSet(0x8000)
  return Buffer.concat([...Array.from({ length: levels }, () => one), Buffer.alloc(6)])
}
/** 이름 항목(0x4000 문자열) 하나 든 매개변수 묶음 */
export function namedParamSet(name: string): Buffer {
  const d = Buffer.alloc(12)
  d.writeUInt32LE(1, 2)
  d.writeUInt16LE(0x4000, 6)
  d.writeUInt16LE(1, 8)
  d.writeUInt16LE(name.length, 10)
  return Buffer.concat([d, utf16(name)])
}

/** 글자 n 개, 글자마다 글자 모양 구간(번갈아 0·1). styles 를 주면 글자마다 글자 스타일 영역 태그(종류 1, 번호 i % styles)도 */
export function manyRunsDoc(n: number, styles = 0): Buffer {
  const runs: Array<[number, number]> = Array.from({ length: n }, (_, i) => [i, i & 1])
  const kids: Buffer[] = []
  if (styles) {
    const tags = Buffer.alloc(12 * n)
    for (let i = 0; i < n; i++) { tags.writeUInt32LE(i, 12 * i); tags.writeUInt32LE(i + 1, 12 * i + 4); tags.writeUInt32LE(((1 << 24) | (i % styles)) >>> 0, 12 * i + 8) }
    kids.push(rec(0x46, 1, tags))
  }
  return packHwp5([para(utf16("가".repeat(n)), 0, kids, runs)], { compressed: true })
}

/** 구역 둘, 둘째 구역 압축 스트림이 깨짐 */
export function brokenSecondSectionDoc(firstText = "첫 구역 글"): Buffer {
  const s0 = deflateRawSync(para(utf16(firstText)))
  const good1 = deflateRawSync(para(utf16("둘째 구역 글")))
  return packHwp5([], { compressed: true, rawSections: [s0, Buffer.concat([Buffer.from([0xff, 0xff, 0xff]), good1.subarray(3)])] })
}
/** HWP 3.x: 문단 "첫 문단" 뒤에 글자 수 60,001 인 비정상 문단 머리(파서가 PARTIAL_PARSE 로 읽기를 멈춤) */
export function hwp3PartialDoc(): ArrayBuffer {
  const s = "첫 문단"
  const bytes = Buffer.alloc(s.length * 2)
  ;[...s].forEach((c, i) => bytes.writeUInt16LE(c.charCodeAt(0), i * 2))
  const bad = Buffer.alloc(43)
  bad[0] = 1
  bad.writeUInt16LE(60_001, 1)
  bad.writeUInt16LE(1, 3)
  return buildHwp3(Buffer.concat([PREAMBLE, hwp3Para({ bytes, hchars: s.length }), bad]))
}

/** 구역 n 개 */
export const manySectionsDoc = (n: number): Buffer => packHwp5(Array.from({ length: n }, (_, i) => para(utf16(`구역 ${i} 글`))), { compressed: true })

/** BIN_DATA 확장자 글 ext(스토리지 이름엔 확장자 없음) */
export function binExtDoc(ext: string): Buffer {
  const e = utf16(ext)
  const bd = Buffer.alloc(6 + e.length)
  bd.writeUInt16LE(1, 0) // 포함
  bd.writeUInt16LE(1, 2) // 스토리지 id 1
  bd.writeUInt16LE(ext.length, 4)
  e.copy(bd, 6)
  return packHwp5([para(utf16("본문"))], { docInfo: rec(0x12, 0, bd), extra: { "/BinData/BIN0001": Buffer.from("그림 아닌 바이트") } })
}

/** FACE_NAME: 글꼴 유형 정보 표시(0x40)는 있는데 정보가 typeInfo 바이트뿐 */
export function faceNameDoc(typeInfo: Buffer): Buffer {
  const name = utf16("명조")
  const d = Buffer.alloc(3)
  d[0] = 0x40
  d.writeUInt16LE(2, 1)
  const idm = Buffer.alloc(4 * 18)
  idm.writeInt32LE(1, 4) // 한글 글꼴 1개
  return packHwp5([para(utf16("본문"))], { docInfo: Buffer.concat([rec(0x11, 0, idm), rec(0x13, 0, Buffer.concat([d, name, typeInfo]))]) })
}

/** 책갈피 컨트롤 n 개, 컨트롤마다 뒤에 NUL 글자 하나(토큰을 내지 않는 글자 컨트롤): 컨트롤 바로 뒤 자리가 비어 빈 글을 끼운다 */
export function ctrlNulDoc(n: number): Buffer {
  const one = Buffer.concat([ctrlChar(22, "bokm"), Buffer.from([0, 0])])
  const kids = Array.from({ length: n }, () => rec(0x47, 1, ctrlIdBytes("bokm")))
  return packHwp5([para(Buffer.concat(Array.from({ length: n }, () => one)), 0, kids)], { compressed: true })
}

/** 글상자 문단(수준 level): 목록 머리(제 목록 id·다음 id)와 문단 */
function textBox(level: number, id: number, next: number, paras: Buffer[] = []): Buffer[] {
  const ctrl = Buffer.concat([ctrlIdBytes("gso "), Buffer.alloc(42)])
  ctrl.writeUInt32LE(1, 4) // 글자처럼
  const comp = Buffer.alloc(8 + 44 + 48 + 13 + 4 + 4 + 16 + 6)
  comp.write("cer$cer$", 0, "latin1")
  const head = Buffer.alloc(34)
  head.writeUInt32LE(id, 20)
  head.writeUInt32LE(next, 24)
  return [rec(0x47, level + 1, ctrl), rec(0x4c, level + 2, comp), rec(0x48, level + 3, head), ...paras]
}
/** 줄 정보(첫 줄 세로 위치) 하나 */
const lineSeg = (level: number, vpos: number): Buffer => { const b = Buffer.alloc(36); b.writeInt32LE(vpos, 4); return rec(0x45, level, b) }
/**
 * 연결 글상자 A(목록 1 → 2)의 첫 문단에 글상자 C(목록 2), 둘째 문단(첫 줄이 앞 문단보다 위라 사슬의 다음 몫)에 글상자 B(목록 2).
 * C 가 둘째 몫을 펼치면 그 안의 B 가 같은 몫을 다시 펼친다
 */
export function linkedCycleDoc(): Buffer {
  const inner = (text: string, vpos: number): Buffer =>
    para(Buffer.concat([utf16(text), ctrlChar(11, "gso ")]), 3, [lineSeg(4, vpos), ...textBox(3, 2, 0)], [[0, 0]], 1 << 11)
  return packHwp5([para(ctrlChar(11, "gso "), 0, textBox(0, 1, 2, [inner("첫째 몫", 1000), inner("둘째 몫", 0)]), [[0, 0]], 1 << 11)], { compressed: true })
}

/**
 * 연결 글상자 사슬 n 개를 문단 하나의 자식 개체 요소로만 둔다(글상자를 그리지는 않고 사슬만 센다): 글상자 i 는 목록 id i+1, 다음 i+2.
 * 개체 요소 4바이트 + 목록 머리 32바이트라 상자 하나가 36바이트
 */
export function linkedChainDoc(n: number): Buffer {
  const kids: Buffer[] = []
  for (let i = 0; i < n; i++) {
    const head = Buffer.alloc(28)
    head.writeUInt32LE(i + 1, 20)
    head.writeUInt32LE(i + 1 < n ? i + 2 : 0, 24)
    kids.push(rec(0x4c, 1, Buffer.alloc(0)), rec(0x48, 2, head))
  }
  return packHwp5([para(utf16("사슬"), 0, kids)], { compressed: true })
}
