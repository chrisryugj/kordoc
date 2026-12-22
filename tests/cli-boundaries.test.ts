/** CLI 입출력 경계: 잘못된 fill 포맷·출력 확장자는 거부하고 generate --plain은 범용 생성으로 전달한다. */

import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { hwpxToHwp } from "../src/index.js"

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

/** CLI 를 부른다. 원고·입력·도장 파일 이름과 -o 이름은 dir 안 경로로 바꾼다 */
const runIn = (dir: string, args: string[], name: string) => spawnSync(process.execPath,
  ["--import", "tsx", CLI, ...args.map(a => /^(원고|입력|도장)\./.test(a) ? join(dir, a) : a), "-o", join(dir, name)], { encoding: "utf-8", timeout: 60000 })

/** "(인)" 이 든 HWPX 와 그 원고 마크다운, 도장 그림을 dir 에 둔다 */
function sources(dir: string): void {
  writeFileSync(join(dir, "원고.md"), "# 제목\n\n신청인 홍길동 (인)\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |\n")
  const r = runIn(dir, ["generate", "원고.md", "--plain"], "입력.hwpx")
  assert.equal(r.status, 0, r.stderr)
  // 1×1 PNG
  writeFileSync(join(dir, "도장.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
}

// 결과 형식이 정해진 명령: 그 확장자가 아니면 만들지 않는다. 종전엔 열리지 않는 파일을 그 이름으로 쓰고 exit 0 이었다
const OUTPUT_NAMES: Array<[label: string, args: string[], bad: string[], good: string[]]> = [
  ["generate", ["generate", "원고.md"], ["결과.docx", "결과.pdf"], ["결과.hwpx", "결과"]],
  ["generate --plain", ["generate", "원고.md", "--plain"], ["결과.md"], []],
  ["generate --template", ["generate", "원고.md", "--template", "입력.hwpx"], ["결과.docx"], []],
  ["to-hwpx", ["to-hwpx", "입력.hwp"], ["결과.docx", "결과.hwp"], ["결과.hwpx"]],
  ["memo", ["memo", "입력.hwpx", "--anchor", "신청인", "--text", "확인"], ["결과.docx", "결과.hwp"], ["결과.hwpx"]],
  ["seal", ["seal", "입력.hwpx", "--image", "도장.png"], ["결과.docx", "결과.hwp"], ["결과.hwpx"]],
  ["profile", ["profile", "입력.hwpx"], ["결과.hwpx"], ["결과.json"]],
  ["tables", ["tables", "입력.hwpx"], ["결과.hwpx"], ["결과.json"]],
  ["render", ["render", "입력.hwpx"], ["결과.pdf", "결과.png"], ["결과.svg"]],
  ["render --format html", ["render", "입력.hwpx", "--format", "html"], ["결과.pdf"], ["결과.html", "결과.HTM"]],
  ["변환", ["입력.hwpx"], ["결과.docx", "결과.hwp", "결과.pdf"], ["결과.md", "결과.hwpx", "결과_2026.12.22", "결과"]],
  ["변환 --format json", ["입력.hwpx", "--format", "json"], ["결과.hwpx"], ["결과.json"]],
]

test("결과 형식과 다른 -o 확장자는 어느 명령이든 만들지 않고 exit 1·2, 맞는 확장자는 종전대로 저장한다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-out-ext-"))
  try {
    sources(dir)
    writeFileSync(join(dir, "입력.hwp"), Buffer.from(await hwpxToHwp(readFileSync(join(dir, "입력.hwpx")))))
    for (const [label, args, bad, good] of OUTPUT_NAMES) {
      for (const name of bad) {
        const r = runIn(dir, args, name)
        assert.ok(!existsSync(join(dir, name)), `${label} -o ${name}: 파일을 남기지 않아야 함. stderr: ${r.stderr}`)
        assert.ok(r.status === 1 || r.status === 2, `${label} -o ${name}: exit ${r.status} ${r.stderr}`)
        assert.ok(r.stderr.includes(`-o 확장자(${name.slice(name.lastIndexOf("."))})`), `${label} -o ${name}: ${r.stderr}`)
      }
      for (const name of good) {
        const r = runIn(dir, args, name)
        assert.equal(r.status, 0, `${label} -o ${name}: ${r.stderr}`)
        assert.ok(existsSync(join(dir, name)), `${label} -o ${name}`)
        rmSync(join(dir, name))
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("결과 형식과 다른 -o 확장자는 같은 이름의 기존 파일을 건드리지 않는다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-out-keep-"))
  try {
    sources(dir)
    writeFileSync(join(dir, "계약.docx"), "원래 있던 파일")
    for (const args of [["generate", "원고.md"], ["memo", "입력.hwpx", "--anchor", "신청인", "--text", "확인"], ["입력.hwpx"], ["render", "입력.hwpx"]]) {
      const r = runIn(dir, args, "계약.docx")
      assert.notEqual(r.status, 0, args.join(" "))
      assert.equal(readFileSync(join(dir, "계약.docx"), "utf-8"), "원래 있던 파일", args.join(" "))
    }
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
