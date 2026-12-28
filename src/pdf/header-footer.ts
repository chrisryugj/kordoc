/**
 * 머리글/바닥글 감지와 제거.
 *
 * 쪽 위아래 띠에서 쪽마다 반복되는 글(쪽 번호·장 머리말·내려받기 도장)을 찾아 지우고(removeHeaderFooterBlocks),
 * 큰 블록에 흡수된 바닥글 줄을 뗀다(runningLinePatterns·stripAbsorbedRunningLines). 표 위 단위 줄과 표 아래 주석은 표 내용이라 남기고,
 * 본문에 없는 줄은 한 번 남긴다: 일부 쪽에만 되풀이된 구간 줄("부서: 감사담당관")은 구간마다, 문서 전체의 머리글·바닥글은 첫 쪽·마지막 쪽에.
 */

import type { IRBlock, ParseWarning } from "../types.js"
import type { PageNotes } from "./footnotes.js"
import { maxOf, minOf } from "./large-arrays.js"
import { runningNumbers, numberRowsAtOneHeight } from "./running-numbers.js"
import { lineShape, unifyOcrLines } from "./running-ocr.js"

/** 등장마다 바뀌는 숫자 자리가 낱말에 붙지 않았나 — 쪽 번호 "- 3 -"·"DCT Technology Inc. 5"·내려받기 도장 "김유진 / 2026…7 /" 은 떨어져 있고,
 *  첨부 이름표 "<붙임2>"·"<별지 서식 제3호>" 의 서식 번호는 낱말에 붙어 있다 */
function looseVaryingNumber(occ: { text: string }[], top = false): boolean {
  // 머리 띠의 괄호 서식 제목은 번호 앞 공백이 있어도 본문이다. 동일 제목의 반복 여부는 호출부에서 따로 본다.
  const title = /^(?:【[^【】\n]*】|〔[^〔〕\n]*〕|\[[^\[\]\n]*\]|\([^()\n]*\)|〈[^〈〉\n]*〉|《[^《》\n]*》|「[^「」\n]*」|<[^<>\n]*>)$/
  if (top && occ.every(o => title.test(o.text) && /\p{L}/u.test(o.text))) return false
  // 문자 접두어 뒤의 복합 절 번호는 본문 제목일 수 있다. 원시 글의 NUL은 빼고 보되 같은 제목의 반복 판정은 유지한다.
  if (top && occ.every(o => /^\p{L}[\p{L}\p{M} \t]*\d+(?:-\d+)+\.?$/u.test(o.text.replace(/\u0000/g, "")))) return false
  const nums = occ.map(o => [...o.text.matchAll(/\d+/g)])
  if (!nums.length || nums.some(n => n.length !== nums[0].length)) return false
  const loose = (text: string, m: RegExpMatchArray) => !/\p{L}/u.test(text[m.index! - 1] ?? " ") && !/\p{L}/u.test(text[m.index! + m[0].length] ?? " ")
  for (let j = 0; j < nums[0].length; j++) {
    if (new Set(nums.map(n => n[j][0])).size > 1 && occ.every((o, k) => loose(o.text, nums[k][j]))) return true
  }
  return false
}

/** 표 위 단위 줄. 줄 끝에 괄호로 적은 단위다 ("(단위: %)", "일반회계 [단위 : 백만원, %]") */
const UNIT_NOTE = /[([<〔]\s*단\s*위\s*[:：][^\n]{0,40}[)\]>〕]\s*$/

/** 이 비율보다 적은 쪽에 되풀이된 줄은 문서 전체의 머리글이 아니라 구간 줄이다. PDF 2,111건에서 지워지고 본문에 없던 줄은 13% 이하(103가지)와
 *  38% 이상(25가지)으로 나뉜다 */
const SECTION_SHARE = 0.2
/** 출력물에 찍은 날짜와 초까지의 시각("○○○ / 기획부 / 2026-07-11 10:21:01"). 문서의 글이 아니고 출력한 사람 이름이 든다 */
const PRINTED_AT = /\d{4}\s*[-./]\s*\d{1,2}\s*[-./]\s*\d{1,2}\.?\s*\d{1,2}:\d{2}:\d{2}/
/** 연락처 줄("체육과 담당자 ○○○(☏1234)") */
const CONTACT = /[☏☎]/

