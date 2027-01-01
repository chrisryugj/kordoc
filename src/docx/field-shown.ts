/** DOCX 저장된 표시부가 없는 필드의 화면 글: 지시부(w:instrText)에서 읽는다 */

/** 지시부 조각: 지시부 글(el 은 그 w:instrText) 또는 안에 겹친 필드가 낸 글(el 없음, 이스케이프가 끝난 글) */
export interface FieldPiece { text: string; el?: Element }

/** 겹친 필드 자리와 지운 자리: XML 글에 올 수 없는 글자라 지시부 글과 겹치지 않는다 */
const NESTED = "\x00", CUT = "\x01"
const cut = (m: string): string => CUT.repeat(m.length)

/** 단추 필드의 이름과 첫 인수(매크로 이름·옮겨 갈 자리), 그리고 뒤 공백 */
const BUTTON_HEAD_RE = /^\s*(?:MACROBUTTON|GOTOBUTTON)\s+(?:"[^"]*"|[^\s"]+)\s*/i

/**
 * MACROBUTTON·GOTOBUTTON 이 화면에 보이는 글을 조각마다(지시부 차례). 둘째 인수가 곧 단추 글이고 표시부는 저장되지 않는다
 * (ECMA-376 1부 §17.16.5.34·§17.16.5.23). 수식 편집기가 넣는 번호가 이 꼴이라 괄호와 점은 지시부 글이고 숫자만 겹친 SEQ 필드다:
 * { MACROBUTTON MTPlaceRef \* MERGEFORMAT ({ SEQ MTSec }.{ SEQ MTEqn }) }. 다른 필드면 undefined
 */
export function buttonPieces(pieces: FieldPiece[]): string[] | undefined {
  const code = pieces.map(p => p.el ? p.text : NESTED).join("")
  const head = BUTTON_HEAD_RE.exec(code)?.[0]
  if (head === undefined) return undefined
  const shown = cut(head) + code.slice(head.length).replace(/\\\*\s*[A-Za-z]+\s*/g, cut).replace(/(?<!\s)\s+$/, cut)
  let at = 0
  return pieces.map(p => {
    const from = at
    at += p.el ? p.text.length : 1
    return p.el ? shown.slice(from, at).replaceAll(CUT, "") : shown[from] === NESTED ? p.text : ""
  })
}
