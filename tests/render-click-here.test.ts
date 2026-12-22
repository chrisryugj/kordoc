/**
 * 값을 안 채운 누름틀의 안내문은 쪽 그림에 없다. 한컴은 안내문을 본문 글로 저장해 두고 화면에만 보인다
 * (한컴 PDF 짝 24문서의 안내문 필드 모두. rhwp issue1893_clickhere_field_roundtrip, issue-986-receipt "부터 까지")
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { budget } from "./time-budget.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr><hh:charPr id="1" height="1000" textColor="#FF0000"><hh:fontRef hangul="0"/><hh:italic/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr><hh:paraPr id="1"><hh:align horizontal="CENTER"/></hh:paraPr></hh:paraProperties></hh:head>`
const run = (inner: string, pr = 0): string => `<hp:run charPrIDRef="${pr}">${inner}</hp:run>`
const text = (t: string, pr = 0): string => run(`<hp:t>${t}</hp:t>`, pr)
/** 누름틀 하나. direction 이 없으면 안내문이 Command 에만 있다 */
const field = (id: number, guide: string, value: string, attrs = 'dirty="0"', direction = true): string =>
  run(`<hp:ctrl><hp:fieldBegin id="${id}" type="CLICK_HERE" name="f${id}" editable="1" ${attrs}><hp:parameters cnt="2" name=""><hp:stringParam name="Command">Clickhere:set:48:Direction:wstring:${guide.length}:${guide} HelpState:wstring:0:  </hp:stringParam>` +
    `${direction ? `<hp:stringParam name="Direction">${guide}</hp:stringParam>` : ""}</hp:parameters></hp:fieldBegin></hp:ctrl>`) + (value ? text(value, 1) : "") + run(`<hp:ctrl><hp:fieldEnd beginIDRef="${id}"/></hp:ctrl>`)

/** 문단 하나를 그려 [x(pt), 글] 목록으로 */
async function drawn(runs: string, para = 0): Promise<[number, string][]> {
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="40000"><hp:margin header="0" footer="0" left="1000" right="1000" top="500" bottom="500"/></hp:pagePr></hp:secPr></hp:run>` +
    `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="38000"/></hp:linesegarray></hp:p>` +
    `<hp:p paraPrIDRef="${para}">${runs}<hp:linesegarray><hp:lineseg textpos="0" vertpos="1600" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="38000"/></hp:linesegarray></hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const svg = String((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? "")
  return [...svg.matchAll(/<text x="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map(m => [Number(m[1]), m[2]])
}

describe("render: 값을 안 채운 누름틀", () => {
  it("안내문을 그리지 않고 뒤 글이 그 자리에 온다", async () => {
    assert.deepEqual(await drawn(text("제") + field(1, "0000-000000", "0000-000000") + text("호")), [[10, "제"], [19.72, "호"]])
  })
  it("안내문이 Command 에만 있어도, 글 끝에 빈칸이 더 있어도 같다", async () => {
    assert.deepEqual(await drawn(text("제") + field(1, "번호 입력", "번호 입력", 'dirty="0"', false) + text("호")), [[10, "제"], [19.72, "호"]])
    assert.deepEqual(await drawn(text("제") + field(1, "번호 입력", "번호 입력 ") + text("호")), [[10, "제"], [19.72, "호"]])
  })
  it("가운데 맞춤은 남은 글의 폭으로 맞춘다", async () => {
    const plain = await drawn(text("부터") + text("까지", 1), 1)
    const guided = await drawn(field(1, "진료 시작일", "진료 시작일") + text("부터") + field(2, "진료 종료일", "진료 종료일") + text("까지", 1), 1)
    assert.deepEqual(guided, plain)
    assert.equal(guided.length, 2)
  })
  it("사용자가 고친 필드(dirty)는 안내문과 같은 글이라도 그린다", async () => {
    assert.deepEqual((await drawn(text("제") + field(1, "번호", "번호", 'dirty="1"') + text("호"))).map(t => t[1]), ["제", "번호", "호"])
  })
  it("안내문과 다른 값과, 누름틀이 아닌 필드의 글은 그린다", async () => {
    assert.deepEqual((await drawn(field(1, "해당 있음/없음", "해당없음") + text("끝"))).map(t => t[1]), ["해당없음", "끝"])
    const other = field(1, "번호", "번호").replace('type="CLICK_HERE"', 'type="USER_INFO"')
    assert.deepEqual((await drawn(other + text("끝"))).map(t => t[1]), ["번호", "끝"])
  })
  it("옛 꼴 명령(안내문;메모;)도 같다", async () => {
    const old = (command: string, value: string, attrs = 'dirty="0"'): string => field(1, "", value, attrs, false)
      .replace(/(name="Command">).*?(<\/hp:stringParam>)/, (_, a: string, b: string) => a + command + b)
    assert.deepEqual(await drawn(text("제") + old("0000-000000;0000-000000\\;charshape=b;", "0000-000000") + text("호")), [[10, "제"], [19.72, "호"]])
    assert.deepEqual((await drawn(old("계급;발신명의자 계급;", "경감") + text("끝"))).map(t => t[1]), ["경감", "끝"])
    assert.deepEqual((await drawn(old("계급;발신명의자 계급;", "계급", 'dirty="1"') + text("끝"))).map(t => t[1]), ["계급", "끝"])
  })
  const open = (id: number, guide: string): string => field(id, guide, "").replace(/<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldEnd.*$/, "")
  const end = (id: number | string): string => run(`<hp:ctrl><hp:fieldEnd beginIDRef="${id}"/></hp:ctrl>`)
  it("필드 둘이 엇갈려 끝나도 제 시작과 짝짓는다", async () => {
    assert.deepEqual((await drawn(open(1, "가나") + text("가") + open(2, "나다") + text("나") + end(1) + text("다") + end(2) + text("끝"))).map(t => t[1]), ["끝"])
  })
  it("끝이 시작을 가리키지 않거나 같은 id 가 둘이면 마지막에 연 필드의 끝이다", async () => {
    assert.deepEqual((await drawn(open(1, "가나") + open(2, "나") + text("나") + end("") + text("다") + end(1))).map(t => t[1]), ["다"])
    assert.deepEqual((await drawn(open(1, "가나") + open(1, "나") + text("나") + end(1) + text("다") + end(1))).map(t => t[1]), ["다"])
  })
  it("필드가 많이 겹쳐도 필드 수의 제곱으로 늘지 않는다", { timeout: budget(60000) }, async () => {
    const n = 40000, t0 = performance.now()
    assert.deepEqual((await drawn(open(1, "가").repeat(n) + text("나") + end(1).repeat(n))).map(t => t[1]), ["나"])
    assert.ok(performance.now() - t0 < budget(8000), `${Math.round(performance.now() - t0)}ms`)
  })
})
