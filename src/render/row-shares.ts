/**
 * 칸 나눔 표가 쪽을 넘을 때 행이 실제로 차지하는 높이. 그리기 쪽 계획(table-pages planRows)과 다시 짜기(reflow-tables splitTableRows)가 함께 쓴다.
 * 병합 칸은 저장 높이를 걸친 행들이 실제로 차지한 높이만큼 쓰고, 남은 높이는 다음 행과 다음 쪽으로 넘어간다
 */
import { cellContentExtent, minRowHeight, type CellModel } from "./para-model.js"
import { maxOf } from "./layout.js"

/** 글이 다 든 채 쪽 바닥에서 갈린 행의 남은 높이를 다음 쪽 조각으로 넘기는 최소값: 10pt 한 줄 + 칸 위아래 여백 141 */
export const ROW_CARRY_MIN = 1282

/** 칸 나눔 표 조각이 내려갈 수 있는 맨 아래와 바깥 아래 여백 사이에 비우는 높이. 가장 낮은 행보다 1 크다: 칸 높이 고정(noAdjust) 표는 2, 그 밖은 101 */
export const cutSpare = (tbl: Element): number => minRowHeight(tbl) + 1

/**
 * 여러 행 칸의 줄을 쪽마다 나눈 첫 줄 번호(rooms 와 같은 길이). 줄은 제 바닥 + 칸 아래 여백까지 그 쪽에 남은 높이(rooms) 안에 들면 그 쪽이다. 한 행 칸 줄과 같다
 * (칸 나눔 표가 쪽을 넘는 633개 문서에서 갈라 저장한 여러 행 칸 218개 가운데 206개의 첫 쪽 줄 수가 이 판정과 같다)
 */
export function spanLineStarts(c: CellModel, lines: ReadonlyArray<{ top: number; bottom: number }>, rooms: readonly number[]): number[] {
  const out: number[] = []
  let i = 0
  for (const room of rooms) {
    out.push(i)
    const from = i, base = i === 0 ? 0 : lines[i]?.top ?? 0
    while (i < lines.length && c.marginT + lines[i].bottom - base + c.marginB <= room) i++
    // 한 쪽보다 큰 줄(글자처럼 놓은 그림)도 이어진 쪽마다 한 줄은 놓는다. 그러지 않으면 남은 글이 줄지 않아 쪽이 끝없이 늘어난다
    if (i === from && from < lines.length && out.length > 1) i++
  }
  return out
}

export interface RowShares {
  /** 행 r 로 들어간다. prev 는 앞 행이 실제로 차지한 높이(쪽마다 조각의 합) */
  enter(r: number, prev: number): void
  /** 이 행 위에서 칸 c 가 실제로 차지한 높이 */
  used(c: CellModel): number
  /** 이 행에서 끝나는 여러 행 칸 */
  ending(): CellModel[]
  /** 이 행에 걸친 칸에 남은 저장 높이의 최댓값에서 앞 조각 합(drawn)을 뺀 값. last 면 이 행에서 끝나는 칸만(아래 행에 걸친 칸의 나머지는 그 행들 몫) */
  left(drawn: number, last?: boolean): number
  /**
   * 이 행을 다음 쪽으로 넘길 때 앞 쪽 마지막 행이 늘어나는 높이(남은 자리 room 까지). 앞 행에서 이 행까지 걸친 병합 칸의 저장 높이가 남아 있으면
   * 칸 틀이 맨 아래까지 내려간다(칸 나눔 표의 한컴 PDF: 행 사이에서 갈린 쪽 가운데 늘어난 쪽은 거의 다 이 경우이고, 남은 높이가 없는 병합 칸은 늘어나지 않는다)
   */
  stretch(room: number): number
  /**
   * 이 행의 높이. 병합 칸이 끝나는 행은 그 칸 저장 높이에서 위 행들이 실제로 차지한 높이를 뺀 만큼 선다. 앞 쪽 바닥에서 행이 늘었으면(stretch) 그만큼 줄고,
   * 갈린 행의 남은 높이를 버렸으면 그만큼 자란다(rhwp issue5679 10857 한컴 2020 PDF 8·9쪽: 여섯 행 병합 칸 21904 가 8쪽 바닥에서 281 늘고 9쪽 끝 행은
   * 3289 가 아니라 3001. rhwp task2146 21761835 한컴 2020 PDF 1·2쪽: 1쪽 바닥에서 836 을 버린 뒤 병합 칸이 끝나는 280 행이 1116, 일곱 행 병합 칸 50353 의 끝 행
   * 7002 가 10367). 병합 칸 글이 쪽에서 갈렸으면 이 쪽 글(textLeft)이 다 들어야 한다(18095317 한컴 PDF 9쪽: 두 행 병합 칸 28줄 가운데 27줄이 이 쪽, 끝 행 26833 이
   * 26878). 행 높이 합이 그대로여도 앞 쪽에서 시작한(cut) 병합 칸의 글은 이 쪽에 다 들어야 한다(rhwp task2287 교육과정 지도 한컴 2022 PDF 49·50쪽: 두 행 병합 칸
   * 세 줄 가운데 두 줄이 50쪽. 남은 저장 높이 1450 만 세워 둘째 줄이 다음 행 글과 겹쳤다). 남은 높이가 없어도 칸 위아래 여백만큼은 선다(rhwp issue10187 pps
   * 한컴 2024 PDF 36·37쪽: 한 행 칸 없이 병합 칸만 끝나는 565 행이 37쪽 맨 위에 288)
   */
  height(textLeft: (c: CellModel) => number, cut: (c: CellModel) => boolean): number
}

export function rowShares(cells: CellModel[], byRow: CellModel[][], rowH: number[]): RowShares {
  const above = [0], rowY = [0]
  for (const h of rowH) rowY.push(rowY[rowY.length - 1] + h)
  /** 지금 행과 거기 걸친 칸. 행마다 그 행에서 끝나는 여러 행 칸은 처음 쓸 때 한 번만 만든다 */
  let r = 0, over: CellModel[] = [], ends: CellModel[][] | undefined
  const used = (c: CellModel): number => above[r] - above[c.ra]
  const ending = (): CellModel[] => {
    if (!ends) {
      ends = rowH.map(() => [])
      for (const c of cells) if (c.rs > 1 && c.ra + c.rs - 1 < rowH.length) ends[c.ra + c.rs - 1].push(c)
    }
    return ends[r]
  }
  return {
    used, ending,
    enter(row, prev) {
      r = row
      if (row > 0) above.push(above[row - 1] + prev)
      over = [...over.filter(c => c.ra + c.rs > row), ...byRow[row]]
    },
    left: (drawn, last = false) => maxOf((last ? over.filter(c => c.ra + c.rs - 1 === r) : over).map(c => c.h - used(c)), 0) - drawn,
    stretch(room) {
      const grow = Math.max(0, Math.min(room, maxOf(over.filter(c => c.ra < r).map(c => c.h - used(c)), 0)))
      above[r] += grow
      return grow
    },
    height(textLeft, cut) {
      const spanned = ending()
      if (!spanned.some(c => Math.abs(used(c) - rowY[r] + rowY[c.ra]) > 1)) return maxOf(spanned.filter(cut).map(textLeft), rowH[r])
      return Math.max(
        maxOf(byRow[r].filter(c => c.rs === 1).map(c => Math.max(c.h, cellContentExtent(c) + c.marginT + c.marginB)), 0),
        maxOf(spanned.map(c => Math.max(c.marginT + c.marginB, c.h - used(c), textLeft(c))), 0),
      )
    },
  }
}
