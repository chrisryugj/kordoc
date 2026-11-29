# Parse documents

Read a Korean document as Markdown or structured JSON and keep meaningful tables.

## Sub-features

- `cli-stdout`, `cli-file`, and `cli-json` return Markdown or structured output for one file.
- `cli-batch` converts two files in parallel to an output directory.
- `library` calls `parse()` through the npm package exports.
- `mcp-parse` discovers and calls `parse_document` over stdio.

## How to get to it (user POV)

- Run `kordoc FILE`, `kordoc FILE -o OUTPUT.md`, or `kordoc FILE --format json`.
- Run `kordoc FILES --jobs 2 -d OUTPUT_DIR` for a batch.
- Import `parse` from `kordoc` in a JavaScript application.
- Start `kordoc-mcp` or `kordoc mcp` from an MCP client and call `parse_document` with an absolute `file_path`.

## Driving it with Bash and the MCP SDK

Use the tracked synthetic document pair described in the [fixture README](../../../../tests/fixtures/textbox-nested/README.md). Both files contain Korean paragraphs and nested approval tables. Use distinct basenames in the batch.

```bash
fixture="$KORDOC_REPO/tests/fixtures/textbox-nested"
cp "$fixture/textbox-nested.hwpx" read.hwpx
cp "$fixture/textbox-nested.hwp" legacy.hwp

run cli-stdout "$KORDOC_NODE" "$KORDOC_CLI" read.hwpx --no-images
run cli-file "$KORDOC_NODE" "$KORDOC_CLI" read.hwpx --no-images -o "$KORDOC_EVIDENCE/read.md"
run cli-json "$KORDOC_NODE" "$KORDOC_CLI" read.hwpx --no-images --format json
run cli-batch "$KORDOC_NODE" "$KORDOC_CLI" read.hwpx legacy.hwp --no-images --jobs 2 -d "$KORDOC_EVIDENCE/batch"

(
  cd "$KORDOC_REPO"
  run library "$KORDOC_NODE" --input-type=module -e '
    import { parse } from "kordoc"
    const result = await parse(process.argv[1], { images: false })
    console.log(JSON.stringify(result))
    if (!result.success) process.exitCode = 1
  ' "$KORDOC_WORK/read.hwpx"
)

helper="$KORDOC_REPO/.agents/skills/verify/scripts/mcp.mjs"
request=$("$KORDOC_NODE" -p 'JSON.stringify({name:"parse_document",arguments:{file_path:process.argv[1]}})' "$KORDOC_WORK/read.hwpx")
run mcp-doctor "$KORDOC_NODE" "$helper" list "$KORDOC_REPO/dist/mcp.js"
run mcp-parse "$KORDOC_NODE" "$helper" "$request" "$KORDOC_REPO/dist/mcp.js"
run mcp-cli-parse "$KORDOC_NODE" "$helper" "$request" "$KORDOC_CLI" mcp
```

Check the saved Markdown, structured results, MCP registration, and both tool responses.

```bash
run parse-proof "$KORDOC_NODE" --input-type=module -e '
  import assert from "node:assert/strict"
  import { readFileSync } from "node:fs"
  const evidence = process.env.KORDOC_EVIDENCE
  const read = path => readFileSync(`${evidence}/${path}`, "utf8")
  const json = step => JSON.parse(read(`${step}/stdout`))
  const checkText = text => {
    assert.match(text, /글상자 앞 본문/)
    assert.match(text, /<table>[\s\S]*<table>[\s\S]*검토자 서명/)
  }
  for (const path of ["cli-stdout/stdout", "read.md", "batch/read.md", "batch/legacy.md"]) checkText(read(path))
  for (const step of ["cli-json", "library"]) {
    const result = json(step)
    assert.equal(result.success, true)
    assert.equal(result.fileType, "hwpx")
    assert.ok(result.blocks.some(block => block.type === "table"))
    checkText(result.markdown)
  }
  const { server, result } = json("mcp-doctor")
  assert.equal(server.name, "kordoc")
  const manifest = JSON.parse(readFileSync(`${process.env.KORDOC_REPO}/package.json`, "utf8"))
  assert.equal(server.version, manifest.version)
  assert.ok(result.tools.some(tool => tool.name === "parse_document"))
  for (const step of ["mcp-parse", "mcp-cli-parse"]) {
    const reply = json(step).result
    assert.ok(!reply.isError)
    const text = reply.content.find(part => part.type === "text").text
    assert.match(text, /포맷: HWPX/)
    checkText(text)
  }
  console.log("Korean text and nested approval table found in every output")
'
```

## Gotchas

- The batch names come from the input stems. Duplicate stems are an error for parallel conversion.
- The library command runs from the repository root so the `kordoc` self-reference resolves through `package.json` exports.
- The MCP child reads only inside `KORDOC_ROOT`. Copy fixtures into the scratch directory first. `kordoc setup` changes client configuration and is a separate journey.
- Use a text-layer fixture when proving parsing without OCR. To verify OCR, use an OCR fixture and the required local model.
