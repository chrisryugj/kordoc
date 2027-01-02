/**
 * 라운드트립 마크다운 유닛 — blocksToMarkdown 출력과 호환되는 블록 단위 분할.
 *
 * 원본 마크다운(=blocksToMarkdown 출력)과 편집된 마크다운을 같은 규칙으로
 * 분할해 유닛 단위 diff를 수행한다. 표는 builder.ts의 GFM/HTML 렌더링을
 * 좌표 추적(provenance) 버전으로 재현해, 편집된 셀 → IRTable 격자 좌표를
 * 역산한다. 재현 결과가 원본 마크다운과 다르면 해당 표는 graceful skip
 * 대상이 된다 (builder와의 드리프트 자기 검증).
 */

import type { IRTable, PatchSkip } from "../types.js"
import { MAX_COLS, MAX_ROWS, cellToMarkdown, escapeBlockStart, escapeGfm, gfmCellMarkdown, escapeHtmlCellText, cellTextHtml, hasInlineCellBlocks, noteSuffix, noteTableHtml, sanitizeText, visibleText } from "../table/builder.js"
import { CELL_BR, GFM_UNESCAPE } from "../table/md-escape.js"
import { closeAtBreaks } from "../table/break-marks.js"
import { escapeHtml, escapeLinkLabel, gfmUrlEnd, gfmUrlHref, sanitizeHref, unescapeHtml } from "../utils.js"
import { clampSpan } from "../hwpx/parser-shared.js"
import { QUOTE_RE } from "../shared/md-marks.js"
import { normalizedSimilarity, similarityCost } from "../diff/text-diff.js"

// ─── 유닛 분할 ───────────────────────────────────────

export type UnitKind = "text" | "gfm-table" | "html-table" | "separator" | "image"

export interface MdUnit {
  kind: UnitKind
  /** 원문 그대로 (트림된 라인 조인) */
  raw: string
  /** 라인 배열 */
  lines: string[]
  /** 바로 앞줄과 빈 줄 없이 이어진 유닛 */
  glued?: true
  /** 코드 블록("```")의 줄이 든 편집본 유닛 */
  code?: true
}

/** blocksToMarkdown 출력 호환 마크다운 블록 분할 */
export function splitMarkdownUnits(md: string): MdUnit[] {
  const lines = md.split("\n")
  const units: MdUnit[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    const glued = i > 0 && lines[i - 1].trim() ? { glued: true as const } : undefined

    // HTML 표 — <table> ~ 짝이 맞는 </table>
    if (line.trim().startsWith("<table>")) {
      const collected: string[] = []
      let depth = 0
      while (i < lines.length) {
        const l = lines[i]
        collected.push(l)
        depth += (l.match(/<table>/g) || []).length
        depth -= (l.match(/<\/table>/g) || []).length
        i++
        if (depth <= 0) break
      }
      units.push({ kind: "html-table", raw: collected.join("\n"), lines: collected, ...glued })
      continue
    }

    // GFM 표 — 연속된 | 시작 라인
    if (line.trimStart().startsWith("|")) {
      const collected: string[] = []
      while (i < lines.length && lines[i].trimStart().startsWith("|")) {
        collected.push(lines[i])
        i++
      }
      units.push({ kind: "gfm-table", raw: collected.join("\n"), lines: collected, ...glued })
      continue
    }

    // 구분선
    if (/^-{3,}\s*$/.test(line.trim())) {
      units.push({ kind: "separator", raw: line.trim(), lines: [line.trim()], ...glued })
      i++
      continue
    }

    // 이미지 단독 라인 — 파서가 내는 ![image](...) 뿐 아니라 사용자가
    // 쓴 ![대체 텍스트](...) 도 그림 단위 (미지 원이라 SKIP — #272)
    if (/^!\[[^\]]*\]\([^)]*\)\s*$/.test(line.trim())) {
      units.push({ kind: "image", raw: line.trim(), lines: [line.trim()], ...glued })
      i++
      continue
    }

    // 일반 텍스트 — 연속 비공백 라인 묶음 (1x1/1열 표 청크 포함)
    const collected: string[] = []
    while (i < lines.length && lines[i].trim()
      && !lines[i].trimStart().startsWith("|")
      && !lines[i].trim().startsWith("<table>")) {
      collected.push(lines[i].trim())
      i++
    }
    units.push({ kind: "text", raw: collected.join("\n"), lines: collected, ...glued })
  }

  return units
}

/**
 * 빈 줄 없이 이어진 그림·글 유닛 묶음을 한 유닛으로. 1×1·1열 표는 칸 줄을 빈 줄 없이 내므로 칸이 그림으로 시작하면 그림 줄이 따로
 * 갈라진다. 종전엔 원본과 편집본의 유닛이 어긋나, 그림 앞줄을 지운 편집에서 상자를 그림째 지웠다. pictures 를 주면 그 그림 줄이 든 묶음만
 */
export function joinBoxLines(units: MdUnit[], pictures?: ReadonlySet<string>): MdUnit[] {
  const box = (u: MdUnit): boolean => u.kind === "image" || u.kind === "text"
  const out: MdUnit[] = []
  for (let i = 0, j = 1; i < units.length; i = j++) {
    while (j < units.length && units[j].glued && box(units[j - 1]) && box(units[j])) j++
    const run = units.slice(i, j), lines = run.flatMap(u => u.lines)
    if (run.length === 1 || pictures && !lines.some(l => pictures.has(l))) out.push(...run)
    else out.push({ ...run[0], kind: run.every(u => u.kind === "image") ? "image" : "text", raw: lines.join("\n"), lines })
  }
  return out
}

/** 인용 표지를 뗀 줄 */
export const unquoteLine = (line: string): string => line.replace(QUOTE_RE, "").trim()
/** 인용문으로 쓴 글 유닛인가 (뒤 줄은 표지 없이 이어 써도 인용문이다) */
export const isQuoted = (u: MdUnit): boolean => u.kind === "text" && QUOTE_RE.test(u.lines[0] ?? "")
/** 인용문 유닛을 줄마다 한 유닛으로 (본문 인용문은 줄마다 문단이다). 원본(orig)의 한 줄을 여러 줄로 꺾기만 한 것은 한 줄로 잇는다 */
export const quoteRows = (units: MdUnit[], orig: MdUnit[] = []): MdUnit[] => {
  const known = new Set(orig.filter(isQuoted).map(u => looseRaw(u.raw)))
  return units.flatMap(u => {
    if (!isQuoted(u)) return [u]
    const lines = u.raw.split("\n").map(unquoteLine).filter(Boolean), whole = `> ${lines.join(" ")}`
    return known.has(looseRaw(whole)) ? [{ ...u, raw: whole, lines: [whole] }] : lines.map(l => ({ ...u, raw: `> ${l}`, lines: [`> ${l}`] }))
  })
}

/** 1칸·1열 표의 편집 줄 하나 → 칸 줄들. 이 표들은 칸 줄을 줄로 내지만 사용자는 <br> 로도 줄을 나눈다 */
export const boxLines = (line: string): string[] => closeAtBreaks(line).split(CELL_BR).map(l => l.trim()).filter(Boolean)

/**
 * 1열 표(텍스트 청크) 편집을 칸별 편집으로 나눈다. 같은 줄·비슷한 줄은 그 줄의 칸, 더한 줄은 바로 앞줄의 칸(맨 앞이면 첫 칸)이다.
 * 종전엔 줄 수가 달라지면 표를 통째로 건너뛰고 글 찾기로 넘어가 더한 줄이 앞줄 끝에 말없이 이어졌다. 표를 재현하지 못하면 null
 */
export function columnCellEdits(table: IRTable, orig: MdUnit, edited: MdUnit): Array<{ gridR: number; before: string[]; after: string[] }> | null {
  const replica = replicateColumnTable(table), lines = replica.map(x => x.line)
  if (!lines.length || lines.join("\n") !== orig.lines.join("\n")) return null
  const cells = new Map(replica.map(x => [x.gridR, { gridR: x.gridR, before: [] as string[], after: [] as string[] }]))
  for (const x of replica) cells.get(x.gridR)!.before.push(x.line)
  const pairs = lines.length === edited.lines.length ? lines.map((_, i): AlignedPair => [i, i]) : alignUnits(lines, edited.lines)
  let cell = cells.get(replica[0].gridR)!
  for (const [oi, ei] of pairs) {
    if (oi !== null) cell = cells.get(replica[oi].gridR)!
    if (ei !== null) cell.after.push(...boxLines(edited.lines[ei]))
  }
  return [...cells.values()].filter(c => c.before.join("\n") !== c.after.join("\n"))
}

