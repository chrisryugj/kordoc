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
