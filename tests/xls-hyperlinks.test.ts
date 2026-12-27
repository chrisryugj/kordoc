/**
 * XLS 칸 하이퍼링크: [MS-XLS] 2.4.140 HLink(0x01B8) = ref8(Ref8U) · hlinkClsid(16) · hyperlink([MS-OSHARED] 2.3.7.1 Hyperlink Object).
 * 바깥 주소(URL 모니커·문자열로 저장한 모니커)가 있는 링크는 XLSX 칸 링크와 같은 "[글](주소)" 로, 범위 링크는 범위 안 글 있는 칸마다 입힌다.
 * 같은 문서 안 위치만 있는 링크·파일 모니커는 바깥 주소가 아니라 글 그대로(XLSX 와 같다)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { decodeHLink } from "../src/xls/hlink.js"
import { label, makeXls, number, rec } from "./review51-xls.js"

const STD_LINK_CLSID = Buffer.from("d0c9ea79f9bace118c8200aa004ba90b", "hex")
const URL_MONIKER_CLSID = Buffer.from("e0c9ea79f9bace118c8200aa004ba90b", "hex")
const FILE_MONIKER_CLSID = Buffer.from("0303000000000000c000000000000046", "hex")

/** HyperlinkString: 글자 수(끝 NUL 포함) u32 · UTF-16LE 글 · NUL */
function hstr(s: string): Buffer {
  const n = Buffer.alloc(4)
  n.writeUInt32LE(s.length + 1, 0)
  return Buffer.concat([n, Buffer.from(s + "\0", "utf16le")])
}

interface LinkSpec { url?: string; urlAsString?: string; file?: string; location?: string; display?: string; frame?: string; extended?: boolean }

function hyperlinkObject(o: LinkSpec): Buffer {
  let flags = 0
  const parts: Buffer[] = []
  if (o.display !== undefined) { flags |= 0x14; parts.push(hstr(o.display)) }  // hlstmfSiteGaveDisplayName | hlstmfHasDisplayName
  if (o.frame !== undefined) { flags |= 0x80; parts.push(hstr(o.frame)) }
  if (o.urlAsString !== undefined) { flags |= 0x101; parts.push(hstr(o.urlAsString)) }  // hlstmfHasMoniker | hlstmfMonikerSavedAsStr
  else if (o.url !== undefined) {
    flags |= 0x03  // hlstmfHasMoniker | hlstmfIsAbsolute
    const url = Buffer.from(o.url + "\0", "utf16le")
    const tail = o.extended ? Buffer.concat([Buffer.from("795881f43b1d7f48af2c825dc4852763", "hex"), Buffer.alloc(8)]) : Buffer.alloc(0)
    const len = Buffer.alloc(4)
    len.writeUInt32LE(url.length + tail.length, 0)
    parts.push(URL_MONIKER_CLSID, len, url, tail)
  } else if (o.file !== undefined) {
    flags |= 0x01
    const head = Buffer.alloc(6)
    head.writeUInt32LE(o.file.length + 1, 2)
    const mid = Buffer.alloc(24)
    mid.writeUInt16LE(0xffff, 0)
    mid.writeUInt16LE(0xdead, 2)
    parts.push(FILE_MONIKER_CLSID, head, Buffer.from(o.file + "\0", "latin1"), mid, Buffer.alloc(4))
  }
  if (o.location !== undefined) { flags |= 0x08; parts.push(hstr(o.location)) }
  const h = Buffer.alloc(8)
  h.writeUInt32LE(2, 0)
  h.writeUInt32LE(flags, 4)
  return Buffer.concat([h, ...parts])
}

/** HLink(0x01B8): rwFirst rwLast colFirst colLast · hlinkClsid · Hyperlink Object */
function hlink(r1: number, r2: number, c1: number, c2: number, o: LinkSpec): Buffer {
  const ref = Buffer.alloc(8)
  ref.writeUInt16LE(r1, 0)
  ref.writeUInt16LE(r2, 2)
  ref.writeUInt16LE(c1, 4)
  ref.writeUInt16LE(c2, 6)
  return rec(0x01b8, Buffer.concat([ref, STD_LINK_CLSID, hyperlinkObject(o)]))
}

async function md(records: Buffer[]): Promise<string> {
  const r = await parse(makeXls([{ name: "S", records }]))
  assert.ok(r.success, r.success ? "" : r.error)
  return r.markdown
}

