/**
 * 렌더 쪽 수: 문서 끝 쪽과 쌓인 떠 있는 표 뒤 문단 (rhwp 표본 한컴 PDF 대조).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { renderHwpxPages } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import JSZip from "jszip"

/** 본문 65762·폭 49606 쪽(markdownToHwpx 기본)의 구역 0 첫 문단 뒤에 문단 XML 을 붙이고 첫 문단 줄을 vertpos 0 에 둔다 */
async function docWith(after: string, sections: string[] = []): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
  const sec0 = await zip.file("Contents/section0.xml")!.async("string")
  const first = sec0.replace(/<\/hp:p>/, `${seg(0)}</hp:p>`).replace("</hs:sec>", `${after}</hs:sec>`)
  zip.file("Contents/section0.xml", first)
  sections.forEach((s, i) => zip.file(`Contents/section${i + 1}.xml`, s))
  // header 구역 수도 맞춘다(한컴은 secCnt 만큼만 연다)
  if (sections.length) zip.file("Contents/header.xml", (await zip.file("Contents/header.xml")!.async("string")).replace(/secCnt="\d+"/, `secCnt="${sections.length + 1}"`))
  return new Uint8Array(await zip.generateAsync({ type: "nodebuffer" }))
}

const seg = (v: number, vs = 1000) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="${vs}" textheight="${vs}" baseline="${Math.round(vs * 0.85)}" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray>`
const para = (v: number, text = "", attrs = "", inner = "") =>
  `<hp:p paraPrIDRef="0" styleIDRef="0" ${attrs}><hp:run charPrIDRef="0">${inner}${text ? `<hp:t>${text}</hp:t>` : ""}</hp:run>${seg(v)}</hp:p>`

describe("render: 문서 끝 쪽 나누기 빈 문단", () => {
  it("끝 쪽 내용 뒤에 빈 문단이 있고 그 뒤에 쪽 나누기 빈 문단이 오면 앞 쪽 내용이 40% 를 넘어도 빈 끝 쪽을 찍는다", async () => {
    // rhwp issue8688 심결 보고서·issue8480 한컴 PDF: 끝 쪽 목차(본문 80%) 아래 빈 문단, 그 뒤 쪽 나누기 빈 문단 → 쪽 번호만 든 빈 끝 쪽
    const withBlank = await renderHwpxPages(await docWith(para(60000, "끝") + para(61600) + para(0, "", `pageBreak="1"`)))
    assert.equal(withBlank.pageSvgs.size, 2)
    // 빈 문단 없이 표 바로 뒤 쪽 나누기 빈 문단은 종전대로(앞 쪽이 40% 를 넘게 찼으면 찍지 않는다: 법령 서식)
    const tbl = `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="20000" height="1000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t></hp:run>${seg(0, 800)}</hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="20000" height="1000"/></hp:tc></hp:tr></hp:tbl>`
    const direct = await renderHwpxPages(await docWith(para(60000, "", "", tbl) + para(0, "", `pageBreak="1"`)))
    assert.equal(direct.pageSvgs.size, 1)
    // 글 문단 바로 뒤 쪽 나누기 빈 문단은 빈 문단이 사이에 없어도 찍는다(rhwp 80250_regulatory_analysis·docs1198 fund-forms 한컴 2024 PDF)
    const text = await renderHwpxPages(await docWith(para(60000, "끝") + para(0, "", `pageBreak="1"`)))
    assert.equal(text.pageSvgs.size, 2)
  })
})

describe("render: 문서 끝 빈 구역", () => {
  it("머리말 컨트롤이 든 빈 구역은 문서 끝이어도 찍는다", async () => {
    // rhwp issue10045 caption_numbering 한컴 2020 PDF 3쪽: 끝 구역은 쪽 감추기·머리말 컨트롤만 든 쪽 나누기 빈 문단, 빈 셋째 쪽을 찍는다
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
    const sec0 = await zip.file("Contents/section0.xml")!.async("string")
    const header = `<hp:ctrl><hp:header id="0" applyPageType="BOTH"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP"><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>머리말</hp:t></hp:run></hp:p></hp:subList></hp:header></hp:ctrl>`
    const pages = async (inner: string) => {
      const doc = await docWith("", [sec0.replace("<hp:t>본문</hp:t>", inner)])
      return (await renderHwpxPages(doc, { reflow: true })).pageSvgs.size
    }
    assert.equal(await pages(header), 2)
    // 글·컨트롤 없는 빈 구역은 종전대로 찍지 않는다
    assert.equal(await pages("<hp:t></hp:t>"), 1)
  })
})

describe("render: 쪽 테두리·배경 보이기", () => {
  it("구역 visibility 의 첫 쪽만 보이기·첫 쪽 감추기와 쪽 감추기(pageHiding hideBorder·hideFill)를 따른다", async () => {
    // rhwp issue10071 coanchored_float_order 한컴 2020 PDF: fill="SHOW_FIRST" 구역의 남색 쪽 배경은 1쪽에만, 쪽 감추기 쪽은 배경 없음
    const pages = async (border: string, fill: string) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
      let sec = await zip.file("Contents/section0.xml")!.async("string")
      sec = sec.replace(/border="SHOW_ALL" fill="SHOW_ALL"/, `border="${border}" fill="${fill}"`)
        .replace("</hp:secPr>", `<hp:pageBorderFill type="BOTH" borderFillIDRef="9" textBorder="CONTENT" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1984" right="1984" top="5669" bottom="1984"/></hp:pageBorderFill></hp:secPr>`)
        .replace(/<\/hp:p>/, `${seg(0)}</hp:p>`)
        .replace("</hs:sec>", para(0, "둘째", `pageBreak="1"`) + para(0, "셋째", `pageBreak="1"`, `<hp:ctrl><hp:pageHiding hideHeader="0" hideFooter="0" hideMasterPage="0" hideBorder="1" hideFill="1" hidePageNum="0"/></hp:ctrl>`) + "</hs:sec>")
      zip.file("Contents/section0.xml", sec)
      let head = await zip.file("Contents/header.xml")!.async("string")
      const edge = (k: string) => `<hh:${k} type="SOLID" width="0.12 mm" color="#000000"/>`
      head = head.replace(/<hh:borderFills itemCnt="(\d+)">/, (_m, n) => `<hh:borderFills itemCnt="${Number(n) + 1}"><hh:borderFill id="9" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">${edge("leftBorder")}${edge("rightBorder")}${edge("topBorder")}${edge("bottomBorder")}<hc:fillBrush xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"><hc:winBrush faceColor="#203864" hatchColor="#000000" alpha="0"/></hc:fillBrush></hh:borderFill>`)
      zip.file("Contents/header.xml", head)
      const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      return [...r.pageSvgs.values()].map(svg => `${/fill="#203864"/i.test(svg) ? "F" : "-"}${svg.includes(`x1="19.67" y1="56.69" x2="575.61" y2="56.69"`) ? "B" : "-"}`)
    }
    assert.deepEqual(await pages("SHOW_ALL", "SHOW_ALL"), ["FB", "FB", "--"])
    assert.deepEqual(await pages("HIDE_FIRST", "SHOW_FIRST"), ["F-", "-B", "--"])
  })
})

