/** 마크다운 그림 참조 `![alt](대상)` 읽기 — HWPX 생성기와 그림 파일 읽기(--image-dir)가 같은 꼴을 본다 */

/**
 * 잡기 묶음 1 = alt, 2 = 대상. 대상은 괄호 한 겹까지 짝을 맞춘다("사진(1).png"): 종전 꼴은 "사진(1" 에서 끊거나 통째로 놓쳤다.
 * alt 는 [ 를, 대상은 짝 없는 ( 를 품지 않는다: "![a](" 4만 번 한 줄에 15초가 걸리던 것을 막는 꼴이다
 */
export const MD_IMAGE_REF_RE = /!\[([^[\]\n]*)\]\(([^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)/g

/** 대상에서 주소만: 뒤에 붙은 제목 글(` "설명"`)과 꺾쇠(<사진 2.png>)를 뗀다 */
export function imageRefUrl(dest: string): string {
  const d = dest.trim()
  const t = /^(\S[^"']*?)[ \t](?:"[^"]*"|'[^']*')$/.exec(d)
  return (t ? t[1].trim() : d).replace(/^<(.*)>$/, "$1")
}
