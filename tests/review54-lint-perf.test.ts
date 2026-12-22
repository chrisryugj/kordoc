/**
 * 54차 리뷰 재현: 공문서 점검(lint)의 시간·메모리. 고치기 전에는 아래 입력에서
 *  - 표기법 금액 한글 대조: "금1원(일" + 공백 6.4만 칸 2.2초 (\s*원?\s* 공백 둘이 맞닿음)
 *  - 문체 NOT_A_BUT·링크 껍데기, 구성 장 이름, 견본 견주기 줄 공백·일정 줄 날짜·끝맺음: 공백 4만~6.4만 칸에 1~4초
 *  - 윤문 연도 약칭 모으기: 98만 자 5.8초 (매치마다 배열 통째 복사)
 *  - 수치 대조 단위 표기 "(억원)" 2만 칸 3.6초, 표에 없는 수치 1만 개 문단 하나에 RSS 1.4GB (지적마다 문단 전체를 붙잡음)
 *  - 블록 검수 대각선 칸 4천 개 1.7GB·5.6초, MCP·워커 상한 안 1.3GB, 한 행 칸 4만 개·칸마다 지적 2.2초.
 *    지금은 라이브러리도 블록 범위(행 1만·열 1천)를 검사해 열 1천을 넘는 칸은 받지 않으므로 범위 안 입력으로 잰다
 *    (열이 1천마다 되풀이되는 대각선 4천 칸 = 펼치면 400만 칸, 행마다 칸 1천 개 × 40행)
 * 큰 입력은 모두 자식 프로세스(RSS 1.5GB 를 넘으면 SIGKILL)에서 잰다. 시간은 자식 안에서 검수만 잰 값
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { runGuarded } from "./review53-input.js"
import { budget } from "./time-budget.js"

const CHILD = fileURLToPath(new URL("./review54-lint-child.ts", import.meta.url))
interface Out { ms: number; chars: number; baseRssMB: number; maxRssMB: number; findings: number; review: number }
// CI 기계는 이 맥보다 2~3배 느려 시간 상한에 여유를 곱한다(윤문 연도 약칭 99만 자가 CI 에서 1.5초를 넘었다).
// 고치기 전 코드는 여기서도 상한의 몇 배라 회귀는 그대로 잡힌다(예: 윤문 6.4초, 단위 표기 3.3초, 블록 2.2초)
const SLACK = process.env.CI ? 3 : 1
async function child(kind: string, n: number, opts?: object): Promise<Out> {
  const r = await runGuarded(CHILD, [kind, String(n), ...(opts ? [JSON.stringify(opts)] : [])], { maxRssMB: 1536, timeoutMs: 60_000 })
  assert.equal(r.killed, undefined, `${kind} n=${n} 자식을 끊음(${r.killed}, ps 최대 ${r.psMaxRssMB}MB)`)
  assert.equal(r.status, 0, r.stderr)
  return r.out as unknown as Out
}

describe("54차 lint: 긴 공백 줄의 정규식이 제곱으로 돌지 않는다", () => {
  for (const [kind, n, label] of [
    ["money", 64_000, "표기법 금액 한글 대조('금1원(일' 뒤 공백)"],
    ["munche", 64_000, "문체 NOT_A_BUT('아니라' 뒤 공백)"],
    ["munche-link", 40_000, "문체 링크 껍데기(닫히지 않은 '[](' 4만 번)"],
    ["logic", 64_000, "구성 장 이름('Ⅰ' 뒤 공백)"],
    ["writing", 40_000, "견본 견주기 줄 앞뒤 공백"],
    ["writing-sched", 40_000, "견본 견주기 일정 줄 날짜('□ 2026' 뒤 공백)"],
    ["writing-end", 40_000, "견본 견주기 끝맺음('ㅇ 가' 뒤 공백)"],
  ] as const) {
    it(`${label}: ${n.toLocaleString()}칸이 0.3초 안`, async () => {
      const r = await child(kind, n)
      assert.ok(r.ms < budget(300) * SLACK, `${r.chars}자에 ${r.ms}ms`)
    })
  }
})

describe("54차 lint: 모으기·대조가 입력 크기의 제곱으로 돌지 않는다", () => {
  it("윤문 연도 약칭 줄 7.6만 개(99만 자)가 1.5초 안", async () => {
    const r = await child("slop-yq", 76_000)
    assert.ok(r.ms < budget(1500) * SLACK, `${r.chars}자에 ${r.ms}ms`)
  })
  it("수치 대조: 칸마다 '(억원)' 인 2만 칸 표가 0.5초 안", async () => {
    const r = await child("numbers-unit", 20_000)
    assert.ok(r.ms < budget(500) * SLACK, `${r.chars}자에 ${r.ms}ms`)
  })
  it("블록 검수: 행마다 칸 1천 개 × 40행, 칸마다 지적 하나가 1초 안이고 지적은 칸마다", async () => {
    const r = await child("blocks-wide", 40_000)
    assert.ok(r.ms < budget(1000) * SLACK, `${r.ms}ms`)
    assert.equal(r.findings, 40_000)
  })
})

describe("54차 lint: 메모리", () => {
  it("수치 대조: 표 옆 문단 하나에 표에 없는 수치 1만 개가 RSS 300MB 안(지적은 1만 개 그대로)", async () => {
    const r = await child("numbers-context", 10_000)
    assert.equal(r.review, 10_000)
    assert.ok(r.maxRssMB < 300, `RSS ${r.maxRssMB}MB (검수 전 ${r.baseRssMB}MB)`)
  })
  it("블록 검수: 대각선 칸 4천 개(열은 1천마다 되풀이, 펼치면 400만 칸)가 RSS 300MB·1초 안", async () => {
    const r = await child("blocks-diagonal", 4_000)
    assert.ok(r.maxRssMB < 300 && r.ms < budget(1000) * SLACK, `RSS ${r.maxRssMB}MB·${r.ms}ms`)
  })
  it("블록 검수: MCP·워커 상한 안(블록 2만·행 1만·열 1천)이 검수를 다 켜도 RSS 400MB 안", async () => {
    const r = await child("blocks-capped", 20_000, { munche: true, slop: true, logic: true, numbers: true, budget: true })
    assert.ok(r.maxRssMB < 400, `RSS ${r.maxRssMB}MB·${r.ms}ms`)
  })
})
