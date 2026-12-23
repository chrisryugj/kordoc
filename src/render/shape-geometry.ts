/** HWPX drawing geometry, shared by the page renderer's shape regions. Paints live in shape-draw.ts */
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { elements, ln, num, type ParaObj } from "./para-model.js"

const pt = (u: number): string => String(Math.round(u) / 100)
export const SHAPE_TAGS = new Set(["rect", "ellipse", "line", "connectLine", "polygon", "curv", "curve", "arc"])
export interface RegionRotation { angle: number; cx: number; cy: number }
/** SVG matrix(a b c d e f) — x' = a·x + c·y + e, y' = b·x + d·y + f (HWPUNIT) */
export type Affine = [number, number, number, number, number, number]
interface Box { x: number; y: number; w: number; h: number }
export function rotatedBounds(box: Box, rotations: Array<RegionRotation | Affine>): Box {
  if (!rotations.length) return box
  let points = [[box.x, box.y], [box.x + box.w, box.y], [box.x + box.w, box.y + box.h], [box.x, box.y + box.h]]
  // SVG nested groups apply the innermost transform first.
  for (let i = rotations.length - 1; i >= 0; i--) {
    const r = rotations[i]
    if (Array.isArray(r)) { points = points.map(([x, y]) => [r[0] * x + r[2] * y + r[4], r[1] * x + r[3] * y + r[5]]); continue }
    const { angle, cx, cy } = r
    const a = angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a)
    points = points.map(([x, y]) => [cx + c * (x - cx) - s * (y - cy), cy + s * (x - cx) + c * (y - cy)])
  }
  const x = Math.min(...points.map(p => p[0])), y = Math.min(...points.map(p => p[1]))
  return { x, y, w: Math.max(...points.map(p => p[0])) - x, h: Math.max(...points.map(p => p[1])) - y }
}
export function mulAffine(m: Affine, n: Affine): Affine {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]
}

/**
 * 묶음 안 개체의 renderingInfo — transMatrix·scaMatrix·rotMatrix 를 적힌 순서로 곱하면 개체 원본(orgSz) 좌표가 최상위 묶음의
 * 상자 좌표로 간다(e1 e2 e3 / e4 e5 e6 = x'·y' 행). 위례선 트램 보도자료 지도 묶음 실측: 지도 사진 48443×63972 → 0~42907 × 0~44754
 * (최상위 묶음 curSz 42907×44780), 노선 곡선 첫 점 → 지도 폭 0.77 지점(한컴 PDF 와 같다). 행렬이 없으면 null
 */
export function renderingMatrix(el: Element): Affine | null {
  const info = findChildByLocalName(el, "renderingInfo")
  if (!info) return null
  let m: Affine | null = null
  // 크기·회전 짝은 점에 크기를 먼저, 회전을 나중에 건다(R·S) — 한컴 PDF: 270° 회전 사진(세로 스캔 59580×84180)의 둘째 짝 크기가
  // 13889×21422 로 줄인 뒤 돌려 묶음 틀 21422×13889 를 꽉 채운다. 적힌 순서(S·R)로 곱하면 돌린 뒤 줄여 틀 밖으로 비뚤어졌다
  let pendingS: Affine | null = null
  const apply = (n: Affine): void => { m = m ? mulAffine(m, n) : n }
  for (const c of elements(info)) {
    const tag = ln(c)
    if (tag !== "transMatrix" && tag !== "scaMatrix" && tag !== "rotMatrix") continue
    const n: Affine = [num(c, "e1", 1), num(c, "e4"), num(c, "e2"), num(c, "e5", 1), num(c, "e3"), num(c, "e6")]
    if (tag === "scaMatrix") { if (pendingS) apply(pendingS); pendingS = n; continue }
    if (tag === "rotMatrix" && pendingS) { apply(mulAffine(n, pendingS)); pendingS = null; continue }
    apply(n)
  }
  if (pendingS) apply(pendingS)
  return m
}

export interface ObjectGeometry {
  x: number; y: number; w: number; h: number
  bbox: { x: number; y: number; w: number; h: number }
  transform: string
  rotation?: RegionRotation
}

