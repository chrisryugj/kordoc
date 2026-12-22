/**
 * 표현 MathML → LaTeX: ODT 수식 개체(Object N/content.xml 의 math 요소)를 DOCX·PPTX 수식과 같은 `$…$`·`$$…$$` 글로.
 *
 * 근거는 W3C MathML 3.0 의 표현 요소(3장)다: 토큰(mi·mn·mo·mtext·ms·mspace), 묶음(mrow·mstyle·mpadded·menclose·mphantom),
 * 분수·근호(mfrac·msqrt·mroot), 첨자(msub·msup·msubsup·munder·mover·munderover·mmultiscripts), 괄호(mfenced), 표(mtable·mtr·mtd).
 * semantics 는 첫 자식(표현 MathML)만 읽고 annotation·annotation-xml 은 읽지 않는다: 프로그램마다 다른 덧붙인 글이다.
 * 글자 기호(그리스 문자·연산자)는 DOCX 수식 변환과 같이 글자 그대로 두고, 큰 연산자·함수 이름·악센트만 명령으로 바꾼다.
 */
import { ACCENT_MAP, FUNC_NAMES, NARY_MAP } from "../docx/equation.js"
import { elementChildren, markDepthCut, MAX_XML_DEPTH } from "./xml.js"
import { nameTable } from "./name-table.js"

export const MATHML_NS = "http://www.w3.org/1998/Math/MathML"

/** 띄어 쓴 악센트 글자(mover·munder 의 mo) → 명령. 결합 문자는 DOCX 표(ACCENT_MAP)를 같이 쓴다 */
const SPACING_ACCENTS: Record<string, string> = nameTable({
  "^": "\\hat", "ˆ": "\\hat", "~": "\\tilde", "˜": "\\tilde", "¯": "\\bar", "‾": "\\overline", "˙": "\\dot", "¨": "\\ddot",
  "ˇ": "\\check", "˘": "\\breve", "´": "\\acute", "`": "\\grave", "→": "\\vec", "⃗": "\\vec",
})
const UNDER_ACCENTS: Record<string, string> = nameTable({ "_": "\\underline", "̲": "\\underline", "‾": "\\underline", "¯": "\\underline" })

