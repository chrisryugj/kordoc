/**
 * 한글 수식 스크립트 → 구문 나무. 조판(equation-box)이 이 나무를 상자로 바꾼다.
 *
 * 스크립트에서 빈칸은 그려지지 않고 항을 나눈다. 항은 빈칸 없이 이어진 글자 묶음이나 {…} 하나이고, OVER 는 바로 앞뒤 항을, 명령은 바로 뒤 항을 받는다.
 * rm·it 는 전환이라 묶음을 넘어 식 끝까지 가고, 분수에서는 분모를 먼저 읽는다(한컴 PDF 대조).
 * 읽을 수 없는 자리(밑이 없는 첨자, 분자가 없는 OVER)를 만나면 한글처럼 그 뒤를 버린다.
 */

import { bigOperator, decoration, equationSymbol, glyphClass, isFunctionName, type EqFace } from "./equation-symbols.js"
import { EOF, fold, isGreek, tokenize, type Tok } from "./equation-tokens.js"

/** 격자로 놓는 묶음: lines 는 # 로 나눈 줄 */
export type GridKind = "MATRIX" | "PMATRIX" | "BMATRIX" | "DMATRIX" | "PILE" | "LPILE" | "RPILE" | "CASES" | "EQALIGN" | "LADDER" | "SLADDER" | "lines"

export type EqNode =
  /** own 은 안에서 바꾼 rm·it 가 밖으로 나가지 않는 묶음(옛 판의 {…}) */
  | { k: "row"; c: EqNode[]; own?: boolean }
  /** 글자 하나. face 가 없으면 rm·it 상태를 따른다. tall 은 BIGG 를 단 것 */
  | { k: "ch"; s: string; face?: EqFace; bold?: boolean; tall?: boolean }
  /** 빈칸. face 가 있으면 그 뒤 글자의 rm·it 상태를 바꾼다 */
  | { k: "sp"; em: number; face?: EqFace }
  | { k: "frac"; how: "over" | "atop" | "choose"; a: EqNode; b: EqNode }
  | { k: "root"; body: EqNode; index?: EqNode }
  | EqScript
  /** 큰 연산자. body 는 바로 뒤의 {…} */
  | { k: "big"; s: string; side: boolean; sub?: EqNode; sup?: EqNode; supFirst?: boolean; body?: EqNode }
  | { k: "lim"; s: string; sub?: EqNode; body?: EqNode }
  | { k: "fence"; l: string; r: string; body: EqNode }
  | { k: "grid"; how: GridKind; rows: EqNode[][] }
  | { k: "deco"; how: string; body: EqNode }
  | { k: "rel"; s: string; over: EqNode; under?: EqNode }
  /** rows 는 피제수와 그 아래 풀이 줄 */
  | { k: "longdiv"; by: EqNode; quot: EqNode; rows: EqNode[] }
  | { k: "color"; color: string; body: EqNode }
  | { k: "scale"; pct: number; body: EqNode }
  | { k: "phantom"; body: EqNode }
  | { k: "style"; face: EqFace }
  | { k: "br" }
export interface EqScript { k: "script"; base: EqNode; sub?: EqNode; sup?: EqNode; lsub?: EqNode; lsup?: EqNode; supFirst?: boolean }

/** 읽는 상한(글자 수, 겹친 깊이, 나무의 깊이). 넘으면 조판하지 않는다(부르는 쪽이 한 줄 글로 그린다). 이어 쓴 분수와 첨자(a over b over c)는 겹치지 않아도 나무가 깊어진다 */
const MAX_SCRIPT = 20_000, MAX_DEPTH = 48, MAX_TREE = 200
/** SCALE 배율(%)의 상한 */
const MAX_SCALE = 1_000
class TooComplex extends Error {}

const row = (c: EqNode[]): EqNode => (c.length === 1 ? c[0] : { k: "row", c })
/** 줄의 마지막 것 */
const last = (n: EqNode | undefined): EqNode | undefined => (n?.k === "row" && n.c.length ? last(n.c[n.c.length - 1]) : n)
const chars = (s: string, face?: EqFace): EqNode => row([...s].map(c => (c === " " ? { k: "sp", em: 0.5 } : { k: "ch", s: c, face })))
const SPACE: Record<string, number> = { "~": 0.5, "`": 0.125 }

