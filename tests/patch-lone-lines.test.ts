/**
 * 링크·글상자가 섞여 칸 글과 칸 문단 글이 다른 표 칸의 편집 (patch, HWPX·HWP 같은 시험).
 * 칸 글 전체가 같아야 고치던 것이라, 손대지 않은 줄에 링크 하나만 있어도 그 칸의 편집을 모두 건너뛰었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { docOf, edit, FORMATS, markdownOf, table } from "./fixtures/patch-doc.js"
import { loneLines } from "../src/roundtrip/lone-lines.js"

const LINK = "그 밖에 [조례](https://www.law.go.kr/a)로 정하는 지역"
/** "글상자자리" 를 그 글이 든 글상자로 */
const box = (xml: string): string => xml.replace(/<hp:t>글상자자리<\/hp:t>/, () => `<hp:rect id="77" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="78" ratio="0"><hp:offset x="0" y="0"/><hp:orgSz width="20000" height="2000"/><hp:curSz width="20000" height="2000"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="10000" centerY="1000" rotateimage="1"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo><hp:lineShape color="#000000" width="33" style="SOLID" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" headfill="1" tailfill="1" headSz="MEDIUM_MEDIUM" tailSz="MEDIUM_MEDIUM" outlineStyle="NORMAL" alpha="0"/><hp:drawText lastWidth="20000" name="" editable="0"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>글상자 안의 제목</hp:t></hp:run></hp:p></hp:subList><hp:textMargin left="283" right="283" top="283" bottom="283"/></hp:drawText><hc:pt0 x="0" y="0"/><hc:pt1 x="20000" y="0"/><hc:pt2 x="20000" y="2000"/><hc:pt3 x="0" y="2000"/><hp:sz width="20000" widthRelTo="ABSOLUTE" height="2000" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:rect>`)

for (const format of FORMATS) describe(`patch: 칸 글과 문단 글이 다른 칸 (${format})`, () => {
  const same = async (src: Uint8Array, change: (md: string) => string) => {
    const r = await edit(format, src, change)
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
  }

  it("링크가 든 줄을 두고 다른 줄을 고친다", async () => {
    const src = await docOf(format, table(`통계청공고 제11호<br>${LINK}<br>2025. 1. 7. 공고<br>통계청장`))
    assert.match(await markdownOf(src), /\[조례\]\(/)
    await same(src, md => md.replace("2025. 1. 7. 공고", "2025. 7. 15. 공고"))
    await same(src, md => md.replace("제11호", "제12호").replace("통계청장", "국가데이터처장"))
  })

  it("글상자가 든 줄을 두고 다른 줄을 고친다", async () => {
    const src = await docOf(format, table("통계청공고 제11호<br>글상자자리<br>2025. 1. 7. 공고<br>통계청장"), box)
    assert.match(await markdownOf(src), /글상자 안의 제목/)
    await same(src, md => md.replace("2025. 1. 7. 공고", "2025. 7. 15. 공고"))
  })

  it("같은 줄이 여럿이면 모두 같게 바꿀 때만 고친다", async () => {
    const src = await docOf(format, table(`2025. 1. 7. 공고<br>${LINK}<br>2025. 1. 7. 공고`))
    await same(src, md => md.replaceAll("2025. 1. 7. 공고", "2025. 7. 15. 공고"))
    const one = await edit(format, src, md => md.replace("2025. 1. 7. 공고", "2025. 7. 15. 공고"))
    if (one.applied) assert.equal(one.back, one.want)
    else assert.deepEqual([one.notes.length, one.back], [1, await markdownOf(src)])
  })

  it("고치지 못하는 줄은 그대로 두고 알린다", async () => {
    const src = await docOf(format, table("통계청공고 제11호<br>글상자자리<br>통계청장"), box)
    const r = await edit(format, src, md => md.replace("제11호", "제12호").replace("글상자 안의", "새로 쓴"))
    if (r.back !== r.want) assert.deepEqual([r.notes.length, r.back], [1, (await markdownOf(src)).replace("제11호", r.applied ? "제12호" : "제11호")])
  })

  it("링크가 든 줄을 고치거나 링크를 새로 쓰면 그 글이 글자로 박히지 않는다", async () => {
    const src = await docOf(format, table(`통계청공고 제11호<br>${LINK}<br>통계청장`)), was = await markdownOf(src)
    for (const change of [(md: string) => md.replace("제11호", "[제12호](https://www.law.go.kr/b)"), (md: string) => md.replace("정하는 지역", "정한 지역").replace("제11호", "제12호")]) {
      const r = await edit(format, src, change)
      if (r.back !== r.want) assert.deepEqual([r.applied, r.notes.length, r.back], [0, 1, was])
    }
  })
})

it("바뀐 줄마다 문단을 하나로 정하지 못하면 받지 않는다", () => {
  const texts = ["가 줄", "나 줄", "나 줄"]
  assert.deepEqual(loneLines("가 줄<br>[링크](u)", "다 줄<br>[링크](u)", texts), { before: "가 줄", after: "다 줄", newLines: ["다 줄"], at: [0] })
  assert.equal(loneLines("나 줄<br>[링크](u)", "다 줄<br>[링크](u)", texts), null)          // 문단이 둘
  assert.equal(loneLines("라 줄<br>가 줄", "다 줄<br>가 줄", texts), null)                  // 문단이 없음
  assert.equal(loneLines("가 줄<br>[링크](u)", "다 줄<br>[링크](u)<br>새 줄", texts), null)  // 줄을 더함
  assert.equal(loneLines("가 줄<br>나 줄", "다 줄<br>**나 줄**", texts), null)              // 다른 줄의 강조
})
