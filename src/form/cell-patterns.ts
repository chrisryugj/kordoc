/** 칸 안 빈칸 채우기: 괄호 빈칸("일반(  )통")과 고르기 표지(□·[ ]). 고르기 표지는 표 밖 줄도 같이 쓴다 */
import { labelNames, normalizeLabel, type ValueCursor } from "./match.js"

/** 채운 것과 바꿀 자리(받은 글의 좌표, 차례대로) */
interface TextEdits {
  matches: Array<{ key: string; label: string; value: string }>
  edits: Array<{ start: number; end: number; replacement: string }>
}

/** 고르기 표지(이미 고른 것 포함, U+F0FE 는 Wingdings 체크 네모) */
const MARK_RE = /[□☐☑■\uF0FE]|[[［][^\S\n]*(?:[VvXx✓✔√][^\S\n]*)?[\]］]/g
/** 괄호로 묶은 글. 표지가 들었으면 안을 따로 본다("공개청원의 (공개[ ] 비공개[ ]) 결정") */
const GROUP_RE = /[(（【{][^()（）【】{}\n]*[)）】}]/g
const LETTER_RE = /[가-힣A-Za-z]/
/** 표지 뒤 항목 이름("신규 등록"): 다음 표지·줄 끝·여는 괄호·쌍점·쉼표 앞까지 */
const ITEM_RE = /^(?:[^\n□☐☑■○◯●✓✔√<([（［:：,，]|(?<=\d),(?=\d))+/
/** 항목 이름 뒤에 딸려 온 글: 닫는 괄호 뒤 문장("([ ]변경 [ ]취소)를 신청합니다")·안내("비해당 * 해당여부")·다음 글머리("3회 이상 ▲넘어짐")·
 *  다음 항목의 번호("위탁형 2. [ ]공동연구형") */
const ITEM_REST_RE = /[)\]}）］】*※∘◦•▲△▶▷].*$|\s(?:\d{1,2}[.)]|[①-⑳])\s*$/s
/** 항목 이름 끝의 구분 부호("남 / "·"동의합니다.") */
const ITEM_END_RE = /(?<![\s./ㆍ・･\-])[\s./ㆍ・･\-]+$/
/** 고른다는 뜻의 값 */
const CHECKS = new Set(["☑", "✓", "✔", "√", "v", "V", "true", "1", "yes", "o", "O"])

/** 마지막 표지 뒤에 바로 오는 다른 칸: 서명란·날짜·안내 글 */
const NEXT_FIELD_RE = /^\s*(?:※|[(（]\s*(?:서\s*명|날\s*인|(?:직\s*)?인\s*[)）])|(?:성\s*명|이\s*름|서\s*명|신청인|신고인|동의자|작성자)\s*[:：]|(?:20\d*\s*)?년\s|20\d\d\s*\.\s*\d)/
/** 한 물음의 두 답인가: "예"·"아니오", "동의함"·"동의하지 않음", "신청"·"미신청". 첫 이름은 앞에 물음이 있어 끝 낱말만 본다 */
const isAnswerPair = (first: string, second = ""): boolean => {
  const a = (/[가-힣A-Za-z]+(?=\s?[:：]?$)/.exec(first.trimEnd().slice(-12))?.[0] ?? "").replace(/(?:함|합니다)$/, ""), b = second.trim().slice(0, 12)
  return /^(?:예|네|남|유|가|있[음다]|찬성|yes)\/(?:아니[오요]|여|무|부|없[음다]|반대|no)/i.test(`${a}/${b}`)
    || (a !== "" && (/^[미비부불]/.test(b) ? b.startsWith(a, 1) : b.startsWith(a) && /[않없]/.test(b)))
}

/**
 * 표지가 이름 뒤에 있는 줄("자택[ ] 직장[ ]"·"동의함 □ 동의하지 않음 □")의 표지 자리 → 그 앞 이름. 이름으로 시작하는 줄에서 마지막 표지 뒤에 이름이 없거나
 * 다른 칸이 오거나("… □   성명 :"), 첫 두 이름이 한 물음의 두 답이거나, 표지가 앞 낱말에 바로 이어지거나("재검사[ ] 재검정[ ] 신청서") 표지 뒤가
 * 쉼표면 뒤 표지다. 종전엔 표지 뒤 낱말만 보아 "동의하지 않음" 을 고르면 "동의함" 네모에 표시했다
 */
