import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import JSZip from "jszip"
import MarkdownIt from "markdown-it"
import { blocksToChunks, compare, detectFormat, detectZipFormat, fillForm, parse, parseOdt } from "../src/index.js"
import { registerParseTools } from "../src/mcp/tools-parse.js"
import { registerLintTools } from "../src/mcp/tools-lint.js"

const odtMime = "application/vnd.oasis.opendocument.text"
const office = "urn:oasis:names:tc:opendocument:xmlns:office:1.0"
const text = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
const table = "urn:oasis:names:tc:opendocument:xmlns:table:1.0"
const style = "urn:oasis:names:tc:opendocument:xmlns:style:1.0"
const draw = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"
const svg = "urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"
const link = "http://www.w3.org/1999/xlink"
const dc = "http://purl.org/dc/elements/1.1/"
const meta = "urn:oasis:names:tc:opendocument:xmlns:meta:1.0"
const manifest = "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"
const ns = `xmlns:o="${office}" xmlns:t="${text}" xmlns:g="${table}" xmlns:s="${style}" xmlns:d="${draw}" xmlns:v="${svg}" xmlns:l="${link}"`

function document(body: string, styles = ""): string {
  return `<o:document-content ${ns} o:version="1.3">${styles}<o:body><o:text>${body}</o:text></o:body></o:document-content>`
}

async function archive(content?: string, parts: Record<string, string> = {}, mime = odtMime): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", mime, { compression: "STORE" })
  if (content !== undefined) zip.file("content.xml", content)
  for (const [name, data] of Object.entries(parts)) zip.file(name, data)
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

