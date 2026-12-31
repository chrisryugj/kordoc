/**
 * 변경 추적으로 지운 글·표는 채우기·도장·메모의 대상이 아니다: 파서는 최종본처럼 지운 구간을 내지 않는데 채우기는 읽어서,
 * 값이 지운 표에 들어가고도 채웠다고 보고했다. 추적이 남은 양식을 채운 결과는 추적을 반영한 양식을 채운 결과와 같아야 한다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { addMemoHwpx, extractClickHereFields, fillHwpx, markdownToHwpx, parse, placeSealHwpx } from "../src/index.js"
import { scanSectionXml } from "../src/roundtrip/source-map.js"

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
const FORM = `<table><tr><td>성명</td><td></td></tr><tr><td>연락처</td><td></td></tr></table>`
const begin = (id = 1) => `<hp:deleteBegin Id="${id}" TcId="${id}"/>`
const end = (id = 1) => `<hp:deleteEnd Id="${id}" TcId="${id}"/>`
const run = (t: string) => `<hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>`

async function edited(md: string, edit: (xml: string) => string): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md))
  const xml = await zip.file("Contents/section0.xml")!.async("string")
  const next = edit(xml)
  assert.notEqual(next, xml, "시험 문서를 고치지 못함")
  zip.file("Contents/section0.xml", next)
  return zip.generateAsync({ type: "arraybuffer" })
}
const section = async (buf: ArrayBuffer): Promise<string> => (await JSZip.loadAsync(buf)).file("Contents/section0.xml")!.async("string")
const markdown = async (buf: ArrayBuffer): Promise<string> => {
  const r = await parse(buf)
  assert.ok(r.success)
  return r.markdown
}
const marks = (xml: string): string => [...xml.matchAll(/<hp:(?:delete|insert)(?:Begin|End)\b[^>]*>/g)].map(m => m[0]).join("")
/** 첫 표 문단 ~ 첫 "소속" 문단을 지운 구간으로 */
const deleteFirstForm = (x: string): string => {
  const p = x.lastIndexOf("<hp:p ", x.indexOf("<hp:tbl")), a = x.indexOf(">", p) + 1, b = x.indexOf("</hp:p>", x.indexOf("소속"))
  return x.slice(0, a) + run(begin()) + x.slice(a, b) + run(end()) + x.slice(b)
}
const TWICE = `# 신청서\n\n${FORM}\n\n소속: \n\n${FORM}\n\n소속: \n`

