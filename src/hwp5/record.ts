/** HWP 5.x 레코드 리더, UTF-16LE 텍스트 추출, 스트림 압축해제 */

import type { ScriptKind } from "../script-tags.js"
import { inflateRawSync, inflateSync } from "zlib"
import { KordocError } from "../utils.js"
import { TOC_LEADER } from "../toc-entry.js"
import type { Edges } from "../table/layout-frames.js"
import { crc32 } from "./to-hwpx/zip-out.js"
import type { Ground, InvisibleReason } from "../invisible-text.js"
import { charShapeInvisibility, fillGround } from "./invisible.js"

// ─── 레코드 태그 상수 ────────────────────────────────

export const TAG_PARA_HEADER = 0x0042
export const TAG_PARA_TEXT = 0x0043
export const TAG_CHAR_SHAPE = 0x0044
export const TAG_PARA_SHAPE = 0x0045
/** 0x45의 스펙상 정체 — 본문 문단의 줄 조판 정보(HWPTAG_BEGIN+53). TAG_PARA_SHAPE는 역사적 오명 */
export const TAG_PARA_LINE_SEG = 0x0045
/** 문단 영역 태그 — [시작, 끝) WCHAR 위치 + 종류(상위 8비트)·데이터(하위 24비트) 12바이트씩 (HWPTAG_BEGIN+54) */
export const TAG_PARA_RANGE_TAG = 0x0046
/** 영역 태그 종류 — 변경 추적의 지운 구간 (HWPX deleteBegin~deleteEnd 와 같은 자리) */
export const RANGE_TRACK_DELETE = 0x11
export const TAG_CTRL_HEADER = 0x0047
export const TAG_LIST_HEADER = 0x0048
/** 구역 끝 메모 목록 — 메모 번호 DWORD, 뒤 LIST_HEADER·문단이 메모 글 (#180) */
export const TAG_MEMO_LIST = 0x005d
export const TAG_FOOTNOTE_SHAPE = 0x004a           // HWPTAG_BEGIN + 58 — 구역 정의의 각주·미주 모양
export const TAG_TABLE = 0x004d
export const TAG_SHAPE_COMPONENT = 0x004c           // HWPTAG_BEGIN + 60
export const TAG_SHAPE_COMPONENT_OLE = 0x0054       // HWPTAG_BEGIN + 68
export const TAG_SHAPE_COMPONENT_PICTURE = 0x0055   // HWPTAG_BEGIN + 69
export const TAG_SHAPE_COMPONENT_CONTAINER = 0x0056 // HWPTAG_BEGIN + 70
export const TAG_CTRL_DATA = 0x0057                 // HWPTAG_BEGIN + 71
export const TAG_EQEDIT = 0x0058

// DocInfo 태그 (스타일 정보 해석용) — HWPTAG_BEGIN(0x0010) 기준
export const TAG_DOCUMENT_PROPERTIES = 0x0010 // HWPTAG_BEGIN
export const TAG_ID_MAPPINGS = 0x0011      // HWPTAG_BEGIN + 1
export const TAG_BORDER_FILL = 0x0014      // HWPTAG_BEGIN + 4
export const TAG_BIN_DATA = 0x0012         // HWPTAG_BEGIN + 2
export const TAG_FACE_NAME = 0x0013        // HWPTAG_BEGIN + 3
export const TAG_DOC_CHAR_SHAPE = 0x0015   // HWPTAG_BEGIN + 5
export const TAG_NUMBERING = 0x0017        // HWPTAG_BEGIN + 7
export const TAG_BULLET = 0x0018           // HWPTAG_BEGIN + 8
export const TAG_DOC_PARA_SHAPE = 0x0019   // HWPTAG_BEGIN + 9
export const TAG_DOC_STYLE = 0x001a        // HWPTAG_BEGIN + 10

// 특수 문자 코드 (UTF-16LE) — HWP 5.0 바이너리 스펙 + rhwp 검증
// 3가지 카테고리: char(2바이트), inline(16바이트), extended(16바이트)
// char:     0, 13, 24-31           — 제어문자만, 확장 데이터 없음
// inline:   4-9, 19-20             — 제어문자(2) + 확장(14) = 16바이트
// extended: 1-3, 10-12, 14-18, 21-23 — 제어문자(2) + 확장(14) = 16바이트
const CHAR_LINE = 0x0000        // char: 줄바꿈
const CHAR_SECTION_BREAK = 0x000a  // char: 강제 줄 나눔(line break, 2바이트). 구역/단 정의는 코드2(extended)라 혼동 주의
const CHAR_PARA = 0x000d        // char: 문단 끝
const CHAR_TAB = 0x0009         // inline: 탭
const CHAR_HYPHEN = 0x0018      // char: 하이픈 (스펙 코드 24 — pyhwp HYPHEN, hwp3 SIMPLE_CTRL 24/25와 동일)
const CHAR_NBSP = 0x001e        // char: 묶음 빈칸(비분리 공백, 스펙 코드 30 — pyhwp NONBREAK_SPACE)
const CHAR_FIXED_WIDTH = 0x001f // char: 고정폭 빈칸 (스펙 코드 31 — pyhwp FIXWIDTH_SPACE). 25~29(0x19~0x1d)는 예약

// FileHeader 플래그
export const FLAG_COMPRESSED = 1 << 0
export const FLAG_ENCRYPTED = 1 << 1
export const FLAG_DISTRIBUTION = 1 << 2
export const FLAG_DRM = 1 << 4
/** 변경 내용 추적 문서 — 한컴은 이 비트가 서 있으면 BodyText(지금 내용)가 아니라 ViewText(지운 글까지 표시한 사본)를 그린다 */
export const FLAG_TRACK_CHANGES = 1 << 14

// ─── 레코드 구조 ─────────────────────────────────────

export interface HwpRecord {
  tagId: number
  level: number
  size: number
  data: Buffer
}

export interface HwpFileHeader {
  signature: string
  versionMajor: number
  /** 부 버전(5.1.0.1 의 1) */
  versionMinor: number
  flags: number
}

