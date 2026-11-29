# Edit and convert documents

Edit a document's text with a round-trip patch, compare revisions, and convert legacy HWP to HWPX.

## Sub-features

- `patch` reopens revised Korean text with the source table still present.
- `compare` reports a difference between the original and revised documents.
- `legacy-convert` writes an HWPX from a tracked HWP 5.x file.

## How to get to it (user POV)

- Extract the source with `kordoc FILE.hwpx --keep-layout-tables -o EDIT.md`, edit the text in Markdown, and run `kordoc patch FILE.hwpx EDIT.md -o OUTPUT.hwpx`.
- Run `kordoc compare BEFORE.hwpx AFTER.hwpx --json` to inspect changed blocks.
- Run `kordoc to-hwpx LEGACY.hwp -o CONVERTED.hwpx` to open the legacy document as HWPX.

## Driving it with Bash

Use the synthetic nested-table fixture pair. Change a plain paragraph and keep the extracted table markup intact.

```bash
fixture="$KORDOC_REPO/tests/fixtures/textbox-nested"
cp "$fixture/textbox-nested.hwpx" source.hwpx
cp "$fixture/textbox-nested.hwp" legacy.hwp
run extract "$KORDOC_NODE" "$KORDOC_CLI" source.hwpx --keep-layout-tables -o "$KORDOC_EVIDENCE/before.md"
run edit "$KORDOC_NODE" --input-type=module -e '
  import assert from "node:assert/strict"
  import { readFileSync, writeFileSync } from "node:fs"
  const dir = process.env.KORDOC_EVIDENCE
  const markdown = readFileSync(`${dir}/before.md`, "utf8")
  const edited = markdown.replace("글상자 앞 본문", "수정한 본문 문장")
  assert.notEqual(edited, markdown)
  writeFileSync(`${dir}/edited.md`, edited)
'
run patch "$KORDOC_NODE" "$KORDOC_CLI" patch source.hwpx "$KORDOC_EVIDENCE/edited.md" --json -o "$KORDOC_EVIDENCE/patched.hwpx"
run reopen-patch "$KORDOC_NODE" "$KORDOC_CLI" "$KORDOC_EVIDENCE/patched.hwpx" --keep-layout-tables --no-images
run source-unchanged cmp source.hwpx "$fixture/textbox-nested.hwpx"

if run compare "$KORDOC_NODE" "$KORDOC_CLI" compare source.hwpx "$KORDOC_EVIDENCE/patched.hwpx" --json; then
  printf 'Expected compare to find a change\n' >&2
  exit 1
else
  test "$?" -eq 1
fi

run legacy-convert "$KORDOC_NODE" "$KORDOC_CLI" to-hwpx legacy.hwp -o "$KORDOC_EVIDENCE/converted.hwpx"
run validate-converted "$KORDOC_NODE" "$KORDOC_CLI" validate "$KORDOC_EVIDENCE/converted.hwpx"
run reopen-converted "$KORDOC_NODE" "$KORDOC_CLI" "$KORDOC_EVIDENCE/converted.hwpx" --no-images
```

Check that the new wording is the only Markdown change after reopening the patch. The converted HWPX must contain the original paragraph and nested table content.

```bash
run edit-proof "$KORDOC_NODE" --input-type=module -e '
  import assert from "node:assert/strict"
  import { readFileSync } from "node:fs"
  const dir = process.env.KORDOC_EVIDENCE
  const read = path => readFileSync(`${dir}/${path}`, "utf8")
  const patch = JSON.parse(read("patch/stdout"))
  assert.equal(patch.success, true)
  assert.equal(patch.applied, 1)
  assert.deepEqual(patch.skipped, [])
  assert.equal(read("reopen-patch/stdout").trimEnd(), read("edited.md").trimEnd())
  assert.match(read("compare/stdout"), /수정한 본문 문장/)
  assert.match(read("reopen-converted/stdout"), /글상자 앞 본문/)
  assert.match(read("reopen-converted/stdout"), /<table>[\s\S]*<table>[\s\S]*검토자 서명/)
  console.log("Patch matched the edit and legacy conversion retained the text and nested table")
'
```

## Gotchas

- `compare` exits `1` for differences. Check the JSON for the intended change before treating that exit code as success.
- `patch` exits `2` for partial application. Record the skipped edits and any `.rewrite.hwpx` path as evidence.
- This journey checks text and table structure. Check the rendered output separately for layout changes.
