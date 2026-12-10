/**
 * 56차 리뷰: 메모마다 붙은 문단 글 전체를 실어 결과가 메모 수 × 문단 길이로 커지던 결함과,
 * 메모 문단에 $·링크가 있으면 블록 글(\$·[글](주소))과 달라 blockIndex 를 못 찾던 결함
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.3"'
async function odt(body: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", "<office:document-content " + NS + "><office:body><office:text>" + body + "</office:text></office:body></office:document-content>")
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE", compressionOptions: { level: 9 } })
}

test("한 문단 메모 300개도 메모마다 문단 전체를 싣지 않고 메모 자리 둘레만 싣는다", async () => {
  let p = ""
  for (let i = 0; i < 300; i++) p += '<office:annotation office:name="m' + i + '"><text:p>메모' + i + "</text:p></office:annotation>" + "가".repeat(495) + "끝" + i + '<office:annotation-end office:name="m' + i + '"/>'
  const r = await parse(await odt("<text:p>앞 문단</text:p><text:p>" + p + "</text:p>"))
  assert.ok(r.success)
  if (!r.success) return
  const memos = r.memos ?? []
  assert.equal(memos.length, 300)
  // 고치기 전: 메모마다 15만 자 문단 전체, 합 4,500만 자
  const total = memos.reduce((n, m) => n + m.paragraph.length, 0)
  assert.ok(total <= 300 * 3000, "memos.paragraph 합 " + total + "자")
  for (const m of memos) {
    assert.equal(m.blockIndex, 1)
    // 줄인 문단 안에서도 offset 은 붙은 글 자리를 가리킨다
    assert.equal(m.paragraph.slice(m.offset, m.offset + m.anchor.length), m.anchor)
  }
  assert.ok(memos[299].anchor.endsWith("끝299"))
})

test("짧은 문단의 메모는 문단 전체와 offset 을 그대로 싣는다", async () => {
  const r = await parse(await odt('<text:p>앞 글 <office:annotation office:name="a"><text:p>확인</text:p></office:annotation>붙은 글<office:annotation-end office:name="a"/> 뒤 글</text:p>'))
  assert.ok(r.success)
  if (!r.success) return
  assert.deepEqual(r.memos?.map(m => [m.anchor, m.paragraph, m.offset, m.blockIndex]), [["붙은 글", "앞 글 붙은 글 뒤 글", 4, 0]])
})

test("메모 문단에 $·링크가 있어도 blockIndex 를 찾는다", async () => {
  const r = await parse(await odt('<text:p>머리</text:p><text:p>가격 $10 <office:annotation office:name="m1"><text:p>메모 글</text:p></office:annotation>확인<office:annotation-end office:name="m1"/> <text:a xlink:href="https://e.com">링크</text:a></text:p>'))
  assert.ok(r.success)
  if (!r.success) return
  assert.equal(r.memos?.length, 1)
  // 고치기 전: blockIndex 없음
  assert.equal(r.memos?.[0].blockIndex, 1, JSON.stringify(r.memos))
})
