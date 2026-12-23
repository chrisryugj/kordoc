/**
 * 변경 추적으로 지운 문단 끝·표·구역 끝. 한컴은 문단 끝이 지워진 뒤 문단을 앞 문단에 합쳐(merged="1", HWP 는 문단 머리 @22) 놓고 줄도 앞 문단에
 * 저장한다. 구역 끝까지 지워지면 구역도 하나가 되고, HWP 는 합친 최종본을 합쳐진 구역 자리(BodyText)마다 똑같이 둔다.
 * 종전에는 합쳐진 문단을 줄 없는 빈 문단으로 다시 조판했고(rhwp issue9026 한컴 PDF 8쪽이 11쪽), 같은 최종본을 구역 수만큼 읽었다
 * (rhwp issue7587 한컴 PDF 2쪽이 6쪽, 파서 글도 세 번)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { parse, patchHwp } from "../src/index.js"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { layoutDocument, probeRenderedPages } from "../src/render/document.js"
import { buildHwp, paragraph, rangeTag, rec } from "./score-h2x-helpers.js"
import { table2x2 } from "./fixtures/hwp5-patch-fixture.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
/** 저장 줄: [글자 자리, 세로 자리] 목록 */
const segs = (...at: Array<[number, number]>) => `<hp:linesegarray>${at.map(([t, v]) => `<hp:lineseg textpos="${t}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="19000" flags="393216"/>`).join("")}</hp:linesegarray>`
const para = (body: string, lines = "", attrs = "") => `<hp:p paraPrIDRef="0" ${attrs}><hp:run charPrIDRef="0">${body}</hp:run>${lines}</hp:p>`
const t = (s: string) => `<hp:t>${s}</hp:t>`
const DEL = '<hp:deleteBegin Id="1" TcId="1"/>', END = '<hp:deleteEnd Id="1" TcId="1" paraend="1"/>'
/** 칸 하나짜리 행으로 된 위아래 배치 표 */
const tbl = (names: string[], h: number) => `<hp:tbl rowCnt="${names.length}" colCnt="1" textWrap="TOP_AND_BOTTOM" pageBreak="CELL"><hp:sz width="19000" height="${names.length * h}"/>` +
  `<hp:pos treatAsChar="0" flowWithText="1" allowOverlap="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="0" right="0" top="0" bottom="0"/>` +
  names.map((n, i) => `<hp:tr><hp:tc><hp:subList>${para(t(n), segs([0, 0]))}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${i}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="19000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`).join("") + `</hp:tbl>`
const pagePr = (top: number) => `<hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="${top}" bottom="500"/></hp:pagePr></hp:secPr>`

/** 구역마다 본문 XML 하나 → 쪽 수와, 글마다 [쪽(1부터), 종이 위에서 잰 글 밑선(HWPUNIT)] */
async function draw(...bodies: string[]): Promise<{ pages: number; at: (s: string) => Array<[number, number]> }> {
  const z = new JSZip()
  z.file("Contents/header.xml", head)
  bodies.forEach((b, i) => z.file(`Contents/section${i}.xml`, `<hs:sec ${ns}>${b}</hs:sec>`))
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return {
    pages: r.pageSvgs.size,
    at: s => [...r.pageSvgs].flatMap(([p, svg]) => [...svg.matchAll(/<text\b[^>]*\by="([\d.-]+)"[^>]*>(.*?)<\/text>/g)]
      .filter(m => m[2].replace(/<[^>]*>/g, "").includes(s)).map((m): [number, number] => [p, Math.round(Number(m[1]) * 100)])),
  }
}

