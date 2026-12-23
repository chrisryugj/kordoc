/**
 * 수식 명령 이름 → 그릴 글자, 그 글자의 폭과 앞뒤 간격.
 * 이름과 모양은 한컴이 공개한 한글 문서 파일 형식(수식)의 명령 표, 폭과 간격은 저장된 수식 상자와 한컴 PDF 글자 자리로 쟀다.
 *
 * 본 제품은 한글과컴퓨터의 한글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
 */

import { nameTable } from "../shared/name-table.js"

const GREEK = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega".split(" ")
const GREEK_LOWER = [..."αβγδεζηθικλμνξοπρστυφχψω"], GREEK_UPPER = [..."ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ"]

/** 대소문자를 가리는 이름: 그리스 글자(alpha·Alpha·ALPHA)와 화살표(rarrow 한 줄, RARROW 두 줄) */
const EXACT = nameTable<string>({
  ...Object.fromEntries(GREEK.flatMap((n, i) => [[n, GREEK_LOWER[i]], [n[0].toUpperCase() + n.slice(1), GREEK_UPPER[i]], [n.toUpperCase(), GREEK_UPPER[i]]])),
  varepsilon: "ϵ", vartheta: "ϑ", varpi: "ϖ", varrho: "ϱ", varsigma: "ς", varupsilon: "ϒ", varphi: "ϕ",
  larrow: "←", rarrow: "→", uparrow: "↑", downarrow: "↓", lrarrow: "↔", udarrow: "↕",
  LARROW: "⇐", RARROW: "⇒", UPARROW: "⇑", DOWNARROW: "⇓", LRARROW: "⇔", UDARROW: "⇕",
  leftarrow: "←", rightarrow: "→", to: "→", gets: "←", leftrightarrow: "↔", Leftarrow: "⇐", Rightarrow: "⇒", Leftrightarrow: "⇔", iff: "⇔", implies: "⇒",
  MINUSPLUS: "∓", image: "≒", IMAGE: "≒", reimage: "≓", REIMAGE: "≓", vert: "|", VERT: "‖", Vert: "‖", lvert: "|", rvert: "|", lVert: "‖", rVert: "‖", DEG: "˚",
})

/** 대소문자를 안 가리는 이름 */
const ANY_CASE = nameTable<string>({
  TIMES: "×", DIV: "÷", DIVIDE: "÷", PLUSMINUS: "±", CDOT: "⋅", CIRC: "∘", BULLET: "∙", AST: "∗", STAR: "★", DSUM: "∔", BIGCIRC: "○",
  NEQ: "≠", NE: "≠", LE: "≤", LEQ: "≤", GE: "≥", GEQ: "≥", LL: "≪", GG: "≫", LLL: "⋘", GGG: "⋙", APPROX: "≈", SIM: "∼", SIMEQ: "≃", CONG: "≅", EQUIV: "≡", ASYMP: "≍", DOTEQ: "≐", ISO: "≎", PROPTO: "∝", PREC: "≺", SUCC: "≻",
  SMALLUNION: "∪", CUP: "∪", SMALLINTER: "∩", CAP: "∩", SQCUP: "⊔", SQCAP: "⊓", UPLUS: "⊎",
  SUBSET: "⊂", SUPERSET: "⊃", SUPSET: "⊃", SUBSETEQ: "⊆", SUPSETEQ: "⊇", SQSUBSET: "⊏", SQSUPSET: "⊐", SQSUBSETEQ: "⊑", SQSUPSETEQ: "⊒", IN: "∈", NOTIN: "∉", OWNS: "∋", NI: "∋",
  OPLUS: "⊕", OMINUS: "⊖", OTIMES: "⊗", ODOT: "⊙", OSLASH: "⊘", ODIV: "⊘", VEE: "∨", LOR: "∨", WEDGE: "∧", LAND: "∧", XOR: "⊻", LNOT: "¬", NEG: "¬", FORALL: "∀", EXIST: "∃", EXISTS: "∃",
  THEREFORE: "∴", BECAUSE: "∵", IDENTICAL: "∷", VDASH: "⊢", HLEFT: "⊣", MODELS: "⊨", BOT: "⊥", PERP: "⊥", TOP: "⊤", DAGGER: "†", DDAGGER: "‡", DIAMOND: "⋄",
  TRIANGLE: "△", TRIANGLED: "▽", ANGLE: "∠", MSANGLE: "∡", SANGLE: "∢", RTANGLE: "∟", INF: "∞", INFTY: "∞", INFINITY: "∞", EMPTYSET: "∅", PARTIAL: "∂", NABLA: "∇", PRIME: "′",
  ALEPH: "ℵ", HBAR: "ℏ", IMATH: "ı", JMATH: "ȷ", ELL: "ℓ", LITER: "ℓ", WP: "℘", IMAG: "ℑ", ANGSTROM: "Å", MHO: "℧", OHM: "Ω", LAPLACE: "ℒ", CENTIGRADE: "℃", FAHRENHEIT: "℉",
  CDOTS: "⋯", LDOTS: "…", DOTS: "…", VDOTS: "⋮", DDOTS: "⋱", LSLANT: "/", RSLANT: "\\", ATT: "※", HUND: "‰", THOU: "‱", WELL: "#", BASE: "⌂", BENZENE: "⌬",
  NWARROW: "↖", NEARROW: "↗", SWARROW: "↙", SEARROW: "↘", MAPSTO: "↦", HOOKLEFT: "↩", HOOKRIGHT: "↪",
  LBRACE: "{", RBRACE: "}", LCEIL: "⌈", RCEIL: "⌉", LFLOOR: "⌊", RFLOOR: "⌋", LANGLE: "⟨", RANGLE: "⟩",
})

