/**
 * 54차 리뷰 공문서 점검(lint) 큰 입력 시험의 자식 프로세스 (review54-lint-perf.test.ts 가 힙 상한을 걸고 띄운다). 결과를 JSON 한 줄로.
 * argv: 시나리오 크기 [검수 옵션 JSON]
 *  money N           : "금1원(일" + 공백 N 칸 (표기법 MONEY_HANGUL_MISMATCH)
 *  munche N          : "○ 아니라" + 공백 N 칸 (문체 NOT_A_BUT)
 *  munche-link N     : "○ " + 닫히지 않은 "[](" N 번 (문체 링크 껍데기)
 *  logic N           : "Ⅰ" + 공백 N 칸 + "1" (구성 장 이름)
 *  writing N         : "가" + 공백 N 칸 + "나" (견본 견주기 줄 앞뒤 공백)
 *  writing-sched N   : "□ 2026" + 공백 N 칸 + "x" (견본 견주기 일정 줄 날짜)
 *  writing-end N     : "ㅇ 가" + 공백 N 칸 + "나" (견본 견주기 끝맺음)
 *  slop-yq N         : 연도 약칭 줄 N 개 (윤문 따옴표 모으기)
 *  numbers-unit N    : 칸마다 "(억원)" 인 N 칸 표 (수치 대조 단위 표기)
 *  numbers-context N : 표 옆 문단 하나에 표에 없는 수치 N 개 (수치 대조 문맥 메모리)
 *  blocks-diagonal N : 표 칸 N 개를 대각선으로(열은 1천 칸마다 되풀이) (블록 검수 펼치기)
 *  blocks-capped N   : 블록 범위 안(행 1만·열 1천)에서 칸 N 개를 흩뿌림
 *  blocks-wide N     : 행마다 칸 1천 개(열 상한), 칸마다 지적 하나 (블록 검수 위치 찾기)
 */
import { runLintSuite, type LintSuiteOptions } from "../src/hwpx/lint-suite.js"
import { lintBlocks, type LintBlock } from "../src/hwpx/lint-blocks.js"
import { builtinWriting } from "../src/hwpx/writing-builtin.js"
import { stopwatch } from "./time-budget.js"

const [kind, nRaw, optsRaw] = process.argv.slice(2)
const n = Number(nRaw)
const extra: LintSuiteOptions = optsRaw ? JSON.parse(optsRaw) : {}
const sp = " ".repeat(n)
const writing = { writing: builtinWriting("광진구")!.profile }

const suite = (text: string, opts: LintSuiteOptions) => ({ chars: text.length, run: () => runLintSuite(text, { ...opts, ...extra }) })
const blocks = (list: LintBlock[]) => ({ chars: JSON.stringify(list).length, run: () => lintBlocks(list, extra) })

const cases: Record<string, () => { chars: number; run: () => unknown }> = {
  "money": () => suite("금1원(일" + sp + "x", {}),
  "munche": () => suite("○ 아니라" + sp + "x", { munche: true }),
  "munche-link": () => suite("○ " + "[](".repeat(n), { munche: true }),
  "logic": () => suite("Ⅰ" + sp + "1", { logic: true }),
  "writing": () => suite("가" + sp + "나", writing),
  "writing-sched": () => suite("□ 2026" + sp + "x", writing),
  "writing-end": () => suite("□ 추진 배경\nㅇ 가" + sp + "나", writing),
  "slop-yq": () => suite(Array.from({ length: n }, () => "- ’26. 1. 1.").join("\n"), { slop: true }),
  "numbers-unit": () => {
    const head = "| " + Array.from({ length: 10 }, (_, c) => `열${c}`).join(" | ") + " |\n|" + " --- |".repeat(10)
    const rows = Array.from({ length: Math.ceil(n / 10) }, (_, r) => "| " + Array.from({ length: 10 }, (_, c) => `${r * 10 + c + 1000}(억원)`).join(" | ") + " |")
    return suite(head + "\n" + rows.join("\n") + "\n\n본문 1명\n", { numbers: true })
  },
  "numbers-context": () => {
    const table = "| 구분 | 인원 |\n| --- | --- |\n| 가 | 11명 |\n| 나 | 12명 |\n| 다 | 13명 |\n| 라 | 14명 |\n| 마 | 15명 |"
    return suite(table + "\n\n" + Array.from({ length: n }, (_, i) => `${1000 + i}명`).join(" ") + "\n", { numbers: true })
  },
  // 행·열 번호는 블록 범위(행 1만·열 1천) 안에서만: 범위 밖은 lintBlocks 가 거절한다
  "blocks-diagonal": () => blocks(Array.from({ length: n }, (_, i) => ({ id: `c${i}`, text: "", table: { id: "t", row: i, col: i % 1_000 } }))),
  "blocks-capped": () => blocks(Array.from({ length: n }, (_, i) => ({ id: `c${i}`, text: "", table: { id: "t", row: i % 10_000, col: i % 1_000 } }))),
  "blocks-wide": () => blocks(Array.from({ length: n }, (_, i) => ({ id: `c${i}`, text: "컨텐츠", table: { id: "t", row: Math.floor(i / 1_000), col: i % 1_000 } }))),
}

const c = cases[kind]()
const baseRssMB = Math.round(process.resourceUsage().maxRSS / 1024)
const took = stopwatch()
const result = c.run() as { findings?: unknown[]; numbers?: { review: unknown[] } }
const ms = Math.round(took())
process.stdout.write(JSON.stringify({
  kind, n, chars: c.chars, ms, baseRssMB, maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
  findings: result.findings?.length ?? 0, review: result.numbers?.review.length ?? 0,
}) + "\n")
