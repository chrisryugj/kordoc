/**
 * OCR 글줄(래스터 px) → IR 블록 — 상자를 줄로 묶고 PDF 좌표로 옮겨 텍스트층과 같은 블록 파이프라인에 태운다.
 * PDF 쪽(pdf-ocr.ts)과 이미지 입력(image-ocr.ts)이 함께 쓴다
 */

import { extractPageBlocksWithLines } from "../pdf/page-blocks.js"
import type { LineSegment } from "../pdf/line-types.js"
import type { NormItem } from "../pdf/text-line.js"
import { escapeLiteralTags } from "../script-tags.js"
import { escapeLiteralDollar } from "../table/builder.js"
import type { IRBlock } from "../types.js"
import { JOIN_SCORE, type OcrItem } from "./engine-params.js"
import { chartPlotItems } from "./ocr-chart-axes.js"
import { splitOcrContactColumns, splitOcrJoinedHeaders, splitOcrNameValueColumns, splitOcrProseRows, splitStackedOcrRows, unframeOcrLayoutTables } from "./ocr-table-repair.js"
import { sideStrips, stripBlock } from "./side-strip.js"
import { copyOcrTextGaps, ocrTextGaps, rememberOcrTextGaps } from "./text-gaps.js"

/** pdfjs 연산자 목록 (그래픽만 쓴다 — 괘선·채움·그림 영역) */
export type PageOps = { fnArray: Uint32Array | number[]; argsArray: unknown[][] }

const middle = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]

/** 긴 글줄 상자 — 폭이 높이의 7배 이상이고 숫자가 글자의 30% 미만(금액 칸 "경정4,200,000원"·"210mm×297mm" 은 표 칸이다) */
const proseBox = (b: OcrItem) => {
  const t = b.text.replace(/\s/g, "")
  return b.w >= b.h * 7 && (t.match(/\d/g)?.length ?? 0) < t.length * 0.3
}

/**
 * OCR 박스를 줄로 묶는다(박스 번호 묶음). 같은 줄 조각도 글자 크기(큰 대표 줄)·숫자 하강부·기울어진 감열지 때문에 박스 아래 끝이
 * 몇 pt 씩 어긋나, 박스마다 아래 끝을 기준선으로 넘기면 블록 파이프라인의 줄 묶음(3pt)이 한 줄을 여럿으로 쪼개고 위쪽 y 순으로
 * 뒤집는다(#141 영수증: "탄현점 / 이마트", 품목 바코드·단가·금액이 다른 행). 중심 y 차이 ≤ 작은 박스 높이의 절반이면 한 줄,
 * 가로로 크게 겹치는 박스는 같은 줄에 넣지 않는다(큰 로고 박스가 위아래 두 줄을 잇지 않게).
 * 한 줄 조각은 높이가 엇비슷하다 — 줄 높이 중앙값과 두 배 넘게 다른 박스는 인식 신뢰도 0.8 미만 박스(아이콘·로고·QR 잡음)가 낄 때
 * 묶지 않는다. 높이는 줄 높이 중앙값과 잰다(줄의 작은 숫자 박스 하나와 재면 두 행에 걸친 칸 박스가 제 행을 놓친다, changwon-plan2026
 * "3/8"). 신뢰도가 높으면 높이 차가 커도 같은 줄 — 기울어진 스캔의 긴 글줄 박스는 기울기만큼 키가 크고 체크 표 "√" 옆 라벨·두 줄이 한
 * 박스로 붙은 칸도 2~2.7배다(열화 서식 OCR 다섯 쪽 CER 상승). 그림 영역에서는 높이의 8배 넘게 떨어진 조각은 세로 중심이 작은 박스
 * 높이의 0.35 안일 때만 같은 줄(차트 범례와 먼 축 눈금 — 쪽 전체 OCR 의 서식 먼 칸은 쪽이 기운 만큼 어긋난다). 긴 글줄(폭이 높이의
 * 7배 이상 — 서식 라벨 "주민등록번호" 6배는 아니다, 숫자가 30% 넘는 금액 칸도 아니다 — 예산 표 행의 항목명과 "경정4,200,000원")은 줄 안
 * 가장 가까운 긴 글줄과 높이의 5배 넘게 떨어지면 묶지 않는다(범례 라벨 사이 3~4배는 한 줄). 짧은 조각(숫자·라벨 칸)은 멀어도 묶는다
 * (영수증 금액 칸).
 * 두 단 글의 좌우 줄은 높이가 엇비슷해도 다른 줄이다(ODL 141 두 단 카드 인포그래픽: 좌우 카드 줄 틈 7~60배 — 4.21.3 에서 한 줄로
 * 묶여 단 분리가 깨지고 가짜 표가 됐다, NID 0.96 → 0.44).
 */
