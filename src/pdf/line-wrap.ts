/**
 * PDF 줄 꺾임 이음 — 오른끝까지 찬 줄이 다음 줄로 넘어간 자리(자동 꺾임)를 원문 띄어쓰기대로 잇는다.
 *
 * 한컴은 한글 줄나눔 기준이 "글자"인 문단(HWPX breakNonLatinWord=KEEP_WORD — 본문의 80% 넘게 이 설정인 문서가 hwpx↔pdf
 * 424쌍 중 162쌍)을 어절 중간에서도 꺾는다("재⏎일학도의용군인", "공상공무⏎원", "또⏎는"). 텍스트층은 줄 끝 공백 글자를 싣지 않고
 * 양쪽 정렬은 꺾인 자리와 무관하게 줄을 오른끝까지 채우므로 끝 x 로는 못 가른다. 양쪽 정렬이 어절 간격에 나눠 준 여유(slack)도
 * 재 보았으나 글자 모드 문서에서조차 여유 0~1.25em 구간마다 붙음 비율이 0.38~0.55 로 섞여 신호가 못 된다(좌표 정수 반올림·문단별 자간).
 * 가르는 신호는 글 자체에 있다 — hwpx↔pdf 417쌍 꺾임 후보 22,911곳을 HWPX 원문 띄어쓰기로 채점한 실측(2026-09-24):
 *  1. 다음 줄 첫 어절이 조사·어미뿐("는", "을", "에서", "다.") → 앞 어절에 붙는다 (조사 어절 1,580곳 중 잘못 9곳)
 *  2. 앞 줄 끝 어절이 받침에 맞는 조사·어미로 끝난 온전한 어절("…을", "…는", "…히", 받침 뒤 "…이") → 띄운다
 *     (줄 끝 "을" 876곳 중 3·"를" 552곳 중 0·"는" 851곳 중 14 만 어절 중간)
 *  3. 문서 어휘 증거 — 꺾인 자리를 가로지르는 앞뒤 두 글자(없으면 한 글자)가 같은 문서의 줄 안에서 한 어절 안에만 나오면
 *     붙이고(재일학도·공상공무원), 어절 경계를 사이에 두고만 나오면 띄운다 (두 글자 증거 정밀도: 붙음 98.3%·띄움 99.3%).
 *     글자 쌍 증거가 갈리면 이어 붙인 꼴이 줄 안 한 어절로 나왔는지 본다(띄어 쓴 이웃 어절로도 나왔으면 아님, v4.15)
 * 근거가 없으면 띄운다 — 규칙이 모두 비껴간 자리(두 음절+ 조각)는 원문 붙음이 18%(804/4,455)뿐이다. 대부분 명사+명사
 * ("기후⏎위기" 원문 붙음 / "비만⏎치료" 원문 띄움)라 글로도 가를 수 없다. 잘못 붙임과 못 붙임의 어절 F1 비용은 거의 같다
 * (F1=2I/(Na+Nb): 잘못 붙임 −3.05/N, 못 붙임 −2.95/N).
 */

import type { BoundingBox, IRBlock } from "../types.js"
import { markContinuedList } from "../table/markdown.js"
import { WRAP_DICT_PACKED } from "./wrap-dict-data.js"

/** 줄 글에서 판정에 방해되는 마크업 — 밑줄·취소선 표시 (page-blocks 가 아이템 글에 감싼 것) */
const MARKUP = /<\/?u>|~~/g
/** 줄마다 감싼 링크 표기 `[글](주소)` (links.ts applyLinkAnnotations) — 판정용 글에선 글만 남긴다 */
const LINK_MARKUP = /(?<!!)\[([^\]\n]*)\]\([^)\s]+\)/g
/** 조문 인용 이음 자리 — "제3조(의2)·제1항·제2호"(1군 단위) 뒤에 "제N항·호·목" 이 붙거나(빈 2군) 띄어(2군 " ") 온다 */
const CITE_LINK = /제\d+(조|항|호)(?:의\d+)?( ?)(?=제\d+(?:항|호|목))/g
/** 두 글자(UTF-16 단위) → 수 키 — 문자열 키를 만들지 않아 쪽마다 모든 글을 훑는 비용을 줄인다 */
const pairKey = (a: number, b: number): number => a * 0x10000 + b
/** 글자 쌍 증거 표시. 1: 한 어절 안에서 붙어 나왔다, 2: 어절 경계를 사이에 두고 나왔다. 판정은 나왔나 안 나왔나만 본다 */
const markBit1 = (m: Map<number, number>, k: number, bit: number): void => {
  const prev = m.get(k) ?? 0
  if ((prev & bit) === 0) m.set(k, prev | bit)
}
const markBit2 = (m: Map<number, Map<number, number>>, k1: number, k2: number, bit: number): void => {
  let inner = m.get(k1)
  if (!inner) { inner = new Map(); m.set(k1, inner) }
  const prev = inner.get(k2) ?? 0
  if ((prev & bit) === 0) inner.set(k2, prev | bit)
}
/** 한글 음절([가-힣]) */
const isHangulSyllable = (code: number): boolean => code >= 0xac00 && code <= 0xd7a3

/**
 * 문서 어휘 증거 — 줄 안 어절에서 모은 이웃 글자 쌍(한 어절 안 = 붙음)과 어절 경계를 사이에 둔 글자 쌍(띄움).
 * 한 글자+한 글자, 두 글자+두 글자 두 벌. 쪽을 처리하기 전에 그 쪽 줄을 더해(addLine) 앞 쪽들과 현재 쪽이 증거가 된다
 * (문서 전체를 먼저 모으는 것 대비 이득의 99% — 순이득 6,998 대 7,083 — 쪽 단위만은 6,567).
 * 줄 끝 어절도 넣는다: 꺾인 조각이어도 그 안의 이웃 글자는 참이고, 꺾인 자리 자체는 한 줄 안에 없다.
 */
export class WrapLexicon {
  /** 한 글자+한 글자 쌍 → 붙음·띄움 표시(markBit1) */
  private readonly pair1 = new Map<number, number>()
  /** 두 글자+두 글자 쌍 → 붙음·띄움 표시 */
  private readonly pair2 = new Map<number, Map<number, number>>()
  /** 줄 안(줄 첫·끝 어절 제외: 꺾인 조각일 수 있다) 홀로 선 어절. 한 음절 조각이 낱말("등"·"및"·"그")인지 가른다 */
  private readonly words = new Set<string>()
  /** 줄 안에서 이웃한 두 어절("개인정보 처리") — 이어 붙인 꼴 증거(joinedWord)의 거부권 */
  private readonly pairs = new Set<string>()
  /** 줄 안 어절 줄기(stemOf) — 괄호·조사를 붙여 쓴 꼴("국제에너지기구(IEA)는")도 이어 붙인 꼴 증거가 되게(joinedStem) */
  private readonly stems = new Set<string>()
  /** 줄 안 이웃 어절 줄기 짝 — joinedStem 의 거부권 */
  private readonly spacedStems = new Set<string>()
  /** 줄 안 어절 첫머리 한글(두~여섯 음절) — 꺾인 두 조각이 어절 머리로 이어지나(startsWord) */
  private readonly heads = new Set<string>()
  /** 줄 안 이웃 어절의 앞 어절 한글 꼬리 + 뒤 어절 첫 음절("지식재산 보") — 어절 머리 증거의 거부권 */
  private readonly spacedHeads = new Set<string>()
  /** 공백 글리프로 띄어 친 한 글자 짝("시 긴") — 균등배분 공백 정리가 원문이 친 공백을 지우지 않게 한다(isTypedPair) */
  private readonly typedPairs = new Set<string>()
  /** 자간을 줄인 줄에서 잰 글자 겹침(글자 크기별) — 겹침 표본이 모자란 짧은 칸 줄이 빌려 쓴다(tracking) */
  private readonly trackings: { fontSize: number; shift: number }[] = []
  /** 줄 안 조문 인용 이음 — 앞 단위(조·항·호)별 붙여 쓴 "제3조제1항"·띄운 "제3조 제1항" 수. 문서마다, 단위마다 표기가 갈린다
   *  ("제17조제2항 제8호" — 조·항은 붙이고 항·호는 띄움, 퇴직공직자 취업심사 보도자료) */
  private readonly cites = new Map<string, { joined: number; spaced: number }>()
  /** 쪽 줄 흐름에서 넓은 줄 사이 기준선 간격(글자 크기별) — 줄 둘뿐인 묶음은 묶음 안에 견줄 간격이 없어 넓은 줄 간격 본문을 문단 경계로 봤다 */
  private readonly pitchesByFs = new Map<number, number[]>()
  /** 글자 크기별 bodyPitch 값. 간격을 더하면 비운다 */
  private pitchCache: Map<number, number | undefined> | null = null
  /** 줄 안 한글 바로 뒤 여는 괄호 — 붙여 쓴 "주택(아파트)" 수와 띄운 "주택 (아파트)" 수 */
  private readonly parens = { joined: 0, spaced: 0 }

  /** 줄 흐름의 이웃한 넓은 두 줄(같은 글자 크기) 사이 간격 하나를 더한다 */
  addPitch(fontSize: number, pitch: number): void {
    if (fontSize > 0 && pitch > 0 && pitch < 4 * fontSize) {
      let bucket = this.pitchesByFs.get(fontSize)
      if (!bucket) { bucket = []; this.pitchesByFs.set(fontSize, bucket) }
      bucket.push(pitch)
      this.pitchCache = null
    }
  }

  /** 이 글자 크기(±15%) 본문의 줄 간격 — 표본 넷 이상의 중앙값, 없으면 undefined */
  bodyPitch(fontSize: number): number | undefined {
    if (this.pitchCache && this.pitchCache.has(fontSize)) return this.pitchCache.get(fontSize)
    const tol = 0.15 * fontSize
    const ps: number[] = []
    for (const [fs, bucket] of this.pitchesByFs) {
      if (Math.abs(fs - fontSize) <= tol) {
        for (let i = 0; i < bucket.length; i++) ps.push(bucket[i])
      }
    }
    const val = ps.length >= 4 ? (ps.sort((a, b) => a - b), ps[ps.length >> 1]) : undefined
    ;(this.pitchCache ??= new Map()).set(fontSize, val)
    return val
  }

  /** 줄에서 잰 자간 겹침을 더한다 (text-line lineTracking) */
  addTracking(fontSize: number, shift: number): void {
    if (this.tracking(fontSize, shift) === null) this.trackings.push({ fontSize, shift })
  }

  /** 같은 글자 크기(0.5pt 안)에서 shift 와 글자 크기 5% 안으로 맞는 문서의 자간 겹침 — 없으면 null (text-line borrowedTracking) */
  tracking(fontSize: number, shift: number): number | null {
    for (const t of this.trackings) if (Math.abs(t.fontSize - fontSize) <= 0.5 && Math.abs(t.shift - shift) <= 0.05 * fontSize) return t.shift
    return null
  }

  /** 공백 글리프로 띄어 친 한 글자 짝을 더한다 (text-line typedSpacePairs) */
  addTypedPair(pair: string): void {
    this.typedPairs.add(pair)
  }

  /** 한 글자 짝("시 긴")이 이 문서에서 공백 글리프로 띄어 친 것으로 확인됐는가 */
  isTypedPair(pair: string): boolean {
    return this.typedPairs.has(pair)
  }

  /** 줄 글 한 줄을 증거로 더한다 — 탭(큰 갭)으로 나뉜 조각은 다른 칸·단이라 조각 사이는 어절 경계 증거로 쓰지 않는다 */
  addLine(text: string): void {
    const cleaned = text.includes("<") || text.includes("~") ? text.replace(MARKUP, "") : text
    for (const seg of cleaned.split("\t")) {
      // 한글 바로 뒤 "(" 와 한글 공백 뒤 "(" 수 (정규식 /[가-힣]\(/g·/[가-힣] \(/g 와 같은 셈)
      if (seg.includes("(")) {
        for (let i = 1; i < seg.length; i++) {
          if (seg.charCodeAt(i) !== 40) continue
          const prev = seg.charCodeAt(i - 1)
          if (isHangulSyllable(prev)) this.parens.joined++
          else if (prev === 32 && i >= 2 && isHangulSyllable(seg.charCodeAt(i - 2))) this.parens.spaced++
        }
      }
      if (seg.includes("제")) {
        for (const m of seg.matchAll(CITE_LINK)) {
          const c = this.cites.get(m[1]) ?? { joined: 0, spaced: 0 }
          if (m[2]) c.spaced++; else c.joined++
          this.cites.set(m[1], c)
        }
      }
      const rawToks = seg.split(" ")
      const toks: string[] = []
      for (let i = 0; i < rawToks.length; i++) {
        const tok = rawToks[i]
        if (tok && !tok.includes("](")) toks.push(tok)
      }
      // 어절 줄기는 어절마다 한 번만 센다 (이웃 짝에서 앞·뒤로 두 번 쓴다)
      let nextStem = toks.length > 0 ? stemOf(toks[0]) : ""
      for (let i = 0; i < toks.length; i++) {
        const t = toks[i], n = t.length
        const st = nextStem
        const hasNext = i + 1 < toks.length
        nextStem = hasNext ? stemOf(toks[i + 1]) : ""
        if (i > 0 && hasNext) {
          this.words.add(t)
          if (st) this.stems.add(st)
          let leadEnd = 0
          while (leadEnd < n && leadEnd < 6 && isHangulSyllable(t.charCodeAt(leadEnd))) leadEnd++
          for (let j = 2; j <= leadEnd; j++) this.heads.add(t.slice(0, j))
        }
        if (hasNext) {
          const u = toks[i + 1]
          this.pairs.add(t + " " + u)
          this.spacedStems.add(st + " " + nextStem)
          if (isHangulSyllable(t.charCodeAt(n - 1))) {
            let tailStart = n - 1
            while (tailStart > 0 && isHangulSyllable(t.charCodeAt(tailStart - 1))) tailStart--
            this.spacedHeads.add(t.slice(tailStart) + " " + u.charAt(0))
          }
          markBit1(this.pair1, pairKey(t.charCodeAt(n - 1), u.charCodeAt(0)), 2)
          if (n >= 2 && u.length >= 2) {
            markBit2(this.pair2, pairKey(t.charCodeAt(n - 2), t.charCodeAt(n - 1)), pairKey(u.charCodeAt(0), u.charCodeAt(1)), 2)
          }
        }
        for (let a = 0; a + 1 < n; a++) {
          const c1 = t.charCodeAt(a), c2 = t.charCodeAt(a + 1)
          markBit1(this.pair1, pairKey(c1, c2), 1)
          if (a >= 1 && a + 2 < n) markBit2(this.pair2, pairKey(t.charCodeAt(a - 1), c1), pairKey(c2, t.charCodeAt(a + 2)), 1)
        }
      }
    }
  }

