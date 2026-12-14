/**
 * 65차 리뷰: 개체를 담은 문단의 글 바로 뒤(개체 블록 앞)에 문단을 넣으면 개체 뒤에 들어간다(새 문단은 최상위 문단 뒤에만 들어간다).
 * HWP 는 표일 때만 부분 적용으로 알렸고(60차), HWPX 는 아무것도 알리지 않았다. 그림·글상자도 같은 이유로 밀린다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { hwpxToHwp, markdownToHwpx, parse, patchHwp, patchHwpx } from "../src/index.js"

const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const keepMd = async (b: Uint8Array): Promise<string> => {
  const r = await parse(ab(b), { layoutTables: "keep" })
  assert.ok(r.success)
  return r.success ? r.markdown : ""
}
const HOST = "개체를 띄운 문단 글입니다."

/** HOST 문단 글 run 뒤에 run 들을 넣은 HWPX. "표" 는 문서의 표 문단에서 옮긴다 */
async function hostDoc(objects: Array<"표" | "글상자">): Promise<Uint8Array> {
  const z = await JSZip.loadAsync(await markdownToHwpx(["첫 문단입니다.", HOST, ...objects.map((_, i) => `| 가${i} | 나 |\n| --- | --- |\n| 1 | 2 |`), "끝 문단입니다."].join("\n\n")))
  let sec = await z.file("Contents/section0.xml")!.async("text")
  let runs = ""
  for (const kind of objects) {
    const ti = sec.indexOf("<hp:tbl "), ps = sec.lastIndexOf("<hp:p ", ti), pe = sec.indexOf("</hp:p>", sec.indexOf("</hp:tbl>", ti)) + "</hp:p>".length
    const para = sec.slice(ps, pe)
    sec = sec.slice(0, ps) + sec.slice(pe)
    const tbl = para.slice(para.indexOf("<hp:tbl "), para.indexOf("</hp:tbl>") + "</hp:tbl>".length)
    runs += kind === "표" ? `<hp:run charPrIDRef="0">${tbl}</hp:run>`
      : `<hp:run charPrIDRef="0"><hp:rect id="9" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0"><hp:sz width="20000" widthRelTo="ABSOLUTE" height="3000" heightRelTo="ABSOLUTE" protect="0"/><hp:drawText lastWidth="20000"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP"><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>글상자 안 글입니다.</hp:t></hp:run></hp:p></hp:subList></hp:drawText></hp:rect></hp:run>`
  }
  const at = sec.indexOf("</hp:run>", sec.indexOf(HOST)) + "</hp:run>".length
  z.file("Contents/section0.xml", (sec.slice(0, at) + runs + sec.slice(at)).replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, ""))
  return new Uint8Array(await z.generateAsync({ type: "uint8array" }))
}

const NEW = "새로 넣은 문단"
async function insertAfter(doc: Uint8Array, patch: typeof patchHwpx, line: string) {
  const md = await keepMd(doc)
  assert.ok(md.includes(line), md)
  const want = md.replace(line, `${line}\n\n${NEW}`)
  const r = await patch(doc, want)
  assert.ok(r.success, r.error)
  return { r, want, out: await keepMd(r.data!) }
}