/**
 * 편집본의 그림 파일명을 원본 추출의 이름으로 맞춘다 — 공개 parse() 는 그림 형식을 통일해(BMP·GIF 등 → PNG) "image_001.png" 로,
 * patch 가 다시 읽는 원본 IR 은 "image_001.bmp" 로 낸다. 번호가 같고 확장자만 다른 참조만 바꾼다(그림을 바꾼 편집과 구분 못 할
 * 일은 없다: 그림 바이트는 마크다운에 없다). 종전엔 parse() 결과를 그대로 넣어도 그림 블록·그림 든 칸이 전부 "바뀜"으로 건너뛰었다
 */
export function alignImageNames(edited: string, original: string): string {
  const names = new Map<string, string>()
  for (const m of original.matchAll(/\b(image_\d+)\.([A-Za-z0-9]+)\b/g)) if (!names.has(m[1])) names.set(m[1], m[0])
  if (!names.size) return edited
  return edited.replace(/\b(image_\d+)\.([A-Za-z0-9]+)\b/g, (all, stem: string) => names.get(stem) ?? all)
}

// ─── 정렬 (정확 일치 LCS + 갭 유사도 페어링) ─────────
// 유닛(블록)과 표 행 양쪽에서 공용 — patcher.ts에서 이동 (v3.7)

export type AlignedPair = [number | null, number | null]

export function alignUnits(a: string[], b: string[]): AlignedPair[] {
  return alignUnitsEx(a, b).pairs
}

/** Myers 차이의 편집 수 상한 — 큰 문서에서 이만큼 넘게 다르면 거친 정렬로 (흔적 메모리 상한² 정수) */
const MYERS_MAX_D = 1000

/**
 * 정렬 + 거친 정렬 여부. 대형 문서(유닛 수 곱 > 4백만)는 앞뒤 공통 구간을 걷어낸 가운데를 Myers O((m+n)·D) 차이로 정확 일치 짝을
 * 찾는다. 편집이 MYERS_MAX_D 를 넘으면 종전처럼 가운데를 길이가 같으면 자리대로, 다르면 전부 추가·삭제로 내고 coarse=true —
 * 이때 추가·삭제는 실제 편집이 아닐 수 있으니 문단을 더하고 지우는 경로(HWP 5.x 본문)는 손대지 않는다. 갭 짝짓기가 계산 예산
 * (GAP_SIM_BUDGET)을 다 써 남은 갭을 추가·삭제로 냈을 때도 coarse=true
 */
export function alignUnitsEx(a: string[], b: string[]): { pairs: AlignedPair[]; coarse: boolean } {
  const m = a.length, n = b.length
  if (m * n > 4_000_000) {
    let pre = 0
    while (pre < m && pre < n && a[pre] === b[pre]) pre++
    let suf = 0
    while (suf < m - pre && suf < n - pre && a[m - 1 - suf] === b[n - 1 - suf]) suf++
    const mid = myersMatches(a, b, pre, m - suf, pre, n - suf, MYERS_MAX_D)
    if (mid) {
      const matches: [number, number][] = []
      for (let k = 0; k < pre; k++) matches.push([k, k])
      matches.push(...mid)
      for (let s = suf; s > 0; s--) matches.push([m - s, n - s])
      return pairGaps(a, b, matches)
    }
    // 대형 문서 보호 — dense LCS 불가. 공통 prefix/suffix만 정확 일치로 페어링하고
    // 가운데 구간은 길이가 같을 때만 인덱스 페어링, 다르면(블록 추가/삭제) 전부
    // 추가/삭제로 보고해 시프트 오적용(전 문단이 한 칸씩 밀려 덮어써짐)을 차단한다.
    const result: AlignedPair[] = []
    for (let k = 0; k < pre; k++) result.push([k, k])
    const aMid = m - pre - suf, bMid = n - pre - suf
    if (aMid === bMid) {
      for (let i = 0; i < aMid; i++) result.push([pre + i, pre + i])
    } else {
      for (let i = 0; i < aMid; i++) result.push([pre + i, null])
      for (let j = 0; j < bMid; j++) result.push([null, pre + j])
    }
    for (let s = suf - 1; s >= 0; s--) result.push([m - 1 - s, n - 1 - s])
    return { pairs: result, coarse: true }
  }

  // 정확 일치 LCS
  const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1))
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1] + 1
        : Math.max(dp[i - 1][j], dp[i][j - 1])
    }
  }
  const matches: [number, number][] = []
  let i = m, j = n
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1] && dp[i][j] === dp[i - 1][j - 1] + 1) {
      matches.push([i - 1, j - 1]); i--; j--
    } else if (dp[i - 1][j] > dp[i][j - 1]) i--
    else if (dp[i - 1][j] < dp[i][j - 1]) j--
    // 비기면 a 를 먼저 당기되, 두 목록의 어긋남(i−j)이 끝의 어긋남(m−n)보다 작아졌으면 b 를 당겨 되돌린다 — 늘 a 를 먼저
    // 당기면 같은 글 단위가 떨어져 여럿일 때 b 의 단위가 앞쪽 같은 글과 짝지어져 멀쩡한 고침이 추가·삭제로 보였다
    else if (i - j >= m - n) i--
    else j--
  }
  matches.reverse()
  return pairGaps(a, b, matches)
}

/**
 * 거친 정렬(coarse)이 자리대로 짝지은 수정 쌍을 믿기 어려운가. 유닛 종류(글·표·그림)나 제목 수준이 다르거나 글이 많이 다르면 한 칸
 * 밀린 짝일 수 있다. 종전엔 그대로 덮어써 본문 문단에 "## 제목" 이 글자째, 제목 문단에 본문 글이 들어갔다(2,200 유닛 문서, 48차 리뷰)
 */
