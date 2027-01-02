/**
 * 문서 파일 마스킹 공용 도구 — 텍스트 단위 탐지(룰 + 리터럴), 바이너리 안 문자열 조각 훑기,
 * 빈 미리보기 이미지. redact-hwpx.ts·redact-hwp5.ts 가 쓰고 redact-doc.ts 가 묶는다.
 */

import cfb from "cfb"
import JSZip from "jszip"
import { detectPlain, normalizeForDetect, mdMarkerRanges, dropKeptHits, type RedactRule, type RedactHit } from "./redact.js"
import { nameParticleAt, nameTitleAt } from "./redact-name-address.js"
import type { RedactKeep } from "./redact-keep.js"
import { crossCellPii } from "./redact-cells.js"
import { headingTracker } from "./redact-table.js"
import { deflateSync, inflateSync } from "zlib"

/** PNG 압축 텍스트 청크(zTXt·iTXt) 해제 상한 — 작은 청크가 수 GB 로 풀리는 폭탄으로 개인정보 지우기가 죽지 않게 */
const PNG_TEXT_MAX = 16 * 1024 * 1024
import { readZipEntry } from "./hwpx/parser-shared.js"
import { assertCfbLibraryInput } from "./hwp5/cfb-read.js"
import { isBlankUnitLine, isEvenlySpaced, isParenGap } from "./table/md-escape.js"
import { exifLocation, xmpLocation } from "./image/location.js"

const CFB = cfb as { parse(data: Buffer): { FileIndex: Array<{ type?: number; content?: Buffer | Uint8Array }>; FullPaths: string[] } }

/** 파일 안 위치 분류 (리포트용) */
export type RedactWhere =
  | "body" | "table" | "textbox" | "header" | "footer" | "footnote" | "endnote" | "caption" | "memo"
  | "hidden" | "field" | "attribute" | "metadata" | "preview" | "slack" | "other"

/** 파일 안에서 가린(또는 남은) PII 한 건 — 원본 값 없이 masked 만 */
export interface RedactFileHit {
  rule: RedactRule
  masked: string
  /** 컨테이너 파트 — ZIP 엔트리 이름 또는 OLE 스트림 경로 */
  part: string
  where: RedactWhere
}

// ─── 공용: 텍스트 단위 탐지 + 리터럴 ───────────────────

/** 본문 마크다운에서 라벨·표 머리글 문맥으로 찾은 값 — 문맥 없는 파일 위치(미리보기·다른 셀)에서도 가린다 */
export interface Literal {
  norm: string
  value: string
  masked: string
  rule: RedactRule
  /** 본문에서 줄바꿈 하나로 맞닿은 앞·뒤 낱말. 한컴 미리보기는 강제 줄바꿈을 없애 값이 이 낱말과 붙는다 (tightLiterals) */
  before?: Set<string>
  after?: Set<string>
}

export interface ScrubCtx {
  rules: readonly RedactRule[]
  maskChar: string
  literals: readonly Literal[]
  /** 남길 글(redact-keep.ts): 글 단위 탐지(findPii)에서 뺀다. keepList 는 그 원래 목록(마크다운 재검사가 redactMarkdown 에 넘긴다) */
  keep?: RedactKeep
  keepList?: readonly string[]
  /** 주면 규칙으로 찾은 값을 정규화한 글 기준으로 모은다: 본문 마크다운에 없던 값(머리말·미리보기)도 파일 전체에서 다시 찾게 (redact-doc.ts) */
  found?: Map<string, Literal>
}

/** 어떤 룰도 못 걸리는 텍스트 빠른 배제 — "@" 가 없고 숫자가 4개 미만 (바이너리 문자열 조각 대부분) */
function cannotContainPii(text: string): boolean {
  if (text.includes("@") || text.includes("＠")) return false
  let digits = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if ((c >= 0x30 && c <= 0x39) || (c >= 0xff10 && c <= 0xff19)) { if (++digits >= 4) return false }
  }
  return true
}

/**
 * 리터럴 색인 — 정규화 값 앞 6글자 → 후보 (긴 값 우선), 6글자보다 짧은 값(인명 "홍길동")은 앞 2글자로 따로.
 * 후보는 길이별 값 사전으로 둔다: 앞 글자가 같은 값이 많으면(명부 1만 5천 줄의 "김가…" 이름 3천 개, "서울특별시 …" 주소)
 * 자리마다 후보를 하나씩 맞대 보던 것이 본문 길이 × 후보 수였다. 이제 자리마다 후보 길이 가짓수만큼만 본다.
 * 목록마다 1회
 */
const LIT_KEY = 6
const LIT_KEY_SHORT = 2
/** 앞 글자가 같은 후보: 길이(긴 것부터)와 값 → 리터럴 (같은 값이 둘이면 앞의 것) */
interface LitBucket { lens: number[]; byNorm: Map<string, Literal> }
const literalIndex = new WeakMap<readonly Literal[], { long: Map<string, LitBucket>; short: Map<string, LitBucket> }>()
function literalBuckets(lits: readonly Literal[]): { long: Map<string, LitBucket>; short: Map<string, LitBucket> } {
  let m = literalIndex.get(lits)
  if (!m) {
    m = { long: new Map(), short: new Map() }
    for (const l of [...lits].sort((a, b) => b.norm.length - a.norm.length)) {
      const short = l.norm.length < LIT_KEY
      const k = l.norm.slice(0, short ? LIT_KEY_SHORT : LIT_KEY)
      const map = short ? m.short : m.long
      let b = map.get(k)
      if (!b) map.set(k, (b = { lens: [], byNorm: new Map() }))
      if (b.byNorm.has(l.norm)) continue
      b.byNorm.set(l.norm, l)
      if (b.lens[b.lens.length - 1] !== l.norm.length) b.lens.push(l.norm.length)
    }
    literalIndex.set(lits, m)
  }
  return m
}

const isAlnum = (c: string | undefined): boolean => c !== undefined && /[0-9A-Za-z]/.test(c)
const isHangul = (c: string | undefined): boolean => c !== undefined && c >= "가" && c <= "힣"

/**
 * 리터럴 경계 — 영숫자에 붙은 번호는 더 긴 코드의 일부, 한글로 시작·끝나는 값(인명·주소)은 낱말 한가운데가
 * 아니어야 한다: 앞 글자가 한글이 아니고, 뒤는 한글이 아니거나 조사·호칭·직함("홍길동은", "홍길동씨", "홍길동과장"). 숫자 뒤 한 글자로 끝난 값("… 1004호")은
 * 뒤에 무엇이 붙어도 그 값이다("1004호소재")
 */
const opensWord = (norm: string, i: number): boolean => !(isAlnum(norm[i]) && isAlnum(norm[i - 1])) && !(isHangul(norm[i]) && isHangul(norm[i - 1]))
const closesWord = (norm: string, end: number): boolean => !(isAlnum(norm[end - 1]) && isAlnum(norm[end]))
  && (!isHangul(norm[end - 1]) || !isHangul(norm[end]) || nameParticleAt(norm, end) || nameTitleAt(norm, end) || /\d[가-힣]$/.test(norm.slice(end - 2, end)))

