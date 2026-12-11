/**
 * 60차 리뷰: HWP 5.x 패치(patchHwp)로 넣은 평문 문단이 앞 문단의 자동 번호를 물려받던 것.
 * 새 문단은 앞 문단의 문단 머리(PARA_HEADER: 문단 모양·스타일)를 본뜨는데, 문단 모양에 문단 번호(머리 종류 번호)가 있으면
 * 새 평문이 "2. 새 평문" 번호 문단이 되고 뒤 번호가 모두 하나씩 밀렸다(HWPX 구조 편집은 자동 번호 문단을 견본에서 뺀다).
 * 머리 있는 문단 모양은 견본에서 빼고 가까운 평문 문단 모양을 쓴다. 그런 견본이 없으면 넣지 않고 건너뜀으로 알린다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import JSZip from "jszip"
import { parse, patchHwp, markdownToHwpx, hwpxToHwp } from "../src/index.js"

const ab = (b: Uint8Array | Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const numbered = (md: string) => [...md.matchAll(/(?:^|\n)(\d+)\. ([^\n]{0,12})/g)].map(m => `${m[1]}.${m[2]}`)

/** numbered 글의 문단을 문단 번호("^1.") 문단 모양으로 바꾼 HWP */
async function numberedHwp(md: string, numberedTexts: string[]): Promise<Uint8Array> {
  const z = await JSZip.loadAsync(await markdownToHwpx(md))
  let head = await z.file("Contents/header.xml")!.async("text")
  let sec = await z.file("Contents/section0.xml")!.async("text")
  const base = /<hh:paraPr id="0"[\s\S]*?<\/hh:paraPr>/.exec(head)![0]
  const cnt = Number(/<hh:paraProperties itemCnt="(\d+)"/.exec(head)![1])
  const np = base.replace('id="0"', `id="${cnt}"`).replace(/<hh:heading [^>]*\/>/, '<hh:heading type="NUMBER" idRef="1" level="0"/>')
  head = head.replace("</hh:paraProperties>", np + "</hh:paraProperties>").replace(`<hh:paraProperties itemCnt="${cnt}"`, `<hh:paraProperties itemCnt="${cnt + 1}"`)
    .replace(/(<hh:paraHead start="1" level="1"[^>]*?)\/>/, "$1>^1.</hh:paraHead>")
  for (const t of numberedTexts) {
    const ps = sec.lastIndexOf("<hp:p ", sec.indexOf(t))
    sec = sec.slice(0, ps) + sec.slice(ps).replace(/paraPrIDRef="\d+"/, `paraPrIDRef="${cnt}"`)
  }
  z.file("Contents/header.xml", head)
  z.file("Contents/section0.xml", sec)
  return hwpxToHwp(await z.generateAsync({ type: "uint8array" }))
}

async function md(data: Uint8Array | undefined): Promise<string> {
  assert.ok(data)
  const r = await parse(ab(data!), { layoutTables: "keep" })
  assert.ok(r.success)
  return r.success ? r.markdown : ""
}

test("HWP 패치: 번호 문단 뒤에 넣은 평문은 번호가 붙지 않고 뒤 번호를 밀지 않는다(가까운 평문 문단 모양)", async () => {
  const hwp = await numberedHwp("첫 평문 문단입니다.\n\n번호 문단 하나\n\n번호 문단 둘\n\n끝 평문 문단입니다.", ["번호 문단 하나", "번호 문단 둘"])
  const before = await md(hwp)
  assert.deepEqual(numbered(before), ["1.번호 문단 하나", "2.번호 문단 둘"], "시험 전제: 번호 문단")
  const r = await patchHwp(hwp, before.replace("번호 문단 하나", "번호 문단 하나\n\n새로 넣은 평문"))
  assert.ok(r.success)
  assert.equal(r.applied, 1)
  const after = await md(r.data)
  assert.deepEqual(numbered(after), numbered(before))
  assert.ok(after.includes("\n새로 넣은 평문\n"), after)
})

test("HWP 패치: 본뜰 평문 문단 모양이 없으면(모두 번호 문단) 넣지 않고 건너뜀으로 알린다", async () => {
  const hwp = await numberedHwp("번호 문단 하나\n\n번호 문단 둘\n\n번호 문단 셋", ["번호 문단 하나", "번호 문단 둘", "번호 문단 셋"])
  const before = await md(hwp)
  assert.deepEqual(numbered(before), ["1.번호 문단 하나", "2.번호 문단 둘", "3.번호 문단 셋"], "시험 전제: 번호 문단")
  const r = await patchHwp(hwp, before.replace("번호 문단 하나", "번호 문단 하나\n\n새로 넣은 평문"))
  assert.ok(r.success)
  assert.equal(r.applied, 0)
  assert.ok(r.skipped.some(s => s.reason.includes("문단 번호")), JSON.stringify(r.skipped))
  assert.deepEqual(numbered(await md(r.data)), numbered(before))
})

const EXAM = new URL("../bench/corpus/rhwp/exam_social-p1.hwp", import.meta.url)
test("HWP 패치: 실문서 문항 번호 뒤 평문 문단(코퍼스)", { skip: !existsSync(EXAM) && "코퍼스 없음" }, async () => {
  const src = readFileSync(EXAM)
  const before = await md(src)
  const lines = before.split("\n")
  const i = lines.findIndex(l => /^1\. 밑줄 친/.test(l))
  assert.ok(i >= 0)
  lines.splice(i + 1, 0, "", "새로 넣은 평문")
  const r = await patchHwp(new Uint8Array(src), lines.join("\n"))
  assert.ok(r.success)
  assert.equal(r.applied, 1)
  const after = await md(r.data)
  assert.deepEqual(numbered(after), numbered(before))
  assert.ok(after.includes("\n새로 넣은 평문\n"), "평문으로 들어가야")
})
