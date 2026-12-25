/** XLS 문서 정보(\005SummaryInformation, [MS-OLEPS] 속성 집합) → 결과 metadata: 제목·지은이·키워드·설명·날짜 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import CFB from "cfb"
import { parse } from "../src/index.js"

const BUDGET = readFileSync(new URL("./fixtures/xls/budget.xls", import.meta.url))
const u32 = (v: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b }
const padded = (...bs: Buffer[]): Buffer => { const b = Buffer.concat(bs); return Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]) }
/** VT_LPSTR: 바이트 수(NUL 포함) + 코드 페이지 바이트 */
const lpstr = (bytes: Buffer): Buffer => padded(u32(0x1e), u32(bytes.length + 1), bytes, Buffer.alloc(1))
const codePage = (v: number): Buffer => padded(u32(0x02), u32(v))
const filetime = (iso: string): Buffer => { const b = Buffer.alloc(12); b.writeUInt32LE(0x40); b.writeBigUInt64LE((BigInt(Date.parse(iso)) + 11644473600000n) * 10000n, 4); return b }

/** 엑셀이 쓰는 속성 집합: FMTID_SummaryInformation {F29F85E0-4FF9-1068-AB91-08002B27B3D9} */
function summary(props: [number, Buffer][]): Buffer {
  const head = Buffer.alloc(48)
  head.writeUInt16LE(0xfffe, 0)
  head.writeUInt32LE(1, 24)
  Buffer.from("e0859ff2f94f6810ab9108002b27b3d9", "hex").copy(head, 28)
  head.writeUInt32LE(48, 44)
  let at = 8 + props.length * 8
  const table = props.map(([id, v]) => { const row = Buffer.concat([u32(id), u32(at)]); at += v.length; return row })
  return Buffer.concat([head, u32(at), u32(props.length), ...table, ...props.map(([, v]) => v)])
}
function withSummary(stream?: Buffer): ArrayBuffer {
  const cfb = CFB.read(BUDGET, { type: "buffer" })
  if (stream) CFB.utils.cfb_add(cfb, "/\x05SummaryInformation", stream)
  const out = CFB.write(cfb, { type: "buffer" }) as Buffer
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer
}
async function read(stream?: Buffer) {
  const r = await parse(withSummary(stream))
  assert.ok(r.success)
  return r
}

describe("XLS 문서 정보", () => {
  it("한국어 엑셀(코드 페이지 949)의 제목·지은이·키워드·설명·날짜", async () => {
    const r = await read(summary([
      [1, codePage(949)], [2, lpstr(Buffer.from("bfb9bbea", "hex"))], [4, lpstr(Buffer.from("c8abb1e6b5bf", "hex"))],
      [5, lpstr(Buffer.from("a, b; c"))], [6, lpstr(Buffer.from("note"))], [12, filetime("2009-03-02T01:00:00Z")], [13, filetime("2010-04-16T17:51:42Z")],
    ]))
    const { pageCount, ...info } = r.metadata!
    assert.deepEqual(info, { title: "예산", author: "홍길동", keywords: ["a", "b", "c"], description: "note", createdAt: "2009-03-02T01:00:00Z", modifiedAt: "2010-04-16T17:51:42Z" })
    assert.ok(pageCount! > 0)
    assert.equal(r.markdown, (await read()).markdown, "시트 글은 그대로")
  })

  it("설명이 비면 주제(PPT·HWP 와 같다)", async () => {
    assert.equal((await read(summary([[1, codePage(65001)], [3, lpstr(Buffer.from("주제"))]]))).metadata?.description, "주제")
  })

  it("문서 정보가 없거나 깨졌으면 쪽 수만, 시트 글은 그대로", async () => {
    const plain = await read()
    for (const broken of [Buffer.alloc(60, 0xff), summary([[2, u32(0x1e)]]).subarray(0, 50), Buffer.alloc(3)]) {
      const r = await read(broken)
      assert.deepEqual(r.metadata, plain.metadata)
      assert.equal(r.markdown, plain.markdown)
    }
  })
})
