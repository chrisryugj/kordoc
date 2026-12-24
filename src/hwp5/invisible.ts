/**
 * HWP 5.x 보이지 않게 적힌 글 찾기 (invisible-text.ts): 글자 모양(CHAR_SHAPE)으로 후보를 가리고, 흰 글자는 그 글 뒤의 바탕을 본다.
 * 판정은 HWPX(hwpx/invisible.ts)와 같다. 바탕은 문단 배경(PARA_SHAPE 의 테두리/배경) → 칸(LIST_HEADER) → 표 영역 → 표(TABLE) → 글상자 채움(SHAPE_COMPONENT)
 * → 바깥 …, 끝에 쪽 배경(PAGE_BORDER_FILL) 차례로 글에 가장 가까운 칠이다. 바깥 바탕은 본문 파서가 칸·글상자로 들어갈 때 ctx.ground 로 넘긴다
 */

import { INVISIBLE_PT, isWhitish, noteInvisible, type Ground, type InvisiblePiece, type InvisibleReason } from "../invisible-text.js"
import type { Hwp5Ctx } from "./body-state.js"
import type { HwpDocInfo, HwpRecord } from "./record.js"

const TAG_PARA_HEADER = 0x42, TAG_PAGE_BORDER_FILL = 0x4b, TAG_SHAPE_COMPONENT = 0x4c, TAG_SHAPE_COMPONENT_PICTURE = 0x55

/** COLORREF(0x00BBGGRR)가 흰색 계열인가. 위 바이트가 선 값(색 없음 0xFFFFFFFF 등)은 색이 아니다 */
const whitishRef = (c: number): boolean => (c >>> 24) === 0 && isWhitish(c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff)

/** 채우기 정보(BORDER_FILL 은 @32)가 칠하는 바탕: 종류 u32(1 면색·무늬, 2 그림, 4 그러데이션), 면색·무늬 색 COLORREF, 무늬 종류 i32(없음 -1) */
export function fillGround(d: Buffer, at = 32): Ground | undefined {
  const type = d.length >= at + 4 ? d.readUInt32LE(at) : 0
  if (type & 6) return "painted"
  if (!(type & 1) || d.length < at + 16) return undefined
  const hatch = d.readInt32LE(at + 12)
  const colors = [d.readUInt32LE(at + 4), ...(hatch >= 0 && hatch <= 5 ? [d.readUInt32LE(at + 8)] : [])].filter(c => (c >>> 24) === 0)
  return !colors.length ? undefined : colors.every(whitishRef) ? "white" : "painted"
}

/**
 * CHAR_SHAPE 레코드가 보이지 않는 글 후보인가: 기준 크기 i32@42(HWPUNIT)에 상대 크기(언어마다 u8@28, % 가운데 가장 큰 것)를 곱해 3pt 미만이면 "size",
 * 글자 색 COLORREF@52 가 흰색 계열이면 "color". 음영 색@60·글자 배경@68 이 있거나, 색 그림자(속성@46 비트 11~12, 색@64)·양각·음각(비트 13·14)으로
 * 글자 꼴이 비치는 흰 글자는 보이는 글이다
 */
export function charShapeInvisibility(d: Buffer, fills: Array<Ground | undefined>): InvisibleReason | undefined {
  if (d.length < 50) return undefined
  const size = d.readUInt32LE(42), scale = Math.max(...d.subarray(28, 35)) || 100
  if (size > 0 && size * scale < INVISIBLE_PT * 100 * 100) return "size"
  if (d.length < 68 || !whitishRef(d.readUInt32LE(52))) return undefined
  const shade = d.readUInt32LE(60), attr = d.readUInt32LE(46)
  if ((shade >>> 24) === 0 && !whitishRef(shade)) return undefined
  if (attr & (3 << 13) || (attr & (3 << 11) && !whitishRef(d.readUInt32LE(64)))) return undefined
  return d.length >= 70 && fills[d.readUInt16LE(68) - 1] === "painted" ? undefined : "color"
}

/** 구역의 쪽 배경(구역 정의 아래 PAGE_BORDER_FILL, 테두리/배경 ID u16@12)이 색을 칠하는가 */
export function pageGround(records: HwpRecord[], fills: HwpDocInfo["fills"]): Ground | undefined {
  return fills && records.some(r => r.tagId === TAG_PAGE_BORDER_FILL && r.data.length >= 14 && fills[r.data.readUInt16LE(12) - 1] === "painted") ? "painted" : undefined
}