/** 이름이 뜻하는 글자: 기호 이름이 아니면 undefined(그 낱말은 변수 글자로 그린다) */
export function equationSymbol(name: string): string | undefined {
  return EXACT[name] ?? ANY_CASE[name.toUpperCase()]
}

/** 큰 연산자: 첨자를 오른쪽에 두는 적분 계열과 위·아래에 두는 합 계열 */
const INTEGRALS = nameTable<string>({ INT: "∫", INTEGRAL: "∫", SMALLINT: "∫", DINT: "∬", TINT: "∭", OINT: "∮", SMALLOINT: "∮", ODINT: "∯", OTINT: "∰" })
const SUMS = nameTable<string>({
  SUM: "∑", SMALLSUM: "∑", PROD: "∏", SMALLPROD: "∏", COPROD: "∐", SMCOPROD: "∐", AMALG: "∐", UNION: "⋃", INTER: "⋂", BIGCUP: "⋃", BIGCAP: "⋂", BIGSQCUP: "⨆", BIGSQCAP: "⨅", BIGUPLUS: "⨄",
  BIGWEDGE: "⋀", BIGVEE: "⋁", BIGOPLUS: "⨁", BIGOMINUS: "⊖", BIGOTIMES: "⨂", BIGODOT: "⨀", BIGODIV: "⊘", BIGOSLASH: "⊘",
})
export function bigOperator(name: string): { s: string; side: boolean; small: boolean } | undefined {
  const up = name.toUpperCase(), int = INTEGRALS[up]
  if (int) return { s: int, side: true, small: up.startsWith("SMALL") }
  const sum = SUMS[up]
  return sum ? { s: sum, side: false, small: up.startsWith("SM") } : undefined
}

/** 로만체로 그리는 함수 이름: 대소문자를 가린다. or 와 def 는 명세에 없지만 PDF 에서 로만체다 */
const FUNCTIONS = new Set("sin cos tan cot sec csc cosec sinh cosh tanh coth sech csch arcsin arccos arctan arc asin acos atan log ln lg exp Exp det dim ker hom deg gcd lcm max min mod arg Pr lim Lim if for and or def".split(" "))
export const isFunctionName = (name: string): boolean => FUNCTIONS.has(name)

/** 글자 장식: 값은 그리는 모양 이름 */
const DECOS = nameTable<string>({
  HAT: "hat", WIDEHAT: "hat", CHECK: "check", TILDE: "tilde", WIDETILDE: "tilde", ACUTE: "acute", GRAVE: "grave", DOT: "dot", DDOT: "ddot", BAR: "bar", OVERLINE: "bar",
  VEC: "vec", DYAD: "dyad", UNDER: "under", UNDERLINE: "under", ARCH: "arch", BOX: "box",
})
export const decoration = (name: string): string | undefined => DECOS[name.toUpperCase()]

// ─── 폭과 간격 ────────────────────────────────────

/** 글자꼴: it 이탤릭(기본), rm 로만체 */
export type EqFace = "it" | "rm"

