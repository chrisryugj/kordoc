/**
 * 크기 0 글자: charPr height="0" 글은 한컴이 자리 없이 둔다(인쇄에도 없다). kordoc 은 0 을 1000(10pt)으로 바꿔 읽어,
 * 줄 배치 정보를 지우고 다시 짜면 그 글이 줄을 늘려 쪽이 넘어가고(결재 문서 1쪽 → 2쪽) 쪽 SVG 에 안 보이는 글이 실렸다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { layoutDocument, markdownToHwpx } from "../src/index.js"

const HIDDEN = "당해 정보에 포함되어 있는 개인에 관한 사항".repeat(300)

async function doc(): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("앞 문단\n\n본문 끝 문단"))
  let header = await zip.file("Contents/header.xml")!.async("string")
  const ids = [...header.matchAll(/<hh:charPr id="(\d+)"/g)].map(m => +m[1])
  const id = Math.max(...ids) + 1
  const first = /<hh:charPr id="0"[\s\S]*?<\/hh:charPr>/.exec(header)![0]
  header = header.replace(/(<hh:charProperties itemCnt=")(\d+)(")/, (_, a, n, b) => a + (+n + 1) + b)
    .replace("</hh:charProperties>", first.replace('id="0"', `id="${id}"`).replace(/height="\d+"/, 'height="0"') + "</hh:charProperties>")
  let sec = await zip.file("Contents/section0.xml")!.async("string")
  sec = sec.replace(/(<hp:t>본문 끝 문단<\/hp:t><\/hp:run>)/, `$1<hp:run charPrIDRef="${id}"><hp:t>${HIDDEN}</hp:t></hp:run>`)
    .replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "")
  assert.ok(sec.includes(HIDDEN.slice(0, 20)))
  zip.file("Contents/header.xml", header)
  zip.file("Contents/section0.xml", sec)
  return zip.generateAsync({ type: "nodebuffer" })
}

describe("크기 0 글자", () => {
  it("다시 짜도 쪽을 늘리지 않고 그리지도 않는다", async () => {
    const L = await layoutDocument(await doc())
    assert.equal(L.scene.pages.length, 1)
    const svg = L.pageSvg(1)
    assert.ok(svg.includes("본문 끝 문단"))
    assert.ok(!svg.includes("당해 정보"), "크기 0 글이 SVG 에 실렸다")
  })
})
