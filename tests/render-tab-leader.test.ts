/** 탭 채움(목차 점선·실선·동그라미). 자리와 간격은 한컴 PDF 값이다(1,062줄 중 1,053줄의 점 개수가 같다) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { tabLeader } from "../src/render/tab-leader.js"
import { DEFAULT_CHAR } from "../src/render/head-styles.js"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const st = { ...DEFAULT_CHAR, height: 1000, face: "바탕체" }
interface Line { x1: number; x2: number; y: number; w: number; step?: number; xs: number[] }
/** 선 하나의 자리와, 점선이면 점 가운데들(pt) */
function read(svg: string): Line {
  const at = (k: string): number => Number(new RegExp(`\\b${k}="([\\d.-]+)"`).exec(svg)![1])
  const step = /stroke-dasharray="0,([\d.]+)"/.exec(svg)?.[1], l = { x1: at("x1"), x2: at("x2"), y: at("y1"), w: at("stroke-width"), step: step ? Number(step) : undefined, xs: [] as number[] }
  if (l.step) for (let x = l.x1; x <= l.x2 + 1e-9; x += l.step) l.xs.push(x)
  return l
}

describe("render: 탭 채움", () => {
  it("점선은 1/4 글자 칸을 탭 앞뒤 1/4 글자를 뺀 구간에 고르게 나눈다", () => {
    // 구간 = [2.5, 100 − 2.5] = 95pt → 38칸. 칸 앞 자리 2.5 … 95, 점은 전각 가운뎃점의 가운데 5pt 뒤
    const l = read(tabLeader("3", 0, 10000, 5000, st))
    assert.equal(l.xs.length, 38)
    assert.ok(Math.abs(l.xs[0] - 7.5) < 0.01); assert.ok(Math.abs(l.xs[37] - 100) < 0.02, `${l.xs[37]}`)
    assert.equal(l.y, 46.5)
    // 101.9pt: 38.76칸 → 38칸을 넓혀 채운다
    const wide = read(tabLeader("3", 0, 10190, 5000, st))
    assert.equal(wide.xs.length, 38); assert.ok(Math.abs(wide.xs[37] - 101.9) < 0.02); assert.ok(wide.step! > 2.5)
    assert.equal(read(tabLeader("3", 0, 10250, 5000, st)).xs.length, 39)
    // 구간이 14.99칸이면 반올림으로 보고 15칸(시장구조조사 보고서 9쪽)
    assert.equal(read(tabLeader("3", 0, 500 + 250 * 14.99, 5000, st)).xs.length, 15)
  })
  it("장평과 자간은 간격에 걸리지 않고, 폭이 좁은 가운뎃점은 그만큼 왼쪽이다", () => {
    const a = read(tabLeader("3", 0, 10000, 5000, { ...st, ratio: 80, spacing: -20 }))
    assert.equal(a.xs.length, 38); assert.equal(a.step, 2.5)
    const b = read(tabLeader("3", 0, 10000, 5000, { ...st, face: "함초롬바탕" }))
    assert.ok(b.xs[0] < 4.5, `${b.xs[0]}`)
  })
  it("실선은 같은 구간의 0.12mm 선, 동그라미는 글자 크기와 상관없이 3pt 마다 지름 1.2pt", () => {
    const solid = read(tabLeader("1", 0, 10000, 5000, st))
    assert.deepEqual([solid.x1, solid.x2, solid.y, solid.w, solid.step], [2.5, 97.5, 46.5, 0.34, undefined])
    for (const height of [1400, 2000]) {
      const l = read(tabLeader("7", 0, 20000, 5000, { ...st, height }))
      assert.deepEqual([l.step, l.w, l.xs[0]], [3, 1.2, height / 400])
    }
    // 글자 크기, 탭 시작·끝(pt), 한컴 PDF 의 점 개수: 113424 평가 지침 6쪽 여섯 줄, 재정운용전략협의회 안건 3쪽 네 줄(마지막 줄은 구간이 점 간격의 꼭 7배)
    for (const [height, x0, x1, count] of [[1400, 132.09, 521, 128], [1400, 223.09, 521, 97], [1400, 279.09, 521, 79], [1400, 209.09, 521, 102], [1400, 251.09, 514, 86], [1400, 258.09, 514, 83],
      [2000, 347.07, 396.43, 14], [2000, 302.11, 384.75, 25], [2000, 287.07, 384.75, 30], [2000, 353.75, 384.75, 7]]) {
      assert.equal(read(tabLeader("7", x0 * 100, x1 * 100, 5000, { ...st, height })).xs.length, count, `${x0}`)
    }
    assert.equal(tabLeader("CIRCLE", 0, 10000, 5000, st), tabLeader("7", 0, 10000, 5000, st))
  })
  it("채울 자리가 없거나 모르는 종류면 긋지 않는다", () => {
    for (const [k, w] of [["3", 500], ["3", 600], ["7", 500], ["1", 500], ["0", 9000], ["NONE", 9000], ["99", 9000]] as Array<[string, number]>) assert.equal(tabLeader(k, 0, w, 5000, st), "", `${k} ${w}`)
    assert.equal(read(tabLeader("3", 0, 800, 5000, st)).xs.length, 1)
  })
  it("글자색은 이스케이프한다", () => {
    assert.ok(tabLeader("3", 0, 9000, 5000, { ...st, color: '"><script>' }).includes("&quot;&gt;&lt;script&gt;"))
  })
  /** 10pt 글 한 줄(본문 왼쪽 위 (10, 10)pt) */
  async function page(charPr: string, t: string): Promise<string> {
    const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
    const z = new JSZip()
    z.file("Contents/header.xml", `<hh:head ${ns}><hh:charProperties>${charPr}</hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`)
    z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run>` +
      `<hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="38000"/></hp:linesegarray></hp:p></hs:sec>`)
    return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1)!
  }
  it("밑줄은 탭 폭에도 긋는다(1382000 설문지 21쪽의 밑줄 빈칸)", async () => {
    const ul = (type: string): string => `<hh:charPr id="0" height="1000"><hh:underline type="${type}" shape="SOLID" color="#FF0000"/></hh:charPr>`
    const t = '가<hp:tab width="3000" leader="0" type="1"/>나'
    const spans = [...(await page(ul("BOTTOM"), t)).matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)"[^>]*#FF0000/g)].map(m => m.slice(1, 4).map(Number))
    assert.equal(spans.length, 3)
    assert.deepEqual([spans[0][0], spans[0][2], spans[1][2] - spans[1][0]], [10, spans[1][0], 30])
    assert.equal(spans[1][2], spans[2][0]); assert.equal(new Set(spans.map(s => s[1])).size, 1)
    assert.ok(!(await page(ul("NONE"), t)).includes("<line"))
  })
  it("본문 탭의 leader 를 탭 자리에 그린다", async () => {
    const svg = await page('<hh:charPr id="0" height="1000" textColor="#0000FF"/>', '개요<hp:tab width="20000" leader="3" type="2"/>7<hp:tab width="4000" leader="0" type="1"/>끝')
    const lines = [...svg.matchAll(/<line [^>]*stroke-dasharray="0,[^>]*>/g)]
    assert.equal(lines.length, 1)
    const l = read(lines[0][0]), tab = Number(/<text x="([\d.]+)"[^>]*>7</.exec(svg)![1]) - 200
    assert.match(lines[0][0], /stroke="#0000FF"/)
    assert.equal(l.xs.length, 78); assert.equal(l.y, 10 + 8.5 - 3.5)
    assert.ok(l.xs[0] > tab + 2.5 && l.xs[0] < tab + 8 && Math.abs(l.xs[77] - l.xs[0] - 192.5) < 0.05, `${tab} ${l.xs[0]} ${l.xs[77]}`)
  })
})
