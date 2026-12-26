/**
 * 위·아래첨자 표지 — 파서가 첨자 글을 인라인 HTML `<sup>`·`<sub>` 로 감싸 IR 글에 넣는다(밑줄 `<u>` 와 같은 방식,
 * GFM 에 첨자 문법이 없다). 평문으로 펴면 "10⁴ m²" 가 "104 m2", "x_i" 가 "xi" 로 값이 바뀐다.
 * HWPX·HWP5·DOCX 는 글자 모양 속성, PDF 는 기준선·글자 크기로 판정한다.
 */

import type { IRBlock } from "./types.js"

export type ScriptKind = "sup" | "sub"

/** 원문 글자 가운데 파서가 넣는 표지(<u>·<sup>·<sub>)와 같은 꼴의 `<` */
const LITERAL_TAG = /<(?=\/?(?:u|sup|sub)>)/g

/**
 * IR 글 규약: 원문 글자 "<sub>"·"</sup>"·"<u>" 의 `<` 는 `\<` 로 담는다(리터럴 `$` → `\$` 와 같은 규약, escapeLiteralDollar).
 * 파서가 넣는 첨자·밑줄 표지와 같은 꼴이면 첨자 끔(stripScriptTags)·평문(plainScripts)·태그 정리(tidyScriptTags)가 원문 글자까지
 * 걷거나 고쳤다(#122 "Close it with </sup> please." → "Close it with  please."). `\<` 는 CommonMark 이스케이프라 렌더는 `<` 그대로
 */
export function escapeLiteralTags(text: string): string {
  return text.includes("<") ? text.replace(LITERAL_TAG, "\\<") : text
}

/** 첨자 글을 태그로 감싼다 — 앞뒤 공백은 태그 밖으로, 공백뿐이면 그대로 */
export function wrapScript(text: string, kind: ScriptKind | null | undefined): string {
  if (!kind) return text
  // trim 은 정규식 \s 와 같은 글자를 걷는다. 종전 /^(\s*)([\s\S]*?)(\s*)$/ 는 가운데 긴 빈칸에서 제곱으로 되짚었다
  const body = text.trim()
  if (!body) return text
  const lead = text.length - text.trimStart().length, tail = text.length - text.trimEnd().length
  return `${text.slice(0, lead)}<${kind}>${body}</${kind}>${text.slice(text.length - tail)}`
}

/** 닫는 첨자 태그 바로 앞 빈칸을 태그 뒤로. 정규식 /(\s+)<\/(sup|sub)>/g 와 같은 결과를, 긴 빈칸에서 되짚지 않고 */
function moveSpaceAfterClose(text: string): string {
  const close = /<\/su[bp]>/g
  let out = "", prev = 0
  for (let m; (m = close.exec(text)); ) {
    let j = m.index
    while (j > prev && /\s/.test(text[j - 1])) j--
    out += text.slice(prev, j) + m[0] + text.slice(j, m.index)
    prev = m.index + m[0].length
  }
  return out + text.slice(prev)
}

/** 조각마다 감싼 태그 정리 — 이웃한 같은 태그를 합치고, 태그 안 앞뒤 공백을 밖으로 내고, 빈 태그를 지운다 */
export function tidyScriptTags(text: string): string {
  if (!text.includes("<su")) return text
  // 이스케이프된 \< 는 원문 글자 (escapeLiteralTags)
  return moveSpaceAfterClose(text
    .replace(/(?<!\\)<\/(sup|sub)><\1>/g, "")
    .replace(/(?<!\\)<(sup|sub)>(\s+)/g, "$2<$1>"))
    .replace(/(?<!\\)<(sup|sub)><\/\1>/g, "")
}

/**
 * 평문(`plain`) 표기 — 태그를 걷되 값이 바뀌지 않게 `^`·`_` 로: "10^4"·"m^2"·"H_2O"·"x^(n+1)".
 * 글자·숫자(와 앞 부호)만이거나 주석 기호뿐이면 괄호 없이, 그 밖은 괄호로 묶는다.
 */
export function plainScripts(md: string): string {
  if (!md.includes("<su")) return md
  // 안쪽 글에 꺾쇠가 있어도 짝을 찾는다("<sup><시행령 제2조></sup>")
  return md.replace(/(?<!\\)<(sup|sub)>([^<\n]*(?:<(?!\/?su[pb]>)[^<\n]*)*)<\/\1>/g, (_, kind: string, body: string) => {
    const mark = kind === "sup" ? "^" : "_"
    return /^(?:[+\-−]?[\p{L}\p{N}]+|[*∗†‡§¶]+)$/u.test(body) ? mark + body : `${mark}(${body})`
  })
}

/** 파서가 넣은 첨자 표지 — 이스케이프된 \< 는 원문 글자 (escapeLiteralTags) */
const TAG_RE = /(?<!\\)<\/?su[bp]>/g
/**
 * 걷으면 이웃한 수의 값이 달라지는 첨자: 숫자 바로 뒤의 숫자("국비 1,172<sup>50%</sup>" → "1,17250%", "10<sup>4</sup>" → "104")와
 * 음수 지수("10<sup>-3</sup>" → "10-3"), 숫자 바로 앞에서 숫자로 끝난 첨자("(<sup>’27</sup>1,889억원)" → "(’271,889억원)")
 */
const NUMBER_SCRIPT = /(?<=\d)<(su[bp])>(?=[-−–]?\d)[^<\n]*<\/\1>|(?<!\\)<(su[bp])>[^<\n]*\d<\/\2>(?=\d)/g

/**
 * 첨자 표기를 끈 결과(`scriptTags: false`, PDF·이미지 기본) — 마크다운·쪽별 마크다운·개요(outline)·IR 글(문단·span·각주·목록·표 칸·캡션)에서
 * 태그만 걷는다. 파이프라인은 그대로 돌고 끝에서 걷으므로 글자 순서는 첨자 판정 전과 같다. keepNumbers 면 걷었을 때 수의 값이 달라지는
 * 첨자(NUMBER_SCRIPT)만 남긴다(PDF 기본)
 */
export function stripScriptTags<T extends { markdown?: string; blocks?: IRBlock[]; pages?: Array<{ markdown: string }>; outline?: Array<{ text: string }> }>(r: T, keepNumbers = false): T {
  const plain = (t: string) => t.replace(TAG_RE, "")
  const s = (t: string) => {
    if (!t.includes("<su")) return t
    if (!keepNumbers) return plain(t)
    let out = "", from = 0
    for (const m of t.matchAll(NUMBER_SCRIPT)) {
      out += plain(t.slice(from, m.index)) + m[0]
      from = m.index + m[0].length
    }
    return out + plain(t.slice(from))
  }
  const walk = (bs: IRBlock[] | undefined): void => {
    for (const b of bs ?? []) {
      if (b.text) b.text = s(b.text)
      if (b.footnoteText) b.footnoteText = s(b.footnoteText)
      for (const sp of b.spans ?? []) sp.text = s(sp.text)
      walk(b.children)
      walk(b.footnoteBlocks)
      if (b.table) {
        if (b.table.caption) b.table.caption = s(b.table.caption)
        walk(b.table.captionBlocks)
        for (const row of b.table.cells) for (const c of row) { c.text = s(c.text); walk(c.blocks) }
      }
    }
  }
  walk(r.blocks)
  if (r.markdown) r.markdown = s(r.markdown)
  for (const p of r.pages ?? []) p.markdown = s(p.markdown)
  for (const o of r.outline ?? []) o.text = s(o.text)
  return r
}