export function groupOcrLines(items: OcrItem[], figureRegion = false): number[][] {
  const center = (i: number) => items[i].y + items[i].h / 2
  const accepts = (l: number[], i: number): boolean => {
    const it = items[i], off = Math.abs(center(i) - l.reduce((s, j) => s + center(j), 0) / l.length), hs = l.map(j => items[j].h), minH = Math.min(it.h, ...hs), med = middle(hs)
    if (off > minH / 2) return false
    if ([i, ...l].some(j => items[j].confidence < JOIN_SCORE) && Math.max(it.h, med) > Math.min(it.h, med) * 2) return false
    let nearLong: number | undefined, gap = Infinity
    for (const o of l.map(j => items[j])) {
      // 박스는 잉크 외곽에 여백이 붙어 이웃 낱말과 조금 겹친다(이마트·탄현점 32px) — 좁은 쪽 폭의 절반 넘게 겹칠 때만 다른 줄
      const overlap = Math.min(it.x + it.w, o.x + o.w) - Math.max(it.x, o.x), apart = Math.max(0, -overlap)
      if (overlap >= Math.min(it.w, o.w) / 2) return false
      gap = Math.min(gap, apart)
      if (proseBox(it) && proseBox(o)) nearLong = Math.min(nearLong ?? Infinity, apart / Math.min(it.h, o.h))
    }
    // 그림 영역에서 높이의 8배 넘게 떨어진 조각은 세로로 거의 같은 줄이어야 한다 — 영수증 먼 칸은 중심 어긋남이 작은 박스 높이의 0.22 안, 원그래프
    // 값과 범례(ODL 148 "18.9%"·"Project Manager")는 0.31, 차트 범례 라벨과 멀리 왼쪽 축 눈금은 0.37~0.47 이라 반쯤 어긋난 채 묶여
    // 기준선이 옮겨지고 읽기 순서가 바뀌었다(ODL 128·140·057)
    if (figureRegion && gap > 8 * minH && off > minH * 0.35) return false
    // 긴 글줄은 줄 안 가장 가까운 긴 글줄과 높이의 5배 안이어야 한다 — 사이에 짧은 상자(카드 번호)가 끼어도 다리가 되지 않는다
    return (nearLong ?? 0) <= 5
  }
  const lines: number[][] = []
  for (const i of items.map((_, i) => i).sort((a, b) => center(a) - center(b))) {
    const line = lines.find(l => accepts(l, i))
    if (line) line.push(i)
    else lines.push([i])
  }
  // 홀로 남은 박스는 줄이 다 선 뒤 한 번 더 넣어 본다 — 먼저 만난 줄에 먼 긴 글줄만 있어 갈린 범례 라벨(ODL 059 "Construction | Waste")
  for (const alone of lines) {
    if (alone.length !== 1) continue
    const target = lines.find(l => l !== alone && l.length > 0 && accepts(l, alone[0]))
    if (target) target.push(alone.pop()!)
  }
  return lines.filter(l => l.length > 0)
}

/** OCR 글의 IR 규약: 텍스트층(pdf/parser)과 같게 리터럴 $ 는 \$, 글자 "<sub>" 는 \<sub> */
export const ocrIrText = (text: string): string => escapeLiteralTags(escapeLiteralDollar(text))

/** 아이템 글을 IR 규약으로(블록을 짜기 전, 텍스트층과 같은 자리). 픽셀 빈 구간(text-gaps)의 글자 위치는 넣은 역슬래시만큼 민다 */
function escapeOcrItem(item: NormItem): void {
  const from = item.text, to = ocrIrText(from)
  if (to === from) return
  const gaps = ocrTextGaps(item), added: number[] = []
  for (let i = 0, j = 0; i < from.length; i++, j++) if (to[j] !== from[i]) { added.push(i); j++ }
  item.text = to
  rememberOcrTextGaps(item, gaps.map(g => ({ ...g, at: g.at + added.filter(p => p < g.at).length })))
}

/**
 * OcrItem(렌더 픽셀, top-left origin) → NormItem(PDF pt, bottom-up baseline) 으로 환산해 블록 파이프라인에 태운다. 괘선은 래스터 감지
 * 결과(extraLines)로 준다 — 없으면 클러스터 감지기 몫이다. 벡터 글자 쪽은 그 쪽 그래픽 연산자 목록(opList)을 넘겨 실제 괘선을 쓴다
 */
