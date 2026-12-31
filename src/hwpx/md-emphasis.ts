/**
 * 인라인 강조 짝 찾기(md-runs.ts 의 emphasisSpans·rewrapStrippedBold 가 쓴다).
 *
 * 짝짓기 규칙은 아래 정규식(u 플래그, 왼쪽부터 첫 짝)과 같다. 종전엔 이 정규식을 그대로 돌렸는데, 기울임 갈래의 반복이 안쪽 ** 짝을
 * 건너 문단 끝까지 훑어 여는 자리마다 다시 훑었다("**가 " 4만 번에 11.7초). inlineMatches 가 같은 짝을 한 번 훑어 찾는다
 * (tests/review57-gen-emphasis.test.ts 가 정규식과 대조한다)
 *   `[^`]+`
 *   \*{3}(?=\S)(?:[^*]|\*(?!\*\*))+(?<=\S)\*{3}
 *   \*{2}(?=\S)(?:[^*]|\*(?!\*))+(?<=\S)\*{2}
 *   \*(?=\S)(?:[^*]|\*{2}(?:[^*]|\*(?!\*))+\*{2})+(?<=\S)\*
 *   (?<![^\s\p{P}\p{S}\x00])(?<!_)_{2}(?=\S)[^_]+(?<=\S)_{2}(?!_)(?![^\s\p{P}\p{S}\x00])
 *   (?<![^\s\p{P}\p{S}\x00])(?<!_)_(?=\S)[^_]+(?<=\S)_(?!_)(?![^\s\p{P}\p{S}\x00])
 * 다만 여는 자리가 아닌 별 묶음(opensEmphasis)은 통째로 건너뛰고, 별 셋이 안팎 표지 둘로 갈리는 꼴("**내용 *중요***"·"***중요** 내용*")은
 * 바깥 짝까지 잡는다(정규식은 별 하나를 글자로 남겼다)
 */

const WS_CHAR = /\s/
/** 밑줄 강조 바깥 경계 글자: 공백·구두점·기호·이스케이프 센티널·서식 센티널(md-runs FORMAT_MARK: "~~_가_~~" 의 물결 자리) */
const FLANK_CHAR = /[\s\p{P}\p{S}\x00\uFDD0-\uFDD3\uFDD6-\uFDD9\uFDDC-\uFDDF]/u

