/**
 * /Rotate 쪽 세우기: 엔진은 글과 선을 돌리지 않은 사용자 좌표로 준다. 화면에 똑바로 보이는 가로 표 쪽을 /Rotate 90·180·270 으로 담은 PDF(가로 쪽을
 * 세로 용지로 인쇄했거나 뷰어에서 돌려 저장한 파일)는 그대로 읽으면 낱말마다 문단이 되고, 180 은 표 행이 거꾸로 나왔으며, 270 은 머리 글이 한 칸 밀려
 * 값이 옆 열 이름으로 읽혔다. 보이는 방향으로 글이 서는 쪽만 세운다. 똑바로 쓴 글을 일부러 눕혀 둔 쪽은 종전 좌표가 읽는 방향이다
 */

import type { PdfTextItem } from "./text-line.js"

export interface PageTurn {
  /** 사용자 좌표 → 세운 쪽 좌표(원점 0,0, 위로 증가) */
  matrix: [number, number, number, number, number, number]
  width: number
  height: number
}

/** 쪽을 시계 방향 rotate 도 돌려 보이는 자리로 옮기는 행렬. 돌지 않았거나 세워도 글이 가로로 서지 않으면 null */
export function uprightTurn(items: PdfTextItem[], rotate: number, view: number[], stamps?: ReadonlySet<PdfTextItem>): PageTurn | null {
  const [x1, y1, x2, y2] = view as [number, number, number, number], w = x2 - x1, h = y2 - y1
  const turn: PageTurn | null = rotate === 90 ? { matrix: [0, -1, 1, 0, -y1, x2], width: h, height: w }
    : rotate === 180 ? { matrix: [-1, 0, 0, -1, x2, y2], width: w, height: h }
    : rotate === 270 ? { matrix: [0, 1, -1, 0, y2, -x1], width: h, height: w } : null
  if (!turn) return null
  // 논문 식별자 말고 본문이 없으면 화면에 보이는 방향으로 가로 인용과 세로 도장을 구별한다.
  if (stamps && items.every(it => it.watermark || stamps.has(it) || !it.str?.trim())) return turn
  // 글자 수로 무게를 단다. 왼쪽에서 오른쪽으로 선 글이 돌리기 전보다 많아야 한다
  let before = 0, after = 0
  for (const it of items) {
    if (it.watermark || stamps?.has(it)) continue
    const n = it.str?.trim().length ?? 0, [a, b] = it.transform as [number, number]
    if (!n) continue
    const ta = turn.matrix[0] * a + turn.matrix[2] * b, tb = turn.matrix[1] * a + turn.matrix[3] * b
    if (a > 2 * Math.abs(b)) before += n
    if (ta > 2 * Math.abs(tb)) after += n
  }
  return after > before ? turn : null
}

export function turnedTransform(t: number[], turn: PageTurn): number[] {
  const [a, b, c, d, e, f] = turn.matrix
  return [a * t[0] + c * t[1], b * t[0] + d * t[1], a * t[2] + c * t[3], b * t[2] + d * t[3], a * t[4] + c * t[5] + e, b * t[4] + d * t[5] + f]
}

/** 글 조각을 세운 자리로 옮긴다(제자리) */
export function turnItems(items: PdfTextItem[], turn: PageTurn): void {
  for (const it of items) it.transform = turnedTransform(it.transform, turn)
}

/** 주석 사각형 [x1, y1, x2, y2] 을 세운 자리로 */
export function turnRect(rect: number[], turn: PageTurn): number[] {
  const [a, b, c, d, e, f] = turn.matrix
  return [a * rect[0] + c * rect[1] + e, b * rect[0] + d * rect[1] + f, a * rect[2] + c * rect[3] + e, b * rect[2] + d * rect[3] + f]
}
