/**
 * 한컴 전용(HFT) 글꼴의 기호를 대신 그리는 글꼴·크기·높이. HFT 는 다른 프로그램이 쓸 글꼴 파일이 없어 글이 닮은 TTF(휴먼명조·HY중고딕)로 그리는데,
 * 그 글꼴의 기호는 모양과 자리가 달랐다: ○ 가 1.4배, 「 가 한 글자 높이, ～ 가 글자 위쪽이었고 가운뎃점은 제 칸 밖에 찍혔다.
 *
 * 한컴 PDF 106문서에서 한양신명조·한양중고딕 기호의 잉크 상자를 재어 글꼴 18종의 같은 글자와 비교했다. 거의 모두 제 칸 가운데에 놓은 한컴바탕의 글자와
 * 0.03em 안에서 같고(두 글꼴의 기호는 서로 같다), 아래 표의 글자만 크기·높이·글꼴이 다르다. 신명 계열 HFT 에는 기호가 없어 한컴도 한컴바탕의 글자를 찍는다
 */

import { hancomLangOf } from "./reflow-glyph.js"
import { isSerifFace } from "./head-styles.js"

/** 글자 하나를 제 칸에 놓는 꼴. family 가 없으면 글자 모양의 글꼴 그대로 */
export interface StandIn { family?: string; /** 글자 크기 배율 */ zoom?: number; /** 기준선 위로 올리는 몫(em) */ lift?: number; /** 칸에서 놓는 쪽(기본 가운데) */ anchor?: "start" | "middle"; /** 획이 굵어 진하게 찍는다 */ heavy?: boolean }

const BATANG = "'Haansoft Batang','HCR Batang','Batang',serif", DOTUM = "'Haansoft Dotum','HCR Dotum','Dotum',sans-serif"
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
/** HCI Poppy 의 따옴표: 글처럼 Times New Roman 이고 그 글꼴의 것보다 높이 있다(한컴 PDF 9문서) */
const POPPY = new Map<number, StandIn>([[0x2018, { zoom: 1.1 }], [0x2019, { zoom: 1.1 }], [0x201c, { lift: 0.08, anchor: "start" }], [0x201d, { lift: 0.08, anchor: "start" }]])

/** 글꼴 파일이 없는 한글 HFT 글꼴의 이름. HCI 영문 글꼴은 닮은 TTF 가 글자까지 맞아 뺀다 */
export const HFT = /^(한양|신명 |#|명조$|고딕$|신명조$|중고딕$|견고딕$|견명조$)/
/** 기호 칸의 글자(빈칸 종류·전각 숫자와 로마자·그리스·키릴 글자 빼고)와 영문 칸의 · × ÷ ± */
const isSymbol = (cp: number): boolean => cp === 0xb7 || cp === 0xb1 || cp === 0xd7 || cp === 0xf7 ||
  ((cp >= 0x2010 && cp <= 0x2027 && !(cp >= 0x2018 && cp <= 0x201f)) || (cp >= 0x2030 && cp <= 0x205e) || (cp >= 0x2070 && cp < 0x27c0) || (cp >= 0x3001 && cp < 0x3400) || (cp >= 0xff01 && cp <= 0xffe6)) &&
  hancomLangOf(cp) === "symbol" && !(cp >= 0xff10 && cp <= 0xff19) && !(cp >= 0xff21 && cp <= 0xff3a) && !(cp >= 0xff41 && cp <= 0xff5a)

/** 글꼴 face 의 글자 cp 를 다른 꼴로 그려야 하면 그 꼴 */
export function hftSymbol(cp: number, face: string): StandIn | undefined {
  if (cp < 0xb1 || (cp >= 0x3400 && cp < 0xff01)) return undefined
  if (cp >= 0x2018 && cp <= 0x201d && /^HCI Poppy/.test(face)) return POPPY.get(cp)
  if (!HFT.test(face)) return undefined
  if (cp === 0xff5e && face === "신명 태그래픽") return { family: DOTUM, zoom: 1.5, lift: -0.175, heavy: true }
  // # 글꼴의 기호는 한양 글꼴의 것과 같다(#신명조 「」). 굵은 한양견고딕·한양견명조의 따옴표는 모양이 달라 여기서 다루지 않는다(text-run 의 quoteFamily)
  if (!/^(한양|#)/.test(face) || (cp >= 0x2018 && cp <= 0x201d && !/^한양(신명조|중고딕)$/.test(face))) return isSymbol(cp) ? { family: BATANG } : undefined
  return (isSerifFace(face) ? SERIF : GOTHIC).get(cp) ?? HANYANG.get(cp) ?? (isSymbol(cp) ? { family: BATANG } : undefined)
}
