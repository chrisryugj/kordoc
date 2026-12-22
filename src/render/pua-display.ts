/**
 * 렌더에서만 쓰는 한컴 사용자 영역 글자의 모양. 파서의 mapPuaText 는 글(마크다운)로 읽을 표준 문자를 고르지만, 그려진 쪽은 모양이 같아야 한다:
 * 네모 안 숫자가 "③" 으로, 원 안 "인" 이 "(인)" 석 자로 나왔다(코리아 보도자료 156775902 6쪽, licbyl 14101507). 뷰어에 한컴 글꼴이 없어도 같게
 * 보이도록 글꼴 글리프 대신 벡터로 그린다. 자리·크기는 한컴 PDF 에 찍힌 글리프를 잰 값(em, 기준선 0, 아래가 +)이다
 */

import { mapPuaText, pairedNumber } from "../shared/pua.js"

/** 벡터로 그리는 기호: 채우는 경로(짝홀 규칙) + 그 안에 놓는 글. line 은 칸 폭 전체로 늘여 옆 칸과 이어지는 괘선 조각 */
export interface PuaMark { path?: string; text?: string; textSize?: number; textY?: number; line?: boolean }
export interface PuaDisplay { text?: string; mark?: PuaMark; /** 뒤 글자(일의 자리 조각)까지 한 기호 */ pair?: boolean; /** 바꿔 그린 글자가 칸에 붙는 쪽(없으면 가운데) */ anchor?: "start" | "end" }

const BOX = "M.04-.83H.955V.08H.04ZM.064-.806V.056H.931V-.806Z"
const ROUND = "M.156-.82H.846Q.966-.82 .966-.7V-.012Q.966.108 .846.108H.156Q.036.108 .036-.012V-.7Q.036-.82 .156-.82ZM.156-.787Q.069-.787 .069-.7V-.012Q.069.075 .156.075H.846Q.933.075 .933-.012V-.7Q.933-.787 .846-.787Z"
const CIRCLE = "M.055-.373A.445.445 0 1 0 .945-.373A.445.445 0 1 0 .055-.373ZM.08-.373A.42.42 0 1 1 .92-.373A.42.42 0 1 1 .08-.373Z"
const KEYBOX = "M.13-.816H.93Q1-.816 1-.74V.03Q1 .108 .92.108H.15Q.06.108 .06.02V-.74Q.06-.816 .13-.816ZM.13-.796Q.08-.796 .08-.74V0Q.08.06 .15.06H.89Q.95.06 .95 0V-.74Q.95-.796 .9-.796Z"

const CHECK = "M.074-.392 .15-.45Q.21-.41 .255-.255Q.43-.6 .725-.763L.748-.73Q.5-.49 .305-.18L.225-.124Q.165-.31 .074-.392Z"

const framed = (path: string, text: string): PuaMark => ({ path, text, textSize: 0.8, textY: -0.08 })
const shape = (path: string): PuaMark => ({ path })
const n3 = (v: number): number => Math.round(v * 1000) / 1000
const rule = (path: string): PuaMark => ({ path, line: true })
const disc = (cx: number, cy: number, r: number): PuaMark => shape(`M${n3(cx - r)} ${cy}A${r} ${r} 0 1 0 ${n3(cx + r)} ${cy}A${r} ${r} 0 1 0 ${n3(cx - r)} ${cy}Z`)
/** 왼쪽 위 (x, y)·한 변 a·굵기 t 인 빈 네모 */
const frame = (x: number, y: number, a: number, t: number): PuaMark =>
  shape(`M${x} ${y}H${n3(x + a)}V${n3(y + a)}H${x}ZM${n3(x + t)} ${n3(y + t)}V${n3(y + a - t)}H${n3(x + a - t)}V${n3(y + t)}Z`)

/** 괘선 조각(반각 칸): 가운데(.25, −.36)에서 왼·오른·위·아래로 뻗은 팔. t = 굵기 */
function arms(l: number, r: number, u: number, d: number, t: number): PuaMark {
  const a = n3(0.36 + t / 2), b = n3(0.36 - t / 2), x0 = n3(0.25 - t / 2), x1 = n3(0.25 + t / 2)
  const h = l || r ? `M${l ? 0 : x0}-${a}H${r ? 0.5 : x1}V-${b}H${l ? 0 : x0}Z` : ""
  // 겹치는 자리는 짝홀 규칙에서 비므로 세로 팔은 가로 팔(없으면 위 팔) 밖에서만 그린다
  const top = u ? `M${x0}-.85H${x1}V-${h ? a : b}H${x0}Z` : "", bot = d ? `M${x0}-${h || u ? b : a}H${x1}V.15H${x0}Z` : ""
  return rule(h + top + bot)
}

