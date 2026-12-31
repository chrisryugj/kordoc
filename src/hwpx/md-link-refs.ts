/**
 * 마크다운 참조 링크를 글 속 링크로: `[글][라벨]`·`[라벨][]`·`[라벨]` 과 떨어진 정의 줄 `[라벨]: 주소 "제목"`.
 * 생성형 AI 답변이 출처를 이 꼴로 내는데 HWPX 에는 "[글][1]" 글자로 찍히고 주소 줄이 본문 끝에 남았다.
 *
 * 정의로 보는 것은 링크가 될 주소(http·https·mailto·tel·#)뿐이다: "[담당]: 홍길동" 은 CommonMark 로는 화면에서 사라지는 정의지만
 * 공문에서는 본문이다. 아무 데서도 부르지 않은 정의 줄도 지우지 않는다(출처 목록으로 적은 글일 수 있다).
 * 그림 참조 `![글][라벨]` 은 상대 경로와 data: 주소도 받는다: Google Docs 가 내려 주는 마크다운은 그림을 모두 "![][image1]" 과 끝의 정의 줄로 낸다
 */

import { sanitizeHref } from "../utils.js"
import { imageRefUrl } from "../shared/image-ref.js"
import { NESTED_FENCE_RE } from "../shared/md-marks.js"

/** 정의 줄. 각주 정의 `[^1]: …` 는 뺀다 */
const DEF_RE = /^ {0,3}\[(?!\^)([^[\]]+)\]:[ \t]*(<[^<>]*>|[^\s<]\S*)([ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*$/
/** 이스케이프·코드·글 속 링크는 먼저 잡아 건너뛴다. 묶음 1 = 그림 표지, 2 = 글, 3 = 뒤따르는 [라벨] */
const REF_RE = /\\.|(`+)(?!`)|(!?)\[([^[\]]*)\](?:\[([^[\]]*)\]|(?=([(:]))|)/g

/** 라벨은 대소문자와 빈칸 수를 가리지 않는다 */
const labelKey = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase()

export function inlineReferenceLinks(md: string): string {
  if (!md.includes("]:")) return md
  const lines = md.replace(/\r\n?/g, "\n").split("\n")
  const prose = proseLines(lines)

  const defs = new Map<string, { href: string | null; src: string; lines: number[] }>()
  lines.forEach((line, i) => {
    const m = prose[i] ? DEF_RE.exec(line) : null
    if (!m) return
    const key = labelKey(m[1]), src = imageRefUrl(m[2])
    const def = defs.get(key)
    if (def) def.lines.push(i) // 같은 라벨은 처음 정의가 이긴다
    else if (key && src) defs.set(key, { href: sanitizeHref(src)?.replace(/\|/g, "%7C") ?? null, src, lines: [i] }) // "|" 는 표 칸을 가른다
  })
  if (!defs.size) return md
  const isDef = new Set([...defs.values()].flatMap(d => d.lines))

  const used = new Set<string>()
  const out = lines.map((line, i) => {
    if (!prose[i] || isDef.has(i) || !line.includes("[")) return line
    let kept = "", from = 0
    const unpaired = new Set<number>() // 이 줄에서 닫는 짝이 없던 백틱 묶음 길이
    REF_RE.lastIndex = 0
    for (let m = REF_RE.exec(line); m; m = REF_RE.exec(line)) {
      if (m[0][0] === "\\") continue
      if (m[1]) {
        const end = unpaired.has(m[1].length) ? -1 : codeEnd(line, REF_RE.lastIndex, m[1].length)
        if (end < 0) unpaired.add(m[1].length)
        else REF_RE.lastIndex = end
        continue
      }
      const [, , bang, text, label, next] = m
      if (next || !(text.trim() || (bang && label))) continue // "[글](주소)"·"[글]: …" 는 참조가 아니다
      // 그림을 품은 "[![배지](a.png)][라벨]" 의 뒤쪽 [라벨] 만 링크로 만들지 않는다
      if (line[m.index - 1] === "]" && from !== m.index) continue
      const key = labelKey(label || text)
      const def = defs.get(key), dest = def?.href ?? (bang ? def?.src : null)
      if (!dest) continue
      used.add(key)
      // 숫자만 든 "[1]" 은 대괄호째 링크로: 벗기면 "매출 30[1]" 이 "매출 301" 로 찍힌다
      const shown = label === undefined && !bang && /^\d+$/.test(text) ? `&#91;${text}&#93;` : text
      kept += `${line.slice(from, m.index)}${bang}[${shown}](${dest})`
      from = REF_RE.lastIndex
    }
    return from ? kept + line.slice(from) : line
  })
  if (!used.size) return md
  const drop = new Set([...used].flatMap(k => defs.get(k)!.lines))
  return out.filter((_, i) => !drop.has(i)).join("\n")
}

/** 줄마다 마크다운 글인가: 코드 블록과 HTML 표(칸 글은 마크다운이 아니라 글자 그대로다) 안은 아니다 */
export function proseLines(lines: string[]): boolean[] {
  let fence: string | null = null
  let table = 0
  return lines.map(line => {
    if (fence !== null) {
      if (line.replace(/^[ \t>]*/, "").startsWith(fence)) fence = null
      return false
    }
    const open = NESTED_FENCE_RE.exec(line)
    if (open) { fence = open[1]; return false }
    const inTable = table > 0
    const opens = (line.match(/<table[\s>]/gi) ?? []).length
    table = Math.max(0, table + opens - (line.match(/<\/table>/gi) ?? []).length)
    return !inTable && !opens
  })
}

/** from 부터 길이가 꼭 len 인 백틱 묶음의 끝 (없으면 -1) */
function codeEnd(line: string, from: number, len: number): number {
  const ticks = /`+/g
  ticks.lastIndex = from
  for (let m = ticks.exec(line); m; m = ticks.exec(line)) if (m[0].length === len) return ticks.lastIndex
  return -1
}
