/** 괄호 빈칸("(전화번호 :        )"·"(전화번호        )"·"(전화:      , 팩스:      )") 읽기: 이름 뒤 빈칸이 값 자리다. 글만 보는 함수라 인식과 두 채우기 경로가
 *  같이 쓴다. 종전엔 쌍점이 이름에 붙은 한 낱말짜리("(전화번호:    )")만 읽었다 */

const WORD = "[가-힣A-Za-z]+", SPACE = "[^\\S\\n]"
/** 쌍점 앞 이름: 낱말 사이에 빈칸·가운뎃점·붙임표가 들 수 있다("전 화 번 호"·"검진기관 기호"·"e-mail") */
const NAME = `${WORD}(?:[ ·ㆍ･・-]+${WORD})*`
/** 쌍점이 있으면 이름이 여럿일 수 있다(쉼표 없이 "(전화번호:     휴대전화번호:     )" 도). 쌍점이 없으면 여는 괄호 바로 뒤 이름 하나와 빈칸뿐이고, 가운뎃점이 든
 *  글은 고르기 표지("( 남 ㆍ 여 )")라 보지 않는다. 줄을 넘지 않는다 */
const BLANK_RE = new RegExp(`[(（](?:${SPACE}*${NAME}${SPACE}*[:：]${SPACE}*(?:(?:[,，]${SPACE}*)?${NAME}${SPACE}*[:：]${SPACE}*)*|${WORD}(?: +${WORD})*${SPACE}+)[)）]`, "g")
const ITEM_RE = new RegExp(`(${NAME})(${SPACE}*[:：]|(?=${SPACE}))(${SPACE}*)`, "g")
/** 쌍점 없는 "(서명 )"·"(서명 또는 인 )" 은 날인 표시다 (빈칸을 뺀 이름) */
const SEAL_NAME_RE = /^(?:인|직인|서명|날인)(?:(?:또는|및)(?:인|직인|서명|날인))?$/

/** 괄호 빈칸 안 이름 하나와 값 자리 [at, end). colon 은 인쇄된 쌍점(없으면 ""), tight 는 쉼표 없이 다음 이름이 이어지는 자리 */
export interface BlankItem { name: string; colon: string; at: number; end: number; tight: boolean }
/** 괄호 빈칸 하나: 여는 괄호부터 닫는 괄호 뒤까지 [start, end) */
export interface ParenBlank { start: number; end: number; items: BlankItem[] }

/** 글에 든 괄호 빈칸 (나온 차례) */
export function parenBlanks(text: string): ParenBlank[] {
  const out: ParenBlank[] = []
  if (!/[(（]/.test(text)) return out
  for (const m of text.matchAll(BLANK_RE)) {
    const items: BlankItem[] = [], last = m[0].length - 1
    for (const i of m[0].matchAll(ITEM_RE)) {
      const colon = i[2].trim(), end = i.index + i[0].length
      if (!colon && SEAL_NAME_RE.test(i[1].replace(/\s/g, ""))) continue
      items.push({ name: i[1], colon, at: m.index + end - i[3].length, end: m.index + end, tight: end < last && !/[,，]/.test(m[0][end]) })
    }
    if (items.length) out.push({ start: m.index, end: m.index + m[0].length, items })
  }
  return out
}

/** 글에 든 괄호 빈칸의 이름들 */
export const blankNames = (text: string): string[] => parenBlanks(text).flatMap(b => b.items.map(i => i.name))

/** 값 자리 [at, end) 를 바꿀 글. 전각 쌍점은 제 폭에 빈칸이 있어 바로 적는다 */
export const blankFill = (item: BlankItem, value: string): string => (item.colon === "：" ? "" : " ") + value + (item.tight ? " " : "")

/** 괄호 빈칸을 뺀 글("주소⏎(전화번호 :   )" → "주소"). 괄호 빈칸이 없으면 받은 글 그대로다 */
export function withoutParenBlanks(text: string): string {
  let out = "", from = 0
  for (const b of parenBlanks(text)) { out += text.slice(from, b.start); from = b.end }
  return from ? (out + text.slice(from)).trim() : text
}

/** 괄호 빈칸뿐인 글인가: 이름표가 아니라 값 자리다 */
export const isBlankOnly = (text: string): boolean => /[(（]/.test(text) && /^[\s,，·ㆍ/]*$/.test(withoutParenBlanks(text))

/** 자리(오름차순으로 물을 것)가 괄호 빈칸 안인가 */
export function insideBlank(text: string): (at: number) => boolean {
  const blanks = parenBlanks(text)
  let k = 0
  return at => {
    while (k < blanks.length && blanks[k].end <= at) k++
    return k < blanks.length && blanks[k].start < at
  }
}

/** 한 줄 글 뒤에 괄호 빈칸이 딸린 글에서 그 글 [lead, start) 과, 괄호 앞까지의 빈칸 [start, end)(다음 줄이면 줄 끝까지. beside 는 같은 줄인가). 그런 글이 아니면 undefined */
export function beforeBlank(text: string): { lead: number; start: number; end: number; beside: boolean } | undefined {
  const at = parenBlanks(text)[0]?.start, own = at === undefined ? "" : text.slice(0, at).trim()
  if (at === undefined || !own || own.includes("\n") || own !== withoutParenBlanks(text)) return undefined
  const lead = text.search(/\S/), start = lead + own.length, line = text.indexOf("\n", start), beside = line === -1 || at < line
  return { lead, start, end: beside ? at : line, beside }
}

/** 글 폭(빈칸 한 칸 = 1, 한글 = 2) */
export const textWidth = (s: string): number => [...s].reduce((w, c) => w + (c.codePointAt(0)! > 0x10ff ? 2 : 1), 0)

/** 넓은 빈칸 [start, end) 앞쪽에 한 칸 띄워 값을 적는 치환. 적은 폭만큼만 바꿔 뒤 글의 자리를 지킨다(빈칸이 모자라면 통째로 바꾼다) */
export function fillGap(text: string, start: number, end: number, value: string): { start: number; end: number; replacement: string } {
  const gap = text.slice(start, end), used = textWidth(value) + 1, room = gap.length > used && !/[^ ]/.test(gap)
  return { start, end: room ? start + used : end, replacement: " " + value + (room ? "" : " ") }
}