class Parser {
  private i = 0
  private depth = 0
  /** 함수로 읽지 않을 이름의 자리 */
  private plainAt = -1
  private end: number
  /** 뒤 입력을 버렸는가 */
  private stopped = false
  /** 지금 SCALE 배율(%) */
  private pct = 100
  /** 옛 판은 {…} 없는 COL 을 만나면 식 전체를 그리지 않는다 */
  private blank = false
  /** 여는 소괄호·중괄호 자리 → 닫는 자리. LEFT 와 RIGHT 가 받은 괄호는 세지 않는다 */
  private readonly pair = new Map<number, number>()
  constructor(private readonly toks: Tok[], private readonly old: boolean) {
    this.end = toks.length
    const fenced = toks.map((_, i) => toks[i - 1]?.t === "w" && /^(?:LEFT|RIGHT)$/.test(fold(toks[i - 1].v)))
    for (const [l, r] of ["()", "{}"]) {
      const open: number[] = []
      toks.forEach((t, i) => { if (fenced[i]) return; if (t.t === l) open.push(i); else if (t.t === r && open.length) this.pair.set(open.pop()!, i) })
    }
  }

  parse(): EqNode {
    const out: EqNode[] = []
    // 짝 없는 } 는 건너뛴다
    while (this.i < this.end) { out.push(...this.items("")); if (this.tok.t === "}") this.i++ }
    return this.blank ? row([]) : lines(out)
  }

  private get tok(): Tok { return this.i < this.end ? this.toks[this.i] : EOF }
  private word(up: string): boolean { return this.tok.t === "w" && fold(this.tok.v) === up }
  private eat(t: string): boolean { if (this.tok.t !== t) return false; this.i++; return true }
  /** 명령의 인자가 없는 자리인가 */
  private get bare(): boolean { return this.i >= this.end || "}#&".includes(this.tok.t) }
  /** 여기부터 뒤 입력을 버린다 */
  private stop(): void { this.end = this.i; this.stopped = true }
  private nested<T>(f: () => T): T {
    if (++this.depth > MAX_DEPTH) throw new TooComplex()
    const v = f()
    this.depth--
    return v
  }

  /** stop 에 든 글자나 } 앞까지의 항들: OVER·ATOP·CHOOSE 는 앞뒤 항을 묶는다(왼쪽부터) */
  private items(stop: string, right = false): EqNode[] {
    const out: EqNode[] = []
    while (this.i < this.end) {
      const t = this.tok
      if (t.t === "}" || (t.t && stop.includes(t.t)) || (right && this.word("RIGHT"))) break
      const infix = t.t === "w" ? fold(t.v) : ""
      if (infix === "OVER" || infix === "ATOP" || infix === "CHOOSE") {
        this.i++
        const a = out.pop()
        if (!a) { this.stop(); return [chars(" ")] }
        const b = this.i < this.end && !(stop + "}").includes(this.tok.t) ? this.term() : row([])
        out.push({ k: "frac", how: infix.toLowerCase() as "over", a, b })
        continue
      }
      const name = t.t === "w" && isFunctionName(t.v)
      if (name && !this.old) this.beforeName(out)
      const n = this.term()
      // 옛 판의 함수 이름은 앞뒤를 1/9em 띈다
      if (name && this.old) out.push({ k: "sp", em: 1 / 9 }, n, { k: "sp", em: 1 / 9 })
      else out.push(n)
    }
    return out
  }

  /**
   * 앞 토막이 낱말인 함수 이름(한컴 PDF 대조): 글에 이어진 연산자 낱말 다음(a times cos)이면 함수로 읽지 않고 그때의 글꼴로 그린다.
   * 글자 다음(a cos)이나 상자 뒤 연산자 낱말 다음(bar{x} times cos)이면 0.125em 띄고 그 뒤의 rm 을 푼다.
   */
  private beforeName(out: EqNode[]): void {
    const a = last(out[out.length - 1])
    if (this.toks[this.i - 1]?.t !== "w" || a?.k !== "ch") return
    if (a.s === "⋅" || glyphClass(a.s) === "bin" || glyphClass(a.s) === "rel") {
      const b = last(out[out.length - 2])
      if (b?.k === "ch" || b?.k === "sp" || b?.k === "script") { this.plainAt = this.i; return }
    }
    out.push({ k: "sp", em: 0.125, face: "it" })
  }

