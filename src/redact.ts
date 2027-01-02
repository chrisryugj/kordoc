/**
 * 한국 공문서 PII(개인정보) 탐지·마스킹 순수 로직.
 *
 * 텍스트 in → 마스킹된 텍스트 + 히트 리포트 out. 문서 파일 단위 마스킹(머리말·각주·미리보기·메타데이터
 * 포함)은 redact-doc.ts 가 이 엔진을 불러 쓴다.
 *
 * 원칙:
 * - 서식 보존 마스킹 — 자릿수·구분자를 유지해 마스킹 전후 길이(UTF-16 단위)가 동일
 * - 히트 리포트에 원본 PII를 절대 담지 않는다 (`masked` 필드만 존재)
 * - 탐지는 같은 길이로 정규화한 그림자 문자열에서 한다 — 전각 숫자·영문·@, 유니코드 대시(‐‑–—−－·─·ㅡ),
 *   NBSP·전각 공백을 ASCII 로 1:1 치환하므로 오프셋이 그대로이고, 마스킹은 원문 글자에 적용한다
 * - 번호 모양만으로 모호한 형태(구분자 없는 13자리·10~14자리, 여권 구형 등)는 바로 앞 라벨
 *   ("주민등록번호", "계좌", "여권" …) 이나 표 열 머리글이 해당 유형일 때만 잡는다. 가장 가까운
 *   라벨이 이긴다 — "법인등록번호" 옆 6-7 번호는 주민번호로 보지 않는다
 * - 체크섬: 카드 Luhn, 사업자·법인등록번호 가중합. 주민·외국인등록번호는 2020-10 이후 뒷자리가
 *   임의 번호라 체크섬으로 거르지 않고 생년월일(세기 포함)·성별 자리만 검증한다
 * - 룰 우선순위 겹침 처리 — 우선순위순으로 매치를 수집하고, 이미 점유된 구간과 겹치는 하위 룰
 *   매치는 스킵 (RULE_PRIORITY 참조)
 * - 정규식은 모듈 로드 시 1회 컴파일, 탐지 루프가 lastIndex 를 0 으로 돌려 그대로 쓴다 (복제 비용 — detect 주석)
 *
 * 룰별 근거·오탐 실측은 bench/redact-bench.mjs (합성 정답 셋 + 실코퍼스) 참조.
 */

import { DETECT_STEPS, labelsBefore, labelsIn, type Ctx, type Match, type Variant } from "./redact-rules.js"
import { modelAddressOk } from "./redact-address.js"
import { maskModelSpan } from "./redact-name.js"
import type { ModelSpan } from "./redact-model.js"
import { redactKeepMatcher, type RedactKeep } from "./redact-keep.js"
import { headerLookup, isIdHead } from "./redact-table.js"

export type RedactRule =
  | "rrn" | "phone" | "email" | "card" | "account" | "passport" | "driver" | "brn" | "crn" | "ip" | "name" | "address"

export interface RedactHit {
  rule: RedactRule
  /** 마스킹 후 문자열 — 원본 PII는 리포트에 담지 않는다 */
  masked: string
  /** 원문 내 시작 오프셋 (UTF-16 단위) */
  index: number
  /** 매치 길이 (서식 보존이라 마스킹 전후 동일) */
  length: number
}

export interface RedactTextResult {
  text: string
  hits: RedactHit[]
  /** keep 을 줬을 때: 걸렸지만 남길 글이라 가리지 않은 곳 수 */
  kept?: number
}

export interface RedactOptions {
  /** 적용할 룰 (기본: DEFAULT_REDACT_RULES — crn·ip는 기본 OFF) */
  rules?: readonly RedactRule[]
  /** 마스크 문자 — 1글자(UTF-16 1단위). 영숫자·공백·제어문자·마크다운/XML 특수문자(|\<>&"')는 금지. 기본 "●" */
  maskChar?: string
  /**
   * 학습 모델이 찾은 인명·주소 스팬 (redact-model.ts `loadPiiModel().detect(같은 문자열)` — UTF-16 오프셋).
   * 해당 룰(name·address)이 켜져 있을 때만 쓴다. RULE_PRIORITY 의 그 룰 자리에서 사전 룰보다 먼저 차지하고, 번호형 룰이
   * 이미 잡은 곳과 겹치면 버린다. 사전 룰은 남은 곳에서 그대로 돈다(합집합)
   */
  modelSpans?: readonly ModelSpan[]
  /** 가리지 않고 남길 글(기관 대표번호·담당 공무원 이름 등). 비교 규칙은 redact-keep.ts (두 글자 미만은 무시) */
  keep?: readonly string[]
}