const MARKS: Record<number, PuaMark> = {
  0xf012b: framed(CIRCLE, "인"), 0xf0099: framed(CIRCLE, "인"), 0xf0095: framed(CIRCLE, "우"), 0xf0124: framed(CIRCLE, "예"),
  0xf00e1: framed(ROUND, "인"), 0xf00da: framed(ROUND, "예"), 0xf00c4: framed(ROUND, "목"), 0xf00c1: framed(ROUND, "끝"),
  // 마름모·세모 글머리(rhwp·코리아 보도자료 156782426 3쪽, 156776169 8쪽, 156775932 4쪽, licbyl 18010101 5쪽)
  0xf02ef: shape("M.486-.456 .624-.318 .486-.18 .348-.318Z"), 0xf02ee: shape("M.498-.684 .822-.36 .498-.036 .174-.36Z"),
  0xf02ec: shape("M.486-.48 .626-.34 .486-.2 .346-.34ZM.486-.44 .386-.34 .486-.24 .586-.34Z"),
  0xf02fb: shape("M.432-.48 .648-.354 .432-.228Z"), 0xf02fc: shape("M.01-.558 .49-.363 .01-.168Z"),
  // 둥근 모서리 빈 네모 글머리(rhwp hwp3-sample16 18쪽)
  0xf03c5: shape(KEYBOX), 0xf03da: shape(KEYBOX), 0xf03ff: shape(KEYBOX),
  0xf02eb: shape("M.21-.63H.76V-.08H.21ZM.27-.57V-.14H.7V-.57Z"), 0xf031c: shape("M0-.35H.49V.14H0Z"),
  // 검은 네모 안 흰 화살표(156782262 4쪽), 굵은 화살표
  0xf007e: shape("M.036-.775H.94V.11H.036ZM.216-.522V-.168H.48V.005L.81-.345 .48-.695V-.522Z"),
  0xf007f: shape("M.036-.775H.94V.11H.036ZM.311-.595V-.331H.138L.488-.001 .838-.331H.665V-.595Z"),
  0xf0039: shape("M.03-.34 .42-.73V-.51H.94V-.17H.42V.05Z"), 0xf003a: shape("M.485-.79 .875-.4H.655V.12H.315V-.4H.095Z"),
  0xf003b: shape("M.485.11 .875-.28H.655V-.8H.315V-.28H.095Z"),
  // 겹낫표(156766005 1쪽)
  0xf0854: shape("M.144-.816H.45V-.696H.276V-.34H.144ZM.18-.78V-.376H.24V-.732H.414V-.78Z"),
  0xf0855: shape("M.09-.018H.27V-.372H.396V.1H.09ZM.126.018V.064H.36V-.336H.306V.018Z"),
  0xf0806: arms(0, 1, 0, 1, 0.045), 0xf0807: arms(1, 1, 0, 1, 0.045), 0xf0808: arms(1, 0, 0, 1, 0.045), 0xf080c: arms(0, 1, 1, 0, 0.045),
  0xf080e: arms(1, 0, 1, 0, 0.045), 0xf0810: arms(0, 0, 1, 1, 0.045), 0xf080f: arms(1, 1, 0, 0, 0.045), 0xf0848: arms(1, 1, 0, 0, 0.045),
  0xf0811: arms(0, 1, 0, 1, 0.084), 0xf0817: arms(0, 1, 1, 0, 0.084), 0xf081a: arms(1, 1, 0, 0, 0.084),
  0xf081c: rule("M0-.38H.05V-.34H0ZM.1-.38H.15V-.34H.1ZM.2-.38H.25V-.34H.2ZM.3-.38H.35V-.34H.3ZM.4-.38H.45V-.34H.4Z"),
  0xf0827: rule("M0-.45H.5V-.405H0ZM0-.315H.5V-.27H0Z"), 0xf0832: rule("M0-.45H.5V-.405H0ZM0-.315H.5V-.27H0Z"),
  // 기호 글꼴 자리(U+F020~F0FF)의 점·네모·마름모·화살표. 본문 글꼴의 비슷한 글자로 바꾸면 폭이 달라 눌리거나(rhwp issue8891 140쪽 글머리 "•")
  // 크기가 달랐다. 문서 207건의 화살표(U+F0E8)와 글머리 점·네모가 대부분이다
  0xf06c: disc(0.366, -0.367, 0.289), 0xf09e: disc(0.158, -0.361, 0.071), 0xf09f: disc(0.229, -0.367, 0.146), 0xf0b7: disc(0.234, -0.279, 0.179),
  0xf06d: shape("M.087-.411A.31.31 0 1 0 .707-.411A.31.31 0 1 0 .087-.411ZM.132-.411A.265.265 0 1 1 .662-.411A.265.265 0 1 1 .132-.411ZM.632-.613A.31.31 0 1 1 .327-.109A.31.31 0 0 0 .632-.613Z"),
  0xf06e: shape("M.087-.651H.663V-.072H.087Z"), 0xf0a7: shape("M.074-.514H.383V-.205H.074Z"), 0xf0a0: shape("M.086-.434H.23V-.287H.086Z"),
  0xf06f: frame(0.087, -0.735, 0.702, 0.096), 0xf0a8: frame(0.087, -0.721, 0.72, 0.062), 0xf0fa: frame(0.054, -0.506, 0.289, 0.05),
  0xf0a1: shape("M.085-.367A.352.37 0 1 0 .789-.367A.352.37 0 1 0 .085-.367ZM.147-.367A.29.308 0 1 1 .727-.367A.29.308 0 1 1 .147-.367Z"),
  0xf071: shape("M.087-.719H.722L.81-.623V.002H.183L.087-.094ZM.145-.661V-.142H.674V-.661Z"), 0xf072: shape("M.087.002H.722L.81-.094V-.719H.183L.087-.623ZM.145-.056V-.575H.674V-.056Z"),
  0xf076: shape("M.447-.722 .597-.572 .447-.422 .297-.572ZM.447-.3 .597-.15 .447 0 .297-.15ZM.236-.511 .386-.361 .236-.211 .086-.361ZM.658-.511 .808-.361 .658-.211 .508-.361Z"),
  0xf077: shape("M.293-.559 .495-.355 .293-.151 .091-.355Z"),
  0xf0e2: shape("M.397-.811H.494V-.185L.808-.5V-.365L.446 0 .083-.365V-.5L.397-.185Z"),
  0xf0e8: shape("M.324-.761H.613L.941-.376 .613 0H.324L.555-.28H.084V-.482H.555Z"), 0xf0e7: shape("M.696-.761H.407L.084-.376 .407 0H.696L.465-.28H.936V-.482H.465Z"),
  0xf0ea: shape("M.083-.648V-.352L.446-.002 .809-.352V-.648L.547-.395V-.898H.345V-.395Z"), 0xf0e9: shape("M.083-.252V-.548L.446-.898 .809-.548V-.252L.547-.505V-.002H.345V-.505Z"),
  0xf0f0: shape("M.086-.505H.51V-.669L.807-.36 .51-.051V-.236H.086ZM.128-.463V-.278H.552V-.157L.747-.36 .552-.565V-.463Z"),
  0xf0ef: shape("M.807-.505H.383V-.669L.086-.36 .383-.051V-.236H.807ZM.765-.463V-.278H.341V-.157L.146-.36 .341-.565V-.463Z"),
  0xf0f1: shape("M.268.004V-.41H.105L.41-.716 .715-.41H.552V.004ZM.31-.038H.51V-.452H.613L.41-.656 .207-.452H.31Z"),
  0xf0f2: shape("M.242-.751V-.29H.076L.397.019 .718-.29H.552V-.751ZM.302-.691H.492V-.23H.57L.397-.063 .224-.23H.302Z"),
  0xf0fc: shape(CHECK), 0xf0fe: shape("M.085-.737H.72L.76-.777 .79-.765V.003H.085ZM.15-.672V-.062H.725V-.62Q.52-.4 .4-.17L.32-.115Q.28-.27 .19-.36L.265-.42Q.33-.37 .365-.25Q.49-.5 .655-.672Z"),
}

