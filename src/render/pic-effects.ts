/**
 * 그림 효과(hp:effects)의 바깥 그림자와 부드러운 가장자리.
 *
 * 한컴 PDF 는 둘을 1비트 투명 그림으로 넣는다. 그것을 8×8 화소씩 평균해 정한 뜻(길이는 HWPUNIT, 100 = 1pt):
 *  - 그림자는 그림 상자를 direction(0 = 오른쪽, 90 = 아래) 쪽으로 distance 만큼 옮긴 것이고 사방으로 radius 만큼 번진다(표준편차 radius/2,
 *    상자는 사방 0.4pt 작다. 잰 값과 짙기 0.03 안쪽으로 같다). alpha 는 투명도라 0.8 이면 가장 짙은 데가 0.2 다
 *    (rhwp Worldcup_FIFA2010_32: 600·45도·300·0.5, aift 25쪽: 400·45도·1000·0.8, 보도자료 156782470 3쪽: 300·90도·300·0.5)
 *  - 부드러운 가장자리는 변에서 radius 의 0.62배 안쪽이 절반이고 1.3배 안쪽부터 온전하다(rhwp picture_soft_edge: 500, interview 1쪽: 1000)
 * 안쪽 그림자·크기·기울기·RGB 아닌 색은 PDF 짝이 있는 표본이 없어 그리지 않는다
 */
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { defOnce, type PaintBox, type PaintHost } from "./fill-paint.js"
import { num } from "./para-model.js"

const pt = (u: number): string => String(Math.round(u) / 100)
/** 흐림 반지름 상한(100pt). 래스터는 흐린 데를 화소로 펴므로 더 크면 그리지 않는다 */
const MAX_RADIUS = 10000
const real = (el: Element, attr: string): number => Number(el.getAttribute(attr) ?? NaN)

/** 문서 하나에서 흐릴 넓이의 상한(pt², A4 서른 쪽). 래스터는 흐린 데를 화소마다 계산한다(그림 32장 든 Worldcup_FIFA2010_32 쪽이 0.3쪽 넓이에 0.17초) */
const MAX_BLUR_AREA = 30 * 595 * 842

/** 상자를 흐려 칠한 사각형. 같은 크기는 필터 하나를 함께 쓴다. 문서의 흐림 상한을 넘으면 "" */
function blurredBox(b: PaintBox, sigma: number, fill: string, host: PaintHost): string {
  const m = sigma * 3
  host.blurred = (host.blurred ?? 0) + (b.w + m * 2) * (b.h + m * 2) / 1e4
  if (host.blurred > MAX_BLUR_AREA) { host.warn("blur", "그림 그림자·부드러운 가장자리가 너무 많아 일부를 그리지 않음"); return "" }
  const id = defOnce(host, `blur|${pt(sigma)}|${pt(b.w)}|${pt(b.h)}`, k =>
    `<filter id="${k}" filterUnits="userSpaceOnUse" x="${pt(-m)}" y="${pt(-m)}" width="${pt(b.w + m * 2)}" height="${pt(b.h + m * 2)}" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${pt(sigma)}"/></filter>`)
  return `<g transform="translate(${pt(b.x)} ${pt(b.y)})"><rect width="${pt(b.w)}" height="${pt(b.h)}"${fill} filter="url(#${id})"/></g>`
}
const inset = (b: PaintBox, d: number, dx = 0, dy = 0): PaintBox => ({ x: b.x + d + dx, y: b.y + d + dy, w: b.w - 2 * d, h: b.h - 2 * d })

function shadowSvg(sh: Element, b: PaintBox, host: PaintHost): string {
  const [alpha, radius, turn, far] = ["alpha", "radius", "direction", "distance"].map(k => real(sh, k)), box = inset(b, 40, far * Math.cos(turn * Math.PI / 180), far * Math.sin(turn * Math.PI / 180))
  const plain = ([["skew", 0], ["scale", 1]] as const).every(([name, v]) => { const e = findChildByLocalName(sh, name); return !e || real(e, "x") === v && real(e, "y") === v })
  const color = findChildByLocalName(sh, "effectsColor"), rgb = color?.getAttribute("type") === "RGB" ? findChildByLocalName(color, "rgb") : null
  if (sh.getAttribute("style") !== "OUTSIDE" || !plain || !rgb || !(alpha >= 0 && alpha < 1) || !(radius >= 0 && radius <= MAX_RADIUS) || !Number.isFinite(box.x + box.y) || !(box.w > 0 && box.h > 0)) return ""
  const hex = ["r", "g", "b"].map(k => Math.max(0, Math.min(255, Math.round(real(rgb, k)) || 0)).toString(16).padStart(2, "0")).join("")
  return blurredBox(box, radius / 2, ` fill="#${hex}" fill-opacity="${Math.round((1 - alpha) * 1000) / 1000}"`, host)
}

/** 글자처럼 취급한 그림이 줄에서 위·아래로 더 차지하는 높이. 줄은 그림자가 번진 데까지 담는다: 위는 번짐 − 아래로 옮긴 거리, 아래는 번짐 + 옮긴 거리
 *  (그림 안쪽이면 0)이고 테두리가 있으면 위아래로 굵기의 1.7배씩 더 든다. 가로는 그림 폭만 쓴다
 *  (저장된 줄과 한컴 PDF: rhwp Worldcup_FIFA2010_32 의 600·45도·300 그림 32개는 줄 = 그림 + 387 + 812, 그림 위 = 줄 위 + 3.9pt.
 *  보도자료 156782470 의 300·90도·300·테두리 113 그림은 줄 = 그림 + 192 + 792, 그림 위 = 줄 위 + 1.9pt) */
export function shadowReach(pic: Element): [above: number, below: number] {
  const fx = findChildByLocalName(pic, "effects"), sh = fx && findChildByLocalName(fx, "shadow")
  if (sh?.getAttribute("style") !== "OUTSIDE") return [0, 0]
  const [radius, turn, far] = ["radius", "direction", "distance"].map(k => real(sh, k)), down = far * Math.sin(turn * Math.PI / 180), line = findChildByLocalName(pic, "lineShape")
  if (!(radius >= 0 && radius <= MAX_RADIUS && Math.abs(down) <= MAX_RADIUS)) return [0, 0]
  const pen = line && line.getAttribute("style") !== "NONE" ? num(line, "width") * 1.7 : 0
  return [Math.trunc(Math.max(0, radius - down) + pen), Math.trunc(Math.max(0, radius + down) + pen)]
}

/** 그림 상자 b 의 효과: under 는 그림보다 먼저 그릴 것, attrs 는 그림을 감싸는 <g> 의 속성. 없으면 "" */
export function pictureEffects(pic: Element, b: PaintBox, host: PaintHost): { under: string; attrs: string } {
  const fx = findChildByLocalName(pic, "effects"), sh = fx && findChildByLocalName(fx, "shadow"), soft = fx && findChildByLocalName(fx, "softEdge")
  const r = soft ? real(soft, "radius") : 0, core = inset(b, r * 0.62)
  let attrs = ""
  if (r > 0 && r <= MAX_RADIUS && core.w > 0 && core.h > 0) {
    const open = blurredBox(core, r * 0.3, ` fill="#fff"`, host), box = `x="${pt(b.x)}" y="${pt(b.y)}" width="${pt(b.w)}" height="${pt(b.h)}"`
    if (open) attrs = ` mask="url(#${defOnce(host, `soft|${box}|${open}`, k => `<mask id="${k}" maskUnits="userSpaceOnUse" ${box}>${open}</mask>`)})"`
  }
  return { under: sh ? shadowSvg(sh, b, host) : "", attrs }
}