function marksAfterNames(text: string): Map<number, string> {
  const out = new Map<number, string>()
  const see = (part: string, at: number): void => {
    const marks = [...part.matchAll(MARK_RE)].map(m => ({ start: m.index, end: m.index + m[0].length }))
    const names = marks.map((m, i) => part.slice(i ? marks[i - 1].end : 0, m.start))
    if (!marks.length || names.some(n => !LETTER_RE.test(n))) return // 앞 표지("□ 남 □ 여")나 숫자 네모칸("우편번호 □□□-□□□")
    const rest = part.slice(marks.at(-1)!.end)
    const after = !/[^\s.,，、·ㆍ]/.test(rest) || NEXT_FIELD_RE.test(rest) || isAnswerPair(names[0], names[1])
      || names.some((n, i) => i > 0 && /^\s*[,，、/]/.test(n))
      || marks.every((m, i) => /[가-힣A-Za-z)）]$/.test(names[i]) && !LETTER_RE.test(part.charAt(m.end)))
    if (after) marks.forEach((m, i) => out.set(at + m.start, names[i]))
  }
  for (const line of text.matchAll(/[^\n]+/g)) {
    see(line[0].replace(GROUP_RE, (group: string, i: number) => {
      if (group.search(MARK_RE) < 0) return group
      see(group.slice(1, -1), line.index + i + 1)
      return "\0".repeat(group.length)
    }), line.index)
  }
  return out
}

/**
 * 고르기 표지에 표시한다: 키가 항목 이름이고 값이 표시("☑"·"V"·"1" …)면 □ → ☑, [ ] → [√] (법령 서식은 "[ ]에는 해당되는 곳에 √표를 합니다").
 * 배열의 빈 글은 그 줄을 고르지 않고 다음 줄로 넘긴다(같은 동의 줄이 여럿인 서식). done: 뒤의 괄호 빈칸에 이미 값을 쓴 항목 이름의 자리
 */
export function checkMarks(text: string, values: ValueCursor, matchedLabels: Set<string>, done?: Set<number>): TextEdits {
  const out: TextEdits = { matches: [], edits: [] }, before = marksAfterNames(text)
  const check = (start: number, box: string, names: string[], label: (key: string) => string): void => {
    const key = names.find(k => k && values.available(k))
    if (key === undefined) return
    // 계약: 빈 문자열은 "체크 안 함" — 체크 의사는 ☑/true/1 등 명시 값으로만 표현한다
    const value = values.peek(key)!.trim(), checked = CHECKS.has(value)
    if (checked || (!value && values.isArray(key))) values.consume(key)
    if (!checked) return
    matchedLabels.add(key)
    out.matches.push({ key, label: label(key), value: "☑" })
    out.edits.push(box.length > 1 ? { start: start + 1, end: start + box.length - 1, replacement: "√" } : { start, end: start + 1, replacement: "☑" })
  }
  // □ 바로 뒤 첨자 주석("□<sup>주</sup>신규")은 두고 그 뒤 낱말로 맞춘다. □·첨자 주석 뒤 줄 안 빈칸("□ 신규"·"□<sup>주2)</sup> 신규")도
  // 두고 맞춘다: 종전엔 빈칸 든 꼴의 체크 칸을 못 채웠다
  let last = -1
  for (const m of text.matchAll(/([□☐]|[[［][^\S\n]*[\]］])([ \t\u00a0]*(?:<(su[bp])>([^<]{1,10})<\/\3>[ \t\u00a0]*)?)([가-힣A-Za-z]*)/g)) {
    const [, box, script, , note, keyword] = m, own = before.get(m.index), at = m.index + box.length + script.length
    // 앞 항목이 낱말 하나뿐이면 이 항목 뒤의 조사는 문장의 것이다("[ ]양도, [ ]양수, [ ]보관을 신고합니다" 의 "보관")
    const listed = last >= 0 && /^[^\S\n]*[가-힣A-Za-z]+[^\S\n]*(?:[,，、/ㆍ·][^\S\n]*)?$/.test(text.slice(last, m.index))
    last = m.index + box.length
    if (own !== undefined) {
      // 앞의 구분 부호를 빼고, 쌍점·물음표가 있으면 그 뒤 이름도 본다("특별취급 요청: 예□ 아니오□")
      const name = own.replace(/^[\s,，、./ㆍ·・-]+/, "").trim(), short = name.split(/[:：?？]\s*(?=\S)/).at(-1)!
      check(m.index, box, [...labelNames(name), ...labelNames(short)], key => `${labelNames(name).includes(key) ? name : short}${box}`)
    } else if (!done?.has(at)) {
      // 첨자 뒤에 낱말이 없으면 첨자가 이름이다("□<sup>예</sup> □<sup>아니오</sup>"). "[ ]" 는 첫 낱말만으로 맞추지 않는다: 종류가 갈리는 법령 서식의
      // "[ ] 변경 신고 [ ] 변경 허가" 에서 키 "변경" 이 둘 다 고르게 된다
      const whole = note && !/[가-힣A-Za-z\d]/.test(text.charAt(at)) ? note : ITEM_RE.exec(text.slice(at))?.[0] ?? ""
      const names = [whole, whole.replace(ITEM_REST_RE, "")].map(n => n.replace(ITEM_END_RE, ""))
      names.push(`${names[1]}.`)
      if (listed) names.push(...names[1].match(/^[가-힣A-Za-z]{2,}?(?=(?:을|를|으로|합니다)(?:\s|$))/) ?? [])
      if (keyword && box.length === 1) names.push(keyword)
      check(m.index, box, names.map(normalizeLabel), key => box + names.find(n => normalizeLabel(n) === key))
    }
  }
  return out
}

