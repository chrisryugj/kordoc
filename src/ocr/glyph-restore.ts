/**
 * 인식 결과 글리프 되살리기 — CTC 글자 자리(steps × stepPx, 박스 로컬 x)를 박스 픽셀로 옮겨 그 자리 잉크 조각 모양으로, 사전 밖이거나
 * 모델이 줄여·바꿔·빠뜨려 읽는 글자를 고친다(괄호 「」【】·여는 따옴표·원문자·로마 숫자·두 글자 사이에서 빠진 기호). 모양 판정은
 * glyph-shapes.ts·checkbox-frames.ts, 여기는 글자열 배선만. 글자 배열은 CTC 글자와 1:1 로 두고 칸마다 바꿔 넣거나(빈 글·여러 글자 허용) 끝에 잇는다
 */
import { grayAt, grayCrop, inkStats } from "./ink.js"
import { type Span, bracketBeside, bracketFeatures, bracketShape, circledAt, dashRatio, discAt, gapGlyphs, leadingBullet, median, midX, nearest, quoteHead, ringBoxes, ringBullet, romanStems, serifOne, slantedPair, starRun, touching } from "./glyph-shapes.js"
import { type CheckboxFrame, checkboxFrames } from "./checkbox-frames.js"
import { type FractionRead, ownChars } from "./fractions.js"
import type { Box } from "./crop.js"
import { DEFAULT_OCR_TUNING } from "./engine-params.js"

/** 무늬 글자 판정 — 배경(상자 중앙값)과 이만큼 넘게 달라야 잉크 */
const INKLESS_DELTA = 32

/**
 * 한 줄 — 글자 칸 chars, 칸의 글 at(줄 밖은 빈 글)과 자리 cx(박스 로컬 x, 줄 앞은 -∞ 뒤는 ∞), 빈칸 아닌 칸 번호들 live, 앞·뒤로 처음 나오는 빈칸
 * 아닌 칸 번호 before·after(없으면 줄 밖), 모양 판정에 넘길 상자 휘도 ink. 글과 자리가 1:1 이 아니면 null
 */
function openLine(rgba: Uint8Array, pageW: number, box: Box, text: string, steps: number[], stepPx: number) {
  const chars = [...text]
  if (chars.length !== steps.length) return null
  const gray = grayCrop(rgba, pageW, box), at = (i: number) => chars[i] ?? ""
  const skip = (step: 1 | -1) => (i: number) => { do i += step; while (chars[i] !== undefined && !chars[i].trim()); return i }
  return {
    chars, at, before: skip(-1), after: skip(1), ink: [gray, box.w, box.h, inkStats(gray)] as const,
    cx: (i: number) => (i < 0 ? -Infinity : i < steps.length ? (steps[i] + 0.5) * stepPx : Infinity),
    live: () => chars.flatMap((c, i) => (c.trim() ? [i] : [])),
  }
}
type Line = NonNullable<ReturnType<typeof openLine>>

/** 꼴이 read 인 칸마다 새 글로 바꾼다 — 새 글이 없으면 그대로 */
const swap = ({ chars }: Line, read: RegExp, write: (i: number) => string | false | null | undefined) => chars.forEach((c, i) => { if (read.test(c)) chars[i] = write(i) || c })
/** 글자 간격 — 이웃 칸 자리 차의 중앙값(둘 이상일 때) */
const pitchOf = (gaps: number[], none: number) => (gaps.length >= 2 ? median(gaps) : none)

/** 고리 속 글자를 다시 읽은 원문자 — x0·x1 은 고리 자리(박스 로컬), glyph 는 바꿔 넣을 원문자 */
export interface RingRead extends Span { glyph: string }

/**
 * 고리 속 글자를 다시 읽을 자리 — 원문자 자모 ㉠~㉭·영문 ⓐ~ⓩ 는 사전에 없어 모델이 고리째 빠뜨리거나("때, ㉠～㉤에" → "때,~에")
 * 사전에 있는 원문자 숫자로 바꿔 읽는다("ⓐ～ⓔ를" → "②~②를", 수능 국어). 고리 자리에 CTC 글자가 없거나 그 글자가 ①~⑨ 인 고리만,
 * 고리 속 글자 성분을 감싼 상자(쪽 좌표)를 낸다 — 엔진이 그 상자만 따로 읽어 ringGlyph 로 원문자를 정한다
 */
export function ringAsks(rgba: Uint8Array, pageW: number, box: Box, text: string, steps: number[], stepPx: number) {
  const line = /[가-힣]/.test(text) ? openLine(rgba, pageW, box, text, steps, stepPx) : null
  if (!line) return []
  const rings = ringBoxes(...line.ink), owner = ringOwners(line, rings)
  // 한 고리를 두 글자로 읽은 자리("⑩" → "1①")는 두 자리 원문자다
  const held = (k: number) => line.chars.filter((_, i) => owner[i] === k), split = (k: number) => held(k).length > 1 && held(k).some(c => /^[①-⑨]$/.test(c))
  // 둥근 고리 속을 "1" 하나로 읽은 것은 ⑪·⑰ 을 줄여 읽은 것일 수 있다
  const asked = (k: number, c: string) => !/^[^①-⑨]/.test(c) || split(k) || (rings[k].round && held(k).join("") === "1")
  return rings.flatMap(({ x0, x1, inner: r, jamo }, k) => (!asked(k, line.at(owner.indexOf(k))) ? []
    : [{ x0, x1, jamo, box: { x: box.x + r.x0 - 1, y: box.y + r.y0 - 1, w: r.x1 - r.x0 + 2, h: r.y1 - r.y0 + 2 } }]))
}

/** 글자마다 제 자리를 품은 고리 중 가운데가 가장 가까운 것(없으면 -1) — 붙은 두 원문자("①㉠")는 CTC 자리가 두 고리에 걸쳐 한 글자를 둘이 가졌다 */
const ringOwners = ({ chars, cx }: Line, rings: Span[]) =>
  chars.map((c, i) => (c.trim() ? rings.indexOf(nearest(rings.filter(r => cx(i) >= r.x0 && cx(i) <= r.x1), cx(i))!) : -1))

/** 원문자 구획 — 글자 차례대로 이어진 유니코드 자리 */
const JAMO = "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ", SYLLABLE = "가나다라마바사아자차카타파하"
const ENCLOSED: Array<[string, number]> = [["123456789", 0x2460], [JAMO, 0x3260], [SYLLABLE, 0x326e], ["abcdefghijklmnopqrstuvwxyz", 0x24d0], ["ABCDEFGHIJKLMNOPQRSTUVWXYZ", 0x24b6]]
/** 글자 한 자의 원문자 — 모양이 대소문자 같은 영문(C·O·S…)은 소문자로 */
function enclose(char: string): string | null {
  const c = /[CSUVWXZ]/.test(char) ? char.toLowerCase() : char, group = ENCLOSED.find(([letters]) => letters.includes(c))
  return group ? String.fromCharCode(group[1] + group[0].indexOf(c)) : null
}

