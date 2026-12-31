/** 마크다운 그림 참조 `![alt](대상)` 읽기: HWPX 생성기와 그림 파일 읽기(--image-dir)가 같은 꼴을 본다 */

import { unescapeHtml } from "../utils.js"

/**
 * 잡기 묶음 1 = alt, 2 = 대상. 대상은 괄호 한 겹까지 짝을 맞춘다("사진(1).png"): 종전 꼴은 "사진(1" 에서 끊거나 통째로 놓쳤다.
 * alt 는 [ 를, 대상은 짝 없는 ( 를 품지 않는다: "![a](" 4만 번 한 줄에 15초가 걸리던 것을 막는 꼴이다
 */
export const MD_IMAGE_REF_RE = /!\[([^[\]\n]*)\]\(([^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)/g

/** 코드 구간의 정규식 본문. 백틱을 품은 코드는 두 개로 감싼다(`` `a` ``) */
export const CODE_SPAN_SRC = "(?<!`)``(?!`)[^`]+(?:`[^`]+)*``(?!`)|`[^`]+`"
/** 이스케이프("\\`"·"\\!")와 코드 구간을 먼저 잡는다: 그 안의 "![alt](대상)" 은 그림이 아니라 글자다 */
const IMAGE_OUTSIDE_CODE_RE = new RegExp("\\\\[!-/:-@[-`{-~]|" + CODE_SPAN_SRC + "|" + MD_IMAGE_REF_RE.source, "g")

/** 문단·칸 글의 그림 참조를 바꾼다. 코드 예문 속 참조는 그대로 둔다 */
export function replaceImageRefs(text: string, to: (alt: string, dest: string) => string): string {
  return text.includes("![") ? text.replace(IMAGE_OUTSIDE_CODE_RE, (m, alt: string | undefined, dest: string) => alt === undefined ? m : to(alt, dest)) : text
}

/** 대상에서 주소만: 뒤에 붙은 제목 글(` "설명"`)과 꺾쇠(<사진 2.png>)를 뗀다 */
export function imageRefUrl(dest: string): string {
  const d = dest.trim()
  const t = /^(\S[^"']*?)[ \t](?:"[^"]*"|'[^']*')$/.exec(d)
  return (t ? t[1].trim() : d).replace(/^<(.*)>$/, "$1")
}

/** 원고가 가리키는 그림 주소 모두: 마크다운 참조와 HTML 표 칸의 <img src>(병합 칸이 있는 표는 kordoc 이 HTML 로 낸다) */
export function imageRefUrls(markdown: string): string[] {
  const urls = Array.from(markdown.matchAll(MD_IMAGE_REF_RE), m => imageRefUrl(m[2]))
  for (const [tag] of markdown.matchAll(/<img\s[^<>]*>/gi)) {
    const src = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)
    urls.push(unescapeHtml(src?.[1] ?? src?.[2] ?? ""))
  }
  return urls.filter(Boolean)
}
