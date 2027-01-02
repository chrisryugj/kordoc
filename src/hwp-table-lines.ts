/**
 * 쪽을 넘는 본문 표의 칸 줄과 행 높이 (#369, #373). 쪽 흐름(hwp-table-page.ts flowTableRows)이 쓰는 칸 줄 모형과 흘린 뒤 칸 문단·중첩 표 행의 쪽.
 *  - 칸 줄: 칸 직접 문단의 줄. 칸 안 쪽 나눔으로 되돌아간 줄은 앞 줄 끝에 잇고, 합성 캐시면 글자 폭으로 줄 수를 다시 잰다
 *  - 조판 캐시가 담지 않은 칸 안 중첩 표(위아래 배치)는 그 표의 행(틀 표면 그 안 줄까지)을 줄 상자로 넣고 뒤 줄을 그 아래로 민다
 *  - 행 높이: 칸 저장 높이와 칸 내용(줄 바닥 + 칸 위아래 여백) 중 큰 값, 여러 행 칸은 hwp-row-solver.ts
 */

import { solveFlowRowHeights } from "./hwp-row-solver.js"
import { simulateWrap } from "./hwpx/text-metrics.js"
import { headerRowCount } from "./hwp-table-page.js"
import { SPARSE_GRID_RATIO } from "./table/builder.js"

/** 칸 문단 줄 하나: vertpos·줄 높이·글자 높이·줄 간격·줄 폭 */
export interface FlowSeg { v: number; vs: number; th: number; sp: number; hs: number; /** 줄 첫 글자 자리(textpos), 알 때만 */ tp?: number }

/** 칸 직접 문단: 글(합성 캐시를 다시 잴 때)과 줄, 문단에 붙은 위아래 배치 중첩 표(글자처럼 취급 아님, 문단 기준) */
export interface FlowPara {
  text: string; segs: FlowSeg[]; nest?: Array<FlowTable & { vertOffset: number }>
  /** 문단 기준 위아래 배치 그림·도형(글자처럼 아님): 세로 오프셋·높이·바깥 위아래 여백. 캐시가 품지 못한 높이만 칸 줄로 센다(cellLines) */
  objs?: Array<{ vertOffset: number; height: number; outTop: number; outBottom: number }>
  /** 문단 기준 글자처럼 아닌 어울림·위아래 배치 표(nest 가 아닌 것도)의 가장 큰 저장 아래 끝(세로 오프셋 + 바깥 여백 + 높이). 뒤 문단 위를 잰다(cellLines) */
  ext?: number
  /** 글자처럼 놓은 중첩 표(줄이 품는다): 칸 문단 쪽을 그 표 행에도 단다 (linePageMarks) */
  inline?: Array<{ key: unknown; rows: number }>
  /** 문단 번호(머리 종류 번호) 문단 (staleNumberCell) */
  number?: true
  /** 줄 정보 없는 문단의 가장 큰 글자 크기(HWPUNIT, 모르면 없음). 칸 높이 근거를 따질 때 쓴다 (unsizedRowsMatter, #380) */
  size?: number
}

/**
 * 칸 줄이 온 곳: 칸 직접 문단(para) 또는 그 문단에 붙은 중첩 표의 행(nest, 틀 표면 그 안 줄까지, 여러 칸 행은 칸 cell 의 줄).
 * brk: 캐시가 이 줄에서 쪽을 넘겼다(캐시가 가른 중첩 표 행의 되돌아간 줄)
 */
export interface LineSrc {
  para: number; nest?: { table: FlowTable; row: number; cell?: number; src?: LineSrc }; brk?: true
  /** 되돌아간 칸 직접 문단 줄(brk)의 저장 vertpos: 캐시가 그 쪽에서 이 줄 위에 둔 높이 */
  raw?: number
  /** 이 줄 아래에서 쪽을 가를 때 줄 아래로 이 쪽에 더 있어야 할 높이(중첩 표 여러 칸 행 칸 줄의 줄 간격, tableBoxes) */
  pad?: number
  /** 이 줄에서 쪽을 가르면 다음 쪽 맨 위에 더 두는 높이: 머리 행 반복 중첩 표가 다시 그리는 머리 행과 갈린 칸의 위 여백(tableBoxes) */
  rep?: number
}

/** 칸 문단 쪽: 글·쪽, split 이면 쪽별 사영이 칸 글을 이 쪽 문단에서 가른다(캐시가 가른 칸 안 표 행) */
export interface CellParaPage { text: string; page: number; split?: true }

/** 칸 줄 [위, 아래, 온 곳] */
export type FlowLine = [number, number, LineSrc]

/** 칸 하나: 칸 주소·병합·저장 높이·글 폭(칸 너비 − 좌우 여백)·위아래 여백·머리 칸. key 는 호출부의 칸 식별(칸 문단 쪽을 돌려줄 때) */
export interface FlowCellInput {
  row: number; rowSpan: number; height: number; textWidth: number; marginT: number; marginB: number; header: boolean
  paras: FlowPara[]
  key?: unknown
}

export interface FlowTable {
  /** 호출부의 표 식별 (중첩 표 행 쪽을 돌려줄 때) */
  key?: unknown
  rows: number
  cells: FlowCellInput[]
  /** 칸 나눔(CELL). 아니면 나눔(TABLE) */
  cellSplit: boolean
  repeatHeader: boolean
  outTop: number
  outBottom: number
  /** 저장 표 높이(sz) */
  declared: number
  /** 칸 문단의 [0, 0] 줄을 앞 줄 끝에 잇는다(cellLines). 칸 되돌림으로 세지 않은 [0, 0] 줄이 있는 표를 다시 흘릴 때 */
  zeroShift?: boolean
  /** 표 높이(sz)를 넘는 여러 행 칸은 행을 정하지 않는다(rowHeights). 옛 HWP 형식(5.1 미만) 저장본만 */
  spanCap?: boolean
  /**
   * 칸 문단 안 앞 줄과 같은 vertpos 줄을 캐시가 쪽에서 가른 줄로 본다(cellLines zeroBreak): 앞 줄 끝에 잇고 되돌린 줄(brk)로 흘린다.
   * [0, 0] 줄까지 칸 되돌림으로 센 표(zeroTextBreaks)를 다시 흘릴 때. 글 문단 첫 줄을 앞 줄과 같은 자리에 적은 표는 빼고(paraFirstZero)
   */
  zeroBreak?: boolean}

