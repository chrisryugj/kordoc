/**
 * HWP 5.x 실제 페이지 경계 복원 (#66) — PARA_LINE_SEG(0x45) 조판 캐시로
 * 섹션 내 top-level 문단별 실제 페이지 배정을 계산한다.
 *
 * 알고리즘은 hwpx/page-boundary.ts와 동일한 신호 5종 (그쪽 헤더 주석 참조).
 * HWP5 매핑 (bench/corpus/pairs hwp↔hwpx 10쌍 전수 일치로 검증):
 *  - lineseg      → PARA_LINE_SEG 36바이트 엔트리 (v=+4 i32, h=+24 i32; 태그 +32의
 *                   bit0 "페이지 첫 줄"은 저장본에서 항상 0 — 못 씀)
 *  - pageBreak    → PARA_HEADER 데이터 offset 11(문단 나눔 종류)의 bit2(쪽 나누기)
 *  - top 문단     → PARA_HEADER level 0, 그 lineseg는 level 1
 *  - 표 셀        → CTRL_HEADER('tbl ') level 1 → LIST_HEADER level 2(셀 주소
 *                   col u16@8·row u16@10) → 셀 직접 문단은 같은 level 2, lineseg level 3
 *                   (중첩 표는 level 4/5라 자연 배제)
 */

import type { HwpRecord } from "./record.js"
import { TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_PARA_LINE_SEG, TAG_CTRL_HEADER, TAG_LIST_HEADER, TAG_TABLE } from "./record.js"
import { exceedsPaper, flowTableRows, flowTop, bodyHeight, sideGap, SIDE_GAP_MIN, type FlowTable, type FlowCellInput } from "../hwp-table-page.js"

/** 이 값 이상에서 시작하는 역행은 페이지 상단 리셋이 아니다 (신호 4 판별, HWPUNIT) */
const MIDPAGE_V = 2000

/** "tbl " 컨트롤 ID — LE 저장(" lbt")을 readUInt32LE로 읽은 BE 상수 (parser.ts CTRL_TBL과 동일) */
const CTRL_ID_TBL = 0x74626c20

/** 섹션 페이지 감지 결과 */
export interface Hwp5SectionPageDetect {
  /** top-level 문단 순번(등장 순서) → 섹션 내 0-based 페이지 (문단 시작 위치 기준) */
  pageAtPara: number[]
  /** 섹션이 차지하는 페이지 수 (≥1) */
  pages: number
  /** 조판 캐시 신뢰 가능 여부 — top-level 문단 전부가 LINE_SEG를 가질 때만 true */
  usable: boolean
  /** 내부 경계가 감지되지 않은 용지 초과 표의 첫 시작 쪽 (구역 내 0-based). 행 높이 근거가 없는 표만 */
  uncertainFrom?: number
  /** 행 사이에서 쪽을 넘는 표(CTRL_HEADER 레코드 자리) → 행마다 구역 내 0-based 쪽 (#369) */
  rowPages: Map<number, number[]>
}

/** 표 컨트롤 범위의 내부 페이지 나눔 수 — 행별 max(셀 직접 문단 흐름 리셋) 합산 */
function tableIntraBreaks(records: HwpRecord[], start: number, end: number) {
  let splittable = false
  const rowMax = new Map<number, number>()
  let curRow = -1
  let prevV = Number.NEGATIVE_INFINITY
  let resets = 0
  const flush = () => {
    if (curRow >= 0) rowMax.set(curRow, Math.max(rowMax.get(curRow) ?? 0, resets))
    resets = 0
    prevV = Number.NEGATIVE_INFINITY
  }
  for (let i = start; i < end; i++) {
    const rec = records[i]
    if (rec.tagId === TAG_TABLE && rec.level === 2 && rec.data.length >= 4) {
      const split = rec.data.readUInt32LE(0) & 3
      splittable = split !== 0 // 1 TABLE, 2·3 CELL (render/hwp5-scene.ts tableXml 과 같다)
    } else if (rec.tagId === TAG_LIST_HEADER && rec.level === 2 && rec.data.length >= 12) {
      flush()
      curRow = rec.data.readUInt16LE(10)
    } else if (rec.tagId === TAG_PARA_LINE_SEG && rec.level === 3 && curRow >= 0) {
      for (let off = 0; off + 36 <= rec.data.length; off += 36) {
        const v = rec.data.readInt32LE(off + 4)
        if (v < prevV) resets++
        prevV = v
      }
    }
  }
  flush()
  let sum = 0
  for (const v of rowMax.values()) sum += v
  return { breaks: sum, splittable }
}