describe("render: 변경 추적으로 앞 문단에 합쳐진 문단(merged)", () => {
  it("합쳐진 문단의 글은 앞 문단의 저장 줄에 놓이고 지운 문단 끝이 한 자리씩 친다", async () => {
    // 앞 문단: 구역 정의 8 + 지운 "가나" 2 + 지운 끝 1 + 지운 "다라" 2 + 지운 끝 1 + "첫줄글" 3 = 둘째 줄 시작 17
    const r = await draw(para(pagePr(500) + `<hp:t>${DEL}가나</hp:t>`, segs([0, 0], [17, 1600])) + para(t("다라"), "", 'merged="1"') +
      para(`<hp:t>${END}첫줄글둘째줄</hp:t>`, "", 'merged="1"') + para(t("다음 문단"), segs([0, 3200])))
    assert.equal(r.pages, 1)
    assert.deepEqual(r.at("첫줄글"), [[1, 1350]])
    assert.deepEqual(r.at("둘째줄"), [[1, 2950]])
    assert.deepEqual(r.at("다음 문단"), [[1, 4550]])
    assert.deepEqual([...r.at("가나"), ...r.at("다라")], [])
  })

  it("지운 표는 뒤따르는 표의 앞 개체가 아니다: 여러 행 표가 남은 자리부터 갈린다", async () => {
    const r = await draw(para(pagePr(500) + t("머리"), segs([0, 0])) + para(`<hp:t>${DEL}</hp:t>${tbl(["지운 칸"], 3000)}<hp:t>${END}</hp:t>${tbl([..."가나다라마바"].map(k => `행${k}`), 8000)}`, segs([0, 9000])))
    assert.deepEqual(r.at("지운 칸"), [])
    assert.equal(r.at("행가")[0]?.[0], 1)
  })

  it("첫 문단이 앞 구역에 합쳐진 구역은 앞 구역 용지에서 이어진다", async () => {
    const r = await draw(para(pagePr(500) + t("앞 구역"), segs([0, 0])), para(pagePr(9000) + t("뒤 구역"), "", 'merged="1"') + para(t("끝 문단"), segs([0, 1600])))
    assert.equal(r.pages, 1)
    assert.deepEqual(r.at("끝 문단"), [[1, 2950]])
    // 합쳐지지 않은 구역은 그대로 새 쪽이다
    assert.equal((await draw(para(pagePr(500) + t("앞 구역"), segs([0, 0])), para(pagePr(9000) + t("뒤 구역"), segs([0, 0])))).pages, 2)
  })
})

describe("HWP: 변경 추적으로 합쳐져 같은 최종본이 여러 번 저장된 구역", () => {
  const TRACKED = 1 << 14, body = Buffer.concat([paragraph("[양식1] 연구계획서"), paragraph("지면이 부족할 경우")])
  /** 문단 하나짜리 추적본 구역. merged 는 앞 문단에 합쳐졌다는 표시(문단 머리 @22) */
  const view = (merged: number): Buffer => { const b = Buffer.from(paragraph("추적본")); b.writeUInt16LE(merged, 4 + 22); return b }
  const hwp = (merged: number, flags = TRACKED) => buildHwp(body, undefined, { "/BodyText/Section1": body, "/ViewText/Section0": view(0), "/ViewText/Section1": view(merged) }, flags)
  const times = async (f: Uint8Array): Promise<number> => (await parse(Buffer.from(f))).markdown.split("[양식1]").length - 1

  it("합쳐진 구역은 한 번만 읽는다. 합쳐졌다는 표시가 없거나 추적 문서가 아니면 그대로 둔다", async () => {
    assert.equal(await times(hwp(1)), 1)
    assert.equal(await times(hwp(0)), 2)
    assert.equal(await times(hwp(1, 0)), 2)
  })

  it("고치기는 이유를 알리고 거절한다. 고친 것이 없으면 원본 그대로다", async () => {
    const f = hwp(1), md = (await parse(Buffer.from(f))).markdown
    const r = await patchHwp(f, md.replace("지면이", "종이가"))
    assert.equal(r.success, false)
    assert.match(r.error ?? "", /구역이 합쳐진 문서/)
    const same = await patchHwp(f, md)
    assert.equal(same.success, true)
    assert.deepEqual(Buffer.from(same.data!), Buffer.from(f))
  })

  it("지운 표가 든 추적 문서도 저장된 줄이 있는 추적본으로 그린다", async () => {
    // 추적본: 표 문단을 통째로 지움(0x11). 최종본에는 그 표가 없다
    const change = Buffer.alloc(26); change.writeUInt32LE(0x11, 0); change.writeUInt32LE(1, 22)
    const f = buildHwp(paragraph("남은 글"), rec(0x60, 0, change), {
      "/ViewText/Section0": Buffer.concat([table2x2([["가", "나"], ["다", "라"]]), rangeTag([0, 9, 0x11, 1]), paragraph("남은 글")]),
    }, TRACKED)
    const probe = await probeRenderedPages(f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength) as ArrayBuffer, "hwp")
    assert.equal(probe?.viaAdapter, false)
  })

  const real = fileURLToPath(new URL("../bench/corpus/rhwp/issue5169_viewtext_changetracking.hwp", import.meta.url))
  it("issue5169: 지운 표 여섯이 든 추적본으로 그려 한컴 PDF 와 같은 6쪽", { skip: !existsSync(real) }, async () => {
    const b = readFileSync(real), ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)
    assert.equal((await probeRenderedPages(ab, "hwp"))?.viaAdapter, false)
    assert.equal((await layoutDocument(b)).scene.pages.length, 6)
  })
})