/** 한 칸 열 표, 행마다 칸 저장 높이 rowHs[r]·칸 글 줄 수 lines[r](줄 1600 간격), 문단 기준 위아래 배치. sz 높이는 declared(없으면 행 합) */
const floatTable = (id: string, rowHs: number[], opts: { lines?: number[]; declared?: number; vertOffset?: number; caption?: string; captionSide?: string; captionLine?: number; pageBreak?: string } = {}) => {
  const tr = rowHs.map((h, r) => {
    const segs = Array.from({ length: opts.lines?.[r] ?? 1 }, (_, k) => `<hp:lineseg textpos="${k * 4}" vertpos="${k * 1600}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="38980" flags="393216"/>`).join("")
    return `<hp:tr><hp:tc borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP"><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${id}행${r}</hp:t></hp:run><hp:linesegarray>${segs}</hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="40000" height="${h}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr>`
  }).join("")
  return `<hp:tbl id="${id}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="${opts.pageBreak ?? "CELL"}" repeatHeader="0" rowCnt="${rowHs.length}" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
    `<hp:sz width="40000" widthRelTo="ABSOLUTE" height="${opts.declared ?? rowHs.reduce((a, b) => a + b, 0)}" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="${opts.vertOffset ?? 0}" horzOffset="0"/>` +
    `<hp:outMargin left="141" right="141" top="141" bottom="141"/>` +
    (opts.caption ? `<hp:caption side="${opts.captionSide ?? "TOP"}" fullSz="0" width="40000" gap="1500" lastWidth="40000"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP"><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${opts.caption}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="${opts.captionLine ?? 1000}" textheight="${opts.captionLine ?? 1000}" baseline="850" spacing="600" horzpos="0" horzsize="40000" flags="393216"/></hp:linesegarray></hp:p></hp:subList></hp:caption>` : "") +
    `<hp:inMargin left="510" right="510" top="141" bottom="141"/>${tr}</hp:tbl>`
}

describe("render: 한 문단에 쌓인 떠 있는 표 뒤 문단", () => {
  it("앞 표가 앵커 쪽을 넘어 이어지면 다음 쪽 맨 위로 간 뒤 표가 있어도 뒤 문단은 앵커 쪽에 남지 않는다", async () => {
    // rhwp issue10071 coanchored_float_order 한컴 2020 PDF 5쪽: 한 문단의 쪽을 넘는 표 셋(2·3·4쪽) 뒤 빈 문단들과 "제2장" 표가 5쪽.
    // 앵커 쪽은 첫 표가 맨 위부터 채워 뒤 문단이 들 자리가 없다(앵커 쪽에 두면 첫 표 위에 겹쳤다)
    const doc = await docWith(para(2000, "", "", floatTable("A", Array(10).fill(10000)) + floatTable("B", Array(4).fill(10000))) + para(3900, "뒤문단"))
    const r = await renderHwpxPages(doc)
    const pagesWith = (t: string) => [...r.pageSvgs].filter(([, svg]) => svg.includes(`>${t}<`)).map(([n]) => n)
    const lastB = Math.max(...pagesWith("B행3"))
    assert.ok(lastB >= 3, `B 표 끝 쪽 ${lastB}`)
    assert.deepEqual(pagesWith("뒤문단"), [lastB + 1])
  })
})

describe("render: 저장 첫 쪽 몫이 본문 바닥에서 끝나는 표", () => {
  it("저장 표 높이가 본문 바닥 근처에서 끝나고 바닥에 걸린 행이 칸 저장 높이를 넘어 자랐으면 아래 여백에 두지 않고 가른다", async () => {
    // rhwp issue8480 prism 한컴 2024 PDF 93·94쪽: 2956 에 앵커한 25행 표 저장 54771 = 본문 57828 − 2956 − 101, 끝 행 저장 1366 이 1866 으로 자랐다.
    // 아래 여백까지 한 쪽에 그리면 끝 두 행이 꼬리말에 겹치고 쪽이 하나 모자랐다
    const rows = [...Array(22).fill(2752), 1366]
    const pages = async (lastLines: number) => {
      const doc = await docWith(para(2600, "", "", floatTable("T", rows, { declared: 65762 - 2600 - 2956 - 141 - 101, vertOffset: 2956, lines: [...Array(22).fill(1), lastLines] })))
      const r = await renderHwpxPages(doc)
      return [...r.pageSvgs].filter(([, svg]) => svg.includes(">T행22<")).map(([n]) => n)
    }
    assert.deepEqual(await pages(2), [2])
    // 자란 행이 없으면 종전대로 아래 여백 안에 둔다(rhwp issue5941 native-neartop-reset 한컴 2020 PDF 46쪽)
    assert.deepEqual(await pages(1), [1])
  })

  it("자란 행이 없어도 저장 몫 뒤에서 시작하는 행이 둘 이상이면 아래 여백에 두지 않고 가른다", async () => {
    // rhwp issue9833 농업 직업교육 보고서 한컴 2020 PDF 425·426쪽: 3123 의 42행 표 저장 52578 = 본문 55844 − 3123 − 143, 잰 높이 65543.
    // 아래 여백(14172)까지 한 쪽에 그려 끝 여덟 행이 뒤 문단 위에 겹치고 쪽이 하나 모자랐다
    const pages = async (n: number, declared = 65762 - 2000 - 141 - 101) => {
      const doc = await docWith(para(2000, "", "", floatTable("T", Array(n).fill(1500), { declared })))
      const r = await renderHwpxPages(doc)
      return [...r.pageSvgs].filter(([, svg]) => svg.includes(`>T행${n - 1}<`)).map(([n]) => n)
    }
    assert.deepEqual(await pages(45), [2])
    // 저장 몫 뒤 행이 하나뿐이면 아래 여백 안에 둔다(issue5941: 둘째 행 안에서 끝나는 몫이 그 행 칸 줄을 품는다(2200), 셋째 행까지 그 쪽)
    // 몫이 43행 위 63000 에서 1400 들어가 칸 줄(1000 + 칸 여백 282)을 품는다 — 몫 뒤에서 시작하는 행은 44행 하나
    assert.deepEqual(await pages(44, 63000 + 1400), [1])
    // 몫이 행 안 520 에서 끝나 칸 줄을 못 품으면 그 행 위에서 갈렸다 — 그 행부터 둘이라 가른다(rhwp issue8842 hpv 한컴 2020 PDF 61·62쪽: 14행까지 + 493)
    assert.deepEqual(await pages(44), [2])
  })
})