/**
 * 텍스트 안 리터럴 위치 (영숫자·한글 낱말 경계, 앞에서부터). 앞의 값 안에 다 드는 것은 빼고, 앞의 값보다 뒤로 더 나간 것은 겹쳐도 준다.
 * opened: 규칙이 값의 시작으로 본 자리. 이름표에 붙여 적은 값("소재지자양로 117")은 낱말 한가운데여도 거기서 시작한다
 */
export function findLiterals(norm: string, lits: readonly Literal[], opened?: (i: number) => boolean): Array<{ index: number; lit: Literal }> {
  const out: Array<{ index: number; lit: Literal }> = []
  if (lits.length === 0) return out
  const { long, short } = literalBuckets(lits)
  const hit = (cand: LitBucket | undefined, i: number): Literal | undefined => {
    if (!cand) return undefined
    for (const len of cand.lens) {
      const l = cand.byNorm.get(norm.slice(i, i + len))
      if (l && closesWord(norm, i + len)) return l
    }
    return undefined
  }
  let done = 0
  for (let i = 0; i + LIT_KEY_SHORT <= norm.length; i++) {
    if (!opensWord(norm, i) && !opened?.(i)) continue
    const lit = (long.size > 0 ? hit(long.get(norm.slice(i, i + LIT_KEY)), i) : undefined)
      ?? (short.size > 0 ? hit(short.get(norm.slice(i, i + LIT_KEY_SHORT)), i) : undefined)
    if (!lit || i + lit.norm.length <= done) continue
    out.push({ index: i, lit })
    done = i + lit.norm.length
  }
  return out
}

/** 리터럴을 만들고 찾을 때 보는 글: 탐지용 정규화에 더해 탭과 마크다운 칸 안 줄바꿈(<br>)도 빈칸으로 (길이는 그대로) */
const flat = (text: string): string => normalizeForDetect(text).replace(/\t/g, " ").replace(/<br>/g, "    ")

/** 인명·주소 룰 — 번호가 없는 글에서도 찾아야 해서 빠른 배제(숫자·@)를 쓸 수 없다 */
const TEXT_RULES: ReadonlySet<RedactRule> = new Set(["name", "address"])

/**
 * 바이너리에서 캐낸 문자열 조각용 — 인명·주소 룰은 빼고 번호형 룰과 리터럴만. 압축·이진 데이터를 UTF-16 으로 읽으면
 * 한자·한글이 섞인 긴 조각이 되고, "…님"·"…씨" 앞 한자 몇 글자가 이름 모양이 된다(코퍼스 HWP 원시 바이트 재검사
 * 799건이 전부 이것). 본문에서 찾은 이름·주소는 리터럴로 여기서도 가린다
 */
function binaryCtx(ctx: ScrubCtx): ScrubCtx {
  return ctx.rules.some((r) => TEXT_RULES.has(r)) ? { ...ctx, rules: ctx.rules.filter((r) => !TEXT_RULES.has(r)) } : ctx
}

/**
 * 텍스트 한 단위(문단·텍스트 노드·줄)에서 PII 위치 — 룰 탐지 + 리터럴 일치.
 * 반환 hit 의 masked 는 text 원문 글자에 마스킹을 입힌 것 (길이 동일). headerAt 은 자리 → 열 머리 글 (표 칸 글을 볼 때).
 */
export function findPii(text: string, ctx: ScrubCtx, headerAt?: (index: number) => string | undefined): RedactHit[] {
  // 빠른 배제는 번호형 룰에만 — 리터럴(짧은 이름 포함)은 따로 본다
  const textRules = ctx.rules.some((r) => TEXT_RULES.has(r))
  const found = !text || ctx.rules.length === 0 || (!textRules && (text.length < 5 || cannotContainPii(text))) ? []
    : detectPlain(text, ctx.rules, ctx.maskChar, headerAt)
  const hits = ctx.keep ? dropKeptHits(text, found, ctx.keep) : found
  if (ctx.found) for (const h of hits) {
    const lit = literalOf(h.rule, text.slice(h.index, h.index + h.length), h.masked)
    if (lit && !ctx.found.has(lit.norm)) ctx.found.set(lit.norm, lit)
  }
  return addLiterals(text, hits, ctx)
}

/**
 * 규칙이 찾은 곳(found)에 본문에서 찾은 값(리터럴)이 나온 곳을 더한다. 겹치면 한 곳으로 합친다(mergeHits): 두 칸 띄운 "자양로 117,  101동 1004호" 는
 * 규칙이 "자양로 117" 까지만 찾고, 줄이 갈린 "광진구⏎자양로 117,  101동 1004호" 는 규칙이 찾은 곳과 본문의 값이 엇갈린다. 한쪽만 가리면 동·호가 파일에
 * 남는데 잔존은 0 이었다
 */
export function addLiterals(text: string, found: RedactHit[], ctx: ScrubCtx): RedactHit[] {
  if (ctx.literals.length === 0) return found
  const { keep, maskChar } = ctx
  const lits: RedactHit[] = []
  /** at: 찾은 글 자리 → text 자리. 남길 글이면 뺀다 (폭 없는 글자는 탐지처럼 빼고 맞댄다) */
  const add = (index: number, lit: Literal, at: (i: number) => number): void => {
    const start = at(index), end = at(index + lit.norm.length - 1) + 1
    const chars = text.slice(start, end).split("")
    for (let k = 0; k < lit.norm.length; k++) if (lit.masked[k] !== lit.value[k]) chars[at(index + k) - start] = maskChar
    const h: RedactHit = { rule: lit.rule, masked: chars.join(""), index: start, length: end - start }
    if (!keep || dropKeptHits(text, [h], keep).length > 0) lits.push(h)
  }
  const norm = flat(text), starts = new Set(found.map((h) => h.index))
  for (const { index, lit } of findLiterals(norm, ctx.literals, (i) => starts.has(i))) add(index, lit, (i) => i)
  // 파서가 내보내는 모양 — 두 칸 이상 공백은 한 칸("하늘아파트  204동"), 균등배분 글("홍 길 동")은 붙인 값이라 리터럴도
  // 그 모양이다. 그렇게 본 사본에서 찾아 원문 자리로 되돌린다 (공백은 그대로, 글자만 가림)
  const view = parserView(norm)
  if (view) for (const { index, lit } of findLiterals(view.text, ctx.literals, (i) => starts.has(view.pos[i]))) add(index, lit, (i) => view.pos[i])
  return lits.length > 0 ? mergeHits(text, [...found, ...lits], new Set(found)) : found
}

