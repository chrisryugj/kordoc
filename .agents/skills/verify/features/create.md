# Create documents

Generate a public-sector report from Markdown or fill a built-in HWPX form, then reopen the saved document.

## Sub-features

- `generate-report` creates an HWPX report with the `보고서` preset.
- `fill-form` discovers the built-in form fields and writes the supplied values.
- `validate` checks the HWPX structure. Parsing the saved files checks their text.

## How to get to it (user POV)

- Run `kordoc generate FILE.md --preset 보고서 -o REPORT.hwpx`.
- Run `kordoc fill --template gian --dry-run` to list fields. Run `kordoc fill --template gian -j VALUES.json -o DRAFT.hwpx` to write the form.
- Run `kordoc validate OUTPUT.hwpx` and `kordoc OUTPUT.hwpx` to reopen an output.

## Driving it with Bash

Use an empty scratch directory. Seed a report and two values for the built-in `gian` form.

```bash
cat > report.md <<'EOF'
# 기록 이관 보고서

> 보존 대상 기록의 이관 일정을 확인하고자 함

## 추진배경

기록 12건의 보존 기간을 확인함.

## 추진개요

확인한 기록을 보존 서고로 이관함.

## 추진일정

12월 중 이관 목록을 확정함.
EOF
printf '%s\n' '{"제목":"기록 이관 안내","본문":"이관 목록을 제출해 주시기 바랍니다."}' > values.json
cp report.md values.json "$KORDOC_EVIDENCE/"

run generate-report "$KORDOC_NODE" "$KORDOC_CLI" generate report.md --preset 보고서 -o "$KORDOC_EVIDENCE/report.hwpx"
run list-form-fields "$KORDOC_NODE" "$KORDOC_CLI" fill --template gian --dry-run -o draft.hwpx
run dry-run-file-check bash -e -c 'test ! -e draft.hwpx && ls -A'
run fill-form "$KORDOC_NODE" "$KORDOC_CLI" fill --template gian -j values.json -o "$KORDOC_EVIDENCE/draft.hwpx"
run validate-report "$KORDOC_NODE" "$KORDOC_CLI" validate "$KORDOC_EVIDENCE/report.hwpx"
run validate-draft "$KORDOC_NODE" "$KORDOC_CLI" validate "$KORDOC_EVIDENCE/draft.hwpx"
run read-report "$KORDOC_NODE" "$KORDOC_CLI" "$KORDOC_EVIDENCE/report.hwpx" --no-images
run read-draft "$KORDOC_NODE" "$KORDOC_CLI" "$KORDOC_EVIDENCE/draft.hwpx" --no-images
run create-proof bash -e -c '
  rg -F "기록 이관 보고서" "$KORDOC_EVIDENCE/read-report/stdout"
  rg -F "기록 12건의 보존 기간을 확인함" "$KORDOC_EVIDENCE/read-report/stdout"
  rg -F "\"name\": \"제목\"" "$KORDOC_EVIDENCE/list-form-fields/stdout"
  rg -F "기록 이관 안내" "$KORDOC_EVIDENCE/read-draft/stdout"
  rg -F "이관 목록을 제출해 주시기 바랍니다" "$KORDOC_EVIDENCE/read-draft/stdout"
'
```

## Gotchas

- `validate` checks HWPX structure. The readback checks that the requested content was written. Use `render` or the layout checks in `AGENTS.md` if the change affects layout.
- A gated report can fail on document content. For `generate --gate`, keep the rejection output and check that the requested file stays absent.
- HWP output needs `@rhwp/core`. This journey checks HWPX.
