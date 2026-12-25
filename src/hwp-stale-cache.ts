/**
 * 한컴이 저장한 쪽 좌표일 수 없는 최상위 줄 캐시. HWP·HWPX 쪽 경계(page-boundary.ts)와 쪽 그림(render/section-prep.ts)이 같은 규칙을 쓴다.
 * 걸린 구역은 렌더러가 다시 짜고, 파서는 그 쪽을 쓴다(page-reflow-fallback.ts)
 */

/** 줄이 저장된 최상위 문단 하나. lines: 줄마다 세로 자리, end: 끝 줄 아래(간격까지), fresh: 쪽·단 나누기나 구역 중간의 단 정의로 0 부터 시작하는 문단,
 *  tallest: 줄 높이에 들지 않은 개체 높이(글자처럼 놓은 개체, 글 없는 문단의 문단 기준 떠 있는 개체는 세로 오프셋까지) */
export interface TopPara { lines: number[]; end: number; fresh: boolean; tallest: number }

/**
 * 나누기 없이 0 에 저장된 문단이 셋 이상 잇달고 그 앞 문단들 높이 합이 본문 높이 절반 이하. 문단마다 새 쪽으로 읽힌다(rhwp 규제영향분석서 64쪽 → 494쪽).
 * 구역 중간에서 단 영역을 새로 여는 문단은 늘 0 부터 적힌다(rhwp shortcut: 한 줄짜리 두 단 영역과 소제목 영역이 번갈아 와 넷이 잇달아 0).
 * 개체 높이까지 더한다: 쪽을 넘는 그림 문단(줄 높이는 원래 크기로 저장된다)과 쪽 높이 표 하나씩 든 앵커 문단은 줄이 모두 0 이어도 쪽마다 한 문단이다
 * (rhwp mafra-local-agri-rd-rfp-2027 한컴 2020 PDF 29쪽: 문단마다 69732 과제 표). 글 있는 문단은 줄이 떠 있는 개체에 밀려야 하니 0 에 남은 줄은
 * 망가진 캐시다(rhwp issue2439 page_local_float_exclusion). 높이 0 으로 저장된 문단 뒤의 0 은 제자리라 넘어간다(rhwp 30307 지방 공공서비스 개편:
 * 첫 두 문단이 줄 높이 0)
 */
export function staleTop(paras: TopPara[], body: number): boolean {
  if (body <= 0) return false
  let run = 0, sum = 0
  for (const p of paras) {
    if (p.fresh || p.lines[0] !== 0) { run = 0; sum = 0; continue }
    if (run >= 2 && sum <= body / 2) return true
    const h = Math.max(p.end, p.tallest)
    if (h <= 0) continue
    sum += h
    run++
  }
  return false
}

/**
 * 쪽마다 0 으로 되돌아가지 않고 본문 높이를 넘는 줄이 연달아 셋 이상, 본문 두 배 너머까지 저장됐다. 한컴 저장본은 쪽마다 0 부터 다시 적고 쪽 바닥을 넘친
 * 줄은 쪽마다 한 줄 몫이다(한컴이 아닌 도구가 1600 씩 늘려 적은 캐시: 1쪽에 1740pt 까지 그렸고 rhwp issue7642 수식 목록 한컴 2020 PDF 18쪽이 144쪽).
 * 한 쪽 몫 안에서 넘친 누적 줄은 한컴이 저장 줄 그대로 다음 쪽에 둔다(rhwp issue3798 page_end_trailing_spill 한컴 2020 PDF: 본문 70018 아래
 * 71400 ~ 83400 에 저장된 줄이 저장 간격 2400 그대로 2쪽. 다시 짜면 간격 1600 으로 1쪽)
 */
export function overrunTop(paras: TopPara[], body: number): boolean {
  if (body <= 0) return false
  let over = 0
  for (const p of paras) for (const v of p.lines) {
    over = v > body ? over + 1 : 0
    if (over >= 3 && v > 2 * body) return true
  }
  return false
}

/**
 * 개체 높이. 종이·쪽 높이에 대한 비율(0.01%)로 적은 높이는 풀어서 낸다(렌더 section-prep.ts absoluteSizes 와 같다. rhwp p122 한컴 2020 PDF 3쪽:
 * 종이 기준 22238 그림은 종이 높이의 222%). rel: HWP 5 개체 속성 bit 18~19 의 0 종이 · 1 쪽 · 2 절대
 */
export const objectHeight = (h: number, rel: number, sheet: { paper: number; body: number }): number =>
  rel === 0 ? Math.round(h * sheet.paper / 10000) : rel === 1 ? Math.round(h * sheet.body / 10000) : h
