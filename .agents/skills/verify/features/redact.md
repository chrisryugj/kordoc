# Redact documents

Preview detected personal data, save a masked HWPX, and rescan the saved copy.

## Sub-features

- `redact-dry-run` reports the locations of detected values without writing a masked file.
- `redact-write` writes a distinct HWPX file with the selected values masked.
- `redact-rescan` checks the saved document for remaining matches.

## How to get to it (user POV)

- Run `kordoc redact FILE.hwpx --rules email --json --dry-run` to inspect matches.
- Run `kordoc redact FILE.hwpx --rules email --json -o MASKED.hwpx` to write the masked copy.
- Open `MASKED.hwpx` with `kordoc` and run the dry-run scan on the saved copy.

## Driving it with Bash

Use a synthetic HWPX with one reserved example-domain email address and a separate paragraph of ordinary text.

```bash
printf '%s\n' '전자우편 verification@example.com' '' '접수 상태 확인 문구입니다.' > privacy.md
run make-private "$KORDOC_NODE" "$KORDOC_CLI" generate privacy.md --plain -o private.hwpx
cp private.hwpx source-copy.hwpx
run redact-dry-run "$KORDOC_NODE" "$KORDOC_CLI" redact private.hwpx --rules email --json --dry-run -o masked.hwpx
run redact-dry-run-files bash -e -c 'cmp private.hwpx source-copy.hwpx && test ! -e masked.hwpx && ls -A'
run redact-write "$KORDOC_NODE" "$KORDOC_CLI" redact private.hwpx --rules email --json -o "$KORDOC_EVIDENCE/masked.hwpx"
run redact-source-unchanged cmp private.hwpx source-copy.hwpx
run redact-validate "$KORDOC_NODE" "$KORDOC_CLI" validate "$KORDOC_EVIDENCE/masked.hwpx"
run read-masked "$KORDOC_NODE" "$KORDOC_CLI" "$KORDOC_EVIDENCE/masked.hwpx" --no-images
run redact-rescan "$KORDOC_NODE" "$KORDOC_CLI" redact "$KORDOC_EVIDENCE/masked.hwpx" --rules email --json --dry-run

run redact-proof "$KORDOC_NODE" --input-type=module -e '
  import assert from "node:assert/strict"
  import { readFileSync } from "node:fs"
  const dir = process.env.KORDOC_EVIDENCE
  const read = step => readFileSync(`${dir}/${step}/stdout`, "utf8")
  const dry = JSON.parse(read("redact-dry-run"))
  assert.equal(dry.output, null)
  assert.ok(dry.fileHits.some(hit => hit.rule === "email"))
  const write = JSON.parse(read("redact-write"))
  assert.equal(write.output, `${dir}/masked.hwpx`)
  assert.deepEqual(write.residual, [])
  assert.deepEqual(write.unscanned, [])
  const text = read("read-masked")
  assert.doesNotMatch(text, /verification@example\.com/)
  assert.match(text, /전자우편.*●/)
  assert.match(text, /접수 상태 확인 문구입니다/)
  const rescan = JSON.parse(read("redact-rescan"))
  assert.deepEqual(rescan.fileHits, [])
  assert.deepEqual(rescan.hits, [])
  assert.deepEqual(rescan.unscanned, [])
  console.log("Dry run wrote no output. Saved HWPX contains the mask and rescans without hits.")
'
```

## Gotchas

- Exit `2` indicates residual matches or unscanned parts. Use `residual` and `unscanned` in the JSON to locate them.
- The rule-based journey uses `--rules email`. Model-based masking needs a separate fixture and local model.
- For PDF and DOCX inputs, the output contract is masked Markdown. Use a separate journey for that contract.
