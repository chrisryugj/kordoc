/**
 * 되풀이되는 머리·바닥 띠 글의 바뀌는 숫자가 쪽 번호인가 (block-detect.ts removeHeaderFooterBlocks 의 판정).
 * 숫자만 다른 같은 글이 쪽마다 있어도 그 숫자가 쪽과 함께 늘지 않으면 본문이다: "붙임 1"·"접수번호 : 1004"·"2026. 12. 3." 과 접수번호 표가 네 쪽 모두
 * 머리글로 지워졌고, 코퍼스에서도 창원 업무계획의 "홍보 계획" 표 8개가 날짜만 다르다고 통째로 빠졌다
 */

export interface RunningLine { page: number; text: string }

const numbersOf = (o: RunningLine): string[] => o.text.match(/\d+/g) ?? []

/** j 번째 숫자가 쪽과 함께 느는 쪽의 비율 — 쪽과의 차이가 가장 흔한 값인 쪽의 몫. 한 쪽에 두 쪽을 모아 찍으면 두 배로 는다 */
function trackShare(occ: RunningLine[], nums: string[][], j: number): number {
  const pages = new Set(occ.map(o => o.page)).size
  let best = 0
  for (const step of [1, 2]) {
    const offsets = new Map<number, Set<number>>()
    occ.forEach((o, i) => { const k = +nums[i][j] - step * o.page; (offsets.get(k) ?? offsets.set(k, new Set()).get(k)!).add(o.page) })
    for (const s of offsets.values()) best = Math.max(best, s.size)
  }
  return best / pages
}

/** 쪽 번호가 아닌 번호 이름표 — "붙임 1"·"사례 2", "접수번호 : 1001"·"의안번호 107", 홀로 선 날짜. 쪽마다 하나씩 늘어도 본문이다 */
const ANNEX_LABEL = /^(?:붙\s*임|첨\s*부|별\s*첨|별\s*지|별\s*표|참\s*고|부\s*록|서\s*식|양\s*식|사\s*례|예\s*시|예\s*제|안\s*건|과\s*제|강\s*의|문\s*제)\s*(?:제\s*)?\d+(?:[-.]\d+)*\s*[.호)]?$/
const DATE_LINE = /^\d{4}\s*[.년/-]\s*\d{1,2}\s*[.월/-]\s*\d{1,2}\s*[.일]?\s*(?:\([월화수목금토일]\))?$/
const FOOTNOTE = /^\d{1,3}\s*\)|참조|역주/
const PAGE_WORD = /쪽|면|페이지|page/i
const isDocumentNumber = (t: string): boolean => /번\s*호/.test(t) && !/(?:쪽|페이지)\s*번\s*호/.test(t) || /^[^\d:：|]*\p{L}[^\d:：|]*[:：]\s*\d+$/u.test(t) && !PAGE_WORD.test(t)

/**
 * 숫자가 바뀌는 되풀이 글이 러닝 머리·바닥글인가.
 * @param loose 바뀌는 숫자가 낱말에 붙지 않았고 괄호 서식 제목도 아니다 (표 상자는 늘 참)
 * @param dense 첫~끝 등장 쪽 구간의 40% 이상에 나온다
 */
export function runningNumbers(occ: RunningLine[], kind: "top" | "bottom" | "table", loose: boolean, dense: boolean): boolean {
  if (occ.every(o => DATE_LINE.test(o.text) || isDocumentNumber(o.text))) return false
  const letters = /\p{L}/u.test(occ[0].text), nums = occ.map(numbersOf)
  const distinct = (xs: string[]) => new Set(xs).size
  // 바뀌는 자리마다: 쪽과 함께 느나, 같은 값이 쪽마다 되풀이되나(장 번호)
  const varying = nums[0].map((_, j) => j).filter(j => distinct(nums.map(n => n[j])) > 1)
  const tracks = varying.filter(j => trackShare(occ, nums, j) > 0.5)
  // 내려받기 도장("김유진 / 20260917160358769 /")의 시각은 쪽마다 다르다
  const stamp = dense && varying.every(j => nums.every(n => n[j].length >= 14))
  const settled = tracks.length > 0 && varying.every(j => tracks.includes(j) || distinct(nums.map(n => n[j])) * 2 <= occ.length)
  if (kind === "table") return dense && (settled || (letters && varying.every(j => distinct(nums.map(n => n[j])) * 2 <= occ.length)))
  // 장 머리말("제1장 총칙")·부록 이름표는 같은 글이 쪽마다 되풀이된다
  if (dense && letters && distinct(occ.map(o => o.text)) * 2 <= occ.length) return true
  if (!loose || occ.every(o => ANNEX_LABEL.test(o.text))) return false
  if (kind === "top") return settled || stamp
  // 바닥 띠는 쪽마다 번호가 다른 각주("3) 제19장 부속서 3의 2.3.5 참조 - 역주")도 지운다(남기면 쪽 끝에 놓인다). 드문드문한 다른 번호 줄은 본문이다:
  // ": '26. 10."(장흥 업무계획), "담당자 홍길동(☏1234)"(함평·고흥)
  return tracks.length > 0 || (letters && (dense || occ.every(o => FOOTNOTE.test(o.text))))
}
