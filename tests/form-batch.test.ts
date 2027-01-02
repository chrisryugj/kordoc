/**
 * 명단 일괄 채우기 — 엑셀·CSV 명단 한 줄마다 서식을 채워 사람마다 HWPX 하나씩 (fill_form rows_file · CLI fill --rows)
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { mkdtemp, readFile, writeFile, rm, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseCsv, readRoster, rosterFileNames, fillRoster } from "../src/form/batch.js"
import { registerFormTools } from "../src/mcp/tools-form.js"
import { markdownToHwpx, parse } from "../src/index.js"
import { inlineCell, makeXlsx } from "./review46-ooxml.js"
import { label, makeXls, rec } from "./review51-xls.js"

const enc = (s: string): ArrayBuffer => { const b = new TextEncoder().encode(s); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer }

test("parseCsv: 큰따옴표 묶음 · \"\" · 묶음 안 쉼표와 줄바꿈 · BOM · CRLF", () => {
  const rows = parseCsv("﻿성명,주소\r\n김하늘,\"서울, 광진구\"\r\n\"이 \"\"바다\"\"\",\"두\n줄\"\n")
  assert.deepEqual(rows, [["성명", "주소"], ["김하늘", "서울, 광진구"], ['이 "바다"', "두\n줄"]])
})

test("readRoster: 열 이름 + 사람 행, 빈 행은 건너뛰고 칸 수는 열에 맞춘다", async () => {
  const r = await readRoster(enc("성명,과정\n김하늘,AI 기초\n,\n이바다\n"), ".csv")
  assert.deepEqual(r.columns, ["성명", "과정"])
  assert.deepEqual(r.rows, [["김하늘", "AI 기초"], ["이바다", ""]])
  await assert.rejects(readRoster(enc("성명\n"), ".csv"), /사람 행|표를 찾지/)
})

/** 명단 칸 [행][열] → XLSX. links 는 칸에 건 하이퍼링크(칸 주소 → 링크 주소) */
async function xlsxRoster(cells: string[][], links: Record<string, string>): Promise<ArrayBuffer> {
  const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;")
  const rows = cells.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => inlineCell(`${"ABCD"[c]}${r + 1}`, xml(v))).join("")}</row>`).join("")
  const refs = Object.entries(links)
  const buf = await makeXlsx([{ name: "명단", rows, tail: `<hyperlinks>${refs.map(([ref], i) => `<hyperlink ref="${ref}" r:id="rId${i + 1}"/>`).join("")}</hyperlinks>` }], {
    files: { "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${refs.map(([, target], i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${target}" TargetMode="External"/>`).join("")}</Relationships>` },
  })
  return Uint8Array.from(buf).buffer
}

test("readRoster: 링크 걸린 이메일과 $ 가 든 XLSX·XLS 명단은 같은 CSV 명단과 값이 같다", async () => {
  const cells = [["성명", "이메일", "참가비($)"], ["홍길동", "hong@example.com", "$1,000"]]
  const csv = await readRoster(enc('성명,이메일,참가비($)\n홍길동,hong@example.com,"$1,000"\n'), ".csv")
  assert.deepEqual(csv, { columns: cells[0], rows: [cells[1]] })
  assert.deepEqual(await readRoster(await xlsxRoster(cells, { B2: "mailto:hong@example.com" }), ".xlsx"), csv)

  // HLink(0x01B8): ref8(B2) · hlinkClsid · 판 2 · 플래그(문자열로 저장한 모니커 0x101) · 글자 수(끝 NUL 포함) · 주소
  const url = "mailto:hong@example.com\0", head = Buffer.alloc(36)
  ;[1, 1, 1, 1].forEach((v, i) => head.writeUInt16LE(v, i * 2))
  Buffer.from("d0c9ea79f9bace118c8200aa004ba90b", "hex").copy(head, 8)
  ;[2, 0x101, url.length].forEach((v, i) => head.writeUInt32LE(v, 24 + i * 4))
  const xls = makeXls([{ name: "명단", records: [...cells.flatMap((row, r) => row.map((v, c) => label(r, c, v))), rec(0x01b8, Buffer.concat([head, Buffer.from(url, "utf16le")]))] }])
  const parsed = await parse(xls)
  assert.ok(parsed.success && parsed.markdown.includes("](mailto:hong@example.com)"), "XLS 견본에 링크가 걸려 있어야 한다")
  assert.deepEqual(await readRoster(xls, ".xls"), csv)
})

test("readRoster: XLSX 링크 칸은 보이는 글만, 사람이 적은 대괄호·역슬래시·태그 모양 글은 그대로", async () => {
  const cells = [
    ["성명", "누리집", "비고"],
    ["가", "기관 [본부]", "[공지] 안내"],
    ["나", "", "[별표 1](제3조 관련)"],
    ["다", "", "C:\\_자료\\$x\\"],
    ["라", "", "H<sub>2 a\\<b &#91;"],
  ]
  const r = await readRoster(await xlsxRoster(cells, { B2: "https://example.com/a(1)?b=$2" }), ".xlsx")
  assert.deepEqual([r.columns, ...r.rows], cells)
})

/** 칸 안 글자 일부에 위·아래첨자를 건 명단: 태그 꼴로 적은 글을 엑셀 서식 조각(r)으로 바꾼다 */
async function scriptRoster(cells: string[][]): Promise<ArrayBuffer> {
  const cell = (ref: string, v: string) => `<c r="${ref}" t="inlineStr"><is>${v.split(/(<su[bp]>[^<]*<\/su[bp]>)/).filter(Boolean).map(p => {
    const m = /^<(su[bp])>([^<]*)</.exec(p)
    return `<r>${m ? `<rPr><vertAlign val="${m[1] === "sup" ? "superscript" : "subscript"}"/></rPr>` : ""}<t xml:space="preserve">${m ? m[2] : p}</t></r>`
  }).join("")}</is></c>`
  const buf = await makeXlsx([{ name: "명단", rows: cells.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(`${"ABCDEF"[c]}${r + 1}`, v)).join("")}</row>`).join("") }])
  return Uint8Array.from(buf).buffer
}

