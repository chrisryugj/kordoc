/**
 * 63차 리뷰: DOCX 본문 글 고르기(깊은 글상자, 각주·메모 안 글상자, mc:AlternateContent 안 실행, 표 칸 지움 표시)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { P, R, docx } from "./review63k-ooxml-fixtures.js"

const count = (s: string, t: string) => s.split(t).length - 1

test("DOCX 그룹 도형 30겹 안 글상자 글이 빠지지 않는다", async () => {
  const tb = `<wps:wsp><wps:txbx><w:txbxContent>${P(R("그룹 속 글"))}</w:txbxContent></wps:txbx></wps:wsp>`
  const run = `<w:r><mc:AlternateContent><mc:Choice Requires="wpg"><w:drawing><wp:anchor><wp:docPr id="1" name="g"/><a:graphic><a:graphicData uri="x"><wpg:wgp>${"<wpg:grpSp>".repeat(30)}${tb}${"</wpg:grpSp>".repeat(30)}</wpg:wgp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice></mc:AlternateContent></w:r>`
  const r = await parse(await docx(P(R("본문") + run)))
  const md = r.markdown ?? ""
  assert.ok(md.includes("본문") && count(md, "그룹 속 글") === 1, md)
})

test("DOCX 글상자 안 글상자 50겹: 층마다 글이 한 번씩 나온다", async () => {
  let inner = ""
  for (let k = 50; k >= 1; k--) {
    const box = inner ? `<w:r><w:drawing><wp:anchor><wp:docPr id="${k}" name="t"/><a:graphic><a:graphicData uri="x"><wps:wsp><wps:txbx><w:txbxContent>${inner}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>` : ""
    inner = `<w:p>${R(`층${k}끝`)}${box}</w:p>`
  }
  const md = (await parse(await docx(P(R("본문") + `<w:r><w:drawing><wp:anchor><wp:docPr id="99" name="t"/><a:graphic><a:graphicData uri="x"><wps:wsp><wps:txbx><w:txbxContent>${inner}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`)))).markdown ?? ""
  for (const k of [1, 25, 50]) assert.equal(count(md, `층${k}끝`), 1, `층${k}: ${md.slice(0, 300)}`)
})
