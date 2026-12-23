/**
 * 큰 표 문서의 메모리 고침 구조 시험: 큰 구역을 UTF-8 바이트째 읽어도 글로 풀어 읽은 것과 DOM·결과가 같고,
 * 기본 경로의 다시 짜기 크기 상한은 렌더러가 구역 DOM 을 짓기 전에 걸린다. 입력은 모두 시험 안에서 합성한다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { DOMParser } from "../src/xml/dom.js"
import { parse } from "../src/index.js"
import { parseHwpxDocument } from "../src/hwpx/parser.js"
import { BYTES_SECTION_MIN, readSectionSource, sectionSourceDocument } from "../src/hwpx/section-source.js"
import { readZipEntry } from "../src/hwpx/parser-shared.js"
import { elementOrder, nameOf, PageProbe, ProbeStopped, sectionProbeSize } from "../src/render/page-probe.js"
import { MAX_AUTO_REFLOW } from "../src/reflow-notices.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const sec = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<hs:sec ${SEC_NS}>${body}</hs:sec>`
const p = (inner: string) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`
const t = (s: string) => `<hp:t>${s}</hp:t>`
const tc = (text: string, col: number, row: number) => `<hp:tc borderFillIDRef="1"><hp:subList>${p(t(text))}</hp:subList>` +
  `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`

async function makeHwpx(sectionXml: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip", { compression: "STORE" })
  zip.file("Contents/section0.xml", sectionXml)
  return await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

/** 한글·엔티티·보충 평면 글자·한글 속성 값이 섞인 표 구역(행마다 6칸) */
function tableSection(rows: number, extra = ""): string {
  const trs: string[] = []
  for (let r = 0; r < rows; r++) {
    const cells = [`${r}`, `사업 ${r}호 A&amp;B 추진`, `부서${r % 37}`, `${(r * 7919) % 1000000}`, r % 9 === 0 ? "확인 😀 완료" : "", r % 5 === 0 ? "이월 &lt;비고&gt;" : ""]
    trs.push(`<hp:tr>${cells.map((c, i) => tc(c, i, r)).join("")}</hp:tr>`)
  }
  return sec(p(t("머리 문단")) + extra + p(`<hp:tbl id="7" rowCnt="${rows}" colCnt="6" name="표 이름">${trs.join("")}</hp:tbl>`) + p(t("끝.")))
}

describe("XML 파서: UTF-8 바이트째 읽기", () => {
  const samples = [
    `<a xmlns:x="urn:x" 이름="값 하나" x:k="v"><x:b id="1">한글 글 &amp; 엔티티 😀<c/>뒤 글</x:b><d 설명="둘 &lt; 셋" n="0"/></a>`,
    `<?xml version="1.0" encoding="UTF-8"?>\n<r><p a="가나다라마바사아자차카타파하 긴 속성 값">짧음</p><p>아주 긴 글이 열세 자를 넘으면 조각 문자열이 된다 𝄞 끝</p><![CDATA[날 <글>]]></r>`,
    sec(p(t("문단 하나")) + p(`<hp:t>탭<hp:tab/>뒤</hp:t>`)),
  ]
  it("글로 풀어 읽은 DOM 과 직렬화·속성·글이 같다", () => {
    for (const xml of samples) {
      const a = new DOMParser().parseFromString(xml, "text/xml")
      const b = new DOMParser().parseFromBytes(Buffer.from(xml, "utf8"))
      assert.ok(b, "엄격 모드로 읽히는 문서")
      assert.equal(String(b), String(a))
      const ea = Array.from(a.getElementsByTagName("*")), eb = Array.from(b.getElementsByTagName("*"))
      assert.equal(eb.length, ea.length)
      ea.forEach((el, i) => {
        assert.equal(eb[i].tagName, el.tagName)
        assert.equal(eb[i].textContent, el.textContent)
        for (const at of Array.from(el.attributes)) assert.equal(eb[i].getAttribute(at.name), at.value)
        assert.equal(eb[i].getAttribute("없는속성"), null)
        assert.equal(eb[i].namespaceURI, el.namespaceURI)
      })
    }
  })
  it("이름이 ASCII 가 아닌 속성도 같은 값을 찾고, 앞부분만 같은 이름은 찾지 않는다", () => {
    const doc = new DOMParser().parseFromBytes(Buffer.from(`<a 이름="가" 이름표="나" id="1" idx="2"/>`, "utf8"))!
    const el = doc.documentElement!
    assert.equal(el.getAttribute("이름"), "가")
    assert.equal(el.getAttribute("이름표"), "나")
    assert.equal(el.getAttribute("이"), null)
    assert.equal(el.getAttribute("id"), "1")
    assert.equal(el.getAttribute("idx"), "2")
    assert.equal(el.getAttribute("i"), null)
  })
  it("엄격 모드로 읽히지 않는 바이트는 null 이다(부르는 쪽이 글로 풀어 다시 읽는다)", () => {
    assert.equal(new DOMParser().parseFromBytes(Buffer.from(`<a><b></a>`, "utf8")), null)
    assert.equal(new DOMParser().parseFromBytes(Buffer.from(`<a><x:b/></a>`, "utf8")), null)
  })
  it("안쪽 요소의 접두사 선언은 그 요소가 닫히면 끝난다", () => {
    const ok = `<a xmlns:x="urn:x"><x:b><c xmlns:y="urn:y"><y:d/></c></x:b><x:e/></a>`
    assert.equal(String(new DOMParser().parseFromString(ok, "text/xml")), ok)
    const errors: string[] = []
    new DOMParser({ onError: (_l, m) => errors.push(m) }).parseFromString(`<a xmlns:x="urn:x"><c xmlns:y="urn:y"><y:d/></c><y:e/></a>`, "text/xml")
    assert.ok(errors.some(m => m.includes("선언 안 된 네임스페이스 접두사")))
  })
})