export function coarsePairDoubtful(orig: MdUnit, edited: MdUnit): boolean {
  const level = (u: MdUnit): number => (u.kind === "text" ? /^(#{1,6})\s/.exec(u.raw)?.[1].length ?? 0 : -1)
  return orig.kind !== edited.kind || level(orig) !== level(edited) || normalizedSimilarity(orig.raw, edited.raw) < 0.4
}

export const COARSE_PAIR_SKIP = "편집이 많은 대형 문서라 바뀐 자리를 정확히 맞추지 못함, 종류나 글이 크게 다른 짝은 미적용"

/**
 * 갭 짝짓기 한 번(정렬 하나)이 유사도에 쓸 계산 예산(similarityCost 단위, 문서 비교와 같은 1초 안팎). 다 쓰면 남은 갭은 추가·삭제로 내고
 * 거친 정렬(coarse)로 알린다. 비슷한 문단 1,000개를 500개로 모두 고친 편집이 갭 제곱 × 편집 거리로 2.8초(2,000 → 1,000·1,000자면 63초)였다
 */
const GAP_SIM_BUDGET = 200_000_000
/** 갭이 긴 쪽에서 더 나은 짝을 찾아보는 창(항목 수). 종전엔 두 갭 길이 차 전부를 매번 훑었다 */
const GAP_LOOKAHEAD = 64

/** 정확 일치 짝 사이 갭 구간 페어링 — 양쪽 갭 크기가 같으면 위치 기반(전면 재작성 인정), 다르면 유사도 기반으로 수정/추가/삭제 구분 */
function pairGaps(a: string[], b: string[], matches: [number, number][]): { pairs: AlignedPair[]; coarse: boolean } {
  const m = a.length, n = b.length
  const result: AlignedPair[] = []
  let left = GAP_SIM_BUDGET, spent = false
  /** 유사도. 예산을 다 썼으면 undefined */
  const simOf = (x: string, y: string): number | undefined => {
    const cost = spent ? 0 : similarityCost(x.length, y.length)
    if (spent || cost > left) { spent = true; return undefined }
    left -= cost
    return normalizedSimilarity(x, y)
  }
  /** arr[from..to] 에 target 과 유사도가 sim 보다 높은 항목이 있는가 (예산을 다 썼으면 undefined) */
  const betterInRange = (arr: string[], from: number, to: number, target: string, sim: number): boolean | undefined => {
    for (let k = from; k <= to && k < arr.length; k++) {
      const s = simOf(arr[k], target)
      if (s === undefined) return undefined
      if (s > sim) return true
    }
    return false
  }
  let ai = 0, bi = 0
  const flushGap = (aEnd: number, bEnd: number) => {
    if (aEnd - ai === bEnd - bi) {
      while (ai < aEnd) result.push([ai++, bi++])
      return
    }
    while (ai < aEnd && bi < bEnd) {
      const sim = simOf(a[ai], b[bi])
      if (sim === undefined) break
      if (sim >= 0.4) {
        // 갭이 긴 쪽에 더 나은 후보가 있으면 현재 항목은 삭제/추가로 밀어낸다 —
        // 비슷한 두 문단 중 하나를 지운 편집에서 남은 문단이 덮어써지는 것을 방지
        const extra = (aEnd - ai) - (bEnd - bi)
        const better = extra > 0 ? betterInRange(a, ai + 1, ai + Math.min(extra, GAP_LOOKAHEAD), b[bi], sim)
          : betterInRange(b, bi + 1, bi + Math.min(-extra, GAP_LOOKAHEAD), a[ai], sim)
        if (better === undefined) break
        if (better && extra > 0) result.push([ai++, null])
        else if (better) result.push([null, bi++])
        else result.push([ai++, bi++])
      } else if (aEnd - ai >= bEnd - bi) result.push([ai++, null])
      else result.push([null, bi++])
    }
    while (ai < aEnd) result.push([ai++, null])
    while (bi < bEnd) result.push([null, bi++])
  }
  for (const [pi, pj] of matches) {
    flushGap(pi, pj)
    result.push([ai++, bi++])
  }
  flushGap(m, n)
  return { pairs: result, coarse: spent }
}

/**
 * Myers O((N+M)·D) 차이 — a[a0..a1) 와 b[b0..b1) 의 정확 일치 짝(전역 좌표, 오름차순). 편집 수가 maxD 를 넘으면 null
 */
function myersMatches(a: string[], b: string[], a0: number, a1: number, b0: number, b1: number, maxD: number): [number, number][] | null {
  const N = a1 - a0, M = b1 - b0, off = maxD + 1
  const v = new Int32Array(2 * maxD + 3)
  const trace: Int32Array[] = []
  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1
      let y = x - k
      while (x < N && y < M && a[a0 + x] === b[b0 + y]) { x++; y++ }
      v[off + k] = x
      if (x >= N && y >= M) {
        // 거꾸로 따라가며 대각선(일치) 구간을 모은다 — trace[dd] 는 dd 번째 편집 직전 상태
        const out: [number, number][] = []
        let cx = N, cy = M
        for (let dd = d; dd > 0; dd--) {
          const pv = trace[dd], kk = cx - cy
          const prevK = kk === -dd || (kk !== dd && pv[off + kk - 1] < pv[off + kk + 1]) ? kk + 1 : kk - 1
          const px = pv[off + prevK], py = px - prevK
          while (cx > px && cy > py) { out.push([a0 + cx - 1, b0 + cy - 1]); cx--; cy-- }
          cx = px; cy = py
        }
        while (cx > 0 && cy > 0) { out.push([a0 + cx - 1, b0 + cy - 1]); cx--; cy-- }
        return out.reverse()
      }
    }
  }
  return null
}

// ─── builder.ts 텍스트 변환 재현 (드리프트 시 자기 검증으로 skip) ─────

/** GFM 특수문자 이스케이프 — builder.ts escapeGfm 이 SSOT (재현 드리프트 방지, 사본 두지 않음) */
export { escapeGfm }

/** 표 글 정리(PUA 매핑 + 대체텍스트 제거 + 균등배분 정리) — builder.ts sanitizeText 가 SSOT. 사본을 두었더니 날짜 칸 규칙(v4.12.1
 *  "년 월 일" 은 균등배분이 아님)이 빠져 별지 서식 표가 무수정이어도 "표 좌표 재현 불일치" 로 건너뛰었다(#144) */
export { sanitizeText }

/** 수식을 고치거나 더하거나 지운 편집을 건너뛴 사유 */
export const MATH_EDIT_SKIP = "수식 고치기·넣기·지우기는 미지원: 수식 앞뒤 글만 고칠 수 있음"
/** 글을 그리는 개체(수식·겹친 글자·덧말·양식 개체)가 든 글에서 바뀐 자리를 못 잡았거나 그 개체의 글을 고친 편집 */
export const DRAWN_ALIGN_SKIP = "수식·겹친 글자·양식 개체가 든 글을 원문과 맞대지 못함: 그 앞뒤 글만 고칠 수 있음"

/** 매칭용 정규화 — sanitize + 공백 붕괴. 스캔 텍스트(IR 변환 전)와 IR 텍스트 양쪽에 적용.
 *  IR 은 리터럴 $ 를 \$ 로(escapeLiteralDollar), 태그 꼴 글자 "<sub>" 를 \<sub> 로(escapeLiteralTags) 담으므로 원문 쪽과 같게 푼다 */
/** IR 글의 첨자 태그(<sup>·<sub> — 파서 표기, 원문 글엔 없다)를 뗀다. 이스케이프된 원문 글자 "\\<sup>" 는 둔다 */
export function noScriptTags(text: string): string {
  return text.replace(/(?<!\\)<\/?su[bp]>/g, "")
}

/** 첨자 조각 목록(태그·글): 고치기 전후가 다르면 첨자를 바꾼 편집이다. 글로 찾아 고치기(text-fallback)는 글자 모양을 못 바꿔 값이 바뀐다 */
export function scriptSpans(text: string): string {
  return [...text.matchAll(/(?<!\\)<(su[bp])>([\s\S]*?)(?<!\\)<\/\1>/g)].map(m => `${m[1]}:${m[2]}`).join("\u0001")
}

export function normForMatch(text: string): string {
  return sanitizeText(unescapeItemHead(text).replace(/\\\$/g, "$").replace(/\\(?=<\/?(?:u|sup|sub)>)/g, "")).replace(/\s+/g, " ").trim()
}

/** 비교용 마크다운: 파서는 홑 물결을 \~, 문자 참조 모양 글을 \&copy;, 줄 끝 역슬래시를 \\ 로 내보내지만(escapeGfm) 편집자나 옛 판이 이스케이프
 *  없이 쓴 것도 같은 글이다 (홑 ~ 는 취소선이 아님). HTML 표 칸의 \ 는 이스케이프가 아니라 글자다 */
export function looseRaw(raw: string): string {
  return raw.startsWith("<table") ? raw : raw.replace(/\\([~&])/g, "$1").replace(/\\\\(?=\n|$|<br| \|)/g, "\\")
}

/** 편집된 마크다운 텍스트 → 평문 (escapeGfm 역변환 — \| \# \< \$ \\ 포함, 없으면 hp:t 에 백슬래시가 샌다) */
export function unescapeGfm(text: string): string {
  return unescapeItemHead(text).replace(AUTOLINK, "$1").replace(GFM_UNESCAPE, "$1")
}

/** 줄머리 목록 부호 이스케이프 풀기 — builder escapeItemHead 역(공문 "\- 소항목"·"1\) 세부", 목록 항목 글 "\- …") */
export function unescapeItemHead(text: string): string {
  return text.replace(/^([ \t]*)\\([-+*])(?=\s|$)/gm, "$1$2").replace(/^([ \t]*)(\d{1,9})\\([.)])(?=\s|$)/gm, "$1$2$3")
}

/** 자동 링크 <http(s) 주소> — 마크다운에는 꺾쇠 없이 주소로 보인다 (QR 값은 <주소> 로 나간다) */
const AUTOLINK = /(?<!\\)<(https?:\/\/[^\s<>]*)>/gi

/** 스킵 보고용 내용 요약 (최대 80자) */
export function summarize(text: string): string {
  const t = text.replace(/\u0002/g, "[표]").replace(/\s+/g, " ").trim()
  return t.length > 80 ? t.slice(0, 77) + "..." : t
}

// ─── GFM 표 — 좌표 추적 렌더 재현 + 파서 ────────────

export interface MappedCell {
  text: string
  gridR: number
  gridC: number
}

