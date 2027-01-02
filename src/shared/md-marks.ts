/** 마크다운 표지 가운데 HWPX 생성과 PDF(renderHtml)가 같은 규칙으로 읽는 것 */

/**
 * "[추진계획](안)"·"[주요 일정](25일·화)" 의 괄호 글인가: 로마자·"#"·"\" 가 없고 "."·"/" 로 시작하지 않으면 주소가 아니라 글이다.
 * 링크로 읽으면 괄호째 사라진다
 */
export const isParenNote = (dest: string): boolean => /^(?![./])[^a-z#\\]+$/i.test(dest)

/**
 * GFM 할 일 항목 "- [ ] 글"·"- [x] 글" 의 표지를 체크 상자 글자로: 파서가 한글 문서의 체크 상자를 내는 글자(☐·☑)와 같다.
 * 한 항목에 대괄호 상자가 또 있으면("- [ ] 예 [ ] 아니오") 서식의 고르기 칸이라 그대로 둔다
 */
export function taskItemText(text: string): string {
  const m = /^\[([ xX])\][ \t]+(?=\S)/.exec(text)
  if (!m || /\[[ \txX√✓v]\](?!\()/i.test(text.slice(m[0].length))) return text
  return `${m[1] === " " ? "☐" : "☑"} ${text.slice(m[0].length)}`
}

/** 문서 첫 줄 "---" 부터 닫는 "---" 까지가 YAML 머리말(첫 줄이 영문 키: 값, 나머지는 키·들여 쓴 줄·목록)이면 그 다음 줄 번호, 아니면 0.
 * 한글 키("일시: …")와, 키 없이 제목(#)·목록·들여 쓴 글뿐인 것은 구분선 사이에 쓴 본문이라 남긴다.
 * 닫는 줄 바로 앞의 빈 줄은 키가 셋 이상일 때만 머리말로 본다("Note: …" 한 줄과 빈 줄은 본문) */
export function frontMatterEnd(lines: string[]): number {
  if (!/^---\s*$/.test(lines[0])) return 0
  let keys = 0
  for (let k = 1; k < lines.length; k++) {
    if (/^(?:---|\.\.\.)\s*$/.test(lines[k])) return k > 1 ? k + 1 : 0
    if (keys > 2 && !lines[k].trim() && /^(?:---|\.\.\.)\s*$/.test(lines[k + 1] ?? "")) continue
    if (!(k === 1 ? /^\w[\w-]*:(?:\s|$)/ : /^(?:\w[\w-]*:(?:\s|$)|\s+\S|-\s)/).test(lines[k])) return 0
    if (/^\w/.test(lines[k])) keys++
  }
  return 0
}

/**
 * 코드 블록을 여는 표지(정규식 본문). 같은 줄 뒤에 백틱이 또 있으면 한 줄 코드다("```npm i``` 를 실행", CommonMark 4.5):
 * 종전엔 그 줄이 사라지고 문서 끝까지 코드 블록이 됐다
 */
const FENCE_SRC = "(`{3,}(?![^`]*`)|~{3,})"
/** 코드 블록 여는 줄: 묶음 1 = 표지, 2 = 언어 */
export const FENCE_RE = new RegExp(`^ {0,3}${FENCE_SRC}(.*)$`)
/** 목록·인용 안에 들여 쓴 코드 블록까지 */
export const NESTED_FENCE_RE = new RegExp(`^[ \\t>]*${FENCE_SRC}`)

/**
 * 구분선 줄: 같은 부호(* - _) 셋 이상이고 부호 사이에는 빈칸만 있다("***"·"* * *"·"- - -", CommonMark 4.1). 네 칸 넘게 들여 쓴 것은 이어지는 글이라 아니다.
 * 부호가 붙은 줄은 들여쓰기를 보지 않는다(종전 규칙)
 */
export const RULE_RE = /^(?:\s*(?:\*{3,}|-{3,}|_{3,})| {0,3}(?:\*(?:[ \t]*\*){2,}|-(?:[ \t]*-){2,}|_(?:[ \t]*_){2,}))\s*$/

/** 인용 줄 첫머리의 표지(겹친 ">" 까지). ">= 90점" 의 ">" 는 부등호다 */
export const QUOTE_RE = /^(?:\s*>(?!=))+ ?/

/** 바로 아래 "---" 가 있어도 제목이 아닌 줄: 정렬 지시·그림·참고(※)·항목 부호로 시작하거나 문장("…다.", "끝.")·날짜("2026. 12. 14.")로 끝나는 줄 */
export const NOT_TITLE_RE = /^(?:<(?:center|right)>|!\[[^\]]*\]\(|[※＊□■○●◎◦ㅇ▪▸⇒☞])|[가-힣\d)\]][.。]$|\d\.\s*\([월화수목금토일]\)$/

export type LineAlign = "center" | "right"

/** 한 줄을 통째로 감싼 정렬 표지 "<center>글</center>"·"<right>글</right>" 를 벗긴다 */
export function splitAlign(text: string): { text: string; align?: LineAlign } {
  const m = /^\s*<(center|right)>([\s\S]*)<\/\1>\s*$/i.exec(text)
  return m ? { text: m[2].trim(), align: m[1].toLowerCase() as LineAlign } : { text }
}
