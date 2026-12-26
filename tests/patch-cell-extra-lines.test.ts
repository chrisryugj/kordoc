/**
 * 각주나 글상자가 든 표 칸에 줄을 더하거나 빼는 편집 (patch).
 * 각주 달린 줄은 마크다운에 "글1) (주: 1) 각주 글)" 로, 글상자 글은 칸의 한 줄로 나온다. 둘 다 칸 문단의 글과 달라서, 그대로 둔 줄을
 * 새 줄로 알고 한 번 더 넣었다. 적용으로 세고 알리지도 않았다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { docOf, edit, FORMATS, markdownOf } from "./fixtures/patch-doc.js"

const NOTE = `<hp:ctrl><hp:footNote number="1" suffixChar="41" instId="16"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP"><hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:ctrl><hp:autoNum num="1" numType="FOOTNOTE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/></hp:autoNum></hp:ctrl><hp:t> 각주의 글</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
const BOX = `<hp:rect id="7" zOrder="1" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="8" ratio="0"><hp:offset x="0" y="0"/><hp:orgSz width="8504" height="3000"/><hp:curSz width="8504" height="3000"/><hp:drawText lastWidth="8504" name="" editable="0"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER"><hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>상자 안의 글</hp:t></hp:run></hp:p></hp:subList></hp:drawText><hp:sz width="8504" widthRelTo="ABSOLUTE" height="3000" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:rect>`
const after = (text: string, what: string) => (xml: string) => xml.replace(`<hp:t>${text}</hp:t>`, `<hp:t>${text}</hp:t>${what}`)
const FIRST = "업무협약 체결", LAST = "공동 활용 추진", NEW = "새로 더한 줄"
const SHAPES: Array<[string, (lines: string[]) => string, string]> = [
  ["여러 열 표", l => `| 구분 | 내용 |\n| --- | --- |\n| 부제 | ${l.join("<br>")} |`, "<br>"],
  ["병합 표", l => `<table><tr><td colspan="2">제목 칸</td></tr><tr><td>부제</td><td>${l.join("<br>")}</td></tr></table>`, "<br>"],
  ["한 칸 표", l => `<table><tr><td>${l.join("<br>")}</td></tr></table>`, "\n"],
]

for (const [shape, make, br] of SHAPES) {
  for (const format of FORMATS) describe(`patch: 각주가 달린 ${shape}의 칸 (${format})`, () => {
    for (const lines of [[FIRST], [FIRST, LAST]]) it(`글 ${lines.length}줄: 줄을 더해도 각주 달린 줄은 한 번만 나온다`, async () => {
      const src = await docOf(format, make(lines), after(FIRST, NOTE))
      const noted = /업무협약 체결1\) \(주: 1\) 각주의 글\)/
      for (const change of [(md: string) => md.replace(noted, m => `${m}${br}${NEW}`), (md: string) => md.replace(noted, m => `${NEW}${br}${m}`)]) {
        const r = await edit(format, src, change)
        assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
      }
    })

    it("다른 줄은 빼도 되고, 각주 달린 줄을 고치면서 줄을 더하면 적용하지 않고 알린다", async () => {
      const src = await docOf(format, make([FIRST, LAST]), after(FIRST, NOTE))
      const gone = await edit(format, src, md => md.replace(`${br}${LAST}`, ""))
      assert.deepEqual([gone.applied, gone.notes, gone.back], [1, [], gone.want])
      const both = await edit(format, src, md => md.replace(FIRST, "업무협약 해지").replace(LAST, `${LAST}${br}${NEW}`))
      assert.deepEqual([both.applied, both.notes.length > 0, both.back], [0, true, await markdownOf(src)])
    })
  })

  describe(`patch: 글상자가 든 ${shape}의 칸 (hwpx)`, () => {
    for (const lines of [[FIRST], [FIRST, LAST]]) it(`글 ${lines.length}줄: 줄을 더해도 글상자 글은 한 번만 나온다`, async () => {
      const src = await docOf("hwpx", make(lines), after(FIRST, BOX))
      for (const change of [(md: string) => md.replace("상자 안의 글", `상자 안의 글${br}${NEW}`), (md: string) => md.replace(FIRST, `${NEW}${br}${FIRST}`)]) {
        const r = await edit("hwpx", src, change)
        assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
      }
      // 글상자는 앞 글과 같은 문단에 있다. 그 사이에 쓴 줄은 표 칸이면 그 문단의 강제 줄바꿈으로 들어가고, 한 칸 표면 적용하지 않고 알린다
      const between = await edit("hwpx", src, md => md.replace(FIRST, `${FIRST}${br}${NEW}`))
      if (br === "<br>") assert.deepEqual([between.applied, between.notes, between.back], [1, [], between.want])
      else {
        assert.deepEqual([between.applied, between.back], [0, await markdownOf(src)])
        assert.match(between.notes.join(), /글상자/)
      }
    })

    it("글상자 안의 글도 고친다", async () => {
      const r = await edit("hwpx", await docOf("hwpx", make([FIRST, LAST]), after(FIRST, BOX)), md => md.replace("상자 안의 글", "상자에 쓴 글").replace(LAST, `${LAST}${br}${NEW}`))
      assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
    })
  })
}
