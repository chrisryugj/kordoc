/** 65회차: .ppt 그림 스트림 때문에 글까지 잃던 것, 작은 파일로 그림을 되풀이해 풀던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { deflateSync } from "node:zlib"
import { parse } from "../src/index.js"
import { BODY, cat, cf, deck, drawing, fbse, fopt, OTHER, outlineRef, overlapped, pf, pp9Tags, rec, shape, style, text, textBox, u16, u32, u8, utf16, type Slide } from "./review65-ppt-build.js"

/** pib(1부터)를 보이는 그림 도형 */
const picture = (pib: number) => shape({ fopt: fopt([0x4104, pib]) })
/** JPEG BLIP: UID 16바이트 + tag + 데이터 */
const jpeg = (size: number) => rec(0xf01d, cat(Buffer.alloc(16, 1), u8(0xff, 0xff, 0xd8, 0xff, 0xe0), Buffer.alloc(size)), 0, 0x46a)

describe("PPT 그림 스트림(Pictures)이 크거나 깨진 파일", () => {
  it("그림 합계가 100MB 를 넘어도 글과 그림을 낸다: 종전엔 images: false 여도 문서 전체가 실패했다", async () => {
    const photo = jpeg(52 * 1024 * 1024)
    const slides: Slide[] = [0, 1].map(i => ({ shapes: [textBox(`현장 사진 ${i + 1}`), picture(i + 1)] }))
    const file = deck(slides, { bstore: [fbse(5, 0), fbse(5, photo.length)], pictures: cat(photo, photo) })
    for (const images of [true, false]) {
      const r = await parse(file, { images })
      assert.ok(r.success, r.success ? "" : r.error)
      assert.equal(r.markdown, "현장 사진 1\n\n\n![image](image_001.jpg)\n\n현장 사진 2\n\n\n![image](image_002.jpg)")
      assert.equal(r.warnings, undefined)
      assert.deepEqual((r.images ?? []).map(i => i.data.length), images ? [photo.length - 25, photo.length - 25] : [])
    }
  })

  it("디렉터리에 적힌 그림 스트림 크기가 파일보다 크면(손상) 그림만 건너뛰고 경고", async () => {
    const file = deck([{ shapes: [textBox("본문"), picture(1)] }], { bstore: [fbse(5, 0)], pictures: jpeg(8000) })
    const bytes = Buffer.from(file)
    const name = Buffer.from("Pictures\0", "utf16le")
    bytes.writeUInt32LE(0x7fffffff, bytes.indexOf(name) + 120)
    const r = await parse(file)
    assert.ok(r.success, r.success ? "" : r.error)
    assert.equal(r.markdown, "본문")
    assert.deepEqual(r.warnings?.map(w => [w.page, w.code]), [[1, "SKIPPED_IMAGE"]])
  })

  it("뒤가 잘려 적힌 크기가 남은 파일보다 큰 본문 스트림은 종전처럼 있는 데까지 읽는다", async () => {
    const body = "본문".repeat(2000)
    const bytes = Buffer.from(deck([{ shapes: [textBox(body)] }]))
    bytes.writeUInt32LE(bytes.length + 5000, bytes.indexOf(Buffer.from("PowerPoint Document\0", "utf16le")) + 120)
    const r = await parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer)
    assert.ok(r.success, r.success ? "" : r.error)
    assert.equal(r.markdown, body)
  })
})