export interface TableFlow {
  /** 행마다 표 시작 쪽에서 센 쪽 차이(행이 갈리면 첫 조각 쪽) */
  rowPage: number[]
  /** 행마다 칸 글이 끝나는 쪽의 차이. 칸 나눔(CELL)으로 줄이 다음 쪽으로 넘어간 행만 rowPage 보다 크다(빈 행 높이만 넘어간 행은 같다) */
  rowEnd: number[]
  /** 표가 끝나는 쪽 − 시작 쪽 */
  pages: number
  /** 첫 쪽의 표 위(본문 로컬) */
  top: number
  /** 끝 쪽의 표 바닥(본문 로컬) */
  end: number
  /** 칸 줄을 글자 폭으로 다시 잰 합성 캐시. 표 뒤 문단의 저장 좌표도 믿지 않는다 */
  synthetic: boolean
  /** 첫 쪽에 놓인 표 몫(첫 쪽 표 위부터 다음 쪽으로 넘기는 자리까지). 쪽을 넘는 표만 */
  share?: number
  /** 끝 쪽 맨 위에 칸 나눔으로 갈라 넘긴 행 조각 높이. 끝 쪽이 그런 조각으로 시작할 때만 */
  carry?: number
  /** 흐름이 같은 쪽에 둔 칸 줄 되돌림 수(칸마다 되돌림 − 칸 줄이 걸친 쪽 수, bandBreaks 로 합). 있을 때만 */
  stale?: number
  /** 쪽보다 높은 행을 칸 줄 되돌림으로 가르며 흘렸다. 끝 쪽 빈 꼬리 조각(칸 되돌림으로만 센 표의 판정)도 본다 */
  rolled?: true
  /** 칸마다 줄과 줄이 놓인 쪽 차이 (칸 문단·중첩 표 행의 쪽, linePages) */
  lines?: FlowLine[][]
  linePages?: number[][]
}

/**
 * 칸에 글 문단 첫 줄을 앞 문단 줄과 같은 vertpos 에 적은 자리가 있는 표인가(빈 문단 뒤 제목 문단을 같은 0 에 적음). 그 [0, 0] 줄은 문단이 다음 쪽 맨
 * 위에서 시작한 자리인데 흘림으로 가르면 쪽이 한컴과 어긋나, 칸 되돌림 셈 길 그대로 둔다(FlowTable.zeroBreak 를 켜지 않는다. licbyl 지방교부세법
 * 시행규칙 별표 한컴 PDF 3쪽 "2. 세입 확충", 친환경농어업법 시행규칙 허용물질 별표 한컴 PDF 17쪽: 흘림으로 가르면 줄 캐시 없는 칸이 든 행을 행째
 * 넘겨 18쪽이었다). rhwp issue6764 1613000 항공교통관제사 보고서의 표들은 문단 안 [0, 0] 줄만 있다
 */
export function paraFirstZero(t: FlowTable): boolean {
  return t.cells.some(c => {
    let prevV = -1
    return c.paras.some(p => {
      const hit = p.segs.length > 0 && prevV >= 0 && p.segs[0].v === prevV && p.segs[0].vs > 0 && p.text.trim() !== ""
      if (p.segs.length) prevV = p.segs[p.segs.length - 1].v
      return hit
    })
  })
}

/**
 * 칸 줄 [위, 아래]. 칸 안 쪽 나눔으로 되돌아간 줄은 앞 줄 끝에 잇는다. 합성 캐시면 글자 폭으로 줄 수를 다시 잰다.
 * grown: 캐시가 담지 않은 중첩 표를 행(줄 상자)으로 넣었다. zeroBreak: 문단 안에서 앞 줄과 같은 vertpos 인 줄도 되돌아간 줄로 본다(tableBoxes,
 * FlowTable.zeroBreak)
 */