/** 겹친 곳을 한 곳으로 합친다: 어느 쪽이든 가린 글자는 가린다. 규칙이 찾은 곳(rules) 안에 다 드는 것은 버린다 (규칙의 가린 꼴 그대로) */
function mergeHits(text: string, hits: readonly RedactHit[], rules?: ReadonlySet<RedactHit>): RedactHit[] {
  const out: RedactHit[] = []
  for (const h of [...hits].sort((a, b) => a.index - b.index || b.length - a.length)) {
    const last = out[out.length - 1]
    const end = last ? last.index + last.length : 0
    if (!last || h.index >= end) { out.push(h); continue }
    if (h.index + h.length <= end && rules?.has(last)) continue
    const chars = text.slice(last.index, Math.max(end, h.index + h.length)).split("")
    for (const x of [last, h]) for (let k = 0; k < x.length; k++) if (x.masked[k] !== text[x.index + k]) chars[x.index - last.index + k] = x.masked[k]
    out[out.length - 1] = { rule: (h.length > last.length ? h : last).rule, masked: chars.join(""), index: last.index, length: chars.length }
  }
  return out
}

/** 한컴이 미리보기 글을 자르는 길이(1,023자 남짓) 근처. 이보다 짧은 미리보기 글은 잘리지 않았다 */
const PREVIEW_CUT = 1000

/** 글(norm)과 거기서 빈칸·줄바꿈을 뺀 글(tight), 뺀 글 글자마다의 원래 자리(at) */
interface Squeezed { norm: string; tight: string; at: number[] }
function squeezed(text: string): Squeezed {
  const norm = flat(text), at: number[] = []
  for (let i = 0; i < norm.length; i++) if (!/\s/.test(norm[i])) at.push(i)
  return { norm, tight: at.map((i) => norm[i]).join(""), at }
}

/**
 * 빈칸을 뺀 글의 i 번째 글자에서 시작하는 값의 걸림 (글이 먼저 끝나면 거기까지). 낱말 경계는 원래 글에서 보되 본문에서 줄바꿈으로 맞닿았던 낱말은 붙어 있어도 된다.
 * 값에 없는 빈칸이 낀 자리와, 띄어 적은 이름("이 산")을 붙인 자리("이산")는 다른 글이라 null
 */
function tightHit(text: string, { norm, tight, at }: Squeezed, i: number, l: Literal, maskChar: string): RedactHit | null {
  if (!opensWord(norm, at[i]) && ![...l.before ?? []].some((w) => tight.endsWith(w, i))) return null
  let k = i, masked = ""
  for (let j = 0; j < l.norm.length && k < at.length; j++) {
    if (l.norm[j] === " ") continue
    const gap = k > i ? text.slice(at[k - 1] + 1, at[k]) : "", spaced = l.norm[j - 1] === " "
    if (gap ? !spaced : spaced && l.rule === "name") return null
    masked += gap + (l.masked[j] !== l.value[j] ? maskChar : text[at[k]])
    k++
  }
  const end = at[k - 1] + 1
  if (!closesWord(norm, end) && ![...l.after ?? []].some((w) => tight.startsWith(w, k))) return null
  return { rule: l.rule, masked, index: at[i], length: end - at[i] }
}

/**
 * 미리보기 글에서 본문의 값을 빈칸·줄바꿈을 뺀 글끼리 맞대 찾는다. 한컴은 칸 안 문단을 빈칸으로 잇고 강제 줄바꿈은 없애서 "자양로⏎117" 이 "자양로117" 이 되고
 * 앞뒤 줄의 낱말과도 붙는다("위원장⏎홍길동" → "위원장홍길동")
 */
function tightLiterals(text: string, ctx: ScrubCtx): RedactHit[] {
  const sq = squeezed(text)
  const out: RedactHit[] = []
  for (const l of ctx.literals) {
    const v = l.norm.replace(/ /g, "")
    for (let i = sq.tight.indexOf(v); i >= 0; i = sq.tight.indexOf(v, i + 1)) {
      const h = tightHit(text, sq, i, l, ctx.maskChar)
      if (h && (!ctx.keep || dropKeptHits(text, [h], ctx.keep).length > 0)) out.push(h)
    }
  }
  return out
}

/**
 * 미리보기 글(한컴 PrvText)에서 가릴 곳: 줄 단위 탐지(findPii)와 그것이 못 찾는 것 (HWPX Preview/PrvText.txt·HWP PrvText 공용).
 * 1) 한컴은 표 한 행을 한 줄에 칸마다 "<칸 글>" 로 적는다("<주민등록번호><900101><-><1234567>"). 줄의 <…> 묶음을 칸 목록으로
 *    갈라 본문 표와 같은 기준(crossCellPii)으로 칸을 넘는 번호를 찾는다
 * 2) 한컴은 미리보기 글을 1,023자 남짓에서 자른다. 글 끝에 잘린 번호 조각("<010-2345-67")이 남으면 본문의 가린 꼴
 *    ("010-●●●●-6789")과 합쳐 번호 전체가 보인다. 본문에서 찾은 값(리터럴)의 앞부분이면 그 값의 가림 꼴대로 가린다
 * 3) 본문에서 찾은 값과 띄어쓰기·줄바꿈만 다른 것(tightLiterals), 칸 글만 떼어 보아야 보이는 것("<홍 길 동>")
 * index·length 는 text 기준(겹치지 않음), masked 는 그 구간을 가린 글(길이 같음, 칸 사이 "><"·줄바꿈은 그대로)
 */
export function previewPii(text: string, ctx: ScrubCtx): RedactHit[] {
  const own: RedactHit[] = [], out = tightLiterals(text, ctx)
  let heads: ReturnType<typeof headingTracker> | null = null
  for (const line of text.matchAll(/[^\r\n\0]+/g)) {
    for (const h of findPii(line[0], ctx)) own.push({ ...h, index: (line.index as number) + h.index })
    const groups = [...line[0].matchAll(/<([^<>]*)>/g)]
    for (const g of groups) for (const h of addLiterals(g[1], [], ctx)) out.push({ ...h, index: (line.index as number) + (g.index as number) + 1 + h.index })
    if (groups.length < 2) { heads = null; continue }
    const header = (heads ??= headingTracker())(groups.map((g, col) => ({ col, span: 1, text: g[1] })))
    const at: number[] = [] // 칸 글을 공백 하나로 이은 글 자리 → text 자리 (칸 사이는 -1)
    groups.forEach((g, i) => {
      if (i) at.push(-1)
      const start = (line.index as number) + (g.index as number) + 1
      for (let k = 0; k < g[1].length; k++) at.push(start + k)
    })
    for (const h of crossCellPii(groups.map((g, i) => ({ text: g[1], header: header[i] })), ctx)) {
      const span = at.slice(h.index, h.index + h.length).filter((j) => j >= 0)
      const start = span[0], end = span[span.length - 1] + 1
      const chars = text.slice(start, end).split("")
      for (let k = 0; k < h.length; k++) {
        const j = at[h.index + k]
        if (j >= 0 && h.masked[k] !== text[j]) chars[j - start] = ctx.maskChar
      }
      out.push({ rule: h.rule, masked: chars.join(""), index: start, length: end - start })
    }
  }
  const tail = truncatedTail(text, ctx)
  if (tail) out.push(tail)
  return mergeHits(text, [...own, ...out], new Set(own))
}

