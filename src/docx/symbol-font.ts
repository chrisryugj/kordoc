/**
 * DOCX `w:sym` (Word "기호 삽입") → 유니코드 (#105)
 *
 * `<w:sym w:font="Symbol" w:char="F0B0"/>` 처럼 글자가 w:t 가 아니라 글꼴 코드로 저장된다.
 * Symbol 글꼴은 하위 바이트가 Adobe Symbol 인코딩(Unicode VENDORS/ADOBE/symbol.txt)이다.
 * Wingdings 글꼴은 하위 바이트를 공용 Wingdings 표로 읽는다.
 */

import { wingdingsChar } from "../shared/symbol-fonts.js"

/** Adobe Symbol 0x20–0x7E · 0xA0–0xFE (한 글자씩, "\0" 은 대응 글자 없음 — 근호 연장선·미정의) */
const SYMBOL_LO = " !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_\0αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼"
const SYMBOL_HI = "€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…⏐⎯↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊⟨®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪\0⟩∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭"

/** 코드표가 따로인 그림 글꼴: 표가 없어 건너뛴다(Wingdings 3 도 여기에 걸린다. Wingdings·Wingdings 2 는 먼저 가른다) */
const DINGBAT_FONT_RE = /^\s*(?:wingdings|webdings|marlett|zapf\s*dingbats)/i
/** Wingdings(2·3 아님): 공용 Wingdings 표(shared/symbol-fonts.ts)로 읽는다 */
const WINGDINGS_FONT_RE = /^\s*wingdings\s*$/i

/** Wingdings 2 에서 서식에 쓰는 글자만(글꼴의 글리프 모양 그대로): 고른 칸 ☑ 이 빠지면 안 고른 칸과 같아진다 */
const WINGDINGS2_FONT_RE = /^\s*wingdings\s*2\s*$/i
const WINGDINGS2: Record<number, string> = { 0x4f: "✗", 0x50: "✓", 0x51: "☒", 0x52: "☑", 0x53: "☒", 0x54: "☒", 0xa2: "■", 0xa3: "□" }

/** w:sym 한 개의 글자 — 모르는 글리프는 "" */
export function symbolChar(font: string | null, char: string | null): string {
  const code = parseInt(char ?? "", 16)
  if (!(code >= 0x20 && code <= 0xffff)) return ""
  // Wingdings 기호는 PDF·HWP 와 같은 공용 표의 글자로: 서식의 ☑·◻, 절차의 →, ✔ 가 빠지면 고른 칸과 안 고른 칸이 같아진다.
  // 글리프 자리(U+F021~F0FF)나 하위 바이트(0x21~0xFF)만 읽고, 표에 없는 자리는 종전처럼 건너뛴다
  if (WINGDINGS_FONT_RE.test(font ?? "")) return (code >= 0xf000 ? code <= 0xf0ff : code <= 0xff) ? wingdingsChar(code & 0xff) ?? "" : ""
  if (WINGDINGS2_FONT_RE.test(font ?? "")) return (code >= 0xf000 ? code <= 0xf0ff : code <= 0xff) ? WINGDINGS2[code & 0xff] ?? "" : ""
  if (DINGBAT_FONT_RE.test(font ?? "")) return ""
  if (isSymbolFont(font)) {
    const lo = code & 0xff
    const c = lo >= 0x20 && lo <= 0x7e ? SYMBOL_LO[lo - 0x20] : lo >= 0xa0 && lo <= 0xfe ? SYMBOL_HI[lo - 0xa0] : ""
    return c === "\0" ? "" : c
  }
  // 그 밖의 글꼴: F000–F0FF 는 기호 글꼴 글리프 자리(뜻을 모른다), 나머지는 유니코드 코드 포인트
  return code >= 0xf000 && code <= 0xf0ff ? "" : String.fromCharCode(code)
}

/** Symbol 글꼴로 적은 글의 U+F020~F0FF 를 Symbol 글꼴표로(모르는 글리프는 그대로). 글꼴을 보지 않는 공통 규칙(shared/pua.ts)은 한컴 문서
 *  실측대로 이 구간을 Wingdings 로 바꾸므로, 글꼴을 아는 PPTX·PPT 는 그 전에 건다: 종전엔 "pH ≤ 7, 25°C" 가 "pH ○ 7, 25⯐C" 였다.
 *  `ascii` 면 ASCII 글자(0x21~0x7E)도 같은 표로: 라틴 글꼴이 Symbol 인 run 은 "a" 를 α 로 그린다(Symbol 은 글자 코드 0x20~0xFF 자리에
 *  기호를 둔 글꼴이라 U+0061 과 U+F061 이 같은 글리프다). 종전엔 "α-amylase" 가 "a-amylase" 였다 */
export function symbolText(text: string, ascii = false): string {
  return text.replace(ascii ? /[\u0021-\u007e\uf020-\uf0ff]/g : /[\uf020-\uf0ff]/g, c => symbolChar("Symbol", c.charCodeAt(0).toString(16)) || c)
}

/** 글꼴 이름이 Symbol 인지 */
export const isSymbolFont = (name: string | null | undefined): boolean => /^\s*symbol\s*$/i.test(name ?? "")