/**
 * 기본 적용 룰. 실코퍼스 2,303문서 오탐 실측 근거(bench/redact-bench.mjs --corpus):
 * - brn(사업자등록번호)은 종전 account 가 잡던 것을 체크섬으로 분리 — 기본 마스킹 범위 그대로
 * - passport 는 신형(M123A4567)만 무문맥, 구형(M12345678)은 "여권" 라벨이 있을 때만 → 기본 ON
 * - driver 는 지역코드(11~28)·지역명 검증으로 좁혔고 종전에도 account 로 가려지던 모양 → 기본 ON
 * - crn(법인등록번호)은 개인정보가 아니고, ip 는 "1.2.3.4" 절 번호·버전과 겹쳐 opt-in
 * - name(인명)·address(주소)는 사전 + 문맥 게이트라 번호형보다 경계가 흐리다. opt-in (redact-name.ts · redact-address.ts)
 */
export const DEFAULT_REDACT_RULES: readonly RedactRule[] = [
  "rrn", "phone", "email", "card", "account", "brn", "passport", "driver",
]

/** 엔진이 아는 전체 룰 (CLI/MCP 입력 검증·벤치용) */
export const ALL_REDACT_RULES: readonly RedactRule[] = [...DEFAULT_REDACT_RULES, "crn", "ip", "name", "address"]

// ─── 정규화 (같은 길이) ───────────────────────────────

// 대시 모양 — 유니코드 하이픈·대시류 + 한글 문서에서 대시로 쓰는 괘선(─ ━)·한글 모음 ㅡ·장음 ー
const DASHES = new Set([0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212, 0xfe58, 0xfe63, 0xff0d, 0x2500, 0x2501, 0x3161, 0x30fc])
const SPACES = new Set([0x00a0, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x202f, 0x3000])

// 가운뎃점 모양: 한글 자판의 아래아(ㆍ)와 일본어·유니코드 가운뎃점. 전화 구분자로 쓴다(010ㆍ2345ㆍ6789)
const DOTS = new Set([0x318d, 0x30fb, 0x2027, 0xff65, 0x22c5])

/** 탐지용 그림자 문자열 — 모든 치환이 UTF-16 1단위 → 1단위라 오프셋이 원문과 같다 */
export function normalizeForDetect(text: string): string {
  // 바꿀 글자가 없으면 글자마다 문자열을 잇지 않는다(가리기 재검사가 33MB 구역 글을 통째로 넘긴다). 바꿀 글자가 있으면 바뀌지 않은 구간은 통째로 잇는다
  let out = ""
  let from = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    // 바꿀 글자는 모두 U+00A0 이상이다
    if (c < 0xa0) continue
    let r = c
    if (c >= 0xff01 && c <= 0xff5e) r = c - 0xfee0 // 전각 ASCII(！~～) → 반각
    if (DASHES.has(c)) r = 0x2d
    else if (SPACES.has(c)) r = 0x20
    else if (DOTS.has(c)) r = 0xb7
    if (r === c) continue
    out += text.slice(from, i) + String.fromCharCode(r)
    from = i + 1
  }
  return from === 0 ? text : out + text.slice(from)
}

/**
 * 스팬 원문(orig, 정규화 텍스트 start 부터)에 이름 그룹 범위를 maskChar 로 치환한 문자열 (길이 동일).
 * 글자·숫자 판정(한글 인명·주소 포함)은 정규화 텍스트로 해서 전각 숫자도 가린다. maskAll 이면 구분자까지 전부.
 */
function maskMatch(orig: string, norm: string, start: number, x: Match, v: Variant, maskChar: string): string {
  const chars = orig.split("")
  const idx = x.m.indices?.groups
  // 칸 안 문단 경계(<br>)를 넘는 걸림(문단을 나눠 적은 주소)은 태그 글자를 그대로 둔다
  const tags = orig.includes("<br>") ? [...orig.matchAll(/<br>/g)].map((t) => t.index as number) : []
  for (const name of v.mask) {
    const r = idx?.[name]
    if (!r) continue
    for (let i = r[0] - start; i < r[1] - start; i++) {
      if (tags.some((t) => i >= t && i < t + 4)) continue
      if (v.maskAll || /[\p{L}\p{N}]/u.test(norm[start + i])) chars[i] = maskChar
    }
  }
  return chars.join("")
}

/**
 * 마스크 문자 검증 — 1글자(UTF-16 1단위). 금지: 영숫자(전각 포함 — 정규화하면 숫자라 재탐지됨), 공백·제어·
 * 서식·결합 문자·비문자(U+FFFE/FFFF 등 \\p{Z}\\p{C}\\p{M}), 표·태그를 깨는 |\\<>&"', 번호·주소 구분자
 * ._-@+:/,; (가린 결과가 다시 번호·이메일 모양이 되어 재검사 잔존으로 잡힌다)
 */