export function appendTrackDeleteRanges(data: Buffer, ranges: Array<[number, number]>): void {
  for (let offset = 0; offset + 11 < data.length; offset += 12) {
    const from = data.readUInt32LE(offset), to = data.readUInt32LE(offset + 4)
    if (data.readUInt32LE(offset + 8) >>> 24 === RANGE_TRACK_DELETE && to > from) ranges.push([from, to])
  }
}

// ─── 레코드 리더 ─────────────────────────────────────

/**
 * 문서 하나의 최대 레코드 수: 바이트는 압축 해제 상한(구역 합 100MB)이 막고, 이 값은 레코드 객체 메모리(개당 약 200바이트)를 막는다.
 * 빈 레코드만 든 19KB 파일이 400만 개로 RSS 892MB 를 써서 150만(약 300MB)으로 둔다. 코퍼스에서 가장 많은 문서는 hwp5/big_file.hwp
 * (한 구역 638,984개)다. 넘으면 PARTIAL_PARSE 로 알린다. 종전 구역당 50만은 big_file 뒤쪽 문단 22%를 경고 없이 버렸다
 */
export const MAX_RECORDS = 1_500_000

/** 문서 속성(DOCUMENT_PROPERTIES) 몫의 바이트. 한글 2024 가 열기 암호를 걸어 저장한 문서는 첫 레코드 앞에 채움 256바이트가 붙는다
 *  (표본의 구역 수 자리가 48,830, 뒤 26바이트가 본디 값) */
export const docPropertiesBytes = (data: Buffer): Buffer => data.length === 256 + 26 ? data.subarray(256) : data

/** 레코드를 하나씩: 배열로 모으지 않아 개수 상한이 없다(가리기처럼 스트림을 한 번 훑고 마는 쪽) */
export function* iterateRecords(data: Buffer): Generator<HwpRecord> {
  let offset = 0
  while (offset + 4 <= data.length) {
    const header = data.readUInt32LE(offset)
    offset += 4
    let size = (header >> 20) & 0xfff
    if (size === 0xfff) {
      if (offset + 4 > data.length) return
      size = data.readUInt32LE(offset)
      offset += 4
    }
    if (offset + size > data.length) return
    yield { tagId: header & 0x3ff, level: (header >> 10) & 0x3ff, size, data: data.subarray(offset, offset + size) }
    offset += size
  }
}

/** 레코드 배열: maxRecords 에서 멈추면(뒤 바이트는 읽지 않음) info.truncated, 마지막 레코드가 스트림 끝을 넘어 멈추면 info.cut 을 세운다 */
export function readRecords(data: Buffer, info?: { truncated?: boolean; cut?: boolean }, maxRecords = MAX_RECORDS): HwpRecord[] {
  const records: HwpRecord[] = []
  let offset = 0

  while (offset + 4 <= data.length) {
    if (records.length >= maxRecords) {
      if (info) info.truncated = true
      break
    }
    const header = data.readUInt32LE(offset)
    offset += 4

    const tagId = header & 0x3ff
    const level = (header >> 10) & 0x3ff
    let size = (header >> 20) & 0xfff

    // 확장 크기
    if (size === 0xfff) {
      if (offset + 4 > data.length) break
      size = data.readUInt32LE(offset)
      offset += 4
    }

    if (offset + size > data.length) { if (info) info.cut = true; break }
    records.push({ tagId, level, size, data: data.subarray(offset, offset + size) })
    offset += size
  }
  // 머리 4바이트가 안 되는 나머지. 0 뿐이면 잘린 것이 아니다: 압축하지 않은 배포용 구역은 AES 블록에 맞춘 0 채움이 남는다
  if (info && !info.truncated && data.subarray(offset).some(b => b !== 0)) info.cut = true

  return records
}

// ─── 스트림 압축 해제 ────────────────────────────────

/** 압축 해제 최대 크기 (100MB) — decompression bomb 방지 */
export const MAX_DECOMPRESS_SIZE = 100 * 1024 * 1024

/** 풀린 크기가 maxBytes 를 넘어 멈춘 해제 오류 (zlib maxOutputLength): 압축이 아닌 데이터의 해제 실패와 가른다 */
export function isOutputLimitError(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === "ERR_BUFFER_TOO_LARGE"
}

/** 해제하면서 저장된 검사값과 견준 결과. distribution 은 배포용 꼬리 꼴로 읽으라는 표시 */
export interface StreamCheck { damaged?: boolean; distribution?: boolean }

/**
 * 압축 데이터 뒤 꼬리의 검사값(푼 내용의 CRC32·크기)이 푼 내용과 다른가. raw deflate 는 한 비트가 바뀌어도 대개 끝까지 풀려 글만 달라진다
 * (실문서 본문에서 한 비트씩 바꾼 128건 중 96건이 경고 없이 다른 글). 꼬리는 스트림 끝 8바이트, 배포용은 끝 두 AES 블록의 앞 4바이트씩이다.
 * 코퍼스 구역·DocInfo 는 3,248개(배포용 20개 따로)가 같고, 꼬리 없는 202개와 CRC 칸이 0인 9개(전자결재 저장본 등)는 어긋남으로 보지 않는다
 */
function tailDamaged(data: Buffer, used: number, out: Buffer, distribution: boolean): boolean {
  const rest = data.length - used
  if (rest === 0 || (distribution && rest < 32)) return false
  if (rest < 8) return true // 해제가 꼬리까지 먹었다
  const crc = data.readUInt32LE(data.length - (distribution ? 32 : 8)), size = data.readUInt32LE(data.length - (distribution ? 16 : 4))
  return crc === 0 ? size !== 0 && size !== out.length : crc !== crc32(out) || size !== out.length
}

