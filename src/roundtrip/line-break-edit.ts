/**
 * 강제 줄바꿈(<hp:lineBreak/>)이 든 HWPX 문단의 바뀐 자리만 고치는 splice.
 *
 * 한컴 저장본은 줄바꿈 요소를 hp:t 안에 둔다(<hp:t>앞<hp:lineBreak/>뒤</hp:t>). hp:t 글을 훑으며 줄바꿈 요소는 "\n",
 * 탭·고정폭 빈칸 요소는 " " 한 글자로 읽어 IR 평문과 맞대고, diff 범위를 원문 좌표로 옮긴다. 고치지 않은 줄바꿈·탭·run
 * 은 그대로 남고, 새 글의 "\n" 은 같은 줄바꿈 요소로 쓴다. 맞대지 못하면 null.
 */

import { decodeXmlEntities, escapeXmlText, type ScanParagraph, type SpliceEdit } from "./source-map.js"
import { alignedTextEdits, styleSplice, type InsertStyle, type RawEdit } from "./inline-edit.js"
import { BR_MARK } from "../table/break-marks.js"
import { MATH_MARK } from "../math-span.js"

/** 문단 글 낱자. text[from, to) 가 XML [start, end) 에서 왔다. eq 는 글을 그리는 개체(수식 표지와 그 앞뒤 폭 0 빈칸, 겹친 글자·덧말의 글)이고 값은 네임스페이스 접두 */
export interface TextTok { from: number; to: number; start: number; end: number; eq?: string }

export interface ParaTokens {
  text: string
  toks: TextTok[]
  /** 이 문단의 줄바꿈 요소 표기 */
  br: string
}

/** 문단 hp:t 글을 낱자로 읽는다(줄바꿈 요소 "\n", 탭·빈칸 요소 " ", 엔티티 디코딩, 수식 개체 " MATH_MARK "). 다른 내부 태그가 있으면 null */
export function paraTokens(para: ScanParagraph, xml: string, base = 0): ParaTokens | null {
  const toks: TextTok[] = []
  let text = ""
  let br = ""
  const drawnAt = (k: number): void => {
    for (const e of para.drawn ?? []) if (e.at === k) for (const [ch, start, end] of e.text ? [[e.text, e.start, e.end] as const] : [[" ", e.start, e.start], [MATH_MARK, e.start, e.end], [" ", e.end, e.end]] as const) {
      toks.push({ from: base + text.length, to: base + text.length + ch.length, start, end, eq: e.prefix })
      text += ch
    }
  }
  for (const [k, t] of para.tRanges.entries()) {
    drawnAt(k)
    if (t.selfClosing) continue
    const raw = xml.slice(t.contentStart, t.contentEnd)
    if (!br) {
      // 여는 <hp:t …> 태그의 네임스페이스를 따른다
      const ns = xml.slice(xml.lastIndexOf("<", t.contentStart - 1), t.contentStart).match(/^<([A-Za-z0-9_]+):/)?.[1]
      br = ns ? `<${ns}:lineBreak/>` : "<lineBreak/>"
    }
    for (const m of raw.matchAll(/<(?:[A-Za-z0-9_]+:)?(lineBreak|br|tab|fwSpace|hwSpace|nbSpace)\b[^>]*\/>|&[^;&<]*;|[\s\S]/gu)) {
      let ch = m[0]
      if (m[1]) ch = m[1] === "lineBreak" || m[1] === "br" ? "\n" : " "
      else if (ch === "<" || ch === "&") return null
      else if (ch.startsWith("&")) { ch = decodeXmlEntities(ch); if (ch === m[0]) return null }
      const s = t.contentStart + m.index!
      toks.push({ from: base + text.length, to: base + text.length + ch.length, start: s, end: s + m[0].length })
      text += ch
    }
  }
  drawnAt(para.tRanges.length)
  return { text, toks, br }
}

/** 새 글을 넣을 XML 자리. 수식 앞뒤면 그 빈칸 너머의 글에 넣고, 맞닿은 글이 없으면 수식 밖에 새 글 요소(wrap 접두)를 둔다 */
function insertPlace(toks: TextTok[], at: number): { at: number; wrap?: string } | null {
  let r = toks.findIndex(k => k.from >= at)
  if (r < 0) r = toks.length
  const right = toks[r]?.from === at ? toks[r] : undefined, left = toks[r - 1]?.to === at ? toks[r - 1] : undefined
  if (right && right.eq === undefined) return { at: right.start }
  if (left && left.eq === undefined) return { at: left.end }
  const gap = (k: TextTok | undefined): boolean => !!k && k.eq !== undefined && k.start === k.end
  const before = gap(left) && toks[r - 2]?.to === left!.from ? toks[r - 2] : undefined, after = gap(right) && toks[r + 1]?.from === right!.to ? toks[r + 1] : undefined
  if (before && before.eq === undefined) return { at: before.end }
  if (after && after.eq === undefined) return { at: after.start }
  const near = right ?? left
  return near ? { at: near === right ? near.start : near.end, wrap: near.eq } : null
}