export function cellLines(c: FlowCellInput, synthetic: boolean, zeroShift = false, zeroBreak = false): { lines: FlowLine[]; grown: boolean } {
  const out: FlowLine[] = []
  if (synthetic) {
    let y = 0
    c.paras.forEach((p, i) => {
      const s = p.segs[0]
      if (!s) return
      const n = p.text ? Math.max(1, simulateWrap(p.text, c.textWidth, c.textWidth, s.th || 1000, 100, "charAll").lines) : 1
      for (let k = 0; k < n; k++) { out.push([y, y + s.vs, { para: i }]); y += s.vs + s.sp }
    })
    return { lines: out, grown: false }
  }
  let shift = 0, prevV = Number.NEGATIVE_INFINITY, prevEnd = 0, rawEnd = 0, floor = Number.NEGATIVE_INFINITY, grown = false, backSeen = false
  // 글 있는 문단 첫 줄이 앞 줄과 같은 vertpos 인 칸: 그 줄들을 앞 줄 끝에 이은 내용 높이를 칸 저장 높이가 품으면(100 안) 잇는다(sameJoin). 한컴은
  // 칸을 내용 높이로 키워 저장하니, 겹친 줄로는 남는 높이가 이은 줄 몫이면 줄이 이어진 칸이다(licbyl 자동차종합검사 시설ㆍ장비ㆍ인력기준 별표 한컴 2020
  // PDF: 칸 높이 5322 "리프트" 행의 "(길이×너비×상승높이×용량)" 문단 0·1920 이 2쪽 맨 위 두 줄. 이어 흘린 2쪽 "비고" 끝 줄은 PDF 와 57 차, 겹치면 1920 위).
  // 칸 저장 높이가 한 줄 몫인 칸은 줄을 겹쳐 저장한 칸이다(licbyl 허용물질 별표 "2) 병해충" 칸 1482). 칸 안 되돌림이 있는 칸은 저장 높이와 견줄 수 없다
  const sameJoin = !zeroShift && !synthetic && sameVposJoins(c)
  c.paras.forEach((p, i) => {
    let anchor: number | undefined
    let prevBack = false
    for (const [k, s] of p.segs.entries()) {
      const back = s.v < prevV || (zeroBreak && k > 0 && s.v === prevV && s.vs > 0)
      if (back) { shift = prevEnd - s.v; backSeen = true }
      // zeroShift(칸 되돌림으로 세지 않은 [0, 0] 줄이 있는 표): 앞 줄과 같은 vertpos 에 저장된 줄(글 있는 문단 첫 줄, 또는 되돌지 않은 첫 줄 뒤
      // 이어지는 둘째 줄: 첫 줄만 쪽 바닥에 남기고 가른 칸)은 앞 줄과 겹치지 않는다: 앞 줄 끝에 잇는다. 겹쳐 두면 칸 글이 한 줄 짧아 쪽 바닥에서
      // 한컴보다 한 줄 더 앞 쪽에 남겼다(rhwp issue5679 위임전결규정 한컴 2020 PDF 46쪽: 12-2 표 행 "조사기관 조사결과 / 보고 (일반사항)" 은 첫
      // 문단만 45쪽, 뒤 문단 두 줄이 46쪽에 남아 마지막 행이 47쪽)
      else if (zeroShift && s.v === prevV && s.vs > 0 && prevEnd > s.v
        && (k === 0 ? p.text.trim() !== "" : k === 1 && !prevBack && (p.segs[2]?.v ?? c.paras[i + 1]?.segs[0]?.v ?? -1) > s.v)) shift = prevEnd - s.v
      // 앞 글 문단 끝 줄과 같은 vertpos 에 저장된 글 문단 첫 줄도 칸 저장 높이가 이은 두 줄을 품으면 앞 줄 끝에 잇는다(되돌림 표시 없이, 흐름이 쪽
      // 바닥 자리로 가른다). 한컴 PDF 짝 HWPX 칸의 이 꼴 23자리(판정된 것): 다음 쪽 13·같은 쪽 10, 어느 쪽이든 앞 줄 바로 아래다(겹치지 않는다).
      // rhwp issue5782 4행 "가." 문단은 쪽에 한 줄 자리만 남아 한컴 PDF 2쪽, licbyl 항공보안법 별표 "3. 인력" 뒤 문단은 같은 쪽 바닥. 칸 저장 높이가
      // 이은 두 줄을 품지 못하는 칸(rhwp issue1891 저장 282)·앞 문단이 빈 칸(licbyl 허용물질 별표 "2) 병해충")은 그대로 겹친다. 칸 안 되돌림 뒤의 줄은
      // 저장 높이와 견줄 수 없어 보지 않는다
      else if ((sameJoin || (!backSeen && i > 0 && c.paras[i - 1].text.trim() !== "" && savedHeight(c) >= prevEnd + s.vs + c.marginT + c.marginB))
        && k === 0 && p.text.trim() !== "" && s.v === prevV && s.vs > 0 && prevEnd > s.v + shift) shift = prevEnd - s.v
      prevBack = back
      // 앞 문단의 중첩 표 아래로 민다
      if (s.v + shift < floor) shift = floor - s.v
      const top = s.v + shift
      anchor ??= top
      out.push([top, top + s.vs, back ? { para: i, brk: true, raw: s.v } : { para: i }])
      prevV = s.v
      prevEnd = top + s.vs + s.sp
    }
    const raw = p.segs[0]?.v
    /** 앵커 줄 아래에 놓인 표의 저장 바닥: 뒤 문단의 '문단 위'(rawEnd)는 그 아래다 */
    const nestEnd = p.ext !== undefined && raw !== undefined && raw - rawEnd < p.ext - 100 ? raw + p.ext : Number.NEGATIVE_INFINITY
    if (p.nest && anchor !== undefined && raw !== undefined) {
      const next = c.paras[i + 1]?.segs[0]?.v
      let y = anchor
      for (const t of p.nest) {
        const d = t.vertOffset + t.outTop + t.declared + t.outBottom
        // 한컴 캐시는 앵커 줄을 표 아래에 두거나(문단 위에서 줄까지 표 높이) 다음 문단을 표 아래에 둔다(칸이 마지막 문단이면 칸 저장 높이가 표를 품는다)
        const below = raw - rawEnd < d - 100
        const missed = below && (next !== undefined ? next - raw < d - 100 : c.height < raw + d - 100)
        // 쪽을 넘긴 중첩 표: 저장 높이는 첫 쪽 몫이고 뒤 문단은 끝 쪽 자리에 저장돼 표 바로 아래도, 행을 다 쌓은 높이 아래도 아니다
        const far = below && next !== undefined && next - raw > d + 3000
        const boxes = missed || far ? tableBoxes(t) : null
        if (!boxes || (far && next - raw >= boxes.total - 1000)) continue
        const t0 = (y === anchor ? anchor + t.vertOffset : y) + t.outTop
        for (const [a, b, row, src, cell, pad, rep] of boxes.lines) {
          out.push([t0 + a, t0 + b, { para: i, nest: { table: t, row, ...(cell !== undefined ? { cell } : {}), src }, ...(cell !== undefined && src?.brk ? { brk: true as const } : {}), ...(pad ? { pad } : {}), ...(rep ? { rep } : {}) }])
        }
        y = t0 + boxes.total + t.outBottom
        floor = Math.max(floor, y)
        grown = true
      }
    }
    // 위아래 배치 그림이 다음 문단 줄과 칸 저장 높이 아래로 삐져나오면(캐시가 그림 높이를 담지 않음) 그 상자를 한 덩어리 줄로 센다.
    // 그림은 쪽에서 갈리지 않는다(rhwp issue8627 한컴 2020 PDF: 쪽 바닥 1×2 표 칸의 라벨 줄 넷은 1쪽, 칸 저장 높이 14897 을 넘는 그림 11595 는 2쪽)
    if (p.objs && anchor !== undefined && raw !== undefined) {
      const next = c.paras[i + 1]?.segs[0]?.v
      for (const o of p.objs) {
        const d = o.vertOffset + o.outTop + o.height + o.outBottom
        // 줄이 앞 줄 끝에서 그림 높이만큼 내려가 있으면 그림에 밀린 줄이라 캐시가 그림을 담았다(rhwp issue8688 심결 보고서 한컴 2024 PDF 97쪽:
        // 칸 높이 282 인 1×1 표 칸의 그림 43285 아래 줄 43285)
        if (raw - rawEnd >= d - 100 || (next !== undefined ? next - raw >= d - 100 : c.height + 100 >= raw + d + c.marginT + c.marginB)) continue
        const top = anchor + o.vertOffset
        out.push([top, top + o.outTop + o.height + o.outBottom, { para: i }])
        floor = Math.max(floor, top + o.outTop + o.height + o.outBottom)
        grown = true
      }
    }
    const last = p.segs[p.segs.length - 1]
    // 앞 문단의 앵커 줄 아래 표(캐시가 뒤 문단을 그 아래에 둔 표)까지가 뒤 문단 위다. 줄 끝만 보면 뒤 문단 줄이 앞 표 높이만큼 내려간 것을
    // 제 표에 밀린 줄로 읽어 제 표를 놓쳤다(rhwp issue6764 1613000 항공교통관제사 보고서 한컴 2020 PDF 58~59쪽: 칸 안 어울림 22×2 표 문단 12960
    // 뒤 2×1 표 문단 50763, 2×1 표 안 어울림 11×4 표의 행 합이 저장 높이보다 커 바깥 표가 59쪽으로 넘어간다)
    if (last) rawEnd = Math.max(last.v + last.vs + last.sp, nestEnd)
  })
  if (grown) out.sort((a, b) => a[0] - b[0])
  return { lines: out, grown }
}