/** check 를 주면 꼬리의 검사값과 견줘 다르면 check.damaged 를 세운다(푼 바이트는 그대로 낸다) */
export function decompressStream(data: Buffer, maxBytes = MAX_DECOMPRESS_SIZE, check?: StreamCheck): Buffer {
  const opts = { maxOutputLength: maxBytes }
  if (data.length >= 2 && data[0] === 0x78) {
    try { return inflateSync(data, opts) } catch (err) {
      // 상한 초과는 zlib 꼴이 맞았다는 뜻: raw 로 다시 풀면 형식 오류로 바뀌어 상한 초과를 알 수 없다
      if (isOutputLimitError(err)) throw err
    }
  }
  if (!check) return inflateRawSync(data, opts)
  const { buffer, engine } = inflateRawSync(data, { ...opts, info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } }
  if (tailDamaged(data, engine.bytesWritten, buffer, !!check.distribution)) check.damaged = true
  return buffer
}

// ─── FileHeader 파싱 ─────────────────────────────────

export function parseFileHeader(data: Buffer): HwpFileHeader {
  if (data.length < 40) throw new KordocError("FileHeader가 너무 짧습니다 (최소 40바이트)")
  const sig = data.subarray(0, 32).toString("utf8").replace(/\0+$/, "")
  return {
    signature: sig,
    versionMajor: data[35],
    versionMinor: data[34],
    flags: data.readUInt32LE(36),
  }
}

// ─── 스타일 정보 구조 ────────────────────────────────

/** DocInfo에서 추출한 문단 모양 (PARA_SHAPE) */
export interface HwpParaShape {
  /** 문단 머리 종류 (attr1 bits 23-24): 0=없음, 1=개요, 2=번호, 3=글머리표 */
  headType: number
  /** 문단 수준 (attr1 bits 25-27): 0-6 → 1-7수준 */
  paraLevel: number
  /** 번호/글머리표 ID (1-based) — headType=2면 numbering, 3이면 bullet 인덱스 */
  numberingId: number
  /** 문단 위 간격 저장값(i32@16, HWPUNIT 의 2배. 홀수는 글자 단위 몫). 쪽 프리패스가 문단 기준 표의 자리를 잰다(hwp5/parser.ts spaceBefore) */
  spaceBefore: number
  /** 문단 테두리/배경 ID (u16@32, 1-based, 0 = 없음): 보이지 않는 글 판정이 문단 배경을 본다 (hwp5/invisible.ts) */
  borderFillId: number
  /** 체크형 글머리표가 켜져 있다 (속성2 u32@42 비트 7) */
  checked?: boolean
}

/** DocInfo BIN_DATA 항목 — binDataId(1-based 레코드 순서) → BinData 스토리지 매핑 */
export interface HwpBinDataItem {
  /** 0=link(외부 파일), 1=embedding, 2=storage */
  kind: "link" | "embed" | "storage"
  /** BinData 스토리지 엔트리 번호 — 스트림명 "BIN%04X.ext" (16진) */
  storageId: number
  /** 확장자 (예: "jpg") */
  extension: string
}

/** DocInfo NUMBERING — 문단 번호 정의 (7수준, 한/글 5.1 꼴은 10수준) */
export interface HwpNumbering {
  /** 수준별(0부터) 번호 형식 문자열 (예: "^1.") — ^N은 N수준 번호로 치환 */
  levelFormats: string[]
  /** 수준별 번호 모양 코드 (HWP 표 43: 0=숫자, 1=원숫자, 8=가나다, 12=일이삼, 13=一二三 등) */
  numberFormats: number[]
  /** 수준별 시작 번호 (5.0.2.5+, 기본 1) */
  startNumbers: number[]
}

/** DocInfo BULLET — 글머리표 문자 */
export interface HwpBullet {
  /** 글머리표 문자 (PUA 가능 — 출력 시 mapPuaText로 정규화됨), U+FFFF=이미지 글머리표 */
  char: string
  /** 체크형(머리 정보 속성 u32@0 비트 5)의 켜진 글자. 기록 끝 WCHAR 이고 없으면 "". 체크형이 아니면 undefined (to-hwpx/header.ts bullet 과 같은 해독) */
  checkedChar?: string
}

/** DocInfo에서 추출한 글자 모양 (CHAR_SHAPE) */
export interface HwpCharShape {
  /** 글꼴 크기 (단위: 0.1pt, 예: 100 = 10pt) */
  fontSize: number
  /**
   * 속성 플래그 (HWP5 바이너리 스펙 1.1 기준):
   * bit 0 = italic, bit 1 = bold, bit 2 = underline, bit 3 = outline
   * 검증 완료: 공식 스펙 + pyhwp/hwp.js 등 오픈소스 파서와 일치 (v1.7)
   */
  attrFlags: number
  /** 보이지 않는 글 후보(3pt 미만·음영 없는 흰 글자). 글 뒤의 바탕은 문단을 읽을 때 본다 (hwp5/invisible.ts) */
  invisible?: InvisibleReason
}

/** DocInfo에서 추출한 스타일 */
export interface HwpStyle {
  name: string
  /** 한글 이름 (UTF-16LE) */
  nameKo: string
  /** 연결된 charShape 인덱스 */
  charShapeId: number
  /** 연결된 paraShape 인덱스 */
  paraShapeId: number
  /** 스타일 타입: 0=paragraph, 1=character */
  type: number
}

/** DocInfo 파싱 결과 */
export interface HwpDocInfo {
  charShapes: HwpCharShape[]
  paraShapes: HwpParaShape[]
  styles: HwpStyle[]
  /** BIN_DATA 항목 (1-based binDataId → binData[id-1]) */
  binData: HwpBinDataItem[]
  /** NUMBERING 정의 (1-based numberingId → numberings[id-1]) */
  numberings: HwpNumbering[]
  /** BULLET 정의 (1-based bulletId → bullets[id-1]) */
  bullets: HwpBullet[]
  /** BORDER_FILL 의 보이는 변 (1-based borderFillId → borderEdges[id-1]) — 보이지 않는 틀 표 풀기 (v4.17.0) */
  borderEdges: Edges[]
  /** BORDER_FILL 이 칠하는 바탕 (1-based borderFillId → fills[id-1]). 흰 글자 후보가 있는 문서만: 없으면 바탕을 보지 않는다 (hwp5/invisible.ts) */
  fills?: Array<Ground | undefined>
  /** 문서 속성(DOCUMENT_PROPERTIES)의 구역 개수: 구역 수 상한을 넘은 문서의 실제 구역 수 알림용 */
  sectionCount?: number
}