describe("개체를 담은 문단 글 뒤에 넣은 문단은 부분 적용으로 알린다 (65차)", () => {
  for (const [name, patch, conv] of [["HWPX", patchHwpx, async (d: Uint8Array) => d], ["HWP", patchHwp, (d: Uint8Array) => hwpxToHwp(d)]] as const) {
    it(`${name}: 표`, async () => {
      const { r, out } = await insertAfter(await conv(await hostDoc(["표"])), patch, HOST)
      assert.equal(r.applied, 1)
      assert.ok(r.skipped.length === 1 && r.skipped[0].partial && r.skipped[0].after === NEW && /표 뒤에 들어갑니다/.test(r.skipped[0].reason), JSON.stringify(r.skipped))
      assert.ok(out.includes(`| 1 | 2 |\n\n${NEW}\n\n끝 문단입니다.`), out)
    })

    it(`${name}: 한 문단의 표 둘 사이`, async () => {
      const { r, want, out } = await insertAfter(await conv(await hostDoc(["표", "표"])), patch, "| 가0 | 나 |\n| --- | --- |\n| 1 | 2 |")
      assert.equal(r.applied, 1)
      assert.notEqual(out, want)
      assert.ok(r.skipped.some(s => s.partial && /표 뒤에/.test(s.reason)), JSON.stringify(r.skipped))
    })

    it(`${name}: 제자리에 들어가는 문단은 알리지 않는다`, async () => {
      const doc = await conv(await hostDoc(["표"]))
      for (const line of ["| 1 | 2 |", "첫 문단입니다.", "끝 문단입니다."]) {
        const { r, want, out } = await insertAfter(doc, patch, line)
        assert.equal(r.applied, 1, line)
        assert.deepEqual(r.skipped, [], line)
        assert.equal(out, want)
      }
    })
  }

  it("HWPX: 글상자", async () => {
    const { r, want, out } = await insertAfter(await hostDoc(["글상자"]), patchHwpx, HOST)
    assert.equal(r.applied, 1)
    assert.notEqual(out, want)
    assert.ok(r.skipped.length === 1 && r.skipped[0].partial && /글상자 뒤에/.test(r.skipped[0].reason), JSON.stringify(r.skipped))
  })

  it("HWPX: 자리를 모르는 문단(링크 글) 뒤에 넣은 문단은 그 앞이 아니라 제자리에 들어간다", async () => {
    const doc = new Uint8Array(await markdownToHwpx("첫 문단입니다.\n\n자세한 내용은 [안내 누리집](https://example.kr/a) 참고\n\n끝 문단입니다."))
    const { r, want, out } = await insertAfter(doc, patchHwpx, "자세한 내용은 [안내 누리집](https://example.kr/a) 참고")
    assert.equal(r.applied, 1)
    assert.equal(out, want)
    assert.deepEqual(r.skipped, [])
  })

  it("HWPX: 자리를 모르는 문단이 문서 끝이면 문서 끝에 들어간다", async () => {
    const doc = new Uint8Array(await markdownToHwpx("첫 문단입니다.\n\n둘째 문단입니다.\n\n자세한 내용은 [안내 누리집](https://example.kr/a) 참고"))
    const { r, want, out } = await insertAfter(doc, patchHwpx, "자세한 내용은 [안내 누리집](https://example.kr/a) 참고")
    assert.equal(r.applied, 1)
    assert.equal(out, want)
    assert.deepEqual(r.skipped, [])
  })

  it("HWPX: 자리를 모르는 문단이 구역 끝이면 앞 구역 끝에 들어간다. 다음 구역의 구역 정의(secPr)는 첫 문단에 남는다", async () => {
    const link = "자세한 내용은 [안내 누리집](https://example.kr/a) 참고"
    const z = await JSZip.loadAsync(await markdownToHwpx(`첫 문단입니다.\n\n${link}`))
    const second = await JSZip.loadAsync(await markdownToHwpx("둘째 구역 첫 문단입니다.\n\n둘째 구역 끝입니다."))
    z.file("Contents/section1.xml", await second.file("Contents/section0.xml")!.async("text"))
    const hpf = await z.file("Contents/content.hpf")!.async("text")
    const twice = (m: string): string => m + m.replaceAll("section0", "section1")
    z.file("Contents/content.hpf", hpf.replace(/<opf:item [^>]*section0\.xml"[^>]*>/, twice).replace(/<opf:itemref [^>]*idref="section0"[^>]*>/, twice))
    const doc = new Uint8Array(await z.generateAsync({ type: "uint8array" }))
    const { r, want, out } = await insertAfter(doc, patchHwpx, link)
    assert.equal(r.applied, 1)
    assert.equal(out, want)
    assert.deepEqual(r.skipped, [])
    const patched = await JSZip.loadAsync(r.data!)
    const [sec0, sec1] = await Promise.all([0, 1].map(i => patched.file(`Contents/section${i}.xml`)!.async("text")))
    assert.ok(sec0.includes(NEW) && !sec1.includes(NEW), "새 문단은 앞 구역에 든다")
    assert.match(sec1.slice(0, sec1.indexOf("</hp:p>")), /<hp:secPr\b/)
  })

  it("HWPX: 앞뒤 문단 자리를 모두 모르면 앞에 들어갔다고 알린다", async () => {
    const doc = new Uint8Array(await markdownToHwpx("첫 문단입니다.\n\n자세한 내용은 [안내 누리집](https://example.kr/a) 참고\n\n신청은 [접수 누리집](https://example.kr/b) 에서\n\n끝 문단입니다."))
    const { r, want, out } = await insertAfter(doc, patchHwpx, "자세한 내용은 [안내 누리집](https://example.kr/a) 참고")
    assert.equal(r.applied, 1)
    assert.notEqual(out, want)
    assert.ok(r.skipped.length === 1 && r.skipped[0].partial && /보다 앞에/.test(r.skipped[0].reason), JSON.stringify(r.skipped))
  })

  const LINK_A = "자세한 내용은 [안내 누리집](https://example.kr/a) 참고"
  const moved = (r: Awaited<ReturnType<typeof patchHwpx>>): void => {
    assert.equal(r.applied, 1)
    assert.ok(r.skipped.length === 1 && r.skipped[0].partial && r.skipped[0].after === NEW && /다른 자리에 들어갔습니다/.test(r.skipped[0].reason), JSON.stringify(r.skipped))
  }

  it("HWPX: 자리를 모르는 글과 표가 한 문단이면 그 글 뒤에 넣은 문단이 밀린 것을 알린다", async () => {
    const z = await JSZip.loadAsync(await hostDoc(["표"]))
    const sec = await z.file("Contents/section0.xml")!.async("text")
    const link = (await (await JSZip.loadAsync(await markdownToHwpx(`첫 문단입니다.\n\n${LINK_A}`))).file("Contents/section0.xml")!.async("text"))
    const p = link.slice(link.lastIndexOf("<hp:p ", link.indexOf("안내 누리집")))
    const runs = p.slice(p.indexOf(">") + 1, p.indexOf("</hp:p>")).replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/, "")
    const at = sec.lastIndexOf("<hp:run ", sec.indexOf(HOST))
    z.file("Contents/section0.xml", sec.slice(0, at) + runs + sec.slice(sec.indexOf("</hp:run>", at) + "</hp:run>".length))
    const { r, want, out } = await insertAfter(new Uint8Array(await z.generateAsync({ type: "uint8array" })), patchHwpx, LINK_A)
    assert.notEqual(out, want)
    moved(r)
  })

  it("HWPX: 문서 첫머리의 자리 모르는 문단 둘 사이에 넣은 문단이 밀린 것을 알린다", async () => {
    const doc = new Uint8Array(await markdownToHwpx(`${LINK_A}\n\n신청은 [접수 누리집](https://example.kr/b) 에서\n\n셋째 문단입니다.\n\n끝 문단입니다.`))
    const { r, want, out } = await insertAfter(doc, patchHwpx, LINK_A)
    assert.notEqual(out, want)
    moved(r)
  })

  for (const [name, patch, conv] of [["HWPX", patchHwpx, async (d: Uint8Array) => d], ["HWP", patchHwp, (d: Uint8Array) => hwpxToHwp(d)]] as const) {
    it(`${name}: 같은 글 문단이 여럿이어도, 여러 문단을 넣어도 제자리면 알리지 않는다`, async () => {
      const doc = await conv(new Uint8Array(await markdownToHwpx("같은 문단입니다.\n\n가 문단입니다.\n\n같은 문단입니다.\n\n나 문단입니다.\n\n다 문단입니다.")))
      const want = (await keepMd(doc)).replace("가 문단입니다.", "가 문단입니다.\n\n같은 문단입니다.\n\n새 문단 하나").replace("다 문단입니다.", "다 문단을 고침.\n\n같은 문단입니다.")
      const r = await patch(doc, want)
      assert.equal(r.applied, 4, JSON.stringify(r.skipped))
      assert.deepEqual(r.skipped, [])
      assert.equal(await keepMd(r.data!), want)
    })
  }

  it("HWPX: 뒤 표를 지우면서 넣은 문단은 알리지 않는다", async () => {
    const doc = await hostDoc(["표"])
    const md = await keepMd(doc)
    const r = await patchHwpx(doc, md.replace(/\| 가0[\s\S]*?\| 1 \| 2 \|/, NEW))
    assert.ok(!r.skipped.some(s => /뒤에 들어갑니다/.test(s.reason)), JSON.stringify(r.skipped))
  })
})