function assertMaskChar(maskChar: string): void {
  const n = normalizeForDetect(maskChar)
  if (
    maskChar.length !== 1 || /[0-9A-Za-z|\\<>&"'._\-@+:/,;]/.test(n)
    || /[\p{Z}\p{C}\p{M}]/u.test(maskChar) || /[\uFDD0-\uFDEF\uFFFE\uFFFF]/.test(maskChar)
  ) {
    throw new Error(`maskChar는 영숫자·공백·제어/결합 문자·구분 기호(|\\<>&"'._-@+:/,;)가 아닌 보이는 1글자여야 함: ${JSON.stringify(maskChar)}`)
  }
}

const NO_CTX: ReadonlySet<Ctx> = new Set()

/** 구분자 없는 번호가 밑줄로 영숫자와 이어졌나 ("0212340201_20v1" 같은 코드의 마디) */
const codeJoined = (norm: string, start: number, end: number): boolean =>
  (norm[end] === "_" || norm[start - 1] === "_") && /^[0-9A-Za-z]+$/.test(norm.slice(start, end))
    && (/^_+[0-9A-Za-z]/.test(norm.slice(end, end + 12)) || /[0-9A-Za-z]_+$/.test(norm.slice(Math.max(0, start - 12), start)))

/** 나열 구분자 — 앞 값과 이 값 사이가 이것뿐이면 같은 라벨 아래 목록이다 ("계좌 110-…, 110-…") */
const LIST_SEP_RE = /^\s{0,2}(?:[,;/·、]|및|또는)?\s{0,2}$/

/**
 * 탐지 코어 — headerAt 은 오프셋 → 그 위치 표 열 머리글 텍스트 (redactMarkdown 이 표에서 제공).
 * 인라인 라벨이 없으면 (1) 바로 앞에 나열 구분자로 이어진 값이 있을 때 그 값의 라벨과 룰을 잇고,
 * (2) 그래도 없으면 머리글 라벨 집합을 쓴다.
 */
function detect(
  text: string, rules: readonly RedactRule[], maskChar: string, headerAt?: (index: number) => string | undefined,
  modelSpans?: readonly ModelSpan[],
): RedactHit[] {
  const norm = normalizeForDetect(text)
  const hits: RedactHit[] = []
  const occupied: Array<{ start: number; end: number; ctx: () => ReadonlySet<Ctx>; rule: RedactRule; model?: RedactHit }> = []
  // 끝 자리 → 걸린 곳. 바로 앞에서 끝난 값을 찾을 때 걸린 곳을 다 훑지 않는다(걸린 곳이 2만 개인 글에서 값마다 훑어 제곱이었다)
  const endsAt = new Map<number, (typeof occupied)[number]>()
  // 글자마다 이미 걸린 곳인지. 겹침도 걸린 곳을 다 훑어 보면 제곱이다 (이름이 1만 6천 개인 글 1.8초). 걸린 곳이 생길 때 만든다
  let used: Uint8Array | undefined
  const occupy = (o: (typeof occupied)[number]): void => {
    occupied.push(o)
    endsAt.set(o.end, o)
    used ??= new Uint8Array(norm.length)
    used.fill(1, o.start, o.end)
  }
  const isUsed = (start: number, end: number): boolean => {
    if (used) for (let i = start; i < end; i++) if (used[i]) return true
    return false
  }
  for (const [rule, variants] of DETECT_STEPS) {
    if (!rules.includes(rule)) continue
    // 학습 모델 스팬 — 이 룰 자리에서 사전 룰보다 먼저 (번호형이 먼저 차지한 곳은 버린다)
    for (const s of modelSpans ?? []) {
      if (s.rule !== rule) continue
      const start = Math.max(0, s.index)
      const end = Math.min(text.length, s.index + s.length)
      if (end <= start || isUsed(start, end)) continue
      if (rule === "address" && !modelAddressOk(norm.slice(start, end))) continue
      // 가릴 글자가 없는 스팬("이○○" — 이미 가린 이름)은 PII 가 남아 있지 않다 (이미 가린 번호와 같은 취급)
      const masked = maskModelSpan(text.slice(start, end), norm.slice(start, end), s.rule, maskChar)
      if (masked === text.slice(start, end)) continue
      const hit: RedactHit = { rule, masked, index: start, length: end - start }
      occupy({ start, end, ctx: () => NO_CTX, rule, model: hit })
      hits.push(hit)
    }
    for (const v of variants) {
      if (v.gate && !v.gate.test(norm)) continue
      // 모듈 정규식을 그대로 lastIndex 0 부터 exec — 복제(matchAll 내부 복제 포함)는 큰 정규식에서 한 번에 수~15µs 라
      // 24만 줄 문서(hwp5/big_file)에서 변형 하나에 0.2~3.8초였다. detect 는 재진입하지 않아 공유해도 안전.
      // 문맥어를 매치에 넣는 변형(span)은 버린 매치가 뒤 문맥을 삼키지 않게 값 자리부터 다시 찾는다
      // ("담당 주무관 강민준" — "주무관"을 이름에서 버린 뒤 "주무관 강민준"을 본다)
      const re = v.re
      re.lastIndex = 0
      for (let m = re.exec(norm); m !== null; m = re.exec(norm)) {
        const sg = v.span ? m.indices?.groups?.[v.span] : undefined
        const start = sg ? sg[0] : m.index
        const end = sg ? sg[1] : start + m[0].length
        const retry = (): void => { if (sg) re.lastIndex = Math.max(m!.index + 1, start) }
        // 같은 룰의 모델 스팬과만 겹치면 버리지 않고 합친다 (모델이 "자양로 117"까지만 잡아도 룰이 잡은 동·호수까지 가린다)
        const clash = isUsed(start, end)
        const over = clash && modelSpans?.length ? occupied.filter((o) => start < o.end && end > o.start) : []
        const withModel = over.length > 0 && over.every((o) => o.model && o.rule === rule)
        if (clash && !withModel) { retry(); continue }
        let cached: ReadonlySet<Ctx> | undefined
        const ctx = (): ReadonlySet<Ctx> => {
          if (!cached) {
            let c: ReadonlySet<Ctx> = labelsBefore(norm, start)
            if (c.size === 0) {
              let prev: (typeof occupied)[number] | undefined
              for (let p = start - 1; p >= start - 6 && !prev; p--) {
                const o = endsAt.get(p)
                if (o && LIST_SEP_RE.test(norm.slice(p, start))) prev = o
              }
              // 앞 값의 라벨 + 앞 값이 무엇이었는지 자체가 문맥 (주민번호 다음 무구분 13자리도 주민번호).
              // 인명·주소는 번호 룰 뒤에 돌아(RULE_PRIORITY) 여기서 앞 값으로 잡히지 않는다
              if (prev) c = prev.rule === "email" ? prev.ctx() : new Set<Ctx>([...prev.ctx(), prev.rule as Ctx])
            }
            const h = headerAt?.(start)
            if (h) {
              // 열 머리가 번호 종류를 이름으로 말하면 왼쪽 칸 글("국민은행 | M12345678")에 라벨이 있어도 함께 본다
              if (c.size === 0) c = labelsIn(normalizeForDetect(h))
              else if (isIdHead(h)) c = new Set<Ctx>([...c, ...labelsIn(normalizeForDetect(h))])
            }
            cached = c
          }
          return cached
        }
        const x: Match = {
          m, ctx,
          header: () => headerAt?.(start),
          endedAt: (pos) => endsAt.get(pos)?.rule,
          prev: () => {
            for (let p = start; p >= start - 8; p--) { const o = endsAt.get(p); if (o) return o }
            return undefined
          },
        }
        if ((v.needs && !ctx().has(v.needs)) || (v.ok && !v.ok(x)) || (codeJoined(norm, start, end) && !ctx().has(rule as Ctx))) { retry(); continue }
        const masked = maskMatch(text.slice(start, end), norm, start, x, v, maskChar)
        if (!withModel) {
          occupy({ start, end, ctx, rule })
          hits.push({ rule, masked, index: start, length: end - start })
          continue
        }
        const from = Math.min(start, ...over.map((o) => o.start))
        const to = Math.max(end, ...over.map((o) => o.end))
        const chars = text.slice(from, to).split("")
        for (const part of [...over.map((o) => o.model!), { masked, index: start }]) {
          for (let k = 0; k < part.masked.length; k++) {
            if (part.masked[k] !== text[part.index + k]) chars[part.index - from + k] = maskChar
          }
        }
        for (const o of over) {
          occupied.splice(occupied.indexOf(o), 1)
          if (endsAt.get(o.end) === o) endsAt.delete(o.end)
          hits.splice(hits.indexOf(o.model!), 1)
        }
        const merged: RedactHit = { rule, masked: chars.join(""), index: from, length: to - from }
        occupy({ start: from, end: to, ctx, rule, model: merged })
        hits.push(merged)
      }
    }
  }
  return hits.sort((a, b) => a.index - b.index)
}

/** 글 한 단위 탐지(redactText 와 같음). headerAt: 글 자리 → 그 칸의 열 머리 글 (칸 글을 이어 볼 때, redact-cells.ts) */
export function detectPlain(text: string, rules: readonly RedactRule[], maskChar: string, headerAt?: (index: number) => string | undefined): RedactHit[] {
  return detectWithout(text, invisibleRanges(text), rules, maskChar, headerAt)
}

function applyHits(text: string, hits: readonly RedactHit[]): string {
  let out = ""
  let cursor = 0
  for (const h of hits) {
    out += text.slice(cursor, h.index) + h.masked
    cursor = h.index + h.length
  }
  return out + text.slice(cursor)
}

/**
 * 텍스트에서 PII를 탐지해 서식 보존 마스킹.
 *
 * @param text - 대상 텍스트 (마크다운 포함)
 * @param options - 룰 선택·마스크 문자 (기본: DEFAULT_REDACT_RULES, "●")
 * @returns 마스킹된 텍스트 + 히트 리포트 (index 오름차순, 원본 PII 미포함)
 */
export function redactText(text: string, options?: RedactOptions): RedactTextResult {
  const maskChar = options?.maskChar ?? "●"
  assertMaskChar(maskChar)
  const rules = options?.rules ?? DEFAULT_REDACT_RULES
  const keep = redactKeepMatcher(options?.keep)
  if (text === "" || rules.length === 0) return { text, hits: [], ...(keep ? { kept: 0 } : {}) }
  const found = withLineJoints(text, detectWithout(text, invisibleRanges(text), rules, maskChar, undefined, options?.modelSpans), rules, maskChar)
  const hits = keep ? withoutKept(text, invisibleRanges(text), found, keep) : found
  return { text: applyHits(text, hits), hits, ...(keep ? { kept: found.length - hits.length } : {}) }
}

/** 줄 끝이나 줄 머리가 하이픈·@ 인 줄바꿈 — 번호·전자우편이 줄을 넘어 이어지는 자리 ("010-1234-⏎5678"·"gildong@⏎korea.kr") */
const LINE_JOINT_RE = /(?<=[0-9A-Za-z][-@])[ \t]{0,8}\r?\n[ \t]{0,40}(?=[0-9A-Za-z])|(?<=[0-9A-Za-z])[ \t]{0,8}\r?\n[ \t]{0,40}(?=[-@][0-9A-Za-z])/g

/**
 * 줄이 바뀐 번호를 더한다. 탐지는 구분자 옆 빈칸만 받아("010-1234- 5678") 줄 끝 하이픈에서 줄이 바뀐 번호는 0곳이었다(파일·마크다운
 * 경로는 redact-doc 의 lineJoints 가 본다). 그 줄바꿈을 빈칸으로 본 사본에서 다시 찾아, 줄바꿈을 넘고 이미 걸린 곳과 겹치지 않는 것만
 * 더한다. 하이픈·@ 없이 줄만 바뀐 숫자("010⏎1234⏎5678")는 줄마다 따로 적은 값이라 잇지 않는다. 이름·주소는 줄을 넘겨 찾지 않는다.
 * 줄 끝 빈칸과 다음 줄 들여쓰기("010-1234- ⏎  5678")는 빈칸 하나만 남기고 지운 사본에서 찾는다: 빈칸이 셋을 넘으면 탐지가 받지 않았다
 */
function withLineJoints(text: string, found: RedactHit[], rules: readonly RedactRule[], maskChar: string): RedactHit[] {
  if (!text.includes("\n")) return found
  const numeric = rules.filter((r) => r !== "name" && r !== "address")
  // 이음 자리(줄 끝 빈칸 + 줄바꿈 + 들여쓰기)의 첫 글자만 빈칸으로 바꾸고 나머지는 지운다
  const joints: number[] = []
  const gone: Array<[number, number]> = []
  for (const m of normalizeForDetect(text).matchAll(LINE_JOINT_RE)) {
    joints.push(m.index as number)
    if (m[0].length > 1) gone.push([(m.index as number) + 1, (m.index as number) + m[0].length])
  }
  if (!joints.length || !numeric.length) return found
  const chars = text.split("")
  for (const j of joints) chars[j] = " "
  const flat = chars.join("")
  const added: RedactHit[] = []
  for (const h of detectWithout(flat, [...invisibleRanges(flat), ...gone].sort((a, b) => a[0] - b[0]), numeric, maskChar)) {
    const end = h.index + h.length
    if (!joints.some((j) => j >= h.index && j < end) || found.some((o) => h.index < o.index + o.length && o.index < end)) continue
    // 가린 글의 줄바꿈 자리는 원문 글자로 되돌린다
    const masked = h.masked.split("")
    for (const j of joints) if (j >= h.index && j < end) masked[j - h.index] = text[j]
    added.push({ ...h, masked: masked.join("") })
  }
  return added.length ? [...found, ...added].sort((a, b) => a.index - b.index) : found
}

// ─── 마크다운 인라인 표지 (표 머리글 문맥은 redact-table.ts) ──

/**
 * 인라인 서식 표지 — 굵게·취소선·밑줄/HTML 강조 태그·백슬래시 이스케이프. 번호 한가운데 끼어도
 * (run 경계에서 굵게가 바뀐 "010-98**76-5431**", 이스케이프된 가림표 "900101-1\\*\\*…") 탐지되게
 * 지운 사본에서 찾고, 마스킹은 원문 글자 자리에만 입힌다 (표지는 그대로).
 * 항상 표지: ** __ ~~ (3개 이상 연속은 가림표일 수 있어 제외), 속성 없는 인라인 태그(href 속 값은 탐지
 * 대상으로 남긴다), 백슬래시 이스케이프.
 */
const MD_ALWAYS_MARKER_RE = new RegExp([
  "(?<!\\*)\\*\\*(?!\\*)", "(?<!_)__(?!_)", "(?<!~)~~(?!~)",
  "<\\/?(?:u|b|i|s|em|strong|sup|sub|del|span|mark|small|big|ins|strike|tt|code|kbd|samp|var|q|cite|abbr|dfn)>",
  "\\\\(?=[\\\\`*_{}[\\]()#+\\-.!|~>])",
].join("|"), "g")
/**
 * 짝지어야 표지 — 홑 * · 홑 _ · *** 기울임은 단어 경계의 여는 표지와 닫는 표지가 한 줄 안에서 짝을 이룰 때만.
 * 짝 없는 것은 가림표(900101-1694***, 010-****-5678)일 수 있어 둔다.
 */
const MD_OPEN_RE = /(?<![\w*\\])(\*\*\*|\*|_)(?=[0-9A-Za-z０-９])/g
const MD_CLOSE_RE = /(?<=[0-9A-Za-z０-９])(\*\*\*|\*|_)(?![\w*])/g

/** 마크다운 한 줄의 인라인 서식 표지 범위 [시작, 끝) — 오름차순 */
export function mdMarkerRanges(line: string): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const m of line.matchAll(MD_ALWAYS_MARKER_RE)) out.push([m.index as number, (m.index as number) + m[0].length])
  const taken = (a: number, b: number): boolean => out.some(([s, e]) => a < e && b > s)
  const closes = [...line.matchAll(MD_CLOSE_RE)].filter((m) => !taken(m.index as number, (m.index as number) + m[0].length))
  let from = 0
  for (const o of line.matchAll(MD_OPEN_RE)) {
    const os = o.index as number
    const oe = os + o[0].length
    if (os < from || taken(os, oe)) continue
    const c = closes.find((m) => (m.index as number) >= oe && m[0] === o[0])
    if (!c) continue
    out.push([os, oe], [c.index as number, (c.index as number) + c[0].length])
    from = (c.index as number) + c[0].length
  }
  return out.sort((a, b) => a[0] - b[0])
}

