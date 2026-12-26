/**
 * 쪽 넘김으로 갈라진 표 잇기 (mergeCrossPageTables) — 클립 표 조각은 열 경계 합집합 격자에 두 조각을 다시 놓는다.
 *
 * 한컴 PDF 는 쪽마다 그 쪽에 그려진 칸만 클립으로 깐다. 긴 서식 표(규제영향분석서 24×13)가 쪽을 넘으면 앞 조각은
 * 앞쪽 행들이 쓰는 열 경계만(13×9), 뒤 조각은 뒤쪽 행들이 쓰는 열 경계만(11×6) 갖고, 앞 쪽에서 세로 병합으로
 * 넘어온 칸("기타"·"12.규제일몰제")은 글이 없어 뒤 쪽에 클립조차 없다. 열 수가 달라 종전 병합(열 수 동일)은
 * 두 조각을 따로 냈다. 여기서는
 *  1) 두 조각의 열 경계 x 를 합쳐 공통 격자를 만들고 각 칸을 x 로 다시 놓은 뒤,
 *  2) 뒤 조각 첫 행부터 칸이 비어 있는 열은 앞 조각 마지막 행에서 그 열을 덮던 칸의 세로 병합을 이어 늘린다.
 * 원본(HWPX) 표 격자는 모든 행의 경계 합집합이라 이 재배치가 같은 격자를 되살린다.
 *
 * 나눈 모듈: 두 조각을 한 표로 잇기는 part-join.ts, 글 이어짐 판정은 part-continuation.ts.
 * 이 파일은 어느 표 둘을 이을지 정하는 쪽 넘김 판정과 연결(mergeCrossPageTables)을 맡는다
 */

import type { IRBlock, IRCell, IRTable } from "../types.js"
import { CELL_LINES, CLIP_TABLES, EMPTY_PARTS, IMAGE_CELLS, TABLE_COLXS, TABLE_ROWYS, TABLE_TAIL } from "./table-meta.js"
import { joinRuledParts } from "./ruled-join.js"
import { CONTACT_HEAD, CONTACT_ROLE } from "./contact-table.js"
import { SHARED_TAIL, markJoinedPages, rememberPageHeaders } from "./table-pages.js"
import type { WrapLexicon } from "./line-wrap.js"
import { flowText, appendCell, hasContent } from "./part-continuation.js"
import { anchorsOf, joinSplitParts, joinClipParts, prevLacksLeftCols, repeatedHeaderRows, rowTextsEqual, CONTINUATION_COL_TOL, shiftedSame, PAGE_EDGE_BAND } from "./part-join.js"
export { nextItemHead } from "./part-continuation.js"
export { joinSplitParts } from "./part-join.js"

/**
 * 페이지 걸친 표 병합 — ODL TableBorderProcessor.checkNeighborTables 포팅.
 * Original work: Copyright 2025-2026 Hancom Inc. (Apache-2.0)
 *
 * 페이지 N의 마지막 표와 페이지 N+1의 첫 표가:
 *  - 블록 배열에서 인접 (사이에 본문 블록 없음 — 머리글/바닥글 제거 후 기준)
 *  - 열 수 동일
 *  - 좌우 경계 근접 (폭 대비 0.2 비율 이내, ODL NEIGHBOUR_TABLE_EPSILON)
 * 이면 한 표로 병합. 반복 헤더 행(첫 행 텍스트 동일)은 제거.
 * 두 조각 사이에 자기 쪽 표 조각과 가로로 겹치지 않는 블록(besideOwn)이나 쪽 끝·첫머리 띠의 쪽 번호(pageNumberBetween)만 끼어 있으면
 * 인접으로 본다 (그 블록은 제자리에 둔다).
 * 같은 쪽 2단 넘김은 먼저 mergeColumnFlow 가 잇는다.
 */
const NEIGHBOR_TABLE_EPSILON = 0.2

/**
 * 표 두 조각 사이에 끼어도 이음을 막지 않는 블록 — 자기 쪽 표 조각과 가로 범위가 겹치지 않는 글(쪽 가장자리 장 표시 세로글 —
 * 행정업무운영 편람), 앞 표가 2단 지면의 오른쪽 단일 때 그 왼쪽 단에 놓인 글·표(입찰동향 붙임: 오른쪽 단 입찰내역표 앞에
 * 왼쪽 단 지역별 현황표)
 */
function besideOwn(b: IRBlock, p: IRBlock, c: IRBlock): boolean {
  if (!b.bbox) return false
  if (b.type === "table") return leftColumnOf(b, p)
  const t = (b.pageNumber === p.pageNumber ? p : c).bbox!
  const bx1 = b.bbox.x, bx2 = b.bbox.x + b.bbox.width
  return bx2 <= t.x + 1 || bx1 >= t.x + t.width - 1
}

/** 쪽 번호 한 줄: "21", "- 21 -", "3 / 12" */
const PAGE_NUMBER_TEXT = /^(?:[-–—]?\s*\d{1,4}\s*[-–—]?|\d{1,4}\s*\/\s*\d{1,4})$/

/**
 * 두 조각 사이의 쪽 번호 — 앞 조각 아래 쪽 끝 띠나 뒤 조각 위 쪽 첫머리 띠에 홀로 놓인 쪽 번호 문단. 머리글·바닥글 제거는 3쪽 이상
 * 파싱할 때만 돌아 두 쪽만 뽑거나(-p 29-30) 제거를 끄면(--no-header-footer) 쪽 번호가 표 폭 안에 남아 이음을 막았다(응급의료기관 평가
 * 기준집 p.29-30: 앞 쪽 끝 행 가중치 1.5 칸이 다음 쪽 두 행에 걸친 표가 두 표로 갈려 다음 쪽 행의 가중치가 빈 칸). 쪽 높이를 모르면 두지 않는다
 */
function pageNumberBetween(b: IRBlock, p: IRBlock, c: IRBlock, pageHeights?: Map<number, number>): boolean {
  // "- 1 -" 은 앞 단계(detectListBlocks)가 이미 목록 항목으로 바꿔 놓았다. 문단만 보면 공문서에 흔한 이 꼴에서 표가 쪽마다 갈렸다
  if ((b.type !== "paragraph" && b.type !== "list") || !b.bbox || !PAGE_NUMBER_TEXT.test(b.text?.trim() ?? "")) return false
  const h = b.pageNumber ? pageHeights?.get(b.pageNumber) : undefined
  if (!h) return false
  if (b.pageNumber === p.pageNumber) return b.bbox.y + b.bbox.height <= Math.min(p.bbox!.y, h * PAGE_EDGE_BAND) + 1
  if (b.pageNumber === c.pageNumber) return b.bbox.y >= Math.max(c.bbox!.y + c.bbox!.height, h * (1 - PAGE_EDGE_BAND)) - 1
  return false
}