describe("HWPX 큰 구역: 바이트째 읽기", () => {
  const entry = async (xml: string | Uint8Array) => {
    const zip = new JSZip()
    zip.file("Contents/section0.xml", xml)
    const loaded = await JSZip.loadAsync(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }))
    return loaded.file("Contents/section0.xml")!
  }
  const ROWS = 3600
  const big = tableSection(ROWS)
  it("4MB 넘는 구역은 글로 풀지 않고, 작은 구역은 종전대로 글로 읽는다", async () => {
    assert.ok(Buffer.byteLength(big, "utf8") >= BYTES_SECTION_MIN)
    const src = await readSectionSource(await entry(big), 0)
    assert.ok(src.bytes && src.xml === undefined)
    assert.equal(src.chars, big.length)
    assert.equal(src.hasDeleteBegins, false)
    const doc = sectionSourceDocument(src)
    assert.equal(src.bytes, undefined, "DOM 을 지은 뒤에는 바이트를 놓는다")
    assert.equal(doc.getElementsByTagName("hp:tc").length, ROWS * 6)
    const small = await readSectionSource(await entry(tableSection(3)), 0)
    assert.ok(small.xml !== undefined && small.bytes === undefined)
  })
  it("글로 풀어야 같은 결과가 나오는 구역(BOM·\\r·DOCTYPE·주석·U+FFFD·깨진 UTF-8)과 글이 필요한 호출은 글로 읽는다", async () => {
    const variants: Array<string | Uint8Array> = [
      "\ufeff" + big,
      big.replace("</hp:p>", "</hp:p>\r\n"),
      big.replace("<hs:sec", `<!DOCTYPE hs:sec>\n<hs:sec`),
      big.replace("</hp:p>", "</hp:p><!-- 주석 -->"),
      big.replace("머리 문단", "머리 \ufffd 문단"),
      Buffer.concat([Buffer.from(big.slice(0, big.indexOf("머리")), "utf8"), Buffer.from([0xea, 0xb0]), Buffer.from(big.slice(big.indexOf("머리")), "utf8")]),
    ]
    for (const v of variants) {
      const src = await readSectionSource(await entry(v), 0)
      assert.ok(src.xml !== undefined && src.bytes === undefined)
      assert.equal(src.chars, src.xml.length)
    }
    const asText = await readSectionSource(await entry(big), 0, true)
    assert.ok(asText.xml !== undefined && asText.bytes === undefined)
  })
  it("바이트째 읽은 문서와 글로 읽은 문서의 마크다운·블록이 같다", async () => {
    // 주석이 든 구역은 글로 읽는다. 주석은 블록을 만들지 않으므로 나머지 결과는 같아야 한다
    const viaBytes = await parseHwpxDocument(await makeHwpx(big))
    const viaText = await parseHwpxDocument(await makeHwpx(big.replace("</hp:p>", "</hp:p><!-- 주석 -->")))
    assert.equal(viaBytes.markdown, viaText.markdown)
    assert.equal(JSON.stringify(viaBytes.blocks), JSON.stringify(viaText.blocks))
    assert.deepEqual(viaBytes.warnings, viaText.warnings)
    assert.ok(viaBytes.markdown.includes(`사업 ${ROWS - 1}호 A&B 추진`) || viaBytes.markdown.includes(`사업 ${ROWS - 1}호 A&amp;B 추진`))
    assert.ok(viaBytes.markdown.includes("확인 😀 완료"))
  })
})

