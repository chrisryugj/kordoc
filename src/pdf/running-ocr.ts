/**
 * 스캔 쪽 머리·바닥 띠 글의 OCR 변형을 한 글로 모은다 (header-footer.ts removeHeaderFooterBlocks 의 앞 단계).
 * 쪽마다 같은 보안 문구가 "처벌받을 수"·"처벌받을수"·"저벌받을 수" 로 읽히면 글 비교로는 서로 다른 줄이라 그 쪽들만 본문에 남았다 (#500)
 */

import { similarity } from "../diff/text-diff.js"

export interface BandLine { page: number; text: string; mid: number }

/** 띄어쓰기·문장부호를 빼고 숫자를 "#" 로 바꾼 꼴. 글자가 없는 쪽 번호("- 4 -"·"-4 -")는 줄표까지 본다 */
export function lineShape(text: string): string {
  const t = text.replace(/\s+/g, "").replace(/\d+/g, "#")
  return /\p{L}/u.test(t) ? t.replace(/[^\p{L}#]/gu, "") : t
}

/** 꼴이 달라도 같은 줄로 볼 비슷도와 글자 수 (다섯 글자를 잘못 읽은 27자 문구가 0.81) */
const ALIKE = 0.7, LONG = 12

/**
 * OCR 쪽 줄의 글을 그 줄의 가장 흔한 글로 바꾼다. 숫자는 제 쪽 것을 둔다. 띠 하나(머리 또는 바닥)의 줄을 받는다.
 * 1. 꼴이 같고 높이가 같은(near 안) 줄은 같은 줄이다
 * 2. 꼴이 조금 다른 줄은 앞뒤 두 쪽 안의 같은 높이에 똑같은 줄이 양쪽 다 있을 때만 잘못 읽은 것으로 본다. 한쪽에만 있으면 구간마다 바뀌는
 *    머리말("상반기 실적" 뒤의 "하반기 실적")일 수 있다
 */
export function unifyOcrLines(lines: BandLine[], ocrPages: ReadonlySet<number>, near: number): void {
  const rows: { shape: string; mid: number; lines: BandLine[] }[] = []
  for (const line of lines) {
    if (!ocrPages.has(line.page)) continue
    const shape = lineShape(line.text), row = rows.find(r => r.shape === shape && Math.abs(r.mid - line.mid) <= near)
    if (row) row.lines.push(line); else rows.push({ shape, mid: line.mid, lines: [line] })
  }
  const shared = rows.filter(r => new Set(r.lines.map(l => l.page)).size > 1)
  for (const row of rows) {
    if (shared.includes(row) || row.shape.length < LONG) continue
    const [{ page }] = row.lines, beside = (r: typeof row, side: number) => r.lines.some(l => l.page === page + side || l.page === page + side * 2)
    const same = shared.find(r => Math.abs(r.mid - row.mid) <= near && beside(r, -1) && beside(r, 1) && similarity(r.shape, row.shape) >= ALIKE)
    if (same) same.lines.push(...row.lines.splice(0))
  }
  for (const { lines: same } of shared) {
    const forms = new Map<string, BandLine[]>()
    for (const l of same) { const form = l.text.replace(/\d+/g, "#"); forms.set(form, [...(forms.get(form) ?? []), l]) }
    const [[form, [model]]] = [...forms].sort((a, b) => b[1].length - a[1].length), text = model.text, slots = form.split("#").length - 1
    for (const l of same) {
      const own = l.text.match(/\d+/g) ?? []
      let k = 0
      l.text = own.length === slots ? form.replace(/#/g, () => own[k++]) : text
    }
  }
}