/**
 * 칸 줄 되돌림이 쪽 높이로 짠 캐시인가: 되돌림이 둘 이상이고(가운데 부분이 있다) 중첩 표가 없는 칸에서, 가운데 부분(되돌림 사이)마다 마지막 줄
 * 바닥이 본문 높이 − 3000 ~ 본문 높이 안. 그런 칸은 쪽보다 높은 행이라도 되돌림 자리에서 가른다(rhwp task2097 어구 금지구역 별표 한컴 2020 PDF:
 * 주1)~ 칸 되돌림 일곱 자리가 PDF 11~17쪽 첫 줄과 같고 가운데 부분 바닥이 모두 74160, 본문 75685). 옛 캐시는 가운데 부분이 쪽 중간에서
 * 끝난다(rhwp issue5966 가맹사업 심사지침: 58760·53940, 본문 65764)
 * 가운데 부분이 열 넘는 칸은 아홉 몫 넘게가 쪽 높이로 끝나면 쪽 높이 캐시다. 쪽 바닥 위 일찍 끝난 부분도 다음 부분 첫 줄(그림 줄 등)이 그 쪽 남은
 * 자리에 안 들면, 마지막 줄이 본문 안에서 시작해 바닥을 조금 넘친 부분도(흐름이 그 줄을 다음 쪽으로 넘긴다) 쪽 높이로 끝난 것이다. 남는 자리는
 * 5000 까지 둔다. rhwp table_giant_cell_overfill 경사형 휠체어리프트 안전기준(한컴 PDF 48쪽): 칸 되돌림 마흔 자리, 가운데 부분 끝 53200·44580(다음
 * 첫 줄 그림 49542·67941), 76820(줄 위 75620), 71900·72152(문단 보호로 3786·3534 남김)은 쪽 높이, 12300·1700(중첩 표가 쪽을 채움) 둘만 아니다
 */
const PAGED_PART_GAP = 5000
export function pagedResets(c: FlowCellInput, body: number): boolean {
  let prev = Number.NEGATIVE_INFINITY, last = 0, top = 0
  const ends: Array<{ line: number; top: number; next: number }> = []
  for (const p of c.paras) for (const s of p.segs) {
    if (s.v < prev) ends.push({ line: last, top, next: s.vs })
    prev = s.v; last = s.v + s.vs; top = s.v
  }
  if (ends.length < 2) return false
  const mid = ends.slice(1)
  // 종전 판정: 중첩 표 없는 칸, 가운데 부분 바닥이 모두 본문 − 3000 ~ 본문
  if (!c.paras.some(p => p.nest?.length) && mid.every(e => e.line >= body - 3000 && e.line <= body)) return true
  // 가운데 부분이 열 넘는 칸은 그 가운데 아홉 몫 넘게가 쪽 높이로 끝나면(바닥 5000 안, 다음 첫 줄이 남은 자리에 안 듦, 본문 안에서 시작한 끝 줄이
  // 바닥을 넘침) 쪽 높이 캐시다: 중첩 표·그림이 남은 쪽은 몇 부분뿐이다(휠체어리프트 안전기준 마흔 부분 가운데 둘). 부분이 적은 칸은 중첩 표가
  // 쪽 끝까지 차 보여도 옛 캐시일 수 있다(rhwp issue5966 가맹사업 심사지침 한컴 PDF: 중첩 표 바닥 64714·64537 인 여섯 부분 칸)
  if (mid.length < 10) return false
  const paged = mid.filter(e => e.top < body && (e.line >= body - PAGED_PART_GAP || e.line + e.next > body)).length
  return paged >= mid.length * 0.9
}

/** cellLines sameJoin: 되돌림 없는 칸에 같은 vertpos 글 문단 첫 줄이 있고, 그 줄을 앞 줄 끝에 이은 내용 높이(칸 위아래 여백 포함)가 칸 저장 높이 + 100 안 */
function sameVposJoins(c: FlowCellInput): boolean {
  let prevV = Number.NEGATIVE_INFINITY, prevEnd = 0, shift = 0, joined = false, bottom = 0
  for (const p of c.paras) {
    if (p.nest?.length) return false
    for (const [k, s] of p.segs.entries()) {
      if (s.v < prevV) return false
      if (k === 0 && p.text.trim() !== "" && s.v === prevV && s.vs > 0 && prevEnd > s.v + shift) { shift = prevEnd - s.v; joined = true }
      const top = s.v + shift
      bottom = Math.max(bottom, top + s.vs)
      prevV = s.v
      prevEnd = top + s.vs + s.sp
    }
  }
  return joined && bottom + c.marginT + c.marginB <= c.height + 100
}

/**
 * 칸 되돌림으로 센 끝 쪽(칸마다 캐시가 마지막으로 쪽을 넘긴 줄 뒤)의 칸 내용이 본문 바닥을 넘나: 그 뒤 문단에 붙은 위아래 배치 중첩 표를 칸 줄로
 * 잰 높이(tableBoxes)가 저장 높이보다 100 넘게 자란 칸만 본다. 한컴은 자란 표를 다음 쪽까지 그린다(licbyl 상표법 시행규칙 국제출원서 한컴 PDF
 * 16·17쪽: 틀 칸 끝 쪽 문단 5500 의 3×5 표 저장 69064, 칸 줄로 72394. 16쪽 바닥을 넘은 3320 이 17쪽 맨 위에 남는다). 머리 행 반복 표는 보지 않는다
 */
