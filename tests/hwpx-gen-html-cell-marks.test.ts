/**
 * HTML(병합) 표 칸의 밑줄·첨자·글자 $: 파서가 칸 글에 넣은 <u>·<sup>·<sub> 가 생성 HWPX 칸에 "&lt;u&gt;" 글자로 찍혔다
 * (PDF·DOCX 를 한글로 바꾼 문서). 첨자는 문단·GFM 칸과 같은 첨자 글자 모양이고 원문 글자 "<sub>"(&lt;sub&gt;)는 그대로 둔다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { markdownOf, runsOf } from "./fixtures/patch-doc.js"

const sectionOf = async (md: string) => (await JSZip.loadAsync(await markdownToHwpx(md))).file("Contents/section0.xml")!.async("string")
const merged = (cell: string) => `<table>\n<tr><th colspan="2">구분 칸</th></tr>\n<tr><td>일정 표</td><td>${cell}</td></tr>\n</table>`
const generated = async (md: string) => new Uint8Array(await markdownToHwpx(md))

describe("HTML 표 칸의 밑줄·첨자 표지", () => {
  it("첨자는 첨자 글자 모양으로, 원문 꺾쇠 글자는 그대로", async () => {
    const md = '<table><tr><td colspan="2">기획<br><u>조정실</u></td></tr><tr><td>Adobe<sup>®</sup> HNO<sub>3</sub></td><td>&lt;sub&gt; 원문</td></tr></table>'
    const xml = await sectionOf(md)
    assert.ok(!/&lt;\/?(u|sup|sub)&gt;[^ ]/.test(xml.replace("&lt;sub&gt; 원문", "")), xml.match(/&lt;[^&]*&gt;/g)?.join(" "))
    assert.ok(xml.includes(">조정실<"), "밑줄 글")
    assert.ok(xml.includes("&lt;sub&gt; 원문"), "원문 꺾쇠 글자")
    const runs = await runsOf("hwpx", await generated(md))
    assert.deepEqual(runs.slice(2, 6), ["Adobe", "®[위]", " HNO", "3[아래]"], runs.join(" | "))
  })

  it("파싱 → 생성 → 파싱에 첨자·글자 $·꺾쇠가 그대로다", async () => {
    for (const cell of [
      "넓이 25 m<sup>2</sup>", "H<sub>2</sub>O 와 주<sup>주1</sup>", "면적<sup>&lt;시행령 제2조&gt;</sup>", "첫 줄<sup>1)</sup><br>둘째 줄<sub>a</sub>",
      "예산 \\$5 와 \\$7 사이", "값 \\\\$5<sup>2</sup>", "[누리집](https://www.gwangjin.go.kr) 10<sup>4</sup>", "*별표* 단가** `코드` 10<sup>4</sup>",
    ]) {
      const back = await markdownOf(await generated(merged(cell)))
      assert.equal(back, merged(cell), cell)
      assert.equal(await markdownOf(await generated(back)), back, `두 번 왕복: ${cell}`)
    }
  })

  it("<br> 을 넘는 첨자는 줄마다 첨자고, 닫히지 않은 첨자는 다른 칸으로 넘어가지 않는다", async () => {
    assert.deepEqual((await runsOf("hwpx", await generated(merged("주<sup>가 줄<br>나 줄</sup> 끝")))).slice(2), ["주", "가 줄[위]", "나 줄[위]", " 끝"])
    const open = await runsOf("hwpx", await generated(`<table>\n<tr><td colspan="2">구분 칸</td></tr>\n<tr><td>값<sup>3</td><td>나머지</sup> 글</td></tr>\n</table>`))
    assert.deepEqual(open.slice(-2), ["값&lt;sup&gt;3", "나머지&lt;/sup&gt; 글"], open.join(" | "))
  })

  it("첨자 표지는 열 폭에 들지 않는다", async () => {
    const widths = async (cell: string) => [...(await sectionOf(merged(cell))).matchAll(/<hp:cellSz width="(\d+)"/g)].map(m => m[1])
    const plain = await widths("가12나34다56라78")
    assert.equal(plain.length, 3)
    assert.deepEqual(await widths("가<sup>12</sup>나<sub>34</sub>다<sup>56</sup>라<sub>78</sub>"), plain)
  })

  it("중첩 표 안의 첨자와 글자 $ 도 같다", async () => {
    const nested = merged("앞 글<br><table>\n<tr><th>안쪽 표</th></tr>\n<tr><td>10<sup>4</sup> 과 \\\\$3</td></tr>\n</table>")
    const runs = await runsOf("hwpx", await generated(nested))
    assert.deepEqual(runs.slice(-3), ["10", "4[위]", " 과 \\$3"], runs.join(" | "))
  })
})