describe("render: 제 문단의 쪽을 넘는 떠 있는 표가 덮는 앵커 줄", () => {
  it("문단 위에서 시작해 쪽을 넘는 위아래 배치 표가 앵커 줄 자리를 덮으면 앵커 줄은 표가 끝난 뒤(표 끝 아래에 안 들면 다음 쪽 맨 위)", async () => {
    // rhwp issue9833 농업 직업교육 보고서 한컴 2020 PDF 275~280쪽: 문단 위의 두 쪽 표·그 아래 쌓인 두 쪽 표 뒤, vertpos 0 에 저장된 앵커 줄의
    // 글자처럼 놓은 표(줄 높이 55516)가 279쪽 맨 위. 앵커 쪽에 두면 첫 표 위에 겹치고 쪽이 하나 모자랐다
    const tall = `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="50000" textheight="50000" baseline="42500" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray>`
    const anchor = `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${floatTable("A", Array(10).fill(10000))}<hp:t>앵커줄</hp:t></hp:run>${tall}</hp:p>`
    const r = await renderHwpxPages(await docWith(para(2000, "앞문단") + anchor + para(0, "뒤문단")))
    const pagesWith = (t: string) => [...r.pageSvgs].filter(([, svg]) => svg.includes(`>${t}<`)).map(([n]) => n)
    assert.deepEqual(pagesWith("A행0"), [2])
    assert.deepEqual(pagesWith("A행9"), [3])
    assert.deepEqual(pagesWith("앵커줄"), [4])
    assert.deepEqual(pagesWith("뒤문단"), [5])
  })
})

describe("render: 쌓여 다음 쪽 맨 위로 간 위 캡션 표", () => {
  it("캡션 아래에서 시작하는 표도 쪽 맨 위 표다 — 표째 다음 쪽으로 다시 넘기지 않는다", async () => {
    // rhwp issue9833 농업 직업교육 보고서 한컴 2020 PDF 277쪽: 쪽을 넘는 표 아래 쌓여 277쪽 맨 위로 간 위 캡션 44행 표가 캡션 아래에서 바로 시작.
    // 캡션 높이만큼 쪽 위에서 내려간 표를 쪽 중간 표로 보아 다음 쪽으로 또 넘겨 277쪽에 캡션만 남고 뒤 표와 겹쳤다
    const anchor = `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${floatTable("A", Array(8).fill(10000))}${floatTable("B", Array(9).fill(10000), { caption: "B캡션" })}</hp:run>${seg(2000)}</hp:p>`
    const r = await renderHwpxPages(await docWith(anchor))
    const pagesWith = (t: string) => [...r.pageSvgs].filter(([, svg]) => svg.includes(`>${t}<`)).map(([n]) => n)
    assert.deepEqual(pagesWith("A행7"), [2])
    assert.deepEqual(pagesWith("B캡션"), [3])
    assert.deepEqual(pagesWith("B행0"), [3])
  })
})

