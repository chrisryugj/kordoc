/**
 * HWP 5.x(OLE2) 컨테이너 PII 수술 — 모든 스트림의 글자를 같은 길이 UTF-16 코드 단위 치환으로 가린다.
 *
 * - BodyText/Section*: 레코드를 풀어 PARA_TEXT 는 문단 단위로(탭·줄바꿈·수식·자동 번호·각주 표지는 구분자,
 *   필드·책갈피·표·그림·조판 제어·하이픈 등 나머지는 파서처럼 투명) 탐지해 PII 글자 자리만 덮어쓴다. 머리말·꼬리말·각주·미주·
 *   표 셀·글상자·숨은 설명 문단도 전부 PARA_TEXT 라 같은 경로다. 그 밖의 레코드(필드 명령 문자열·
 *   개체 설명문 등)는 UTF-16 문자열 조각 단위로 훑는다(서식 데이터 연결 경로는 건너뜀). 레코드 크기·
 *   nChars·글자모양 위치·LINE_SEG 는 그대로 — 길이가 같아 연쇄 갱신이 필요 없다
 * - DocHistory(문서 이력): 지난 판의 HWPML 글을 문단 단위로 (redact-history.ts)
 * - DocInfo·Scripts 등 압축 스트림: 풀어서 문자열 조각 단위. 다시 압축할 때 한컴 꼬리
 *   (CRC32+크기 8바이트)가 있던 스트림은 꼬리도 붙인다
 * - PrvText(첫 쪽 텍스트 캐시)·\x05HwpSummaryInformation(제목 = 흔히 본문 첫 줄, 작성자, 설명):
 *   UTF-16 문자열 조각 (+ VT_LPSTR 대비 1바이트 조각). PrvText 는 칸을 넘는 번호·잘린 끝 조각도(previewPii),
 *   요약 정보는 속성 글 단위로도 보고 이름 가리기면 작성자·마지막 저장한 사람을 통째로
 * - ViewText/Section*(변경 추적 문서가 지운 글까지 두는 사본): BodyText 처럼 레코드 단위 + 조각 단위
 * - PrvImage(첫 쪽 렌더): PII 를 가린 문서면 같은 크기 흰 이미지로 교체
 * - BinData: 풀어서 그림 메타데이터(EXIF·XMP·JPEG 주석·PNG 텍스트)는 가리고, 삽입 OLE 개체(차트 XML·삽입
 *   문서·엑셀 포함)·EMF 의 글자는 재검사에서 보고한다(가릴 수 없음 → 잔존). 화소는 미검사로 알린다
 * - 미할당 섹터: 늘 0으로 비운다 — 한컴이 저장하며 남긴 옛 스트림 사본(압축 안 된 PrvText·압축된
 *   BodyText)이 있다. 비운 자리에 있던 PII 는 "slack" 위치로 보고한다
 * 스트림 교체는 ole-surgeon(섹터 수술, 해제 섹터 0 채움)으로 — 나머지 바이트는 원본 그대로.
 * 배포용·암호·DRM 문서는 본문이 암호화돼 있어 거부한다.
 */

import { createRequire } from "module"
import { deflateRawSync, inflateRawSync, constants as zlibConstants } from "zlib"
import {
  decompressStream, parseFileHeader, iterateRecords, isExtendedOnlyCtrlChar,
  TAG_PARA_TEXT, TAG_CTRL_HEADER, TAG_CTRL_DATA, TAG_LIST_HEADER, TAG_TABLE,
  TAG_PARA_HEADER, TAG_PARA_RANGE_TAG, RANGE_TRACK_DELETE,
  FLAG_COMPRESSED, FLAG_ENCRYPTED, FLAG_DISTRIBUTION, FLAG_DRM, FLAG_TRACK_CHANGES,
} from "./hwp5/record.js"
import { replaceOleStream, wipeFreeSectors } from "./roundtrip/ole-surgeon.js"
import { compressWithTail } from "./roundtrip/hwp5-patch.js"
import {
  findPii, previewPii, blankPreviewImage, crc32, scrubImageMeta, scrubUtf16Runs, scrubAsciiRuns,
  checkEmbeddedOle, isOleBin, isMetaImage, isEmf,
  type ScrubCtx, type ScrubResult, type RedactFileHit, type RedactWhere,
} from "./redact-scrub.js"
import { crossCellPii, brokenPii } from "./redact-cells.js"
import { headingTracker } from "./redact-table.js"
import { scrubDocHistory } from "./redact-history.js"
import type { RedactHit } from "./redact.js"
import { KordocError } from "./utils.js"
import { assertCfbLibraryInput } from "./hwp5/cfb-read.js"

const require = createRequire(import.meta.url)
const CFB: CfbModule = require("cfb")

interface CfbEntry { name?: string; type?: number; content?: Buffer | Uint8Array; size?: number }
interface CfbContainer { FileIndex: CfbEntry[]; FullPaths: string[] }
interface CfbModule {
  parse(data: Buffer): CfbContainer
  find(cfb: CfbContainer, path: string): CfbEntry | null
}

/** 컨트롤 ID(4글자) → 그 안 문단의 위치 분류 */
const CTRL_WHERE: Record<string, RedactWhere> = {
  "tbl ": "table", head: "header", foot: "footer", "fn  ": "footnote", "en  ": "endnote",
  "gso ": "textbox", tcmt: "hidden",
}