/** 표의 주석 줄. 번호만 있는 줄은 앞 번호의 주석 아래에서만 본다 */
const TABLE_NOTE = /^(?:주\s*(?:\d+\s*[).:]|[:：])|(?:자료|출처)\s*[:：]|\*\s+\S|※|1\))/
const NOTE_NUMBER = /^(?:주\s*)?(\d{1,2})\s*\)/

/**
 * 표 바로 아래의 출처·주석. 반복되어도 표 내용이다. CropBox를 원점으로 옮기면 같은 주석이 하단 12% 띠에 들어올 수 있어, 영역/반복만으로 지우면
 * 본문을 잃는다. 명시적 표지와 표 폭 안 + 한 줄 높이 이내의 간격을 함께 요구해 떨어진 running footer는 종전대로 둔다.
 * "주1) …" 아래의 "2) …"·"3) …" 처럼 표의 주석 바로 아래에서 번호가 이어진 줄도 같다(가계동향조사 부표 13쪽이 "2) …" 를 잃었다)
 */
function tableNotes(blocks: IRBlock[]): Set<IRBlock> {
  const tables = new Map<number, NonNullable<IRBlock["bbox"]>[]>(), notes = new Map<number, { box: NonNullable<IRBlock["bbox"]>; n: number }[]>(), out = new Set<IRBlock>()
  const lines: { block: IRBlock; box: NonNullable<IRBlock["bbox"]>; text: string; n: number }[] = []
  for (const block of blocks) {
    const box = block.bbox
    if (!box) continue
    if (block.type === "table") tables.set(box.page, [...(tables.get(box.page) ?? []), box])
    const text = (block.type === "table" ? block.table?.cells.flat().map(c => c.text.trim()).filter(Boolean).join(" ") : block.text?.trim()) ?? ""
    const n = +(NOTE_NUMBER.exec(text)?.[1] ?? 0)
    if (n || TABLE_NOTE.test(text)) lines.push({ block, box, text, n })
  }
  const under = (box: { y: number; height: number }, top: { y: number }): boolean => top.y - (box.y + box.height) >= 0 && top.y - (box.y + box.height) <= box.height
  for (const { block, box, text, n } of lines.sort((a, b) => b.box.y - a.box.y)) {
    const above = notes.get(box.page) ?? []
    if ((TABLE_NOTE.test(text) && (tables.get(box.page) ?? []).some(t => t !== box && under(box, t) && box.x >= t.x - 2 && box.x + box.width <= t.x + t.width + 2))
      || above.some(o => n > 1 && o.n === n - 1 && under(box, o.box) && Math.abs(o.box.x - box.x) <= box.height * 2)) {
      out.add(block)
      notes.set(box.page, [...above, { box, n }])
    }
  }
  return out
}

const squeeze = (s: string): string => s.replace(/<\/?(?:u|sup|sub)>|\s/g, "")
/** 블록과 표 칸의 줄. 공백과 글자 서식 태그는 뺀다 */
function lineSet(blocks: IRBlock[]): Set<string> {
  const texts = blocks.flatMap(b => [b.text ?? "", ...(b.table?.cells.flat().map(c => c.text) ?? [])])
  return new Set(texts.flatMap(t => t.split("\n").map(squeeze)))
}

/** 쪽 위아래 띠 훑기에 더 주고받는 것 */
export interface RunningScan {
  /** OCR 로 읽은 쪽. 쪽마다 조금씩 다르게 읽힌 같은 줄을 한 줄로 본다 */
  ocrPages?: ReadonlySet<number>
  /** 머리글·바닥글로 본 블록을 담는다. 문서에 한 번 남기는 것도 든다 */
  found?: Map<IRBlock, "header" | "footer">
}

/**
 * 머리글/바닥글 감지 — 텍스트 반복 패턴 (숫자 normalization).
 *
 * v3.0.x: y 위치 클러스터 규칙(같은 y 버킷이 3+페이지 반복이면 텍스트가 달라도 제거)을
 * 삭제했다. 본문도 페이지마다 같은 y에서 시작/끝나므로 (균일한 상하 여백), 위치 반복만으로는
 * 머리글/바닥글과 본문 첫/마지막 줄을 구분할 수 없다 — 인사말씀·보고서류에서 본문 문단
 * 첫 줄과 섹션 제목("붙임 1" 등)이 통째로 제거되는 사고가 corpus에서 다수 확인됨.
 * 페이지 번호("- 1 -")처럼 가변 숫자가 있는 고정 문구는 # normalization으로 충분히 잡힌다.
 */
