/**
 * reflow 한컴 조판 규칙, 개체·컨트롤·다단·하위 목록 묶음 (2/4):쪽 넘김·각주 영역·단 나누기·행 단위 표 나눔·새 빌드 따옴표 폭·칸 열 경계.
 * 공통 머리 XML·도우미는 helpers/reflow-hancom.ts.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { reflowSection, glyphWidth } from "../src/render/reflow.js"
import { parseRenderStyles, hwpxAppBuild } from "../src/render/head-styles.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { NS, HEAD, reflowed, tbl } from "./helpers/reflow-hancom.js"

describe("reflow 한컴 조판 규칙 — 개체·컨트롤·다단·하위 목록", () => {
  it("쪽보다 높은 줄도 쪽 중간에서 시작하면 새 쪽 맨 위로", () => {
    const big = tbl(10000).replace(/height="2000"/g, 'height="12000"')
    const root = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>앞</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${big}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    const own = Array.from(ps[1].childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
    assert.equal(Number((own.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")), 0) // 종전엔 1600 에 남았다
  })
  it("줄 바닥이 쪽 바닥과 딱 같으면 다음 쪽으로 넘긴다", () => {
    const at = (bodyH: number) => {
      const paras = Array.from({ length: 4 }, (_, i) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>줄${i}</hp:t></hp:run></hp:p>`).join("")
      const root = createXmlParser().parseFromString(`<hs:sec ${NS}>${paras}</hs:sec>`, "text/xml").documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: bodyH })
      const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
      return Number((ps[3].getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    }
    assert.equal(at(5801), 4800) // 4800 + 1000 < 5801
    assert.equal(at(5800), 0) // 4800 + 1000 = 5800 — 넘친 것(종전엔 그 쪽에 남았다)
  })
  it("쪽 아래 각주 영역은 본문 바닥을 올린다", () => {
    const fn = `<hp:ctrl><hp:footNote number="1"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>주</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    const sixth = (withNote: boolean) => {
      const paras = Array.from({ length: 7 }, (_, i) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>줄${i}</hp:t>${i === 0 && withNote ? fn : ""}</hp:run></hp:p>`).join("")
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${paras}</hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
      const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
      return Number((ps[5].getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    }
    assert.equal(sixth(false), 8000) // 8000 + 1000 ≤ 10000
    assert.equal(sixth(true), 0) // 각주 영역 850 + 567 + 1000 → 바닥 7583, 9000 에 닿는 여섯째 줄은 다음 쪽
  })
  it("각주의 마지막 문단이 떠 있는 표면 표 바닥까지가 각주 높이다", () => {
    const box = `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="10000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSz width="10000" height="3000"/></hp:tc></hp:tr></hp:tbl>`
    const note = (tail: string) => `<hp:ctrl><hp:footNote number="1"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>주</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tail}</hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    const firstOnNext = (tail: string) => {
      const paras = Array.from({ length: 6 }, (_, i) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>줄${i}</hp:t>${i === 0 ? note(tail) : ""}</hp:run></hp:p>`).join("")
      const root = createXmlParser().parseFromString(`<hs:sec ${NS}>${paras}</hs:sec>`, "text/xml").documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
      const own = (p: Element) => Array.from(p.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
      const tops = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(p => Number((own(p).getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")))
      return tops.findIndex((v, i) => i > 0 && v === 0)
    }
    // 각주 둘째 문단이 글이면 줄 바닥 2600: 본문 바닥 5983 에 네 줄(5800)
    assert.equal(firstOnNext("<hp:t>둘</hp:t>"), 4)
    // 표면 표 바닥 1600 + 3000: 본문 바닥 3983 에 두 줄(2600). 줄 바닥만 보면 네 줄이 들어 표가 용지 아래쪽 바깥 여백까지 내려간다
    assert.equal(firstOnNext(`${box}<hp:t/>`), 2)
  })
  it("저장 줄이 있는 앵커 문단의 칸 나눔 표가 칸 안 표 때문에 쪽을 넘으면 다시 짜는 뒤 문단은 그 표가 끝나는 자리 아래다", () => {
    const line = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42000"/></hp:linesegarray>`
    const para = (v: number, body: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${body}</hp:run>${line(v)}</hp:p>`
    const cells = (hs: number[], sub: string) => hs.map((h, r) => `<hp:tr><hp:tc><hp:subList vertAlign="TOP">${sub}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="9000" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr>`).join("")
    const float = (hs: number[], sub: string) => `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="${hs.length}" colCnt="1"><hp:sz width="9000" height="${hs.reduce((a, b) => a + b)}"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>${cells(hs, sub)}</hp:tbl><hp:t/>`
    const next = (inner: number[]) => {
      const box = float([1000], para(0, float(inner, para(0, "<hp:t>칸</hp:t>"))))
      const root = createXmlParser().parseFromString(`<hs:sec ${NS}>${para(0, "<hp:t>앞</hp:t>")}${para(1600, box)}<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>뒤</hp:t></hp:run></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
      const last = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").at(-1)!
      return Number((last.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    }
    // 바깥 표 위 1600, 안쪽 표 위 1741: 2500 짜리 두 행은 6741 + 칸 여백 141 에서 끝난다
    assert.equal(next([2500, 2500]), 6882)
    // 다섯 행이면 셋째 행까지(9241) 첫 쪽, 나머지 두 행은 다음 쪽 141 부터 5141 + 141
    assert.equal(next([2500, 2500, 2500, 2500, 2500]), 5282)
  })
  it("고정 줄 간격 문단은 글자처럼 취급한 표 줄도 그 간격만 나아간다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:lineSpacing type="FIXED" value="1800"/></hh:paraPr></hh:paraProperties>`)
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="1"><hp:run charPrIDRef="0">${tbl(10000).replace('height="2000"', 'height="20000"').replace('height="2000"', 'height="20000"')}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 80000 })
    const segs = Array.from(root.getElementsByTagName("hp:lineseg") as unknown as Element[])
    const seg = segs[segs.length - 1] // 본문 문단 줄(앞은 칸 안 문단)
    const [vs, sp] = ["vertsize", "spacing"].map(a => Number(seg.getAttribute(a)))
    assert.deepEqual([vs, vs + sp], [20566, 1800]) // 표 줄(20000 + 바깥 여백 566)도 고정 간격 1800 만 나아간다
  })
  it("글자처럼 취급하는 글상자는 안 글 높이만큼 줄을 높인다", () => {
    const box = (lines: number) => `<hp:rect textWrap="IN_FRONT_OF_TEXT"><hp:drawText lastWidth="20000"><hp:textMargin left="283" right="283" top="425" bottom="425"/><hp:subList>${Array.from({ length: lines }, (_, i) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>조건${i}</hp:t></hp:run></hp:p>`).join("")}</hp:subList></hp:drawText><hp:sz width="20000" height="1249"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:rect>`
    const nextV = (lines: number) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${box(lines)}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
      const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
      return Number((ps[1].getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    }
    // 한 줄이면 안 글 1000 + 850 = 1850 > sz 1249, 세 줄이면 안 글 바닥 1000 + 2×1600 = 4200 + 850
    assert.equal(nextV(3) - nextV(1), 3200)
  })
  it("쪽에 걸친 문단은 그 줄까지 참조된 각주만 이 쪽 각주 영역에 넣는다", () => {
    const fn = `<hp:ctrl><hp:footNote number="1"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"주".repeat(150)}</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    // 쪽 높이 10000: 앞 문단 넷(0~4800) 뒤 다섯 줄 문단 — 각주 참조는 그 문단 마지막 줄에 있다
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${Array.from({ length: 4 }, () => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>앞</hp:t></hp:run></hp:p>`).join("")}<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(42 * 4 + 5)}</hp:t>${fn}</hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    const own = Array.from(ps[4].childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
    const vps = Array.from(own.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(e => Number(e.getAttribute("vertpos")))
    // 각주(4줄 = 6400 + 850 + 567)는 마지막 줄과 함께 다음 쪽 — 이 쪽에는 각주 없이 6400·8000 두 줄이 든다(종전엔 첫 줄부터 넘겼다)
    assert.deepEqual(vps.slice(0, 2), [6400, 8000])
  })
  it("묶음 개체의 캡션도 개체 높이에 든다", () => {
    const cap = `<hp:caption side="BOTTOM" fullSz="0" width="8504" gap="850" lastWidth="10000"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>그림 1</hp:t></hp:run></hp:p></hp:subList></hp:caption>`
    const cont = `<hp:container textWrap="TOP_AND_BOTTOM"><hp:pic textWrap="TOP_AND_BOTTOM"><hp:sz width="10000" height="5000"/></hp:pic><hp:sz width="10000" height="5000"/><hp:pos treatAsChar="1" vertRelTo="PARA"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${cap}</hp:container>`
    const root = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${cont}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
    const p0 = Array.from(root.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:p")!
    const own = Array.from(p0.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
    assert.equal(Number((own.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertsize")), 6850) // 5000 + 간격 850 + 캡션 줄 1000(종전엔 5000)
  })
  it("쪽 끝 줄이 제 각주와 함께 안 들면 줄은 이 쪽에 남고 각주는 다음 쪽으로 간다", () => {
    const fn = `<hp:ctrl><hp:footNote number="1"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"주".repeat(60)}</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    // 쪽 높이 10000: 앞 문단 셋(0~3200) 뒤 세 줄 문단 4800·6400·…, 각주(2줄 2600 + 850 + 567)는 둘째 줄에 참조
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${Array.from({ length: 3 }, () => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>앞</hp:t></hp:run></hp:p>`).join("")}<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(50)}</hp:t>${fn}<hp:t>${"가".repeat(40)}</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    const own = Array.from(ps[3].childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
    const vps = Array.from(own.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(e => Number(e.getAttribute("vertpos")))
    // 둘째 줄(6400~7400)은 각주와 함께면 바닥 5983 을 넘지만 줄만은 든다 — 이 쪽 끝 줄, 각주와 셋째 줄은 다음 쪽(종전엔 둘째 줄부터 넘겼다)
    assert.deepEqual(vps, [4800, 6400, 0])
  })
  it("쪽 끝 문단의 마지막 줄 각주가 그 쪽에 안 들어 넘어가면 다음 쪽 각주 영역에 든다", () => {
    const fn = `<hp:ctrl><hp:footNote number="1"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"주".repeat(60)}</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    const p = (txt: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${txt}</hp:t></hp:run></hp:p>`
    // 쪽 10000: 앞 문단 넷(0~4800) 뒤 두 줄 문단 6400·8000 — 각주(2줄 2600 + 850 + 567)는 둘째 줄. 줄은 남고 각주는 다음 쪽
    const xml = `<hs:sec ${NS}>${Array.from({ length: 4 }, () => p("앞")).join("")}<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(50)}</hp:t>${fn}<hp:t>가</hp:t></hp:run></hp:p>${Array.from({ length: 5 }, () => p("뒤")).join("")}</hs:sec>`
    const root = createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    const v = (q: Element) => Number((Array.from(q.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    // 다음 쪽 바닥 = 10000 − 4017 = 5983 — 뒤 문단 다섯째(6400)는 그다음 쪽(종전엔 넘어간 각주를 세지 않아 6400 에 남았다)
    assert.deepEqual(ps.slice(5).map(v), [0, 1600, 3200, 4800, 0])
  })
  it("문단 안 표 칸에 붙은 각주도 그 쪽 각주 영역에 든다", () => {
    const fn = `<hp:ctrl><hp:footNote number="1"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>주</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    const cellTbl = (note: string) => `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="10000" height="1000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t>${note}</hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSz width="10000" height="1000"/></hp:tc></hp:tr></hp:tbl>`
    const sixth = (where: "none" | "cell" | "para") => {
      const first = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${cellTbl(where === "cell" ? fn : "")}${where === "para" ? fn : ""}</hp:run></hp:p>`
      const paras = first + Array.from({ length: 6 }, (_, i) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>줄${i + 1}</hp:t></hp:run></hp:p>`).join("")
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${paras}</hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
      const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
      return Number((ps[5].getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    }
    assert.notEqual(sixth("para"), sixth("none")) // 문단 각주는 여섯째 줄을 다음 쪽으로
    assert.equal(sixth("cell"), sixth("para")) // 칸 안 각주도 쪽 바닥을 올린다
  })
  it("단 밖으로 나간 위아래 배치 개체는 글을 밀지 않는다", () => {
    const pic = (ho: number) => `<hp:pic textWrap="TOP_AND_BOTTOM"><hp:sz width="10000" height="20000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0" horzRelTo="COLUMN" horzAlign="CENTER" horzOffset="${ho}"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const nextV = (ho: number) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic(ho)}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
      return Number((root.getElementsByTagName("hp:lineseg")[1] as unknown as Element).getAttribute("vertpos"))
    }
    assert.equal(nextV(0), 20000) // 단 안 그림은 다음 문단을 민다
    assert.equal(nextV(30000), 1600) // 왼쪽 끝 16000 + 30000 > 단 폭 42000 — 빈 줄 다음에 바로
  })
  it("단 나누기(columnBreak) 문단은 새 단 맨 위에서 시작한다", () => {
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>첫 단</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0" columnBreak="1"><hp:run charPrIDRef="0"><hp:t>둘째 단</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
    assert.deepEqual(Array.from(root.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => Number(s.getAttribute("vertpos"))), [0, 0]) // 종전엔 1600
  })
  it("칸 줄은 다 들고 그 칸의 그림만 쪽을 넘으면 표는 갈라지고 그림이 다음 쪽 조각이 된다", () => {
    const pic = `<hp:pic textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES"><hp:sz width="5000" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0" horzRelTo="COLUMN" horzAlign="LEFT" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const tc = (r: number, h: number, body: string) => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${body}</hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="2" colCnt="1"><hp:sz width="10000" height="9000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${tc(0, 8000, `${pic}<hp:t/>`)}${tc(1, 1000, "<hp:t>캡션</hp:t>")}</hp:tbl>`
    const para = (body: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${body}</hp:run></hp:p>`
    const body = Array.from({ length: 4 }, (_, i) => para(`<hp:t>앞${i}</hp:t>`)).join("") + para(`${tbl}<hp:t/>`) + para("<hp:t>뒤</hp:t>")
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${body}</hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    const v = (q: Element) => { const lsa = Array.from(q.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!; return Number((lsa.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")) }
    // 표 6400~: 첫 행의 빈 줄은 이 쪽, 그림 5000 은 다음 쪽 맨 위 — 뒤 문단 = 그림 5000 + 캡션 행 1000(종전엔 표째 넘겨 8000 + 1000)
    assert.deepEqual([v(ps[4]), v(ps[5])], [6400, 6000])
  })
  it("쪽 바닥을 넘는 떠 있는 표(행 단위 나눔)는 넘치는 행부터 다음 쪽으로 — 다음 문단은 남은 행 아래", () => {
    const row = (i: number) => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${i}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`
    const tbl = (pb: string, wrap = "TOP_AND_BOTTOM") => `<hp:tbl textWrap="${wrap}" pageBreak="${pb}" rowCnt="10" colCnt="1"><hp:sz width="${wrap === "SQUARE" ? 42000 : 10000}" height="10000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="141"/>${Array.from({ length: 10 }, (_, i) => row(i)).join("")}</hp:tbl>`
    const nextV = (pb: string, wrap?: string) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl(pb, wrap)}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 7000 })
      const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
      return Number((ps[1].getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    }
    assert.equal(nextV("TABLE"), 4141) // 1쪽 6행(6000 + 141 ≤ 7000, 7행이면 넘침), 2쪽 4행 4000 + outMargin 아래 141
    assert.equal(nextV("NONE"), 1600) // 나누지 않는 표는 쪽보다 높아도 통째로 다음 쪽, 다음 문단은 앵커 쪽에 이어진다(rhwp none_table_declared_fits 한컴 2020 PDF)
    assert.equal(nextV("TABLE", "SQUARE"), 4141) // 본문 폭 어울림 표도 같은 행 나눔
    // 글 있는 문단의 띠 표(오프셋 > 0)도 — 글은 제자리, 다음 문단은 다음 쪽 남은 행 아래
    const band = tbl("TABLE").replace('vertOffset="0"', 'vertOffset="2000"')
    const bdoc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>글</hp:t>${band}</hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
    const broot = bdoc.documentElement as unknown as Element
    reflowSection(broot, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 8000 })
    const bps = Array.from(broot.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    const first = (q: Element) => Number((Array.from(q.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    assert.deepEqual([first(bps[0]), first(bps[1])], [0, 5141]) // 쪽 8000: 1쪽 2000~7000 에 5행, 2쪽 5행 5000 + 141(종전엔 표를 가르지 않아 다음 문단이 새 쪽 0)
    // 글 있는 앵커 문단도 — 앵커 글 줄은 마지막 쪽의 표 아래(종전엔 표만 다음 쪽으로 넘기고 글은 1쪽 맨 위)
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl("TABLE", "SQUARE")}<hp:t>글</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 7000 })
    const p0 = Array.from(root.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:p")!
    const own = Array.from(p0.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
    assert.equal(Number((own.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")), 4141)
  })
  it("새 빌드 저장본(2022 4605·2024 3901 이상)은 휴먼명조 큰따옴표를 반각으로 잰다", () => {
    assert.equal(hwpxAppBuild(`<hv:HCFVersion appVersion="13, 0, 0, 3901 WIN32LEWindows_10"/>`), 3901)
    const half = (major: number, build: number) => [...parseRenderStyles(HEAD, { appMajor: major, appBuild: build }).charPr.values()].every(s => s.halfQuote)
    assert.deepEqual([half(13, 3901), half(12, 4605), half(13, 3050), half(12, 4426)], [true, true, false, false])
    const st = { face: "휴먼명조", height: 1000, ratio: 100, spacing: 0, rel: 100 } as any
    assert.deepEqual(["“", "”"].map(ch => glyphWidth(ch, { ...st, halfQuote: true }).w), [500, 500])
    assert.deepEqual(["‘", "’"].map(ch => glyphWidth(ch, { ...st, halfQuote: true }).w), [312, 312]) // 2024 새 빌드 작은따옴표도 같은 폭(종전 216·588)
    assert.deepEqual(["“", "”"].map(ch => glyphWidth(ch, st).w), [1000, 1000])
    // ‧ 는 반각 따옴표 전 빌드(2024 3901 미만)만 옛 폭 0.173em — 새 빌드는 2024 폭
    assert.equal(glyphWidth("‧", st).w, 172) // 1000 × 0.173 → 172(4 단위 내림)
    assert.notEqual(glyphWidth("‧", { ...st, halfQuote: true }).w, 172)
  })
  it("행마다 칸 폭 합이 다르면 짧은 행의 끝 칸은 열 경계(가장 먼 끝)까지 넓어진다", () => {
    const tc = (c: number, r: number, span: number, w: number, text: string) => `<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="${span}" rowSpan="1"/><hp:cellSz width="${w}" height="1000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
    const tbl = `<hp:tbl rowCnt="2" colCnt="2"><hp:sz width="8000" height="2000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr>${tc(0, 0, 2, 8000, "가")}</hp:tr><hp:tr>${tc(0, 1, 1, 1000, "나")}${tc(1, 1, 1, 6000, "다")}</hp:tr></hp:tbl>`
    const segs = reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p>`)
    assert.deepEqual(segs.slice(1, 4).map(x => x[0][1]), [7716, 1440, 6716]) // 끝 칸 6000 → 8000 − 1000 = 7000(여백 뺀 폭, 종전 5716)
  })
})