/** 이 문단 글 요소의 네임스페이스 접두 ("hp:") */
export const paraPrefix = (p: ScanParagraph): string => { const ns = p.runPrefix ?? p.tRanges[0]?.prefix ?? "hp"; return ns && `${ns}:` }

/** 새 글에 남은 줄바꿈 표식(markBreaks)을 이 문단의 줄바꿈 요소로 */
export const putBreaks = (s: string, para: ScanParagraph): string => s.replaceAll(BR_MARK, `<${paraPrefix(para)}lineBreak/>`)

/** 문단 글을 강제 줄바꿈으로 나눈 줄. 스캔 글(para.text)은 줄바꿈 요소를 공백으로 편다 */
export const paraLines = (para: ScanParagraph, xml: string): string[] => (paraTokens(para, xml)?.text ?? para.text).split("\n")

/** 글 좌표 편집을 낱자 splice 로: 범위에 든 첫 낱자 자리에 새 글, 나머지 낱자는 지운다. "\n" 은 br 로 쓴다 */
export function tokenSplices(toks: TextTok[], edits: RawEdit[], br: string): SpliceEdit[] | null {
  const out: SpliceEdit[] = []
  for (const e of edits) {
    const rep = escapeXmlText(e.text).replace(/\r?\n/g, br)
    if (e.start === e.end) {
      const p = insertPlace(toks, e.start)
      if (!p) return null
      out.push({ start: p.at, end: p.at, replacement: p.wrap === undefined ? rep : `<${p.wrap}t>${rep}</${p.wrap}t>` })
      continue
    }
    let placed = false
    for (const tk of toks) {
      if (tk.to <= e.start || tk.from >= e.end) continue
      // 엔티티·서로게이트 쌍 중간에 걸린 경계
      if (tk.from < e.start || tk.to > e.end) return null
      // 수식 개체는 지우거나 바꾸지 않고, 그 앞뒤 빈칸은 원문에 없는 글자다
      if (tk.eq !== undefined) { if (tk.end > tk.start) return null; continue }
      const prev = out[out.length - 1]
      if (placed && prev.end === tk.start) prev.end = tk.end
      else out.push({ start: tk.start, end: tk.end, replacement: placed ? "" : rep })
      placed = true
    }
    if (!placed) return null
  }
  return out
}

/** 글을 개체가 그린 글(수식 표지·겹친 글자·덧말) 앞뒤에서 자른 조각. 앞뒤 글에 그 글이 다 있으면 그 사이 글끼리만 맞댄다. 하나라도 없으면 undefined */
export function segsAround(plain: string, drawn: string[]): string[] | undefined {
  const out: string[] = []
  let from = 0
  for (const t of drawn) {
    const at = plain.indexOf(t, from)
    if (at < 0) return undefined
    out.push(plain.slice(from, at), t)
    from = at + t.length
  }
  return [...out, plain.slice(from)]
}

/** 줄바꿈이나 글을 그리는 개체가 든 문단의 바뀐 자리만 고치는 splice. style 을 주면 새 글을 마크다운 서식대로 (minimalTextSplices 와 같다) */
export function lineBreakTextSplices(para: ScanParagraph, xml: string, origNorm: string, newNorm: string, style?: InsertStyle): SpliceEdit[] | null {
  const pt = paraTokens(para, xml)
  if (!pt || !pt.br && !para.drawn) return null
  const drawn = para.drawn?.map(e => e.text?.trim() || MATH_MARK)
  const edits = alignedTextEdits(pt.text, origNorm, newNorm, drawn && segsAround(origNorm, drawn), drawn && segsAround(newNorm, drawn))
  if (!edits || edits.length === 0) return null
  const out: SpliceEdit[] = []
  for (const e of edits) {
    const sp = tokenSplices(pt.toks, [e], pt.br)
    if (!sp) return null
    const styled = style && e.text && e.at !== undefined ? styleSplice(sp[0], e.text, e.at, para, xml, style, pt.br) : null
    out.push(...(styled ?? [sp[0]]), ...sp.slice(1))
  }
  return out
}