/**
 * 폭 없는 글자: 폭 없는 빈칸·이음·끊음(U+200B~200D), 방향 표지(U+200E·200F·202A~202E·2066~2069), 낱말 잇기·보이지 않는
 * 연산자(U+2060~2064), 줄 나눔 권고 붙임표(U+00AD), 몽골어 모음 구분(U+180E), 바이트 순서 표지(U+FEFF).
 * 번호·전자우편 한가운데 끼면("010-1234-" + U+200B + "5678") 어느 룰에도 안 걸려서, 뺀 사본에서 찾고 자리·가림은 원문으로 되돌린다
 */
const INVISIBLE_RE = new RegExp("[" + [[0xad], [0x180e], [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x2064], [0x2066, 0x2069], [0xfeff]]
  .map((r) => r.map((c) => String.fromCharCode(c)).join("-")).join("") + "]", "g")

/** 폭 없는 글자 범위 [시작, 끝), 오름차순 */
function invisibleRanges(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const m of text.matchAll(INVISIBLE_RE)) out.push([m.index as number, (m.index as number) + 1])
  return out
}

/** 마크다운 한 줄 탐지: 인라인 표지·폭 없는 글자를 지운 사본에서 찾아 원문 오프셋·마스킹으로 되돌린다 */
function detectMarkdownLine(
  line: string, rules: readonly RedactRule[], maskChar: string, headerAt?: (index: number) => string | undefined,
  modelSpans?: readonly ModelSpan[],
): RedactHit[] {
  const markers = [...mdMarkerRanges(line), ...invisibleRanges(line)].sort((a, b) => a[0] - b[0])
  return detectWithout(line, markers, rules, maskChar, headerAt, modelSpans)
}

