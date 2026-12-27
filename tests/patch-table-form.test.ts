/** 행을 지우면 칸 경계가 없어진 열이 합쳐지고 다음 행이 첫 행이 된다. 파일이 맞는데 검증이 표를 "바뀐 글"로 알리던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { tightTable } from "../src/roundtrip/table-form.js"
import { docOf, edit, FORMATS } from "./fixtures/patch-doc.js"

const FORM = "<table>\n<tr><th>성명</th><th colspan=\"2\">김하나</th></tr>\n<tr><td>연락처</td><td>전화</td><td>전자우편</td></tr>\n<tr><td>주소</td><td colspan=\"2\">아차산로 400</td></tr>\n</table>"

describe("patch: 검증이 비교하는 표의 꼴", () => {
  it("경계가 없는 열을 합치고 첫 행만 머리 칸으로 적는다", () => {
    assert.equal(tightTable("<table>\n<tr><td>가</td><td colspan=\"3\">나</td></tr>\n<tr><th colspan=\"2\">다</th><td colspan=\"2\">라</td></tr>\n</table>"),
      "<table>\n<tr><th>가</th><th colspan=\"2\">나</th></tr>\n<tr><td colspan=\"2\">다</td><td>라</td></tr>\n</table>")
  })
  it("안쪽 표도 맞추고 세로로 합친 칸은 그대로 둔다", () => {
    assert.equal(tightTable("<table>\n<tr><th rowspan=\"2\">가</th><th><table>\n<tr><td colspan=\"2\">$1</td></tr>\n</table></th></tr>\n<tr><td>나</td></tr>\n</table>"),
      "<table>\n<tr><th rowspan=\"2\">가</th><th><table>\n<tr><th>$1</th></tr>\n</table></th></tr>\n<tr><td>나</td></tr>\n</table>")
  })
  it("오른쪽 끝의 빈 열을 뺀다", () => {
    assert.equal(tightTable("<table>\n<tr><th colspan=\"2\"></th><th></th></tr>\n<tr><td>가</td><td colspan=\"2\">나</td></tr>\n<tr><td></td><td></td><td> </td></tr>\n</table>"),
      "<table>\n<tr><th colspan=\"2\"></th></tr>\n<tr><td>가</td><td>나</td></tr>\n<tr><td></td><td></td></tr>\n</table>")
  })
  it("자리가 비거나 겹친 표는 바꾸지 않는다", () => {
    for (const t of ["<table>\n<tr><td>가</td><td>나</td></tr>\n<tr><td>다</td></tr>\n</table>", "<table>\n<tr><td rowspan=\"3\">가</td></tr>\n</table>", "<table>\n</table>"]) assert.equal(tightTable(t), t)
  })
  for (const format of FORMATS) {
    it(`행을 지워 열 경계가 없어져도 검증이 알리지 않는다 (${format})`, async () => {
      const r = await edit(format, await docOf(format, FORM), md => md.replace(/<tr><td>연락처.*<\/tr>\n/, ""))
      assert.deepEqual([r.applied, r.notes, r.verification!.modified + r.verification!.added + r.verification!.removed], [1, [], 0])
    })
    it(`머리 행을 지워 다음 행이 첫 행이 돼도 알리지 않는다 (${format})`, async () => {
      const r = await edit(format, await docOf(format, FORM), md => md.replace(/<tr><th>성명.*<\/tr>\n/, ""))
      assert.deepEqual([r.applied, r.notes, r.verification!.modified + r.verification!.added + r.verification!.removed], [1, [], 0])
    })
    it(`반영하지 못한 합치기 편집은 그대로 알린다 (${format})`, async () => {
      const r = await edit(format, await docOf(format, FORM), md => md.replace("<td>전화</td><td>전자우편</td>", "<td colspan=\"2\">전화</td>").replace("아차산로 400", "아차산로 500"))
      assert.ok(r.verification!.modified > 0, JSON.stringify([r.applied, r.notes, r.back]))
    })
  }
})
