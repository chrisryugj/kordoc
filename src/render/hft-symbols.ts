/**
 * 한컴 전용(HFT) 글꼴의 기호를 대신 그리는 글꼴·크기·높이. HFT 는 다른 프로그램이 쓸 글꼴 파일이 없어 글이 닮은 TTF(휴먼명조·HY중고딕)로 그리는데,
 * 그 글꼴의 기호는 모양과 자리가 달랐다: ○ 가 1.4배, 「 가 한 글자 높이, ～ 가 글자 위쪽이었고 가운뎃점은 제 칸 밖에 찍혔다.
 *
 * 한컴 PDF 106문서에서 한양신명조·한양중고딕 기호의 잉크 상자를 재어 글꼴 18종의 같은 글자와 비교했다. 거의 모두 제 칸 가운데에 놓은 한컴바탕의 글자와
 * 0.03em 안에서 같고(두 글꼴의 기호는 서로 같다), 아래 표의 글자만 크기·높이·글꼴이 다르다. 신명 계열 HFT 에는 기호가 없어 한컴도 한컴바탕의 글자를 찍는다
 */

import { hancomLangOf } from "./reflow-glyph.js"
import { isSerifFace } from "./head-styles.js"
import { nameTable } from "../shared/name-table.js"

/** 글자 하나를 제 칸에 놓는 꼴. family 가 없으면 글자 모양의 글꼴 그대로 */
export interface StandIn { family?: string; /** 바꿔 그리는 글자 */ ch?: string; /** 글자 크기 배율 */ zoom?: number; /** 기준선 위로 올리는 몫(em) */ lift?: number; /** 오른쪽으로 옮기는 몫(em) */ shift?: number; /** 칸에서 놓는 쪽(기본 가운데) */ anchor?: "start" | "middle"; /** 획이 굵어 진하게 찍는다 */ heavy?: boolean; /** 기울여 찍는다 */ italic?: boolean }

const BATANG = "'Haansoft Batang','HCR Batang','Batang',serif", DOTUM = "'Haansoft Dotum','HCR Dotum','Dotum',sans-serif"
const TIMES = `'Times New Roman',${BATANG}`, ARIAL = `Arial,${DOTUM}`
/** 얇은 괄호와 고딕 단위 기호. 궁서는 굴림과 같은 괄호를 가진다 */
const GULIM = `'Gulim','Gungsuh',${BATANG}`

/** [글자들, 배율, 올림, 글꼴, 그 밖] */
type Row = [chars: string, zoom: number, lift: number, family?: string, more?: StandIn]
const table = (rows: Row[]): Map<number, StandIn> => new Map(rows.flatMap(([chars, zoom, lift, family, more]) => [...chars].map((ch): [number, StandIn] =>
  [ch.codePointAt(0)!, { family: family ?? BATANG, ...(zoom !== 1 ? { zoom } : {}), ...(lift ? { lift } : {}), ...more }])))

