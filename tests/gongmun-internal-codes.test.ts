/**
 * 공문에 쓰지 않는 내부 식별자(법령 코드·통계표 번호) 빼기. 개조식·보도자료는 다른 공문서와 달리 본문에 그대로 남기고 알리지도 않았다.
 * 표 칸은 "통계표 번호" 열처럼 일부러 적은 것이 있어 지우지 않고 알린다. 미리보기 글에는 본문에서 뺀 번호가 남아 있었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { assertGrowth, elapsed } from "./time-budget.js"

type Options = Parameters<typeof markdownToHwpx>[1]
async function make(md: string, options: Options) {
  const warnings: string[] = []
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { ...options, warnings }))
  const section = (await zip.file("Contents/section0.xml")!.async("string")).replace(/<hp:nbSpace\/>/g, " ").replace(/<[^>]+>/g, "|")
  return { section, preview: await zip.file("Preview/PrvText.txt")!.async("string"), warnings: warnings.filter((w) => w.includes("내부 식별자")) }
}
const PRESETS = ["official", "report", "plan", "notice", "minutes", "ministry", "bangchim", "gwangjin", "gaejosik", "press"]
const gongmun = (preset: string): Options => ({ gongmun: { preset: preset as never } })

describe("공문서의 내부 식별자", () => {
  it("모든 공문서 종류의 제목·인용·항목·문단과 미리보기 글에서 빼고, 뺀 글을 알린다", async () => {
    const md = "# 도로교통법(282791) 개정\n\n> 민법(123456) 요약\n\n## 인구 통계(DT_1B04005)\n\n- 도로교통법(282791) 제2조\n- 출처: 통계청 DT_1YL21161\n\n본문은 민법(123456)에 따른다.\n\n붙임  상법(234567) 개정안 1부.\n"
    for (const preset of PRESETS) {
      const { section, preview, warnings } = await make(md, gongmun(preset))
      for (const text of [section, preview]) assert.doesNotMatch(text, /282791|DT_1|123456/, preset)
      assert.match(section, /상법\(234567\)/, `${preset}: 붙임 줄은 원고 글 그대로`)
      assert.match(warnings.join(), /^공문에 쓰지 않는 내부 식별자로 보고 6곳을 뺐습니다: "\(282791\)"/, preset)
    }
  })

  it("표 칸의 번호는 지우지 않고 알린다 (마크다운 표·HTML 표·서식 견본)", async () => {
    const pipe = "# 제목\n\n- 항목\n\n| 통계표 번호 | 근거 |\n| --- | --- |\n| 인구<br>DT_1YL21161 | 민법(123456) |\n"
    const html = "# 제목\n\n- 항목\n\n<table><tr><td>인구<br>DT_1YL21161</td><td rowspan=\"2\">민법(123456)</td></tr><tr><td>가</td></tr></table>\n"
    const template = new Uint8Array(await markdownToHwpx("# 견본\n\n□ 견본 항목\n\nㅇ 견본 세부\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n", gongmun("bangchim")))
    for (const md of [pipe, html]) for (const options of [...PRESETS.map(gongmun), { template } as Options]) {
      const { section, warnings } = await make(md, options)
      assert.ok(section.includes("DT_1YL21161") && section.includes("민법(123456)"), JSON.stringify(options).slice(0, 60))
      assert.deepEqual(warnings, ['표 칸에 내부 식별자로 보이는 글 2곳이 있습니다(표는 고치지 않습니다): "DT_1YL21161", "(123456)". 공문에 쓰지 않을 번호면 원고에서 지우세요'])
    }
  })

  it("뺄 것이 없는 글은 빈칸까지 그대로이고, 공문서가 아닌 변환은 아무것도 빼지 않는다", async () => {
    const line = "일 시 :  2026년  상반기 , 장소는 추후 알림"
    for (const preset of ["gaejosik", "press"]) {
      const { section, warnings } = await make(`# 제목\n\n본문 문단\n\n${line}\n`, gongmun(preset))
      assert.ok(section.includes(line), preset)
      assert.deepEqual(warnings, [])
    }
    const plain = await make("# 제목\n\n도로교통법(282791), 출처: DT_1YL21161\n", {})
    assert.ok(plain.section.includes("도로교통법(282791), 출처: DT_1YL21161") && plain.warnings.length === 0)
  })

  it("꺾쇠가 이어진 긴 표 칸도 길이에 비례하는 시간에 본다", () => {
    const run = (n: number) => elapsed(() => make(`# 제목\n\n| 가 | 나 |\n| --- | --- |\n| ${"\\<".repeat(n)} | 1 |\n`, gongmun("press")))
    return assertGrowth(run(4000), run(32_000), (a) => Math.max(a, 20) * 10)
  })
})