test("readRoster: 위·아래첨자 칸은 엑셀에 보이는 대로, 첨자 문자가 없으면 수가 달라지지 않게", async () => {
  const roster = await scriptRoster([
    ["성명", "면적(m<sup>2</sup>)", "농도", "계수", "순위", "비율"],
    ["가", "10m<sup>2</sup>", "CO<sub>2</sub> 5ppm", "3×10<sup>-4</sup>", "1<sup>st</sup>", "1,172<sup>50%</sup>"],
    ["나", "33", "H<sub>n</sub>", "10<sup>−3</sup>", "주<sup>1)</sup>", "x<sup>2</sup>y<sup>3</sup>"],
  ])
  const parsed = await parse(roster.slice(0))
  assert.ok(parsed.success && parsed.markdown.includes("10m<sup>2</sup>"), "견본에 첨자가 걸려 있어야 한다")
  const r = await readRoster(roster, ".xlsx")
  assert.deepEqual([r.columns, ...r.rows], [
    ["성명", "면적(m²)", "농도", "계수", "순위", "비율"],
    ["가", "10m²", "CO₂ 5ppm", "3×10⁻⁴", "1st", "1,172^(50%)"],
    ["나", "33", "Hn", "10⁻³", "주¹⁾", "x²y³"],
  ])
})

test("fillRoster: 열 이름의 ㎡·m²·위첨자 2·m2 는 서식 이름표와 표기가 달라도 같은 칸을 채운다", async () => {
  for (const label of ["면적(m<sup>2</sup>)", "면적(m²)", "면적(㎡)", "면적(m2)"]) {
    const form = await markdownToHwpx(`| 성명 |  |\n|---|---|\n| ${label} |  |\n`)
    for (const col of ["면적(m<sup>2</sup>)", "면적(㎡)", "면적(m2)"]) {
      const roster = await readRoster(await scriptRoster([["성명", col], ["가", "33.5"]]), ".xlsx")
      await fillRoster(form, roster, {}, async ({ result }) => {
        const p = await parse(result.buffer)
        assert.ok(p.success && p.markdown.includes("33.5"), `${label} ← ${col}`)
      })
    }
  }
})

test("rosterFileNames: 기본은 성명 열, 틀의 {열}, 못 쓰는 글자 · 빈 이름 · 겹치는 이름", () => {
  const roster = { columns: ["번호", "성명"], rows: [["1", "김하늘"], ["2", "a/b:c"], ["3", ""], ["4", "김하늘"]] }
  assert.deepEqual(rosterFileNames(roster), ["김하늘", "a_b_c", "003", "김하늘_2"])
  assert.deepEqual(rosterFileNames(roster, "{번호}_{성명}_수료증").slice(0, 2), ["1_김하늘_수료증", "2_a_b_c_수료증"])
})