/**
 * 회전 개체 — 한컴 저장본은 sz 가 틀(curSz)을 돌린 외접 상자이고 pos·offset 이 그 상자 자리다(회전 사진 ta-pic-001-r: 13668×12686 을
 * 34° 돌린 외접 18425×18160, rotationInfo center 가 그 상자 중심 · 270° 다각형 2536×4798 → sz 4798×2536). 틀 중심을 외접 상자(x, y, boxW, boxH)
 * 중심에 두고 그 점을 축으로 돌린다 — 다른 회전 중심도 같은 외접 상자에 놓이면 평행 이동만 다르다. 종전엔 틀을 상자 왼쪽 위에 두고
 * orgSz 비율로 중심을 잡아 실문서의 회전 도형이 어긋났고, 사진·묶음 개체는 회전을 읽지 않았다(#116)
 */
export function objectGeometry(el: Element, x: number, y: number, w: number, h: number, boxW = w, boxH = h): ObjectGeometry {
  const rot = findChildByLocalName(el, "rotationInfo")
  const angle = num(rot, "angle") % 360
  if (!angle) return { x, y, w, h, bbox: { x, y, w, h }, transform: "" }
  const cx = x + boxW / 2, cy = y + boxH / 2
  const fx = cx - w / 2, fy = cy - h / 2
  const rotation = { angle, cx: Math.round(cx), cy: Math.round(cy) }
  return { x: fx, y: fy, w, h, bbox: rotatedBounds({ x: fx, y: fy, w, h }, [rotation]), rotation, transform: `rotate(${angle} ${pt(cx)} ${pt(cy)})` }
}

/** 도형의 틀: 배율까지 곱한 회전 앞 상자와 그 상자에 거는 회전 */
export interface ShapeFrame extends Omit<ObjectGeometry, "rotation"> {
  rotation?: RegionRotation | Affine
  /** 원본(orgSz) 좌표 → 틀 좌표(회전 앞) */
  at: (px: number, py: number) => [number, number]
}

/** 두 크기가 같은 상자인가(한컴이 적는 반올림 차까지) */
const sameSize = (w: number, h: number, boxW: number, boxH: number): boolean =>
  Math.abs(w - boxW) <= Math.max(20, boxW * 0.01) && Math.abs(h - boxH) <= Math.max(20, boxH * 0.01)

/** 뒤집기 표시의 부호 [좌우, 상하]. up 은 바깥 묶음의 부호다. 뒤집은 묶음은 안쪽 도형의 행렬에만 적히고 도형의 flip 은 그대로라, 모으지 않으면 좌우와 상하로
 *  함께 뒤집은 묶음의 글이 180도 돌아간다(rhwp issue9833 agri_vocational_education_report 한컴 2020 PDF: 그런 꼬리말 묶음의 쪽 번호가 바로 선다) */
export function flipSigns(el: Element, up: [number, number] = [1, 1]): [number, number] {
  const flip = findChildByLocalName(el, "flip")
  return [flip?.getAttribute("horizontal") === "1" ? -up[0] : up[0], flip?.getAttribute("vertical") === "1" ? -up[1] : up[1]]
}

/**
 * 도형을 그릴 틀. 배율은 좌표에 곱하고 회전만 SVG 에 맡긴다: 선 굵기·점선 간격·글은 배율을 받지 않는다.
 *  - 크기의 정본은 renderingInfo 행렬 × orgSz 다. 떠 있는 도형 4,362개 가운데 3,885개는 이 크기가 sz 와 같고, sz 가 낡은 477개는
 *    curSz 와 같다(한컴 PDF 도 그 크기: 26곳 가운데 확인한 23곳 모두). 원본이 100×100 인 가로선은 세로 배율이 0 이다
 *  - 행렬이 sz·curSz 어느 쪽과도 맞지 않는 문서(단위 행렬만 적은 생성 문서)와 행렬이 없는 문서는 curSz·rotationInfo 를 쓴다
 * page 는 묶음 안 도형의 원본 → 쪽 행렬, up 은 그 도형을 담은 묶음들의 뒤집기(flipSigns)
 */
