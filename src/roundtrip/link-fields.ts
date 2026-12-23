/**
 * 편집본에 새로 적은 링크 [글](https://…). 문단·칸·새 행·새 문단을 고치는 경로는 모두 글자로 적으므로, 다 적은 뒤 넣은 글 안에서 찾아
 * HWPX 하이퍼링크 필드로 바꾼다. 바꾸지 못한 링크(HWP 5.x, 글 일부에 강조가 든 링크)는 글자로 남고 건너뜀 목록에 적는다.
 */

import { hyperlinkBeginXml, hyperlinkEndXml } from "../hwpx/md-runs.js"
import type { PatchSkip } from "../types.js"
import { unescapeLinkLabel } from "../utils.js"
import { decodeXmlEntities, escapeXmlText, type SpliceEdit } from "./source-map.js"

export const LINK_AS_TEXT = "링크를 하이퍼링크로 만들지 못해 [글](주소) 글자 그대로 넣었습니다"

const HTTP = String.raw`https?:\/\/(?:[^\s()<>"\\]|\\[!-\/:-@\[-\x60{-~]|\([^\s()<>"\\]*\))+`
const MD_LINK = new RegExp(String.raw`\\[^]|(!?)\[((?:\\[^]|[^\[\]\\\n])+)\]\((${HTTP})\)|<a href="(https?:\/\/[^"]*)">([^<]*)<\/a>`, "gi")
const XML_LINK = new RegExp(String.raw`\[([^\[\]<>]+)\]\((${HTTP})\)`, "gi")

const unescapeMd = (s: string): string => unescapeLinkLabel(s.replace(/\\([!-/:-@[-`{-~])/g, "$1"))
const keyOf = (label: string, url: string): string => `[${label}](${url})`

function linksOf(md: string): string[] {
  return [...md.matchAll(MD_LINK)].flatMap(([, bang, label, url, href, text]) =>
    href ? [keyOf(decodeXmlEntities(text), decodeXmlEntities(href))] : label && !bang ? [keyOf(unescapeMd(label), decodeXmlEntities(unescapeMd(url)))] : [])
}

/** 원본에 없던 링크 → 그 수 */
export function newLinks(orig: string, edited: string): Map<string, number> {
  const count = new Map<string, number>()
  if (!/\]\(https?:|<a href="https?:/i.test(edited)) return count
  for (const k of linksOf(edited)) count.set(k, (count.get(k) ?? 0) + 1)
  for (const k of linksOf(orig)) if (count.has(k)) count.set(k, count.get(k)! - 1)
  for (const [k, n] of count) if (n <= 0) count.delete(k)
  return count
}

/** 넣은 글의 at 자리를 감싼 열린 run 의 여는 태그. 글(hp:t) 안이 아니면 null */
function openRun(before: string): { run: string; prefix: string } | null {
  const t = Math.max(before.lastIndexOf(":t>"), before.lastIndexOf(":t "))
  const lt = before.lastIndexOf("<", t)
  if (t < 0 || before[lt + 1] === "/" || before.startsWith("/>", before.indexOf(">", t) - 1)) return null
  const prefix = before.slice(lt + 1, t)
  let depth = 0
  for (let end = lt; end > 0;) {
    const open = before.lastIndexOf(`<${prefix}:run`, end - 1), close = before.lastIndexOf(`</${prefix}:run>`, end - 1)
    if (open < 0) return null
    if (close > open) { depth++; end = close; continue }
    const tag = before.slice(open, before.indexOf(">", open) + 1)
    if (!tag.endsWith("/>") && depth-- === 0) return { run: tag, prefix }
    end = open
  }
  return null
}

/** 넣은 글의 새 링크를 필드로 바꾼 splice 들. 바꾼 링크는 links 에서 뺀다. 필드 id 는 구역마다 다른 자리에서 시작한다 */
export function linkFieldSplices(xml: string, splices: SpliceEdit[], links: Map<string, number>, section: number): SpliceEdit[] {
  let fid = 1_800_000_000 + section * 100_000
  return splices.map(s => {
    if (!links.size || !s.replacement.includes("](http")) return s
    const replacement = s.replacement.replace(XML_LINK, (whole, label: string, url: string, at: number) => {
      const text = decodeXmlEntities(label), href = decodeXmlEntities(url), key = keyOf(text, href), n = links.get(key)
      const open = n ? openRun(xml.slice(Math.max(0, s.start - 100_000), s.start) + s.replacement.slice(0, at)) : null
      if (!n || !open) return whole
      if (n > 1) links.set(key, n - 1)
      else links.delete(key)
      while (xml.includes(`"${fid}"`)) fid++
      const { run, prefix: p } = open, id = fid++
      return `</${p}:t></${p}:run>${run}${hyperlinkBeginXml(id, href)}</${p}:run>${run}<${p}:t>${escapeXmlText(text)}</${p}:t></${p}:run>` +
        `${run}${hyperlinkEndXml(id)}</${p}:run>${run}<${p}:t>`
    })
    return replacement === s.replacement ? s : { ...s, replacement }
  })
}

/** 글자로 남은 새 링크를 건너뜀 목록에 적는다. 아예 들어가지 않은 링크는 그 편집의 사유가 이미 있다 */
export function noteTextLinks(skipped: PatchSkip[], links: Map<string, number>, orig: string, patched: string): void {
  if (!links.size) return
  const shown = newLinks(orig, patched)
  for (const k of links.keys()) if (shown.has(k)) skipped.push({ reasonCode: "LINK_AS_TEXT", reason: LINK_AS_TEXT, after: k.slice(0, 80), partial: true })
}