/** 전각 따옴표: 여는 쪽은 칸 오른쪽(잉크 0.60~0.87em), 닫는 쪽은 왼쪽(0.07~0.34em)에 놓인다(156775878 2쪽 "“0”") */
const QUOTES: Record<number, [string, "start" | "end"]> = { 0xf0850: ["‘", "end"], 0xf0851: ["’", "start"], 0xf0852: ["“", "end"], 0xf0853: ["”", "start"] }

/** 글꼴에 흔한 글자로 바꿔 그리는 것 */
const TEXTS: Record<number, string> = {
  0xf0034: "←", 0xf0036: "↓", 0xf0004: "≥", 0xf0040: "∽", 0xf028: "☎",
  // 옛한글 "ᄒᆞᆫ"(한컴 이름의 첫 글자, rhwp Hyper(hwp2010) 1쪽)
  0xf53a: "\u1112\u119e\u11ab",
}

/** 사용자 영역 글자 → 그릴 모양. next 는 바로 뒤 글자(두 자리 번호의 일의 자리 조각). 모르는 글자는 undefined(글꼴에 맡긴다) */
export function puaDisplay(cp: number, next?: number): PuaDisplay | undefined {
  const mark = MARKS[cp]
  if (mark) return { mark }
  if (QUOTES[cp]) return { text: QUOTES[cp][0], anchor: QUOTES[cp][1] }
  if (cp in TEXTS) return { text: TEXTS[cp] }
  // 네모 안 숫자: 한 자리(U+F02B0~B9), 십의 자리 조각(U+F02BA~C2) + 일의 자리(U+F02C3~CC)
  if (cp >= 0xf02b0 && cp <= 0xf02b9) return { mark: { path: BOX, text: String(cp - 0xf02b0) } }
  if (cp >= 0xf02ba && cp <= 0xf02c2) {
    const tens = cp - 0xf02b9, units = next !== undefined && next >= 0xf02c3 && next <= 0xf02cc ? next - 0xf02c3 : undefined
    return units === undefined ? { mark: { path: BOX, text: String(tens) } } : { mark: { path: BOX, text: `${tens}${units}` }, pair: true }
  }
  const ch = String.fromCodePoint(cp)
  const pair = next === undefined ? undefined : pairedNumber(ch, String.fromCodePoint(next))
  if (pair !== undefined) return { text: pair, pair: true }
  const text = mapPuaText(ch)
  return text === ch ? undefined : { text }
}

