/**
 * HWPX 컨테이너 PII 수술 — ZIP 안 모든 글자 저장소를 같은 길이 글자 치환으로 가린다.
 *
 * 1) XML 문단(<hp:p>) — 본문·표·중첩표·글상자·머리말/꼬리말·각주/미주·캡션·메모. 문단의 <hp:t> 조각을
 *    파서처럼 이어 붙여(run 경계·필드·조판 제어·떠 있는 개체는 투명, 탭·줄바꿈·글자처럼 취급한 표·수식·
 *    각주 표지·변경 추적 표지는 공백) 탐지하므로 run 이 갈라 놓은 번호도 잡고, 지운 글자와 넣은 글자가
 *    붙어 번호가 안 보이는 일(변경 추적)도 없다. 가린 글자 자리만 splice (한 번호 안 이어진 글자는 splice
 *    하나, 엔트리마다 한 번에 적용) — run·charPr·탭은 그대로 (patchHwpx 의 문단 통째 재작성과 다름)
 * 2) 문단에 속하지 않은 텍스트 노드(주석으로 갈린 조각은 이어서)·주석·처리 지시·모든 속성값 — 필드 명령
 *    (하이퍼링크 mailto·누름틀 안내문), 개체 설명, content.hpf 메타데이터 등. 서식 데이터 연결 경로
 *    ("./DataArea/…@code.Name")·줄 배치 캐시 속성은 건너뛴다
 * 3) Preview/PrvText.txt(첫 쪽 텍스트 캐시)·Scripts(BOM 없는 UTF-16LE) 등 텍스트 엔트리 — 인코딩 보존
 * 4) Preview/PrvImage.*(첫 쪽 렌더 724×1024) — PII 를 가린 문서면 같은 크기 흰 이미지로 교체
 * 5) BinData: 그림 메타데이터(EXIF·XMP·JPEG 주석·PNG 텍스트)는 가리고, SVG 는 XML 로, 삽입 OLE 개체(차트
 *    XML·삽입 문서·엑셀 포함)와 EMF 글자는 재검사에서 보고(가릴 수 없음 → 잔존), 화소는 미검사로 알린다
 * 글자를 바꾼 XML 은 linesegarray(줄 배치 캐시)를 지운다 — patchHwpx 와 같은 이유(한컴 변조 경고 방지).
 * 바꾼 엔트리만 교체하고 나머지 ZIP 엔트리는 원본 바이트 그대로 (patchZipEntries).
 */

import JSZip from "jszip"
import {
  scanSectionXml, findElementEnd, allLinesegRemovalSplices,
  type ScanParagraph, type ScanTable, type SpliceEdit,
} from "./roundtrip/source-map.js"
import { patchZipEntries, crc32 } from "./roundtrip/zip-patch.js"
import {
  findPii, findLiterals, previewPii, blankPreviewImage, isBindingPath, looksUtf16le, scrubImageMeta, scrubUtf16Runs,
  checkEmbeddedOle, isOleBin, isMetaImage, isEmf,
  type ScrubCtx, type ScrubResult, type RedactFileHit, type RedactWhere,
} from "./redact-scrub.js"
import { crossCellPii, brokenPii, type RowCell } from "./redact-cells.js"
import { headingTracker } from "./redact-table.js"
import { normalizeForDetect, type RedactHit } from "./redact.js"
import { readZipEntry, utf8Text } from "./hwpx/parser-shared.js"
import { nameTable } from "./shared/name-table.js"

type Pos = [number, number] | null

/** 글자별 XML 위치가 붙은 텍스트: pos[i] = text[i] 가 나온 원문 범위(엔티티면 &…; 전체), 가상 공백은 null.
 *  pos 가 null 이면 글만 모은 것: 글자마다 위치 배열을 만들면 걸린 곳이 없는 문단·속성값(대부분)에도 글자 수만큼 배열을 지었다.
 *  걸린 곳이 있을 때만 같은 길로 위치까지 다시 모은다 */
interface Mapped { text: string; pos: Pos[] | null; gaps?: number[] }

/** 원문에 없는 가상 공백 하나 (탭·줄바꿈·문단 사이·변경 추적 경계). gaps 는 그 자리: 줄이 바뀐 번호를 이어 볼 때 쓴다 (brokenPii) */
function addGap(out: Mapped): void {
  (out.gaps ??= []).push(out.text.length)
  out.text += " "
  out.pos?.push(null)
}

/** 공백처럼 읽히는 인라인 요소 (파서도 공백으로 본다) */
const WS_TAGS = new Set(["tab", "lineBreak", "br", "fwSpace", "hwSpace", "nbSpace"])

/**
 * 문단 t 조각 사이에서 글자를 끊는 요소 — 파서가 공백·줄바꿈·표 경계·수식을 내는 요소와 변경 추적 표지
 * (지운 글과 넣은 글을 둘 다 가리므로 둘이 붙으면 안 된다). 그 밖(run 경계·필드·책갈피·쪽 번호 등 조판
 * 제어·그림·각주처럼 따로 흐르는 개체)은 파서처럼 투명 — 파서 본문과 같은 글자열을 봐야 본문에서 찾은
 * 값을 파일에서도 찾는다
 */
const GAP_SEPARATORS = new Set([...WS_TAGS, "deleteBegin", "deleteEnd", "insertBegin", "insertEnd"])

/**
 * 문단 흐름 밖 개체 — 속 글자(표 셀·글상자·각주 문단)는 따로 본다. 파서처럼 문단 글자를 끊지 않되,
 * 글자처럼 취급한 표(treatAsChar="1" — 파서가 경계 표지를 낸다)·수식(LaTeX 를 낸다)·각주/미주(번호
 * 표지 "1)" 을 낸다)는 끊는다
 */
