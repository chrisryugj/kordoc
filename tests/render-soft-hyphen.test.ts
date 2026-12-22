/**
 * 렌더: 소프트 하이픈(hp:hypen)은 낱말 안에서 줄을 나눌 수 있는 자리다. 넘치는 낱말은 그 자리에서 나누고(줄 끝 "-" 폭까지 들어야 그 자리에 놓는다)
 * 나뉜 줄 끝에 "-" 를 그린다. 양쪽 정렬 늘임은 빈칸에만 준다. 글로 적힌 U+00AD 는 보이는 하이픈으로 그리고 글꼴의 U+00AD 폭으로 잰다.
 * 영문 글꼴 목록(fontface LATIN)이 없는 문서의 영문은 한컴바탕으로 잰다.
 *
 * rhwp issue7993 soft-hyphen(한컴 2020 PDF 1쪽): "… Rastede-Entscheidung Gesetz-" / "gebungskompetenz …" 처럼 소프트 하이픈 자리에서 나누고
 * 줄 끝 "-" 끝이 본문 오른쪽 끝이다. 영문은 Haansoft Batang("Bundesverfassungsgerichts" 125.15pt = 한컴바탕 폭), 끝 문단 "K(U+00AD)MOOC" 의
 * 하이픈은 보이고 전진폭 3.72pt(임베드 글꼴 /W 375). 렌더는 소프트 하이픈에서 나누지 않아 문단마다 한 줄씩 늘어 2쪽이었다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { reflowSection } from "../src/render/reflow.js"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { glyphWidth } from "../src/render/reflow-glyph.js"
import { fitTextLength } from "../src/render/rasterize.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
const head = (latin: boolean): string => `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕"/></hh:fontface>` +
  (latin ? `<hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕"/></hh:fontface>` : "") +
  `</hh:fontfaces><hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
// 글자 자리: 가나다␣ 0~3, Bundes 4~9, 소프트 하이픈 10, verfassungs 11~21, 소프트 하이픈 22, gerichts 23~30, ␣ 31, 끝 32
const words = "가나다 Bundes<hp:hypen/>verfassungs<hp:hypen/>gerichts 끝"

function lineStarts(bodyW: number): number[] {
  const root = createXmlParser().parseFromString(`<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${words}</hp:t></hp:run></hp:p></hs:sec>`, "text/xml").documentElement
  reflowSection(root, parseRenderStyles(head(true)), { BODY_W: bodyW, BODY_H: 70000 })
  return Array.from(root.getElementsByTagName("hp:lineseg")).map(s => Number(s.getAttribute("textpos")))
}

async function renderOne(body: string): Promise<string> {
  // 본문 폭 10000(100pt), 왼쪽 여백 1000
  const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="12000" height="30000"><hp:margin header="0" footer="0" gutter="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr>`
  const z = new JSZip()
  z.file("Contents/header.xml", head(true))
  z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>${body}</hp:t></hp:run></hp:p></hs:sec>`)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }), { reflow: true })
  return [...r.pageSvgs.values()][0]
}

describe("render: 소프트 하이픈", () => {
  it("넘치는 낱말은 소프트 하이픈 자리에서 나누고, 줄 끝 \"-\" 폭까지 들어야 그 자리에 놓는다", () => {
    // "가나다 Bundesverfassungs" 12748, 끝에 "-"(552)까지 13300
    assert.deepEqual(lineStarts(13024), [0, 11])
    assert.deepEqual(lineStarts(13300), [0, 23])
    // 끝 조각 "gerichts" 도 "-" 몫이 남아야 놓는다: "가나다 Bundesverfassungsgerichts" 16656 + 552 = 17208
    // (issue7993 PDF: 자연 폭 47928 < 줄 폭 48188 인 "… Verwaltungsgerichtsordnung" 을 "Verwaltungsgerichts-" / "ordnung" 으로 나눴다)
    assert.deepEqual(lineStarts(17000), [0, 23])
    assert.deepEqual(lineStarts(17208), [0, 32])
  })

  it("나뉜 줄 끝에 \"-\" 를 그리고 그 끝이 줄 오른쪽 끝, 양쪽 정렬 늘임은 빈칸에만(word-spacing)", async () => {
    const s = await renderOne(words)
    const hy = /<text x="([\d.]+)"[^>]*>-<\/text>/.exec(s)
    assert.ok(hy, "줄 끝 하이픈이 없다")
    // 하이픈 폭 5.52pt, 줄 오른쪽 끝 = 왼쪽 여백 10pt + 본문 100pt
    assert.ok(Math.abs(Number(hy![1]) + 5.52 - 110) < 0.05, `하이픈 x ${hy![1]}`)
    // 첫 줄 "가나다 Bundes" 의 남는 폭 10000 − (7472 − 552 + 552) = 2528 은 빈칸 하나에. 조판의 빈칸 500 과 글꼴의 빈칸 300 의 차이도 함께 적는다
    assert.match(s, /word-spacing="27\.28"[^>]*>가나다 Bundes</)
  })

  it("글로 적힌 U+00AD 는 보이는 하이픈으로 그리고, 한컴바탕 폭은 0.375em", async () => {
    const s = await renderOne("K\u00adMOOC 와")
    // 붙임표는 제 폭에 맞춘 토막으로 따로 선다
    const seen = [...s.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("")
    assert.ok(seen.includes("K-MOOC 와") && !s.includes("\u00ad"), "U+00AD 를 하이픈으로 그리지 않았다")
    assert.equal(glyphWidth("\u00ad", { face: "한컴바탕", height: 1000, ratio: 100, spacing: 0 } as never).w, 376)
  })

  it("영문 글꼴 목록이 없는 문서는 영문을 한컴바탕으로 잰다", () => {
    assert.equal(parseRenderStyles(head(false)).charPr.get("0")?.latin?.face, "한컴바탕")
    assert.equal(parseRenderStyles(head(true)).charPr.get("0")?.latin, undefined)
  })

  it("래스터 폭 맞춤은 word-spacing 을 빈칸 뒤 자리에만 더한다", () => {
    const xs = (svg: string): number[] => [...svg.matchAll(/<tspan x="([\d.]+)">/g)].map(m => Number(m[1]))
    const t = (extra: string, len: number): string => `<text x="10" y="20" font-size="10" font-family="'HCR Batang'"${extra} textLength="${len}" lengthAdjust="spacing">ab cd</text>`
    const plain = xs(fitTextLength(t("", 30))), spaced = fitTextLength(t(' word-spacing="20"', 50))
    assert.ok(!spaced.includes("word-spacing"), spaced)
    // 빈칸(자리 2)까지는 늘임 없는 자리 그대로, 빈칸 뒤 글자는 20 뒤
    assert.deepEqual(xs(spaced), plain.map((x, i) => Math.round((x + (i > 2 ? 20 : 0)) * 100) / 100))
  })
})
