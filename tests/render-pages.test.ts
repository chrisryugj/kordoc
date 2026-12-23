/**
 * 레이아웃 보존 렌더 (src/render/): 쪽 나눔·쪽 테두리·맞쪽·구역·다단·각주·미주.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { renderHwpxPages, renderHwpxToSvg } from "../src/render/index.js"
import { buildPara } from "../src/render/svg-render.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import JSZip from "jszip"

describe("render: 쪽 아래 각주", () => {
  it("각주는 구분선 아래 쪽 바닥에 그리고, 본문 참조 번호는 위첨자로·각주 머리 번호는 각주 앞에 그린다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문입니다."))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    const fn = `<hp:ctrl><hp:footNote number="1"><hp:subList><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:ctrl><hp:autoNum num="1" numType="FOOTNOTE"><hp:autoNumFormat type="DIGIT" suffixChar=")"/></hp:autoNum></hp:ctrl><hp:t> 각주내용</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    sec = sec.replace("본문입니다.</hp:t>", `본문입니다.</hp:t>${fn}`)
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    const texts = [...r.svg.matchAll(/<text [^>]*y="([\d.-]+)"[^>]*font-size="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map(m => ({ y: parseFloat(m[1]), size: parseFloat(m[2]), t: m[3] }))
    const body = texts.find(t => t.t.includes("본문입니다"))!, note = texts.find(t => t.t.includes("각주내용"))!
    assert.ok(body && note, "본문·각주 글이 렌더에 있음")
    assert.ok(note.y > body.y + 300, `각주(${note.y})가 쪽 아래(본문 ${body.y} 보다 한참 아래)`)
    const marks = texts.filter(t => t.t === "1)")
    assert.ok(marks.some(t => t.size < body.size && t.y < body.y), "본문 참조 번호 1) 은 위첨자(작게·위로)")
    assert.ok(marks.some(t => Math.abs(t.y - note.y) < 0.01), "각주 머리 번호 1) 은 각주 줄에")
    const rules = [...r.svg.matchAll(/<line x1="([\d.-]+)" y1="([\d.-]+)" x2="([\d.-]+)" y2="([\d.-]+)"/g)].filter(m => m[2] === m[4] && Math.abs(parseFloat(m[3]) - parseFloat(m[1]) - 141.73) < 0.01)
    assert.equal(rules.length, 1) // 구분선 5cm
    assert.ok(parseFloat(rules[0][2]) < note.y && parseFloat(rules[0][2]) > body.y, "구분선은 본문과 각주 사이")
  })
})

describe("render: 쪽 테두리·단 구분선", () => {
  it("pageBorderFill 은 용지에서 오프셋만큼 안쪽에, colLine 은 단 사이 가운데에 그린다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문입니다."))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace("</hp:endNotePr>", `</hp:endNotePr><hp:pageBorderFill type="BOTH" borderFillIDRef="9" textBorder="CONTENT" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1984" right="1984" top="5669" bottom="1984"/></hp:pageBorderFill>`)
    sec = sec.replace(`colCount="1" sameSz="1" sameGap="0"/>`, `colCount="2" sameSz="1" sameGap="850"><hp:colLine type="SOLID" width="0.12 mm" color="#000000"/></hp:colPr>`)
    zip.file(secName, sec)
    let head = await zip.file("Contents/header.xml")!.async("string")
    const edge = (k: string) => `<hh:${k} type="SOLID" width="0.12 mm" color="#000000"/>`
    head = head.replace(/<hh:borderFills itemCnt="(\d+)">/, (_m, n) => `<hh:borderFills itemCnt="${Number(n) + 1}"><hh:borderFill id="9" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">${edge("leftBorder")}${edge("rightBorder")}${edge("topBorder")}${edge("bottomBorder")}</hh:borderFill>`)
    zip.file("Contents/header.xml", head)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    // 가로선은 세로선 굵기(0.34pt)의 절반만큼 더 나간다(rhwp 143E433F503322BD33 한컴 PDF)
    assert.ok(r.svg.includes(`x1="19.67" y1="56.69" x2="575.61" y2="56.69"`), "위 테두리")
    assert.ok(r.svg.includes(`x1="19.84" y1="56.69" x2="19.84" y2="822.04"`), "왼쪽 테두리")
    // 단 구분선 x = 왼 여백 5670 + 단 폭 (49606 − 850) / 2 + 간격 / 2 = 30473, 본문 위(위 여백 + 머리말 = 11339)부터
    assert.ok(r.svg.includes(`<line x1="304.73" y1="113.39" x2="304.73"`), "단 구분선")
  })
})

describe("render: 쪽 감지", () => {
  it("줄간격이 음수라 다음 문단이 같은 vertpos 0 에서 시작해도 새 쪽이 아니다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("첫 문단\n\n둘째 문단"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    let k = 0
    sec = sec.replace(/<\/hp:p>/g, () => (k++ === 0
      ? `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1500" textheight="1500" baseline="1275" spacing="-1500" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray>`
      : `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray>`) + "</hp:p>")
    zip.file(secName, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    assert.equal(r.pageSvgs.size, 1)
  })
  it("쪽 위쪽에서 앞 줄 끝보다 위에 시작한 줄이 앞 줄과 합쳐 본문 높이를 넘으면 새 쪽이다", async () => {
    const at = async (v2: string) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("첫 문단\n\n둘째 문단"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      let k = 0
      zip.file(secName, (await zip.file(secName)!.async("string")).replace(/<\/hp:p>/g, () => (k++ === 0
        ? `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="60000" textheight="60000" baseline="51000" spacing="0" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray>`
        : `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v2}" vertsize="60000" textheight="60000" baseline="51000" spacing="0" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray>`) + "</hp:p>"))
      return (await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))).pageSvgs.size
    }
    // 한컴은 쪽을 채우는 줄 둘을 vertpos 0·700 으로 저장한다 — 둘째 줄은 다음 쪽
    assert.equal(await at("700"), 2)
  })
})

describe("render: 쪽을 넘는 표 행 조각 (planTableRows)", () => {
  const tbl = (pageBreak: string, segs: number[], cellH = 1000) => {
    const ls = segs.map(v => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/>`).join("")
    const xml = `<hp:tbl xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" pageBreak="${pageBreak}" rowCnt="1" colCnt="1"><hp:sz width="10000" height="${cellH}"/><hp:tr><hp:tc><hp:subList><hp:p><hp:run><hp:t>가</hp:t></hp:run><hp:linesegarray>${ls}</hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="${cellH}"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
    return createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
  }
  it("CELL 표는 행을 칸 줄 경계에서 갈라 다음 쪽에 잇고, 한컴이 저장한 나눔(줄 vertpos 되돌아감)은 그대로 따른다", async () => {
    const { planTableRows } = await import("../src/render/table-pages.js")
    const { collectCells, measureTableRowHeights } = await import("../src/render/para-model.js")
    const show = (t: Element, ty: number) => planTableRows(t, collectCells(t), measureTableRowHeights(t), ty, 0, 7000).map(ps => ps.map(p => [p.page, p.y, p.h]))
    // 줄 0·1600·…·14400(10줄), 표 위 0, 조각의 맨 아래 6899(쪽 7000 − 101): 141 + 바닥 ≤ 6899 − 141 인 4줄 → 다음 쪽 6400 부터 4줄 → 12800 부터 2줄
    const ten = Array.from({ length: 10 }, (_, i) => i * 1600)
    // 조각은 끝 줄 바닥 + 칸 여백(5800 + 282)에서 끝나고, 칸 저장 높이가 남아 있으면 맨 아래까지 내려간다
    assert.deepEqual(show(tbl("CELL", ten), 0), [[[0, 0, 6082], [1, 0, 6082], [2, 0, 2882]]])
    assert.deepEqual(show(tbl("CELL", ten, 15682), 0), [[[0, 0, 6899], [1, 0, 6899], [2, 0, 2882]]])
    // 칸 높이 고정(noAdjust) 표는 2 만 비운다
    const fixed = tbl("CELL", ten, 15682)
    fixed.setAttribute("noAdjust", "1")
    assert.deepEqual(show(fixed, 0), [[[0, 0, 6998], [1, 0, 6998], [2, 0, 2882]]])
    // 행 단위(TABLE) 표는 가르지 않는다(쪽 맨 위 행은 넘치게 둔다)
    assert.deepEqual(show(tbl("TABLE", ten), 0), [[[0, 0, 15682]]])
    // 행 단위 표는 행 바닥 + 표 바깥 아래 여백이 쪽 바닥을 넘으면 그 행부터 다음 쪽(행 바닥만 들어도) — 칸 안 나눔 표는 이 판정을 쓰지 않는다
    const rowsT = (pageBreak: string) => createXmlParser().parseFromString(`<hp:tbl xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" pageBreak="${pageBreak}" rowCnt="3" colCnt="1"><hp:sz width="10000" height="9000"/><hp:outMargin left="0" right="0" top="0" bottom="141"/>` +
      [0, 1, 2].map(r => `<hp:tr><hp:tc><hp:subList><hp:p><hp:run><hp:t>가</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="3000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`).join("") + `</hp:tbl>`, "text/xml").documentElement as unknown as Element
    assert.deepEqual(show(rowsT("TABLE"), 900), [[[0, 900, 3000]], [[1, 0, 3000]], [[1, 3000, 3000]]]) // 3900 + 3000 = 6900 ≤ 7000 이지만 + 141 > 7000
    assert.deepEqual(show(rowsT("TABLE"), 800), [[[0, 800, 3000]], [[0, 3800, 3000]], [[1, 0, 3000]]]) // 3800 + 3000 + 141 = 6941 ≤ 7000
    // 저장본이 3줄 뒤 0 으로 되돌아가면(한컴이 거기서 갈랐다) 그 자리에서 가른다 — 칸 높이는 갈린 행 전체(한컴 저장 cellSz), 2번째 조각은 3줄 + 칸 여백
    assert.deepEqual(show(tbl("CELL", [0, 1600, 3200, 0, 1600, 3200], 8000), 2000), [[[0, 2000, 4899], [1, 0, 4482]]])
    // 저장 나눔 뒤 마지막 부분이 쪽을 넘게 이어지면(캐시 없이 다시 짠 칸 문단이 뒤에 붙은 칸) 그 부분도 다시 짠 문단 줄 경계에서 다음 쪽으로 잇는다 —
    // 둘째 부분 7줄: 6899 − 282 안 4줄, 남은 3줄 + 칸 여백이 셋째 쪽(종전: 둘째 쪽 한 조각 10882 로 쪽 밖까지 그렸다)
    const { reflowedParas } = await import("../src/render/para-model.js")
    const tail = tbl("CELL", [0, 1600, 3200, 0, 1600, 3200], 8000)
    const subT = tail.getElementsByTagName("hp:subList")[0]
    const p2 = createXmlParser().parseFromString(`<hp:p xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:run><hp:t>나</hp:t></hp:run><hp:linesegarray>${[4800, 6400, 8000, 9600].map(v => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/>`).join("")}</hp:linesegarray></hp:p>`, "text/xml").documentElement
    subT.appendChild(p2 as never)
    assert.deepEqual(show(tail, 2000), [[[0, 2000, 4899], [1, 0, 10882]]]) // 저장 줄만이면 한컴이 그 쪽에 둔 자리다. 가르지 않는다
    reflowedParas.add(p2 as unknown as Element)
    assert.deepEqual(show(tail, 2000), [[[0, 2000, 4899], [1, 0, 6899], [2, 0, 4482]]])
    // 칸 글은 다 들어가고 행 높이만 넘치면 행은 이 쪽 맨 아래까지, 남은 높이가 1282 이상이면 다음 쪽 맨 위 빈 조각으로
    assert.deepEqual(show(tbl("CELL", [0], 9000), 3000), [[[0, 3000, 3899], [1, 0, 5101]]])
    assert.deepEqual(show(tbl("CELL", [0], 3899 + 1282), 3000), [[[0, 3000, 3899], [1, 0, 1282]]])
    assert.deepEqual(show(tbl("CELL", [0], 3899 + 1281), 3000), [[[0, 3000, 3899]]])
    // 이어진 쪽은 본문 위 + 표 바깥 위 여백(283)에서 다시 시작한다
    const om = tbl("CELL", ten); om.insertBefore(createXmlParser().parseFromString(`<hp:outMargin xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" left="0" right="0" top="283" bottom="0"/>`, "text/xml").documentElement as never, om.firstChild)
    assert.deepEqual(show(om, 0)[0].map(p => p[1]), [0, 283, 283])
    // 겹치지 않는(allowOverlap=0) 칸 안 그림이 쪽을 넘게 쌓이면 그림째 다음 쪽 맨 위 — 조각은 그림 바닥 + 칸 아래 여백, 음수 위 오프셋은 버린다
    const pics = [0, 4294963936, 4294964356].map(vo => `<hp:pic textWrap="SQUARE"><hp:sz width="9000" height="5000"/><hp:pos treatAsChar="0" allowOverlap="0" vertRelTo="PARA" vertOffset="${vo}"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`).join("")
    const stackT = createXmlParser().parseFromString(`<hp:tbl xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="5282"/><hp:tr><hp:tc><hp:subList><hp:p><hp:run>${pics}<hp:t/></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="5282"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`, "text/xml").documentElement as unknown as Element
    const sp = planTableRows(stackT, collectCells(stackT), measureTableRowHeights(stackT), 1000, 0, 7000)[0]
    assert.deepEqual(sp.map(p => [p.page, p.y, p.h, [...(p.place ?? new Map()).values()]]), [[0, 1000, 5282, [1141]], [1, 0, 5282, [141]], [2, 0, 5282, [141]]])
    // 가로로 나란한(서로 겹치지 않는 가로 자리) 그림 띠는 쌓이지 않는다 — 행 그대로 한 조각(한컴 PDF: 칸 하나에 나란한 사진 세 장 표가 2쪽, 쌓아 3쪽이던 것)
    const band = [0, 3000, 6000].map(ho => `<hp:pic textWrap="SQUARE"><hp:sz width="2900" height="5000"/><hp:pos treatAsChar="0" allowOverlap="0" vertRelTo="PARA" vertOffset="0" horzOffset="${ho}"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`).join("")
    const bandT = createXmlParser().parseFromString(`<hp:tbl xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="5282"/><hp:tr><hp:tc><hp:subList><hp:p><hp:run>${band}<hp:t/></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="5282"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`, "text/xml").documentElement as unknown as Element
    assert.deepEqual(planTableRows(bandT, collectCells(bandT), measureTableRowHeights(bandT), 1000, 0, 7000).map(ps => ps.map(p => [p.page, p.y, p.h])), [[[0, 1000, 5282]]])
    // 갈린 칸 부분의 첫 줄이 그 줄에 앵커한 쪽을 넘는 표의 끝 쪽 기준이면(표 아래로 밀린 줄) 표는 부분 시작 쪽 맨 위, 줄은 표가 끝나는 쪽
    const leadT = tbl("CELL", [0, 1600, 3200, 4800, 2000, 3600])
    const firstOfPart1 = Array.from(leadT.getElementsByTagName("hp:lineseg") as unknown as Element[])[4]
    const fake = leadT.getElementsByTagName("hp:p")[0] as unknown as Element
    const lp = planTableRows(leadT, collectCells(leadT), measureTableRowHeights(leadT), 0, 0, 7000, 0, (seg) => seg === firstOfPart1 ? { pages: 2, endY: 2141, ends: [6500, 6700, 2141], el: fake } : undefined)[0]
    // 표만 있는 쪽의 칸 틀은 표 조각이 끝나는 자리 + 칸 아래 여백까지다
    assert.deepEqual(lp.map(p => [p.page, p.h]), [[0, 6082], [1, 6641], [2, 6841], [3, 4882]])
    assert.deepEqual([...(lp[1].place ?? new Map())], [[fake, 141]])
    // 갈린 칸 안의 표(nested)는 남는 행 높이를 다음 쪽 맨 위에 잇고, 아래 여백(slack)으로 넘치지 않는다
    const nestedPlan = (t: Element, ty: number, h: number, slack = 0) => planTableRows(t, collectCells(t), measureTableRowHeights(t), ty, 0, h, slack, undefined, true).map(ps => ps.map(p => [p.page, p.y, p.h]))
    assert.deepEqual(nestedPlan(tbl("CELL", [0], 9000), 3000, 7000), [[[0, 3000, 3899], [1, 0, 5101]]])
    assert.deepEqual(nestedPlan(tbl("CELL", ten), 0, 15000, 1000), [[[0, 0, 14082], [1, 0, 1282]]]) // 마지막 줄(14400~15400)만 다음 쪽
    // 표 전체가 아래 여백(slack) 안에서 끝나면 가르지 않는다 — 쪽보다 조금 큰 서식 표 하나짜리 문서
    const plan = planTableRows(tbl("CELL", ten), collectCells(tbl("CELL", ten)), measureTableRowHeights(tbl("CELL", ten)), 0, 0, 15000, 1000)
    assert.deepEqual(plan.map(ps => ps.map(p => [p.page, p.y, p.h])), [[[0, 0, 15682]]])
    // 첫 줄부터 이 쪽에 못 놓는 칸(높은 그림 줄)이 있으면 다른 칸 글이 들어가도 행을 가르지 않고 행째 다음 쪽
    const cell = (col: number, segs: string) => `<hp:tc><hp:subList><hp:p><hp:run><hp:t>가</hp:t></hp:run><hp:linesegarray>${segs}</hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="${col}" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="1000"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc>`
    const seg = (v: number, h: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="${h}" textheight="${h}" baseline="850" spacing="600" horzpos="0" horzsize="9000"/>`
    const twoT = createXmlParser().parseFromString(`<hp:tbl xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" pageBreak="CELL" rowCnt="2" colCnt="2"><hp:sz width="20000" height="7000"/><hp:tr>${cell(0, seg(0, 1000))}${cell(1, seg(0, 1000))}</hp:tr><hp:tr>${cell(0, [0, 1600, 3200, 4800, 6400].map(v => seg(v, 1000)).join("")).replace(/rowAddr="0"/, 'rowAddr="1"')}${cell(1, seg(0, 5000)).replace(/rowAddr="0"/, 'rowAddr="1"')}</hp:tr></hp:tbl>`, "text/xml").documentElement as unknown as Element
    assert.deepEqual(show(twoT, 1000).map(ps => ps.map(p => p[0])), [[0], [1, 2]]) // 행째 1쪽, 거기서 넘치는 글 칸 줄은 2쪽
    // 글자처럼 취급하는 표는 가르지 않는다 — 쪽 맨 위면 그 쪽에(잘린다), 아니면 표째 다음 쪽 맨 위(넘침은 저장된 표 높이 sz 로 판정)
    const tac = (pb: string) => { const t = tbl(pb, ten, 15682); t.getElementsByTagName("hp:tr")[0].parentNode!.insertBefore(createXmlParser().parseFromString(`<hp:pos xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" treatAsChar="1"/>`, "text/xml").documentElement as never, t.firstChild); return t }
    assert.deepEqual(show(tac("CELL"), 0), [[[0, 0, 15682]]])
    assert.deepEqual(show(tac("CELL"), 3000), [[[1, 0, 15682]]])
    // 한컴이 칸을 갈라 저장한 표(줄 vertpos 되돌아감)는 칸 높이를 이어 잰다 — 쪽 하나 분량으로 작게 재면 여백 규칙에 한 쪽으로 접힌다
    // 0·1600·3200 다음 0 은 앞 줄 끝 4800 에 이어 4800·6400·8000 → 내용 9000 + 칸 여백 282
    assert.equal(measureTableRowHeights(tbl("CELL", [0, 1600, 3200, 0, 1600, 3200], 1000))[0], 9282)
    // 갈린 뒤 부분의 원점은 저장 좌표 0 — 다음 쪽 첫 줄 vertpos 1000(앞 간격)을 살려 조각 높이 = 1000 + 2줄 + 칸 여백
    assert.deepEqual(show(tbl("CELL", [0, 1600, 3200, 1000, 2600], 8000), 2000), [[[0, 2000, 4899], [1, 0, 3882]]])
    // 첫 쪽 조각 높이는 저장된 표 sz 높이(한컴이 첫 쪽 높이를 담는다), 저장 높이를 다 쓴 뒤 쪽은 끝 줄 바닥 + 칸 여백
    const three = tbl("CELL", [0, 1600, 1000, 1600, 1000], 3500)
    assert.deepEqual(planTableRows(three, collectCells(three), measureTableRowHeights(three), 0, 0, 6000).map(ps => ps.map(p => [p.page, p.y, p.h])), [[[0, 0, 3500], [1, 0, 2882], [2, 0, 2282]]])
    // 칸 글은 다 들어가도 떠 있는 그림 칸이 남은 높이보다 크면 행째 다음 쪽(가를 수 없는 그림). 그림 없으면 이 쪽 맨 아래(5899)에서 갈라 남는 1601 은 다음 쪽 맨 위
    const twoRows = (pic: boolean) => createXmlParser().parseFromString(`<hp:tbl xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" pageBreak="CELL" rowCnt="2" colCnt="1"><hp:sz width="10000" height="7500"/>` +
      [3000, 4500].map((h, r) => `<hp:tr><hp:tc><hp:subList><hp:p><hp:run>${pic && r === 1 ? `<hp:pic><hp:sz width="5000" height="4000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>` : ""}<hp:t>가</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="${h}"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc></hp:tr>`).join("") + `</hp:tbl>`, "text/xml").documentElement as unknown as Element
    const plan2 = (pic: boolean) => { const t = twoRows(pic); return planTableRows(t, collectCells(t), measureTableRowHeights(t), 0, 0, 6000).map(ps => ps.map(p => [p.page, p.y, p.h])) }
    assert.deepEqual(plan2(true)[1], [[1, 0, 4500]])
    assert.deepEqual(plan2(false)[1], [[0, 3000, 2899], [1, 0, 1601]])
  })

  it("한컴이 갈라 저장한 세로 가운데 칸은 조각마다 그 조각 내용을 조각 안에서 가운데 맞추고, 쪽 첫 줄 저장 vertpos 를 살린다", async () => {
    const build = async (va: string) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("| 머리 |\n|---|\n| 가나다 |"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      let sec = await zip.file(secName)!.async("string")
      const segs = [[0, 1000], [1, 40000], [2, 1000]].map(([tp, v]) => `<hp:lineseg textpos="${tp}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000" flags="393216"/>`).join("")
      sec = sec.replace(/(<hp:tbl\b[^>]*?)pageBreak="\w+"/, '$1pageBreak="CELL"')
        .replace(/(<hp:t>가나다<\/hp:t><\/hp:run>)/, `$1<hp:linesegarray>${segs}</hp:linesegarray>`)
      const k = sec.indexOf("가나다"), j = sec.lastIndexOf("<hp:subList", k)
      sec = sec.slice(0, j) + sec.slice(j).replace(/vertAlign="\w+"/, `vertAlign="${va}"`)
      // 칸 저장 높이 62000 은 첫 쪽 조각이 거의 다 써서(남는 1039 는 끝 조각 내용보다 작다) 끝 조각은 내용 높이다
      sec = sec.replace(/(<hp:t>가나다<\/hp:t>[\s\S]*?<hp:cellSz width="\d+" height=")\d+/, "$162000")
        .replace(/(<hp:tbl\b[\s\S]*?<hp:sz width="\d+" widthRelTo="\w+" height=")\d+/, "$150000")
      zip.file(secName, sec)
      const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
      const ys = (n: number) => [...r.pageSvgs.get(n)!.matchAll(/<text x="[-\d.]+" y="([-\d.]+)"[^>]*>([^<]+)</g)].map(m => [m[2], Number(m[1])] as const)
      return { pages: r.pageSvgs.size, p1: ys(1), p2: ys(2), sec }
    }
    const top = await build("TOP"), mid = await build("CENTER")
    assert.equal(top.pages, 2)
    const ga = (d: typeof top) => d.p1.find(([t]) => t === "가")![1], da = (d: typeof top) => d.p2.find(([t]) => t === "다")![1]
    // 다음 쪽 첫 줄은 조각 위 + 칸 위 여백 + 저장 vertpos 1000 + 기준선 850 (저장 앞 간격을 버리면 10pt 위)
    const mg = top.sec.match(/<hp:margin [^>]*>/)![0], at = (a: string) => Number(mg.match(new RegExp(`${a}="(\\d+)"`))![1])
    const MT = (at("top") + at("header")) / 100
    const cm = top.sec.slice(top.sec.indexOf("가나다")).match(/<hp:cellMargin [^>]*top="(\d+)"/)!
    assert.ok(da(top) > MT + Number(cm[1]) / 100 + 18.5 - 0.05, `다음 쪽 첫 줄 ${da(top)}`)
    // 가운데 칸: 첫 조각은 내용(41000)이 조각보다 작아 아래로 내려오고, 마지막 조각(내용 그대로 높이)은 같은 자리
    assert.ok(ga(mid) - ga(top) > 1, `첫 조각 가운데 ${ga(mid)} vs ${ga(top)}`)
    assert.ok(Math.abs(da(mid) - da(top)) < 0.05, `마지막 조각 ${da(mid)} vs ${da(top)}`)
  })

  it("세 쪽에 갈라 저장한 세로 가운데 칸은 가운데 조각도 제 틀 안에서 맞춘다", async () => {
    // 한컴 PDF(칸 나눔 표가 쪽을 넘는 633개 문서): 남는 높이가 큰 가운데 조각 161개가 모두 가운데 정렬. 저장 높이를 다 쓴 조각은 틀이 글에 맞게 끝나 그대로다
    const build = async (va: string, height = 200000) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("| 머리 |\n|---|\n| 가나다라마 |"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      let sec = await zip.file(secName)!.async("string")
      const segs = [[0, 1000], [1, 40000], [2, 1000], [3, 40000], [4, 1000]].map(([tp, v]) => `<hp:lineseg textpos="${tp}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000" flags="393216"/>`).join("")
      sec = sec.replace(/(<hp:tbl\b[^>]*?)pageBreak="\w+"/, '$1pageBreak="CELL"')
        .replace(/(<hp:t>가나다라마<\/hp:t><\/hp:run>)/, `$1<hp:linesegarray>${segs}</hp:linesegarray>`)
      const k = sec.indexOf("가나다라마"), j = sec.lastIndexOf("<hp:subList", k)
      sec = sec.slice(0, j) + sec.slice(j).replace(/vertAlign="\w+"/, `vertAlign="${va}"`)
      sec = sec.replace(/(<hp:t>가나다라마<\/hp:t>[\s\S]*?<hp:cellSz width="\d+" height=")\d+/, `$1${height}`)
        .replace(/(<hp:tbl\b[\s\S]*?<hp:sz width="\d+" widthRelTo="\w+" height=")\d+/, "$150000")
      zip.file(secName, sec)
      const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
      const y = (n: number, ch: string) => Number([...r.pageSvgs.get(n)!.matchAll(/<text x="[-\d.]+" y="([-\d.]+)"[^>]*>([^<]+)</g)].find(m => m[2] === ch)![1])
      return { pages: r.pageSvgs.size, ga: y(1, "가"), da: y(2, "다"), ra: y(2, "라") }
    }
    const top = await build("TOP"), mid = await build("CENTER")
    assert.equal(top.pages, 3)
    assert.ok(mid.ga - top.ga > 1, `첫 조각은 가운데 ${mid.ga} vs ${top.ga}`)
    // 본문 65762 에서 표 바깥 아래 여백 1600 과 101 을 뺀 틀에 글 바닥 41000 과 칸 위아래 여백 282: 남는 22779 의 절반
    const shift = (a: number, b: number) => Math.round((a - b) * 10) / 10
    assert.deepEqual([shift(mid.da, top.da), shift(mid.ra, top.ra)], [113.9, 113.9])
    const [topLow, midLow] = [await build("TOP", 1000), await build("CENTER", 1000)]
    assert.deepEqual([shift(midLow.da, topLow.da), shift(midLow.ra, topLow.ra)], [0, 0])
  })
})

describe("render: 맞쪽", () => {
  it("gutterType LEFT_RIGHT 면 짝수 쪽 본문을 오른쪽 여백 − 왼쪽 여백만큼 옮긴다 — 홀수 쪽은 그대로", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("첫쪽\n\n둘째쪽"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="38000" flags="393216"/></hp:linesegarray>`
    const sec = (await zip.file(secName)!.async("string"))
      .replace(/<hp:pagePr ([^>]*)>/, (_m, a) => `<hp:pagePr ${a.replace(/gutterType="[^"]*"/, "")} gutterType="LEFT_RIGHT">`)
      .replace(/<hp:margin ([^>]*)\/>/, (_m, a) => `<hp:margin ${a.replace(/left="\d+"/, 'left="7086"').replace(/right="\d+"/, 'right="14173"')}/>`)
      .replace("첫쪽</hp:t></hp:run>", `첫쪽</hp:t></hp:run>${seg(1000)}`).replace("둘째쪽</hp:t></hp:run>", `둘째쪽</hp:t></hp:run>${seg(0)}`)
    zip.file(secName, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    assert.equal(r.pageSvgs.size, 2)
    assert.ok(!r.pageSvgs.get(1)!.includes("translate(70.87 0)"))
    const p2 = r.pageSvgs.get(2)!
    assert.ok(p2.indexOf('<g transform="translate(70.87 0)">') >= 0 && p2.indexOf('<g transform="translate(70.87 0)">') < p2.indexOf(">둘째쪽<"), "짝수 쪽 본문이 이동 묶음 안")
  })
})

describe("render: 제본 여백", () => {
  it("gutter 는 왼쪽(LEFT_ONLY) 여백에 더하고, 위(TOP_BOTTOM)면 위 여백에 더한다", async () => {
    const at = async (type: string, gutter: number) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      const sec = (await zip.file(secName)!.async("string"))
        .replace(/<hp:pagePr ([^>]*)>/, (_m, a) => `<hp:pagePr ${a.replace(/gutterType="[^"]*"/, "")} gutterType="${type}">`)
        .replace(/<hp:margin ([^>]*)\/>/, (_m, a) => `<hp:margin ${a.replace(/gutter="\d+"/, "")} gutter="${gutter}"/>`)
        .replace("본문</hp:t></hp:run>", `본문</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="40000" flags="393216"/></hp:linesegarray>`)
      zip.file(secName, sec)
      const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      const m = r.svg.match(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>본문</)!
      return [Number(m[1]), Number(m[2])]
    }
    const [x0, y0] = await at("LEFT_ONLY", 0), [x1, y1] = await at("LEFT_ONLY", 500), [x2, y2] = await at("TOP_BOTTOM", 500)
    assert.ok(Math.abs(x1 - x0 - 5) < 0.02 && y1 === y0, `${x0},${y0} → ${x1},${y1}`)
    assert.ok(x2 === x0 && Math.abs(y2 - y0 - 5) < 0.02, `${x0},${y0} → ${x2},${y2}`)
  })
})

describe("render: 구역 순서", () => {
  it("구역은 번호 순으로 그린다 — section10 이 section2 뒤", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("구역0"))
    const sec0 = (await zip.file("Contents/section0.xml")!.async("string")).replace("구역0</hp:t></hp:run>", `구역0</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`)
    zip.file("Contents/section0.xml", sec0)
    for (let i = 1; i <= 10; i++) zip.file(`Contents/section${i}.xml`, sec0.replace("구역0", `구역${i}`))
    // header 구역 수도 맞춘다(한컴은 secCnt 만큼만 연다)
    zip.file("Contents/header.xml", (await zip.file("Contents/header.xml")!.async("string")).replace(/secCnt="\d+"/, 'secCnt="11"'))
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    const order = [...r.pageSvgs].map(([, svg]) => /구역(\d+)/.exec(svg)?.[1])
    assert.deepEqual(order, ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"])
  })
})

describe("render: 저장 vertpos 가 안 되돌아간 쪽 나누기", () => {
  it("쪽 나누기 문단은 vertpos 가 앞 줄보다 커도 쪽 위쪽 절반이면 새 쪽 — 쪽 바닥 근처면 그대로", async () => {
    const pages = async (v2: number) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("첫 문단\n\n둘째"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`
      let sec = await zip.file(secName)!.async("string")
      sec = sec.replace("첫 문단</hp:t></hp:run></hp:p>", `첫 문단</hp:t></hp:run>${seg(0)}</hp:p>`)
        .replace(/<hp:p ([^>]*)>(<hp:run[^>]*><hp:t>둘째<\/hp:t><\/hp:run>)<\/hp:p>/, (_m, a, r) => `<hp:p ${a.replace(/pageBreak="0"/, "")} pageBreak="1">${r}${seg(v2)}</hp:p>`)
      zip.file(secName, sec)
      return (await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))).pageSvgs.size
    }
    assert.equal(await pages(1500), 2)
    assert.equal(await pages(60000), 1)
  })
})

describe("render: 갈린 칸 안의 쪽을 넘는 표", () => {
  it("칸 안 떠 있는 표가 쪽을 넘으면 표를 쪽마다 가르고, 칸의 다음 부분은 그 표가 끝나는 쪽(표 끝보다 위에 저장돼 있으면 그다음 쪽)에 그린다", async () => {
    const seg = (v: number, vs = 1000) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="${vs}" textheight="${vs}" baseline="${Math.round(vs * 0.85)}" spacing="600" horzpos="0" horzsize="40000" flags="393216"/></hp:linesegarray>`
    const cell = (body: string, w: number, h: number, r = 0) => `<hp:tc hasMargin="0"><hp:subList vertAlign="TOP">${body}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
    const tbl = (rows: string[], w: number, h: number) => `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="${rows.length}" colCnt="1"><hp:sz width="${w}" height="${h}"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>${rows.map(r => `<hp:tr>${r}</hp:tr>`).join("")}</hp:tbl>`
    const para = (inner: string, v: number) => `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run>${seg(v)}</hp:p>`
    const render = async (afterV: number) => {
      // 안쪽 표 6행 × 30000 — 쪽 셋에 걸친다(셋째 쪽 표 끝 < 쪽 위 + 60000)
      const inner = tbl(Array.from({ length: 6 }, (_, i) => cell(para(`<hp:t>행${i}</hp:t>`, 0), 40000, 30000, i)), 40000, 180000)
      // 바깥 1칸 틀: 앵커 줄(5000)·채움 줄(60000) 뒤 칸 글이 한컴이 가른 다음 부분(vertpos 가 되돌아감)
      const frame = tbl([cell(para(`${inner}<hp:t>앵커</hp:t>`, 5000) + para("<hp:t>채움</hp:t>", 60000) + para("<hp:t>뒤글</hp:t>", afterV), 42000, 1000)], 42000, 1000)
      const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      zip.file(secName, (await zip.file(secName)!.async("string")).replace(/<hp:t>본문<\/hp:t><\/hp:run>/, `<hp:t>본문</hp:t>${frame}</hp:run>${seg(0)}`))
      const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      const pageOf = (t: string) => [...r.pageSvgs].filter(([, svg]) => svg.includes(`>${t}<`)).map(([n]) => n)
      return { rows: Array.from({ length: 6 }, (_, i) => pageOf(`행${i}`)[0]), after: pageOf("뒤글") }
    }
    const below = await render(58000)
    assert.deepEqual(below.rows, [1, 1, 2, 2, 2, 3]) // 행4 글은 2쪽 바닥에 들고 남는 행 높이가 3쪽 맨 위로 이어진다
    assert.deepEqual(below.after, [3]) // 표 끝(54722) 아래에 저장: 표가 끝나는 쪽
    assert.deepEqual((await render(2000)).after, [4]) // 표 끝보다 위 — 그다음 쪽
  })
})

describe("render: 쪽을 넘는 떠 있는 표 아래 같은 문단 줄", () => {
  it("칸 글로 쪽을 넘는 틀 표 앵커 문단의 쪽 리셋 뒤 줄은 표가 끝나는 쪽 다음부터", async () => {
    const seg = (v: number, tp = 0) => `<hp:lineseg textpos="${tp}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="40000" flags="393216"/>`
    // 1칸 틀(sz 2000) 칸에 한컴이 두 번 가른 칸 글 — 틀은 쪽 셋. 틀 위는 앞 문단 끝(1600)이 아니라 앵커 줄 − sz(2000)
    const cellP = (t: string, v: number) => `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run><hp:linesegarray>${seg(v)}</hp:linesegarray></hp:p>`
    const frame = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="42000" height="2000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/><hp:tr><hp:tc hasMargin="0"><hp:subList vertAlign="TOP">${cellP("틀1", 0)}${cellP("틀2", 78000)}${cellP("틀3", 30000)}${cellP("틀4", 0)}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42000" height="2000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    // 둘째 문단: 앵커 줄은 틀 sz 바닥 아래 4000(앞 문단 줄 2000 + 틀 2000), 뒤 줄(글자 "뒤", 틀 컨트롤 8칸 + "앞" 뒤)은 다음 쪽 리셋 0
    const sec = (await zip.file(secName)!.async("string")).replace(/<hp:t>본문<\/hp:t><\/hp:run>/, `<hp:t>본문</hp:t></hp:run><hp:linesegarray>${seg(0)}</hp:linesegarray>`)
      .replace("</hs:sec>", `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${frame}<hp:t>앞뒤</hp:t></hp:run><hp:linesegarray>${seg(4000)}${seg(0, 9)}</hp:linesegarray></hp:p></hs:sec>`)
    zip.file(secName, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    const pageOf = (t: string) => [...r.pageSvgs].filter(([, svg]) => svg.includes(t)).map(([n]) => n)
    assert.deepEqual([pageOf(">틀1<"), pageOf(">틀3<"), pageOf(">틀4<")], [[1], [2], [3]])
    assert.deepEqual(pageOf(">앞"), [1]) // 앵커 줄(과 틀)은 제 쪽
    assert.deepEqual(pageOf("뒤<"), [4]) // 리셋 줄은 표가 끝나는 쪽(3) 다음 — 종전엔 2쪽(앵커 쪽 + 1)
  })
})

describe("render: 쪽 바닥을 넘친 줄", () => {
  it("넘친 줄 다음 쪽 리셋이 그 줄을 새 쪽 맨 위에 둔 자리면(줄 높이 + 간격) 넘친 줄도 새 쪽 맨 위에 그린다", async () => {
    const render = async (nextV: number) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("영\n\n첫줄\n\n둘줄"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`
      const sec = (await zip.file(secName)!.async("string")).replace("영</hp:t></hp:run>", `영</hp:t></hp:run>${seg(0)}`)
        .replace("첫줄</hp:t></hp:run>", `첫줄</hp:t></hp:run>${seg(90000)}`).replace("둘줄</hp:t></hp:run>", `둘줄</hp:t></hp:run>${seg(nextV)}`)
      zip.file(secName, sec)
      const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      return [...r.pageSvgs].filter(([, svg]) => svg.includes(">첫줄<")).map(([n]) => n)
    }
    assert.deepEqual(await render(1600), [2]) // 둘줄이 1000 + 600 — 첫줄이 새 쪽 맨 위
    assert.deepEqual(await render(0), [1]) // 둘줄이 맨 위면 첫줄은 앞 쪽 바닥 아래(감춘 빈 줄 등)
  })
})

describe("render: 문단 안 같은 vertpos 줄", () => {
  it("문단 안 둘째 줄이 앞 줄과 같은 vertpos(0)에 저장되면 새 쪽이다 — 쪽만 한 인라인 그림 둘을 담은 문단", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("가나"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    const seg = (tp: number) => `<hp:lineseg textpos="${tp}" vertpos="0" vertsize="60000" textheight="60000" baseline="51000" spacing="600" horzpos="0" horzsize="42520" flags="393216"/>`
    zip.file(secName, (await zip.file(secName)!.async("string")).replace("가나</hp:t></hp:run>", `가나</hp:t></hp:run><hp:linesegarray>${seg(0)}${seg(1)}</hp:linesegarray>`))
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    assert.equal(r.pageSvgs.size, 2)
  })

  it("앞 줄이 글자 높이 + 간격으로 제자리에서 끝나는 줄(개체 조종 글자만 든 줄)이면 같은 vertpos 둘째 줄도 같은 쪽이다", async () => {
    // rhwp issue7333 aaaaaa(한컴 2020 PDF 50쪽): 글 앞 사각형 둘의 조종 글자 줄(글 높이 1200, 간격 −1200, 줄 높이 36401)과 인라인 표 줄이
    // 둘 다 7760. 둘째 줄을 새 쪽으로 읽어 표가 다음 쪽으로 가고 쪽마다 한 쪽씩 늘어 59쪽이었다
    const zip = await JSZip.loadAsync(await markdownToHwpx("가나"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    const seg = (tp: number, th: number) => `<hp:lineseg textpos="${tp}" vertpos="7760" vertsize="36401" textheight="${th}" baseline="1020" spacing="-1200" horzpos="0" horzsize="42520" flags="393216"/>`
    zip.file(secName, (await zip.file(secName)!.async("string")).replace("가나</hp:t></hp:run>", `가나</hp:t></hp:run><hp:linesegarray>${seg(0, 1200)}${seg(1, 36401)}</hp:linesegarray>`))
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    assert.equal(r.pageSvgs.size, 1)
  })
})

describe("render: 문서 끝 빈 구역", () => {
  it("글·개체 없는 구역이 문서 끝에 붙으면 찍지 않는다 — 사이에 낀 빈 구역은 찍는다", async () => {
    const build = async (texts: string[]) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
      const sec0 = await zip.file("Contents/section0.xml")!.async("string")
      texts.forEach((t, i) => zip.file(`Contents/section${i}.xml`, sec0.replace("본문</hp:t>", `${t}</hp:t>`)))
      zip.file("Contents/header.xml", (await zip.file("Contents/header.xml")!.async("string")).replace(/secCnt="\d+"/, `secCnt="${texts.length}"`))
      return (await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })).pageSvgs.size
    }
    assert.equal(await build(["본문", "", ""]), 1)
    assert.equal(await build(["본문", "", "끝"]), 3)
  })

  it("바탕쪽을 단 빈 구역은 문서 끝이어도 찍는다(바탕쪽 머리글만 든 쪽)", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
    const sec0 = await zip.file("Contents/section0.xml")!.async("string")
    zip.file("Contents/section1.xml", sec0.replace("본문</hp:t>", "</hp:t>").replace(/(<hp:secPr\b[^>]*>)/, '$1<hp:masterPage idRef="mp0"/>'))
    zip.file("Contents/masterpage0.xml", '<?xml version="1.0" encoding="UTF-8"?><hm:masterPage xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" id="mp0" type="BOTH" pageNumber="0" pageDuplicate="0" pageFront="0"><hp:subList></hp:subList></hm:masterPage>')
    zip.file("Contents/header.xml", (await zip.file("Contents/header.xml")!.async("string")).replace(/secCnt="\d+"/, 'secCnt="2"'))
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    assert.equal(r.pageSvgs.size, 2)
  })
})

describe("render: 쪽을 넘는 표 뒤 문단", () => {
  it("표가 쪽을 넘으면 뒤 문단은 표가 끝나는 쪽에 — 표 끝보다 위에 저장돼 있으면(쪽 나누기 등) 그다음 쪽", async () => {
    const { reflowSection } = await import("../src/render/reflow.js")
    const { parseRenderStyles } = await import("../src/render/head-styles.js")
    const rows = Array.from({ length: 130 }, (_, i) => `| 행${i} | 값 |`).join("\n")
    const src = await JSZip.loadAsync(await markdownToHwpx(`| 머리 | 값 |\n| --- | --- |\n${rows}\n\n뒤문단`))
    const secName = Object.keys(src.files).find(n => /section0\.xml$/.test(n))!
    const secXml = await src.file(secName)!.async("string"), head = await src.file("Contents/header.xml")!.async("string")
    // 표가 세 쪽에 걸친다 — 쪽 리셋 하나만 세면 뒤 문단이 둘째 쪽 표 위에 겹친다. 칸·본문 lineseg 를 채워 한컴 저장본처럼 만든 뒤 뒤 문단 vertpos 를 고친다
    const render = async (lastV: number) => {
      const doc = createXmlParser().parseFromString(secXml, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head), { BODY_W: 48188, BODY_H: 0 })
      const tops = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
      ;(tops[tops.length - 1].getElementsByTagName("hp:lineseg")[0] as unknown as Element).setAttribute("vertpos", String(lastV))
      const zip = await JSZip.loadAsync(await src.generateAsync({ type: "nodebuffer" }))
      zip.file(secName, String(doc))
      const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      const pagesWith = (needle: string) => [...r.pageSvgs].filter(([, svg]) => svg.includes(needle)).map(([n]) => n)
      return { lastRow: pagesWith(">행129<")[0], after: pagesWith(">뒤문단<") }
    }
    const below = await render(65000)
    assert.ok(below.lastRow >= 3, `표가 세 쪽 이상 (${below.lastRow})`)
    assert.deepEqual(below.after, [below.lastRow])
    const top = await render(0)
    assert.deepEqual(top.after, [top.lastRow + 1])
  })
})

describe("render: 캐시가 섞인 문서", () => {
  it("lineseg 없는 문단이 섞여 있으면 그 문단만 흐름 위치에 다시 조판한다(쪽 맨 위에 겹치지 않는다)", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("첫째 문단\n\n둘째 문단"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    let k = 0
    sec = sec.replace(/<\/hp:p>/g, m => (k++ === 0 ? `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray>` : "") + m)
    zip.file(secName, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    const y = (t: string) => Number(r.pageSvgs.get(1)!.match(new RegExp(`y="([\\d.]+)"[^>]*>${t}<`))?.[1])
    assert.ok(y("둘째 문단") > y("첫째 문단"), `${y("첫째 문단")} → ${y("둘째 문단")}`)
  })
})

describe("render: 문서 끝 빈 쪽", () => {
  it("문서 끝 쪽 나누기 빈 문단의 쪽은 앞 쪽이 표로 끝나고 본문 40% 아래까지 내려왔으면 찍지 않고, 그 위에서 끝났거나 글 문단으로 끝났으면 찍는다", async () => {
    const pages = async (lastV: number, table = false) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("본문\n\n끝"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      let sec = await zip.file(secName)!.async("string")
      let k = 0
      // table: 끝 내용 문단이 글 없이 글자처럼 놓은 표 하나(법령 서식)
      if (table) sec = sec.replace("<hp:t>끝</hp:t>", `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="20000" height="1000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="800" textheight="800" baseline="680" spacing="0" horzpos="0" horzsize="19000" flags="393216"/></hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="20000" height="1000"/></hp:tc></hp:tr></hp:tbl>`)
      sec = sec.replace(/<\/hp:p>/g, () => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${k++ === 0 ? 0 : lastV}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`)
      sec = sec.replace("</hs:sec>", `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="1"><hp:run charPrIDRef="0"/><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p></hs:sec>`)
      zip.file(secName, sec)
      return (await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))).pageSvgs.size
    }
    // 본문 65762: 서식 표가 쪽을 채운 법령 서식 다섯 — 한컴 PDF 에 그 쪽 없음
    assert.equal(await pages(60000, true), 1)
    // 쪽 나누기 제목 문단(15000~22508) 뒤 쪽 나누기 빈 문단 — 한컴 PDF 빈 쪽(미주 문서는 그 쪽에 미주)
    assert.equal(await pages(1600), 2)
    assert.equal(await pages(1600, true), 2)
    // 글 문단으로 끝난 쪽은 얼마나 찼든 찍는다(한컴 2024 PDF: rhwp 80250_regulatory_analysis 본문 66%, docs1198 fund-forms 93% 에서 끝난 글 뒤 빈 끝 쪽)
    assert.equal(await pages(60000), 2)
  })
})

describe("render: 문서 끝 빈 쪽 — 쪽을 채운 개체 뒤", () => {
  it("쪽 나누기 없이 줄이 넘쳐 넘어간 빈 끝 문단은 앞 쪽 개체가 본문 안에 들면 그 쪽을 찍고, 본문보다 큰 표 뒤에선 찍지 않는다(본문보다 큰 그림 뒤에선 찍는다)", async () => {
    const pages = async (picH: number, table = false) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      let sec = await zip.file(secName)!.async("string")
      const pic = table
        ? `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="20000" height="${picH}"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="20000" height="${picH}"/></hp:tc></hp:tr></hp:tbl>`
        : `<hp:pic><hp:sz width="20000" height="${picH}"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" binaryItemIDRef="none"/></hp:pic>`
      sec = sec.replace("본문</hp:t>", `본문</hp:t>${pic}`).replace(/<\/hp:p>/, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`)
      sec = sec.replace("</hs:sec>", `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0"><hp:run charPrIDRef="0"/><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p></hs:sec>`)
      zip.file(secName, sec)
      return (await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))).pageSvgs.size
    }
    // 본문 65762: 본문 안에 들지만 빈 문단 줄(간격 600 + 1000)을 더하면 넘치는 그림 뒤 빈 문단 — 빈 둘째 쪽을 찍는다(한컴 PDF: 본문 67918 에 인라인 표 66698)
    assert.equal(await pages(65000), 2)
    // 본문보다 큰 표는 쪽을 넘어 갈리므로 빈 쪽 없이 끝난다(한컴 PDF: 본문 75685 에 76123 서식 표, 1쪽).
    // 본문보다 큰 그림은 그 쪽을 혼자 채워 뒤 빈 문단 쪽을 찍는다(한컴 PDF: 본문 65764 에 187217 그림, 그 뒤 빈 쪽)
    assert.equal(await pages(90000, true), 1)
    assert.equal(await pages(90000), 2)
    assert.equal(await pages(60000), 1) // 빈 문단 줄이 그림 아래에 드는데 새 쪽에 저장됐으면 줄이 넘친 것이 아니다 — 찍지 않는다
  })
})

describe("render: 망가진 조판 캐시", () => {
  it("쪽 나누기 없는 최상위 문단이 잇달아 모두 vertpos 0 이면 캐시를 버리고 다시 조판한다(문단마다 새 쪽 금지)", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("하나\n\n둘\n\n셋\n\n넷\n\n다섯"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace(/<\/hp:p>/g, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`)
    zip.file(secName, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    assert.equal(r.pageSvgs.size, 1)
    const ys = ["하나", "둘", "셋"].map(t => Number(r.pageSvgs.get(1)!.match(new RegExp(`y="([\\d.]+)"[^>]*>${t}<`))?.[1]))
    assert.ok(ys[0] < ys[1] && ys[1] < ys[2], `다시 조판해 차례로 아래 (${ys})`)
  })
})

describe("render: 쪽을 넘는 표", () => {
  it("본문 바닥을 넘는 행부터 다음 쪽에 이어 그리고, 머리 행 반복이면 이어진 쪽 맨 위에 머리 행을 다시 그린다", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => `| 행${i} | 값${i} |`).join("\n")
    const zip = await JSZip.loadAsync(await markdownToHwpx(`| 머리열 | 머리값 |\n| --- | --- |\n${rows}`))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    // 머리 행 반복 + 첫 행 칸 모두 header="1"
    sec = sec.replace(/<hp:tbl ([^>]*)repeatHeader="\d"/, '<hp:tbl $1repeatHeader="1"')
    sec = sec.replace(/<hp:tr>[\s\S]*?<\/hp:tr>/, tr => tr.replace(/(<hp:tc [^>]*)header="0"/g, '$1header="1"'))
    zip.file(secName, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    assert.ok(r.pageSvgs.size >= 2, `60행 표가 ${r.pageSvgs.size}쪽 — 다음 쪽으로 이어져야`)
    const p2 = r.pageSvgs.get(2)!
    assert.ok(/행\d+/.test(p2), "둘째 쪽에 이어진 행")
    assert.ok(p2.includes("머리열"), "둘째 쪽 맨 위에 머리 행 반복")
    const p1Last = Math.max(...[...r.pageSvgs.get(1)!.matchAll(/>행(\d+)</g)].map(m => Number(m[1])))
    const p2First = Math.min(...[...p2.matchAll(/>행(\d+)</g)].map(m => Number(m[1])))
    assert.equal(p2First, p1Last + 1) // 빠진 행 없이 이어진다
  })
})

describe("render: 다단·미주", () => {
  it("단 지역 좌표 다단은 vertpos 리셋마다 다음 단(오른쪽), 쪽 나누기는 새 쪽 — 미주는 본문 끝 뒤 구분선 아래에 그린다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("첫단문단\n\n둘째단문단\n\n새쪽문단"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace(/colCount="1"/, 'colCount="2"').replace(/sameGap="\d+"/, 'sameGap="1000"')
    const ps = [...sec.matchAll(/<hp:p [^>]*>/g)].map(m => m[0])
    const en = `<hp:ctrl><hp:endNote number="1"><hp:subList><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:ctrl><hp:autoNum num="1" numType="ENDNOTE"><hp:autoNumFormat type="DIGIT" suffixChar=")"/></hp:autoNum></hp:ctrl><hp:t> 미주내용</hp:t></hp:run></hp:p></hp:subList></hp:endNote></hp:ctrl>`
    sec = sec.replace("첫단문단</hp:t>", `첫단문단</hp:t>${en}`)
    const iSecond = sec.indexOf("둘째단문단"), iThird = sec.indexOf("새쪽문단")
    const pOpen = (i: number) => sec.lastIndexOf("<hp:p ", i)
    const a = pOpen(iThird); sec = sec.slice(0, a) + sec.slice(a).replace(/^<hp:p /, '<hp:p pageBreak="1" ').replace(/pageBreak="0" /, "")
    const b = pOpen(iSecond); sec = sec.slice(0, b) + sec.slice(b).replace(/^<hp:p /, '<hp:p columnBreak="1" ').replace(/columnBreak="0" /, "")
    assert.ok(ps.length >= 3)
    zip.file(secName, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    const find = (needle: string) => { for (const [n, svg] of r.pageSvgs) { const m = [...svg.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"[^>]*>([^<]*)<\/text>/g)].find(x => x[3].includes(needle)); if (m) return { page: n, x: parseFloat(m[1]), y: parseFloat(m[2]) } } return undefined }
    const a1 = find("첫단문단")!, a2 = find("둘째단문단")!, a3 = find("새쪽문단")!, note = find("미주내용")!
    assert.equal(a2.page, a1.page) // 단 나누기 — 같은 쪽 오른쪽 단
    assert.ok(a2.x > a1.x + 100, `둘째 단 x ${a2.x} 가 첫 단 x ${a1.x} 보다 오른쪽`)
    assert.equal(a3.page, a1.page + 1) // 쪽 나누기 — 남은 단을 건너 새 쪽
    assert.equal(note.page, a3.page) // 미주는 구역 본문 끝 뒤
    assert.ok(note.y > a3.y, "미주는 본문 끝 줄 아래")
  })
})

describe("render: 주석 머리 줄 기준선", () => {
  it("baseline 0 으로 저장된 줄(미주·각주 머리 줄)은 줄 높이의 85% 를 기준선으로 쓴다", () => {
    const p = createXmlParser().parseFromString(`<hp:p xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:run><hp:t>문1)</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="900" textheight="900" baseline="0" spacing="452" horzpos="0" horzsize="20000"/></hp:linesegarray></hp:p>`, "text/xml").documentElement as unknown as Element
    assert.equal(buildPara(p).segs[0].baseline, 765)
  })
})

describe("render: 미주 단 넘김", () => {
  it("미주 줄 vertpos 가 되돌아가면(단을 넘긴 문단을 제 첫 줄 기준으로 다시 센 것) 앞 줄 뒤에 잇고, 단 바닥에 닿으면 다음 단으로", async () => {
    const { endNoteLayout } = await import("../src/render/page-stories.js")
    const seg = (v: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="900" textheight="900" baseline="765" spacing="452" horzpos="0" horzsize="20000"/>`
    const xml = `<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:p><hp:run><hp:secPr><hp:endNotePr><hp:noteLine type="NONE"/><hp:noteSpacing betweenNotes="0" belowLine="0" aboveLine="0"/></hp:endNotePr></hp:secPr><hp:ctrl><hp:colPr colCount="2" sameGap="1000"/></hp:ctrl><hp:ctrl><hp:endNote><hp:subList><hp:p><hp:run><hp:t>미주</hp:t></hp:run><hp:linesegarray>${seg(0)}${seg(1352)}${seg(0)}${seg(1352)}</hp:linesegarray></hp:p></hp:subList></hp:endNote></hp:ctrl><hp:t>본문</hp:t></hp:run><hp:linesegarray>${seg(0)}</hp:linesegarray></hp:p></hs:sec>`
    const root = createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
    const body = root.getElementsByTagName("hp:p")[0] as unknown as Element
    const out = endNoteLayout(root, new Map([[body, [0]]]), { ML: 0, MT: 0, BODY_W: 41000, BODY_H: 60000 })!
    const segs = Array.from(out.paras[0].p.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => [Number(s.getAttribute("vertpos")), Number(s.getAttribute("horzpos"))])
    // 본문 줄(900) 아래 0·1352 → 900·2252, 되돌아간 0 은 앞 줄 끝(+간격 452) 3604 에 잇는다
    assert.deepEqual(segs, [[900, 0], [2252, 0], [3604, 0], [4956, 0]])
    // 단 바닥에 닿으면 넘긴다 — 본문 높이 4000 이면 되돌아간 줄(3604 + 900 > 4000)부터 오른쪽 단(단 폭 20000 + 간격 1000) 맨 위
    const root2 = createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
    const body2 = root2.getElementsByTagName("hp:p")[0] as unknown as Element
    const out2 = endNoteLayout(root2, new Map([[body2, [0]]]), { ML: 0, MT: 0, BODY_W: 41000, BODY_H: 4000 })!
    const segs2 = Array.from(out2.paras[0].p.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => [Number(s.getAttribute("vertpos")), Number(s.getAttribute("horzpos"))])
    assert.deepEqual(segs2, [[900, 0], [2252, 0], [0, 21000], [1352, 21000]])
  })

  it("1단으로 시작해 2단으로 바뀐 구역의 미주는 구역 끝의 단(2단)으로 흐른다", async () => {
    const { endNoteLayout } = await import("../src/render/page-stories.js")
    const seg = (v: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="900" textheight="900" baseline="765" spacing="452" horzpos="0" horzsize="20000"/>`
    const xml = `<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:p><hp:run><hp:secPr><hp:endNotePr><hp:noteLine type="NONE"/><hp:noteSpacing betweenNotes="0" belowLine="0" aboveLine="0"/></hp:endNotePr></hp:secPr><hp:ctrl><hp:colPr colCount="1"/></hp:ctrl><hp:t>머리</hp:t></hp:run><hp:linesegarray>${seg(0)}</hp:linesegarray></hp:p><hp:p><hp:run><hp:ctrl><hp:colPr colCount="2" sameGap="1000"/></hp:ctrl><hp:ctrl><hp:endNote><hp:subList><hp:p><hp:run><hp:t>미주</hp:t></hp:run><hp:linesegarray>${seg(0)}${seg(1352)}</hp:linesegarray></hp:p></hp:subList></hp:endNote></hp:ctrl><hp:t>본문</hp:t></hp:run><hp:linesegarray>${seg(1352)}</hp:linesegarray></hp:p></hs:sec>`
    const root = createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
    const ps = Array.from(root.getElementsByTagName("hp:p") as unknown as Element[]).filter(p => p.parentNode === root)
    const out = endNoteLayout(root, new Map([[ps[0], [0]], [ps[1], [0]]]), { ML: 0, MT: 0, BODY_W: 41000, BODY_H: 3500 })!
    const segs = Array.from(out.paras[0].p.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => [Number(s.getAttribute("vertpos")), Number(s.getAttribute("horzpos"))])
    // 본문 끝 2252 아래 첫 줄 2252, 둘째 줄(3604 + 900 > 3500)은 같은 쪽 오른쪽 단 맨 위 — 첫 단 정의(1단)를 따르면 다음 쪽
    assert.deepEqual(segs, [[2252, 0], [0, 21000]])
    assert.equal(out.pageCount, 1)
  })
})

describe("render: 페이지 분할 — vertpos 동일(0) 문단 연속", () => {
  it("페이지 전체가 개체 하나인 문단(v0)이 연속되면 각각 새 페이지다 (의사일정 겹침)", async () => {
    // 한컴 저장본 패턴 합성: 최상위 문단 3개, 각각 lineseg vertpos=0 (페이지 로컬 리셋).
    // strict 역행(v < prevV)만 보면 0→0이 안 걸려 뒤 페이지들이 전부 겹친다.
    const base = await markdownToHwpx("페이지 분할 테스트")
    const zip = await JSZip.loadAsync(base)
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    // 줄 높이는 쪽을 채우는 개체 몫(60000) — 작은 줄이 모두 0 이면 망가진 캐시로 보고 다시 조판한다(아래 '망가진 조판 캐시')
    const seg = `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="60000"` +
      ` textheight="60000" baseline="51000" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`
    const para = (t: string) =>
      `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>${seg}</hp:p>`
    sec = sec.replace(/<\/hs:sec>|<\/hp:sec>/, m => `${para("첫페이지")}${para("둘째페이지")}${para("셋째페이지")}${m}`)
    zip.file(secName, sec)
    const buf = await zip.generateAsync({ type: "nodebuffer" })
    const r = await renderHwpxToSvg(new Uint8Array(buf)) // 캐시 있음 — Tier-1 경로
    const pages = [...r.svg.matchAll(/data-page="(\d+)"/g)].map(m => +m[1])
    const nPages = pages.length ? Math.max(...pages) + 1 : 1
    assert.ok(nPages >= 3, `v0 연속 문단이 페이지로 갈라지지 않음 (pages=${nPages})`)
  })
})
