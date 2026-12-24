/**
 * PDF 보이지 않게 적힌 글 찾기 (invisible-text.ts): 3pt 미만 글자와 그리지 않는 글자(글 렌더 모드 3). 글자 색은 엔진이 알려 주지 않아 흰 글자는 보지 않는다.
 * 스캔 PDF 는 쪽 그림 위에 OCR 로 읽은 글을 그리지 않는 글자로 얹는다(글자를 윤곽선으로 바꾼 PDF 의 검색용 글도 같다). 그것은 숨긴 글이 아니라서,
 * 그림 위의 글과 보이는 글자가 하나도 없는 쪽의 글은 세지 않는다. 코퍼스 PDF 1,911건에서 렌더 모드 3 은 두 쪽뿐이고 둘 다 쪽 그림 위다
 */

import { addInvisible, type InvisibleLog, type InvisibleReason } from "../invisible-text.js"
import { EV, eventLength, glyphInvisibility, type HayroTextPage } from "./hayro-text.js"
import { transformedRect, type ImageRegion } from "./image-regions.js"
import { turnedTransform } from "./page-rotation.js"

/** 글 층인지 볼 때 견주는 그림 수: 큰 것부터. 그림 조각 수만 개와 글 수만 줄을 함께 적은 쪽이 곱절로 늘지 않게 */
const MAX_IMAGES = 1000

/** 그린 자리가 이어지는 한 줄 */
interface FaintLine { text: string; reason: InvisibleReason; x: number; y: number; endX: number; endY: number; goesOn: boolean }

/** 쪽(1부터) 하나의 보이지 않는 글을 줄마다 모은다. 줄은 블록과 같은 좌표(세운 쪽, 왼쪽 아래 원점)로 적는다 */
export function notePdfInvisible(log: InvisibleLog, { events: ev, strings, view, turn }: HayroTextPage, page: number): void {
  const lines: FaintLine[] = [], images: ImageRegion[] = []
  // seen: 보이는 글자가 있는 쪽인가. apart: 마지막 줄 뒤에 보이는 글이 나왔다
  let seen = false, apart = true, mask = 0
  for (let i = 0; i < ev.length; i += eventLength(ev, i)) {
    const type = ev[i]
    if (type === EV.SMASK_BEGIN) mask++
    else if (type === EV.SMASK_END) mask--
    if (mask) continue
    if (type === EV.IMAGE) images.push(transformedRect([3, 4, 5, 6, 7, 8].map(k => ev[i + k]!), 0, 0, ev[i + 1]!, ev[i + 2]!))
    if (type !== EV.GLYPH) continue
    const cp = ev[i + 1]!, text = cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : cp < 0 ? strings[-cp - 1] ?? "" : ""
    const reason = glyphInvisibility(ev, i), last = lines[lines.length - 1]
    if (reason !== "mode" && text.trim()) seen = true
    if (!reason) { if (text.trim()) apart = true; continue }
    const x = ev[i + 7]!, y = ev[i + 8]!, size = Math.hypot(ev[i + 5]!, ev[i + 6]!) * 1000, gap = last ? Math.hypot(x - last.endX, y - last.endY) : Infinity
    if (last && !apart && last.reason === reason && gap <= size * 1.5) last.text += (gap > size * 0.2 ? " " : "") + text
    else { lines.push({ text, reason, x, y, endX: x, endY: y, goesOn: !apart }); apart = false }
    const line = lines[lines.length - 1]
    line.endX = ev[i + 9]!; line.endY = ev[i + 10]!
  }
  const area = (r: ImageRegion): number => (r.x2 - r.x1) * (r.y2 - r.y1)
  if (images.length > MAX_IMAGES) images.sort((a, b) => area(b) - area(a)).length = MAX_IMAGES
  const layer = (l: FaintLine): boolean => l.reason === "mode" && (!seen || images.some(r => l.x >= r.x1 - 2 && l.x <= r.x2 + 2 && l.y >= r.y1 - 2 && l.y <= r.y2 + 2))
  for (const l of lines) {
    if (layer(l)) continue
    const at = turn ? turnedTransform([1, 0, 0, 1, l.x, l.y], turn) : [1, 0, 0, 1, l.x - view[0]!, l.y - view[1]!]
    addInvisible(log, { text: l.text, reason: l.reason, page, context: l.text, para: log.paras++, at: { x: at[4]!, y: at[5]! }, goesOn: l.goesOn })
  }
}