export function grownTailSpills(t: FlowTable, body: number): boolean {
  if (body <= 0 || (t.repeatHeader && headerRowCount(t.rows, t.cells) > 0)) return false
  for (const c of t.cells) {
    let prevV = Number.NEGATIVE_INFINITY, from = -1, fromSeg = 0
    c.paras.forEach((p, i) => p.segs.forEach((s, k) => { if (s.v < prevV) { from = i; fromSeg = k } prevV = s.v }))
    if (from < 0) continue
    let bottom = 0, grown = false
    for (let i = from; i < c.paras.length; i++) {
      const p = c.paras[i]
      p.segs.forEach((s, k) => { if (i > from || k >= fromSeg) bottom = Math.max(bottom, s.v + s.vs) })
      // 앵커 줄(문단 첫 줄)이 되돌림 앞 쪽에 있는 문단의 표는 보지 않는다
      const raw = i > from || fromSeg === 0 ? p.segs[0]?.v : undefined
      if (raw === undefined) continue
      for (const nt of p.nest ?? []) {
        const h = tableBoxes(nt)?.total ?? 0
        if (h <= nt.declared + 100) continue
        grown = true
        bottom = Math.max(bottom, raw + nt.vertOffset + nt.outTop + h + nt.outBottom)
      }
    }
    if (grown && t.outTop + c.marginT + bottom + c.marginB + t.outBottom > body) return true
  }
  return false
}

/** 칸 저장 높이가 음수(uint32 로 적힌 int32)인 칸은 내용 높이로(licbyl 별표: 칸 높이 4294961368) */
const savedHeight = (c: FlowCellInput): number => c.height > 0 && c.height < 2 ** 31 ? c.height : 0

/**
 * 행 수가 칸 수에 비해 지나치게 많은 표인가. 쪽 계산은 행마다 배열을 만들어서, 병합 값 하나가 깨진 표(rowSpan 1천만)에 힙을 다 쓰고
 * 프로세스가 끝났다. 파서도 같은 기준으로 그런 표를 세우지 않는다(claimTableCells)
 */
export const tooManyRows = (rows: number, cells: number): boolean => rows > SPARSE_GRID_RATIO * Math.max(1, cells)

/** 행마다 한 행 칸 저장 높이의 최댓값 (그런 칸이 없는 행은 -Infinity) */
export function savedRowMax(t: FlowTable): number[] {
  const out = new Array<number>(t.rows).fill(-Infinity)
  for (const c of t.cells) if (c.rowSpan === 1 && c.row in out) out[c.row] = Math.max(out[c.row], savedHeight(c))
  return out
}

/**
 * 행 높이: 칸 저장 높이와 칸 내용(줄 바닥 + 칸 위아래 여백) 중 큰 값, 여러 행 칸은 hwp-row-solver.ts. 줄 없는 글 칸은 내용 높이를 모른다(저장 높이만 근거).
 * paged: 쪽을 걸친 여러 행 칸의 저장 높이에서 쪽 바닥 빈자리를 뺀 높이(pagedSpanHeights). 그런 칸은 저장 높이 대신 이 높이로 행을 정한다
 */
export function rowHeights(t: FlowTable, lines: FlowLine[][], paged?: Map<FlowCellInput, number>): number[] {
  let ratio: number | undefined
  const extent = (k: number): number => {
    const ls = lines[k], c = t.cells[k]
    if (!ls.length && c.paras.some(p => p.text.trim())) return uncachedExtent(c, ratio ??= pitchRatio(t))
    return (ls.length ? Math.max(...ls.map(l => l[1])) : 0) + c.marginT + c.marginB
  }
  return solveFlowRowHeights(t.cells.map((c, k) => ({
    rowAddr: c.row, rowSpan: c.rowSpan,
    height: c.rowSpan > 1 ? Math.max(paged?.get(c) ?? savedHeight(c), extent(k)) : savedHeight(c),
    contentH: staleNumberCell(c) ? savedHeight(c) : extent(k),
    // 옛 HWP 형식(5.1 미만) 저장본은 표 높이(sz)를 넘는 여러 행 칸이 쪽을 걸친 칸이라 행을 정하지 않는다(maxTotal).
    // 그러지 않으면 그런 칸이 제 끝 행을 키워(rhwp task2287 교육과정 지도 5.0.5.0: 10행 병합 칸 47708 > sz 46348 이 끝 행을 4082 → 5270)
    // 쪽 나눔이 한 행씩 앞당겨졌다. 5.1 저장본·HWPX 는 한컴이 모자란 만큼 끝 행을 키운다(rhwp issue10286 민원 기준표 한컴 2020 PDF 24쪽: 2행 칸
    // 55875 > sz 40629 가 둘째 행을 31647 → 32167. rhwp issue9817 81734_reason.hwpx 한컴 2020 PDF: 4행 칸 17906 > sz 11856 이 끝 행을 4282 →
    // 4882 로 키워 표가 1쪽에서 갈린다. licbyl 18338043 순직자 분류기준표 한컴 PDF 2쪽: 18행 칸 91399 > sz 75584 의 끝 행 4941 → 6604)
  })), t.rows, t.spanCap && t.declared > 0 ? t.declared : Number.POSITIVE_INFINITY)
}

