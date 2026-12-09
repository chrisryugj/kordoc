/** 텍스트 유사도 및 diff 유틸리티 — 외부 의존성 없음 */

export interface TextChange {
  type: "equal" | "insert" | "delete"
  text: string
}

/** 두 문자열의 유사도 (0-1). 1 = 동일, 0 = 완전히 다름 */
export function similarity(a: string, b: string): number {
  if (a === b) return 1
  if (!a || !b) return 0
  const maxLen = Math.max(a.length, b.length)
  if (maxLen === 0) return 1
  return 1 - levenshtein(a, b) / maxLen
}

/** 공백 정규화 후 유사도 비교 (HWP/HWPX 포맷 차이 흡수) */
export function normalizedSimilarity(a: string, b: string): number {
  return similarity(normalize(a), normalize(b))
}

export function normalize(s: string): string {
  return s.replace(/\s+/g, " ").trim()
}

/** 최대 입력 길이 합 — 초과 시 길이 차이 기반 빠른 추정 (O(m*n) CPU 폭발 방지) */
const MAX_LEVENSHTEIN_LEN = 10_000

/** normalizedSimilarity 상한용 글 구성 — 공백 정규화한 글의 길이와 UTF-16 코드 단위 다중집합(코드 오름차순) */
export interface TextProfile { len: number; codes: Uint16Array; counts: Uint32Array }

export function textProfile(text: string): TextProfile {
  const s = normalize(text)
  // 코드 단위를 정렬해 같은 값 묶음을 센다 (문서 비교가 블록마다 부른다. Map 보다 싸다)
  const sorted = new Uint16Array(s.length)
  for (let i = 0; i < s.length; i++) sorted[i] = s.charCodeAt(i)
  sorted.sort()
  let distinct = 0
  for (let i = 0; i < sorted.length; i++) if (i === 0 || sorted[i] !== sorted[i - 1]) distinct++
  const codes = new Uint16Array(distinct), counts = new Uint32Array(distinct)
  for (let i = 0, k = -1; i < sorted.length; i++) {
    if (i === 0 || sorted[i] !== sorted[i - 1]) codes[++k] = sorted[i]
    counts[k]++
  }
  return { len: s.length, codes, counts }
}

/**
 * normalizedSimilarity 상한 — 편집 거리는 긴 쪽 길이 − 공통 글자 수(다중집합) 이상이다(같은 글자끼리 맞춘 자리만
 * 비용 0). 그래서 유사도 ≤ 공통 / 긴 쪽 길이. 합 길이가 MAX_LEVENSHTEIN_LEN 을 넘어 근사 거리(bigram)를 쓰는
 * 쌍은 이 상한이 성립하지 않아 1 (거르지 않음)
 */
export function similarityUpperBound(a: TextProfile, b: TextProfile): number {
  const maxLen = Math.max(a.len, b.len)
  if (maxLen === 0 || a.len + b.len > MAX_LEVENSHTEIN_LEN) return 1
  let common = 0
  for (let i = 0, j = 0; i < a.codes.length && j < b.codes.length;) {
    if (a.codes[i] === b.codes[j]) common += Math.min(a.counts[i++], b.counts[j++])
    else if (a.codes[i] < b.codes[j]) i++
    else j++
  }
  return common / maxLen
}

/**
 * 초과 길이 근사 거리 — 문자 bigram(shingle) 다중집합의 Dice 유사도 기반.
 * 위치 정렬 샘플 비교는 접두 삽입/삭제(shift)에 전량 불일치로 폭주하던 것을 교정.
 */
function approxDistance(a: string, b: string): number {
  const bigramCounts = (s: string): Map<string, number> => {
    const m = new Map<string, number>()
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2)
      m.set(g, (m.get(g) ?? 0) + 1)
    }
    return m
  }
  const ca = bigramCounts(a)
  const cb = bigramCounts(b)
  let inter = 0
  for (const [g, n] of ca) inter += Math.min(n, cb.get(g) ?? 0)
  const total = Math.max(a.length - 1, 0) + Math.max(b.length - 1, 0)
  const dice = total > 0 ? (2 * inter) / total : 1
  return Math.round(Math.max(a.length, b.length) * (1 - dice))
}