/**
 * 미리보기 글 끝(공백·">"·NUL 앞)의 잘린 값. 한컴이 잘랐을 만큼 긴 글(PREVIEW_CUT 자 이상, 코퍼스 잘린 미리보기 1,016~1,023자)에서만,
 * 본문에서 찾은 값의 앞부분(끝까지는 아님)이고 그 값의 가림 꼴로 가릴 글자가 하나라도 있을 때. 조각은 한글로 시작하면(인명) 2자,
 * 아니면 4자 이상("<수량><12" 같은 짧은 숫자는 값의 앞부분이어도 그대로). 앞 글자는 값과 이어지지 않아야 한다(영숫자 뒤 숫자·한글
 * 뒤 한글이면 다른 낱말의 일부). 빈칸은 빼고 맞댄다(두 칸 띄운 "광진구  자양로")
 */
function truncatedTail(text: string, ctx: ScrubCtx): RedactHit | null {
  if (ctx.literals.length === 0 || text.length < PREVIEW_CUT) return null
  let end = text.length
  while (end > 0 && /[\s\0>]/.test(text[end - 1])) end--
  const sq = squeezed(text.slice(0, end)), size = sq.tight.length
  let best: RedactHit | null = null, most = 0
  for (const l of ctx.literals) {
    const v = l.norm.replace(/ /g, "")
    for (let n = Math.min(v.length - 1, size); n > most && n >= (isHangul(v[0]) ? 2 : 4); n--) {
      if (sq.tight[size - n] !== v[0] || !sq.tight.endsWith(v.slice(0, n))) continue
      const h = tightHit(text, sq, size - n, l, ctx.maskChar)
      if (h && h.masked !== text.slice(h.index, end)) { best = h; most = n; break }
    }
  }
  return best
}

/**
 * 파서가 내보내는 모양으로 본 글과 원문 자리: sanitizeText 와 같은 기준. 두 칸 이상 공백은 한 칸, 균등배분(isEvenlySpaced)은 기입 빈칸 줄과 괄호 토큰 옆(isParenGap) 밖의 공백을 다 지운다.
 * 원문과 같으면 null
 */
function parserView(text: string): { text: string; pos: number[] } | null {
  if (!text.includes(" ")) return null
  // 한 칸으로 줄여 30자 이하여야 하므로 긴 글(바이너리 조각 등)은 볼 필요가 없다
  const squeeze = text.length <= 400 && isEvenlySpaced(text.replace(/ {2,}/g, " ").trim())
  if (!squeeze && !text.includes("  ")) return null
  // 기입 빈칸 줄("제 호")은 균등배분 칸에서도 sanitizeText 가 띄운 채 둔다
  const keepLine = squeeze ? text.split("\n").map(isBlankUnitLine) : []
  const pos: number[] = []
  let line = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") line++
    if (text[i] !== " " || ((!squeeze || keepLine[line] || isParenGap(text, i)) && text[i - 1] !== " ")) pos.push(i)
  }
  return { text: pos.map((i) => text[i]).join(""), pos }
}

/** 번호형은 영숫자 6개 이상(짧은 값은 흔한 숫자 조각), 인명·주소는 두 글자 이상. 표 칸 이름("| 성명 |" 열)은
 *  파일 문단에 머리글 문맥이 없어 리터럴로만 가려진다 */
const tooShortLiteral = (rule: RedactRule, norm: string): boolean =>
  TEXT_RULES.has(rule) ? norm.length < 2 : norm.replace(/[^0-9A-Za-z]/g, "").length < 6

/** 찾은 값 → 리터럴. 이어진 빈칸은 한 칸으로 적는다(addLiterals 가 글도 그렇게 본 사본에서 찾는다). 너무 짧거나 가린 글자가 없으면 null */
function literalOf(rule: RedactRule, value: string, masked: string): Literal | null {
  const norm = flat(value)
  if (norm.includes("  ")) {
    const one = (t: string): string => t.split("").filter((_, k) => norm[k] !== " " || norm[k - 1] !== " ").join("")
    return literalOf(rule, one(value), one(masked))
  }
  return tooShortLiteral(rule, norm) || masked === value ? null : { norm, value, masked, rule }
}

/** 이름과 그 번호 사이에서 줄이 갈렸나 ("자양로⏎117"·"세종대로⏎지하 2"·"자양동⏎12-3"). 어느 한쪽만으로는 흔한 글이다 */
const splitFromNumber = (a: string, b: string): boolean => /(?:[로길리가]|[가-힣]동)$/.test(flat(a)) && /^(?:(?:지하|산)\s*)?\d/.test(flat(b))

/**
 * 마크다운 탐지 결과 → 리터럴 (인라인 서식 표지 제거, 값 기준 중복 제거, 너무 짧은 값 제외). 칸 안에서 줄이 갈린 값(<br>)은 빈칸으로 이은 글이다:
 * 파일의 칸 글도 문단 사이·강제 줄바꿈을 빈칸 한 칸으로 본다
 */
export function literalsFromMarkdown(markdown: string, hits: readonly RedactHit[]): Literal[] {
  const out = new Map<string, Literal>()
  const add = (rule: RedactRule, value: string, masked: string, before?: string, after?: string): void => {
    const made = literalOf(rule, value, masked)
    if (!made) return
    const lit = out.get(made.norm) ?? made
    out.set(lit.norm, lit)
    if (before) (lit.before ??= new Set()).add(flat(before))
    if (after) (lit.after ??= new Set()).add(flat(after))
  }
  const lineMarkers = new Map<number, Array<[number, number]>>()
  for (const h of hits) {
    const rawValue = markdown.slice(h.index, h.index + h.length)
    // 표지 글자는 masked 에서도 같은 자리에 그대로 있다 — 같은 자리를 둘 다에서 뺀다 (짝 판정은 줄 전체로)
    const lineStart = markdown.lastIndexOf("\n", h.index - 1) + 1
    let ranges = lineMarkers.get(lineStart)
    if (!ranges) {
      const lineEnd = markdown.indexOf("\n", h.index)
      ranges = mdMarkerRanges(markdown.slice(lineStart, lineEnd < 0 ? undefined : lineEnd))
      lineMarkers.set(lineStart, ranges)
    }
    const drop = new Set<number>()
    for (const [ms, me] of ranges) {
      for (let p = ms + lineStart; p < me + lineStart; p++) if (p >= h.index && p < h.index + h.length) drop.add(p - h.index)
    }
    const value = rawValue.split("").filter((_, k) => !drop.has(k)).join("")
    const masked = h.masked.split("").filter((_, k) => !drop.has(k)).join("")
    // 줄이 갈린 값은 이은 글로, 줄마다도 따로(그 줄만 다시 적은 자리). 이름과 번호가 갈린 줄·짧은 숫자뿐인 줄은 흔한 글이라 이은 글로만 찾는다
    let at = 0
    const lines: Array<{ value: string; masked: string }> = []
    for (const piece of value.split("<br>")) {
      const from = at + (piece.length - piece.trimStart().length), part = piece.trim()
      at += piece.length + 4
      if (part) lines.push({ value: part, masked: masked.slice(from, from + part.length) })
    }
    const end = h.index + h.length
    add(h.rule, lines.map((l) => l.value).join(" "), lines.map((l) => l.masked).join(" "),
      /([^\s|<>*]+)[* \t]*(?:<br>|\n)[* \t]*$/.exec(markdown.slice(Math.max(0, h.index - 60), h.index))?.[1],
      /^[* \t]*(?:<br>|\n)[* \t]*([^\s|<>*]+)/.exec(markdown.slice(end, end + 60))?.[1])
    if (lines.length > 1) lines.forEach((l, i) => {
      if ((i > 0 && splitFromNumber(lines[i - 1].value, l.value)) || (i + 1 < lines.length && splitFromNumber(l.value, lines[i + 1].value))) return
      if (/[가-힣A-Za-z@]/.test(flat(l.value)) || l.value.length >= 6) add(h.rule, l.value, l.masked)
    })
  }
  return [...out.values()]
}