export function shapeFrame(o: ParaObj, boxX: number, boxY: number, page?: Affine, up?: [number, number]): ShapeFrame {
  const el = o.el, org = findChildByLocalName(el, "orgSz"), cur = findChildByLocalName(el, "curSz")
  const ow = num(org, "width"), oh = num(org, "height"), cw = num(cur, "width"), ch = num(cur, "height")
  // 가로선·세로선은 한쪽 크기가 정말 0 이다. 그 밖의 도형은 0 인 쪽을 원본·sz 로 읽는다
  const thin = o.tag === "line" || o.tag === "connectLine"
  const w0 = cw > 0 ? cw : thin && ch > 0 ? 0 : ow || o.width, h0 = ch > 0 ? ch : thin && cw > 0 ? 0 : oh || o.height
  let [fx, fy] = flipSigns(el, up)
  const m = page ?? (ow > 0 || oh > 0 ? renderingMatrix(el) : null)
  const placed = m && rotatedBounds({ x: 0, y: 0, w: ow, h: oh }, [m])
  const attrs = objectGeometry(el, boxX, boxY, w0, h0, o.width || w0, o.height || h0)
  if (!m || !placed || (!page && !sameSize(placed.w, placed.h, o.width, o.height) && sameSize(attrs.bbox.w, attrs.bbox.h, o.width, o.height))) {
    const sx = ow > 0 ? w0 / ow : 1, sy = oh > 0 ? h0 / oh : 1
    return { ...attrs, at: (px, py) => [attrs.x + (fx < 0 ? ow - px : px) * sx, attrs.y + (fy < 0 ? oh - py : py) * sy] }
  }
  const [a, b, c, d] = m, sx = Math.hypot(a, b), sy = Math.hypot(c, d), w = ow * sx, h = oh * sy
  // 뒤집기는 축을 거꾸로 읽고, 남은 것이 회전이다. 뒤집기 표시가 행렬과 어긋나면 글이 바로 서는 쪽을 고른다
  if ((a * d - b * c) * fx * fy < 0) { fy = d < 0 ? -1 : 1; fx = a * d < b * c ? -fy : fy }
  const ux = sx > 1e-9 ? [a * fx / sx, b * fx / sx] : sy > 1e-9 ? [d * fy / sy, -c * fy / sy] : [1, 0]
  const uy = sy > 1e-9 ? [c * fy / sy, d * fy / sy] : [-ux[1], ux[0]]
  const cx = page ? m[0] * ow / 2 + m[2] * oh / 2 + m[4] : boxX + placed.w / 2, cy = page ? m[1] * ow / 2 + m[3] * oh / 2 + m[5] : boxY + placed.h / 2
  const x = cx - w / 2, y = cy - h / 2
  const angle = Math.round(Math.atan2(ux[1], ux[0]) * 180 / Math.PI * 1000) / 1000
  let rotation: RegionRotation | Affine | undefined, transform = ""
  if (Math.abs(ux[0] * uy[0] + ux[1] * uy[1]) > 2e-3) {
    // 돌린 뒤 한쪽으로 늘인 묶음의 도형은 비뚤어진다
    rotation = [ux[0], ux[1], uy[0], uy[1], cx - ux[0] * cx - uy[0] * cy, cy - ux[1] * cx - uy[1] * cy]
    transform = `matrix(${rotation.slice(0, 4).map(v => Math.round(v * 1e6) / 1e6).join(" ")} ${pt(rotation[4])} ${pt(rotation[5])})`
  } else if (Math.abs(angle) >= 0.01) {
    rotation = { angle, cx, cy }
    transform = `rotate(${angle} ${pt(cx)} ${pt(cy)})`
  }
  return { x, y, w, h, bbox: rotation ? rotatedBounds({ x, y, w, h }, [rotation]) : { x, y, w, h }, transform, rotation,
    at: (px, py) => [x + (fx < 0 ? ow - px : px) * sx, y + (fy < 0 ? oh - py : py) * sy] }
}
