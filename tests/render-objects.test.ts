/**
 * 레이아웃 보존 렌더 (src/render/): 표·그림·글상자 등 개체 배치, 칸 안 다단·칸 줄 폭, 인라인 표 가로 배선.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { renderHwpxToSvg } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import JSZip from "jszip"

describe("render: 표 캡션 (위·아래 캡션은 표 줄 높이에 든다)", () => {
  it("아래 캡션 글을 표 바닥 아래에 그리고, 뒤 문단은 캡션 아래로 내려간다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n\n표뒤문단입니다."))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    const cap = `<hp:caption side="BOTTOM" fullSz="0" width="8504" gap="850" lastWidth="40000"><hp:subList><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>캡션글입니다</hp:t></hp:run></hp:p></hp:subList></hp:caption>`
    sec = sec.replace(/(<hp:tbl [^>]*>)/, `$1${cap}`)
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    const yOf = (needle: string) => parseFloat([...r.svg.matchAll(/<text [^>]*y="([\d.-]+)"[^>]*>([^<]*)<\/text>/g)].find(m => m[2].includes(needle))?.[1] ?? "NaN")
    const borderYs = [...r.svg.matchAll(/<line x1="[\d.-]+" y1="([\d.-]+)" x2="[\d.-]+" y2="([\d.-]+)"/g)].filter(m => m[1] === m[2]).map(m => parseFloat(m[1]))
    assert.ok(yOf("캡션글") > Math.max(...borderYs), `캡션 ${yOf("캡션글")} 이 표 바닥 ${Math.max(...borderYs)} 아래`)
    assert.ok(yOf("표뒤문단") > yOf("캡션글"), "뒤 문단은 캡션 아래")
  })
})

describe("render: 개체 자리", () => {
  it("줄을 채우는 인라인 표는 줄 위 + 바깥 위 여백에 그린다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("| 가 | 나 |\n|---|---|\n| 다 | 라 |"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace(`<hp:pos treatAsChar="0"`, `<hp:pos treatAsChar="1"`).replace(`<hp:outMargin left="0" right="0" top="0" bottom="1600"/>`, `<hp:outMargin left="0" right="0" top="283" bottom="283"/>`)
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    assert.ok(r.svg.includes(`<line x1="56.7" y1="132.22"`), "표 위 선 = 줄 위 129.39 + 위 여백 2.83") // 종전엔 129.39
  })
})

describe("render: 칸 안 떠 있는 그림의 음수 오프셋", () => {
  it("문단 기준 음수 vertOffset 은 문단 위에서 멈춰, 행은 그림 높이 + 칸 여백까지 자란다", async () => {
    const { measureTableRowHeights } = await import("../src/render/para-model.js")
    const pic = (vo: number) => `<hp:pic textWrap="IN_FRONT_OF_TEXT"><hp:sz width="7375" height="12338"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vo >>> 0}" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const tbl = (vo: number) => createXmlParser().parseFromString(`<hp:tbl xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" rowCnt="1" colCnt="1"><hp:sz width="10000" height="282"/><hp:tr><hp:tc><hp:subList><hp:p><hp:run>${pic(vo)}<hp:t/></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="600" textheight="600" baseline="510" spacing="360" horzpos="0" horzsize="9476"/></hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="282"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`, "text/xml").documentElement as unknown as Element
    assert.equal(measureTableRowHeights(tbl(-167))[0], 12338 + 282)
    assert.equal(measureTableRowHeights(tbl(500))[0], 12338 + 500 + 282)
  })
})

describe("render: 칸 안 다단", () => {
  it("칸 첫 문단 colPr 가 2단이면 줄 vertpos 되돌아감은 다음 단 — 행은 단 중 가장 긴 높이, 오른쪽 단 줄은 단 폭 + 간격만큼 오른쪽", async () => {
    const { measureTableRowHeights } = await import("../src/render/para-model.js")
    const segs = [0, 1000, 0, 1000].map((v, i) => `<hp:lineseg textpos="${i}" vertpos="${v}" vertsize="800" textheight="800" baseline="680" spacing="200" horzpos="0" horzsize="9000"/>`).join("")
    // 다단 정의(colPr)는 칸 첫 문단에, 글은 다음 문단에
    const colP = `<hp:p><hp:run><hp:ctrl><hp:colPr type="NEWSPAPER" colCount="2" sameSz="1" sameGap="1000"/></hp:ctrl></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="800" textheight="800" baseline="680" spacing="200" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p>`
    const cell = `<hp:subList>${colP}<hp:p><hp:run><hp:t>가나다라</hp:t></hp:run><hp:linesegarray>${segs}</hp:linesegarray></hp:p></hp:subList>`
    const tbl = createXmlParser().parseFromString(`<hp:tbl xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" rowCnt="1" colCnt="1"><hp:sz width="20000" height="282"/><hp:tr><hp:tc>${cell}<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="20000" height="282"/><hp:cellMargin left="500" right="500" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`, "text/xml").documentElement as unknown as Element
    // 단마다 2줄(0·1000, 바닥 1800) — 쪽 나눔으로 이으면 3800
    assert.equal(measureTableRowHeights(tbl)[0], 1800 + 282)
    const zip = await JSZip.loadAsync(await markdownToHwpx("| 머리 |\n|---|\n| 가나다라 |"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace(/<hp:run charPrIDRef="(\d+)"><hp:t>가나다라<\/hp:t><\/hp:run>/, `<hp:run charPrIDRef="$1"><hp:t>가나다라</hp:t></hp:run><hp:linesegarray>${segs}</hp:linesegarray>`)
      .replace(/(<hp:subList [^>]*>)(<hp:p [^>]*>)(?=<hp:run charPrIDRef="\d+"><hp:t>가나다라)/, `$1${colP.replace("<hp:p>", "$2").replace("<hp:run>", '<hp:run charPrIDRef="0">')}$2`)
    zip.file(secName, sec)
    const svg = (await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })).svg
    const x = (t: string) => Number(svg.match(new RegExp(`<text x="([\\d.]+)"[^>]*>${t}<`))![1])
    // 칸 안쪽 폭 = 44000 − 1020(칸 여백 510×2) → 단 폭 (42980 − 1000)/2 = 20990, 오른쪽 단은 + 21990
    assert.ok(Math.abs(x("다") - x("가") - 219.9) < 0.05, `${x("가")} ${x("다")}`)
  })
})

describe("reflow: 줄 폭은 영역 폭을 4 단위로 내린 뒤 여백을 뺀다", () => {
  it("본문 39686 · 왼쪽 여백 1850 → horzsize 37834", async () => {
    const { reflowSection } = await import("../src/render/reflow.js")
    const { parseRenderStyles } = await import("../src/render/head-styles.js")
    const src = await JSZip.loadAsync(await markdownToHwpx("가나다"))
    const secName = Object.keys(src.files).find(n => /section0\.xml$/.test(n))!
    const head = (await src.file("Contents/header.xml")!.async("string")).replace(/(<hh:paraPr id="0"[\s\S]*?<hc:left value=")0"/, '$11850"')
    const root = createXmlParser().parseFromString(await src.file(secName)!.async("string"), "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 39686, BODY_H: 0 })
    const p = Array.from(root.getElementsByTagName("hp:p") as unknown as Element[]).find(e => (e.textContent ?? "").includes("가나다"))!
    assert.equal((p.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("horzsize"), "37834")
  })
})

describe("reflow: 칸 줄 폭은 그 열에서 가장 넓은 칸 기준", () => {
  it("열 1 칸 22393 은 같은 열 다른 행 22396 기준 — 여백 566×2 → horzsize 21264", async () => {
    const { reflowSection } = await import("../src/render/reflow.js")
    const { parseRenderStyles } = await import("../src/render/head-styles.js")
    const src = await JSZip.loadAsync(await markdownToHwpx("| 가 | 나 |\n| --- | --- |\n| 다 | 라 |"))
    const secName = Object.keys(src.files).find(n => /section0\.xml$/.test(n))!
    let k = 0
    const sec = (await src.file(secName)!.async("string"))
      .replace(/<hp:cellSz width="22000"/g, () => `<hp:cellSz width="${k++ === 3 ? 22396 : 22393}"`)
      // 이 칸 너비가 나온 문서들의 표 너비는 두 열의 합 44789 다
      .replace(/<hp:sz width="44000"/, '<hp:sz width="44789"')
      .replace(/<hp:cellMargin left="141" right="141"/g, '<hp:cellMargin left="566" right="566"').replace(/hasMargin="0"/g, 'hasMargin="1"')
    const root = createXmlParser().parseFromString(sec, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(await src.file("Contents/header.xml")!.async("string")), { BODY_W: 48188, BODY_H: 0 })
    const w = (t: string) => (Array.from(root.getElementsByTagName("hp:p") as unknown as Element[]).find(e => e.textContent === t)!.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("horzsize")
    assert.deepEqual([w("가"), w("나"), w("라")], ["21260", "21264", "21264"])
  })

  it("모든 열에 걸친 칸은 표 폭 기준 — 칸 47899 · 표 47943 · 여백 141×2 → horzsize 47660", async () => {
    const { reflowSection } = await import("../src/render/reflow.js")
    const { parseRenderStyles } = await import("../src/render/head-styles.js")
    const src = await JSZip.loadAsync(await markdownToHwpx("| 가 | 나 |\n| --- | --- |\n| 다 | 라 |"))
    const secName = Object.keys(src.files).find(n => /section0\.xml$/.test(n))!
    let sec = await src.file(secName)!.async("string")
    // 둘째 행을 두 열 병합 한 칸("다")으로 — 칸 폭은 표 폭보다 44 좁게 저장
    sec = sec.replace(/(<hp:tr>(?:(?!<hp:tr>)[\s\S])*?<hp:t>다<\/hp:t>[\s\S]*?<hp:cellSpan colSpan=)"1"( rowSpan="1"\/><hp:cellSz width=)"\d+"([\s\S]*?<\/hp:tc>)<hp:tc\b[\s\S]*?<\/hp:tc>/, '$1"2"$2"47899"$3')
      .replace(/(<hp:tbl\b[^>]*>\s*<hp:sz width=)"\d+"/, '$1"47943"').replace(/hasMargin="0"/g, 'hasMargin="1"')
    assert.match(sec, /colSpan="2"/)
    const root = createXmlParser().parseFromString(sec, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(await src.file("Contents/header.xml")!.async("string")), { BODY_W: 48188, BODY_H: 0 })
    const p = Array.from(root.getElementsByTagName("hp:p") as unknown as Element[]).find(e => e.textContent === "다")!
    assert.equal((p.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("horzsize"), "47660")
  })
})

describe("render: 글자처럼 취급한 그림의 기준선", () => {
  it("그림은 높이의 85% 를 줄 기준선 위에, 15% 를 아래에 둔다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    const pic = `<hp:pic><hp:sz width="4000" height="2000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" binaryItemIDRef="p"/></hp:pic>`
    zip.file("BinData/p.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
    sec = sec.replace("본문</hp:t>", `본문</hp:t>${pic}`).replace(/<\/hp:p>/, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="3000" vertsize="3000" textheight="3000" baseline="2550" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`)
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    const ty = Number(r.svg.match(/<text x="[\d.]+" y="([\d.]+)"[^>]*>본문/)![1]), py = Number(r.svg.match(/<use href="#[^"]*" x="[\d.]+" y="([\d.]+)" width="40" height="20"/)![1])
    assert.ok(Math.abs(py - (ty - 25.5 + 8.5)) < 0.02, `그림 위 ${py} 기준선 ${ty}`) // 줄 위 + (2550 − 0.85 × 2000)
  })
})

describe("render: 칸 잘림", () => {
  it("칸보다 넓은 인라인 그림은 칸 경계에서 잘린다(clip-path)", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("| a | b |\n|---|---|\n| c | d |"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    const pic = `<hp:pic><hp:sz width="40000" height="2000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" binaryItemIDRef="none"/></hp:pic>`
    sec = sec.replace(/(<hp:t>c<\/hp:t>)/, `$1${pic}`)
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    assert.ok(/<g clip-path="url\(#cclip\d+\)">/.test(r.svg), "칸 잘림 그룹")
    assert.ok(/<clipPath id="cclip\d+"><rect /.test(r.svg), "칸 잘림 틀")
  })
})

describe("render: 글상자", () => {
  const box = (margin: string, vo: string) => `<hp:rect textWrap="IN_FRONT_OF_TEXT"><hp:sz width="20000" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vo}" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:drawText lastWidth="20000"><hp:textMargin left="${margin}" right="${margin}" top="${margin}" bottom="${margin}"/><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>상자글</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="19000" flags="393216"/></hp:linesegarray></hp:p></hp:subList></hp:drawText><hp:pt0 x="0" y="0"/><hp:pt1 x="20000" y="0"/><hp:pt2 x="20000" y="5000"/><hp:pt3 x="0" y="5000"/></hp:rect>`
  const render = async (margin: string, vo: string) => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace("본문</hp:t>", `본문</hp:t>${box(margin, vo)}`).replace(/<\/hp:p>/, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="3000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`)
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    const m = r.svg.match(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>상자글</)!
    return [Number(m[1]), Number(m[2])]
  }
  it("글상자 글은 안 여백(textMargin)만큼 들어가고, 문단 기준 위로 올린 오프셋은 문단 위에서 멈춘다", async () => {
    const [x0, y0] = await render("0", "0"), [x1, y1] = await render("283", "0")
    assert.ok(Math.abs(x1 - x0 - 2.83) < 0.02 && Math.abs(y1 - y0 - 2.83) < 0.02, `${x0},${y0} → ${x1},${y1}`)
    const [, yUp] = await render("0", "4294955170") // −12126 — 문단 위(0)에서 멈춘다
    assert.equal(yUp, y0)
  })
  it("글 앞 배치 개체는 바깥 위·왼쪽 여백만큼 안쪽에 놓인다", async () => {
    const [x0, y0] = await render("0", "0")
    const withOm = async () => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      const b = box("0", "0").replace('<hp:outMargin left="0" right="0" top="0" bottom="0"/>', '<hp:outMargin left="850" right="850" top="850" bottom="850"/>')
      zip.file(secName, (await zip.file(secName)!.async("string")).replace("본문</hp:t>", `본문</hp:t>${b}`).replace(/<\/hp:p>/, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="3000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`))
      const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      const m = r.svg.match(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>상자글</)!
      return [Number(m[1]), Number(m[2])]
    }
    const [x1, y1] = await withOm()
    assert.ok(Math.abs(x1 - x0 - 8.5) < 0.02 && Math.abs(y1 - y0 - 8.5) < 0.02, `${x0},${y0} → ${x1},${y1}`)
  })
  it("같은 문단의 위아래 배치 개체 둘은 문단 위부터 차례로 쌓인다", async () => {
    const tb = (t: string, h: number) => box("0", "0").replace('textWrap="IN_FRONT_OF_TEXT"', 'textWrap="TOP_AND_BOTTOM"').replace('height="5000"', `height="${h}"`).replaceAll('y="5000"', `y="${h}"`).replace("상자글", t)
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    // 첫 줄은 두 개체 아래(3000 + 2000)에 저장
    zip.file(secName, (await zip.file(secName)!.async("string")).replace("본문</hp:t></hp:run>", `본문</hp:t>${tb("첫상자", 3000)}${tb("둘상자", 2000)}</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="5000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray>`))
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    const y = (t: string) => Number(r.svg.match(new RegExp(`<text x="[\\d.]+" y="([\\d.]+)"[^>]*>${t}<`))![1])
    assert.ok(Math.abs(y("둘상자") - y("첫상자") - 30) < 0.02, `${y("첫상자")} ${y("둘상자")}`)
    // 겹침 허용(allowOverlap=1) 개체는 쌓지 않는다
    const ov = (t: string, h: number) => tb(t, h).replace('treatAsChar="0"', 'treatAsChar="0" allowOverlap="1"')
    const zip2 = await JSZip.loadAsync(await markdownToHwpx("본문"))
    zip2.file(secName, (await zip2.file(secName)!.async("string")).replace("본문</hp:t></hp:run>", `본문</hp:t>${ov("첫상자", 3000)}${ov("둘상자", 3000)}</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="3000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray>`))
    const r2 = await renderHwpxToSvg(new Uint8Array(await zip2.generateAsync({ type: "nodebuffer" })))
    const y2 = (t: string) => Number(r2.svg.match(new RegExp(`<text x="[\\d.]+" y="([\\d.]+)"[^>]*>${t}<`))![1])
    assert.equal(y2("둘상자"), y2("첫상자"))
  })
  it("첫 줄 뒤에 앵커한 위아래 개체가 오프셋으로 앵커 줄보다 아래면 줄을 밀지 않고 앵커 줄 위 + 오프셋에 놓인다", async () => {
    const at = async (vo: string) => {
      const tb = box("0", vo).replace('textWrap="IN_FRONT_OF_TEXT"', 'textWrap="TOP_AND_BOTTOM"')
      const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      zip.file(secName, (await zip.file(secName)!.async("string")).replace("본문</hp:t>", `본문</hp:t>${tb}`).replace(/<\/hp:p>(?![\s\S]*<\/hp:p>)/, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="3000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/><hp:lineseg textpos="18" vertpos="10000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`))
      const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      const y = (t: string) => Number(r.svg.match(new RegExp(`<text x="[\\d.]+" y="([\\d.]+)"[^>]*>${t}<`))![1])
      return y("상자글") - y("본문")
    }
    // 둘째 줄(10000) + 오프셋 4000 → 상자 위 = 첫 줄보다 110pt 아래(글 기준선 둘 다 8.5pt)
    assert.ok(Math.abs(await at("4000") - 110) < 0.02, String(await at("4000")))
    // 오프셋 0 이면 상자가 둘째 줄을 밀어낸 것 — 상자 바닥 = 둘째 줄 위(10000 − 5000)
    assert.ok(Math.abs(await at("0") - 20) < 0.02, String(await at("0")))
  })
  it("칸 안 글 뒤 앵커 어울림 개체가 첫 줄을 덮어 줄이 아래로 저장돼도 개체는 문단 위 기준이다", async () => {
    const sq = box("0", "0").replace('textWrap="IN_FRONT_OF_TEXT"', 'textWrap="SQUARE"')
    const cellP = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸글</hp:t>${sq}<hp:t/></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="5000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="20000" flags="393216"/></hp:linesegarray></hp:p>`
    const tbl = `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="20000" height="7000"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${cellP}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="20000" height="7000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    zip.file(secName, (await zip.file(secName)!.async("string")).replace("본문</hp:t>", `본문</hp:t>${tbl}`).replace(/<\/hp:p>(?![\s\S]*<\/hp:p>)/, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="7000" textheight="7000" baseline="5950" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`))
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    const y = (s: string) => Number(r.svg.match(new RegExp(`<text x="[\\d.]+" y="([\\d.]+)"[^>]*>${s}<`))![1])
    // 상자는 칸 위(문단 위 0), 글 줄은 그 아래 5000 — 상자글이 칸글보다 50pt 위(종전엔 상자를 내려간 줄 5000 에 붙여 0)
    assert.ok(Math.abs(y("상자글") - y("칸글") + 50) < 0.02, String(y("상자글") - y("칸글")))
  })
  it("용지 기준 위 정렬 개체는 세로도 바깥 위 여백만큼 내려간다", async () => {
    const at = async (om: string) => {
      const paper = box("0", "5720").replace('vertRelTo="PARA" horzRelTo="PARA"', 'vertRelTo="PAPER" horzRelTo="PAPER"').replace('<hp:outMargin left="0" right="0" top="0" bottom="0"/>', `<hp:outMargin left="${om}" right="${om}" top="${om}" bottom="${om}"/>`)
      const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      zip.file(secName, (await zip.file(secName)!.async("string")).replace("본문</hp:t>", `본문</hp:t>${paper}`).replace(/<\/hp:p>/, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="3000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`))
      const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      const m = r.svg.match(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>상자글</)!
      return [Number(m[1]), Number(m[2])]
    }
    const [x0, y0] = await at("0"), [x1, y1] = await at("852")
    assert.ok(Math.abs(x1 - x0 - 8.52) < 0.02 && Math.abs(y1 - y0 - 8.52) < 0.02, `${x0},${y0} → ${x1},${y1}`)
  })
  it("글상자 세로 가운데·아래 정렬은 안쪽 높이에서 내용 높이를 뺀 절반·전부만큼 글을 내린다", async () => {
    const withVa = async (va: string) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      let sec = await zip.file(secName)!.async("string")
      sec = sec.replace("본문</hp:t>", `본문</hp:t>${box("0", "0").replace("<hp:subList>", `<hp:subList vertAlign="${va}">`)}`).replace(/<\/hp:p>(?![\s\S]*<\/hp:p>)/, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="3000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`)
      zip.file(secName, sec)
      const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      return Number(r.svg.match(/<text x="[\d.]+" y="([\d.]+)"[^>]*>상자글</)![1])
    }
    // 상자 5000, 내용 1000 → 가운데 +20pt, 아래 +40pt
    const yTop = await withVa("TOP"), yc = await withVa("CENTER")
    assert.ok(Math.abs(yc - yTop - 20) < 0.02, `${yTop} → ${yc}`)
    assert.ok(Math.abs(await withVa("BOTTOM") - yTop - 40) < 0.02)
  })
  it("떠 있는 개체가 든 글상자는 개체 바닥(바깥 아래 여백까지)과 마지막 줄 가운데 낮은 쪽까지를 내용 높이로 맞춘다", async () => {
    const yOf = async (va: string, inner: string): Promise<number[]> => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      const outer = box("100", "0").replace("<hp:subList>", `<hp:subList vertAlign="${va}">`).replace("상자글</hp:t>", `상자글</hp:t>${inner}`)
      const sec = (await zip.file(secName)!.async("string")).replace("본문</hp:t>", `본문</hp:t>${outer}`).replace(/<\/hp:p>(?![\s\S]*<\/hp:p>)/, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="3000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`)
      zip.file(secName, sec)
      const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      return ["상자글", "안쪽글"].map(t => Number(new RegExp(`<text x="[\\d.]+" y="([\\d.]+)"[^>]*>${t}<`).exec(r.svg)![1]))
    }
    // 바깥 상자의 안쪽 높이 5000 − 100 × 2. 안쪽 상자는 오프셋 500 + 높이 2000 + 바깥 아래 여백 300 → 내용 2800
    const nested = box("0", "500").replace("상자글", "안쪽글").replace('height="5000"', 'height="2000"').replace('bottom="0"/><hp:drawText', 'bottom="300"/><hp:drawText')
    const [t, tIn] = await yOf("TOP", nested)
    for (const [va, want] of [["CENTER", 10], ["BOTTOM", 20]] as const) {
      const [c, cIn] = await yOf(va, nested)
      assert.ok(Math.abs(c - t - want) < 0.02 && Math.abs(cIn - tIn - want) < 0.02, `${va} ${t},${tIn} → ${c},${cIn}`)
    }
    // 개체가 줄 바닥보다 위에서 끝나면 줄이 내용 높이다
    const small = nested.replace('height="2000"', 'height="200"').replace('vertOffset="500"', 'vertOffset="0"')
    assert.ok(Math.abs((await yOf("CENTER", small))[0] - (await yOf("TOP", small))[0] - 19) < 0.02)
  })
  it("글상자 안 문단에 조판 캐시가 없으면 그 문단만 다시 조판해 그린다(본문 캐시는 그대로)", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    const noCache = box("283", "0").replace(/<hp:linesegarray>.*?<\/hp:linesegarray>/, "")
    sec = sec.replace("본문</hp:t>", `본문</hp:t>${noCache}`).replace(/<\/hp:p>/, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="3000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`)
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    assert.ok(/>상자글</.test(r.svg), "캐시 없는 글상자 글도 그린다")
  })
})

describe("render: 떠 있는 개체 가로 자리", () => {
  it("왼쪽 정렬 떠 있는 표는 가로 오프셋 + 바깥 왼쪽 여백에 그린다", async () => {
    const leftX = async (om: string) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("| a | b |\n|---|---|\n| c | d |"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      const sec = (await zip.file(secName)!.async("string")).replace(`<hp:outMargin left="0" right="0" top="0" bottom="1600"/>`, `<hp:outMargin left="${om}" right="0" top="0" bottom="1600"/>`)
      zip.file(secName, sec)
      const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
      return Number(r.svg.match(/<line x1="([\d.]+)" y1="[\d.]+" x2="[\d.]+"/)?.[1])
    }
    const a = await leftX("0"), b = await leftX("283")
    assert.ok(Math.abs(b - a - 2.83) < 0.02, `${a} → ${b}`)
  })
})

describe("render: 줄 아래 위아래 배치 표의 기준", () => {
  it("글을 밀지 않은 첫 줄 앵커 표는 앞 문단 끝(위 간격 앞) + vertOffset 에 놓인다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("첫 문단\n\n| a | b |\n|---|---|\n| c | d |"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`
    let sec = await zip.file(secName)!.async("string")
    // 표 문단 줄 3000 = 앞 문단 끝 1600 + 위 간격 1400 (문단 모양 0 의 위 간격 — 첫 문단은 쪽 맨 위라 줄 0 그대로)
    const headName = Object.keys(zip.files).find(n => /header\.xml$/.test(n))!
    zip.file(headName, (await zip.file(headName)!.async("string")).replace(/(<hh:paraPr id="0"[\s\S]*?<hc:prev value=")0"/, '$11400"'))
    sec = sec.replace("첫 문단</hp:t></hp:run></hp:p>", `첫 문단</hp:t></hp:run>${seg(0)}</hp:p>`)
      .replace(/(<hp:tbl\b[\s\S]*?vertOffset=")0"/, '$12000"')
      .replace(/<\/hp:tbl><\/hp:run><\/hp:p>/, `</hp:tbl><hp:t>글</hp:t></hp:run>${seg(3000)}</hp:p>`)
    zip.file(secName, sec)
    const svg = (await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))).svg
    const top = Number(svg.match(/y="([\d.]+)"[^>]*>첫 문단</)![1]) - 8.5
    const tableTop = Math.min(...[...svg.matchAll(/<line x1="[\d.]+" y1="([\d.]+)" x2="[\d.]+" y2="\1"/g)].map(m => Number(m[1])))
    // 앞 문단 끝 1600 + vertOffset 2000 = 36pt (줄 3000 기준이면 50pt)
    assert.ok(Math.abs(tableTop - top - 36) < 0.05, `${tableTop - top}`)
  })
})

describe("render: 글 없는 문단의 떠 있는 표", () => {
  it("글 없는 문단(위아래 개체 하나)의 표는 그 문단 줄 위치에서 시작한다 — 앞 문단 위로 올라가지 않는다", async () => {
    const r = await renderHwpxToSvg(new Uint8Array(await markdownToHwpx("가\n\n나\n\n다\n\n라라라\n\n| a | b |\n|---|---|\n| c | d |")), { reflow: true })
    const textY = Number(r.svg.match(/y="([\d.]+)"[^>]*>라라라</)?.[1])
    const firstLine = Math.min(...[...r.svg.matchAll(/<line x1="[\d.]+" y1="([\d.]+)" x2="[\d.]+" y2="\1"/g)].map(m => Number(m[1])))
    assert.ok(firstLine > textY, `표 위 선 ${firstLine} 이 앞 문단 글 ${textY} 아래`)
  })
})

describe("render: reflow 표 밀어내기 (셀 콘텐츠 성장)", () => {
  it("긴 셀로 자란 표 뒤 문단이 표 바닥 아래에 온다 (리뷰#6 겹침)", async () => {
    // 셀 폭(약 22000HWPUNIT)을 여러 줄로 감는 긴 텍스트 — 선언 행높이 1500을 훌쩍 넘긴다
    const long = "서울특별시 도시기반시설 관리 실태 전수조사 결과에 따라 노후 시설물의 안전등급 재산정과 보수보강 우선순위 조정이 필요하며 연차별 투자계획을 수립하여 시행한다."
    const hwpx = await markdownToHwpx(`| 항목 | 내용 |\n| --- | --- |\n| 개요 | ${long} |\n\n표뒤문단입니다.`)
    const r = await renderHwpxToSvg(hwpx, { reflow: true })
    // 표 바닥 = 수평 border(<line y1==y2>) 최대 y, 뒤 문단 = 해당 <text>의 y
    const borderYs = [...r.svg.matchAll(/<line x1="[\d.-]+" y1="([\d.-]+)" x2="[\d.-]+" y2="([\d.-]+)"/g)]
      .filter(m => m[1] === m[2]).map(m => parseFloat(m[1]))
    const tableBottom = Math.max(...borderYs)
    const after = [...r.svg.matchAll(/<text [^>]*y="([\d.-]+)"[^>]*>([^<]*)<\/text>/g)]
      .find(m => m[2].includes("표뒤문단"))
    assert.ok(after, "표 뒤 문단 텍스트가 렌더에 없음")
    assert.ok(parseFloat(after[1]) > tableBottom,
      `표 뒤 문단(y=${after[1]})이 표 바닥(y=${tableBottom}) 위에 겹침`)
    // 성장 자체가 일어났는지 — 선언 표높이(행 1500×2=3000u=30pt)보다 실제 표가 크다
    const tableTop = Math.min(...borderYs)
    assert.ok(tableBottom - tableTop > 30, "재현 전제(셀 성장) 자체가 깨짐 — 테스트 입력 확인 필요")
  })
})

describe("render: reflow 인라인 표 나란히 배치 (결재란 겹침)", () => {
  it("한 문단의 인라인 표 2개는 가로로 전진 배치 — 같은 x에 겹치지 않는다", async () => {
    // 공문 결재란 구조 재현: 호스트 문단(실텍스트 0) 안에 treatAsChar 표 2개 연속.
    // reflow가 합성한 lineseg textpos가 chars.length로 폴백하면 plan.start가 개체
    // index보다 커져 advanceTo 가로 전진에서 개체가 전부 빠지고 같은 x에 겹친다.
    const hwpx = await markdownToHwpx(
      "| 라벨표 |\n| --- |\n| 결재일자 |\n\n| 스탬프표 |\n| --- |\n| 주무관 |",
    )
    const zip = await JSZip.loadAsync(hwpx)
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    // 생성기는 2행 이상 표를 부유(treatAsChar=0)로 앵커한다 — 이 테스트는 인라인 표의
    // 가로 전진을 검증하므로 결재란처럼 글자처럼 취급으로 되돌린다
    sec = sec.replace(/ textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None"/g, "")
      .replace(/treatAsChar="0"/g, 'treatAsChar="1"')
    // 두 번째 표를 첫 표의 호스트 문단으로 이동 (연속 인라인 개체)
    const starts = [...sec.matchAll(/<hp:tbl /g)].map(m => m.index!)
    assert.equal(starts.length, 2, "재현 전제: 표 2개 생성")
    const t2End = sec.indexOf("</hp:tbl>", starts[1]) + "</hp:tbl>".length
    const t2 = sec.slice(starts[1], t2End)
    const host2Start = sec.lastIndexOf("<hp:p ", starts[1])
    const host2End = sec.indexOf("</hp:p>", t2End) + "</hp:p>".length
    sec = sec.slice(0, host2Start) + sec.slice(host2End) // 둘째 호스트 문단 제거
    const t1End = sec.indexOf("</hp:tbl>") + "</hp:tbl>".length
    sec = sec.slice(0, t1End) + t2 + sec.slice(t1End) // 첫 표 바로 뒤에 삽입
    // 결재란처럼 좁은 표 — 본문 폭 표 둘은 한컴도 한 줄에 하나씩 놓는다(아래 테스트)
    sec = sec.replace(/(<hp:sz width=")\d+/g, "$115000").replace(/(<hp:cellSz width=")\d+/g, "$115000")
    zip.file(secName, sec)
    const buf = await zip.generateAsync({ type: "nodebuffer" })

    const r = await renderHwpxToSvg(new Uint8Array(buf), { reflow: true })
    const textX = (t: string): number => {
      const m = [...r.svg.matchAll(/<text x="([\d.-]+)"[^>]*>([^<]*)<\/text>/g)]
        .find(mm => mm[2].includes(t))
      assert.ok(m, `"${t}" 텍스트가 렌더에 없음`)
      return parseFloat(m![1])
    }
    const x1 = textX("결재일자")
    const x2 = textX("주무관")
    // 표1 폭만큼 전진해야 한다 (겹침이면 둘 다 문단 원점 부근 — 차이 수 pt 이하)
    assert.ok(x2 - x1 > 50, `둘째 인라인 표가 전진하지 않고 겹침: x1=${x1}, x2=${x2}`)
  })
})

describe("render: TAC 인라인 표 outMargin 좌/우 가로 배선 (rhwp #3396 동종)", () => {
  // 한글 문자 규칙: TAC 표의 가로 전진폭 = om좌 + 표폭 + om우, 괘선(표 자체)은 pen + om좌.
  // om 유무 두 렌더의 x 델타로 검증 — 폰트 폭 테이블에 무의존. om좌≠om우(비대칭)로 좌우 뒤바뀜도 잡는다.
  const OM_L = 850 // 8.5pt
  const OM_R = 283 // 2.83pt

  /** Tier-1(조판 캐시 명시) 문서: [앞표식][TAC 표(셀칸)][뒤표식] 한 줄. omL=null이면 outMargin 요소 자체 생략 */
  async function renderTacDoc(omL: number | null, omR: number, paraPrId = "0"): Promise<string> {
    const base = await markdownToHwpx("기준")
    const zip = await JSZip.loadAsync(base)
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    const seg = (horzsize: number) =>
      `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000"` +
      ` textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${horzsize}" flags="393216"/></hp:linesegarray>`
    const tbl =
      `<hp:tbl id="777" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
      `<hp:sz width="6000" widthRelTo="ABSOLUTE" height="2000" heightRelTo="ABSOLUTE" protect="0"/>` +
      `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
      (omL === null ? "" : `<hp:outMargin left="${omL}" right="${omR}" top="0" bottom="0"/>`) +
      `<hp:inMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:tr><hp:tc name="" header="0" hasMargin="1" protect="0" editable="0" dirty="0" borderFillIDRef="1">` +
      `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">` +
      `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>셀칸</hp:t></hp:run>${seg(6000)}</hp:p>` +
      `</hp:subList>` +
      `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/>` +
      `<hp:cellSz width="6000" height="2000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/>` +
      `</hp:tc></hp:tr></hp:tbl>`
    const host =
      `<hp:p paraPrIDRef="${paraPrId}" styleIDRef="0"><hp:run charPrIDRef="0">` +
      `<hp:t>앞표식</hp:t>${tbl}<hp:t>뒤표식</hp:t></hp:run>${seg(42520)}</hp:p>`
    sec = sec.replace(/<\/hs:sec>|<\/hp:sec>/, m => `${host}${m}`)
    zip.file(secName, sec)
    if (paraPrId !== "0") {
      // 우정렬 paraPr 주입 — parseRenderStyles는 트리 전체를 걸으므로 위치 무관
      const headName = Object.keys(zip.files).find(n => /header\.xml$/.test(n))!
      let head = await zip.file(headName)!.async("string")
      head = head.replace(
        /<\/hh:head>/,
        `<hh:paraPr id="${paraPrId}"><hh:align horizontal="RIGHT"/></hh:paraPr></hh:head>`,
      )
      zip.file(headName, head)
    }
    const buf = await zip.generateAsync({ type: "nodebuffer" })
    return (await renderHwpxToSvg(new Uint8Array(buf))).svg
  }

  const textX = (svg: string, marker: string): number => {
    const m = [...svg.matchAll(/<text x="([\d.-]+)"[^>]*>([^<]*)<\/text>/g)].find(mm => mm[2].includes(marker))
    assert.ok(m, `"${marker}" 텍스트가 렌더에 없음`)
    return parseFloat(m![1])
  }

  it("JUSTIFY host — 괘선은 pen+om좌, 후속 텍스트는 om좌+om우만큼 추가 전진", async () => {
    const svg0 = await renderTacDoc(0, 0)
    const svg1 = await renderTacDoc(OM_L, OM_R)
    // 표 앞 텍스트는 불변
    assert.equal(textX(svg1, "앞표식"), textX(svg0, "앞표식"))
    // (b) 표 자체(셀 텍스트 = 표 x + cellMargin 0) = pen + om좌
    const dCell = textX(svg1, "셀칸") - textX(svg0, "셀칸")
    assert.ok(Math.abs(dCell - OM_L / 100) < 0.02, `표 x 시프트 ${dCell}pt (기대 ${OM_L / 100}pt = om좌)`)
    // (a) 후속 텍스트 전진폭 = om좌 + 표폭 + om우 → om합만큼 추가로 밀린다
    const dAfter = textX(svg1, "뒤표식") - textX(svg0, "뒤표식")
    assert.ok(Math.abs(dAfter - (OM_L + OM_R) / 100) < 0.02, `후속 텍스트 시프트 ${dAfter}pt (기대 ${(OM_L + OM_R) / 100}pt = om합)`)
  })

  it("RIGHT host — 전체 폭에 om 포함: 시작이 om합만큼 왼쪽, 표 우단은 om우만큼 안쪽, 우단 텍스트 불변", async () => {
    const svg0 = await renderTacDoc(0, 0, "77")
    const svg1 = await renderTacDoc(OM_L, OM_R, "77")
    // (c) 정렬용 전체 폭에 om 포함 → 줄 시작이 om합만큼 왼쪽으로
    const dFront = textX(svg0, "앞표식") - textX(svg1, "앞표식")
    assert.ok(Math.abs(dFront - (OM_L + OM_R) / 100) < 0.02, `우정렬 시작 시프트 ${dFront}pt (기대 ${(OM_L + OM_R) / 100}pt)`)
    // 표는 om우만큼 안쪽 (rhwp 오라클: 우정렬 표 우측 괘선 = 우여백 − om우)
    const dCell = textX(svg0, "셀칸") - textX(svg1, "셀칸")
    assert.ok(Math.abs(dCell - OM_R / 100) < 0.02, `우정렬 표 시프트 ${dCell}pt (기대 ${OM_R / 100}pt = om우)`)
    // 줄 끝(우단) 텍스트는 그대로 우여백에 붙는다
    const dAfter = textX(svg1, "뒤표식") - textX(svg0, "뒤표식")
    assert.ok(Math.abs(dAfter) < 0.02, `우단 텍스트가 움직임: ${dAfter}pt`)
  })

  it("om=0 문서는 outMargin 요소 유무와 무관하게 SVG 바이트 동일 (무회귀)", async () => {
    // 모든 가산이 +0이라 om 미배선 시절과 같은 좌표 — 요소가 아예 없는 문서(num(null)=0
    // 폴백)와도 바이트 동일해야 한다
    assert.equal(await renderTacDoc(0, 0), await renderTacDoc(null, 0))
  })
})