// ─── 공용: 빈 미리보기 이미지 ────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, "ascii")
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crc])
}

/** 같은 크기의 흰 PNG (8bit 회색조) */
function blankPng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 0 // grayscale
  const row = Buffer.alloc(width + 1, 0xff)
  row[0] = 0 // filter none
  const raw = Buffer.alloc(row.length * height)
  for (let y = 0; y < height; y++) row.copy(raw, y * row.length)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", new Uint8Array(0)),
  ])
}

/** 논리 화면만 원본 크기인 흰 GIF (1×1 흰 프레임 + 흰 배경) */
function blankGif(width: number, height: number): Buffer {
  const b = Buffer.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0x80, 0, 0, // GIF89a, 화면 크기, 전역 팔레트 2색
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, // 이미지 1×1 @(0,0)
    0x02, 0x02, 0x44, 0x01, 0x00, 0x3b, // LZW: clear·0·end, 트레일러
  ])
  b.writeUInt16LE(Math.min(width, 0xffff), 6)
  b.writeUInt16LE(Math.min(height, 0xffff), 8)
  return b
}

/**
 * 미리보기 이미지(첫 쪽 렌더) → 같은 크기의 흰 이미지. 724×1024 급이라 본문 글자가 읽힌다 — PII 를
 * 가린 문서라면 함께 지운다. 한컴은 저장할 때 다시 만든다. 모르는 형식은 null(호출자가 미검사로 알린다).
 * JPEG 은 흰 PNG 로 바꾼다: 한컴 저장본의 미리보기는 PNG·GIF·JPEG 이 섞여 있고 형식은 내용으로 가린다. 종전엔 JPEG(공공기관 결재문서
 * HWP 45건 중 10건)을 모르는 형식으로 보고 첫 쪽 그림을 그대로 두었다
 */
export function blankPreviewImage(img: Uint8Array): Buffer | null {
  const b = Buffer.from(img.buffer, img.byteOffset, img.byteLength)
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47) {
    const w = b.readUInt32BE(16)
    const h = b.readUInt32BE(20)
    if (w > 0 && h > 0 && w <= 8192 && h <= 8192) return blankPng(w, h)
    return blankPng(1, 1)
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    // 크기는 프레임 머리(SOF0~15, DHT·JPG·DAC 제외)의 높이·폭
    for (let o = 2; o + 9 <= b.length && b[o] === 0xff;) {
      const m = b[o + 1]
      if (m === 0xff) { o++; continue }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        const h = b.readUInt16BE(o + 5), w = b.readUInt16BE(o + 7)
        return w > 0 && h > 0 && w <= 8192 && h <= 8192 ? blankPng(w, h) : blankPng(1, 1)
      }
      if (m === 0xda) break
      o += 2 + b.readUInt16BE(o + 2)
    }
    return blankPng(1, 1)
  }
  if (b.length >= 10 && b.toString("latin1", 0, 3) === "GIF") return blankGif(b.readUInt16LE(6), b.readUInt16LE(8))
  if (b.length >= 26 && b.toString("latin1", 0, 2) === "BM") {
    // BMP — 헤더·팔레트 유지, 화소 배열만 0xFF (24/32bit 는 흰색, 팔레트형은 마지막 색)
    const out = Buffer.from(b)
    const pixelOffset = out.readUInt32LE(10)
    if (pixelOffset > 0 && pixelOffset < out.length) out.fill(0xff, pixelOffset)
    return out
  }
  return null
}

// ─── 공용: UTF-16LE / 1바이트 문자열 조각 훑기 ────────────

const isTextUnit = (u: number): boolean =>
  (u >= 0x20 && u < 0x7f) || (u >= 0xa0 && u <= 0xd7ff) || (u >= 0xe000 && u <= 0xfffd) || u === 0x09

/**
 * 서식 데이터 연결 경로 — 셀·누름틀 이름으로 쓰이는 XPath 꼴("./DataArea/…/Job.Code@code.Name").
 * 이메일 모양이 섞여 있어도 PII 가 아니고, 가리면 fill_form 이 이름으로 찾던 필드가 끊긴다.
 * 경로 꼴(./ 로 시작·[n]/ 포함)이거나 대문자 "X.Code@code.Name" 꼴만 — 소문자 실주소(hong@code.org)는 아니다.
 * 속성값·HWP5 레코드 문자열(셀 이름·필드 데이터)에서만 건너뛴다 — 본문·미리보기 텍스트는 그대로 검사
 */
export function isBindingPath(s: string): boolean {
  const t = s.trim()
  return /^\.?\/[^\s]*\//.test(t) || /^[^\s]*\[\d+\][^\s]*\//.test(t) || /[A-Za-z]\.Code@code\.[A-Z]/.test(t)
}

/**
 * 바이너리 레코드·스트림 안의 UTF-16LE 문자열 조각을 찾아 PII 를 같은 길이로 가린다 (buf 제자리 수정).
 * 짝수·홀수 정렬을 모두 본다 — 길이 접두 문자열이 홀수 오프셋에서 시작하는 레코드가 있다(필드 명령).
 * 엉뚱한 정렬로 읽은 ASCII 문자열은 U+3xxx 대 한자처럼 풀려 숫자 패턴이 생기지 않는다.
 * skipBinding: 데이터 연결 경로 조각은 건너뛴다 (HWP5 셀·필드 레코드용)
 */