/**
 * 남길 글을 뺀 걸린 곳. 탐지처럼 표지·폭 없는 글자(markers)를 지운 글로 맞댄다: 마크다운 "010-98**76-5431**" 의 걸린 글에는 굵게 표지가
 * 끼어 남길 번호와 다르게 보였는데, 파일 글에는 표지가 없어 파일은 남기고 본문은 가렸다(재검사가 그것을 잔존으로 셌다)
 */
function withoutKept(line: string, markers: ReadonlyArray<[number, number]>, hits: RedactHit[], keep: RedactKeep): RedactHit[] {
  line = line.replace(/<br>/g, "    ") // 칸 안에서 줄이 갈린 값은 빈칸으로 이어 맞댄다: 파일에서는 남기고 본문에서만 가렸다
  if (markers.length === 0) return hits.filter((h) => !keep(line.slice(h.index, h.index + h.length), line, h.index))
  let clean = ""
  const at: number[] = new Array(line.length + 1).fill(-1)
  let cursor = 0
  for (const [ms, me] of markers) {
    if (me <= cursor) continue
    for (let i = cursor; i < Math.max(cursor, ms); i++) { at[i] = clean.length; clean += line[i] }
    cursor = Math.max(cursor, me)
  }
  for (let i = cursor; i < line.length; i++) { at[i] = clean.length; clean += line[i] }
  return hits.filter((h) => {
    let start = -1, value = ""
    for (let i = h.index; i < h.index + h.length; i++) if (at[i] >= 0) { if (start < 0) start = at[i]; value += line[i] }
    return start < 0 || !keep(value, clean, start)
  })
}

