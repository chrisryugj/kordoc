/**
 * 조판 캐시가 본문 표 높이를 담지 않은 구간의 쪽 다시 흘리기 (#373). HWP5·HWPX 쪽 경계 프리패스(page-boundary.ts)가 함께 쓴다.
 *
 * 한컴이 아닌 도구가 줄 캐시를 짠 문서는 표 앵커 줄 바로 아래에 다음 문단을 적는다(표 높이가 0 인 것처럼). 그런 구간은 캐시 좌표로
 * 쪽을 셀 수 없으니 문단 줄 높이(캐시의 문단 안 줄 간격)와 표 행 높이(hwp-table-page.ts flowTableRows)로 본문에 다시 쌓는다.
 *  - 문단 사이 간격은 앞 문단에 글 미는 표가 없을 때만 캐시 값(문단 위 간격)을 쓴다
 *  - 줄 바닥이 본문 바닥을 넘으면 그 줄부터 다음 쪽
 *  - 글 미는 표: 첫 표는 문단 위 + 세로 오프셋, 같은 문단 다음 표는 앞 표 아래에 쌓는다(한컴 2024 인쇄본: 오프셋 6950 인 둘째 표가 첫 표
 *    바닥 + 바깥 여백에서 시작). 표 위 오프셋 안에 드는 줄은 표 위에, 나머지 줄은 표 아래에 놓는다
 *  - 글 없는 앵커 문단은 줄 자리를 차지하지 않는다. 단 한 쪽에 든 표 뒤가 개체 없는 글 문단이면 앵커 줄 높이만큼 내려 놓는다
 *    (한컴 2024 인쇄본: 쪽 바닥 1.3pt 위에서 끝난 표 뒤 서명 줄이 다음 쪽, 다른 표 문단 앞에서는 틈이 없다)
 */

import { flowTableRows, unsizedRowsMatter, type FlowTable, type TableFlow } from "./hwp-table-page.js"

/** 문단 줄: vertpos·줄 높이·줄 간격 */
export interface ReflowSeg { v: number; vs: number; sp: number }

/** 문단에 붙은 글자처럼 취급하지 않는 표. ft 는 행 높이로 흘릴 표(나눔 표), 없으면 저장 높이째 놓는다 */
export interface ReflowTable {
  ft: (FlowTable & { vertOffset: number }) | null
  /** 뒤 글을 표 아래로 미는 표 */
  pushes: boolean
  declared: number
  outTop: number
  outBottom: number
  vertOffset: number
}

export interface ReflowPara {
  segs: ReflowSeg[]
  hasText: boolean
  tables: ReflowTable[]
}

export interface ReflowPlaced {
  /** 문단 시작 쪽 (구역 안 0-based) */
  page: number
  /** 표마다 행별 쪽. 쪽을 넘지 않은 표는 undefined */
  rows: Array<number[] | undefined>
  /** 쪽을 넘은 표마다 흘린 값과 시작 쪽 (칸 문단·중첩 표 행 쪽, applyLineMarks) */
  flows: Array<{ flow: TableFlow; base: number } | undefined>
}

export class PageReflow {
  page: number
  y: number
  /** 뒤 글을 밀지 않는 표가 끝나는 쪽 */
  floatEnd = 0
  /** 행 높이로 흘리지 못한 글 미는 표의 첫 쪽 */
  unmeasuredFrom?: number
  /** 칸 줄 정보가 없어 행 쪽이 달라질 수 있는 첫 표의 시작 쪽 (#380) */
  unsizedFrom?: number
  private prevEnd?: number
  private prevTable = false

  constructor(page: number, y: number, private body: number, private slack: number) {
    this.page = page
    this.y = y
  }

  private checkUnsized(t: FlowTable, flow: TableFlow, base: number): void {
    const first = base + flow.rowPage[0]
    if (this.unsizedFrom !== undefined && first >= this.unsizedFrom) return
    if (unsizedRowsMatter(t, flow, this.body, this.slack)) this.unsizedFrom = first
  }