export function scrubUtf16Runs(
  buf: Buffer, ctx: ScrubCtx, mode: "mask" | "check", onHit: (h: RedactHit) => void, skipBinding = false,
): boolean {
  let changed = false
  const mc = ctx.maskChar.charCodeAt(0)
  // 조각은 6글자부터 룰 탐지. 본문에서 찾은 짧은 이름 리터럴("홍길동")이 있으면 2~5글자 조각은 리터럴만
  // 본다(요약 정보 작성자 칸 등) — 짧은 조각에 룰을 돌릴 문맥은 없다
  const minRun = ctx.literals.some((l) => l.norm.length < 6) ? 2 : 6
  const literalOnly: ScrubCtx = { ...ctx, rules: [] }
  const binCtx = binaryCtx(ctx)
  for (let align = 0; align < 2; align++) {
    let runStart = -1
    let text = ""
    const flush = (): void => {
      if (runStart >= 0 && text.length >= minRun && !(skipBinding && isBindingPath(text))) {
        for (const h of findPii(text, text.length >= 6 ? binCtx : literalOnly)) {
          onHit(h)
          if (mode !== "mask") continue
          const orig = text.slice(h.index, h.index + h.length)
          for (let k = 0; k < h.length; k++) {
            if (h.masked[k] !== orig[k]) { buf.writeUInt16LE(mc, runStart + (h.index + k) * 2); changed = true }
          }
        }
      }
      runStart = -1
      text = ""
    }
    for (let off = align; off + 1 < buf.length; off += 2) {
      const u = buf.readUInt16LE(off)
      if (isTextUnit(u)) {
        if (runStart < 0) runStart = off
        text += String.fromCharCode(u)
      } else flush()
    }
    flush()
  }
  return changed
}

/**
 * 1바이트 문자열(ASCII·CP949 의 ASCII 부분) 조각 — VT_LPSTR 메타데이터·스크립트용. 멀티바이트 마스크
 * 문자는 길이를 바꾸므로 여기서는 "*" 로 가린다.
 */
export function scrubAsciiRuns(buf: Buffer, ctx: ScrubCtx, mode: "mask" | "check", onHit: (h: RedactHit) => void): boolean {
  let changed = false
  let runStart = -1
  const byteCtx: ScrubCtx = { ...binaryCtx(ctx), maskChar: "*" }
  const flush = (end: number): void => {
    if (runStart >= 0 && end - runStart >= 6) {
      const text = buf.toString("latin1", runStart, end)
      for (const h of findPii(text, byteCtx)) {
        onHit({ ...h, masked: h.masked.split("*").join(ctx.maskChar) })
        if (mode !== "mask") continue
        for (let k = 0; k < h.length; k++) {
          if (h.masked[k] !== text[h.index + k]) { buf[runStart + h.index + k] = 0x2a; changed = true }
        }
      }
    }
    runStart = -1
  }
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i]
    if (c >= 0x20 && c < 0x7f) { if (runStart < 0) runStart = i } else flush(i)
  }
  flush(buf.length)
  return changed
}

/** 컨테이너 한 번 훑은 결과 (mask 모드는 data 가 수정본, check 모드는 입력 그대로) */
export interface ScrubResult {
  data: Uint8Array
  hits: RedactFileHit[]
  warnings: string[]
  /** 글자가 들어 있을 자리인데 읽지 못한 파트 (인코딩 불명 텍스트 엔트리 등) — 잔존과 같은 실패로 다룬다 */
  unscanned: string[]
}

/** NUL 이 섞인 텍스트 엔트리가 BOM 없는 UTF-16LE 인가 — 한컴 Scripts/*.js 전량이 이 꼴(코퍼스 213건) */
export function looksUtf16le(b: Uint8Array): boolean {
  if (b.length < 2 || b.length % 2 !== 0) return false
  let text = 0
  let asciiHi0 = 0
  const n = b.length / 2
  for (let i = 0; i < b.length; i += 2) {
    const u = b[i] | (b[i + 1] << 8)
    if (isTextUnit(u) || u === 0x0a || u === 0x0d || u === 0xfeff) text++
    if (b[i + 1] === 0 && b[i] !== 0) asciiHi0++
  }
  return text / n >= 0.95 && asciiHi0 > 0
}

// ─── 공용: 이미지 메타데이터 (XMP·JPEG 주석·PNG 텍스트) ──────

/** UTF-8 바이트 → 글자별 바이트 위치가 붙은 문자열 (잘못된 바이트는 U+FFFD 한 글자) */
function utf8WithOffsets(b: Buffer, start: number, end: number): { text: string; at: number[] } {
  const text: string[] = []
  const at: number[] = []
  let i = start
  while (i < end) {
    const c = b[i]
    const len = c < 0x80 ? 1 : c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 1
    const ch = len === 1 && c >= 0x80 ? "\ufffd" : b.toString("utf8", i, Math.min(end, i + len))
    for (let k = 0; k < ch.length; k++) { text.push(ch[k]); at.push(i) }
    i += len
  }
  return { text: text.join(""), at }
}

/** 텍스트 구간(바이트) 탐지 → ASCII 자리만 "*" 로 (바이트 길이 불변) */
function scrubTextBytes(b: Buffer, start: number, end: number, ctx: ScrubCtx, mode: "mask" | "check", onHit: (h: RedactHit) => void): boolean {
  const { text, at } = utf8WithOffsets(b, start, end)
  let changed = false
  for (const h of findPii(text, { ...ctx, maskChar: "*" })) {
    onHit({ ...h, masked: h.masked.split("*").join(ctx.maskChar) })
    if (mode !== "mask") continue
    for (let k = 0; k < h.length; k++) {
      const pos = at[h.index + k]
      if (h.masked[k] !== text[h.index + k] && b[pos] < 0x80) { b[pos] = 0x2a; changed = true }
    }
  }
  return changed
}

/** UTF-16 글 구간(바이트, le: 작은 끝) 탐지 → 가린 글자 자리에 마스크 문자 한 단위 (바이트 길이 불변) */
function scrubUtf16Bytes(b: Buffer, start: number, end: number, le: boolean, ctx: ScrubCtx, mode: "mask" | "check", onHit: (h: RedactHit) => void): boolean {
  let text = ""
  for (let o = start; o + 1 < end; o += 2) text += String.fromCharCode(le ? b.readUInt16LE(o) : b.readUInt16BE(o))
  let changed = false
  for (const h of findPii(text, ctx)) {
    onHit(h)
    if (mode !== "mask") continue
    for (let k = 0; k < h.length; k++) {
      if (h.masked[k] === text[h.index + k]) continue
      const o = start + (h.index + k) * 2
      if (le) b.writeUInt16LE(ctx.maskChar.charCodeAt(0), o)
      else b.writeUInt16BE(ctx.maskChar.charCodeAt(0), o)
      changed = true
    }
  }
  return changed
}

const XMP_HEADER = "http://ns.adobe.com/xap/1.0/\0"
const EXIF_HEADER = "Exif\0\0"
/** EXIF 윈도 글 태그 XPTitle·XPComment·XPAuthor·XPKeywords·XPSubject: BYTE 배열에 UTF-16LE */
const EXIF_XP_TAGS = new Set([0x9c9b, 0x9c9c, 0x9c9d, 0x9c9e, 0x9c9f])
const EXIF_USER_COMMENT = 0x9286
/** 하위 IFD 를 가리키는 태그: Exif IFD·GPS IFD·상호 운용 IFD */
const EXIF_IFD_POINTERS = new Set([0x8769, 0x8825, 0xa005])