/** 같은 쪽에서 표 t 의 왼쪽 단에 온전히 놓인 블록 */
function leftColumnOf(b: IRBlock, t: IRBlock): boolean {
  return !!b.bbox && b.pageNumber === t.pageNumber && b.bbox.x + b.bbox.width <= t.bbox!.x + 1
}

/**
 * 이은 표를 앞 조각(blocks[i]) 자리에 두고 뒤 조각(blocks[j])을 뺀다. 건너뛴 블록 가운데 앞 조각 왼쪽 단의 것이 있으면 이은 표를
 * 그 뒤로 옮긴다 — 블록은 윗변 순이라 2단 지면 오른쪽 단 표가 왼쪽 단 글·표보다 먼저 나오는데, 읽는 순서로는 왼쪽 단이 앞이다
 * (입찰동향 붙임: 오른쪽 단에서 시작해 다음 쪽으로 이어진 입찰내역표가 왼쪽 단 현황표 두 개보다 앞에 놓여 표 순서가 뒤바뀜)
 */
function placeJoined(blocks: IRBlock[], i: number, j: number, table: IRTable): void {
  const prev = blocks[i]
  markJoinedPages(table, prev, blocks[j])
  blocks[i] = { ...prev, table }
  blocks.splice(j, 1)
  let k = j - 1
  while (k > i && !leftColumnOf(blocks[k], prev)) k--
  if (k > i) blocks.splice(k, 0, blocks.splice(i, 1)[0])
}

/** 같은 쪽에서 표 테두리 안에 든 블록 — 칸 안 예시 상자처럼 표 칸에 붙지 못하고 표 뒤에 따로 나온 조각 */
function insideTable(b: IRBlock, t: IRBlock): boolean {
  if (!b.bbox || b.pageNumber !== t.pageNumber) return false
  const o = t.bbox!
  return b.bbox.x >= o.x - 1 && b.bbox.x + b.bbox.width <= o.x + o.width + 1 && b.bbox.y >= o.y - 1 && b.bbox.y + b.bbox.height <= o.y + o.height + 1
}

