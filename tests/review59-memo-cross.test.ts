/**
 * 59차 리뷰: addMemoHwpx 가 이미 메모가 붙은 문단에서 앵커가 그 메모 범위와 엇갈리면(앞 메모 "가나다라", 새 메모 "다라마바")
 * 필드를 fieldBegin1·fieldBegin2·fieldEnd1·fieldEnd2 로 엇갈려 넣었다. 파서는 fieldEnd 를 마지막에 연 필드와 짝지어(스택)
 * 다시 읽은 붙은 글이 "가나다라마바"·"다라" 로 바뀌었다.
 * 쓰기: 앵커가 기존 필드나 이번에 단 메모 경계를 가로지르면 거절. 읽기: fieldEnd 는 beginIDRef 로 제 fieldBegin 과 짝짓는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { addMemoHwpx, markdownToHwpx, parse } from "../src/index.js"

const anchorsOf = async (buf: ArrayBuffer): Promise<string[]> => {
  const r = await parse(buf, { memos: true })
  assert.ok(r.success)
  return (r.memos ?? []).map(m => `${m.text}=${m.anchor}`).sort()
}

const base = () => markdownToHwpx("첫째 문단 가나다라마바사 끝\n\n둘째 문단")

/** XML 에서도 필드가 겹쳐 들어갔나 (나중에 연 필드가 먼저 닫힌다) */
const assertNested = async (buf: ArrayBuffer, label: string): Promise<void> => {
  const xml = await (await JSZip.loadAsync(buf)).file("Contents/section0.xml")!.async("string")
  const stack: string[] = []
  for (const m of xml.matchAll(/<hp:field(Begin|End)\b[^>]*?\b(?:id|beginIDRef)="(\d+)"/g)) {
    if (m[1] === "Begin") stack.push(m[2]!)
    else assert.equal(stack.pop(), m[2], label)
  }
  assert.equal(stack.length, 0, label)
}

test("메모 넣기: 기존 메모 범위와 엇갈린 앵커는 거절한다", async () => {
  const one = await addMemoHwpx(await base(), [{ anchor: "가나다라", text: "메모 하나" }])
  // 고치기 전: 거절 없이 넣고 다시 읽으면 ["메모 둘=다라", "메모 하나=가나다라마바"]
  await assert.rejects(addMemoHwpx(one.buffer, [{ anchor: "다라마바", text: "메모 둘" }]), /엇갈립니다/)
  await assert.rejects(addMemoHwpx(one.buffer, [{ anchor: "나다라마", text: "메모 둘" }]), /엇갈립니다/)
})

test("메모 넣기: 한 번에 단 메모끼리 엇갈려도 거절한다", async () => {
  await assert.rejects(addMemoHwpx(await base(), [{ anchor: "가나다라", text: "하나" }, { anchor: "다라마바", text: "둘" }]), /엇갈립니다/)
})

test("메모 넣기: 기존 메모 안에 들거나 통째로 덮는 앵커는 그대로 단다 (시작·끝을 나눠 가져도)", async () => {
  const cases: Array<[string, string]> = [
    ["가나다라", "나다"], ["가나다라", "가나다라마바"], ["가나다라", "다라"], ["가나다라", "가나"], ["가나다라", "가나다라"],
    ["다라", "가나다라"], ["가나", "가나다라"], ["다라", "마바"], ["다라", "가나"], ["다라마", "가나다라마바사"],
  ]
  for (const [a, b] of cases) {
    const one = await addMemoHwpx(await base(), [{ anchor: a, text: "메모 하나" }])
    const two = await addMemoHwpx(one.buffer, [{ anchor: b, text: "메모 둘" }])
    assert.deepEqual(await anchorsOf(two.buffer), [`메모 둘=${b}`, `메모 하나=${a}`], `${a} 뒤에 ${b}`)
    await assertNested(two.buffer, `${a} 뒤에 ${b}`)
  }
})

test("메모 넣기: 한 번에 단 메모가 끝이나 시작을 나눠 갖거나 맞닿아도 겹침 차례로 넣는다", async () => {
  const cases: Array<[string, string]> = [["가나다라", "다라"], ["다라", "가나다라"], ["가나다라", "가나"], ["가나", "가나다라"], ["가나", "다라"], ["가나다라", "가나다라"]]
  for (const [a, b] of cases) {
    const r = await addMemoHwpx(await base(), [{ anchor: a, text: "하나" }, { anchor: b, text: "둘" }])
    assert.deepEqual(await anchorsOf(r.buffer), [`둘=${b}`, `하나=${a}`], `${a} + ${b}`)
    await assertNested(r.buffer, `${a} + ${b}`)
  }
})

test("메모 읽기: 엇갈린 필드는 beginIDRef 로 짝지어 붙은 글을 낸다", async () => {
  // 바깥 "가나다라마바"(하나)·안쪽 "다라"(둘)를 단 뒤 두 fieldEnd 자리를 맞바꿔 하나=가나다라, 둘=다라마바 로 엇갈리게 만든다
  const r = await addMemoHwpx(await base(), [{ anchor: "가나다라마바", text: "하나" }, { anchor: "다라", text: "둘" }])
  const zip = await JSZip.loadAsync(r.buffer)
  const xml = await zip.file("Contents/section0.xml")!.async("string")
  const ends = [...xml.matchAll(/<hp:ctrl><hp:fieldEnd [^>]*\/><\/hp:ctrl>/g)]
  assert.equal(ends.length, 2)
  const [x, y] = ends as [RegExpMatchArray, RegExpMatchArray]
  const swapped = xml.slice(0, x.index) + y[0] + xml.slice(x.index! + x[0].length, y.index) + x[0] + xml.slice(y.index! + y[0].length)
  zip.file("Contents/section0.xml", swapped)
  const crossed = await zip.generateAsync({ type: "arraybuffer" })
  // 고치기 전(스택): ["둘=다라", "하나=가나다라마바"]
  assert.deepEqual(await anchorsOf(crossed), ["둘=다라마바", "하나=가나다라"])
})
