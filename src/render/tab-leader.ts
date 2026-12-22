/**
 * 탭 채움(목차 점선 등) → SVG. 채우는 구간은 종류와 상관없이 [탭 시작 + 1/4 글자, 탭 끝 − 1/4 글자], 높이는 글자 상자 가운데(기준선 위 0.35 글자)다.
 *
 * 같은 판 한컴 PDF 실측:
 *  - DASH(번호 3, 점선)는 선이 아니라 가운뎃점 글자다. 1/4 글자 칸이 구간에 드는 만큼 넣고 첫 칸은 구간 앞, 끝 칸은 구간 끝에 맞춰
 *    고르게 나눈다(1,062줄 가운데 1,053줄의 점 개수가 같고 간격 차이 0.11pt 이내. 장평·자간은 걸리지 않는다)
 *  - SOLID 는 0.12mm 선(6줄), CIRCLE 은 글자 크기와 상관없이 지름 1.2pt 점을 구간 앞에서부터 3pt 마다, 가운데가 구간 끝보다 앞일 때까지(14pt·20pt 글 10줄)
 */
import { escapeXml } from "../hwpx/gen-ids.js"
import { BORDER_TYPES } from "../hwp5/to-hwpx/util.js"
import type { RenderCharStyle } from "./head-styles.js"
import { lineSvg } from "./line-style.js"
import { glyphWidth } from "./reflow.js"

const n = (v: number, d: number): string => String(Number(v.toFixed(d)))

/** kind: hp:tab 의 leader(번호 또는 이름). x0·x1: 탭 시작·끝, y: 기준선(HWPUNIT). 채울 자리가 없으면 "" */
export function tabLeader(kind: string, x0: number, x1: number, y: number, st: RenderCharStyle): string {
  const type = /^\d+$/.test(kind) ? BORDER_TYPES[Number(kind)] : kind.toUpperCase()
  const em = st.height, a = x0 + em / 4, b = x1 - em / 4, mid = y - em * 0.35, color = escapeXml(st.color ?? "#000000")
  if (!type || type === "NONE" || b <= a) return ""
  /** 지름 d 인 점 count 개를 first 부터 step 마다 — 길이 0 인 토막에 둥근 끝을 준 점선 하나 */
  const dots = (first: number, step: number, count: number, d: number): string => count < 1 ? "" :
    `<line x1="${n(first / 100, 2)}" y1="${n(mid / 100, 2)}" x2="${n((first + step * (count - 0.5)) / 100, 2)}" y2="${n(mid / 100, 2)}" stroke="${color}" stroke-width="${n(d / 100, 2)}" stroke-linecap="round" stroke-dasharray="0,${n(step / 100, 4)}"/>`
  if (type === "DASH") {
    // 구간이 칸의 정수배일 때 반올림으로 하나 모자라지 않게 0.02칸을 더해 준다
    const count = Math.floor((b - a) / (em / 4) + 0.02)
    return dots(a + glyphWidth("·", st).w / 2, count > 1 ? (b - a - em / 4) / (count - 1) : em / 4, count, em * (st.bold ? 0.135 : 0.115))
  }
  if (type === "CIRCLE") return dots(a, 300, Math.ceil((b - a) / 300 - 0.02), 120)
  return lineSvg(a, mid, b, mid, { type, widthPt: 0.34, color })
}