/** 수식 글자(LaTeX 문법이 아니라 글자): # % & { } \ 를 글자로 */
function literal(s: string): string {
  return s.replace(/[#%&{}\\]/g, c => c === "\\" ? "\\backslash " : "\\" + c)
}

/** 이어 붙이기: 글자로 끝나는 명령(\alpha) 뒤에 영문자가 오면 한 칸 띄운다 */
function join(parts: string[]): string {
  let out = ""
  for (const p of parts) {
    if (!p) continue
    out += /\\[A-Za-z]+$/.test(out) && /^[A-Za-z]/.test(p) ? " " + p : p
  }
  return out
}

/** 첨자·인자 묶음: 한 글자거나 명령 하나면 그대로, 아니면 {…} */
function grp(s: string): string {
  const t = s.trim()
  return /^(?:[^\s{}\\]|\\[A-Za-z]+|\\.)$/u.test(t) ? t : `{${t}}`
}

/** 토큰 글. 보이지 않는 연산자(함수 적용 U+2061·곱 U+2062·구분 U+2063·더하기 U+2064)는 그리지 않는 글자라 뺀다 */
const text = (el: Element): string => (el.textContent ?? "").replace(/[\u2061-\u2064]/g, "").replace(/\s+/g, " ").trim()

/** mo 하나의 글(큰 연산자는 \sum 등, lim·max 같은 함수 이름은 \lim: MathML 연산자 사전이 접두 연산자 mo 로 둔다).
 *  큰 연산자인지도 돌려준다: 아래·위 첨자가 limits 자리가 된다 */
function operator(el: Element): { latex: string; nary: boolean } {
  const t = text(el)
  const nary = NARY_MAP[t]
  if (nary) return { latex: nary, nary: true }
  return { latex: FUNC_NAMES.has(t) ? "\\" + t : literal(t), nary: false }
}

const local = (el: Element): string => el.localName

export class MathmlConverter {
  /** 깊이 상한에서 안쪽을 버렸는가 */
  cut = false

  convert(root: Element): string {
    return this.node(root, 0).replace(/\s+/g, " ").trim()
  }

  private kids(el: Element, depth: number): string[] {
    return elementChildren(el).map(c => this.node(c, depth + 1))
  }

  private row(el: Element, depth: number): string {
    return join(this.kids(el, depth))
  }

  /** 아래·위 첨자 꼴(munder·mover·munderover)의 바탕. 큰 연산자·lim 류는 _{}^{} 로 쓴다 */
  private underOver(el: Element, depth: number): string {
    const [baseEl, a, b] = elementChildren(el)
    if (!baseEl) return ""
    const kind = local(el)
    const under = kind === "mover" ? undefined : a
    const over = kind === "munder" ? undefined : kind === "mover" ? a : b
    const baseText = text(baseEl)
    const isOp = local(baseEl) === "mo" && !!NARY_MAP[baseText]
    const isLim = (local(baseEl) === "mi" || local(baseEl) === "mo") && FUNC_NAMES.has(baseText)
    const base = this.node(baseEl, depth + 1)
    if (isOp || isLim) {
      return base + (under ? "_" + grp(this.node(under, depth + 1)) : "") + (over ? "^" + grp(this.node(over, depth + 1)) : "")
    }
    // 악센트: 위·아래 자리가 악센트 글자 하나인 mo
    if (over && !under && local(over) === "mo") {
      const accent = SPACING_ACCENTS[text(over)] ?? ACCENT_MAP[text(over)]
      if (accent) return `${accent}{${base}}`
    }
    if (under && !over && local(under) === "mo") {
      const accent = UNDER_ACCENTS[text(under)]
      if (accent) return `${accent}{${base}}`
    }
    let out = base
    if (under) out = `\\underset{${this.node(under, depth + 1)}}{${out}}`
    if (over) out = `\\overset{${this.node(over, depth + 1)}}{${out}}`
    return out
  }

  private node(el: Element, depth: number): string {
    if (depth > MAX_XML_DEPTH) {
      this.cut = true
      markDepthCut(el)
      return ""
    }
    if (el.namespaceURI !== MATHML_NS) return ""
    switch (local(el)) {
      case "mi": {
        const t = text(el)
        return FUNC_NAMES.has(t) ? "\\" + t : literal(t)
      }
      case "mn": return literal(text(el))
      case "mo": return operator(el).latex
      case "mtext": {
        const t = text(el)
        return t ? `\\text{${literal(t)}}` : ""
      }
      case "ms": return `\\text{"${literal(text(el))}"}`
      case "mspace": return " "
      case "mphantom":
      case "annotation":
      case "annotation-xml":
      case "none":
      case "mprescripts":
        return ""
      case "semantics": {
        const first = elementChildren(el)[0]
        return first ? this.node(first, depth + 1) : ""
      }
      case "mfrac": {
        const [n, d] = this.kids(el, depth)
        return `\\frac{${n ?? ""}}{${d ?? ""}}`
      }
      case "msqrt": return `\\sqrt{${this.row(el, depth)}}`
      case "mroot": {
        const [b, i] = this.kids(el, depth)
        return `\\sqrt[${i ?? ""}]{${b ?? ""}}`
      }
      case "msub":
      case "msup":
      case "msubsup": {
        const [b, x, y] = this.kids(el, depth)
        const base = grp(b ?? "")
        if (local(el) === "msub") return `${base}_${grp(x ?? "")}`
        if (local(el) === "msup") return `${base}^${grp(x ?? "")}`
        return `${base}_${grp(x ?? "")}^${grp(y ?? "")}`
      }
      case "munder":
      case "mover":
      case "munderover":
        return this.underOver(el, depth)
      case "mmultiscripts": {
        // 바탕 뒤 (아래, 위) 쌍이 이어지고 mprescripts 뒤는 앞 첨자 쌍이다
        const kids = elementChildren(el)
        const split = kids.findIndex(k => local(k) === "mprescripts")
        const post = split < 0 ? kids.slice(1) : kids.slice(1, split)
        const pre = split < 0 ? [] : kids.slice(split + 1)
        const scripts = (list: Element[]): string => {
          let out = ""
          for (let i = 0; i < list.length; i += 2) {
            const sub = this.node(list[i], depth + 1), sup = list[i + 1] ? this.node(list[i + 1], depth + 1) : ""
            out += (sub ? "_" + grp(sub) : "") + (sup ? "^" + grp(sup) : "")
          }
          return out
        }
        const preText = scripts(pre)
        return (preText ? "{}" + preText : "") + grp(kids[0] ? this.node(kids[0], depth + 1) : "") + scripts(post)
      }
      case "mfenced": {
        const open = el.getAttribute("open") ?? "("
        const close = el.getAttribute("close") ?? ")"
        const seps = (el.getAttribute("separators") ?? ",").replace(/\s/g, "")
        const parts = this.kids(el, depth)
        const body = parts.map((p, i) => (i ? literal(seps[Math.min(i - 1, seps.length - 1)] ?? "") : "") + p).join("")
        const fence = (c: string) => c === "" ? "." : c === "{" ? "\\{" : c === "}" ? "\\}" : c === "⟨" ? "\\langle" : c === "⟩" ? "\\rangle" : c
        return `\\left${fence(open)}${body}\\right${fence(close)}`
      }
      case "mtable": {
        const rows = elementChildren(el).filter(r => local(r) === "mtr" || local(r) === "mlabeledtr").map(r => {
          // mlabeledtr 의 첫 칸은 식 번호다
          const cells = elementChildren(r).filter(c => local(c) === "mtd")
          return (local(r) === "mlabeledtr" ? cells.slice(1) : cells).map(c => this.row(c, depth + 2)).join(" & ")
        })
        return `\\begin{matrix}${rows.join(" \\\\ ")}\\end{matrix}`
      }
      default:
        // math·mrow·mstyle·mpadded·menclose·merror 와 모르는 요소: 자식을 잇는다
        return this.row(el, depth)
    }
  }
}

/** math 요소인가(ODF 수식 개체의 뿌리) */
export function isMathmlRoot(el: Element): boolean {
  return el.namespaceURI === MATHML_NS && el.localName === "math"
}

/** math 요소 → LaTeX 와 display 여부(display="block") */
export function mathmlToLatex(root: Element): { latex: string; display: boolean } {
  return { latex: new MathmlConverter().convert(root), display: root.getAttribute("display") === "block" }
}