/**
 * 문단 글자 흐름을 끊는 확장 컨트롤 — 파서(body.ts)가 그 자리에 글자를 내는 것: 수식(LaTeX)·자동 번호·
 * 각주/미주 번호 표지. 표·그림·필드·책갈피·구역/단 정의·머리말 등은 파서도 아무것도 내지 않아 투명
 */
const BREAKING_CTRLS = new Set(["eqed", "atno", "fn  ", "en  "])

/** CTRL_HEADER 첫 4바이트 → "tbl " 꼴 (파일엔 LE 로 뒤집혀 저장) */
function ctrlName(data: Buffer): string {
  if (data.length < 4) return ""
  const id = data.readUInt32LE(0)
  return String.fromCharCode(id >>> 24, (id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff)
}

/**
 * PARA_TEXT 한 레코드 → 탐지용 텍스트 + 글자별 바이트 오프셋(-1 = 가상 구분자).
 * record.ts appendParaText 의 3분류(char 1단위 / inline·extended 8단위)를 그대로 따른다.
 * view: 변경 추적 문서에서 볼 글 꼴 (trackViews). cuts 자리 글자 앞에 가상 구분자, deleted 구간 글자는 뺀다
 */
function decodeParaText(data: Buffer, view?: TrackView): { text: string; pos: number[] } {
  let text = ""
  const pos: number[] = []
  let i = 0
  const sep = (c = " "): void => { text += c; pos.push(-1) }
  const deleted = (w: number): boolean => !!view?.deleted?.some(([a, b]) => w >= a && w < b)
  while (i + 1 < data.length) {
    if (view?.cuts?.has(i >> 1)) sep()
    const ch = data.readUInt16LE(i)
    if (ch >= 0x20) { if (!deleted(i >> 1)) { text += String.fromCharCode(ch); pos.push(i) } i += 2; continue }
    if (ch === 0x0d) { sep("\n"); i += 2; continue }
    if (ch === 0x0a) {
      // 0x0a + 0x0b 수식 래퍼(확장 16바이트)는 개체, 나머지는 강제 줄바꿈 1단위.
      // 강제 줄바꿈은 HWPX(lineBreak)처럼 빈칸으로 본다: "\n" 으로 끊으면 "900101-(줄바꿈)1234567" 을 못 가렸다
      if (i + 18 <= data.length && data.readUInt16LE(i + 2) === 0x0b) { sep(); i += 18; continue }
      sep(); i += 2; continue
    }
    const extended = isExtendedOnlyCtrlChar(ch)
    if ((extended || (ch >= 4 && ch <= 9) || ch === 19 || ch === 20) && i + 16 <= data.length) {
      // 탭과 파서가 글자를 내는 컨트롤만 끊는다 — 나머지(필드·책갈피·표·그림·구역/단 정의·머리말)는 파서
      // (record.ts appendParaText)처럼 투명: 누름틀·하이퍼링크 안 번호, 컨트롤이 끼어든 번호가 이어지게
      if (ch === 9 || (extended && BREAKING_CTRLS.has(ctrlName(data.subarray(i + 2, i + 6))))) sep()
      i += 16
      continue
    }
    if (ch === 0x1e || ch === 0x1f) sep() // 묶음·고정폭 빈칸
    i += 2 // 하이픈(24)·예약(25~29) 등은 투명
  }
  return { text, pos }
}

/** 변경 추적 영역 태그 종류: 넣은 구간 (지운 구간은 RANGE_TRACK_DELETE, HWPX insertBegin~insertEnd·deleteBegin~deleteEnd 와 같은 자리) */
const TRACK_INSERT = 0x10
/** PARA_TEXT 레코드 하나의 변경 추적 구간 (레코드 기준 WCHAR 위치): 넣음·지움 경계, 지운 구간, 넣은 구간 */
interface Track { cuts: Set<number>; deleted: Array<[number, number]>; inserted: Array<[number, number]> }
/** 탐지할 글 꼴 하나 */
interface TrackView { cuts?: ReadonlySet<number>; deleted?: ReadonlyArray<[number, number]> }

/**
 * 변경 추적 문서에서 문단 글을 세 꼴로 본다. (1) 넣음·지움 경계를 끊은 꼴: 지운 글은 저장본(BodyText·ViewText)에 그대로 있어 함께
 * 가리는데, 바로 뒤에 넣은 글과 붙으면 번호 모양이 깨져 둘 다 못 찾았다("010-2345-6789" 를 지우고 "1588-0000" 을 넣으면
 * "010-2345-67891588-0000"). HWPX 처럼 경계에 가상 구분자를 둔다. (2) 지운 글을 뺀 최종본 꼴(파서가 내는 글): 번호 가운데를
 * 고쳐 넣은 경우처럼 경계가 번호 안에 있으면 (1)에서 번호가 갈린다. (3) 넣은 글을 뺀 고치기 전 글: 지운 번호 조각도 파일에 남아
 * 있어 앞뒤와 이으면 고치기 전 번호가 보인다. 추적 구간이 없으면 한 꼴(그대로)만
 */
const trackViews = (t?: Track): TrackView[] => (t ? [{ cuts: t.cuts }, { deleted: t.deleted }, { deleted: t.inserted }] : [{}])

/**
 * 변경 추적 문서의 넣음·지움 구간: PARA_TEXT 레코드(데이터 시작 바이트) → 그 레코드 기준 경계·지운 구간.
 * 영역 태그(PARA_RANGE_TAG)는 그 문단 PARA_TEXT 뒤에 와서 미리 한 번 훑는다
 */
function trackRanges(data: Buffer): Map<number, Track> {
  const out = new Map<number, Track>()
  let level = -1
  let texts: Array<{ at: number; base: number; len: number }> = []
  const of = (at: number): Track => {
    let t = out.get(at)
    if (!t) { t = { cuts: new Set(), deleted: [], inserted: [] }; out.set(at, t) }
    return t
  }
  for (const rec of iterateRecords(data)) {
    if (rec.tagId === TAG_PARA_HEADER) { level = rec.level + 1; texts = []; continue }
    if (rec.level !== level) continue
    if (rec.tagId === TAG_PARA_TEXT) {
      const prev = texts[texts.length - 1]
      texts.push({ at: rec.data.byteOffset, base: prev ? prev.base + prev.len : 0, len: rec.data.length >> 1 })
    } else if (rec.tagId === TAG_PARA_RANGE_TAG) {
      for (let o = 0; o + 11 < rec.data.length; o += 12) {
        const kind = rec.data.readUInt32LE(o + 8) >>> 24
        const from = rec.data.readUInt32LE(o), to = rec.data.readUInt32LE(o + 4)
        if ((kind !== TRACK_INSERT && kind !== RANGE_TRACK_DELETE) || to <= from) continue
        for (const t of texts) {
          if (to <= t.base || from >= t.base + t.len) continue
          const tr = of(t.at)
          for (const p of [from, to]) if (p > t.base && p < t.base + t.len) tr.cuts.add(p - t.base)
          ;(kind === RANGE_TRACK_DELETE ? tr.deleted : tr.inserted).push([Math.max(0, from - t.base), to - t.base])
        }
      }
    }
  }
  return out
}

type Report = (rule: RedactFileHit["rule"], masked: string, where: RedactWhere) => void

/** DocInfo 변경 추적 작성자 레코드 (HWPTAG_BEGIN + 81) */
const TAG_TRACK_CHANGE_AUTHOR = 0x61

/** 이미 가린 글(마스크 문자·흔한 가림 기호만). 통째로 가리는 이름 칸을 재검사에서 다시 세지 않게 */
const isMaskedText = (s: string, ctx: ScrubCtx): boolean => [...s].every((c) => c === ctx.maskChar || "*●○◯×#".includes(c))

/**
 * 메모 필드 명령 "MEMO/65535/1/…/…/작성자/" 의 작성자 칸(다섯째). 이름만 홀로 적힌 칸이라 이름 규칙(앞에 "신청인" 같은 말이
 * 있어야 잡는다)이 보지 못해 가린 사본에 남았다. 이름 가리기를 켰으면 같은 길이로 가린다 (HWPX 는 stringParam Command 의 같은 칸)
 */
function memoAuthor(data: Buffer, ctx: ScrubCtx, mode: "mask" | "check", onHit: (h: RedactHit) => void): boolean {
  let changed = false
  for (let align = 0; align < 2; align++) {
    const text = data.subarray(align, align + ((data.length - align) & ~1)).toString("utf16le")
    for (const m of text.matchAll(/MEMO\/(?:[^/\u0000]*\/){4}([^/\u0000]+)\//g)) {
      const author = m[1]
      if (isMaskedText(author, ctx)) continue // 가린 뒤 재검사에서 "●●●" 를 잔존으로 다시 세던 거짓 잔존
      const start = m.index! + m[0].length - 1 - author.length
      onHit({ rule: "name", index: start, length: author.length, masked: ctx.maskChar.repeat(author.length) })
      if (mode !== "mask") continue
      for (let k = 0; k < author.length; k++) data.writeUInt16LE(ctx.maskChar.charCodeAt(0), align + (start + k) * 2)
      changed = true
    }
  }
  return changed
}

/** 요약 정보 작성자(4)·마지막 저장한 사람(8). 표준 요약 정보와 한컴 요약 정보가 같은 번호 */
const SUMMARY_AUTHOR_PIDS = new Set([4, 8])
const VT_LPSTR = 0x1e, VT_LPWSTR = 0x1f

/**
 * 요약 정보(OLE 속성 집합, \x05HwpSummaryInformation)의 글 속성. 제목·주제·키워드·설명은 바이너리 조각이 아니라 글이라 인명·주소
 * 룰까지 본다(조각 훑기는 바이너리 오탐 때문에 그 룰을 뺀다). 이름 가리기를 켰으면 작성자·마지막 저장한 사람 칸은 이름만 홀로
 * 적혀 문맥이 없으므로 통째로 같은 길이로 가린다 (HWPX 는 content.hpf creator·lastsaveby). 1바이트 글(VT_LPSTR) 작성자는 "*" 로
 */
function scrubSummaryInfo(data: Buffer, ctx: ScrubCtx, mode: "mask" | "check", report: Report): boolean {
  if (data.length < 48) return false
  let changed = false
  const named = ctx.rules.includes("name")
  const mc = ctx.maskChar.charCodeAt(0)
  for (let s = 0, sets = Math.min(data.readUInt32LE(24), 4); s < sets && 28 + s * 20 + 20 <= data.length; s++) {
    const sec = data.readUInt32LE(28 + s * 20 + 16)
    if (sec + 8 > data.length) continue
    const count = data.readUInt32LE(sec + 4)
    for (let i = 0; i < count && sec + 16 + i * 8 <= data.length; i++) {
      const pid = data.readUInt32LE(sec + 8 + i * 8)
      const at = sec + data.readUInt32LE(sec + 12 + i * 8)
      if (at + 8 > data.length) continue
      const type = data.readUInt32LE(at), n = data.readUInt32LE(at + 4)
      const start = at + 8
      if (type === VT_LPWSTR) {
        const end = Math.min(data.length, start + n * 2)
        const text = data.toString("utf16le", start, start + ((end - start) & ~1)).split("\0")[0]
        if (named && SUMMARY_AUTHOR_PIDS.has(pid)) {
          if (!text || isMaskedText(text, ctx)) continue
          report("name", ctx.maskChar.repeat(text.length), "metadata")
          if (mode !== "mask") continue
          for (let k = 0; k < text.length; k++) data.writeUInt16LE(mc, start + k * 2)
          changed = true
          continue
        }
        for (const h of findPii(text, ctx)) {
          report(h.rule, h.masked, "metadata")
          if (mode !== "mask") continue
          for (let k = 0; k < h.length; k++) {
            if (h.masked[k] !== text[h.index + k]) { data.writeUInt16LE(mc, start + (h.index + k) * 2); changed = true }
          }
        }
      } else if (type === VT_LPSTR && named && SUMMARY_AUTHOR_PIDS.has(pid)) {
        let end = start
        while (end < Math.min(data.length, start + n) && data[end] !== 0) end++
        const text = data.toString("latin1", start, end)
        if (end === start || isMaskedText(text, ctx)) continue
        report("name", ctx.maskChar.repeat(end - start), "metadata")
        if (mode === "mask") { data.fill(0x2a, start, end); changed = true }
      }
    }
  }
  return changed
}

function scrubParaText(data: Buffer, ctx: ScrubCtx, mode: "mask" | "check", where: RedactWhere, report: Report, track?: Track): boolean {
  let changed = false
  const mc = ctx.maskChar.charCodeAt(0)
  // 모든 꼴을 가리기 전에 읽는다: 최종본에서 가린 뒤 고치기 전 글을 읽으면 "010-●●34-9012" 라 번호가 아니어서 지운 "34" 가 남았다
  for (const { text, pos } of trackViews(track).map((view) => decodeParaText(data, view))) {
    const gaps: number[] = []
    pos.forEach((p, k) => { if (p < 0 && text[k] === " ") gaps.push(k) }) // 문단 끝 표지("\n")는 뺀다
    const found = findPii(text, ctx)
    // 강제 줄바꿈이 숫자 사이를 가른 번호 (이미 걸린 곳 안이면 같은 번호다)
    for (const h of brokenPii({ text, gaps }, "", ctx)) if (!found.some((o) => h.index >= o.index && h.index + h.length <= o.index + o.length)) found.push(h)
    for (const h of found) {
      let fresh = mode !== "mask" // 앞 꼴에서 이미 가린 번호는 다시 세지 않는다
      if (mode === "mask") for (let k = 0; k < h.length; k++) {
        const p = pos[h.index + k]
        if (p >= 0 && h.masked[k] !== text[h.index + k] && data.readUInt16LE(p) !== mc) { data.writeUInt16LE(mc, p); fresh = changed = true }
      }
      if (fresh) report(h.rule, h.masked, where)
    }
  }
  return changed
}

/** 표 컨트롤 하나의 칸 — 칸 주소(LIST_HEADER)와 그 칸 문단의 PARA_TEXT 레코드 */
interface Hwp5TableScan { body: boolean; cells: Array<{ row: number; col: number; span: number; down: number; paras: Buffer[] }> }

/** 칸 LIST_HEADER 의 병합 폭·높이(colSpan 12·rowSpan 14). 짧은 레코드·0 은 1 */
const spans = (d: Buffer): { span: number; down: number } =>
  ({ span: (d.length >= 14 && d.readUInt16LE(12)) || 1, down: (d.length >= 16 && d.readUInt16LE(14)) || 1 })

/**
 * 표 칸에 나눠 적은 번호("| 주민등록번호 | 900101 | - | 1234567 |") — 행마다 칸 글을 이어 칸 경계를 넘는 번호를 찾아
 * 각 칸 레코드 글자 자리에 덮어쓴다(crossCellPii). 한 칸 안에서 줄이 바뀐 번호도 칸 문단을 이어 찾는다(brokenPii).
 * 문단 단위로 이미 가린 글자는 마스크 문자라 다시 걸리지 않는다. views: 변경 추적 문서면 세 꼴(trackViews), 행마다 모두 읽은 뒤 가린다
 */
function scrubSplitCells(t: Hwp5TableScan, ctx: ScrubCtx, mode: "mask" | "check", report: Report, views: ReadonlyArray<(data: Buffer) => TrackView>): boolean {
  let changed = false
  const mc = ctx.maskChar.charCodeAt(0)
  const rows = new Map<number, Hwp5TableScan["cells"]>()
  for (const c of t.cells) rows.set(c.row, [...(rows.get(c.row) ?? []), c])
  const heads = views.map(() => headingTracker())
  for (const [, cells] of [...rows].sort((a, b) => a[0] - b[0])) {
    cells.sort((a, b) => a.col - b.col)
    const passes = views.map((view, v) => {
      const texts: string[] = []
      const refs: Array<[Buffer, number] | null> = []
      const starts: number[] = []
      cells.forEach((c, i) => {
        if (i) refs.push(null)
        starts.push(refs.length)
        let text = ""
        c.paras.forEach((data, j) => {
          if (j) { text += " "; refs.push(null) }
          const d = decodeParaText(data, view(data))
          let n = d.pos.length
          while (n > 0 && d.pos[n - 1] < 0) n--  // 문단 끝 표지(0x0d → "\n")는 칸 글이 아니다
          text += d.text.slice(0, n)
          for (const p of d.pos.slice(0, n)) refs.push(p >= 0 ? [data, p] : null)
        })
        texts.push(text)
      })
      const joined = texts.join(" ")
      const header = heads[v](cells.map((c, i) => ({ col: c.col, span: c.span, down: c.down, text: texts[i] })))
      const found = crossCellPii(texts.map((text, i) => ({ text, header: header[i] })), ctx)
      texts.forEach((text, i) => {
        const gaps: number[] = []
        for (let k = 0; k < text.length; k++) if (refs[starts[i] + k] === null) gaps.push(k)
        for (const h of brokenPii({ text, gaps, header: header[i] }, texts[i - 1] ?? "", ctx)) found.push({ ...h, index: h.index + starts[i] })
      })
      return { found, refs, joined }
    })
    for (const { found, refs, joined } of passes) for (const h of found) {
      let fresh = mode !== "mask"
      if (mode === "mask") for (let k = 0; k < h.length; k++) {
        const r = refs[h.index + k]
        if (r && h.masked[k] !== joined[h.index + k] && r[0].readUInt16LE(r[1]) !== mc) { r[0].writeUInt16LE(mc, r[1]); fresh = changed = true }
      }
      if (fresh) report(h.rule, h.masked, "table")
    }
  }
  return changed
}

/**
 * 레코드 스트림(BodyText·ViewText 섹션·DocInfo). data 는 압축 해제본, 제자리 수정.
 * track: 변경 추적 문서(FileHeader 비트)면 문단을 세 꼴로 본다(trackViews). 파서처럼 이 비트가 있을 때만 영역 태그를 변경 추적으로 읽는다
 */
function scrubRecords(data: Buffer, ctx: ScrubCtx, mode: "mask" | "check", report: Report, docInfo = false, track = false): boolean {
  let changed = false
  const tracks = track ? trackRanges(data) : new Map<number, Track>()
  const ctrlStack: Array<{ level: number; id: string; table?: Hwp5TableScan }> = []
  const pop = (): void => {
    const t = ctrlStack.pop()?.table
    if (!t) return
    const views: Array<(d: Buffer) => TrackView> = [(d) => ({ cuts: tracks.get(d.byteOffset)?.cuts })]
    if (tracks.size > 0) for (const drop of ["deleted", "inserted"] as const) views.push((d) => ({ deleted: tracks.get(d.byteOffset)?.[drop] }))
    if (scrubSplitCells(t, ctx, mode, report, views)) changed = true
  }
  // 레코드를 모으지 않고 하나씩: 파서의 레코드 수 상한(readRecords)에 걸리지 않게. 종전엔 50만 번째 뒤 문단의 개인정보가
  // 가린 사본에 그대로 남고 잔존·미검사 보고도 없었다
  for (const rec of iterateRecords(data)) {
    while (ctrlStack.length > 0 && ctrlStack[ctrlStack.length - 1].level >= rec.level) pop()
    const top = ctrlStack[ctrlStack.length - 1]
    // 표 칸: TABLE 레코드 뒤의 LIST_HEADER 가 칸(앞의 것은 캡션) — paraCount·속성·폭 다음 colAddr(8)·rowAddr(10)
    if (top?.table && rec.level === top.level + 1) {
      if (rec.tagId === TAG_TABLE) top.table.body = true
      else if (rec.tagId === TAG_LIST_HEADER && top.table.body && rec.data.length >= 12) {
        top.table.cells.push({ col: rec.data.readUInt16LE(8), row: rec.data.readUInt16LE(10), ...spans(rec.data), paras: [] })
      }
    }
    if (rec.tagId === TAG_PARA_TEXT && top?.table?.body) top.table.cells[top.table.cells.length - 1]?.paras.push(rec.data)
    if (rec.tagId === TAG_PARA_TEXT) {
      let where: RedactWhere = "body"
      for (let i = ctrlStack.length - 1; i >= 0; i--) {
        const w = CTRL_WHERE[ctrlStack[i].id]
        if (w) { where = w; break }
      }
      if (scrubParaText(rec.data, ctx, mode, where, report, tracks.get(rec.data.byteOffset))) changed = true
      continue
    }
    let where: RedactWhere = "other"
    if (rec.tagId === TAG_CTRL_HEADER) {
      const id = ctrlName(rec.data)
      ctrlStack.push({ level: rec.level, id, ...(id === "tbl " ? { table: { body: false, cells: [] } } : {}) })
      where = id.startsWith("%") ? "field" : "attribute"
    } else if (rec.tagId === TAG_CTRL_DATA) where = "field"
    // 셀·누름틀 이름으로 쓰이는 데이터 연결 경로("./DataArea/…@code.Name")는 건너뛴다 (fill_form 이 찾는 이름)
    if (scrubUtf16Runs(rec.data, ctx, mode, (h) => report(h.rule, h.masked, where), true)) changed = true
    if (rec.tagId === TAG_CTRL_HEADER && ctx.rules.includes("name") && memoAuthor(rec.data, ctx, mode, (h) => report(h.rule, h.masked, "field"))) changed = true
    // 변경 추적 작성자(DocInfo TRACK_CHANGE_AUTHOR: 이름 길이 u32 · 이름): 이름만 홀로 적힌 칸이라 이름 규칙이 보지 못한다
    if (docInfo && rec.tagId === TAG_TRACK_CHANGE_AUTHOR && ctx.rules.includes("name") && rec.data.length >= 4) {
      const n = Math.min(rec.data.readUInt32LE(0), (rec.data.length - 4) >> 1)
      if (n > 0 && !/^[*●○◯×#]+$/.test(rec.data.toString("utf16le", 4, 4 + n * 2))) {
        report("name", ctx.maskChar.repeat(n), "metadata")
        if (mode === "mask") { for (let k = 0; k < n; k++) rec.data.writeUInt16LE(ctx.maskChar.charCodeAt(0), 4 + k * 2); changed = true }
      }
    }
  }
  while (ctrlStack.length > 0) pop()
  return changed
}

/**
 * 스트림 원시 바이트 — UTF-16 문자열 조각, ascii 면 1바이트 조각도(VT_LPSTR 속성·풀린 스크립트).
 * 바이너리 스트림에 1바이트 조각 검사를 켜면 우연히 번호 모양이 된 바이트를 덮어쓸 수 있어 끈다.
 */
function scrubRaw(data: Buffer, ctx: ScrubCtx, mode: "mask" | "check", where: RedactWhere, report: Report, ascii: boolean): boolean {
  const a = scrubUtf16Runs(data, ctx, mode, (h) => report(h.rule, h.masked, where))
  const b = ascii && scrubAsciiRuns(data, ctx, mode, (h) => report(h.rule, h.masked, where))
  return a || b
}

function tryInflate(data: Buffer): Buffer | null {
  try { return decompressStream(data) } catch { return null }
}

/** 한컴 압축 스트림 꼬리(CRC32(비압축) LE + 비압축 크기 LE 8바이트)가 붙어 있었는가 — raw 는 가리기 전 해제본 */
function hasHancomTail(stream: Buffer, raw: Buffer): boolean {
  return stream.length >= 8 && stream.readUInt32LE(stream.length - 4) === raw.length >>> 0 && stream.readUInt32LE(stream.length - 8) === crc32(raw)
}

/** 원래 모양대로 다시 압축 — 꼬리가 있던 스트림은 꼬리까지 (hwp5-patch 와 같은 형식) */
const recompress = (raw: Buffer, tail: boolean): Buffer => (tail ? compressWithTail(raw) : deflateRawSync(raw))

// ─── 미할당 영역 ─────────────────────────────────────

const BLOCK = 64 // 미니 섹터 — 작은 스트림의 옛 사본은 미니 스트림 안 64바이트 경계에서 시작한다

/** 두 버퍼를 64바이트 블록 단위로 비교한 바뀐 구간 (비운 미할당 영역) */
function changedSpans(a: Buffer, b: Buffer): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  const n = Math.min(a.length, b.length)
  let start = -1
  for (let o = 0; o < n; o += BLOCK) {
    const e = Math.min(n, o + BLOCK)
    const diff = a.compare(b, o, e, o, e) !== 0
    if (diff && start < 0) start = o
    else if (!diff && start >= 0) { spans.push([start, o]); start = -1 }
  }
  if (start >= 0) spans.push([start, n])
  return spans
}

/** raw deflate 블록 머리로 시작할 수 있는가 — 잘못된 블록 형식(3)·길이 보수 불일치 저장 블록은 바로 거른다 */
function mayStartDeflate(b: Buffer, o: number): boolean {
  const type = (b[o] >> 1) & 3
  if (type === 3) return false
  if (type === 0) return o + 5 <= b.length && (b.readUInt16LE(o + 1) ^ b.readUInt16LE(o + 3)) === 0xffff
  return true
}

/**
 * 비운 영역(원래 바이트)에 있던 PII — 압축 안 된 UTF-16 조각과, 블록 경계에서 시작하는 옛 압축 스트림
 * (끝이 잘렸어도 풀린 만큼). 한컴은 다시 저장할 때 옛 BodyText 압축 사본을 미할당 섹터에 남긴다.
 */
function scanSlack(before: Buffer, after: Buffer, ctx: ScrubCtx, onHit: (h: RedactHit) => void): number {
  let bytes = 0
  for (const [s, e] of changedSpans(before, after)) {
    bytes += e - s
    const region = Buffer.from(before.subarray(s, e))
    scrubUtf16Runs(region, ctx, "check", onHit)
    for (let o = 0; o + 8 <= region.length; o += BLOCK) {
      if (!mayStartDeflate(region, o)) continue
      let out: Buffer
      try {
        out = inflateRawSync(region.subarray(o), { finishFlush: zlibConstants.Z_SYNC_FLUSH, maxOutputLength: 64 * 1024 * 1024 })
      } catch { continue }
      if (out.length >= 16) scrubUtf16Runs(out, ctx, "check", onHit)
    }
  }
  return bytes
}

const nameList = (names: string[]): string => names.length <= 5 ? names.join(", ") : `${names.slice(0, 5).join(", ")} 외 ${names.length - 5}개`

/**
 * HWP5 한 파일을 훑는다. mask: 가린 파일 + 가린 곳 목록, check: 찾은 곳만 (data 는 입력 그대로 —
 * 삽입 OLE 개체·미할당 섹터 등 원시 바이트까지 본다).
 */
export async function scrubHwp5(original: Uint8Array, ctx: ScrubCtx, mode: "mask" | "check"): Promise<ScrubResult> {
  const file = Buffer.from(original.buffer, original.byteOffset, original.byteLength)
  // 라이브러리가 끝없이 돌거나 제곱으로 부푸는 컨테이너(순환 사슬·깊은 디렉터리)는 부르기 전에 거른다
  try { assertCfbLibraryInput(file) } catch (err) { throw new KordocError(`HWP 컨테이너를 읽을 수 없습니다: ${err instanceof Error ? err.message : String(err)}`) }
  const cfb = CFB.parse(file)
  const headerEntry = CFB.find(cfb, "/FileHeader")
  if (!headerEntry?.content) throw new Error("HWP FileHeader 스트림이 없습니다")
  const header = parseFileHeader(Buffer.from(headerEntry.content))
  if (header.flags & (FLAG_ENCRYPTED | FLAG_DISTRIBUTION | FLAG_DRM)) {
    // KordocError 라야 MCP·CLI 가 까닭을 보인다(배포용 HWP 는 파서가 읽어 여기까지 와서, 종전엔 "문서 처리 중 오류" 로 끝났다)
    throw new KordocError("배포용·암호·DRM 문서는 본문이 암호화돼 있어 마스킹할 수 없습니다")
  }
  const compressed = (header.flags & FLAG_COMPRESSED) !== 0
  const track = (header.flags & FLAG_TRACK_CHANGES) !== 0

  const hits: RedactFileHit[] = []
  const warnings: string[] = []
  const unscanned: string[] = []
  const replaced = new Map<string, Buffer>()
  const pictures: string[] = []
  const embedded: string[] = []
  let previewPath: string | null = null

  for (let idx = 0; idx < cfb.FullPaths.length; idx++) {
    const entry = cfb.FileIndex[idx]
    if (entry.type !== 2 || !entry.content) continue // 스트림만
    const path = cfb.FullPaths[idx].replace(/^[^/]*\//, "") // "Root Entry/" 제거
    const content = Buffer.from(entry.content)
    const part = path.replace(/[\x00-\x1f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`)
    const report: Report = (rule, masked, where) => hits.push({ rule, masked, part, where })

    if (path === "FileHeader") continue
    if (path === "PrvImage") { previewPath = path; continue }

    let next: Buffer | null = null
    if (path.startsWith("BinData/")) {
      // 개체별 압축 여부는 DocInfo BIN_DATA 속성 — 풀리면 푼 것으로 본다
      const inflated = tryInflate(content)
      const data = inflated ?? Buffer.from(content)
      const tail = inflated ? hasHancomTail(content, inflated) : false
      if (isOleBin(data) || isEmf(data)) {
        // OLE 개체(차트·삽입 문서·엑셀)·EMF — 제자리에서 못 가린다. 재검사에서 안의 글자를 보고해 잔존으로
        // 드러낸다 (압축된 채로는 원시 바이트 검사에 안 보인다 — 한컴 실저장본 OLE 는 전부 압축)
        embedded.push(part)
        if (mode === "check") {
          if (isOleBin(data)) await checkEmbeddedOle(data, ctx, (h) => report(h.rule, h.masked, "other"))
          else scrubUtf16Runs(data, ctx, "check", (h) => report(h.rule, h.masked, "other"))
        }
      } else {
        pictures.push(part)
        if (isMetaImage(data) && scrubImageMeta(data, ctx, mode, (h) => report(h.rule, h.masked, "metadata"))) next = inflated ? recompress(data, tail) : data
      }
    } else if (/^BodyText\/Section\d+$/.test(path) || path === "DocInfo") {
      const data = compressed ? decompressStream(content) : Buffer.from(content)
      const tail = compressed && hasHancomTail(content, data)
      if (scrubRecords(data, ctx, mode, report, path === "DocInfo", track)) next = compressed ? recompress(data, tail) : data
    } else if (path === "PrvText") {
      const data = Buffer.from(content)
      const runs = scrubUtf16Runs(data, ctx, mode, (h) => report(h.rule, h.masked, "preview"))
      // 표 행의 칸을 넘는 번호·한컴이 자른 글 끝의 번호 조각 (HWPX Preview/PrvText.txt 와 같은 previewPii, 조각을 가린 뒤 남은 글에서)
      const text = data.toString("utf16le", 0, data.length & ~1)
      let cells = false
      for (const h of previewPii(text, ctx)) {
        report(h.rule, h.masked, "preview")
        if (mode !== "mask") continue
        for (let k = 0; k < h.length; k++) {
          if (h.masked[k] !== text[h.index + k]) { data.writeUInt16LE(ctx.maskChar.charCodeAt(0), (h.index + k) * 2); cells = true }
        }
      }
      if (runs || cells) next = data
    } else if (path.startsWith("\x05")) {
      const data = Buffer.from(content)
      const props = /^\x05(?:Hwp)?SummaryInformation$/.test(path) && scrubSummaryInfo(data, ctx, mode, report)
      if (scrubRaw(data, ctx, mode, "metadata", report, true) || props) next = data
    } else {
      // Scripts·DocHistory·DocOptions·XMLTemplate 등 — 압축이면 풀어서, 아니면 원시 그대로.
      // 1바이트 조각은 스크립트(JScript 원문)만
      const inflated = compressed ? tryInflate(content) : null
      const data = inflated ?? Buffer.from(content)
      const tail = inflated ? hasHancomTail(content, inflated) : false
      // 변경 추적 문서의 ViewText(지운 글까지 둔 사본, 한컴이 화면에 그리는 쪽)는 BodyText 와 같은 레코드 스트림이라 문단 단위로도
      // 본다. 조각 단위로만 보면 지운 글과 넣은 글이 붙은 번호, 컨트롤이 가른 번호를 못 찾았다
      const view = /^ViewText\/Section\d+$/.test(path) && (inflated !== null || !compressed) && scrubRecords(data, ctx, mode, report, false, track)
      // 문서 이력은 지난 판의 글 전체다: 문단 단위로 모든 규칙을 돌린 뒤 속성값 등을 조각 단위로 더 본다
      const history = path.startsWith("DocHistory/") ? scrubDocHistory(data, ctx, mode, report) : null
      const memo = history && ctx.rules.includes("name") && memoAuthor(data, ctx, mode, (h) => report(h.rule, h.masked, "field"))
      if (scrubRaw(data, ctx, mode, "other", report, path.startsWith("Scripts/")) || view || history?.changed || memo) next = inflated ? recompress(data, tail) : data
      if (history && !history.known) unscanned.push(`${part} (읽지 못한 문서 이력: 지난 판의 글이 남아 있을 수 있음)`)
    }
    if (next) replaced.set(path, next)
  }

  let data: Uint8Array = original
  if (mode === "mask") {
    if (previewPath && (hits.length > 0 || ctx.literals.length > 0)) {
      const img = CFB.find(cfb, "/PrvImage")?.content
      const blank = img?.length ? blankPreviewImage(Buffer.from(img)) : null
      if (blank) {
        replaced.set(previewPath, blank)
        warnings.push("미리보기 이미지(PrvImage)를 같은 크기의 흰 이미지로 바꿨습니다 — 한컴에서 저장하면 다시 만들어집니다")
      } else if (img?.length) unscanned.push("PrvImage (형식을 몰라 지우지 못한 미리보기 이미지: 첫 쪽 그림에 PII 가 보일 수 있음)")
    }
    if (pictures.length > 0) warnings.push(`삽입 그림 ${pictures.length}개(${nameList(pictures)})는 화소 속 글자(스캔 문서 등)를 탐지하지 못합니다. JPEG·PNG 메타데이터(EXIF·XMP·주석·PNG 글 청크)만 검사했습니다`)
    if (embedded.length > 0) warnings.push(`삽입 개체 ${embedded.length}개(${nameList(embedded)} — OLE·EMF)는 가리지 못합니다 — 안의 글자에 PII 가 있으면 재검사 잔존으로 보고됩니다`)

    let out: Buffer = Buffer.from(file)
    for (const [path, content] of replaced) out = replaceOleStream(out, path, content)
    // 미할당 영역은 PII 유무와 상관없이 늘 비운다 — 옛 사본이 압축돼 있으면 탐지로는 못 보기 때문
    try {
      const wiped = wipeFreeSectors(out)
      const before = hits.length
      const seen = new Set<string>()
      const bytes = scanSlack(out, wiped, ctx, (h) => {
        const key = `${h.rule}\0${h.masked}`
        if (seen.has(key)) return
        seen.add(key)
        hits.push({ rule: h.rule, masked: h.masked, part: "(미할당 섹터)", where: "slack" })
      })
      if (bytes > 0) {
        const found = hits.length - before
        warnings.push(`미할당 영역(한컴이 남긴 옛 스트림 사본 등) ${Math.ceil(bytes / 1024)}KB를 0으로 비웠습니다${found > 0 ? ` — 그 안에 개인정보 ${found}건이 있었습니다` : ""}`)
      }
      out = wiped
    } catch (err) {
      warnings.push(`미할당 섹터를 비우지 못했습니다 (${err instanceof Error ? err.message : String(err)}) — 옛 스트림 사본이 남을 수 있습니다`)
    }
    if (!out.equals(file)) data = new Uint8Array(out)
  } else {
    // 원시 바이트 전체의 UTF-16 조각(압축 안 된 스트림·미할당 영역) + 미할당 영역의 옛 압축 사본 —
    // 스트림 단위에서 못 본 것만 추가
    const add = (part: string, where: RedactWhere) => (h: RedactHit): void => {
      if (!hits.some((x) => x.masked === h.masked && x.rule === h.rule)) hits.push({ rule: h.rule, masked: h.masked, part, where })
    }
    scrubUtf16Runs(Buffer.from(file), ctx, "check", add("(OLE 원시 바이트)", "other"))
    try { scanSlack(file, wipeFreeSectors(Buffer.from(file)), ctx, add("(미할당 섹터)", "slack")) } catch { /* 구조가 깨져 비울 수 없는 파일 — 원시 바이트 검사로 대신 */ }
  }
  return { data, hits, warnings, unscanned }
}