/**
 * builder.ts tableToMarkdown의 GFM 경로 재현 — 출력 셀마다 격자 좌표 기록.
 * (병합/중첩 표는 HTML 경로이므로 여기 오지 않음. 1x1/1열 표는 별도 처리)
 * 반환 null이면 GFM 경로가 아니라는 뜻.
 */
export function replicateGfmTable(table: IRTable): MappedCell[][] | null {
  const { cells, rows: numRows, cols: numCols } = table
  if (numRows === 0 || numCols === 0) return null
  if (numRows === 1 && numCols === 1) return null
  if (numCols === 1) return null

  const display: MappedCell[][] = Array.from({ length: numRows }, (_, r) =>
    Array.from({ length: numCols }, (_, c) => ({ text: "", gridR: r, gridC: c })))
  const skip = new Set<string>()

  for (let r = 0; r < numRows; r++) {
    for (let c = 0; c < numCols; c++) {
      if (skip.has(`${r},${c}`)) continue
      const cell = cells[r]?.[c]
      if (!cell) continue
      // builder pipeTable 과 같은 칸 글 — 칸 블록의 강조 표지·그림·미기입 누름틀 안내문(뺌)까지 builder 함수 그대로
      display[r][c] = {
        text: gfmCellMarkdown(cellToMarkdown(cell, "<br>")),
        gridR: r,
        gridC: c,
      }
      for (let dr = 0; dr < cell.rowSpan; dr++) {
        for (let dc = 0; dc < cell.colSpan; dc++) {
          if (dr === 0 && dc === 0) continue
          if (r + dr < numRows && c + dc < numCols) skip.add(`${r + dr},${c + dc}`)
        }
      }
      c += cell.colSpan - 1
    }
  }

  // builder.ts pipeTable 과 같은 빈 행 규칙 — 병합에 덮인 칸만 있는 빈 행만 뺀다. 앵커 칸이 다 빈 진짜 빈 행(서식 입력 행)은 남기고,
  // 첫 열만 값인 행을 다음 행에 합치던 옛 규칙은 builder 에서 빠졌다(#91). 종전 재현이 빈 행을 빼 머리 행 + 빈 행 표를
  // 무수정이어도 "표 좌표 재현 불일치" 로 건너뛰었다(#144)
  const uniqueRows: MappedCell[][] = []
  for (let r = 0; r < display.length; r++) {
    const row = display[r]
    if (row.every(cell => cell.text === "") && row.some((_, c) => skip.has(`${r},${c}`))) continue
    // 파서(splitGfmRow)처럼 칸 앞뒤 빈칸을 뗀다. 빈칸 뒤에 밑줄·굵은 글이 오는 칸("  <u>신설</u>", 신구조문 대비표)이 하나만 있어도
    // 재현이 어긋난 표로 보아 행을 더하거나 뺄 수 없었다
    uniqueRows.push(row.map(cell => ({ ...cell, text: cell.text.trim() })))
  }
  return uniqueRows.length > 0 ? uniqueRows : null
}

/** builder 가 칸 블록 마크다운으로 내는 1열 표인가 — 칸에 인라인 블록(강조 span·그림)이 있으면 1×1·1열 평문 경로보다 먼저 탄다 */
export function isInlineColumnTable(table: IRTable): boolean {
  return table.cols === 1 && table.cells.some(row => !!row[0] && hasInlineCellBlocks(row[0]))
}

/**
 * builder 1열 표(텍스트 청크) 재현 — 줄마다 격자 행. 인라인 블록 표는 칸 블록 마크다운(cellToMarkdown), 그 밖은 칸 글(칸 안 줄바꿈도
 * 줄로, v4.12.1). 1×1 평문 표는 줄 장식(번호 줄 굵게·가. 들여쓰기)이 달라 호출자가 따로 한다
 */
export function replicateColumnTable(table: IRTable): Array<{ line: string; gridR: number }> {
  const inline = isInlineColumnTable(table)
  const out: Array<{ line: string; gridR: number }> = []
  for (let r = 0; r < table.rows; r++) {
    const cell = table.cells[r]?.[0]
    if (!cell) continue
    const md = inline ? cellToMarkdown(cell, "\n") : escapeGfm(sanitizeText(cell.text))
    for (const line of md.split("\n").map(l => l.trim()).filter(Boolean)) out.push({ line, gridR: r })
  }
  const escaped = escapeBlockStart(out.map(x => x.line).join("\n")).split("\n")
  return out.map((x, i) => ({ ...x, line: escaped[i] }))
}

/** builder 1×1 평문 표 재현: 줄별 장식(번호 줄 굵게)까지. 가. 줄 들여쓰기는 유닛을 나눌 때 걷힌다 (HWPX·HWP5 패치 공용) */
export function oneCellLines(table: IRTable): string {
  return escapeBlockStart(sanitizeText(table.cells[0][0].text).split(/\n/).map(line => {
    const t = line.trim()
    if (!t) return ""
    if (/^\d+\.\s/.test(t)) return `**${escapeGfm(t)}**`
    return escapeGfm(t)
  }).filter(Boolean).join("\n"))
}

/** 첫 파이프로 시작하는 표 행. 끝 파이프가 있을 때만 그 뒤의 빈 조각을 버린다. */
export function splitGfmRow(line: string): string[] {
  const cells = line.trim().split(/(?<!\\)\|/).slice(1)
  if (cells.at(-1) === "") cells.pop()
  return cells.map(c => c.trim())
}

/** GFM 표 유닛 파싱 — 구분 행 제거, 이스케이프된 파이프 보존 분할 */
export function parseGfmTable(lines: string[]): string[][] {
  const rows: string[][] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("|")) continue
    const cells = splitGfmRow(trimmed)
    if (cells.length === 0) continue
    // 구분 행 — builder는 셀당 '---'만 방출. '| - | - |' 같은 단일 대시 데이터 행
    // ('해당없음' 표기)을 구분 행으로 오인하지 않도록 셀 패턴으로 판정
    if (cells.every(c => /^:?-{3,}:?$/.test(c))) continue
    rows.push(cells.map(closeAtBreaks))
  }
  return rows
}

/** GFM 셀 텍스트 → 평문 */
export function unescapeGfmCell(text: string): string {
  return text.replace(CELL_BR, "\n").replace(AUTOLINK, "$1").replace(GFM_UNESCAPE, "$1")
}

// ─── HTML 표 — 좌표 추적 렌더 재현 + 파서 ───────────

export interface HtmlCellInfo {
  /** 태그 안 콘텐츠 원문 */
  inner: string
  colSpan: number
  rowSpan: number
  /** 재현 시에만: 격자 좌표 */
  gridR?: number
  gridC?: number
}

/** 셀 내부 콘텐츠 → HTML — builder.ts cellInnerHtml과 동일 */
function replicateCellInnerHtml(cell: IRTable["cells"][number][number]): string {
  if (cell.blocks?.length) {
    return cell.blocks
      .map(b => {
        if (b.type === "table" && b.table) {
          const cap = b.table.caption ? sanitizeText(b.table.caption) : ""
          return (cap ? escapeHtmlCellText(cap) + "<br>" : "") + replicateTableToHtml(b.table)
        }
        if (b.type === "image" && b.text) return `<img src="${escapeHtml(b.text, true)}" alt="image">`
        const note = noteTableHtml(b)
        const t = (sanitizeText(visibleText(b)) + (note ? "" : noteSuffix(b))).trim()
        return ((t ? cellTextHtml(t) : "") + note).trim()
      })
      .filter(Boolean)
      .join("<br>")
  }
  return cellTextHtml(sanitizeText(cell.text))
}

/** builder.ts tableToHtml과 동일한 문자열 출력 (자기 검증용) */
export function replicateTableToHtml(table: IRTable): string {
  const rows = replicateHtmlTable(table)
  const lines: string[] = ["<table>"]
  for (let r = 0; r < rows.length; r++) {
    const tag = rows[r].tag
    const rowHtml = rows[r].cells.map(cell => {
      const attrs: string[] = []
      if (cell.colSpan > 1) attrs.push(`colspan="${cell.colSpan}"`)
      if (cell.rowSpan > 1) attrs.push(`rowspan="${cell.rowSpan}"`)
      const attrStr = attrs.length ? " " + attrs.join(" ") : ""
      return `<${tag}${attrStr}>${cell.inner}</${tag}>`
    })
    lines.push(`<tr>${rowHtml.join("")}</tr>`) // 덮인 행도 빈 <tr></tr> (builder tableToHtml 동일)
  }
  lines.push("</table>")
  return lines.join("\n")
}

