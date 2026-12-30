/**
 * 쪽 위아래 가장자리에서 글자로 읽힌 둥근 무늬: 철할 때 뚫은 구멍 자국과 작은 원을 찍어 그린 로고. 인식기는 원을 "C"·"O"·"0" 으로 확신해 읽어
 * (.99 까지) 신뢰도로는 가리지 못한다. 가장자리 띠 안에서 줄 전체가 둥근 글자뿐이고 크기가 본문과 크게 다른 상자만 본다 (#515)
 */
import type { OcrItem } from "./engine-params.js"
import { grayCrop, inkStats } from "./ink.js"

/** 쪽 높이의 이만큼 위·아래 안에 통째로 든 상자만 본다 */
const BAND = 0.08
const ROUND = /^[CcOoQ0°○]+$/
/** 본문 줄 높이를 재는 데 쓸 줄 수 */
const MIN_BODY = 5
/** 점 하나의 높이 상한(본문 줄 높이의 배)과 로고로 볼 점 수. 하나뿐인 작은 "0"·"c" 는 눈금이나 각주 글자일 수 있어 그대로 둔다 */
const DOT = 0.5, MIN_DOTS = 3
/** 구멍의 높이 하한(본문 줄 높이의 배)과 잉크 비율 상한. 구멍은 가는 테두리만 찍혀 .07~.09 이고, 글자 "O"·"0" 506개는 95% 가 .175 를 넘었다 */
const HOLE = 1.2, HOLE_INK = 0.12

/** 글자가 아닌 둥근 무늬로 본 줄들 */
export function marginRings(items: OcrItem[], rgba: Uint8Array, width: number, height: number): Set<OcrItem> {
  const body = items.filter(it => it.w >= it.h * 3 && it.confidence >= 0.9).map(it => it.h).sort((a, b) => a - b)
  if (body.length < MIN_BODY) return new Set()
  const line = body[body.length >> 1], glyphs = (it: OcrItem) => it.text.replace(/\s/g, "")
  const round = items.filter(it => (it.y + it.h <= height * BAND || it.y >= height * (1 - BAND)) && ROUND.test(glyphs(it)))
  const dots = round.filter(it => it.h <= line * DOT)
  const holes = round.filter(it => glyphs(it).length === 1 && it.h >= line * HOLE && it.w <= it.h * 1.6 && it.h <= it.w * 1.6
    && inkStats(grayCrop(rgba, width, { x: Math.round(it.x), y: Math.round(it.y), w: Math.round(it.w), h: Math.round(it.h) })).inkRatio <= HOLE_INK)
  // 로고의 점은 모여 있다: 본문 줄 높이의 여섯 배 안에 다른 점이 둘 이상
  const near = (a: OcrItem, b: OcrItem) => Math.abs(a.x - b.x) <= line * 6 && Math.abs(a.y - b.y) <= line * 3
  const logo = dots.filter(a => dots.filter(b => near(a, b)).length >= MIN_DOTS)
  // 점 여럿을 한 줄로 묶어 읽은 "C0 00" 은 높이가 본문만 하다. 로고 점 옆이면 함께 뺀다
  return new Set([...holes, ...logo, ...round.filter(it => glyphs(it).length > 1 && logo.some(d => near(it, d)))])
}
