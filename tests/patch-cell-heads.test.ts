/**
 * 문단 모양이 찍는 머리 기호(글머리표·자동 번호)가 든 표 칸의 편집 (patch, HWPX·HWP 같은 시험).
 * 기호는 마크다운에만 있고 문서 글에는 없다. 칸 글과 문단 글이 다르다고 보고 이런 칸의 편집을 모두 건너뛰었다: 보도자료 제목 상자의
 * "- 부제" 줄은 한 글자도 고칠 수 없었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { openHwpxDocument } from "../src/index.js"
import { edit, FORMATS, markdownOf } from "./fixtures/patch-doc.js"
import { B, headDoc as doc, N } from "./fixtures/head-doc.js"

const cell = (...lines: string[]) => `<table><tr><td>${lines.join("<br>")}</td></tr></table>`
const grid = (...lines: string[]) => `| 구분 | 내용 |\n| --- | --- |\n| 부제 | ${lines.join("<br>")} |`
const column = (...lines: string[]) => `<table><tr><td>보도자료 제목</td></tr><tr><td>${lines.join("<br>")}</td></tr></table>`
const SUBS = ["업무협약 체결", "공동 활용 추진", "내년 확대 예정"]

for (const format of FORMATS) {
  for (const [shape, make, br] of [["한 칸 표", cell, "\n"], ["1열 표", column, "\n"], ["여러 열 표", grid, "<br>"]] as const) describe(`patch: 글머리표가 든 ${shape}의 칸 (${format})`, () => {
    const all = () => doc(format, `앞 문단의 글\n\n${make(...SUBS.map(s => B + s))}\n\n뒤 문단의 글`)
    const same = async (src: Uint8Array, change: (md: string) => string, applied = 1) => {
      const r = await edit(format, src, change)
      assert.deepEqual([r.applied, r.notes, r.back], [applied, [], r.want])
    }

    it("글을 고친다", async () => same(await all(), md => md.replace("공동 활용", "함께 쓰기")))
    it("가운데에 줄을 더하면 그 줄에도 기호가 찍힌다", async () => same(await all(), md => md.replace("추진", `추진${br}- 새로 더한 줄`)))
    it("맨 앞에 줄을 더한다", async () => same(await all(), md => md.replace(/(?=\\?- 업무협약)/, `- 새로 더한 줄${br}`).replace(/\\- 업무/, "- 업무").replace("- 새로", md.includes("\\- 업무") ? "\\- 새로" : "- 새로")))
    it("줄을 뺀다", async () => same(await all(), md => md.replace(/\\?- 공동 활용 추진(?:\n|<br>)/, "")))
    it("줄을 빼고 고치고 더한다", async () => same(await all(), md => md.replace(/\\?- 공동 활용 추진(?:\n|<br>)/, "").replace("내년 확대 예정", `후년 확대 예정${br}- 새로 더한 줄`)))

    it("기호 없는 줄은 기호 없는 문단을 본뜬다", async () => {
      const src = await doc(format, make("큰 제목의 글", B + SUBS[0], B + SUBS[1]))
      await same(src, md => md.replace("큰 제목의 글", `큰 제목의 글${br}작은 제목의 글`))
      await same(src, md => md.replace("추진", `추진${br}끝에 쓴 글`))
      await same(src, md => md.replace("체결", `체결${br}- 새로 더한 줄`))
    })

    it("글자로 쓴 기호와 문단이 찍는 기호가 섞여도 겹쳐 찍히지 않는다", async () => {
      const src = await doc(format, make(B + SUBS[0], `- ${SUBS[1]}`, `- ${SUBS[2]}`))
      for (const at of ["체결", "추진", "예정"]) await same(src, md => md.replace(at, `${at}${br}- 새로 더한 줄`))
      await same(src, md => md.replace("공동 활용", "함께 쓰기"))
    })

    it("기호를 지우거나 기호 없는 줄을 더하면 기호가 남는다고 알린다", async () => {
      const src = await all()
      const gone = await edit(format, src, md => md.replace(/\\?- 공동 활용/, "공동 활용"))
      assert.deepEqual([gone.applied, gone.notes.length, gone.back], [0, 1, await markdownOf(src)])
      assert.match(gone.notes[0], /문단 머리 기호/)
      const plain = await edit(format, src, md => md.replace("추진", `추진${br}기호 없는 줄`))
      assert.equal(plain.applied, 1)
      assert.match(plain.notes.join(), /기호가 찍힘/)
      assert.match(plain.back, /- 기호 없는 줄/)
    })

    it("자동 번호 칸에 줄을 더하면 뒤 번호가 밀린다", async () => {
      const src = await doc(format, make(...SUBS.map(s => N + s)))
      // 한 칸 표는 번호 줄을 굵게 낸다
      await same(src, md => md.replace(/(\**)3(\\?\.) 내년 확대 예정(\**)/, `$13$2 새로 더한 줄$3${br}$14$2 내년 확대 예정$3`))
      const kept = await edit(format, src, md => md.replace(/2(\\?\.) 공동/, "7$1 공동"))
      assert.deepEqual([kept.applied, kept.back], [0, await markdownOf(src)])
      assert.match(kept.notes.join(), /번호/)
      // 줄을 더하며 다른 줄의 기호 앞에 글을 넣으면 그것도 알린다
      const front = await edit(format, src, md => md.replace(/2(\\?\.) 공동/, "[표시] 2$1 공동").replace(/(\**)3(\\?\.) 내년 확대 예정(\**)/, `$13$2 새로 더한 줄$3${br}$14$2 내년 확대 예정$3`))
      assert.equal(front.applied, 1)
      assert.match(front.notes.join(), /앞에 넣은 글은 기호 뒤에/)
    })
  })
}

/** 글 문단마다 앞에 책갈피를 넣는다: 통째로 본뜰 수 없는 문단이 된다 */
const marked = (xml: string): string => xml.replace(/(<hp:run\b[^>]*>)(<hp:t>(?:업무협약|공동 활용))/g, (_, run: string, text: string) => `${run}<hp:ctrl><hp:bookmark name="자리"/></hp:ctrl>${text}`)
for (const format of FORMATS) for (const [name, head] of [["글머리표가 있는", B], ["글머리표가 없는", ""]] as const) it(`patch: 책갈피가 든 ${name} 문단뿐인 칸에 더한 줄은 새 문단이 된다 (${format})`, async () => {
  const src = await doc(format, grid(head + SUBS[0], head + SUBS[1]), marked), mark = head ? "- " : ""
  for (const change of [(md: string) => md.replace("추진", `추진<br>${mark}새로 더한 줄`), (md: string) => md.replace("체결", `체결<br>${mark}새로 더한 줄`)]) {
    const r = await edit(format, src, change)
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
  }
})

it("세션: 글머리표가 든 칸을 고칠 수 있는 칸으로 알리고 고친다", async () => {
  const session = await openHwpxDocument(await doc("hwpx", grid(...SUBS.map(s => B + s))))
  const i = session.blocks.findIndex(b => b.type === "table"), text = session.blocks[i].table!.cells[1][1].text
  assert.equal(text, SUBS.map(s => `- ${s}`).join("\n"))
  const r = await session.patchBlocks([{ blockIndex: i, cells: [{ row: 1, col: 1, text: text.replace("공동 활용", "함께 쓰기") }] }])
  assert.deepEqual([r.applied, r.skipped], [1, []])
  assert.equal(session.blocks[i].table!.cells[1][1].text, text.replace("공동 활용", "함께 쓰기"))
})