/** 첫 행 전체를 차지하는 단위 표기 */
function startsWithUnitRow(table: IRTable): boolean {
  return /^\s*\(\s*단위\s*[:：]/.test(table.cells[0]?.[0]?.text ?? "")
    && table.cells[0]?.slice(1).every(c => !c.text.trim())
}

/** 두 첫 행이 같은 머리 모양인가 — 칸마다 열·행 병합이 같고, 세로 병합 칸(두 행 이상)을 하나 이상 품었다 */
function sameHeadShape(a: IRCell[] | undefined, b: IRCell[] | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false
  let tall = false
  for (let c = 0; c < a.length; c++) {
    if (a[c].colSpan !== b[c].colSpan || a[c].rowSpan !== b[c].rowSpan) return false
    if (a[c].rowSpan >= 2 && a[c].text.trim() && b[c].text.trim()) tall = true
  }
  return tall
}

/** 자동 반복 머리 행의 열 경계가 쪽마다 어긋나도 되는 거리 (pt) — 클립 격자 좌표 묶음(0.3pt) 평균이 쪽마다 달라지는 폭에 여유 */
const HEAD_X_TOL = 0.5

/**
 * 뒤 조각이 앞 조각 머리 행을 글까지 같게 되풀이하는데 그 머리 칸들의 열 경계가 어긋나 있나 — 한컴이 쪽마다 다시 그리는 제목 행은 같은
 * 칸이라 좌표가 같다(클립 좌표 0.05pt 안, 짝·홀 쪽 여백으로 표가 통째로 옮겨진 거리는 왼끝 차로 뺀다). 경계가 어긋난 같은 글 머리 행은
 * 다음 쪽에 새로 만든 표의 머리다. 세금포인트 보도자료 사용처 표: 7쪽 17×4("구 분 | 내용", 경계 108.06·151.48·183.50) 뒤 8쪽 33×4
 * (108.54·150.52·184.46)가 한 표 49×4 로 이어졌다(HWPX 두 표). 칸 클립 격자끼리만 본다 — 선 격자 좌표는 그만큼 정밀하지 않다.
 * 글 있는 머리 칸만 견준다 — 글 없는 머리 칸은 클립이 없어 그 자리 경계가 그 쪽 본문 행에서 온 것이라 쪽마다 다를 수 있다.
 * part-join unionCoords 의 1pt 짝짓기는 이 문서를 한 표로 이을 때 넣은 것인데, 이 문서는 이제 그 길을 타지 않는다
 */
function retypedHeader(pt: IRTable, ct: IRTable): boolean {
  if (!CLIP_TABLES.has(pt) || !CLIP_TABLES.has(ct)) return false
  const px = TABLE_COLXS.get(pt), cx = TABLE_COLXS.get(ct)
  if (!px || !cx || px.length !== pt.cols + 1 || cx.length !== ct.cols + 1) return false
  const depth = repeatedHeaderRows(pt, ct)
  if (depth <= 0) return false
  const dx = px[0] - cx[0]
  return anchorsOf(ct, depth).some(a => a.cell.text.trim() !== "" && (Math.abs(px[a.c] - cx[a.c] - dx) > HEAD_X_TOL || Math.abs(px[a.c + a.cs] - cx[a.c + a.cs] - dx) > HEAD_X_TOL))
}

/** 빈 여백 칸 사이 제목 하나와, 그 아래 온 폭 본문으로 이루어진 상자. */
function hasBoxTitle(t: IRTable): boolean {
  const titles = t.cells[0]?.filter(c => c.text.trim()) ?? []
  if (titles.length !== 1 || titles[0].rowSpan < 2) return false
  const body = t.cells[titles[0].rowSpan]
  return !!body && body[0].colSpan === t.cols && !!body[0].text.trim()
}

/** 쪽 번호 상자의 띠 — 쪽 아래 이 비율 안에 통째로 든 표 (header-footer 머리말·꼬리말 띠 ZONE_RATIO 와 같다) */
const PAGE_NUMBER_BOX_BAND = 0.12

/**
 * 머리말·꼬리말 상자 목록에 쪽 번호 상자를 더한다 — 되풀이 판정(removeHeaderFooterBlocks)은 3쪽 이상 파싱할 때만 돌아, 두 쪽만 뽑으면
 * (-p 7-8) 전체를 파싱할 때 이어지던 표가 상자에 막혀 두 표로 남았다(의료방사선 카드뉴스 표: 전체 8×2, 7~8쪽만 4×2 둘). 쪽 아래 띠
 * 안에 통째로 든 표의 칸 글이 쪽 번호 한 줄("- | 7 -")이면 되풀이를 못 봐도 쪽 번호 상자다. 쪽 첫머리 띠는 보지 않는다 — 수 하나만
 * 넘어온 쪼개진 끝 행 조각과 못 가르고, 건너 이을지는 앞 쪽 꼬리말 상자로만 잰다(filledToFooter). 쪽 높이를 모르면 더하지 않는다
 */
function withPageNumberBoxes(blocks: IRBlock[], pageHeights?: Map<number, number>, furniture?: ReadonlySet<IRBlock>): ReadonlySet<IRBlock> | undefined {
  if (!pageHeights) return furniture
  let out: Set<IRBlock> | undefined
  for (const b of blocks) {
    if (b.type !== "table" || !b.table || !b.bbox || !b.pageNumber || furniture?.has(b)) continue
    const h = pageHeights.get(b.pageNumber)
    if (!h || b.bbox.y + b.bbox.height > h * PAGE_NUMBER_BOX_BAND) continue
    const texts = b.table.cells.flat().map(c => c.text.trim()).filter(Boolean)
    if (texts.length > 0 && texts.length <= 4 && PAGE_NUMBER_TEXT.test(texts.join(" "))) (out ??= new Set(furniture)).add(b)
  }
  return out ?? furniture
}

/**
 * @param furniture 쪽마다 되풀이되는 머리말·꼬리말 상자 표(removeHeaderFooterBlocks 표 판정) — 표 조각이 못 되고, 두 조각 사이에 끼어도
 *  꼬리말 상자 위에 뒤 조각 첫 행이 들어갈 자리가 없을 때만(filledToFooter) 건너 잇는다. 쪽 번호 상자는 목록에 없어도 같게 본다
 */
export function mergeCrossPageTables(blocks: IRBlock[], pageHeights?: Map<number, number>, lex?: WrapLexicon, furniture?: ReadonlySet<IRBlock>): void {
  furniture = withPageNumberBoxes(blocks, pageHeights, furniture)
  mergeColumnFlow(blocks, pageHeights, lex, furniture)
  for (let i = blocks.length - 2; i >= 0; i--) {
    if (furniture?.has(blocks[i])) continue
    const tail = tailOf(blocks[i])
    if (tail.type !== "table" || !tail.table || !tail.bbox || !tail.pageNumber) continue
    // 다음 표 — 다음 쪽까지만 훑는다 (글만 긴 문서에서 블록마다 끝까지 훑지 않게). 앞 표 테두리 안에 든 표(칸 안 예시 상자가 따로 나온
    // 것)와 앞 표 왼쪽 단의 표(2단 지면)는 건너뛴다 — 편람 [별표 4] 서식 설계기준표는 "3. 쪽번호" 칸 안 예시 상자가 쪽 마지막 표가
    // 되어 다음 쪽 조각과 끊겼다
    let j = i + 1
    const skip = (b: IRBlock): boolean => b.type !== "table" || !!furniture?.has(b) || [blocks[i], tail].some(t => insideTable(b, t) || leftColumnOf(b, t))
    while (j < blocks.length && skip(blocks[j]) && (blocks[j].pageNumber ?? 0) <= tail.pageNumber + 1) j++
    const curr = blocks[j]
    // 붙인 이어짐 조각과 같은 쪽에 이어 놓인 표는 종전처럼 표 첫 쪽에서 본다 (규제영향분석서 연도별 편익 표: 다음 쪽 첫머리 조각 바로 아래
    // "근거설명" 행 조각 — 조각 쪽 기준으로는 같은 쪽이라 잇지 못했다)
    const prev = tail !== blocks[i] && curr?.pageNumber === tail.pageNumber ? blocks[i] : tail
    if (!prev.table || !prev.bbox || !prev.pageNumber) continue
    if (!curr || curr.type !== "table" || !curr.table || !curr.bbox || curr.pageNumber !== prev.pageNumber + 1) continue
    // 단위 행이 양쪽에 다시 나타나면 각 쪽에서 새 표를 시작한 것이다.
    if (startsWithUnitRow(prev.table) && startsWithUnitRow(curr.table)) continue
    // 제목 하나 아래 온 폭 본문을 둔 상자는 제목이 바뀌면 새 표다. 일반 병합 칸의 글 변화와 구별한다.
    if (hasBoxTitle(prev.table) && hasBoxTitle(curr.table)
      && !rowTextsEqual(prev.table.cells[0], curr.table.cells[0]) && sameHeadShape(prev.table.cells[0], curr.table.cells[0])) continue
    // 되풀이된 머리 행의 열 경계가 어긋나면 자동 반복 머리가 아니라 같은 머리를 다시 쳐 넣은 새 표다.
    if (retypedHeader(prev.table, curr.table)) continue
    const between = blocks.slice(i + 1, j)
    const boxes = furniture ? between.filter(b => furniture.has(b)) : []
    const joined = (j === i + 1 || between.every(b => boxes.includes(b) || besideOwn(b, prev, curr) || insideTable(b, prev) || insideTable(b, curr) || pageNumberBetween(b, prev, curr, pageHeights)))
      && (boxes.length === 0 || filledToFooter(prev, curr, boxes))
      ? (looksContinued(prev, curr, pageHeights) && !restartsTable(blocks, i, curr.table, pageHeights, furniture) ? joinClipParts(prev, curr, pageHeights, lex) ?? false : null)
      : null
    if (joined) {
      // 한컴 클립 표 조각 — 열 경계 합집합 격자로 이었다 (쪽마다 열 구성이 달라도)
      placeJoined(blocks, i, j, joined)
      continue
    }
    // 앞 표의 이어짐이 못 된 빈 조각은 버리고 같은 앞 표로 그다음 표를 다시 본다 — 쪽 첫머리 장식 띠 같은 빈 클립 표가 진짜
    // 이어짐을 가로막지 않게 (빈 조각의 뒤쪽 이음은 이미 앞선 차례에 시도했다)
    if (EMPTY_PARTS.has(curr.table)) { blocks.splice(j, 1); i++; continue }
    if (joined === null) continue
    const ruled = joinRuledParts(prev, curr, pageHeights, lex)
    if (ruled) {
      placeJoined(blocks, i, j, ruled)
      continue
    }
    if (prev.table.cols !== curr.table.cols || prev.table.renderAsTable !== curr.table.renderAsTable || EMPTY_PARTS.has(prev.table)) continue

    // 좌우 경계 근접 검증 (폭 대비 비율)
    const width = Math.max(prev.bbox.width, curr.bbox.width, 1)
    const leftDiff = Math.abs(prev.bbox.x - curr.bbox.x)
    const rightDiff = Math.abs((prev.bbox.x + prev.bbox.width) - (curr.bbox.x + curr.bbox.width))
    if (leftDiff > width * NEIGHBOR_TABLE_EPSILON || rightDiff > width * NEIGHBOR_TABLE_EPSILON) continue
    // 열 경계까지 같아야 한 표의 이어짐 — 열 수·좌우 끝만 보면 다음 쪽 첫머리의 "붙임 2 | 제목" 머리상자(1×3)가
    // 앞 쪽 일정표(3열)의 꼬리 행으로 붙는다(보도자료 붙임 실측). 경계 좌표가 없는 표(클러스터)는 종전대로.
    // 짝·홀 쪽 대칭 여백(책자형 편람: 쪽마다 본문이 11.4~12.5pt 옮겨짐)은 모든 경계가 같은 거리만큼 옮겨진 것이라 같은 경계로 본다
    // — 선 표 쪽 넘김 후보 가운데 이렇게 옮겨진 15건 중 사이 글 없이 쪽 끝·첫머리에 놓인 10건이 모두 같은 표다. 클립 표는
    // joinClipParts 가 쪼개진 행·반복 머리 행 증거가 있을 때만 옮겨 잇는다 (여기서 옮김을 받으면 연달아 놓인 Q&A 상자가 12×5 로 이어진다)
    const px = TABLE_COLXS.get(prev.table), cx = TABLE_COLXS.get(curr.table)
    if (px && cx && !shiftedSame(px, cx, !CLIP_TABLES.has(prev.table) && !CLIP_TABLES.has(curr.table))) continue
    // 한쪽만 선 격자(열 경계 있음)면 다른 표다 — 쪽 끝 무괘선 정렬 표("Allocated space: | 98205 pages | (767MB)") 뒤 다음 쪽 선 표
    // ("필드 | 항목 | 의미")가 열 수·좌우 끝이 같아 이어졌다(hwp3-sample11 60~61쪽)
    if (!px !== !cx) continue

    // 일반 격자의 같은 모양 머리에 다른 글이 오면 새 표다. 클립 이어짐은 위에서 별도로 확인한다.
    if (!rowTextsEqual(prev.table.cells[0], curr.table.cells[0]) && sameHeadShape(prev.table.cells[0], curr.table.cells[0])) continue

    // 반복 헤더 행 제거: 다음 표 첫 행들이 이전 표 첫 행들과 같으면 중복 헤더. 머리가 여러 행이면(첫 행 칸이 세로 병합으로
    // 그 깊이를 알린다 — "구분|장비분류|구급차 구분" 위, "특수구급차|일반구급차" 아래) 그 깊이까지 본다. 첫 행만 빼면 둘째 머리 행이
    // 본문 행으로 남아 첫 행 세로 병합 자리가 빈 칸으로 드러났다(구급차 관리·운용 안내 [별표 16] 30~31쪽)
    let currCells = curr.table.cells
    const headRows = repeatedHeaderRows(prev.table, curr.table)
    if (headRows < 0) continue
    if (headRows) currCells = currCells.slice(headRows)
    // 앞 조각 마지막 행에서 끝나는 세로 병합 칸(상위 항목 "나. 응급 처치용 의료장비")이 다음 쪽 조각 첫 행에서 글 없는 세로 병합 칸으로
    // 다시 그려졌으면 같은 칸의 이어짐이다 — 앞 칸 병합을 늘리고 뒤 빈 칸은 덮인 자리로 둔다. 글 없는 한 행 칸은 증거로 쓰지 않는다
    const extendedSpan = currCells.length ? continueRowSpans(prev.table.cells, currCells) : false
    if (currCells.length === 0) {
      blocks.splice(j, 1)
      continue
    }

    // 선 격자도 반복 머리행 아래의 본문이 쪽 중간에서 끊긴다. 기존 칸·문장 이어짐 검증을 재사용한다.
    // 한 줄로 끝난 이름표·새 항목은 mergeSplitRow가 거절하며, 글줄 증거 없는 표는 종전대로 행을 붙인다.
    if (px && cx && !CLIP_TABLES.has(prev.table) && !CLIP_TABLES.has(curr.table)
      && currCells.length < curr.table.cells.length && curr.table.cells[0].filter(c => c.text.trim()).length >= 2
      && prev.table.cells.at(-1)!.concat(currCells[0]).every(c => c.rowSpan === 1 && c.colSpan === 1 && CELL_LINES.has(c))) {
      const dx = px[0] - cx[0]
      const part = joinSplitParts(prev.table, px, curr.table, cx.map(x => x + dx), dx, undefined, lex)
      if (part?.split && part.table.rows === prev.table.rows + currCells.length - 1) {
        const last = prev.table.rows - 1
        for (let c = 0; c < part.table.cols; c++) {
          const U = CELL_LINES.get(prev.table.cells[last][c])!, D = CELL_LINES.get(currCells[0][c])!
          CELL_LINES.set(part.table.cells[last][c], U.concat(D.map(l => ({ ...l, l: l.l + dx, r: l.r + dx }))))
        }
        TABLE_COLXS.set(part.table, part.colXs)
        rememberPageHeaders(part.table, prev, curr, part.headerRows, part.headerAt)
        placeJoined(blocks, i, j, part.table)
        continue
      }
    }

    const merged: IRTable = {
      rows: prev.table.rows + currCells.length,
      cols: prev.table.cols,
      cells: [...prev.table.cells, ...currCells],
      hasHeader: prev.table.hasHeader,
      caption: prev.table.caption,
      ...(prev.table.renderAsTable ? { renderAsTable: true } : {}),
    }
    if (px ?? cx) TABLE_COLXS.set(merged, (px ?? cx)!)
    if (CLIP_TABLES.has(prev.table) || CLIP_TABLES.has(curr.table)) CLIP_TABLES.add(merged)
    // 뒤 조각 행을 그대로 이어 붙였다. 병합을 늘리지 않았으면 markJoinedPages 가 뒤 조각에서 이미 단 쪽 표시를 다시 쓴다
    if (!extendedSpan) SHARED_TAIL.set(merged, { from: prev.table.rows, curr: curr.table, off: merged.rows - curr.table.rows, copied: false })
    rememberPageHeaders(merged, prev, curr, headRows)
    placeJoined(blocks, i, j, merged)
  }
  // 잇지 못한 빈 클립 표 조각은 버린다 (쪽 추출 단계에서 빈 표를 버리던 종전 동작)
  let w = 0
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (!(b.type === "table" && b.table && EMPTY_PARTS.has(b.table))) blocks[w++] = b
  }
  blocks.length = w
}