describe("PPT 되풀이 예산", () => {
  it("글 하나 뒤에 글 양식 레코드가 여럿이면 마지막 하나만 읽는다: 레코드마다 글 전체를 다시 나눴다(995KB 파일 33초)", async () => {
    const elapsed = async (atoms: number) => {
      const list = [...text(BODY, "\r".repeat(200_000)), ...Array.from({ length: atoms }, () => style())]
      const file = deck([{ list, shapes: [textBox("본문")] }])
      const t = performance.now()
      const r = await parse(file)
      assert.ok(r.success)
      assert.equal(r.markdown, "본문")
      return performance.now() - t
    }
    await elapsed(1) // 데우기
    const one = await elapsed(1), many = await elapsed(300)
    assert.ok(many < one * 10 + 200, `레코드 1개 ${one.toFixed(0)}ms, 300개 ${many.toFixed(0)}ms`)
  })

  it("길이 0 인 첨자 run 은 문단에 담지 않는다: 두 글자 글 하나에 빈 run 2만 개를 두고 도형 2,000개가 가리키는 0.28MB 파일이 23초였다", async () => {
    const position = (p: number) => cat(u32(0x80000), u16(p))
    const empty = Array.from({ length: 5000 }, (_, i) => cf(0, position(i % 2 ? 30 : -30)))
    const file = (runs: Buffer[]) => deck([{ list: text(BODY, "m2", style(pf(3), cf(1), ...runs, cf(1, position(30)), cf(1))), shapes: Array.from({ length: 2000 }, () => shape({ box: outlineRef(0) })) }])
    const elapsed = async (runs: Buffer[]) => {
      const f = file(runs), t = performance.now()
      const r = await parse(f)
      assert.ok(r.success)
      assert.equal(r.blocks.length, 2000)
      assert.equal(r.blocks[0].text, "m<sup>2</sup>")
      return performance.now() - t
    }
    await elapsed([]) // 데우기
    const none = await elapsed([]), many = await elapsed(empty)
    assert.ok(many < none * 5 + 500, `빈 run 0개 ${none.toFixed(0)}ms, 5,000개 ${many.toFixed(0)}ms`)
  })

  it("글자 수로 세어지지 않는 빈 run·번호 항목은 레코드 예산에서 뺀다: 슬라이드 2,000장이 그림 하나를 겹쳐 가리키는 1MB 파일이 16초였다", async () => {
    const n = 400, k = 4000
    const repeat = (b: Buffer, times: number) => Buffer.alloc(b.length * times, b)
    const runs = {
      글자: textBox("ab", style(pf(3), repeat(cf(0, cat(u32(0x80000), u16(30))), k), cf(3))),
      문단: textBox("ab", style(repeat(pf(0, 1), k), pf(3), cf(3))),
      번호: shape({ data: [pp9Tags([rec(0x0fac, Buffer.alloc(12 * k))])], box: text(OTHER, "ab", style(pf(3), cf(3))) }),
    }
    for (const [name, box] of Object.entries(runs)) {
      const r = await parse(overlapped(n, drawing([box])))
      assert.ok(r.success)
      assert.equal(r.blocks[0].text, "ab")
      assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && w.message.includes("레코드 수 상한")), name)
    }
  })

  it("워드아트 글은 쓸 때만 풀고, 공백뿐이어도 본문 글자 수 상한에 센다", async () => {
    const blank = fopt([0x00c0, utf16(" ".repeat(1_000_000) + "\0")])
    const r = await parse(overlapped(20, drawing([shape({ fopt: blank })])))
    assert.ok(!r.success)
    assert.match(r.error, /본문 글자 수 크기 초과/)
    const unused = await parse(overlapped(20, drawing([shape({ fopt: blank, box: text(OTHER, "글") })])))
    assert.ok(unused.success)
    assert.equal(unused.blocks.length, 20)
  })

  it("풀어도 거의 나오지 않는 메타파일은 압축 글 크기를 센다(문서 하나 16MB): 한 레코드를 가리키는 항목이 많아도 거기서 멈춘다", async () => {
    // 압축 글 자리 1MB, 풀면 1바이트
    const body = cat(deflateSync(Buffer.from("A")), Buffer.alloc(1024 * 1024))
    const emf = rec(0xf01a, cat(Buffer.alloc(16, 3), u32(1000), Buffer.alloc(24), u32(body.length), u8(0x00, 0xfe), body), 0, 0x3d4)
    const pics = Array.from({ length: 200 }, (_, i) => picture(i + 1))
    const r = await parse(deck([{ shapes: [...pics, textBox("끝")] }], { bstore: pics.map(() => fbse(2, 0)), pictures: emf }))
    assert.ok(r.success)
    assert.equal(r.images?.length, 16)
    // 못 읽은 184개: 같은 사유는 처음 10건 뒤 요약 한 줄로(77회차 그림 경고 상한)
    const budget = r.warnings?.filter(w => w.message.includes("메타파일 압축 글이 16MB")) ?? []
    assert.equal(budget.length, 11)
    assert.match(budget[10].message, /^PPT 그림 174건을 더 읽지 못했습니다 \(같은 사유: /)
    assert.match(r.markdown, /끝$/)
  })

  it("그림 설명(imageAlt)도 본문 글자 수 상한에 센다", async () => {
    const alt = utf16("설명".repeat(500_000) + "\0")
    const pics = Array.from({ length: 17 }, () => shape({ fopt: rec(0xf00b, cat(u16(0x4104), u32(1), u16(0x8381), u32(alt.length), alt), 3, 2) }))
    const file = deck([{ shapes: pics }], { bstore: [fbse(5, 0)], pictures: jpeg(8000) })
    assert.ok((await parse(file)).success)
    const r = await parse(file, { imageAlt: true })
    assert.ok(!r.success)
    assert.match(r.error, /본문 글자 수 크기 초과/)
  })
})
