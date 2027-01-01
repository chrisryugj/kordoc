/** HWPX 구조 검증 (validateHwpx) 테스트 — 생성기 산출물 자기검증 + 결함 주입 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { validateHwpx } from "../src/validate.js"
import { hwpxAppMajor } from "../src/render/head-styles.js"

/** 생성기 산출물을 열어 변형을 가한 뒤 다시 zip 버퍼로 */
async function tamper(buf: ArrayBuffer, mutate: (zip: JSZip) => void | Promise<void>): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(buf)
  await mutate(zip)
  return zip.generateAsync({ type: "arraybuffer" })
}

describe("validateHwpx", () => {
  it("markdownToHwpx 산출물은 검증을 통과한다 (자기검증 게이트)", async () => {
    const buf = await markdownToHwpx("# 제목\n\n본문 문단입니다.\n\n| 구분 | 내용 |\n| --- | --- |\n| 가 | 나 |")
    const result = await validateHwpx(buf)
    assert.deepEqual(result.issues, [], "생성기 산출물에 구조 문제가 없어야 함")
    assert.equal(result.ok, true)
    assert.ok(result.entryCount >= 5, "필수 엔트리 이상 존재")
  })

  it("서식 견본 없이 만든 꾸러미도 mimetype 다음에 version.xml 을 쓴다(#207)", async () => {
    for (const gongmun of [undefined, { preset: "report" }, { preset: "plan" }, { preset: "gaejosik" }, { preset: "minutes" }, { preset: "official" }] as const) {
      const zip = await JSZip.loadAsync(await markdownToHwpx("# 제목\n\n본문", gongmun ? { gongmun } : undefined))
      const names = Object.keys(zip.files)
      assert.deepEqual(names.slice(0, 2), ["mimetype", "version.xml"], gongmun?.preset ?? "plain")
      const ver = await zip.files["version.xml"].async("string")
      assert.match(ver, /<hv:HCFVersion [^>]*tagetApplication="WORDPROCESSOR"[^>]*xmlVersion="1.4"[^>]*application="kordoc"/)
      // appVersion 은 kordoc 판이라 한글 판 번호로 읽지 않는다(렌더가 2024 이전 규칙을 쓰지 않게)
      assert.equal(hwpxAppMajor(ver), undefined)
    }
  })

  it("version.xml 누락을 잡는다(#207)", async () => {
    const broken = await tamper(await markdownToHwpx("본문"), zip => zip.remove("version.xml"))
    const result = await validateHwpx(broken)
    assert.equal(result.ok, false)
    assert.ok(result.issues.some(i => i.message.includes("version.xml")))
  })

  it("ZIP이 아닌 버퍼는 즉시 실패", async () => {
    const result = await validateHwpx(new Uint8Array([1, 2, 3, 4]))
    assert.equal(result.ok, false)
    assert.match(result.issues[0].message, /ZIP/)
  })

  it("필수 파일 누락을 잡는다", async () => {
    const buf = await markdownToHwpx("본문")
    const broken = await tamper(buf, zip => zip.remove("Contents/header.xml"))
    const result = await validateHwpx(broken)
    assert.equal(result.ok, false)
    assert.ok(result.issues.some(i => i.message.includes("Contents/header.xml")), "header.xml 누락 보고")
  })

  it("XML 웰폼드 위반을 잡는다", async () => {
    const buf = await markdownToHwpx("본문")
    const broken = await tamper(buf, zip => {
      zip.file("Contents/section0.xml", "<hs:sec><hp:p>닫히지 않음</hs:sec>")
    })
    const result = await validateHwpx(broken)
    assert.equal(result.ok, false)
    assert.ok(result.issues.some(i => i.path === "Contents/section0.xml" && i.message.includes("웰폼드")))
  })

  it("암호 문서와 배포용 문서는 XML 이 깨졌다고 하지 않고 검사하지 못한 이유 하나만 알린다", async () => {
    const locked = await validateHwpx(readFileSync(new URL("./fixtures/password/HWP5-password-123456.hwpx", import.meta.url)))
    assert.equal(locked.ok, false)
    assert.deepEqual(locked.issues, [{ message: "암호로 보호된 HWPX 파일입니다. 안의 XML 은 검사하지 못했습니다. 한글에서 암호를 해제해 저장한 사본으로 검사하세요." }])

    const view = await validateHwpx(await tamper(await markdownToHwpx("본문"), async zip => {
      zip.file("META-INF/manifest.xml", `<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><odf:file-entry odf:full-path="Contents/section0.xml"><odf:encryption-data/></odf:file-entry></odf:manifest>`)
      zip.file("Contents/content.hpf", (await zip.file("Contents/content.hpf")!.async("string")).replace("<opf:package ", `<opf:package hpf:distribution="1" `))
      zip.file("Contents/section0.xml", Buffer.alloc(96, 0x3c))
    }))
    assert.equal(view.ok, false)
    assert.equal(view.issues.length, 1)
    assert.match(view.issues[0].message, /^배포용으로 암호화된 HWPX 파일입니다/)
  })

  it("secCnt와 실제 섹션 수 불일치를 잡는다", async () => {
    const buf = await markdownToHwpx("본문")
    const broken = await tamper(buf, async zip => {
      const header = await zip.files["Contents/header.xml"].async("string")
      assert.match(header, /secCnt="1"/, "전제: 생성기 헤더의 secCnt=1")
      zip.file("Contents/header.xml", header.replace(/secCnt="1"/, 'secCnt="3"'))
    })
    const result = await validateHwpx(broken)
    assert.equal(result.ok, false)
    assert.ok(result.issues.some(i => i.message.includes("secCnt=3")))
  })

  it("manifest의 깨진 참조를 잡는다", async () => {
    const buf = await markdownToHwpx("본문")
    const broken = await tamper(buf, async zip => {
      const hpf = await zip.files["Contents/content.hpf"].async("string")
      zip.file(
        "Contents/content.hpf",
        hpf.replace(
          "</opf:manifest>",
          '<opf:item id="ghost" href="Contents/ghost.xml" media-type="application/xml"/></opf:manifest>',
        ),
      )
    })
    const result = await validateHwpx(broken)
    assert.equal(result.ok, false)
    assert.ok(result.issues.some(i => i.message.includes("Contents/ghost.xml")))
  })

  it("manifest href가 Contents/ 상대경로(표준 OCF/한컴 원본)여도 오탐 없이 통과", async () => {
    // kordoc 생성기는 href="Contents/xxx"로 쓰지만 한컴 원본은 href="xxx"(Contents/ 기준 상대).
    // 후자를 "없는 파일 참조"로 오탐하면 정상 파일을 결함으로 보고하는 버그가 된다.
    const buf = await markdownToHwpx("본문")
    const relativized = await tamper(buf, async zip => {
      const hpf = await zip.files["Contents/content.hpf"].async("string")
      zip.file("Contents/content.hpf", hpf.replace(/href="Contents\//g, 'href="'))
    })
    const result = await validateHwpx(relativized)
    assert.deepEqual(result.issues, [], "상대경로 href도 통과해야 함")
    assert.equal(result.ok, true)
  })

  it("mimetype 내용이 다르면 잡는다", async () => {
    const buf = await markdownToHwpx("본문")
    const broken = await tamper(buf, zip => {
      zip.file("mimetype", "application/zip")
    })
    const result = await validateHwpx(broken)
    assert.equal(result.ok, false)
    assert.ok(result.issues.some(i => i.path === "mimetype"))
  })

  it("mimetype이 첫 엔트리가 아니면 잡는다", async () => {
    const src = await JSZip.loadAsync(await markdownToHwpx("본문"))
    const reordered = new JSZip()
    // mimetype을 마지막에 넣어 첫 엔트리 규칙 위반을 재현
    for (const name of Object.keys(src.files).filter(n => !src.files[n].dir && n !== "mimetype")) {
      reordered.file(name, await src.files[name].async("uint8array"))
    }
    reordered.file("mimetype", await src.files["mimetype"].async("string"))
    const result = await validateHwpx(await reordered.generateAsync({ type: "arraybuffer" }))
    assert.equal(result.ok, false)
    assert.ok(result.issues.some(i => i.message.includes("첫 zip 엔트리")))
  })
})