describe("XLS 칸 하이퍼링크(HLink)", () => {
  it("URL 모니커 링크는 칸 글을 [글](주소) 로", async () => {
    const out = await md([label(0, 0, "이름"), label(0, 1, "누리집"), label(1, 0, "가"), label(1, 1, "홈"), hlink(1, 1, 1, 1, { url: "https://example.com/a?b=1", display: "https://example.com/a?b=1" })])
    assert.match(out, /\[홈\]\(https:\/\/example\.com\/a\?b=1\)/)
  })

  it("serialGUID·uriFlags 가 붙은 긴 URL 모니커도 주소만 읽는다", async () => {
    const out = await md([label(0, 0, "값"), label(1, 0, "메일"), hlink(1, 1, 0, 0, { url: "mailto:a@example.com", extended: true })])
    assert.match(out, /\[메일\]\(mailto:a@example\.com\)/)
  })

  it("문자열로 저장한 모니커와 대상 틀이 앞에 든 링크", async () => {
    const out = await md([label(0, 0, "값"), label(1, 0, "가기"), hlink(1, 1, 0, 0, { frame: "_blank", urlAsString: "http://example.org/" })])
    assert.match(out, /\[가기\]\(http:\/\/example\.org\/\)/)
  })

  it("범위 링크는 범위 안 글 있는 칸마다, 숫자 칸에도 입힌다", async () => {
    const out = await md([label(0, 0, "a"), label(0, 1, "b"), number(1, 0, 42), label(1, 1, "옆"), hlink(1, 1, 0, 1, { url: "https://example.com/" })])
    assert.match(out, /\[42\]\(https:\/\/example\.com\/\)/)
    assert.match(out, /\[옆\]\(https:\/\/example\.com\/\)/)
    assert.doesNotMatch(out, /\[[ab]\]/)
  })

  it("문서 안 위치만 있는 링크·파일 모니커·허용하지 않는 스킴은 글 그대로", async () => {
    const out = await md([
      label(0, 0, "값"), label(1, 0, "시트로"), label(2, 0, "파일"), label(3, 0, "스크립트"),
      hlink(1, 1, 0, 0, { location: "Sheet2!A1" }),
      hlink(2, 2, 0, 0, { file: "C:\\docs\\a.xls" }),
      hlink(3, 3, 0, 0, { url: "javascript:alert(1)" }),
    ])
    assert.doesNotMatch(out, /\]\(/)
    for (const t of ["시트로", "파일", "스크립트"]) assert.ok(out.includes(t))
  })

  it("빈 칸에 걸린 링크는 버리고, 같은 칸에 둘이면 첫 링크만", async () => {
    const out = await md([label(0, 0, "값"), label(1, 0, "가"), hlink(1, 1, 0, 0, { url: "https://one.example/" }), hlink(1, 1, 0, 0, { url: "https://two.example/" }), hlink(5, 5, 3, 3, { url: "https://empty.example/" })])
    assert.match(out, /\[가\]\(https:\/\/one\.example\/\)/)
    assert.ok(!out.includes("two.example") && !out.includes("empty.example"))
  })

  it("칸 글의 [·] 는 문자 참조로, 주소의 괄호는 퍼센트 인코딩으로", async () => {
    const out = await md([label(0, 0, "값"), label(1, 0, "a]b"), hlink(1, 1, 0, 0, { url: "https://example.com/x_(y)" })])
    assert.ok(out.includes("[a&#93;b](https://example.com/x_%28y%29)"), out)
  })

  it("잘린 HLink 레코드는 링크 없이 칸 글만", async () => {
    const whole = hlink(1, 1, 0, 0, { url: "https://example.com/long/path" })
    const cut = Buffer.from(whole.subarray(0, whole.length - 20))
    cut.writeUInt16LE(cut.length - 4, 2)
    const out = await md([label(0, 0, "값"), label(1, 0, "가"), cut])
    assert.ok(out.includes("가") && !out.includes("]("))
  })

  it("바깥 주소와 위치(location)가 함께 든 링크는 주소#위치, 주소에 # 가 이미 있으면 그대로 (XLSX 와 같다)", async () => {
    const out = await md([
      label(0, 0, "값"), label(1, 0, "모니커"), label(2, 0, "문자열"), label(3, 0, "이미"),
      hlink(1, 1, 0, 0, { url: "https://example.com/page", extended: true, location: "sec 2" }),
      hlink(2, 2, 0, 0, { urlAsString: "http://example.org/b", location: "끝" }),
      hlink(3, 3, 0, 0, { url: "https://example.com/a#top", location: "x" }),
    ])
    assert.ok(out.includes("[모니커](https://example.com/page#sec%202)"), out)
    assert.ok(out.includes("[문자열](http://example.org/b#끝)"), out)
    assert.ok(out.includes("[이미](https://example.com/a#top)"), out)
  })

  it("위치가 잘린 레코드는 링크를 내지 않는다", async () => {
    const whole = hlink(1, 1, 0, 0, { url: "https://example.com/p", location: "아주긴위치이름" })
    const cut = Buffer.from(whole.subarray(0, whole.length - 6))
    cut.writeUInt16LE(cut.length - 4, 2)
    const out = await md([label(0, 0, "값"), label(1, 0, "가"), cut])
    assert.ok(out.includes("가") && !out.includes("]("), out)
  })

  it("어느 길이로 잘라도 던지지 않고, 이름·대상 틀·위치가 다 든 링크도 주소만", () => {
    const whole = hlink(1, 1, 0, 0, { display: "보이는 글", frame: "_top", url: "https://example.com/all", extended: true, location: "A1" }).subarray(4)
    assert.equal(decodeHLink(whole)?.url, "https://example.com/all")
    for (let n = 0; n < whole.length; n++) decodeHLink(whole.subarray(0, n))
  })

  it("칸에 띄운 차트 하위 흐름 뒤의 HLink 도 읽고, 차트 흐름 안 레코드는 읽지 않는다", async () => {
    const bof = (dt: number): Buffer => { const d = Buffer.alloc(16); d.writeUInt16LE(0x0600, 0); d.writeUInt16LE(dt, 2); return rec(0x0809, d) }
    const out = await md([label(0, 0, "값"), label(1, 0, "가"), bof(0x20), hlink(1, 1, 0, 0, { url: "https://chart.example/" }), rec(0x000a), hlink(1, 1, 0, 0, { url: "https://sheet.example/" })])
    assert.ok(out.includes("[가](https://sheet.example/)") && !out.includes("chart.example"), out)
  })
})
