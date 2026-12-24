/**
 * reflow 한컴 조판 규칙, 개체·컨트롤·다단·하위 목록 묶음 (3/4):칸 안 위아래 배치 표·칸 안 나눔(CELL)·머리 행 반복·첫 빈 줄 감추기·미주 단 흐름·갈리는 표의 각주·어울림 그림 쪽 넘김.
 * 공통 머리 XML·도우미는 helpers/reflow-hancom.ts.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { reflowSection } from "../src/render/reflow.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { NS, HEAD } from "./helpers/reflow-hancom.js"

describe("reflow 한컴 조판 규칙 — 개체·컨트롤·다단·하위 목록", () => {
  it("칸 안 위아래 배치 표는 그 문단 글은 두고 다음 문단을 표 바닥 아래로 민다", () => {
    const inner = `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="5000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="200"/><hp:outMargin left="0" right="0" top="100" bottom="100"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="3000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const paras = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}<hp:t>호스트</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p>`
    const outer = `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="20000" height="6000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="20000" height="6000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${outer}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
    const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
    const vps = Array.from(sub.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(q => {
      const lsa = Array.from(q.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
      return Number((lsa.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    })
    assert.deepEqual(vps, [0, 3400]) // 호스트 줄은 제자리, 다음 문단 = 200 + 100 + 3000 + 100(종전엔 줄 끝 1600)
  })
  it("오프셋 둔 표가 첫 행부터 안 들어 통째로 다음 쪽으로 가면 뒤 문단은 이 쪽 바닥까지 이어지고, 다음 쪽 글은 표 아래", () => {
    const row = `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="5000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`
    const t = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="TABLE" rowCnt="1" colCnt="1"><hp:sz width="5000" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="3000"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${row}</hp:tbl>`
    const para = (inner: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`
    // 쪽 높이 6100: 빈 앵커 0, 표 자리 3000~(첫 행 5000 이 안 든다) → 표는 다음 쪽 0~5000. 뒤 문단 1600·3200·4800 은 표 자리를 지나 쪽 바닥까지, 그다음은 다음 쪽 표 아래 5000
    // (한컴 저장본: 통째로 넘어간 표 뒤 글이 이어질 자리가 있던 24곳 모두 표 자리 아래까지 이어진다. rhwp text_footnote_tail 의 61500 자리 표 뒤 일곱 줄이 72940 까지, 다음 쪽 첫 줄 35328 = 표 끝)
    const root = createXmlParser().parseFromString(`<hs:sec ${NS}>${para(`${t}<hp:t/>`)}${["가", "나", "다", "라"].map(x => para(`<hp:t>${x}</hp:t>`)).join("")}</hs:sec>`, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 6100 })
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    const v = (q: Element) => { const lsa = Array.from(q.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!; return Number((lsa.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")) }
    assert.deepEqual(ps.slice(1).map(v), [1600, 3200, 4800, 5000])
  })
  it("앞 문단의 띠에 밀린 문단은 앵커 표도 띠 아래로 함께 옮긴다", () => {
    const t = (vo: number, h: number) => `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="5000" height="${h}"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="${vo}"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    // 글 있는 문단의 오프셋 2000 표 → 띠 [2000, 5000], 다음 빈 문단의 줄(1600 자리)은 띠 아래 5000 — 그 문단의 오프셋 1000 표도 5000 + 1000 에서
    const xml = `<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${t(2000, 3000)}<hp:t>글</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${t(1000, 2000)}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>뒤</hp:t></hp:run></hp:p></hs:sec>`
    const root = createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    const v = (q: Element) => { const lsa = Array.from(q.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!; return Number((lsa.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")) }
    assert.deepEqual([v(ps[1]), v(ps[2])], [5000, 8000]) // 종전엔 표를 1600 + 1000 에 두어 뒤 문단 6600
  })
  it("겹침 허용 위아래 배치 그림만 든 빈 문단은 줄이 그림 아래로 간다", () => {
    const pic = (ov: string) => `<hp:pic textWrap="TOP_AND_BOTTOM"><hp:sz width="5000" height="3000"/><hp:pos treatAsChar="0" allowOverlap="${ov}" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const own = (ov: string) => {
      const root = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic(ov)}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
      return Number((root.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    }
    assert.deepEqual([own("1"), own("0")], [3000, 0])
  })
  it("본문의 공백뿐인 호스트 줄은 개체 세로 오프셋 안에 들면 제자리, 아니면 위아래 배치 표 아래로 간다", () => {
    const ownV = (vo: number) => {
      const inner = `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="5000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="${vo}"/><hp:outMargin left="0" right="0" top="100" bottom="100"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="3000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}<hp:t>    </hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
      const p0 = Array.from(root.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:p")!
      const own = Array.from(p0.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
      return Number((own.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    }
    assert.equal(ownV(300), 3500) // 줄 1000 이 오프셋 300 에 안 든다 — 300 + 100 + 3000 + 100(종전엔 0)
    assert.equal(ownV(2000), 0) // 오프셋 2000 위에 줄이 든다
  })
  it("칸 안 다단은 단 폭으로 채우고 단 나누기 문단은 다음 단 맨 위에서 시작한다", () => {
    const col = `<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="1" sameGap="2000"/></hp:ctrl>`
    const paras = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${col}<hp:t>가</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>나</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0" columnBreak="1"><hp:run charPrIDRef="0"><hp:t>다</hp:t></hp:run></hp:p>`
    const tbl = `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="22000" height="3000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="22000" height="3000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
    const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
    const first = Array.from(sub.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(q => q.getElementsByTagName("hp:lineseg")[0] as unknown as Element)
    // 단 폭 (22000 − 2000) ÷ 2 = 10000, 셋째 문단은 둘째 단 맨 위 0(종전엔 칸 폭 22000 으로 채우고 이어서 아래로)
    assert.deepEqual(first.map(s => [Number(s.getAttribute("vertpos")), Number(s.getAttribute("horzsize"))]), [[0, 10000], [1600, 10000], [0, 10000]])
  })
  it("칸 안 위아래 배치 표 바닥은 다음 문단의 하한 — 호스트 아래 간격을 더하지 않는다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:margin><hc:next value="300" unit="HWPUNIT"/></hh:margin></hh:paraPr></hh:paraProperties>`)
    const inner = `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="5000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="100" bottom="100"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="3000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const paras = `<hp:p paraPrIDRef="1"><hp:run charPrIDRef="0">${inner}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p>`
    const outer = `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="20000" height="9000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="20000" height="9000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${outer}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 80000 })
    const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
    const vps = Array.from(sub.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(q => { const lsa = Array.from(q.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!; return Number((lsa.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")) })
    assert.deepEqual(vps, [0, 3200]) // 표 바닥 100 + 3000 + 100(종전엔 아래 간격 300 을 더해 3500)
  })
  it("칸 안 위아래 배치 표의 호스트가 공백뿐이면 그 줄은 표 아래로 내려간다", () => {
    const inner = `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="5000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="100" bottom="100"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="3000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const vps = (host: string) => {
      const paras = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}<hp:t>${host}</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p>`
      const outer = `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="20000" height="9000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="20000" height="9000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${outer}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
      const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
      return Array.from(sub.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(q => {
        const lsa = Array.from(q.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
        return Number((lsa.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
      })
    }
    assert.deepEqual(vps("   "), [0, 4800, 6400]) // 공백 호스트 줄 = 1600 + 100 + 3000 + 100, 다음 문단은 그 줄 뒤
    assert.deepEqual(vps(""), [0, 1600, 4800]) // 빈 호스트는 줄이 제자리, 다음 문단이 표 아래
  })
  it("칸 안 나눔에서 위아래 배치 표에 밀려 넘어간 문단은 새 쪽 0 에서 시작한다", () => {
    const inner = `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="5000" height="8500"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="8500"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const paras = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}<hp:t>호스트</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p>`
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="16000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="16000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 9000 })
    const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
    const vps = Array.from(sub.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(q => {
      const lsa = Array.from(q.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
      return Number((lsa.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    })
    assert.deepEqual(vps, [0, 0]) // 다음 문단은 표 바닥 8500 + 1000 > 9000 이라 넘어가고, 표 몫 없이 0(종전엔 8500 − 1600 = 6900)
  })
  it("칸 안 나눔에서 앞 문단의 아래 간격은 다음 쪽에 남지 않는다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:margin><hc:next value="1000" unit="HWPUNIT"/></hh:margin></hh:paraPr></hh:paraProperties>`)
    const paras = Array.from({ length: 6 }, (_, i) => `<hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>칸${i}</hp:t></hp:run></hp:p>`).join("")
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="16000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="16000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 9000 })
    const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
    const vps = Array.from(sub.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(q => Number((q.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")))
    // 문단 간격 2600(줄 1000 + 간격 600 + 아래 1000): 0·2600·5200·7800 뒤 다음 쪽 첫 줄은 0(종전엔 앞 문단 아래 간격 1000)
    assert.deepEqual(vps, [0, 2600, 5200, 7800, 0, 2600])
  })
  it("칸 안 나눔에서 갈린 칸 줄은 첫 쪽도 이어진 쪽도 쪽 바닥 위 101(칸 높이 고정 표는 2)까지만 남는다", () => {
    const paras = Array.from({ length: 14 }, (_, i) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸${i}</hp:t></hp:run></hp:p>`).join("")
    const tbl = (fixed: boolean) => `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL"${fixed ? ' noAdjust="1"' : ""} rowCnt="1" colCnt="1"><hp:sz width="10000" height="30000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="30000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const vps = (bodyH: number, fixed = true) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl(fixed)}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: bodyH })
      const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
      return Array.from(sub.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(q => Number((q.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")))
    }
    // 갈라 저장한 칸 줄 1만 1천여 개: 고정 표에서 남은 줄은 바깥 아래 여백 위로 10 이상, 넘어간 줄은 −11 이하. 고정 아닌 표에서 남은 줄은 102 이상,
    // 넘어간 줄은 98 이하. 첫 쪽과 이어진 쪽이 같다
    assert.deepEqual(vps(9002), [0, 1600, 3200, 4800, 6400, 8000, 0, 1600, 3200, 4800, 6400, 8000, 0, 1600])
    assert.deepEqual(vps(9001), [0, 1600, 3200, 4800, 6400, 0, 1600, 3200, 4800, 6400, 0, 1600, 3200, 4800])
    assert.deepEqual(vps(9101, false), vps(9002))
    assert.deepEqual(vps(9100, false), vps(9001))
  })
  it("칸 안 나뉘는 표가 여러 쪽에 걸치면 마지막 쪽의 표 바닥 아래에서 다음 글이 이어진다", () => {
    const row = (r: number) => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>행</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`
    const inner = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="25" colCnt="1"><hp:sz width="5000" height="25000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${Array.from({ length: 25 }, (_, i) => row(i)).join("")}</hp:tbl>`
    const paras = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>뒤</hp:t></hp:run></hp:p>`
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="30000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="30000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    // 안쪽 표는 바깥 칸이 비우는 101 아래로 또 101 을 비운다: 9202 − 202 = 9000
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 9202 })
    const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
    const ps = Array.from(sub.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    const lsa = Array.from(ps[1].childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
    // 쪽마다 9행(9000) — 1·2쪽 18행, 3쪽 7행 뒤 7000(종전엔 남은 16행을 한 쪽에 쌓아 16000)
    assert.equal(Number((lsa.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")), 7000)
  })
  it("칸 안 나눔에서 쪽 바닥을 넘는 나뉘는 표는 드는 행만 남기고 나머지 행 아래에서 다음 글이 이어진다", () => {
    const row = (r: number) => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="2000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`
    const inner = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="2" colCnt="1"><hp:sz width="5000" height="4000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${row(0)}${row(1)}</hp:tbl>`
    const para = (body: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${body}</hp:run></hp:p>`
    const paras = Array.from({ length: 4 }, (_, i) => para(`<hp:t>앞${i}</hp:t>`)).join("") + para(`${inner}<hp:t/>`) + para("<hp:t>뒤</hp:t>")
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="20000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="20000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 9000 })
    const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
    const vps = Array.from(sub.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(q => {
      const lsa = Array.from(q.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
      return Number((lsa.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    })
    // 표 6400~: 첫 행 8400 까지 이 쪽, 둘째 행(2000)은 다음 쪽 — 뒤 문단은 그 아래 2000(종전엔 표째 옮기고 이 쪽 8000)
    assert.deepEqual(vps, [0, 1600, 3200, 4800, 6400, 2000])
  })
  it("칸 안 나눔에서 쪽 바닥을 넘는 위아래 배치 그림은 다음 쪽 맨 위로 가고, 이 쪽 글은 밀리지 않는다", () => {
    const pic = `<hp:pic textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES"><hp:sz width="5000" height="7000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="500" horzRelTo="COLUMN" horzAlign="LEFT" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const para = (body: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${body}</hp:run></hp:p>`
    const paras = para("<hp:t>가</hp:t>") + para(`${pic}<hp:t>호스트</hp:t>`) + Array.from({ length: 5 }, (_, i) => para(`<hp:t>뒤${i}</hp:t>`)).join("")
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="20000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="20000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 9020 })
    const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
    const vps = Array.from(sub.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(q => {
      const lsa = Array.from(q.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
      return Number((lsa.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    })
    // 그림 바닥 1600 + 500 + 7000 = 9100 > 9020 — 뒤 글은 3200 부터 쪽 바닥(첫 쪽 여유 101)까지, 넘친 문단은 다음 쪽 그림(7000, 오프셋 버림) 아래,
    // 거기도 안 드는 다음 문단(8600 + 1000 > 9020 − 100)은 셋째 쪽
    assert.deepEqual(vps, [0, 1600, 3200, 4800, 6400, 7000, 0])
  })
  it("칸 안 나눔은 넘어간 조각을 자르기 직전 줄 끝 기준으로 잰다 — 문단 위 간격도 새 쪽에 남는다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:margin><hc:prev value="1000" unit="HWPUNIT"/></hh:margin></hh:paraPr></hh:paraProperties>`)
    const paras = Array.from({ length: 8 }, (_, i) => `<hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>칸${i}</hp:t></hp:run></hp:p>`).join("")
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="16000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="16000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 9000 })
    const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
    const vps = Array.from(sub.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(q => Number((q.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")))
    // 문단 간격 2600(위 1000 + 줄 1000 + 간격 600): 쪽마다 1000·3600·6200 — 넷째(8800 + 1000 > 9000)부터 다음 쪽
    assert.deepEqual(vps, [1000, 3600, 6200, 1000, 3600, 6200, 1000, 3600])
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    assert.equal(Number((ps[1].getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")), 4600) // 마지막 조각 바닥 3600 + 1000
  })
  it("머리 행 반복 표는 새 쪽마다 머리 행 몫을 빼고 나눈다 — 쪽 나누기 문단의 긴 표도", () => {
    const row = (i: number, head: boolean) => `<hp:tr><hp:tc header="${head ? 1 : 0}"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${i}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`
    const tbl = (rep: string) => `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="TABLE" repeatHeader="${rep}" rowCnt="10" colCnt="1"><hp:sz width="10000" height="10000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${Array.from({ length: 10 }, (_, i) => row(i, i === 0)).join("")}</hp:tbl>`
    const nextV = (rep: string, pageBreak: boolean) => {
      const head = pageBreak ? `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>앞</hp:t></hp:run></hp:p>` : ""
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${head}<hp:p paraPrIDRef="0" pageBreak="${pageBreak ? 1 : 0}"><hp:run charPrIDRef="0">${tbl(rep)}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 7100 }) // 쪽 맨 위에서 시작한 행 나눔 표는 쪽 바닥 100 을 비운다
      const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
      return Number((ps[ps.length - 1].getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    }
    assert.equal(nextV("0", false), 3000) // 1쪽 7행, 2쪽 3행
    assert.equal(nextV("1", false), 4000) // 2쪽에 머리 행 1000 이 먼저 — 남은 3행은 그 아래
    assert.equal(nextV("1", true), 4000) // 쪽 나누기로 새 쪽에서 시작한 표도 그 쪽부터 나뉜다(종전엔 표째 한 쪽으로 쳤다)
  })
  it("칸 안에서 쪽이 갈린 칸의 줄은 새 쪽에서 0 부터 다시 적는다", () => {
    const paras = Array.from({ length: 10 }, (_, i) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸${i}</hp:t></hp:run></hp:p>`).join("")
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="16000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="16000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 7000 })
    const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
    const vps = Array.from(sub.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(q => Number((q.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")))
    // 줄 1000 + 간격 600: 쪽마다 0~4800 네 줄(6400 + 1000 > 7000 인 다섯째부터 다음 쪽), 새 쪽은 0 부터
    assert.deepEqual(vps, [0, 1600, 3200, 4800, 0, 1600, 3200, 4800, 0, 1600])
  })
  it("떠 있는 표가 나뉘어 시작된 새 쪽은 앞 쪽 각주를 각주 영역에 넣지 않는다", () => {
    const row = (i: number) => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${i}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="TABLE" rowCnt="10" colCnt="1"><hp:sz width="10000" height="10000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${Array.from({ length: 10 }, (_, i) => row(i)).join("")}</hp:tbl>`
    const fn = `<hp:ctrl><hp:footNote number="1"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>주</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    const after = (note: boolean) => {
      const tail = Array.from({ length: 4 }, (_, i) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>뒤${i}</hp:t></hp:run></hp:p>`).join("")
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>앞</hp:t>${note ? fn : ""}</hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p>${tail}</hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 11000 })
      return Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").slice(2)
        .map(q => Number((q.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")))
    }
    // 각주 있는 1쪽은 바닥이 2417(850 + 567 + 1000) 올라 표가 6행에서 나뉜다 — 2쪽은 남은 4행 아래 4000 부터, 각주 없이 11000 까지
    assert.deepEqual(after(true), [4000, 5600, 7200, 8800]) // 앞 쪽 각주를 남겨 세면 8800 줄이 8583 을 넘어 셋째 쪽으로 갔다
  })
  it("칸 subList lineWrap=SQUEEZE 면 칸 글은 줄을 바꾸지 않는다(명시적 줄 나눔만)", () => {
    const cell = (wrap: string, inner: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:tbl rowCnt="1" colCnt="1"><hp:sz width="5000" height="1000"/><hp:pos treatAsChar="1"/><hp:tr><hp:tc><hp:subList lineWrap="${wrap}">${inner}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl><hp:t/></hp:run></hp:p>`
    const lines = (wrap: string, t: string) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${cell(wrap, `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run></hp:p>`)}</hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
      return root.getElementsByTagName("hp:subList")[0].getElementsByTagName("hp:lineseg").length
    }
    assert.equal(lines("BREAK", "가".repeat(12)), 3) // 칸 폭 5000 에 1000 짜리 12자 — 세 줄
    assert.equal(lines("SQUEEZE", "가".repeat(12)), 1)
    assert.equal(lines("SQUEEZE", "가가<hp:lineBreak/>가가"), 2)
  })
  it("첫 빈 줄 감추기면 새 쪽 맨 위에 올 빈 문단은 앞 쪽 바닥 아래에 남고, 새 쪽은 다음 글부터", () => {
    const vps = (hide: string, n = 2) => {
      const filled = Array.from({ length: 4 }, () => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p>`).join("")
      const empty = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t> </hp:t></hp:run></hp:p>`
      const sec = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:visibility hideFirstEmptyLine="${hide}"/></hp:secPr><hp:t>가</hp:t></hp:run></hp:p>`
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${sec}${filled}${empty.repeat(n)}<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 8500 })
      return Array.from(root.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => Number(s.getAttribute("vertpos")))
    }
    // 줄 1000·간격 600: 다섯 줄 0~6400, 빈 문단 8000(8000 + 1000 > 8500) 부터 넘친다
    // 빈 문단 둘은 앞 쪽 바닥 아래에 높이 없이 겹치고(한컴 저장본 56197·56197), "다음" 이 새 쪽 맨 위
    assert.deepEqual(vps("1").slice(5), [8000, 8000, 0])
    assert.deepEqual(vps("0").slice(5), [0, 1600, 3200]) // 감추지 않으면 빈 문단부터 새 쪽
    assert.deepEqual(vps("1", 3).slice(5), [8000, 8000, 0, 1600]) // 감추는 건 둘까지 — 셋째 빈 문단은 새 쪽 맨 위
  })
  it("쪽보다 높은 줄은 제자리에 두되, 쪽 바닥 아래에서 시작하면 새 쪽 맨 위로", () => {
    const tall = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="9000"/><hp:pos treatAsChar="1" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="9000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl><hp:t/></hp:run></hp:p>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${tall}${tall}</hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 8500 })
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    const v = (p: Element) => Number((Array.from(p.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    assert.deepEqual(ps.map(v), [0, 0]) // 첫 표(9000 > 8500)는 0 에, 둘째는 첫 표 아래(쪽 바닥 밑)에서 시작하므로 새 쪽 0
  })
  it("칸 안 나눔(CELL) 떠 있는 표는 행을 칸 줄 경계에서 갈라 남은 줄을 다음 쪽 맨 위에 — 다음 문단은 그 아래", () => {
    // 한 칸에 한 줄 문단 10개(줄 1000, 간격 600 → 줄 위 0·1600·…·14400), 칸 여백 141 — 행 15400 + 282
    const paras = Array.from({ length: 10 }, () => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p>`).join("")
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="1000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="141"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="1000"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 7000 })
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    // 1쪽: 141 + 줄 바닥 ≤ 7000 − 141 − 141 인 줄 4개(바닥 5800). 2쪽: 6400 부터 4줄(바닥 12200), 3쪽: 12800 부터 2줄 → 15400 − 12800 + 282 + 141
    assert.equal(Number((ps[1].getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")), 3023)
  })
  it("칸 간격(cellSpacing) 표를 칸 안 나눔으로 가르면 쪽마다 조각 위아래 간격만큼 일찍 끊긴다", () => {
    const cellV = (sp: number) => {
      const paras = Array.from({ length: 10 }, () => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p>`).join("")
      const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1" cellSpacing="${sp}"><hp:sz width="10000" height="1000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="141"/><hp:tr><hp:tc><hp:subList>${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="1000"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 7000 })
      return Array.from(root.getElementsByTagName("hp:subList")[0].getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => Number(s.getAttribute("vertpos")))
    }
    // 간격 0: 1쪽 4줄(바닥 5800 ≤ 7000 − 141 − 141 − 141). 간격 400: 위아래 400 씩 빠져 바닥 5777 까지 — 넷째 줄(5800)부터 다음 쪽
    assert.deepEqual(cellV(0).slice(0, 5), [0, 1600, 3200, 4800, 0])
    assert.deepEqual(cellV(400).slice(0, 4), [0, 1600, 3200, 0])
  })
  it("미주는 본문 끝에서 단 높이로 흘러, 단 바닥을 넘는 줄부터 다음 단 맨 위 0 에서 다시 센다", () => {
    const note = (k: number) => `<hp:ctrl><hp:endNote number="${k}"><hp:subList>${`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p>`.repeat(k === 1 ? 5 : 2)}</hp:subList></hp:endNote></hp:ctrl>`
    const sec = `<hp:secPr><hp:endNotePr><hp:noteSpacing betweenNotes="500" belowLine="300" aboveLine="200"/></hp:endNotePr></hp:secPr>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${sec}${note(1)}${note(2)}<hp:t>가</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 5000 })
    const notes = Array.from(root.getElementsByTagName("hp:endNote") as unknown as Element[]).map(en => Array.from(en.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => Number(s.getAttribute("vertpos"))))
    // 본문 줄 바닥 1000 + 구분선 위 200 + 아래 300 = 1500 에서 시작(줄 1000·간격 600): 1500·3100 은 들고 4700 + 1000 > 5000 부터 다음 단 0.
    // 첫 단 조각은 미주 첫 줄 기준 — 0·1600, 넘긴 뒤는 단 맨 위 기준 0·1600·3200
    assert.deepEqual(notes[0], [0, 1600, 0, 1600, 3200])
    // 둘째 미주는 3200 + 1000 + 미주 사이 500 = 4700 에서 첫 줄부터 넘쳐 다음 단 맨 위에서
    assert.deepEqual(notes[1], [0, 1600])
  })
  it("미주의 위아래 배치 개체가 단 바닥을 넘으면 다음 단 맨 위로 — 이 단의 뒤 글은 개체에 밀리지 않는다", () => {
    const vps = (bodyH: number) => {
      const para = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p>`
      const pic = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:pic textWrap="TOP_AND_BOTTOM"><hp:sz width="5000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic><hp:t/></hp:run></hp:p>`
      const note = `<hp:ctrl><hp:endNote number="1"><hp:subList>${para}${pic}${para}${para}</hp:subList></hp:endNote></hp:ctrl>`
      const sec = `<hp:secPr><hp:endNotePr><hp:noteSpacing betweenNotes="500" belowLine="0" aboveLine="0"/></hp:endNotePr></hp:secPr>`
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${sec}${note}<hp:t>가</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: bodyH })
      return Array.from(root.getElementsByTagName("hp:endNote")[0].getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => Number(s.getAttribute("vertpos")))
    }
    // 미주는 본문 바닥 1000 에서: 줄 0·호스트 1600(그림 1600~4600)·그림 아래 4600·6200 (줄 1000·간격 600)
    assert.deepEqual(vps(100000), [0, 1600, 4600, 6200])
    // 단 5300: 호스트 줄(2600~3600)은 들고 그림 바닥 5600 이 넘친다 — 그림은 다음 단 맨 위(0~3000), 뒤 줄은 밀리지 않은 3200 에 남고
    // 그다음 줄이 다음 단 그림 아래 3000 에서
    assert.deepEqual(vps(5300), [0, 1600, 3200, 3000])
    // 단 5000: 밀리지 않은 줄도 넘쳐(4200 + 1000 > 5000) 다음 단 그림 아래 3000 부터, 그다음 줄(4600 + 1000 > 5000)은 그다음 단 0
    assert.deepEqual(vps(5000), [0, 1600, 3000, 0])
  })
  it("쪽에서 갈리는 떠 있는 표의 칸 안 각주는 앵커 줄과 함께 세지 않고, 행이 놓인 쪽의 각주로 센다", () => {
    const vps = () => {
      const para = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p>`
      const fn = `<hp:ctrl><hp:footNote number="1"><hp:subList>${para}</hp:subList></hp:footNote></hp:ctrl>`
      const tc = (r: number) => `<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${r === 2 ? fn : ""}<hp:t>가</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
      const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="3" colCnt="1"><hp:sz width="10000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${[0, 1, 2].map(r => `<hp:tr>${tc(r)}</hp:tr>`).join("")}</hp:tbl>`
      const sec = `<hp:secPr><hp:footNotePr><hp:noteSpacing betweenNotes="0" belowLine="0" aboveLine="0"/></hp:footNotePr></hp:secPr>`
      const first = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${sec}<hp:t>가</hp:t></hp:run></hp:p>`
      const host = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p>`
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${first}${para.repeat(3)}${host}${para.repeat(4)}</hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 8000 })
      return Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(p => Number((Array.from(p.getElementsByTagName("hp:lineseg") as unknown as Element[]).filter(s => s.parentNode?.parentNode === p)[0])?.getAttribute("vertpos")))
    }
    // 각주(1000)는 셋째 행 칸 안 — 빈 앵커 줄 6400(바닥 7400)은 각주와 함께 안 재 제자리, 표는 첫 행만 이 쪽(7400), 둘째·셋째 행은 다음 쪽 0~2000.
    // 다음 쪽은 셋째 행의 각주 몫만큼 바닥이 8000 → 7000 — 뒤 문단 2000·3600·5200, 6800(+ 1000 > 7000)은 그다음 쪽
    assert.deepEqual(vps(), [0, 1600, 3200, 4800, 6400, 2000, 3600, 5200, 0])
  })
  it("갈리는 표의 칸 안 각주는 행을 막지 않는다. 첫 쪽 조각 아래에 드는 각주까지 그 쪽, 나머지는 표가 끝나는 쪽의 바닥을 올린다", () => {
    const para = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p>`
    const fn = (lines: number) => `<hp:ctrl><hp:footNote number="1"><hp:subList>${para.repeat(lines)}</hp:subList></hp:footNote></hp:ctrl>`
    const tc = (r: number, note: string) => `<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${note}<hp:t>가</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="2000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
    /** 1600 에서 시작하는 높이 2000 인 다섯 행 표. 첫 두 행 칸에 줄 수가 notes 인 각주. 최상위 문단마다 첫 줄 자리 */
    const vps = (notes: number[], bodyH: number, tail = "<hp:t/>") => {
      const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="TABLE" rowCnt="5" colCnt="1"><hp:sz width="10000" height="10000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${[0, 1, 2, 3, 4].map(r => `<hp:tr>${tc(r, notes[r] ? fn(notes[r]) : "")}</hp:tr>`).join("")}</hp:tbl>`
      const sec = `<hp:secPr><hp:footNotePr><hp:noteSpacing betweenNotes="0" belowLine="0" aboveLine="0"/></hp:footNotePr></hp:secPr>`
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${sec}<hp:t>가</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}${tail}</hp:run></hp:p>${para.repeat(6)}</hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: bodyH })
      return Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(p => Number((Array.from(p.getElementsByTagName("hp:lineseg") as unknown as Element[]).filter(s => s.parentNode?.parentNode === p)[0])?.getAttribute("vertpos")))
    }
    // 본문 10000: 네 행(9600)까지 첫 쪽, 표는 둘째 쪽 2000 에서 끝난다. 각주 높이는 두 줄 2600, 한 줄 1000 이라 첫 쪽 400 에 안 들고 둘째 쪽 바닥이 6400
    assert.deepEqual(vps([2, 1], 10000), [0, 1600, 2000, 3600, 5200, 0, 1600, 3200])
    // 본문 11400: 첫 쪽 조각 아래 1800 에 한 줄 각주(1000)만 들고, 두 줄 각주는 둘째 쪽 바닥을 8800 으로 올린다
    assert.deepEqual(vps([1, 2], 11400), [0, 1600, 2000, 3600, 5200, 6800, 0, 1600])
    // 첫 각주가 안 들면 뒤 각주도 다음 쪽이다(둘째 쪽 바닥 7800)
    assert.deepEqual(vps([2, 1], 11400), [0, 1600, 2000, 3600, 5200, 0, 1600, 3200])
    // 같은 문단에서 표 뒤에 단 각주도 칸 안 각주 다음 차례로 함께 넘어간다
    assert.deepEqual(vps([1], 10000, fn(2) + "<hp:t/>"), [0, 1600, 2000, 3600, 5200, 0, 1600, 3200])
  })
  it("쪽 내용 바닥 아래에 다 안 드는 각주는 남는 몫이 다음 쪽 각주 영역으로 이어진다", () => {
    const para = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p>`
    const fn = `<hp:ctrl><hp:footNote number="1"><hp:subList>${para.repeat(12)}</hp:subList></hp:footNote></hp:ctrl>`
    const sec = `<hp:secPr><hp:footNotePr><hp:noteSpacing betweenNotes="0" belowLine="0" aboveLine="0"/></hp:footNotePr></hp:secPr>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${sec}${fn}<hp:t>가</hp:t></hp:run></hp:p>${para.repeat(3)}</hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
    const vps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(p => Number((Array.from(p.getElementsByTagName("hp:lineseg") as unknown as Element[]).filter(s => s.parentNode?.parentNode === p)[0])?.getAttribute("vertpos")))
    // 각주 18600(열두 줄)은 첫 쪽 내용 바닥 1000 아래 9000 에 안 들어 9600 이 다음 쪽으로 — 둘째 쪽에 남는 400 에는 첫 줄(1000)도 안 들어
    // 그 쪽은 각주만이고(rhwp issue9014 footnote-60·100-lines 한컴 2020 PDF: 넘어온 각주가 채운 쪽에 본문 줄이 없다), 뒤 문단은 각주 없는 셋째 쪽 0 부터
    assert.deepEqual(vps, [0, 0, 1600, 3200])
  })
  it("글머리표 문단인 빈 호스트의 떠 있는 위아래 배치 표는 줄이 표 아래로 간다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:heading type="BULLET" idRef="1" level="0"/><hh:breakSetting breakNonLatinWord="KEEP_WORD"/></hh:paraPr></hh:paraProperties>`)
      .replace("<hh:charProperties>", `<hh:bullets itemCnt="1"><hh:bullet id="1" char="가" useImage="0"><hh:paraHead level="0" autoIndent="1" textOffsetType="PERCENT" textOffset="50" charPrIDRef="4294967295"/></hh:bullet></hh:bullets><hh:charProperties>`)
    const vps = (pp: number) => {
      const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="3000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p><hp:p paraPrIDRef="${pp}"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 60000 })
      return Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(p => Number((Array.from(p.getElementsByTagName("hp:lineseg") as unknown as Element[]).filter(s => s.parentNode?.parentNode === p)[0])?.getAttribute("vertpos")))
    }
    assert.deepEqual(vps(0), [0, 1600, 4600]) // 글머리표 없는 빈 호스트: 줄은 표 위(제자리), 다음 문단이 표 아래
    assert.deepEqual(vps(1), [0, 4600, 6200]) // 글머리표 빈 호스트: 줄이 표 아래 4600, 다음 문단은 그 줄 다음
  })
  it("쪽 바닥을 넘어 다음 쪽으로 옮겨 간 어울림 그림은 세로 오프셋 없이 그 쪽 위를 막는다", () => {
    const pic = `<hp:pic textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:sz width="20000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" horzAlign="LEFT" vertOffset="1000" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const para = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p>`
    const host = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic}<hp:t>가</hp:t></hp:run></hp:p>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${para.repeat(5)}${host}${para.repeat(4)}</hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
    const segs = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(p => (Array.from(p.getElementsByTagName("hp:lineseg") as unknown as Element[]))[0])
    // 그림(오프셋 1000, 9000~12000)은 쪽 바닥 10000 을 넘어 다음 쪽 0~3000 을 막는다 — 0·1600 줄은 그림 오른쪽, 3200 줄은 온 폭(종전엔 오프셋까지 4000)
    assert.deepEqual(segs.map(s => [Number(s.getAttribute("vertpos")), Number(s.getAttribute("horzpos"))]).slice(6), [[0, 20000], [1600, 20000], [3200, 0], [4800, 0]])
  })
})