/** 차례로 대문자, 소문자의 폭. 1em = 1024 로 적은 값이고 화면 화소(1/96인치)에 맞춘 글자 크기로 반올림해 쓴다(advance) */
type Pair = [number[], number[]]
const LETTER_W: Record<EqFace | "greek", Pair> = {
  it: [[768, 725, 739, 782, 696, 667, 803, 768, 369, 526, 795, 640, 938, 768, 795, 696, 795, 753, 568, 739, 768, 768, 1051, 768, 768, 625], [541, 439, 442, 532, 476, 553, 487, 590, 352, 421, 532, 305, 899, 614, 496, 515, 457, 462, 480, 369, 585, 496, 732, 585, 502, 476]],
  rm: [[768, 682, 682, 725, 682, 640, 725, 768, 384, 469, 768, 640, 938, 768, 725, 640, 725, 682, 640, 768, 768, 725, 981, 682, 682, 640], [512, 554, 512, 554, 554, 384, 554, 554, 298, 298, 554, 298, 853, 554, 554, 554, 554, 426, 512, 384, 554, 554, 810, 597, 597, 469]],
  greek: [[768, 777, 630, 853, 756, 698, 851, 780, 450, 870, 711, 993, 823, 759, 780, 851, 657, 798, 598, 594, 683, 848, 626, 790], [655, 579, 529, 455, 415, 447, 508, 480, 362, 590, 597, 616, 505, 447, 496, 584, 529, 585, 447, 553, 609, 640, 666, 628]],
}
/** 글꼴이 HancomEQN 인 수식의 폭(rhwp 실측값) */
const EQN_LETTER_W: Record<EqFace | "greek", Pair> = {
  it: [[804, 704, 663, 744, 692, 667, 722, 768, 333, 442, 799, 662, 952, 786, 704, 644, 704, 717, 577, 778, 753, 782, 1039, 746, 751, 594], [513, 438, 407, 581, 419, 556, 448, 530, 334, 416, 496, 310, 839, 578, 426, 507, 457, 471, 424, 347, 549, 456, 721, 576, 506, 440]],
  rm: [[832, 697, 683, 767, 714, 679, 742, 798, 353, 449, 824, 681, 976, 814, 734, 658, 722, 734, 599, 802, 777, 810, 1024, 791, 793, 634], [527, 586, 492, 584, 502, 418, 558, 609, 289, 240, 605, 303, 892, 599, 517, 574, 574, 461, 459, 394, 582, 590, 830, 623, 595, 476]],
  greek: [[866, 775, 630, 729, 742, 712, 862, 705, 450, 860, 782, 927, 829, 760, 711, 817, 655, 798, 598, 594, 694, 862, 661, 762], [554, 579, 509, 455, 456, 447, 486, 510, 328, 562, 517, 590, 492, 480, 455, 584, 529, 528, 434, 469, 567, 573, 666, 628]],
}
const EQN_SYMBOL_W = nameTable<number>({ "×": 795, "÷": 795, "−": 795 })

const SYMBOL_W = nameTable<number>({
  "+": 795, "=": 795, "−": 774, "<": 864, ">": 864, "×": 831, "÷": 831, "±": 831, "(": 398, ")": 398, "[": 283, "]": 283, "{": 594, "}": 594, "|": 205,
  // ˚ 는 DEG. 직접 적은 ° 와 모양이 같고 자리만 넓다. 프라임과 가운뎃점 ‧․ 는 수식 글꼴에 없어 한컴바탕의 폭이다
  ",": 283, ".": 283, ":": 283, ";": 283, "!": 283, "'": 163, "′": 275, "″": 447, "‴": 565, "°": 410, "˚": 768, "/": 512, "%": 853, "*": 512, "§": 512, "‧": 178, "․": 178, "ϵ": 455, "ϑ": 587, "ϖ": 848, "ϱ": 530, "ς": 370, "ϒ": 635, "ϕ": 670,
})
/** 화면 화소에 맞춘 폭이 반올림 값보다 1px 넓은 글자(그 크기에서만) */
const WIDER = nameTable<{ it: string; rm: string }>({ 12: { it: "B", rm: "DGJOQVWbdeghijklnopquvwz" }, 16: { it: "′", rm: "′" } }), EQN_WIDER = nameTable<{ it: string; rm: string }>({ 12: { it: "M", rm: "MUV" } })

/** 1px(96dpi) 의 HWPUNIT */
const PX = 75
/** 짝수 화소로 맞춘 글자 크기 */
const evenPx = (u: number): number => 2 * Math.round(u / (2 * PX))

