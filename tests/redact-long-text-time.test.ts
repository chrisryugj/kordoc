/**
 * 이름·주소까지 켠 가리기의 시간이 글 길이에 비례한다. 걸린 곳마다 앞에 걸린 곳을 모두 훑어 직함과 이름 1만 6천 쌍에 1.8초가 걸렸고,
 * 앞에 있는 칸 경계·직함을 보는 정규식이 빈칸 자리마다 앞쪽 빈칸을 다 훑어 빈칸 20만 자에 14초를 넘겼다
 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { redactMarkdown, DEFAULT_REDACT_RULES } from "../src/redact.js"
import { DETECT_STEPS } from "../src/redact-rules.js"
import { SIGN_NEXT_RE } from "../src/redact-table.js"
import { assertGrowth, elapsed } from "./time-budget.js"

const rules = [...DEFAULT_REDACT_RULES, "name", "address"] as const
const names = ["김가온", "이서준", "박하늘", "최다온", "정유진"]
const many = (n: number, f: (name: string, i: number) => string): string => Array.from({ length: n }, (_, i) => f(names[i % 5], i)).join("")

/** 보통 명부와 결재선. 먼저 돌려 둔다: V8 은 짧은 글로 여러 번 돌린 정규식을 다시 번역하고, 빈칸을 훑는 시간은 그 뒤에야 나타난다 */
const usual = "| 연번 | 성명 | 연락처 | 주소 |\n| --- | --- | --- | --- |\n"
  + many(3000, (name, i) => `| ${i} | ${name} | 010-1234-${1000 + i} | 서울특별시 광진구 자양로 ${i} |\n`)
  + many(1500, (name, i) => `주무관 ${name} 예방팀장 이서준 예방과장 12/${1 + i % 28}  위원 박하늘 (한국대 교수) 성명: 최다온 金度賢\n`)

const TEXTS: Array<[string, (n: number) => string]> = [
  ["이름 나열", n => many(n / 5, name => `${name}, `)],
  ["직함과 이름", n => many(n / 7, name => `팀장 ${name} `)],
  ["직함과 이름, 나열한 이름", n => many(n / 13, name => `팀장 ${name}, 이서준. `)],
  ["주민등록번호와 이름", n => many(n / 20, name => `900101-1234567 (${name}) `)],
  ["결재선", n => many(n / 16, (name, i) => `주무관 ${name} 총무과장 12/${1 + i % 28} `)],
  ["직함 뒤 빈칸과 날짜", n => `과장${" ".repeat(n)}12/31\n김가온`],
  ["빈칸", n => `김${" ".repeat(n)}가온`],
  ["칸 안 빈칸", n => `| 성명 |${" ".repeat(n)}김가온`],
  ["탭", n => `김가온${"\t".repeat(n)}가`],
  ["닫지 않은 칸 태그", n => `${"<td a".repeat(n / 5)}가`],
]

it("긴 글 가리기: 시간이 글 길이에 비례한다", async () => {
  redactMarkdown(usual, { rules })
  const time = (f: (n: number) => string, n: number) => { const text = f(n); return elapsed(() => redactMarkdown(text, { rules })) }
  for (const [name, f] of TEXTS) {
    await assertGrowth(time(f, 24_000), time(f, 192_000), a => Math.max(a, 20) * 20).catch((e: Error) => { throw new Error(`${name}: ${e.message}`) })
  }
})

/** 정규식 맨 앞의 뒤보기 "(?<=…)". 없으면 빈 글 */
function leadingLookbehind(source: string): string {
  if (!source.startsWith("(?<=")) return ""
  let depth = 0, inClass = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (c === "\\") i++
    else if (inClass) inClass = c !== "]"
    else if (c === "[") inClass = true
    else if (c === "(") depth++
    else if (c === ")" && --depth === 0) return source.slice(0, i + 1)
  }
  return source
}

it("앞쪽을 길이 제한 없이 훑는 정규식은 값의 첫 글자부터 확인한다", () => {
  // 시간으로는 늘 나타나지 않는다: V8 은 앞서 본 글에 따라 빈칸 자리를 건너뛰기도 한다. 그래서 꼴을 본다
  const all = [...DETECT_STEPS.flatMap(([rule, variants]) => variants.map((v, i) => [`${rule} ${i}`, v.re] as const)), ["결재선 다음 줄", SIGN_NEXT_RE] as const]
  const slow = all.filter(([, re]) => /[*+]|\{\d+,\}/.test(leadingLookbehind(re.source).replace(/\\.|\[[^\]]*\]/g, "x")))
  assert.deepEqual(slow.map(([name]) => name), [])
})