export function removeHeaderFooterBlocks(
  blocks: IRBlock[],
  pageHeights: Map<number, number>,
  warnings: ParseWarning[],
  notes?: Map<number, PageNotes>,
  tables = false,
  context: IRBlock[] = [],
  own = blocks.length,
  scan: RunningScan = {},
): number[] {
  if (context.length && !tables) {
    const removed = removeHeaderFooterBlocks([...blocks, ...context], pageHeights, [], notes, false, [], blocks.length, scan)
      .filter(index => index < blocks.length)
    if (removed.length) warnings.push({ message: `${removed.length}개 머리글/바닥글 요소 제거됨`, code: "HIDDEN_TEXT_FILTERED" })
    return removed
  }
  const ZONE_RATIO = 0.12   // 상하 12% (10% 초과 여백 대응)
  const MIN_REPEAT = 3       // 최소 3페이지 반복

  type ZoneEntry = { blockIdx: number; page: number; text: string; mid: number }
  const topEntries: ZoneEntry[] = []
  const bottomEntries: ZoneEntry[] = []

  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi]
    // tables: 괘선 상자로 찍은 머리말(시험지 "2 | 홀수형", 교재 짝수 쪽 장 제목)만 — 빈 칸을 뺀 칸 글로 같은 반복 규칙을 탄다.
    // 띠 안에 통째로 들어야 하므로(아래 영역 판정) 쪽을 넘는 본문 표·표 머리 행은 걸리지 않는다. 쪽 넘김 표 병합 뒤에 따로 부른다 —
    // 먼저 지우면 상자 쪽번호("- | 1 -")가 갈라 두던 이웃 쪽 카드뉴스 표 둘이 한 표로 이어진다(의료방사선 보도자료)
    // 한 줄 머리말 상자(칸 넷 이하·쪽 높이 5% 이하)는 칸 순서를 맞대지 않는다 — 짝·홀 쪽 머리 상자는 칸이 좌우로 뒤집힌다
    // ("2 | (화법과 작문) | 홀수형" · "홀수형 | (화법과 작문) | 3", 같은 꼴이 쪽마다 둘 이하로 갈려 되풀이로 안 잡혔다)
    const cellTexts = b.type === "table" && b.table ? b.table.cells.flat().map(c => c.text.trim()).filter(Boolean) : []
    const headBox = cellTexts.length <= 4 && !!b.bbox && b.bbox.height <= (pageHeights.get(b.bbox.page) ?? Infinity) * 0.05
    const text = !tables ? b.text?.trim() : cellTexts.length ? (headBox ? [...cellTexts].sort() : cellTexts).join(" | ") : undefined
    if (!b.bbox || !b.pageNumber || !text) continue
    const ph = pageHeights.get(b.bbox.page) || pageHeights.get(b.pageNumber)
    if (!ph) continue

    const blockTop = ph - (b.bbox.y + b.bbox.height)
    const blockBottom = ph - b.bbox.y
    const entry: ZoneEntry = { blockIdx: bi, page: b.pageNumber, text, mid: (blockTop + blockBottom) / 2 }

    // blockTop/blockBottom은 페이지 상단 기준 거리 — 하단 경계가 상단 12% 안이면
    // 머리글 영역(top), 상단 경계가 하단 12% 안이면 바닥글 영역(bottom).
    // 머리말 상자 표는 괘선·안 여백만큼 띠 경계를 조금 넘는다(exam_kor 상자 아래끝 12.4%) — 쪽 높이 5% 이하 표는 세로 중심으로 본다
    const boxMid = b.type === "table" && b.bbox.height <= ph * 0.05 ? (blockTop + blockBottom) / 2 : undefined
    if ((boxMid ?? blockBottom) <= ph * ZONE_RATIO) topEntries.push(entry)
    else if ((boxMid ?? blockTop) >= ph * (1 - ZONE_RATIO)) bottomEntries.push(entry)
  }

  const removeSet = new Set<number>()
  const banded = new Set([...topEntries, ...bottomEntries].map(e => e.blockIdx))
  let bodyLines: Set<string> | undefined, noted: Set<IRBlock> | undefined

  for (const entries of [topEntries, bottomEntries]) {
    if (entries.length === 0) continue
    if (scan.ocrPages?.size) unifyOcrLines(entries, scan.ocrPages, maxOf([...pageHeights.values()]) * 0.015)

    // (1) 텍스트 반복 패턴
    const patternCount = new Map<string, number>()
    const patternPages = new Map<string, Set<number>>()
    const patternNumbers = new Map<string, Set<string>>()
    const patternOcc = new Map<string, ZoneEntry[]>()
    for (const e of entries) {
      const norm = e.text.replace(/\d+/g, "#")
      patternCount.set(norm, (patternCount.get(norm) || 0) + 1)
      const nums = patternNumbers.get(norm) || new Set<string>()
      nums.add((e.text.match(/\d+/g) ?? []).join(","))
      patternNumbers.set(norm, nums)
      const pages = patternPages.get(norm) || new Set<number>()
      pages.add(e.page)
      patternPages.set(norm, pages)
      patternOcc.set(norm, [...(patternOcc.get(norm) ?? []), e])
    }
    const repeatedPatterns = new Set<string>(), repeatedTexts = new Set<string>(), listed = new Set<ZoneEntry>(), top = entries === topEntries
    for (const [p, count] of patternCount) {
      // 서로 다른 페이지에서 MIN_REPEAT번 이상 등장
      // 첫~끝 등장 쪽 구간의 40% 이상 쪽에 나와야 러닝 헤더다(홀짝 머리말 포함) — 서식마다 첫 쪽에 찍힌 절 제목은 드문드문 되풀이된다
      // (규제영향분석서 "Ⅰ. 규제의 필요성": 156쪽 중 10쪽, 약 15쪽 간격 — 원본 서식 제목을 머리글로 지웠다)
      const pages = [...(patternPages.get(p) ?? [])]
      const span = pages.length ? maxOf(pages) - minOf(pages) + 1 : 0
      // 숫자가 등장마다 바뀌면(쪽 번호) 드문드문해도 러닝 머리·바닥글이다 — 일부 쪽에선 표에 흡수돼 따로 선 등장이 성기다(hwp3-sample11)
      // 표 상자는 번호만 바뀌는 드문 상자가 본문이다(안건 표지 "제2차 재정운용전략협의회 | 26-2-1", 56쪽 중 4쪽): 밀도도 본다
      // 숫자가 바뀌는 꼴은 바뀌는 숫자가 낱말에 붙지 않았거나(쪽 번호·도장) 같은 글이 쪽마다 되풀이될 때(장 머리말 "제1장 총칙")만이다 —
      // 쪽마다 하나씩 바뀌는 첨부 이름표 "<붙임2>"·"<별지 서식 제3호>" 는 서식 번호라 본문이다(pair06·pr-1674, 연속 쪽이라 밀도도 넘는다)
      const varying = (patternNumbers.get(p)?.size ?? 0) > 1
      const occ = patternOcc.get(p) ?? []
      // 머리 띠와 표 상자에서는 낱말에 안 붙은 숫자라도 쪽과 같이 늘어야 한다. 교재 강의 번호 "강의 01."·"예제 02-02."(온새미로), 부속서 제목
      // "부속서 3"(선박 코드), 통지서마다 다른 접수번호는 쪽 번호가 아니다 (running-numbers.ts)
      const dense = pages.length >= span * 0.4
      const pageNumbered = () => runningNumbers(occ, tables ? "table" : top ? "top" : "bottom", tables || looseVaryingNumber(occ, top), dense)
      if (count >= MIN_REPEAT && pages.length >= MIN_REPEAT && (varying ? pageNumbered() : dense)) {
        repeatedPatterns.add(p)
        // 쪽 번호와 같은 꼴로 묶인 명단의 끝 번호들은 남긴다
        const rows = varying && !tables ? numberRowsAtOneHeight(occ, row => {
          const at = [...new Set(row.map(o => o.page))], close = at.length >= (maxOf(at) - minOf(at) + 1) * 0.4
          return at.length >= MIN_REPEAT && (new Set(row.map(o => o.text)).size === 1 ? close : runningNumbers(row, top ? "top" : "bottom", true, close))
        }) : null
        if (rows) for (const o of occ) if (!rows.has(o)) listed.add(o)
      } else if (varying && !tables && !top && looseVaryingNumber(occ)) {
        // 바닥 띠의 번호 줄 무리 가운데 글자까지 같은 줄이 잇단 쪽마다 되풀이되면 그 줄은 바닥글이다. 여러 쪽 표 아래 세출 과목 코드
        // "☞ : 064-3100-3118-211-210 :"(문화재청 예산서 9쪽 연속)이 남으면 쪽을 넘는 표가 갈린다
        for (const text of new Set(occ.map(o => o.text))) {
          const at = [...new Set(occ.filter(o => o.text === text).map(o => o.page))]
          if (at.length >= MIN_REPEAT && at.length >= (maxOf(at) - minOf(at) + 1) * 0.4) repeatedTexts.add(text)
        }
      }
    }

    // 쪽마다의 단위 줄. 왼쪽 회계 이름이 같은 블록에 들기도 따로 떨어지기도 해서 단위 글만 비교한다. 표 첫 쪽의 단위 줄은 제목 아래라
    // 머리 띠 밖에 있기도 해서 띠와 상관없이 모은다(띠 안에서만 찾으면 둘째 쪽의 줄이 남아 쪽을 넘는 표가 나뉜다)
    const unitAt = new Set(top && !tables ? blocks.slice(0, own).flatMap(b => {
      const unit = b.pageNumber && b.type !== "table" ? UNIT_NOTE.exec(b.text?.trim() ?? "") : null
      return unit ? [`${b.pageNumber} ${unit[0]}`] : []
    }) : [])

    const repeated = (e: ZoneEntry): boolean => repeatedPatterns.has(e.text.replace(/\d+/g, "#")) || repeatedTexts.has(e.text)
    /** 같은 쪽에서 이 줄보다 위에 되풀이되지 않는 글이 있다 */
    const titled = (cb: NonNullable<IRBlock["bbox"]>): boolean =>
      blocks.some(o => o.bbox?.page === cb.page && o.bbox.y >= cb.y + cb.height / 2 && !!o.text?.trim() && !repeatedPatterns.has(o.text.trim().replace(/\d+/g, "#")))
    // 구간 줄: 예산서의 부서와 세출 과목, 사업 계획서의 담당자, 여러 쪽에 걸친 표의 제목. 모두 지우면 어느 부서나 사업의 쪽인지 알 수 없다.
    // 문서 전체의 머리글·바닥글도 본문에 없으면 한 번 남긴다(DOCX·ODT·HWPX 와 같다). 부서마다 나눈 예산서는 부서 이름이 머리글에만 있다
    const textPages = new Map<string, Set<number>>(), edge = new Map<string, number>(), contacts = tables ? [] : entries.filter(e => CONTACT.test(e.text))
    const manyContacts = new Set(contacts.map(e => e.text)).size > 1
    if (!tables) for (const e of entries) {
      textPages.set(e.text, (textPages.get(e.text) ?? new Set()).add(e.page))
      edge.set(e.text, (top ? Math.min : Math.max)(edge.get(e.text) ?? e.page, e.page))
    }
    const keptSection = (e: ZoneEntry): boolean => {
      if (tables || (e.text.match(/\p{L}/gu)?.length ?? 0) < 2 || PRINTED_AT.test(e.text)) return false
      const pages = textPages.get(e.text)!
      if (pages.size < MIN_REPEAT) return false // 숫자가 쪽마다 바뀌는 꼴
      // 담당자가 쪽마다 다른 문서에서는 이어진 쪽의 같은 담당자도 그 쪽 사업의 내용이다. 같은 줄에서 따로 떨어진 부서·팀장 블록도 같다
      if (manyContacts && contacts.some(c => c.page === e.page && Math.abs(c.mid - e.mid) <= 3)) return true
      bodyLines ??= lineSet(blocks.filter((_, i) => !banded.has(i)))
      if (e.text.split("\n").every(line => bodyLines!.has(squeeze(line)))) return false
      if (pages.size >= pageHeights.size * SECTION_SHARE) return e.page === edge.get(e.text)
      // 머리 줄은 구간의 첫 쪽에, 바닥 줄은 끝 쪽에 남긴다. 홀짝 쪽 머리말은 한 쪽씩 건너뛴다
      const step = top ? -1 : 1
      return (!pages.has(e.page + step) && !pages.has(e.page + 2 * step)) || (top && titled(blocks[e.blockIdx].bbox!))
    }

    // 제거 대상: 텍스트 반복 패턴 매칭.
    // 단 같은 페이지의 비후보 블록과 y대역이 겹치면(후보 높이의 ≥50%) 러닝헤더가
    // 아니라 본문 라인의 일부다 — "붙임 N" 태그가 제목과 같은 줄에 있는 첨부 표제를
    // 3페이지 반복 + 숫자 정규화가 헤더로 오검출해 통째로 삼키는 사고 방지.
    for (const e of entries) {
      if (!repeated(e) || listed.has(e)) continue
      // 쪽 아래 각주("3) 제19장 부속서 3의 2.3.4 참조 - 역주")는 숫자를 지우면 쪽마다 같은 꼴이다 — 같은 쪽 본문에 같은 위첨자 참조
      // 표시(footnotes.ts)가 있으면 꼬리말이 아니라 각주다(선박 코드 부속서 각주 25개가 러닝 푸터로 지워졌다)
      const noteMark = e.text.match(/^\d{1,3}\)/)?.[0]
      if (noteMark && notes?.get(e.page)?.marks.some(m => m.mark === noteMark)) continue
      const cand = blocks[e.blockIdx]
      const cb = cand.bbox!
      if ((noted ??= tableNotes(blocks)).has(cand)) continue
      // 표 위 단위 줄도 표 내용이다(가계동향조사 표 8개가 "(단위: %)" 를 잃었다). 한 표가 여러 쪽에 걸쳐 쪽마다 다시 찍은 줄, 곧 앞쪽에도 같은
      // 줄이 있고 위에 그 쪽 표의 제목이 없는 줄만 지운다. 첫 쪽에는 남는다(예산서는 회계마다 천원·백만원으로 다르다)
      const unit = top && !tables ? UNIT_NOTE.exec(e.text)?.[0] : undefined
      if (unit && (!unitAt.has(`${e.page - 1} ${unit}`) || titled(cb))) continue
      let sharesLine = false
      for (let bi = 0; bi < blocks.length; bi++) {
        if (bi === e.blockIdx) continue
        const o = blocks[bi]
        if (!o.bbox || o.bbox.page !== cb.page) continue
        const oNorm = o.text?.trim().replace(/\d+/g, "#")
        if (oNorm && repeatedPatterns.has(oNorm)) continue // 후보끼리(제목+날짜 헤더)는 무시
        const overlap = Math.min(cb.y + cb.height, o.bbox.y + o.bbox.height) - Math.max(cb.y, o.bbox.y)
        if (overlap >= cb.height * 0.5) { sharesLine = true; break }
      }
      if (sharesLine) continue
      scan.found?.set(cand, top ? "header" : "footer")
      if (unit || !keptSection(e)) removeSet.add(e.blockIdx)
    }
  }

  if (removeSet.size > 0) {
    warnings.push({ message: `${removeSet.size}개 머리글/바닥글 요소 제거됨`, code: "HIDDEN_TEXT_FILTERED" })
  }

  return [...removeSet].sort((a, b) => a - b)
}