describe("render: 캡션 표에 밀린 글 없는 문단 줄", () => {
  it("줄이 바깥 위 + 위 캡션(줄 + 간격) + 표 + 바깥 아래만큼 밀려 저장됐으면 표는 줄 위(문단 위)에 그린다", async () => {
    // rhwp issue9833 농업 직업교육 보고서 한컴 2020 PDF 291쪽: 쪽 나누기 빈 문단 줄 37636 = 바깥 위 141 + 위 캡션 3100 + 표 34254 + 바깥 아래 141,
    // 표는 쪽 맨 위. 캡션 몫을 빼고 보면 줄 아래에 표를 그려 다음 쪽으로 넘쳤고 그 뒤 쪽이 하나씩 밀렸다
    const t = floatTable("T", [10000, 10000, 10000], { caption: "T캡션" })
    const anchor = `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="1"><hp:run charPrIDRef="0">${t}</hp:run>${seg(141 + 2500 + 30000 + 141)}</hp:p>`
    const r = await renderHwpxPages(await docWith(anchor + para(33400, "뒤문단")))
    const yOf = (svg: string, t: string) => Number(new RegExp(`y="([\\d.]+)"[^>]*>${t}<`).exec(svg)?.[1])
    const p2 = r.pageSvgs.get(2)!
    assert.equal(r.pageSvgs.size, 2)
    // 본문 위 113.39pt(위 여백 8504 + 머리말 2835) + 바깥 위 1.41pt + 캡션 기준선
    assert.ok(yOf(p2, "T캡션") < 130, `캡션 y=${yOf(p2, "T캡션")}`)
    assert.ok(yOf(p2, "뒤문단") > yOf(p2, "T행2"), "뒤 문단은 표 아래")
  })

  it("아래 캡션 몫까지 밀려 저장된 줄도 표는 앞 문단 바로 아래, 뒤 문단은 캡션 아래다", async () => {
    // rhwp issue9817 성남 교통계획 한컴 2020 PDF 9쪽: 빈 문단 줄 65916 = 앞 문단 끝 42480 + 문단 기준 아래 225 + 바깥 위 141 + 표 21079 + 아래 캡션 1850 +
    // 바깥 아래 141. 표를 줄 아래에 그려 다음 쪽으로 넘쳤다. 캡션 몫을 더하지 않은 줄(제자리 줄)은 종전처럼 줄 아래에 그린다
    const t = floatTable("T", [8000, 8000], { caption: "T캡션", captionSide: "BOTTOM", vertOffset: 225 })
    const at = async (line: number) => {
      const anchor = `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${t}</hp:run>${seg(line)}</hp:p>`
      const r = await renderHwpxPages(await docWith(para(30000, "앞문단") + anchor + para(line + 1600, "뒤문단")))
      const svg = r.pageSvgs.get(1)!
      const yOf = (s: string) => Number(new RegExp(`y="([\\d.]+)"[^>]*>${s}<`).exec(svg)?.[1])
      return ["앞문단", "T행0", "T행1", "T캡션", "뒤문단"].map(yOf)
    }
    const line = 31600 + 225 + 141 + 16000 + 2500 + 141
    const [prev, r0, r1, cap, next] = await at(line)
    assert.ok(r0 - prev > 10 && r0 - prev < 30, `앞 문단 ${prev} 표 첫 행 ${r0}`)
    assert.ok(cap > r1 && next > cap, `둘째 행 ${r1} 캡션 ${cap} 뒤 문단 ${next}`)
  })

  it("쪽 계산도 표를 줄 위(문단 위)에 둔다 — 캡션 몫만큼 내려 놓으면 아래 여백까지 넘어 표가 다음 쪽으로 이어진다고 보았다", async () => {
    // 캡션 7500(줄 6000 + 간격 1500) 표 57900 은 쪽 맨 위에서 본문에 들고, 캡션 몫만큼 내려 놓으면 아래 여백(7087)까지 넘는다. 쪽 계산이 그렇게 보면
    // 뒤 쪽의 첫 문단(되감긴 줄)을 표 끝 다음 쪽(4쪽)으로 보냈다
    const t = floatTable("T", [19300, 19300, 19300], { caption: "T캡션", captionLine: 6000 })
    const anchor = `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="1"><hp:run charPrIDRef="0">${t}</hp:run>${seg(141 + 7500 + 57900 + 141)}</hp:p>`
    const r = await renderHwpxPages(await docWith(anchor + para(0, "뒤문단")))
    assert.deepEqual([...r.pageSvgs].filter(([, svg]) => svg.includes(">뒤문단<")).map(([n]) => n), [3])
  })
})

describe("render: 구역 첫 빈 문단과 같은 vertpos 0 에 저장된 다음 문단", () => {
  it("앞 문단이 개체 없는 빈 줄이고 둘을 이어도 본문에 들면 같은 쪽이다", async () => {
    // rhwp stored-nested-content-flow 합성 입력 22개 한컴 2020 PDF 1쪽: 구역 정의만 든 빈 첫 문단과 다음 문단이 모두 vertpos 0. 새 쪽으로 읽어 빈 1쪽이 생겼다
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
    const sec0 = await zip.file("Contents/section0.xml")!.async("string")
    const pages = async (vs: number) => {
      const sec = sec0.replace("<hp:t>본문</hp:t>", "<hp:t></hp:t>").replace(/<\/hp:p>/, `${seg(0)}</hp:p>`)
        .replace("</hs:sec>", `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>둘째</hp:t></hp:run>${seg(0, vs)}</hp:p></hs:sec>`)
      zip.file("Contents/section0.xml", sec)
      const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      return [...r.pageSvgs].filter(([, svg]) => svg.includes(">둘째<")).map(([n]) => n)
    }
    assert.deepEqual(await pages(12000), [1])
    // 다음 줄이 앞 줄 뒤에 안 들면(쪽을 채우는 줄) 종전대로 새 쪽
    assert.deepEqual(await pages(65000), [2])
  })
})

describe("render: 본문 바닥을 넘는 문단 기준 그림", () => {
  it("본문 바닥을 넘는 그림(위 캡션 포함)은 다음 쪽 맨 위, 앵커 쪽 뒤 문단은 그 쪽에 남는다", async () => {
    // rhwp issue9698 top_caption_picture_next_page 한컴 2020 PDF 3·4쪽: 43560 에 앵커한 위 캡션 그림(25380 + 캡션 1100 + 간격 850)이 3쪽 바닥을 넘어
    // 4쪽 맨 위, 다음 쪽 첫 문단 저장 줄 27330 = 그림 몫. 앵커 쪽에 그려 그림이 용지 밖으로 잘리고 뒤 문단 "7) [싱가폴]" 을 덮었다
    const pic = `<hp:pic id="1" zOrder="1" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES"><hp:sz width="40000" widthRelTo="ABSOLUTE" height="25380" heightRelTo="ABSOLUTE"/>` +
      `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
      `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:caption side="TOP" fullSz="0" width="8504" gap="850" lastWidth="40000"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP"><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>그림캡션</hp:t></hp:run>` +
      `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1100" textheight="1100" baseline="935" spacing="552" horzpos="0" horzsize="40000" flags="393216"/></hp:linesegarray></hp:p></hp:subList></hp:caption>` +
      `<hc:img xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" binaryItemIDRef="none"/></hp:pic>`
    const pages = async (nextV: number) => {
      const r = await renderHwpxPages(await docWith(para(38400, "앞") + para(40000, "", "", pic) + para(41600, "같은쪽") + para(nextV, "다음쪽")))
      const where = (t: string) => [...r.pageSvgs].filter(([, svg]) => svg.includes(`>${t}<`)).map(([n]) => n)
      return { cap: where("그림캡션"), same: where("같은쪽"), next: where("다음쪽") }
    }
    assert.deepEqual(await pages(27330), { cap: [2], same: [1], next: [2] })
    // 다음 쪽 첫 문단이 어디에 저장됐든 같다
    assert.deepEqual((await pages(1000)).cap, [2])
  })

  it("바로 뒤 문단이 쪽 나누기 문단이면 그림만 다음 쪽 맨 위, 쪽 나누기 문단은 그다음 쪽", async () => {
    // rhwp issue5941 native-neartop-reset 한컴 2020 PDF 128~130쪽: 54834 에 앵커한 그림 32374(아래 캡션)가 본문 71150 을 넘어 129쪽에 혼자,
    // 뒤 쪽 나누기 문단 "○ 꿀벌 및 장수말벌…" 은 130쪽. 앵커 쪽 바닥에 그려 용지 밖으로 나가고 쪽이 하나 모자랐다
    const pic = `<hp:pic id="1" zOrder="1" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES"><hp:sz width="40000" widthRelTo="ABSOLUTE" height="30000" heightRelTo="ABSOLUTE"/>` +
      `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
      `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" binaryItemIDRef="p"/></hp:pic>`
    const pages = async (picV: number, front = 38400) => {
      const r = await renderHwpxPages(await docWith(para(front, "앞") + para(picV, "", "", pic) + para(500, "다음장", `pageBreak="1"`)))
      const img = r.scene.regions.find(g => g.type === "image" && g.sourceId === "p")
      return [img?.page, [...r.pageSvgs].filter(([, svg]) => svg.includes(">다음장<")).map(([n]) => n)]
    }
    assert.deepEqual(await pages(40000), [2, [3]])
    // 줄이 그림에 밀려 문단 위보다 아래에 저장됐으면(문단 위 30000, 줄 60000) 줄이 아니라 문단 위에서 잰다: 그림 바닥 60000 은 앵커 쪽에 든다
    assert.deepEqual(await pages(60000, 28400), [1, [2]])
  })
})

