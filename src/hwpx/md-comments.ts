/**
 * 마크다운 원고의 HTML 주석 걷기. 주석은 화면·PDF(renderHtml)에 보이지 않는 편집 메모인데 HWPX 본문에는 "<!-- … -->" 글자로 찍혔다
 * (kordoc 이 tableFormat "gfm" 으로 낸 표 관계 표지 `<!-- <table id="t2" … /> -->` 도 같다).
 * 코드 블록·인라인 코드 안과 이스케이프한 "\<!--"(파서가 글자 "<!--" 를 내는 꼴)는 글자라 남긴다. 닫히지 않은 주석도 남긴다:
 * 문서 끝까지 말없이 지우지 않는다. 링크 정의 꼴로 쓴 주석 줄 "[//]: # (메모)"·"[comment]: <> (메모)" 도 걷는다
 */

import { NESTED_FENCE_RE } from "../shared/md-marks.js"

/** 이스케이프 한 자, 백틱 묶음, 주석 여는 표지 */
const TOKEN = /\\.|`+|<!--/g
const COMMENT_DEF = /^ {0,3}\[(?:\/\/|comment|_)\]:[ \t]*(?:#|<>)[ \t]+(?:"[^"]*"|'[^']*'|\(.*\))[ \t]*$/i

export function stripHtmlComments(md: string): string {
  if (!md.includes("<!--") && !/\]:[ \t]*(?:#|<>)[ \t]/.test(md)) return md
  const lines = md.replace(/\r\n?/g, "\n").split("\n")
  const n = lines.length
  // 그 줄부터 처음으로 "-->" 가 든 줄과 처음 빈 줄(없으면 n): 닫히지 않은 주석마다 문서 끝까지 다시 훑지 않는다
  const closeLine = new Int32Array(n + 1).fill(n), blankLine = new Int32Array(n + 1).fill(n)
  for (let k = n - 1; k >= 0; k--) {
    closeLine[k] = lines[k].includes("-->") ? k : closeLine[k + 1]
    blankLine[k] = lines[k].trim() ? blankLine[k + 1] : k
  }

  const out: string[] = []
  let fence: string | null = null
  for (let i = 0; i < n; i++) {
    let line = lines[i]
    if (fence !== null) {
      if (line.replace(/^[ \t>]*/, "").startsWith(fence)) fence = null
      out.push(line)
      continue
    }
    const open = NESTED_FENCE_RE.exec(line)
    if (open) { fence = open[1]; out.push(line); continue }
    if (COMMENT_DEF.test(line)) continue

    const kept: string[] = []
    let tail = "" // 남긴 글의 마지막 글자
    let from = 0
    let lastClose = line.lastIndexOf("-->")
    const unpaired = new Set<number>() // 이 줄에서 닫는 짝이 없던 백틱 묶음 길이
    TOKEN.lastIndex = 0
    for (let m = TOKEN.exec(line); m; m = TOKEN.exec(line)) {
      if (m[0][0] === "\\") continue
      if (m[0][0] === "`") {
        const end = unpaired.has(m[0].length) ? -1 : codeEnd(line, TOKEN.lastIndex, m[0].length)
        if (end < 0) unpaired.add(m[0].length)
        else TOKEN.lastIndex = end
        continue
      }
      const at = m.index
      const empty = /^<!---?>/.exec(line.slice(at, at + 6)) // "<!-->"·"<!--->" 는 그대로 닫힌 빈 주석
      let end = empty ? at + empty[0].length : lastClose >= at + 4 ? line.indexOf("-->", at + 4) + 3 : -1
      let endLine = i
      if (end < 0) {
        const c = closeLine[i + 1]
        // 줄 머리에서 연 주석은 빈 줄을 넘어가고, 글 가운데서 연 주석은 그 문단 안에서만 닫힌다(CommonMark)
        if (c >= n || (line.slice(0, at).trim() && blankLine[i + 1] < c)) continue
        endLine = c
        end = lines[c].indexOf("-->") + 3
      }
      if (at > from) { kept.push(line.slice(from, at)); tail = line[at - 1] }
      if (endLine !== i) {
        i = endLine
        line = lines[i]
        lastClose = line.lastIndexOf("-->")
        unpaired.clear()
      }
      // "가 <!-- 메모 --> 나" 는 빈칸 하나만 남긴다
      if (tail === " " || tail === "\t") while (line[end] === " " || line[end] === "\t") end++
      from = end
      TOKEN.lastIndex = end
    }
    out.push(from ? kept.join("") + line.slice(from) : line)
  }
  return out.join("\n")
}

/** from 부터 길이가 꼭 len 인 백틱 묶음의 끝 (없으면 -1) */
function codeEnd(line: string, from: number, len: number): number {
  const ticks = /`+/g
  ticks.lastIndex = from
  for (let m = ticks.exec(line); m; m = ticks.exec(line)) if (m[0].length === len) return ticks.lastIndex
  return -1
}
