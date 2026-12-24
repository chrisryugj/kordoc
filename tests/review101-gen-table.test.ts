/** 101차: 생성 표의 칸 자리·크기 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, type MarkdownToHwpxOptions } from "../src/index.js"
import { checkHwpx } from "./helpers/hwpx-check.js"

const gen = async (md: string, o?: MarkdownToHwpxOptions): Promise<{ buf: Uint8Array; xml: string }> => {
  const buf = new Uint8Array(await markdownToHwpx(md, o))
  return { buf, xml: await (await JSZip.loadAsync(buf)).file("Contents/section0.xml")!.async("string") }
}
/** 칸마다 [행, 열, 세로 병합, 가로 병합, 글] */
const cells = (xml: string): Array<[number, number, number, number, string]> => [...xml.matchAll(/<hp:tc\b[\s\S]*?<\/hp:tc>/g)].map(m => {
  const n = (re: RegExp): number => Number(re.exec(m[0])![1])
  return [n(/rowAddr="(\d+)"/), n(/colAddr="(\d+)"/), n(/rowSpan="(\d+)"/), n(/colSpan="(\d+)"/), [...m[0].matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map(t => t[1]).join("")]
})

describe("공문 표·띠의 칸 너비", () => {
  const md = "# 제목 글\n\n> 요약 글\n\n## 장 제목\n\n### 절 제목 하나\n\n#### 소제목\n\n##### 항목 띠\n\n- 항목\n\n| 가 | 나 | 다 | 라 | 마 |\n|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 |\n\n## 별첨 1 붙임 제목\n\n글"
  const presets = ["official", "report", "plan", "notice", "minutes", "ministry", "bangchim", "gwangjin", "gaejosik", "press"] as const
  it("업무보고 띠의 너비도 정수다", async () => {
    for (const t of ["절 제목 하나", "절", "국립소방연구원 공무원 정원표", "제6조 관련 1~2"]) {
      const { buf } = await gen(md.replaceAll("절 제목 하나", t).replaceAll("항목 띠", t), { gongmun: { preset: "ministry" } })
      assert.deepEqual(checkHwpx(buf), [], t)
    }
  })
  it("여백을 크게 주어도 칸 너비가 음수가 되지 않는다", async () => {
    for (const preset of presets) for (const side of [104, 100, 90]) {
      const cover = ["report", "plan", "bangchim", "gwangjin"].includes(preset) ? { cover: true, checklist: true, docInfo: { docNum: "1" } } : {}
      const { buf } = await gen(md, { gongmun: { preset, margins: { top: 15, bottom: 15, left: side, right: side }, approval: ["담당", "과장"], ...cover } })
      assert.deepEqual(checkHwpx(buf), [], `${preset} ${side}`)
    }
  })
})

describe("위 행의 세로 병합과 겹치는 가로 병합 (HTML 표)", () => {
  const over = "<table><tr><td>가</td><td rowspan=\"2\">나</td><td>다</td></tr><tr><td colspan=\"3\">라</td></tr></table>"
  it("겹치기 전까지만 병합한다", async () => {
    const { buf, xml } = await gen(over)
    assert.deepEqual(checkHwpx(buf), [])
    assert.deepEqual(cells(xml), [[0, 0, 1, 1, "가"], [0, 1, 2, 1, "나"], [0, 2, 1, 1, "다"], [1, 0, 1, 1, "라"], [1, 2, 1, 1, ""]])
  })
  it("겹치지 않는 병합은 그대로 두고, 남는 칸 글은 열을 늘려 담는다", async () => {
    const { buf, xml } = await gen("<table><tr><td rowspan=\"3\">가</td><td colspan=\"2\">나</td></tr><tr><td colspan=\"2\">다</td></tr><tr><td>라</td><td>마</td><td>바</td></tr></table>")
    assert.deepEqual(checkHwpx(buf), [])
    assert.deepEqual(cells(xml).filter(c => c[4]).map(c => c[4]), ["가", "나", "다", "라", "마", "바"])
    assert.deepEqual(cells(xml)[1], [0, 1, 1, 2, "나"])
  })
  it("공문 갈래도 같다", async () => {
    for (const preset of ["official", "report", "ministry", "gaejosik", "press"] as const) assert.deepEqual(checkHwpx((await gen(over, { gongmun: { preset } })).buf), [], preset)
  })
})
