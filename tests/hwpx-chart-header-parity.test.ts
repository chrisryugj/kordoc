/**
 * 파서: 머리말 안 차트의 쪽은 렌더의 머리말 고르기와 같은 기준이다(running-stories.ts). 홀짝 머리말은 찍는 쪽 번호(새 번호로 다시 센 번호)의
 * 홀짝으로 고르고, 구역이 정의하지 않은 머리말은 앞 구역 정의를 그대로 쓴다.
 * 머리말·꼬리말에 차트가 든 코퍼스·rhwp 표본은 없어(0건) 합성 문서로 기준만 고정한다.
 */
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { loadRhwp } from "../src/hwpx/rhwp.js"
import { loadSharp } from "../src/image/webp.js"

const dependencies = { skip: !(await loadRhwp()) || !(await loadSharp()) }
const fixture = () => readFile(new URL("./fixtures/hwpx-chart-render/header-even.hwpx", import.meta.url))

/** 쪽마다 짝수 쪽 머리말 차트 그림 수 */
async function chartsByPage(input: Buffer, pages: number[]): Promise<number[]> {
  const out: number[] = []
  for (const page of pages) {
    const result = await parse(input, { charts: true, chartImages: true, pages: [page] })
    assert.ok(result.success, result.success ? undefined : result.error)
    out.push(result.images?.filter(image => image.filename.startsWith("image_chart_")).length ?? 0)
  }
  return out
}

test("짝수 쪽 머리말 차트는 찍는 쪽 번호가 짝수인 쪽에 든다(새 번호 뒤)", dependencies, async () => {
  const zip = await JSZip.loadAsync(await fixture())
  const section = await zip.file("Contents/section0.xml")!.async("text")
  // 첫 쪽을 2 로 다시 센다: 쪽 차례 1·2 = 번호 2·3
  assert.match(section, /<hp:t>Before Alpha<\/hp:t>/)
  zip.file("Contents/section0.xml", section.replace("<hp:t>Before Alpha</hp:t>", '<hp:t>Before Alpha</hp:t><hp:ctrl><hp:newNum num="2" numType="PAGE"/></hp:ctrl>'))
  assert.deepEqual(await chartsByPage(await zip.generateAsync({ type: "nodebuffer" }), [1, 2]), [1, 0])
})

test("머리말을 정의하지 않은 다음 구역도 앞 구역 짝수 쪽 머리말 차트를 짝수 쪽에 찍는다", dependencies, async () => {
  const zip = await JSZip.loadAsync(await fixture())
  const section = await zip.file("Contents/section0.xml")!.async("text")
  // 둘째 구역: 머리말 정의를 뺀 같은 구역(쪽 3·4)
  const header = section.match(/<hp:ctrl><hp:header\b[\s\S]*?<\/hp:header><\/hp:ctrl>/)?.[0]
  assert.ok(header)
  zip.file("Contents/section1.xml", section.replace(header, "").replace("Before Alpha", "Second A").replace("After Alpha", "Second B"))
  const hpf = await zip.file("Contents/content.hpf")!.async("text")
  zip.file("Contents/content.hpf", hpf
    .replace('<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>', '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="section1" href="Contents/section1.xml" media-type="application/xml"/>')
    .replace('<opf:itemref idref="section0" linear="yes"/>', '<opf:itemref idref="section0" linear="yes"/><opf:itemref idref="section1" linear="yes"/>'))
  const head = await zip.file("Contents/header.xml")!.async("text")
  zip.file("Contents/header.xml", head.replace('secCnt="1"', 'secCnt="2"'))
  assert.deepEqual(await chartsByPage(await zip.generateAsync({ type: "nodebuffer" }), [1, 2, 3, 4]), [0, 1, 0, 1])
})
