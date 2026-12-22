/**
 * 52차 리뷰: HWP→HWPX 변환기(src/hwp5/to-hwpx/) 결함 재현. 레코드의 수 하나가 출력·메모리·시간을 입력 크기와 무관하게 늘리던 것,
 * 변환이 통째로 실패하던 것, 구역 글이 빠졌는데 알리지 않던 것, 패키지 이름·본문 글을 잘못 쓰던 것.
 * 무거운 사례(그러데이션 색 수·글자 모양 구간)는 자식 프로세스의 시간·최대 RSS 로 잰다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"
import JSZip from "jszip"
import { hwpToHwpx, convertToHwpx, parse } from "../src/index.js"
import * as H from "./review52-h2x.js"
import { budget } from "./time-budget.js"

const here = dirname(fileURLToPath(import.meta.url))
interface ChildOut { inputKB: number; ms: number; baseRssMB: number; maxRssMB: number; headerChars: number; sectionChars: number }
function child(kind: string, size: number, heapMB: number): { status: number | null; out?: ChildOut; stderr: string } {
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heapMB}`, "--import", "tsx", join(here, "review52-h2x-child.ts"), kind, String(size)],
    { encoding: "utf8", timeout: 120_000, maxBuffer: 1 << 20 })
  const line = r.stdout.trim().split("\n").pop()
  return { status: r.status, out: r.status === 0 && line ? JSON.parse(line) : undefined, stderr: (r.stderr ?? "").slice(-300) }
}
const part = async (hwpx: Uint8Array, name: string): Promise<string> => (await JSZip.loadAsync(hwpx)).file(name)!.async("string")
const section = (hwpx: Uint8Array, i = 0): Promise<string> => part(hwpx, `Contents/section${i}.xml`)
const count = (s: string, re: RegExp): number => (s.match(re) ?? []).length

describe("52차 HWP→HWPX: 레코드의 수 하나가 출력·메모리를 키우지 않는다", () => {
  it("테두리 그러데이션 색 수 0x7fffffff(3KB 문서)에 힙을 다 쓰지 않고, 레코드에 없는 색은 쓰지 않는다", async () => {
    const r = child("gradation", 0x7fffffff, 256)
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.out!.maxRssMB - r.out!.baseRssMB < 100 && r.out!.ms < budget(3000) && r.out!.headerChars < 10_000, JSON.stringify(r.out))
    assert.match(await part(await hwpToHwpx(H.gradationDoc(0x7fffffff)), "Contents/header.xml"), /<hc:gradation [^>]*colorNum="0"[^>]*><\/hc:gradation>/)
  })

  it("도형 채우기의 그러데이션 색 수 0x7fffffff 도 같다", () => {
    const r = child("shapegrad", 0x7fffffff, 256)
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.out!.maxRssMB - r.out!.baseRssMB < 100 && r.out!.sectionChars < 10_000, JSON.stringify(r.out))
  })

  it("한글이 쓰는 그러데이션(2색, 색 위치를 앞에 둔 3색)은 그대로 옮긴다", async () => {
    const two = await part(await hwpToHwpx(H.gradationDoc(2, [0x0000ff, 0xff0000])), "Contents/header.xml")
    assert.match(two, /colorNum="2"[^>]*><hc:color value="#FF0000"\/><hc:color value="#0000FF"\/><\/hc:gradation>/)
    const three = await part(await hwpToHwpx(H.gradationDoc(3, [0x0000ff, 0x00ff00, 0xff0000])), "Contents/header.xml")
    assert.match(three, /colorNum="3"[^>]*><hc:color value="#FF0000"\/><hc:color value="#00FF00"\/><hc:color value="#0000FF"\/><\/hc:gradation>/)
  })

  it("개체 요소 행렬 쌍 수 65535(54바이트 레코드)가 구역 XML 을 수 MB 로 불리지 않는다", async () => {
    const one = await section(await hwpToHwpx(H.matrixDoc(1)))
    assert.ok(one.length < 10_000, `section0.xml ${one.length.toLocaleString()} 글자`)
    assert.equal(count(one, /<hc:scaMatrix/g), 0)
    const twenty = await section(await hwpToHwpx(H.matrixDoc(20)))
    assert.ok(twenty.length < 100_000, `개체 20개: section0.xml ${twenty.length.toLocaleString()} 글자`)
  })

  it("레코드에 적힌 행렬 쌍은 다 쓰고, 쌍 수가 레코드보다 크면 적힌 쌍까지만", async () => {
    assert.equal(count(await section(await hwpToHwpx(H.matrixDoc(1, 2, 2))), /<hc:scaMatrix/g), 2)
    assert.equal(count(await section(await hwpToHwpx(H.matrixDoc(1, 3, 2))), /<hc:rotMatrix/g), 2)
  })

  it("메모가 다음 메모를 두 번씩 가리키는 16단 사슬(3.5KB)이 구역 XML 을 지수로 불리지 않는다", async () => {
    const x = await section(await hwpToHwpx(H.memoChain(16)))
    assert.ok(x.length < 200_000, `section0.xml ${x.length.toLocaleString()} 글자`)
    assert.equal(count(x, /메모 끝 글/g), 1, "메모 글은 번호마다 한 번")
  })

  it("연결 글상자 사슬 30만 개(895KB)를 셀 때 사슬 길이 제곱으로 돌지 않는다", () => {
    const r = child("chain", 300_000, 2048)
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.out!.ms < budget(3000), JSON.stringify(r.out))
  })

  it("연결 글상자의 다음 몫 안에 같은 목록 id 글상자가 또 있어도 호출 스택을 넘기지 않는다", async () => {
    const x = await section(await hwpToHwpx(H.linkedCycleDoc()))
    assert.deepEqual([count(x, /첫째 몫/g), count(x, /둘째 몫/g)], [1, 1])
  })

  it("메모 글이 제 메모를 가리켜도 호출 스택을 넘기지 않고, 다시 만난 자리는 빈 subList", async () => {
    const x = await section(await hwpToHwpx(H.memoChain(1, 1, true)))
    assert.equal(count(x, /type="MEMO"/g), 2)
    assert.equal(count(x, /<hp:subList [^>]*><\/hp:subList>/g), 1)
  })

  it("글자 모양 구간 16만 개 문단(270KB)이 구간 × 토큰으로 돌지 않는다", () => {
    const r = child("runs", 160_000, 1024)
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.out!.ms < budget(3000), JSON.stringify(r.out))
  })

  it("글자 스타일 영역 16만 개도 토큰마다 영역을 다 훑지 않는다", () => {
    const r = child("styles", 160_000, 1024)
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.out!.ms < budget(3000), JSON.stringify(r.out))
  })

  it("컨트롤 16만 개 뒤마다 빈 글을 끼우는 것이 컨트롤 수 × 토큰 수로 돌지 않는다(압축 13KB)", () => {
    const r = child("ctrls", 160_000, 1024)
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.out!.ms < budget(3000), JSON.stringify(r.out))
  })

  it("컨트롤 뒤 빈 글 자리는 그대로다", async () => {
    const x = await section(await hwpToHwpx(H.ctrlNulDoc(2)))
    assert.match(x, /<hp:run charPrIDRef="0"><hp:ctrl><hp:bookmark name=""\/><\/hp:ctrl><hp:t\/><hp:ctrl><hp:bookmark name=""\/><\/hp:ctrl><hp:t\/><\/hp:run>/)
  })

  it("구간·글자 스타일 나눔은 그대로다(구간 경계에서 run, 스타일이 바뀌면 hp:t)", async () => {
    const x = await section(await hwpToHwpx(H.manyRunsDoc(4, 2)))
    assert.match(x, /<hp:run charPrIDRef="0"><hp:t charStyleIDRef="0">가<\/hp:t><\/hp:run><hp:run charPrIDRef="1"><hp:t charStyleIDRef="1">가<\/hp:t><\/hp:run>/)
    assert.equal(count(x, /<hp:run /g), 4)
  })
})

describe("52차 HWP→HWPX: CTRL_DATA 매개변수 묶음이 깨져도 변환한다", () => {
  for (const [name, type] of [["글", 1], ["배열", 0x8001], ["WORD", 0x8002], ["수", 4]] as const) {
    it(`책갈피 묶음의 ${name} 항목 값이 레코드 끝에서 잘려도 변환은 실패하지 않는다`, async () => {
      const hwp = H.bookmarkDoc(H.truncatedParamSet(type))
      const p = await parse(new Uint8Array(hwp).buffer as ArrayBuffer)
      assert.ok(p.success && p.markdown.includes("둘째 문단"), "parse 는 읽는다")
      assert.match(await section(await hwpToHwpx(hwp)), /<hp:bookmark name=""\/>[\s\S]*둘째 문단/)
    })
  }

  it("묶음 안 묶음 10만 겹(1MB)에 호출 스택을 넘기지 않는다", async () => {
    const hwp = H.bookmarkDoc(H.deepParamSet(100_000))
    assert.match(await section(await hwpToHwpx(hwp)), /둘째 문단/)
  })

  it("온전한 책갈피 이름은 그대로 읽는다", async () => {
    assert.match(await section(await hwpToHwpx(H.bookmarkDoc(H.namedParamSet("첫째")))), /<hp:bookmark name="첫째"\/>/)
  })
})

describe("52차 HWP→HWPX: 빠진 내용을 알린다", () => {
  it("둘째 구역 압축이 깨지면 경고와 partial 로 알린다(종전: 빈 구역, 경고 없음)", async () => {
    const r = await convertToHwpx(H.brokenSecondSectionDoc())
    assert.doesNotMatch(await section(r.data, 1), /<hp:t>/)
    assert.equal(r.partial, true)
    assert.ok(r.warnings.some(w => w.startsWith("섹션 2 파싱 실패")), JSON.stringify(r.warnings))
  })

  it("구역 101개 문서는 앞 100개만 옮긴 사실을 알린다, 100개면 경고 없음", async () => {
    const r = await convertToHwpx(H.manySectionsDoc(101))
    const zip = await JSZip.loadAsync(r.data)
    assert.equal(Object.keys(zip.files).filter(k => /^Contents\/section\d+\.xml$/.test(k)).length, 100)
    assert.equal(r.partial, true)
    assert.ok(r.warnings.some(w => w.includes("앞 100개만")), JSON.stringify(r.warnings))
    const ok = await convertToHwpx(H.manySectionsDoc(100))
    assert.deepEqual([ok.warnings, ok.partial], [[], false])
  })

  it("HWP 3.x(글·표만 옮기는 변환)도 parse 경고를 warnings 에 싣고 글이 빠지면 partial", async () => {
    const hwp3 = H.hwp3PartialDoc()
    const p = await parse(hwp3)
    assert.ok(p.success && p.warnings?.some(w => w.code === "PARTIAL_PARSE"), "전제: parse 는 PARTIAL_PARSE")
    const r = await convertToHwpx(new Uint8Array(hwp3))
    assert.equal(r.mode, "content")
    assert.equal(r.partial, true)
    assert.ok(r.warnings.some(w => w.startsWith("HWP3 비정상 paragraph 헤더")), JSON.stringify(r.warnings))
  })

  it("HWP 를 HWPX 로 바꿔 그리는 렌더와 패치 대체본도 변환 경고를 제 warnings 에 싣는다", async () => {
    const { renderDocumentToScene } = await import("../src/render/document.js")
    const { rewriteEdited } = await import("../src/roundtrip/rewrite-fallback.js")
    const hwp = H.brokenSecondSectionDoc()
    const scene = (await renderDocumentToScene(hwp)).scene
    assert.ok(scene.warnings.some(w => w.startsWith("섹션 2 파싱 실패")), JSON.stringify(scene.warnings))
    const rw = await rewriteEdited(new Uint8Array(hwp), false, "첫 구역 글 고침\n", true)
    assert.ok(rw?.warnings.some(w => w.startsWith("섹션 2 파싱 실패")), JSON.stringify(rw?.warnings))
  })

  it("DocInfo 를 읽지 못하면 빈 header 사본 대신 오류", async () => {
    const hwp = H.packHwp5([H.para(H.utf16("본문"))], { compressed: true, rawDocInfo: Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff]) })
    await assert.rejects(hwpToHwpx(hwp), /DocInfo/)
    await assert.rejects(convertToHwpx(hwp), /DocInfo/)
  })
})

describe("52차 HWP→HWPX: 패키지 이름·본문 글", () => {
  it("BIN_DATA 확장자 글의 경로가 ZIP 항목 이름에 들어가지 않는다", async () => {
    const zip = await JSZip.loadAsync(await hwpToHwpx(H.binExtDoc("png/../../../../evil")))
    // JSZip 은 읽을 때 이름을 정리하므로 원래 이름으로 본다
    const raw = Object.values(zip.files).map(f => (f as unknown as { unsafeOriginalName?: string }).unsafeOriginalName ?? f.name)
    assert.deepEqual(raw.filter(n => n.includes("..")), [])
    assert.ok(raw.includes("BinData/image1.bin"), JSON.stringify(raw.filter(n => n.startsWith("BinData"))))
    const jpg = await JSZip.loadAsync(await hwpToHwpx(H.binExtDoc("jpg")))
    assert.ok(jpg.file("BinData/image1.jpg"))
  })

  it("본문 글에 적힌 borderFillIDRef=\"0\" 은 속성이 아니다: 글도 테두리 번호도 그대로", async () => {
    const hwpx = await hwpToHwpx(H.packHwp5([H.para(H.utf16('HWPX 예시: <hp:tc borderFillIDRef="0"> 그리고 borderFillIDRef="7"'))]))
    const x = await section(hwpx)
    assert.ok(x.includes('borderFillIDRef="0"&gt;') && x.includes('borderFillIDRef="7"'), x.match(/HWPX 예시[^<]*/)?.[0])
    assert.doesNotMatch(await part(hwpx, "Contents/header.xml"), /<hh:borderFill /, "빈 테두리를 끼우지 않는다")
  })

  it("글꼴 유형 정보가 10바이트보다 짧아도(한글 밖 도구가 쓴 HWP) 변환한다", async () => {
    const short = await part(await hwpToHwpx(H.faceNameDoc(Buffer.from([1, 0, 0, 0]))), "Contents/header.xml")
    assert.match(short, /<hh:font id="0" face="명조"[^>]*><hh:typeInfo familyType="FCAT_MYUNGJO" weight="0" proportion="0"/)
    const full = await part(await hwpToHwpx(H.faceNameDoc(Buffer.from([2, 0, 5, 3, 0, 0, 0, 0, 0, 0]))), "Contents/header.xml")
    assert.match(full, /<hh:typeInfo familyType="FCAT_GOTHIC" weight="5" proportion="3"/)
  })
})
