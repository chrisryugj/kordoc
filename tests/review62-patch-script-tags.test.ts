// 62차: 패치의 넣기 경로가 첨자 표지 <sup>·<sub> 를 글자로 쓰거나(새 문단·새 표·문단을 표로) 표지를 걷고 평문으로 썼다
// (HWPX 새 행·복제 행·칸 안 새 줄, HWP 칸 고침·새 행). "10<sup>4</sup> 원" 이 "10\<sup>4\</sup> 원" 이나 "104 원" 이 됐다.
// 넣는 글은 조각 서식대로 첨자(·밑줄) 글자 모양 run 으로 쓴다
import { test } from "node:test"
import assert from "node:assert/strict"
import { patchHwpx, patchHwp, hwpxToHwp } from "../src/index.js"
import { makeSupHwpx, literalTags, keepMd } from "./review62-sup-hwpx.js"

const MD = "머리 문단\n\n면적은 30m 입니다\n\n| 가 | 나 |\n|---|---|\n| 주소 | 값 |\n| □⟦주1)⟧ 해당 | 예 |\n\n"
  + "<table><tr><td colspan=\"2\">합친 칸</td></tr><tr><td>가</td><td>나</td></tr></table>\n\n끝 문단\n"

async function hwpxCase(edit: (md: string) => string): Promise<{ md: string; literal: number; applied: number }> {
  const form = await makeSupHwpx(MD)
  const md0 = await keepMd(form)
  const edited = edit(md0)
  assert.notEqual(edited, md0, "편집이 걸리지 않음")
  const r = await patchHwpx(form, edited)
  return { md: await keepMd(r.data), literal: await literalTags(r.data), applied: r.applied }
}

test("patchHwpx 새 문단: 위첨자는 위첨자 run 으로, 밑줄은 밑줄 run 으로", async () => {
  const sup = await hwpxCase(s => s.replace("머리 문단\n\n", "머리 문단\n\n새 10<sup>4</sup> 원\n\n"))
  assert.equal(sup.literal, 0)
  assert.ok(sup.md.includes("\n새 10<sup>4</sup> 원\n"), sup.md.slice(0, 80))
  const u = await hwpxCase(s => s.replace("머리 문단\n\n", "머리 문단\n\n새 <u>밑줄</u> 글\n\n"))
  assert.ok(u.md.includes("\n새 <u>밑줄</u> 글\n"), u.md.slice(0, 80))
  const sub = await hwpxCase(s => s + "\n\n붙임 H<sub>2</sub>O 자료")
  assert.ok(sub.md.endsWith("붙임 H<sub>2</sub>O 자료"), sub.md.slice(-40))
})

test("patchHwpx 새 표·문단을 표로: 칸 글의 첨자 표지를 글자로 쓰지 않는다", async () => {
  const t = await hwpxCase(s => s + "\n\n| 단위 | 값 |\n|---|---|\n| m<sup>2</sup> | 10<sup>4</sup> |")
  assert.equal(t.literal, 0)
  assert.ok(t.md.endsWith("| m<sup>2</sup> | 10<sup>4</sup> |"), t.md.slice(-60))
  const c = await hwpxCase(s => s.replace("면적은 30m 입니다", "| 단위 | 값 |\n|---|---|\n| m<sup>2</sup> | 1 |"))
  assert.equal(c.literal, 0)
  assert.ok(c.md.includes("| m<sup>2</sup> | 1 |"), c.md.slice(0, 120))
})

test("patchHwpx 새 행·복제 행·칸 안 새 줄: 첨자를 잃지 않는다", async () => {
  const row = await hwpxCase(s => s.replace("| □<sup>주1)</sup> 해당 | 예 |", "| □<sup>주1)</sup> 해당 | 예 |\n| 면적 | 30m<sup>2</sup> |"))
  assert.ok(row.md.includes("| 면적 | 30m<sup>2</sup> |"), row.md)
  const clone = await hwpxCase(s => s.replace("| 주소 | 값 |", "| 주소 | 값 |\n| □<sup>주3)</sup> 추가 | 예 |"))
  assert.ok(clone.md.includes("| □<sup>주3)</sup> 추가 | 예 |"), clone.md)
  const html = await hwpxCase(s => s.replace("<tr><td>가</td><td>나</td></tr>", "<tr><td>가</td><td>나</td></tr><tr><td>m<sup>2</sup></td><td>다</td></tr>"))
  assert.equal(html.literal, 0)
  assert.ok(html.md.includes("<td>m<sup>2</sup></td>"), html.md)
  const line = await hwpxCase(s => s.replace("| 값 |", "| 값<br>30m<sup>2</sup> |"))
  assert.ok(line.md.includes("| 값<br>30m<sup>2</sup> |"), line.md)
})

test("patchHwp 칸 고침·새 행: 위첨자 값이 평문 숫자로 바뀌지 않는다", async () => {
  const hwp = Buffer.from(await hwpxToHwp(await makeSupHwpx(MD), { warnings: [] }))
  const md0 = await keepMd(hwp)
  for (const [from, to, want] of [
    ["| 값 |", "| 10<sup>4</sup> 원 |", "| 주소 | 10<sup>4</sup> 원 |"],
    ["| 값 |", "| H<sub>2</sub>O |", "| 주소 | H<sub>2</sub>O |"],
    ["| □<sup>주1)</sup> 해당 | 예 |", "| □<sup>주1)</sup> 해당 | 예 |\n| 면적 | 30m<sup>2</sup> |", "| 면적 | 30m<sup>2</sup> |"],
    ["<tr><td>가</td><td>나</td></tr>", "<tr><td>가</td><td>나</td></tr><tr><td>m<sup>2</sup></td><td>다</td></tr>", "<td>m<sup>2</sup></td>"],
  ]) {
    const r = await patchHwp(hwp, md0.replace(from, to))
    assert.ok(r.applied >= 1, JSON.stringify(r.skipped))
    const md = await keepMd(r.data)
    assert.ok(md.includes(want), `${to}: ${md}`)
  }
})