/**
 * 섹션 레코드에서 top-level 문단별 페이지 배정을 계산한다.
 * 반환 pageAtPara의 인덱스는 parseParagraphList가 만나는 top-level 문단 순서와 같다.
 */
export function detectHwp5SectionPages(records: HwpRecord[]): Hwp5SectionPageDetect {
  const pageAtPara: number[] = []
  const paper = records.find(r => r.tagId === 0x49 && r.level === 2 && r.data.length >= 40)?.data // PAGE_DEF
  // PAGE_DEF: width u32@0 height@4 left@8 right@12 top@16 bottom@20 header@24 footer@28 gutter@32 attr@36(bit0 가로, bit1-2 제책 2=위로 넘기기)
  const pd = (o: number): number => paper ? paper.readUInt32LE(o) : 0
  const landscape = paper ? (pd(36) & 1) === 1 : false, gutterTB = paper ? ((pd(36) >>> 1) & 3) === 2 : false
  const body = paper ? bodyHeight({ width: pd(0), height: pd(4), landscape, top: pd(16), bottom: pd(20), header: pd(24), footer: pd(28), gutterTop: gutterTB ? pd(32) : 0 }) : 0
  const slack = pd(20) + pd(28)
  const bodyW = (landscape ? Math.max(pd(0), pd(4)) : pd(0)) - pd(8) - pd(12) - (gutterTB ? 0 : pd(32))
  const rowPages = new Map<number, number[]>()
  /** 행으로 흘린 표가 끝나는 쪽·그 쪽 표 바닥. 다음 문단의 쪽을 정한다 */
  let pending: { end: number; y: number; synthetic: boolean } | undefined
  /** 뒤 글을 밀지 않는 표가 끝나는 쪽. 쪽 수만 늘린다 */
  let floatEnd = 0
  /** 앞 문단 마지막 줄 끝(vertpos + 줄 높이 + 간격)과 그 쪽 */
  let lastEnd = 0, lastPage = -1
  let uncertainFrom: number | undefined
  let cur = 0
  let prevV = Number.NEGATIVE_INFINITY
  let prevH = Number.NEGATIVE_INFINITY
  let first = true
  let suppressMidReset = false
  let parasWithSegs = 0

  let i = 0
  while (i < records.length) {
    const rec = records[i]
    if (rec.tagId !== TAG_PARA_HEADER || rec.level !== 0) {
      i++
      continue
    }
    let j = i + 1
    while (j < records.length && records[j].level > 0) j++

    // 문단 나눔 종류(offset 11): bit0 구역, bit1 다단, bit2 쪽, bit3 단
    const divideSort = rec.data.length >= 12 ? rec.data.readUInt8(11) : 0
    const explicit = (divideSort & 0x04) !== 0
    let brokeByExplicit = false
    if (explicit && !first) {
      cur++
      brokeByExplicit = true
      suppressMidReset = false
    }

    let paraFirst = true
    let startPage = cur
    let hadSegs = false
    let intraAdd = 0
    let unresolved = false
    let firstV = 0, segEnd = Number.NaN, hasText = false
    const flowTables: Array<[number, number, boolean]> = []
    for (let k = i + 1; k < j; k++) {
      const r = records[k]
      if (r.tagId === TAG_PARA_TEXT && r.level === 1) hasText ||= recordText(r.data).trim() !== ""
      if (r.tagId === TAG_PARA_LINE_SEG && r.level === 1) {
        hadSegs = true
        for (let off = 0; off + 36 <= r.data.length; off += 36) {
          const v = r.data.readInt32LE(off + 4)
          const h = r.data.readInt32LE(off + 24)
          segEnd = v + r.data.readInt32LE(off + 8) + r.data.readInt32LE(off + 20)
          // HWPX 쪽 다단 예외(colCount>1일 때 h 우측 점프 배제)는 여기선 미적용 —
          // pairs 10쌍에서 HWPX와 결과 동일 검증. 다단 HWP5에서 어긋나면 그쪽 규칙 이식
          // 쪽 아래 절반의 같은 vertpos 는 새 쪽이 아니다(hwpx/page-boundary.ts 와 같은 규칙)
          const brk = v < prevV || (paraFirst && v === prevV && h <= prevH && !(body > 0 && v >= body / 2))
          if (paraFirst) firstV = v
          if (paraFirst && pending) {
            // 신호 5 뒤 첫 문단: hwpx/page-boundary.ts 와 같은 규칙
            const after = pending.synthetic ? brokeByExplicit : (v < pending.y - 100 && v < body / 2) || brokeByExplicit
            cur = Math.max(cur, pending.end + (after ? 1 : 0))
            pending = undefined
          } else if (brk && !(paraFirst && brokeByExplicit)) {
            if (paraFirst && suppressMidReset && v >= MIDPAGE_V) {
              // 신호 4: 분할 표 꼬리 아래 재개 — 같은 경계
            } else {
              cur++
            }
          }
          if (paraFirst) {
            suppressMidReset = false
            startPage = cur
          }
          paraFirst = false
          prevV = v
          prevH = h
        }
      }
      // 신호 3: top-level 표(CTRL_HEADER 'tbl ', level 1)의 내부 분할
      if (r.tagId === TAG_CTRL_HEADER && r.level === 1 && r.data.length >= 4
        && r.data.readUInt32LE(0) === CTRL_ID_TBL) {
        let ce = k + 1
        while (ce < j && records[ce].level > 1) ce++
        const { breaks, splittable } = tableIntraBreaks(records, k + 1, ce)
        intraAdd += breaks
        if (!breaks) flowTables.push([k, ce, splittable])
        k = ce - 1
      }
    }
    // 문단 위 = 같은 쪽 앞 문단 끝(새 쪽이면 0)
    const paraTop = startPage === lastPage ? lastEnd : 0
    if (hadSegs && !Number.isNaN(segEnd)) { lastEnd = segEnd; lastPage = cur }
    // 신호 5: 행 사이에서만 쪽을 넘는 표는 행 높이로 흘려 센다(#369)
    let chain: { page: number; y: number } | undefined
    for (const [k, ce, splittable] of flowTables) {
      const r = records[k]
      const ft = body > 0 ? hwp5FlowTable(records, k, ce, bodyW) : null
      // 같은 문단에서 앞 표가 쪽을 넘었으면 이 표는 그 표가 끝난 쪽, 그 표 아래에서 시작한다
      const base = chain?.page ?? startPage
      const flow = ft ? flowTableRows(ft, chain ? chain.y + ft.outTop : flowTop(firstV, paraTop, hasText, ft), body, slack) : null
      if (ft && flow) {
        if (flow.pages > 0) {
          rowPages.set(k, flow.rowPage.map(d => base + d))
          if (ft.push) {
            intraAdd += flow.pages
            pending = { end: base + flow.pages, y: flow.end, synthetic: flow.synthetic }
            chain = { page: base + flow.pages, y: flow.end }
          } else floatEnd = Math.max(floatEnd, base + flow.pages)
        }
        continue
      }
      // 행 높이 근거가 없는 표만: 용지보다 높으면 경고. 공통 개체 속성 bit 0 글자처럼 취급(쪽에서 안 가름)·bit 18~19 = 2 (절대 높이), 높이 offset 20
      if (splittable && paper && r.data.length >= 24
        && (r.data.readUInt32LE(4) & 1) === 0
        && ((r.data.readUInt32LE(4) >>> 18) & 3) === 2
        && exceedsPaper(r.data.readInt32LE(20), paper.readInt32LE(0), paper.readInt32LE(4))) {
        unresolved = true
      }
    }
    if (hadSegs) parasWithSegs++
    if (unresolved) uncertainFrom ??= startPage
    pageAtPara.push(startPage)
    first = false
    if (intraAdd > 0) {
      cur += intraAdd
      suppressMidReset = true
    }
    i = j
  }

  return {
    pageAtPara,
    pages: Math.max(cur, floatEnd) + 1,
    uncertainFrom,
    rowPages,
    usable: pageAtPara.length > 0 && parasWithSegs === pageAtPara.length,
  }
}

