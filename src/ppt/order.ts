/**
 * PPT 도형 읽는 순서 (pptxOrder "position"): 도형 자리 레코드로 PPTX 와 같은 재귀 XY 자르기(`xyCut`)를 한 겹(슬라이드·그룹)마다 한다.
 */
import { MAX_ORDERED_SHAPES, xyCut, type Box } from "../pptx/parser.js"
import { OFFICE_ART_CHILD_ANCHOR, OFFICE_ART_CLIENT_ANCHOR, type PptRecord } from "./record.js"

/** 한 겹 안 도형 하나(또는 안쪽 그룹 하나)가 낸 것과 그 자리 */
export interface PptUnit<T> { drawn: T[]; box?: Box; title: boolean }

/**
 * 도형의 자리 ([MS-PPT] 2.7.1 OfficeArtClientAnchor·2.12.8 SmallRectStruct·RectStruct, [MS-ODRAW] 2.2.39 OfficeArtChildAnchor).
 * 슬라이드 맨 겹 도형은 ClientAnchor(8바이트면 2바이트씩, 16바이트면 4바이트씩 top·left·right·bottom, 마스터 단위),
 * 그룹 안 도형은 ChildAnchor(4바이트씩 left·top·right·bottom, 그룹 좌표). 한 겹의 도형끼리만 견주므로 단위가 달라도 된다
 */
export function shapeAnchor(stream: Buffer, kids: PptRecord[]): Box | undefined {
  const child = kids.find(r => r.type === OFFICE_ART_CHILD_ANCHOR)
  const client = kids.find(r => r.type === OFFICE_ART_CLIENT_ANCHOR)
  let rect: number[] | undefined
  if (child && child.end - child.start >= 16) {
    const [left, top, right, bottom] = [0, 4, 8, 12].map(o => stream.readInt32LE(child.start + o))
    rect = [left, top, right, bottom]
  } else if (client && client.end - client.start === 8) {
    const [top, left, right, bottom] = [0, 2, 4, 6].map(o => stream.readInt16LE(client.start + o))
    rect = [left, top, right, bottom]
  } else if (client && client.end - client.start >= 16) {
    const [top, left, right, bottom] = [0, 4, 8, 12].map(o => stream.readInt32LE(client.start + o))
    rect = [left, top, right, bottom]
  }
  if (!rect || rect[2] < rect[0] || rect[3] < rect[1]) return undefined
  return { x0: rect[0], y0: rect[1], x1: rect[2], y1: rect[3] }
}

/**
 * 한 겹의 도형을 화면 위치 순서로 (PPTX pptxOrder "position" 의 readingOrder 와 같은 규칙): 슬라이드 맨 겹의 제목은 맨 앞,
 * 나머지는 재귀 XY 자르기(xyCut), 아무것도 내지 않는 도형은 자르기에 넣지 않는다. 자리를 모르는 도형이 있거나 도형이 너무 많은 겹은 그리는 차례
 */
export function positionOrder<T>(units: PptUnit<T>[], top: boolean, budget: { left: number }): PptUnit<T>[] {
  const content = units.filter(u => u.drawn.length > 0)
  if (content.length < 2) return units
  const titles = top ? content.filter(u => u.title) : []
  const rest = content.filter(u => !titles.includes(u))
  if (rest.length > MAX_ORDERED_SHAPES || rest.some(u => !u.box)) return units
  return [...titles, ...xyCut(rest.map((el, i) => ({ el, i, box: el.box! })), budget).map(p => p.el)]
}
