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

/** 출력물에 찍은 날짜와 초까지의 시각("○○○ / 기획부 / 2026-07-11 10:21:01"). 문서의 글이 아니고 출력한 사람 이름이나 IP 가 든다 */
export const PRINTED_AT = /\d{4}\s*[-./]\s*\d{1,2}\s*[-./]\s*\d{1,2}\.?\s*\d{1,2}:\d{2}:\d{2}/

/** 꼴이 달라도 같은 줄로 볼 비슷도와 글자 수 (다섯 글자를 잘못 읽은 27자 문구가 0.81) */
const ALIKE = 0.7, LONG = 12

/**
 * OCR 쪽 줄의 글을 그 줄의 가장 흔한 글로 바꾼다. 숫자는 제 쪽 것을 둔다. 띠 하나(머리 또는 바닥)의 줄을 받는다.
 * 1. 꼴이 같고 높이가 같은(near 안) 줄은 같은 줄이다
 * 2. 꼴이 조금 다른 줄은 앞뒤 두 쪽 안의 같은 높이에 똑같은 줄이 양쪽 다 있을 때만 잘못 읽은 것으로 본다. 한쪽에만 있으면 구간마다 바뀌는
 *    머리말("상반기 실적" 뒤의 "하반기 실적")일 수 있다. 여러 쪽에서 똑같이 잘못 읽은 꼴("협약서"를 두 쪽에서 "험약서")은 맞게 읽은 쪽이
 *    네 배 이상일 때만 그렇다. 그보다 잦으면 홀짝 쪽 머리말일 수 있다
 * 3. 출력자 표식끼리는 조금 달라도 쪽과 상관없이 같은 줄이다
 */
export function unifyOcrLines(lines: BandLine[], ocrPages: ReadonlySet<number>, near: number): void {
  const rows: { shape: string; mid: number; lines: BandLine[] }[] = []
  for (const line of lines) {
    if (!ocrPages.has(line.page)) continue
    const shape = lineShape(line.text), row = rows.find(r => r.shape === shape && Math.abs(r.mid - line.mid) <= near)
    if (row) row.lines.push(line); else rows.push({ shape, mid: line.mid, lines: [line] })
  }
  type Row = (typeof rows)[number]
  const pages = (r: Row): number[] => [...new Set(r.lines.map(l => l.page))], printed = (r: Row): boolean => PRINTED_AT.test(r.lines[0].text)
  const beside = (r: Row, page: number): boolean => [-1, 1].every(side => r.lines.some(l => l.page === page + side || l.page === page + side * 2))
  const misread = (row: Row, r: Row): boolean => {
    const at = pages(row)
    return row.shape.length >= LONG && (at.length === 1 || at.length * 4 <= pages(r).length) && at.every(page => beside(r, page))
  }
  rows.sort((a, b) => pages(b).length - pages(a).length)
  for (let i = rows.length - 1; i > 0; i--) {
    const row = rows[i]
    const same = rows.slice(0, i).find(r => Math.abs(r.mid - row.mid) <= near && similarity(r.shape, row.shape) >= ALIKE && ((printed(row) && printed(r)) || misread(row, r)))
    if (same) same.lines.push(...row.lines.splice(0))
  }
  for (const { lines: same } of rows) {
    if (same.length < 2) continue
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