/** 기호를 글자 자리(x, 기준선 y)에 그린다. size 글자 크기·w 칸 폭(HWPUNIT), ratio 장평 */
export function puaMarkSvg(m: PuaMark, x: number, y: number, size: number, w: number, ratio: number, color: string, family: string | undefined, bold: boolean): string {
  const n = (v: number): string => String(Math.round(v * 1000) / 1000)
  const s = size / 100, sx = m.line ? w / 100 / 0.5 : s * ratio
  // 진하게는 획을 0.025em 두껍게(rhwp 148751598 2쪽). 네모 안 숫자의 네모는 함초롬 글꼴이 한컴바탕보다 그만큼 두껍다(156775902 3쪽)
  const heavy = bold || (m.path === BOX && !!family?.startsWith("'HCR"))
  let out = m.path ? `<path transform="matrix(${n(sx)} 0 0 ${n(s)} ${n(x / 100)} ${n(y / 100)})" d="${m.path}" fill="${color}" fill-rule="evenodd"${heavy ? ` stroke="${color}" stroke-width="0.025"` : ""}/>` : ""
  if (m.text) {
    // 두 자리 숫자는 폭만 좁힌 글자다(mel-001 16쪽 15pt "10": 높이 9.4pt, 두 글자 폭 9.25pt)
    const digits = /^\d/.test(m.text), two = m.text.length > 1, ts = m.textSize ?? (two ? 0.94 : 0.86), ty = m.textY ?? (two ? -0.04 : -0.05)
    const cx = digits ? 0.497 : 0.5
    out += `<text transform="matrix(${n(two ? ratio * 0.66 : ratio)} 0 0 1 ${n((x + cx * size * ratio) / 100)} ${n((y + ty * size) / 100)})" x="0" y="0" font-size="${n(ts * s)}" text-anchor="middle"${family ? ` font-family="${family}"` : ""}${bold ? ` font-weight="bold"` : ""} fill="${color}">${m.text}</text>`
  }
  return out
}