/**
 * 셀 텍스트에서 인셀 패턴을 찾아 교체 — 체크박스 + 괄호 빈칸.
 *
 * 지원 패턴:
 * 1. 괄호 빈칸: `일반(  )통` → 키 "일반통" 또는 "일반" 매칭 시 → `일반(값)통`
 * 2. 체크박스: `□부` → 키 "부" 매칭 시 → `☑부`, `[ ]부` → `[√]부`, `자택[ ]` → `자택[√]` (checkMarks)
 *
 * 이름이 괄호 안에 있는 빈칸("(전화번호:    )")은 parenBlanks 로 따로 읽는다.
 *
 * @returns 교체된 텍스트 + 매칭된 키 목록 + 바꾼 자리(cellText 좌표, 차례대로). null이면 교체 없음.
 */
export function fillInCellPatterns(
  cellText: string,
  values: ValueCursor,
  matchedLabels: Set<string>,
  /** require_unique 2차에서 거부된 라벨 셀 차단 (sfill-2 전략0) — 전략 1~3과 동일 계약 */
  blockedLabels?: Set<string>,
  /** 칸 글에 넣을 때 값을 바꾸는 함수: IR 글은 리터럴 "<u>"·"$" 를 IR 규약으로 담는다(filler.ts). 보고하는 값(matches)은 그대로 */
  encode: (value: string) => string = v => v,
): (TextEdits & { text: string }) | null {
  const matches: TextEdits["matches"] = [], edits: TextEdits["edits"] = [], done = new Set<number>()

  // 1) 괄호 빈칸: keyword(\s+)suffix → keyword(value)suffix
  for (const m of cellText.matchAll(/(?<![가-힣A-Za-z])([가-힣A-Za-z]+)\(\s{1,}\)([가-힣A-Za-z]*)/g)) {
    const [whole, prefix, suffix] = m
    const label = prefix + suffix  // "일반" + "통" = "일반통"
    const normalizedLabel = normalizeLabel(label)
    // require_unique 2차: 이 라벨이 거부됐으면 접두사 폴백으로 남의 키에 재배정 금지 (sfill-2 전략0)
    if (blockedLabels?.has(normalizedLabel)) continue
    // 정확 매칭 → 접두사만 매칭 순
    const matchKey = values.available(normalizedLabel)
      ? normalizedLabel
      : values.available(normalizeLabel(prefix))
        ? normalizeLabel(prefix)
        : undefined
    if (matchKey === undefined) continue
    // "[ ]기타(   )" 에 준 ☑ 는 네모의 것이다: 종전엔 괄호 안에도 적었고, 배열 값이면 괄호가 먼저 써 버려 네모를 고르지 못했다
    let at = m.index - 1
    while (at >= 0 && /[^\S\n]/.test(cellText[at])) at--
    if (/[□☐☑■\]］]/.test(cellText.charAt(at))) {
      const value = values.peek(matchKey)!.trim()
      if (!value || CHECKS.has(value)) continue
      done.add(m.index)
    }

    const newValue = values.consume(matchKey)!
    matchedLabels.add(matchKey)
    matches.push({ key: matchKey, label, value: newValue })
    edits.push({ start: m.index + prefix.length + 1, end: m.index + whole.length - suffix.length - 1, replacement: encode(newValue) })
  }

  // 2) 고르기 표지
  const marks = checkMarks(cellText, values, matchedLabels, done)
  matches.push(...marks.matches)
  edits.push(...marks.edits)

  if (matches.length === 0) return null
  edits.sort((a, b) => a.start - b.start)
  return { text: applyEdits(cellText, edits), matches, edits }
}

/** 겹치지 않고 차례대로인 바꿀 자리들을 글에 적용한다 */
export function applyEdits(text: string, edits: TextEdits["edits"]): string {
  let out = "", from = 0
  for (const e of edits) { out += text.slice(from, e.start) + e.replacement; from = e.end }
  return out + text.slice(from)
}