const FLOW_OBJECTS = new Set([
  "tbl", "pic", "rect", "ellipse", "line", "arc", "polygon", "curve", "connectLine", "container", "ole", "chart",
  "textart", "video", "equation", "footNote", "endNote", "header", "footer", "hiddenComment", "memo", "memogroup",
])

/** <hp:t> 안에서 글자를 끊지 않는 요소 — 형광펜·소프트 하이픈·제목 차례 표시. 그 밖(변경 추적 등)은 구분자 */
const T_INNER_TRANSPARENT = new Set(["markpenBegin", "markpenEnd", "hyphen", "titleMark", "indexmark"])

const ENTITY_RE = /&(?:#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/y

function decodeEntity(ent: string): string {
  switch (ent) {
    case "&lt;": return "<"
    case "&gt;": return ">"
    case "&amp;": return "&"
    case "&quot;": return '"'
    case "&apos;": return "'"
  }
  const m = /^&#(x?)([0-9a-fA-F]+);$/.exec(ent)
  if (m) {
    const code = parseInt(m[2], m[1] ? 16 : 10)
    if (code >= 0 && code <= 0x10ffff) return String.fromCodePoint(code)
  }
  return ent
}

/** 원문 [start,end) 텍스트(태그 없음)를 엔티티 풀어 글자별 위치와 함께 out 에 붙인다 */
function appendDecoded(xml: string, start: number, end: number, out: Mapped): void {
  let i = start
  while (i < end) {
    if (xml[i] === "&") {
      ENTITY_RE.lastIndex = i
      const m = ENTITY_RE.exec(xml)
      if (m && i + m[0].length <= end) {
        const dec = decodeEntity(m[0])
        for (let k = 0; k < dec.length; k++) {
          out.text += dec[k]
          out.pos?.push(k === 0 && dec.length === 1 ? [i, i + m[0].length] : null)
        }
        i += m[0].length
        continue
      }
    }
    if (!out.pos) {
      // 글만: 다음 엔티티(없으면 끝)까지 한 번에. indexOf 는 끝을 받지 않아 구간 밖 긴 XML 까지 훑지 않게 글자를 직접 본다
      let stop = i + 1
      while (stop < end && xml.charCodeAt(stop) !== 0x26) stop++
      out.text += xml.slice(i, stop)
      i = stop
      continue
    }
    out.text += xml[i]
    out.pos.push([i, i + 1])
    i++
  }
}

/** 원문 [start,end) 를 엔티티 해석 없이 글자 그대로 (주석·처리 지시·CDATA) */
function appendRaw(xml: string, start: number, end: number, out: Mapped): void {
  if (!out.pos) { out.text += xml.slice(start, end); return }
  for (let i = start; i < end; i++) {
    out.text += xml[i]
    out.pos.push([i, i + 1])
  }
}

/**
 * 변경 추적 문단을 보는 꼴. 경계를 끊은 꼴(기본)은 지운 글과 넣은 글을 따로 가리지만 번호 가운데를 고친 곳("010-1[지움 234][넣음 567]8-9012")은
 * 번호가 갈려 못 찾는다. final 은 지운 글을 뺀 최종본(파서가 내는 글), before 는 넣은 글을 뺀 고치기 전 글: 지운 글도 파일에 남아 있다.
 * skip 은 지금 빼는 구간 안인가
 */
interface TrackView { view: "final" | "before"; skip: boolean }
const TRACK_MARKS = new Set(["deleteBegin", "deleteEnd", "insertBegin", "insertEnd"])
const TRACKED_RE = /<(?:\w+:)?(?:delete|insert)(?:Begin|End)\b/
/** 변경 추적 표지 하나를 지나며 빼는 구간을 갱신 */
function passMark(track: TrackView, name: string): void {
  if (name === (track.view === "final" ? "deleteBegin" : "insertBegin")) track.skip = true
  else if (name === (track.view === "final" ? "deleteEnd" : "insertEnd")) track.skip = false
}

const localName = (qname: string): string => qname.slice(qname.indexOf(":") + 1)

/**
 * <hp:t> 콘텐츠(내부 태그 가능) → 글자별 위치. 공백류·변경 추적 등은 가상 공백, 형광펜·하이픈은 투명,
 * CDATA 는 글자 그대로, 주석·처리 지시는 글자가 아니라 투명 (안쪽 글자는 느슨한 검사가 따로 본다)
 */
function appendTContent(xml: string, start: number, end: number, out: Mapped, track?: TrackView): void {
  const tokRe = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<\/?([^\s/>!?]+)[^>]*>/g
  tokRe.lastIndex = start
  let cursor = start
  let m: RegExpExecArray | null
  while ((m = tokRe.exec(xml)) !== null && m.index < end) {
    if (!track?.skip) appendDecoded(xml, cursor, m.index, out)
    const name = m[2] === undefined ? "" : localName(m[2])
    if (track && TRACK_MARKS.has(name)) { if (m[0][1] !== "/") passMark(track, name) }
    else if (track?.skip) { /* 빼는 구간 안의 탭·CDATA */ }
    else if (m[1] !== undefined) appendRaw(xml, m.index + 9, m.index + 9 + m[1].length, out)
    else if (m[2] !== undefined && !T_INNER_TRANSPARENT.has(name)) addGap(out)
    cursor = m.index + m[0].length
  }
  if (!track?.skip) appendDecoded(xml, cursor, end, out)
}

/** 같은 문단 두 t 조각 사이 원문에 글자를 끊는 요소(탭·줄바꿈·글자처럼 취급한 표·수식·변경 추적)가 있는가 */
function gapSeparates(gap: string, track?: TrackView): boolean {
  const tagRe = /<(\/?)([^\s/>!?]+)(?:"[^"]*"|'[^']*'|[^>"'])*>/g
  let m: RegExpExecArray | null
  let cut = false
  while ((m = tagRe.exec(gap)) !== null) {
    const l = localName(m[2])
    if (track) {
      if (TRACK_MARKS.has(l)) { if (m[1] === "") passMark(track, l); continue }
      if (track.skip) continue
    }
    if (m[1] === "" && FLOW_OBJECTS.has(l) && !m[0].endsWith("/>")) {
      if (l === "equation" || l === "footNote" || l === "endNote") cut = true
      const end = findElementEnd(gap, m.index)
      if (end < 0) return true
      const pos = l === "tbl" ? /<(?:[\w]+:)?pos\b[^>]*>/.exec(gap.slice(m.index, end))?.[0] : undefined
      if (pos && /\btreatAsChar="1"/.test(pos)) cut = true
      if (cut && !track) return true
      tagRe.lastIndex = end // 개체 속(셀·글상자·각주 문단)은 건너뛴다
      continue
    }
    if (GAP_SEPARATORS.has(l)) cut = true
    if (cut && !track) return true // 추적 꼴은 끝까지 훑어 빼는 구간을 맞춘다
  }
  return cut
}

/** 문단 시작부터 마지막 글까지의 원문 (변경 추적 표지를 찾을 범위) */
const trackedSource = (xml: string, para: ScanParagraph): string => xml.slice(para.start, para.tRanges[para.tRanges.length - 1]?.contentEnd ?? para.start)

function paragraphText(xml: string, para: ScanParagraph, withPos = true, view?: TrackView["view"]): Mapped {
  const out: Mapped = { text: "", pos: withPos ? [] : null }
  let prevEnd = -1
  let track: TrackView | undefined
  if (view) {
    // 앞 문단에서 이어진 구간: 이 문단의 첫 표지가 끝 표지다
    const first = new RegExp(`<(?:\\w+:)?${view === "final" ? "delete" : "insert"}(Begin|End)\\b`).exec(trackedSource(xml, para))
    track = { view, skip: first?.[1] === "End" }
    if (para.tRanges.length) gapSeparates(xml.slice(para.start, para.tRanges[0].contentStart), track)
  }
  for (const t of para.tRanges) {
    if (prevEnd >= 0 && gapSeparates(xml.slice(prevEnd, t.contentStart), track)) addGap(out)
    if (!t.selfClosing) appendTContent(xml, t.contentStart, t.contentEnd, out, track)
    prevEnd = t.contentEnd
  }
  return out
}

/**
 * 스캔 결과의 모든 표와 그 안 중첩표 (깊이 상한 없음, 재귀 대신 스택). 종전엔 32단에서 멈춰 더 깊은 칸 문단이 문단 단위로
 * 보이지 않았고, run 이 가른 번호가 낱 텍스트 노드 검사에도 안 걸려 잔존 0 으로 남았다
 */
function allTables(scan: ReturnType<typeof scanSectionXml>): ScanTable[] {
  const out: ScanTable[] = []
  const stack = [...scan.tables, ...scan.orphanTables].reverse()
  while (stack.length > 0) {
    const t = stack.pop()!
    out.push(t)
    const nested = t.rows.flatMap((row) => row.flatMap((cell) => cell.tables))
    for (let i = nested.length - 1; i >= 0; i--) stack.push(nested[i])
  }
  return out
}

/** 스캔 결과의 모든 문단 (본문·글상자·머리말류·표 셀·중첩표) */
function allParagraphs(scan: ReturnType<typeof scanSectionXml>): ScanParagraph[] {
  const out = [...scan.bodyParagraphs, ...scan.excludedParagraphs]
  for (const t of allTables(scan)) for (const row of t.rows) for (const cell of row) for (const p of cell.paragraphs) out.push(p)
  return out
}

const CONTAINER_WHERE: Record<string, RedactWhere> = nameTable({
  header: "header", footer: "footer", footNote: "footnote", endNote: "endnote", fn: "footnote", en: "endnote",
  caption: "caption", memo: "memo", memogroup: "memo", hiddenComment: "hidden",
})

/** 머리말·각주 등 컨테이너 범위 목록 — excluded 문단 위치 분류용 */
function containerRanges(xml: string): Array<{ start: number; end: number; where: RedactWhere }> {
  const out: Array<{ start: number; end: number; where: RedactWhere }> = []
  for (const m of xml.matchAll(/<((?:[\w]+:)?(header|footer|footNote|endNote|caption|memogroup|memo|hiddenComment))[\s>]/g)) {
    const end = findElementEnd(xml, m.index as number)
    if (end > 0) out.push({ start: m.index as number, end, where: CONTAINER_WHERE[m[2]] ?? "other" })
  }
  return out
}

function paragraphWhere(para: ScanParagraph, ranges: ReturnType<typeof containerRanges>): RedactWhere {
  if (para.kind === "body") return "body"
  if (para.kind === "draw") return "textbox"
  if (para.kind === "cell") return para.inTextbox ? "textbox" : "table"
  let best: { start: number; where: RedactWhere } | undefined
  for (const r of ranges) {
    if (r.start < para.start && para.start < r.end && (!best || r.start > best.start)) best = r
  }
  return best?.where ?? "other"
}

/** 짧은 글 탐지 결과를 맥락(ScrubCtx)마다 기억한다. 속성값("HORIZONTAL"·"141")과 칸 글은 같은 글이 수없이 되풀이된다:
 *  인명 규칙을 켜면 두 글자 넘는 속성값을 모두 탐지해 1만 5천 줄 명부에서 속성 90만 개를 가리기·재검사 두 번 다 훑었다.
 *  findPii 는 글과 맥락만 보므로 같은 글이면 결과가 같다 */
const MEMO_TEXT_MAX = 128
const MEMO_MAX = 100_000
const piiMemo = new WeakMap<ScrubCtx, Map<string, RedactHit[]>>()
function findPiiMemo(text: string, ctx: ScrubCtx): RedactHit[] {
  if (text.length > MEMO_TEXT_MAX) return findPii(text, ctx)
  let memo = piiMemo.get(ctx)
  if (!memo) piiMemo.set(ctx, (memo = new Map()))
  let found = memo.get(text)
  if (!found) {
    found = findPii(text, ctx)
    if (memo.size < MEMO_MAX) memo.set(text, found)
  }
  return found
}

/**
 * 텍스트 한 단위 탐지 → 리포트 + splice. 한 번호 안에서 원문이 이어진 글자들은 splice 하나로 묶는다
 * (명단 2,000행에서 글자마다 splice 하던 것이 이차 시간이었다).
 */
function maskMapped(m: Mapped, ctx: ScrubCtx, onHit: (h: RedactHit) => void, splices: SpliceEdit[] | null, withPos?: () => Mapped): void {
  const found = findPiiMemo(m.text, ctx)
  if (found.length === 0) return
  // 글만 모았으면 걸린 곳이 있을 때 위치까지 다시 모은다 (같은 길이라 글이 같다)
  const pos = splices ? (m.pos ?? withPos!().pos!) : null
  for (const h of found) {
    onHit(h)
    if (!pos) continue
    let run: SpliceEdit | null = null
    for (let k = 0; k < h.length; k++) {
      const p = pos[h.index + k]
      if (!p || h.masked[k] === m.text[h.index + k]) { run = null; continue }
      if (run && run.end === p[0]) { run.end = p[1]; run.replacement += ctx.maskChar }
      else { run = { start: p[0], end: p[1], replacement: ctx.maskChar }; splices!.push(run) }
    }
  }
}

/** Mapped 여럿을 가상 공백 하나로 잇는다 (하나라도 글만이면 글만) */
function joinMapped(parts: Mapped[]): Mapped {
  const out: Mapped = { text: "", pos: parts.every((m) => m.pos) ? [] : null }
  parts.forEach((m, i) => {
    if (i) addGap(out)
    if (m.gaps) (out.gaps ??= []).push(...m.gaps.map((g) => g + out.text.length))
    out.text += m.text
    if (out.pos) for (const p of m.pos!) out.pos.push(p) // 글자마다 한 칸이라 긴 문단(약 12만 자)이면 펼침 인자가 스택을 넘는다
  })
  return out
}

/**
 * 문단 단위로는 안 보이는 번호: 표 칸에 나눠 적은 번호("| 주민등록번호 | 900101 | - | 1234567 |", crossCellPii)와 한 칸·한 문단 안에서
 * 줄이 바뀐 번호("900101-⏎1234568", brokenPii). 각 칸 글자 자리로 되돌려 가린다. 이미 가린 글자(문단 단위 splice)는 건너뛴다
 */
/** 문단 단위 탐지 뒤에 한 번 더 볼 문단: 줄이 바뀐 번호(gaps), 변경 추적 문단의 최종본·고치기 전 글(view) */
interface LoosePara { para: ScanParagraph; m: Mapped; view?: TrackView["view"] }

function maskSplitCells(
  xml: string, scan: ReturnType<typeof scanSectionXml>, broken: readonly LoosePara[], ranges: ReturnType<typeof containerRanges>, ctx: ScrubCtx,
  report: (h: RedactHit, where: RedactWhere) => void, splices: SpliceEdit[] | null,
): void {
  const done = splices ? [...splices].sort((a, b) => a.start - b.start) : []
  const added = new Set<number>()
  const covered = (at: number): boolean => {
    if (added.has(at)) return true
    let lo = 0, hi = done.length - 1, k = -1
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (done[mid].start <= at) { k = mid; lo = mid + 1 } else hi = mid - 1 }
    return k >= 0 && at < done[k].end
  }
  const apply = (found: RedactHit[], where: RedactWhere, withPos: () => Mapped): void => {
    if (!found.length) return
    const m = splices ? withPos() : null
    for (const h of found) {
      let fresh = !m
      if (m && splices) for (let k = 0; k < h.length; k++) {
        const p = m.pos![h.index + k]
        if (!p || h.masked[k] === m.text[h.index + k] || covered(p[0])) continue
        splices.push({ start: p[0], end: p[1], replacement: ctx.maskChar })
        added.add(p[0])
        fresh = true
      }
      if (fresh) report(h, where)
    }
  }
  const trackedParas = new Set<ScanParagraph>()
  for (const { para, m, view } of broken) {
    const where = paragraphWhere(para, ranges)
    const withPos = (): Mapped => paragraphText(xml, para, true, view)
    if (view) { trackedParas.add(para); apply(findPii(m.text, ctx), where, withPos) }
    if (m.gaps && para.kind !== "cell") apply(brokenPii(m, "", ctx), where, withPos) // 칸 문단은 칸 단위로 본다
  }
  for (const t of allTables(scan)) {
    const heads = headingTracker()
    for (const row of t.rows) {
      const first = row.find((c) => c.paragraphs.length)?.paragraphs[0]
      const where = first ? paragraphWhere(first, ranges) : "table"
      let header: Array<string | undefined> | undefined
      const views = trackedParas.size > 0 && row.some((c) => c.paragraphs.some((p) => trackedParas.has(p))) ? [undefined, "final", "before"] as const : [undefined]
      for (const view of views) {
        const cellText = (withPos: boolean) => row.map((cell) => joinMapped(cell.paragraphs.map((p) => paragraphText(xml, p, withPos, view))))
        const texts = cellText(false)
        header ??= heads(row.map((c, i) => ({ col: c.colAddr ?? i, span: c.colSpan, down: c.rowSpan, text: texts[i].text })))
        const cells: RowCell[] = texts.map((m, i) => ({ text: m.text, gaps: m.gaps, header: header![i] }))
        let mapped: Mapped[] | undefined
        const withPos = (): Mapped[] => (mapped ??= cellText(true))
        apply(crossCellPii(cells, ctx), where, () => joinMapped(withPos()))
        cells.forEach((c, i) => apply(brokenPii(c, cells[i - 1]?.text ?? "", ctx), where, () => withPos()[i]))
      }
    }
  }
}

