/**
 * 표에 더한 행의 칸 줄 (patch, HWPX·HWP 같은 시험).
 * 본뜬 칸의 문단이 글머리표·자동 번호를 찍으면 새 행의 "- 새로 쓴 글" 이 "- - 새로 쓴 글" 로 찍히고 알림도 없었다. HWPX 는 줄이 본뜬 칸의
 * 문단보다 많으면 넘치는 줄을 마지막 문단에 한 줄로 합쳤다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { edit, FORMATS } from "./fixtures/patch-doc.js"
import { B, headDoc, N } from "./fixtures/head-doc.js"

type Row = [string, string]
const SHAPES: Array<[string, (rows: Row[]) => string, (row: Row) => (md: string) => string]> = [
  ["여러 열 표", rows => ["| 구분 | 내용 |", "| --- | --- |", ...rows.map(r => `| ${r.join(" | ")} |`)].join("\n"), row => md => `${md}\n| ${row.join(" | ")} |`],
  ["병합 표", rows => `<table><tr><td colspan="2">제목 칸</td></tr>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</table>`,
    row => md => md.replace("\n</table>", `\n<tr>${row.map(c => `<td>${c}</td>`).join("")}</tr>\n</table>`)],
]
const FIRST = "업무협약 체결", SECOND = "공동 활용 추진", NEW = "새로 쓴 글", MORE = "이어서 쓴 글"

for (const format of FORMATS) for (const [shape, make, add] of SHAPES) describe(`patch: ${shape}에 더한 행 (${format})`, () => {
  const same = async (rows: Row[], row: Row) => {
    const r = await edit(format, await headDoc(format, make(rows)), add(row))
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
    return r
  }

  it("글머리표가 두 번 찍히지 않는다", async () => { await same([["가", B + FIRST], ["나", B + SECOND]], ["다", `- ${NEW}`]) })
  it("자동 번호가 두 번 찍히지 않는다", async () => { await same([["가", N + FIRST], ["나", N + SECOND]], ["다", `3. ${NEW}`]) })
  it("여러 줄이면 줄마다 기호가 찍힌다", async () => {
    await same([["가", B + FIRST]], ["다", `- ${NEW}<br>- ${MORE}`])
    await same([["가", `${B}${FIRST}<br>${B}${SECOND}<br>${B}내년 확대 예정`]], ["다", `- ${NEW}<br>- ${MORE}`])
  })
  it("기호 없는 줄은 기호 없는 문단을 본뜬다", async () => { await same([["가", `제목 줄의 글<br>${B}${FIRST}`]], ["다", `새로운 제목 줄<br>- ${NEW}<br>- ${MORE}`]) })
  it("글자로 쓴 기호는 글자로 쓴다", async () => { await same([["가", `- ${FIRST}<br>${N}${SECOND}`]], ["다", `- ${NEW}<br>- ${MORE}`]) })
  it("기호를 떼도 굵은 글은 굵다", async () => {
    const r = await edit(format, await headDoc(format, make([["가", B + FIRST]])), add(["다", `- ${NEW} **굵은 말**`]))
    // 병합 표의 칸에는 강조 표지를 내지 않는다
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], shape === "병합 표" ? r.want.replaceAll("**", "") : r.want])
    assert.ok(r.runs.some(t => t === "굵은 말[굵게]"), r.runs.join())
  })
  it("기호 없이 쓴 줄은 기호가 찍힌다고 알린다", async () => {
    const r = await edit(format, await headDoc(format, make([["가", B + FIRST], ["나", B + SECOND]])), add(["다", NEW]))
    assert.equal(r.applied, 1)
    assert.match(r.notes.join(), /기호가 찍힘/)
    assert.equal(r.back, r.want.replace(NEW, `- ${NEW}`))
  })
  it("기호 없는 칸도 줄마다 문단이 된다", async () => {
    await same([["가", FIRST], ["나", SECOND]], ["다", `${NEW}<br>${MORE}<br>끝에 쓴 글`])
    await same([["가", `${FIRST}<br>${SECOND}`]], ["다", `${NEW}<br>${MORE}<br>끝에 쓴 글`])
  })
})
