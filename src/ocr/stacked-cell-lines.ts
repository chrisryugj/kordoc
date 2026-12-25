/**
 * 좁은 닫힌 상자에 쌓인 줄 다시 읽기: 쪽 검출은 긴 변 960px 로 줄여 보므로(empty-cell-rescue 머리 주석), 좁은 상자에 줄 간격 없이 쌓인
 * 두세 글자 줄은 상자가 아예 안 나오거나 두 줄이 한 상자로 묶여 한 줄만 읽힌다(조직도 "통합 / 고용 / 정책국" 상자에서 "정책국" 만,
 * "운영 / 지원과" 의 윗줄이 "운열" 0.65). 상자를 잘라 검출부터 다시 돌려도 줄 간격 없는 줄은 글자 조각으로 나왔다. 제 해상도의 행 투영은
 * 줄 사이 빈 행을 보므로, 괘선으로 네 변이 닫힌 좁은 상자 안을 줄 띠로 갈라 띠마다 읽는다.
 *
 * 받는 조건: 줄 띠가 둘 이상이고 모두 한 줄 높이, 띠가 읽힌 줄보다 많거나 흐리게 읽힌 줄이 있을 때만 다시 읽고, 띠를 모두 확신해 읽고
 * 원래 줄의 행 수보다 적지 않으며 확신해 읽었던 원래 줄의 글을 같은 자리에 담으면서 더 길 때만(흐린 줄을 바꿀 때는 글자가 달라진 것도) 바꾼다
 */
import type { PageRecognizer, OcrEngine, OcrItem, OcrTuning } from "./engine.js"
import type { RulingLines } from "./ruling-lines.js"
import { extent } from "../pdf/ocr-straddle-verticals.js"
import { grayCrop, inkStats } from "./ink.js"
import { splitRowBands, valleyBands } from "./line-split.js"
import { bandBoxes, type Box } from "./crop.js"
import { RETRY_SCORE as SURE, WEAK_LINE_SCORE } from "./engine-params.js"

/** 줄 상자를 그대로 읽을 수 있는 인식기: 시험용 가짜 인식기처럼 recognizeLines 가 없으면 아무것도 하지 않는다 */
export type LineReader = PageRecognizer & Partial<Pick<OcrEngine, "recognizeLines">>

const TOL = 3
/** 쪽마다 다시 읽는 상자 상한 */
const MAX_ASKS = 60
/** 상자 폭 상한·높이 하한(쪽 한 줄 높이 대비): 두세 글자 줄이 쌓인 좁은 상자만 */
const NARROW = 4.5
const TWO_LINES = 1.6
/** 괘선 두께만큼 안쪽을 본다(empty-cell-rescue 와 같은 값) */
const INSET = 4