  /** 이 단위(조·항·호) 뒤 조문 인용 꺾임을 붙일까 — 문서 줄 안에서 붙여 쓴 쪽이 많으면 true, 띄운 쪽이 많으면 false, 증거 없으면 null */
  citationJoins(unit: string): boolean | null {
    const c = this.cites.get(unit)
    return !c || c.joined === c.spaced ? null : c.joined > c.spaced
  }

  /** 한글 뒤 여는 괄호로 꺾인 줄을 붙일까 — 문서 줄 안에서 붙여 쓴 쪽이 셋 넘고 띄운 쪽의 네 배 넘으면 true, 거꾸로면 false, 그 밖 null */
  parenJoins(): boolean | null {
    const { joined, spaced } = this.parens
    if (joined >= 3 && joined >= 4 * spaced) return true
    if (spaced >= 3 && spaced >= 4 * joined) return false
    return null
  }

  /** 문서 줄 안에서 홀로 선 어절로 나온 적 있나 */
  isWord(word: string): boolean {
    return this.words.has(word)
  }

  /** 꺾인 두 조각을 이어 붙인 꼴이 줄 안 한 어절로 나왔고, 두 조각이 줄 안에서 띄어 쓴 이웃 어절로는 나온 적 없나 */
  joinedWord(left: string, right: string): boolean {
    return this.words.has(left + right) && !this.pairs.has(left + " " + right)
  }

  /** 꺾인 두 조각을 이은 줄기가 줄 안 어절 줄기로 나왔고, 두 조각 줄기를 띄어 쓴 이웃으로는 쓴 적 없나 — 뒤 조각은 한글 뒤 괄호·문장 부호만 붙어야 한다 */
  joinedStem(left: string, right: string): boolean {
    const run = right.match(/^[가-힣]+(?=$|[(.,)」』’”;:])/)?.[0]
    if (!run || !/^[가-힣]+$/.test(left)) return false
    return this.stems.has(stemOf(left + run)) && !this.spacedStems.has(left + " " + stemOf(run))
  }

  /** 줄 끝 어절 꼬리(두 음절 이상, 어절 전체는 빼고)와 뒤 조각 한글 덩이(두 음절 이상)를 이은 꼴이 줄 안 어절 줄기로 나왔고 띄어 쓴 이웃으로는
   *  쓴 적 없나. "서울지방중대범죄⏎수사청" 은 문서의 "중대범죄수사청은" 이 증거다 */
  joinedTail(left: string, right: string): boolean {
    const run = right.match(/^[가-힣]{2,}(?=$|[^가-힣])/)?.[0] ?? right.match(/^[가-힣]{2,}/)?.[0]
    if (!run || !/^[가-힣]{3,}$/.test(left)) return false
    for (let k = 2; k < left.length; k++) {
      const tail = left.slice(-k)
      if (this.stems.has(stemOf(tail + run)) && !this.spacedStems.has(tail + " " + stemOf(run))) return true
    }
    return false
  }

  /** 두 어절을 줄 안에서 띄어 쓴 이웃으로 쓴 적 있나 */
  spacedPair(left: string, right: string): boolean {
    return this.pairs.has(left + " " + right)
  }

  /** 줄 안 어절이 이 한글로 시작한 적 있나 */
  startsWord(head: string): boolean {
    return this.heads.has(head)
  }

  /** 줄 안에서 이 한글 꼬리로 끝난 어절 뒤에 이 음절로 시작하는 어절을 띄어 쓴 적 있나 */
  spacedHead(tail: string, syllable: string): boolean {
    return this.spacedHeads.has(tail + " " + syllable)
  }

  /** 두 글자+두 글자 증거만 — 한 글자 쌍으로 물러서지 않는다 (표 칸 조각처럼 줄 꺾임이 아닌 자리에 쓸 때) */
  evidence2(left: string, right: string): "" | " " | null {
    const n = left.length
    if (n < 2 || right.length < 2) return null
    const k1 = pairKey(left.charCodeAt(n - 2), left.charCodeAt(n - 1)), k2 = pairKey(right.charCodeAt(0), right.charCodeAt(1))
    return decideMask(this.pair2.get(k1)?.get(k2) ?? 0)
  }

  /** 꺾인 자리 증거: "" 붙음 · " " 띄움 · null 모름 (두 글자 증거가 갈리거나 없으면 한 글자) */
  evidence(left: string, right: string): "" | " " | null {
    const n = left.length
    if (n >= 2 && right.length >= 2) {
      const k1 = pairKey(left.charCodeAt(n - 2), left.charCodeAt(n - 1)), k2 = pairKey(right.charCodeAt(0), right.charCodeAt(1))
      const v = decideMask(this.pair2.get(k1)?.get(k2) ?? 0)
      if (v !== null) return v
    }
    if (n && right.length) {
      const k = pairKey(left.charCodeAt(n - 1), right.charCodeAt(0))
      return decideMask(this.pair1.get(k) ?? 0)
    }
    return null
  }
}
/** 붙음만 나왔으면 "", 띄움만 나왔으면 " ", 둘 다거나 없으면 null */
const decideMask = (mask: number): "" | " " | null => (mask === 1 ? "" : mask === 2 ? " " : null)

const hasBatchim = (c: string): boolean => { const k = c.charCodeAt(0) - 0xac00; return k >= 0 && k < 11172 && k % 28 !== 0 }
/** 한자·가나·CJK 문장부호·전각 꼴 */
const CJK = /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/
/** 중·일문 글자 사이 꺾임은 공백 없는 경계다. 한글이 섞인 국한문 어절은 제외한다. */
const unspacedCjkBoundary = (prev: string, next: string): boolean =>
  CJK.test(prev.trimEnd().slice(-1)) && CJK.test(next.trimStart().charAt(0)) && !/[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(prev + next)
// 각주 표시 별표("사업자*⏎에", "구분**⏎되어")도 어절 꼬리다
const CLOSE_TAIL = /[’”」』)\]〉》>*]+$/
const TAIL = "[.,)」』’”]*"
/** 어절 첫머리에 오지 않는 조사·어미 — 다음 줄 첫 어절이 이것뿐이면 앞 어절의 꼬리다 ("다." 는 줄을 넘어온 문장 끝).
 *  겹조사("수준⏎에서도", "신고자⏎에게는", "자문단원들⏎께서", "가입⏎보다도")와 계사 "이다·이며·이나…"(모음 뒤 "구조⏎이나", "자료⏎이다.")도
 *  홀로 서는 낱말이 없다 — 보도자료 100쌍 출력 판정에서 기본 띄움이 틀린 135곳 중 15곳, 원문 띄움 0곳 */
const PARTICLE = new RegExp(`^(?:다\\.|의|에|에서|에는|에게|에도|에서는|까지|부터|처럼|마다|만|도|들|들이|들의|들은|들을|들에게|서는|서도|라고|라며|은|는|을|를|으로|로|으로서|로서|으로써|로써` +
  `|에서도|에서의|에서만|에서부터|에만|에의|에게는|에게도|께서|께서는|께서도|으로는|로는|으로도|로도|으로부터|로부터|부터는|까지는|까지도|보다도|라도|이라도` +
  `|까지와|까지의|에서와|으로의|로의|들과|들과의|들로|들도|들에|들에서|들만|이다|이며|이나|이라는|이라고|이라며|이라면서|라면서|인데|이므로|이지만|이면서)${TAIL}$`)
/** 받침 뒤에서만 조사 — "이"(관형사)·"과"(부서명)는 홀로 설 수 있어 앞 음절 받침으로 가린다 */
const PARTICLE_AFTER_CONS = new RegExp(`^(?:이|과|과의|이고|인|인지|임|임을|임에도|이어야)${TAIL}$`)
const PARTICLE_AFTER_VOWEL = new RegExp(`^(?:가|와|와의|라는)${TAIL}$`)
const ENDING = new RegExp(`^(?:어야|아야|여야|므로|으므로|지만|면서|으면서|으며|거나|더라도|든지|었다|았다|였다|었으며|았으며|였으며|었고|았고|였고|였던|졌다|졌으며|졌고|졌던|는데|겠다|겠고|겠으며|습니다|니다|니까)${TAIL}$`)
const ADNOMINAL_HAN = new RegExp(`^한${TAIL}$`)
const SUFFIX_JEOK = new RegExp(`^적(?:인|으로|이다|이며|이고|임|인데|이라|이지만|으로서)${TAIL}$`)
/** 줄 머리로 넘어온 접미사 — -화 하다·되다 활용("구체⏎화할"), 홀로 서지 않는 -량·-률(율)·-성 + 조사("수확⏎량을", "정확⏎성을";
 *  "성과"는 낱말이라 -성 뒤 "과"는 뺀다) */
const SUFFIX_NOUN = new RegExp(`^(?:화(?:하|한|할|함|했|해|된|되|됨|돼|됐)[가-힣]*|[량률율](?:을|이|은|의|에|도|과|으로|이다)|성(?:을|이|은|의|에|도|으로|이다))${TAIL}$`)
/** 줄 끝 한 음절 + 다음 줄 머리로 갈린 조사 (에|서, 이|나) */
const SPLIT_PARTICLE: [string, RegExp][] = [["에", new RegExp(`^서(?:는|도|의|부터|만)?${TAIL}$`)], ["이", new RegExp(`^나${TAIL}$`)]]
/** 줄 끝 하다·되다 어간 뒤로 넘어온 어미 — "통과되⏎도록", "제시하⏎고", "걱정하⏎시지". 홀로 선 어절로 쓰이지 않는 꼴만 든다 */
const STEM_ENDING = new RegExp(`^(?:(?:시|겠)(?:고|는|며|면|지|게|기|다|던|도록|다고|다는|다가|지만)|도록|다고|다는|다가|다며|다면|고|고자|는|며|면|면서|여|여서|여야|여도|였다|였고|였으며|였던|라고|라는|기로|기에|지만|던)${TAIL}$`)
/** 줄 끝 -아/-어 뒤로 넘어온 보조 용언 지다 — "높아⏎지고", "많아⏎졌다" */
const AUX_JIDA = new RegExp(`^(?:지(?:고|는|며|면|게|기|도록|던)|져(?:서|야|도)?|졌(?:다|고|으며|던|는데))${TAIL}$`)
/** 하다·되다 활용 — 명사 뒤면 접미사(달성⏎하였으며). -야·-도록·-으로·-게 따위 뒤는 보조 용언이라 띄어 쓴다
 *  (다음 줄 "하고" 101곳 중 23·"하며" 28곳 중 20 이 원문 띄움 — "해야⏎하며", "원칙으로⏎하고"). "하나·한국·해외"처럼
 *  하/한/해로 시작하는 낱말이 있어 활용 꼴을 낱낱이 든다 */
const VERB_FORM = new RegExp(`^(?:하는|하여|하고|하며|하였다|하였으며|하였고|하였다고|했다|했으며|했고|했다고|했다며|한다|한다고|한다며|한다는|할|함|하겠다|하겠다고|하겠습니다|하기로|하면|하면서|하도록|해야|되는|되어|된|된다|된다고|된다는|되었다|되었으며|되었고|됐다|됐으며|되며|되고|되면|됨|돼|하기|하게|하지|하거나|해서|하는데|함으로써|함에|함을|함이|하기에|하기도|되지|되기|되도록|되거나|되면서)${TAIL}$`)
/** 인용 "(이하 …)이라⏎한다" 의 -라 뒤 하다도 보조 용언 (잘못 붙임 3곳↓). -려("하려⏎하거나")·까지("’28.6월까지⏎할") 뒤도 보조 용언.
 *  "지" 는 뺐다 — 명사 끝(유지·방지·금지⏎하기)이 대부분이라 붙여야 맞다(hwpx↔pdf 꺾임 모의 순이득 +3).
 *  록·자·고 는 어미 꼴(-도록·-토록, -고자, 인용 -다고·-라고…)로만 — 명사 끝 "기록⏎하고", "투자⏎하며" 는 붙는다. 인용 따옴표는
 *  걷고 본다("도출하겠다”고⏎하였다"). "도" 는 그대로 — 조사 "나도⏎할" 과 명사 끝 "주도⏎하였다" 를 글로 못 가른다 */