/**
 * similarity(a, b) 한 번의 계산량 어림(비트 병렬 낱말 연산 하나 ≈ 5ns 단위). 문서 비교가 쌍마다 이만큼 예산에서 뺀다.
 * 부를 때마다 드는 준비 비용 128, 근사 거리는 bigram 표 두 개를 만드는 값이라 글자당 100 (실측 글자당 0.3~0.6µs)
 */
export function similarityCost(aLen: number, bLen: number): number {
  if (aLen + bLen > MAX_LEVENSHTEIN_LEN) return 100 * (aLen + bLen)
  const short = Math.min(aLen, bLen)
  return Math.ceil(short / 32) * Math.max(aLen, bLen) + short + 128
}

/**
 * Levenshtein 편집 거리, 비트 병렬: 짧은 쪽 글자 32개를 한 낱말의 비트로 두고 긴 쪽 글자마다 세로 차이 비트열을
 * 한꺼번에 고친다(낱말 사이는 덧셈 올림과 가로 차이 비트로 잇는다). 값은 칸을 하나씩 채우는 DP 와 같고 계산은 약 1/32
 */
function levenshtein(a: string, b: string): number {
  if (a.length + b.length > MAX_LEVENSHTEIN_LEN) {
    return approxDistance(a, b)
  }
  if (a.length > b.length) [a, b] = [b, a]
  const m = a.length
  const n = b.length
  if (m === 0) return n
  const stamp = nextStamp()
  if (m <= 32) return levenshteinWord(a, b, stamp)
  const words = (m + 31) >>> 5
  // 글자마다 낱말 words 개짜리 마스크 칸(slot). 0번 칸은 a 에 없는 글자(전부 0)
  let slots = 0
  for (let i = 0; i < m; i++) {
    const code = a.charCodeAt(i)
    if (codeStamp[code] !== stamp) { codeStamp[code] = stamp; codeSlot[code] = ++slots }
  }
  const size = (slots + 1) * words
  if (peqPool.length < size) peqPool = new Int32Array(size * 2)
  if (vertical.length < 2 * words) vertical = new Int32Array(4 * words)
  const peq = peqPool, vert = vertical
  peq.fill(0, 0, size)
  for (let i = 0; i < m; i++) peq[codeSlot[a.charCodeAt(i)] * words + (i >>> 5)] |= 1 << (i & 31)
  vert.fill(-1, 0, words) // pv: 세로 차이 +1 (첫 열 D[i][0] = i)
  vert.fill(0, words, 2 * words) // mv: 세로 차이 −1
  const lastBit = 1 << ((m - 1) & 31)
  let score = m
  for (let j = 0; j < n; j++) {
    const code = b.charCodeAt(j)
    const base = codeStamp[code] === stamp ? codeSlot[code] * words : 0
    let carry = 0
    let phIn = 1 // 첫 행 D[0][j] = j 라 가로 차이는 늘 +1
    let mhIn = 0
    for (let k = 0; k < words; k++) {
      const e = peq[base + k], p = vert[k], q = vert[words + k]
      const xv = e | q
      const sum = ((e & p) >>> 0) + (p >>> 0) + carry
      carry = sum > 0xffffffff ? 1 : 0
      const xh = ((sum | 0) ^ p) | e
      let ph = q | ~(xh | p)
      let mh = p & xh
      if (k === words - 1) {
        if (ph & lastBit) score++
        else if (mh & lastBit) score--
      }
      const phOut = ph >>> 31, mhOut = mh >>> 31
      ph = (ph << 1) | phIn
      mh = (mh << 1) | mhIn
      phIn = phOut
      mhIn = mhOut
      vert[k] = mh | ~(xv | ph)
      vert[words + k] = ph & xv
    }
  }
  return score
}

/**
 * 글자 표(재사용): UTF-16 코드 단위로 바로 찾는다. codeStamp[c] 가 이번 호출 표지와 같을 때만 codeSlot·codeMask 가 유효해
 * 부를 때마다 비우지 않는다. 짧은 쌍을 수십만 번 재는 문서 비교에서 Map·배열을 만들지 않으려는 것
 */
const codeStamp = new Int32Array(65536), codeSlot = new Int32Array(65536), codeMask = new Int32Array(65536)
let stampNow = 0
let peqPool = new Int32Array(0)
let vertical = new Int32Array(0)

function nextStamp(): number {
  if (stampNow === 0x7fffffff) { codeStamp.fill(0); stampNow = 0 }
  return ++stampNow
}