/** PARA_TEXT 글. 제어 문자는 뺀다(확장·인라인 컨트롤은 8 WCHAR) */
function recordText(data: Buffer): string {
  let s = ""
  for (let o = 0; o + 1 < data.length;) {
    const c = data.readUInt16LE(o)
    if (c >= 32) { s += String.fromCharCode(c); o += 2; continue }
    o += c === 0 || c === 10 || c === 13 || (c >= 24 && c <= 31) ? 2 : 16
  }
  return s
}

/**
 * 쪽 흐름에 넣을 본문 표: hwpx/page-boundary.ts hwpxFlowTable 과 같은 조건. 레코드 배치는 render/hwp5-scene.ts 머리 주석:
 * CTRL_HEADER 공통 속성 attr u32@4(bit0 글자처럼 취급·bit3-4 vertRelTo·bit10-12 horzAlign·bit21-23 textWrap)·vertOffset i32@8·horzOffset@12·
 * width u32@16·height@20·바깥 여백 u16×4@28, TABLE rows u16@4·cols@6, 칸 LIST_HEADER attr u32@4(bit18 머리 칸)·col@8·row@10·cs@12·rs@14·
 * w u32@16·h@20·여백 u16×4@24. 칸 직접 문단은 LIST_HEADER 와 같은 레벨, 그 글·줄은 한 레벨 아래
 */
