/**
 * 가리기에서 남길 글(keep: 기관 대표번호·담당 공무원 이름 등) 비교. redact.ts(글·마크다운)와 redact-scrub.ts(파일 안 글 단위)가 쓴다.
 * 걸린 글이 남길 글과 같거나(구분 글자·영문 대소문자 무시) 남길 글 안에 낱말째 들어 있으면 남긴다. 글자 일부만 겹치면 가린다.
 * 탐지기와 같은 정규화(normalizeForDetect: 전각 숫자·여러 줄표·특수 공백)를 거친 글끼리 비교한다.
 * 전자우편·IP 모양은 구분 글자도 값의 일부라("a.b@x.com" 과 "ab@x.com" 은 다른 주소) 지우지 않고 맞댄다
 */
import { normalizeForDetect } from "./redact.js"

/** 걸린 글(value)을 남길지: text 는 그 글이 든 글, at 은 그 안 자리 */
export type RedactKeep = (value: string, text: string, at: number) => boolean

/** 남길 글 비교에서 무시하는 구분 글자: 공백·하이픈·반각 줄표(U+2013)·점·괄호·가운뎃점·쉼표·세로선 */
const SEP_CLASS = "[\\s\\-" + String.fromCharCode(0x2013) + ".()·,|]"
const SEP_RE = new RegExp(SEP_CLASS, "g")
/** 구분 글자를 지우면 다른 값이 같아지는 모양: 전자우편·IPv4 */
const exact = (s: string): boolean => s.includes("@") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(s.trim())
const norm = (s: string): string => {
  const n = normalizeForDetect(s).toLowerCase()
  return exact(n) ? n.trim() : n.replace(SEP_RE, "")
}
const escapeRe = (c: string): string => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
/** s 의 글자를 차례로 찾는 정규식 원문 (전자우편·IP 모양이 아니면 구분 글자를 사이사이 허용) */
const pattern = (s: string): string => {
  const n = normalizeForDetect(s)
  return exact(n) ? [...n.trim()].map(escapeRe).join("") : [...n.replace(SEP_RE, "")].map(escapeRe).join(SEP_CLASS + "*")
}

/** 남길 글 안에 걸린 글이 낱말째 들어 있나 (앞뒤가 글자·숫자가 아님). 전자우편은 점·밑줄도 낱말 글자다 */
function hasUnit(keep: string, hit: string): boolean {
  if ([...hit.replace(SEP_RE, "")].length < 2) return false
  const word = hit.includes("@") ? /[가-힣A-Za-z0-9._%+-]/ : /[가-힣A-Za-z0-9]/
  for (const m of keep.matchAll(new RegExp(pattern(hit), "gi"))) {
    const before = keep[m.index - 1]
    const after = keep[m.index + m[0].length]
    if ((!before || !word.test(before)) && (!after || !word.test(after))) return true
  }
  return false
}

/**
 * 남길 글 목록 → 남길지 정하는 함수 (두 글자 넘는 남길 글이 없으면 undefined). 남길 것: 같은 글이거나, 남길 글 안에 낱말째 들어 있거나,
 * 원문에서 남길 글이 나온 자리가 걸린 곳을 덮을 때(주소 규칙이 "시청로 123" 의 "시청로 1" 만 잡은 것)
 */
export function redactKeepMatcher(keep?: readonly string[]): RedactKeep | undefined {
  const list = (keep ?? []).map((raw) => ({ raw: normalizeForDetect(raw), n: norm(raw), re: new RegExp(pattern(raw), "gi") })).filter((k) => k.n.length >= 2)
  if (!list.length) return undefined
  const covered = (k: (typeof list)[number], text: string, at: number, len: number): boolean => {
    const from = Math.max(0, at - k.raw.length * 3)
    for (const m of normalizeForDetect(text.slice(from, at + len + k.raw.length * 3)).matchAll(k.re)) {
      const start = from + m.index
      if (start <= at && start + m[0].length >= at + len) return true
    }
    return false
  }
  return (value, text, at) => {
    const n = norm(value)
    const v = normalizeForDetect(value)
    return n.length >= 2 && list.some((k) => k.n === n || (k.n.includes(n) && (hasUnit(k.raw, v) || covered(k, text, at, value.length))))
  }
}