/** 사진의 촬영 위치를 가린 곳 목록에 적는 글 (좌표는 적지 않는다) */
export const PHOTO_LOCATION_MARK = "사진의 촬영 위치"

/** 촬영 위치(위도·경도)는 주소 룰로 본다: 어디서 찍었는지가 집·직장 주소와 같은 정보다 */
function scrubLocation(find: typeof exifLocation, b: Buffer, start: number, end: number, ctx: ScrubCtx, mode: "mask" | "check", onHit: (h: RedactHit) => void): boolean {
  if (!ctx.rules.includes("address") || !find(b, start, end, mode === "mask")) return false
  onHit({ rule: "address", masked: PHOTO_LOCATION_MARK, index: 0, length: 0 })
  return mode === "mask"
}

/**
 * EXIF(TIFF 구조, [tiff, end)) 의 글 값. ASCII 태그(설명·작성자·저작권 등)는 ASCII 자리만 "*", XP* 태그(UTF-16LE)와 UserComment
 * (8바이트 문자 집합 머리 "ASCII"·"UNICODE" 뒤)는 같은 길이로 가린다. IFD0·다음 IFD(섬네일)·하위 IFD 를 IFD 마다 한 번씩 본다.
 * 값 구간은 모아서 겹친 것을 합쳐 한 번만 훑는다: 항목 수만 개가 같은 큰 구간을 가리키는 그림이면 항목마다 다시 훑어 몇 시간 걸렸다
 */
function scrubExif(b: Buffer, tiff: number, end: number, ctx: ScrubCtx, mode: "mask" | "check", onHit: (h: RedactHit) => void): boolean {
  if (tiff + 8 > end) return false
  const order = b.toString("latin1", tiff, tiff + 2)
  if (order !== "II" && order !== "MM") return false
  const le = order === "II"
  const u16 = (o: number): number => (le ? b.readUInt16LE(o) : b.readUInt16BE(o))
  const u32 = (o: number): number => (le ? b.readUInt32LE(o) : b.readUInt32BE(o))
  const located = scrubLocation(exifLocation, b, tiff, end, ctx, mode, onHit)
  // 글 구간: 1바이트 글("a")·UTF-16 작은 끝("l")·큰 끝("b"). UTF-16 은 시작 짝홀이 같은 것끼리만 합친다
  const spans = new Map<string, Array<[number, number]>>()
  const add = (kind: "a" | "l" | "b", s: number, e: number): void => {
    const key = kind === "a" ? kind : kind + (s & 1)
    const list = spans.get(key)
    if (list) list.push([s, e])
    else spans.set(key, [[s, e]])
  }
  const seen = new Set<number>()
  const queue = [u32(tiff + 4)]
  while (queue.length > 0 && seen.size < 16) {
    const ifd = queue.shift()!
    if (ifd < 8 || seen.has(ifd) || tiff + ifd + 2 > end) continue
    seen.add(ifd)
    const at = tiff + ifd
    const n = u16(at)
    for (let i = 0; i < n && at + 2 + i * 12 + 12 <= end; i++) {
      const e = at + 2 + i * 12
      const tag = u16(e), type = u16(e + 2), count = u32(e + 4)
      if (EXIF_IFD_POINTERS.has(tag)) { queue.push(u32(e + 8)); continue }
      if (type !== 1 && type !== 2 && type !== 7) continue // BYTE·ASCII·UNDEFINED 만 글을 담는다 (한 단위 1바이트)
      const vs = count <= 4 ? e + 8 : tiff + u32(e + 8)
      if (count > end - tiff || vs < tiff || vs + count > end) continue
      const ve = vs + count
      if (type === 2) add("a", vs, ve)
      else if (EXIF_XP_TAGS.has(tag)) add("l", vs, ve)
      else if (tag === EXIF_USER_COMMENT && count > 8) {
        const code = b.toString("latin1", vs, vs + 8)
        if (code.startsWith("ASCII")) add("a", vs + 8, ve)
        else if (code.startsWith("UNICODE")) add(le ? "l" : "b", vs + 8, ve)
      }
    }
    if (at + 2 + n * 12 + 4 <= end) queue.push(u32(at + 2 + n * 12))
  }
  let changed = located
  for (const [key, list] of spans) {
    list.sort((x, y) => x[0] - y[0])
    const merged: Array<[number, number]> = []
    for (const [s, e] of list) {
      const last = merged[merged.length - 1]
      if (last && s < last[1]) last[1] = Math.max(last[1], e)
      else merged.push([s, e])
    }
    for (const [s, e] of merged) {
      const hit = key === "a" ? scrubTextBytes(b, s, e, ctx, mode, onHit) : scrubUtf16Bytes(b, s, e, key[0] === "l", ctx, mode, onHit)
      if (hit) changed = true
    }
  }
  return changed
}

/**
 * 이미지 메타데이터의 글자: JPEG EXIF(APP1, 설명·작성자·XP 글 태그·UserComment)·XMP(APP1, 포토샵 레이어 이름·설명 등)·
 * JPEG 주석(COM)·PNG tEXt/iTXt/eXIf. 주소 룰이면 촬영 위치(image/location.ts)도 지운다. 같은 길이로 가린다(1바이트 글은 ASCII 자리만 "*"). PNG 는 청크 CRC 를 다시 계산한다.
 * 압축 텍스트(zTXt·압축 iTXt)는 가리지 않고 잔존으로 보고되게 탐지만 한다. 화소 데이터는 보지 않는다(오탐·손상 방지). buf 제자리 수정.
 */
