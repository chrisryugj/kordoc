/**
 * 한 칸 표·1열 표(별표 문서의 바깥 틀)의 줄 사이를 빈 줄로 띄운 편집 (patch, HWPX·HWP 같은 시험).
 * 이 표들은 칸 줄을 빈 줄 없이 낸다. 문단을 더하며 빈 줄을 두면 표가 여러 유닛으로 갈라져, 첫 조각만 표와 짝지어지고 나머지 줄은
 * "지운 줄"이 됐다: 문단 하나를 더했는데 뒤쪽 줄의 글이 문서에서 지워지고 success 로 끝났다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { splitMarkdownUnits, editedFromVisual } from "../src/roundtrip/markdown-units.js"
import { docOf, edit, FORMATS } from "./fixtures/patch-doc.js"

const LINES = ["첫째 줄의 글", "둘째 항목의 내용", "셋째 기준과 방법", "넷째 부칙의 설명"]
const cell1 = (lines: string[]) => `<table><tr><td>${lines.join("<br>")}</td></tr></table>`
const rows = (lines: string[]) => `<table>${lines.map(l => `<tr><td>${l}</td></tr>`).join("")}</table>`
const NEW = "새로 더한 문장"

for (const format of FORMATS) for (const [shape, box] of [["한 칸 표", cell1], ["1열 표", rows]] as const) {
  describe(`patch: 빈 줄로 띄운 ${shape} (${format})`, () => {
    const doc = () => docOf(format, `앞 문단의 글\n\n${box(LINES)}\n\n뒤 문단의 글`)

    it("줄 사이에 문단을 더해도 나머지 줄이 그대로 남는다", async () => {
      const src = await doc()
      for (const line of LINES.slice(0, 3)) for (const add of [`${line}\n\n${NEW}`, `${line}\n\n${NEW}\n`, `${line}\n${NEW}\n`]) {
        const r = await edit(format, src, md => md.replace(line, add))
        assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want.replace(/\n+새로 더한 문장\n+/, `\n${NEW}\n`)], add)
      }
    })

    it("줄마다 빈 줄로 띄우기만 한 편집은 아무것도 지우지 않는다", async () => {
      const src = await doc(), r = await edit(format, src, md => md.replace(LINES.join("\n"), LINES.join("\n\n")))
      assert.deepEqual([r.applied, r.notes, r.back], [0, [], r.want.replace(LINES.join("\n\n"), LINES.join("\n"))])
    })

    it("띄운 조각의 줄을 고친 것도 그 줄에 들어간다", async () => {
      const r = await edit(format, await doc(), md => md.replace("둘째 항목의 내용\n셋째 기준과 방법\n넷째 부칙의 설명", "둘째 항목의 새 내용\n\n셋째 기준과 방법\n\n넷째 부칙의 새 설명"))
      assert.deepEqual([r.notes, r.back], [[], r.want.replace(/내용\n\n셋째 기준과 방법\n\n/, "내용\n셋째 기준과 방법\n")])
    })

    it("표 밖에 더한 문단은 표에 넣지 않는다", async () => {
      const r = await edit(format, await doc(), md => md.replace("넷째 부칙의 설명", `넷째 부칙의 설명\n\n${NEW}`))
      assert.ok(r.back.includes(LINES.join("\n")), r.back)
      assert.ok(!r.back.includes(`${LINES[3]}\n${NEW}`), r.back)
    })
  })

  it(`patch: 같은 줄이 든 이웃한 ${shape} 둘은 섞지 않는다 (${format})`, async () => {
    const other = ["다른 상자의 처음", "둘째 항목의 내용", "다른 상자의 끝"]
    const src = await docOf(format, `${box(LINES)}\n\n가운데 문단의 글\n\n${box(other)}`)
    const r = await edit(format, src, md => md.replace("다른 상자의 처음", `다른 상자의 처음\n\n${NEW}`))
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want.replace(`\n\n${NEW}`, `\n${NEW}`)])
  })

  it(`patch: 똑같은 ${shape} 둘 가운데 고친 것에만 들어간다 (${format})`, async () => {
    const src = await docOf(format, `${box(LINES)}\n\n가운데 문단의 글\n\n${box(LINES)}`)
    const r = await edit(format, src, md => md.replace(LINES[1], `${LINES[1]}\n\n${NEW}`))
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want.replace(`\n\n${NEW}`, `\n${NEW}`)])
  })

  it(`patch: ${shape} 안에 넣은 표는 못 넣었다고 알리고 나머지 줄은 남긴다 (${format})`, async () => {
    const r = await edit(format, await docOf(format, `앞 문단의 글\n\n${box(LINES)}\n\n뒤 문단의 글`), md => md.replace(LINES[1], `${LINES[1]}\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n`))
    assert.ok(r.back.includes(LINES.join("\n")), r.back)
    assert.ok(r.notes.length > 0)
  })
}

it("틀을 풀지 않은 출력을 고친 것은 첫 줄 뒤를 띄워도 기본 출력으로 보지 않는다", () => {
  const keep = LINES.join("\n"), visual = LINES.join("\n\n")
  assert.equal(editedFromVisual(keep, visual, keep.replace(LINES[0], `${LINES[0]}\n\n${NEW}`)), false)
  assert.equal(editedFromVisual(keep, visual, visual.replace(LINES[1], NEW)), true)
  assert.equal(splitMarkdownUnits(keep).length, 1)
})
