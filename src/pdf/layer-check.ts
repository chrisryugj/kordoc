/**
 * 글자층이 깨졌다고 본 쪽(제어 문자·PUA·대체 문자 비율, 한글 자소 분포)의 글자층이 실제로는 멀쩡한가 — OCR 로 읽은 글과 대조한다.
 * 공백 글리프를 제어 문자로 매핑한 PDF 는 글이 모두 맞는데도 제어 문자 비율이 높아, OCR 글로 바꾸면 맞던 글자가 틀렸다("배우자" → "백우장", #531)
 */
import type { IRBlock } from "../types.js"

/** 두 글이 같은 글이라고 볼 낱말 일치율(양방향) — 말뭉치의 멀쩡한 쪽 0.81~1.00, 글꼴 매핑이 깨진 쪽 0.76 이하 */
const SAME_TEXT = 0.8
/** 이보다 낱말이 적으면 일치율을 믿지 않는다 */
const MIN_WORDS = 10

/** 블록에 든 글 조각 — 표는 칸마다, 칸 안에 표가 있으면 그 안의 칸과 글까지 */
function blockTexts(b: IRBlock): string[] {
  const own = b.table ? b.table.cells.flat().flatMap(c => (c.blocks?.length ? c.blocks.flatMap(blockTexts) : [c.text])) : [b.text ?? ""]
  return [...own, ...(b.children ?? []).flatMap(blockTexts)]
}
/** 글자층 표의 글이 든 칸이 OCR 표의 이 비율보다 적으면 여러 행이 한 칸에 뭉친 표다. 틀 안 표를 편 차이로는 칸 수가 거의 같다 */
const CELLS_KEPT = 0.8
/** 두 열 이상 표에서 글이 든 칸 수 — 한 칸 상자는 제목 틀이라 세지 않는다 */
const cellCount = (blocks: IRBlock[]) => blocks.flatMap(b => (b.table && b.table.cols > 1 ? blockTexts(b) : [])).filter(t => t.trim()).length

function words(blocks: IRBlock[]) {
  const bag = new Map<string, number>()
  let size = 0
  for (const w of blocks.flatMap(blockTexts).join(" ").match(/[가-힣]{2,}|[A-Za-z]{3,}/g) ?? []) { bag.set(w, (bag.get(w) ?? 0) + 1); size++ }
  return { bag, size }
}

/**
 * 글자층을 그대로 두어도 되는가. 한쪽으로만 재면 깨진 글이 기호로 나온 쪽이 멀쩡해 보인다(낱말로 세지 않는다).
 * 글자층이 표 행을 나누지 못한 쪽(가로 괘선이 적은 재무제표)은 OCR 이 세운 표가 나아 false
 */
export function layerHolds(layer: IRBlock[], ocr: IRBlock[]): boolean {
  const a = words(layer), b = words(ocr)
  if (Math.min(a.size, b.size) < MIN_WORDS || cellCount(layer) < cellCount(ocr) * CELLS_KEPT) return false
  let same = 0
  for (const [w, n] of a.bag) same += Math.min(n, b.bag.get(w) ?? 0)
  return same >= Math.max(a.size, b.size) * SAME_TEXT
}