/**
 * 같은 쪽 단 넘김 — 2단 지면(가로 쪽 두 단 편람 [별표 4], 보도자료 붙임 두 쪽 모아 찍기)에서 왼쪽 단 바닥까지 찬 클립 표 조각과 같은
 * 쪽 오른쪽 단 첫머리의 표 조각을 잇는다. 쪽 넘김과 같은 모양(앞 조각이 바닥까지, 뒤 조각이 첫머리부터)에 뒤 조각이 단 거리만큼
 * 옮겨져 있어 증거도 쪽 넘김 평행 이동과 같다(쪼개진 행 또는 글 있는 머리 행 되풀이). 블록 순서는 윗변 기준이라 오른쪽 단 조각이
 * 먼저 나오기도 해 순서와 무관하게 짝을 찾고, 이은 표는 두 자리 중 앞선 자리에 둔다. 이은 표의 bbox 는 x·윗변을 왼쪽 조각(열 경계
 * 좌표계)에서, 밑변을 오른쪽 조각(흐름의 끝)에서 가져온다 — 다음 쪽 이음은 흐름 끝이 쪽 바닥까지 찼는지 봐야 한다
 */
function mergeColumnFlow(blocks: IRBlock[], pageHeights?: Map<number, number>, lex?: WrapLexicon, furniture?: ReadonlySet<IRBlock>): void {
  if (!pageHeights) return
  for (let i = 0; i < blocks.length; i++) {
    const L = blocks[i]
    if (L.type !== "table" || !L.table || !L.bbox || !L.pageNumber || !CLIP_TABLES.has(L.table) || EMPTY_PARTS.has(L.table)) continue
    const ph = pageHeights.get(L.pageNumber)
    if (!ph || L.bbox.y > ph * PAGE_EDGE_BAND) continue
    // 오른쪽 단 첫머리 표 — 같은 쪽(블록은 쪽 순서라 같은 쪽 구간만 훑는다), L 오른쪽에 온전히, 쪽 첫머리 띠 안에서 시작하는 가장 위 표
    let s0 = i, s1 = i
    while (s0 > 0 && blocks[s0 - 1].pageNumber === L.pageNumber) s0--
    while (s1 + 1 < blocks.length && blocks[s1 + 1].pageNumber === L.pageNumber) s1++
    let k = -1
    for (let q = s0; q <= s1; q++) {
      const R = blocks[q]
      if (q === i || R.type !== "table" || !R.table || !R.bbox || !leftColumnOf(L, R)) continue
      const top = R.bbox.y + R.bbox.height
      if (top < ph * (1 - PAGE_EDGE_BAND)) continue
      if (k < 0 || top > blocks[k].bbox!.y + blocks[k].bbox!.height) k = q
    }
    if (k < 0) continue
    const R = blocks[k]
    if (Math.abs(R.bbox!.width - L.bbox.width) > Math.max(R.bbox!.width, L.bbox.width) * NEIGHBOR_TABLE_EPSILON) continue
    if (!looksContinued(L, R) || restartsTable(blocks, i, R.table!, pageHeights, furniture)) continue
    // 오른쪽 단 첫머리 조각이 획으로 그린 1×1 상자이고(클립 없음) 단 거리만큼 옮기면 왼쪽 표(머리 있는 여러 행) 마지막 행의 넓은 칸과
    // 좌우가 맞으면 그 칸이 단을 넘어 이어진 것이다 — 모아찍기 채용 공고 "채용 결격사유" 칸(결격사유 6의4 가.~③)이 오른쪽 쪽 머리
    // 상자로 갈려 따로 나왔다. 클립 조각 잇기(joinClipParts)는 두 조각 모두 클립이어야 한다
    const rt = R.table!
    if (rt.rows === 1 && rt.cols === 1 && !CLIP_TABLES.has(rt) && L.table.rows >= 2) {
      const px = TABLE_COLXS.get(L.table), lb = L.bbox
      const dx = (lb.x + lb.width) - (R.bbox!.x + R.bbox!.width)
      const last = L.table.cells[L.table.rows - 1]
      let col = 0
      const target = px && last.find(c => {
        const x1 = px[col], x2 = px[Math.min(px.length - 1, col + c.colSpan)]
        col += c.colSpan
        return c.rowSpan === 1 && x2 - x1 >= lb.width * 0.8 && Math.abs(x1 - (R.bbox!.x + dx)) <= 3 && Math.abs(x2 - (R.bbox!.x + R.bbox!.width + dx)) <= 3
      })
      if (target && target.text.trim() && rt.cells[0][0].text.trim()) {
        appendCell(target, rt.cells[0][0])
        const top = L.bbox.y + L.bbox.height
        blocks[Math.min(i, k)] = { ...L, bbox: { ...L.bbox, y: R.bbox!.y, height: Math.max(0, top - R.bbox!.y) } }
        blocks.splice(Math.max(i, k), 1)
        i = Math.min(i, k) - 1
        continue
      }
    }
    const joined = joinClipParts(L, R, pageHeights, lex)
    if (!joined) continue
    const top = L.bbox.y + L.bbox.height
    const at = Math.min(i, k)
    blocks[at] = { ...L, table: joined, bbox: { ...L.bbox, y: R.bbox!.y, height: Math.max(0, top - R.bbox!.y) } }
    blocks.splice(Math.max(i, k), 1)
    i = at - 1 // 이은 표가 다시 오른쪽 단으로 이어질 수 있다 (세 단)
  }
}