export function ocrItemsToBlocks(
  items: OcrItem[], pageNumber: number, pdfW: number, pdfH: number, scale: number,
  extraLines?: { horizontals: LineSegment[]; verticals: LineSegment[]; unrotated?: true },
  detectTables = true, opList: PageOps = { fnArray: [], argsArray: [] }, figureRegion = false,
): IRBlock[] {
  // 쪽 OCR 의 그림 속 차트(두 축 눈금이 감싼 판) 글은 뺀다 — 원본에선 그림이다(ocr-chart-axes.ts)
  if (!figureRegion) {
    const chart = chartPlotItems(items)
    if (chart.size) items = items.filter((_, i) => !chart.has(i))
  }
  const strips = figureRegion ? [] : sideStrips(items, pdfW * scale, pdfH * scale, extraLines?.horizontals, scale)
  if (strips.length) items = items.filter(it => !strips.some(s => s.includes(it)))
  // 줄마다 아래 끝을 중앙값으로 맞추고, 겹친 이웃 박스는 겹친 구간 가운데서 갈라 낱말 경계(따로 검출된 상자)를 공백으로 남긴다
  const placed = items.map(it => ({ it, text: it.text, x: it.x, right: it.x + it.w, bottom: it.y + it.h, space: false }))
  // 옮긴 상자의 가운데가 칸 경계(세로 괘선과 만나는 가로 괘선)를 넘으면 다른 칸이다. 두 줄 높이 머리 칸("기능")과 한 줄로 묶인 둘째 줄
  // 칸("번호")이 윗칸으로 올라갔다(관보 토지조서). 세로 괘선이 없는 분수선은 넘어도 된다("③" 과 분자 "3π" 가 한 줄, 수능 수학)
  const { horizontals = [], verticals = [] } = extraLines ?? {}, near = 3 / scale
  const rules = horizontals
    .filter(h => verticals.some(v => v.x1 > h.x1 - near && v.x1 < h.x2 + near && Math.min(v.y1, v.y2) - near < h.y1 && Math.max(v.y1, v.y2) + near > h.y1))
    .map(h => ({ y: (pdfH - h.y1) * scale, x1: h.x1 * scale, x2: h.x2 * scale }))
  const crossesRule = (it: OcrItem, bottom: number) => {
    const x = it.x + it.w / 2, from = it.y + it.h / 2, to = bottom - it.h / 2
    return from !== to && rules.some(r => r.x1 < x && x < r.x2 && (r.y - from) * (r.y - to) < 0)
  }
  for (const line of groupOcrLines(items, figureRegion)) {
    if (line.length < 2) continue
    const row = line.map(j => placed[j]), bottom = middle(row.map(p => p.bottom))
    for (const p of row) if (!crossesRule(p.it, bottom)) p.bottom = bottom
    row.sort((a, b) => a.it.x - b.it.x)
    for (let k = 1; k < row.length; k++) {
      const L = row[k - 1], R = row[k]
      if (R.x >= L.right) continue
      // 겹친 검출 상자가 이음매 글자를 두 번 읽은 것("너와조금" + "금은" → "조금금은", 손글씨) — 오른쪽 상자 앞 글자가 왼쪽 상자 끝
      // 글자와 같고 겹친 폭이 그 글자 폭의 절반을 넘으면 오른쪽에서 지운다(다 지워지면 상자를 뺀다)
      const left = [...L.text], right = [...R.text], per = R.it.w / Math.max(1, right.length)
      const twice = /[가-힣]/.test(right[0]) ? [3, 2, 1].find(n => n <= right.length && n <= left.length && left.slice(-n).join("") === right.slice(0, n).join("") && L.right - R.x >= per * n * 0.5) : 0
      if (twice) R.text = right.slice(twice).join("")
      const mid = (R.x + L.right) / 2, half = Math.min(L.it.h, R.it.h) * 0.15
      L.right = Math.max(L.x + 1, mid - half)
      // 좁고 키 큰 상자("1"·"|")는 앞 이음매에서 이미 밀렸을 수 있다. 그 오른쪽 끝보다 앞으로 가면 두 글의 차례가 바뀐다
      R.x = Math.max(L.right, Math.min(R.right - 1, mid + half))
      R.space = true
    }
  }
  const norm = placed.map(({ it, text, x, right, bottom, space }) => {
    const item: NormItem = {
      text,
      x: Math.round(x / scale),
      // NormItem.y 는 pdfjs transform[5] = 베이스라인 (bottom-up) — 잉크 하단으로 근사
      y: Math.round(pdfH - bottom / scale),
      w: Math.round((right - x) / scale),
      // 그림 영역은 기준선을 줄 중앙값으로 옮겨도 박스 위 끝은 그대로 — 높이째 옮기면 키 큰 칸 박스가 윗행 칸과 더 겹쳐 그 칸에 붙었다(ODL 110
      // 그림 속 표 "14"·"15" → "1415"). 쪽 전체 OCR 은 높이째 옮긴다 — 위 끝을 지키자 스캔 쪽 셋의 CER 이 올랐다(topik 1.50 → 1.88%)
      h: Math.round((figureRegion ? Math.max(1, bottom - it.y) : it.h) / scale),
      // 글자 크기는 원래 박스 높이로 잰다. 박스는 잉크 외곽(engine tightBoxes) — 한글 줄 잉크 높이 ≈ 0.9em
      fontSize: Math.max(1, Math.round(it.h / scale / 0.9)),
      fontName: "ocr",
      isHidden: false,
      ...(space && { hasSpaceBefore: true }),
    }
    copyOcrTextGaps(it, item, 1 / scale)
    if (!it.math) escapeOcrItem(item)
    return item
  }).filter(it => it.text)
  // 글자 획이 이은 가짜 세로 괘선 — 줄 간격 좁은 두 줄 칸에서 위아래 줄 글자의 세로 획이 이어져 최소 괘선 길이를 넘었고(60px), 그 칸 열이
  // 다섯 칸으로 갈렸다(복지사업 우수기관 표 "자치단체명"). 진짜 칸 경계는 검출 상자를 미리 가르므로 아이템 상자 안쪽을 지나지 않는다 —
  // 글자 높이 중앙값의 2.5배 이하인 세로선이 아이템 상자 안쪽(좌우 끝 3px 안)을 세로로 절반 넘게 지나가면 뺀다
  if (extraLines?.verticals.length && items.length) {
    const longest = middle(items.map(it => it.h)) * 2.5 / scale
    extraLines = {
      ...extraLines,
      verticals: extraLines.verticals.filter(v => {
        const lo = Math.min(v.y1, v.y2), hi = Math.max(v.y1, v.y2)
        return hi - lo > longest || !items.some(it => v.x1 > (it.x + 3) / scale && v.x1 < (it.x + it.w - 3) / scale
          && Math.min(hi, pdfH - it.y / scale) - Math.max(lo, pdfH - (it.y + it.h) / scale) > (hi - lo) * 0.5)
      }),
    }
  }
  const laid = unframeOcrLayoutTables(splitOcrJoinedHeaders(splitOcrContactColumns(splitOcrNameValueColumns(splitStackedOcrRows(extractPageBlocksWithLines(norm, pageNumber, opList, pdfW, pdfH, extraLines, detectTables))))), pdfH)
  // 표 속 산문 행 꺼내기는 쪽 OCR 에만 — 그림 영역 OCR 은 조각을 위치로 다시 늘어놓아 표 상자를 받은 문단이 앞으로 간다
  if (figureRegion) return laid
  const blocks = splitOcrProseRows(laid)
  markOcrHeadings(blocks)
  return [...blocks, ...strips.map(s => { const b = stripBlock(s, pageNumber, pdfH, scale); return { ...b, text: ocrIrText(b.text!) } })]
}