/** splice 일괄 적용 — 정렬 후 한 번에 이어 붙인다 (선형 시간). 겹치면 내부 오류 */
function applySplicesLinear(src: string, splices: SpliceEdit[]): string {
  const sorted = [...splices].sort((a, b) => a.start - b.start || a.end - b.end)
  const parts: string[] = []
  let cursor = 0
  for (const s of sorted) {
    if (s.start < cursor) throw new Error("마스킹 splice 범위 겹침 — 내부 오류")
    parts.push(src.slice(cursor, s.start), s.replacement)
    cursor = s.end
  }
  parts.push(src.slice(cursor))
  return parts.join("")
}

/** 줄 배치 캐시 등 구조 속성만 있는 요소 — 속성값 검사를 건너뛴다 */
const STRUCTURAL_ELEMENTS = new Set(["lineseg", "linesegarray"])

/**
 * 문단이 소유하지 않은 텍스트·속성값 탐지. owned = 문단 t 콘텐츠 범위(이미 문단 단위로 처리).
 * 요소 태그 사이 텍스트 노드는 주석·처리 지시로 갈려도 이어서 본다(tel:010-2345<!--x-->-6789).
 * 주석·처리 지시·DOCTYPE 의 안쪽 글자도 따로 본다. 위치 분류는 가장 가까운 여는 요소 이름으로.
 */