/**
 * 꼬리말 상자를 사이에 둔 두 조각 — 앞 조각 밑변과 그 쪽 꼬리말 상자 윗변 사이에 뒤 조각의 첫 본문 행(되풀이된 머리 행 다음 행)이
 * 들어갈 자리가 없어야 쪽 넘김이다. 자리가 남았는데 다음 쪽에서 시작했으면 한컴이 그 행을 앞 쪽에 놓았을 것이라 새 표다.
 * 의료방사선 보도자료 붙임(쪽마다 쪽 번호 상자 "- | 7 -", 윗변 68.1pt): 카드뉴스 표 7쪽 조각 밑변 74.9pt(남은 자리 6.8pt) → 8쪽 첫 행
 * 20.5pt 는 한 표(HWPX 8×2), 다음 붙임의 9쪽 표 밑변 129.1pt(남은 자리 61pt) → 10쪽 표 첫 행 20.4pt 는 따로 만든 두 표(HWPX 4×2 둘).
 * 앞 쪽에 꼬리말 상자가 없거나(머리말 상자만 낀 경우) 뒤 조각 행 높이를 모르면 남은 자리를 잴 수 없어 종전대로 잇지 않는다
 */
function filledToFooter(prev: IRBlock, curr: IRBlock, boxes: IRBlock[]): boolean {
  const tops = boxes.filter(b => b.bbox && b.pageNumber === prev.pageNumber && b.bbox.y + b.bbox.height <= prev.bbox!.y + 1).map(b => b.bbox!.y + b.bbox!.height)
  const ys = TABLE_ROWYS.get(curr.table!)
  if (!tops.length || !ys || ys.length < 2 || !CLIP_TABLES.has(curr.table!)) return false
  const first = Math.min(Math.max(0, repeatedHeaderRows(prev.table!, curr.table!)), ys.length - 2)
  return prev.bbox!.y - Math.max(...tops) < ys[first] - ys[first + 1]
}