test("fillRoster: 줄마다 같은 서식을 따로 채운다 (앞 줄 값이 다음 파일에 남지 않음)", async () => {
  const form = await markdownToHwpx("| 성명 |  |\n|---|---|\n| 과정 |  |\n")
  const roster = { columns: ["성명", "과정"], rows: [["김하늘", "AI 기초"], ["이바다", ""]] }
  const got: Array<{ name: string; md: string }> = []
  await fillRoster(form, roster, {}, async ({ name, result }) => {
    const p = await parse(result.buffer)
    got.push({ name, md: p.success ? p.markdown : "" })
  })
  assert.deepEqual(got.map(g => g.name), ["김하늘", "이바다"])
  assert.match(got[0].md, /김하늘/); assert.match(got[0].md, /AI 기초/)
  assert.match(got[1].md, /이바다/); assert.doesNotMatch(got[1].md, /김하늘|AI 기초/)
})

/** fill_form 콜백을 가짜 서버로 잡아 임시 KORDOC_ROOT 안에서 돌린다 (mcp-fill-fields-file 과 같은 방식) */
async function fixture(run: (root: string, fill: (args: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "kordoc-batch-"))
  const previousRoot = process.env.KORDOC_ROOT
  try {
    process.env.KORDOC_ROOT = root
    let callback: any
    registerFormTools({ tool(name: string, ...args: any[]) { if (name === "fill_form") callback = args.at(-1) } } as any)
    await writeFile(join(root, "form.hwpx"), Buffer.from(await markdownToHwpx("| 성명 |  |\n|---|---|\n| 과정 |  |\n")))
    await run(root, async args => {
      const result = await callback({ output_format: "hwpx-preserve", ...args })
      return { isError: result.isError, text: result.content.map((c: { text: string }) => c.text).join("\n") }
    })
  } finally {
    if (previousRoot === undefined) delete process.env.KORDOC_ROOT
    else process.env.KORDOC_ROOT = previousRoot
    await rm(root, { recursive: true, force: true })
  }
}

test("fill -f: 키 앞 공백은 허용하고 값 안의 쉼표는 보존한다", async () => {
  await fixture(async root => {
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
    const out = join(root, "out.hwpx")
    execFileSync(process.execPath, ["--import", "tsx", cli, "fill", join(root, "form.hwpx"), "-f", "성명=A, 과정=기초, 심화", "-o", out])
    const result = await parse(Uint8Array.from(await readFile(out)).buffer)
    assert.ok(result.success)
    assert.match(result.markdown, /성명\s*\|\s*A\s*\|/)
    assert.match(result.markdown, /과정\s*\|\s*기초, 심화/)
  })
})

test("fill -f: 가운뎃점·빗금이 든 칸 이름에서도 나누고, 값 속 주소의 = 에서는 나누지 않는다", async () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
  const plan = (fields: string) => fixture(async root => {
    const r = spawnSync(process.execPath, ["--import", "tsx", cli, "fill", join(root, "form.hwpx"), "-f", fields, "--dry-run"], { encoding: "utf8" })
    assert.equal(r.status, 0, r.stderr)
    plans.push(JSON.parse(r.stdout))
  })
  const plans: Array<{ unmatched: string[] }> = []
  await plan("성명=A, 담당·직위=주무관, 전화/팩스=1, 면적(m2)=3")
  await plan("성명=https://a.kr, https://b.kr/?x=1")
  assert.deepEqual(plans.map(p => p.unmatched), [["담당·직위", "전화/팩스", "면적(m2)"], []])
})

test("fill_form rows_file: 명단 한 줄마다 파일 하나, 응답에는 값 대신 열마다 채운 수", async () => {
  await fixture(async (root, fill) => {
    await writeFile(join(root, "명단.csv"), "성명,과정,비고\n김하늘,AI 기초,x\n이바다,AI 기초,\n")
    const out = join(root, "out")
    const r = await fill({ file_path: join(root, "form.hwpx"), rows_file: join(root, "명단.csv"), output_dir: out, file_name: "{성명}_수료증" })
    assert.ok(!r.isError, r.text)
    assert.match(r.text, /명단 2줄 → HWPX 2개/)
    assert.match(r.text, /성명 2\/2, 과정 2\/2/)
    assert.match(r.text, /칸을 찾지 못한 열: 비고/)
    assert.doesNotMatch(r.text, /김하늘|이바다|AI 기초/)
    assert.deepEqual((await readdir(out)).sort(), ["김하늘_수료증.hwpx", "이바다_수료증.hwpx"])
    const p = await parse(join(out, "이바다_수료증.hwpx"))
    assert.ok(p.success && /이바다/.test(p.markdown) && /AI 기초/.test(p.markdown))
  })
})