/** levenshtein 의 낱말 하나 경우(짧은 쪽 1~32글자, a.length ≤ b.length) */
function levenshteinWord(a: string, b: string, stamp: number): number {
  const m = a.length
  for (let i = 0; i < m; i++) {
    const code = a.charCodeAt(i)
    if (codeStamp[code] !== stamp) { codeStamp[code] = stamp; codeMask[code] = 0 }
    codeMask[code] |= 1 << i
  }
  const lastBit = 1 << (m - 1)
  let pv = -1, mv = 0, score = m
  for (let j = 0; j < b.length; j++) {
    const code = b.charCodeAt(j)
    const e = codeStamp[code] === stamp ? codeMask[code] : 0
    const xv = e | mv
    const xh = ((((e & pv) + pv) | 0) ^ pv) | e
    let ph = mv | ~(xh | pv)
    let mh = pv & xh
    if (ph & lastBit) score++
    else if (mh & lastBit) score--
    ph = (ph << 1) | 1
    mh = mh << 1
    pv = mh | ~(xv | ph)
    mv = ph & xv
  }
  return score
}

/** 단어 단위 diff — LCS 기반 */
export function textDiff(a: string, b: string): TextChange[] {
  const wordsA = a.split(/(\s+)/)
  const wordsB = b.split(/(\s+)/)
  const lcs = lcsWords(wordsA, wordsB)

  const changes: TextChange[] = []
  let ia = 0, ib = 0, il = 0

  while (il < lcs.length) {
    // lcs 원소 이전에 있는 것들
    while (ia < wordsA.length && wordsA[ia] !== lcs[il]) {
      changes.push({ type: "delete", text: wordsA[ia++] })
    }
    while (ib < wordsB.length && wordsB[ib] !== lcs[il]) {
      changes.push({ type: "insert", text: wordsB[ib++] })
    }
    changes.push({ type: "equal", text: lcs[il] })
    ia++; ib++; il++
  }
  // 나머지
  while (ia < wordsA.length) changes.push({ type: "delete", text: wordsA[ia++] })
  while (ib < wordsB.length) changes.push({ type: "insert", text: wordsB[ib++] })

  return mergeChanges(changes)
}

function lcsWords(a: string[], b: string[]): string[] {
  const m = a.length, n = b.length
  // 대형 문서 보호: 5000 단어 초과 시 간이 비교
  if (m * n > 25_000_000) return simpleIntersect(a, b)

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1] + 1
        : Math.max(dp[i - 1][j], dp[i][j - 1])
    }
  }

  const result: string[] = []
  let i = m, j = n
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) { result.push(a[i - 1]); i--; j-- }
    else if (dp[i - 1][j] >= dp[i][j - 1]) i--
    else j--
  }
  return result.reverse()
}

/**
 * 대형 입력 LCS 폴백 — 그리디 순서 매칭. 결과가 a·b 양쪽의 부분수열이 되도록
 * b에서 항상 앞으로만 전진한다 (집합 교집합은 b의 순서를 무시해 textDiff 재생 시
 * 가짜 equal을 만들던 계약 위반 교정). O(m+n) 상각.
 */
function simpleIntersect(a: string[], b: string[]): string[] {
  const pos = new Map<string, number[]>()
  for (let i = 0; i < b.length; i++) {
    let list = pos.get(b[i])
    if (!list) pos.set(b[i], (list = []))
    list.push(i)
  }
  const ptr = new Map<string, number>()
  const result: string[] = []
  let j = 0
  for (const w of a) {
    const list = pos.get(w)
    if (!list) continue
    let k = ptr.get(w) ?? 0
    while (k < list.length && list[k] < j) k++
    if (k < list.length) {
      result.push(w)
      j = list[k] + 1
      ptr.set(w, k + 1)
    } else {
      ptr.set(w, k)
    }
  }
  return result
}

function mergeChanges(changes: TextChange[]): TextChange[] {
  if (changes.length === 0) return changes
  const merged: TextChange[] = [changes[0]]
  for (let i = 1; i < changes.length; i++) {
    const last = merged[merged.length - 1]
    if (last.type === changes[i].type) {
      last.text += changes[i].text
    } else {
      merged.push({ ...changes[i] })
    }
  }
  return merged
}
