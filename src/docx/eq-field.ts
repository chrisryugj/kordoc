/**
 * DOCX EQ 필드(ECMA-376 4부 §14.10.4.6): 식을 지시부에 적고 표시부는 저장하지 않는 옛 수식이자, Word 의 "원 문자"·"윗주"가 넣는 필드다.
 * 분수·근호·적분·배열이 들면 LaTeX 수식으로, 나머지(원 문자·겹친 글자·윗주·괄호·목록)는 글로 낸다
 */
import { literalLatex, mapDelim, NARY_MAP } from "./equation.js"

/** 글이거나, 스위치 하나(\f·\o…)와 그 하위 스위치·인수. 인수는 조각을 이은 것이다 */
type Item = string | { op: string; subs: Map<string, string>; args: Item[][] }

/** 이보다 길거나 깊은 식은 읽지 않는다 */
const MAX_EQ_LENGTH = 4_000
const MAX_EQ_DEPTH = 16

/** 글자를 그대로 인수로 받는 하위 스위치("\bc \{") */
const CHAR_SWITCHES = new Set(["bc", "lc", "rc", "fc", "vc"])
const OPS = new Set(["a", "b", "d", "f", "i", "l", "o", "r", "s", "x"])
/** 배열 열 수 상한 */
const MAX_COLUMNS = 64