/** 표의 칸 아래 바탕: 칸이 든 영역(겹치면 뒤 것이 위) → 표 자체 배경. TABLE 레코드 자리는 body-objects.ts tableZones 와 같다 */
export function tableGround(data: Buffer, fills: HwpDocInfo["fills"]): (cell: Buffer) => Ground | undefined {
  const at = data.length >= 18 ? 18 + data.readUInt16LE(4) * 2 : Infinity
  if (!fills || at + 2 > data.length) return () => undefined
  const own = fills[data.readUInt16LE(at) - 1], zones: number[][] = []
  for (let o = at + 4, n = at + 4 <= data.length ? data.readUInt16LE(at + 2) : 0; n > 0 && o + 10 <= data.length; n--, o += 10) {
    const z = [0, 2, 4, 6, 8].map(k => data.readUInt16LE(o + k))
    if (fills[z[4] - 1]) zones.push(z)
  }
  return cell => {
    if (!zones.length || cell.length < 12) return own
    const col = cell.readUInt16LE(8), row = cell.readUInt16LE(10)
    const zone = zones.filter(([r0, c0, r1, c1]) => row >= r0 && row <= r1 && col >= c0 && col <= c1).pop()
    return zone ? fills[zone[4] - 1] : own
  }
}

/**
 * 그리기 개체의 글상자 바탕: 도형 채우기. 묶음은 안의 도형끼리 겹친 자리를 재지 않고 색을 칠한 도형이나 그림이 함께 묶여 있으면 칠한 바탕으로 본다.
 * SHAPE_COMPONENT: 개체 종류(맨 위 개체는 두 번) 뒤 42바이트, 행렬 쌍 수 u16, 이동 행렬 48바이트 + 쌍마다 96바이트, 선 정보 13바이트, 채우기 (to-hwpx/shapes.ts)
 */
export function shapeGround(records: HwpRecord[], from: number, to: number): Ground | undefined {
  let ground: Ground | undefined
  for (let i = from; i < to; i++) {
    const { tagId, level, data: d } = records[i]
    if (tagId === TAG_SHAPE_COMPONENT_PICTURE) return "painted"
    // 글상자 문단 안의 개체는 이 글상자의 바탕이 아니다
    if (tagId === TAG_PARA_HEADER) while (i + 1 < to && records[i + 1].level > level) i++
    if (tagId !== TAG_SHAPE_COMPONENT || d.length < 52 || d.toString("latin1", 0, 4) === "noc$") continue
    const pairs = (d.readUInt32LE(0) === d.readUInt32LE(4) ? 8 : 4) + 42
    const fill = d.length >= pairs + 2 ? fillGround(d, pairs + 2 + 48 + d.readUInt16LE(pairs) * 96 + 13) : undefined
    if (fill === "painted") return fill
    ground ??= fill
  }
  return ground
}

/** PARA_TEXT 의 한 WCHAR 짜리 제어 글자(그 밖의 32 미만 코드는 8 WCHAR 를 차지하는 컨트롤 자리) */
const isCharCtrl = (ch: number): boolean => ch === 0 || ch === 10 || ch === 13 || (ch >= 24 && ch <= 31)

/**
 * 문단의 글자 모양 위치표에 보이지 않는 글 후보가 있으면 그 구간의 글을 모은다. 변경 추적으로 지운 구간은 결과에 없는 글이라 뺀다
 * @param runs [WCHAR 위치, charShapeId] (PARA_CHAR_SHAPE)
 * @param key 문단 식별(구역:레코드 자리): 같은 문단을 두 번 읽어도 한 번만 센다
 */
export function noteParagraphInvisible(
  textRecords: Buffer[], runs: Array<[number, number]>, deletedAt: ((pos: number) => boolean) | undefined, paraShapeId: number, key: string, ctx: Hwp5Ctx,
): void {
  const info = ctx.docInfo, { log, seen } = ctx.doc.invisible
  if (!info || !runs.some(([, id]) => info.charShapes[id]?.invisible) || seen.has(key)) return
  seen.add(key)
  const painted = (info.fills?.[(info.paraShapes[paraShapeId]?.borderFillId ?? 0) - 1] ?? ctx.ground) === "painted"
  const pieces: InvisiblePiece[] = []
  let context = "", apart = false, pos = 0, at = 0
  for (const data of textRecords) {
    for (let i = 0; i + 1 < data.length;) {
      const ch = data.readUInt16LE(i), wide = ch < 32 && !isCharCtrl(ch)
      while (at + 1 < runs.length && runs[at + 1][0] <= pos) at++
      if (!wide && !deletedAt?.(pos)) {
        const c = ch >= 32 ? String.fromCharCode(ch) : " ", last = pieces[pieces.length - 1]
        const reason = runs[at] && runs[at][0] <= pos ? info.charShapes[runs[at][1]]?.invisible : undefined
        context += c
        if (!c.trim()) { if (last && !apart) last.text += c }
        else if (!reason || (reason === "color" && painted)) apart = true
        else if (last?.reason === reason && !apart) last.text += c
        else { pieces.push({ text: c, reason, apart }); apart = false }
      }
      i += wide ? 16 : 2
      pos += wide ? 8 : 1
    }
  }
  noteInvisible(log, pieces, context, ctx.running ? undefined : ctx.page)
}
