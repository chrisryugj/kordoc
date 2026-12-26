/**
 * PDF 헤딩 강등 — 승격 패스들이 끝난 뒤, 제목이 될 수 없는 역할의 줄을 본문으로 되돌린다.
 *
 * 승격 패스는 글꼴 크기·서체 차이만 보므로 쪽 머리말·꼬리말, 캡션, 번호 붙은 수식 줄,
 * 문장 중간에서 끊긴 줄도 올린다. 여기서는 문자열 정답이 아니라 역할 증거(쪽 가장자리 띠와
 * 쪽번호, 캡션 표지, 수식 번호·관계 기호, 소문자로 시작하는 이어진 문장)로만 판단한다.
 */

import type { IRBlock } from "../types.js"
import { TOC_BLOCKS } from "./table-roles.js"
import { maxOf, minOf } from "./large-arrays.js"
import { mapPuaText } from "../shared/pua.js"
import { isBodySentence, SENTENCE } from "../shared/body-sentence.js"

/** 파서가 글에 넣는 밑줄·첨자 표지. 판정은 표지를 뺀 글로 한다. 꺾쇠로 적은 제목("<조문 대비표>")은 표지가 아니라 글이다 */
const INLINE_TAGS = /(?<!\\)<\/?(?:u|sup|sub)>/g
const PAGE_NUMBER = /^(?:\d{1,4}|[ivxlc]{1,7})$/i
const CAPTION = /^(?:Table|Figure|Fig\.?)\s*\d+(?:\.\d+)*\s*[.:]/i
const EQUATION_NUMBER = /\t\(\d{1,3}[a-z]?\)\s*$/
/** 별행 수식 — 관계 기호·근호·큰 연산자가 든 줄은 절 제목이 아니다 (#89 "MultiHead(Q, K, V) = Concat(…)") */
const DISPLAY_MATH = /=|[√∑∏∫∂∇≤≥≈≠∈∀∃]/

/**
 * 제목 아래 단계의 항목 부호. "□ 추진계획" 아래의 "ㅇ 사업비 : …"·"- …"·"* …" 줄은 글씨가 굵거나 표 글보다 커도 제목이 아니다.
 * 이름을 가린 "○○시"와 앞뒤에 줄표를 둔 "- 목 차 -" 는 항목이 아니다
 */
const LOWER_ITEM = /^(?:ㅇ(?!ㅇ)|○(?!\s*○)|[◦❍•·∙․▪※→⇒☞*]|[-–―━](?!.*[-–―━]$))/

/** 글자 수가 가장 많은 글자 크기. 그 크기의 글자가 min 자보다 적으면 0 (표지처럼 큰 글자 몇 줄뿐인 쪽은 본문 크기를 알 수 없다) */
function bodySize(blocks: IRBlock[], min = 0): number {
  const chars = new Map<number, number>()
  for (const b of blocks) if (b.type !== "table" && b.text && b.style?.fontSize) chars.set(b.style.fontSize, (chars.get(b.style.fontSize) ?? 0) + b.text.length)
  const [size, count] = [...chars].sort((a, b) => b[1] - a[1])[0] ?? [0, 0]
  return count >= min ? size : 0
}

/** A running head sits in the outer band of the page with nothing beyond it and
 * spreads its parts to the page edges (tab-separated), usually with a page number. */
function isRunningHead(block: IRBlock, page: IRBlock[], pageHeight: number | undefined): boolean {
  const box = block.bbox, text = block.text?.trim()
  if (!box || !text || !pageHeight) return false
  const top = box.y + box.height >= pageHeight * 0.9
  const bottom = box.y <= pageHeight * 0.1
  if (!top && !bottom) return false
  const others = page.filter(o => o !== block && o.bbox && o.type !== "image" && o.type !== "separator")
  if (top && others.some(o => o.bbox!.y + o.bbox!.height > box.y + box.height)) return false
  if (bottom && others.some(o => o.bbox!.y < box.y)) return false
  // A title always has content after it: a single line closing the page's bottom band is a footer.
  if (bottom && box.height <= (block.style?.fontSize ?? 0) * 1.6) return true
  if (!text.includes("\t")) return false
  const parts = text.split(/\t+/).map(part => part.trim()).filter(Boolean)
  if (parts.length >= 2 && (PAGE_NUMBER.test(parts[0]) || PAGE_NUMBER.test(parts[parts.length - 1]))) return true
  const left = minOf(page.filter(o => o.bbox).map(o => o.bbox!.x))
  const right = maxOf(page.filter(o => o.bbox).map(o => o.bbox!.x + o.bbox!.width))
  return right > left && box.width >= (right - left) * 0.6
}

