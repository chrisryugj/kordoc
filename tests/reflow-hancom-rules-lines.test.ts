/**
 * reflow 한컴 조판 규칙, 개체·컨트롤·다단·하위 목록 묶음 (4/4):줄 간격·줄 높이·쪽 넘김 단위·문단 번호·문단 보호·어울림 그림 옆 줄·줄 나눔 규칙·글꼴 폭표·칸 높이.
 * 공통 머리 XML·도우미는 helpers/reflow-hancom.ts.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { hancomCharWidth, faceClassForReflow } from "../src/hwpx/text-metrics.js"
import { fontAdvanceEm1000 } from "../src/hwpx/font-metrics.js"
import { simulateWrap as wrap } from "../src/hwpx/text-metrics.js"
import { reflowSection } from "../src/render/reflow.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { NS, HEAD, reflowed } from "./helpers/reflow-hancom.js"

describe("reflow 한컴 조판 규칙 — 개체·컨트롤·다단·하위 목록", () => {
  it("앞 문단 어울림 개체 옆 틈에 안 드는 인라인 개체로 시작하는 문단은 개체 아래에서 시작한다", () => {
    const pic = `<hp:pic textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:sz width="20000" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const tbl = (w: number) => `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="${w}" height="1000"/><hp:pos treatAsChar="1" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const v = (w: number) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic}<hp:t>가</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl(w)}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 60000 })
      const p1 = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")[1]
      const lsa = Array.from(p1.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
      return Number((lsa.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos"))
    }
    assert.equal(v(30000), 5000) // 틈 22000 에 폭 30000 표가 안 들어 그림 바닥 5000 부터
    assert.equal(v(15000), 1600) // 드는 표는 그림 옆 제자리
  })
  it("문단 여백 unit=\"CHAR\" 값 하나는 바탕글 글자 크기의 1/200 이다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="400" unit="CHAR"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="53" unit="CHAR"/><hc:next value="0" unit="HWPUNIT"/></hh:margin></hh:paraPr></hh:paraProperties>`)
    const of = (h: string): number[] => { const g = parseRenderStyles(h).paraGeom.get("1")!; return [g.marginLeft, g.spaceBefore] }
    assert.deepEqual(of(head), [2000, 265]) // 한컴 저장본: 왼쪽 400 → horzpos 2000, 위 간격 53 → 첫 줄 265
    // 한컴 2020 PDF(rhwp issue7816 base_style_charpr_20pt): 바탕글이 20pt 면 두 배다. 글자 모양 0 이나 다른 스타일의 크기는 보지 않는다
    const base = (ref: number): string => head.replace("</hh:charProperties>", `<hh:charPr id="2" height="2000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>`)
      .replace("</hh:refList>", `<hh:styles><hh:style id="0" type="PARA" name="바탕글" paraPrIDRef="0" charPrIDRef="${ref}"/><hh:style id="1" type="PARA" name="본문" paraPrIDRef="0" charPrIDRef="${2 - ref}"/></hh:styles></hh:refList>`)
    assert.deepEqual([of(base(2)), of(base(0))], [[4000, 530], [2000, 265]])
    // 한컴 저장 lineseg: 바탕글 14pt 문서(kps-ai)의 왼쪽 100 은 700, 12pt 문서(1051000-201000050)는 600. 줄 기록에 적으므로 정수로 만든다(10.5pt 의 53 은 278.25)
    const at = (height: number): number[] => of(base(2).replace('height="2000"', `height="${height}"`))
    assert.deepEqual([at(1400), at(1200), at(1050)], [[2800, 371], [2400, 318], [2100, 278]])
  })
  it("글자처럼 취급하는 수식은 outMargin 좌우까지 폭으로 친다", () => {
    const eq = (om: number) => `<hp:equation baseLine="85"><hp:sz width="900" height="1000"/><hp:pos treatAsChar="1"/><hp:outMargin left="${om}" right="${om}" top="0" bottom="0"/><hp:script>x</hp:script></hp:equation>`
    const lines = (om: number) => reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(41)}</hp:t>${eq(om)}</hp:run></hp:p>`)[0].length
    assert.equal(lines(0), 1) // 41000 + 900 ≤ 42000
    assert.equal(lines(56), 2) // 41000 + 56 + 900 + 56 > 42000 — 종전엔 표만 outMargin 을 셌다
  })
  it("각주·미주 본문 참조 번호는 글자 크기의 3/4 로 그 글 폭을 차지한다", () => {
    const fn = `<hp:ctrl><hp:footNote number="1"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>주</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    const body = (tail: string) => reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(40)}</hp:t>${fn}<hp:t>${tail}</hp:t></hp:run></hp:p>`)[0].length
    // 남은 2000 에 3/4 크기 "1)"(724)
    assert.equal(body(")))"), 1) // + ")))"(1128) 은 든다 — 본래 크기(972)면 넘친다
    assert.equal(body("가)"), 2) // + "가)"(1376) 는 넘친다 — 위첨자 16/25(620)면 들었다
  })
  it("줄 간격 몫은 4 단위로 0에서 먼 쪽 반올림 — 100% 미만이면 음수로 겹쳐 올라온다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="155"/></hh:paraPr><hh:paraPr id="2"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="90"/></hh:paraPr></hh:paraProperties>`)
      .replace(`<hh:charPr id="1" height="1000">`, `<hh:charPr id="2" height="1400"><hh:fontRef hangul="0" latin="0"/></hh:charPr><hh:charPr id="3" height="1500"><hh:fontRef hangul="0" latin="0"/></hh:charPr><hh:charPr id="4" height="1250"><hh:fontRef hangul="0" latin="0"/></hh:charPr><hh:charPr id="1" height="1000">`)
    const vert = (pp: number, cpr: number) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="${pp}"><hp:run charPrIDRef="${cpr}"><hp:t>${"가".repeat(60)}</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 80000 })
      return Array.from(root.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => [Number(s.getAttribute("vertpos")), Number(s.getAttribute("spacing"))])
    }
    assert.deepEqual(vert(1, 2).slice(0, 2), [[0, 772], [2172, 772]]) // 1400 × 55% = 770 → 772
    assert.equal(vert(0, 4)[0][1], 748) // ⌊1250/4⌋ = 312 × 60% = 187.2 → 4 × 187 — 1250 × 60% = 750 이 아니다
    const v90 = vert(2, 3)
    assert.deepEqual(v90[0], [0, -152]) // 1500 × −10% = −150 → −152
    assert.equal(v90[v90.length - 1][0], v90[v90.length - 2][0] + 1500 - 152) // 다음 문단도 음수 몫만큼 올라온다
  })
  it("줄 높이·기준선은 그 줄의 가장 큰 글자·개체로 — 수식은 baseLine%, 세로 가운데 정렬은 줄 가운데, 아래 정렬은 줄 바닥", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT" vertical="CENTER"/></hh:paraPr><hh:paraPr id="2"><hh:align horizontal="LEFT" vertical="BOTTOM"/></hh:paraPr></hh:paraProperties>`)
      .replace(`<hh:charPr id="1" height="1000">`, `<hh:charPr id="2" height="1500"><hh:fontRef hangul="0" latin="0"/></hh:charPr><hh:charPr id="1" height="1000">`)
    const segs = (body: string) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${body}</hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 80000 })
      return Array.from(root.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => ["vertsize", "baseline", "spacing"].map(a => Number(s.getAttribute(a))))
    }
    // 글자 1000 run + 문단 끝 빈 1500 run → 줄 높이 1500, 간격 몫도 1500 기준(160% → 900)
    assert.deepEqual(segs(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가나</hp:t></hp:run><hp:run charPrIDRef="2"><hp:t/></hp:run></hp:p>`), [[1500, 1275, 900]])
    const eq = (h: number, bl: number) => `<hp:equation baseLine="${bl}"><hp:sz width="1000" height="${h}"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:script>x</hp:script></hp:equation>`
    // 수식 1650@51·1050@88: 높이는 1650(합 아님), 기준선은 윗부분 최대 round(1050 × 0.88) = 924
    assert.deepEqual(segs(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${eq(1650, 51)}${eq(1050, 88)}<hp:t/></hp:run></hp:p>`)[0].slice(0, 2), [1650, 924])
    assert.deepEqual(segs(`<hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>가나</hp:t></hp:run></hp:p>`)[0].slice(0, 2), [1000, 500]) // 세로 가운데
    assert.deepEqual(segs(`<hp:p paraPrIDRef="2"><hp:run charPrIDRef="0"><hp:t>가나</hp:t></hp:run></hp:p>`)[0].slice(0, 2), [1000, 1000]) // 세로 아래 — 줄 바닥
  })
  it("쪽 넘김은 줄 단위 — 넘친 줄부터 새 쪽 0, 문단째 넘길 땐 문단 위 간격을 남기고, 외톨이줄 보호면 첫 줄만 남기지 않는다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:breakSetting breakNonLatinWord="KEEP_WORD" widowOrphan="1"/></hh:paraPr><hh:paraPr id="2"><hh:align horizontal="LEFT"/><hh:breakSetting breakNonLatinWord="KEEP_WORD"/><hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar"><hh:margin><hc:prev value="800"/></hh:margin></hp:case></hp:switch></hh:paraPr></hh:paraProperties>`)
    const vps = (body: string) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${body}</hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 10000 })
      return Array.from(root.getElementsByTagName("hp:p") as unknown as Element[]).map(p => Array.from(p.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => Number(s.getAttribute("vertpos"))))
    }
    const para = (pp: number, n: number) => `<hp:p paraPrIDRef="${pp}"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(42 * n)}</hp:t></hp:run></hp:p>`
    // 줄 pitch 1600: 앞 문단 5줄(0~6400) 뒤 3줄 문단 — 8000·9600(+1000 > 10000) → 9600 줄부터 새 쪽
    assert.deepEqual(vps(para(0, 5) + para(0, 3))[1], [8000, 0, 1600])
    assert.deepEqual(vps(para(0, 5) + para(1, 3))[1], [0, 1600, 3200]) // 외톨이줄 보호 — 첫 줄 하나만 남기지 않는다
    assert.deepEqual(vps(para(0, 6) + para(2, 1))[1], [800]) // 9600 + 800 넘침 → 새 쪽, 문단 위 간격 800 은 남는다
  })
  it("서울한강체는 PDF 실측 폭표 — 한글 글자마다 850~920, 숫자 540", async () => {
    const T = await import("../src/hwpx/text-metrics.js")
    const fc = T.faceClassForReflow("08서울한강체 L")
    assert.deepEqual(["가", "리", "1", "("].map(c => T.hancomCharWidth(c, 1000, 100, 0, fc)), [912, 852, 540, 336])
  })
  it("HYSinMyeongJo-Medium 괄호·숫자, KoPub돋움 가운뎃점은 한컴 PDF /W 폭", async () => {
    const T = await import("../src/hwpx/text-metrics.js")
    const hy = T.faceClassForReflow("HYSinMyeongJo-Medium"), kp = T.faceClassForReflow("KoPub돋움체 Light")
    assert.deepEqual(["(", ")", ",", "0"].map(c => T.hancomCharWidth(c, 1000, 100, 0, hy)), [500, 500, 292, 624])
    assert.equal(T.hancomCharWidth("·", 1000, 100, 0, kp), 452)
  })
  it("문단 번호 — 수준별로 문서 순서대로 세고, 머리 글 폭 + 간격만큼 좁게 채운다", async () => {
    const { nextParaHead, formatHeadNumber } = await import("../src/render/para-number.js")
    const { DEFAULT_PARA_GEOM: DEFAULT_GEOM } = await import("../src/render/head-styles.js")
    // 하 다음은 거(가~하를 ㅏ·ㅓ·ㅗ… 차례로, rhwp format_hangul_ganada 와 파서 hangulOrdinal 과 같다. 종전 렌더는 가로 되풀이)
    assert.deepEqual([1, 2, 14, 15, 29].map(n => formatHeadNumber(n, "HANGUL_SYLLABLE")), ["가", "나", "하", "거", "고"])
    assert.equal(formatHeadNumber(3, "CIRCLED_DIGIT"), "③")
    assert.equal(formatHeadNumber(4, "ROMAN_CAPITAL"), "IV")
    // 원 라틴·한글/한자 숫자·원 한자 숫자·갑을병·甲乙丙 (종전: 아라비아 숫자, IDEOGRAPH 는 11부터 "11")
    assert.deepEqual([1, 27].map(n => formatHeadNumber(n, "CIRCLED_LATIN_CAPITAL")), ["Ⓐ", "Ⓐ"])
    assert.deepEqual([2, 26].map(n => formatHeadNumber(n, "CIRCLED_LATIN_SMALL")), ["ⓑ", "ⓩ"])
    assert.deepEqual([1, 10, 11, 20].map(n => formatHeadNumber(n, "HANGUL_PHONETIC")), ["일", "십", "십일", "이십"])
    assert.deepEqual([1, 10, 11].map(n => formatHeadNumber(n, "IDEOGRAPH")), ["一", "十", "十一"])
    assert.deepEqual([1, 10, 11].map(n => formatHeadNumber(n, "CIRCLED_IDEOGRAPH")), ["㊀", "㊉", "㊀"])
    assert.deepEqual([1, 3, 10, 11].map(n => formatHeadNumber(n, "DECAGON_CIRCLE")), ["갑", "병", "계", "갑"])
    assert.deepEqual([1, 3, 10, 11].map(n => formatHeadNumber(n, "DECAGON_CIRCLE_HANJA")), ["甲", "丙", "癸", "甲"])
    const look = { offset: 50, offsetPct: true, autoIndent: true, widthAdjust: 0 }, para = {} as Element
    const heads = new Map([[1, { text: "^1.", format: "DIGIT", start: 1, ...look }], [2, { text: "^1.^2)", format: "HANGUL_SYLLABLE", start: 1, ...look }]])
    const g = (level: number) => ({ ...DEFAULT_GEOM, number: { id: "1", level, heads } })
    const c = new Map()
    assert.deepEqual([g(1), g(2), g(2), g(1), g(2)].map(x => nextParaHead(c, x, para)?.ch), ["1.", "1.가)", "1.나)", "2.", "2.가)"])
    // 수준 숫자 없는 ^ 는 찍지 않는다 — 머리 "^  □" 는 "  □"
    const lone = new Map([[1, { text: "^  □", format: "DIGIT", start: 1, ...look }]])
    assert.equal(nextParaHead(new Map(), { ...DEFAULT_GEOM, number: { id: "2", level: 1, heads: lone } }, para)?.ch, "  □")
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:heading type="NUMBER" idRef="1" level="0"/><hh:breakSetting breakNonLatinWord="KEEP_WORD"/></hh:paraPr></hh:paraProperties>`)
      .replace("<hh:charProperties>", `<hh:numberings itemCnt="1"><hh:numbering id="1" start="0"><hh:paraHead start="1" level="1" autoIndent="1" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295">가^1</hh:paraHead></hh:numbering></hh:numberings><hh:charProperties>`)
    // 머리 "가1" — 바탕 한글 1000 + 숫자 + 간격 500 → 첫 줄과 둘째 줄 모두 42자 미만
    const [p] = reflowed(`<hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(90)}</hp:t></hp:run></hp:p>`, 42000, head)
    assert.ok(p[1][0] < 42 && p[2][0] - p[1][0] < 42, JSON.stringify(p.map(s => s[0])))
  })
  it("문단 보호·다음 문단과 함께·문단 앞 쪽 나눔", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:breakSetting breakNonLatinWord="KEEP_WORD" keepLines="1"/></hh:paraPr><hh:paraPr id="2"><hh:align horizontal="LEFT"/><hh:breakSetting breakNonLatinWord="KEEP_WORD" keepWithNext="1"/></hh:paraPr><hh:paraPr id="3"><hh:align horizontal="LEFT"/><hh:breakSetting breakNonLatinWord="KEEP_WORD" pageBreakBefore="1"/></hh:paraPr></hh:paraProperties>`)
    const vps = (body: string) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${body}</hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 10000 })
      return Array.from(root.getElementsByTagName("hp:p") as unknown as Element[]).map(p => Array.from(p.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => Number(s.getAttribute("vertpos"))))
    }
    const para = (pp: number, n: number) => `<hp:p paraPrIDRef="${pp}"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(42 * n)}</hp:t></hp:run></hp:p>`
    assert.deepEqual(vps(para(0, 5) + para(1, 3))[1], [0, 1600, 3200]) // 쪽에 걸칠 문단을 통째로
    assert.deepEqual(vps(para(0, 5) + para(2, 1) + para(0, 3)).slice(1), [[0], [1600, 3200, 4800]]) // 다음 문단 첫 줄이 넘치면 앞 문단도 함께 새 쪽
    assert.deepEqual(vps(para(0, 1) + para(3, 1))[1], [0])
  })
  it("떠 있는 위아래 개체 — 글 없는 문단은 줄이 제자리·개체가 다음 문단을 밀고, 쪽 아래에 붙은 개체는 그 쪽 바닥을 올린다", () => {
    const fl = (h: number, rel: string, align: string) => `<hp:tbl rowCnt="1" colCnt="1" textWrap="TOP_AND_BOTTOM"><hp:sz width="10000" height="${h}"/><hp:pos treatAsChar="0" vertRelTo="${rel}" vertAlign="${align}" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSz width="10000" height="${h}"/></hp:tc></hp:tr></hp:tbl>`
    const vps = (body: string) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${body}</hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
      return Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(p => Array.from(p.getElementsByTagName("hp:lineseg") as unknown as Element[]).filter(sg => (sg.parentNode as Element).parentNode === p).map(sg => Number(sg.getAttribute("vertpos"))))
    }
    const text = (t: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run></hp:p>`
    assert.deepEqual(vps(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${fl(3000, "PARA", "TOP")}<hp:t/></hp:run></hp:p>${text("다음")}`), [[0], [3000]])
    assert.deepEqual(vps(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${fl(3000, "PARA", "TOP")}<hp:t>글</hp:t></hp:run></hp:p>`), [[3000]])
    assert.deepEqual(vps(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${fl(3000, "PAGE", "TOP")}<hp:t>글</hp:t></hp:run></hp:p>`), [[3000]]) // 쪽 위에 붙은 표 아래부터
    // 인라인 그림도 줄 내용 — 떠 있는 표 아래로 내려간다(한컴 저장본 보도자료 머리: 인라인 표 줄 5307 = 떠 있는 표 4741 + 바깥 566)
    const inl = `<hp:pic><hp:sz width="2000" height="1000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    assert.deepEqual(vps(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${fl(3000, "PARA", "TOP")}${inl}<hp:t/></hp:run></hp:p>`), [[3000]])
    // 앵커 글자가 둘째 줄에 있는 개체는 그 줄 위에 끼고, 첫 줄은 제자리(한컴 저장본 연락처 문단: 첫 줄 56218, 둘째 줄 = 첫 줄 끝 + 개체 4330)
    assert.deepEqual(vps(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(43)}</hp:t>${fl(3000, "PARA", "TOP")}<hp:t>나</hp:t></hp:run></hp:p>`), [[0, 4600]])
    // 글 시작보다 아래(vertOffset 2000)에 놓인 개체는 글을 밀지 않고 띠가 된다 — 띠(2000~5000)와 겹치는 줄부터 띠 아래, 다음 문단도 그 아래
    const low = fl(3000, "PARA", "TOP").replace(`vertOffset="0"`, `vertOffset="2000"`)
    assert.deepEqual(vps(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${low}<hp:t>${"가".repeat(42 * 3)}</hp:t></hp:run></hp:p>${text("다음")}`), [[0, 5000, 6600], [8200]])
    // 줄 pitch 1600: 앞 문단 4줄(0~4800) 다음, 쪽 아래 표 4000 이 붙은 문단 6400 + 1000 + 600 > 10000 − 4000 → 새 쪽
    assert.deepEqual(vps(text("가".repeat(42 * 4)) + `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${fl(4000, "PAGE", "BOTTOM")}<hp:t>결재</hp:t></hp:run></hp:p>`)[1], [0])
  })
  it("2단 구역의 각주는 단 폭으로 채운다", () => {
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:ctrl><hp:colPr colCount="2" sameSz="1" sameGap="2000"/></hp:ctrl><hp:ctrl><hp:footNote><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(30)}</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl><hp:t>본문</hp:t></hp:run></hp:p>`
    const ps = reflowed(body)
    assert.deepEqual(ps[1].map(s => s[1]), [20000, 20000])
  })
  it("어울림 그림 옆 줄은 그림 폭 + 바깥 여백만큼 좁아지고, 그림 아래부터는 본문 폭", () => {
    const pic = `<hp:pic textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:sz width="12000" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="1000" top="0" bottom="0"/></hp:pic>`
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic}<hp:t>${"가".repeat(90)}</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(50)}</hp:t></hp:run></hp:p>`
    const [p1, p2] = reflowed(body)
    // 줄 간격 1600 — 0·1600·3200·4800 줄이 그림(0~5000)과 겹친다: 4줄 × 29자 > 90자
    assert.deepEqual(p1.map(s => [s[1], s[2]]), [[29000, 13000], [29000, 13000], [29000, 13000], [29000, 13000]].slice(0, p1.length))
    assert.ok(p1.length >= 3)
    assert.deepEqual([...new Set(p2.map(s => s[1]))], [42000])
  })
  it("위첨자는 크기 16/25 로 잰다", () => {
    const sup = (n: number) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="1"><hp:t>${"가".repeat(n)}</hp:t></hp:run></hp:p>`
    assert.deepEqual(reflowed(sup(70))[0].map(s => s[0]), [0, 65]) // 4·MulDiv(1000, ⌊640/4⌋, 1000) = 640 → 42000 ÷ 640 = 65자
  })
  it("공백에서 이미 줄 폭에 닿았으면 줄이 끝나고, 공백은 두 칸까지만 남는다", () => {
    const text = "가가 " + "나".repeat(3) + "      다다"
    const widths = [...text].map(c => (c === " " ? 50 : 100))
    // "가가 나나나" = 550 ≥ 550 → 첫 공백에서 줄 끝, 공백 둘은 남고 셋째부터 다음 줄
    assert.deepEqual(wrap(text, 550, 550, 1000, 100, "charAll", { widths, kinsoku: "hancom" }).starts, [0, 8])
    // condense 로 남는 폭이 있어도 다음 낱말은 새로 시작하지 못한다
    const t2 = "가가 나나 다다"
    const w2 = [...t2].map(c => (c === " " ? 50 : 100))
    assert.deepEqual(wrap(t2, 440, 440, 1000, 100, "charAll", { widths: w2, condensePct: 100, kinsoku: "hancom" }).starts, [0, 6])
  })
  it("breakLatinWord=BREAK_WORD 면 영문 단어도 글자 단위로 끊는다 (한컴 저장본 좁은 칸 \"Unit P|rice\")", () => {
    const text = "Unit Price", widths = [...text].map(() => 500)
    assert.deepEqual(wrap(text, 3344, 3344, 1000, 100, "keep", { widths, kinsoku: "hancom" }).starts, [0, 5])
    assert.deepEqual(wrap(text, 3344, 3344, 1000, 100, "keep", { widths, kinsoku: "hancom", latinBreak: true }).starts, [0, 6])
  })
  it("한컴 사용자 기호(보충 사용 영역)는 폭표 글꼴에서도 반각 0.5em", () => {
    const sym = String.fromCodePoint(0xf080f) // HWP3 기호 글자
    for (const face of ["한양신명조", "명조", "함초롬바탕"]) assert.equal(hancomCharWidth(sym, 1000, 100, 0, faceClassForReflow(face)), 500, face)
  })
  it("내어쓰기로 남는 폭이 한 글자도 안 되면 둘째 줄부터도 온 폭으로 채운다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:breakSetting breakNonLatinWord="KEEP_WORD"/><hh:margin><hc:intent value="-10000" unit="HWPUNIT"/></hh:margin></hh:paraPr></hh:paraProperties>`)
    const [p] = reflowed(`<hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(12)}</hp:t></hp:run></hp:p>`, 8000, head)
    assert.deepEqual(p.map(sg => sg[0]), [0, 8]) // 종전엔 폭 500 으로 묶여 [0, 8, 9, 10, 11]
  })
  it("용지 기준 어울림 그림 옆 줄은 그림 오른쪽(바깥 여백 포함)부터 남는 폭으로 찬다", () => {
    const head = HEAD
    const pic = `<hp:pic id="1" textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:sz width="20000" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="5668" horzOffset="8504"/><hp:outMargin left="500" right="500" top="0" bottom="0"/></hp:pic>`
    const xml = `<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="59528" height="84188"><hp:margin left="8504" right="8504" top="5668" bottom="4252" header="0" footer="0" gutter="0"/></hp:pagePr></hp:secPr>${pic}<hp:t>${"가".repeat(60)}</hp:t></hp:run></hp:p></hs:sec>`
    const doc = createXmlParser().parseFromString(xml, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 42520, BODY_H: 70000 })
    const segs = Array.from(root.getElementsByTagName("hp:lineseg")).map(s => [Number(s.getAttribute("horzpos")), Number(s.getAttribute("horzsize"))])
    assert.deepEqual(segs[0], [21000, 21520]) // 그림 0 + 바깥 500 + 20000 + 500 = 21000 부터 42520 − 21000
  })
  it("줄 간격에 영향을 주는 글자처럼 취급한 표는 줄 간격 %를 표까지 든 줄 높이에 곱한다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="2"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="140"/></hh:paraPr></hh:paraProperties>`)
    const tbl = (ls: string) => `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="10000" height="20000"/><hp:pos treatAsChar="1" affectLSpacing="${ls}" vertRelTo="PARA" horzRelTo="PARA"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="20000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const sp = (ls: string) => {
      const root = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="2"><hp:run charPrIDRef="0">${tbl(ls)}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 80000 })
      return Array.from(root.getElementsByTagName("hp:lineseg")).filter(s => (s.parentNode!.parentNode as Element).getAttribute("paraPrIDRef") === "2")[0].getAttribute("spacing")
    }
    assert.deepEqual([sp("1"), sp("0")], ["8000", "400"]) // 20000 × 40% / 글자 1000 × 40%
  })
  it("쪽 바닥을 넘는 어울림 그림은 다음 쪽 위로 옮겨 그 쪽 줄을 좁힌다", () => {
    const pic = `<hp:pic id="1" textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:sz width="20000" height="10000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="22000"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const xml = `<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic}<hp:t>가</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(30)}</hp:t></hp:run></hp:p></hs:sec>`
    const root = createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 4000 })
    const last = Array.from(root.getElementsByTagName("hp:p"))[2]
    const seg = last.getElementsByTagName("hp:lineseg")[0]
    assert.deepEqual([seg.getAttribute("vertpos"), seg.getAttribute("horzsize")], ["0", "22000"]) // 새 쪽 첫 줄이 그림 왼쪽 22000 폭으로
  })
  it("양쪽에 1440 이상 남긴 어울림 그림 옆 한 줄 문단은 왼쪽 조각과 오른쪽 빈 조각 두 줄이다", () => {
    const segsOf = (left: number, txt: string) => {
      const pic = `<hp:pic id="1" textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:sz width="20000" height="10000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="${left}"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
      const xml = `<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic}<hp:t>가</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${txt ? `<hp:t>${txt}</hp:t>` : ""}</hp:run></hp:p></hs:sec>`
      const root = createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 60000 })
      return Array.from(Array.from(root.getElementsByTagName("hp:p"))[1].getElementsByTagName("hp:lineseg")).map(sg => ["textpos", "horzpos", "horzsize"].map(a => Number(sg.getAttribute(a))))
    }
    assert.deepEqual(segsOf(1440, ""), [[0, 0, 1440], [1, 21440, 20560]]) // 빈 문단 — 왼쪽 1440 조각 + 문단 끝 다음 자리의 오른쪽 조각
    assert.deepEqual(segsOf(1439, ""), [[0, 21439, 20561]]) // 1439 조각은 비우고 오른쪽 하나
    assert.deepEqual(segsOf(3000, "가"), [[0, 0, 3000], [2, 23000, 19000]]) // 왼쪽에 다 드는 글
    assert.deepEqual(segsOf(1440, "가나"), [[0, 21440, 20560]]) // 왼쪽에 안 드는 글은 넓은 쪽
  })
  it("줄이 통째로 여는 괄호류면 끝금칙으로 내리지 않고 들어가는 만큼 채운다", () => {
    const text = "‘".repeat(30), widths = Array(30).fill(100)
    assert.deepEqual(wrap(text, 1000, 1000, 1000, 100, "charAll", { widths, kinsoku: "hancom" }).starts, [0, 10, 20]) // 한 글자씩 나르지 않는다
    assert.deepEqual(wrap("가" + text, 1000, 1000, 1000, 100, "charAll", { widths: [100, ...widths], kinsoku: "hancom" }).starts, [0, 1, 11, 21]) // 앞 글자가 있으면 종전처럼 함께 내린다
  })
  it("글자 단위 줄에서 줄에 안 드는 긴 영문 단어는 다음 줄로 넘긴 뒤 쪼갠다", () => {
    const [p] = reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가가 ${"a".repeat(100)}</hp:t></hp:run></hp:p>`)
    assert.equal(p.map(sg => sg[0])[1], 3) // "가가 " 다음 줄부터 URL — 첫 줄 남은 자리에서 쪼개지 않는다
  })
  it("기호 글꼴 자리의 U+F0A0(작은 네모 ▪)은 어느 글꼴 문단에서나 Wingdings 폭 0.313em 이다", () => {
    // 한컴 PDF 6문서: 함초롬바탕 14pt 4.4pt, 맑은 고딕 11pt 3.5pt, 바탕 14pt 4.4pt. 글꼴의 빈칸 폭으로 재면 맑은 고딕·바탕은 0.5em 이었다
    const w = (faceClass: "hcr" | "fixedPitch" | "font:맑은 고딕") => hancomCharWidth(String.fromCodePoint(0xf0a0), 1400, 100, -8, faceClass)
    assert.deepEqual([w("hcr"), w("fixedPitch"), w("font:맑은 고딕")], [404, 404, 404]) // 4·MulDiv(312.99, 350, 1000) = 440, 자간 4·MulDiv(110, −8, 100) = −36
  })
  it("문단 모양이 한 줄로 입력(lineWrap=SQUEEZE)이면 넘쳐도 줄을 바꾸지 않는다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:breakSetting breakNonLatinWord="KEEP_WORD" lineWrap="SQUEEZE"/></hh:paraPr></hh:paraProperties>`)
    const [p] = reflowed(`<hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(60)}</hp:t></hp:run></hp:p>`, 42000, head)
    assert.deepEqual(p.map(sg => sg[0]), [0])
  })
  it("글자 단위 줄에서 하이퍼링크 필드 시작 컨트롤은 뒤 URL 과 함께 다음 줄 머리로 간다", () => {
    const [p] = reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(41)} </hp:t><hp:ctrl><hp:fieldBegin type="HYPERLINK"/></hp:ctrl></hp:run><hp:run charPrIDRef="0"><hp:t>abcdef</hp:t></hp:run></hp:p>`)
    assert.deepEqual(p.map(sg => sg[0]), [0, 42]) // 가×41 + 공백 = 42, 컨트롤(8칸)부터 둘째 줄 — 컨트롤 뒤(50)가 아니다
  })
  it("줄 나눔으로 끝난 문단의 마지막 빈 줄은 문단 끝 칸에서 시작한다(textpos 0 아님)", () => {
    const [p] = reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가나다<hp:lineBreak/></hp:t></hp:run></hp:p>`)
    assert.deepEqual(p.map(sg => sg[0]), [0, 4]) // 가나다(3) + 줄 나눔(1)
  })
  it("한양신명조 하이픈은 0.572em (HCI Poppy 는 0.332em) — HFT 영문 폭", () => {
    assert.equal(hancomCharWidth("-", 1000, 100, 0, faceClassForReflow("한양신명조")), 572) // 4·MulDiv(572, 250, 1000)
    assert.equal(hancomCharWidth("-", 1000, 100, 0, faceClassForReflow("HCI Poppy")), 332)
  })
  it("HFT 글꼴의 영문 칸은 HFT 영문 폭표, 표가 없던 HFT 글꼴도 폭표를 얻는다", () => {
    assert.equal(fontAdvanceEm1000("한양신명조", 0x21), 325)
    assert.equal(fontAdvanceEm1000("HCI Tulip", 0x30), 498) // 저장본 추정값 550 이 아니다
    assert.equal(faceClassForReflow("HCI Hollyhock"), "font:HCI Hollyhock")
    assert.equal(fontAdvanceEm1000("한양견명조", 0xac00), 1000)
  })
  it("글꼴 빈칸을 쓰는 글자 모양(useFontSpace=1)은 빈칸을 그 글꼴 빈칸 폭으로 잰다 — KoPub바탕 0.312em", async () => {
    const { glyphWidth } = await import("../src/render/reflow.js")
    const st = { height: 1000, ratio: 95, spacing: 0, face: "KoPub바탕체 Light", bold: false, italic: false, underline: false }
    assert.equal(glyphWidth(" ", { ...st, fontSpace: true }).w, 296) // 4·⌊312·250·95/10⁵⌋
    assert.equal(glyphWidth(" ", st).w, 476) // 반각: 4·MulDiv(125, 95, 100)
    assert.equal(glyphWidth(" ", { ...st, face: "HY엽서M", fontSpace: true }).w, 476) // 빈칸 폭을 모르는 글꼴은 반각
  })
  it("TTF 로 적힌 한양 글꼴은 대체 글꼴(substFont)로 잰다 — HFT 로만 있는 글꼴이다", () => {
    const head = HEAD.replace('<hh:font id="0" face="바탕"/></hh:fontface><hh:fontface lang="LATIN">', '<hh:font id="0" face="바탕"/><hh:font id="1" face="한양중고딕" type="TTF"><hh:substFont face="HY중고딕" type="TTF"/></hh:font><hh:font id="2" face="한양신명조" type="TTF"><hh:substFont face="한양신명조" type="HFT"/></hh:font><hh:font id="3" face="한양견고딕" type="HFT"><hh:substFont face="HY견고딕" type="TTF"/></hh:font></hh:fontface><hh:fontface lang="LATIN">')
      .replace("</hh:charProperties>", `<hh:charPr id="5" height="1000"><hh:fontRef hangul="1" latin="0"/></hh:charPr><hh:charPr id="6" height="1000"><hh:fontRef hangul="2" latin="0"/></hh:charPr><hh:charPr id="7" height="1000"><hh:fontRef hangul="3" latin="0"/></hh:charPr></hh:charProperties>`)
    const cp = parseRenderStyles(head).charPr
    assert.equal(cp.get("5")?.face, "HY중고딕")
    assert.deepEqual([cp.get("6")?.face, cp.get("6")?.hft], ["한양신명조", true])
    assert.equal(cp.get("7")?.face, "한양견고딕") // HFT 항목은 그대로
  })
  it("TTF 글자 폭은 글꼴 단위 ÷ unitsPerEm 소수 그대로 — 바탕 숫자 13pt 776 (정수 595 로 재면 772)", () => {
    assert.equal(fontAdvanceEm1000("바탕", 0x30), 595.703125) // 610/1024
    assert.equal(hancomCharWidth("0", 1300, 100, 0, faceClassForReflow("바탕")), 776) // 4·MulDiv(610, 325, 1024)
    assert.equal(fontAdvanceEm1000("KoPub바탕체 Medium", 0x4e0a), 936) // 보정은 그 굵기에만
  })
  it("폭표가 없던 글꼴도 보정표로 새 표를 연다 — 시스템 숫자 0.485em, 배달의민족 도현 한글 0.96em", () => {
    assert.equal(faceClassForReflow("시스템"), "font:시스템")
    assert.equal(fontAdvanceEm1000("시스템", 0x30), 485)
    assert.equal(fontAdvanceEm1000("시스템", 0x7e), 550) // 표에 없는 영문은 함초롬 폭
    assert.equal(fontAdvanceEm1000("배달의민족 도현", 0xac00), 960)
  })
  it("고정폭 빈칸(fwSpace)은 1/4em 이고 줄을 끊지 않는다 (한컴 저장본 칸 \"변경 전\" 한 줄)", () => {
    const q = hancomCharWidth("\u2005", 1000, 100, 0, "font:바탕")
    assert.equal(q, 248) // 4·⌊1000/16⌋ — 공백(500)의 절반
    assert.equal(hancomCharWidth("\u2005", 1000, 100, -11, "font:바탕"), 220) // 자간은 공백처럼 받는다: 248 + 4·MulDiv(62, −11, 100) = 248 − 28
    const ga = hancomCharWidth("가", 1000, 100, 0, faceClassForReflow("바탕"))
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가가<hp:fwSpace/>가</hp:t></hp:run></hp:p>`
    assert.equal(reflowed(body, 3 * ga + q + 4)[0].length, 1) // 0.5em 공백이면 넘쳐 두 줄
  })
  it("칸이 내용으로 자라면 행 높이 = 내용 + 칸 위아래 여백, 칸 안 떠 있는 개체는 문단 위 간격 앞에 놓인다", async () => {
    const { measureTableHeight } = await import("../src/render/para-model.js")
    const { DEFAULT_PARA_GEOM } = await import("../src/render/head-styles.js")
    const cell = (inner: string, pp = 0) => `<hp:tbl ${NS} rowCnt="1" colCnt="1"><hp:sz width="10000" height="1000"/><hp:tr><hp:tc><hp:subList vertAlign="TOP"><hp:p paraPrIDRef="${pp}">${inner}</hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="1000"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
    const tbl = (xml: string) => createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
    // 한컴 저장본: 칸 높이 2994·내용 3480 → 표 3762
    assert.equal(measureTableHeight(tbl(cell(`<hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="3480" textheight="3480" baseline="2958" spacing="0" horzpos="0" horzsize="8980"/></hp:linesegarray>`))), 3762)
    // 위 간격 500 문단의 떠 있는 그림 9795 — 그림은 문단 영역 위(0)에서, 행 = 9795 + 282
    const pic = `<hp:run charPrIDRef="0"><hp:pic textWrap="TOP_AND_BOTTOM"><hp:sz width="5000" height="9795"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic><hp:t/></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="500" vertsize="1400" textheight="1400" baseline="1190" spacing="840" horzpos="0" horzsize="0"/></hp:linesegarray>`
    const memo = () => ({ cell: new WeakMap(), table: new WeakMap(), paraGeom: new Map([["5", { ...DEFAULT_PARA_GEOM, spaceBefore: 500 }]]) })
    assert.equal(measureTableHeight(tbl(cell(pic, 5)), memo()), 10077)
  })
  it("칸 간격(cellSpacing)은 행마다 위에 한 번, 마지막 행 아래에 한 번 더 든다", async () => {
    const { measureTableHeight, measureTableRowHeights } = await import("../src/render/para-model.js")
    const tc = (c: number, r: number, rs: number, h: number) => `<hp:tc><hp:subList vertAlign="TOP"><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"/></hp:p></hp:subList><hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="${rs}"/><hp:cellSz width="5000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
    const tbl = (sp: number) => createXmlParser().parseFromString(`<hp:tbl ${NS} rowCnt="2" colCnt="2" cellSpacing="${sp}"><hp:sz width="10000" height="${2000 + 3 * sp}"/><hp:tr>${tc(0, 0, 1, 1000)}${tc(1, 0, 2, 2000 + sp)}</hp:tr><hp:tr>${tc(0, 1, 1, 1000)}</hp:tr></hp:tbl>`, "text/xml").documentElement as unknown as Element
    // 두 행 칸은 그 사이 간격을 품는다(2255) — 행이 자라지 않는다. 표 = 행 합 2000 + 255 × 3 (한컴 저장본: 16행 33168 + 255 × 17 = 37503)
    assert.deepEqual(measureTableRowHeights(tbl(255)), [1255, 1510])
    assert.equal(measureTableHeight(tbl(255)), 2765)
    assert.deepEqual(measureTableRowHeights(tbl(0)), [1000, 1000])
  })
  it("마지막 글자의 자간은 넘침 판정에 넣지 않는다", () => {
    const text = "가가가가"
    const widths = [96, 96, 96, 96], spacings = [-4, -4, -4, -4] // 100 에 자간 −4
    assert.deepEqual(wrap(text, 384, 384, 1000, 100, "charAll", { widths, spacings, kinsoku: "hancom" }).starts, [0, 3]) // 288 + 100(자간 전) > 384
    assert.deepEqual(wrap(text, 384, 384, 1000, 100, "charAll", { widths, kinsoku: "hancom" }).starts, [0]) // 자간 몫을 안 주면 384 에 든다
  })
})
