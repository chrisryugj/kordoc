/**
 * 패치의 짝 찾기(patcher.ts 에서 나눔): IR 블록 → 편집 유닛, IR 문단 → 원문 문단(머리말·꼬리말 블록과 각주 부호 포함).
 * HWPX·HWP5 패치와 세션 편집이 같이 쓴다
 */

import { blocksToMarkdown } from "../table/builder.js"
import type { IRBlock } from "../types.js"
import { shownText, findElementEnd, decodeXmlEntities, type SectionScan, type ScanParagraph, type ScanTable } from "./source-map.js"
import { noteFormatFrom, noteRefMark, type NoteNumberFormat } from "../hwpx/notes.js"
import { noScriptTags, splitMarkdownUnits, joinBoxLines, boxLines, normForMatch, sanitizeText, looseRaw, alignUnitsEx, type MdUnit } from "./markdown-units.js"
import { maskMath } from "../math-span.js"

// ─── 유닛 구성 ───────────────────────────────────────

export interface OrigUnit extends MdUnit {
  /** 출처 IR 블록 인덱스 */
  blockIdx: number
  role?: "caption"
  /** 한 문단 블록이 여러 유닛으로 갈라짐 (강제 줄바꿈 \n\n, 문단 내 '|' 줄, [별표] 2블록
   *  병합) — 유닛 하나의 수정이 문단 전체를 덮어쓰므로 부분 수정 미지원 처리 */
  fragment?: boolean
  /** 강제 줄바꿈 빈 줄로 갈라진 문단 조각의 순번 — 조각 글만 바꿔 문단 전체 글로 다시 맞춘다 */
  part?: number
}

/**
 * IR 블록별 개별 렌더링으로 유닛 생성 — blocksToMarkdown의 [별표 N] 2블록
 * 병합 규칙을 재현해 전체 렌더와 동일한 분할을 보장한다.
 */
export function buildOrigUnits(blocks: IRBlock[]): OrigUnit[] {
  const units: OrigUnit[] = []
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    let consume = 1
    let chunk: string
    if (block.type === "paragraph" && block.text && /^\[별표\s*\d+/.test(sanitizeText(block.text))) {
      const next = blocks[i + 1]
      if (next?.type === "paragraph" && next.text && /관련\)?$/.test(next.text)) consume = 2
      chunk = blocksToMarkdown(blocks.slice(i, i + consume))
    } else {
      chunk = blocksToMarkdown([block])
    }
    if (chunk) {
      const subUnits = block.type === "table" ? joinBoxLines(splitMarkdownUnits(chunk)) : splitMarkdownUnits(chunk)
      // 문단/헤딩 블록이 여러 유닛으로 갈라지거나 [별표] 2블록 병합이면 부분 수정 불가
      const isFragment = consume === 2
        || ((block.type === "paragraph" || block.type === "heading") && subUnits.length > 1)
      for (let s = 0; s < subUnits.length; s++) {
        const u: OrigUnit = { ...subUnits[s], blockIdx: i, fragment: isFragment || undefined }
        if (isFragment && consume === 1 && block.text?.includes("\n")) u.part = s
        // 표 캡션 — 표 유닛 앞의 **...** 텍스트 유닛
        if (block.type === "table" && block.table?.caption && s === 0 && subUnits.length > 1 && u.kind === "text" && u.raw.startsWith("**")) {
          u.role = "caption"
        }
        units.push(u)
      }
    }
    i += consume - 1
  }
  return units
}

/** 1×1·1열 표 유닛에 든 그림 줄. 편집본에서 이 그림이 든 줄 묶음도 한 유닛으로 본다 (joinBoxLines) */
export function boxPictures(units: OrigUnit[], blocks: IRBlock[]): Set<string> {
  return new Set(units.flatMap(u => (blocks[u.blockIdx].type === "table" && (u.kind === "text" || u.kind === "image") ? u.lines.filter(l => /^!\[[^\]]*\]\([^)]*\)$/.test(l)) : [])))
}

/**
 * 1×1·1열 표는 칸 줄을 빈 줄 없이 낸다. 편집본이 그 줄 사이를 빈 줄로 띄웠으면 조각들을 다시 한 유닛으로 묶는다. 갈라진 채로 두면 첫 조각만
 * 표와 짝지어지고 나머지 줄은 지운 줄이 되어, 별표 틀에 문단 하나를 더한 편집이 뒤쪽 줄의 글을 문서에서 지웠다. 어느 줄이 그 표의 것인지는
 * 원본과 편집본의 줄을 정렬해 가리고, 다른 블록의 줄이 섞인 조각은 묶지 않는다. 사이에 낀 표·구분선은 칸 안에 넣을 수 없어
 * 묶음 뒤에 두고 past 로 알린다
 */
