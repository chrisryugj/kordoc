/**
 * 바이트째 읽은 DOM(DOMParser.parseFromBytes)은 문서 전용 wasm 인스턴스의 메모리를 원문·연산 열로 그대로 읽는다. 속성은 읽을 때에야
 * 그 메모리에서 푼다. 그 DOM 을 든 채 다른 문서를 바이트·글로 읽고, 큰 글로 공용 인스턴스를 버리게(메모리 32MB 넘음) 한 뒤에도
 * 앞 DOM 의 속성과 글이 그대로인지 본다(앱의 작업자는 문서를 여러 개 든다). 입력은 모두 시험 안에서 합성한다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import JSZip from "jszip"
import { DOMParser } from "../src/xml/dom.js"
import { parse } from "../src/index.js"
import { BYTES_SECTION_MIN } from "../src/hwpx/section-source.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const p = (inner: string, id = 0) => `<hp:p id="${id}" paraPrIDRef="${id % 17}" styleIDRef="0"><hp:run charPrIDRef="${id % 5}">${inner}</hp:run></hp:p>`
const tc = (text: string, col: number, row: number) => `<hp:tc borderFillIDRef="${(row + col) % 9}" name="칸 ${row}-${col} 이름"><hp:subList>${p(`<hp:t>${text}</hp:t>`, row)}</hp:subList>` +
  `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`

/** 한글·엔티티·보충 평면 글자·한글 속성 값이 섞인 표 구역(행마다 6칸). tag 가 다르면 같은 자리의 글과 속성 값이 다르다 */
function tableSection(rows: number, tag: string, pad = 0): string {
  const trs: string[] = []
  for (let r = 0; r < rows; r++) {
    const cells = [`${tag}${r}`, `사업 ${tag} ${r}호 A&amp;B 추진 계획`, `부서${r % 37}`, `${(r * 7919) % 1000000}`, r % 9 === 0 ? "확인 😀 완료" : "", r % 5 === 0 ? "이월 &lt;비고&gt; &#xAC00;" : "값"]
    trs.push(`<hp:tr>${cells.map((c, i) => tc(c, i, r)).join("")}</hp:tr>`)
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hs:sec ${SEC_NS}>${p(`<hp:t>머리 문단 ${tag}</hp:t>`)}` +
    `${p(`<hp:tbl id="7" rowCnt="${rows}" colCnt="6" name="표 ${tag}">${trs.join("")}</hp:tbl>`)}${p(`<hp:t>끝 ${tag}.</hp:t>`)}${" ".repeat(pad)}</hs:sec>`
}

/** 속성 목록을 짓지 않는 늦은 읽기 길(getAttribute)로 낸 지문 */
function lazyDigest(doc: Document): string {
  const h = createHash("sha256")
  for (const el of Array.from(doc.getElementsByTagName("*"))) {
    h.update(el.tagName)
    for (const k of ["id", "paraPrIDRef", "charPrIDRef", "borderFillIDRef", "name", "colAddr", "rowAddr", "rowCnt", "없는속성"]) h.update(String(el.getAttribute(k)))
    if (el.tagName === "hp:t") h.update(el.textContent ?? "")
  }
  return h.digest("hex")
}

describe("바이트째 읽은 DOM 의 수명", () => {
  const A = Buffer.from(tableSection(300, "가"), "utf8"), B = Buffer.from(tableSection(450, "나B"), "utf8")
  const wantA = lazyDigest(new DOMParser().parseFromString(A.toString("utf8"), "text/xml"))
  const wantB = lazyDigest(new DOMParser().parseFromString(B.toString("utf8"), "text/xml"))
  const textA = String(new DOMParser().parseFromString(A.toString("utf8"), "text/xml"))

  it("DOM 을 든 채 다른 문서를 바이트·글로 읽은 뒤에 속성을 처음 읽어도 제 문서 값이다", () => {
    const a = new DOMParser().parseFromBytes(Buffer.from(A))!
    // a 의 속성은 아직 하나도 읽지 않았다. 그 사이 다른 문서를 바이트로 둘, 글로 하나 읽는다
    const b = new DOMParser().parseFromBytes(Buffer.from(B))!
    const a2 = new DOMParser().parseFromBytes(Buffer.from(A))!
    const s = new DOMParser().parseFromString(B.toString("utf8"), "text/xml")
    assert.equal(lazyDigest(a), wantA)
    assert.equal(lazyDigest(b), wantB)
    assert.equal(lazyDigest(s), wantB)
    assert.equal(lazyDigest(a2), wantA)
    assert.equal(String(a), textA)
  })

  it("넘긴 바이트를 부른 쪽이 덮어써도 DOM 은 제 사본을 읽는다", () => {
    const mine = Buffer.from(A)
    const a = new DOMParser().parseFromBytes(mine)!
    mine.fill(0x20)
    assert.equal(lazyDigest(a), wantA)
  })

  it("큰 글로 공용 인스턴스를 버리고 이어 쓴 뒤에도 앞서 읽은 DOM 과 뒤에 읽는 DOM 이 맞다", () => {
    const a = new DOMParser().parseFromBytes(Buffer.from(A))!
    // UTF-8 16MB 남짓: 공용 인스턴스의 wasm 메모리가 32MB 를 넘어 버려지고(약한 참조), 바로 다음 파싱이 그것을 이어 쓴다
    const big = tableSection(1, "큰 글", 16 * 1024 * 1024)
    const d1 = new DOMParser().parseFromString(big, "text/xml")
    const s = new DOMParser().parseFromString(B.toString("utf8"), "text/xml")
    const b = new DOMParser().parseFromBytes(Buffer.from(B))!
    const d2 = new DOMParser().parseFromString(big, "text/xml")
    assert.equal(lazyDigest(a), wantA)
    assert.equal(lazyDigest(s), wantB)
    assert.equal(lazyDigest(b), wantB)
    assert.equal(lazyDigest(d1), lazyDigest(d2))
    assert.equal(d1.documentElement!.lastChild!.nodeValue!.length, 16 * 1024 * 1024)
  })

  it("큰 구역 HWPX 둘을 번갈아·겹쳐 parse 해도 결과가 문서마다 늘 같다", async () => {
    const hwpx = async (sectionXml: string): Promise<ArrayBuffer> => {
      const zip = new JSZip()
      zip.file("mimetype", "application/hwp+zip", { compression: "STORE" })
      zip.file("Contents/section0.xml", sectionXml)
      return await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
    }
    // 바이트째 읽는 크기(4MB)를 넘게 구역 끝에 공백을 채운다. 표는 작게 두어 시험이 가볍다
    const fa = await hwpx(tableSection(200, "가", BYTES_SECTION_MIN)), fb = await hwpx(tableSection(260, "나B", BYTES_SECTION_MIN + 4096))
    const digest = async (f: ArrayBuffer): Promise<string> => {
      const r = await parse(f.slice(0), { reflowPages: false })
      assert.ok(r.success)
      return createHash("sha256").update(r.markdown).update(JSON.stringify(r.blocks)).digest("hex")
    }
    const wa = await digest(fa), wb = await digest(fb)
    assert.notEqual(wa, wb)
    for (let i = 0; i < 3; i++) {
      assert.equal(await digest(fa), wa)
      assert.equal(await digest(fb), wb)
    }
    assert.deepEqual(await Promise.all([digest(fa), digest(fb), digest(fa), digest(fb)]), [wa, wb, wa, wb])
  })
})