/** 글 한 단위(redactText 와 같은 탐지)에서 걸린 곳 가운데 남길 글을 뺀다: 파일 안 글 단위 탐지(redact-scrub findPii)용 */
export function dropKeptHits(text: string, hits: RedactHit[], keep: RedactKeep): RedactHit[] {
  return withoutKept(text, invisibleRanges(text), hits, keep)
}

/** 범위(오름차순·겹치지 않음)를 지운 사본에서 찾아 원문 오프셋·마스킹으로 되돌린다. 지운 글자는 가린 결과에도 그대로 남는다 */
function detectWithout(
  line: string, markers: ReadonlyArray<[number, number]>, rules: readonly RedactRule[], maskChar: string,
  headerAt?: (index: number) => string | undefined, modelSpans?: readonly ModelSpan[],
): RedactHit[] {
  if (markers.length === 0) return detect(line, rules, maskChar, headerAt, modelSpans)
  let clean = ""
  const map: number[] = []
  let cursor = 0
  const keep = (to: number): void => {
    clean += line.slice(cursor, to)
    for (let i = cursor; i < to; i++) map.push(i)
  }
  for (const [ms, me] of markers) {
    keep(ms)
    cursor = me
  }
  keep(line.length)
  // 모델 스팬도 표지를 지운 사본 좌표로 옮긴다 (스팬 안 표지는 빠지고 양 끝은 남은 글자로 맞춘다).
  // map 은 오름차순이라 양 끝을 이분 찾기로: 스팬마다 map 을 처음부터 훑으면 스팬 수 × 글 길이였다(80만 자·스팬 8천 개 7배)
  let cleanSpans: ModelSpan[] | undefined
  if (modelSpans?.length) {
    cleanSpans = []
    // map[k] >= x 인 첫 k
    const lowerBound = (x: number): number => {
      let lo = 0, hi = map.length
      while (lo < hi) { const mid = (lo + hi) >> 1; if (map[mid] < x) lo = mid + 1; else hi = mid }
      return lo
    }
    for (const s of modelSpans) {
      const a = lowerBound(s.index)
      const b = lowerBound(s.index + s.length)
      if (a < b) cleanSpans.push({ ...s, index: a, length: b - a })
    }
  }
  const hits = detect(clean, rules, maskChar, headerAt ? (i) => headerAt(map[i] ?? i) : undefined, cleanSpans)
  return hits.map((h) => {
    const start = map[h.index]
    const end = map[h.index + h.length - 1] + 1
    const chars = line.slice(start, end).split("")
    for (let k = 0; k < h.length; k++) {
      if (h.masked[k] !== clean[h.index + k]) chars[map[h.index + k] - start] = maskChar
    }
    return { rule: h.rule, masked: chars.join(""), index: start, length: end - start }
  })
}