/** 한양 HFT 의 기호 가운데 한컴바탕의 글자와 다른 것 */
const HANYANG = table([
  ["「」『』〔〕…₩", 1, 0, GULIM], ["【】《》", 1, -0.03, GULIM], ["〈〉", 1.06, -0.055, GULIM],
  // 반각 낫표는 획이 전각 낫표의 두 배로 굵다
  ["｢", 0.8, 0.095, DOTUM, { anchor: "start", heavy: true }], ["｣", 0.8, -0.04, DOTUM, { heavy: true }],
  ["○", 0.76, 0.075], ["〇", 1.26, -0.06], ["◦", 1.13, -0.05], ["□■", 1.08, -0.04], ["▪", 0.51, 0.165],
  ["△", 0.87, 0.025], ["▲", 1.22, -0.12], ["▷▶", 1.25, -0.12], ["▴", 1.2, -0.04],
  ["→←↑↓↔", 1, -0.05], ["⇒", 1, -0.06], ["⇨", 1, -0.04], ["➡", 1.35, -0.09],
  // U+2024 는 가운뎃점으로 그린다(text-run). 전각 칸의 이 점은 반각 "·" 보다 크다
  ["\u2024", 1.25, -0.105],
  ["×", 0.68, 0.1], ["±", 0.74, 0.07], ["÷", 0.71, 0.1],
  ["＋", 1.11, -0.04], ["－", 1.12, -0.04], ["＝", 1.1, -0.05], ["–", 0.77, 0.07], ["\u2014", 0.73, 0.08], ["〜", 0.96, 0.04],
  ["㉠㉡㉢㉣㉤㉥㉦㉧㉨㉩㉪㉫㉬㉭㉮㉯㉰㉱㉲㉳㉴㉵㉶㉷㉸㉹㉺㉻", 1, 0.04],
])
const SERIF = table([
  ["‘’", 1.09, -0.085], ["“”", 1.18, -0.15],
  ["ㆍ", 1, 0, "'Batang','Haansoft Batang','BatangChe',serif"],
])
const GOTHIC = table([
  ["·", 1, 0, DOTUM], ["‘“", 1, -0.07, DOTUM], ["’”", 1, -0.04, DOTUM],
  ["①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮", 0.93, 0.02, GULIM],
  ["㎜㎝㎏㎡㎢㎥", 1, 0.12, GULIM], ["㎞", 1, 0.19, GULIM],
  ["ㆍ", 1, 0, "'Dotum','Haansoft Dotum','DotumChe',sans-serif"],
])
/** HCI Poppy 의 따옴표: 글처럼 Palatino 의 모양이고 그 글꼴의 것보다 조금 높다(한컴 PDF 40문서) */
const POPPY = new Map<number, StandIn>([0x2018, 0x2019, 0x201c, 0x201d].map(cp => [cp, { lift: 0.035 }]))
/** 글자 모양의 글꼴 그대로 제 칸 왼쪽에서 */
const OWN: StandIn = { family: undefined, anchor: "start" }
/** 한양 HFT 의 아스키 부호 가운데 글을 대신 그리는 글꼴의 것과 모양이나 높이가 다른 것(한컴 PDF 40문서의 잉크 상자). 따옴표는 기운 획이고 ~ 는 글자
 *  위쪽, * 는 글자 가운데에 있다. 한양중고딕의 괄호 [ ] 는 칸이 0.25em 인데 한컴돋움의 것은 0.5em 이라 뒤 글자를 덮었다 */
const ASCII: Record<string, Map<number, StandIn>> = nameTable({
  "한양신명조": table([
    ["'", 1, 0.035, TIMES, { italic: true, anchor: "start" }], ["\"", 1, 0.035, TIMES, { italic: true, anchor: "start", shift: -0.075 }],
    ["~", 0.9, 0.415, TIMES], ["<>", 1.25, -0.07, TIMES], ["*", 1.05, -0.03],
  ]),
  "한양중고딕": table([
    ["'", 0.95, 0.03, ARIAL, { italic: true, anchor: "start", shift: -0.06 }], ["\"", 0.95, 0.03, ARIAL, { italic: true, anchor: "start", shift: -0.05 }],
    ["~", 0.8, 0.36, DOTUM], ["<>", 0.95, 0.01, DOTUM], ["*", 0.8, 0.05, DOTUM], ["[]", 1, 0, DOTUM, { shift: 0.01 }],
  ]),
  // 괄호와 빗금·붙임표는 HY견고딕의 것을 0.95배로 줄인 모양이다(그대로 두면 다른 넓이가 em² 의 3.3~15.6%, 줄이고 옮기면 1.4~2.4%)
  "한양견고딕": table([
    ["'\"", 0.9, 0.06, ARIAL, { italic: true, heavy: true, anchor: "start", shift: -0.075 }], ["~", 0.95, 0.3, ARIAL, { heavy: true }],
    ["(", 0.95, 0, undefined, { ...OWN, shift: -0.04 }], ["[", 0.95, 0, undefined, { ...OWN, shift: -0.07 }], [")]/", 0.95, 0, undefined, { ...OWN, shift: -0.01 }],
    ["-", 0.95, -0.015, undefined, { ...OWN, shift: -0.05 }],
  ]),
  // 글자는 닮은 TTF 와 0.02em 안에서 같고 이 부호들만 크기나 자리가 다르다(다른 넓이가 em² 의 % 로 + 10.0 → 2.5, = 13.5 → 6.8, < 6.0 → 2.1, / 11.6 → 3.4, % 12.1 → 8.1)
  "HCI Poppy": table([
    ["+", 1.1, 0.02, undefined, { ...OWN, shift: 0.03 }], ["=", 1.1, 0.01, undefined, { ...OWN, shift: 0.02 }], ["<>", 1.08, 0, undefined, { ...OWN, shift: 0.03 }],
    // 진하게 / 의 칸은 0.3em 인데 글자는 보통 굵기처럼 칸 앞에서 시작해 뒤 글자를 덮는다(한컴 PDF 156775763 3쪽 등 7문서)
    ["%", 0.9, 0.05, undefined, { ...OWN, shift: 0.05 }], ["/", 1, -0.07, `'HCR Batang',${TIMES}`, { anchor: "start", shift: -0.01 }],
  ]),
  "HCI Hollyhock": table([[")", 1.05, -0.02, undefined, { ...OWN, shift: -0.06 }], ["%", 0.95, 0.02, undefined, { ...OWN, shift: 0.03 }]]),
})
/** 영문·숫자만 다른 글꼴로 진하게 그리는 HFT. 한양견고딕의 것은 모양과 폭이 Arial 의 굵은 글꼴과 같다(한컴 PDF 51자의 다른 넓이가 em² 의 5.0%.
 *  HY견고딕의 것은 7% 크고 칸도 넓어 10.1%) */
