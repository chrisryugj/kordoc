import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"

describe("render: 각주가 있는 쪽 뒤로 넘어간 끝 빈 문단", () => {
  /** 글 두 문단(둘째에 높이 noteH 각주) 뒤 새 쪽 0 에 저장된 끝 빈 문단. 쪽 수를 돌려준다(본문 65762, noteH 0 이면 각주 없음) */
  const pages = async (noteH: number): Promise<number> => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("앞 문단\n\n각주 문단\n\n끝"))
    const name = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(name)!.async("string")
    const at = [0, 1600, 0]
    let i = 0
    sec = sec.replace("<hp:t>끝</hp:t>", "").replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/<\/hp:run><\/hp:p>/g, () =>
      `</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${at[i++]}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="49604" flags="393216"/></hp:linesegarray></hp:p>`)
    if (noteH) sec = sec.replace("<hp:t>각주 문단</hp:t>", `<hp:t>각주 문단</hp:t><hp:ctrl><hp:footNote number="1"><hp:subList><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>각주 글</hp:t></hp:run>` +
      `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="${noteH}" textheight="${noteH}" baseline="850" spacing="0" horzpos="0" horzsize="49604" flags="393216"/></hp:linesegarray></hp:p></hp:subList></hp:footNote></hp:ctrl>`)
    zip.file(name, sec)
    return (await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))).pageSvgs.size
  }

  it("빈 문단이 각주 영역 위에 들지 않으면 넘어간 쪽을 찍는다", async () => {
    // rhwp issue6034 2912735_court_report_form 한컴 2022 PDF 2쪽: 본문 67918 의 51516 에서 끝난 글 아래를 각주 넷이 채워 끝 빈 문단이 새 쪽 0 에 저장됐다
    // 여기서는 글 끝 3200, 각주 61000(영역 = 구분선 위·아래 간격 + 61000): 각주는 1쪽에 들고 남은 자리에 빈 줄 1000 이 들지 않는다
    // (각주가 61745 를 넘으면 각주째 2쪽으로 넘어가 이 판정과 상관없이 2쪽이다)
    assert.equal(await pages(61000), 2)
  })

  it("각주가 없거나 빈 문단이 각주 영역 위에 들면 종전대로 끝 빈 쪽을 찍지 않는다", async () => {
    assert.equal(await pages(0), 1)
    assert.equal(await pages(3000), 1)
  })
})