describe("render: 본문 바닥을 넘는 그림이 잇달 때", () => {
  // rhwp issue8842 hpv_cohort_final_report 한컴 2020 PDF 159~168쪽: 쪽 바닥에 앵커한 원고 그림(한 쪽 크기)이 잇달아 다음 쪽 맨 위로 넘어간다.
  // 앵커 쪽 바닥에 그려 그림이 용지 밖으로 잘리고 원고 쪽이 겹쳤다
  const pic = (id: string, h: number) => `<hp:pic id="${id}" zOrder="1" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES"><hp:sz width="40000" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" binaryItemIDRef="${id}"/></hp:pic>`
  const placed = async (body: string, ids: string[], texts: string[]) => {
    const r = await renderHwpxPages(await docWith(body))
    return [...ids.map(id => r.scene.regions.find(g => g.type === "image" && g.sourceId === id)?.page),
      ...texts.map(t => [...r.pageSvgs].filter(([, svg]) => svg.includes(`>${t}<`)).map(([n]) => n))]
  }

  it("앞 그림이 다음 쪽을 차지했으면 뒤 그림은 그다음 쪽 맨 위, 그 쪽 첫 빈 문단은 앞 쪽 바닥에 겹친 줄이 아니다", async () => {
    // 한 쪽 바닥(61541·65381)에 앵커한 그림 둘(62678·63443)이 차례로 다음 두 쪽 맨 위, 두 번째 되감긴 줄 63443 = 둘째 그림 몫.
    // 그다음 쪽 첫 빈 문단 60135 는 앞 쪽 바닥을 넘친 줄(65363) 뒤라도 그 쪽 그림(60135) 몫 자리라 새 쪽이다
    // 1쪽: A(60000 앵커, 52000) · B(61600 앵커, 50000) / 2쪽: A 아래 52000, 53600 에 C(45000) / 3쪽: B 아래 50000, 바닥 넘친 65000 / 4쪽: C 아래 빈 45000, 46600
    assert.deepEqual(await placed(para(58400, "앞") + para(60000, "", "", pic("A", 52000)) + para(61600, "", "", pic("B", 50000)) +
      para(52000, "둘째쪽") + para(53600, "", "", pic("C", 45000)) + para(50000, "셋째쪽") + para(65000) + para(45000) + para(46600, "넷째쪽"),
      ["A", "B", "C"], ["둘째쪽", "셋째쪽", "넷째쪽"]), [2, 3, 4, [2], [3], [4]])
  })

  it("세로 오프셋을 둔 그림도 다음 쪽 첫 문단이 그림 높이 자리면 다음 쪽 맨 위", async () => {
    // 63120 에 세로 오프셋 2250 으로 앵커한 그림 57445, 다음 쪽 첫 문단 57445(오프셋 없이 그림 높이)
    const off = pic("E", 40000).replace(`vertOffset="0"`, `vertOffset="2250"`)
    assert.deepEqual(await placed(para(58400, "앞") + para(60000, "", "", off) + para(40000, "둘째쪽"), ["E"], ["둘째쪽"]), [2, [2]])
  })

  it("쪽 첫 문단에 앵커한 그림도 본문 바닥을 넘으면 다음 쪽 맨 위", async () => {
    // 쪽 첫 문단(62946, 앞 쪽에서 넘어온 그림 아래)에 앵커한 그림 61640 이 다음 쪽 맨 위, 다음 쪽 첫 문단 61640
    assert.deepEqual(await placed(para(58400, "앞") + para(60000, "", "", pic("A", 40000)) + para(40000, "", "", pic("D", 30000)) + para(30000, "셋째쪽"),
      ["A", "D"], ["셋째쪽"]), [2, 3, [3]])
  })
})