test("fill --rows: 서식에 없는 열과 채우기 경고를 사람 수와 관계없이 한 번만 알린다", async () => {
  await fixture(async root => {
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
    await writeFile(join(root, "form.hwpx"), Buffer.from(await markdownToHwpx("| 성명 |  |\n|---|---|\n| 과정 | ※ 과정 이름은 안내문을 보세요 |\n")))
    await writeFile(join(root, "명단.csv"), "성명,과정,없는 열\n김하늘,AI,x\n이바다,AI,y\n")
    const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", cli, "fill", join(root, "form.hwpx"), "--rows", join(root, "명단.csv"), "--out-dir", join(root, "out"), ...args], { encoding: "utf8" })
    const r = run()
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stderr.split("서식에서 칸을 찾지 못한 열: 과정, 없는 열 ").length, 2, r.stderr)
    assert.equal(r.stderr.split('입력 "과정" 의 값은 넣지 않았습니다').length, 2, r.stderr)
    assert.equal(run("--silent").stderr, "")
  })
})

test("명단 채우기: 있던 글을 바꾼 자리를 사람 수와 관계없이 한 번만 알린다", async () => {
  await fixture(async (root, fill) => {
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url)), out = join(root, "out")
    await writeFile(join(root, "form.hwpx"), Buffer.from(await markdownToHwpx("| 국내 판매 | 국외 판매 |\n|---|---|\n| 성명 |  |\n")))
    await writeFile(join(root, "명단.csv"), "성명,국내 판매\n김하늘,120\n이바다,90\n")
    const r = spawnSync(process.execPath, ["--import", "tsx", cli, "fill", join(root, "form.hwpx"), "--rows", join(root, "명단.csv"), "--out-dir", out], { encoding: "utf8" })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stderr.split('이미 글이 있던 자리 1곳을 값으로 바꿨습니다: "국내 판매"(표 0·행 0·열 1, 글 "국외 판매")').length, 2, r.stderr)
    // fill_form: 명단과 값 가리기에서는 있던 글을 빼고 자리만 알린다
    const note = (text: string) => text.match(/이미 글이 있던 자리.*?\)\. /g), at = '이미 글이 있던 자리 1곳을 값으로 바꿨습니다: "국내 판매"(표 0·행 0·열 1'
    assert.deepEqual(note((await fill({ file_path: join(root, "form.hwpx"), rows_file: join(root, "명단.csv"), output_dir: out })).text), [`${at}). `])
    for (const output_format of ["hwpx-preserve", "markdown"]) {
      const one = async (mask_values: boolean) => note((await fill({ file_path: join(root, "form.hwpx"), fields: { "국내 판매": "120" }, mask_values, output_format })).text)
      assert.deepEqual([await one(false), await one(true)], [[`${at}, 글 "국외 판매"). `], [`${at}). `]], output_format)
    }
  })
})

test("fill_form rows_file: output_dir 없음 · fields 와 같이 씀 · 명단 확장자는 거부", async () => {
  await fixture(async (root, fill) => {
    await writeFile(join(root, "명단.csv"), "성명\n김하늘\n")
    assert.match((await fill({ file_path: join(root, "form.hwpx"), rows_file: join(root, "명단.csv") })).text, /output_dir/)
    assert.ok((await fill({ file_path: join(root, "form.hwpx"), rows_file: join(root, "명단.csv"), output_dir: root, fields: { 성명: "x" } })).isError)
    const outside = join(tmpdir(), `kordoc-batch-outside-${process.pid}`)
    const r = await fill({ file_path: join(root, "form.hwpx"), rows_file: join(root, "명단.csv"), output_dir: outside })
    assert.ok(r.isError); assert.match(r.text, /KORDOC_ROOT/)
    await assert.rejects(readdir(outside), "허용 폴더 밖에 폴더를 만들지 않는다")
    await writeFile(join(root, "명단.txt"), "성명\n김하늘\n")
    assert.ok((await fill({ file_path: join(root, "form.hwpx"), rows_file: join(root, "명단.txt"), output_dir: root })).isError)
  })
})
