/** 열기 암호 걸기·풀기: 한/글이 암호를 걸어 저장한 문서(tests/fixtures/password)와 같은 꼴인지, 본문이 그대로 돌아오는지 본다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { inflateRawSync } from "node:zlib"
import JSZip from "jszip"
import { lockHwpx, markdownToHwpx, parse, unlockHwpx } from "../src/index.js"
import { parseEncryptionManifest } from "../src/hwpx/crypto.js"

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const PLAIN = readFileSync(at("fixtures/password/HWP5-nopassword-123456.hwpx"))
const HANCOM = readFileSync(at("fixtures/password/HWP5-password-123456.hwpx"))
const PW = "Gwang-jin 27!"
const toBuffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const manifestOf = async (zip: JSZip) => zip.file("META-INF/manifest.xml")!.async("string")
const names = (zip: JSZip) => Object.keys(zip.files).filter(n => !zip.files[n].dir)
const markdownOf = async (b: Uint8Array, password?: string) => {
  const r = await parse(toBuffer(b), { password })
  return r.success ? r.markdown : `실패 ${r.code}`
}

describe("lockHwpx", () => {
  it("암호를 넣으면 같은 글이 나오고, 없거나 틀리면 열리지 않는다", async () => {
    const locked = await lockHwpx(PLAIN, PW)
    assert.equal(await markdownOf(locked, PW), await markdownOf(PLAIN))
    assert.equal(await markdownOf(locked), "실패 ENCRYPTED")
    assert.match(await markdownOf(locked, PW + "x"), /^실패 /)
  })

  it("한/글이 암호를 걸어 저장한 문서와 같은 파트를 같은 방식으로 잠근다", async () => {
    const mine = await JSZip.loadAsync(await lockHwpx(PLAIN, "123456")), hancom = await JSZip.loadAsync(HANCOM)
    const lower = (list: string[]) => list.map(n => n.toLowerCase()).sort()
    assert.deepEqual(lower(names(mine)), lower(names(hancom)))
    const a = parseEncryptionManifest(await manifestOf(mine)), b = parseEncryptionManifest(await manifestOf(hancom))
    assert.deepEqual(lower(a.map(e => e.path)), lower(b.map(e => e.path)))
    // 값(소금·초기값·검사값)만 지우면 선언이 같다
    const shape = (xml: string) => [...new Set([...xml.matchAll(/<odf:encryption-data[\s\S]*?<\/odf:encryption-data>/g)]
      .map(m => m[0].replace(/ (checksum|salt|initialisation-vector)="[^"]*"/g, " $1")))]
    assert.deepEqual(shape(await manifestOf(mine)), shape(await manifestOf(hancom)))
    const types = (xml: string) => [...xml.matchAll(/full-path="([^"]*)" media-type="([^"]*)" size="\d+"/g)].map(m => `${m[1].toLowerCase()} ${m[2]}`).sort()
    assert.deepEqual(types(await manifestOf(mine)), types(await manifestOf(hancom)))
    assert.equal(new Set(a.map(e => e.salt.toString("hex"))).size, a.length)
    assert.equal(new Set(a.map(e => e.iv.toString("hex"))).size, a.length)
    const start = createHash("sha256").update("123456").digest()
    for (const e of a) {
      const cipher = await mine.file(e.path)!.async("nodebuffer")
      const d = createDecipheriv("aes-256-cbc", pbkdf2Sync(start, e.salt, e.iterations, 32, "sha1"), e.iv).setAutoPadding(false)
      const raw = Buffer.concat([d.update(cipher), d.final()])
      const { engine } = inflateRawSync(raw, { info: true }) as unknown as { engine: { bytesWritten: number } }
      const pad = raw.subarray(engine.bytesWritten)
      assert.ok(pad.length < 16 && pad.every(x => x === 0), `${e.path} 채움 ${pad.toString("hex")}`)
    }
  })

  it("mimetype 이 맨 앞에 압축 없이 있고, 본문 글과 첫 쪽 그림이 남지 않는다", async () => {
    const src = new Uint8Array(await markdownToHwpx("# 비밀 계획\n\nsecret-plan-2027 본문"))
    const locked = Buffer.from(await lockHwpx(src, PW))
    assert.equal(locked.subarray(30, 38).toString(), "mimetype")
    assert.equal(locked.readUInt16LE(8), 0)
    const zip = await JSZip.loadAsync(locked)
    assert.deepEqual(names(zip).filter(n => /PrvImage/i.test(n)), [])
    for (const n of names(zip)) assert.ok(!(await zip.file(n)!.async("nodebuffer")).includes("secret-plan-2027"), n)
  })

  it("한/글이 받는 5~44자 영문·숫자·기호만 받는다", async () => {
    for (const pw of ["", "1234", "a".repeat(45), "광진구청암호", "abc\tdef"]) await assert.rejects(lockHwpx(PLAIN, pw), /5~44자/, pw)
    for (const pw of ["12345", "a".repeat(44), "a b c"]) assert.equal(await markdownOf(await lockHwpx(PLAIN, pw), pw), await markdownOf(PLAIN))
  })

  it("이미 잠긴 문서와 HWPX 가 아닌 파일은 이유를 알리고 멈춘다", async () => {
    await assert.rejects(lockHwpx(HANCOM, PW), /이미 암호가 걸린/)
    await assert.rejects(lockHwpx(Buffer.from("글"), PW), /HWPX/)
    const zip = new JSZip(); zip.file("word/document.xml", "<w/>")
    await assert.rejects(lockHwpx(await zip.generateAsync({ type: "uint8array" }), PW), /HWPX/)
  })
})

describe("unlockHwpx", () => {
  it("한/글이 잠근 문서를 풀면 암호 없이 열리고 글이 같다", async () => {
    const plain = await unlockHwpx(HANCOM, "123456")
    assert.equal(await markdownOf(plain), await markdownOf(HANCOM, "123456"))
    assert.doesNotMatch(await manifestOf(await JSZip.loadAsync(plain)), /file-entry|encryption-data/)
  })

  it("걸었다 풀면 첫 쪽 그림 말고는 모든 파트가 바이트까지 같다", async () => {
    const before = await JSZip.loadAsync(PLAIN), after = await JSZip.loadAsync(await unlockHwpx(await lockHwpx(PLAIN, PW), PW))
    assert.deepEqual(names(after), names(before).filter(n => !/PrvImage/.test(n)))
    for (const n of names(after)) if (n !== "META-INF/manifest.xml") {
      assert.ok((await after.file(n)!.async("nodebuffer")).equals(await before.file(n)!.async("nodebuffer")), n)
    }
  })

  it("파일 이름에 & 가 든 그림도 걸었다 풀린다", async () => {
    const zip = await JSZip.loadAsync(PLAIN)
    zip.file("BinData/a&b.png", "그림")
    const locked = await lockHwpx(await zip.generateAsync({ type: "uint8array" }), PW)
    assert.equal(await (await JSZip.loadAsync(await unlockHwpx(locked, PW))).file("BinData/a&b.png")!.async("string"), "그림")
  })

  it("틀린 암호, 잠기지 않은 문서, 배포용 문서는 이유를 알리고 멈춘다", async () => {
    await assert.rejects(unlockHwpx(HANCOM, "1234567"), /비밀번호가 일치하지/)
    await assert.rejects(unlockHwpx(PLAIN, PW), /암호가 걸려 있지 않은/)
    const zip = await JSZip.loadAsync(HANCOM)
    zip.file("Contents/content.hpf", (await zip.file("Contents/content.hpf")!.async("string")).replace("<opf:package ", '<opf:package hpf:distribution="1" '))
    await assert.rejects(unlockHwpx(await zip.generateAsync({ type: "uint8array" }), "123456"), /배포용/)
  })
})

describe("kordoc lock·unlock", () => {
  const run = (args: string[], password?: string) => spawnSync(process.execPath, ["--import", "tsx", at("../src/cli.ts"), ...args],
    { encoding: "utf8", env: { ...process.env, KORDOC_PASSWORD: password ?? "" } })

  it("옆에 잠근 사본·푼 사본을 만들고 원본과 이미 있는 파일은 그대로 둔다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-lock-"))
    try {
      const src = join(dir, "보고서.hwpx"), locked = join(dir, "보고서.locked.hwpx"), open = join(dir, "보고서.locked.unlocked.hwpx")
      writeFileSync(src, PLAIN)
      const a = run(["lock", src], PW)
      assert.equal(a.status, 0, a.stderr)
      assert.ok(readFileSync(src).equals(PLAIN))
      assert.equal(await markdownOf(readFileSync(locked), PW), await markdownOf(PLAIN))
      assert.match(a.stderr, /제목·작성자/)
      assert.ok(!a.stderr.includes(PW) && !a.stdout.includes(PW))
      const again = run(["lock", src], PW)
      assert.equal(again.status, 1)
      assert.match(again.stderr, /이미 있습니다/)
      const b = run(["unlock", locked, "--password", PW])
      assert.equal(b.status, 0, b.stderr)
      assert.equal(await markdownOf(readFileSync(open)), await markdownOf(PLAIN))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it("암호가 없으면 넣는 방법을 알리고, 입력 파일에는 쓰지 않는다", () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-lock-"))
    try {
      const src = join(dir, "a.hwpx"); writeFileSync(src, PLAIN)
      for (const cmd of ["lock", "unlock"]) {
        const r = run([cmd, src])
        assert.equal(r.status, 1)
        assert.match(r.stderr, /--password.*KORDOC_PASSWORD/)
      }
      const same = run(["lock", src, "-o", src], PW)
      assert.equal(same.status, 1)
      assert.match(same.stderr, /입력 파일과 같습니다/)
      assert.ok(readFileSync(src).equals(PLAIN))
      assert.equal(existsSync(join(dir, "a.locked.hwpx")), false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it("암호 HWP 는 풀어서 HWPX 사본으로 저장한다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-lock-"))
    try {
      const src = join(dir, "옛문서.hwp"), hwp3 = readFileSync(at("fixtures/password/HWP3-password-123456.hwp"))
      writeFileSync(src, hwp3)
      const r = run(["unlock", src], "123456")
      assert.equal(r.status, 0, r.stderr)
      const md = await markdownOf(readFileSync(join(dir, "옛문서.unlocked.hwpx")))
      assert.ok(md.length > 50 && !md.startsWith("실패"), md.slice(0, 80))
      const wrong = run(["unlock", src, "-o", join(dir, "b.hwpx")], "654321")
      assert.equal(wrong.status, 1)
      assert.equal(existsSync(join(dir, "b.hwpx")), false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