describe("render: 망가진 조판 캐시 판정과 떠 있는 표", () => {
  it("vertpos 0 문단이 잇달아도 쪽 높이 떠 있는 표를 품었으면 망가진 캐시가 아니다", async () => {
    // rhwp mafra-local-agri-rd-rfp-2027 한컴 2020 PDF 29쪽: 문단마다 쪽 높이(69732) 과제 표 하나, 줄은 모두 vertpos 0. 떠 있는 표 높이를 빼고 세어
    // 망가진 캐시로 보고 구역을 다시 짜 표 행을 쪽마다 한 번 더 갈라 43쪽이었다
    const { staleTop } = await import("../src/hwp-stale-cache.js")
    const { storedTops } = await import("../src/hwpx/page-dom.js")
    const { createXmlParser } = await import("../src/hwpx/parser-shared.js")
    const tbl = (wrap: string) => `<hp:tbl textWrap="${wrap}"><hp:sz width="40000" height="69732"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/></hp:tbl>`
    const p = (inner: string, pb = "0") => `<hp:p pageBreak="${pb}"><hp:run>${inner}</hp:run><hp:linesegarray><hp:lineseg vertpos="0" vertsize="1500" spacing="196"/></hp:linesegarray></hp:p>`
    const root = (body: string) => createXmlParser().parseFromString(`<hs:sec xmlns:hs="s" xmlns:hp="p">${body}</hs:sec>`, "text/xml").documentElement as unknown as Element
    assert.equal(staleTop(storedTops(root(p(tbl("TOP_AND_BOTTOM"), "1") + p("") + p(tbl("SQUARE")) + p(tbl("SQUARE")))), 70016), false)
    // 글만 든 문단이 잇달아 모두 0 이면 종전대로 망가진 캐시
    assert.equal(staleTop(storedTops(root(p("") + p("") + p("") + p(""))), 70016), true)
  })
})