  /** 항 하나 */
  private term(): EqNode {
    return this.nested(() => {
      const first = this.tok, a = this.atom(true)
      if ("~`#&".includes(first.t) && first.t) return a
      // 격자 바로 뒤에 붙여 쓴 글자는 새 항이다(pile{…}2 over 3 의 분자는 2)
      if (first.t === "{" || a.k === "style" || (a.k === "script" ? a.base : a).k === "grid") return this.named(a)
      const out: EqNode[] = [a]
      while (this.continues()) out.push(this.atom(true))
      return this.named(row(out))
    })
  }

  private continues(): boolean {
    const t = this.tok
    if (this.i >= this.end || t.sp || "{}`#&".includes(t.t)) return false
    return t.t !== "w" || !/^(?:OVER|ATOP|CHOOSE|L?SU[BP]|RIGHT|OF|RM|IT)$/.test(fold(t.v))
  }

  /** 명령의 인자: 항 하나, 없으면 빈 줄 */
  private arg(): EqNode { return this.bare ? row([]) : this.term() }

  private group(): EqNode {
    return this.nested(() => {
      this.i++
      const out = this.items(""), cut = out.findIndex(n => n.k === "br")
      this.eat("}")
      // 격자가 아닌 묶음의 # 는 줄을 바꾸지 않는다. 한글처럼 그 뒤를 버린다
      const c = cut < 0 ? out : out.slice(0, cut)
      return this.old ? { k: "row", c, own: true } : row(c)
    })
  }

  /** 근호나 첨자의 인자로 온 (…) */
  private paren(close: number): EqNode {
    return this.nested(() => {
      const end = this.end
      this.i++
      this.end = Math.min(end, close)
      const out: EqNode[] = [{ k: "ch", s: "(" }]
      while (this.i < this.end) { out.push(...this.items("")); if (this.tok.t === "}") this.i++ }
      // 안에서 입력을 버렸으면 바깥도 거기서 끝난다
      if (this.stopped) return row(out)
      this.end = end
      if (this.i < end) { this.i++; out.push({ k: "ch", s: ")" }) }
      return row(out)
    })
  }

  private atom(withScripts: boolean): EqNode {
    const t = this.tok, at = (n: EqNode): EqNode => (withScripts ? this.scripts(n) : n)
    if (t.t === "{") return at(this.group())
    if (t.t === "(") {
      const close = this.pair.get(this.i)
      if (!withScripts && close !== undefined && close < this.end) return this.paren(close)
    }
    this.i++
    switch (t.t) {
      case "w": return this.command(t.v, withScripts)
      case "n": return at(chars(t.v))
      case "x": return at(chars(t.v, "rm"))
      case "~": case "`": return at({ k: "sp", em: SPACE[t.t] })
      case "#": return { k: "br" }
      case "&": return row([])
      case "_": case "^": this.i--; this.stop(); return row([])
      default: return at({ k: "ch", s: t.v })
    }
  }

  /** 밑 뒤의 _ 와 ^ */
  private scripts(base: EqNode): EqNode {
    const out: EqScript = { k: "script", base }
    while (this.i < this.end) {
      const t = this.tok.t, slot = t === "_" ? "sub" : t === "^" ? "sup" : ""
      if (!slot || out[slot]) break
      this.i++
      if (this.noOperand()) { this.stop(); break }
      if (slot === "sup" && !out.sub) out.supFirst = true
      out[slot] = this.operand(slot === "sub" ? "^" : "_", !!(out.sub || out.sup))
    }
    return out.sub || out.sup ? out : out.base
  }

  private noOperand(): boolean { return this.i >= this.end || "})]~`#&_^".includes(this.tok.t) }

  /** 첨자 인자: {묶음}이거나 빈칸·닫는 괄호·반대쪽 첨자 앞까지 붙여 쓴 것 전부(2^3-1 은 2 의 3-1 제곱) */
  private operand(other: string, taken: boolean): EqNode {
    if (this.tok.t === "{") return this.group()
    return this.nested(() => {
      const out: EqNode[] = []
      while (this.i < this.end) {
        const t = this.tok
        // 옛 판은 붙여 쓴 닫는 소괄호까지 첨자로 읽는다(L-L_O) 의 괄호)
        if ((this.old ? "]}~`#&" : ")]}~`#&").includes(t.t) || (out.length && (t.sp || t.t === "{")) || (t.t === other && !taken)) break
        if (t.t === "w" && /^(?:RIGHT|OVER|ATOP|CHOOSE)$/.test(fold(t.v))) break
        if (t.t === "_" || t.t === "^") {
          const base = out.pop()
          if (!base) break
          out.push(this.scripts(base))
          continue
        }
        out.push(this.atom(false))
      }
      return row(out)
    })
  }