export function joinSplitBoxes(edited: MdUnit[], orig: OrigUnit[], blocks: IRBlock[], past?: (u: MdUnit) => void): MdUnit[] {
  const isBox = (u: MdUnit): boolean => u.kind === "text" || u.kind === "image"
  const boxes = new Set(orig.filter(o => isBox(o) && o.lines.length > 1 && blocks[o.blockIdx].type === "table"))
  if (!boxes.size) return edited
  // 표의 줄이 편집 유닛 둘 이상에 나뉘어 있을 때만 줄을 정렬한다. 같은 표가 여럿이면 편집본에 그대로 남은 수로 본다
  const count = (units: MdUnit[]) => { const m = new Map<string, number>(); for (const u of units) { const raw = looseRaw(u.raw); m.set(raw, (m.get(raw) ?? 0) + 1) } return m }
  const left = count(edited), had = count(orig), at = new Map<string, Set<number>>()
  edited.forEach((u, k) => { for (const l of u.lines) { const key = looseRaw(l); at.set(key, (at.get(key) ?? new Set()).add(k)) } })
  const split = (o: OrigUnit) => { const raw = looseRaw(o.raw); return (left.get(raw) ?? 0) < had.get(raw)! && new Set(o.lines.flatMap(l => [...at.get(looseRaw(l)) ?? []])).size > 1 }
  if (![...boxes].some(split)) return edited
  const flat = (units: MdUnit[]) => units.flatMap((u, k) => (isBox(u) ? u.lines : [u.raw]).map(l => ({ line: looseRaw(l), k })))
  const a = flat(orig), b = flat(edited), { pairs, coarse } = alignUnitsEx(a.map(x => x.line), b.map(x => x.line))
  if (coarse) return edited
  const owners = edited.map(() => new Set<number>())
  for (const [i, j] of pairs) if (i !== null && j !== null) owners[b[j].k].add(a[i].k)
  const out: MdUnit[] = []
  for (let i = 0, end = 0; i < edited.length; i = end + 1) {
    end = i
    const [o] = owners[i]
    if (isBox(edited[i]) && owners[i].size === 1 && boxes.has(orig[o])) {
      for (let j = i + 1; j < edited.length && (!owners[j].size || owners[j].size === 1 && owners[j].has(o)); j++) if (owners[j].size) end = j
    }
    const run = edited.slice(i, end + 1), parts = run.filter(isBox), lines = parts.flatMap(u => u.lines)
    if (run.length === 1) out.push(edited[i])
    else {
      const rest = run.filter(u => !isBox(u))
      out.push({ ...edited[i], kind: parts.every(u => u.kind === "image") ? "image" : "text", raw: lines.join("\n"), lines }, ...rest)
      if (past) rest.forEach(past)
    }
  }
  return out
}

/** joinSplitBoxes 가 묶음 뒤에 둔 표의 알림 */
export const PAST_BOX = "한 칸 표·1열 표의 줄 사이에 넣은 표는 그 칸 안에 넣을 수 없어 표 뒤에 들어갑니다"

/** 1×1·1열 표의 줄 수가 달라진 편집인가(<br> 도 줄). 문단을 더하고 빼는 일이라 글 찾기로 쓰면 새 줄이 앞줄 끝에 이어진다 */
export const boxLinesChanged = (orig: OrigUnit, edited: MdUnit, block: IRBlock | undefined): boolean =>
  orig.kind === "text" && block?.type === "table" && orig.lines.flatMap(boxLines).length !== edited.lines.flatMap(boxLines).length

/** OB 표 블록 인덱스 → 최상위 표 서수 */
export function buildTableOrdinals(blocks: IRBlock[]): Map<number, number> {
  const map = new Map<number, number>()
  let ordinal = 0
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].type === "table" && blocks[i].table) map.set(i, ordinal++)
  }
  return map
}

// ─── 문단 매핑 ───────────────────────────────────────

export interface ParaMapping {
  para?: ScanParagraph
  /** 자동번호 접두가 IR 텍스트에 붙어 있었음 (스캔 텍스트에는 없음) */
  prefixStripped?: boolean
  /** 파서가 본문에 끼운 각주·미주 참조 부호(문서 순서) — hp:t 에 없으므로 편집 텍스트에서 뺀다 */
  noteMarks?: string[]
  /** 파서가 본문 앞·뒤에 옮겨 낸 머리말·꼬리말 블록. 본문 문단과 짝짓지 않는다 */
  pageText?: "header" | "footer"
  /** 요약 상자(한 칸 표)에서 나온 인용문이면 그 상자. 상자에 문단이 여럿이면 para 가 없다 */
  box?: ScanTable
}