export interface HtmlRowInfo {
  tag: "th" | "td"
  cells: HtmlCellInfo[]
}

/** builder.ts tableToHtml의 셀 방출 순서 재현 — 좌표 포함 */
export function replicateHtmlTable(table: IRTable): HtmlRowInfo[] {
  const { cells, rows: numRows, cols: numCols } = table
  const skip = new Set<string>()
  const result: HtmlRowInfo[] = []

  for (let r = 0; r < numRows; r++) {
    const tag = r === 0 ? "th" : "td"
    const rowCells: HtmlCellInfo[] = []
    for (let c = 0; c < numCols; c++) {
      if (skip.has(`${r},${c}`)) continue
      const cell = cells[r]?.[c]
      if (!cell) continue
      for (let dr = 0; dr < cell.rowSpan; dr++) {
        for (let dc = 0; dc < cell.colSpan; dc++) {
          if (dr === 0 && dc === 0) continue
          if (r + dr < numRows && c + dc < numCols) skip.add(`${r + dr},${c + dc}`)
        }
      }
      rowCells.push({
        inner: replicateCellInnerHtml(cell),
        colSpan: cell.colSpan,
        rowSpan: cell.rowSpan,
        gridR: r,
        gridC: c,
      })
    }
    result.push({ tag, cells: rowCells }) // 덮인 행도 빈 행 (builder tableToHtml·parseHtmlTable 과 행 수 정합)
  }
  return result
}

/**
 * HTML 표 유닛 파싱 — 중첩 <table> 인지 토크나이저.
 * 최상위 표의 <tr>/<td|th>만 행/셀로 취급하고 중첩 표는 셀 inner에 원문 보존.
 */
