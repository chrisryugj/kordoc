/**
 * 문서 하나의 본문 글자 예산: 형식 공통(ODT·PPTX·DOCX). 결과 글은 글자마다 50~95바이트의 RSS 를 쓴다(XML 문자열·DOM·IR·마크다운 사본):
 * 100MB 압축 해제 상한 안의 글 한 조각 3,200만 자가 1.7~3GB 였다. 상한 1,600만 자 = 코퍼스에서 가장 긴 문서(HWP 마크다운 246만 자,
 * PPTX·DOCX 는 11만 자)의 6배 남짓. 시트 표 글·메모 글 예산과 같은 값. 넘으면 문서를 실패로 낸다(ODT 와 같다)
 */
import { KordocError } from "./utils.js"
import type { IRBlock } from "./types.js"

export const MAX_DOC_TEXT = 16 * 1024 * 1024

export interface TextBudget {
  format: string
  used: number
}

export const textBudget = (format: string): TextBudget => ({ format, used: 0 })

/** 글 n 자를 센다. 상한을 넘으면 KordocError */
export function spendText(budget: TextBudget, n: number): void {
  budget.used += n
  if (budget.used > MAX_DOC_TEXT) throw new KordocError(`${budget.format} 본문 글자 수 크기 초과 (최대 ${MAX_DOC_TEXT.toLocaleString("en-US")}자)`)
}

/** XML 의 글 조각(localName "t": a:t·w:t·m:t …) 글자 수: 글을 문자열로 다루기 전에 원문 크기로 예산을 잰다.
 *  refs 는 요소마다 더할 글자 수(DOCX 각주 참조처럼 다른 곳의 글을 끌어오는 요소).
 *  mc:Fallback 은 세지 않는다: DOCX·PPTX 파서는 mc:AlternateContent 의 Choice 쪽만 읽는데, 글상자를 Choice·Fallback 에 두 번 담은
 *  문서가 실제 글의 두 배로 세여 상한의 절반에서 실패했다 */
export function xmlTextLength(root: Node, refs?: (el: Element) => number): number {
  let n = 0
  const stack: Node[] = [root]
  while (stack.length) {
    const node = stack.pop()!
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType !== 1) continue
      const el = c as Element
      const name = el.localName ?? el.tagName.replace(/^[^:]+:/, "")
      if (name === "Fallback") continue
      if (name === "t") n += el.textContent?.length ?? 0
      else {
        if (refs) n += refs(el)
        stack.push(el)
      }
    }
  }
  return n
}

/** 블록 글 글자 수 (하위 목록·표 칸 글·표 캡션까지). 표 칸은 빈 칸도 한 자로 센다: 거의 빈 큰 표를 참조마다 다시 내면 글자 없이도 결과가 분다 */
export function blockTextLength(b: IRBlock): number {
  let n = (b.text?.length ?? 0) + (b.table?.caption?.length ?? 0)
  for (const c of b.children ?? []) n += blockTextLength(c)
  for (const row of b.table?.cells ?? []) for (const cell of row) n += (cell?.text?.length ?? 0) + 1
  return n
}