const LETTERS = "가나다라마바사아자차카타파하"
/** 차례 줄. 탭이나 점선 뒤 쪽 번호로 끝난다. 점선은 첫 점에서만 본다: 점마다 다시 보면 쪽 번호 없는 긴 점선에서 점 수의 제곱만큼 걸린다 */
const CONTENTS_LINE = /(?:\t|(?<![.·…‥․∙⋯])[.·…‥․∙⋯]{3,})\s*\d{1,4}$/

/** 줄 머리 번호의 꼴("1."·"가)"·"①")과 차례. 한 줄에 이어 적은 선지("① 5 ② 6")는 마지막 번호까지 본다 */
function numberHead(text: string): { kind: string; first: number; last: number } | null {
  if (/^[①-⑳㉠-㉭]/.test(text)) {
    const first = text.charCodeAt(0)
    let last = first
    while (text.includes(String.fromCharCode(last + 1))) last++
    return { kind: text[0] < "㉠" ? "①" : "㉠", first, last }
  }
  const m = /^(제\s*|\()?(\d{1,3}|[가-하])(\s*조|[.)])(?!\d)/.exec(text)
  const letter = m ? LETTERS.indexOf(m[2]) : -1
  if (!m || (letter < 0 && !/\d/.test(m[2]))) return null
  const order = letter < 0 ? Number(m[2]) : letter + 1
  return { kind: `${m[1]?.trim() ?? ""}${letter < 0 ? 1 : "가"}${m[3].trim()}`, first: order, last: order }
}

/** 둘만 이어져도 목록인 번호. "1."·"가." 둘은 절 제목일 수 있어 셋부터 본다 */
const ITEM_KINDS = ["①", "㉠", "1)", "(가)"]

/**
 * 한 쪽의 목록 줄과 차례 줄. 같은 꼴의 번호가 바로 아랫줄로 이어지면 제목이 아니라 목록이다(부서 이름 "1. …"·"2. …", 시험지 선지).
 * 번호는 이어지는데 줄 사이가 벌어졌거나 다른 단에 있으면 빈 서식의 항목 제목·그림 속 이름표라 그 번호는 모두 둔다
 * ("3. 취약점 증명" 아래에 적을 자리를 비워 둔 신고서). 차례 줄은 제목이 서로 다른 셋부터다("Parameters⇥1" 은 설명서의 항목 이름)
 */
function listLines(page: IRBlock[]): IRBlock[] {
  const lines = page.map(b => ({ b, text: b.type === "table" ? "" : (b.text ?? "").replace(INLINE_TAGS, "").trim() }))
  const contents = lines.filter(l => CONTENTS_LINE.test(l.text))
  const found = new Set(contents.map(l => l.text.replace(CONTENTS_LINE, ""))).size >= 3 ? contents.map(l => l.b) : []
  let run: IRBlock[] = [], kind = "", first = 0, last = 0, scattered = false
  const close = () => { if (!scattered && last - first >= (ITEM_KINDS.includes(kind) ? 1 : 2)) found.push(...run) }
  for (const { b, text } of lines) {
    const head = numberHead(text), prev = run.at(-1)?.bbox, box = b.bbox, size = b.style?.fontSize ?? 10
    const follows = !!head && head.kind === kind && head.first === last + 1
    const drop = prev && box ? prev.y - (box.y + box.height) : Infinity // 음수면 옆 칸이나 다음 단
    const near = drop < 0 || drop <= size * (ITEM_KINDS.includes(kind) ? 2.5 : 3.5) && Math.abs(box!.x - prev!.x) <= size * 3
    if (!follows || !near) { if (!follows) close(); run = []; kind = head?.kind ?? ""; first = head?.first ?? 0; last = first; scattered = follows }
    if (head) { run.push(b); last = head.last }
  }
  close()
  return found
}

