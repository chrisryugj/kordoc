/** 65차 pdf-digits-1: 숫자만 있는 줄(수험번호, 월/일, 음수)이 경고 없이 마크다운에서 빠지던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makePdf, text } from "./review65-pdf-helpers.js"

const linesOf = async (contents: string[], opts: Record<string, unknown> = {}): Promise<string[]> => {
  const r = await parse(makePdf(contents.map(content => ({ content }))), { ocr: false, ...opts })
  assert.ok(r.success)
  return r.markdown.split("\n").map(s => s.replace(/^#+ /, "").trim()).filter(Boolean)
}

describe("본문의 숫자 줄은 남긴다", () => {
  for (const opts of [{}, { removeHeaderFooter: false }]) {
    it(`"- 번호"·월/일·음수 줄 ${JSON.stringify(opts)}`, async () => {
      const ids = ["- 10023", "- 10158", "- 10342", "- 10577"]
      const list = await linesOf([text(72, 760, "2026년 제3회 임용시험 최종합격자", 14) + ids.map((n, i) => text(90, 700 - i * 24, n, 12)).join("")], opts)
      assert.deepEqual(list.slice(1), ids)
      const plan = await linesOf([text(72, 760, "사업 추진 일정", 14) + ["9/15", "10/20", "12/14"].map((d, i) => text(72, 700 - i * 60, d, 12) + text(72, 678 - i * 60, `단계 ${i + 1}을 시작한다.`, 11)).join("")], opts)
      for (const d of ["9/15", "10/20", "12/14"]) assert.ok(plan.includes(d), d)
      const value = await linesOf([text(72, 700, "가장 낮은 값은 다음과 같다.", 11) + text(72, 670, "-15", 12) + text(72, 640, "이상으로 측정을 마친다.", 11)], opts)
      assert.ok(value.includes("-15"))
    })
  }

  it("쪽 끝과 첫머리에 걸린 네 자리 수험번호", async () => {
    const nums = Array.from({ length: 62 }, (_, i) => String(1014 + i * 15))
    const col = (a: string[], top: number) => a.map((n, i) => text(280, top - i * 22, n, 12)).join("")
    const out = await linesOf([text(170, 767, "2026년 제2회 필기시험 합격자 수험번호", 15) + col(nums.slice(0, 31), 732), col(nums.slice(31), 770)])
    assert.deepEqual(out.slice(1), nums)
  })

  it("쪽 첫머리 제목 왼쪽의 절 번호 (여수 업무계획 \"2 부서별 주요업무\" 꼴)", async () => {
    const page = (n: string, t: string) => text(60, 770, n, 18) + text(160, 770, t, 18) + text(60, 700, "담당 부서는 다음 사항을 차질 없이 추진한다.", 11)
    const out = await linesOf([page("2", "재활용 활성화"), page("7", "안전 점검"), page("2", "소각장 개선"), page("5", "매립장 증설")])
    for (const n of ["2", "7", "5"]) assert.ok(out.some(l => new RegExp(`^${n}(?:\\s|$)`).test(l)), `${n}: ${JSON.stringify(out)}`)
  })
})

describe("쪽 번호와 섞인 본문 숫자", () => {
  for (const pages of [2, 3, 5]) for (const x of [100, 285]) it(`쪽 번호 바로 위까지 내려온 수험번호 명단 (${pages}쪽, x=${x})`, async () => {
    const list = Array.from({ length: pages }, (_, p) => Array.from({ length: 45 }, (_, k) => String(1001 + p * 100 + k * 2)))
    const out = await linesOf(list.map((ns, p) => ns.map((n, k) => text(x, 46 + (44 - k) * 16, n, 11)).join("") + text(290, 30, String(p + 1), 10)))
    assert.deepEqual(out, list.flat())
  })
  it("쪽마다 한 절씩 1 부터 느는 절 번호", async () => {
    const titles = ["재활용 활성화", "안전 점검", "소각장 개선", "매립장 증설"]
    const out = (await linesOf(titles.map((t, i) => text(60, 785, String(i + 1), 18) + text(160, 785, t, 18) + text(72, 700, `${"가나다라"[i]}군의 본문 글이 이어진다.`, 11)))).join("\n")
    for (const n of ["1", "2", "3", "4"]) assert.match(out, new RegExp(`^${n}(?:\\s|$)`, "m"))
  })
  it("쪽 번호 옆에 반 줄 내려 적은 총 쪽수는 뺀다", async () => {
    const out = await linesOf([1, 2].map(p => text(72, 700, `${"가나"[p - 1]}군의 본문 글이 이어진다.`, 11) + text(285, 30, String(p), 10) + text(318, 23, "15", 10)))
    assert.ok(!/\d/.test(out.join("\n")), JSON.stringify(out))
  })
})

describe("쪽 번호 줄은 종전대로 뺀다", () => {
  const doc = (nums: string[]) => nums.map((n, i) => text(72, 700, `${["가", "나", "다"][i]}군의 본문 문장은 이러하다.`, 11) + text(285, 30, n, 10))
  for (const nums of [["1", "2"], ["- 1 -", "- 2 -"], ["-1-", "-2-"], ["1 / 2", "2 / 2"], ["57", "58"], ["1", "2", "3"]]) {
    it(JSON.stringify(nums), async () => {
      const out = (await linesOf(doc(nums))).join("\n")
      assert.ok(!/\d/.test(out), out)
      const kept = await linesOf(doc(nums), { removeHeaderFooter: false })
      for (const n of nums) assert.ok(kept.includes(n), `${n}: ${JSON.stringify(kept)}`)
    })
  }
})
