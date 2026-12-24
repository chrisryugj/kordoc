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
/** 줄 띠 높이 범위(쪽 한 줄 높이 대비) */
const BAND_MIN = 0.5
const BAND_MAX = 1.5
/** 괘선 두께만큼 안쪽을 본다(empty-cell-rescue 와 같은 값) */
const INSET = 4
/** 이웃 칸 글을 함께 읽었다고 볼, 상자를 넘은 폭(쪽 한 줄 높이 대비) */
const SPILL = 0.8
/** 띠 상자가 원래 줄을 못 덮어도 되는 폭(원래 줄의 글자 폭 대비) */
const CUT_SLACK = 0.2

/** 표시 기호 줄("●"·"□"·"※"): 글자·숫자도, 글자 조각을 잘못 읽었을 법한 구두점("-"·"("·".")도 아니다 */
const MARK = /^[^\p{L}\p{N}\s\-–—~_()[\]{}.,:;'"‘’“”|/\\]+$/u
/** 부호까지 갖춘 수: 흐리게 읽혔어도 쉼표와 빼기표를 믿을 만한 꼴 */
const SIGNED_NUMBER = /^[-+−△▲(]*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?[%)]*$/

const overX = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
const overY = (a: Box, b: Box) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
const hits = (a: Box, b: Box) => overX(a, b) > 0 && overY(a, b) > 0
const mid = (b: Box) => b.y + b.h / 2
/** 세로 가운데가 가장 가까운 줄: 검출 상자는 옆 행까지 조금 물어 겹침으로는 같은 행을 못 가린다 */
const nearest = <T extends Box>(lines: T[], at: Box): T => lines.reduce((a, b) => Math.abs(mid(b) - mid(at)) < Math.abs(mid(a) - mid(at)) ? b : a)

/** 이웃한 두 세로 괘선과 위아래 가로 괘선으로 닫힌 좁은 상자(괘선 안쪽) */
function narrowBoxes(ruling: RulingLines, lineH: number): Box[] {
  const hs = ruling.horizontals, vs = [...ruling.verticals].sort((a, b) => a.x1 - b.x1)
  const span = (v: { y1: number; y2: number }) => [Math.min(v.y1, v.y2), Math.max(v.y1, v.y2)] as const
  const boxes: Box[] = []
  for (let i = 0; i < vs.length; i++) {
    for (let j = i + 1; j < vs.length; j++) {
      const x1 = vs[i].x1, x2 = vs[j].x1
      if (x2 - x1 < 20) continue
      if (x2 - x1 > lineH * NARROW + 8) break
      const [a1, a2] = span(vs[i]), [b1, b2] = span(vs[j]), top = Math.max(a1, b1), bottom = Math.min(a2, b2)
      if (bottom - top < lineH * TWO_LINES) continue
      // 두 세로선 사이를 다 건너는 가로선마다 칸이 갈린다: 표 열 전체가 아니라 칸 하나씩 본다
      const ys: number[] = []
      for (const h of hs) {
        if (h.y1 < top - TOL || h.y1 > bottom + TOL || Math.min(h.x1, h.x2) > x1 + TOL || Math.max(h.x1, h.x2) < x2 - TOL) continue
        if (!ys.some(y => Math.abs(y - h.y1) <= TOL)) ys.push(h.y1)
      }
      ys.sort((a, b) => a - b)
      for (let k = 0; k + 1 < ys.length; k++) {
        const y1 = ys[k], y2 = ys[k + 1]
        if (y2 - y1 < lineH * TWO_LINES) continue
        // 사이에 다른 세로선이 칸 높이 절반 넘게 지나면 이웃한 두 변이 아니다. 짧은 조각은 쌓인 글자의 세로획이 선으로 잡힌 것이다("업 / 력")
        if (vs.some(m => m.x1 > x1 + TOL && m.x1 < x2 - TOL && Math.min(span(m)[1], y2) - Math.max(span(m)[0], y1) > (y2 - y1) * 0.5)) continue
        const bx = Math.ceil(x1 + INSET), by = Math.ceil(y1 + INSET), box = { x: bx, y: by, w: Math.floor(x2 - INSET) - bx, h: Math.floor(y2 - INSET) - by }
        // 겹선이면 1~3px 다른 상자가 또 나온다: 한 칸으로 본다
        const twin = (o: Box) => Math.abs(o.x - box.x) <= TOL && Math.abs(o.x + o.w - box.x - box.w) <= TOL && Math.abs(o.y - box.y) <= TOL && Math.abs(o.y + o.h - box.y - box.h) <= TOL
        if (box.w >= 10 && box.h >= 8 && !boxes.some(twin)) boxes.push(box)
      }
    }
  }
  return boxes
}

export async function rereadStackedCells(
  engine: LineReader, tuning: Readonly<OcrTuning>, rgba: Uint8Array, width: number, height: number,
  ruling: RulingLines, items: OcrItem[],
): Promise<{ add: OcrItem[]; drop: Set<OcrItem> }> {
  const out = { add: [] as OcrItem[], drop: new Set<OcrItem>() }
  if (!engine.recognizeLines) return out
  // 쪽 한 줄 높이: 확신해 읽은 가로 줄 높이의 중앙값(여덟 줄 이상일 때, engine 의 여러 줄 상자 판정과 같은 기준)
  const sure = items.filter(it => it.confidence >= SURE && it.w >= it.h * 1.5).map(it => it.h).sort((a, b) => a - b)
  if (sure.length < 8) return out
  const lineH = sure[sure.length >> 1]
  const bare = (t: string) => t.replace(/\s/g, "")
  /** 원래 줄이 차지한 행 수: 가운데가 한 줄 높이의 반 넘게 떨어지면 다른 행이다(한 행이 조각난 "전 / 통" 은 한 행) */
  const rowCount = (its: OcrItem[]) => {
    let rows = 0, at = -Infinity
    for (const c of its.map(mid).sort((a, b) => a - b)) if (c - at > lineH * 0.5) { rows++; at = c }
    return rows
  }
  /** had: 바꿀 원래 줄, marks: 그 상자의 표시 기호 줄, stay: 상자에 걸치지만 그대로 둘 줄(이웃 칸 줄·표시 기호), must: 글을 잃으면 안 되는 원래 줄 */
  const asks: Array<{ had: OcrItem[]; marks: OcrItem[]; stay: OcrItem[]; must: OcrItem[]; lines: Box[]; rows: number }> = []
  for (const box of narrowBoxes(ruling, lineH)) {
    if (asks.length >= MAX_ASKS) break
    const over = items.filter(it => hits(it, box))
    const inside = (it: OcrItem) => it.x + it.w / 2 >= box.x && it.x + it.w / 2 <= box.x + box.w && mid(it) >= box.y && mid(it) <= box.y + box.h
    // 상자 글 = 가운데가 상자 안인 줄. 이웃 상자 줄의 끝자락이 몇 px 넘어온 것은 세지 않고, 상자를 반 넘게 가로지르는 바깥 줄이 있으면 그대로 둔다.
    // 표시 기호 줄(●·□)은 띠로 읽어도 글자가 아니라 빼는 띠라 바꿀 줄로 세지 않는다("● / 완료 / 보고" 의 ● 가 사라졌다). 새 줄이 그 기호까지
    // 읽었을 때만 아래에서 뺀다
    const own = over.filter(inside), marks = own.filter(it => MARK.test(it.text.trim())), had = own.filter(it => !marks.includes(it))
    if (over.some(it => !inside(it) && overX(it, box) > box.w * 0.5)) continue
    const gray = grayCrop(rgba, width, box), ink = inkStats(gray)
    if (ink.contrast < Math.max(1, tuning.minInkContrast) || ink.inkRatio < 0.01) continue
    // 줄끼리 맞닿아 빈 행이 없는 띠(두세 줄 높이)는 골짜기 행에서 줄 수만큼 가른다. 못 가르면 이 상자는 그대로 둔다
    const bands: ReturnType<typeof splitRowBands> = []
    let cut = true
    for (const band of splitRowBands(gray, box.w, box.h, ink, 0.45)) {
      const bh = band.y1 - band.y0
      if (bh <= lineH * BAND_MAX) { bands.push(band); continue }
      const sub = gray.subarray(band.y0 * box.w, band.y1 * box.w)
      const parts = valleyBands(sub, box.w, bh, ink, Math.min(4, Math.round(bh / lineH)))
      if (!parts) { cut = false; break }
      for (const p of parts) bands.push({ ...p, y0: p.y0 + band.y0, y1: p.y1 + band.y0 })
    }
    if (!cut || bands.length < 2 || bands.some(b => b.y1 - b.y0 < lineH * BAND_MIN)) continue
    if (bands.length <= own.length && had.every(it => it.confidence >= SURE)) continue
    // 띠가 원래 줄의 행보다 적으면 두 줄이 한 띠에 묶인 것이다: 흐리게 읽혔던 줄이 사라진다("지원가능 / 의관대학 / (별표)" → "지원 가능 / 의관대학")
    const rows = rowCount(had)
    if (bands.length < rows) continue
    const lines = bandBoxes(box, bands, height)
    if (lines.length !== bands.length) continue
    // 띠 상자가 칸 안 원래 줄의 잉크를 글자 폭의 20% 넘게 못 덮으면 끝 글자가 잘린 crop 이다: 괘선에 바짝 붙은 수의 끝자리가 안쪽 여백에
    // 잘리거나("11,457" → "11,45/"), 같은 수가 위아래로 쌓여 세로획이 괘선 열로 보이고 잉크 폭에서 빠졌다("1,908,221,000" → "1,908,221,00").
    // 그런 줄을 확신하며 틀리게 읽으므로 이 상자는 그대로 둔다. 칸 밖까지 걸친 원래 줄(이웃 칸 글을 문 상자)은 견줄 수 없어 세지 않는다
    const clipped = had.some(it => {
      if (it.x < box.x - INSET - 1 || it.x + it.w > box.x + box.w + INSET + 1) return false
      const line = nearest(lines, it), slack = (it.w / Math.max(1, bare(it.text).length)) * CUT_SLACK
      return it.x < line.x - slack || it.x + it.w > line.x + line.w + slack
    })
    // 이웃 칸으로 한 글자와 칸 여백만큼 넘게 걸친 줄은 이웃 칸 글을 함께 읽었을 수 있어("지원과 1,250" 0.85) 흐려도 글을 잃으면 안 된다. 그보다
    // 덜 걸친 것은 검출 상자 여백이고, WEAK_LINE_SCORE 아래는 여러 줄이 눌린 글이다("거주지내 / 통근 / 취업자" 를 "지" 0.69 로). 넘친 끝에 이웃 칸
    // 줄이 닿아 있으면 그 글자 끝자락을 문 것이라 잃을 글이 없다("정책관 | 서비스 / 정책관" 을 "나정책관" 0.81 로)
    const spills = (it: OcrItem) => it.w - overX(it, box) > INSET + lineH * SPILL && !items.some(o => o !== it && overY(o, it) * 2 > Math.min(o.h, it.h) &&
      (it.x < box.x && o.x < it.x && o.x + o.w >= it.x - INSET * 2 || it.x + it.w > box.x + box.w && o.x + o.w > it.x + it.w && o.x <= it.x + it.w + INSET * 2))
    const must = had.filter(it => it.confidence >= SURE || it.confidence >= WEAK_LINE_SCORE && spills(it))
    if (!clipped) asks.push({ had, marks, stay: over.filter(it => !had.includes(it)), must, lines, rows })
  }
  if (!asks.length) return out
  const read = await engine.recognizeLines(rgba, width, asks.flatMap(a => a.lines), tuning)
  let k = 0
  for (const a of asks) {
    const got = read.slice(k, k += a.lines.length)
    // 겹치는 상자(큰 칸 안의 작은 칸)에서 이미 바꾼 자리는 넘어간다: 같은 줄이 두 번 나가지 않게
    if (a.lines.some(l => out.add.some(o => hits(l, o)))) continue
    // 띠마다 확신해 읽어야 한다: 원래 줄과 같은 글로 읽힌 띠는 그 줄이 이미 받은 것이라 문턱을 다시 걸지 않는다("(6)" 0.86)
    const same = (t: string) => a.had.some(it => bare(it.text) === bare(t))
    // 글자·숫자가 없는 띠(줄 사이 가운뎃점 "지청 / ⋅ / 출장 / 소" 를 "." 0.55 로 읽음)는 줄로 세지 않고 뺀다
    const rs = got.filter(r => !r || /[\p{L}\p{N}]/u.test(r.text))
    if (rs.length < Math.max(2, a.rows) || rs.some(r => !r || r.confidence < SURE && !same(r.text))) continue
    const lines = rs as OcrItem[]
    // 그대로 둘 줄이 이미 덮은 자리를 또 읽었으면 같은 글이 두 번 나간다(이웃 칸 줄이 이 칸 글까지 문 "지원과 1" 과 "1")
    if (lines.some(r => a.stay.some(o => hits(o, r) && overX(o, r) * overY(o, r) * 2 > r.w * r.h))) continue
    // 글자·숫자가 같은 줄은 띠 읽기가 부호를 더 찾았을 때만 새 글을 쓴다: 띠 읽기가 쉼표나 "-" 를 잃거나 바꿔 읽기도 한다("3,395,868,000" →
    // "3,395,868000", "2,240" → "2.240"). 흐리게 읽혔던 줄은 온전한 수일 때만 원래 부호를 믿는다("'8.7." 의 따옴표는 잡음)
    const word = (t: string) => t.replace(/[^\p{L}\p{N}]/gu, "")
    for (const it of a.had) {
      const r = nearest(lines, it), old = bare(it.text), now = bare(r.text)
      if (word(old) === word(now) && (it.confidence >= SURE ? old.length >= now.length : old.length > now.length && SIGNED_NUMBER.test(old))) r.text = it.text
    }
    // 잃으면 안 되는 원래 줄은 같은 자리의 띠 줄이 담아야 한다. 흐리게 읽혔던 줄은 확신해 읽은 띠 줄로 바꾼다
    if (!a.must.every(it => bare(nearest(lines, it).text).includes(bare(it.text)))) continue
    const all = bare(lines.map(r => r.text).join("")), was = bare([...a.had].sort((p, q) => p.y - q.y || p.x - q.x).map(it => it.text).join(""))
    // 글자·숫자가 그대로면 부호가 늘 때만 바꾼다("(m" → "(m)"): 줄 좌표만 달라져 뒤 단계의 줄 묶음을 흔들 까닭이 없다
    if (all.length <= was.length && word(all) === word(was)) continue
    for (const it of a.had) out.drop.add(it)
    // 글과 한 행인 표시 기호까지 새 줄이 읽었으면("□ 여") 원래 기호 줄은 뺀다
    for (const m of a.marks) if (nearest(lines, m).text.includes(m.text.trim())) out.drop.add(m)
    out.add.push(...lines)
  }
  return out
}