function unbalancedClose(text: string): boolean {
  return (text.match(/\)/g)?.length ?? 0) > (text.match(/\(/g)?.length ?? 0)
}

export function demoteNonHeadingRoles(blocks: IRBlock[], pageHeights: Map<number, number>, faceNames?: Map<string, string>): void {
  const byPage = new Map<number, IRBlock[]>()
  for (const block of blocks) {
    const page = byPage.get(block.pageNumber ?? 0) ?? []
    page.push(block)
    byPage.set(block.pageNumber ?? 0, page)
  }
  // The page's prose style (face + size carrying most paragraph text): a sentence-long
  // block set in it has no typographic distinction left to make it a title.
  const bodyStyle = new Map<number, string>()
  const bodySizes = new Map<number, number>()
  for (const [pageNumber, page] of byPage) {
    const chars = new Map<string, number>()
    const sizes = new Map<number, number>()
    let proseChars = 0
    for (const b of page) {
      if ((b.type !== "paragraph" && b.type !== "heading") || !b.text || !b.style?.fontName || !b.style.fontSize) continue
      const key = `${b.style.fontName}:${b.style.fontSize}`
      chars.set(key, (chars.get(key) ?? 0) + b.text.length)
      if (b.type === "paragraph" && b.style.fontName === "ocr") {
        sizes.set(b.style.fontSize, (sizes.get(b.style.fontSize) ?? 0) + b.text.length)
        proseChars += b.text.length
      }
    }
    const [key, count] = [...chars].sort((a, b) => b[1] - a[1])[0] ?? []
    if (key && count! >= 300) bodyStyle.set(pageNumber, key)
    if (proseChars >= 300) {
      let cumulative = 0
      for (const [size, count] of [...sizes].sort((a, b) => a[0] - b[0])) {
        cumulative += count
        if (cumulative > proseChars / 2) { bodySizes.set(pageNumber, size); break }
      }
    }
  }
  // A wrapped explanation followed immediately by a same-style statutory reference
  // is prose, even when small-font tables dominate the document's item median.
  const citedProse = new Set<IRBlock>()
  // A sequential, aligned run containing wrapped prose is a numbered body list.
  // Short chapter labels and visibly bold title faces do not supply this evidence.
  const numberedProse = new Set<IRBlock>()
  for (const page of byPage.values()) {
    const numbered = page.filter(b => (b.type === "heading" || b.type === "paragraph") &&
      /^[①-⑮]\s*/.test(b.text?.trim() ?? "") && b.bbox && b.style?.fontName && b.style.fontSize &&
      !/Bold|Black|Heavy|Semibold/i.test(faceNames?.get(b.style.fontName) ?? ""))
    let chain: IRBlock[] = []
    const finish = () => {
      if (chain.length < 3 || !chain.some(b => (b.text?.length ?? 0) >= 40 &&
          b.bbox!.height >= b.style!.fontSize! * 2.4)) return
      for (const b of chain) numberedProse.add(b)
      const first = chain[0], size = first.style!.fontSize!
      for (const b of page) if (/^[○●•◦]\s/.test(b.text?.trim() ?? "") &&
          b.style?.fontName === first.style?.fontName && b.style?.fontSize === size && b.bbox &&
          Math.abs(b.bbox.x - first.bbox!.x) <= size * 0.5 && (b.text?.length ?? 0) >= 15) numberedProse.add(b)
    }
    for (const b of numbered) {
      const prev = chain.at(-1), size = b.style!.fontSize!
      if (!prev || b.text!.trim().charCodeAt(0) !== prev.text!.trim().charCodeAt(0) + 1 ||
          b.style!.fontName !== prev.style!.fontName || size !== prev.style!.fontSize ||
          Math.abs(b.bbox!.x - prev.bbox!.x) > size * 0.5 ||
          prev.bbox!.y - (b.bbox!.y + b.bbox!.height) > size * 8) { finish(); chain = [] }
      chain.push(b)
    }
    finish()
  }
  const listed = new Set([...byPage.values()].flatMap(listLines))
  const docSize = bodySize(blocks), pageSizes = new Map([...byPage].map(([n, page]) => [n, bodySize(page, 300)]))
  for (let i = 0; i + 1 < blocks.length; i++) {
    const prose = blocks[i], reference = blocks[i + 1]
    const a = prose.bbox, b = reference.bbox, size = prose.style?.fontSize ?? 0
    const source = reference.text?.replace(INLINE_TAGS, "").trim() ?? ""
    if ((prose.type !== "heading" && prose.type !== "paragraph" && prose.type !== "list") ||
        (reference.type !== "heading" && reference.type !== "paragraph") ||
        (prose.text?.length ?? 0) < 40 || !a || !b || size <= 0 ||
        a.height < size * 2.4 || prose.pageNumber !== reference.pageNumber ||
        prose.style?.fontName !== reference.style?.fontName || prose.style?.fontSize !== reference.style?.fontSize ||
        (Math.abs(a.x - b.x) > size && !(/^[○●•◦]\s/.test(prose.text ?? "") && b.x >= a.x && b.x - a.x <= size * 2)) || a.y - (b.y + b.height) < 0 || a.y - (b.y + b.height) > size ||
        !/^[（(].*(?:제\s*\d+\s*조|(?:Article|Section)\s+\d+).*[）)]$/i.test(source)) continue
    citedProse.add(prose)
    citedProse.add(reference)
  }
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (block.type !== "heading" || !block.text) continue
    const text = block.text.replace(INLINE_TAGS, "").trim()
    const fsz = block.style?.fontSize ?? 0
    // A part title between two runs of contents entries is itself an entry.
    const tocEntry = i > 0 && TOC_BLOCKS.has(blocks[i - 1]) && TOC_BLOCKS.has(blocks[i + 1])
    const page = byPage.get(block.pageNumber ?? 0) ?? []
    const body = bodyStyle.get(block.pageNumber ?? 0) ?? ""
    // 본문과 서체·크기가 같은 문장은 짧아도 제목이 아니고, 60자가 넘는 문장은 다른 서체나 조금 큰 글자(문서 가운데 값보다 커서 올라온 것)여도 본문이다
    const proseStyle = !!body && (body === `${block.style?.fontName}:${fsz}` ? text.length > 60 || SENTENCE.test(text)
      : text.length > 60 && SENTENCE.test(text) && fsz <= Number(body.split(":")[1]) * 1.35)
    // 굵은 글씨로 쓴 문장이나 본문이 적은 쪽의 문장도 본문이다
    const textSize = Math.max(docSize, pageSizes.get(block.pageNumber ?? 0) ?? 0), sentence = isBodySentence(text, fsz / textSize)
    // 항목 부호로 시작해도 본문보다 훨씬 큰 줄은 제목이다(사전의 표제어 "• 家給人足(가급인족)" 은 10pt 본문에 13pt)
    const lowerItem = LOWER_ITEM.test(mapPuaText(text)) && fsz <= textSize * 1.25
    // A bare section number is the first part of the title that follows it.
    const next = blocks[i + 1]
    // 제목 가운데 위에 더 큰 글자로 따로 선 장 번호("2" ⏎ "The Lost Homeland")는 따로 선 제목이다(ODL 021)
    const nb = next?.bbox, bb = block.bbox
    const chapterNumber = !!nb && !!bb && fsz >= (next?.style?.fontSize ?? 0) * 1.2 && Math.abs(bb.x - nb.x) > fsz &&
      Math.abs((bb.x + bb.width / 2) - (nb.x + nb.width / 2)) < nb.width * 0.1
    if (/^\d+(?:\.\d+)*\.?$/.test(text) && next?.type === "heading" && next.text && next.pageNumber === block.pageNumber && !chapterNumber) {
      next.text = `${block.text.trim()} ${next.text.trim()}`
      blocks.splice(i--, 1)
      continue
    }
    // 제목이 두 줄로 꺾여 둘째 줄이 소문자 낱말로 시작하면(같은 서체·크기, 바로 아래) 소문자 시작 강등에 걸려 본문으로 떨어진다 — 제목에 잇는다.
    // 줄 간격이 넓어(1.9em) 쌓인 제목 줄 잇기(mergeStackedHeadingLines)를 못 받은 둘째 줄은 아직 제목이다(ODL 199 슬라이드 패널 제목 "…E2E performance ⏎ evaluation1").
    // 캡션("Table 2: …") 아래 제목 모양 줄은 캡션에 잇지 않고 따로 강등한다(종전 동작, pdf-structure-roles 테스트 고정)
    if ((next?.type === "paragraph" || next?.type === "heading" && !CAPTION.test(text)) && next.pageNumber === block.pageNumber && next.text && next.bbox && block.bbox &&
        next.style?.fontName === block.style?.fontName && next.style?.fontSize === block.style?.fontSize && fsz > 0 &&
        /^[a-z]/.test(next.text.trim()) && next.text.trim().length <= 40 && !/[.:;!?]$/.test(next.text.trim()) &&
        block.bbox.y - (next.bbox.y + next.bbox.height) < fsz * 1.2 &&
        Math.abs(next.bbox.x - block.bbox.x) < fsz) {
      block.text = `${block.text.trim()} ${next.text.trim()}`
      block.bbox = { ...block.bbox, y: next.bbox.y, height: block.bbox.y + block.bbox.height - next.bbox.y }
      blocks.splice(i + 1, 1)
    }
    // 두 제목 줄 사이에 다른 서체로 끼운 이음 기호("WHY IT IS IMPORTANT ⏎ & ⏎ WHAT YOU CAN DO")는 한 제목이다
    const after = blocks[i + 2]
    if ((next?.type === "paragraph" || next?.type === "heading") && /^(?:&|\+|and|or)$/i.test(next.text?.trim() ?? "") &&
        after?.type === "heading" && after.text && after.pageNumber === block.pageNumber && next.pageNumber === block.pageNumber &&
        after.style?.fontSize === block.style?.fontSize) {
      block.text = `${block.text.trim()} ${next.text!.trim()} ${after.text.trim()}`
      blocks.splice(i + 1, 2)
    }
    // 본문 크기보다 작아 읽을 수 없는 크기(7.5pt 미만)의 글은 제목이 아니다 — 슬라이드 차트 축 라벨("Parsing-F1" 6pt)
    const tiny = fsz > 0 && fsz < 7.5
    // 같은 줄 왼쪽에 떨어져 놓인 소문자 항목 부호("n.")는 본문 항목의 굵은 도입문이다 — 부호와 합쳐 문단으로
    const prev = blocks[i - 1]
    if (prev?.type === "paragraph" && prev.pageNumber === block.pageNumber && /^[a-z]{1,3}[.)]$/.test(prev.text?.trim() ?? "") &&
        prev.bbox && block.bbox && Math.abs(prev.bbox.y - block.bbox.y) < 2 && prev.bbox.x + prev.bbox.width <= block.bbox.x) {
      prev.text = `${prev.text!.trim()} ${block.text.trim()}`
      prev.bbox = { ...prev.bbox, width: block.bbox.x + block.bbox.width - prev.bbox.x }
      blocks.splice(i--, 1)
      continue
    }
    // 제목 앞 절 번호가 다른 서체라 따로 떨어진 것 — 같은 줄 왼쪽("4 | Al-Sadu Symbols")이나 바로 위 왼끝 맞춘 큰 번호("4⏎Basis Fields")는 제목의 일부다
    if (prev?.type === "paragraph" && prev.pageNumber === block.pageNumber && /^\d{1,2}(?:\.\d{1,2})*\.?$/.test(prev.text?.trim() ?? "") &&
        prev.bbox && block.bbox && fsz > 0 && (
          Math.abs(prev.bbox.y - block.bbox.y) < 2 && prev.bbox.x + prev.bbox.width <= block.bbox.x && block.bbox.x - (prev.bbox.x + prev.bbox.width) < fsz * 3 ||
          Math.abs(prev.bbox.x - block.bbox.x) < 2 && (prev.style?.fontSize ?? 0) >= fsz && prev.bbox.y - (block.bbox.y + block.bbox.height) < fsz * 1.5)) {
      block.text = `${prev.text!.trim()} ${block.text.trim()}`
      blocks.splice(i - 1, 1)
      // 붙인 제목도 아래 강등 판정을 다시 받는다 — 슬라이드 차트 값 라벨 "82.65" 가 옆 라벨 "9" 를 절 번호로 붙여 글자 없는·작은 글 강등을 건너뛰고 제목으로 남았다(ODL 199)
      i -= 2
      continue
    }
    // OCR 본문 두 배 크기의 표시 제목은 아래에 더 큰 제목이 있어도 작은 머리표가 아니다.
    // 텍스트층의 실제 글자 크기는 이 보정에서 제외한다 — 슬라이드의 작은 주석은 본문 기준이 아니다.
    const box = block.bbox, size = block.style?.fontSize ?? 0
    const kicker = !!box && size > 0 && next?.type === "heading" && next.pageNumber === block.pageNumber && !!next.bbox &&
      (block.style?.fontName !== "ocr" || size < (bodySizes.get(block.pageNumber ?? 0) ?? Infinity) * 2) &&
      (next.style?.fontSize ?? 0) >= size * 1.3 && box.y - (next.bbox.y + next.bbox.height) <= size * 3 &&
      Math.min(box.x + box.width, next.bbox.x + next.bbox.width) - Math.max(box.x, next.bbox.x) >= Math.min(box.width, next.bbox.width) * 0.5 &&
      !page.some(o => o !== block && o.bbox && o.bbox.y > box.y + box.height && o.type !== "image")
    // 제목 바로 아래 본문 크기 기울임 줄(저자·소속 "Staff of the … Directorate")은 부제가 아니라 필자 줄이다
    const face = faceNames?.get(block.style?.fontName ?? "") ?? ""
    const [bodyFace, bodySize] = (bodyStyle.get(block.pageNumber ?? 0) ?? "").split(":")
    const byline = /Italic|Oblique/i.test(face) && !/Bold|Black|Heavy|Semibold/i.test(face) && !!bodyFace &&
      size <= Number(bodySize) + 0.5 && blocks[i - 1]?.type === "heading" && blocks[i - 1].pageNumber === block.pageNumber
    // OCR 로 읽은 제목 후보는 글자 상자 높이만 근거라 인포그래픽 글 조각이 올라온다 — 문장부호로 시작하거나 "…"(인식 끊김)가 들었거나,
    // 글자가 둘 미만이거나, 일곱 어절 넘는 문장이면 제목이 아니다 (ODL 141 ". Uploading you … llection", "C")
    const ocrFragment = block.style?.fontName === "ocr" && (/^[.,;:…·•-]/.test(text) || text.includes("…") ||
      (text.match(/\p{L}/gu)?.length ?? 0) < 2 || text.split(/\s+/).length > 7)
    // OCR 높이는 글자 크기의 근사다. 양쪽 본문 줄과 겹치는 같은 열의 상자는 독립 제목의 크기 증거가 아니다.
    const crowdedOcr = block.style?.fontName === "ocr" && !!box &&
      [prev, next].every(o => o?.type === "paragraph" && o.pageNumber === block.pageNumber &&
        o.style?.fontName === "ocr" && !!o.bbox && (o.text?.length ?? 0) >= 15 &&
        Math.abs(o.bbox.x - box.x) <= size * 0.25 &&
        Math.min(o.bbox.y + o.bbox.height, box.y + box.height) - Math.max(o.bbox.y, box.y) >= o.bbox.height * 0.2) &&
      prev!.bbox!.y > box.y && next!.bbox!.y < box.y
    if (listed.has(block) || lowerItem || numberedProse.has(block) || citedProse.has(block) || ocrFragment || crowdedOcr || tocEntry || proseStyle || sentence || kicker || byline || tiny || !/\p{L}/u.test(text) && !chapterNumber || /^[a-z]/.test(text) || CAPTION.test(text) || EQUATION_NUMBER.test(block.text) || DISPLAY_MATH.test(text) ||
        // 닫는 괄호가 여는 괄호보다 많으면 앞 줄에서 이어진 문장 조각이다 ("Fact-checking) and is used …") — "1)"·"가)" 앞머리 번호는 빼고 센다
        unbalancedClose(text.replace(/^\s*[\dA-Za-z가-힣ⅰ-ⅹ]{1,3}\)\s*/, "")) ||
        isRunningHead(block, page, pageHeights.get(block.pageNumber ?? 0))) {
      block.type = "paragraph"
      block.level = undefined
    }
  }
}