  /** 낱말로 쓴 첨자(SUB SUP LSUB LSUP): 앞 항 전체에 붙는다. 그 뒤에 온 _ 와 ^ 도 같은 밑에 붙는다 */
  private named(base: EqNode): EqNode {
    const out: EqScript = base.k === "script" ? { ...base } : { k: "script", base }
    let any = false
    while (this.i < this.end) {
      const t = this.tok, word = t.t === "w"
      if (!word && !any) break
      const slot = ({ SUB: "sub", SUP: "sup", LSUB: "lsub", LSUP: "lsup", _: "sub", "^": "sup" } as const)[(word ? fold(t.v) : t.t) as "SUB"]
      if (!slot || out[slot]) break
      this.i++
      out[slot] = this.noOperand() ? row([]) : word ? this.namedOperand() : this.operand(slot === "sub" ? "^" : "_", true)
      any = true
    }
    return any ? out : base
  }

  private namedOperand(): EqNode {
    if (this.tok.t === "{") return this.group()
    const out = [this.atom(false)]
    while (this.continues() && this.tok.t !== "_" && this.tok.t !== "^") out.push(this.atom(false))
    return row(out)
  }

  private command(w: string, withScripts: boolean): EqNode {
    const at = (n: EqNode): EqNode => (withScripts ? this.scripts(n) : n)
    const up = fold(w)
    switch (up) {
      case "RM": case "IT": return at({ k: "style", face: up === "RM" ? "rm" : "it" })
      case "BOLD": return this.nested(() => bold(this.arg()))
      case "OVER": case "ATOP": case "CHOOSE": case "SUB": case "SUP": case "LSUB": case "LSUP": this.i--; this.stop(); return row([])
      case "RIGHT": return row([])
      case "SQRT": case "ROOT": return at(this.nested(() => this.root()))
      case "BINOM": return this.nested(() => { const a = this.arg(); return { k: "frac", how: "choose", a, b: this.arg() } })
      case "LEFT": return at(this.nested(() => this.fence()))
      case "MATRIX": case "PMATRIX": case "BMATRIX": case "DMATRIX": case "PILE": case "LPILE": case "RPILE": case "CASES": case "EQALIGN": case "LADDER": case "SLADDER":
        return at(this.nested(() => this.grid(up)))
      case "COL": case "LCOL": case "RCOL":
        if (this.tok.t === "{") return at(this.nested(() => this.grid(up.replace("COL", "PILE") as GridKind)))
        // 옛 판은 식 전체가 빈다. 새 판은 자료가 없어 글자로 둔다(cold, column)
        if (this.old) this.blank = true
        return at(chars(w))
      case "BIGG": { const a = this.arg(); return a.k === "ch" ? { ...a, tall: true } : a }
      case "PHANTOM": return this.nested(() => ({ k: "phantom", body: this.arg() }))
      case "COLOR":
        // 옛 판에는 COLOR 가 없어 COL 로 읽힌다
        if (this.old) this.blank = true
        return this.nested(() => this.color())
      case "SCALE": return this.nested(() => {
        // 첫 글자 크기를 100 으로 본 비율이라 겹쳐 써도 곱하지 않는다. 나무에는 바깥 배율에 대한 비율로 담는다
        const outer = this.pct
        if (this.tok.t === "n") this.pct = Math.min(MAX_SCALE, Math.max(1, Number(this.toks[this.i++].v)))
        const pct = 100 * this.pct / outer, body = row(this.items("#&"))
        this.pct = outer
        return { k: "scale", pct, body }
      })
      case "NOT": return this.bare ? row([]) : this.nested(() => ({ k: "deco", how: "not", body: this.oneChar() }))
      case "REL": case "BUILDREL": return this.nested(() => {
        const arrow = this.arg(), s = arrow.k === "ch" ? arrow.s : "→", over = this.arg()
        return { k: "rel", s, over, under: up === "REL" ? this.arg() : undefined }
      })
      case "LONGDIV": return this.nested(() => {
        const by = this.arg(), quot = this.arg(), rows: EqNode[] = []
        if (!this.eat("{")) return { k: "longdiv", by, quot, rows: [this.arg()] }
        do rows.push(row(this.items("#"))); while (this.eat("#"))
        this.eat("}")
        return { k: "longdiv", by, quot, rows }
      })
    }
    const deco = up ? decoration(w) : undefined
    if (deco) return this.nested(() => ({ k: "deco", how: deco, body: this.arg() }))
    if (w === "lim" || w === "Lim") return { k: "lim", s: w, ...(this.tok.t === "_" ? this.limits() : {}), body: this.ownBody() }
    const big = up ? bigOperator(w) : undefined
    if (big?.small) return at({ k: "ch", s: big.s, face: "rm" })
    if (big) return { k: "big", s: big.s, side: big.side, ...this.limits(), body: this.ownBody() }
    const sym = equationSymbol(w)
    if (sym && (up || isGreek(sym))) return at({ k: "ch", s: sym })
    return at(chars(w, isFunctionName(w) && this.i - 1 !== this.plainAt ? "rm" : undefined))
  }