const AUX_BEFORE = /(?:야|도록|토록|로|게|도|히|고자|를|을|면|서|라고|다고|려고|자고|냐고|며|라|려|까지)$/
const auxBefore = (h: string): boolean => AUX_BEFORE.test(h.replace(/[”’"」』“‘]/g, ""))
/** 되다 활용 앞 "…이" 는 주격 조사 — "승인이⏎되며", "3개월이⏎되어" (잘못 붙임 8곳↓·맞는 붙임 손실 0). "…가" 는 "평가⏎되어"(피동
 *  한 낱말)와 겹치고, 하다 활용 앞 "이" 는 "용이⏎하도록" 이 한 낱말이라 넣지 않는다 */
const BECOME = /^[되된됐됨돼]/
/** 홀로 쓰는 한 음절 낱말(기능어·관형사·의존명사 — 닫힌 부류) — 앞 쪽들에 아직 홀로 나온 적 없어도 꺾인 조각으로 보지 않는다
 *  (첫 쪽의 "보전⏎및" 이 "보전및" 로 붙던 것; 이 목록으로 잘못 붙임 85곳↓·맞는 붙임 25곳↓. 시·할·데·뒤·된 — "신청 시⏎제출한",
 *  "…할⏎수 있다", "…하는 데⏎기여", "원인이 된⏎사실" — 를 더해 잘못 붙임 21곳↓·맞는 붙임 1곳↓. "바"는 서식의 "주시기 바⏎랍니다"를
 *  끊어 넣지 않는다) */
const STANDALONE_SYLLABLE = /^(?:및|등|수|것|그|이|저|더|또|각|약|총|중|간|때|뿐|듯|채|전|후|내|외|한|두|세|네|몇|새|첫|온|본|곧|꼭|잘|못|안|좀|늘|다|왜|뭐|시|할|데|뒤|된)$/
/** 날짜로 끝난 줄 — 서식 서명란 "년 월 일⏎신고인 (서명 또는 인)" 의 "일" 은 조각이 아니다(작은 서식 문서는 "일" 이 줄 안에 홀로 선
 *  적이 없어 한 음절 조각으로 붙던 것). 다음 줄이 괄호면 "7월 28일⏎(목)부터" 처럼 붙는 글이라 뺀다 (hwpx↔pdf 판정 변화 0) */
const DATE_DAY_END = /(?:^|\s)\d*월\s+\d*일$/
/** 수 뒤 단위 — "위원 2⏎명을", "월의 1⏎일부터" */
const COUNTER = /^(?:명|일|월|년|개|원|건|회|차|호|조|항|층|톤|대|곳|시|분|초|배|위|점|주|종|억|만|천|%|퍼센트)/

/** 조사·어미로 끝난 온전한 어절 (두 음절 이상) — 줄 끝이 이러면 꺾인 자리는 어절 경계다 */
function endsAsWord(word: string): boolean {
  const h = word.replace(CLOSE_TAIL, "")
  if (!/^[가-힣]{2,}$/.test(h)) return false
  if (/(?:을|를|는|은|히|른|할|야|게|의)$/.test(h)) return true
  const prev = h[h.length - 2]
  if (/(?:이|과)$/.test(h)) return hasBatchim(prev)
  if (/(?:가|와)$/.test(h)) return !hasBatchim(prev)
  return false
}

/** 다음 줄 첫 어절이 앞 어절에 붙는 조사·어미인가 — 숫자·영문 뒤도 조사는 붙는다(제7조의9⏎에), 받침으로 가리는 조사만 한글 뒤 */
function particleContinues(left: string, rightWord: string): boolean {
  // 닫는 따옴표 뒤는 인용 조사("…하겠다”라고")라 그 앞까지만 본다
  const right = rightWord.replace(/[”’"」』].+$/, "")
  const h = left.replace(CLOSE_TAIL, "")
  const last = h[h.length - 1]
  // 한자 낱말 뒤 조사도 붙는다 — 국한문 "대수정규분포(…, 對數正規分布)⏎를 따를"
  if (!last || !/[가-힣A-Za-z0-9\u4e00-\u9fff]/.test(last)) return false
  if (PARTICLE.test(right)) return true
  if (!/[가-힣]/.test(last)) return false
  // 접미사 -적 이 줄 머리로 넘어온 것 — "자체⏎적으로", "근본⏎적인" ("적은·적게"(적다)는 제외)
  if (SUFFIX_JEOK.test(right) || (h.length >= 2 && SUFFIX_NOUN.test(right))) return true
  // 어절 머리에 못 오는 어미 — "갖추⏎어야", "가지⏎므로"
  if (ENDING.test(right)) return true
  // 하다·되다 어간("통과되")은 홀로 어절이 못 된다. -아/-어 뒤 지다는 붙여 쓴다(높아지다)
  if (/[가-힣][하되]$/.test(h) && STEM_ENDING.test(right)) return true
  if (/[가-힣][아어여]$/.test(h) && AUX_JIDA.test(right)) return true
  // 줄을 넘어온 문장 끝 — "…만족해야 한⏎다;<개정 2008. 9. 8>" (문장 부호 뒤에 붙은 개정 표기까지 한 어절),
  // 괄호 속 문장 끝 "(이하 “부도 등”이라 한⏎다)의 상태"
  if (/^다[.;:!?)]/.test(right)) return true
  // 두 음절 조사가 줄에서 갈린 것 — "국외에⏎서 처리", "서면이⏎나 전자수단"
  if (SPLIT_PARTICLE.some(([a, b]) => last === a && b.test(right))) return true
  if (PARTICLE_AFTER_CONS.test(right)) return hasBatchim(last)
  if (PARTICLE_AFTER_VOWEL.test(right)) return !hasBatchim(last)
  // "필요⏎한", "다양⏎한" — 하다 관형형은 두 음절+ 명사 뒤만 ("그 중⏎한 명"의 수 관형사와 겹친다)
  if (ADNOMINAL_HAN.test(right)) return h.length >= 2 && !auxBefore(h) && !/(?:는|은|한|다|어|년)$/.test(h)
  return VERB_FORM.test(right) && !auxBefore(h) && !((last === "이" || (last === "가" && h.length >= 3)) && BECOME.test(right))
}

/** 연결 어미·부사격 조사로 끝난 어절. "-하는"·"-되어" 는 뺐다("대응하는⏎데", "접지되어⏎야" 는 한 어절) */
const CLAUSE_END = /[가-힣](?:하고|하며|하여|되고|되며|으로|에서|에게|에는|에도|한다|된다|했다|이며)$/
/** 줄 머리가 새 항목(글머리표·번호·조항)인가 — 번호 뒤 숫자(9.8%)·"-" 뒤 글자(생산-가공)는 이어진 글.
 *  앞 줄이 한글로 끝나면 "다." 는 줄을 넘어온 문장 끝이다(…하였⏎다. 본문 꺾임 136곳 전부).
 *  한 음절 한글 번호는 항목 차례 글자(가~하 다음 거~허·고~호·구~후, 법령 별표 "커."·"터.")만 번호다. "(년)"·"(과)"·"(명)" 같은
 *  단위 괄호는 앞 낱말에 붙는 글이다(규제영향분석서 칸 "분석대상기간⏎(년)", 담당부서 칸 "담당부서⏎(과)"). 두 글자 괄호는 뒤를 띄운
 *  이름표("(개선) 통합사업으로")만 번호고, 바로 이어 쓴 것("보조⏎(보좌)기관의")은 앞 낱말의 덧말이다.
 *  겹쳐 쓴 "○○구"·"□□출판" 은 글머리표가 아니라 가려 쓴 이름이고, 넷 이상 이어진 별표도 가린 글이다.
 *  hwpx↔pdf 765쌍에서 자모 "ㅇ"로 여는 줄은 485곳 모두, 별표로 여는 줄은 1,245곳 가운데 1,236곳이 새 문단이었다 */
const KO_ITEM = "가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허고노도로모보소오조초코토포호구누두루무부수우주추쿠투푸후"
const ITEM_HEAD = new RegExp(`^(?!([○□◇])\\1)(?:[□■◆◇○●◎◦▪▫•‣￭◈※▶▷►▸❍❏❑❖✓✔➢➤☞⇒⇨㈎-㈛㉮-㉻]|\\uD83D[\\uDE50-\\uDE7F]|\\*{1,3}(?![*_.]|\\s*$|\\d\\S*\\s*=)|ㅇ(?!ㅇ)|〇(?=\\s)|o\\s+(?![a-z])|[①-⑳]|[-–·∙ㆍ#](?=\\s)|\\(?\\d{1,2}[.)](?!\\d)|\\(?[${KO_ITEM}][.)]|\\([${KO_ITEM}\\d]\\)|\\([가-하\\d]{2}\\)(?=\\s|$)|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]|제\\d+[조항호장절])`)
/**
 * 앞 줄에서 연 괄호를 줄 머리가 닫는가 — "(이하 “부도 등”이라 한⏎다)의 상태", "(2.2.2.2 참⏎조)", "<개정 2008.⏎9. 8>" 의 줄 머리는 항목 번호
 * 꼴("다)"·"조)"·"9.")이지만 괄호 속 글의 끝이다. 줄 머리 가까이(12자 안)에서 닫고, 그 앞에 같은 괄호를 새로 열지 않으며("(가) …" 는 항목),
 * 닫은 바로 뒤가 글자이거나 줄 끝이어야 한다 — 반괄호 번호는 뒤를 띄운다("…포함한⏎가) 첫째 항목"). "<" 는 한글이 바로 따를 때만 여는
 * 괄호다("pH < 5.8" 은 부등호)
 */
function closesOpenBracket(prev: string, t: string): boolean {
  const paren = prev.lastIndexOf("("), angle = prev.search(/<(?=[가-힣])[^<>]*$/)
  const open = Math.max(paren, angle)
  if (open < 0) return false
  const close = prev[open] === "(" ? ")" : ">"
  if (prev.indexOf(close, open) >= 0) return false
  const at = t.indexOf(close)
  return at >= 0 && at <= 12 && !t.slice(0, at).includes(prev[open]) && !/^\s+\S/.test(t.slice(at + 1))
}

/** 조문 인용 단위 하나 — "제8조"·"제5조의2"·"제1항"·"제3호"·"제2장" ("제5조의2" 의 "제5조" 만 떼어 읽지 않는다) */
const CITE_UNIT = "제\\d+(?:조의\\d+|조(?!의\\d)|[항호장절])"
/** 인용으로 여는 줄 머리 — 단위가 이어진 뒤 조사·쉼표가 바로 붙거나("제8조제1항에 따른", "제3호, 제4호") 단서·각 호가 온다("제2항 단서").
 *  조 제목은 괄호 뒤에 조사가 붙을 때만 인용이다("제4조(적용범위)에 따라"). "제3조(목적)"·"제5조의2(과징금)" 과 안건·삭제 줄("제2호 의안 …",
 *  "제5조 삭제")은 인용이 아니다 */
const CITE_HEAD = new RegExp(`^${CITE_UNIT}(?:\\s?${CITE_UNIT})*(?:[에의을를은는과와,*)]|으로|\\s?(?:전단|후단|단서|본문|각\\s?[호목])|\\([^)]{1,24}\\)[에의을를은는과와,]|\\s(?:및|또는|내지)\\s)`)
/** 뒤 글을 바로 이어 쓴 한 글자 괄호("(사)한국…")와 두 글자 이름표 괄호 */
const INLINE_PAREN = new RegExp(`^(?:\\([${KO_ITEM}]\\)(?=[가-힣㈜])|\\([가-하]{2}\\)\\s)`)
/** 두 글자 이름표로 여는 줄("(현행) …", 앞에 글머리 하나까지). 묶음에 이미 이런 줄이 있으면 목록의 다음 항목이다(765쌍: 새 문단 18, 이어진 줄 1) */
const PAREN_LABEL = /^(?:[-–·∙ㆍ*○◦ㅇ□▪•]\s?)?\([가-힣]{2}\)\s/

/**
 * 문장 가운데서 꺾여 항목 번호 꼴로 여는 줄인가 — 오른끝까지 찬 줄 뒤에서만 쓴다. 앞 줄이 문장 끝이 아니고 다음 줄이
 * 조문 인용("…받은 기업은 법⏎제8조제1항에 따른"), 쉼표·화살표 뒤의 동그라미 번호나 조문("① 접수,⏎② 검토", "제4조,⏎제5조"),
 * 괄호 덧말("협회,⏎(사)한국…")이면 이어진 문장이다 (hwpx↔pdf 765쌍: 맞게 이음 53, 잘못 이음 1)
 */
function midSentenceHead(prev: string, next: string): boolean {
  prev = prev.trimEnd(); next = next.trimStart()
  if (SENTENCE_END.test(prev)) return false
  return INLINE_PAREN.test(next) || (/[,，→]$/.test(prev) && /^(?:[①-⑳]|제\d+조)/.test(next)) || CITE_HEAD.test(next)
}

export function startsNewItem(prevText: string, nextText: string): boolean {
  const t = nextText.replace(MARKUP, "").trimStart()
  const prev = prevText.replace(MARKUP, "").trimEnd()
  if (closesOpenBracket(prev, t)) return false
  // 괄호 안 수에서 꺾인 줄("공모전’(4.1⏎6.~5.16.)")의 "6." 은 항목 번호가 아니라 수의 뒷자리다.
  // 조문 인용으로 끝난 줄 뒤 하위 단위("제42조⏎제1항”으로")는 인용이 이어진 것이다
  return ITEM_HEAD.test(t) && !(/^다\./.test(t) && /[가-힣]$/.test(prev)) && !(/\(\d+\.\d*$/.test(prev) && /^\d/.test(t))
    && !(/제\d+(?:조(?:의\d+)?|항)$/.test(prev) && /^제\d+[항호]/.test(t))
    // 날짜 뒤 요일 괄호("7월 28일⏎(목)부터")는 항목 번호 "(가)" 꼴이지만 날짜에 붙는 글이다
    && !(/\d일$/.test(prev) && /^\([월화수목금토일]\)/.test(t))
}

/**
 * 어절 경계 꺾임으로 이어 볼 수 있는 줄쌍인가 — 새 항목 머리·글머리 기호·식 줄이 아니고, "다. " 로 열지 않고(startsNewItem 은 "…하였⏎다."
 * 때문에 한글 뒤 "다." 를 항목으로 안 보지만, 어절 경계로 꺾였다면 "다." 는 항목 번호다), 앞 줄이 여덟 글자 이상이다
 */
export function softWrapPair(prevText: string, nextText: string): boolean {
  const next = nextText.replace(MARKUP, "").trimStart(), prev = prevText.replace(MARKUP, "").trim()
  // 글머리 기호·더하기·등호로 여는 줄은 새 항목·식, 수식($…$)이 든 줄쌍은 식 조각(분수 위아래 줄), 앞 줄이 여덟 글자 안 되면 좁은 머리 칸에서 끊어 쓴 낱말("주요⏎경력")일 수 있다
  // 문장 중간에서 꺾여 "제31조제1항…" 으로 여는 줄은 조문 인용이다 — 조 제목 "제3조(목적)" 은 새 조항
  const lawRef = /^제\d+(?:조(?:의\d+)?|항|호)(?!\s*\()/.test(next) && !SENTENCE_END.test(prev)
  return (lawRef || !startsNewItem(prevText, nextText)) && !/^다\.\s/.test(next) && !/^[ㆍ·•∙․○●◦◎□■▪▫◆◇◈▸▹►▻▶▷❍❏❑✓✔➢➤☞※*\-–—+＋=]/.test(next) && !/\$/.test(next + prev) && [...prev].length >= 8
}

/**
 * 꺾인 자리의 이음 — "" (어절 중간, 붙임) | " " (어절 경계). prevText 는 꺾인 줄, nextText 는 이어지는 줄.
 * 판정 순서와 근거는 머리 주석. 어휘 사전이 없으면(단독 호출) 형태 규칙만 쓴다.
 * unspaced: 줄 끝 공백 글리프를 찍는 쪽에서 이 줄은 공백 없이 끝났다(markTrailingSpaceGlyphs). 다른 근거가 하나도 없을 때만 한글끼리 붙인다
 */
export function wrapJoiner(prevText: string, nextText: string, lex?: WrapLexicon, heads = true, unspaced = false): "" | " " {
  const prev = prevText.replace(MARKUP, "").trimEnd(), next = nextText.replace(MARKUP, "").trimStart()
  const a = prev[prev.length - 1], b = next[0]
  if (!a || !b || /[,;:!?]/.test(a) || (DATE_DAY_END.test(prev) && b !== "(")) return " "
  // 날짜 뒤 요일 괄호는 붙여 쓴다 ("7월 28일⏎(목)부터")
  if (/\d일$/.test(prev) && /^\([월화수목금토일]\)/.test(next)) return ""
  // 중·일문은 띄어쓰기가 없다 — 한글 없는 두 줄의 한자·가나·전각 문장부호끼리 꺾임은 붙인다(kpipa 계약서 중문 "代⏎理中介商")
  if (unspacedCjkBoundary(prev, next)) return ""
  // 앞 줄 끝 어절 — 뒤에서 공백까지 거꾸로 (칸에서 이어 붙인 긴 글에 /\S+$/ 를 돌리면 어절 길이 제곱이 든다)
  let s = prev.length
  while (s > 0 && !/\s/.test(prev[s - 1])) s--
  const left = prev.slice(s), right = next.match(/^\S+/)![0]
  // 수 가운데서 꺾인 줄 — 천 단위 묶음이 모자란 "1,2⏎96억" 과 괄호 안 소수 "(23.⏎7개월)"·날짜 "(4.1⏎6.~5.16.)" 은 한 수다(글자 단위 줄 나눔 보도자료)
  const group = left.match(/\d,(\d{1,2})$/)
  if (group && new RegExp(`^\\d{${3 - group[1].length}}(?!\\d)`).test(right)) return ""
  if (/\(\d+\.\d*$/.test(left) && /^\d/.test(right) && !/^\d+\.$/.test(right)) return ""
  // 온전한 금액 뒤 부호 붙은 금액 줄은 따로 선 수다: 문서 안 번호 "120-7000" 의 "0-7" 증거로 "15,000" / "-1,196" 이 "15,000-1,196" 이 됐다(문화재청
  // 예산서 4쪽). 번호 조각("02-120" / "-7000")은 앞 어절이 금액 꼴이 아니라 걸리지 않는다
  if (/^[-−△▲▽+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(left) && /^[-−△▲▽+]\d[\d,]*(?:\.\d+)?%?$/.test(next.trimEnd())) return " "
  // 네 자리 연도가 갈린 줄 — "20⏎25년까지"(공공재정 부정수급 보도자료)
  const yearHead = left.match(/(?:^|[^\d])((?:19|20)\d{0,1})$/), yearTail = right.match(/^(\d{1,2})년/)
  if (yearHead && yearTail && yearHead[1].length + yearTail[1].length === 4) return ""
  if (particleContinues(left, right)) return ""
  // 연결 어미·조사로 끝난 줄 끝 어절("…마련하고", "…기관으로")은 온전한 어절이다. 다음 줄이 두 음절 넘는 한글 덩이로 열 때만("으로⏎서" 처럼 갈린 조사는 뺀다). -여 뒤 보조 용언 지다("취하여⏎진다면")도 뺀다
  if (CLAUSE_END.test(left) && /^[가-힣]{2}/.test(right) && !(/여$/.test(left) && /^[지진져졌질]/.test(right))) return " "
  // 다음 줄이 문서 줄 안에 홀로 선 적 없는 한 음절 조각인가 (아래 한 음절 조각 판정)
  const r1 = right.replace(/[.,)」』’”]+$/, "")
  const lone = !!lex && /[가-힣]$/.test(left) && /^[가-힣]$/.test(r1) && !STANDALONE_SYLLABLE.test(r1) && !lex.isWord(r1) && !lex.isWord(right)
  // 받침으로만 가린 조사 꼴(이·과·가·와)로 끝난 어절은 낱말 끝 음절일 때도 많다 — 결재란 부서명 칸 "데이터전략과⏎장", "추가⏎분".
  // 그 뒤 한 음절 조각은 조사 뒤 새 어절이 아니라 꺾인 조각으로 본다
  if (endsAsWord(left) && !(lone && /[이과가와]$/.test(left))) return " "
  // Latin line-end hyphens can be typesetting breaks. Preserve the token boundary
  // unless an intact hyphenated compound is attested within this document.
  // Korean prose wraps Latin terms at their real hyphens; retain that policy.
  if (/[A-Za-z]-$/.test(left) && /^[A-Za-z]/.test(right) && !/[가-힣]/.test(prev + next)) {
    return lex?.joinedWord(left, right.replace(/[.,;:!?)]*$/, "")) ? "" : " "
  }
  // 가운뎃점·붙임표로 끝난 줄은 이어진 낱말 (소방·⏎가스, 생산-가공⏎-유통 — 줄 끝 "·" 105/109 붙음). 가운뎃점을 겹쳐 쓴 말줄임("주의···⏎관세청")은 뺀다.
  // 반각 가운뎃점 "･"(U+FF65)·한 점 리더 "․"(U+2024)도 가운뎃점으로 쓴다("공연･전시･영화･⏎도서", "국민건강보험공단․⏎국세청" — 보도자료 14곳)
  if (/[·ㆍ‧･․-]/.test(a) && !/[·ㆍ‧･․…]{2}$/.test(prev) && /[가-힣A-Za-z0-9]/.test(b)) return ""
  // 거꾸로 본문 다음 줄이 가운뎃점·붙임표로 바로 낱말을 이으면("해결⏎‧대응이", "‘생산-가공⏎-유통’") 한 어절이다 — 띄어 쓴 글머리 "- 항목" 은
  // 아니고, 칸 글(heads=false)은 붙여 쓴 글머리("·취수원이 달라질 때마다⏎·수질변화시")가 흔해 뺀다
  if (heads && /[가-힣A-Za-z0-9]/.test(a) && /^[·ㆍ‧･․-][가-힣A-Za-z0-9]/.test(next)) return ""
  // 영어 낱말은 한컴 영문 줄나눔 기본(단어)이라 줄에서 잘리지 않는다 — 한 글자 증거(data 의 "a|t")가 속이지 않게 먼저.
  // 숫자끼리도 한 글자 증거는 숫자 안 이웃(2026 의 "0|2")이라 믿지 않는다(11:00⏎2026. 9. 2)
  if ((/[A-Za-z]/.test(a) && /[A-Za-z]/.test(b)) || (/\d/.test(a) && /\d/.test(b))) return " "
  // 조문 번호 "제⏎41조" — 앞 줄이 홀로 선 "제" 로 끝나면 번호와 한 어절이다
  if (/(?:^|[^가-힣])제$/.test(left) && /^\d+(?:조|항|호|목|장|절|편|관)/.test(right)) return ""
  // 조문 인용 사이 "제42조⏎제1항" — 문서가 줄 안에서 인용을 붙여 쓰는지 띄워 쓰는지 따른다(행정업무운영 편람 "제42조제1항")
  const cite = left.match(/제\d+(조|항|호)(?:의\d+)?$/)
  if (cite && /^제\d+(?:항|호|목)/.test(right)) {
    const joins = lex?.citationJoins(cite[1])
    if (joins != null) return joins ? "" : " "
  }
  // 본문에서 한글 낱말 뒤 여는 괄호로 꺾인 줄 — 문서가 줄 안에서 "공동주택(아파트)" 처럼 붙여 쓰면 붙이고 띄워 쓰면 띄운다(보도자료 67문서 83곳이
  // "공동주택 (아파트)"). 서술 끝(-다·-함 …)·조사로 끝난 어절 뒤 괄호는 따로 선 덧말이라 그대로 둔다. 칸 글(heads=false)은 빼다 —
  // 머리 칸 "키⏎(cm)"·"2025년⏎(1~7월)" 은 원문도 따로 선 줄이다
  // 다음 줄 전체가 괄호 하나인 줄바꿈(제목 "…카드 ⏎ (유학국 도착신고서)")·띄어 쓴 괄호 이름표("제공 ⏎ (성장 유형) 미취업…")·줄 안에서
  // 띄어 쓴 그 두 어절("강력탈취 (상쾌한향-에이)" — 표 칸에 넷)은 원문도 띄운다
  if (heads && b === "(" && /[가-힣]$/.test(left) && !endsAsWord(left) && !/(?:함|음|됨|임|다)$/.test(left) &&
    !/^\([^()]*\)\s*$/.test(next) && !/^\([^()]*\s[^()]*\)\s/.test(next) && !lex?.spacedPair(left, right)) {
    const joins = lex?.parenJoins()
    if (joins != null) return joins ? "" : " "
  }
  const ev = lex?.evidence(left, right)
  // 글자 쌍 띄움 증거보다 법령 사전이 낫다. 한 문서 안에서 같은 복합어를 섞어 쓰는 일이 많다(PDF 글 744쌍 15문서 오름·3문서 내림)
  if (ev === " " && heads && dictJoins(left, right)) return ""
  if (ev != null) return ev
  // 이어 붙인 꼴이 문서 줄 안에 한 어절로 나왔고 두 조각을 띄어 쓴 이웃 어절로는 나온 적 없으면 붙인다 — 글자 쌍 증거가 갈리는(한 문서에
  // "개인정보 처리"·"개인정보처리자" 가 섞인) 명사+명사 꺾임을 어절 통째로 가른다("개인정보⏎처리자가" → 문서 안 "개인정보처리자가").
  // hwpx↔pdf 752쌍 꺾임 자리(문서 전체 어휘로 모의, 판정 없던 자리만): 맞게 붙임 +208·잘못 붙임 +21. 띄어 쓴 이웃 어절 거부권이 없으면
  // +246·+78 이다(한 문서 안에서 "배달 종사자"·"배달종사자" 를 섞어 쓴 곳)
  if (lex && /[가-힣A-Za-z0-9]$/.test(left) && /^[가-힣A-Za-z0-9]/.test(right) && (lex.joinedWord(left, right.replace(/[.,)」』’”;:]+$/, "")) || (heads && (lex.joinedStem(left, right) || lex.joinedTail(left, right))))) return ""
  if (/\d$/.test(left) && COUNTER.test(right)) return ""
  // 한 음절 조각 — 문서 줄 안에서 홀로 선 어절로 나온 적 없으면 꺾인 조각이다 ("살⏎펴보고", "공상공무⏎원";
  // 앞 조각 한 음절 붙음 0.53 → 이 검사로 "등·및·한·그" 를 거른다). 둘 다 한 음절이면 붙인다(79/91)
  if (lex && /^[가-힣]$/.test(left) && /^[가-힣]/.test(right) && !STANDALONE_SYLLABLE.test(left)
    && ([...right].length === 1 || !lex.isWord(left))) return ""
  if (lone) return ""
  // 앞 조각 한글 꼬리 + 뒤 조각 첫 두 음절이 문서 줄 안 어절의 머리로 나오고("개⏎최하고" ← "개최하여"), 그 꼬리 뒤에 뒤 조각 첫 음절로
  // 시작하는 어절을 줄 안에서 띄어 쓴 적이 없으면 붙인다. 증거 없는 꺾임을 띄우던 기본값이 보도자료 99쌍에서 22% 틀렸다(낱말 가운데 꺾임).
  // 첫 음절만 보면 다른 복합어가 증거가 됐다("처리⏎방안" ← "처리방법"). 칸 글은 빼고(heads=false) — 세로 이름표 "학⏎위⏎기⏎준" 은 원문도 한 자씩이다
  if (lex && heads) {
    const tail = left.match(/[가-힣]+$/)?.[0], run = right.match(/^[가-힣]+/)?.[0]
    if (tail && run && !STANDALONE_SYLLABLE.test(tail) && lex.startsWord(tail + run.slice(0, 2)) && !lex.spacedHead(tail, run[0])) return ""
    // 다음 줄이 그 어절 안에서 닫히는 짧은 괄호로 열면 앞 낱말의 풀이다("누리집⏎(safetyreport.go.kr)이나", "전자공시시스템⏎(DART)에") —
    // 두 음절 넘는 한글 낱말 뒤에 붙여 쓴다. 한 음절("등⏎(국회의원)")·조사·서술 끝(-함·-다 …) 뒤, 단위만 든 괄호("이삭비율⏎(%)"),
    // 어절 밖으로 이어지는 긴 덧말("건축공사⏎(추정가격 …")은 원문도 띄운 곳이 섞인다
    if (/[가-힣]{2}$/.test(left) && /^\([^()\s]*\)/.test(right) && !endsAsWord(left) && !/(?:함|음|됨|임|다)$/.test(left) &&
      !BARE_UNIT_PAREN.test(right) && !/^\(\d/.test(right)) return ""
  }
  // 문서 안 증거가 없는 명사+명사 꺾임("행정⏎처분을", "방송⏎사업자"). 법령 본문에서 붙여 쓴 낱말 사전(wrap-dict-data.ts)에 두 조각을 이은
  // 어절이 있으면 붙인다. 앞 조각은 줄 끝 어절 전체, 뒤 조각은 다음 줄 첫 어절 전체(끝 조사는 떼고도 본다)여야 한다. 앞부분만 맞추면
  // 사전의 조사 붙은 꼴("증가가")이 다음 낱말 머리("가계대출")를 먹었다. PDF 글 744쌍 띄어쓰기 F1 0.99163 → 0.99198(법률 1,720개, 137문서 오름·8문서 내림)
  // → 0.99211(시행령·부령 3,518개 더함, 54문서 오름·8문서 내림) → 0.99240(행정규칙 22,744개 더함, 68문서 오름·8문서 내림). 내린 곳은 "인명구조"·"선박안전"처럼 붙여도 띄어도 맞는 복합 명사를 원문이 띄운 곳.
  // 칸 글(heads=false)은 세로 이름표가 있어 뺀다
  if (heads && dictJoins(left, right)) return ""
  // 근거가 없는 자리: 줄 끝 공백을 찍는 쪽에서 공백 없이 꺾인 한글 줄은 어절 가운데다("시장상⏎인회"). 받침 뒤 "이"·연결 어미처럼 형태 근거가
  // 있는 자리는 위에서 이미 띄웠다. 한글 줄나눔이 "글자"인 문단은 빈칸에서 꺾여도 공백 글리프가 빠지기도 해 근거를 이기지 못한다
  // 홀로 서는 음절("및⏎국가통계포털")과 어절을 끝내는 연결 어미·조사("…하도록⏎최선을", "…하면서도⏎본국의")는 공백이 없어도 띄운다
  if (unspaced && /[가-힣]$/.test(left) && /^[가-힣]/.test(right) && !STANDALONE_SYLLABLE.test(left) && !WORD_FINAL_TAIL.test(left)) return ""
  return " "
}
/** 어절을 끝내는 연결 어미·조사 (줄 끝 공백 없음보다 앞선다) */
const WORD_FINAL_TAIL = /[가-힣](?:도록|면서도?|지만|거나|부터|까지|처럼|보다)$/
/** 어절 줄기 — 머리 따옴표·괄호 뒤 한글 덩이에서 끝 조사를 뗀 꼴(두 음절 넘게 남을 때만). "국제에너지기구(IEA)는" → 국제에너지기구, "휴머노이드를" → 휴머노이드 */
function stemOf(token: string): string {
  const run = token.match(/^[「『‘“"'(]*([가-힣]+)/)?.[1] ?? ""
  const st = run.replace(DICT_PARTICLE, "")
  return st.length >= 2 ? st : run
}
/** wrap-dict-data 의 끝 조사 목록과 같다 (scripts/build-wrap-dict.mjs) */
const DICT_PARTICLE = /(?:에서는|에서도|에서의|으로서|으로써|으로는|으로도|에게는|에게|에서|에는|에도|으로|까지|부터|이다|이며|이고|이나|과의|와의|의|을|를|이|가|은|는|에|로|과|와|도|만)$/
/** 첫 글자마다 그 글자로 여는 낱말들 — 21만 낱말을 다 풀지 않고 물은 묶음만 푼다 */
const DICT = new Map<string, Set<string>>()
function dictJoins(left: string, right: string): boolean {
  const tail = left.match(/[가-힣]+$/)?.[0], run = right.match(/^[가-힣]+/)?.[0]
  if (!tail || !run) return false
  // 앞 조각은 한글뿐이거나, 끝 한글 덩이 앞이 가운뎃점·닫는 괄호·영숫자("산업·에너지⏎정책", "AI기본⏎법을")
  const lead = left.replace(/^[(\[「『‘“"']+/, ""), head = lead.slice(0, lead.length - tail.length)
  if (head && !/[·ㆍ‧･)」』’”A-Za-z0-9]$/.test(head)) return false
  // 뒤 조각은 한글 덩이 + 끝 문장부호, 또는 한글 덩이 바로 뒤 괄호 덧말("에너지기구(IEA)는")·가운뎃점·빗금("정책·제도")
  if (run.length !== right.replace(/[.,)」』’”;:]+$/, "").length && !/^[(·ㆍ‧･/]$/.test(right[run.length])) return false
  const stem = run.replace(DICT_PARTICLE, "")
  return inDict(tail + run) || (stem.length > 0 && stem !== run && inDict(tail + stem))
}
/**
 * 앞머리 압축: 낱말마다 앞 낱말과 같은 앞머리 길이(숫자 한 자리) + 나머지 (scripts/build-wrap-dict.mjs). 가나다순이라 첫 글자가 같은
 * 낱말은 "0" 다음에서 시작해 다음 "0" 앞에서 끝난다
 */
export function inDict(word: string): boolean {
  let words = DICT.get(word[0])
  if (!words) {
    DICT.set(word[0], words = new Set())
    const from = WRAP_DICT_PACKED.indexOf("0" + word[0]), end = WRAP_DICT_PACKED.indexOf("0", from + 1)
    let prev = ""
    if (from >= 0) for (const [, same, rest] of WRAP_DICT_PACKED.slice(from, end < 0 ? undefined : end).matchAll(/(\d)(\D*)/g)) words.add(prev = prev.slice(0, +same) + rest)
  }
  return words.has(word)
}
/** 단위·약어만 든 괄호 ("(%)", "(천원)", "(GMP)") */
const BARE_UNIT_PAREN = /^\((?:%|‰|[가-힣]{1,3}|[A-Za-z]{1,5}|[A-Za-z]+\/[A-Za-z]+)\)[.,]?$/

/** 문단 블록의 끝줄 기하 — 쪽 넘김 꺾임 판정용 (page-blocks 가 본문 줄을 문단으로 묶을 때 남긴다, 공개 IR 에 안 나감).
 *  키는 블록의 bbox 객체 — 목록 감지(detectListBlocks)가 블록을 {...block} 으로 새로 만들어도 bbox 는 그대로 넘어간다 */
export const PARA_LAST_LINE = new WeakMap<BoundingBox, { right: number; width: number; fontSize: number; spaceAfter?: boolean }>()
/** 문단 블록의 첫 줄 왼끝 — 쪽 넘김 잇기가 다음 쪽 첫 줄 들여쓰기를 볼 때 (키는 PARA_LAST_LINE 과 같다) */
export const PARA_FIRST_LEFT = new WeakMap<BoundingBox, number>()

/** 쪽 번호로 끝나는 목차·슬라이드 바닥 줄 — "2.3. 회의록의 구성 \t 7"·"…………… 53"·"·· 167"·"\t13/39" */
const PAGE_REF_TAIL = /(?:\t|…|·{2}|\.{3})\s*\d{1,4}(?:\s*\/\s*\d{1,4})?\s*$/
/** 쪽 머리에서 새 항목·제목을 여는 기호 — ITEM_HEAD 밖: 사용자 정의 영역 글머리(U+F000 등, 글꼴 기호), 자모 "ㅇ ", 꺾쇠·대괄호 제목
 *  "< … >"·"[1]"·"[그림 Ⅱ-78]"·"〔서식 4-1〕", 사각·딩뱃 기호 "▮"·"▣"·"❐", 제어 문자. 쪽 넘김 잇기에만 쓴다 — 같은 쪽 줄 잇기는
 *  줄 간격 근거가 따로 있다. PDF 코퍼스(98문서) 쪽 넘김 잇기 138곳 가운데 이 기호로 여는 30곳이 모두 새 항목·제목이었다 */
const PAGE_HEAD_MARK = /^(?:[\u0000-\u001f\u2065\u1fff\ue000-\uf8ff\u25a0-\u25ff\u2750-\u275f<〈《〔\[]|ㅇ\s)/
/** 쪽 머리의 새 항목 — ITEM_HEAD 밖: 짧은 머리 + 탭인 용어·설명 행("N\t- 앞쪽에서 …"), 점으로 여는 조항 번호(".13 사용되는 …") */
const PAGE_ITEM_HEAD = /^(?:\S{1,4}\t|\.\d{1,3}\s)/
/** 문장 끝 — 마침표·물음표·느낌표 뒤 닫는 따옴표·괄호까지 ("격려했다." "전했다.”") */
const SENTENCE_END = /[.?!。][”"’」』)]?$/
/** 짧은 제목꼴 — 한 줄 40자 이하, 문장 끝이 아님 ("세부 행사 일정"·"위치도"·"행정정보 데이터세트 폐기") */
const titleLike = (text: string): boolean => {
  const t = text.replace(MARKUP, "").trim()
  return !t.includes("\n") && [...t].length <= 40 && !SENTENCE_END.test(t)
}
/** 쪽 넘김 잇기로 이은 문단의 쪽 경계 (#136). own 은 앞 쪽 몫의 글, joiner 는 그 뒤 이음자, tail 은 뒤 쪽 블록(글은 그 쪽 몫만 든다),
 *  next 는 뒤 쪽 블록이 다시 다음 쪽과 이어진 경계다. 쪽마다 이은 글 전체를 들면 메모리가 쪽 수의 제곱으로 는다(1,500쪽에 2.4GB) */
interface PageJoin { own: string; joiner: string; tail: IRBlock; next?: PageJoin }
/** 키는 이은 블록의 bbox(PARA_LAST_LINE 과 같은 이유) */
const PAGE_BREAK_JOINS = new WeakMap<BoundingBox, PageJoin>()
/** 이은 뒤 글에서 판정에 쓰는 앞머리 길이. 첫 어절과 40자 제목꼴만 보므로 넉넉하다 */
const JOIN_HEAD_CHARS = 2000

/**
 * 쪽 넘김 꺾임 잇기 — 쪽 끝 문단의 끝줄이 그 쪽 본문 오른끝까지 차 있고 다음 쪽 첫 블록이 같은 글자 크기의 이어지는 문단이면
 * 한 문단으로 (…보여준다. 아이 ⏎ [다음 쪽] 들은 인공지능…). 머리말·꼬리말을 지운 뒤라 두 블록이 배열에서 이웃하면 쪽 끝과 쪽 머리다.
 * 쪽 본문 오른끝은 그 쪽 문단 블록 오른끝의 최댓값. 이은 문단은 앞 쪽 소속으로 남는다 (제자리 수정) —
 * 쪽별 마크다운은 splitPageBreakWraps 로 다시 갈라 뒤 쪽 몫을 뒤 쪽에 둔다
 */
export function joinPageBreakWraps(blocks: IRBlock[], lex?: WrapLexicon, running?: ReadonlyMap<IRBlock, unknown>): void {
  const pageRight = new Map<number, number>()
  for (const b of blocks) {
    if (b.type !== "paragraph" || !b.bbox || !b.pageNumber) continue
    pageRight.set(b.pageNumber, Math.max(pageRight.get(b.pageNumber) ?? -Infinity, b.bbox.x + b.bbox.width))
  }
  const pageLeft = new Map<number, number>()
  for (const b of blocks) {
    if (b.type !== "paragraph" || !b.bbox || !b.pageNumber) continue
    pageLeft.set(b.pageNumber, Math.min(pageLeft.get(b.pageNumber) ?? Infinity, b.bbox.x))
  }
  // 뒤에서부터 이으므로 글은 다 정한 뒤 한 번에 붙인다. 그때까지 블록의 글은 제 쪽 몫이다
  const joins = new Map<IRBlock, PageJoin>()
  const headText = (b: IRBlock): string => {
    let t = b.text ?? ""
    for (let j = joins.get(b); j && t.length < JOIN_HEAD_CHARS; j = j.next) t += j.joiner + j.tail.text
    return t
  }
  for (let i = blocks.length - 1; i > 0; i--) {
    // 앞 쪽 끝 문단과 다음 쪽 첫 문단 사이에 그 쪽 바닥 각주(번호로 여는 작은 글자 문단)가 끼면 건너뛰어 잇는다 — 각주는 이은 문단 뒤에 남는다
    // (일문 계약서 "…別途規定するものと" ⏎ [각주 1 この契約書のモデルは…] ⏎ "する。")
    const b = blocks[i], next = headText(b)
    const note = i >= 2 && footnoteBetween(blocks[i - 2], blocks[i - 1], b, next, lex) ? blocks[i - 1] : null
    const a = note ? blocks[i - 2] : blocks[i - 1]
    if (!a.pageNumber || b.pageNumber !== a.pageNumber + 1 || !a.text || !b.text) continue
    // 남긴 머리글·바닥글은 본문과도, 이웃 쪽의 바닥글·머리글과도 한 문단이 아니다 (#500)
    if (running?.has(a) || running?.has(b)) continue
    if ((a.type !== "paragraph" && a.type !== "list") || b.type !== "paragraph") continue
    const last = a.bbox && PARA_LAST_LINE.get(a.bbox), fs = last ? last.fontSize : 0
    // 중·일문은 줄 끝 문장부호를 판 밖으로 한 자 매달아(，。、) 쪽 오른끝이 그만큼 늘어 있다 — 한글 없는 중·일문 끝줄은 1em 더 봐 준다
    // (중문 계약서 쪽 끝 "…规定款项的银" 523pt ↔ 매단 "，" 줄 534pt)
    const hang = !/[가-힣]/.test(a.text) && CJK.test(a.text.replace(MARKUP, "").trimEnd().slice(-1)) ? fs : 0
    if (!last || fs <= 0 || (pageRight.get(a.pageNumber) ?? Infinity) - last.right >= BODY_FULL_TOL * fs + hang) continue
    if (last.width < BODY_MIN_WIDTH_EM * fs || Math.abs((b.style?.fontSize ?? 0) - fs) > 0.15 * fs) continue
    // 쪽 사이에는 줄 간격 근거가 없다 — HWPX 쌍 대조(한컴 PDF 쌍의 잇기 후보 325곳, 원문 문단 경계와 비교)로 정한 가드:
    // · 목차 줄·항목 기호·용어 행·조항 번호로 여는 블록은 새 줄. 단 앞 문단 안에 같은 사각 기호가 이미 있으면 문장 속 나열이 이어진 것
    //   ("…주요 내용은 ▲ 가계조사 … 구축 ⏎ ▲빈곤선 설정 …")
    // · 앞 쪽 문단이 문장으로 끝나고 다음 쪽 첫 줄이 들여 시작하면 새 문단: 문장 끝 26곳 중 들여쓴 20곳은 원문 경계 19, 왼끝에서
    //   시작한 4곳은 같은 문단 3
    // · 글자 크기(정수 반올림)가 다른 짧은 제목꼴 블록은 제목·캡션. 크기만 다른 블록 34곳 중 같은 문단 24(긴 본문 — 쪽마다 반올림
    //   크기가 13·12 로 흔들리는 문서)라 크기만으로는 가르지 않는다
    const bt = next.replace(MARKUP, "")
    if (startsNewItem(a.text, next) || PAGE_REF_TAIL.test(a.text) || PAGE_ITEM_HEAD.test(bt)) continue
    if (PAGE_HEAD_MARK.test(bt) && !(/^[\u25a0-\u25ff]/.test(bt) && a.text.includes(bt[0]))) continue
    const firstLeft = b.bbox && PARA_FIRST_LEFT.get(b.bbox)
    const indented = firstLeft === undefined || firstLeft - (pageLeft.get(b.pageNumber!) ?? firstLeft) >= 0.3 * fs
    if (indented && SENTENCE_END.test(a.text.replace(MARKUP, "").trimEnd())) continue
    if (Math.round(b.style?.fontSize ?? 0) !== Math.round(fs) && titleLike(next)) continue
    // 탭으로 칸을 나눈 행("‘상록수’의 별도 정의\t일 년 내내 …") 다음 쪽 첫 줄이 짧은 제목꼴이면 표 같은 목록이 끝나고 새 제목이 선 것이다
    // (lo-pairs DOCX 쌍 3곳). 문장 속 탭 뒤로 문장이 이어지는 옛 문서("…crash로 인해서\tclinet에 … option은 ⏎ 무엇인가?")와 줄 앞 조항
    // 번호 뒤 탭(".2.3\t손상을 입은 후 … 고 ⏎ 가정한다;")은 칸 구분이 아니다
    if (/\t/.test(a.text.slice(a.text.lastIndexOf("\n") + 1).replace(/^\S{1,8}\t/, "")) && titleLike(bt.trim().split("\n")[0])) continue
    // 앞 쪽 끝줄 끝 아이템 뒤에 공백 글리프가 찍혔으면 어절 경계다 — 같은 쪽 줄 잇기(pushLineParagraphs)와 같은 거부 (markTrailingSpaceGlyphs)
    const joined = wrapJoiner(a.text, next, lex, true, last.spaceAfter === false)
    const join: PageJoin = { own: a.text, joiner: joined === "" && last.spaceAfter ? " " : joined, tail: b, next: joins.get(b) }
    joins.delete(b)
    joins.set(a, join)
    PAGE_BREAK_JOINS.set(a.bbox!, join)
    const bl = b.bbox && PARA_LAST_LINE.get(b.bbox)
    if (bl) PARA_LAST_LINE.set(a.bbox!, bl)
    else PARA_LAST_LINE.delete(a.bbox!)
    blocks.splice(i, 1)
    // 건너뛴 각주는 b 를 빼고 나면 이은 문단 바로 뒤에 남는다 — 다음 차례는 a 와 그 앞 블록
    if (note) i--
  }
  for (const [b, first] of joins) {
    const parts = [first.own]
    for (let j: PageJoin | undefined = first; j; j = j.next) parts.push(j.joiner, j.tail.text!)
    b.text = parts.join("")
  }
}

/** a(앞 쪽 끝 문단)와 b(다음 쪽 첫 문단, 글 앞머리 next) 사이의 f 가 a 쪽 바닥 각주인가. 같은 쪽·a 보다 아래·더 작은 글자이고 각주 번호("1 "·"*"·"※")로 연다 */
function footnoteBetween(a: IRBlock, f: IRBlock, b: IRBlock, next: string, lex?: WrapLexicon): boolean {
  if (f.type !== "paragraph" || !f.text || !a.pageNumber || f.pageNumber !== a.pageNumber || b.pageNumber !== a.pageNumber + 1) return false
  const afs = a.style?.fontSize ?? 0, ffs = f.style?.fontSize ?? 0
  if (!afs || !ffs || ffs > afs * 0.95 || !a.bbox || !f.bbox || f.bbox.y + f.bbox.height > a.bbox.y + 1) return false
  // 한글 없는 중·일문 문단이 문장 중간에서 끊겼을 때 — 한국 보도자료는 문단 끝에 "(9.17. 기준)" 같은 덧말을 달아 문장 끝 판정을 빠져나가고,
  // 그 뒤 각주("* WHO 공식 홈페이지…")를 건너뛰면 다음 쪽 새 문단까지 이어 붙였다. 한글 문단은 한글 어절 가운데서 끊겼을 때만
  // (선박 안전 코드 "…다음의 사항에 대하여 고속" ⏎ [각주 58) …] ⏎ "선 운항지침서에 …")
  const at = a.text?.replace(MARKUP, "").trimEnd() ?? ""
  if (SENTENCE_END.test(at) || !/^(?:\d{1,2}\)?\s|\*|※)/.test(f.text.replace(MARKUP, "").trimStart())) return false
  if (!/[가-힣]/.test(at)) return true
  const bt = next.replace(MARKUP, "").trimStart()
  return /[가-힣]$/.test(at) && /^[가-힣]/.test(bt) && wrapJoiner(at, bt, lex) === ""
}

/**
 * 쪽별 사영용 블록 — 쪽 넘김 잇기로 이은 문단을 이음 자리에서 다시 쪽마다 가른다 (#136). 쪽 본문이 통째로 한 문단 블록이면 잇기가 뒤 쪽
 * 글 전체를 앞 쪽으로 가져가 그 쪽 항목이 비거나 빠졌다. 문서 블록·마크다운은 이은 그대로 두고 새 배열만 낸다. 이음 뒤 단계(각주 넣기 등)가
 * 앞 글을 바꿔 경계를 못 찾으면 거기서부터는 가르지 않는다.
 * 부모와 다른 쪽의 하위 블록은 그 자리부터 부모(가른 뒤 쪽 조각) 뒤로 꺼내 쪽마다 "이어진 목록" 하나로 묶는다. 쪽 끝 목록 항목 아래로 다음 쪽
 * 항목이 중첩되면(목록 감지는 쪽을 가리지 않는다) 다음 쪽 글이 부모가 있는 앞 쪽에 실렸다. 이어진 목록은 하위 항목을 문서 마크다운과 같은 꼴로 낸다
 */
export function splitPageBreakWraps(blocks: IRBlock[]): IRBlock[] {
  return blocks.flatMap(b => {
    const kids = b.children ?? []
    const cut = b.pageNumber === undefined ? -1 : kids.findIndex(c => c.pageNumber !== undefined && c.pageNumber !== b.pageNumber)
    if (cut < 0) return splitPageBreakWrap(b)
    const out = splitPageBreakWrap({ ...b, children: kids.slice(0, cut) })
    let run: IRBlock | undefined
    for (const c of kids.slice(cut)) {
      if (!run || (c.pageNumber !== undefined && c.pageNumber !== run.pageNumber)) {
        run = { type: "list", listType: b.listType, text: b.text, pageNumber: c.pageNumber, children: [] }
        markContinuedList(run)
        out.push(run)
      }
      run.children!.push(c)
    }
    return out
  })
}

function splitPageBreakWrap(b: IRBlock): IRBlock[] {
  const text = b.text
  if (!b.bbox || !text) return [b]
  const out: IRBlock[] = []
  let from = 0, cur = b, joiner = ""
  for (let j = PAGE_BREAK_JOINS.get(b.bbox); j; j = j.next) {
    if (!text.startsWith(joiner + j.own, from)) break
    from += joiner.length
    out.push({ ...cur, text: text.slice(from, from += j.own.length) })
    joiner = j.joiner
    cur = j.tail
  }
  if (!out.length) return [b]
  out.push({ ...cur, text: text.slice(from + joiner.length) })
  return out
}

/** 본문 줄 기하 — 꺾임 판정 입력 (y 는 기준선, PDF 좌표라 아래 줄이 작다) */
export interface WrapLine {
  text: string; left: number; right: number; y: number; fontSize: number
  /** 따로 찍힌 목록 번호·글머리("1." | "Place …") 뒤 글이 시작하는 x — 내어 쓴 다음 줄이 서는 자리 */
  hang?: number
  /** 줄 첫 글의 크기와 줄에 든 글의 크기들 — 크기가 섞인 줄은 fontSize(글자가 가장 많은 크기)와 다르다 */
  startSize?: number; sizes?: number[]
}

/** 여백 밖에 매달리는 줄 끝 전각 구두점 */
const HANGING = /[，。、：；！？）」』】〕》〉．]\s*$/
/** 다단계 번호 머리 — "5.1 채취용기", "7.1.1.2 장기 가동중단" (공백까지 있어야 "1.5L"·"3.5kg" 과 갈린다) */
const MULTI_LEVEL_NUMBER = /^\d{1,2}(?:\.\d{1,3})+\.?\s/
/** 본문 줄에서만 보는 번호 머리 — "1-2. 기술 자문", ".1 적용 범위" (765쌍의 927곳 모두 새 문단). 나열("표 2.1⏎.2 및 …")의 뒷수는 아니다 */
const DASH_NUMBER = /^(?:\d{1,2}-\d{1,2}\.\s|\.\d{1,3}\s(?!(?:및|또는|내지|부터|까지)\s))/
/** 괄호 한 쌍으로 여는 제목("< 발주자별 건설계약액 >", "<예시> 붙임 1. …"). 765쌍에서 괄호가 줄 전체인 182곳과 문장이 끝난 줄 뒤 36곳은 모두
 *  새 문단이고, 그 밖의 175곳에는 이어진 줄이 15곳 있다. 연혁 "<개정 2008. 9. 8>"·"<변경 2012. 12. 7.>"·배점 "[3점]" 은 앞 글에 딸린다
 *  ("<변경 전>"·"<변경 1안>"·"<변경 2024. 3. 5.> 지원 한도" 는 제목이라 변경은 닫는 괄호까지 날짜만 든 줄일 때만이다) */
const BOXED_TITLE = /^(?!<(?:(?:개정|신설|삭제)[\s\d]|변경\s?\d{4}\.\s?\d{1,2}\.[\d.,\s]*>$)|\[\d+점\])(?:<[^<>]+>|\[[^\[\]]+\]|【[^【】]+】|〈[^〈〉]+〉|《[^《》]+》)/
/** 삭제된 조 뒤로 넘어간 날짜뿐인 연혁("제63조(…) 삭제" ⏎ "<2000. 3. 2.>"). 표 위 기준일 "<2024. 12. 31.>" 과 글 모양이 같아 앞 줄이 "제N조(제목) 삭제" 일 때만 앞 글에 딸린다
 *  (제목 괄호는 한 쌍만 — "제3조(…)에 따라 … 서류(사본 포함) 삭제" 는 본문이다) */
const DELETED_ARTICLE = /^\s*제\d+조(?:의\d+)?\s*(?:\((?:[^()]|\([^()]*\))*\))?\s*삭제$/
const DELETED_DATE = /^<\d{4}\.\s?\d{1,2}\.\s?\d{1,2}\.?>$/
/** 괄호 제목 뒤에 조사가 와 문장이 되는 줄 — "<표 3>은 …", "[사례2]를 살펴보면" */
const TITLE_PARTICLE = /^\s?(?:은|는|이|가|을|를|에|의|와|과|로|으로)\s/
/** "이름표 : 값" 줄("참여 기관 : …", "주: …"). "이루어진다 : …" 와 명령 이름 "명령 중 :set" 은 문장 가운데다 */
const LABEL_LINE = /^[-–·∙ㆍ*]?\s?[가-힣](?:[가-힣 ·]{0,10}[가-힣])?(?<!다)(?:[:：]|\s+[:：]\s)\s*[^\s<]/
/** 다음 줄로 이어질 수밖에 없는 끝 — "…확산을 위한⏎신기술 보급 확대 : 327억원", "글자 크기 10pt/⏎줄 간격 : 160%" */
const LEADS_ON = /(?:을|를|위한|대한|통한|따른|관한|인한|[/／])$/
/** 마지막 따옴표·낫표가 여는 것인가 */
const OPEN_QUOTE = /[‘“'"「『｢][^‘“’”'"「『｢」』｣]*$/
/** 받는 사람 줄("가온시장 귀하") */
const ADDRESSEE_LINE = /^[^.,:：]{2,30}\s?(?:귀하|귀중)$/
/** 차례 줄의 끝 — 탭 뒤 쪽 번호나 짧은 괄호("⇥(쪽 표기)") */
const CONTENTS_TAIL = /\t *(?:\d{1,3}|\([^()]{1,8}\))$/
/** 한 가지 선 문자만 서른 자 넘게 이어진 줄("━━━", "====")은 글을 나누는 선이다. 신구조문대비표의 짧은 "-----" 는 앞 줄에서 이어지는 글이고,
 *  이은 글이 선 하나면 다음 줄로 꺾인 선(잘라 내는 선)이다 */
const RULE_LINE = /^([-=#━─═])\1{29,}$/
/** 점이나 밑줄뿐인 줄: 서명·기입 자리라 그 밑의 괄호 글("(발행당국의 인장 또는 도장)")은 자리 설명이다 */
const BLANK_LINE = /^[.·_]{20,}$/
/** 한글 번호 목록의 둘째 항목 — "나. …" */
const SECOND_ITEM = /^\W{0,3}나\s?[.)]/
/** 찬 줄: 묶음 오른끝에 글자 크기 0.25배 안 — 양쪽 정렬 본문은 꺾인 줄이 오른끝까지 찬다 */
const BODY_FULL_TOL = 0.25
/** 꺾인 줄 최소 폭(글자 크기 배) — 좁은 줄(가운데 정렬 제목·서명란)은 묶음에서 가장 넓어 오른끝에 닿아도 꺾임이 아니다
 *  (폭 150pt 미만 찬 줄의 86~100% 가 문단 경계) */
const BODY_MIN_WIDTH_EM = 12
/** 이어지는 줄 기준선 간격 상한(글자 크기 배) — 줄 간격 160% 본문이 1.6, 문단 사이 띄움은 2 이상 (2 이상의 23~100% 가 문단 경계) */
const BODY_MAX_PITCH_EM = 2
/** 줄 간격 200% 이상인 본문(보도자료 흔함)은 줄 간격 자체가 2em 을 넘는다 — 같은 묶음 다른 줄쌍의 가장 좁은 간격의 이 배 안이면
 *  한 문단의 줄 간격이다(hwpx↔pdf 752쌍: 2em 이상이면서 이 안인 찬 줄 263곳 중 원문 문단 경계 12곳, 붙음 104·띄움 147).
 *  상한은 글자 크기 3.5배 — 그보다 넓은 간격이 이어진 묶음은 표제·서명란 나열이다 */
const BODY_PITCH_REL = 1.05
/** 내어 쓴 목록 항목 글 자리 허용치(pt) */
const HANG_TOL = 1
const BODY_MAX_PITCH_ABS_EM = 3.5
/** 한 줄만 닿은 오른끝과 여러 줄이 닿은 오른끝 사이 거리 상한(글자 크기 배) */
const LONE_RIGHT_EM = 3

/**
 * 묶음 오른끝: 가장 오른쪽 끝에 닿은 줄이 하나뿐이고 그 줄이 묶음 첫 줄이나 끝 줄이며, 이웃 줄과 글자 크기 3.5배 넘게 떨어졌거나 글자 크기가
 * 15% 넘게 달라 이웃과 이어질 수 없는 줄이고, 그보다 글자 크기
 * 3배 안 왼쪽 한 끝(글자 크기 0.25배 안)에 두 줄 이상이 닿았으면 그 끝. 쪽 머리 줄("수업용 소설 해설\t○○○선생")처럼 본문 흐름 밖에
 * 홀로 선 넓은 줄 하나가 묶음에 끼면 그 줄 끝이 오른끝이 되어 본문 찬 줄이 모두 덜 찬 줄로 보였고, 왼쪽 정렬로 잘못 읽어 어절 가운데
 * 꺾임("일이 무⏎엇인가를")을 띄웠다. 홀로 서지 않은 줄은 본문 줄이라 그 끝을 그대로 둔다(한 줄만 오른끝까지 찬 문단이 흔하다)
 */
function sharedRight(lines: WrapLine[], right: number): number {
  const rest = lines.filter(l => right - l.right >= BODY_FULL_TOL * l.fontSize)
  if (lines.length - rest.length !== 1 || rest.length < 2) return right
  const k = lines.findIndex(l => right - l.right < BODY_FULL_TOL * l.fontSize), lone = lines[k]
  const far = (o?: WrapLine) => !o || Math.abs(o.y - lone.y) > BODY_MAX_PITCH_ABS_EM * lone.fontSize || Math.abs(o.fontSize - lone.fontSize) > 0.15 * lone.fontSize
  // 묶음 첫 줄·끝 줄 자리일 때만(쪽 머리·꼬리 줄 꼴). 가운데 낀 작은 글자 줄("* 직업훈련, …" 덧붙임 줄)은 본문 줄 사이 원문 줄바꿈을 가리지 못한다
  if ((k !== 0 && k !== lines.length - 1) || !far(lines[k - 1]) || !far(lines[k + 1])) return right
  let edge = -Infinity
  for (const l of rest) if (l.right > edge) edge = l.right
  const at = rest.filter(l => edge - l.right < BODY_FULL_TOL * l.fontSize)
  return at.length >= 2 && right - edge <= LONE_RIGHT_EM * at[0].fontSize ? edge : right
}

/**
 * 이웃 줄과 양 끝이 같은 줄인가 — 넓은 묶음에 든 좁은 문단은 묶음 오른끝에 못 미쳐도 꺾인 줄끼리 오른끝이 같다. 첫 줄 들여쓰기만큼은
 * 왼끝이 달라도 된다. 글자 수와 어절 수까지 같은 두 줄(시구·명단)은 폭이 우연히 같을 수 있어 근거로 보지 않는다
 */
function sameEdges(a: WrapLine, o?: WrapLine): boolean {
  const shape = (t: string) => `${t.replace(/\s/g, "").length}:${t.trim().split(/\s+/).length}`
  return !!o && Math.abs(o.right - a.right) <= 0.1 * a.fontSize && Math.abs(o.left - a.left) <= 2.5 * a.fontSize && shape(o.text) !== shape(a.text)
}

/** 가까운 줄(앞뒤 30줄) 가운데 이 줄과 오른끝이 같은 줄이 자기를 넣어 넷 이상인가 */
function sharesRight(lines: WrapLine[], i: number): boolean {
  const near = lines.slice(Math.max(0, i - 30), i + 31)
  return near.filter(l => Math.abs(l.right - lines[i].right) <= 0.1 * lines[i].fontSize).length >= 4
}

/** 한 문단의 두 줄이 서는 왼끝인가 — 같은 자리, 글머리로 연 줄의 글 자리(안쪽), 들여 쓴 첫 줄의 문단 왼끝(바깥쪽) */
function sameIndent(a: WrapLine, b: WrapLine): boolean {
  const off = b.left - a.left
  return Math.abs(off) <= 0.3 * a.fontSize || (Math.abs(off) <= 2.5 * a.fontSize && (off > 0) === ITEM_HEAD.test(a.text.trimStart()))
}

/** 닫지 않은 괄호가 있는 글인가 */
function opensBracket(text: string): boolean {
  let depth = 0
  for (const c of text) {
    if ("(（[〔".includes(c)) depth++
    else if (depth && ")）]〕".includes(c)) depth--
  }
  return depth > 0
}

/**
 * 크기가 섞인 줄(줄 크기 = 글자가 가장 많은 크기)이 줄 크기가 다른 다음 줄로 이어지는가 — 괄호 글만 작은 "…, 아시아(00.0억 달러)" ⏎
 * "순이며 …" 는 앞 줄 크기가 괄호 글 크기로 잡힌다. 다음 줄 첫 글이 앞 줄의 큰 글(본문)과 같은 크기이거나 괄호 글 가운데일 때만:
 * 사업 이름 끝의 작은 꼬리표와 크기가 같은 다음 소제목은 다른 문단이다 (글자 크기를 기록한 236쌍: 맞게 이음 126, 잘못 이음 4)
 */
function sizesFlow(a: WrapLine, b: WrapLine): boolean {
  if (!a.sizes?.some(size => Math.abs(b.startSize! - size) <= 0.15 * size)) return false
  const end = a.text.trimEnd(), head = b.text.trimStart()
  return (Math.max(...a.sizes) - b.startSize! <= 1 || opensBracket(end) || /^[(（]/.test(head))
    && !/[:：]$/.test(end) && !(/\t/.test(a.text) && /\t/.test(b.text)) && !/^[▴→]\s/.test(head)
}

/** 용언 줄기로 끝난 글인가 — 받침 ㄴ·ㄶ·ㅄ·ㅆ·ㅌ·ㅍ·ㅎ("…하였⏎다.")이나 "이·니·하·되·크·르" */
function endsInStem(t: string): boolean {
  const c = t.charCodeAt(t.length - 1) - 0xac00
  return c >= 0 && c < 11172 && ([4, 6, 18, 20, 25, 26, 27].includes(c % 28) || /[이니하되크르]$/.test(t))
}

/** 다음 줄이 글 꼴만으로 새 문단인가 — labels·second 는 앞 줄들에 두 글자 이름표 줄·"나." 항목이 있었는지 */
function opensParagraph(end: string, head: string, labels: boolean, second: boolean): boolean {
  const ended = SENTENCE_END.test(end), title = DELETED_ARTICLE.test(end) && DELETED_DATE.test(head) ? null : BOXED_TITLE.exec(head)
  return DASH_NUMBER.test(head) || ADDRESSEE_LINE.test(head) || CONTENTS_TAIL.test(end)
    || ((RULE_LINE.test(end) || RULE_LINE.test(head)) && !RULE_LINE.test(end + head))
    || (BLANK_LINE.test(end) && /^[(（]/.test(head))
    // 문장이 끝난 줄 뒤에서는 뒤에 글이 더 있어도 이름표다("<예시> 붙임 1. …")
    || (!!title && (title[0].length === head.length || (ended && !TITLE_PARTICLE.test(head.slice(title[0].length)))))
    // 문장이 끝난 찬 줄 뒤 다단계 번호 줄도 새 조항 — "…참조할 수 있다." ⏎ "7.3.4 명명법" (KS 표준안)
    || (ended && MULTI_LEVEL_NUMBER.test(head))
    || (LABEL_LINE.test(head) && !LEADS_ON.test(end) && !opensBracket(end) && !OPEN_QUOTE.test(end))
    || (labels && PAREN_LABEL.test(head))
    // "…다⏎다." 로 갈린 문장 끝과 꼴이 같다 — 앞에 "나." 항목이 있고 앞 글이 용언 줄기가 아닐 때만 항목이다
    || (second && /^다\./.test(head) && !endsInStem(end))
}

/**
 * 본문 줄 묶음(한 XY-Cut 그룹, 위→아래)에서 이웃한 두 줄 사이 이음자 — 반환 [i] 는 lines[i] 와 lines[i+1] 사이:
 * "\n" 잇지 않음 · "" 어절 중간 꺾임 · " " 어절 경계 꺾임. 꺾임은 앞 줄이 묶음 오른끝까지 차고, 넓고, 다음 줄이 한 줄 간격 안·같은
 * 글자 크기·새 항목 머리가 아닐 때 (hwpx↔pdf 417쌍 본문: 이 조건의 이웃 줄 15,653곳 중 원문 문단 경계 297곳 = 1.9%)
 */
export function bodyLineJoins(lines: WrapLine[], lex?: WrapLexicon): string[] {
  // 표시 태그는 글자 폭·줄 끝 구두점·번호 판정의 글자가 아니다. 원래 줄은 보존하고 판정용 글만 한 번 정리한다.
  // 링크 표기 `[글](주소)` 도 — 주소 글자가 다음 줄 글자 폭 어림을 줄여 왼쪽 정렬 줄의 꺾임을 문단 끝으로 봤다(ODL 094 번호 목록)
  lines = lines.map(l => {
    const text = l.text.replace(MARKUP, "").replace(LINK_MARKUP, "$1")
    return text === l.text ? l : { ...l, text }
  })
  let right = -Infinity
  for (const l of lines) if (l.right > right) right = l.right
  right = sharedRight(lines, right)
  // 여백 밖에 매단 줄 끝 구두점(LibreOffice 동아시아 조판 "，" "。")은 오른끝을 한 글자 남짓 끌어올린다 — 매단 줄을 뺀 오른끝도
  // 찬 줄 기준으로 인정한다(글자 크기 1.2배 안에서만). kpipa 계약서 중문 각주: 찬 줄 522, "，" 줄만 533
  let inner = -Infinity
  for (const l of lines) if (!HANGING.test(l.text) && l.right > inner) inner = l.right
  const full = (l: WrapLine) => right - l.right < BODY_FULL_TOL * l.fontSize ||
    (right - inner <= 1.2 * l.fontSize && inner - l.right < BODY_FULL_TOL * l.fontSize)
  // 왼쪽 정렬(Word 등)은 어절 단위로 넘겨 꺾인 줄 끝이 들쭉날쭉하다 — 다음 줄 첫 어절이 이 줄 끝 남은 자리에 못 들어갔으면 꺾임.
  // 글자 폭은 다음 줄 평균으로 어림한다
  const nextWordNoRoom = (a: WrapLine, b: WrapLine) => {
    const w = b.text.trim().match(/^\S+/)?.[0]
    const n = [...b.text.trim()].length
    if (!w || n === 0) return false
    const em = (b.right - b.left) / n
    // 중·일문은 단어 사이 공백이 없고 글자 사이에서도 꺾인다 — 다음 줄 전체를 한 어절로 재면 짧은 문단도 잇게 된다
    const advance = unspacedCjkBoundary(a.text, b.text) ? 1 : [...w].length + 1
    return right - a.right < advance * em
  }
  // 찬 줄 또는 실제 꺾임 후보에서 찬 줄이 절반 이상이면 양쪽 정렬이다. 덜 찬 마지막 줄과 다음 어절이 넉넉히
  // 들어가는 짧은 끝줄은 정렬 근거가 아니다 — 이를 분모에 넣으면 두 줄 문단 + 한 줄 문단만으로도 왼쪽 정렬로 뒤집힌다
  const candidates = lines.filter((l, i) => full(l) || (i + 1 < lines.length && nextWordNoRoom(l, lines[i + 1])))
  const ragged = candidates.filter(full).length * 2 < candidates.length
  const pitch = (k: number) => lines[k].y - lines[k + 1].y
  const sameSize = (k: number) => Math.abs(lines[k + 1].fontSize - lines[k].fontSize) <= 0.15 * lines[k].fontSize
  // 줄쌍 간격 가운데 가장 좁은 둘 — i 번째 쌍 자신을 뺀 최솟값을 O(1) 로 (같은 글자 크기 쌍만)
  let p1 = Infinity, p2 = Infinity, i1 = -1
  for (let k = 0; k + 1 < lines.length; k++) {
    const p = pitch(k)
    // 폭 3em 미만 줄(쪽 번호 "1")이 낀 쌍은 줄 간격 근거가 아니다 — 본문 끝줄 바로 아래 쪽 번호가 가장 좁은 간격으로 잡혀
    // 두 줄 간격 본문의 상대 상한을 끌어내렸다(kpipa 계약서 중문 각주 22pt 간격 줄들이 쪽 번호 14pt 간격에 막힘)
    if (p <= 0 || !sameSize(k) || Math.min(lines[k].right - lines[k].left, lines[k + 1].right - lines[k + 1].left) < 3 * lines[k].fontSize) continue
    if (p < p1) { p2 = p1; p1 = p; i1 = k } else if (p < p2) p2 = p
  }
  const out: string[] = []
  // 내어 쓴 목록 항목의 글 자리 — 번호를 따로 찍은 줄에서 열고, 그 자리에서 시작하지 않는 줄에서 닫는다
  let hangX: number | undefined
  // 지금 줄까지 두 글자 이름표 줄·"나." 항목이 나왔는가
  let labels = false, second = false
  for (let i = 0; i + 1 < lines.length; i++) {
    const a = lines[i], b = lines[i + 1]
    const fs = a.fontSize
    labels ||= PAREN_LABEL.test(a.text.trimStart())
    second ||= SECOND_ITEM.test(a.text)
    if (a.hang !== undefined) hangX = a.hang
    else if (hangX !== undefined && Math.abs(a.left - hangX) > HANG_TOL) hangX = undefined
    const mixed = !sameSize(i) && sizesFlow(a, b)
    const ps = mixed ? Math.max(fs, b.fontSize) : fs
    // 다른 쌍이 없으면 쪽 줄 흐름의 본문 줄 간격(lex.bodyPitch), 그것도 없으면 Infinity — 상대 기준 없이 2em
    // (줄 간격 255% 중문 계약서 "…延长⏎合同期限" 두 줄 묶음이 문단 경계로 끊겼다)
    const own = i === i1 ? p2 : p1
    const others = Number.isFinite(own) ? own : lex?.bodyPitch(ps) ?? Infinity
    const maxPitch = Number.isFinite(others) ? Math.min(BODY_MAX_PITCH_ABS_EM * ps, Math.max(BODY_MAX_PITCH_EM * ps, others * BODY_PITCH_REL)) : BODY_MAX_PITCH_EM * ps
    const end = a.text.trimEnd(), head = b.text.trim()
    const hangul = /[가-힣]$/.test(end) && /^[가-힣]/.test(head)
    // 다단계 번호("5.1 ", "7.1.2 ")로 여는 줄은 새 조항이다 — ITEM_HEAD 는 한 단계 번호만 본다
    // 왼쪽 정렬 목록 항목이 양쪽 정렬 본문과 한 묶음이면 ragged 가 거짓이라 덜 찬 꺾인 줄을 못 잡는다 — 다음 줄이 항목 글 자리(번호 뒤)에
    // 서고 첫 어절이 이 줄 끝에 못 들어갔으면 꺾임이다(ODL 165 "1. Place … from 1.0 gram of" ⏎ "soil.")
    const listWrap = !full(a) && hangX !== undefined && Math.abs(b.left - hangX) <= HANG_TOL && nextWordNoRoom(a, b) && !MULTI_LEVEL_NUMBER.test(head)
    const wordWrap = (ragged && !full(a) && nextWordNoRoom(a, b) && !MULTI_LEVEL_NUMBER.test(head)) || listWrap
    // 오른끝에 반 글자 안으로 못 미친 줄은 한 어절이 갈렸을 때만("…단순 계⏎산하면", 맞게 이음 10·잘못 이음 1), 더 짧은 줄은 이웃 줄과
    // 양 끝이 같고 오른끝에 가깝거나(6em) 같은 끝의 줄이 넷이거나 한 어절이 갈렸을 때만 꺾임이다(맞게 이음 54·잘못 이음 5)
    const split = () => wrapJoiner(a.text, b.text, lex) === ""
    const short = !full(a) && !wordWrap && hangul && ((right - a.right < 0.5 * fs && split()) || ((sameEdges(a, b) || sameEdges(a, lines[i - 1]))
      && (right - a.right < 6 * fs || sharesRight(lines, i) || split())))
    // 분수·첨자가 든 줄은 아래 간격이 조금 넓다 — 문장 가운데서 끝난 찬 줄이고 왼끝이 맞으면 2.4em 까지(맞게 이음 41·잘못 이음 2)
    const loose = full(a) && a.y - b.y < 2.4 * fs && sameIndent(a, b) && /[가-힣,，]$/.test(end) && /^[가-힣A-Za-z0-9$(]/.test(head)
    const wraps = fs > 0
      && (full(a) || wordWrap || short)
      && a.right - a.left >= BODY_MIN_WIDTH_EM * fs
      && a.y - b.y > 0 && (a.y - b.y < maxPitch || loose || indentedCjkFirstLine(a, b, fs))
      && (sameSize(i) || mixed)
      && (!startsNewItem(a.text, b.text) || (full(a) && midSentenceHead(a.text, b.text)))
      && !opensParagraph(end, head, labels, second)
    // 어절 단위 줄넘김은 띄우되 중·일문의 글자 단위 꺾임에는 공백을 넣지 않는다
    out.push(!wraps ? "\n" : wordWrap ? (unspacedCjkBoundary(a.text, b.text) ? "" : " ") : wrapJoiner(a.text, b.text, lex))
  }
  return out
}

/**
 * 들여 쓴 중·일문 첫 줄이 찬 줄로 끝나고 다음 줄이 그보다 왼쪽(문단 여백)에서 시작하면 넓은 줄 간격이어도 같은 문단이다 — 쪽의 견줄 줄 간격이
 * 각주(22pt)에 끌려 255% 본문(28pt) 두 줄 "上述著作物…（Proprietor） ，与海外 ⏎ 出版社(Publisher)…" 를 문단 경계로 봤다(kpipa 계약서 중문 1쪽).
 * 한글 없는 줄만 — 한글 문서는 들여 쓴 첫 줄 뒤 내어 쓴 다음 항목이 흔하다
 */
function indentedCjkFirstLine(a: WrapLine, b: WrapLine, fs: number): boolean {
  const cjk = (t: string) => !/[가-힣]/.test(t) && /[\u3040-\u30ff\u3400-\u9fff]/.test(t)
  // 쪽 바닥 각주("1 この契約書…", 글자 작음)는 앞 쪽 끝 문단의 꺾인 줄이 아니다
  return cjk(a.text) && cjk(b.text) && b.left < a.left - fs && a.y - b.y < BODY_MAX_PITCH_ABS_EM * fs &&
    b.fontSize >= 0.95 * a.fontSize && !/^(?:\d{1,2}\)?\s|[*※])/.test(b.text.trimStart())
}

/** 칸 안쪽 오른 여백 상한(pt) — 왼 여백(가장 왼쪽 줄 시작 − 칸 왼끝)과 같다고 보되, 가운데 정렬 칸에서 부풀지 않게 한컴 기본
 *  1.8mm(5.1pt) 남짓으로 묶는다. 상한이 없으면 가운데 정렬 칸의 가장 넓은 줄이 찬 줄로 보여 원문 문단 경계를 공백 없이 붙이는
 *  오결합이 95곳(상한 6pt 는 55) — 대신 맞는 붙임 121곳을 덜 한다(어절 F1 약 0.0002). 새 오결합을 덜 만드는 쪽을 택했다 */
const CELL_PAD_MAX = 6

/**
 * 칸 안 줄이 꺾여 다음 줄로 넘어갔나 — 다음 줄 첫 글자가 앞 줄 오른끝 뒤에 칸 안쪽으로 반 글자 넘게 못 들어가는가.
 * 칸 글은 가운데·왼쪽 정렬이 섞여 오른끝 도달만으로는 못 가르므로 "다음 글자가 들어갈 자리가 있었나"로 본다
 * (table-parts 쪽 넘김 쪼개진 행의 continuesAcross 와 같은 기하)
 */
export function cellLineWraps(box: { x1: number; x2: number }, contentLeft: number, prevRight: number, fontSize: number, nextFirstCharW: number): boolean {
  const pad = Math.min(CELL_PAD_MAX, Math.max(0, contentLeft - box.x1))
  return fontSize > 0 && prevRight + nextFirstCharW - (box.x2 - pad) > 0.5 * fontSize
}

/**
 * 칸 안 줄이 칸 글의 오른끝까지 찼나 — 세 줄 이상인 칸에서 줄이 그 칸 줄들의 가장 오른끝에 글자 크기 0.25배 안으로 닿고 칸 안쪽 폭의
 * 80% 이상이면 양쪽 정렬로 꺾인 줄이다. 오른 안 여백이 왼 여백보다 넓은 칸은 cellLineWraps 의 "다음 글자가 못 들어감" 기하가 반 글자
 * 모자라 꺾임을 놓쳤다(규제영향분석서 칸 "국⏎외에서"·"해⏎당하는" — 칸 오른 안쪽 끝에서 0.54em 앞에서 줄마다 끝남).
 * hwpx↔pdf 752쌍: 이 조건으로 새로 꺾임이 된 칸 줄 가운데 맞게 붙임 151·잘못 붙임 23(다음 줄이 "(" 로 시작하는 새 항목은 뺌)
 */
export function cellLineFills(box: { x1: number; x2: number }, contentLeft: number, cellRight: number, lineRight: number, fontSize: number): boolean {
  const pad = Math.min(CELL_PAD_MAX, Math.max(0, contentLeft - box.x1))
  return fontSize > 0 && cellRight - lineRight < BODY_FULL_TOL * fontSize && lineRight - contentLeft >= 0.8 * (box.x2 - box.x1 - 2 * pad)
}