/**
 * 쪽을 걸친 여러 행 칸의 저장 높이에서 쪽 바닥 빈자리를 뺀 높이 (flowTableRows 두 번째 흐름). 한컴은 칸 나눔 표에서 쪽을 걸친 여러 행 칸의 저장
 * 높이에 쪽마다 놓인 칸 조각 높이를 적는다: 행째 다음 쪽으로 넘긴 행 앞 쪽의 끝 행은 쪽 바닥까지 늘어나 그 빈자리도 칸 높이다. 그래서 저장 높이가
 * 행 합을 넘어도 그 빈자리만큼은 끝 행을 키우지 않는다. gaps: 첫 흐름이 행째 다음 쪽으로 넘긴 행 → 앞 쪽 바닥 빈자리. 칸이 걸친 행(첫 행 다음부터
 * 끝 행까지)에서 넘긴 빈자리를 저장 높이에서 뺀다. 흐름이 행을 가른 쪽 나눔은 한컴이 가른 조각 높이를 어림할 수 없어 세지 않는다.
 *  - rhwp issue6764 1613000 항공교통관제사 보고서 한컴 2020 PDF 149·150쪽: 21행 칸 66402 = 행 합 65888 + 149쪽 끝 행을 바닥까지 늘린 518, 끝 행
 *    "3.5 활주로 침범" 1282 그대로. 같은 PDF 199·200쪽: 11행 칸 21321 이 행 합을 561 넘고 199쪽 끝 행이 555 늘어 끝 행 "3.11" 1652 그대로
 *  - licbyl 18338043 순직자 분류기준표 한컴 PDF 1·2쪽: 18행 칸 91399 가 걸친 쪽 나눔은 행을 갈라 빈자리가 없고 끝 행 "2-1-17" 이 4941 → 6604
 * 옛 HWP 형식 저장본(spanCap)은 보지 않는다: rhwp task2287 교육과정 지도 한컴 2022 PDF 는 같은 원리(147쪽 바닥 빈자리 1178 이 10행 칸 47708 의
 * 넘는 몫 1188 을 담는다)를 따르지만, 흐름이 한컴과 다르게 가르는 행(캐시 갈림을 따른 행·가른 행 조각 높이)이 많아 빈자리를 빼면 쪽 수가
 * 415 → 414, 한컴 PDF 블록 쪽 어긋남 21 → 92 로 나빠진다. 그런 저장본은 sz 상한이 넘는 몫을 통째 빼는 근사가 더 맞다
 */
export function pagedSpanHeights(t: FlowTable, gaps: Map<number, number>): Map<FlowCellInput, number> {
  const out = new Map<FlowCellInput, number>()
  if (t.spanCap) return out
  for (const c of t.cells) {
    const e = Math.min(c.row + c.rowSpan, t.rows) - 1
    if (c.rowSpan <= 1 || c.row < 0 || e <= c.row) continue
    let gap = 0
    for (const [r, g] of gaps) if (r > c.row && r <= e) gap += g
    if (gap > 0) out.set(c, Math.max(0, savedHeight(c) - gap))
  }
  return out
}

/**
 * 표 안 캐시 문단의 줄 간격 비율(%): 두 줄 넘는 문단의 첫 두 줄 vertpos 차 / 글자 높이 가운데 가장 흔한 값. 없으면 0(줄 정보 없는 칸을 추정하지 않는다)
 */
function pitchRatio(t: FlowTable): number {
  const count = new Map<number, number>()
  for (const c of t.cells) for (const p of c.paras) {
    const [a, b] = p.segs
    if (!b || !(a.th > 0) || b.v <= a.v) continue
    const r = Math.round((b.v - a.v) * 100 / a.th)
    count.set(r, (count.get(r) ?? 0) + 1)
  }
  let best = 0, n = 0
  for (const [r, m] of count) if (m > n || (m === n && r < best)) { best = r; n = m }
  return best
}

/**
 * 줄 정보 없는 글 칸의 내용 높이(줄 바닥 + 칸 위아래 여백) 추정: 문단마다 글자 크기로 칸 글 폭에 감은 줄 수(합성 캐시 다시 재기와 같은 simulateWrap)와
 * 같은 표 캐시 문단의 줄 간격 비율. 글자 크기나 줄 간격 근거가 없으면 0(저장 높이만 근거)
 * (rhwp issue2063 huge_cellbreak_table 한컴 PDF 162쪽: 줄 캐시 없는 행 "공무원 후생복지(…)계획수립" 이 칸 폭 33856 에 두 줄이라 저장 높이 1500 이 아니라
 * 2582 로 찍혀 그 쪽부터 행이 하나씩 밀린다. 렌더는 줄을 다시 짜 162쪽, parse 는 저장 높이로 161쪽이었다)
 */
function uncachedExtent(c: FlowCellInput, ratio: number): number {
  // 줄에 열 글자도 안 드는 좁은 칸은 글자 폭 몇 단위 차이로 줄 수가 크게 갈려(글꼴마다 다른 기호 폭) 재지 않는다
  // (rhwp issue8947 36481164 HWPX 한컴 PDF 2쪽: 칸 글 폭 1178~2318 의 가린 글 "****" 를 글자 하나·둘씩 감아 행이 자라 3쪽이었다)
  if (!(ratio > 0) || !(c.textWidth > 0) || c.paras.some(p => p.segs.length || !(p.size && p.size > 0) || c.textWidth < 10 * p.size!)) return 0
  let h = 0, gap = 0
  for (const p of c.paras) {
    const size = p.size!, pitch = Math.round(size * ratio / 100)
    const n = p.text.trim() ? Math.max(1, simulateWrap(p.text, c.textWidth, c.textWidth, size, 100, "charAll").lines) : 1
    h += n * pitch
    gap = pitch - size
  }
  return h - gap + c.marginT + c.marginB
}

/**
 * 칸 저장 높이(h)·칸 위아래 여백(mTB)과 되돌림 없는 칸 줄 위(v)·높이(vs): 저장 높이가 캐시 줄을 다 품지 못하고(50 넘게) 끝 줄 하나는 품으면 저장
 * 높이가 품는 캐시 줄 수, 아니면 −1. 칸 높이를 다시 잰 뒤 줄 캐시를 고쳐 쓰지 않은 칸의 꼴이다(렌더 stale-cell-cache 와 parse staleNumberCell 이 같이 쓴다)
 */
export function overfullCacheFit(h: number, mTB: number, v: number[], vs: number[]): number {
  const last = v.length - 1
  if (last < 0 || v.some((x, i) => i > 0 && x < v[i - 1])) return -1
  if (!(h < v[last] + vs[last] + mTB - 50 && h >= vs[last] + mTB)) return -1
  const fit = v.filter((x, i) => x + vs[i] + mTB <= h + 50).length
  return fit < v.length ? fit : -1
}