describe("기본 경로 다시 짜기: 크기 상한을 구역 DOM 을 짓기 전에 본다", () => {
  it("sectionProbeSize 는 요소 목록으로 세던 값과 같다", () => {
    const root = new DOMParser().parseFromString(tableSection(40, p(`<hp:t>겹친 <hp:t>글</hp:t></hp:t>`)), "text/xml").documentElement as unknown as Element
    const order = elementOrder(root), names = order.map(nameOf)
    let units = 0, chars = 0
    names.forEach((n, i) => {
      if (n === "p" || n === "tc") units++
      else if (n === "t") chars += order[i].textContent?.length ?? 0
    })
    assert.deepEqual(sectionProbeSize(root), { chars, units })
  })
  it("미리 아는 구역은 sized 에서 멈추고, 모르는 구역은 section 에서 센다", () => {
    const root = new DOMParser().parseFromString(tableSection(4), "text/xml").documentElement as unknown as Element
    const size = sectionProbeSize(root)
    const max = { chars: 1_000_000, units: size.units + 1 }
    // 구역 하나는 상한 안, 둘이면 넘는다
    const known = new PageProbe(false, Number.POSITIVE_INFINITY, max, new Map([["a.xml", size], ["b.xml", size]]))
    known.sized("a.xml")
    known.section("a.xml", root)
    assert.equal(known.stopped, false, "sized 로 더한 구역을 section 이 한 번 더 세지 않는다")
    assert.throws(() => known.sized("b.xml"), ProbeStopped)
    assert.equal(known.stopped, "size")
    const unknown = new PageProbe(false, Number.POSITIVE_INFINITY, max)
    unknown.sized("a.xml")
    unknown.section("a.xml", root)
    unknown.sized("b.xml")
    assert.equal(unknown.stopped, false)
    assert.throws(() => unknown.section("b.xml", root), ProbeStopped)
    assert.equal(unknown.stopped, "size")
  })
  it("상한을 넘는 줄 캐시 없는 문서: 구역 XML 을 DOM 으로 한 번만 짓고 종전과 같은 경고를 낸다", async () => {
    // 글로 읽는 작은 구역(문단 5만여 개)과 바이트째 읽는 큰 구역(표 칸 5만여 개) 둘 다
    const paras: string[] = []
    for (let i = 0; i <= MAX_AUTO_REFLOW.units; i++) paras.push(`<hp:p><hp:run><hp:t>글</hp:t></hp:run></hp:p>`)
    const small = sec(paras.join("")), large = tableSection(Math.ceil(MAX_AUTO_REFLOW.units / 12) + 10)
    assert.ok(Buffer.byteLength(small, "utf8") < BYTES_SECTION_MIN && Buffer.byteLength(large, "utf8") >= BYTES_SECTION_MIN)
    const proto = DOMParser.prototype
    const fromString = proto.parseFromString, fromBytes = proto.parseFromBytes
    let sectionBuilds = 0
    proto.parseFromString = function (source: string, mime?: string) {
      if (source.includes("<hs:sec")) sectionBuilds++
      return fromString.call(this, source, mime)
    }
    proto.parseFromBytes = function (bytes) {
      sectionBuilds++
      return fromBytes.call(this, bytes)
    }
    try {
      for (const xml of [small, large]) {
        sectionBuilds = 0
        const r = await parse(await makeHwpx(xml))
        assert.ok(r.success)
        assert.equal(sectionBuilds, 1)
        assert.equal(r.metadata?.pageMode, "section")
        assert.ok(r.warnings?.some(w => w.code === "PAGE_BOUNDARY_APPROXIMATE" && w.message.includes("기본 경로에서는 줄을 다시 짜지 않고")))
      }
    } finally {
      proto.parseFromString = fromString
      proto.parseFromBytes = fromBytes
    }
  })
})

describe("ZIP 항목 풀기: 64MB 넘는 항목", () => {
  it("압축 바이트로 낼 수 있는 크기면 한 조각으로 풀고 바이트는 같다", async () => {
    // 4KB 무늬를 되풀이한 64MB 남짓: 압축 바이트의 1,032배 안이라 선언 크기 한 조각으로 푸는 길
    const piece = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 131 + (i >> 3)) & 0xff))
    const size = (64 << 20) + 12345
    const data = Buffer.alloc(size)
    for (let o = 0; o < size; o += piece.length) piece.copy(data, o, 0, Math.min(piece.length, size - o))
    const zip = new JSZip()
    zip.file("Contents/section0.xml", data)
    const file = (await JSZip.loadAsync(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }))).file("Contents/section0.xml")!
    const packed = (file as unknown as { _data: { compressedContent: Uint8Array } })._data.compressedContent
    assert.ok(size > 64 << 20 && size <= packed.length * 1032)
    const out = await readZipEntry(file, "uint8array")
    assert.equal(out.length, size)
    assert.equal(Buffer.compare(Buffer.from(out.buffer, out.byteOffset, out.length), data), 0)
  })
})