/**
 * data:image/... URI 구간만 같은 길이 공백으로 치환한다.
 * base64 페이로드의 숫자열이 phone 등에 오탐되어 이미지가 깨지는 것은 막으면서,
 * 같은 줄의 일반 텍스트 PII 와 `data:image/` 문자열을 언급한 문장은 정상 탐지·마스킹한다.
 * 진짜 그림 자료만 비운다: base64 글자 16자 이상, 또는 그대로 적은 SVG. "data:image/png,담당자:010-…" 처럼 자료가 아닌 글을 비우면 번호를 놓친다
 */
const DATA_IMAGE_URI_RE = /data:image\/(?:[\w.+-]+(?:;[\w.+-]+=[\w.+-]+)*;base64,([A-Za-z0-9+/%]+)={0,2}|svg\+xml(?:;[\w.+-]+(?:=[\w.+-]+)?)*,[!#$%&*-;=?-{}~]+)/gi

export function blankDataImageUris(text: string): string {
  if (!/data:image\//i.test(text)) return text
  return text.replace(DATA_IMAGE_URI_RE, (m, base64?: string) => base64 !== undefined && base64.length < 16 ? m : " ".repeat(m.length))
}

/**
 * 마크다운 문서 전용 래퍼 — base64 이미지(data URI) 구간만 마스킹에서 제외한다.
 * base64 페이로드의 숫자열이 phone 등에 오탐되면 이미지가 깨지기 때문.
 * 표 셀은 열 머리글("주민등록번호"·"계좌번호" …)을 라벨 문맥으로 쓰고, 인라인 서식 표지(**·\\ 이스케이프 등)가
 * 번호를 갈라도 잡는다. hits의 index는 문서 전체 기준 절대 오프셋으로 환산된다 (masked 에는 표지가 그대로).
 */
export function redactMarkdown(markdown: string, options?: RedactOptions): RedactTextResult {
  const maskChar = options?.maskChar ?? "●"
  assertMaskChar(maskChar)
  const rules = options?.rules ?? DEFAULT_REDACT_RULES
  const lines = markdown.split("\n")
  const headerAt = headerLookup(markdown)
  const hits: RedactHit[] = []
  const keep = redactKeepMatcher(options?.keep)
  let kept = 0
  const spans = options?.modelSpans
  // 스팬을 시작 자리 차례로 한 번 훑는다: 줄마다 스팬 전체를 거르면 줄 수 × 스팬 수였다.
  // active = 이 줄 끝 앞에서 시작해 아직 안 끝난 스팬의 원래 순번. 줄 안 차례는 원래 순서 그대로(detect 는 먼저 온 스팬이 자리를 차지한다)
  // (index 가 NaN 인 스팬은 종전에도 어느 줄에도 들지 않았다. 정렬에 넣으면 뒤 스팬의 차례를 막는다)
  const order = spans ? spans.map((_, k) => k).filter((k) => !Number.isNaN(spans[k].index)).sort((a, b) => spans[a].index - spans[b].index) : []
  let next = 0
  let active: number[] = []
  let offset = 0
  const outLines = lines.map((line) => {
    if (line === "" || rules.length === 0) {
      offset += line.length + 1
      return line
    }
    const scanLine = blankDataImageUris(line)
    // 문서 오프셋의 모델 스팬을 이 줄 좌표로 (줄을 넘는 스팬은 줄마다 잘린 조각으로)
    const lineEnd = offset + line.length
    let lineSpans: ModelSpan[] | undefined
    if (spans) {
      while (next < order.length && spans[order[next]].index < lineEnd) active.push(order[next++])
      active = active.filter((k) => spans[k].index + spans[k].length > offset)
      lineSpans = active.slice().sort((a, b) => a - b).map((k) => {
        const s = spans[k]
        const a = Math.max(s.index, offset)
        return { ...s, index: a - offset, length: Math.min(s.index + s.length, lineEnd) - a }
      })
    }
    const base = offset
    const found = detectMarkdownLine(scanLine, rules, maskChar, (at) => headerAt(base + at), lineSpans)
    const lineHits = keep && found.length ? withoutKept(scanLine, [...mdMarkerRanges(scanLine), ...invisibleRanges(scanLine)].sort((a, b) => a[0] - b[0]), found, keep) : found
    kept += found.length - lineHits.length
    for (const h of lineHits) hits.push({ ...h, index: h.index + offset })
    offset += line.length + 1
    return applyHits(line, lineHits)
  })
  return { text: outLines.join("\n"), hits, ...(keep ? { kept } : {}) }
}
