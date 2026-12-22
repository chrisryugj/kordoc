/** CLI 입출력 경계: 잘못된 fill 포맷·출력 확장자는 거부하고 generate --plain은 범용 생성으로 전달한다. */

import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const DUMMY = fileURLToPath(new URL("./fixtures/dummy.hwpx", import.meta.url))

for (const format of ["typo", "json"]) {
  test(`fill --format ${format}는 실패하고 같은 -o 경로의 원본 ZIP 바이트를 보존한다`, () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-fill-invalid-format-"))
    try {
      const original = join(dir, "form.hwpx")
      const values = join(dir, "values.json")
      copyFileSync(DUMMY, original)
      const before = readFileSync(original)
      assert.equal(before.subarray(0, 2).toString("ascii"), "PK")
      writeFileSync(values, JSON.stringify({ 성명: "홍길동" }))

      const r = spawnSync(
        process.execPath,
        ["--import", "tsx", CLI, "fill", original, "-j", values, "--format", format, "-o", original],
        { encoding: "utf-8", timeout: 30000 },
      )
      assert.equal(r.error, undefined)
      assert.notEqual(r.status, null, r.stderr)
      assert.ok(readFileSync(original).equals(before), "잘못된 포맷으로 원본 HWPX를 덮어쓰면 안 됨")
      assert.notEqual(r.status, 0, `잘못된 --format을 거부해야 함 — stderr: ${r.stderr}`)
      assert.match(r.stderr, /--format/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

/** 두 칸짜리 표(성명 | 빈칸)만 든 워드 서식 */
async function wordForm(): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.file("_rels/.rels", '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  const cell = (text: string): string => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`
  zip.file("word/document.xml", '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + `<w:body><w:tbl><w:tr>${cell("성명")}${cell("")}</w:tr><w:tr>${cell("연락처")}${cell("")}</w:tr></w:tbl></w:body></w:document>`)
  return zip.generateAsync({ type: "nodebuffer" })
}

/** 저장된 파일의 형식을 이름이 아니라 내용으로 판정한다 */
async function savedAs(path: string): Promise<"없음" | "hwpx" | "마크다운" | "기타 zip"> {
  if (!existsSync(path)) return "없음"
  const bytes = readFileSync(path)
  if (bytes.subarray(0, 2).toString("ascii") !== "PK") return "마크다운"
  return (await JSZip.loadAsync(bytes)).file("Contents/section0.xml") ? "hwpx" : "기타 zip"
}

for (const [name, format] of [["결과.docx", undefined], ["결과.pdf", undefined], ["결과.txt", undefined], ["결과.docx", "markdown"]] as const) {
  test(`fill -o ${name}${format ? ` --format ${format}` : ""} 는 다른 형식을 그 이름으로 쓰지 않고 거부한다`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-fill-ext-"))
    try {
      const form = join(dir, "서식.docx")
      const output = join(dir, name)
      writeFileSync(form, await wordForm())
      const r = spawnSync(
        process.execPath,
        ["--import", "tsx", CLI, "fill", form, "-f", "성명=홍길동", ...(format ? ["--format", format] : []), "-o", output],
        { encoding: "utf-8", timeout: 30000 },
      )
      assert.equal(r.error, undefined)
      assert.equal(await savedAs(output), "없음", `파일을 남기지 않아야 함. stderr: ${r.stderr}`)
      assert.equal(r.status, 1, r.stderr)
      assert.ok(r.stderr.includes(`-o 확장자(${name.slice(name.lastIndexOf("."))})`), r.stderr)
      assert.match(r.stderr, /\.hwpx·\.hwp·\.md/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

for (const [name, format, expected] of [["결과.hwpx", undefined, "hwpx"], ["결과", undefined, "hwpx"], ["결과.md", undefined, "마크다운"], ["결과.txt", "markdown", "마크다운"], ["결과.markdown", "markdown", "마크다운"]] as const) {
  test(`fill -o ${name}${format ? ` --format ${format}` : ""} 는 종전대로 저장한다 (${expected})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-fill-ext-"))
    try {
      const form = join(dir, "서식.docx")
      const output = join(dir, name)
      writeFileSync(form, await wordForm())
      const r = spawnSync(
        process.execPath,
        ["--import", "tsx", CLI, "fill", form, "-f", "성명=홍길동", ...(format ? ["--format", format] : []), "-o", output],
        { encoding: "utf-8", timeout: 30000 },
      )
      assert.equal(r.error, undefined)
      assert.equal(r.status, 0, r.stderr)
      assert.equal(await savedAs(output), expected)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

test("fill --dry-run 은 저장하지 않으므로 -o 확장자를 따지지 않는다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-fill-ext-"))
  try {
    const form = join(dir, "서식.docx")
    const output = join(dir, "결과.docx")
    writeFileSync(form, await wordForm())
    const r = spawnSync(
      process.execPath,
      ["--import", "tsx", CLI, "fill", form, "-f", "성명=홍길동", "--dry-run", "-o", output],
      { encoding: "utf-8", timeout: 30000 },
    )
    assert.equal(r.error, undefined)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(await savedAs(output), "없음")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

for (const position of ["before", "after"] as const) {
  test(`generate 앞·뒤 --plain 전달: ${position} 위치도 실제 HWPX에 공문서 번호·끝표시를 넣지 않는다`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-generate-plain-"))
    try {
      const input = join(dir, "input.md")
      const output = join(dir, "plain.hwpx")
      writeFileSync(input, "# 제목\n\n## 개요\n\n본문입니다.")
      const args = position === "before"
        ? ["--plain", "generate", input, "-o", output]
        : ["generate", input, "--plain", "-o", output]
      const r = spawnSync(
        process.execPath,
        ["--import", "tsx", CLI, ...args],
        { encoding: "utf-8", timeout: 30000 },
      )
      assert.equal(r.error, undefined)
      assert.equal(r.status, 0, r.stderr)
      const zip = await JSZip.loadAsync(readFileSync(output))
      const section = await zip.file("Contents/section0.xml")!.async("text")
      assert.match(section, /<hp:t>개요<\/hp:t>/, "범용 생성의 헤딩 원문을 유지해야 함")
      assert.doesNotMatch(section, /<hp:t>1\./, "기안문 항목 번호를 붙이면 안 됨")
      assert.doesNotMatch(section, /끝\./, "기안문 자동 끝표시를 넣으면 안 됨")
      assert.ok(!r.stderr.includes("공문서:"), r.stderr)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

test("--password 대신 환경 변수 KORDOC_PASSWORD 로 암호 문서를 연다 (명령줄 인자는 프로세스 목록에 보인다)", () => {
  const fixture = fileURLToPath(new URL("./fixtures/password/HWP5-password-123456.hwpx", import.meta.url))
  const run = (env: NodeJS.ProcessEnv) => spawnSync(process.execPath, ["--import", "tsx", CLI, fixture, "--silent"], {
    encoding: "utf-8", timeout: 60000, env: { ...process.env, ...env },
  })
  const locked = run({ KORDOC_PASSWORD: "" })
  assert.notEqual(locked.status, 0, "암호 없이는 열리지 않아야 시험이 뜻이 있다")
  const opened = run({ KORDOC_PASSWORD: "123456" })
  assert.equal(opened.status, 0, opened.stderr)
  assert.ok(opened.stdout.trim().length > 0)
})