/** length-prefixed UTF-16LE 문자열 읽기 (HWP WCHAR 배열) */
function readHwpString(data: Buffer, offset: number): { value: string; next: number } {
  if (offset + 2 > data.length) return { value: "", next: data.length }
  const len = data.readUInt16LE(offset)
  const start = offset + 2
  const end = start + len * 2
  if (len === 0 || end > data.length) return { value: "", next: start }
  return { value: data.subarray(start, end).toString("utf16le"), next: end }
}

/** FILETIME(1601년부터 100ns) → 한글처럼 지역 시각에 Z 를 붙인 꼴 (메모 만든 시각 — HWPX CreateDateTime 과 같은 꼴) */
export function fileTimeText(low: number, high: number): string {
  const d = new Date(Number((BigInt(high) * 2n ** 32n + BigInt(low)) / 10000n) - 11644473600000)
  const p2 = (n: number): string => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}Z`
}

/** DocInfo 레코드들에서 스타일 정보 추출 */
export function parseDocInfo(records: HwpRecord[]): HwpDocInfo {
  const charShapes: HwpCharShape[] = []
  const paraShapes: HwpParaShape[] = []
  const styles: HwpStyle[] = []
  const binData: HwpBinDataItem[] = []
  const numberings: HwpNumbering[] = []
  const bullets: HwpBullet[] = []
  const borderEdges: Edges[] = []
  const fills: Array<Ground | undefined> = []
  let sectionCount: number | undefined

  for (const rec of records) {
    // DOCUMENT_PROPERTIES: 구역 개수 u16@0
    if (rec.tagId === TAG_DOCUMENT_PROPERTIES && rec.data.length >= 2 && sectionCount === undefined) sectionCount = docPropertiesBytes(rec.data).readUInt16LE(0)

    // BORDER_FILL — 속성 u16@0 · 변 4개(왼/오/위/아래) @2+6k = 종류 u8(0 없음) · 굵기 u8 · COLORREF u32 (render/hwp5-scene 과 같은 해독).
    // 흰 선(0xFFFFFF)은 흰 바탕에 안 보인다
    if (rec.tagId === TAG_BORDER_FILL) {
      const seen = (k: number): boolean => {
        const o = 2 + 6 * k
        return rec.data.length >= o + 6 && rec.data[o] !== 0 && (rec.data.readUInt32LE(o + 2) & 0xffffff) !== 0xffffff
      }
      borderEdges.push({ l: seen(0), r: seen(1), t: seen(2), b: seen(3) })
      fills.push(fillGround(rec.data))
    }

    // PARA_SHAPE — 문단 모양 (rhwp doc_info.rs parse_para_shape)
    // attr1(u32@0) 비트 팩: bits 23-24 = 머리 종류, bits 25-27 = 문단 수준(3비트라 8~10수준도 6 으로 적힌다. 진짜 수준은 u32@54)
    // numberingId: u16@30 (attr1 4 + 여백/간격 i32*6 = 24 + tabDefId 2 → offset 30)
    if (rec.tagId === TAG_DOC_PARA_SHAPE && rec.data.length >= 4) {
      const attr1 = rec.data.readUInt32LE(0)
      const headType = (attr1 >>> 23) & 0x03
      const paraLevel = Math.max((attr1 >>> 25) & 0x07, rec.data.length >= 58 ? Math.min(rec.data.readUInt32LE(54), 9) : 0)
      const numberingId = rec.data.length >= 32 ? rec.data.readUInt16LE(30) : 0
      const spaceBefore = rec.data.length >= 20 ? rec.data.readInt32LE(16) : 0
      const checked = rec.data.length >= 46 && (rec.data.readUInt32LE(42) & 0x80) !== 0
      paraShapes.push({ headType, paraLevel, numberingId, spaceBefore, borderFillId: rec.data.length >= 34 ? rec.data.readUInt16LE(32) : 0, ...(checked ? { checked } : {}) })
    }

    // BIN_DATA — binDataId(레코드 순서 1-based) → 스토리지 ID(16진)/확장자 매핑
    // (rhwp doc_info.rs parse_bin_data: attr u16 → type/compression/status)
    if (rec.tagId === TAG_BIN_DATA && rec.data.length >= 2) {
      const attr = rec.data.readUInt16LE(0)
      const typeBits = attr & 0x000f
      if (typeBits === 0) {
        // link: absPath + relPath (외부 파일 — 스토리지 없음)
        binData.push({ kind: "link", storageId: 0, extension: "" })
      } else {
        const storageId = rec.data.length >= 4 ? rec.data.readUInt16LE(2) : 0
        const { value: extension } = readHwpString(rec.data, 4)
        binData.push({ kind: typeBits === 2 ? "storage" : "embed", storageId, extension })
      }
    }

    // NUMBERING — 문단 번호 정의 (rhwp doc_info.rs parse_numbering, HWP 표 40/41)
    if (rec.tagId === TAG_NUMBERING && rec.data.length >= 14) {
      const levelFormats: string[] = []
      const numberFormats: number[] = []
      const startNumbers: number[] = [1, 1, 1, 1, 1, 1, 1]
      let offset = 0
      const readLevel = (): void => {
        if (offset + 12 > rec.data.length) {
          levelFormats.push("")
          numberFormats.push(0)
          return
        }
        // 문단 머리 정보(12B): attr(u32) + widthAdjust(i16) + textDistance(i16) + charShapeId(u32). 번호 모양(표 43)은 0~16 이라 5비트
        const attr = rec.data.readUInt32LE(offset)
        numberFormats.push((attr >>> 5) & 0x1f)
        offset += 12
        // 번호 형식 문자열 (가변)
        const { value, next } = readHwpString(rec.data, offset)
        levelFormats.push(value)
        offset = next
      }
      for (let level = 0; level < 7; level++) readLevel()
      // 시작 번호 (u16) + 수준별 시작 번호 (5.0.2.5+, u32×7). 5.0.2.5 미만 레코드는 시작 번호에서 끝나고,
      // 한/글은 그 값을 1수준 시작 번호로만 쓰고 2수준 아래는 1부터 센다 (rhwp #10073, 한컴 2020 인쇄로 확인)
      let baseStart = 1
      if (offset + 2 <= rec.data.length) {
        baseStart = rec.data.readUInt16LE(offset) || 1
        offset += 2
      }
      for (let level = 0; level < 7; level++) {
        if (offset + 4 <= rec.data.length) {
          startNumbers[level] = rec.data.readUInt32LE(offset) || 1
          offset += 4
        } else {
          startNumbers[level] = level === 0 ? baseStart : 1
        }
      }
      // 8~10수준: 머리 정보·형식 문자열 셋 뒤에 시작 번호 셋 (to-hwpx/header.ts numbering 과 같은 해독). 없는 판은 형식 없는 수준
      if (rec.data.length - offset >= 3 * 14 + 12) {
        for (let level = 7; level < 10; level++) readLevel()
        for (let level = 7; level < 10; level++, offset += 4) startNumbers[level] = offset + 4 <= rec.data.length ? rec.data.readUInt32LE(offset) || 1 : 1
      }
      numberings.push({ levelFormats, numberFormats, startNumbers })
    }

    // BULLET — 글머리표 (rhwp doc_info.rs parse_bullet, HWP 표 44)
    // 머리 정보(12B) 다음 WCHAR가 글머리표 문자
    if (rec.tagId === TAG_BULLET && rec.data.length >= 14) {
      const code = rec.data.readUInt16LE(12)
      const picture = rec.data.length >= 18 && rec.data.readInt32LE(14) !== 0
      const on = rec.data.length >= 24 ? rec.data.readUInt16LE(rec.data.length - 2) : 0
      bullets.push({ char: code > 0 ? String.fromCharCode(code) : "•", ...((rec.data.readUInt32LE(0) & 0x20) !== 0 && !picture ? { checkedChar: on > 0x20 ? String.fromCharCode(on) : "" } : {}) })
    }

    if (rec.tagId === TAG_DOC_CHAR_SHAPE && rec.data.length >= 18) {
      // HWP5 CHAR_SHAPE 구조 (바이너리 스펙 1.1 기준):
      //   faceId: 7개 언어 * u16 = 14바이트 (offset 0-13)
      //   ratio:  7개 언어 * u8  =  7바이트 (offset 14-20)
      //   spacing: 7개 언어 * s8 =  7바이트 (offset 21-27)
      //   relSize: 7개 언어 * u8 =  7바이트 (offset 28-34)
      //   charOffset: 7개 언어 * s8 = 7바이트 (offset 35-41)
      //   baseSize: u32 at offset 42 (단위: 0.1pt)
      //   attrFlags: u32 at offset 46 (bit0=italic, bit1=bold) — 공식 스펙 검증 완료
      if (rec.data.length >= 50) {
        const fontSize = rec.data.readUInt32LE(42)  // 단위: 0.1pt
        const attrFlags = rec.data.readUInt32LE(46)
        const invisible = charShapeInvisibility(rec.data, fills)
        charShapes.push(invisible ? { fontSize, attrFlags, invisible } : { fontSize, attrFlags })
      } else {
        // 짧은 레코드 — 스타일 정보 없음
        charShapes.push({ fontSize: 0, attrFlags: 0 })
      }
    }

    if (rec.tagId === TAG_DOC_STYLE && rec.data.length >= 8) {
      try {
        // STYLE 구조: nameLen(u16) + name(UTF-16LE) + nameKoLen(u16) + nameKo(UTF-16LE)
        // + type(u8) + nextStyleId(u16) + langId(s16) + paraShapeId(u16) + charShapeId(u16)
        let offset = 0
        const nameLen = rec.data.readUInt16LE(offset); offset += 2
        const nameBytes = nameLen * 2
        const name = nameBytes > 0 && offset + nameBytes <= rec.data.length
          ? rec.data.subarray(offset, offset + nameBytes).toString("utf16le")
          : ""
        offset += nameBytes

        let nameKo = ""
        if (offset + 2 <= rec.data.length) {
          const nameKoLen = rec.data.readUInt16LE(offset); offset += 2
          const nameKoBytes = nameKoLen * 2
          if (nameKoBytes > 0 && offset + nameKoBytes <= rec.data.length) {
            nameKo = rec.data.subarray(offset, offset + nameKoBytes).toString("utf16le")
          }
          offset += nameKoBytes
        }

        // type(u8) + nextStyleId(u8) + langId(s16) + paraShapeId(u16) + charShapeId(u16)
        // 주의: nextStyleId는 스펙상 BYTE — 2바이트 스킵하면 paraShapeId가 256배수로 깨짐 (off-by-one 버그 수정)
        const type = offset < rec.data.length ? rec.data.readUInt8(offset) : 0; offset += 1
        offset += 1 // nextStyleId (BYTE)
        offset += 2 // langId
        const paraShapeId = offset + 2 <= rec.data.length ? rec.data.readUInt16LE(offset) : 0; offset += 2
        const charShapeId = offset + 2 <= rec.data.length ? rec.data.readUInt16LE(offset) : 0

        styles.push({ name, nameKo, charShapeId, paraShapeId, type })
      } catch {
        // 파싱 실패 — 스킵
      }
    }
  }

  const faint = charShapes.some(c => c.invisible === "color")
  return { charShapes, paraShapes, styles, binData, numberings, bullets, borderEdges, ...(faint ? { fills } : {}), ...(sectionCount !== undefined ? { sectionCount } : {}) }
}

// ─── UTF-16LE 텍스트 추출 (21가지 제어문자 처리) ─────

export type InlineControlResolver = (ctrlId: string) => string | null | undefined

/**
 * 확장 컨트롤(CTRL_HEADER 보유) 기반 인라인 치환 콜백.
 * - ctrlIdx: 문단 내 확장 컨트롤 등장 순서 (0-based, CTRL_HEADER 자식 레코드 순서와 1:1)
 * - ctrlId: u32 정규화 ID — 파일의 LE DWORD를 그대로 읽은 값 ("tbl " → 0x74626c20)
 * 인라인 컨트롤(4-9, 19-20 — CTRL_HEADER 없음)은 ctrlIdx = -1로 호출된다.
 */
/** deleted — 컨트롤 문자가 변경 추적으로 지운 구간에 있는가. position — 문단 WCHAR 순번 */
export type IndexedControlResolver = (ctrlIdx: number, ctrlId: number, deleted: boolean, position: number) => string | null | undefined

/** FIELD_BEGIN(0x03)/FIELD_END(0x04) 스택 페어링으로 복원한 필드 anchor 범위 */
export interface HwpFieldRange {
  /** state.text 기준 시작 인덱스 */
  start: number
  /** state.text 기준 끝 인덱스 (exclusive) */
  end: number
  /** FIELD_BEGIN 컨트롤의 확장 컨트롤 인덱스 (CTRL_HEADER 순서) */
  ctrlIdx: number
}

/** 문단 단위 PARA_TEXT 누적 상태 — 여러 PARA_TEXT 레코드에 걸친 컨트롤 인덱스/필드 스택 유지 */
export interface ParaTextState {
  text: string
  ctrlIdx: number
  fieldStack: Array<{ start: number; ctrlIdx: number }>
  fieldRanges: HwpFieldRange[]
  /** 레코드 끝 상위 서로게이트 반쪽과 □ 로 낸 자리 — 다음 레코드 첫 하위 반쪽과 한 글자로 되돌린다 */
  loneHigh?: number
  loneHighAt?: number
  /** 리터럴 "$"·"<" 를 LITERAL_DOLLAR_MARK·LITERAL_LT_MARK 한 글자로 — 본문 파서만 켠다. 필드 범위가 글자 위치라
   *  두 글자 "\$" 를 바로 넣지 않고, 필드 처리 뒤 본문 파서가 "\$" 로 바꾼다(escapeLiteralDollar 규약) */
  dollarMark?: boolean
  /** 채움 탭을 TOC_LEADER 표지로 — 본문 파서만 켜고 문단 글을 다 모은 뒤 takeTocLeaders 로 보통 탭이 된다 */
  tocLeaders?: boolean
  /** 글자 위치(문단 WCHAR 순번)의 첨자 종류 — 문단 글자 모양(PARA_CHAR_SHAPE) 위치표로 본문 파서가 채운다.
   *  있으면 첨자 글자를 <sup>·<sub> 로 감싼다(제어 문자·개체 자리에서는 닫는다) */
  scriptAt?: (pos: number) => ScriptKind | null
  /** 지금 열린 첨자 태그 */
  script?: ScriptKind | null
  /** 글자 위치(문단 WCHAR 순번)의 강조 키(굵게·기울임·취소선·밑줄 비트) — 있으면 보이는 글자마다 키가 바뀌는 자리를
   *  emphRuns 에 [state.text 위치, 키] 로 적는다(본문 파서가 인라인 강조 span 을 만든다) */
  emphAt?: (pos: number) => number
  emphRuns?: Array<[number, number]>
  /** 앞 PARA_TEXT 레코드까지의 WCHAR 수 — 글자 모양 위치는 문단 전체 기준 */
  wpos?: number
  /** 글자 위치(문단 WCHAR 순번)가 변경 추적으로 지운 구간인가 — 있으면 그 자리의 글자·탭·줄바꿈을 내지 않는다(최종본).
   *  컨트롤은 짝(CTRL_HEADER) 순번이 어긋나지 않게 종전대로 푼다 */
  deletedAt?: (pos: number) => boolean
  /** deletedAt 로 뺀 글자가 있었는가 */
  deletedText?: boolean
}

/** 리터럴 "$" 표지 (dollarMark) — 유니코드 비문자라 문서 글에 나오지 않는다 */
export const LITERAL_DOLLAR_MARK = "\uFDD0"
/** 리터럴 "<" 표지 (dollarMark 와 함께) — 첨자 태그(scriptAt)와 원문 글자 "<sub>" 를 가른다 (#122, escapeLiteralTags) */
export const LITERAL_LT_MARK = "\uFDD1"
const LITERAL_LT_TAG = /\uFDD1(?=\/?(?:u|sup|sub)>)/g

/** 필드 처리 뒤 리터럴 "<" 표지를 글로 — 태그 모양("<sub>"·"</sup>"·"<u>")이면 \<, 아니면 < (escapeLiteralTags 규약) */
export function resolveLiteralLt(text: string): string {
  return text.includes(LITERAL_LT_MARK) ? text.replace(LITERAL_LT_TAG, "\\<").replaceAll(LITERAL_LT_MARK, "<") : text
}

export function createParaTextState(): ParaTextState {
  return { text: "", ctrlIdx: 0, fieldStack: [], fieldRanges: [] }
}

export function extractText(data: Buffer): string {
  return extractTextWithControls(data)
}

/** 레거시 인터페이스 — ctrlId를 on-disk 바이트 순서 ASCII 문자열로 받는 resolver */
export function extractTextWithControls(data: Buffer, resolveControl?: InlineControlResolver): string {
  const state = createParaTextState()
  appendParaText(state, data, resolveControl
    ? (_idx, id) => resolveControl(ctrlIdToDiskAscii(id))
    : undefined)
  return state.text
}

/** u32 컨트롤 ID → on-disk 바이트 순서 ASCII (LE 저장이므로 역순 문자열, 예: 0x74626c20 → " lbt") */
function ctrlIdToDiskAscii(id: number): string {
  return String.fromCharCode(id & 0xff, (id >>> 8) & 0xff, (id >>> 16) & 0xff, (id >>> 24) & 0xff)
}

/** 한컴 PUA-A 접힘 영역 — HWP5 WCHAR 의 U+A000~U+A48C(이 글자 음절) ↔ U+F0000~U+F048C. 관찰 범위만 (v4.12.2) */
const HANCOM_FOLDED_PUA_START = 0xa000
const HANCOM_FOLDED_PUA_END = 0xa48c
const HANCOM_FOLDED_PUA_SHIFT = 0xf0000 - 0xa000

/** 접힌 한컴 기호 WCHAR 를 본디 코드로 편 글자. 접힘 영역 밖은 그대로 (파서와 HWPX 변환이 같이 쓴다) */
export function unfoldHancomPua(ch: number): string {
  return ch >= HANCOM_FOLDED_PUA_START && ch <= HANCOM_FOLDED_PUA_END ? String.fromCodePoint(ch + HANCOM_FOLDED_PUA_SHIFT) : String.fromCharCode(ch)
}

/** 확장 전용 컨트롤 문자 (CTRL_HEADER 자식 레코드 1개와 대응) — rhwp is_extended_only_ctrl_char */
export function isExtendedOnlyCtrlChar(ch: number): boolean {
  return (ch >= 1 && ch <= 3) || (ch >= 11 && ch <= 12) || (ch >= 14 && ch <= 18) || (ch >= 21 && ch <= 23)
}

/**
 * PARA_TEXT 레코드 1개를 상태에 누적.
 * 텍스트 추출 + 확장 컨트롤 인라인 치환 + FIELD_BEGIN/END 범위 추적을 동시에 수행한다.
 */
export function appendParaText(state: ParaTextState, data: Buffer, resolveControl?: IndexedControlResolver): void {
  let result = ""
  let i = 0
  const wbase = state.wpos ?? 0
  // 첨자 태그 전환 — 보이는 글자 앞에서 그 자리 글자 모양대로 열고, 제어 문자 앞에서는 닫는다
  const setScript = (want: ScriptKind | null): void => {
    const cur = state.script ?? null
    if (cur === want) return
    if (cur) result += `</${cur}>`
    if (want) result += `<${want}>`
    state.script = want
  }
  // 앞 레코드 끝의 상위 반쪽(□ 로 냈다)과 이 레코드 첫 하위 반쪽은 한 글자 — 문단 글이 여러 레코드로 나뉜 자리
  if (state.loneHighAt !== undefined) {
    const lo = data.length >= 2 ? data.readUInt16LE(0) : 0
    if (lo >= 0xdc00 && lo <= 0xdfff && state.loneHighAt === state.text.length - 1) {
      state.text = state.text.slice(0, -1) + String.fromCharCode(state.loneHigh!, lo)
      i = 2
    }
    state.loneHighAt = undefined
  }
  // 필드 범위는 state.text 기준 인덱스로 기록
  const base = state.text.length

  // charPos — 컨트롤 문자의 문단 WCHAR 위치 (지움 구간 판정용)
  const resolveAt = (byteOffset: number, extended: boolean, charPos: number): void => {
    const ctrlId = data.readUInt32LE(byteOffset)
    const idx = extended ? state.ctrlIdx : -1
    const position = wbase + charPos
    const replacement = resolveControl?.(idx, ctrlId, state.deletedAt?.(position) ?? false, position)
    if (replacement) result += replacement
    if (extended) state.ctrlIdx++
  }

  while (i + 1 < data.length) {
    const ch = data.readUInt16LE(i)
    // 첨자 태그는 강조 경계를 사이에 두고 닫고 연다 — 닫는 태그는 앞 강조 span, 여는 태그는 새 span 에 들어야 span 마다 태그 짝이
    // 맞는다(종전엔 닫는 태그가 경계 뒤로 가 "확충<sup>*</sup> 및" 의 강조가 문단째 버려졌다)
    const script = state.scriptAt ? (ch >= 0x0020 ? state.scriptAt(wbase + i / 2) : null) : undefined
    if (script !== undefined && state.script && state.script !== script) setScript(null)
    if (state.emphAt && ch >= 0x0020) {
      const key = state.emphAt(wbase + i / 2), runs = (state.emphRuns ??= [])
      if (runs.length === 0 || runs[runs.length - 1][1] !== key) runs.push([base + result.length, key])
    }
    if (script !== undefined) setScript(script)
    i += 2

    // 변경 추적으로 지운 글자: HWPX 의 deleteBegin~deleteEnd 처럼 최종본에서 뺀다. 짝 서로게이트·탭 확장 14바이트도 함께 넘긴다.
    // 묶음·고정폭 빈칸도 글자다(종전엔 지운 구간의 묶음 빈칸이 U+00A0 으로 남아 앞글과 뒷글 사이 빈칸이 둘이 됐다)
    if (state.deletedAt && (ch >= 0x0020 || ch === CHAR_TAB || ch === CHAR_SECTION_BREAK || ch === CHAR_NBSP || ch === CHAR_FIXED_WIDTH) && state.deletedAt(wbase + (i - 2) / 2)) {
      if (ch === CHAR_TAB && i + 14 <= data.length) i += 14
      else if (ch >= 0xd800 && ch <= 0xdbff && i + 1 < data.length && (data.readUInt16LE(i) & 0xfc00) === 0xdc00) i += 2
      state.deletedText = true
      continue
    }

    switch (ch) {
      // ── char 타입 (2바이트만, 확장 데이터 없음) ──
      case CHAR_LINE: result += "\n"; break
      // 강제 줄 나눔(char 2바이트, 확장 데이터 없음): 뒤 14바이트 소비 금지(줄마다 7글자 증발 버그). 바로 뒤 0x000b 는
      // 수식·그리기 개체 컨트롤이 따로 이어지는 것이라 다음 차례에 확장 컨트롤로 읽는다. 종전엔 이 둘을 한 덩어리로 보고 줄 나눔을
      // 버려 "극대이고,$x=b$" 가 됐다(rhwp/3-11월_실전_통합_2022 의 한글 HWPX 짝은 같은 자리에 줄바꿈)
      case CHAR_SECTION_BREAK: result += "\n"; break
      case CHAR_PARA: break  // 문단 끝
      // 하이픈(24)은 한컴이 그리지 않는다 — 한컴 PDF·rhwp export-hwpx 모두 "60g/㎡"(licbyl2 17855137,
      // 전 코퍼스 유일 출현). 실렌더가 진실이므로 방출하지 않는다 (v4.12.3, 종전 "-")
      case CHAR_HYPHEN: break
      case CHAR_NBSP: result += "\u00a0"; break  // 진짜 NBSP
      case CHAR_FIXED_WIDTH: result += " "; break  // 고정폭 공백

      // ── inline 타입 (2바이트 + 14바이트 확장) ──
      // 확장 u16[7] 중 [2] 의 하위 바이트 = 채움 모양(0 없음·3 점선 …), 상위 = 탭 종류+1 (rhwp tab_extended 실측).
      // 채움 탭도 보통 탭 — 채움선은 글이 아니고 뒤 글(목차 쪽 번호 등)은 남긴다 (HWPX section-walker "tab" 과 같은 정책)
      // 본문 파서(tocLeaders)는 목차 항목 판정까지 채움 탭을 TOC_LEADER 표지로 받는다 (#121)
      case CHAR_TAB:
        result += state.tocLeaders && i + 6 <= data.length && (data.readUInt16LE(i + 4) & 0xff) !== 0 ? TOC_LEADER : "\t"
        if (i + 14 <= data.length) i += 14
        break

      default:
        if (ch >= 0x0001 && ch <= 0x001f) {
          // rhwp 기준 3-카테고리 분류:
          // extended(1-3, 11-12, 14-18, 21-23) + inline(4-9, 19-20) → 14바이트 스킵
          // char(24-31) → 스킵 없음 (24,30,31은 switch에서 처리, 25-29는 예약 — 출력 없이 통과)
          const isExtended = isExtendedOnlyCtrlChar(ch)
          const isInline = (ch >= 4 && ch <= 9) || (ch >= 19 && ch <= 20)
          if ((isExtended || isInline) && i + 14 <= data.length) {
            if (ch === 0x0003) {
              // FIELD_BEGIN: anchor 시작 위치 + 컨트롤 인덱스 push
              state.fieldStack.push({ start: base + result.length, ctrlIdx: state.ctrlIdx })
            } else if (ch === 0x0004) {
              // FIELD_END: 스택 페어링 → anchor 범위 확정
              const open = state.fieldStack.pop()
              if (open) {
                state.fieldRanges.push({ start: open.start, end: base + result.length, ctrlIdx: open.ctrlIdx })
              }
            }
            resolveAt(i, isExtended, (i - 2) / 2)
            i += 14
          }
        } else if (ch >= 0x0020) {
          // HWP5 문자는 2바이트 WCHAR 라 한컴 Supplementary PUA-A(U+F0000대) 기호를 담을 수 없다 —
          // 한컴은 U+A000 + (code − 0xF0000) 으로 접어 저장한다(이 글자 음절 블록, 한국어 문서에는
          // 안 나온다). 결재란 "(인)"(F012B)이 A12B 로 들어 있는 법령 별지서식 실측 — rhwp export-hwpx
          // 도 같은 자리를 F012B→"(인)" 으로 복원한다. 펴서 mapPuaText(pua.ts) 표에 넘기고, 매핑 없는
          // 코드는 종전 PUA-A 정책(sanitizeText 제거)을 따른다 (v4.12.2)
          if (ch >= HANCOM_FOLDED_PUA_START && ch <= HANCOM_FOLDED_PUA_END) {
            result += unfoldHancomPua(ch)
            break
          }
          // UTF-16 surrogate pair 처리 (BMP 외 문자: 이모지, CJK 확장 등)
          if (ch >= 0xd800 && ch <= 0xdbff && i + 1 < data.length) {
            const lo = data.readUInt16LE(i)
            if (lo >= 0xdc00 && lo <= 0xdfff) {
              i += 2
              const codePoint = ((ch - 0xd800) << 10) + (lo - 0xdc00) + 0x10000
              result += String.fromCodePoint(codePoint)
              break
            }
          }
          // 짝 없는 서로게이트 반쪽 — 한글은 같은 자리를 □ 로 보여 주고 HWPX 로 저장할 때도 □ 를 쓴다. 반쪽을 그대로 내면
          // JSON 에 \udfda 로 남고 UTF-8 로 쓰면 U+FFFD 가 된다 (rhwp cff474c8d #6873, 한글 HWPX 정본 대조). 레코드 끝의 상위 반쪽은
          // 자리를 남겨 다음 PARA_TEXT 레코드가 하위 반쪽으로 시작하면 한 글자로 되돌린다
          if (ch >= 0xd800 && ch <= 0xdfff) {
            result += "\u25a1"
            if (ch <= 0xdbff && i >= data.length) { state.loneHigh = ch; state.loneHighAt = base + result.length - 1 }
            break
          }
          result += !state.dollarMark ? String.fromCharCode(ch) : ch === 0x24 ? LITERAL_DOLLAR_MARK : ch === 0x3c ? LITERAL_LT_MARK : String.fromCharCode(ch)
        }
        break
    }
  }

  if (state.scriptAt) setScript(null)
  state.wpos = wbase + Math.floor(data.length / 2)
  state.text += result
}

/** HWP5 EQEDIT(0x58) 레코드에서 한글 수식 스크립트 원문 추출 */
export function extractEquationText(data: Buffer): string | null {
  if (data.length < 6) return null

  const scriptLength = data.readUInt16LE(4)
  const scriptStart = 6
  const scriptEnd = scriptStart + scriptLength * 2
  if (scriptLength <= 0 || scriptEnd > data.length) return null

  const equation = data.subarray(scriptStart, scriptEnd).toString("utf16le").replace(/\0+/g, "").trim()
  return equation || null
}