describe("변경 추적으로 지운 글이 있는 양식 채우기", () => {
  it("배열 값이 지운 표·문단이 아니라 살아 있는 자리로 간다", async () => {
    const r = await fillHwpx(await edited(TWICE, deleteFirstForm), { 성명: ["홍길동"], 연락처: "02-000-0000", 소속: ["총무과"] })
    const md = await markdown(r.buffer)
    assert.match(md, /성명 \| 홍길동/)
    assert.match(md, /연락처 \| 02-000-0000/)
    assert.match(md, /소속: 총무과/)
    assert.deepEqual(r.filled.map(f => f.label), ["성명", "연락처", "소속"])
    assert.equal(r.filled[0].target?.table, 0, "표 번호는 읽은 표와 같다")
    const xml = await section(r.buffer)
    assert.equal(xml.split("홍길동").length - 1, 1)
    assert.ok(xml.indexOf("홍길동") > xml.indexOf("<hp:deleteEnd"))
  })

  it("지운 자리에만 있는 이름표는 못 채운 것으로 알린다", async () => {
    const buf = await edited(`${FORM}\n\n소속: \n\n담당: \n`, deleteFirstForm)
    const r = await fillHwpx(buf, { 성명: "홍길동", 담당: "총무과" })
    assert.deepEqual(r.unmatched, ["성명"])
    assert.match(await markdown(r.buffer), /담당: 총무과/)
  })

  it("값 칸의 지운 옛 값은 두고 새 값을 지운 구간 밖에 적는다", async () => {
    for (const body of [`${begin()}김철수${end()}`, `${begin()}김철수${end()}<hp:insertBegin Id="2" TcId="2"/>이영희<hp:insertEnd Id="2" TcId="2"/>`]) {
      const buf = await edited(`<table><tr><td>성명</td><td>김철수</td></tr><tr><td>연락처</td><td></td></tr></table>`, x => x.replace("김철수", body))
      const r = await fillHwpx(buf, { 성명: "홍길동" })
      const xml = await section(r.buffer)
      assert.match(await markdown(r.buffer), /성명 \| 홍길동 \|/)
      assert.ok(xml.includes(`${begin()}김철수${end()}`), "지운 글은 그대로")
      assert.equal(marks(xml), marks(await section(buf)), "변경 추적 표지는 그대로")
      assert.ok(!xml.includes("이영희"))
    }
  })

  it("run 을 넘는 지운 구간: 글이 없는 살아 있는 run 에 적는다", async () => {
    const buf = await edited(`<table><tr><td>성명</td><td>김철수</td></tr><tr><td>연락처</td><td></td></tr></table>`, x => x.replace(
      /<hp:run\b[^>]*><hp:t>김철수<\/hp:t><\/hp:run>/, `<hp:run charPrIDRef="0"><hp:ctrl>${begin()}</hp:ctrl><hp:t>김철수</hp:t></hp:run><hp:run charPrIDRef="0"><hp:ctrl>${end()}</hp:ctrl></hp:run>`))
    const r = await fillHwpx(buf, { 성명: "홍길동" })
    assert.match(await markdown(r.buffer), /성명 \| 홍길동 \|/)
    assert.ok((await section(r.buffer)).includes("김철수"))
  })

  it("이름표에서 지운 글은 이름을 맞출 때 보지 않는다", async () => {
    const buf = await edited(`<table><tr><td>성명</td><td></td></tr><tr><td>연락처</td><td></td></tr></table>\n\n소속: \n`, x => x
      .replace("성명", `${begin()}신청인 이름${end()}성명`).replace("소속:", `${begin()}부서명${end()}소속:`))
    const r = await fillHwpx(buf, { 성명: "홍길동", 소속: "총무과" })
    const md = await markdown(r.buffer)
    assert.match(md, /성명 \| 홍길동/)
    assert.match(md, /소속: 총무과/)
    assert.deepEqual(r.filled.map(f => f.label), ["성명", "소속"])
  })

  it("칸 안의 지운 중첩표는 채우지 않는다", async () => {
    const inner = `<table><tr><td>성명</td><td></td></tr><tr><td>연락처</td><td></td></tr></table>`
    const buf = await edited(`<table><tr><td>구분</td><td>안내<br>${inner}</td></tr><tr><td>비고</td><td></td></tr></table>\n\n${FORM}`, x => {
      const t = x.indexOf("<hp:tbl", x.indexOf("<hp:tbl") + 1), p = x.lastIndexOf("<hp:p ", t), a = x.indexOf(">", p) + 1
      const b = x.indexOf("</hp:p>", x.indexOf("</hp:tbl>", t))
      return x.slice(0, a) + run(begin()) + x.slice(a, b) + run(end()) + x.slice(b)
    })
    const r = await fillHwpx(buf, { 성명: ["홍길동"] })
    assert.match(await markdown(r.buffer), /성명 \| 홍길동/)
  })

  it("지운 누름틀은 채우지도 목록에 내지도 않는다", async () => {
    const field = (id: number) => `<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="${id}" type="CLICK_HERE" name="성명" dirty="0"/></hp:ctrl></hp:run>${run("이름")}<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldEnd beginIDRef="${id}"/></hp:ctrl></hp:run>`
    const buf = await edited("머리 줄\n\n첫째 줄\n\n둘째 줄\n", x => x
      .replace(/<hp:run\b[^>]*><hp:t>첫째 줄<\/hp:t><\/hp:run>/, run(begin()) + field(11) + run(end()))
      .replace(/<hp:run\b[^>]*><hp:t>둘째 줄<\/hp:t><\/hp:run>/, field(12)))
    assert.equal((await section(buf)).split("CLICK_HERE").length - 1, 2)
    assert.equal((await extractClickHereFields(buf)).length, 1)
    const r = await fillHwpx(buf, { 성명: ["홍길동"] })
    assert.equal(r.filled.length, 1)
    assert.match(await markdown(r.buffer), /홍길동/)
  })

  it("도장·메모는 지운 글을 앵커로 세지 않는다", async () => {
    const buf = await edited("신청인 (인)\n\n대표자 (인)\n", x => x.replace("신청인 (인)", `${begin()}신청인 (인)${end()}끝`))
    const s = await placeSealHwpx(buf, [{ anchor: "(인)", image: PNG }])
    const sx = await section(s.buffer)
    assert.ok(sx.indexOf("<hp:pic") > sx.indexOf("대표자 (인)"))
    await assert.rejects(placeSealHwpx(buf, [{ anchor: "신청인", image: PNG }]), /0회 등장/)
    const m = await section((await addMemoHwpx(buf, [{ anchor: "(인)", text: "확인" }])).buffer)
    assert.ok(m.indexOf('type="MEMO"') > m.indexOf("대표자 "))
    // 지운 글 바로 뒤 글에 단 메모도 hp:t 를 바르게 끊는다
    const tail = await addMemoHwpx(buf, [{ anchor: "끝", text: "확인" }])
    assert.match(await section(tail.buffer), /<hp:deleteEnd Id="1" TcId="1"\/><\/hp:t><hp:ctrl><hp:fieldBegin/)
    assert.match(await markdown(tail.buffer), /끝/)
  })

  it("앵커 뒤가 지운 글이면 도장을 지운 구간 밖에 넣는다", async () => {
    for (const [name, body] of [
      ["다음 run 에서 끝남", `대표자 (인)${begin()}지운 글</hp:t></hp:run>${run(`마저${end()}`)}<hp:run charPrIDRef="0"><hp:t>`],
      ["다음 문단에서 끝남", `대표자 (인)${begin()}지운 글`],
    ]) {
      const buf = await edited("머리 줄\n\n대표자 (인)\n\n꼬리 줄\n", x => {
        const y = x.replace("대표자 (인)", body)
        return name === "다음 문단에서 끝남" ? y.replace("꼬리 줄", `${end()}꼬리 줄`) : y
      })
      const sx = await section((await placeSealHwpx(buf, [{ anchor: "(인)", image: PNG }])).buffer)
      const pic = sx.indexOf("<hp:pic"), a = sx.indexOf("<hp:deleteBegin"), b = sx.indexOf("<hp:deleteEnd")
      assert.ok(pic > 0 && (pic < a || pic > b), name)
      assert.equal(sx.lastIndexOf("<hp:p ", pic), sx.lastIndexOf("<hp:p ", sx.indexOf("대표자")), `${name}: 앵커 문단 안`)
    }
  })

  it("짝이 없는 지운 시작 표지는 없는 것으로 본다", async () => {
    const buf = await edited(FORM, x => x.replace("성명", `성명${begin(9)}`))
    assert.match(await markdown((await fillHwpx(buf, { 성명: "홍길동", 연락처: "02-000-0000" })).buffer), /연락처 \| 02-000-0000/)
  })

  it("추적 표지가 없는 문서의 훑기 결과는 그대로다", async () => {
    const xml = await section(await markdownToHwpx(TWICE) as ArrayBuffer)
    assert.deepEqual(scanSectionXml(xml, 0, true), scanSectionXml(xml, 0))
  })
})