describe("render: 망가진 조판 캐시 판정과 글 있는 앵커 문단", () => {
  it("글 있는 문단의 떠 있는 표는 세지 않는다 — 줄이 표에 밀려야 하니 0 에 남은 글 줄들은 망가진 캐시", async () => {
    // rhwp issue2439 page_local_float_exclusion(한컴 2020 PDF 2쪽): 글 문단 다섯이 모두 vertpos 0, 둘째 문단에 63000 표. 표를 세면 캐시를 믿어 4쪽
    const { staleTop } = await import("../src/hwp-stale-cache.js")
    const { storedTops } = await import("../src/hwpx/page-dom.js")
    const { createXmlParser } = await import("../src/hwpx/parser-shared.js")
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM"><hp:sz width="22000" height="63000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="100"/></hp:tbl>`
    const p = (inner: string, text: string) => `<hp:p pageBreak="0"><hp:run>${inner}<hp:t>${text}</hp:t></hp:run><hp:linesegarray><hp:lineseg vertpos="0" vertsize="1400" spacing="600"/></hp:linesegarray></hp:p>`
    const root = createXmlParser().parseFromString(`<hs:sec xmlns:hs="s" xmlns:hp="p">${p("", "앞") + p(tbl, "앵커") + p("", "뒤") + p("", "")}</hs:sec>`, "text/xml").documentElement as unknown as Element
    assert.equal(staleTop(storedTops(root), 65762), true)
  })
})

/** 칸 하나짜리 행들의 칸 나눔 표. 행마다 [칸 저장 높이, 그림 높이(0 이면 없음), 그림 세로 오프셋, 그림 참조] — 그림 문단은 칸 첫 문단(줄 vertpos 0) */
const picTable = (id: string, rows: Array<[number, number, number, string]>, sz: number, label = "") => {
  const tr = rows.map(([h, ph, vo, ref], r) => {
    const pic = ph ? `<hp:pic id="${id}${r}" textWrap="TOP_AND_BOTTOM"><hp:sz width="38000" widthRelTo="ABSOLUTE" height="${ph}" heightRelTo="ABSOLUTE"/><hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vo}" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" binaryItemIDRef="${ref}"/></hp:pic>` : ""
    const lab = r === 0 && label ? `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${label}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="800" textheight="800" baseline="680" spacing="640" horzpos="0" horzsize="38980" flags="393216"/></hp:linesegarray></hp:p>` : ""
    const pv = r === 0 && label ? 1440 : 0
    return `<hp:tr><hp:tc borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP">${lab}<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${pic}<hp:t/></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${pv}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="0" flags="393216"/></hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="40000" height="${h}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr>`
  }).join("")
  return `<hp:tbl id="${id}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="${rows.length}" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
    `<hp:sz width="40000" widthRelTo="ABSOLUTE" height="${sz}" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="141" right="141" top="141" bottom="141"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>${tr}</hp:tbl>`
}

describe("render: 칸 그림으로 넘침 여유가 없는 표의 바깥 아래 여백", () => {
  it("행 바닥은 들어도 바깥 아래 여백까지 넘치는 첫 행 표는 표째 다음 쪽 맨 위로", async () => {
    // rhwp issue8627 two-save 한컴 2020 PDF 2쪽: 칸 저장 높이(14897) 밖으로 그림이 삐져나와 아래 여백 여유가 없는 1×2 표(sz 15488)가 행 바닥은 본문에
    // 들고 바깥 아래 141 을 더하면 넘친다. 라벨까지 표째 2쪽 맨 위(쪽 수 1 → 2)
    // 칸 저장 10000, 그림 문단 줄 1440 + 그림 8600 + 칸 여백 = 행 10322 = 표 sz. 표 위 55359 면 행 바닥 65681 은 본문 65762 안, 바깥 아래 141 을 더하면 넘친다
    const t = picTable("T", [[10000, 8600, 0, "a"]], 10322, "T라벨")
    const v = 65762 - 10322 - 141 - 141 + 60
    const r = await renderHwpxPages(await docWith(para(v, "", "", t)))
    const where = (s: string) => [...r.pageSvgs].filter(([, svg]) => svg.includes(`>${s}<`)).map(([n]) => n)
    assert.deepEqual(where("T라벨"), [2])
  })

  it("뒤 행은 그 행 그림만 다음 조각 맨 위로 — 칸 틀은 이 쪽 바닥까지", async () => {
    // rhwp issue10185 haccp 한컴 2020 PDF 38·39쪽: 첫 행 그림이 칸 저장 높이를 넘어 여유가 없는 3행 표, 마지막 행(저장 21671, 그림 21082)은 바닥 + 바깥
    // 아래 283 이 본문을 40 넘는다. 셋째 행 칸 틀은 38쪽 바닥까지 비고 그림은 39쪽 맨 위, 뒤 "02. Zoning Plan" 은 39쪽 그림 아래
    const t = picTable("H", [[10000, 12000, 0, "a"], [2000, 0, 0, ""], [9000, 8400, 300, "b"]], 23282)
    // 행 합 23282: 표 위 42441 이면 바닥 65723 은 본문 65762 안, 바깥 아래 141 을 더하면 넘친다
    const r = await renderHwpxPages(await docWith(para(42300, "", "", t)))
    const pics = Object.fromEntries(r.scene.regions.filter(g => g.type === "image").map(g => [g.sourceId, g.page]))
    assert.deepEqual(pics, { a: 1, b: 2 })
    // 그림은 2쪽 본문 맨 위(본문 위 113.39pt + 바깥 위 1.41pt + 칸 위 여백 1.41pt + 오프셋 3pt 남짓)
    const b = r.scene.regions.find(g => g.type === "image" && g.sourceId === "b")!
    assert.ok(b.regions[0].y < 125, `그림 y=${b.regions[0].y}`)
  })

  it("글 없이 그림만 든 첫 행도 앵커 줄 자리부터 그림이 안 들면 이 쪽에 빈 칸 틀을 두고 그림은 다음 쪽 맨 위", async () => {
    // rhwp issue10185 haccp 한컴 2020 PDF 41·42쪽: 세로 오프셋 −7464 그림 32421 이 든 첫 행이 41쪽 바닥에 빈 칸 틀, 그림은 42쪽 맨 위, 뒤 "05. 전등 공사" 도 42쪽.
    // 행째 다음 쪽으로 넘겨 표 꼬리가 길어지고 뒤 문단이 한 쪽 밀렸다
    const t = picTable("F", [[20000, 19000, 2 ** 32 - 500, "a"], [10000, 0, 0, ""]], 15000)
    // 2쪽 표 꼬리 = 그림 조각 19282 + 둘째 행 10000 (+ 바깥 위아래 141). 뒤 문단을 그 아래 29800 에 저장했다 — 행째 넘기면 꼬리가 30141 이라 3쪽으로 밀렸다
    const r = await renderHwpxPages(await docWith(para(50000, "", "", t) + para(29800, "뒤문단")))
    const pic = r.scene.regions.find(g => g.type === "image" && g.sourceId === "a")?.page
    const after = [...r.pageSvgs].filter(([, svg]) => svg.includes(">뒤문단<")).map(([n]) => n)
    // 1쪽에 첫 행 빈 칸 틀(실선 칸 테두리)이 남는다
    const p1lines = [...(r.pageSvgs.get(1) ?? "").matchAll(/<line [^>]*>/g)].length
    assert.deepEqual([pic, after, p1lines > 0], [2, [2], true])
  })
})

describe("render: 쌓인 위 캡션 표의 쪽 계산", () => {
  it("쪽 계산도 그리기와 같이 캡션 아래에서 행을 놓는다 — 표가 끝나는 쪽이 같아야 뒤 문단 쪽이 맞다", async () => {
    // 쌓여 3쪽 맨 위로 간 위 캡션 행 나눔 14행 표(행 9000): 캡션 2500 아래에서 3쪽 6행·4쪽 7행·5쪽 1행. 캡션 몫을 빼고 세면 3쪽 7행·4쪽 7행으로
    // 4쪽에서 끝난다고 보아 64000 에 저장된 뒤 문단을 4쪽 바닥(표 위)에 겹쳐 그렸다
    const anchor = `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${floatTable("A", Array(8).fill(10000))}${floatTable("B", Array(14).fill(9000), { caption: "B캡션", pageBreak: "TABLE" })}</hp:run>${seg(2000)}</hp:p>`
    const r = await renderHwpxPages(await docWith(anchor + para(64000, "뒤문단")))
    const pagesWith = (t: string) => [...r.pageSvgs].filter(([, svg]) => svg.includes(`>${t}<`)).map(([n]) => n)
    assert.deepEqual(pagesWith("B행13"), [5])
    assert.deepEqual(pagesWith("뒤문단"), [5])
  })
})

describe("render: 앞 표 위 틈에 저장된 문단의 표", () => {
  it("줄 아래로 띄운 쪽을 넘는 표 위 틈에 저장된 문단이라도 제 표가 그 틈에 들지 않으면 표는 앞 표가 끝나는 쪽 다음 쪽 맨 위, 뒤 문단은 앞 표 꼬리 아래", async () => {
    // rhwp issue8480 prism 한컴 2024 PDF 81~85쪽: 오프셋 3703 으로 줄 아래 띄운 <표 6>(81·82쪽) 위 7812 에 저장된 빈 문단의 57727 표는 83쪽 맨 위에서
    // 84쪽까지, 뒤 문단(23799 글자처럼 놓은 작은 표와 주석)은 82쪽 <표 6> 꼬리 아래, 쪽 나누기 문단은 85쪽. 앵커 쪽 7812 에 그리면 두 표가 81쪽에 겹친다
    const r = await renderHwpxPages(await docWith(para(2000, "앞글", "", floatTable("A", Array(10).fill(8000), { vertOffset: 3000 })) +
      para(3600, "", "", floatTable("B", Array(3).fill(10000))) + para(30000, "뒤글") + para(0, "새쪽", `pageBreak="1"`)))
    const yOf = (n: number, t: string) => Number(new RegExp(`y="([\\d.]+)"[^>]*>${t}<`).exec(r.pageSvgs.get(n) ?? "")?.[1])
    const pagesWith = (t: string) => [...r.pageSvgs].filter(([, svg]) => svg.includes(`>${t}<`)).map(([n]) => n)
    assert.deepEqual(["A행9", "B행0", "B행2", "뒤글", "새쪽"].map(pagesWith), [[2], [3], [3], [2], [4]])
    assert.ok(yOf(2, "뒤글") > yOf(2, "A행9"), `뒤글 ${yOf(2, "뒤글")} / A ${yOf(2, "A행9")}`)
    assert.ok(yOf(3, "B행0") < 200, `B ${yOf(3, "B행0")}`)
  })
})

describe("render: 다음 쪽으로 간 제 떠 있는 표와 그 쪽에 되감겨 저장된 다음 줄", () => {
  it("앵커 줄 아래로 띄운 표가 다음 쪽으로 가면 그 쪽에 저장된 문단의 다음 줄은 표 뒤로 밀린다", async () => {
    // rhwp issue8481 mode4 최종보고서 한컴 2024 PDF 165·166쪽: 쪽 바닥 줄 62346 에 오프셋 2660 으로 앵커한 59120 표가 165쪽, 그 문단의 다음 줄(165쪽
    // 0 에 저장된 글자처럼 놓은 51832 표)은 166쪽. 165쪽에 두면 두 표가 겹치고 끝까지 한 쪽 모자랐다
    const lines = `<hp:linesegarray><hp:lineseg textpos="0" vertpos="60000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/><hp:lineseg textpos="1" vertpos="0" vertsize="40000" textheight="40000" baseline="34000" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray>`
    const p = `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${floatTable("F", [15000, 15000], { vertOffset: 2000, pageBreak: "TABLE" })}<hp:t>둘째줄</hp:t></hp:run>${lines}</hp:p>`
    const r = await renderHwpxPages(await docWith(p))
    const pagesWith = (t: string) => [...r.pageSvgs].filter(([, svg]) => svg.includes(`>${t}<`)).map(([n]) => n)
    assert.deepEqual(pagesWith("F행0"), [2])
    assert.deepEqual(pagesWith("둘째줄"), [3])
  })
})

describe("render: 제 표가 덮은 앵커 줄을 표 끝 쪽 표 아래로", () => {
  it("앵커 줄이 표 끝보다 아래에 저장됐으면 표 끝 쪽의 표 바로 아래로 옮긴다 — 저장 자리 그대로 두면 뒤 문단이 다음 쪽으로 밀린다", async () => {
    // rhwp pr-1674 HWPX 한컴 PDF 5~7쪽: 27633 줄의 "☞ 임용예정직위…" 문단 위 3행 표(두 쪽 넘음)가 7쪽 23949 에서 끝나고 그 줄은 7쪽 표 아래,
    // 뒤 문단도 7쪽. 줄을 7쪽 27633 에 두면 뒤 문단(표 끝 아래 저장)이 되감겨 한 쪽 늘었다
    const anchor = `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${floatTable("A", Array(6).fill(10100))}<hp:t>앵커글</hp:t></hp:run>${seg(30000)}</hp:p>`
    // 앞 문단 끝 30000 에서 시작한 표 60600 은 2쪽 25000 남짓에서 끝난다. 뒤 문단은 그 아래(앵커 줄 저장 자리보다 위) 27500 에 저장됐다
    const r = await renderHwpxPages(await docWith(para(28400, "앞글") + anchor + para(27500, "뒤문단")))
    const pagesWith = (t: string) => [...r.pageSvgs].filter(([, svg]) => svg.includes(`>${t}<`)).map(([n]) => n)
    const last = Math.max(...pagesWith("A행5"))
    assert.deepEqual(pagesWith("앵커글"), [last])
    assert.deepEqual(pagesWith("뒤문단"), [last])
    assert.equal(r.pageSvgs.size, last)
  })
})

describe("render: 그림만 든 행을 가른 다음 조각 높이", () => {
  it("그림을 다음 조각으로 넘긴 행의 다음 조각은 칸 저장 높이에서 앞 조각을 뺀 높이까지 선다", async () => {
    // rhwp issue10185 haccp 한컴 2020 PDF 39·40쪽: 둘째 행(저장 17130)이 39쪽 바닥 4987 에 빈 칸 틀, 40쪽 조각은 그림(9710)보다 긴 12143.
    // rhwp issue5734 cell_float_stack_stored_vpos 한컴 2020 PDF 2쪽: 다음 쪽 칸 틀이 그림 바닥까지만이면 PDF 보다 짧았다
    const t = picTable("R", [[10000, 0, 0, ""], [20000, 8000, 0, "q"]], 30000)
    // 첫 행 바닥 60141 → 남은 5480: 둘째 행 그림(8000 + 칸 여백) 안 들어 빈 칸 틀, 다음 쪽 조각 = 20000 − 5480
    const r = await renderHwpxPages(await docWith(para(50000, "", "", t)))
    const ys = [...(r.pageSvgs.get(2) ?? "").matchAll(/<line [^>]*y2="([\d.]+)"/g)].map(m => Number(m[1]))
    const bottom = Math.max(...ys)
    // 본문 위 113.39pt + 바깥 위 1.41pt + 조각 145.2pt 남짓
    assert.ok(bottom > 113.39 + 1.41 + 140, `2쪽 칸 틀 바닥 ${bottom}`)
  })
})

describe("render: 표 끝 쪽 좌표로 저장된 앵커 줄", () => {
  it("같은 쪽 앞 문단 뒤 글 없는 문단 줄이 문단 위에서 시작한 제 표의 끝 쪽 바닥 자리면 표는 문단 위, 줄과 뒤 문단은 표 끝 쪽", async () => {
    // rhwp issue8891 facility_pollution 한컴 2020 PDF 140~144쪽: 12행 표가 문단 위에서 시작해 144쪽 13255 에서 끝나고 앵커 줄 13273.
    // 여기서는 문단 위 1600, 행 20000 넷(행 나눔) — 셋째 행까지 1쪽, 넷째 행이 2쪽 141 ~ 20141, 바깥 아래 141 → 앵커 줄 20282
    const tableP = `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${floatTable("F", Array(4).fill(20000), { pageBreak: "TABLE" })}</hp:run>${seg(20282)}</hp:p>`
    const r = await renderHwpxPages(await docWith(tableP + para(21882, "뒤문단")))
    const at = (t: string) => [...r.pageSvgs].flatMap(([n, svg]) => { const m = new RegExp(`<text x="[-\\d.]+" y="([-\\d.]+)"[^>]*>${t}<`).exec(svg); return m ? [[n, Number(m[1])]] : [] })
    assert.equal(at("F행0")[0][0], 1)
    assert.ok(at("F행0")[0][1] < 150, `표 첫 행 y ${at("F행0")[0][1]}`) // 문단 위(본문 위 113.4 + 16) 근처, 줄 자리(+ 202.8)가 아니다
    assert.equal(at("F행3")[0][0], 2)
    assert.deepEqual(at("뒤문단").map(([n]) => n), [2])
  })
})
