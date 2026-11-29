# kordoc verification map

Use [Launch and Doctor](../SKILL.md) before running a recipe. Start each feature in a fresh run. The recipes use tracked fixtures and synthetic text. The [CLI and MCP reference](../../../../docs/usage.md) covers additional paths such as render, charts, OCR, and agency packs.

Use the named evidence steps to identify which public entry point ran. A feature passes when its commands and observable checks pass. When a prerequisite is missing, record the attempted journey and the missing prerequisite.

## Features

- [Parse documents](parse.md) covers CLI stdout, saved Markdown, JSON, parallel conversion, the JavaScript package, and MCP.
- [Create documents](create.md) covers a report preset, a built-in form, and reopening both output files.
- [Edit and convert documents](edit-convert.md) covers a round-trip patch, a document comparison, and HWP to HWPX conversion.
- [Redact documents](redact.md) covers discovery without writing, masking, and a rescan of the saved HWPX.
- [Parse over HTTP](http-parse.md) covers synchronous parsing, queued jobs, and idempotency.