/** 붙임·참고·별지 등 첨부 머리표 — 쪽 첫머리에 이런 칸으로 시작하는 표는 앞 쪽 표의 이어짐이 아니다 */
const ANNEX_HEAD_RE = /^\s*[<\[(【]?\s*(?:붙\s*임|참\s*고|별\s*첨|별\s*지|별\s*표|첨\s*부|부\s*록)(?:\s*\d|\s*$|\s*[>\])】])|^\s*■/

/**
 * 쪽 넘김 이어짐 판정 — 앞 표가 쪽 아래 PAGE_EDGE_BAND 안까지 차고 뒤 표가 쪽 위 PAGE_EDGE_BAND 안에서 시작하며, 뒤 표
 * 첫 칸이 첨부 머리표가 아니어야 한다. 보도자료·편람 쪽 넘김 후보 278건 대조(HWPX 로 같은 표인지 확인): 쪽 위쪽에 놓인
 * 머리 상자끼리(붙임 2 → 붙임 3, 시험지 쪽머리표)와 쪽 끝 담당자 표 → 다음 쪽 "붙임" 상자를 잇던 오병합이 이 두 조건으로
 * 빠지고, 참 이어짐은 1건만 놓친다. 쪽 높이를 모르면(외부 호출) 기하 조건은 건너뛴다
 */
function looksContinued(prev: IRBlock, curr: IRBlock, pageHeights?: Map<number, number>): boolean {
  const ph = pageHeights?.get(prev.pageNumber!), ch = pageHeights?.get(curr.pageNumber!)
  if (ph && ch && ((prev.bbox!.y > ph * PAGE_EDGE_BAND && !pushedLead(prev, curr)) || curr.bbox!.y + curr.bbox!.height < ch * (1 - PAGE_EDGE_BAND))) return false
  const firstRow = curr.table!.cells[0] ?? []
  const firstText = firstRow.find(c => c.text.trim())?.text ?? ""
  if (!ANNEX_HEAD_RE.test(firstText)) return true
  // 신구조문 대비표 행 — 현행·개정안 두 칸 이상에 같은 "[별표 2] …" 가 들면 첨부 머리표가 아니라 대비표 본문이다 (머리표는 제목 한 칸)
  const filled = firstRow.map(c => flowText(c.text).replace(/\s+/g, "")).filter(Boolean)
  return filled.length >= 2 && filled.every(t => t === filled[0])
}

/**
 * 쪽 넘김으로 밀려난 그림 행 묶음 — 앞 조각이 쪽 끝 띠 위에서 끝났어도 뒤 조각 첫 행 묶음(첫 행에서 세로 병합으로 이어진 행들)에 그림 칸이
 * 있고 그 높이가 앞 쪽 남은 자리(앞 조각 밑변에서 쪽 밑 끝까지)보다 높으면 그 자리에 들어갈 수 없어 다음 쪽으로 넘어간 것이다. 한컴은
 * 칸 그림을 쪽 경계에서 쪼개지 않아 복장 도면 같은 큰 그림이 든 표는 앞 쪽 바닥이 크게 빈다(경찰복제 특수복식 80×27: 3쪽 밑변 142pt
 * ← 4쪽 "방한외투 및 방한복" 세 행 187pt, 4쪽 258pt ← 5쪽 "상의" 여섯 행 387pt, 5쪽 152pt ← 6쪽 "하의" 세 행 245pt). 머리 행으로
 * 시작하는 새 표는 첫 묶음이 그림 없는 한 행(21pt)이라 해당하지 않는다(같은 문서의 쪽마다 놓인 11×5 표들). 글만 든 행은 쪽 경계에서
 * 쪼개질 수 있어 밀려남의 증거가 아니다 — 쪽 나누기로 다음 쪽에 새로 놓인 서식 표와 가르지 못한다
 */