  /** 문단 하나를 쌓는다. nextPlain: 다음 문단이 개체 없는 글 문단(앵커 줄 자리 판정) */
  place(p: ReflowPara, nextPlain: boolean): ReflowPlaced {
    const segs = p.segs
    // 문단 안 줄 위치(첫 줄에서 센 차이). 캐시가 문단 안에서 쪽을 넘긴 줄(되돌림)은 앞 줄 끝에 잇는다
    const rel: number[] = []
    segs.forEach((s, k) => rel.push(k === 0 ? 0 : s.v >= segs[k - 1].v ? rel[k - 1] + s.v - segs[k - 1].v : rel[k - 1] + segs[k - 1].vs + segs[k - 1].sp))
    const gap = segs.length && this.prevEnd !== undefined && !this.prevTable && segs[0].v >= this.prevEnd && segs[0].v - this.prevEnd < 3000 ? segs[0].v - this.prevEnd : 0
    if (this.y > 0) this.y += gap
    const startPage = this.page, paraTop = this.y
    const pushing = p.tables.filter(t => t.pushes)
    const rows: Array<number[] | undefined> = p.tables.map(() => undefined)
    const flows: ReflowPlaced["flows"] = p.tables.map(() => undefined)
    /** 문단이 시작하는 쪽: 첫 줄(표 위 줄이 있거나 표가 없을 때) 또는 첫 표가 놓인 쪽 */
    let firstPage: number | undefined
    let lastSplit = false
    let below = 0
    if (pushing.length) {
      const voff = pushing[0].vertOffset
      let above = 0
      while (above < segs.length && rel[above] + segs[above].vs <= voff) above++
      let y = paraTop + voff
      if (above) {
        firstPage = this.lines(segs, rel, 0, above)
        // 표 위 줄이 다음 쪽으로 넘어갔으면 표는 그 줄 아래에서
        y = this.page === startPage ? Math.max(this.y, y) : this.y
      }
      for (const t of pushing) {
        const ty = y + t.outTop
        const flow = t.ft ? flowTableRows(t.ft, ty, this.body, this.slack) : null
        if (!flow) {
          if (t.ft) this.unmeasuredFrom ??= this.page
          // 저장 높이째: 남은 자리에 안 들면 다음 쪽 맨 위
          const h = t.declared + t.outBottom
          if (ty + h > this.body && ty > t.outTop + 100) { this.page++; y = t.outTop + h } else y = ty + h
          firstPage ??= this.page
          lastSplit = false
          continue
        }
        this.checkUnsized(t.ft!, flow, this.page)
        firstPage ??= this.page + flow.rowPage[0]
        if (flow.pages > 0) {
          rows[p.tables.indexOf(t)] = flow.rowPage.map(d => this.page + d)
          flows[p.tables.indexOf(t)] = { flow, base: this.page }
        }
        this.page += flow.pages
        // 한 쪽에 든 표의 바닥은 바깥 아래 여백을 뺀 값이다(flowTableRows)
        y = flow.pages > 0 ? flow.end : flow.end + t.outBottom
        lastSplit = flow.pages > 0
      }
      this.y = y
      below = above
    }
    if (!pushing.length || p.hasText) {
      if (below < segs.length) {
        const pg = this.lines(segs, rel, below, segs.length)
        firstPage ??= pg
      }
    } else if (!lastSplit && nextPlain && segs.length) {
      // 글 없는 앵커 문단의 줄 자리: 한 쪽에 든 표 뒤 글 문단은 앵커 줄 아래에서 시작한다
      const s = segs[segs.length - 1]
      this.y += s.vs + s.sp
    }
    // 뒤 글을 밀지 않는 표는 쪽 수만 늘린다
    for (const [k, t] of p.tables.entries()) {
      if (t.pushes || !t.ft) continue
      const flow = flowTableRows(t.ft, paraTop + t.vertOffset + t.outTop, this.body, this.slack)
      if (flow) this.checkUnsized(t.ft, flow, startPage)
      if (flow && flow.pages > 0) {
        rows[k] = flow.rowPage.map(d => startPage + d)
        this.floatEnd = Math.max(this.floatEnd, startPage + flow.pages)
      }
    }
    if (segs.length) {
      const s = segs[segs.length - 1]
      this.prevEnd = s.v + s.vs + s.sp
    } else this.prevEnd = undefined
    this.prevTable = pushing.length > 0
    return { page: firstPage ?? startPage, rows, flows }
  }

  /** 줄 [from, to) 를 지금 자리부터 쌓고 첫 줄의 쪽을 낸다. 줄 바닥이 본문 바닥을 넘으면 그 줄부터 다음 쪽 */
  private lines(segs: ReflowSeg[], rel: number[], from: number, to: number): number {
    let base = this.y - rel[from], first = this.page
    for (let k = from; k < to; k++) {
      const top = base + rel[k]
      if (top + segs[k].vs > this.body && top > 0) {
        this.page++
        base = -rel[k]
      }
      if (k === from) first = this.page
      this.y = base + rel[k] + segs[k].vs + segs[k].sp
    }
    return first
  }
}