/** 번호 붙은 장·절 — 번호 바로 뒤에 붙은 조사("제1절의")는 본문이다. 띄어 쓴 뒤의 첫 글자는 조사가 아니다("제1절 의장의 직권상정") */
const CHAPTER = /^제\s*\d+\s*[장절편부](?:\s+\S|(?![에의은는을를이가와과로도만\s])\S)/
/** 장 번호만 든 줄 */
const CHAPTER_MARK = /^(?:제\s*\d+\s*[장절편부]|chapter\s*\d+|part\s*\d+)$/i

/**
 * OCR 쪽 제목 — 텍스트층 쪽은 글자 크기 빈도로 제목을 가리는데(detectHeadings), 스캔·이미지 쪽은 그 빈도가 없어 제목이 하나도 안
 * 나왔다(보고서 "제4장 실증분석" 이 문단). OCR 글자 크기는 줄마다 흔들려 더 엄격하게: 쪽 본문 크기(문단 글자 수 가중 중앙값)의
 * 1.3배 이상인 한 줄짜리 짧은 글(2~40자, 문장 끝 부호 없음)만(1.5배 넘으면 두 줄·60자까지). 1.5배 이상은 1수준
 */
export function markOcrHeadings(blocks: IRBlock[]): void {
  const sized = blocks.filter(b => b.type === "paragraph" && b.text && b.style?.fontSize)
  const sizes = sized.map(b => [b.style!.fontSize!, b.text!.replace(/\s/g, "").length]).sort((a, b) => a[0] - b[0]), total = sizes.reduce((n, [, w]) => n + w, 0)
  if (total < 100) return
  let seen = 0
  const [body] = sizes.find(([, w]) => (seen += w) >= total / 2)!
  for (const b of sized) {
    const text = b.text!.trim(), size = b.style!.fontSize!, ratio = size / body, big = ratio >= 1.5
    const within = (lines: number) => !b.bbox || b.bbox.height <= size * lines
    // 번호 붙은 장·절 제목("제1절 임금변동성과 측정방법")은 본문보다 조금만 커도 제목이다 — 1.3배 문턱에 못 미쳐 절 제목을 놓쳤다(KDI
    // 보고서). 한 줄·30자 안·문장부호로 안 끝날 때만(본문 "제1절에서는 …" 은 길거나 여러 줄이다). OCR 이 번호 뒤 공백을 빠뜨린 "제1절미국" 도
    const chapter = ratio >= 1 && ratio < 1.3 && CHAPTER.test(text) && text.length <= 30 && !/[.!?。,]$|다\.?$/.test(text) && within(1.6)
    // 영문 대문자만으로 된 한 줄("BUT COPYRIGHT DOESN'T COVER EVERYTHING")은 제목이다 — 글자 그림을 OCR 한 쪽은 줄마다 잰 크기가
    // 들쭉날쭉해(본문 16~45) 크기 문턱으로 못 가린다(ODL 141). 두 낱말·글자 12자 이상, 소문자·한글 없이, 마침표·쉼표로 안 끝날 때만(두 줄로 꺾인 것까지)
    const capitals = text.length <= 60 && /^[A-Z0-9][A-Z0-9 '’&:!,-]*$/.test(text) && (text.match(/[A-Z]/g) ?? []).length >= 12 && /[A-Z]{2,}[,:]?\s+[A-Z]{2,}/.test(text) && !/[.,]$/.test(text) && within(3.2)
    // 크게 읽힌 수식 조각("1g(w)=Dt−()+, =1980")·문장 조각(", n"·"can be explained with the")은 제목이 아니다 — 등호가 있거나
    // 문장부호·영문 소문자로 시작한다. 한 줄만 — 1.5배 넘게 큰 짧은 글은 두 줄로 꺾인 장 제목까지
    const large = ratio >= 1.3 && text.length >= 2 && text.length <= (big ? 60 : 40) && !/[.!?。]$|다\.?$|^[\d\s.,%·-]+$|=|^[,.;:)\]}a-z]/.test(text) && within(big ? 3.2 : 1.6)
    if (!chapter && !capitals && !large) continue
    b.type = "heading"
    b.level = big || (chapter && !/^제\s*\d+\s*절/.test(text)) ? 1 : 2
  }
  // 위아래로 쌓인 한 제목 — "제4장" 줄 아래 "실증분석", 두 줄로 꺾인 장 제목. 같은 수준 제목이 줄 간격 안(글자 크기 1.2배)으로 바로
  // 아래에 놓이고 가로로 겹치면 잇는다. 같은 줄에 나란한 조각은 잇지 않는다(로고 글 "동행매력"·"서울관광재단" 순서가 바뀌었다)
  for (let i = blocks.length - 1; i > 0; i--) {
    const a = blocks[i - 1], b = blocks[i], p = a.bbox, q = b.bbox
    if (a.type !== "heading" || b.type !== "heading" || !p || !q) continue
    // 장 번호 줄("제4장"·"CHAPTER 3")은 제목 줄과 떨어져 놓여도(글자 크기 3배 안) 한 제목이다.
    // 크기가 크게 다른 두 제목은 따로다("10 THINGS YOU SHOULD KNOW ABOUT" 66 | "COPYRIGHT" 190, ODL 141)
    const marker = CHAPTER_MARK.test(a.text!.trim()), sizes = [a, b].map(h => h.style?.fontSize ?? 0), size = Math.max(...sizes)
    if (!marker && (a.level !== b.level || size > Math.min(...sizes) * 1.3)) continue
    const top = p.y + p.height, right = Math.max(p.x + p.width, q.x + q.width), gap = p.y - (q.y + q.height), x = Math.min(p.x, q.x)
    if (gap < 0 || gap > size * (marker ? 3 : 1.2) || Math.min(p.x + p.width, q.x + q.width) <= Math.max(p.x, q.x)) continue
    a.level = Math.min(a.level ?? 2, b.level ?? 2)
    a.text = `${a.text!.trim()} ${b.text!.trim()}`
    a.bbox = { ...p, x, y: q.y, width: right - x, height: top - q.y }
    blocks.splice(i, 1)
  }
}