/**
 * OB 문단/헤딩 블록 → 스캔 문단 매핑.
 * 같은 정규화 텍스트끼리 등장 순서대로 페어링 (중복 문단 대응).
 * 머리말/꼬리말로 배치된 선두/말미 블록은 매핑에서 제외.
 */
export function resolveParagraphMappings(blocks: IRBlock[], scans: SectionScan[]): Map<number, ParaMapping> {
  const buckets = new Map<string, ScanParagraph[]>()
  for (const scan of scans) {
    // kordoc 장식표의 제목·요약 칸 문단 — 파서가 그 칸 글을 heading·인용문 블록으로 낸다 (문서 순서로 끼운다)
    const channel = scan.tables.flatMap(t => t.channelCell?.paragraphs ?? [])
    const paras = channel.length ? [...scan.bodyParagraphs, ...channel].sort((a, b) => a.start - b.start) : scan.bodyParagraphs
    for (const para of paras) {
      // 변경 추적으로 지운 문단은 파서가 내지 않는다. 같은 글의 보이는 문단 대신 짝지어지면 지운 글이 바뀐다
      if (para.deleted) continue
      const key = normForMatch(shownText(para))
      if (!key) continue
      let list = buckets.get(key)
      if (!list) buckets.set(key, (list = []))
      list.push(para)
    }
  }
  const pageText = pageTextBlocks(blocks, scans.flatMap(s => s.headerTexts), scans.flatMap(s => s.footerTexts))

  // 각주·미주 문단 — 파서가 본문에 끼운 참조 부호("1)"·"문1）")만큼 IR 텍스트가 스캔 텍스트보다 길다.
  // 부호는 그 문단 XML 의 개체 속성·구역 번호 모양에서 파서와 같은 함수(notes.ts noteRefMark)로 재구성
  const noted = scans.flatMap(scan => {
    if (!/<(?:\w+:)?(?:footNote|endNote)\b/.test(scan.xml)) return []
    const fmts = sectionNoteFormats(scan.xml)
    return scan.bodyParagraphs
      .map(p => ({ key: normForMatch(shownText(p)), marks: paraNoteMarks(scan.xml, p, fmts) }))
      .filter(x => x.key && x.marks.length > 0)
  })

  // 요약 상자: 칸 문단을 줄로 이은 글이 인용문 블록 하나다. 글이 같은 상자끼리 나온 차례로 짝짓는다
  const boxes = scans.flatMap(s => s.tables.filter(t => t.channel === "quote" && !t.deleted))
    .map(t => ({ t, key: normForMatch((t.channelCell?.paragraphs ?? []).map(shownText).join("\n")) }))

  const counters = new Map<string, number>()
  const result = new Map<number, ParaMapping>()
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if ((b.type !== "paragraph" && b.type !== "heading") || !b.text) continue
    if (b.headOnly) { result.set(i, {}); continue } // 문서에 없는 글: 같은 글자("☐")를 쓴 문단의 순번을 쓰지 않는다
    const page = pageText.get(i)
    if (page) { result.set(i, { pageText: page }); continue }

    // 첨자 태그는 파서 표기(원문 hp:t 엔 없다)라 떼고 맞댄다 — 종전엔 위첨자가 든 문단은 늘 매핑에 실패해 원문 글 찾기로 갔다
    const text = maskMath(noScriptTags(b.text)).text
    let key = normForMatch(text)
    const at = b.quote ? boxes.findIndex(x => x.key === key) : -1
    const box = at < 0 ? undefined : boxes.splice(at, 1)[0].t
    let prefixStripped = false
    let noteMarks: string[] | undefined
    if (!buckets.has(key)) {
      // 자동번호/글머리 접두 제거 후 재시도 (resolveParaHeading가 붙인 prefix)
      const sp = text.indexOf(" ")
      const alt = sp > 0 ? normForMatch(text.slice(sp + 1)) : ""
      if (alt && buckets.has(alt)) { key = alt; prefixStripped = true }
      else {
        // 각주·미주 참조 부호를 뺀 텍스트가 그 문단 스캔 텍스트와 같으면 그 문단 (접두 제거와도 조합)
        for (const n of noted) {
          if (textWithoutMarks(key, n.key, n.marks)) { key = n.key; noteMarks = n.marks; break }
          if (alt && textWithoutMarks(alt, n.key, n.marks)) { key = n.key; noteMarks = n.marks; prefixStripped = true; break }
        }
      }
    }
    const list = buckets.get(key)
    if (!list) { result.set(i, { box }); continue }
    const occ = counters.get(key) ?? 0
    counters.set(key, occ + 1)
    result.set(i, occ < list.length ? { para: list[occ], prefixStripped, noteMarks, box } : { box })
  }
  return result
}