/**
 * 고리 속 글자 한 자 → 원문자. 고리 속이 o·0·ㅇ 이면 이중 원(◎)이라 null.
 * jamo: 획 자리로 가른 홀자모(glyph-shapes ringJamo) — 모델이 홀자모를 음절("그")·네모("□")로 읽은 것은 이것을 쓴다
 */
export function ringGlyph(read: string, jamo: string | null = null, confidence = 1): string | null {
  const t = read.trim()
  // 획 자리가 증거라 인식 신뢰도와 상관없이 — 고리 속 "□" 를 0.4~0.5 로 읽었다
  if (jamo && /^[가-힣□口ㄱ-ㅎ]$/.test(t) && !SYLLABLE.includes(t)) return String.fromCharCode(0x3260 + JAMO.indexOf(jamo))
  if (confidence >= DEFAULT_OCR_TUNING.textScore && /^(?:1\d|20)$/.test(t)) return String.fromCharCode(0x245f + Number(t))
  return confidence < DEFAULT_OCR_TUNING.textScore || [...t].length !== 1 || /[oO0ㅇ]/.test(t) ? null : enclose(t)
}

/** text 는 CTC 글자와 1:1 이어야 한다 — 아니면 그대로 돌려준다. note.ringLead: 줄 머리 고리를 픽셀로 정했다(restoreSymbols 의 O → ○ 를 건너뛸 것) */
export function restoreGlyphs(rgba: Uint8Array, pageW: number, box: Box, text: string, steps: number[], stepPx: number, note: { ringLead?: boolean } = {}, rings: RingRead[] = [], fractions: FractionRead[] = []): string {
  const line = openLine(rgba, pageW, box, text, steps, stepPx)
  if (!line) return text
  const { chars, cx, live } = line
  for (const fix of [brackets, cornerQuotes, quotes, circled, ringBrackets, ringSpaces, stars, discs, dashes, gaps]) fix(line)
  // 「 는 brackets("[" → 「)·gaps(빠진 「 되살림)가 넣은 것일 수 있어 그 뒤에 본다
  cornerCommas(line)
  note.ringLead = ring(line)
  parallels(line)
  if (/[I1Ⅰ-Ⅲ|]|^\s*\./.test(text)) roman(line)
  // 고리 속을 다시 읽은 원문자 — 고리 자리 글자(①~⑨ 로 잘못 읽은 것)를 바꾸고, 글자가 없으면 앞 글자 뒤(맨 앞이면 첫 글자 앞)에 넣는다.
  // 왼쪽 고리부터 — 잇달아 빠진 둘은 고리를 찾은 차례(위에서부터)로 넣으면 뒤바뀌었다("㉡㉠")
  const owner = ringOwners(line, rings), cells = live()
  let head = ""
  for (const r of [...rings].sort((a, b) => a.x0 - b.x0)) {
    const at = owner.indexOf(rings.indexOf(r)), prev = cells.filter(i => cx(i) < r.x0).pop()
    // 첫 글자만 바꾼다 — 칸 끝에 이어 붙인 글을 덮어쓰지 않게
    if (at >= 0) {
      chars[at] = r.glyph + [...chars[at]].slice(1).join("")
      // 두 자리 원문자를 두 글자로 읽은 자리의 나머지 글자
      if (/^[⑩-⑳]$/.test(r.glyph)) owner.forEach((o, i) => { if (i !== at && o === owner[at] && /^[\d①-⑨]/.test(chars[i])) chars[i] = chars[i].slice(1) })
    }
    else if (prev !== undefined) chars[prev] += r.glyph
    else head += r.glyph
  }
  if (cells.length) chars[cells[0]] = head + chars[cells[0]]
  checkboxes(line)
  for (const f of fractions) putFraction(line, f)
  return chars.join("")
}

const ONE_GLYPH: Record<string, string> = { "1/2": "\u00bd", "1/4": "\u00bc", "3/4": "\u00be", "1/3": "\u2153", "2/3": "\u2154" }

/** 다시 읽은 분수를 제자리에 — 그 자리를 잘못 읽은 글자를 바꾸고, 없으면 앞 글자 뒤에 넣는다. 그림에서 벌어진 쪽과 숫자 옆은 띄운다. 이미 "½" 로 바로 읽었으면 둔다 */
function putFraction({ chars, at, cx, live }: Line, f: FractionRead) {
  const own = ownChars(f, chars, cx), prev = live().filter(i => cx(i) < f.x0 && !own.includes(i)).pop() ?? -1, put = own[0] ?? prev
  if (own.length && own.map(i => chars[i]).join("") === ONE_GLYPH[f.text]) return
  own.forEach(i => { chars[i] = "" })
  if (!f.text) return
  const next = prev + 1 + chars.slice(prev + 1).findIndex(c => c.trim()), blank = (from: number, to: number) => chars.slice(from, to).some(c => /\s/.test(c))
  // 숫자 옆에 그대로 적으면 "2½" 이 "21/2" 로 다른 수가 된다
  const left = prev >= 0 && (f.spaceLeft || /\d$/.test(chars[prev])) && !(own.length && blank(prev + 1, own[0])) ? " " : ""
  const right = next > prev && (f.spaceRight || /^\d/.test(chars[next])) && !blank(own.length ? own[own.length - 1] + 1 : prev + 1, next) ? " " : ""
  if (put < 0) chars[0] = f.text + right + at(0)
  else chars[put] += left + f.text + right
}

/** 체크 칸 자리에서 모델이 읽는 글 — 칸·표시를 글자로 잘못 읽는다(V·N·M·C·ㄷ·√·~·【1·(V) */
const BOX_READ = /^[\u25a1\u2610\u2611\u3141\u53e3[\]\u3010\u3011\u3014\u3015()|1VvNMCXx\u3137\u3134\u221a\u2713\u2714~\u2228\u03bd]+$/u
/** 칸으로 읽었어도 일반 글에 흔한 글자(영문·숫자·괄호·물결). 같은 줄에 다른 칸 증거가 있을 때만 바꾼다 */
const BOX_AMBIGUOUS = /[A-Za-z0-9()[\]\u3010\u3011\u3014\u3015|~]/u
/** 이미 칸으로 읽은 빈칸 — 그대로 둔다(자모 ㅁ·한자 口 로 쓴 글머리를 □ 로 바꾸지 않게) */
const BOX_KEPT = /^(?:\u25a1|\u3141|\u53e3|\[\]?|\])$/u
/** 앞 글자 끝에 이미 넣은 칸 */
const BOX_DRAWN = /(?:□|\[\])$/u
/**
 * 둥근 괄호·숫자 1 로만 읽힌 자리는 글의 괄호("(앞쪽)")·번호("(1)"·"1)")·수("1항에"·"‘11월"·소수 끝자리 "1.0")다. 표 칸 괘선·글자 획과
 * 맞닿아 칸 꼴을 이룬다
 */