  /** 큰 연산자의 첨자: _ ^ 와 SUB SUP, 명세의 FROM TO */
  private limits(): { sub?: EqNode; sup?: EqNode; supFirst?: boolean } {
    const out: { sub?: EqNode; sup?: EqNode; supFirst?: boolean } = {}
    while (this.i < this.end) {
      const t = this.tok, name = t.t === "w" ? fold(t.v) : t.t
      const slot = name === "_" || name === "SUB" || name === "FROM" ? "sub" : name === "^" || name === "SUP" || name === "TO" ? "sup" : ""
      if (!slot || out[slot]) break
      this.i++
      if (this.noOperand()) { this.stop(); break }
      if (slot === "sup" && !out.sub) out.supFirst = true
      out[slot] = this.operand(slot === "sub" ? "^" : "_", !!(out.sub || out.sup))
    }
    return out
  }

  /** 큰 연산자 바로 뒤의 {…}: 분자·분모면 본체가 아니다 */
  private ownBody(): EqNode | undefined {
    if (this.tok.t !== "{") return undefined
    const next = this.toks[(this.pair.get(this.i) ?? this.end) + 1]
    return next?.t === "w" && /^(?:OVER|ATOP|CHOOSE)$/.test(fold(next.v)) ? undefined : this.scripts(this.group())
  }

  /** SQRT x · SQRT{x} · SQRT(x) 와 지수가 있는 SQRT n OF x. 지수는 묶음이나 한 토막이고 바로 뒤에 OF 가 있다(닫는 자리로 미리 보아 같은 글을 두 번 읽지 않는다) */
  private root(): EqNode {
    const { t } = this.tok, close = t === "(" || t === "{" ? this.pair.get(this.i) ?? this.end : this.i
    const next = close + 1 < this.end ? this.toks[close + 1] : EOF, indexed = !this.bare && next.t === "w" && fold(next.v) === "OF"
    if (!indexed && (t !== "(" || close >= this.end)) return { k: "root", body: this.arg() }
    const a = t === "(" ? this.paren(close) : t === "{" ? this.group() : this.atom(false)
    if (!this.word("OF")) return { k: "root", body: a }
    this.i++
    return { k: "root", index: a, body: this.arg() }
  }

  private bracket(): string {
    const t = this.tok
    if ("()[]{}".includes(t.t) && t.t) { this.i++; return t.t }
    if (t.t === "s" && "|.<>".includes(t.v)) { this.i++; return t.v === "." ? "" : t.v === "<" ? "⟨" : t.v === ">" ? "⟩" : t.v }
    const sym = t.t === "w" ? equationSymbol(t.v) : undefined
    if (sym) this.i++
    return sym ?? ""
  }

  private fence(): EqNode {
    const l = this.bracket(), body = lines(this.items("", true))
    if (this.word("RIGHT")) this.i++
    return { k: "fence", l, r: this.bracket(), body }
  }

  private grid(how: GridKind): EqNode {
    const rows: EqNode[][] = [[]]
    if (!this.eat("{")) { this.stop(); return { k: "grid", how, rows } }
    // 행렬이 COL 로 시작하면 열마다 세로로 쌓은 묶음 하나씩이다
    const matrix = how.endsWith("MATRIX")
    while (matrix && this.toks[this.i + 1]?.t === "{" && /^[LR]?COL$/.test(this.tok.t === "w" ? fold(this.tok.v) : "")) rows[0].push(this.atom(false))
    if (!rows[0].length) {
      const cells = how !== "PILE" && how !== "LPILE" && how !== "RPILE" && how !== "EQALIGN"
      for (;;) {
        rows[rows.length - 1].push(row(this.items(cells ? "#&" : "#")))
        if (this.eat("&")) continue
        if (!this.eat("#")) break
        rows.push([])
      }
    }
    this.eat("}")
    if (matrix) {
      // 줄마다 칸 수가 달라도 한글은 칸을 차례대로 채우고 모자란 칸은 비워 둔다. 빈칸은 열 폭만 정하니 온전히 빈 줄은 하나만 채운다(줄 수 × 칸 수로 불어나지 않게)
      const all = rows.flat(), n = rows.reduce((a, r) => Math.max(a, r.length), 0), full = Math.min(rows.length, Math.ceil(all.length / n) + 1)
      while (all.length < full * n) all.push(row([]))
      return { k: "grid", how, rows: rows.map((_, i) => all.slice(i * n, (i + 1) * n)) }
    }
    return { k: "grid", how, rows }
  }