function hwp5FlowTable(records: HwpRecord[], k: number, ce: number, bodyW: number): (FlowTable & { vertOffset: number; push: boolean }) | null {
  const c = records[k].data
  if (c.length < 36) return null
  const attr = c.readUInt32LE(4)
  if ((attr & 1) !== 0 || ((attr >>> 3) & 3) < 2) return null
  const level = records[k].level + 1
  let ti = -1
  for (let x = k + 1; x < ce; x++) if (records[x].tagId === TAG_TABLE && records[x].level === level && records[x].data.length >= 8) { ti = x; break }
  if (ti < 0) return null
  const tattr = records[ti].data.readUInt32LE(0)
  if ((tattr & 3) === 0) return null
  const wrap = (attr >>> 21) & 7, align = (attr >>> 10) & 7
  const w = c.readUInt32LE(16), ho = c.readInt32LE(12)
  const x0 = align === 2 || align === 4 ? bodyW - ho - w : align === 1 ? (bodyW - w) / 2 + ho : ho
  const omL = c.readUInt16LE(28), omR = c.readUInt16LE(30)
  const push = wrap === 1 || (wrap === 0 && sideGap(x0 - omL, x0 + w + omR, bodyW) < SIDE_GAP_MIN)
  const cells: FlowCellInput[] = []
  let rows = records[ti].data.readUInt16LE(4)
  for (let x = ti + 1; x < ce; x++) {
    const lh = records[x]
    if (lh.tagId !== TAG_LIST_HEADER || lh.level !== level || lh.data.length < 32) continue
    const d = lh.data
    const row = d.readUInt16LE(10), rowSpan = Math.max(1, d.readUInt16LE(14))
    rows = Math.max(rows, row + rowSpan)
    const paras: FlowCellInput["paras"] = []
    for (let y = x + 1; y < ce && records[y].level >= level && !(records[y].level === level && records[y].tagId !== TAG_PARA_HEADER); y++) {
      const q = records[y]
      if (q.tagId === TAG_PARA_HEADER && q.level === level) paras.push({ text: "", segs: [] })
      else if (q.level === level + 1 && paras.length) {
        const para = paras[paras.length - 1]
        if (q.tagId === TAG_PARA_TEXT) para.text = recordText(q.data)
        else if (q.tagId === TAG_PARA_LINE_SEG) for (let off = 0; off + 36 <= q.data.length; off += 36) {
          para.segs.push({ v: q.data.readInt32LE(off + 4), vs: q.data.readInt32LE(off + 8), th: q.data.readInt32LE(off + 12), sp: q.data.readInt32LE(off + 20), hs: q.data.readInt32LE(off + 28) })
        }
      }
    }
    // 칸 여백은 속성 bit 16(칸 여백 지정, 짝 HWPX tc hasMargin: pairs 10쌍·별표 1쌍 칸 3,766개에서 어긋남 없음)이 설 때만, 아니면 표 안 여백(TABLE u16×4@10).
    // 0xFFFF(-1) 도 표 안 여백
    const tm = records[ti].data, own = ((d.readUInt32LE(4) >>> 16) & 1) === 1
    const mv = (o: number, t: number): number => {
      const v = d.readUInt16LE(o)
      return own && v < 0x8000 ? v : tm.length >= t + 2 && tm.readUInt16LE(t) < 0x8000 ? tm.readUInt16LE(t) : 141
    }
    cells.push({
      row, rowSpan, height: d.readUInt32LE(20), textWidth: d.readUInt32LE(16) - mv(24, 10) - mv(26, 12),
      marginT: mv(28, 14), marginB: mv(30, 16), header: ((d.readUInt32LE(4) >>> 18) & 1) === 1, paras,
    })
  }
  return {
    rows, cells, cellSplit: (tattr & 3) >= 2, repeatHeader: ((tattr >>> 2) & 1) === 1,
    outTop: c.readUInt16LE(32), outBottom: c.readUInt16LE(34), declared: c.readUInt32LE(20),
    vertOffset: Math.max(0, c.readInt32LE(8)), push,
  }
}
