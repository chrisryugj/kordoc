/**
 * XLSX 칸 글의 위·아래첨자: 서식 있는 글(rich text) run 의 rPr > vertAlign(ECMA-376 §18.4.14)을 <sup>·<sub> 로.
 * 공유 문자열(sharedStrings.xml si)과 인라인 글(is) 모두, scriptTags: false 면 태그만 걷는다(다른 형식과 같은 규칙).
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const RELS = (body: string) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`

const run = (text: string, va?: string) => `<r>${va ? `<rPr><sz val="11"/><vertAlign val="${va}"/></rPr>` : "<rPr><sz val=\"11\"/></rPr>"}<t xml:space="preserve">${text}</t></r>`

/** sis: 공유 문자열 si 몸들(A1 부터 차례로), inline: B1 인라인 글 몸 */
async function xlsx(sis: string[], inline?: string, sstExtra = ""): Promise<ArrayBuffer> {
  const zip = new JSZip()
  const cells = sis.map((_, i) => `<c r="A${i + 1}" t="s"><v>${i}</v></c>`)
  const rows = cells.map((c, i) => `<row r="${i + 1}">${c}${i === 0 && inline ? `<c r="B1" t="inlineStr"><is>${inline}</is></c>` : ""}</row>`).join("")
  zip.file("xl/worksheets/sheet1.xml", `<worksheet ${NS}><sheetData>${rows}</sheetData></worksheet>`)
  zip.file("xl/sharedStrings.xml", `<sst ${NS} count="${sis.length}">${sstExtra}${sis.map(s => `<si>${s}</si>`).join("")}</sst>`)
  zip.file("xl/workbook.xml", `<workbook ${NS}><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`)
  zip.file("xl/_rels/workbook.xml.rels", RELS(`<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>`))
  return zip.generateAsync({ type: "arraybuffer" })
}

const cellTexts = (r: Awaited<ReturnType<typeof parse>>) => {
  assert.ok(r.success)
  const t = r.blocks.find(b => b.type === "table")?.table
  assert.ok(t)
  return t.cells.map(row => row.map(c => c.text))
}

describe("XLSX 칸 첨자 (vertAlign)", () => {
  it("공유 문자열 run 의 superscript·subscript 를 <sup>·<sub> 로", async () => {
    const r = await parse(await xlsx([
      run("면적(m") + run("2", "superscript") + run(")"),
      run("H") + run("2", "subscript") + run("O"),
      run("10") + run("-3", "superscript") + run(" mol"),
    ]))
    const t = cellTexts(r)
    assert.deepEqual(t.map(row => row[0]), ["면적(m<sup>2</sup>)", "H<sub>2</sub>O", "10<sup>-3</sup> mol"])
    assert.ok(r.success && r.markdown.includes("m<sup>2</sup>"))
  })

  it("인라인 글(is)도 같은 규칙", async () => {
    const t = cellTexts(await parse(await xlsx([run("a")], run("x") + run("i", "subscript"))))
    assert.equal(t[0][1], "x<sub>i</sub>")
  })

  it("baseline·vertAlign 없는 run·run 밖 t 는 평문 (종전과 같음)", async () => {
    const t = cellTexts(await parse(await xlsx([
      run("a") + run("b", "baseline") + run("c"),
      "<t>평문</t>",
      `<t>앞</t>${run("뒤")}`,
    ])))
    assert.deepEqual(t.map(row => row[0]), ["abc", "평문", "앞뒤"])
  })

  it("이웃한 같은 첨자 run 은 한 태그, 공백은 태그 밖", async () => {
    const t = cellTexts(await parse(await xlsx([run("x") + run("1", "superscript") + run("0 ", "superscript") + run("y")])))
    assert.equal(t[0][0], "x<sup>10</sup> y")
  })

  it("원문 글자 <sup> 은 이스케이프되어 표지와 섞이지 않는다", async () => {
    const t = cellTexts(await parse(await xlsx([run("&lt;sup&gt;") + run("2", "superscript")])))
    assert.equal(t[0][0], "\\<sup><sup>2</sup>")
  })

  it("rPh(후리가나) 안 글은 여전히 빼고, 첨자는 남긴다", async () => {
    const t = cellTexts(await parse(await xlsx([run("漢") + run("2", "superscript") + `<rPh sb="0" eb="1"><t>かん</t></rPh>`])))
    assert.equal(t[0][0], "漢<sup>2</sup>")
  })

  it("DOM 경로(CDATA 든 sst)도 같은 결과", async () => {
    const t = cellTexts(await parse(await xlsx([run("m") + run("2", "superscript")], undefined, "<!-- c -->")))
    assert.equal(t[0][0], "m<sup>2</sup>")
  })

  it("scriptTags: false 면 태그만 걷는다", async () => {
    const r = await parse(await xlsx([run("m") + run("2", "superscript")]), { scriptTags: false })
    assert.equal(cellTexts(r)[0][0], "m2")
    assert.ok(r.success && !r.markdown.includes("<sup>"))
  })

  it("plain 은 ^ 표기", async () => {
    const r = await parse(await xlsx([run("m") + run("2", "superscript")]), { plain: true })
    assert.ok(r.success && r.markdown.includes("m^2"), r.success ? r.markdown : "")
  })
})