  /** COLOR{r,g,b}{본체}: 색 이름은 한글처럼 무시하고 검정으로 그린다 */
  private color(): EqNode {
    if (!this.eat("{")) { this.arg(); return this.arg() }
    const rgb: number[] = []
    while (this.i < this.end && !this.eat("}")) {
      const t = this.toks[this.i++]
      if (t.t === "n") rgb.push(Math.min(255, Math.trunc(Number(t.v))))
    }
    const color = `#${[0, 1, 2].map(k => (rgb[k] ?? 0).toString(16).padStart(2, "0")).join("")}`
    return { k: "color", color, body: this.arg() }
  }

  /** NOT 이 받는 글자 하나 */
  private oneChar(): EqNode {
    if (this.tok.t === "{") { const g = this.group(); return { k: "row", c: g.k === "row" ? g.c : [g] } }
    return this.atom(false)
  }
}

/** # 로 나눈 줄이 있으면 왼쪽을 맞춰 쌓는 격자로 */
function lines(c: EqNode[]): EqNode {
  if (!c.some(n => n.k === "br")) return row(c)
  const rows: EqNode[][] = [[]]
  for (const n of c) if (n.k === "br") rows.push([]); else rows[rows.length - 1].push(n)
  return { k: "grid", how: "lines", rows: rows.map(r => [row(r)]) }
}

/** 이 가지의 글자를 볼드로 */
function bold(n: EqNode, depth = 0): EqNode {
  if (depth > MAX_TREE) throw new TooComplex()
  if (n.k === "ch") return { ...n, bold: true }
  const out: Record<string, unknown> = { ...n }, inner = (x: EqNode): EqNode => bold(x, depth + 1)
  for (const [key, v] of Object.entries(n)) {
    if (Array.isArray(v)) out[key] = v.map(x => (Array.isArray(x) ? x.map(inner) : inner(x as EqNode)))
    else if (v && typeof v === "object") out[key] = inner(v as EqNode)
  }
  return out as EqNode
}

/** rm·it 상태를 글자마다 정한다. 분수는 분모를 먼저, 나머지는 적힌 차례다. 돌려주는 값은 이 가지를 지난 뒤의 상태 */
function resolveFace(n: EqNode, face: EqFace, depth = 0): EqFace {
  if (depth > MAX_TREE) throw new TooComplex()
  const all = (...list: (EqNode | undefined)[]): EqFace => { for (const x of list) if (x) face = resolveFace(x, face, depth + 1); return face }
  switch (n.k) {
    case "style": return n.face
    case "ch": n.face ??= face; return face
    case "sp": return n.face ?? face
    case "row": { const before = face, after = all(...n.c); return n.own ? before : after }
    case "frac": return all(n.b, n.a)
    case "root": return all(n.index, n.body)
    case "script": return all(n.base, ...(n.supFirst ? [n.sup, n.sub] : [n.sub, n.sup]), n.lsub, n.lsup)
    case "big": return all(...(n.supFirst ? [n.sup, n.sub] : [n.sub, n.sup]), n.body)
    case "lim": return all(n.sub, n.body)
    case "grid": for (const r of n.rows) all(...r); return face
    case "rel": return all(n.over, n.under)
    case "longdiv": return all(n.by, n.quot, ...n.rows)
    case "fence": case "deco": case "color": case "scale": case "phantom": return all(n.body)
    default: return face
  }
}

/** 스크립트를 읽는다. old 는 옛 판(version 이 빈 수식). 너무 길거나 깊으면 null */
export function parseEquation(script: string, old = false): EqNode | null {
  if (script.length > MAX_SCRIPT) return null
  try {
    const root = new Parser(tokenize(script), old).parse()
    resolveFace(root, "it")
    return root
  } catch (e) {
    if (e instanceof TooComplex) return null
    throw e
  }
}