export function scrubImageMeta(buf: Buffer, ctx: ScrubCtx, mode: "mask" | "check", onHit: (h: RedactHit) => void): boolean {
  let changed = false
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    for (let o = 2; o + 4 <= buf.length;) {
      if (buf[o] !== 0xff) break
      const m = buf[o + 1]
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue }
      const len = buf.readUInt16BE(o + 2)
      const segStart = o + 4
      const segEnd = Math.min(buf.length, o + 2 + len)
      if (m === 0xe1 && buf.toString("latin1", segStart, segStart + XMP_HEADER.length) === XMP_HEADER) {
        if (scrubLocation(xmpLocation, buf, segStart + XMP_HEADER.length, segEnd, ctx, mode, onHit)) changed = true
        if (scrubTextBytes(buf, segStart + XMP_HEADER.length, segEnd, ctx, mode, onHit)) changed = true
      } else if (m === 0xe1 && buf.toString("latin1", segStart, segStart + EXIF_HEADER.length) === EXIF_HEADER) {
        if (scrubExif(buf, segStart + EXIF_HEADER.length, segEnd, ctx, mode, onHit)) changed = true
      } else if (m === 0xfe) {
        if (scrubTextBytes(buf, segStart, segEnd, ctx, mode, onHit)) changed = true
      }
      if (m === 0xda) break // 영상 데이터 시작 — 메타데이터 끝
      o += 2 + len
    }
  } else if (buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47) {
    for (let o = 8; o + 12 <= buf.length;) {
      const len = buf.readUInt32BE(o)
      const type = buf.toString("latin1", o + 4, o + 8)
      const dStart = o + 8
      const dEnd = Math.min(buf.length, dStart + len)
      let chunkChanged = false
      if (type === "tEXt" || type === "iTXt") {
        const k = buf.indexOf(0, dStart)
        let textStart = k + 1
        if (type === "iTXt" && k >= 0) {
          const compressed = buf[k + 1] === 1
          const lang = buf.indexOf(0, k + 3)
          const trans = lang >= 0 ? buf.indexOf(0, lang + 1) : -1
          textStart = trans + 1
          if (compressed) {
            // 압축 텍스트는 제자리에서 못 가린다 — 재검사(check)에서만 보고해 잔존으로 드러나게
            if (mode === "check") {
              try { for (const h of findPii(inflateSync(buf.subarray(textStart, dEnd), { maxOutputLength: PNG_TEXT_MAX }).toString("utf8"), ctx)) onHit(h) } catch { /* 깨진 청크 */ }
            }
            textStart = -1
          }
        }
        if (k >= 0 && textStart > 0 && textStart <= dEnd) {
          chunkChanged = scrubLocation(xmpLocation, buf, textStart, dEnd, ctx, mode, onHit)
          if (scrubTextBytes(buf, textStart, dEnd, ctx, mode, onHit)) chunkChanged = true
        }
      } else if (type === "eXIf") {
        chunkChanged = scrubExif(buf, dStart, dEnd, ctx, mode, onHit)
      } else if (type === "zTXt" && mode === "check") {
        const k = buf.indexOf(0, dStart)
        try {
          for (const h of findPii(inflateSync(buf.subarray(k + 2, dEnd), { maxOutputLength: PNG_TEXT_MAX }).toString("latin1"), ctx)) onHit(h)
        } catch { /* 깨진 청크 */ }
      }
      if (chunkChanged) {
        changed = true
        if (dEnd + 4 <= buf.length) buf.writeUInt32BE(crc32(buf.subarray(o + 4, dEnd)), dEnd) // 잘린 청크는 CRC 자리가 없다
      }
      if (type === "IEND") break
      o += 12 + len
    }
  }
  return changed
}

// ─── 공용: 삽입 개체(BinData) 판별·재검사 ─────────────────

const OLE_SIG = Buffer.from("d0cf11e0a1b11ae1", "hex")

/** 삽입 OLE 개체 — HWP·HWPX BinData 의 .ole 은 4바이트 크기 + OLE 복합 파일 */
export function isOleBin(b: Buffer): boolean {
  const i = b.indexOf(OLE_SIG)
  return i >= 0 && i < 16
}

/** 메타데이터 글자를 가릴 수 있는 그림 — JPEG·PNG */
export function isMetaImage(b: Buffer): boolean {
  return (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || (b.length > 8 && b.readUInt32BE(0) === 0x89504e47)
}

/** EMF 메타파일 — 글자 레코드(EXTTEXTOUTW)가 UTF-16 이다 */
export function isEmf(b: Buffer): boolean {
  return b.length > 44 && b.readUInt32LE(0) === 1 && b.readUInt32LE(40) === 0x464d4520
}

const decodeXmlEntities = (s: string): string => s
  .replace(/&#x([0-9a-fA-F]+);/g, (e, h) => { const c = parseInt(h, 16); return c <= 0x10ffff ? String.fromCodePoint(c) : e })
  .replace(/&#(\d+);/g, (e, d) => { const c = Number(d); return c <= 0x10ffff ? String.fromCodePoint(c) : e })
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")

/** XML 글자(태그 묶음은 공백 하나로 — run 에 갈린 번호도 이어진다)와 속성값 — 재검사 전용 */
function checkXmlText(xml: string, ctx: ScrubCtx, onHit: (h: RedactHit) => void): void {
  for (const h of findPii(decodeXmlEntities(xml.replace(/(?:<[^>]*>)+/g, " ")), ctx)) onHit(h)
  for (const m of xml.matchAll(/=\s*"([^"]{5,})"/g)) for (const h of findPii(decodeXmlEntities(m[1]), ctx)) onHit(h)
}

/**
 * 삽입 OLE 개체 재검사 — 제자리에서 가릴 수 없어 찾기만 한다(잔존 보고용). 안쪽 스트림을 열어 XML(차트
 * OOXMLChartContents)·ZIP(삽입 OOXML 문서 Package)은 글자와 속성값을, 엑셀 Workbook 은 UTF-16 과 1바이트
 * 문자열(숫자·이메일은 1바이트로 저장)을, 그 밖(차트 Contents·OlePres 메타파일·Ole10Native)은 UTF-16
 * 문자열 조각을 본다. 메타파일·그림의 1바이트 조각은 화소 자료에서 오탐이 많아 보지 않는다.
 */
export async function checkEmbeddedOle(data: Buffer, ctx: ScrubCtx, onHit: (h: RedactHit) => void): Promise<void> {
  let inner: ReturnType<typeof CFB.parse>
  try {
    const ole = data.subarray(data.indexOf(OLE_SIG))
    // 순환 사슬·깊은 디렉터리 개체는 라이브러리에 넘기지 않고 원시 조각만 본다 (라이브러리가 끝없이 돌았다)
    assertCfbLibraryInput(ole)
    inner = CFB.parse(ole)
  } catch { scrubUtf16Runs(Buffer.from(data), ctx, "check", onHit); return }
  for (let i = 0; i < inner.FullPaths.length; i++) {
    const e = inner.FileIndex[i]
    if (e.type !== 2 || !e.content) continue
    const c = Buffer.from(e.content)
    if (c.length >= 4 && c.readUInt32LE(0) === 0x04034b50) {
      let zip: JSZip | null = null
      try { zip = await JSZip.loadAsync(c) } catch { /* 깨진 ZIP — 원시 조각만 */ }
      if (!zip) { scrubUtf16Runs(c, ctx, "check", onHit); continue }
      for (const [name, z] of Object.entries(zip.files)) {
        if (z.dir) continue
        const b = Buffer.from(await readZipEntry(z, "uint8array"))
        if (/\.(xml|rels|vml)$/i.test(name)) checkXmlText(b.toString("utf8"), ctx, onHit)
        else scrubUtf16Runs(b, ctx, "check", onHit)
      }
    } else if (/^(?:\xef\xbb\xbf)?\s*<(?:\?xml|[A-Za-z])/.test(c.toString("latin1", 0, 64))) {
      checkXmlText(c.toString("utf8"), ctx, onHit)
    } else {
      scrubUtf16Runs(c, ctx, "check", onHit)
      if (/(?:^|\/)(?:Workbook|Book)$/.test(inner.FullPaths[i])) scrubAsciiRuns(c, ctx, "check", onHit)
    }
  }
}