/**
 * 번호 문단 칸의 낡은 줄 캐시(parse): overfullCacheFit 칸에서 저장 높이에 들지 않는 캐시 줄 수만큼 끝 줄이 한 글자뿐인 번호 문단이 있으면 한컴은
 * 그 글자를 앞 줄에 담아 칸 저장 높이로 찍었다. 칸 높이는 저장 높이로 잰다. 렌더는 줄을 다시 짜 같은 칸을 가린다(stale-cell-cache).
 * 한컴 PDF 짝 HWP 의 번호 문단 칸 132개(저장 높이 < 캐시 바닥 + 여백 − 50): 이 판정이 고른 16칸은 모두 PDF 가 한 줄 적게 찍었고, 고르지 않은 116칸 가운데
 * 110칸은 PDF 가 캐시 줄대로 칸을 키웠다(6칸은 놓침). 끝 줄 두 글자까지 넣으면 PDF 가 캐시대로인 칸 2개를 잘못 고른다(rhwp task2287 교육과정 지도 "…캠페인/하기")
 */
export function staleNumberCell(c: FlowCellInput): boolean {
  if (c.rowSpan !== 1 || !c.paras.length || !c.paras.some(p => p.number)) return false
  if (c.paras.some(p => !p.segs.length || p.nest?.length || p.inline?.length) || !c.paras.some(p => p.segs.length >= 2)) return false
  const segs = c.paras.flatMap(p => p.segs)
  const fit = overfullCacheFit(savedHeight(c), c.marginT + c.marginB, segs.map(s => s.v), segs.map(s => s.vs))
  if (fit < 0) return false
  const tails = c.paras.filter(p => {
    const tp = p.segs.length >= 2 ? p.segs[p.segs.length - 1].tp : undefined
    return p.number && tp !== undefined && p.text.slice(tp).replace(/\s/g, "").length === 1
  }).length
  return tails >= segs.length - fit
}

/**
 * 칸 안 중첩 표의 높이와 쪽을 가를 수 있는 줄 상자(표 위에서 센 [위, 아래]). 칸 하나뿐인 행은 그 칸 줄(틀 표 안의 표까지), 아니면 행째.
 * 조판 캐시가 중첩 표 높이를 담지 않은 칸(#373, 칸 안 문단이 중첩 표 아래가 아니라 앵커 줄 바로 아래에 저장됨)의 행 높이를 잰다
 */
function tableBoxes(t: FlowTable): { total: number; lines: Array<[number, number, number, LineSrc | undefined, number?, number?, number?]> } | null {
  if (t.rows <= 0 || !t.cells.length) return null
  // 중첩 표 칸 문단 안에서 앞 줄과 같은 vertpos 인 줄([0, 0]): 캐시가 첫 줄만 쪽 바닥에 남기고 그 줄부터 다음 쪽 맨 위에 둔 칸이다(되돌림으로 본다)
  const cl = t.cells.map(c => cellLines(c, false, false, true).lines)
  const rowH = rowHeights(t, cl)
  if (rowH.some(h => !(h >= 0))) return null
  // 머리 행 반복 표를 가르면 다음 쪽 맨 위에 머리 행을 다시 그린다: 머리 행 아래 줄마다 그 높이(rep)를 달아 흐름이 가른 뒤 그만큼 내린다(rhwp
  // table_giant_cell_overfill 한컴 2020 PDF 43~45쪽: 틀 칸 안 26행 "고장의 배제" 표가 쪽마다 머리 두 행을 다시 그린다)
  const hdr = t.repeatHeader ? headerRowCount(t.rows, t.cells) : 0
  const rep = rowH.slice(0, hdr).reduce((s, h) => s + h, 0)
  const lines: Array<[number, number, number, LineSrc | undefined, number?, number?, number?]> = []
  let y = 0
  for (let r = 0; r < t.rows; r++) {
    const ks = t.cells.flatMap((c, k) => c.row === r ? [k] : [])
    const only = ks.length === 1 && t.cells[ks[0]].rowSpan === 1 && cl[ks[0]].length ? ks[0] : -1
    if (only >= 0) for (const [a, b, src] of cl[only]) lines.push([y + t.cells[only].marginT + a, Math.min(y + rowH[r], y + t.cells[only].marginT + b), r, src, undefined, src.pad, Math.max(src.rep ?? 0, r >= hdr ? rep : 0)])
    // 칸 나눔 중첩 표의 여러 칸 행에 두 줄 이상인 칸이 있으면 칸마다 줄 사이에서 가른다: 한 행 칸들의 줄을 줄 상자로(rhwp issue1891 한컴 2020 인쇄본:
    // 조문 대비표 칸 안 탈의실 기준 표의 "다. 구조" 행이 쪽 바닥에서 갈림. licbyl 벌점관리기준 별표 한컴 PDF: 틀 칸 안 75행 표의 "라) 그 밖의
    // 구조부에" 행 첫 줄이 4쪽 바닥, 나머지 5쪽). 줄마다 칸(k)과 칸 문단을 달아 칸 문단 쪽을 내고, 되돌아간 줄(brk)에서는 흐름이 그보다 아래에서
    // 가르려 할 때 거기서 가른다. pad: 그 줄 아래에서 가를 때 이 쪽에 더 있어야 할 줄 간격(행 바닥까지). 줄만 들고 줄 간격이 들지 않으면 다음
    // 쪽이다(같은 PDF 10·11쪽: 두 줄 행 "나) 기록유지 또는 보고" 가 통째 11쪽). 갈린 칸은 다음 쪽에서 칸 위 여백 아래에서 잇는다(rep 에 더한다.
    // rhwp issue1891_external_bindata_link 한컴 2020 PDF 9쪽: 대비표 칸 안 표 "7) 대기" 행이 갈린 쪽 바닥 "가) 장애인등의 이용이 가능한 욕실" 다음
    // 줄부터 10쪽). 한 줄 칸들의 행은 행째 넘긴다. 칸 하나뿐인 행은 그 칸 줄의 pad·rep 를 그대로 잇는다
    else if (t.cellSplit && ks.every(k => t.cells[k].rowSpan === 1 && cl[k].length) && ks.some(k => cl[k].length > 1)) {
      for (const k of ks) {
        const c = t.cells[k], sps = c.paras.flatMap(p => p.segs.map(s => s.sp))
        cl[k].forEach(([a, b, src], i) => {
          const bottom = Math.min(y + rowH[r], y + c.marginT + b)
          const pad = sps.length === cl[k].length ? Math.min(sps[i], y + rowH[r] - bottom) : 0
          lines.push([y + c.marginT + a, bottom, r, src, k, pad > 0 ? pad : undefined, (r >= hdr ? rep : 0) + c.marginT])
        })
      }
    }
    else lines.push([y, y + rowH[r], r, undefined, undefined, undefined, r >= hdr ? rep : 0])
    y += rowH[r]
  }
  return { total: y, lines }
}

