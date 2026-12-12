/**
 * 63차 리뷰: DOCX 본문 글 고르기(깊은 글상자, 각주·메모 안 글상자, mc:AlternateContent 안 실행, 표 칸 지움 표시)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { P, R, WPART, docx } from "./review63k-ooxml-fixtures.js"

const count = (s: string, t: string) => s.split(t).length - 1

test("DOCX 그룹 도형 30겹 안 글상자 글이 빠지지 않는다", async () => {
  const tb = `<wps:wsp><wps:txbx><w:txbxContent>${P(R("그룹 속 글"))}</w:txbxContent></wps:txbx></wps:wsp>`
  const run = `<w:r><mc:AlternateContent><mc:Choice Requires="wpg"><w:drawing><wp:anchor><wp:docPr id="1" name="g"/><a:graphic><a:graphicData uri="x"><wpg:wgp>${"<wpg:grpSp>".repeat(30)}${tb}${"</wpg:grpSp>".repeat(30)}</wpg:wgp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice></mc:AlternateContent></w:r>`
  const r = await parse(await docx(P(R("본문") + run)))
  const md = r.markdown ?? ""
  assert.ok(md.includes("본문") && count(md, "그룹 속 글") === 1, md)
})

test("DOCX 각주·메모 안 글상자 글(Choice + Fallback 사본)은 한 번씩만", async () => {
  const box = (t: string) => `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wp:docPr id="1" name="t"/><a:graphic><a:graphicData uri="x"><wps:wsp><wps:txbx><w:txbxContent>${P(R(t))}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent>${P(R(t))}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`
  const r = await parse(await docx(P(R("본문") + '<w:r><w:footnoteReference w:id="2"/></w:r>' + '<w:commentRangeStart w:id="1"/>' + R("붙은") + box("본문상자") + '<w:commentRangeEnd w:id="1"/>'), "", {
    "word/footnotes.xml": WPART("footnotes", `<w:footnote w:id="2"><w:p>${R("각주글")}${box("각주상자")}</w:p></w:footnote>`),
    "word/comments.xml": WPART("comments", `<w:comment w:id="1" w:author="a"><w:p>${R("메모글")}${box("메모상자")}</w:p></w:comment>`),
  }))
  const md = r.markdown ?? ""
  assert.equal(count(md, "각주상자"), 1, md)
  assert.equal(count(md, "본문상자"), 1, md)
  const memo = r.memos?.[0]
  assert.ok(memo, "메모가 없다")
  assert.equal(count(memo.text, "메모상자"), 1, memo.text)
  assert.equal(count(memo.anchor ?? "", "본문상자"), 1, memo.anchor)
})

test("DOCX 문단 안 mc:AlternateContent 의 Choice 실행 글은 제자리에 나오고 Fallback 사본은 뺀다", async () => {
  const alt = `<mc:AlternateContent><mc:Choice Requires="w14">${R("선택글")}</mc:Choice><mc:Fallback>${R("대체글")}</mc:Fallback></mc:AlternateContent>`
  const md = (await parse(await docx(P(R("앞 ") + alt + R(" 뒤"))))).markdown ?? ""
  assert.ok(md.includes("앞 선택글 뒤"), md)
  assert.ok(!md.includes("대체글"), md)
})

test("DOCX 문단 안 mc:AlternateContent 2,000겹 안 실행 글·수식도 제자리에", async () => {
  const open = '<mc:AlternateContent><mc:Choice Requires="w14">'.repeat(2000), close = "</mc:Choice></mc:AlternateContent>".repeat(2000)
  const r = await parse(await docx(P(R("앞")) + P(R("본") + open + R("안쪽") + "<m:oMath><m:r><m:t>z</m:t></m:r></m:oMath>" + close + R("끝")) + P(R("뒤 문단"))))
  assert.equal(r.success, true, String(r.error))
  assert.ok((r.markdown ?? "").includes("본안쪽$z$끝"), r.markdown)
})

test("DOCX 표 칸 지움 표시(w:cellDel)가 있는 칸은 빼고 넣은 칸(w:cellIns)은 둔다", async () => {
  const tc = (t: string, pr = "") => `<w:tc>${pr ? `<w:tcPr>${pr}</w:tcPr>` : ""}<w:p>${R(t)}</w:p></w:tc>`
  const r = await parse(await docx(`<w:tbl><w:tr>${tc("A")}${tc("지운칸", '<w:cellDel w:id="1" w:author="x"/>')}${tc("넣은칸", '<w:cellIns w:id="2" w:author="x"/>')}</w:tr><w:tr>${tc("B")}${tc("C")}</w:tr></w:tbl>`))
  const table = r.blocks?.find(b => b.type === "table")?.table
  assert.ok(table, r.markdown)
  assert.deepEqual(table.cells.map(row => row.map(c => c.text)), [["A", "넣은칸"], ["B", "C"]])
  assert.ok(!(r.markdown ?? "").includes("지운칸"), r.markdown)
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