export const BOLD_LATIN: Record<string, string> = nameTable({ "한양견고딕": ARIAL })

/** 글꼴 파일이 없는 한글 HFT 글꼴의 이름. HCI 영문 글꼴은 닮은 TTF 가 글자까지 맞아 뺀다 */
export const HFT = /^(한양|신명 |#|명조$|고딕$|신명조$|중고딕$|견고딕$|견명조$)/
/** 기호 칸의 글자(빈칸 종류·전각 숫자와 로마자·그리스·키릴 글자 빼고)와 영문 칸의 · × ÷ ± */
const isSymbol = (cp: number): boolean => cp === 0xb7 || cp === 0xb1 || cp === 0xd7 || cp === 0xf7 ||
  ((cp >= 0x2010 && cp <= 0x2027 && !(cp >= 0x2018 && cp <= 0x201f)) || (cp >= 0x2030 && cp <= 0x205e) || (cp >= 0x2070 && cp < 0x27c0) || (cp >= 0x3001 && cp < 0x3400) || (cp >= 0xff01 && cp <= 0xffe6)) &&
  hancomLangOf(cp) === "symbol" && !(cp >= 0xff10 && cp <= 0xff19) && !(cp >= 0xff21 && cp <= 0xff3a) && !(cp >= 0xff41 && cp <= 0xff5a)

/** 글꼴 face 의 글자 cp 를 다른 꼴로 그려야 하면 그 꼴 */
export function hftSymbol(cp: number, face: string): StandIn | undefined {
  // 영문 HCI 글꼴의 ' 와 ` 는 둥근 따옴표다(한컴 PDF: HCI Poppy 의 ' 10자는 Palatino 의 ’ 와 같은 글자)
  if ((cp === 0x27 || cp === 0x60) && /^HCI /.test(face)) return { ch: cp === 0x27 ? "’" : "‘", ...(/^HCI Poppy/.test(face) ? POPPY.get(0x2019) : {}) }
  if (cp < 0x80) return ASCII[face]?.get(cp)
  if (cp < 0xb1 || (cp >= 0x3400 && cp < 0xff01)) return undefined
  if (cp >= 0x2018 && cp <= 0x201d && /^HCI Poppy/.test(face)) return POPPY.get(cp)
  if (!HFT.test(face)) return undefined
  if (cp === 0xff5e && face === "신명 태그래픽") return { family: DOTUM, zoom: 1.5, lift: -0.175, heavy: true }
  // # 글꼴의 기호는 한양 글꼴의 것과 같다(#신명조 「」). 굵은 한양견고딕·한양견명조의 따옴표는 모양이 달라 여기서 다루지 않는다(text-run 의 quoteFamily)
  if (!/^(한양|#)/.test(face) || (cp >= 0x2018 && cp <= 0x201d && !/^한양(신명조|중고딕)$/.test(face))) return isSymbol(cp) ? { family: BATANG } : undefined
  return (isSerifFace(face) ? SERIF : GOTHIC).get(cp) ?? HANYANG.get(cp) ?? (isSymbol(cp) ? { family: BATANG } : undefined)
}
