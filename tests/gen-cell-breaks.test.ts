/**
 * 마크다운 → HWPX 의 표 칸.
 * - 병합 칸의 글·그림·안쪽 표를 적힌 차례대로 놓는다(종전엔 글을 모두 앞에, 그림과 안쪽 표를 그 뒤에 두었다)
 * - 줄(<br>)을 넘는 강조는 줄마다 그 서식이다(종전엔 "**" 가 글자로 찍혔다): GFM 칸·머리 칸·견본 문서로 만든 표
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { markdownOf, runsOf } from "./fixtures/patch-doc.js"

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
const IMG = `<img src="${PNG}" alt="그림">`
const INNER = "<table><tr><td colspan=\"2\">안쪽 표</td></tr><tr><td>가</td><td>나</td></tr></table>"
const merged = (cell: string) => `<table>\n<tr><th colspan="2">구분 칸</th></tr>\n<tr><td>일정 표</td><td>${cell}</td></tr>\n</table>`
const gen = async (md: string) => new Uint8Array(await markdownToHwpx(md))
/** "일정 표" 칸 다음 칸에 놓인 것의 차례: 글은 그대로, 그림은 그림, 안쪽 표는 표 */
async function order(cell: string): Promise<string[]> {
  const xml = await (await JSZip.loadAsync(await gen(merged(cell)))).file("Contents/section0.xml")!.async("string")
  const body = xml.slice(xml.indexOf("일정 표") + 4).replace(/<hp:tbl\b[\s\S]*?<\/hp:tbl>/g, "<표/>")
  return [...body.matchAll(/<hp:t>([^<]+)<\/hp:t>|<hp:pic\b|<표\/>/g)].map(m => m[1] ?? (m[0] === "<표/>" ? "표" : "그림"))
}

describe("생성: 병합 칸의 글·그림·안쪽 표 차례", () => {
  for (const [cell, want] of [
    [`앞 글<br>${IMG}<br>뒤 글`, ["앞 글", "그림", "뒤 글"]],
    [`${IMG}<br>뒤 글`, ["그림", "뒤 글"]],
    [`앞 글<br>${INNER}<br>뒤 글`, ["앞 글", "표", "뒤 글"]],
    [`${INNER}<br>가운데 글<br>${IMG}`, ["표", "가운데 글", "그림"]],
    [`앞 글<br>${IMG}<br>${INNER}<br>${IMG}<br>뒤 글`, ["앞 글", "그림", "표", "그림", "뒤 글"]],
  ] as Array<[string, string[]]>) it(want.join(" → "), async () => assert.deepEqual(await order(cell), want))

  it("넣을 수 없는 그림 자리에 빈 문단을 남기지 않는다", async () => {
    const cellOf = async (cell: string) => {
      const xml = await (await JSZip.loadAsync(await gen(merged(cell)))).file("Contents/section0.xml")!.async("string")
      return xml.slice(xml.indexOf("일정 표")).split("<hp:tc ")[1].split("<hp:p ").length - 1
    }
    const web = (alt: string) => `<img src="https://example.com/a.png" alt="${alt}">`
    assert.equal(await cellOf(`앞 글<br>${IMG}<br>뒤 글`), 3)
    assert.equal(await cellOf(`앞 글<br>${web("")}<br>뒤 글`), 2)
    assert.equal(await cellOf(web("")), 1)
    // 대체 글이 있으면 그 글이 그림 자리의 문단이다
    assert.equal(await cellOf(`앞 글<br>${web("배치도")}<br>뒤 글`), 3)
    assert.equal(await cellOf(web("배치도")), 1)
  })

  it("만든 문서를 다시 읽어도 그 차례다", async () => {
    const back = await markdownOf(await gen(merged(`앞 글<br>${IMG}<br>${INNER}<br>뒤 글`)))
    const at = ["앞 글", "<img", "안쪽 표", "뒤 글"].map(s => back.indexOf(s))
    assert.deepEqual(at, [...at].sort((a, b) => a - b), back)
    assert.ok(at.every(i => i >= 0), back)
  })
})

describe("생성: 줄을 넘는 강조", () => {
  const TABLE = "| 구분 칸 | **머리 하나<br>머리 둘** |\n| --- | --- |\n| 일정 표 | 앞 글 **굵은 하나<br>굵은 둘** 뒤 글 |"

  it("GFM 표의 머리 칸과 본문 칸", async () => {
    const runs = await runsOf("hwpx", await gen(TABLE))
    assert.deepEqual(runs.filter(r => r.startsWith("굵은")), ["굵은 하나[굵게]", "굵은 둘[굵게]"], runs.join(" | "))
    assert.ok(runs.some(r => r.startsWith("머리 하나")) && runs.some(r => r.startsWith("머리 둘")), runs.join(" | "))
    assert.ok(runs.every(r => !r.includes("*")), runs.join(" | "))
  })

  it("강조 표지는 열 폭에 들지 않는다", async () => {
    const widths = async (cell: string) => [...(await (await JSZip.loadAsync(await gen(`| 구분 칸 | 내용 칸 |\n| --- | --- |\n| 일정 표 | ${cell} |`))).file("Contents/section0.xml")!.async("string")).matchAll(/<hp:cellSz width="(\d+)"/g)].map(m => m[1])
    const plain = await widths("굵은 하나<br>굵은 둘")
    assert.equal(plain.length, 4)
    assert.deepEqual(await widths("**굵은 하나<br>굵은 둘**"), plain)
  })

  it("견본 문서로 만든 표", async () => {
    const template = await markdownToHwpx("# 견본 계획\n\n□ 견본 현황\n\nㅇ 견본 항목\n\n| 구분 | 내용 |\n| --- | --- |\n| 가 | 견본 하나 |\n| 나 | 견본 둘 |\n", { gongmun: { preset: "서울방침" } })
    const runs = await runsOf("hwpx", new Uint8Array(await markdownToHwpx(`# 새 계획\n\n□ 현황\n\n${TABLE}\n`, { template })))
    for (const t of ["굵은 하나", "굵은 둘", "머리 하나", "머리 둘"]) assert.ok(runs.some(r => r.includes(t)), `${t}: ${runs.join(" | ")}`)
    assert.ok(runs.every(r => !r.includes("*")), runs.join(" | "))
  })
})