function width1024(c: string, face: EqFace, px: number, eqn?: boolean): number {
  const i = c.codePointAt(0)!, table = eqn ? EQN_LETTER_W : LETTER_W
  if (i >= 0x30 && i <= 0x39) return 512
  if (i >= 0x41 && i <= 0x5a) return table[face][0][i - 0x41]
  if (i >= 0x61 && i <= 0x7a) return table[face][1][i - 0x61]
  if (c === "′" && px === 12) return 200
  const lo = GREEK_LOWER.indexOf(c)
  if (lo >= 0) return table.greek[1][lo]
  const up = GREEK_UPPER.indexOf(c)
  return up >= 0 ? table.greek[0][up] : (eqn ? EQN_SYMBOL_W[c] : undefined) ?? SYMBOL_W[c] ?? 1024
}

/** 옛 판(version 이 빈 수식)의 글자 폭. 1/16em 을 36진수 한 자리로 적었다. 차례로 대문자, 소문자 */
const OLD_LETTER: Record<EqFace, string> = {
  it: "eccccccd66dceccbccaddddeda" + "988986995585ea888865a8c888",
  rm: "ecccccce68ecgeccccadeegdda" + "898986a955a5e98996869aea98",
}
const OLD_SYMBOL = nameTable<number>({ ...Object.fromEntries([..."+−=⋅≤≥△․‧%"].map(c => [c, 16])), "″": 12, "×": 10, ...Object.fromEntries([..."/.,<>"].map(c => [c, 8])), ...Object.fromEntries([...":()[]′"].map(c => [c, 6])) })
function oldWidth1024(c: string, face: EqFace): number {
  const at = /^[A-Z]$/.test(c) ? c.charCodeAt(0) - 0x41 : /^[a-z]$/.test(c) ? c.charCodeAt(0) - 0x61 + 26 : -1
  return at >= 0 ? parseInt(OLD_LETTER[face][at], 36) * 64 : (OLD_SYMBOL[c] ?? 0) * 64 || width1024(c, face, 0)
}

/**
 * 글자 하나의 전진폭(HWPUNIT): 화면 화소에 맞춘 크기에서 정수 화소로 반올림한 값. 저장된 상자 폭과 한컴 PDF 글자 자리가 모두 이 폭이다.
 * old 는 옛 판. 그 인쇄 폭은 반올림하지 않은 1/16em 단위다. eqn 은 글꼴이 HancomEQN 인 식
 */
export function advance(c: string, face: EqFace, size: number, { old, eqn }: { old?: number; eqn?: boolean } = {}): number {
  if (old) return oldWidth1024(c, face) * size / 1024
  const px = evenPx(size)
  return (Math.floor(width1024(c, face, px, eqn) * px / 1024 + 0.5) + ((eqn ? EQN_WIDER : WIDER)[px]?.[face].includes(c) ? 1 : 0)) * PX
}

/** 수식 글꼴에 없어 대체 글꼴로 찍히는 글자: 한글, 원문자, 도형 기호. 인쇄 폭은 1em 인데 저장된 상자에는 만든 컴퓨터의 대체 글꼴 폭이 들어 있다 */
export const isForeign = (c: string): boolean => /^[①-ⓩ■-◿ㄱ-ㆎ㈀-㏿가-힣一-鿿！-￮∾∽]$/u.test(c)
/** 그 글자의 칸을 0.58배까지 줄여도 옆 글자에 닿지 않는 여백(em). 도형은 잉크 폭이 0.81, 한글은 0.9 다 */
export const sideBearing = (c: string): number => (/^[■-◿∾∽]$/.test(c) ? 0.15 : 0.08)

/** 폭을 1024 분율로 준 기호의 전진폭: 큰 연산자·근호 */
export const advanceOf = (w1024: number, size: number): number => Math.floor(w1024 * evenPx(size) / 1024 + 0.5) * PX

/** 글자 한 줄의 높이(HWPUNIT): 화소로 반올림한 크기 */
export const lineHeight = (u: number): number => Math.max(1, Math.round(u / PX)) * PX

/** 앞뒤 간격의 갈래: bin 이항(+ × ≠ ≡ ∼), rel 관계(= ≤), open·close 괄호, punct 쉼표, ord 나머지 */
export type EqClass = "bin" | "rel" | "open" | "close" | "punct" | "ord"
const CLASS = nameTable<EqClass>({
  ...Object.fromEntries([..."+−±∓×÷∙≠≡∼∉"].map(c => [c, "bin" as const])),
  ...Object.fromEntries([..."=<>≤≥:≈∝⊂⊃⊆⊇⊤∥⋯"].map(c => [c, "rel" as const])),
  "(": "open", "[": "open", "{": "open", ")": "close", "]": "close", "}": "close", ",": "punct",
})
export const glyphClass = (c: string): EqClass => CLASS[c] ?? "ord"