/** 지시부("EQ …")를 읽는다. EQ 가 아니면 undefined, 읽지 못하는 식은 null */
function parseEq(instr: string): Item[] | null | undefined {
  const head = /^\s*EQ(?![A-Za-z])\s*/i.exec(instr)
  if (!head) return undefined
  if (instr.length > MAX_EQ_LENGTH) return null
  // 서식 스위치(\* jc2 \* "Font:바탕" \* hps10 \* MERGEFORMAT)는 식이 아니다
  const s = instr.slice(head[0].length).replace(/\\\*\s*(?:"[^"]*"|[^\s\\]+)\s*/g, "").trimEnd()
  let i = 0
  const skip = () => { while (s[i] === " ") i++ }
  const word = () => { const m = /^[A-Za-z]+/.exec(s.slice(i, i + 16))?.[0] ?? ""; i += m.length; return m.toLowerCase() }

  /** "\f (a, b)" 의 이름 뒤부터. 괄호가 없으면 null */
  const call = (op: string, depth: number): Item | null => {
    const subs = new Map<string, string>()
    for (;;) {
      skip()
      if (s[i] !== "\\") break
      i++
      const name = word()
      if (!name) return null
      skip()
      if (CHAR_SWITCHES.has(name)) {
        if (s[i] === "\\") i++
        subs.set(name, s[i++] ?? "")
      } else {
        const n = /^-?\d+/.exec(s.slice(i, i + 12))?.[0] ?? ""
        i += n.length
        subs.set(name, n)
      }
    }
    if (s[i] !== "(") return null
    i++
    const args = list(depth + 1, op === "f" || op === "i" || op === "r" ? separatorFrom(i) : ",")
    return args && { op, subs, args }
  }

  /** 여는 괄호 뒤부터 그 괄호의 인수 구분자: 쉼표, 쉼표가 없고 쌍반점이 있으면 쌍반점(소수점이 쉼표인 지역 설정). 겹친 괄호 안은 보지 않는다 */
  const separatorFrom = (at: number): string => {
    let open = 0, semicolon = false
    for (; at < s.length; at++) {
      const c = s[at]
      if (c === "\\") at++
      else if (c === "(") open++
      else if (c === ")") { if (!open--) break }
      else if (!open && c === ",") return ","
      else if (!open && c === ";") semicolon = true
    }
    return semicolon ? ";" : ","
  }

  /** 닫는 괄호까지(맨 바깥은 끝까지) 인수로 나눈다. 인수 안에서 짝이 맞는 괄호는 글이다 */
  const list = (depth: number, separator: string): Item[][] | null => {
    if (depth > MAX_EQ_DEPTH) return null
    const args: Item[][] = [[]]
    let text = "", open = 0
    const flush = () => { if (text) args[args.length - 1].push(text); text = "" }
    while (i < s.length) {
      const c = s[i++]
      if (c === "\\") {
        const next = s[i] ?? ""
        const op = /^[A-Za-z]$/.test(next) && !/^[A-Za-z]$/.test(s[i + 1] ?? "") ? next.toLowerCase() : ""
        if (!op) { text += next; i++; continue } // "\(" "\," 는 글자
        if (!OPS.has(op)) return null
        i++
        flush()
        const item = call(op, depth)
        if (!item) return null
        args[args.length - 1].push(item)
      } else if (depth && c === separator && !open) { flush(); args.push([]) }
      else if (depth && c === ")" && !open) { flush(); return args }
      else {
        if (c === "(") open++
        else if (c === ")") open--
        text += c
      }
    }
    flush()
    return depth ? null : args
  }
  return list(0, "")?.[0] ?? null
}

/** 원 안 글 → 원 문자(1 → ①, 가 → ㉮, 印 → ㊞): 호환 분해(NFKC)가 그 글인 원 문자. 없으면 undefined */
let circled: Map<string, string> | undefined
function circledChar(text: string): string | undefined {
  if (!circled) {
    circled = new Map()
    for (const [from, to] of [[0x2460, 0x2473], [0x24b6, 0x24ea], [0x3251, 0x325f], [0x3260, 0x327b], [0x3280, 0x32bf]]) {
      for (let c = from; c <= to; c++) {
        const ch = String.fromCharCode(c), plain = ch.normalize("NFKC")
        if (!circled.has(plain)) circled.set(plain, ch)
      }
    }
  }
  return circled.get(text)
}

const isScript = (arg: Item[]): boolean => arg.length > 0 && arg.every(x => typeof x === "string" ? !x.trim() : x.op === "s")
const isRaised = (arg: Item[]): boolean => isScript(arg) && arg.every(x => typeof x === "string" || x.subs.has("up"))

/**
 * 겹쳐 찍는 \o 의 인수 가운데 글로 낼 것. 원·네모·세모에 넣은 글은 원 문자나 그 글만, 윗주(본 글 위로 올린 작은 글)는 본 글만(w:ruby 와 같다).
 * 글자 겹치기처럼 모두 올리고 내린 조각이면 모두 낸다
 */
function overstrike(args: Item[][], text: (arg: Item[]) => string): Item[][] {
  const shape = args.length === 2 ? text(args[0]).trim() : ""
  if (/^[○〇◯]$/.test(shape)) { const ring = circledChar(text(args[1]).trim()); return ring ? [[ring]] : [args[1]] }
  if (/^[□△◇]$/.test(shape)) return [args[1]]
  return args.every(isScript) ? args : args.filter(a => !isRaised(a))
}

function brackets(subs: Map<string, string>): [string, string] {
  const both = subs.get("bc")
  const pair: Record<string, string> = { "{": "}", "[": "]", "(": ")", "<": ">" }
  if (both !== undefined) return [both, pair[both] ?? both]
  return subs.has("lc") || subs.has("rc") ? [subs.get("lc") ?? "", subs.get("rc") ?? ""] : ["(", ")"]
}

/** 조각 → 글·LaTeX. 겹친 글자(\o)는 모양을 가리려고 인수 글을 먼저 보므로, 기억해 두지 않으면 겹마다 일이 곱으로 는다 */
type Memo = WeakMap<Item[], string>
const plainMemo: Memo = new WeakMap(), latexMemo: Memo = new WeakMap()
function remember(memo: Memo, items: Item[], make: (items: Item[]) => string): string {
  let out = memo.get(items)
  if (out === undefined) memo.set(items, out = make(items))
  return out
}
const plain = (items: Item[]): string => remember(plainMemo, items, makePlain)
const latex = (items: Item[]): string => remember(latexMemo, items, makeLatex)

function makePlain(items: Item[]): string {
  return items.map(x => {
    if (typeof x === "string") return x
    const args = x.args.map(plain)
    if (x.op === "o") return overstrike(x.args, plain).map(plain).join("")
    if (x.op === "l") return args.join(", ").replace(/, {2,}/g, ", ")
    if (x.op === "b") { const [l, r] = brackets(x.subs); return l + args.join("") + r }
    return args.join("")
  }).join("")
}

function makeLatex(items: Item[]): string {
  return items.map(x => {
    if (typeof x === "string") return literalLatex(x)
    const args = x.args.map(a => latex(a).trim())
    switch (x.op) {
      case "f": return `\\frac{${args[0]}}{${args[1] ?? ""}}`
      case "r": return args.length > 1 ? `\\sqrt[${args[0]}]{${args[1]}}` : `\\sqrt{${args[0]}}`
      case "i": {
        const sign = x.subs.get("fc") ?? x.subs.get("vc")
        const op = x.subs.has("su") ? "\\sum" : x.subs.has("pr") ? "\\prod" : sign ? NARY_MAP[sign] ?? literalLatex(sign) : "\\int"
        return `${op}_{${args[0]}}^{${args[1] ?? ""}}{${args[2] ?? ""}}`
      }
      case "a": {
        const columns = Math.min(MAX_COLUMNS, Math.max(1, parseInt(x.subs.get("co") ?? "1", 10) || 1))
        const rows: string[] = []
        for (let k = 0; k < args.length; k += columns) rows.push(args.slice(k, k + columns).join(" & "))
        return `\\begin{matrix} ${rows.join(" \\\\ ")} \\end{matrix}`
      }
      case "b": {
        const [l, r] = brackets(x.subs)
        return `\\left${mapDelim(l, true)} ${args.join("")} \\right${mapDelim(r, false)}`
      }
      case "s": return `${x.subs.has("do") && !x.subs.has("up") ? "_" : "^"}{${args.join(" ")}}`
      case "x": return [...x.subs.keys()].some(k => /^(?:to|bo|le|ri)$/.test(k)) ? args.join("") : `\\boxed{${args.join("")}}`
      case "l": return args.join(", ")
      case "o": return overstrike(x.args, plain).map(latex).join("")
      default: return ""
    }
  }).join("")
}

const hasMath = (items: Item[]): boolean => items.some(x => typeof x !== "string" && ("fria".includes(x.op) || x.args.some(hasMath)))

/** 홀로 선 첨자 \s\up·\s\do 하나(X²)면 그 방향 */
function soleScript(items: Item[]): "sup" | "sub" | undefined {
  const x = items.length === 1 ? items[0] : ""
  if (typeof x === "string" || x.op !== "s" || x.args.length !== 1) return undefined
  return x.subs.has("up") ? "sup" : x.subs.has("do") ? "sub" : undefined
}

/** EQ 필드가 화면에 보이는 것: LaTeX 수식이거나 글(홀로 선 첨자면 script). EQ 가 아니거나 읽지 못하는 식이면 undefined */
export function eqFieldValue(instr: string): { latex: string } | { text: string; script?: "sup" | "sub" } | undefined {
  const items = parseEq(instr)
  if (!items) return undefined
  return hasMath(items) ? { latex: latex(items).trim() } : { text: plain(items), script: soleScript(items) }
}
