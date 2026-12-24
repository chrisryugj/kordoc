/** DOCX w:sym: Wingdings 글꼴 기호(체크·화살표·전화 등)는 공용 Wingdings 표의 유니코드 글자로 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeDocx } from "./review46-ooxml.js"

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
const sym = (font: string, char: string) => `<w:r><w:sym w:font="${font}" w:char="${char}"/></w:r>`
const para = (...xml: string[]) => `<w:p>${xml.join("")}</w:p>`

async function markdown(body: string): Promise<string> {
  const r = await parse(await makeDocx(body))
  assert.ok(r.success, r.success ? "" : r.error)
  return r.success ? r.markdown.trim() : ""
}

describe("DOCX w:sym Wingdings 기호", () => {
  it("서식의 체크 상자: 고른 칸과 안 고른 칸이 갈린다(종전엔 둘 다 빠져 같아졌다)", async () => {
    assert.equal(await markdown(para(sym("Wingdings", "F0FE"), run(" 동의  "), sym("Wingdings", "F0A8"), run(" 동의하지 않음"))),
      "☑ 동의 ◻ 동의하지 않음")
  })

  it("체크·가위표·화살표·전화: PDF·HWP 와 같은 공용 표 글자", async () => {
    assert.equal(await markdown(para(run("접수 "), sym("Wingdings", "F0E0"), run(" 심사 "), sym("Wingdings", "F0E0"), run(" 통보 "), sym("Wingdings", "F0FC"), run(" 문의 "), sym("Wingdings", "F029"), run(" 02-000-0000 "), sym("Wingdings", "F0FB"))),
      "접수 → 심사 → 통보 ✔ 문의 ✆ 02-000-0000 ✗")
  })

  it("w:char 가 하위 바이트만이어도(00FC) 같은 글자, 글꼴 이름 대소문자·앞뒤 공백 무관", async () => {
    assert.equal(await markdown(para(run("a"), sym("wingdings", "00FC"), sym(" Wingdings ", "FC"), run("b"))), "a✔✔b")
  })

  it("표에 없는 자리(0xFF·0x7F)와 범위 밖 코드는 종전처럼 건너뛴다", async () => {
    assert.equal(await markdown(para(run("a"), sym("Wingdings", "F0FF"), sym("Wingdings", "F07F"), sym("Wingdings", "F020"), sym("Wingdings", "2713"), run("b"))), "ab")
  })

  it("Wingdings 2 는 서식에 쓰는 체크·네모만 읽고 나머지는 건너뛴다", async () => {
    assert.equal(await markdown(para(sym("Wingdings 2", "F052"), run(" 참가 "), sym("Wingdings 2", "00A3"), run(" 불참 "), sym("wingdings 2", "F050"), sym("Wingdings 2", "F04F"), sym("Wingdings 2", "F054"), sym("Wingdings 2", "F021"), run("끝"))),
      "☑ 참가 □ 불참 ✓✗☒끝")
  })

  it("코드표가 다른 그림 글꼴(Wingdings 3, Webdings, Marlett)은 종전처럼 건너뛴다", async () => {
    assert.equal(await markdown(para(run("a"), sym("Wingdings 3", "F0E0"), sym("Wingdings-2", "F052"), sym("Webdings", "F061"), sym("Marlett", "F061"), run("b"))), "ab")
  })

  it("표 칸·각주 안에서도, Symbol 글꼴과 섞여도", async () => {
    const cell = (xml: string) => `<w:tc>${para(xml)}</w:tc>`
    const table = `<w:tbl><w:tr>${cell(run("해당"))}${cell(sym("Wingdings", "F0FE"))}</w:tr><w:tr>${cell(run("온도"))}${cell(run("4 ") + sym("Symbol", "F0B0") + run("C ") + sym("Wingdings", "F0FC"))}</w:tr></w:tbl>`
    assert.equal(await markdown(table), "| 해당 | ☑ |\n| --- | --- |\n| 온도 | 4 °C ✔ |")
  })
})