/**
 * 지운 바닥글 블록의 꼴(숫자 → #, 공백 접기) → 쪽 번호 차(쪽 − 줄 끝 숫자). 줄 끝 숫자가 쪽과 같이 느는 꼴만 — 숫자 없는 꼴은 쪽 아래에
 * 되풀이되는 본문일 수 있고(사업 계획서 쪽마다의 담당 "축산과 가축위생팀장 김영수"), 쪽 번호뿐인 "- # -" 은 표 끝 숫자 행과 같아진다
 */
export function runningLinePatterns(removed: IRBlock[], pageHeights: Map<number, number>): Map<string, number> {
  const occ = new Map<string, { page: number; nums: string }[]>()
  for (const b of removed) {
    const ph = b.bbox && b.pageNumber ? pageHeights.get(b.bbox.page) || pageHeights.get(b.pageNumber) : undefined
    const key = b.text ? runningKey(b.text) : ""
    if (!ph || !b.bbox || !b.pageNumber || !/\p{L}/u.test(key) || ph - b.bbox.y <= ph * 0.5) continue
    ;(occ.get(key) ?? occ.set(key, []).get(key)!).push({ page: b.pageNumber, nums: (b.text!.match(/\d+/g) ?? []).join(",") })
  }
  const out = new Map<string, number>()
  for (const [key, list] of occ) {
    if (!pageNumberAtEnd(key)) continue
    const offsets = new Set(list.map(o => o.page - +o.nums))
    if (offsets.size === 1) out.set(key, [...offsets][0])
  }
  return out
}
// 사적 영역 글자는 뺀다 — 바닥글 위 괘선을 글리프(U+F000 줄)로 찍은 PDF 는 따로 선 바닥글 블록만 그 줄을 달고 있다(hwp3-sample11)
const runningKey = (s: string): string => s.replace(/\p{Co}/gu, "").replace(/\d+/g, "#").replace(/\s+/g, " ").trim()
/** 꼴의 숫자가 하나뿐이고 줄 끝에 있나 ("DCT Technology Inc. #") */
const pageNumberAtEnd = (key: string): boolean => (key.match(/#/g) ?? []).length === 1 && /#\s*[)\]]?$/.test(key)

/**
 * 큰 블록에 흡수된 바닥글 걷기 — 쪽 테두리 틀 안 바닥글("DCT Technology Inc. 26")은 쪽 높이 문단의 끝 줄이 되거나 쪽 끝까지 내려온 표의 끝
 * 행으로 붙어 띠 판정(removeHeaderFooterBlocks)을 비켜 갔다(hwp3-sample11 37쪽). 다른 쪽에서 따로 선 블록으로 지운 꼴(runningLinePatterns)만,
 * 쪽 아래 12% 띠까지 닿은 문단의 끝 줄과 표의 끝 행에서, 그 쪽 번호가 맞을 때만 걷는다. 표 행은 병합 칸이 걸치지 않을 때만.
 * OCR 쪽은 표 끝 행의 칸이 모두 바닥글("- 13 -" | 출력자 표식)일 때도 걷는다. 도장 테두리와 쪽 테두리가 표 괘선으로 잡힌 마지막 쪽이 그랬다 (#500)
 */
export function stripAbsorbedRunningLines(blocks: IRBlock[], pageHeights: Map<number, number>, running: Map<string, number>, { ocrPages, found }: RunningScan = {}): IRBlock[] {
  const scanned = new Set([...(found ?? [])].filter(([b, at]) => at === "footer" && ocrPages?.has(b.pageNumber!)).map(([b]) => lineShape(b.text ?? "")))
  if (!running.size && !scanned.size) return blocks
  const matches = (line: string, page: number): boolean => {
    const offset = running.get(runningKey(line))
    return offset !== undefined && page - +(line.match(/\d+/g) ?? []).pop()! === offset
  }
  const footerCells = (cells: string[], page: number): boolean =>
    !!ocrPages?.has(page) && cells.some(c => /\p{L}/u.test(c)) && cells.every(c => scanned.has(lineShape(c)) && (/\p{L}/u.test(c) || /^\s*[-–—]/.test(c)))
  const out: IRBlock[] = []
  for (const b of blocks) {
    const ph = b.bbox && b.pageNumber ? pageHeights.get(b.bbox.page) || pageHeights.get(b.pageNumber) : undefined
    if (!ph || !b.bbox || !b.pageNumber || b.bbox.y > ph * 0.12) { out.push(b); continue }
    if (b.type === "paragraph" && b.text) {
      const lines = b.text.split("\n")
      let hi = lines.length
      while (hi > 0 && !lines[hi - 1].trim()) hi--
      if (hi > 0 && matches(lines[hi - 1], b.pageNumber)) {
        const text = lines.slice(0, hi - 1).join("\n").trim()
        if (!text) continue
        b.text = text
      }
    } else if (b.type === "table" && b.table && b.table.cells.length) {
      const t = b.table, last = t.cells.length - 1
      const cells = t.cells[last].map(c => c.text.trim()).filter(Boolean)
      if ((matches(cells.join(" "), b.pageNumber) || footerCells(cells, b.pageNumber)) &&
          !t.cells.slice(0, last).some((row, i) => row.some(c => i + (c.rowSpan || 1) - 1 >= last))) {
        t.cells.pop()
        if (!t.cells.length) continue
        t.rows = t.cells.length
        t.hasHeader = t.hasHeader && t.rows > 1
      }
    }
    out.push(b)
  }
  return out
}
