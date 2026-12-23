/**
 * version.xml xmlVersion 이 1.3 미만인 HWPX 의 hp:case 여백 값은 옛 표기로 읽는다: 짝수 값 V 는 V/2 HWPUNIT, 홀수 값은 글자 단위 (V − 1)/2 개.
 *
 * rhwp 가 HWP 를 바꾼 issue1891 80168·86712 HWPX(xmlVersion 1.2, case 값 = HWP 문단 모양 값의 절반)를 한컴 2020·2022 가 찍은 PDF 에서
 * 내어쓰기 짝수 값(−2336·−2420 등)은 절반, 홀수 값(−2437 등)은 2.5배로 들어간다(80168 paraPr 36 둘째 줄 61pt). 같은 문단 모양의 원본 HWP PDF 는
 * 값 그대로다. 1.31·1.4·1.5 저장본(한컴 저장 case 값 = HWP 값의 절반, 짝 HWP 대조)은 값 그대로 읽는다.
 *
 * 코퍼스(bench/corpus, gitignore) 문서가 없으면 그 시험만 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse, layoutDocument } from "../src/index.js"
import { parseRenderStyles, hwpxXmlVersion } from "../src/render/head-styles.js"

const head = `<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" version="1.2" secCnt="1"><hh:refList><hh:paraProperties itemCnt="2">` +
  [[36, -2437], [38, -2336]].map(([id, v]) =>
    `<hh:paraPr id="${id}" tabPrIDRef="0" condense="0"><hh:align horizontal="JUSTIFY" vertical="BASELINE"/>` +
    `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar"><hh:margin><hc:intent value="${v}" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin></hp:case>` +
    `<hp:default><hh:margin><hc:intent value="${2 * v}" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin></hp:default></hp:switch></hh:paraPr>`).join("") +
  `</hh:paraProperties></hh:refList></hh:head>`
const ver = (x: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="${x}" application="Hancom Office Hangul" appVersion="11, 0, 0, 3524 WIN32LEWindows_8"/>`

describe("xmlVersion 1.3 미만 HWPX 의 case 여백 값", () => {
  it("version.xml 의 xmlVersion 을 읽는다", () => {
    assert.equal(hwpxXmlVersion(ver("1.2")), 1.2)
    assert.equal(hwpxXmlVersion(ver("1.31")), 1.31)
    assert.equal(hwpxXmlVersion(undefined), undefined)
  })
  it("1.2: 짝수는 절반, 홀수는 글자 단위", () => {
    const s = parseRenderStyles(head, { xmlVersion: 1.2 })
    assert.deepEqual([s.paraGeom.get("36")?.marginIntent, s.paraGeom.get("38")?.marginIntent], [-6095, -1168])
    // 글자 단위는 바탕글 글자 크기의 1/200 이다
    const big = head.replace("<hh:refList>", `<hh:refList><hh:charProperties><hh:charPr id="7" height="1200"/></hh:charProperties>`)
      .replace("</hh:refList>", `<hh:styles><hh:style id="0" type="PARA" name="바탕글" charPrIDRef="7"/></hh:styles></hh:refList>`)
    const b = parseRenderStyles(big, { xmlVersion: 1.2 })
    assert.deepEqual([b.paraGeom.get("36")?.marginIntent, b.paraGeom.get("38")?.marginIntent], [-7314, -1168])
  })
  it("1.31·1.5·모름: 값 그대로", () => {
    for (const xmlVersion of [1.31, 1.5, undefined]) {
      const s = parseRenderStyles(head, { xmlVersion })
      assert.deepEqual([s.paraGeom.get("36")?.marginIntent, s.paraGeom.get("38")?.marginIntent], [-2437, -2336])
    }
  })
})

describe("rhwp issue1891 80168 규제영향분석서 HWPX (xmlVersion 1.2, 한컴 PDF 156쪽)", () => {
  // 옛 표기로 읽은 여백으로 한컴이 다시 짰다: 저장 줄(원본 HWP 의 줄)을 버리고 다시 짜면 PDF 와 블록 쪽 어긋남 0
  const doc = fileURLToPath(new URL("../bench/corpus/rhwp/issue1891/80168_regulatory_analysis.hwpx", import.meta.url))
  it("렌더·reflowPages 156쪽", { skip: !existsSync(doc) }, async () => {
    const buf = readFileSync(doc)
    const laid = await layoutDocument(buf)
    const r = await parse(buf, { reflowPages: true })
    assert.deepEqual([laid.scene.pages.length, r.success ? r.metadata?.pageCount : 0], [156, 156])
  })
})

describe("KoPub 대체 글꼴 항목이 없을 때의 기본 대체 글꼴", () => {
  const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"'
  const kp = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL" fontCnt="1"><hh:font id="0" face="KoPub돋움체 Light" type="TTF" isEmbedded="0"/></hh:fontface></hh:fontfaces>` +
    `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/></hh:charPr></hh:charProperties></hh:refList></hh:head>`
  it("kopubFallback 을 주면 대체 글꼴 항목이 없는 KoPub 을 그 글꼴로 잰다", () => {
    assert.equal(parseRenderStyles(kp, { substKoPub: true }).charPr.get("0")?.face, "KoPub돋움체 Light")
    assert.equal(parseRenderStyles(kp, { substKoPub: true, kopubFallback: "한컴바탕" }).charPr.get("0")?.face, "한컴바탕")
  })
})

describe("rhwp issue1891 86712 규제영향분석서 HWPX (xmlVersion 1.2, 한컴 PDF 64쪽)", () => {
  const doc = fileURLToPath(new URL("../bench/corpus/rhwp/issue1891/86712_regulatory_analysis.hwpx", import.meta.url))
  it("렌더·reflowPages 64쪽", { skip: !existsSync(doc) }, async () => {
    const buf = readFileSync(doc)
    const laid = await layoutDocument(buf)
    const r = await parse(buf, { reflowPages: true })
    assert.ok(r.success)
    assert.deepEqual([laid.scene.pages.length, r.success ? r.metadata?.pageCount : 0], [64, 64])
  })
})

describe("header 판 1.4 미만 HWPX 의 hp:switch 밖 여백", () => {
  const plain = `<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" version="1.2" secCnt="1"><hh:refList><hh:paraProperties itemCnt="1">` +
    `<hh:paraPr id="0" tabPrIDRef="0" condense="0"><hh:align horizontal="LEFT" vertical="BASELINE"/><hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="16724" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin></hh:paraPr>` +
    `</hh:paraProperties></hh:refList></hh:head>`
  it("version.xml xmlVersion 이 1.4 이상이면 값 그대로, 아니면 종전대로 절반", () => {
    // rhwp issue8160 mixed-fit-frontiers-independent(header 1.2·xmlVersion 1.4) 한컴 2020 PDF: 오른쪽 여백 16724 그대로 문단마다 두 줄
    assert.equal(parseRenderStyles(plain, { xmlVersion: 1.4 }).paraGeom.get("0")?.marginRight, 16724)
    assert.equal(parseRenderStyles(plain, { xmlVersion: 1.2 }).paraGeom.get("0")?.marginRight, 8362)
    assert.equal(parseRenderStyles(plain).paraGeom.get("0")?.marginRight, 8362)
  })
})