const BOX_NUMBER = /^(?!\(\)$)\(?1*\)?$/

/**
 * 서식 체크 칸(checkboxFrames) — 칸 자리를 덮은 글자(CTC 자리가 칸 가운데서 글자 간격 0.5배 안)가 모두 칸·표시를 잘못 읽은 꼴(BOX_READ)이고
 * 칸 뒤 세 변 길이 안에 글(한글·영문·숫자)이 이어질 때만, 표시가 있으면 ☑ · [√], 없으면 □ · [] 로 바꾼다. 덮은 글자가 없으면(빈칸을 빠뜨림) 뒤 글
 * 앞에 넣는다. 다른 글자가 덮었으면 칸 꼴이 우연히 맞은 글자 획(한글 받침 ㅁ·영문 m·"[1]")이라 건드리지 않는다. 후보는 점수 순으로, 이미 고른
 * 칸과 겹치거나 그 칸의 글자를 덮으면 버린다
 */
function checkboxes({ chars, at, cx, live, ink }: Line) {
  const cells = live(), [gray, w, h, { threshold }] = ink
  if (!cells.length) return
  const spots = cells.map(cx), pitch = pitchOf(spots.slice(1).map((x, k) => x - spots[k]), h * 0.6)
  /**
   * 외곽 [x0, x1] 인 칸을 덮은 글자들(own)과 읽은 글, 뒤 글(next)과 앞 글(held). free: 빠진 칸을 새로 넣을 만한 자리. 어떤 칸이 나와도 글이 바뀌지
   * 않을 자리면 null — 줄을 고쳐 가는 동안 null 이던 자리가 되살아나지는 않아 칸을 찾기 전에도 거른다
   */
  const place = (x0: number, x1: number) => {
    const s = x1 - x0, mid = (x0 + x1) / 2, own = cells.filter((_, k) => Math.abs(spots[k] - mid) <= Math.max(pitch * 0.5, s / 2)), last = own[own.length - 1]
    if (!own.every(i => BOX_READ.test(chars[i]))) return null
    const next = own.length ? cells[cells.indexOf(last) + 1] : cells.find(i => cx(i) > mid)
    if (next === undefined || cx(next) > x1 + s * 3 || !/^[가-힣A-Za-z0-9(]/u.test(chars[next])) return null
    const read = own.map(i => chars[i]).join(""), prev = cells[cells.indexOf(next) - 1], held = at(prev)
    // 뒤 글자 자리 안의 칸 꼴은 그 글자의 획이다(줄 머리 "마" 의 ㅁ). 빠진 칸 뒤 글은 칸 끝에서 글자 간격 절반 넘게 떨어져 가운데가 온다.
    // 리더(…·.) 뒤 쪽 번호 앞은 칸 자리가 아니고, 공백 없이 붙은 두 글자 사이는 낱말·수 속이다("10,220"·"ㄴ을")
    const free = cx(next) >= x1 + pitch * 0.5 && !/[.·…]$/u.test(held) && !(prev === next - 1 && /[가-힣ㄱ-ㆎA-Za-z0-9]$/u.test(held) && chars[next][0] !== "(")
    return (own.length ? !BOX_NUMBER.test(read) : free || BOX_READ.test(held) || BOX_DRAWN.test(held)) ? { s, own, last, read, prev, held, next, free } : null
  }
  const taken: CheckboxFrame[] = [], used = new Set<number>()
  // 영문·숫자·괄호로 읽힌 칸은 미뤄 두고, 같은 줄에 확실한 칸(□ 로 읽힘·넣은 □·√ 류로 읽힘)이 있을 때만 바꾼다.
  // 일반 글의 "5 V에서"·"M (H20)"·"VC(운용사)"·"(계좌이체시) (전자)" 도 칸 꼴 후보가 된다. 서식 칸은 한 줄에 나란히 나온다
  const pending: Array<() => void> = []
  let sure = false
  for (const f of checkboxFrames(...ink, (x0, x1) => !!place(x0, x1))) {
    const spot = place(f.x0, f.x1)
    // 붙은 두 칸을 글자 하나로 읽었으면 먼저 고른 칸이 갖는다 — 옆 빈칸이 앞서 넣은 ☑ 를 □ 로 덮었다
    if (!spot || taken.some(o => o.x0 <= f.x1 && f.x0 <= o.x1) || spot.own.some(i => used.has(i))) continue
    const { s, own, last, read, prev, held, next, free } = spot
    const glyph = f.kind === "□" ? (f.checked ? "☑" : "□") : f.checked ? "[√]" : "[]"
    let put = () => own.forEach((i, k) => { chars[i] = k ? "" : glyph })
    if (own.length) {
      const before = chars.slice(0, own[0]).join(""), after = chars.slice(last + 1).join("")
      // 여는 괄호만 읽힌 자리 뒤에 닫는 괄호가, 닫는 괄호만 읽힌 자리 앞에 여는 괄호가 같은 줄에 있으면 글의 괄호("[문서관리]"·"【붙임】")
      if (/^[[【〔]$/u.test(read) && /[\]】〕]/u.test(after) || /^[\]】〕]$/u.test(read) && /[[【〔]/u.test(before)) continue
      // 영문·숫자로 읽은 칸은 낱말 머리에서만 — 앞 글자가 붙어 있거나 뒤에 영문·숫자가 붙으면 낱말·수 속 글자("MINIMUM"·"State:Mp"·"NFC"·"(1100)")
      if (/[1VvNMCXx]/.test(read) && (/[A-Za-z0-9가-힣]$/u.test(before) || /^[A-Za-z0-9]/.test(after))) continue
      // 모델이 이미 빈칸으로 읽은 자리는 그대로 — 표시가 있었다면 모델도 V·√ 같은 글자로 읽는다(칸 안 글자 획을 표시로 보지 않게)
      if (BOX_KEPT.test(read)) put = () => {}
      // 체크 표시로 읽힌 글자인데 칸 안이 비었으면 글의 기호다("해당되는 곳에 √표를 합니다")
      else if (/[√✓✔∨ν]/u.test(read) && !f.checked) continue
    } else if (BOX_DRAWN.test(held)) {
      // 앞 단계(gaps)가 빠진 □ 를 앞 글자 뒤에 이미 넣었으면 그 □ 를 바꾼다 — 또 넣지 않는다
      put = () => { if (f.checked) chars[prev] = held.replace(BOX_DRAWN, glyph) }
    } else {
      // 빠진 칸을 새로 넣는 것은 빈 □ 이고 칸 양옆이 비었을 때만 — 표시가 있으면 모델이 무엇이든 읽는다(읽은 글자 없이 표시만 보이면 글자 획).
      // 모델은 [ ] 는 빠뜨리지 않는다.
      // 줄 상자 위아래 끝에 걸친 칸 꼴은 표 괘선이다(균등배분 머리 칸 "비 고" 아래 괘선). 글줄 안 칸은 세로 가운데가 줄 가운데 근처에 온다
      if (!free || glyph !== "□" || Math.abs((f.y0 + f.y1) / 2 - h / 2) > h * 0.25) continue
      // 줄 머리 빈자리는 엔진의 글머리 되살리기(leadingBullet)가 모양으로 정한다. □ 가 아닌 글머리(그림자 ❐·▣ 등)면 엔진에 맡긴다
      if (prev === undefined && (leadingBullet(...ink, cx(next))?.mark ?? "□") !== "□") continue
      // 양옆 빈 폭은 변의 35% — 한 글자 안 자모 사이(바 의 ㅂ·ㅏ)는 그보다 좁고, 한글 두 자의 맞닿은 획(경·우 의 ㅇ)이 칸 꼴을 이룬 자리는
      // 옆에 글자 잉크가 붙어 있다
      const m = Math.max(2, Math.round(s * 0.35)), dirty = (from: number, to: number) => {
        let k = 0, n = 0
        for (let y = f.y0; y <= f.y1; y++) for (let x = Math.max(0, from); x <= Math.min(w - 1, to); x++) { n++; if (gray[y * w + x] <= threshold) k++ }
        return !n || k / n > 0.05
      }
      if (dirty(f.x0 - m, f.x0 - 1) || dirty(f.x1 + 1, f.x1 + m)) continue
      put = () => { chars[next] = glyph + " " + chars[next] }
    }
    taken.push(f)
    own.forEach(i => used.add(i))
    if (BOX_AMBIGUOUS.test(read)) pending.push(put)
    else { sure = true; put() }
  }
  if (sure) for (const put of pending) put()
}

/**
 * 줄 끝 무늬 글자 — 검출 상자가 제목 뒤 배경 무늬 띠까지 잡으면 CTC 가 무늬를 글자로 읽는다(선거 사례집 표지의 흰 무늬 띠
 * "D①D①①①①①①①정치관계법"). 줄 양 끝에서 이어지는 글자 중 제 자리(CTC 자리 앞뒤 한 칸, 줄 높이의 1/4 이상)에 배경과 뚜렷이
 * 다른 픽셀이 없는 글자를 떼어 낸다 — 배경은 상자 중앙값, 높이를 거의 다 덮는 세로 괘선 열은 잉크로 치지 않는다. 무늬는 배경과
 * 23 차이(232 → 255)라 떨어지고, 연한 회색 글씨·색 띠 위 흰 글씨(ODL 그림 "READERS")는 남는다. 남는 글자가 없으면 그대로 둔다
 */
export function trimInklessEnds(rgba: Uint8Array, pageW: number, box: Box, text: string, steps: number[], stepPx: number): { text: string; steps: number[] } {
  // CTC 자리가 상자를 벗어난 줄(그림 속 짧은 글을 넓게 읽은 crop, 폭 92 에 자리 406)은 자리를 믿지 않는다
  const line = steps.some(s => (s + 0.5) * stepPx > box.w + stepPx) ? null : openLine(rgba, pageW, box, text, steps, stepPx)
  if (!line) return { text, steps }
  const { chars, cx, live, ink: [gray, w, h] } = line, bg = grayAt(gray, (gray.length - 1) >> 1)
  // 글자 자리 앞뒤 창 — 시간 칸 하나(작은 상자는 4~5px)로는 끝 글자 "l" 잉크를 놓친다
  const half = Math.max(stepPx, h * 0.25)
  const inkless = (i: number) => {
    for (let x = Math.max(0, Math.floor(cx(i) - half)); x <= Math.min(w - 1, Math.ceil(cx(i) + half)); x++) {
      let n = 0
      for (let p = x; p < gray.length; p += w) if (Math.abs(gray[p] - bg) > INKLESS_DELTA) n++
      if (n && n < h * 0.9) return false
    }
    return true
  }
  // 문장부호는 떼지 않는다 — 작은 따옴표는 CTC 자리가 잉크에서 벗어나기 쉽다(국회도서관 보도자료 1° 기울임 제목 머리 "“")
  const drop = (i: number) => !chars[i].trim() || !/\p{P}/u.test(chars[i]) && inkless(i)
  let a = 0, b = chars.length
  while (a < b && drop(a)) a++
  while (b > a && drop(b - 1)) b--
  if (a === b || !live().some(i => i < a || i >= b)) return { text, steps }
  return { text: chars.slice(a, b).join(""), steps: steps.slice(a, b) }
}

/** i 칸 자리 잉크 조각의 괄호 꼴(bracketShape) — 여는 쪽은 글자 높이의 least 배 이상인 조각만 */
function shapeAt({ cx, ink }: Line, i: number, close: boolean, least = 0): string | null {
  const f = bracketFeatures(...ink, cx(i))
  return f && f.ch >= f.charH * least ? bracketShape(f, close) : null
}

/**
 * 쉼표로 읽은 닫는 홑낫표 — 짝 없는 「 뒤 쉼표 자리 잉크가 」 꼴이면 바꾼다("「국가교통통계집,수록 통계표" → "「국가교통통계집」 수록",
 * 교통 통계 해설·기록물 지침). 쉼표는 아랫줄이 꼬리라 」 의 꽉 찬 밑변 조건(bracketShape)을 넘지 못한다
 */
function cornerCommas(line: Line) {
  let open = 0
  line.chars.forEach((c, i) => {
    // 칸 하나에 기호가 붙어 있을 수 있다(gaps 가 「 를 다음 글자 칸에 붙인다 — "「국")
    if (c !== ",") open = Math.max(0, open + c.split("「").length - c.split("」").length)
    else if (open > 0 && shapeAt(line, i, true) === "」") { line.chars[i] = "」"; open-- }
  })
}

/**
 * 따옴표로 읽은 여는 홑낫표 — 뒤가 한글인 곧은 ' 자리 잉크가 「 꼴(윗변 꽉 참·곧은 왼 줄기)이고 글자 높이의 45% 이상이면 「 로
 * ("01 본'국가교통통계 해설편,은" → "본「국가교통통계 해설편」은", 교통 통계 해설). 큰 글씨 여는 따옴표도 곧고 길어 「 꼴로 잡히니
 * 같은 줄 뒤에 짝(」 또는 」 꼴 쉼표)이 있을 때만 — 그 사이에 따옴표가 있으면 따옴표 짝이다("‘규정’은 「행정 … 규정」" 의 ‘ 가 뒤 」 를
 * 짝으로 잡았다). 짝 쉼표는 cornerCommas 가 」 로 바꾼다
 */
function cornerQuotes(line: Line) {
  const { chars, at } = line
  swap(line, /^'$/, i => {
    if (!/^[가-힣]/.test(at(i + 1)) || shapeAt(line, i, false, 0.45) !== "「") return null
    const end = chars.findIndex((c, k) => k > i && /^['」,]$/.test(c))
    return (at(end) === "」" || at(end) === "," && shapeAt(line, end, true) === "」") && "「"
  })
}

/**
 * 사전 밖 괄호 — 인식 사전에 「」·【】 가 없어 모델은 모두 [ ] 로 읽는다(코퍼스 정답 「」44·｢｣23·【】41·[]159 쌍 ↔ OCR [ 274).
 * [ ] 자리 잉크 조각이 속이 찬 조각이면 【】, 윗변 가로 획만이면 「, 아랫변 가로 획만이면 」 ([ ] 는 위아래 모두)
 */
function brackets(line: Line) {
  const { chars } = line, shape = chars.map((c, i) => (c === "[" || c === "]" ? shapeAt(line, i, c === "]") : null))
  // 한쪽만 바뀌면 [ ] 로 둔다 — 흐리거나 기울인 판에서 한쪽 끝만 번져 렌즈 꼴(【)·휜 조각(()로 잡혔다("[표3-17]" → "【표3-17]",
  // 기후 계획 1° 판). 【】·( ) 는 양쪽이 같은 글꼴 모양이라 함께 바뀐다. 양쪽이 서로 다른 꼴로 바뀐 짝("(R&D】")은 어느 쪽이 맞는지
  // 몰라 그대로 둔다 — 둘 다 [ ] 로 돌리면 맞던 한쪽까지 틀렸다(산림청 공고 2° 판·경기 학교 매뉴얼 150dpi 판)
  chars.forEach((c, i) => {
    const j = chars.findIndex((t, k) => k > i && (t === "[" || t === "]")), a = shape[i], b = shape[j]
    if (c !== "[" || chars[j] !== "]") return
    if (!b && a !== "「") shape[i] = null
    if (!a && b !== "」") shape[j] = null
  })
  swap(line, /^[[\]]$/, i => shape[i])
}

/**
 * 여는 따옴표 — 곧은 ' " 로 읽은 자리의 머리가 뚜렷이 아래(quoteHead ≥ 0.47, 실측 닫는 따옴표 최대 0.46 바로 위)면 ‘ “ 로 정한다. smartQuotes 문맥 규칙은
 * 연도 생략을 늘 ’ 로 두는데 "(‘11.3월 구성)"처럼 여는 따옴표로 쓴 문서가 있다. 닫는 쪽은 글꼴마다 겹쳐(작은 글씨 여는 따옴표 0.23~0.45,
 * 닫는 0.28~0.46 — 코퍼스 61곳 실측) 문맥에 맡긴다
 */
function quotes({ chars, at, cx, ink }: Line) {
  // smartQuotes 는 남은 곧은 따옴표를 홀짝으로 여닫으니, 짝 계산에 드는 자리를 바꾸면 나머지가 어긋난다 — 짝에서 빠지는
  // 연도 생략('24)과 그 줄에 하나뿐인 곧은 따옴표만 본다. 짝을 기다리는 여는 따옴표 뒤는 닫는 자리다(모델이 여는 쪽만 ‘ 로 읽은 줄)
  const year = (i: number) => chars[i] === "'" && !/[\p{L}\p{N}]/u.test(at(i - 1)) && /^\d{2}(?!\d)/.test(chars.slice(i + 1, i + 4).join(""))
  for (const [plain, opening, closing] of ["'‘’", "\"“”"]) {
    const single = chars.filter((c, i) => c === plain && !year(i)).length === 1
    let open = false
    chars.forEach((c, i) => {
      if (c === opening || c === closing) open = c === opening
      else if (c === plain && open) open = false
      else if (c === plain && (single || year(i)) && (quoteHead(...ink, cx(i)) ?? 0) >= 0.47) { chars[i] = opening; open = true }
    })
  }
}

/**
 * 대시 길이 — 붙임표를 "–"·"—" 로, 긴 줄표를 "-" 로 읽은 자리를 획 길이(dashRatio)로 다시 정한다. 0.65~0.75배 사이는 그대로.
 * 긴 줄표로 늘리는 건 글자가 있는 줄의 머리 글머리("―상하수도요금")만 — 숫자뿐인 쪽 번호 "- 3 -" 은 띠가 낮게 잡히고, 숫자 사이
 * "511-01" 은 스캔에서 번져 길게 잰다
 */
function dashes(line: Line) {
  const { chars, cx, after, ink } = line
  swap(line, /^[-–—]$/, i => {
    const r = dashRatio(...ink, cx(i))
    return r !== null && (r < 0.65 ? "-" : r > 0.75 && i === after(-1) && chars.some(c => /[가-힣A-Za-z]/.test(c)) && "—")
  })
}

/**
 * 원문자 — 모델이 고리를 버리고 읽은 홀로 선 숫자 1~9(앞뒤가 숫자 아님)를 그 자리 고리 성분(circledAt)으로 ①~⑨.
 * 사전에 없는 원문자 자모 ㉠~㉭·영문 ⓐ~ⓩ 도 — 모델은 고리 속 글자만 "ㄴ"·"a" 로 읽는다(수능 국어 "ⓐ방패연에" → "a방패연에").
 * 자모·영문은 앞뒤가 같은 갈래 글자가 아닐 때만(낱말 속 글자는 고리를 볼 까닭이 없다).
 * 대소문자 모양이 같은 영문(C·S·U·V·W·X·Z)은 대문자로도 읽는다("ⓒ가" → "C가").
 * 숫자가 이어진 자리는 먼저 둥근 고리 안의 숫자만 본다 — "④ 8세" 를 "48세", "⑩ 3교대" 를 "103교대" 로 읽어 나이와 근무 형태가 다른 값이 됐다(#530).
 * 한 고리에 든 두 숫자는 ⑩~⑳ 이다. 네모 칸은 표의 연번 칸일 수 있어 여기서는 빼고, 그 밖의 이어진 숫자는 수다
 */
function circled(line: Line) {
  const { chars, at, cx, live, ink } = line
  const digit = (i: number) => /^\d$/.test(at(i)), run = live().filter(i => digit(i) && (digit(i - 1) || digit(i + 1)))
  for (const r of run.length ? ringBoxes(...ink) : []) {
    const own = r.round ? run.filter(i => cx(i) >= r.x0 && cx(i) <= r.x1) : [], n = own.map(at).join("")
    if (!/^(?:[1-9]|1\d|20)$/.test(n) || own.some((i, k) => i !== own[0] + k)) continue
    own.forEach((i, k) => { chars[i] = k ? "" : String.fromCharCode(0x245f + Number(n)) })
  }
  // 고리가 숫자와 맞닿아 한 덩어리가 된 ⑩~⑳. 모델이 두 숫자를 따로 원문자로 읽기도 한다("⑭" → "①④"). "1①" 은 ⑩ 일 수도 있어 둔다. 앞에 숫자가 더 있으면 수다
  const plain = (i: number) => at(i).replace(/[①-⑨]/, c => String(c.charCodeAt(0) - 0x245f))
  for (const i of live()) {
    const n = plain(i) + plain(i + 1)
    if (/^(?:1\d|20)$/.test(n) && at(i + 1) !== "①" && !/\d$/.test(at(i - 1)) && touching(...ink, [(cx(i) + cx(i + 1)) / 2], 4)[0]) { chars[i] = String.fromCharCode(0x245f + Number(n)); chars[i + 1] = "" }
  }
  const lone = live().filter(i => /^[1-9ㄱ-ㅎa-zCSUVWXZ]$/.test(chars[i]) && ![/^\d$/, /^[ㄱ-ㅎ]$/, /^[A-Za-z]$/].some(kin => kin.test(chars[i]) && (kin.test(at(i - 1)) || kin.test(at(i + 1)))))
  if (!lone.length) return
  const hit = circledAt(...ink, lone.map(cx))
  lone.forEach((i, k) => { if (hit[k]) chars[i] = enclose(chars[i]) ?? chars[i] })
}

/** 원문자 고리의 옆 획을 괄호로 한 번 더 읽은 것 — "①사용자는" → "①)사용자는", "②사용자는" → "(②)사용자는" (단체협약 스캔, #499). 고리 옆에
 *  괄호 조각이 따로 있거나("(①)") 고리 하나만 싸지 않는 짝이면("(Ⅱ-1-①)") 그대로 둔다 */
function ringBrackets({ chars, at, cx, ink }: Line) {
  const open = (part: string[], mark: string, other: string) => part.filter(c => c === mark).length > part.filter(c => c === other).length
  chars.forEach((c, i) => {
    if (!/^[①-⑳]$/.test(c)) return
    const wrapped = at(i - 1) === "(" ? 1 : 0, closed = at(i + 1) === ")" ? 1 : 0
    if (closed && !open(chars.slice(0, i - wrapped), "(", ")") && !bracketBeside(...ink, cx(i), 1)) chars[i + 1] = ""
    if (wrapped && !open(chars.slice(i + 1 + closed), ")", "(") && !bracketBeside(...ink, cx(i), -1)) chars[i - 1] = ""
  })
}

/** 원문자와 바로 뒤 숫자 사이의 빈칸 — 붙여 읽은 "④8세" 를 고리와 숫자 사이가 벌어졌으면 "④ 8세" 로 띄운다. 고리 오른쪽 끝에서 숫자 가운데까지가
 *  띄어 쓴 글은 고리 폭의 0.6배 넘고, 붙여 쓴 글("⑩3교대")은 0.35배를 넘지 않는다 */
function ringSpaces({ chars, at, cx, after, ink }: Line) {
  const tight = chars.flatMap((c, i) => (/^[①-⑳]$/.test(c) && /^\d/.test(at(after(i))) && !chars.slice(i + 1, after(i)).includes(" ") ? [i] : []))
  for (const r of tight.length ? ringBoxes(...ink) : []) {
    const i = tight.find(k => cx(k) >= r.x0 && cx(k) <= r.x1)
    if (i !== undefined && cx(after(i)) - r.x1 >= (r.x1 - r.x0) * 0.5) chars[i] += " "
  }
}

/** 별표 겹침 — CTC 가 붙은 같은 글자를 하나로 합친 "**" → "*" 를 그 자리 별표 조각 수(starRun)만큼 채운다 */
function stars({ chars, at, cx, ink }: Line) {
  chars.forEach((c, i) => {
    if (c !== "*" || at(i - 1) === "*") return
    let e = i
    while (at(e + 1) === "*") e++
    const more = starRun(...ink, cx(i)) - (e - i + 1)
    if (more > 0 && e - i + 1 + more <= 4) chars[e] += "*".repeat(more)
  })
}

/** 큰 속 찬 원 ● — 모델은 줄 중간 글머리 ● 를 가운뎃점 · · • 로 줄여 읽는다(목차 "…171●부록●186") */
const discs = (line: Line) => swap(line, /^[·•]$/, i => discAt(...line.ink, line.cx(i)) && "●")

/**
 * 두 글자 사이에서 빠진 기호 — 빈 열로 떨어진 잉크 조각의 모양(gapGlyphs)이 · . 。 ▲ 「 」 □ 인데 그 가까이(글자 간격 0.45)에
 * CTC 글자 자리가 없으면 앞 글자 뒤에 넣는다. 모델은 가운뎃점을 공백으로 읽기도 해("개발·보급" → "개발 보급") 그 구간의 공백은
 * · 로 바꾸고, □ 는 0·O 로 읽기도 해("□□-□□□" → "00-000") 그 구간의 한 글자가 그것이면 바꾼다
 */
function gaps({ chars, at, cx, live, before, after, ink }: Line) {
  const found = gapGlyphs(...ink), { bandH } = found, cells = live(), glyphs = found.glyphs.filter(g => !g.stray)
  if (!glyphs.length || !cells.length) return
  // 글자 간격 — 이웃한 한글 두 자의 CTC 자리 차 중앙값(없으면 글줄 띠 높이). 조각 가운데에서 0.45 간격 안에 글자 자리가 있으면 덮인 것
  // (작은 점은 CTC 자리가 조각 x 구간을 1~2px 비껴 조각 구간만 보면 이미 읽은 "·" 옆에 또 넣었다)
  const pitch = pitchOf(cells.slice(1).flatMap((i, k) => (/[가-힣]$/.test(chars[cells[k]]) && /^[가-힣]/.test(chars[i]) ? [cx(i) - cx(cells[k])] : [])), bandH)
  type Gap = typeof glyphs[number]
  const nearTo = (g: Gap) => (i: number) => Math.abs(cx(i) - midX(g)) <= Math.max(pitch * 0.45, (g.x1 - g.x0) / 2 + 1)
  const loose = glyphs.filter(g => /^[·.]/.test(g.mark) && !cells.some(nearTo(g)))
  // 짧은 목차 리더 — 점 두세 개("가능 여부 ·· 18")는 리더 가르기(넷 이상)에 안 걸리고 모델이 버렸다. 줄 끝 쪽 번호(숫자 1~3자) 바로 앞,
  // 안 읽힌 같은 꼴 점만 늘어서 있으면 그 점들을 앞 글자 뒤에 넣는다
  const tail = [...cells].reverse().findIndex(i => !/^\d$/.test(chars[i]))
  if (tail >= 1 && tail <= 3) {
    const prev = cells[cells.length - 1 - tail], between = (g: Gap) => midX(g) > cx(prev) && midX(g) < cx(cells[cells.length - tail])
    // 작은 점 꼴("·\u0001")도 같은 가운뎃점 — 첫 글자로 견준다. 늘어선 점은 아래 루프가 리더로 보고 건너뛴다
    const run = loose.filter(between), dots = run.map(g => g.mark[0]).join("")
    if (/^(·{2,3}|\.{2,3})$/.test(dots) && /^[가-힣?)]$/.test(chars[prev]) && glyphs.filter(between).length === run.length) chars[prev] += ` ${dots} `
  }
  for (const g of glyphs.sort((a, b) => a.x0 - b.x0)) {
    const { mark } = g, mid = midX(g), near = nearTo(g), cover = cells.filter(near), only = at(cover.length === 1 ? cover[0] : -1)
    // 가까운 공백 — 모델이 기호를 공백으로 읽은 자리
    let sp = chars.findIndex((c, i) => c === " " && near(i))
    // 안 읽힌 점이 둘 이상 늘어서면 목차 리더·말줄임이다
    const crowded = () => loose.some(o => o !== g && Math.abs(midX(o) - mid) <= pitch * 1.5)
    if (mark === "·\u0001") {
      // 작은 점·글자에 붙은 점은 모델이 공백으로 읽은 자리만(덮임 판정 앞 — 공백 자리가 증거다) — 다른 점이 늘어서지 않고 앞뒤가 모두 한글일
      // 때. 라틴 글은 소문자 i·j 의 점이 공백 옆에 붙어 걸렸다("Keeps open" → "Keeps·open", ODL 106)
      if (sp >= 0 && !crowded() && /[가-힣]$/.test(at(before(sp))) && /^[가-힣]/.test(at(after(sp)))) chars[sp] = "·"
      continue
    }
    if (mark[0] === "□" && /^[0Oo○]$/.test(only)) chars[cover[0]] = "□"
    // 작은 고리 。 를 가운뎃점으로 읽은 자리("2회。관용차량" → "2회·관용차량", 예산서 산출 내역) — 그 글자를 。 로
    if (mark === "。" && /^[·•ㆍ]$/.test(only)) chars[cover[0]] = "。"
    if (cover.length || mark === "□\u0000") continue
    // 앞뒤 글자 사이 — 줄 끝은 마침표만(문장 끝 "…습니다.")
    const left = cells.filter(i => cx(i) < mid).pop(), right = cells.find(i => cx(i) > mid) ?? -1, next = at(right)
    if (left === undefined) {
      // 줄 머리는 뒤가 한글인 。 · 「 ▲ 만(예산서 세부 항목 "。사무실운영" — □ 는 glyph 판정이 엄한 leadingBullet 몫). 쪽번호 꼬리말 "- 1 -" 를
      // "1 -" 로 읽은 줄은 뒤 막대가 읽혔으면 앞 막대도 붙인다
      if (/[。·「▲]/.test(mark) && /^[가-힣]/.test(next) || mark === "-" && /^\s*[\dⅰ-ⅹivx]+\s*-\s*$/.test(chars.join(""))) chars[right] = mark + next
      continue
    }
    const prev = chars[left]
    if (right < 0 && mark !== "." || mark === "/" && !(/\d$/.test(prev) && /^\d/.test(next))) continue // 빗금은 숫자 사이만(분수)
    // 목차 리더·말줄임(옆 글자가 … · .)은 빠진 기호가 아니다. 가운뎃점은 쪽번호 앞 점도 아니다
    if (/[·.]/.test(mark) && (crowded() || /[….·]$/.test(prev) || /^[….·]/.test(next)) || mark === "·" && /^\d/.test(next)) continue
    if (sp >= 0 && /[·「]/.test(mark)) {
      // 여는 낫표는 다음 글자에 붙고 띄어 쓴 공백이 그 앞에 온다("은  행정" — 공백 CTC 자리는 반 칸씩 어긋난다) — 공백 무리의 마지막에 넣는다
      while (mark === "「" && at(sp + 1) === " ") sp++
      chars[sp] = mark
    } else chars[left] += mark
  }
}

/**
 * 줄 머리 고리 글머리 — 첫 글자가 ㅇ·O·o·0·○ 이고 뒤가 한글(여는 괄호 뒤 한글 포함)이면 그 자리 고리의 크기·채움(ringBullet)으로 ○ / ㅇ / o 를 정한다.
 * 모델이 같은 도형 ○ 를 "O"(→ restoreSymbols 가 ○)·"ㅇ" 로 오락가락 읽고, 자모 글머리 ㅇ 도 "O" 로 읽어 ○ 가 됐다
 */
function ring({ chars, at, cx, live, ink }: Line): boolean {
  const cells = live(), k = cells[0], kind = (i: number) => ringBullet(...ink, cx(i))
  // C·c 로도 읽는다("○ 제2차~제5차" → "C제2차", 구의회 예산 검토) — 진짜 C 는 오른쪽이 트여 ringBullet 이 고리로 보지 않는다
  if (!/^[ㅇOo0○Cc]$/.test(at(k))) return false
  // 고리만 든 칸("O"·"OO" — 서식 표의 해당 표시 ○, 한국어능력시험 계획 "×× | ○ | ○○") — 하나하나 도형 ○ 로 판정될 때만
  if (cells.length <= 3 && cells.every(i => /^[Oo]$/.test(chars[i]))) {
    // 이중 고리 ◎ 도 바깥 고리가 가늘어 ○ 로 판정된다(함평 목차 ◎ 열) — leadingBullet 이 ◎ 로 보면 그쪽에 맡긴다
    if (leadingBullet(...ink, cx(k))?.mark === "◎" || !cells.every(i => kind(i) === "○")) return false
    for (const i of cells) chars[i] = "○"
    return true
  }
  // 뒤 글이 한글이거나 여는 괄호 뒤 한글("❍(정책) 민생성장"), 숫자 뒤 한글("ｏ4대보험" 을 모델은 "04대보험" 으로 읽는다 — 숫자 0 은
  // 세로로 길어 ringBullet 이 고리로 보지 않는다). 라틴 대문자 약어 앞("❍ ICT 융복합" → "OICT")은 라틴 O("OECD")와 섞이니 획이 가는
  // 도형 ○ 로 판정될 때만 바꾸고 띄운다
  const rest = chars.slice(k + 1).join("").trimStart(), latin = /^[A-Z]{2,}/.test(rest) && /[Oo0]/.test(chars[k])
  const shape = latin || /^[(\[「【<]?\d*[가-힣]/.test(rest) ? kind(k) : null
  if (!shape || shape !== "○" && (latin || /[Cc]/.test(chars[k]))) return false
  chars[k] = latin && at(k + 1) !== " " ? "○ " : shape
  return true
}

/**
 * 평행 기호 ∥ — 사전에 있어도 모델은 "II"·"I" 로 읽는다(경기교육청 공문 작성 안내 "근거 ∥ 행정업무의 운영…"). 라틴 글자에 붙지 않은
 * I·| 한두 칸 토막 자리에 기운 가는 두 획이 나란하면(slantedPair) ∥ 한 글자로(토막 첫 칸에 넣고 나머지는 비운다)
 */
function parallels({ chars, at, cx, before, after, ink }: Line) {
  for (let s = 0, e = 0; s < chars.length; s = ++e) {
    if (!/^[I|]$/.test(chars[s])) continue
    while (/^[I|]$/.test(at(e + 1))) e++
    if (e - s <= 1 && !/[A-Za-z]/.test(at(s - 1) + at(e + 1)) && slantedPair(...ink, cx(before(s)), cx(after(e)))) chars.fill("", s, e + 1)[s] = "∥"
  }
}

/**
 * 로마 숫자 획 수 — 모델은 한 글리프 Ⅲ 을 "II"·"I" 로, Ⅱ 를 "I" 로 줄여 읽는다(장 제목 "Ⅲ. 2026년 …" → "II. 2026년 …").
 * 라틴 글자에 붙지 않은 I·Ⅰ~Ⅲ 토막마다 그 자리 세로 획 수(romanStems)를 세어 읽은 수와 다르면 Ⅰ~Ⅲ 한 글자로 바꾼다
 * (토막 첫 칸에 넣고 나머지 칸은 비운다). 숫자를 빠뜨리고 "." 부터 읽은 줄은 점 앞 잉크로 채운다
 */
function roman(line: Line) {
  const { chars, at, cx, before, after, ink } = line
  /** [s, e) 칸 자리 세로 획 수만큼의 로마 숫자 — 못 세면 빈 글 */
  const numeral = (s: number, e: number) => "ⅠⅡⅢ"[(romanStems(...ink, cx(before(s)), cx(after(e - 1)), /[가-힣]$/.test(at(before(s)))) ?? 0) - 1] ?? ""
  // 숫자 1 로 읽은 Ⅰ — 앞뒤가 숫자·라틴 글자가 아닌 홀로 선 1 이 좌우 대칭 세리프면(serifOne). "토픽1" → "토픽Ⅰ"
  swap(line, /^1$/, i => !/[\dA-Za-z]$/.test(at(i - 1)) && !/^[\dA-Za-z,]/.test(at(i + 1)) && serifOne(...ink, cx(i)) && "Ⅰ")
  // 세로 막대 | 로 읽은 로마 숫자 — 한글 바로 뒤("희망키움통장|")·마침표 앞("|.직업계고")·붙임표 사이("63-|-")의 홑 막대만, 그 자리 세로
  // 획 수로 Ⅰ~Ⅲ. 겹 막대 "||"·빈칸 사이 홑 막대는 장식 괘선이 튄 것이라 두지 않는다(목차 "목 차 ||").
  // 한글 파·피 로 읽은 Ⅲ 은 과제 번호 괄호 머리("(Ⅲ-1-①)" → "(파-1-①)", 농진청 성과계획 목차)만
  swap(line, /^[|파피]$/, i => {
    const p = at(before(i)), dash = at(after(i)) === "-", bar = chars[i] === "|"
    return at(i - 1) !== "|" && at(i + 1) !== "|" && (bar ? p === "-" && dash || /[가-힣]$/.test(at(i - 1)) || at(i + 1) === "." : p === "(" && dash) && numeral(i, i + 1)
  })
  // 숫자를 통째로 빠뜨리고 "." 부터 읽은 제목 줄(".세입·세출 …") — 점 앞 잉크가 세로 획이면 되살린다
  const k = after(-1)
  if (at(k) === "." && /[가-힣A-Za-z0-9]/.test(chars.slice(k + 1).join(""))) chars[k] = numeral(0, 0) + "."
  // 로마 숫자에 붙은 1 은 같은 토막으로 센다 ("[표 Ⅱ-4]" → "[표I1-4]")
  const numeric = (i: number) => /^[IⅠ-Ⅲ]$/.test(at(i)), inRoman = (i: number) => numeric(i) || at(i) === "1" && (numeric(i - 1) || numeric(i + 1))
  for (let s = 0, e = 0; s < chars.length; s = e) {
    if (!inRoman(e++) || /[A-Za-z]$/.test(at(s - 1))) continue
    // 로마 숫자 바로 뒤 홑 막대 "|" 는 같은 글리프의 획("통장Ⅱ" → "통장Ⅱ|" — "|" 자리가 둘째 획 위라 창에서 그 획이 빠졌다)
    while (inRoman(e) || at(e) === "|" && at(e + 1) !== "|") e++
    const glyph = /^[A-Za-z]/.test(at(e)) ? "" : numeral(s, e), read = chars.slice(s, e).join("")
    if (glyph && read !== glyph && read !== "I".repeat("ⅠⅡⅢ".indexOf(glyph) + 1)) chars.fill("", s, e)[s] = glyph
  }
}