/** 표시 기호 줄("●"·"□"·"※"): 글자·숫자도, 글자 조각을 잘못 읽었을 법한 구두점("-"·"("·".")도 아니다 */
const MARK = /^[^\p{L}\p{N}\s\-–—~_()[\]{}.,:;'"‘’“”|/\\]+$/u
/** 부호까지 갖춘 수: 흐리게 읽혔어도 쉼표와 빼기표를 믿을 만한 꼴 */
const SIGNED_NUMBER = /^[-+−△▲(]*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?[%)]*$/

const bare = (it: { text: string }) => it.text.replace(/\s/g, "")
/** 글자·숫자만 */
const word = (t: string) => t.replace(/[^\p{L}\p{N}]/gu, "")

const overX = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
const overY = (a: Box, b: Box) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
const hits = (a: Box, b: Box) => overX(a, b) > 0 && overY(a, b) > 0
const mid = (b: Box) => b.y + b.h / 2
/** 세로 가운데가 가장 가까운 줄: 검출 상자는 옆 행까지 조금 물어 겹침으로는 같은 행을 못 가린다 */
const nearest = <T extends Box>(lines: T[], at: Box): T => lines.reduce((a, b) => Math.abs(mid(b) - mid(at)) < Math.abs(mid(a) - mid(at)) ? b : a)

/** 이웃한 두 세로 괘선과 위아래 가로 괘선으로 닫힌 좁은 상자(괘선 안쪽) */
function narrowBoxes(ruling: RulingLines, lineH: number): Box[] {
  const hs = ruling.horizontals.map(extent("y", "x")), vs = ruling.verticals.map(extent("x", "y")).sort((a, b) => a.at - b.at)
  const boxes: Box[] = [], near = (d: number) => Math.abs(d) <= TOL
  for (const l of vs) for (const r of vs) {
    const x1 = l.at, x2 = r.at, top = Math.max(l.from, r.from), bottom = Math.min(l.to, r.to)
    if (x2 - x1 > lineH * NARROW + 8) break
    if (x2 - x1 < 20 || bottom - top < lineH * TWO_LINES) continue
    // 두 세로선 사이를 다 건너는 가로선마다 칸이 갈린다: 표 열 전체가 아니라 칸 하나씩 본다
    const ys: number[] = []
    for (const { at, from, to } of hs) if (at >= top - TOL && at <= bottom + TOL && from <= x1 + TOL && to >= x2 - TOL && !ys.some(y => near(y - at))) ys.push(at)
    ys.sort((a, b) => a - b).slice(1).forEach((y2, k) => {
      const y1 = ys[k], x = Math.ceil(x1 + INSET), y = Math.ceil(y1 + INSET), w = Math.floor(x2 - INSET) - x, h = Math.floor(y2 - INSET) - y
      if (y2 - y1 >= lineH * TWO_LINES && h >= 8 &&
        // 사이에 다른 세로선이 칸 높이 절반 넘게 지나면 이웃한 두 변이 아니다. 짧은 조각은 쌓인 글자의 세로획이 선으로 잡힌 것이다("업 / 력")
        !vs.some(m => m.at > x1 + TOL && m.at < x2 - TOL && Math.min(m.to, y2) - Math.max(m.from, y1) > (y2 - y1) * 0.5) &&
        // 겹선이면 1~3px 다른 상자가 또 나온다: 한 칸으로 본다
        !boxes.some(o => near(o.x - x) && near(o.x + o.w - x - w) && near(o.y - y) && near(o.y + o.h - y - h))) boxes.push({ x, y, w, h })
    })
  }
  return boxes
}

export async function rereadStackedCells(
  engine: LineReader, tuning: Readonly<OcrTuning>, rgba: Uint8Array, width: number, height: number,
  ruling: RulingLines, items: OcrItem[],
): Promise<{ add: OcrItem[]; drop: Set<OcrItem> }> {
  const out = { add: [] as OcrItem[], drop: new Set<OcrItem>() }
  // 쪽 한 줄 높이: 확신해 읽은 가로 줄 높이의 중앙값(여덟 줄 이상일 때, engine 의 여러 줄 상자 판정과 같은 기준)
  const sure = items.filter(it => it.confidence >= SURE && it.w >= it.h * 1.5).map(it => it.h).sort((a, b) => a - b)
  if (!engine.recognizeLines || sure.length < 8) return out
  const lineH = sure[sure.length >> 1]
  /** 다시 읽을 띠 상자들과, 읽은 글을 받아 원래 줄을 바꿀지 정하는 일 */
  const asks: Array<{ lines: Box[]; settle: (got: Array<OcrItem | null>) => void }> = []
  for (const box of narrowBoxes(ruling, lineH)) {
    if (asks.length >= MAX_ASKS) break
    const over = items.filter(it => hits(it, box))
    const inside = (it: OcrItem) => it.x + it.w / 2 >= box.x && it.x + it.w / 2 <= box.x + box.w && mid(it) >= box.y && mid(it) <= box.y + box.h
    // 상자 글 = 가운데가 상자 안인 줄. 이웃 상자 줄의 끝자락이 몇 px 넘어온 것은 세지 않고, 상자를 반 넘게 가로지르는 바깥 줄이 있으면 그대로 둔다.
    // 표시 기호 줄(●·□)은 띠로 읽어도 글자가 아니라 빼는 띠라 바꿀 줄(had)로 세지 않는다("● / 완료 / 보고" 의 ● 가 사라졌다). 새 줄이 그 기호까지
    // 읽었을 때만 아래에서 뺀다
    const own = over.filter(inside), marks = own.filter(it => MARK.test(it.text.trim())), had = own.filter(it => !marks.includes(it))
    if (over.some(it => !inside(it) && overX(it, box) > box.w * 0.5)) continue
    const gray = grayCrop(rgba, width, box), ink = inkStats(gray)
    if (ink.contrast < Math.max(1, tuning.minInkContrast) || ink.inkRatio < 0.01) continue
    // 줄끼리 맞닿아 빈 행이 없는 띠(두세 줄 높이)는 골짜기 행에서 줄 수만큼 가른다. 못 가르면 높이 0 인 띠를 남겨 이 상자를 그대로 두게 한다
    const bands = splitRowBands(gray, box.w, box.h, ink, 0.45).flatMap(band => {
      const { y0, y1 } = band, h = y1 - y0
      if (h <= lineH * 1.5) return [band]
      const parts = valleyBands(gray.subarray(y0 * box.w, y1 * box.w), box.w, h, ink, Math.min(4, Math.round(h / lineH)))
      return (parts ?? [{ ...band, y0: 0, y1: 0 }]).map(p => ({ ...p, y0: p.y0 + y0, y1: p.y1 + y0 }))
    })
    // 원래 줄이 차지한 행 수: 가운데가 한 줄 높이의 반 넘게 떨어지면 다른 행이다(한 행이 조각난 "전 / 통" 은 한 행)
    let rows = 0, at = -Infinity
    for (const c of had.map(mid).sort((a, b) => a - b)) if (c - at > lineH * 0.5) { rows++; at = c }
    // 띠가 원래 줄의 행보다 적으면 두 줄이 한 띠에 묶인 것이다: 흐리게 읽혔던 줄이 사라진다("지원가능 / 의관대학 / (별표)" → "지원 가능 / 의관대학")
    if (bands.length < Math.max(2, rows) || bands.some(b => b.y1 - b.y0 < lineH * 0.5) || bands.length <= own.length && had.every(it => it.confidence >= SURE)) continue
    const lines = bandBoxes(box, bands, height)
    // 띠 상자가 칸 안 원래 줄의 잉크를 글자 폭의 20% 넘게 못 덮으면 끝 글자가 잘린 crop 이다: 괘선에 바짝 붙은 수의 끝자리가 안쪽 여백에
    // 잘리거나("11,457" → "11,45/"), 같은 수가 위아래로 쌓여 세로획이 괘선 열로 보이고 잉크 폭에서 빠졌다("1,908,221,000" → "1,908,221,00").
    // 그런 줄을 확신하며 틀리게 읽으므로 이 상자는 그대로 둔다. 칸 밖까지 걸친 원래 줄(이웃 칸 글을 문 상자)은 견줄 수 없어 세지 않는다
    if (lines.length !== bands.length || had.some(it => {
      const line = nearest(lines, it), slack = it.w / Math.max(1, bare(it).length) * 0.2
      return it.x >= box.x - INSET - 1 && it.x + it.w <= box.x + box.w + INSET + 1 && (it.x < line.x - slack || it.x + it.w > line.x + line.w + slack)
    })) continue
    // 글을 잃으면 안 되는 원래 줄: 확신해 읽은 줄과, 이웃 칸으로 한 글자(줄 높이 0.8)와 칸 여백만큼 넘게 걸친 줄. 걸친 줄은 이웃 칸 글을 함께 읽었을 수
    // 있어("지원과 1,250" 0.85) 흐려도 지킨다. 그보다 덜 걸친 것은 검출 상자 여백이고, WEAK_LINE_SCORE 아래는 여러 줄이 눌린 글이다("거주지내 / 통근 /
    // 취업자" 를 "지" 0.69 로). 넘친 끝에 이웃 칸 줄이 닿아 있으면 그 글자 끝자락을 문 것이라 잃을 글이 없다("정책관 | 서비스 / 정책관" 을 "나정책관" 0.81 로)
    const must = had.filter(it => it.confidence >= SURE || it.confidence >= WEAK_LINE_SCORE && it.w - overX(it, box) > INSET + lineH * 0.8 &&
      !items.some(o => overY(o, it) * 2 > Math.min(o.h, it.h) &&
        (it.x < box.x && o.x < it.x && o.x + o.w >= it.x - INSET * 2 || it.x + it.w > box.x + box.w && o.x + o.w > it.x + it.w && o.x <= it.x + it.w + INSET * 2)))
    asks.push({ lines, settle(got) {
      // 겹치는 상자(큰 칸 안의 작은 칸)에서 이미 바꾼 자리는 넘어간다: 같은 줄이 두 번 나가지 않게
      if (lines.some(l => out.add.some(o => hits(l, o)))) return
      // 띠마다 확신해 읽어야 한다: 원래 줄과 같은 글로 읽힌 띠는 그 줄이 이미 받은 것이라 문턱을 다시 걸지 않는다("(6)" 0.86).
      // 글자·숫자가 없는 띠(줄 사이 가운뎃점 "지청 / ⋅ / 출장 / 소" 를 "." 0.55 로 읽음)는 줄로 세지 않고 뺀다
      const read = got.filter((r): r is OcrItem => !r || word(r.text) !== "")
      if (read.length < Math.max(2, rows) || read.some(r => !r || r.confidence < SURE && !had.some(it => bare(it) === bare(r)))) return
      // 그대로 둘 줄(상자에 걸친 이웃 칸 줄·표시 기호)이 이미 덮은 자리를 또 읽었으면 같은 글이 두 번 나간다(이웃 칸 줄이 이 칸 글까지 문 "지원과 1" 과 "1")
      if (read.some(r => over.some(o => !had.includes(o) && hits(o, r) && overX(o, r) * overY(o, r) * 2 > r.w * r.h))) return
      // 글자·숫자가 같은 줄은 띠 읽기가 부호를 더 찾았을 때만 새 글을 쓴다: 띠 읽기가 쉼표나 "-" 를 잃거나 바꿔 읽기도 한다("3,395,868,000" →
      // "3,395,868000", "2,240" → "2.240"). 흐리게 읽혔던 줄은 온전한 수일 때만 원래 부호를 믿는다("'8.7." 의 따옴표는 잡음)
      for (const it of had) {
        const r = nearest(read, it), old = bare(it), more = old.length - bare(r).length
        if (word(old) === word(r.text) && (it.confidence >= SURE ? more >= 0 : more > 0 && SIGNED_NUMBER.test(old))) r.text = it.text
      }
      // 잃으면 안 되는 원래 줄은 같은 자리의 띠 줄이 담아야 한다. 흐리게 읽혔던 줄은 확신해 읽은 띠 줄로 바꾼다
      if (!must.every(it => bare(nearest(read, it)).includes(bare(it)))) return
      const all = read.map(bare).join(""), was = [...had].sort((p, q) => p.y - q.y || p.x - q.x).map(bare).join("")
      // 글자·숫자가 그대로면 부호가 늘 때만 바꾼다("(m" → "(m)"): 줄 좌표만 달라져 뒤 단계의 줄 묶음을 흔들 까닭이 없다
      if (all.length <= was.length && word(all) === word(was)) return
      // 글과 한 행인 표시 기호까지 새 줄이 읽었으면("□ 여") 원래 기호 줄도 뺀다
      for (const it of had.concat(marks.filter(m => nearest(read, m).text.includes(m.text.trim())))) out.drop.add(it)
      out.add.push(...read)
    } })
  }
  if (!asks.length) return out
  const read = await engine.recognizeLines(rgba, width, asks.flatMap(a => a.lines), tuning)
  let k = 0
  for (const { lines, settle } of asks) settle(read.slice(k, k += lines.length))
  return out
}