/**
 * 칸 문단·중첩 표 행 쪽(linePageMarks)을 프리패스 결과에 싣는다: 칸 key → 문단마다 글·쪽, 중첩 표 key → 행마다 쪽 (base = 표 시작 쪽).
 * 캐시가 가른 중첩 표 행의 칸은 문단 쪽에 split 을 단다(쪽별 사영이 칸 글을 그 문단에서 가른다)
 */
export function applyLineMarks<K>(t: FlowTable, flow: TableFlow, base: number, rowPages: Map<K, number[]>, cellPages: Map<K, CellParaPage[]>): void {
  const marks = linePageMarks(t, flow)
  for (const [c, pages] of marks.paras) {
    const split = marks.cut.has(c) && pages.some(p => p !== pages[0])
    if (c.key !== undefined) cellPages.set(c.key as K, c.paras.map((p, i) => ({ text: p.text, page: base + pages[i], ...(split ? { split: true as const } : {}) })))
    c.paras.forEach((p, i) => {
      for (const t of p.inline ?? []) rowPages.set(t.key as K, new Array<number>(t.rows).fill(base + pages[i]))
      // 캐시가 높이를 담은(줄 상자로 흘리지 않은) 위아래 배치 중첩 표도 앵커 문단 쪽이다. 행 쪽이 없으면 표 블록이 틀 표가 시작한 쪽에 남았다
      // (licbyl 상표법 시행규칙 국제출원서 한컴 PDF: 쪽마다 캐시 되돌림으로 넘어가는 틀 칸 빈 문단의 "(c) E-mail address" 표가 2쪽)
      for (const t of p.nest ?? []) if (!marks.rows.has(t) && t.key !== undefined && !rowPages.has(t.key as K)) rowPages.set(t.key as K, new Array<number>(t.rows).fill(base + pages[i]))
    })
  }
  for (const [tb, rows] of marks.rows) if (tb.key !== undefined) rowPages.set(tb.key as K, rows.map(d => base + d))
}

/**
 * 흘린 표의 칸 직접 문단마다 쪽 차이(첫 줄이 놓인 쪽, 줄 없는 문단은 앞 문단 쪽)와 칸 안 중첩 표의 행마다 쪽 차이 (#373). 중첩 표의 칸 하나뿐인
 * 행(틀 표)은 그 칸 문단도. 캐시가 담지 않은 중첩 표로 키운 칸(틀 표 풀기가 칸 글·중첩 표를 꺼낸다)에서 꺼낸 문단·표 행이 놓인 쪽이다.
 * 한 쪽에 다 든 칸은 내지 않는다. cut: 캐시가 가른 중첩 표 여러 칸 행의 칸(행 조각을 쪽마다 싣는다, tableBoxes)
 */
export function linePageMarks(t: FlowTable, flow: TableFlow): { paras: Map<FlowCellInput, number[]>; rows: Map<FlowTable, number[]>; cut: Set<FlowCellInput> } {
  const paras = new Map<FlowCellInput, number[]>(), rows = new Map<FlowTable, number[]>(), cut = new Set<FlowCellInput>()
  if (!flow.lines || !flow.linePages) return { paras, rows, cut }
  const mark = (c: FlowCellInput, para: number, page: number): void => {
    const list = paras.get(c) ?? new Array<number>(c.paras.length).fill(-1)
    paras.set(c, list)
    if (list[para] < 0 || page < list[para]) list[para] = page
  }
  const rowMark = (src: LineSrc | undefined, page: number): void => {
    const n = src?.nest
    if (!n) return
    const list = rows.get(n.table) ?? new Array<number>(n.table.rows).fill(-1)
    rows.set(n.table, list)
    if (list[n.row] < 0 || page < list[n.row]) list[n.row] = page
    const cell = n.src && (n.cell !== undefined ? n.table.cells[n.cell] : n.table.cells.find(c => c.row === n.row))
    if (cell) mark(cell, n.src!.para, page)
    if (cell && n.cell !== undefined) cut.add(cell)
    rowMark(n.src, page)
  }
  flow.lines.forEach((ls, k) => {
    const pages = flow.linePages![k]
    if (!ls.length || pages.every(p => p === pages[0])) return
    ls.forEach(([, , src], i) => {
      mark(t.cells[k], src.para, pages[i])
      rowMark(src, pages[i])
    })
  })
  // 줄 없는 문단·행은 앞 것(맨 앞이면 처음 안 쪽)
  for (const list of [...paras.values(), ...rows.values()]) {
    const known = list.find(p => p >= 0) ?? 0
    for (let r = 0; r < list.length; r++) if (list[r] < 0) list[r] = r ? list[r - 1] : known
  }
  return { paras, rows, cut }
}

/**
 * 합성 캐시: 줄이 있는 칸 절반 이상에서 줄 폭이 칸 글 폭의 1.5배를 넘는다(한컴은 칸 폭 안에서 줄을 짠다). #369 합성 문서는 모든 칸이
 * 칸 8390 에 줄 42520(본문 폭)이다. 한컴 저장본도 칸 몇 개는 넓은 줄을 적는다: 낡은 칸 너비(licbyl 별표: 칸 41954 에 줄 44504), 좁은 칸의
 * 최소 줄 폭 1440(폭 755 칸), 몇 칸만 다른 폭으로 짠 저장본(rhwp 규제영향분석서: 칸 7929 에 줄 21940, 인쇄본은 저장 줄대로).
 * 그런 표의 줄은 그대로 믿는다
 */
export function syntheticCache(t: FlowTable): boolean {
  let withSegs = 0, wide = 0
  for (const c of t.cells) {
    if (!c.paras.some(p => p.segs.length)) continue
    withSegs++
    if (c.textWidth > 0 && c.paras.some(p => p.segs.some(s => s.hs > Math.max(c.textWidth, 1440) * 1.5))) wide++
  }
  return withSegs > 0 && wide * 2 >= withSegs
}
