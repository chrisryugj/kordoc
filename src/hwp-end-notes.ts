/**
 * 구역 끝 미주의 흐름. 렌더(render/page-stories.ts)와 HWP·HWPX 쪽 경계(page-boundary.ts)가 같이 쓴다.
 */

/**
 * 미주의 글 없는 문단에 단 떠 있는 위아래 배치 개체. at: 문단 첫 줄에서 잰 위, h: 바깥 여백과 캡션을 더한 높이. split 이 있으면 옮기지 않고 단 바닥에서
 * 행으로 가르는 표이고, 단 위에서 잰 표 위를 받아 넘어가는 단 수를 준다
 */
export interface EndNoteFloat { at: number; h: number; split?: (top: number) => number }
/** 미주 줄: 저장된 세로·가로 자리, 글 높이, 줄 간격. floats: 문단 첫 줄에 그 문단의 떠 있는 개체 */
export interface EndNoteLine<F extends EndNoteFloat = EndNoteFloat> { v: number; h: number; vs: number; sp: number; floats?: F[] }

/** 줄 자리 [vertpos, horzpos] 가 앞 줄에서 되돌아갔거나 앞 줄과 같다(개체 옆에 나란한 조각은 뺀다): 다음 쪽이나 단에서 이어진 줄이다 */
export const carriedOver = (at: [number, number], prev: [number, number]): boolean => at[0] < prev[0] || (at[0] === prev[0] && at[1] <= prev[1])

/** 자리: 쪽·단·쪽 본문 위에서 잰 세로 */
export interface EndNoteSpot { page: number; col: number; y: number }

/**
 * 첫 미주의 자리: 본문 마지막 줄 바닥(end)에서 구분선 위·아래 간격(gap)만큼 아래. 본문이 끝난 쪽에 각주가 있으면(footed) 다음 쪽 맨 위부터이고 구분선이
 * 없다(한컴 2020 PDF: rhwp table-cell-notes hwp·hwpx, 본문이 쪽 위 1/5 에서 끝나는데 미주 둘은 둘째 쪽 첫 줄. 각주가 없는 textbox-notes 는 본문 바로 아래)
 */
export const endNoteStart = (end: EndNoteSpot, gap: number, footed: boolean): EndNoteSpot => footed ? { page: end.page + 1, col: 0, y: 0 } : { ...end, y: end.y + gap }

/**
 * 미주를 at(쪽·단·세로 자리)부터 차례로 단 바닥까지 줄 단위로 채우고 다음 단, 마지막 단이면 다음 쪽 맨 위로 넘긴다. 마지막 줄이나 개체가 놓인 쪽을
 * 돌려준다. onLine: 줄마다 놓은 자리, onFloat: 단 바닥에 안 들어 다음 단 맨 위로 옮긴 개체의 자리(from: 문단이 놓인 단)
 *
 * 미주 줄 vertpos 는 미주 첫 줄이 0 이고, 단을 넘긴 줄부터는 다음 단 맨 위가 0 이다. 되돌아간 줄도 앞 줄(+간격) 뒤에 놓아 보고 단 바닥을 넘으면
 * 다음 단으로 보낸다. 저장본 31문서의 되돌아간 줄 가운데 610곳이 그렇게 놓여 저장 자리와 같고(한컴 2024 PDF 시험지 해설 14짝은 줄의 99.3% 이상이 세로
 * 4pt 안), 남은 것은 다시 조판하지 않아 자리가 낡은 줄이라 저장 자리 0 을 새 단으로 읽으면 앞 미주에 겹치거나 단이 비었다
 *
 * 문단에 단 떠 있는 개체가 단 바닥에 안 들면 다음 단 맨 위로 옮긴다. 이 단의 뒤 줄은 개체에 밀리지 않고 다음 단 첫 줄은 그 아래에 놓인다
 * (한컴 2024 PDF 시험지 해설: 줄 70860 의 그림 11694 가 오른쪽 단 맨 위, 다음 미주는 그 아래 117pt)
 */
export function flowEndNotes<T, F extends EndNoteFloat>(
  notes: Array<Array<T & EndNoteLine<F>>>, at: EndNoteSpot, nCol: number, body: number, between: number,
  onLine?: (line: T, v: number, page: number, col: number) => void, onFloat?: (float: F, y: number, page: number, col: number, from: number) => void,
): number {
  let { page, col, y } = at, last = page
  /** 다음 단 맨 위를 먼저 차지할 개체의 높이 합 */
  let carry = 0
  const next = (): void => { if (++col >= nCol) { col = 0; page++ } y = carry; carry = 0 }
  notes.forEach((lines, n) => {
    if (n > 0) y += between
    let end = y, base = end - (lines[0]?.v ?? 0)
    lines.forEach((l, i) => {
      if (i > 0 && carriedOver([l.v, l.h], [lines[i - 1].v, lines[i - 1].h])) {
        base = end - l.v
        // 되돌아간 자리가 0 이 아니면 단에서 갈린 표의 나머지 행이 그 단 맨 위에 있다(저장 자리 3155 = 283 + 남은 두 행 1182 + 1407 + 283. 앞 단에는 1511 이 남았다)
        if (l.v > 0 && body - end < 2 * l.vs) { next(); base = 0 }
      }
      let v = base + l.v
      if (v + l.vs > body && v > 0) { next(); base += y - v; v = y }
      onLine?.(l, v, page, col)
      y = v + l.vs
      end = y + l.sp
      last = Math.max(last, page)
      for (const f of l.floats ?? []) {
        if (f.split) { last = Math.max(last, page + Math.floor((col + f.split(v + f.at)) / nCol)); continue }
        if (v + f.at + f.h <= body || f.h > body) continue
        const right = col + 1 < nCol
        onFloat?.(f, carry, right ? page : page + 1, right ? col + 1 : 0, col)
        last = Math.max(last, right ? page : page + 1)
        carry += f.h
      }
    })
  })
  return last
}