function pushedLead(prev: IRBlock, curr: IRBlock): boolean {
  if (!CLIP_TABLES.has(prev.table!) || !CLIP_TABLES.has(curr.table!)) return false
  const lead = leadRows(curr.table!)
  return lead.image && lead.height > prev.bbox!.y
}

/** 표 첫 행 묶음(첫 행에서 세로 병합 칸으로 이어진 행들)의 높이(첫 조각 행 경계로, 모르면 0)와 그림 칸이 들었는지 */
function leadRows(t: IRTable): { height: number; image: boolean } {
  const ys = TABLE_ROWYS.get(t)
  if (!ys || ys.length < 2) return { height: 0, image: false }
  let end = 1, image = false
  // 머리 묶음의 행만 푼다. 행 r 의 앵커는 r 행까지만 보면 정해진다 (큰 표를 쪽마다 통째로 풀지 않게)
  for (let r = 0; r < end && r < t.rows; r++) {
    for (const a of anchorsOf(t, r + 1)) {
      if (a.r !== r) continue
      end = Math.max(end, r + a.rs)
      if (IMAGE_CELLS.has(a.cell)) image = true
    }
  }
  return { height: ys[0] - ys[Math.min(end, ys.length - 1)], image }
}

/** 표 끝 자리 — 마지막 행 칸이 다음 쪽으로 넘어가 그 조각을 붙인 표(TABLE_TAIL)는 그 쪽과 조각 밑변을, 아니면 블록 그대로. 쪽 넘김
 *  잇기는 앞 표가 끝난 쪽·자리를 봐야 한다 — 위험물 안전관리자 교육 [별표 4] 틀 표는 2쪽 끝 칸이 3쪽을 통째로 채우고 4쪽 조각으로
 *  이어지는데, 3쪽 조각을 2쪽 표에 붙인 뒤 표가 2쪽에 있는 것으로 보여 4쪽 조각과 잇지 못했다 (HWPX 19×7 한 표) */
function tailOf(b: IRBlock): IRBlock {
  const t = b.table && TABLE_TAIL.get(b.table)
  return t && b.bbox ? { ...b, pageNumber: t.page, bbox: { ...b.bbox, page: t.page, y: t.y, height: t.height } } : b
}

/** 표 첫 행 앵커 — 열 경계 x 범위와 글 */
function firstRowSig(t: IRTable): Array<{ x1: number; x2: number; t: string }> | null {
  const x = TABLE_COLXS.get(t)
  if (!x || x.length !== t.cols + 1) return null
  return anchorsOf(t, 1).map(a => ({ x1: x[a.c], x2: x[a.c + a.cs], t: flowText(a.cell.text).replace(/\s+/g, "") }))
}

/**
 * 뒤 표 첫 행이 앞 조각이 속한 표(쪽 넘김 사슬 첫 조각)의 첫 행을 다시 시작하는가 — 앵커 칸 짜임(x 범위, 대칭 여백
 * 이동 허용)이 같고 이름표 칸 둘 이상이 같은 글인데 값 칸이 하나 이상 다르다. 한 서식을 품목마다 되풀이한 문서(과제 품목 명세서
 * 5벌, 서식마다 두 쪽)에서 앞 서식 끝 조각은 본문 바닥 근처에서 끝나고 다음 쪽 첫머리가 새 서식이라 쪽 넘김 기하로는 이어짐과
 * 같다(141×22 한 표로 뭉침). 반복 머리 행은 글이 모두 같아 해당 없고, 이어진 조각의 첫 행은 표 첫 행과 칸 짜임부터 다르다
 */
function restartsTable(blocks: IRBlock[], i: number, curr: IRTable, pageHeights?: Map<number, number>, furniture?: ReadonlySet<IRBlock>): boolean {
  const cs = firstRowSig(curr)
  if (!cs) return false
  const head = blocks[chainHead(blocks, i, pageHeights, furniture)].table!
  if (cs.length === 1 && restartsTitledForm(head, curr)) return true
  if (cs.length < RESTART_MIN_ANCHORS) return false
  // 보도자료 연락처 표의 다음 부처 묶음 — "담당 부서 | 부처 | 책임자 | …" 를 되풀이해도 한 표다 (HWPX 연락처 표 522개 중 여러 묶음 72개,
  // 묶음마다 따로 둔 표 0개). 정부합동 보도자료에서 쪽 끝 묶음과 다음 쪽 묶음이 두 표로 갈렸다
  if (CONTACT_HEAD.test(cs[0].t) && cs.some(c => CONTACT_ROLE.test(c.t))) return false
  const hs = firstRowSig(head)
  if (!hs || hs.length !== cs.length) return false
  const dx = hs[hs.length - 1].x2 - cs[cs.length - 1].x2
  if (!hs.every((h, n) => Math.abs(h.x1 - cs[n].x1 - dx) <= CONTINUATION_COL_TOL && Math.abs(h.x2 - cs[n].x2 - dx) <= CONTINUATION_COL_TOL)) return false
  let same = 0, diff = 0
  for (let n = 0; n < hs.length; n++) {
    if (!hs[n].t && !cs[n].t) continue
    if (hs[n].t === cs[n].t) same++
    else diff++
  }
  return same >= 2 && diff >= 1
}

/**
 * 전폭 제목 칸으로 시작하는 서식의 되풀이 — 두 표 첫 행이 모두 전폭 한 칸이고 글이 다르며, 둘째 행의 칸 짜임과 첫 칸 이름표가 같다.
 * "3) 공공데이터 자동수집 / 목표 | … / 세부 목표 | …" 상자를 과제마다 놓은 계획서(tac-img-02)에서 쪽 끝 상자와 다음 쪽 첫 상자가
 * 쪽 넘김 기하로 이어져 6×2 로 뭉쳤다. 이어진 조각이면 첫 행이 제목 칸일 때 그 아래 행 이름표까지 표 첫머리와 같을 까닭이 없다
 */