describe("ODT", () => {
  it("ZIP은 동기 감지 호환성을 유지하고, 비동기 감지와 parse는 ODT로 분기한다", async () => {
    const file = await archive(document("<t:p>첫 문장</t:p>"))
    assert.equal(detectFormat(file), "hwpx")
    assert.equal(await detectZipFormat(file), "odt")
    const padded = Buffer.concat([Buffer.from("prefix"), Buffer.from(file), Buffer.from("suffix")])
    const parsed = await parse(padded.subarray(6, 6 + file.byteLength))
    if (!parsed.success) assert.fail(parsed.error)
    assert.equal(parsed.fileType, "odt")
    assert.equal(parsed.markdown, "첫 문장")
    assert.deepEqual(await parseOdt(file), parsed)
    await assert.rejects(fillForm(file, {}, "hwpx-preserve"), /감지된 포맷: odt/)
  })

  it("다른 ODF MIME 형식은 ODT나 HWPX로 읽지 않는다", async () => {
    for (const suffix of ["text-template", "spreadsheet", "presentation", "graphics"]) {
      const file = await archive(document("<t:p>본문</t:p>"), {}, `application/vnd.oasis.opendocument.${suffix}`)
      assert.equal(await detectZipFormat(file), "unknown")
      const parsed = await parse(file)
      assert.equal(parsed.success, false)
      assert.equal(parsed.fileType, "unknown")
      if (!parsed.success) assert.equal(parsed.code, "UNSUPPORTED_FORMAT")
    }
  })

  it("본문 순서, Unicode, 명시 공백·탭·줄바꿈, 링크와 메타데이터를 보존한다", async () => {
    const file = await archive(document(`
      <t:h t:outline-level="2">제목 🧭</t:h>
      <t:section><t:p>가<t:span>나</t:span><t:s t:c="2"/>다<t:tab/>라<t:line-break/>마<![CDATA[바]]>
        <t:a l:href="https://example.org/(가)">링크</t:a> <t:a l:href="javascript:alert(1)">표시</t:a> &lt;sup&gt; $값
      </t:p></t:section>
      <other:p xmlns:other="urn:unrelated">본문 아님</other:p>
      <t:p>끝</t:p>`), {
      "meta.xml": `<o:document-meta xmlns:o="${office}" xmlns:d="${dc}" xmlns:m="${meta}"><o:meta>
        <d:title>파일 제목</d:title><m:initial-creator>첫 작성자</m:initial-creator><d:creator>최근 편집자</d:creator>
        <m:generator>작성 도구</m:generator><m:creation-date>2026-01-01T00:00:00Z</m:creation-date><d:date>2026-02-01T00:00:00Z</d:date>
        <d:description>요약</d:description><m:keyword>한국어</m:keyword><m:keyword>문서</m:keyword>
        <m:document-statistic m:page-count="3"/>
      </o:meta></o:document-meta>`,
    })
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    assert.deepEqual(parsed.blocks.map(block => block.type), ["heading", "paragraph", "paragraph"])
    assert.equal(parsed.blocks[1]?.text, "가나  다\t라\n마바 [링크](https://example.org/%28가%29) 표시 \\<sup> \\$값")
    assert.deepEqual(parsed.outline, [{ level: 2, text: "제목 🧭" }])
    assert.match(parsed.markdown, /\[링크\]\(https:\/\/example\.org\/%28가%29\)/)
    assert.doesNotMatch(parsed.markdown, /javascript:|본문 아님/)
    assert.deepEqual(parsed.metadata, {
      title: "파일 제목",
      author: "첫 작성자",
      creator: "작성 도구",
      createdAt: "2026-01-01T00:00:00Z",
      modifiedAt: "2026-02-01T00:00:00Z",
      description: "요약",
      keywords: ["한국어", "문서"],
      version: "1.3",
    })
    assert.equal(parsed.pages, undefined)
  })

  it("링크 양 끝에서 단어 사이 한 칸을 잇고 브라우저에 링크를 유지한다", async () => {
    const file = await archive(document('<t:p>앞<t:a l:href="https://example.org"> 링크 [이름] </t:a>뒤</t:p>'))
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    assert.equal(new MarkdownIt().render(parsed.markdown).trim(), '<p>앞 <a href="https://example.org">링크 [이름]</a> 뒤</p>')
  })

  it("ODT 리뷰: span과 CDATA로 나뉜 태그 모양 글을 그대로 읽는다", async () => {
    const file = await archive(document(`<t:p>&lt;<t:span>sub</t:span>&gt;2&lt;/<![CDATA[sub]]>&gt;
      <t:a l:href="https://example.org">&lt;<t:span>u</t:span>&gt;링크&lt;/<t:span>u</t:span>&gt;</t:a>
    </t:p>`))
    const parsed = await parse(file)
    const plain = await parse(file, { plain: true })
    if (!parsed.success) assert.fail(parsed.error)
    if (!plain.success) assert.fail(plain.error)
    assert.equal(parsed.blocks[0]?.text, "\\<sub>2\\</sub> [\\<u>링크\\</u>](https://example.org)")
    const renderer = new MarkdownIt({ html: true })
    assert.equal(renderer.render(parsed.markdown).trim(), '<p>&lt;sub&gt;2&lt;/sub&gt; <a href="https://example.org">&lt;u&gt;링크&lt;/u&gt;</a></p>')
    assert.equal(renderer.render(plain.markdown).trim(), "<p>&lt;sub&gt;2&lt;/sub&gt; &lt;u&gt;링크&lt;/u&gt;</p>")
  })

  it("본문·일반 표·병합 표·청크에서 ODT 원문 공백과 문장을 보존한다", async () => {
    const file = await archive(document(`<t:p>표 입니다.</t:p><g:table><g:table-row>
      <g:table-cell><t:p>표 입니다.</t:p></g:table-cell><g:table-cell><t:p>A<t:s t:c="3"/>B</t:p></g:table-cell>
    </g:table-row></g:table><g:table><g:table-row>
      <g:table-cell g:number-columns-spanned="2"><t:p>표 입니다. C<t:s t:c="3"/>D</t:p></g:table-cell>
      <g:covered-table-cell/>
    </g:table-row></g:table>`))
    for (const tableFormat of [undefined, "gfm"] as const) {
      const parsed = await parse(file, { tableFormat })
      if (!parsed.success) assert.fail(parsed.error)
      assert.match(parsed.markdown, /\| 표 입니다\. \| A   B \|/)
      assert.match(parsed.markdown, /표 입니다\. C   D/)
      const chunks = blocksToChunks(parsed.blocks, { tableFormat })
      assert.deepEqual(chunks.map(chunk => chunk.type), ["text", "table", "table"])
      assert.equal(chunks[0]?.text, "표 입니다.")
      assert.match(chunks[1]?.text ?? "", /\| 표 입니다\. \| A   B \|/)
    }
  })

  it("이전 ODF 번호 문단의 본문을 앞뒤 문단 사이에 보존한다", async () => {
    const file = await archive(document(`<t:p>앞</t:p><t:numbered-paragraph t:list-id="old" t:level="1">
      <t:p>납부 안내</t:p>
    </t:numbered-paragraph><t:p>뒤</t:p>`))
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    assert.deepEqual(parsed.blocks.map(block => block.text), ["앞", "납부 안내", "뒤"])
    assert.match(parsed.markdown, /앞[\s\S]*납부 안내[\s\S]*뒤/)
  })

  it("사용자 정의 도형의 글을 앵커 순서로 보존한다", async () => {
    const file = await archive(document("<t:p>앞<d:custom-shape><t:p>납부 안내</t:p></d:custom-shape>뒤</t:p>"))
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    assert.deepEqual(parsed.blocks.map(block => block.text), ["앞", "납부 안내", "뒤"])
    assert.equal(parsed.markdown, "앞\n\n납부 안내\n\n뒤")
  })

  it("ODT 쪽 범위 요청에 문서 전체를 반환하지 않는다", async () => {
    const parsed = await parse(await archive(document("<t:p>본문</t:p>")), { pages: "99" })
    if (parsed.success) assert.fail(`쪽 범위를 지정했지만 전체 문서를 반환했습니다: ${parsed.markdown}`)
    assert.equal(parsed.fileType, "odt")
    assert.match(parsed.error, /쪽 범위/)
  })

  it("MCP에서 ODT 목록 아래 표를 추출하고 쪽 범위 요청은 거부한다", async () => {
    const file = await archive(document(`<t:list><t:list-item><t:p>사업비</t:p><t:p><d:frame><d:text-box>
      <g:table><g:table-row><g:table-cell><t:p>예산</t:p></g:table-cell>
      <g:table-cell><t:p>20</t:p></g:table-cell></g:table-row></g:table>
    </d:text-box></d:frame></t:p></t:list-item></t:list>`))
    const dir = await mkdtemp(join(tmpdir(), "kordoc-odt-mcp-"))
    const server = new McpServer({ name: "kordoc", version: "1" })
    const client = new Client({ name: "odt-test", version: "1" })
    try {
      const path = join(dir, "list-table.odt")
      await writeFile(path, Buffer.from(file))
      registerParseTools(server)
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      const table = await client.callTool({ name: "parse_table", arguments: { file_path: path, table_index: 0 } })
      assert.equal(table.isError, undefined, JSON.stringify(table))
      assert.match(JSON.stringify(table.content), /\| 예산 \| 20 \|/)
      const pages = await client.callTool({ name: "parse_pages", arguments: { file_path: path, pages: "99" } })
      assert.equal(pages.isError, true)
      assert.match(JSON.stringify(pages.content), /쪽 범위/)
    } finally {
      await client.close()
      await server.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("문서 비교에서 상위 목록명이 같아도 하위 항목 수정을 검출한다", async () => {
    const payment = (term: string) => archive(document(`<t:list><t:list-item><t:p>Payment terms</t:p>
      <t:list><t:list-item><t:p>${term}</t:p></t:list-item></t:list>
    </t:list-item></t:list>`))
    const before = await payment("Pay in January")
    const after = await payment("No payment permitted")
    const result = await compare(before, after)
    assert.deepEqual(result.stats, { added: 0, removed: 0, modified: 1, unchanged: 0 })
    assert.equal(result.diffs[0]?.after?.children?.[0]?.text, "No payment permitted")
    assert.equal((await compare(before, before)).stats.unchanged, 1)
  })

  it("ODT 리뷰: 제목으로 목록 항목을 맞춰 중간 삽입만 추가로 표시한다", async () => {
    const list = (labels: string[], prefix: string) => archive(document("<t:list>" + labels
      .map(label => `<t:list-item>${prefix}<t:h t:outline-level="2">${label}</t:h></t:list-item>`)
      .join("") + "</t:list>"))
    for (const prefix of ["", "<t:p>Policy</t:p>"]) {
      const result = await compare(await list(["Fees", "Delivery"], prefix), await list(["Fees", "Cancellation", "Delivery"], prefix))
      assert.deepEqual(result.stats, { added: 1, removed: 0, modified: 0, unchanged: 2 })
      assert.equal(result.diffs.find(diff => diff.type === "added")?.after?.children?.[0]?.text, "Cancellation")
    }
  })

  it("ODT 리뷰: MCP 수치 검수에 목록 안의 표를 포함한다", async () => {
    const row = [101, 202, 303, 404, 505].map(value => `<g:table-cell><t:p>${value}원</t:p></g:table-cell>`).join("")
    const file = await archive(document(`<t:list><t:list-item><t:p>사업비 9999원.</t:p><t:list><t:list-item>
      <t:p><d:frame><d:text-box><g:table><g:table-row>${row}</g:table-row></g:table></d:text-box></d:frame></t:p>
    </t:list-item></t:list></t:list-item></t:list>`))
    const dir = await mkdtemp(join(tmpdir(), "kordoc-odt-lint-"))
    const server = new McpServer({ name: "kordoc", version: "1" })
    const client = new Client({ name: "odt-test", version: "1" })
    try {
      const path = join(dir, "budget.odt")
      await writeFile(path, Buffer.from(file))
      registerLintTools(server)
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      const result = await client.callTool({ name: "lint_document", arguments: { file_path: path, numbers: true } })
      assert.equal(result.isError, undefined, JSON.stringify(result))
      const content = Array.isArray(result.content) ? result.content[0] : undefined
      if (content?.type !== "text") assert.fail(JSON.stringify(result))
      assert.deepEqual(JSON.parse(content.text).numbers, {
        checked: 1, review: [{ match: "9999원", context: "사업비 9999원." }],
      })
    } finally {
      await client.close()
      await server.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("styles.xml 목록 스타일의 단계별 번호·글머리와 3단계 본문을 보존한다", async () => {
    const file = await archive(document(`<t:list t:style-name="Mixed">
      <t:list-item><t:p>첫째</t:p><t:list>
        <t:list-item><t:p>안쪽</t:p><t:list><t:list-item><t:p>가장 안쪽</t:p></t:list-item></t:list></t:list-item>
      </t:list></t:list-item><t:list-item t:start-value="7"><t:h t:outline-level="2">일곱째 제목</t:h></t:list-item>
    </t:list>`), {
      "styles.xml": `<o:document-styles ${ns}><o:styles><t:list-style s:name="Mixed">
        <t:list-level-style-number t:level="1" t:start-value="3" s:num-format="1"/>
        <t:list-level-style-bullet t:level="2" t:bullet-char="•"/>
        <t:list-level-style-number t:level="3" t:start-value="8" s:num-format="1"/>
      </t:list-style></o:styles></o:document-styles>`,
    })
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    assert.equal(parsed.blocks[0]?.listType, "ordered")
    assert.equal(parsed.blocks[0]?.children?.[0]?.listType, "unordered")
    assert.equal(parsed.blocks[0]?.children?.[0]?.children?.[0]?.listType, "ordered")
    const html = new MarkdownIt().render(parsed.markdown)
    assert.match(html, /<ol start="3">[\s\S]*<ul>[\s\S]*<ol start="8">\s*<li>가장 안쪽<\/li>/)
    assert.match(html, /<li>\s*<h2>일곱째 제목<\/h2>\s*<\/li>/)
    const chunkHtml = new MarkdownIt().render(blocksToChunks(parsed.blocks).find(c => c.text.includes("가장 안쪽"))?.text ?? "")
    assert.match(chunkHtml, /<ol start="8">\s*<li>가장 안쪽<\/li>/)
  })

  it("목록 번호는 문서의 번호 모양(style:num-format)과 앞뒤 글(num-prefix·num-suffix)을 따른다", async () => {
    const file = await archive(document(`<t:list t:style-name="Korean">
        <t:list-item><t:p>첫째 항목</t:p><t:list>
          <t:list-item><t:p>안쪽 하나</t:p></t:list-item><t:list-item><t:p>안쪽 둘</t:p></t:list-item>
        </t:list></t:list-item>
        <t:list-item><t:p>둘째 항목</t:p></t:list-item>
      </t:list>
      <t:list t:style-name="Paren"><t:list-item><t:p>괄호 번호</t:p></t:list-item></t:list>
      <t:list t:style-name="Roman"><t:list-item t:start-value="4"><t:p>로마 숫자</t:p></t:list-item></t:list>
      <t:list t:style-name="Plain"><t:list-item><t:p>아라비아 숫자</t:p></t:list-item></t:list>
      <t:list t:style-name="None"><t:list-item><t:p>번호 없는 항목</t:p></t:list-item><t:list-item><t:p>다음 항목</t:p></t:list-item></t:list>`, `<o:automatic-styles>
        <t:list-style s:name="Paren"><t:list-level-style-number t:level="1" s:num-prefix="(" s:num-suffix=")" s:num-format="1"/></t:list-style>
        <t:list-style s:name="Roman"><t:list-level-style-number t:level="1" s:num-suffix="." s:num-format="i"/></t:list-style>
        <t:list-style s:name="Plain"><t:list-level-style-number t:level="1" s:num-suffix="." s:num-format="1"/></t:list-style>
        <t:list-style s:name="None"><t:list-level-style-number t:level="1" s:num-format=""/></t:list-style>
      </o:automatic-styles>`), {
      "styles.xml": `<o:document-styles ${ns}><o:styles><t:list-style s:name="Korean">
        <t:list-level-style-number t:level="1" s:num-suffix="." s:num-format="가, 나, 다, ..."/>
        <t:list-level-style-number t:level="2" s:num-format="①, ②, ③, ..."/>
      </t:list-style></o:styles></o:document-styles>`,
    })
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    assert.equal(parsed.markdown, [
      "- 가. 첫째 항목", "  - ① 안쪽 하나", "  - ② 안쪽 둘", "- 나. 둘째 항목",
      "- (1) 괄호 번호", "- iv. 로마 숫자", "1. 아라비아 숫자", "", "번호 없는 항목", "", "다음 항목",
    ].join("\n"))
    assert.equal(parsed.blocks.find(block => block.text === "아라비아 숫자")?.listType, "ordered")
  })

  it("LibreOffice 한국어 번호(하나·둘, 일영, 一零)를 LibreOffice 가 보여 주는 대로 낸다", async () => {
    // LibreOffice 24.2 가 Word 의 koreanLegal·koreanDigital·koreanDigital2 를 ODT 로 저장할 때 쓰는 style:num-format 값.
    // 첫 글자가 같은 "일, 이, 삼, ..."(십)·"一, 二, 三, ..."(十) 과 달리 LibreOffice 는 이 셋을 하나·열하나, 일영, 一零 으로 그린다
    const items = (n: number) => Array.from({ length: n }, (_, i) => `<t:list-item><t:p>항목${i + 1}</t:p></t:list-item>`).join("")
    const file = await archive(document(`<t:list t:style-name="Native">${items(11)}</t:list>
      <t:list t:style-name="HangulDigits">${items(10)}</t:list>
      <t:list t:style-name="HanjaDigits">${items(10)}</t:list>
      <t:list t:style-name="HangulUnits">${items(10)}</t:list>`, `<o:automatic-styles>
        <t:list-style s:name="Native"><t:list-level-style-number t:level="1" s:num-suffix="." s:num-format="하나, 둘, 셋, ..."/></t:list-style>
        <t:list-style s:name="HangulDigits"><t:list-level-style-number t:level="1" s:num-suffix="." s:num-format="일, 이, 삼, ... (ko-x-digital)"/></t:list-style>
        <t:list-style s:name="HanjaDigits"><t:list-level-style-number t:level="1" s:num-suffix="." s:num-format="一, 二, 三, ... (ko)"/></t:list-style>
        <t:list-style s:name="HangulUnits"><t:list-level-style-number t:level="1" s:num-suffix="." s:num-format="일, 이, 삼, ..."/></t:list-style>
      </o:automatic-styles>`))
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    const lines = parsed.markdown.split("\n")
    const label = (nth: number) => lines[nth].replace(/^- /, "").split(" ")[0]
    assert.deepEqual([0, 1, 9, 10].map(label), ["하나.", "둘.", "열.", "열하나."])
    assert.deepEqual([11, 20].map(label), ["일.", "일영."])
    assert.deepEqual([21, 30].map(label), ["一.", "一零."])
    assert.deepEqual([31, 40].map(label), ["일.", "십."])
  })

  it("LibreOffice 천간(甲, 乙, 丙, ...)·지지(子, 丑, 寅, ...) 번호는 표를 넘으면 LibreOffice 처럼 아라비아 숫자로 낸다", async () => {
    const items = (n: number) => Array.from({ length: n }, (_, i) => `<t:list-item><t:p>항목${i + 1}</t:p></t:list-item>`).join("")
    const file = await archive(document(`<t:list t:style-name="Stem">${items(11)}</t:list>
      <t:list t:style-name="Branch">${items(13)}</t:list>`, `<o:automatic-styles>
        <t:list-style s:name="Stem"><t:list-level-style-number t:level="1" s:num-suffix="." s:num-format="甲, 乙, 丙, ..."/></t:list-style>
        <t:list-style s:name="Branch"><t:list-level-style-number t:level="1" s:num-prefix="(" s:num-suffix=")" s:num-format="子, 丑, 寅, ..."/></t:list-style>
      </o:automatic-styles>`))
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    const lines = parsed.markdown.split("\n")
    const label = (nth: number) => lines[nth].replace(/^- /, "").split(" ")[0]
    assert.deepEqual([0, 1, 9, 10].map(label), ["甲.", "乙.", "癸.", "11."])
    assert.deepEqual([11, 13, 22, 23].map(label), ["(子)", "(寅)", "(亥)", "(13)"])
  })

  it("숨긴 글(text:display=none)은 글자·문단 스타일과 부모 스타일에서 내지 않고 경고한다", async () => {
    const file = await archive(document(`<t:p>보이는 글 <t:span t:style-name="T1">숨긴 글</t:span>끝</t:p>
      <t:p t:style-name="P2">숨긴 문단 <t:span t:style-name="T2">보이게 한 글</t:span></t:p>
      <t:h t:outline-level="1" t:style-name="P2">숨긴 제목</t:h>
      <t:p>다음 <t:span t:style-name="T3">물려받아 숨긴 글</t:span>문단</t:p>`, `<o:automatic-styles>
        <s:style s:name="T1" s:family="text"><s:text-properties t:display="none"/></s:style>
        <s:style s:name="T2" s:family="text"><s:text-properties t:display="true"/></s:style>
        <s:style s:name="T3" s:family="text" s:parent-style-name="Hidden"><s:text-properties/></s:style>
        <s:style s:name="P2" s:family="paragraph" s:parent-style-name="Secret"/>
      </o:automatic-styles>`), {
      "styles.xml": `<o:document-styles ${ns}><o:styles>
        <s:style s:name="Secret" s:family="paragraph"><s:text-properties t:display="none"/></s:style>
        <s:style s:name="Hidden" s:family="text"><s:text-properties t:display="none"/></s:style>
      </o:styles></o:document-styles>`,
    })
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    assert.equal(parsed.markdown, "보이는 글 끝\n\n보이게 한 글\n\n다음 문단")
    assert.equal(parsed.outline, undefined)
    assert.ok(parsed.warnings?.some(warning => warning.code === "HIDDEN_TEXT_FILTERED"))

    const visible = await parse(await archive(document(`<t:p>보통 <t:span t:style-name="T2">글</t:span></t:p>`, `<o:automatic-styles>
      <s:style s:name="T2" s:family="text"><s:text-properties t:display="true"/></s:style></o:automatic-styles>`)))
    if (!visible.success) assert.fail(visible.error)
    assert.equal(visible.markdown, "보통 글")
    assert.equal(visible.warnings, undefined)
  })

  it("숨긴 구역(text:section text:display=none)은 표 칸·목록 항목 안에서도 내지 않고 경고한다", async () => {
    const file = await archive(document(`<t:p>앞 문단</t:p>
      <t:section t:name="숨김1" t:display="none"><t:h t:outline-level="1">숨긴 제목</t:h><t:p>숨긴 문단</t:p>
        <g:table><g:table-row><g:table-cell><t:p>숨긴 칸</t:p></g:table-cell></g:table-row></g:table>
      </t:section>
      <t:section t:name="보임" t:display="true"><t:p>보이는 구역</t:p></t:section>
      <t:section t:name="조건" t:display="condition" t:condition="ooow:1==2"><t:p>조건 구역</t:p></t:section>
      <g:table><g:table-row><g:table-cell><t:p>칸</t:p><t:section t:name="숨김2" t:display="none"><t:p>칸 안 숨긴 글</t:p></t:section></g:table-cell></g:table-row></g:table>
      <t:list><t:list-item><t:p>항목</t:p><t:section t:name="숨김3" t:display="none"><t:p>항목 안 숨긴 글</t:p></t:section></t:list-item></t:list>
      <t:p>뒤 문단</t:p>`))
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    assert.doesNotMatch(parsed.markdown, /숨긴/)
    assert.match(parsed.markdown, /^앞 문단\n\n보이는 구역\n\n조건 구역\n\n/)
    assert.match(parsed.markdown, /칸/)
    assert.match(parsed.markdown, /- 항목\n\n뒤 문단$/)
    assert.equal(parsed.outline, undefined)
    assert.ok(parsed.warnings?.some(warning => warning.code === "HIDDEN_TEXT_FILTERED"))

    const empty = await parse(await archive(document(`<t:p>본문</t:p><t:section t:name="빈" t:display="none"><t:p/></t:section>`)))
    if (!empty.success) assert.fail(empty.error)
    assert.equal(empty.markdown, "본문")
    assert.equal(empty.warnings, undefined)
  })

  it("지원하지 않는 그림은 본문 파싱을 계속하고 경고를 반환한다", async () => {
    const file = await archive(document(`<t:p>그림 앞
      <d:frame xmlns:d="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0">
        <d:image l:href="Pictures/illustration.png"/>
      </d:frame>그림 뒤</t:p>`))
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    assert.equal(parsed.markdown, "그림 앞 그림 뒤")
    assert.ok(parsed.warnings?.some(warning => warning.code === "SKIPPED_IMAGE"))
  })

  it("링크와 글상자 안의 표를 앵커 순서대로 보존하고 대체 표현은 한 번만 읽는다", async () => {
    const file = await archive(document(`<t:p>앞 <t:a l:href="https://example.org">첫 링크
      <d:frame>
        <v:desc>그림 설명</v:desc>
        <d:object-ole l:href="https://example.org/embedded"/>
        <d:text-box><t:p>표 앞</t:p><g:table><g:table-row>
          <g:table-cell><t:p>200백만원</t:p></g:table-cell>
          <g:table-cell><t:p>50백만원</t:p></g:table-cell>
        </g:table-row></g:table><t:p>표 뒤</t:p></d:text-box>
        <d:text-box><t:p>대체 글상자</t:p></d:text-box>
      </d:frame>둘째 링크</t:a> 끝</t:p>
      <d:a l:href="https://example.org"><d:frame><g:table><g:table-row>
        <g:table-cell><t:p>직접 표</t:p></g:table-cell>
      </g:table-row></g:table></d:frame></d:a>`))
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    assert.deepEqual(parsed.blocks.map(b => b.text ?? b.table?.cells[0]?.map(c => c.text)), [
      "앞 [첫 링크](https://example.org)", "표 앞", ["200백만원", "50백만원"], "표 뒤",
      "[둘째 링크](https://example.org) 끝", ["직접 표"],
    ])
    assert.match(parsed.markdown, /표 앞[\s\S]*\| 200백만원 \| 50백만원 \|[\s\S]*표 뒤/)
    assert.doesNotMatch(parsed.markdown, /그림 설명|embedded|대체 글상자/)
  })

  it("표 칸의 개요 제목과 글상자 속 중첩표 순서를 IR에 남긴다", async () => {
    const file = await archive(document(`<g:table><g:table-row><g:table-cell>
      <t:h t:outline-level="3">칸 제목</t:h>
      <t:p>중첩 앞<d:frame><d:text-box><g:table><g:table-row>
        <g:table-cell><t:p>중첩 값</t:p></g:table-cell>
      </g:table-row></g:table></d:text-box></d:frame>중첩 뒤</t:p>
    </g:table-cell></g:table-row><g:table-row><g:table-cell>
      <t:h t:outline-level="4">다음 제목</t:h><t:p>설명</t:p>
    </g:table-cell></g:table-row></g:table>`))
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    const table = parsed.blocks[0]?.table
    assert.deepEqual(table?.cells[0]?.[0]?.blocks?.map(b => [b.type, b.level, b.text ?? b.table?.cells[0]?.[0]?.text]), [
      ["heading", 3, "칸 제목"], ["paragraph", undefined, "중첩 앞"],
      ["table", undefined, "중첩 값"], ["paragraph", undefined, "중첩 뒤"],
    ])
    assert.equal(table?.cells[1]?.[0]?.blocks?.[0]?.level, 4)
    assert.match(parsed.markdown, /칸 제목[\s\S]*중첩 앞[\s\S]*중첩 값[\s\S]*중첩 뒤/)
  })

  it("문단·목록·표 칸에서 각주와 미주 본문을 보존한다", async () => {
    const file = await archive(document(`<t:p>본문<t:note t:note-class="footnote">
      <t:note-citation>별표</t:note-citation><t:note-body><t:p>문단 <t:span>각주</t:span></t:p></t:note-body>
    </t:note> 계속</t:p>
    <t:list><t:list-item><t:p>항목<t:note t:note-class="endnote">
      <t:note-body><t:p>목록 미주</t:p></t:note-body>
    </t:note></t:p></t:list-item></t:list>
    <g:table><g:table-row><g:table-cell><t:p>칸<t:note t:note-class="footnote">
      <t:note-body><t:p>표 주석</t:p><g:table><g:table-row>
        <g:table-cell><t:p>주석 칸</t:p></g:table-cell>
      </g:table-row></g:table></t:note-body>
    </t:note></t:p></g:table-cell><g:table-cell><t:p><t:note t:note-class="footnote">
      <t:note-body><t:p>빈 칸 주석</t:p></t:note-body>
    </t:note></t:p></g:table-cell></g:table-row></g:table>`))
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    assert.deepEqual(parsed.blocks.slice(0, 2).map(b => [b.text, b.footnoteText]), [
      ["본문 계속", "문단 각주"], ["항목", "목록 미주"],
    ])
    const cell = parsed.blocks[2]?.table?.cells[0]?.[0]
    assert.equal(cell?.blocks?.[0]?.footnoteText, "표 주석\n주석 칸")
    assert.equal(cell?.blocks?.[0]?.footnoteBlocks?.[1]?.table?.cells[0]?.[0]?.text, "주석 칸")
    assert.equal(parsed.blocks[2]?.table?.cells[0]?.[1]?.blocks?.[0]?.footnoteText, "빈 칸 주석")
    assert.match(parsed.markdown, /본문 계속 \(주: 문단 각주\)/)
    assert.match(parsed.markdown, /- 항목 \(주: 목록 미주\)/)
    assert.match(parsed.markdown, /칸 \(주: 표 주석<br><table>.*주석 칸/)
    assert.match(parsed.markdown, /빈 칸 주석/)
    assert.doesNotMatch(parsed.markdown, /별표/)
  })

  it("표 칸 목록의 하위 항목, 주석, 중첩표를 함께 보존한다", async () => {
    const file = await archive(document(`
      <g:table>
        <g:table-row><g:table-cell><t:p>첫 항목</t:p></g:table-cell><g:table-cell><t:p>두 번째 항목</t:p></g:table-cell></g:table-row>
        <g:table-row>
          <g:table-cell><t:list><t:list-item><t:p>상위 항목<t:note t:note-class="footnote">
            <t:note-body><t:p>상위 주석</t:p></t:note-body></t:note></t:p>
            <t:list><t:list-item><t:p>보존할 하위 항목</t:p></t:list-item></t:list>
          </t:list-item></t:list></g:table-cell>
          <g:table-cell><t:list><t:list-item><t:p>다른 상위 항목</t:p><t:list><t:list-item>
            <t:p>하위 내용<t:note t:note-class="footnote"><t:note-body><t:p>하위 주석</t:p></t:note-body></t:note>
              <d:frame><d:text-box><g:table><g:table-row>
                <g:table-cell><t:p>중첩표 값</t:p></g:table-cell>
              </g:table-row></g:table></d:text-box></d:frame>
            </t:p>
          </t:list-item></t:list></t:list-item></t:list></g:table-cell>
        </g:table-row>
      </g:table>`))
    for (const options of [undefined, { tableFormat: "gfm" as const }, { htmlTables: true }]) {
      const parsed = await parse(file, options)
      if (!parsed.success) assert.fail(parsed.error)
      assert.match(parsed.markdown, /- 상위 항목.*상위 주석/)
      assert.match(parsed.markdown, /- 보존할 하위 항목/)
      assert.match(parsed.markdown, /하위 주석/)
      assert.match(parsed.markdown, /중첩표 값/)
      const nestedItem = parsed.blocks[0]?.table?.cells[1]?.[1]?.blocks?.[0]?.children?.[0]
      assert.equal(nestedItem?.footnoteText, "하위 주석")
      assert.equal(nestedItem?.children?.[0]?.table?.cells[0]?.[0]?.text, "중첩표 값")
      if (options?.tableFormat) assert.match(parsed.markdown, /parent_id="t1" child_id="t2"/)
    }
  })

  it("반복·병합·덮개 칸의 좌표와 중첩표를 함께 보존한다", async () => {
    const file = await archive(document(`
      <g:table><g:table-header-rows><g:table-row>
        <g:table-cell g:number-columns-spanned="2" g:number-rows-spanned="2"><t:p>병합</t:p></g:table-cell>
        <g:covered-table-cell/><g:table-cell g:number-columns-repeated="2"><t:p>반복 열</t:p></g:table-cell>
      </g:table-row></g:table-header-rows>
      <g:table-row-group><g:table-row><g:covered-table-cell g:number-columns-repeated="2"/>
        <g:table-cell><t:p>전</t:p><g:table><g:table-row><g:table-cell><t:p>내부</t:p></g:table-cell></g:table-row></g:table><t:p>후</t:p></g:table-cell>
        <g:table-cell><t:p>오른쪽</t:p></g:table-cell>
      </g:table-row>
      <g:table-row g:number-rows-repeated="2"><g:table-cell g:number-columns-repeated="4"><t:p>반복 행</t:p></g:table-cell></g:table-row></g:table-row-group>
      </g:table>`))
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    const grid = parsed.blocks[0]?.table
    assert.ok(grid)
    assert.equal(grid.rows, 4)
    assert.equal(grid.cols, 4)
    assert.equal(grid.cells[0]?.[0]?.colSpan, 2)
    assert.equal(grid.cells[0]?.[0]?.rowSpan, 2)
    assert.deepEqual(grid.cells[0]?.map(cell => cell.text), ["병합", "", "반복 열", "반복 열"])
    assert.equal(grid.cells[1]?.[3]?.text, "오른쪽")
    assert.deepEqual(grid.cells[1]?.[2]?.blocks?.map(block => block.text ?? block.table?.cells[0]?.[0]?.text), ["전", "내부", "후"])
    assert.deepEqual(grid.cells[2]?.map(cell => cell.text), ["반복 행", "반복 행", "반복 행", "반복 행"])
    assert.deepEqual(grid.cells[2], grid.cells[3])
    assert.match(parsed.markdown, /colspan="2"/)
    assert.match(parsed.markdown, /rowspan="2"/)
    const gfm = await parse(file, { tableFormat: "gfm" })
    if (!gfm.success) assert.fail(gfm.error)
    assert.match(gfm.markdown, /\| 내부 \|/)
    assert.doesNotMatch(gfm.markdown, /<table>/)
  })

  it("마지막 열까지 덮는 병합 범위를 유지하고 덮개 칸의 글은 표시하지 않는다", async () => {
    const file = await archive(document(`<g:table><g:table-row>
      <g:table-cell g:number-columns-spanned="2"><t:p>보이는 글</t:p></g:table-cell>
      <g:covered-table-cell><t:p>숨긴 글</t:p></g:covered-table-cell>
    </g:table-row></g:table>`))
    const parsed = await parse(file)
    if (!parsed.success) assert.fail(parsed.error)
    assert.equal(parsed.blocks[0]?.table?.cols, 2)
    assert.equal(parsed.blocks[0]?.table?.cells[0]?.[0]?.text, "보이는 글")
    assert.match(parsed.markdown, /colspan="2"/)
    assert.doesNotMatch(parsed.markdown, /숨긴 글/)
  })

  it("mimetype이 남아 있는 손상 ODT ZIP은 HWPX로 보내지 않는다", async () => {
    const complete = Buffer.from(await archive(document("<t:p>본문</t:p>")))
    const centralDirectory = complete.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    assert.ok(centralDirectory > 0)
    const parsed = await parse(complete.subarray(0, centralDirectory))
    assert.equal(parsed.fileType, "odt")
    if (parsed.success) assert.fail("ODT 파싱에 실패해야 합니다")
    assert.equal(parsed.code, "CORRUPTED")
  })

  it("본문 손상·암호화·과대 반복은 ODT 실패로 반환한다", async () => {
    for (const [file, code] of [
      [await archive(), "CORRUPTED"],
      [await archive(document("<t:p>닫히지 않음")), "CORRUPTED"],
      [await archive(`<o:document-content ${ns}><o:body><o:spreadsheet/></o:body></o:document-content>`), "CORRUPTED"],
      [await archive("암호문", { "META-INF/manifest.xml": `<m:manifest xmlns:m="${manifest}"><m:file-entry m:full-path="content.xml"><m:encryption-data/></m:file-entry></m:manifest>` }), "ENCRYPTED"],
      // 병합 칸이 겹치는 표는 더는 문서 실패가 아니다. 겹친 칸 글을 병합 칸에 잇고 경고한다 (tests/review51-odt.test.ts)
      // 빈 행 반복(number-rows-repeated 999999999)은 펼치지 않아 실패가 아니다 (아래 시험, tests/review56-odt-table.test.ts)
      [await archive(document('<t:p>앞<t:s t:c="999999999"/>뒤</t:p>')), "DECOMPRESSION_BOMB"],
      [await archive(document("<t:p><d:frame><d:text-box>" + "<t:section>".repeat(200) + "<t:p>깊은 글</t:p>" + "</t:section>".repeat(200) + "</d:text-box></d:frame></t:p>")), "CORRUPTED"],
    ] as const) {
      const parsed = await parse(file)
      assert.equal(parsed.fileType, "odt")
      if (parsed.success) assert.fail("ODT 파싱에 실패해야 합니다")
      assert.equal(parsed.code, code, parsed.error)
    }
  })

  it("빈 행 과대 반복은 펼치지 않고 나머지 본문을 낸다", async () => {
    for (const body of [
      '<g:table><g:table-row g:number-rows-repeated="999999999"><g:table-cell/></g:table-row></g:table><t:p>뒤</t:p>',
      '<t:p><d:frame><d:text-box><g:table><g:table-row g:number-rows-repeated="999999999"><g:table-cell/></g:table-row></g:table></d:text-box></d:frame></t:p><t:p>뒤</t:p>',
    ]) {
      const parsed = await parse(await archive(document(body)))
      assert.ok(parsed.success, !parsed.success ? parsed.error : "")
      if (!parsed.success) return
      assert.equal(parsed.markdown.trim(), "뒤")
    }
  })
})