export function parseHtmlTable(raw: string): HtmlRowInfo[] | null {
  const re = /<(\/?)(table|tr|td|th)((?:"[^"]*"|'[^']*'|[^>"'])*?)>/gi
  let depth = 0
  let currentRow: HtmlCellInfo[] | null = null
  let cellStart = -1
  let cellInfo: { colSpan: number; rowSpan: number } | null = null
  const rows: HtmlRowInfo[] = []
  let m: RegExpExecArray | null

  while ((m = re.exec(raw)) !== null) {
    const isClose = m[1] === "/"
    const tag = m[2].toLowerCase()
    const attrs = m[3] || ""

    if (tag === "table") {
      depth += isClose ? -1 : 1
      if (depth < 0) return null
      continue
    }
    if (depth !== 1) continue // 중첩 표 내부는 inner 원문으로 흡수

    if (tag === "tr") {
      if (!isClose) currentRow = []
      else if (currentRow) {
        rows.push({ tag: rows.length === 0 ? "th" : "td", cells: currentRow })
        currentRow = null
      }
    } else { // td | th
      if (!isClose) {
        // 속성값은 큰따옴표·작은따옴표·무따옴표 모두 허용, 파서 쪽(clampSpan)과 동일 한도로 클램핑
        const cs = parseInt(attrs.match(/colspan\s*=\s*["']?(\d+)/i)?.[1] || "1", 10)
        const rs = parseInt(attrs.match(/rowspan\s*=\s*["']?(\d+)/i)?.[1] || "1", 10)
        cellStart = m.index + m[0].length
        cellInfo = { colSpan: clampSpan(isNaN(cs) ? 1 : cs, MAX_COLS), rowSpan: clampSpan(isNaN(rs) ? 1 : rs, MAX_ROWS) }
      } else if (cellStart >= 0 && cellInfo && currentRow) {
        currentRow.push({ inner: raw.slice(cellStart, m.index), colSpan: cellInfo.colSpan, rowSpan: cellInfo.rowSpan })
        cellStart = -1
        cellInfo = null
      }
    }
  }
  if (depth !== 0) return null
  return rows
}

/**
 * 자동번호/글머리 접두 형식 — 끝 구두점 필수("1." "가)" "(2)") 또는 단일 원문자/로마자.
 * 맨 단어 오인 방지. patcher/hwp5-patch/session이 공유한다 (편집 텍스트에서 접두 제거 판별).
 */
export const AUTONUM_PREFIX_RE =
  /^(?:[0-9０-９a-zA-Z가-힣]{1,6}[.)\]:]|[([][0-9０-９a-zA-Z가-힣]{1,6}[)\]][.:]?|[ⅰ-ⅹⅠ-Ⅹ①-⑮][.)\]:]?)$/u

/** 체크 상자로 쓰는 글자 하나 */
const BOX_RE = /^[□☐☑☒■✓✔√]$/u

/**
 * 편집 글에서 문단 머리 기호(자동 번호·글머리표 — 원문 글에 없고 파서가 IR 글 앞에 붙인 것)를 뗀다. 기호는 마크다운에 보이는 꼴
 * (PUA 글머리표는 표시값)로 맞댄다 — 원문 꼴로만 맞대면 표시값 "•" 를 못 알아봐 기호가 본문 글로 들어가 두 번 찍혔다(#179).
 * note 는 글만 적용하고 알릴 것. 기호는 문단 모양이라 바꾸거나 지울 수 없고, 기호 앞에 넣은 글은 기호 뒤로 간다. 마크다운에 안
 * 보이는 기호(표시값 없는 PUA)면 편집 글 그대로. patcher·hwp5-patch·session 이 같이 쓴다
 */
export function stripHeadMarker(blockText: string, edited: string): { text: string; note?: string } {
  const raw = blockText.split(" ", 1)[0]
  const shown = sanitizeText(raw)
  if (!shown) return { text: edited }
  const toks = edited.split(" ")
  if (toks[0] === shown || toks[0] === raw) return { text: toks.slice(1).join(" ") }
  // 상자를 켜거나 끈 줄("☐ 신청서" → "☑ 신청서"). 종전엔 새 상자를 글로 써서 상자가 두 번 찍혔다
  if (BOX_RE.test(shown) && BOX_RE.test(toks[0])) return { text: toks.slice(1).join(" "), note: "문단 머리 기호(체크 상자)는 문단 모양이라 켜거나 끄지 않음: 글만 적용" }
  // 기호 앞에 글을 넣은 줄("[표시] • 본문") — 번호 꼴 판정보다 먼저 ("[표시]" 도 번호 꼴이다)
  const k = toks.findIndex(t => t === shown || t === raw)
  if (k > 0) return { text: [...toks.slice(0, k), ...toks.slice(k + 1)].join(" "), note: "문단 머리 기호(글머리표·자동 번호) 앞에 넣은 글은 기호 뒤에 넣음 — 기호는 문단 모양" }
  if (AUTONUM_PREFIX_RE.test(toks[0])) return { text: toks.slice(1).join(" "), note: "자동 번호는 문단 모양이라 바꾼 번호는 반영하지 않음 — 글만 적용" }
  return { text: edited, note: "문단 머리 기호(글머리표·자동 번호)는 문단 모양이라 지우지 않음 — 글만 적용" }
}

/** 원본 단위 평문(마크다운 꼴)에서 문단 머리 기호를 뗀다 — 편집 글과 같은 꼴로 바뀐 자리를 잡게 (stripHeadMarker 짝) */
export function stripShownHeadMarker(blockText: string, plain: string): string {
  const shown = sanitizeText(blockText.split(" ", 1)[0])
  return shown && plain.startsWith(shown + " ") ? plain.slice(shown.length + 1) : plain
}

/** 원본 HTML 칸(표) 글에 있는 마크다운 표지(\ * ` ~~)를 찾는 정규식. HTML 칸에는 강조 표기를 내지 않으므로 모두 글자다(\$ 는 리터럴 $ 표기라 뺀다) */
export function literalMarks(html: string): RegExp {
  const text = html.replace(/<[^<>]*>/g, "")
  const own = [/\\(?!\$)/, /\*/, /`/, /~(?=~)|(?<=~)~/].filter(re => re.test(text))
  return new RegExp(own.map(re => re.source).join("|") || "(?!)", "g")
}

/** HTML 칸 inner 의 <br> 한 구간: 그림을 뺀 글과 그 구간의 그림 주소·대체 글. parts 는 그림 자리에서 나눈 글(그림 수 + 1). markdown 은 그림을 제자리에
 *  GFM 표기로 남긴 글. 중첩 표는 CELL_TABLE 한 줄 */
export interface HtmlCellRow { text: string; images: string[]; alts: string[]; parts: string[]; markdown: string }
const IMG_MARK = "\u0001"
/** 칸 마크다운에서 중첩 표 하나를 대신하는 글자 */
export const CELL_TABLE = "\u0002"

/**
 * HTML 셀 inner → 평문 라인: <br>·중첩 표에서 나누고 <img>·중첩 표는 빼며, 엔티티 복원(builder escapeHtmlCellText 의 역).
 * literal(원본 칸의 literalMarks)을 주면 칸 편집용: 부르는 쪽이 줄을 마크다운으로 읽으므로(styledInline) 글자인 표지와 태그 꼴 글자를 이스케이프해
 * 넘긴다. 종전엔 병합 칸의 다른 낱말만 고쳐도 가린 이름 "홍**,김**" 의 별표와 "`25년, `26년" 의 따옴표가 사라지고 글이 굵어졌다.
 * 원본 칸에 없던 표지는 편집자가 쓴 강조라 그대로 두어 서식이 된다. rows 는 글·그림·중첩 표를 칸에 놓인 차례대로 (빈 구간 제외).
 * 생성은 decode 로 keepCellRefs 를 주어 엔티티를 남긴 글을 받는다: 링크·그림을 가른 뒤에 풀어야 푼 글자가 표지로 읽히지 않는다
 */
export function htmlCellInnerToLines(inner: string, literal?: RegExp, decode = unescapeHtml): { lines: string[]; hadNonText: boolean; rows: HtmlCellRow[] } {
  let hadNonText = false
  let work = inner
  const imgSrcs: string[] = [], imgAlts: string[] = []
  if (/<table[\s>]/i.test(work)) {
    hadNonText = true
    work = markNestedTables(work)
  }
  if (/<img\s/i.test(work)) {
    hadNonText = true
    // src는 걷어 반환 — 생성기가 placeholder <hp:pic>로 이미지 존재를 보존 (v4.0.5).
    // 종전 무흔적 제거는 이미지 열이 빈 열이 되어 재파싱 후행 열 트림을 유발했다
    work = work.replace(/<img\s(?:"[^"]*"|'[^']*'|[^>"'])*?>/gi, (tag) => {
      const m = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)
      const src = m?.[1] ?? m?.[2]
      const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)
      if (src) { imgSrcs.push(unescapeHtml(src)); imgAlts.push(decode(alt?.[1] ?? alt?.[2] ?? "").trim()) }
      return src ? IMG_MARK : ""
    })
  }
  // htmlCellLinks 가 낸 링크 <a href="H">T</a> → 원래 셀 텍스트: URL 그대로 링크한 것이면 T, 아니면 [T](H).
  // URL 로 링크하면 끝의 ) . 등은 링크 밖이라, T 가 그런 문자로 끝나면 원래 [T](H) 였다. 라벨의 [·] 는 파서처럼 문자 참조로(escapeLinkLabel)
  work = work.replace(/<a href="([^"]*)">([\s\S]*?)<\/a>/g, (_, h: string, t: string) => {
    const text = unescapeHtml(t)
    return gfmUrlEnd(text) === text.length && sanitizeHref(gfmUrlHref(text)) === unescapeHtml(h) ? t : `[${escapeLinkLabel(t)}](${h})`
  })
  if (literal) work = closeAtBreaks(work.replace(literal, "\\$&").replace(/&lt;(?=(?:\/?(?:u|sup|sub)|br\s*\/?)&gt;)/gi, "\\&lt;"))
  let taken = 0
  const rows = work.split(/<br\s*\/?>/gi).map((s): HtmlCellRow => {
    if (s === CELL_TABLE) return { text: "", images: [], alts: [], parts: [""], markdown: s }
    const parts = decode(s).split(IMG_MARK), from = taken, images = imgSrcs.slice(from, (taken += parts.length - 1))
    return { text: parts.join("").trim(), images, alts: imgAlts.slice(from, taken), parts, markdown: parts.map((t, i) => (i ? `![image](${images[i - 1]})${t}` : t)).join("").trim() }
  }).filter(r => r.markdown)
  return { lines: rows.map(r => r.text).filter(Boolean), hadNonText, rows }
}

/** 엔티티를 풀지 않는다. 파서가 칸의 링크 글에 넣는 대괄호 표기 &amp;#91;·&amp;#93; 만 &#91;·&#93; 로 (escapeLinkLabel) */
export const keepCellRefs = (html: string): string =>
  html.replace(/\[[^[\]\n]*\]\(/g, label => label.replace(/&amp;(?=#9[13];)/g, "&"))

/**
 * 셀 inner를 최상위 표 경계로 분할 — texts[i]는 i번째 표 앞 텍스트, 마지막은 뒤 텍스트
 * (texts.length === tables.length + 1). 표·텍스트가 번갈아 놓인 셀의 원문 배치 순서를
 * 생성기가 보존할 수 있게 한다 (#49 — 표 뒤 텍스트가 표 앞으로 역전되던 것 수정)
 */
export function splitCellByTopLevelTables(html: string): { texts: string[]; tables: string[] } {
  const tables = extractTopLevelTables(html)
  const texts: string[] = []
  let rest = html
  for (const t of tables) {
    const i = rest.indexOf(t)
    texts.push(rest.slice(0, i))
    rest = rest.slice(i + t.length)
  }
  texts.push(rest)
  return { texts, tables }
}

/**
 * 맨 바깥 표의 <caption>…</caption> 을 떼어 낸다: 표 생성은 칸(<tr>·<td>)만 읽어 표 제목 글이 빠졌다. caption 은 안쪽 HTML
 * 그대로(태그·엔티티 포함), 칸 안 중첩 표의 캡션은 html 에 그대로 남는다. 태그 꼴은 `[^<>]*` 라 닫히지 않은 태그가 많아도 선형
 */
export function splitHtmlCaption(html: string): { caption: string; html: string } {
  const re = /<(\/?)(table|caption)\b[^<>]*>/gi
  let depth = 0
  let open: RegExpExecArray | null = null
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    const close = m[1] === "/"
    if (m[2].toLowerCase() === "table") { depth += close ? -1 : 1; continue }
    if (depth !== 1) continue
    if (!close) { open ??= m; continue }
    if (!open) continue
    return { caption: html.slice(open.index + open[0].length, m.index), html: html.slice(0, open.index) + html.slice(m.index + m[0].length) }
  }
  return { caption: "", html }
}

/** 표 HTML → 칸 글 HTML: 표 짜임 태그만 걷고 행·캡션은 <br>, 칸 사이는 빈칸 (생성 중첩 단계 상한 아래 표를 글로 넣을 때) */
export function htmlTablesToText(html: string): string {
  return html
    .replace(/<\/(?:tr|caption)\s*>/gi, "<br>")
    .replace(/<\/t[dh]\s*>/gi, " ")
    .replace(/<\/?(?:table|thead|tbody|tfoot|tr|t[dh]|caption|colgroup|col)\b[^<>]*>/gi, "")
}

/** 셀 inner의 최상위 <table>...</table> 부분문자열들 (문서 순서, 짝 맞는 닫힘까지) */
export function extractTopLevelTables(html: string): string[] {
  const result: string[] = []
  let depth = 0
  let start = -1
  const re = /<(\/?)table(?:[\s>]|>)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    if (m[1] !== "/") {
      if (depth === 0) start = m.index
      depth++
    } else {
      depth--
      if (depth === 0 && start >= 0) {
        result.push(html.slice(start, m.index + m[0].length))
        start = -1
      }
      if (depth < 0) depth = 0
    }
  }
  return result
}

/** 중첩 표를 통째로(짝 맞는 닫힘까지) CELL_TABLE 한 줄로 */
function markNestedTables(html: string): string {
  let result = ""
  let depth = 0
  const re = /<(\/?)table(?:[\s>]|>)/gi
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    if (m[1] !== "/") {
      if (depth === 0) result += html.slice(last, m.index)
      depth++
    } else {
      depth--
      if (depth === 0) { last = m.index + m[0].length; result += `<br>${CELL_TABLE}<br>` }
      if (depth < 0) depth = 0
    }
  }
  if (depth === 0) result += html.slice(last)
  return result
}

/** 기본 출력에서 고친 편집본을 격자 출력으로 옮기지 못했을 때의 안내 (visual-edits.ts rebaseVisual). 원본 표 서수로 위치를 찾으므로 keep 출력이 필요하다 */
export const LAYOUT_MODE_MISMATCH = "편집 마크다운이 기본(보이는 대로) 출력에서 나왔고, 고친 글 가운데 테두리가 안 보이는 틀 표의 어느 칸인지 알 수 없는 것이 있습니다. "
  + "`kordoc <원본> --keep-layout-tables`(API: parse(원본, { layoutTables: \"keep\" }))로 뽑은 마크다운을 고쳐 다시 패치하세요"

/**
 * 편집본이 보이는 대로(visual) 출력에서 나왔나 — 틀 표를 푼 visual 출력과 원본 구조 그대로인 keep 출력이 다를 때만 본다.
 * 편집되지 않은 단위(문단·표)는 뽑은 쪽 출력과 글자까지 같으니, 편집본 단위가 어느 쪽에 더 많이 그대로 있는지로 가른다
 */
/** 표 유닛의 칸 글을 비운 뼈대(행·칸 수·병합). 표가 아니면 null */
function tableSkeleton(raw: string): string | null {
  if (raw.startsWith("<table")) return raw.replace(/<(t[dh])((?:"[^"]*"|[^>"])*)>[\s\S]*?<\/\1>/g, "<$1$2></$1>")
  if (raw.startsWith("|")) return raw.split("\n").map(l => "|".repeat(splitGfmRow(l).length)).join("\n")
  return null
}

/** 뼈대마다 표 수 — 빈 입력 상자(1×1)는 두 추출이 뼈대가 아니라 개수로 갈릴 수 있다 */
function skeletonCounts(md: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const u of splitMarkdownUnits(md)) {
    const s = tableSkeleton(u.raw)
    if (s !== null) counts.set(s, (counts.get(s) ?? 0) + 1)
  }
  return counts
}

/** 남은 표가 있으면 하나 쓴다 */
function takeOne(counts: Map<string, number>, skeleton: string): boolean {
  const n = counts.get(skeleton) ?? 0
  if (n > 0) counts.set(skeleton, n - 1)
  return n > 0
}

/**
 * 편집본 표가 모두 끝 빈 열을 자른 추출(trimmed)의 표 뼈대와 같은가. 그렇다면 editedFromWideCols 는 늘 false 라 끝 빈 열 보존
 * 추출을 따로 파싱하지 않아도 된다(큰 표 문서에서 패치가 같은 문서를 한 번 더 파싱하던 것)
 */
export function tableShapesKnown(trimmedMarkdown: string, editedMarkdown: string): boolean {
  const known = skeletonCounts(trimmedMarkdown)
  return splitMarkdownUnits(editedMarkdown).every(u => { const s = tableSkeleton(u.raw); return s === null || takeOne(known, s) })
}

/** 표식 개수를 센다. sub 에 든 만큼 뺀다 */
function countTokens(units: MdUnit[], tokens: (u: MdUnit) => string[], sub: MdUnit[] = []): Map<string, number> {
  const n = new Map<string, number>()
  for (const [list, d] of [[units, 1], [sub, -1]] as const) for (const u of list) for (const t of tokens(u)) n.set(t, (n.get(t) ?? 0) + d)
  return n
}

/** 낱말과 제목 표시가 놓인 자리: 표 안인지 글인지, 글이면 첫 줄인지 이어진 줄인지(틀의 여러 줄은 keep 에서 한 단위, 기본 출력에서 문단 여럿) */
const placedWords = (u: MdUnit): string[] => u.lines.flatMap((line, i) =>
  line.split(/<[^>]*>|[\s|]+/).filter(w => /[\p{L}\p{N}]|^#+$/u.test(w)).map(w => `${u.kind}${u.kind === "text" && i ? "+" : ""}:${w}`))

/** 편집본이 끝 빈 열 보존(keepTrailingEmptyCols) 추출에서 나왔나 — 채운 표는 어느 추출 원문과도 같지 않으니 칸 글을 비운
 *  표 뼈대(행·칸 수·병합)로 견준다 (#144) */
export function editedFromWideCols(trimmedMarkdown: string, wideMarkdown: string, editedMarkdown: string): boolean {
  if (trimmedMarkdown === wideMarkdown) return false
  const trimmed = skeletonCounts(trimmedMarkdown), wide = skeletonCounts(wideMarkdown)
  let t = 0, w = 0
  for (const u of splitMarkdownUnits(editedMarkdown)) {
    const s = tableSkeleton(u.raw)
    if (s === null) continue
    if (takeOne(trimmed, s)) t++
    if (takeOne(wide, s)) w++
  }
  return w > t
}

export function editedFromVisual(keepMarkdown: string, visualMarkdown: string, editedMarkdown: string): boolean {
  if (keepMarkdown === visualMarkdown) return false
  const keepUnits = splitMarkdownUnits(keepMarkdown), visualUnits = splitMarkdownUnits(visualMarkdown), editedUnits = splitMarkdownUnits(editedMarkdown)
  const keep = new Set(keepUnits.map(u => u.raw))
  const visual = new Set(visualUnits.map(u => u.raw))
  let k = 0, v = 0
  for (const u of editedUnits) {
    if (keep.has(u.raw)) k++
    if (visual.has(u.raw)) v++
  }
  if (v < k) return false
  // 두 출력이 다른 자리를 모두 고친 편집본은 그대로 남은 단위로 못 가린다. 종전엔 keep 으로 보아 틀 표를 지우고 문단으로 바꿨다.
  // 공통 단위를 뺀 낱말이 어느 출력에만 있는 자리(표·글)에 놓였는지 보고, 같으면 단위의 종류와 줄 수가 가까운 쪽으로 본다
  if (v === k) {
    const common = keepUnits.filter(u => visual.has(u.raw)), rest = countTokens(editedUnits, placedWords, common)
    const found = (units: MdUnit[], other: Set<string>) =>
      [...countTokens(units.filter(u => !other.has(u.raw)), placedWords)].reduce((sum, [t, c]) => sum + Math.min(c, Math.max(0, rest.get(t) ?? 0)), 0)
    const words = found(visualUnits, keep) - found(keepUnits, visual)
    if (words) return words > 0
    const gap = (units: MdUnit[]) => [...countTokens(editedUnits, u => [`${u.kind}:${u.lines.length}`], units).values()].reduce((sum, c) => sum + Math.abs(c), 0)
    return gap(visualUnits) < gap(keepUnits)
  }
  // 틀 하나가 문서 전부인 별표에서 첫 줄 뒤를 띄우면 그 줄만 기본 출력의 문단과 같아진다. 틀의 이어진 두 줄이 남아 있으면 keep 출력을 고친 것이다
  // (기본 출력은 그 줄들을 빈 줄로 띄운 문단으로 낸다)
  const joined = (units: MdUnit[]) => new Set(units.flatMap(u => u.kind === "text" ? u.lines.slice(1).map((l, i) => `${u.lines[i]}\n${l}`) : []))
  const own = joined(keepUnits), other = joined(visualUnits)
  return ![...joined(editedUnits)].some(p => own.has(p) && !other.has(p))
}

/**
 * 편집 텍스트에서 각주·미주 참조 부호를 뺀다 — 부호는 앞 낱말에 붙어 나오므로(“액체1)와”) 앞 글자가
 * 공백이 아닌 등장을 우선하고, 문단 첫머리 부호(“문1）”)는 0 위치로 인정. 못 찾은 부호는 사용자가
 * 지운 것 — 주석 개체는 XML 에 그대로 남는다(삭제 미지원)
 */
export function removeNoteMarks(text: string, marks: string[]): { text: string; missing: string[] } {
  let out = text
  let cursor = 0
  const missing: string[] = []
  for (const mark of marks) {
    if (!mark) continue
    let at = -1
    for (let p = out.indexOf(mark, cursor); p !== -1; p = out.indexOf(mark, p + 1)) {
      if (p === 0 || !/\s/.test(out[p - 1])) { at = p; break }
      if (at === -1) at = p
    }
    if (at === -1) { missing.push(mark); continue }
    out = out.slice(0, at) + out.slice(at + mark.length)
    cursor = at
  }
  return { text: out, missing }
}

/** 각주 글("1) 본문…; 2) …")에서 번호 표기를 순서대로. 파서는 각주마다 번호 표기로 시작하는 글을 "; " 로 잇는다 (ir-assemble) */
export function noteMarksOf(footnoteText?: string): string[] {
  return footnoteText ? footnoteText.split("; ").map(s => s.match(/^(\S+)\s/)?.[1] ?? "").filter(Boolean) : []
}

/**
 * 칸 글 한 문단의 각주 표기("이름2) (주: 2) 각주 글)"). 파서가 각주 글을 문단 끝에 붙이고 각주 자리에 번호를 끼운다(ir-assemble).
 * 둘 다 떼고 본문만 맞댄다. 각주 글을 고치거나 지운 편집은 알리고 본문만 적용한다 (문단 경로와 같다)
 */
export function splitCellNote(
  before: string, after: string, skipped: PatchSkip[],
  /** 각주 글을 고친 편집을 맡을 곳 — 처리했으면(적용했거나 제 이유로 알렸으면) true. 없거나 false 면 미지원으로 알린다 */
  editNote?: (origNote: string, newNote: string) => boolean,
): { before: string; after: string; noted: boolean } {
  const re = /\s*\(주: ([\s\S]*)\)$/
  const bm = before.match(re)
  if (!bm) return { before, after, noted: false }
  const marks = noteMarksOf(bm[1])
  const am = after.match(re)
  let body = after
  if (am) {
    body = after.slice(0, am.index).trimEnd()
    if (normForMatch(am[1]) !== normForMatch(bm[1]) && !editNote?.(bm[1], am[1])) skipped.push({ reasonCode: "FOOTNOTE_TEXT", reason: NOTE_TEXT_UNSUPPORTED, before: summarize(bm[1]), after: summarize(am[1]) })
  } else skipped.push({ reasonCode: "FOOTNOTE_MARK", reason: "각주 표기 삭제는 미지원 — 각주 유지, 본문만 적용", before: summarize(`(주: ${bm[1]})`) })
  const r = removeNoteMarks(body, marks)
  if (r.missing.length) skipped.push({ reasonCode: "FOOTNOTE_MARK", reason: "각주 참조 부호 삭제는 미지원 — 각주 유지, 본문만 적용", before: summarize(r.missing.join(" ")) })
  return { before: removeNoteMarks(before.slice(0, bm.index).trimEnd(), marks).text, after: r.text, noted: true }
}

/**
 * 문서에 써도 다시 읽으면 다른 글이 되는가: 파서가 빼거나 바꾸는 글자(개체 대체 글, 사용자 정의 영역 기호 등)가 들었다. 빈칸만 달라지는 글은
 * 아니다. 낱말을 지워 빈칸이 겹친 줄이나 "발 표 자" 처럼 띄어 쓴 줄은 쓴 대로 넣는다
 */
export const rereadsDifferent = (text: string): boolean => sanitizeText(text).replace(/\s+/g, "") !== text.replace(/\s+/g, "")

export const REREAD_SKIP = "다시 읽으면 다른 글이 되는 글(개체 대체 글 등)이라 적용하지 않음"

/** 각주 표기로 끝나는 칸 줄 */
export const isNotedLine = (line: string): boolean => /\(주: [\s\S]*\)$/.test(line.trim())

/**
 * 각주가 달린 칸의 옛 줄과 새 줄에서 각주 표기와 번호를 뗀다. 각주가 달린 줄이 편집본에 그대로 있을 때만 된다. 고치거나 지운 줄은 줄 수가
 * 달라지면 짝을 가릴 수 없어 null
 */
export function notelessCellLines(orig: string[], next: string[]): { before: string[]; after: string[] } | null {
  const bare = new Map(orig.filter(isNotedLine).map(l => [normForMatch(l), splitCellNote(l, l, []).before]))
  const seen = next.filter(isNotedLine).map(normForMatch)
  if (seen.some(l => !bare.has(l)) || [...bare.keys()].some(l => !seen.includes(l))) return null
  const strip = (l: string): string => (isNotedLine(l) ? bare.get(normForMatch(l))! : l)
  return { before: orig.map(strip), after: next.map(strip) }
}
export const NOTED_LINES_SKIP = "각주가 달린 줄을 고치거나 지우면서 칸의 줄 수를 바꾼 편집은 미지원"

/** 각주 글을 고친 편집을 각주 문단에 옮기지 못할 때의 이유 (주석 안 표, 원문 각주와 못 맞댄 글) */
export const NOTE_TEXT_UNSUPPORTED = "각주 텍스트 수정은 미지원 — 본문만 적용"

/**
 * 각주 글 편집("1) 가; 2) 나" → "1) 가; 2) 다")을 각주마다의 본문 편집으로 가른다. 마크다운의 각주 글은 각주마다 번호 표기로
 * 시작하는 글을 "; " 로 이은 것이라(파서), 소스맵의 각주 본문(bodies, 각주 순서)을 원문 각주 글에서 차례로 찾아 그 사이 글(번호 표기·
 * 구분)을 머리로 잡고, 편집 글을 같은 머리로 가른다. 머리가 달라진 편집(번호 고치기, 각주 추가·삭제)은 이유 문자열로 돌려준다
 */
export function planNoteEdits(origNote: string, newNote: string, bodies: string[]): Array<{ index: number; before: string; after: string }> | string {
  const orig = normForMatch(origNote)
  const heads: string[] = []
  let pos = 0
  for (const body of bodies) {
    const key = normForMatch(body)
    const at = key ? orig.indexOf(key, pos) : -1
    if (at < 0) return NOTE_TEXT_UNSUPPORTED
    heads.push(orig.slice(pos, at))
    pos = at + key.length
  }
  if (!bodies.length || pos !== orig.length || heads.some((h, k) => k > 0 && !h.startsWith("; "))) return NOTE_TEXT_UNSUPPORTED
  const split = (text: string): string[] | null => {
    const out: string[] = []
    let p = 0
    for (let k = 0; k < heads.length; k++) {
      if (!text.startsWith(heads[k], p)) return null
      p += heads[k].length
      const next = k + 1 < heads.length ? text.indexOf(heads[k + 1], p) : text.length
      if (next < 0) return null
      out.push(text.slice(p, next))
      p = next
    }
    return out
  }
  const before = split(orig)
  if (!before || before.some((b, k) => b !== normForMatch(bodies[k]))) return NOTE_TEXT_UNSUPPORTED
  const after = split(newNote.replace(/\s+/g, " ").trim())
  if (!after) return "각주 번호 수정·각주 추가·삭제는 미지원 — 각주 글 수정 미적용"
  const edits: Array<{ index: number; before: string; after: string }> = []
  for (let k = 0; k < before.length; k++) {
    if (normForMatch(after[k]) === before[k]) continue
    if (!after[k].trim()) return "각주 글 비우기는 미지원 — 각주 글 수정 미적용"
    if (rereadsDifferent(after[k])) return REREAD_SKIP
    edits.push({ index: k, before: before[k], after: after[k] })
  }
  return edits
}

/**
 * 각주 본문 편집을 그 각주의 문단 하나에 싣는다. 파서는 각주 문단들을 공백으로 이어 한 글로 내므로, 바뀐 자리(앞뒤 공통 글을 뺀 구간)가
 * 한 문단 안에 들 때만 그 문단의 새 글을 낸다. 문단 경계에 걸친 편집은 null
 */
export function noteParaEdit(paraTexts: string[], before: string, after: string): { index: number; before: string; after: string } | null {
  if (paraTexts.length === 1) return { index: 0, before, after }
  if (!paraTexts.length || before !== paraTexts.join(" ")) return null
  let p = 0
  while (p < before.length && p < after.length && before[p] === after[p]) p++
  let s = 0
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++
  let off = 0
  for (let i = 0; i < paraTexts.length; i++) {
    const end = off + paraTexts[i].length
    if (off <= p && before.length - s <= end) return { index: i, before: paraTexts[i], after: after.slice(off, after.length - (before.length - end)) }
    off = end + 1
  }
  return null
}