function restartsTitledForm(head: IRTable, curr: IRTable): boolean {
  if (head.rows < 2 || curr.rows < 2 || head.cols !== curr.cols) return false
  const full = (t: IRTable) => t.cells[0][0]?.colSpan === t.cols
  if (!full(head) || !full(curr)) return false
  const norm = (c: IRCell | undefined) => flowText(c?.text ?? "").replace(/\s+/g, "")
  const ht = norm(head.cells[0][0]), ct = norm(curr.cells[0][0])
  if (!ht || !ct || ht === ct) return false
  // 제목 칸만 — 앞 쪽에서 넘어온 본문 칸("ㅇ …"·"- …" 긴 글)으로 시작하는 이어진 조각끼리는 짜임이 같아도 새 표가 아니다(form-002)
  const titleLike = (t: string) => t.length <= TITLE_ROW_MAX_CHARS && !/^[ㅇ○◦•·\-–※*□■▪☞]/.test(t)
  if (!titleLike(ht) || !titleLike(ct)) return false
  const spans = (t: IRTable) => anchorsOf(t, 2).filter(a => a.r === 1).map(a => `${a.c}:${a.cs}`).join(",")
  const label = norm(head.cells[1][0])
  return spans(head) === spans(curr) && label !== "" && label === norm(curr.cells[1][0])
}

/**
 * blocks[i] 표 조각이 속한 쪽 넘김 사슬의 첫 조각 위치 — 앞 쪽 마지막 표가 이음 모양(사이 글 없음·쪽 끝과 첫머리·열 경계 호환)이면
 * 거슬러 올라간다 (뒤에서부터 잇는 본 판정 전이라 아직 안 이은 조각끼리 본다). 이어진 조각의 첫 행은 데이터 행이라 거기와
 * 견주면 값이 되풀이되는 표(평가지표표 "실증을 통한 내부평가")가 새 표로 잘린다 — 표 첫 행과만 견준다.
 * 머리말·꼬리말 상자(furniture)는 본 판정과 같게 본다: 앞 표를 찾을 때 건너뛰고, 사이에 끼었으면 꼬리말 상자까지 찬 조각만 잇는다.
 * 상자를 앞 표로 보면 쪽마다 쪽 번호 상자가 놓인 문서에서 사슬이 늘 한 쪽에서 끊겨 가운데 조각 첫 행(데이터 행)과 견주게 된다
 */
function chainHead(blocks: IRBlock[], i: number, pageHeights?: Map<number, number>, furniture?: ReadonlySet<IRBlock>): number {
  let k = i
  for (let steps = 0; steps < RESTART_LOOKBACK_PAGES; steps++) {
    const cur = blocks[k]
    let p = k - 1
    while (p >= 0 && (blocks[p].type !== "table" || furniture?.has(blocks[p])) && (blocks[p].pageNumber ?? 0) >= (cur.pageNumber ?? 0) - 1) p--
    if (p < 0 || blocks[p].type !== "table" || !blocks[p].table || !blocks[p].bbox) break
    // 칸 안 예시 상자처럼 앞 표 테두리 안에 든 표면 그 앞 표로
    for (let q = p - 1; q >= 0 && blocks[q].pageNumber === blocks[p].pageNumber; q--) {
      if (blocks[q].type === "table" && blocks[q].bbox && insideTable(blocks[p], blocks[q])) { p = q; break }
    }
    const pb = tailOf(blocks[p])
    if (pb.pageNumber !== (cur.pageNumber ?? 0) - 1) break
    const between = blocks.slice(p + 1, k)
    const boxes = furniture ? between.filter(b => furniture.has(b)) : []
    if (!between.every(b => boxes.includes(b) || besideOwn(b, pb, cur) || insideTable(b, pb) || pageNumberBetween(b, pb, cur, pageHeights))) break
    if (boxes.length && !filledToFooter(pb, cur, boxes)) break
    if (!looksContinued(pb, cur, pageHeights)) break
    const px = TABLE_COLXS.get(pb.table!), cx = TABLE_COLXS.get(cur.table!)
    if (!px || !cx) break
    const dx = px[px.length - 1] - cx[cx.length - 1]
    if (!shiftedSame(px, cx) && !px.some(x => Math.abs(x - (cx[0] + dx)) <= CONTINUATION_COL_TOL) && !prevLacksLeftCols(pb, px, cx, pageHeights)) break
    k = p
  }
  return k
}

/** 쪽 넘김 조각 경계에서 끊긴 세로 병합 칸 잇기 — 앞 조각 끝 행까지 걸친 글 있는 병합 원점과 같은 열·폭의 뒤 조각 첫 행 빈 병합 칸 */
const ROW_CONTINUATIONS = new WeakMap<IRCell, IRCell>()

function continueRowSpans(prevCells: IRCell[][], currCells: IRCell[][]): boolean {
  const first = currCells[0]
  const last = prevCells.length
  let extended = false
  for (let c = 0; c < first.length; c++) {
    const cell = first[c]
    if (hasContent(cell) || (cell.rowSpan || 1) < 2) continue
    let anchor: IRCell | undefined
    for (let r = last - 1; r >= 0 && !anchor; r--) {
      const a = prevCells[r]?.[c]
      if (a && r + (a.rowSpan || 1) === last && (a.colSpan || 1) === (cell.colSpan || 1)
        && (hasContent(a) || a.rowSpan >= 2)) anchor = a
    }
    if (!anchor) continue
    // 역순 이음에서 가운데 쪽의 빈 원점은 아직 이름표를 모른다. 실제 쪽 경계의 조각 관계만 보관하고 이름표를 찾았을 때 잇는다.
    if (!hasContent(anchor)) { ROW_CONTINUATIONS.set(anchor, cell); continue }
    extended = true
    for (let part: IRCell | undefined = cell; part;) {
      const next = ROW_CONTINUATIONS.get(part)
      anchor.rowSpan = (anchor.rowSpan || 1) + part.rowSpan
      // 원점 객체를 유지해야 앞서 보관한 사슬이 끊기지 않는다. 덮인 자리는 격자 자리표만 남긴다.
      part.rowSpan = 1
      part.colSpan = 1
      ROW_CONTINUATIONS.delete(part)
      part = next
    }
  }
  return extended
}

/** 새 표 시작 판정 — 첫 행 앵커가 이만큼 이상인 표만 (칸 짜임이 같다는 게 우연이 아닐 만큼), 사슬 첫 조각은 이 쪽 수까지 거슬러 찾는다 */
const RESTART_MIN_ANCHORS = 3
/** 되풀이 서식의 전폭 제목 칸 글 길이 상한 (공백 뺀 글자) */
const TITLE_ROW_MAX_CHARS = 40
const RESTART_LOOKBACK_PAGES = 5