/**
 * 파서가 본문 앞·뒤에 옮겨 낸 머리말·꼬리말 블록(HWPX applyPageText·HWP5 headerBlocks). 파서는 같은 글의 머리말을 한 번만, 문서
 * 순서로 내므로 원문 머리말 글 목록(중복 뺌)을 차례로 맞대 앞에서부터, 꼬리말은 뒤에서부터 짝을 찾는다. 맞는 글이 없는 항목은
 * 파서가 내지 않은 것(쪽 번호뿐인 머리말 등)이라 건너뛴다. 머리말 수만큼만 세므로 같은 글의 본문 문단이 바로 이어져도 본문으로 남는다.
 * (detectHwpxHeadings 가 머리말 블록을 heading 으로 바꿀 수 있어 heading 도 본다)
 */
export function pageTextBlocks(blocks: IRBlock[], headerTexts: string[], footerTexts: string[]): Map<number, "header" | "footer"> {
  const out = new Map<number, "header" | "footer">()
  const list = (texts: string[]) => [...new Set(texts.map(normForMatch).filter(Boolean))]
  const keyOf = (i: number): string | null => {
    const b = blocks[i]
    return b && (b.type === "paragraph" || b.type === "heading") && b.text ? normForMatch(noScriptTags(b.text)) : null
  }
  const heads = list(headerTexts)
  for (let i = 0, k = 0; k < heads.length && keyOf(i) !== null; k++) if (keyOf(i) === heads[k]) out.set(i++, "header")
  const feet = list(footerTexts)
  for (let i = blocks.length - 1, k = feet.length - 1; k >= 0 && i >= 0 && !out.has(i) && keyOf(i) !== null; k--) if (keyOf(i) === feet[k]) out.set(i--, "footer")
  return out
}

/** 구역 첫 secPr 의 footNotePr/endNotePr > autoNumFormat — 파서 notes.readSectionNoteFormats 의 정규식판 */
function sectionNoteFormats(xml: string): { footnote?: NoteNumberFormat; endnote?: NoteNumberFormat } {
  const pick = (tag: string): NoteNumberFormat | undefined => {
    const m = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>\\s*<(?:\\w+:)?autoNumFormat\\b([^>]*?)/?>`).exec(xml)
    return m ? noteFormatFrom(n => xmlAttr(m[1], n)) : undefined
  }
  return { footnote: pick("footNotePr"), endnote: pick("endNotePr") }
}

function xmlAttr(attrs: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`).exec(attrs)
  return m ? decodeXmlEntities(m[1]) : undefined
}

/**
 * 문단 자신의 각주·미주 본문 참조 부호(문서 순서) — 문단 안 표·글상자·캡션·주석 본문 속 주석은
 * 각자 다른 문단 소관이라 세지 않는다 (파서 extractParagraphInfo 가 부호를 끼우는 범위와 같다)
 */
export function paraNoteMarks(xml: string, para: ScanParagraph, fmts: { footnote?: NoteNumberFormat; endnote?: NoteNumberFormat }): string[] {
  const end = findElementEnd(xml, para.start)
  if (end < 0) return []
  const seg = xml.slice(para.start, end)
  if (!/<(?:\w+:)?(?:footNote|endNote)\b/.test(seg)) return []
  const marks: string[] = []
  let depth = 0
  for (const m of seg.matchAll(/<(\/?)(?:\w+:)?(tbl|drawText|caption|footNote|endNote|header|footer|memo|hiddenComment)\b([^>]*?)(\/?)>/g)) {
    const [, close, tag, attrs, selfClose] = m
    if (selfClose) continue
    if (close) { depth = Math.max(0, depth - 1); continue }
    if (depth === 0 && (tag === "footNote" || tag === "endNote")) {
      const get = (n: string) => xmlAttr(attrs, n)
      marks.push(noteRefMark(
        { number: get("number"), prefixChar: get("prefixChar"), suffixChar: get("suffixChar"), userChar: get("userChar") },
        tag === "endNote" ? fmts.endnote : fmts.footnote,
      ))
    }
    depth++
  }
  return marks
}

/** IR 정규화 텍스트에서 부호를 (순서대로) 빼면 스캔 정규화 텍스트와 같은가 — 글자 우선 두 포인터 */
function textWithoutMarks(irKey: string, scanKey: string, marks: string[]): boolean {
  let i = 0, j = 0, k = 0
  while (i < irKey.length) {
    if (j < scanKey.length && irKey[i] === scanKey[j]) { i++; j++; continue }
    if (k < marks.length && marks[k] && irKey.startsWith(marks[k], i)) { i += marks[k].length; k++; continue }
    if (irKey[i] === " " && (j === 0 || scanKey[j - 1] === " ")) { i++; continue } // 부호 앞뒤 공백 붕괴 차이
    return false
  }
  return j === scanKey.length && k === marks.length
}