function scrubLooseText(
  xml: string, owned: Array<[number, number]>, ctx: ScrubCtx, partWhere: RedactWhere | null,
  report: (h: RedactHit, where: RedactWhere) => void, splices: SpliceEdit[] | null,
): void {
  const tokenRe = /<!--([\s\S]*?)-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?([\s\S]*?)\?>|<!((?:"[^"]*"|'[^']*'|[^>"'])*)>|<(\/?)([^\s/>!?]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g
  const stack: string[] = []
  // 짧은 글(5자 미만)·영숫자 없는 속성값은 번호가 못 들어간다 — 본문에서 찾은 짧은 이름 리터럴이 있으면 두 글자부터
  // 본다 (content.hpf 작성자 "홍길동" 등)
  const shortLits = ctx.literals.some((l) => l.norm.length < 6)
  const minText = shortLits ? 2 : 5
  let oi = 0
  /** 걸린 곳이 없던 속성 글 묶음(태그 이름 뒤 전부). 같은 속성 줄이 수없이 되풀이된다(표 칸마다 같은 칸 속성):
   *  속성값마다 나눠 보는 일을 되풀이하지 않는다. 걸린 곳은 글만으로 정해지므로 같은 글이면 또 없다 */
  const cleanAttrs = new Set<string>()
  let pending: Mapped | null = null
  let pendingWhere: RedactWhere = "other"
  const whereOf = (fallback: RedactWhere): RedactWhere => {
    if (partWhere) return partWhere
    for (let i = stack.length - 1; i >= 0; i--) {
      const l = stack[i]
      if (l === "stringParam" || l === "fieldBegin" || l === "parameters") return "field"
      if (l === "shapeComment") return "attribute"
      if (CONTAINER_WHERE[l]) return CONTAINER_WHERE[l]
    }
    return fallback
  }
  const flush = (): void => {
    if (pending && pending.text.length >= minText && !isBindingPath(pending.text)) {
      const where = pendingWhere
      maskMapped(pending, ctx, (h) => report(h, where), splices)
    }
    pending = null
  }
  const addText = (fill: (out: Mapped) => void): void => {
    if (!pending) { pending = { text: "", pos: [] }; pendingWhere = whereOf("other") }
    fill(pending)
  }
  const scanInner = (start: number, text: string): void => {
    const mapped: Mapped = { text: "", pos: [] }
    appendRaw(xml, start, start + text.length, mapped)
    maskMapped(mapped, ctx, (h) => report(h, partWhere ?? "other"), splices)
  }
  const isOwned = (at: number): boolean => {
    while (oi < owned.length && owned[oi][1] <= at) oi++
    return oi < owned.length && owned[oi][0] <= at && at < owned[oi][1]
  }
  for (const m of xml.matchAll(tokenRe)) {
    const at = m.index as number
    if (m[9] !== undefined || m[2] !== undefined) {
      // 텍스트 노드·CDATA — 문단 소유 범위(<hp:t> 안)면 문단 단위로 이미 봤다: 그 앞에서 끊고 건너뜀
      if (isOwned(at)) { flush(); continue }
      if (m[9] !== undefined) addText((out) => appendDecoded(xml, at, at + m[9].length, out))
      else addText((out) => appendRaw(xml, at + 9, at + 9 + m[2].length, out))
      continue
    }
    if (m[1] !== undefined) { scanInner(at + 4, m[1]); continue } // 주석 — 안쪽 글자 따로, 텍스트는 이어 봄
    if (m[3] !== undefined) { scanInner(at + 2, m[3]); continue } // 처리 지시
    if (m[4] !== undefined) { flush(); scanInner(at + 2, m[4]); continue } // DOCTYPE·ENTITY 선언
    if (m[6] === undefined) continue
    flush()
    const local = localName(m[6])
    if (m[5] === "/") {
      const i = stack.lastIndexOf(local)
      if (i >= 0) stack.length = i
      continue
    }
    // 속성값 — 정수만인 값도 본다(누름틀 이름 "01023456789"). 데이터 연결 경로·줄 배치 캐시는 건너뜀
    const attrs = m[7] ?? ""
    if (attrs.includes("=") && !STRUCTURAL_ELEMENTS.has(local) && !cleanAttrs.has(attrs)) {
      const attrBase = at + 1 + m[6].length
      let hit = false
      for (const a of attrs.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const val = a[2] ?? a[3] ?? ""
        if (val.length < minText || (!shortLits && !/[0-9A-Za-z]/.test(val)) || isBindingPath(val)) continue
        const valStart = attrBase + (a.index as number) + a[0].length - val.length - 1
        const decoded = (withPos: boolean): Mapped => {
          const mapped: Mapped = { text: "", pos: withPos ? [] : null }
          appendDecoded(xml, valStart, valStart + val.length, mapped)
          return mapped
        }
        maskMapped(decoded(false), ctx, (h) => { hit = true; report(h, partWhere ?? "attribute") }, splices, () => decoded(true))
      }
      if (!hit && cleanAttrs.size < MEMO_MAX) cleanAttrs.add(attrs)
    }
    if (m[8] !== "/") stack.push(local)
  }
  flush()
}

/** XML 한 엔트리 수술 — 문단 단위 + 느슨한 텍스트/속성. 바뀐 게 없으면 null */
function scrubXml(
  xml: string, part: string, ctx: ScrubCtx, mode: "mask" | "check", hits: RedactFileHit[],
): string | null {
  const splices: SpliceEdit[] | null = mode === "mask" ? [] : null
  const partWhere: RedactWhere | null = /content\.hpf$/i.test(part) ? "metadata" : null
  const owned: Array<[number, number]> = []
  if (/<(?:[\w]+:)?p[\s>]/.test(xml) && /<(?:[\w]+:)?t[\s>/]/.test(xml)) {
    const scan = scanSectionXml(xml, 0)
    const ranges = containerRanges(xml)
    const broken: LoosePara[] = []
    const tracked = TRACKED_RE.test(xml)
    for (const para of allParagraphs(scan)) {
      for (const t of para.tRanges) owned.push([t.contentStart, t.contentEnd])
      const where = paragraphWhere(para, ranges)
      const m = paragraphText(xml, para, false)
      if (m.gaps && para.kind !== "cell") broken.push({ para, m })
      if (tracked && TRACKED_RE.test(trackedSource(xml, para))) {
        for (const view of ["final", "before"] as const) broken.push({ para, m: paragraphText(xml, para, false, view), view })
      }
      maskMapped(m, ctx, (h) => hits.push({ rule: h.rule, masked: h.masked, part, where }), splices, () => paragraphText(xml, para))
    }
    owned.sort((a, b) => a[0] - b[0])
    maskSplitCells(xml, scan, broken, ranges, ctx, (h, where) => hits.push({ rule: h.rule, masked: h.masked, part, where }), splices)
  }
  scrubLooseText(xml, owned, ctx, partWhere, (h, where) => hits.push({ rule: h.rule, masked: h.masked, part, where }), splices)
  if (!splices || splices.length === 0) return null
  if (xml.includes("linesegarray")) for (const s of allLinesegRemovalSplices(xml)) splices.push(s) // 문단마다 하나라 펼침 인자는 스택 넘침
  return applySplicesLinear(xml, splices)
}

/**
 * 텍스트 엔트리(Preview/PrvText.txt·Scripts 등)는 줄 단위 탐지. 미리보기 글은 칸마다 "<…>" 로 적힌 표 행의 칸을 넘는 번호와
 * 한컴이 자른 글 끝의 번호 조각도 (previewPii, 줄 단위로 가린 뒤 남은 글에서)
 */
function scrubPlainText(text: string, part: string, ctx: ScrubCtx, mode: "mask" | "check", hits: RedactFileHit[]): string | null {
  const where: RedactWhere = /^Preview\//i.test(part) ? "preview" : "other"
  let changed = false
  const lines = text.split("\n").map((line) => {
    const found = findPii(line, ctx)
    if (found.length === 0) return line
    let out = ""
    let cursor = 0
    for (const h of found) {
      hits.push({ rule: h.rule, masked: h.masked, part, where })
      out += line.slice(cursor, h.index) + h.masked
      cursor = h.index + h.length
    }
    changed = true
    return out + line.slice(cursor)
  })
  let out = lines.join("\n")
  if (where === "preview") {
    const found = previewPii(out, ctx)
    if (found.length > 0) {
      const chars = out.split("")
      for (const h of found) {
        hits.push({ rule: h.rule, masked: h.masked.replace(/\s+/g, " "), part, where }) // 줄을 넘은 주소도 본문과 같은 한 줄로 알린다
        for (let k = 0; k < h.length; k++) chars[h.index + k] = h.masked[k]
      }
      out = chars.join("")
      changed = true
    }
  }
  return mode === "mask" && changed ? out : null
}

const isXmlName = (n: string): boolean => /\.(xml|hpf|rdf)$/i.test(n)
const isTextName = (n: string): boolean => /\.(txt|js|json|csv|html?)$/i.test(n) || /^Scripts\//i.test(n)
const isPreviewImage = (n: string): boolean => /^Preview\/PrvImage\./i.test(n)
const nameList = (names: string[]): string => names.length <= 5 ? names.join(", ") : `${names.slice(0, 5).join(", ")} 외 ${names.length - 5}개`

const STRIP_ENTITY: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&amp;": "&" }

/** 태그를 걷어 이은 글자에 리터럴(본문에서 찾은 값)이 남았는가 — 재검사 안전망 (문단 조립과 독립) */
function literalLeftovers(xml: string, part: string, ctx: ScrubCtx, hits: RedactFileHit[]): void {
  if (ctx.literals.length === 0) return
  // 태그를 걷고 엔티티 다섯을 푸는 일을 한 번에 (차례로 여섯 번 바꾸면 33MB 구역에서 66MB 글을 여섯 벌 만들었다. &amp; 를 맨 끝에
  // 풀던 것과 결과가 같다: 한 번에 바꾸면 푼 글을 다시 보지 않는다)
  const stripped = normalizeForDetect(xml.replace(/<[^>]*>|&(?:lt|gt|quot|apos|amp);/g, (m) => STRIP_ENTITY[m] ?? ""))
  for (const { lit } of findLiterals(stripped, ctx.literals)) {
    if (!hits.some((x) => x.part === part && x.masked === lit.masked)) hits.push({ rule: lit.rule, masked: lit.masked, part, where: "other" })
  }
}

/**
 * HWPX 한 파일을 훑는다. mask: 가린 파일 + 가린 곳 목록, check: 찾은 곳만 (data 는 입력 그대로 —
 * 가릴 수 없는 삽입 OLE 개체·압축 메타데이터 속 PII 도 여기서 잔존으로 드러난다).
 */
/**
 * 메모·변경 추적 작성자: 메모 필드의 Author 칸과 명령 "MEMO/65535/1/…/…/작성자/" 의 다섯째 칸, header 의 trackChangeAuthor name. 이름만 홀로 적힌 칸이라 이름 규칙이 보지 못해
 * 가린 사본에 남았다. 이름 가리기를 켰으면 같은 길이로 가린다(HWP 는 redact-hwp5 의 같은 칸). 바꾼 것이 없으면 null
 */
function memoAuthors(xml: string, part: string, ctx: ScrubCtx, mode: "mask" | "check", hits: RedactFileHit[]): string | null {
  let changed = false
  const mask = (pre: string, author: string, post: string): string => {
    if (!author || /^[*●○◯×#]+$/.test(author)) return pre + author + post
    hits.push({ rule: "name", masked: ctx.maskChar.repeat(author.length), part, where: "field" })
    if (mode !== "mask") return pre + author + post
    changed = true
    return pre + ctx.maskChar.repeat(author.length) + post
  }
  const out = xml
    .replace(/(<hp:stringParam name="Author">)([^<]*)(<\/hp:stringParam>)/g, (_m, a: string, b: string, c: string) => mask(a, b, c))
    .replace(/(<hp:stringParam name="Command">MEMO\/(?:[^/<]*\/){4})([^/<]*)(\/)/g, (_m, a: string, b: string, c: string) => mask(a, b, c))
    // 변경 추적 작성자(header.xml)도 이름만 홀로 적힌 칸
    .replace(/(<hh:trackChangeAuthor\b[^>]*\bname=")([^"]*)(")/g, (_m, a: string, b: string, c: string) => mask(a, b, c))
  return changed ? out : null
}

/** 문서 정보 파트: 한컴 content.hpf, Dublin Core meta.xml·docProps/core.xml */
const isDocInfoPart = (part: string): boolean => /(?:^|\/)(?:content\.hpf|meta\.xml|core\.xml)$/i.test(part)

/**
 * 문서 정보의 작성자·마지막 저장한 사람(content.hpf opf:meta creator·lastsaveby, dc:creator·cp:lastModifiedBy). 이름만 홀로 적힌
 * 칸이라 이름 규칙이 못 잡고, 본문에 없는 이름이면 리터럴로도 못 가려 가린 사본에 실명이 남았다. 이름 가리기를 켰으면 통째로 같은
 * 길이로 가린다 (HWP 는 요약 정보 4·8번 칸). 문단·속성 검사보다 먼저 해서 같은 칸을 두 번 세지 않는다. 바꾼 것이 없으면 null
 */
function docAuthors(xml: string, part: string, ctx: ScrubCtx, mode: "mask" | "check", hits: RedactFileHit[]): string | null {
  let changed = false
  const mask = (open: string, value: string): string => {
    const len = value.replace(/&(?:#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, "_").length // 엔티티는 한 글자
    if (!value.trim() || [...value].every((c) => c === ctx.maskChar || "*●○◯×#".includes(c))) return open + value
    hits.push({ rule: "name", masked: ctx.maskChar.repeat(len), part, where: "metadata" })
    if (mode !== "mask") return open + value
    changed = true
    return open + ctx.maskChar.repeat(len)
  }
  const out = xml
    .replace(/(<(?:[\w-]+:)?meta\b[^>]*\bname="(?:creator|lastsaveby)"[^>]*(?<!\/)>)([^<]*)(?=<\/)/g, (_m, a: string, b: string) => mask(a, b))
    .replace(/(<(?:dc:creator|cp:lastModifiedBy)\b[^>]*(?<!\/)>)([^<]*)(?=<\/)/g, (_m, a: string, b: string) => mask(a, b))
  return changed ? out : null
}

/** 가리기가 적어 둔 결과 엔트리 글과 그 UTF-8 바이트의 크기·CRC-32. 재검사가 결과 파일에서 푼 바이트와 맞으면 verified */
export interface KnownEntryText { text: string; size: number; crc: number; verified?: boolean }

/**
 * texts: 가리기(mask)가 결과 파일의 UTF-8 XML 엔트리 글(가린 엔트리는 가린 글, 그대로인 엔트리는 읽은 글)과 그 바이트의 크기·CRC 를 적어 두고,
 * 이어서 그 결과를 재검사(check)할 때 결과 파일에서 푼 바이트가 크기·CRC 로 맞으면 그 글을 쓴다: 33MB 구역을 다시 UTF-8 로 읽지 않는다
 * (0.05초와 66MB). 바이트가 다르면(쓰기·압축 결함, 대리 글자 반쪽처럼 UTF-8 로 쓰면 바뀌는 글) 예전처럼 푼 바이트를 읽는다
 */
export async function scrubHwpx(original: Uint8Array, ctx: ScrubCtx, mode: "mask" | "check", texts?: Map<string, KnownEntryText>): Promise<ScrubResult> {
  const zip = await JSZip.loadAsync(original)
  const hits: RedactFileHit[] = []
  const warnings: string[] = []
  const unscanned: string[] = []
  const replacements = new Map<string, Uint8Array>()
  const encoder = new TextEncoder()
  const previews: string[] = []
  const blanked: string[] = []
  const pictures: string[] = []
  const embedded: string[] = []

  /** 글자 엔트리 해독 — UTF-8, BOM 붙은 UTF-16LE, BOM 없는 UTF-16LE(한컴 Scripts). 모르면 null. 되쓸 때 같은 인코딩 */
  const decode = (bytes: Buffer): { text: string; encode: (s: string) => Uint8Array } | null => {
    if ((bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes.includes(0) && looksUtf16le(bytes))) {
      return { text: bytes.toString("utf16le"), encode: (x) => Buffer.from(x, "utf16le") }
    }
    return bytes.includes(0) ? null : { text: utf8Text(bytes), encode: (x) => encoder.encode(x) }
  }

  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || name === "mimetype") continue
    if (isPreviewImage(name)) { previews.push(name); continue }
    const xmlPart = isXmlName(name) || /^BinData\/.*\.svg$/i.test(name)
    const bytes = Buffer.from(await readZipEntry(entry, "uint8array"))
    if (xmlPart) {
      const known = mode === "check" ? texts?.get(name) : undefined
      const same = known !== undefined && known.size === bytes.length && known.crc === crc32(bytes)
      if (known) known.verified = same
      const dec = same ? { text: known.text, encode: (x: string) => encoder.encode(x) } : decode(bytes)
      if (!dec) { unscanned.push(name); continue }
      const utf8 = !(bytes[0] === 0xff && bytes[1] === 0xfe) && !bytes.includes(0)
      const authors = ctx.rules.includes("name") && isDocInfoPart(name) ? docAuthors(dec.text, name, ctx, mode, hits) : null
      const scrubbed = scrubXml(authors ?? dec.text, name, ctx, mode, hits) ?? authors
      const next = ctx.rules.includes("name") ? memoAuthors(scrubbed ?? dec.text, name, ctx, mode, hits) ?? scrubbed : scrubbed
      const written = next !== null ? dec.encode(next) : null
      if (written) replacements.set(name, written)
      if (mode === "mask" && texts && utf8) {
        const out = written ?? bytes
        texts.set(name, { text: next ?? dec.text, size: out.length, crc: crc32(out) })
      }
      if (mode === "check") literalLeftovers(dec.text, name, ctx, hits)
      continue
    }
    if (/^BinData\//i.test(name)) {
      const report = (where: RedactWhere) => (h: RedactHit): void => { hits.push({ rule: h.rule, masked: h.masked, part: name, where }) }
      if (isOleBin(bytes) || isEmf(bytes)) {
        // 삽입 OLE 개체(차트·삽입 문서·엑셀)·EMF — 제자리에서 못 가린다. 재검사에서 안의 글자를 보고해 잔존으로 드러낸다
        embedded.push(name)
        if (mode === "check") {
          if (isOleBin(bytes)) await checkEmbeddedOle(bytes, ctx, report("other"))
          else scrubUtf16Runs(bytes, ctx, "check", report("other"))
        }
      } else {
        pictures.push(name)
        if (isMetaImage(bytes) && scrubImageMeta(bytes, ctx, mode, report("metadata"))) replacements.set(name, bytes)
      }
      continue
    }
    // 텍스트 엔트리(Preview/PrvText.txt·Scripts 등) — 같은 인코딩으로 되쓴다
    const dec = decode(bytes)
    if (dec) {
      const next = scrubPlainText(dec.text, name, ctx, mode, hits)
      if (next !== null) replacements.set(name, dec.encode(next))
    } else if (isTextName(name)) {
      unscanned.push(name) // 글자가 들어 있을 자리인데 인코딩을 몰라 못 읽음 — 잔존급 실패
    } else {
      warnings.push(`알 수 없는 바이너리 엔트리 ${name} 는 검사하지 못했습니다`)
    }
  }

  if (mode === "mask") {
    if (unscanned.length > 0) warnings.push(`인코딩을 몰라 검사하지 못한 글자 엔트리: ${unscanned.join(", ")}`)
    if (hits.length > 0 || ctx.literals.length > 0) {
      for (const name of previews) {
        const img = await readZipEntry(zip.file(name)!, "uint8array")
        if (img.length === 0) continue
        const blank = blankPreviewImage(img)
        if (blank) { replacements.set(name, blank); blanked.push(name) }
        else unscanned.push(`${name} (형식을 몰라 지우지 못한 미리보기 이미지: 첫 쪽 그림에 PII 가 보일 수 있음)`)
      }
      if (blanked.length > 0) warnings.push(`미리보기 이미지(${blanked.join(", ")})를 같은 크기의 흰 이미지로 바꿨습니다 — 한컴에서 저장하면 다시 만들어집니다`)
    }
    if (pictures.length > 0) warnings.push(`삽입 그림 ${pictures.length}개(${nameList(pictures)})는 화소 속 글자(스캔 문서 등)를 탐지하지 못합니다. JPEG·PNG 메타데이터(EXIF·XMP·주석·PNG 글 청크)만 검사했습니다`)
    if (embedded.length > 0) warnings.push(`삽입 개체 ${embedded.length}개(${nameList(embedded)} — OLE·EMF)는 가리지 못합니다 — 안의 글자에 PII 가 있으면 재검사 잔존으로 보고됩니다`)
  }

  // ZIP 원시 바이트는 따로 훑지 않는다 — 엔트리는 전부 압축 해제본으로 봤고, 압축 데이터를 1바이트
  // 조각으로 훑으면 "8@F.eq" 같은 난수 이메일 모양이 걸린다(실코퍼스 실측). 엔트리 사이 틈은 미검사.
  const data = mode === "mask" && replacements.size > 0 ? patchZipEntries(original, replacements) : original
  return { data, hits, warnings, unscanned }
}