const WORD_CHAR = /[\p{L}\p{N}]/u
/** 여는 별 바로 뒤의 문장부호. "<" 는 뺀다: 파서가 기울인 글자를 "제3조*<신설>*" 로 낸다 */
const PUNCT_CHAR = /(?!<)[\p{P}\p{S}]/u
const VARIABLE_THEN_STAR = /[(["']?[A-Za-z\u0370-\u03ff]+[)\]"']?\*(?![*A-Za-z0-9])/y
/** 가린 이름 목록의 다음 이름까지: "홍**, 김**" 의 ", 김**" */
const NEXT_MASKED_NAME = /[,/·ㆍ、]\s*\p{L}{1,2}\*\*(?!\*)/uy

/**
 * 가린 번호의 별 묶음 [i, j) 인가: "010-****-1234"·"900101-1******"·"110-***-123456"·"ab****@naver.com". 여는 표지도 닫는 표지도 아니다.
 * 굵은 글 둘이 맞붙은 "**가****나**" 의 별 넷은 표지다
 */
export function isMaskStars(s: string, i: number, j: number): boolean {
  const n = j - i, a = s[i - 1] ?? " ", b = s[j] ?? " "
  if (n < 4) return n === 3 && /[\d-]/.test(a) && /[\d-]/.test(b)
  return n > 4 || /[\d@-]/.test(a) || /[\s\d@-]/.test(b)
}

/**
 * 별 묶음 [i, j) 이 강조를 열 수 있는가. 낱말 바로 뒤의 별은 가린 이름·각주 표시·곱하기일 때가 많은데, 종전엔 그런 별 둘이 짝을 이뤄 별이
 * 사라지고 사이 글이 기울거나 굵어졌다("홍*동, 김*수" → "홍동, 김수", "단가*, 수량*", "가로*세로*높이"). CommonMark 도 낱말과 문장부호
 * 사이의 별은 열지 않는다. 낱말 속 홑별은 "CR*k*" 처럼 로마자·그리스 글자만 감쌀 때 연다.
 * 낱말 뒤 ** 는 파서가 "공급하고**, 국산화 확대**" 처럼 실제로 내므로 가린 이름 목록("홍**, 김**")과 가린 번호("9001**-1")만 막는다
 */
export function opensEmphasis(s: string, i: number, j: number): boolean {
  const next = s[j], prev = s[i - 1]
  if (next === undefined || WS_CHAR.test(next)) return false
  if (prev === undefined || !WORD_CHAR.test(prev)) return true
  if (j - i === 2) {
    NEXT_MASKED_NAME.lastIndex = j
    return !(next === "-" && /\d/.test(prev)) && !NEXT_MASKED_NAME.test(s)
  }
  const punct = PUNCT_CHAR.test(next) || (next === "\x00" && s[j + 1] === "l") // 떼어 둔 링크·코드의 첫 글자는 "[" 나 "`" 다
  if (j - i === 3) return !punct
  if (!punct && !WORD_CHAR.test(next)) return true
  VARIABLE_THEN_STAR.lastIndex = j
  return VARIABLE_THEN_STAR.test(s)
}

/** 정규식 \S 자리: i 에 글자가 있고 공백이 아니다(공백 글자는 모두 BMP 라 코드 단위로 본다) */
const nonWs = (s: string, i: number): boolean => i >= 0 && i < s.length && !WS_CHAR.test(s[i])

/** i 의 코드 포인트 길이(u 플래그의 [^*] 한 단위) */
function cpLen(s: string, i: number): number {
  const c = s.charCodeAt(i)
  return c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00 ? 2 : 1
}

/** i 바로 앞 코드 포인트가 밑줄 강조 경계인가(문두면 참) */
function flankBefore(s: string, i: number): boolean {
  if (i <= 0) return true
  const lo = s.charCodeAt(i - 1)
  const cp = (lo & 0xfc00) === 0xdc00 && i >= 2 && (s.charCodeAt(i - 2) & 0xfc00) === 0xd800 ? s.codePointAt(i - 2)! : lo
  return FLANK_CHAR.test(String.fromCodePoint(cp))
}

/** i 의 코드 포인트가 밑줄 강조 경계인가(문미면 참) */
function flankAt(s: string, i: number): boolean {
  return i >= s.length || FLANK_CHAR.test(String.fromCodePoint(s.codePointAt(i)!))
}

/**
 * 강조 짝 [시작, 끝) 목록(겹치지 않고 왼쪽부터). 홑별 기울임은 안쪽 굵게(** … **)를 한 단위로 건너며 늘어나는 사슬이고, 닫는 별은
 * 사슬에서 가장 먼 자리(앞이 비공백인 별)다. 사슬의 다음 자리와 가장 먼 닫는 자리를 뒤에서부터 한 번 채워 두면 여는 자리마다 다시 훑지 않는다.
 * 나머지 갈래는 다음 구분자까지만 보므로(indexOf) 여는 자리들의 훑기가 겹치지 않는다
 */
export function inlineMatches(s: string): Array<[number, number]> {
  const n = s.length
  const out: Array<[number, number]> = []
  let best: Int32Array | null = null
  let chainNext: Int32Array | null = null
  const fillChains = (): void => {
    // dbl[p] = p 이후 첫 "**" 자리
    const dbl = new Int32Array(n + 2).fill(-1)
    for (let p = n - 2; p >= 0; p--) dbl[p] = s[p] === "*" && s[p + 1] === "*" ? p : dbl[p + 1]
    chainNext = new Int32Array(n + 1).fill(-1)
    best = new Int32Array(n + 1).fill(-1)
    for (let p = n - 1; p >= 0; p--) {
      let next = -1
      if (s[p] !== "*") next = p + cpLen(s, p)
      else if (s[p + 1] === "*") {
        // 안쪽 굵게 한 단위: 안 글이 한 자 이상이고 첫 "**" 에서 닫힌다
        const f = dbl[p + 2]
        if (f > p + 2) next = f + 2
      }
      chainNext[p] = next
      const closes = s[p] === "*" && p > 0 && !WS_CHAR.test(s[p - 1])
      best[p] = next >= 0 && best[next] >= 0 ? best[next] : closes ? p : -1
    }
  }
  const at = (i: number): number => {
    const c = s[i]
    if (c === "`") {
      const b = s.indexOf("`", i + 1)
      return b > i + 1 ? b + 1 : -1
    }
    if (c === "*") {
      if (s[i + 1] === "*" && s[i + 2] === "*" && nonWs(s, i + 3)) {
        const e = s.indexOf("***", i + 3), mid = s.indexOf("**", i + 3)
        // 그 앞에서 ** 가 먼저 닫히면 셋이 통째 짝이 아니다: "***가:** 나*, ***다***"
        const closed = mid < e && !WS_CHAR.test(s[mid - 1]) && WS_CHAR.test(s[mid + 2])
        if (e >= i + 4 && !closed && !WS_CHAR.test(s[e - 1])) return e + 3
      }
      const single = (): number => {
        if (!best) fillChains()
        const first = chainNext![i + 1]
        const j = first >= 0 ? best![first] : -1
        return j >= 0 ? j + 1 : -1
      }
      if (s[i + 1] === "*" && nonWs(s, i + 2)) {
        const e = s.indexOf("**", i + 2)
        if (e >= i + 3 && !WS_CHAR.test(s[e - 1])) {
          // 여는 별 셋 중 하나가 바깥 기울임인 꼴 "***중요** 내용*": 안쪽 굵게를 한 단위로 건너는 홑별 짝이 더 바깥에서 닫힌다
          if (s[i + 2] === "*" && s.indexOf("*", i + 3) === e) return Math.max(e + 2, single())
          // 닫는 별 셋의 첫째가 안쪽 기울임을 닫는 꼴 "**내용 *중요***"
          const inner = s.lastIndexOf("*", e - 1)
          if (s[e + 2] === "*" && s[e + 3] !== "*" && inner > i + 1 && s.slice(i + 2, e).split("*").length % 2 === 0 && opensEmphasis(s, inner, inner + 1)) return e + 3
          return e + 2
        }
      }
      return nonWs(s, i + 1) ? single() : -1
    }
    if (c === "_") {
      if (!flankBefore(s, i) || (i > 0 && s[i - 1] === "_")) return -1
      if (s[i + 1] === "_" && nonWs(s, i + 2)) {
        const u = s.indexOf("_", i + 2)
        if (u > i + 2 && !WS_CHAR.test(s[u - 1]) && s[u + 1] === "_" && s[u + 2] !== "_" && flankAt(s, u + 2)) return u + 2
      }
      if (nonWs(s, i + 1)) {
        const u = s.indexOf("_", i + 1)
        if (u > i + 1 && !WS_CHAR.test(s[u - 1]) && s[u + 1] !== "_" && flankAt(s, u + 1)) return u + 1
      }
    }
    return -1
  }
  for (let i = 0; i < n; i++) {
    if (s[i] === "*" && s[i - 1] !== "*") {
      let j = i + 1
      while (s[j] === "*") j++
      if (!opensEmphasis(s, i, j)) { i = j - 1; continue }
    }
    const end = at(i)
    if (end > i) {
      out.push([i, end])
      i = end - 1
    }
  }
  return out
}

/** 강조 짝을 모두 걷은 글(종전 text.replace(정규식, "")) */
export function stripInline(s: string): string {
  let out = ""
  let last = 0
  for (const [a, b] of inlineMatches(s)) { out += s.slice(last, a); last = b }
  return out + s.slice(last)
}
