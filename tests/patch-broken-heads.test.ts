/**
 * 강제 줄바꿈 문단과 글머리표 문단이 같이 든 표 칸(보도자료 제목 상자: 두 줄 제목 + "- 부제")과, 소프트 하이픈으로 쓴 줄머리의 글
 * 고치기 (patch, HWPX·HWP 같은 시험). 앞의 것은 칸 전체를 건너뛰었고, 뒤의 것은 마크다운의 "-" 와 못 맞대 문단을 통째로 다시 썼다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { docOf, edit, FORMATS, markdownOf, table } from "./fixtures/patch-doc.js"
import { B, headDoc } from "./fixtures/head-doc.js"

const breaks = (xml: string): string => xml.replaceAll("‹줄›", "<hp:lineBreak/>")
const SOFT = String.fromCharCode(0xad)

for (const format of FORMATS) describe(`patch: 줄바꿈 문단과 글머리표 문단이 든 칸 (${format})`, () => {
  const TITLE = table(`전문가가 더 많이 참여하여‹줄›투명성을 높입니다<br>${B}9월 심의회, **1조원 규모** 승인`, "가나 이름")
  const same = async (src: Uint8Array, change: (md: string) => string) => {
    const r = await edit(format, src, change)
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
  }

  it("줄마다 글을 고친다", async () => {
    const src = await headDoc(format, TITLE, breaks)
    assert.match(await markdownOf(src), /참여하여<br>투명성을 높입니다<br>\\?- 9월/)
    await same(src, md => md.replace("9월 심의회", "10월 심의회"))
    await same(src, md => md.replace("1조원", "2조원"))
    await same(src, md => md.replace("투명성을", "객관성을").replace("승인", "의결"))
  })

  it("같은 표의 다른 칸을 함께 고쳐도 둘 다 들어간다", async () => {
    const src = await headDoc(format, TITLE, breaks)
    const r = await edit(format, src, md => md.replace("1조원", "1조 3,000만원").replace("가나 이름", "다라 이름"))
    assert.deepEqual([r.applied, r.notes, r.back], [2, [], r.want])
  })

  it("줄을 더하거나 기호를 지운 편집은 글이 겹치거나 사라지지 않는다", async () => {
    const src = await headDoc(format, TITLE, breaks), was = await markdownOf(src)
    for (const change of [(md: string) => md.replace("높입니다<br>", "높입니다<br>새 줄<br>"), (md: string) => md.replace(/\\?- 9월/, "9월")]) {
      const r = await edit(format, src, change)
      if (r.back !== r.want) assert.deepEqual([r.applied, r.notes.length, r.back], [0, 1, was])
    }
  })

  it("소프트 하이픈으로 쓴 줄머리는 글을 고쳐도 그대로다", async () => {
    const src = await docOf(format, `앞 문단\n\n${SOFT} 거짓 신청은 5년 이하의 **징역**\n\n뒤 문단`)
    assert.match(await markdownOf(src), /- 거짓 신청은/)
    const r = await edit(format, src, md => md.replace("5년", "7년"))
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
    assert.ok(r.runs.some(t => t.startsWith(`${SOFT} 거짓 신청은 7년`)), JSON.stringify(r.runs))
  })
})
