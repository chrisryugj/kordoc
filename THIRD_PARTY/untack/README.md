# Untack WASI reader

The files under `src/cell/untack/` use [Untack v0.1.10](https://github.com/LimePencil/untack/releases/tag/v0.1.10)
at commit `380b7d5e719fe1cf1a7c3f5c86f7452e88541a47`.
The binary reader supports Cell8, OLE and raw BIFF workbooks. It provides
Markdown, full workbook and compact spreadsheet exports. Kordoc selects
this reader for native Cell8 input. Its own XLSX parser handles OOXML.

The JavaScript loaders and license texts match the
[WASI release archive](https://github.com/LimePencil/untack/releases/download/v0.1.10/untack-v0.1.10-wasm32-wasip1.tar.gz).
The binary reader is built separately from the same tag. The license directories
follow the binary reader's Cargo dependency tree. Line endings and trailing
whitespace in the license texts are normalized.

## Rebuild

In the Untack checkout at the commit above, use the pinned Rust toolchain
with the `wasm32-wasip1` target and Node.js 22.22.1.

```sh
python3 scripts/build_wasm.py --reader binary --brotli
cargo tree --locked -p untack-wasm --features binary-reader --target wasm32-wasip1 --prefix none --edges normal,no-proc-macro --format '{p}'
```

Copy `untack_binary.wasm.br` from
`${CARGO_TARGET_DIR:-target}/wasm32-wasip1/release/` and the two JavaScript
modules from `crates/untack-wasm/` into `src/cell/untack/`.
The loader prefers the raw reactor when both files exist.

| File | SHA-256 |
| --- | --- |
| `spreadsheet.mjs` | `b465be7e981de3c54251f39d6f245545e90f9a88313321d5deaadfb6e4b77910` |
| `untack.mjs` | `dfb60f0a1897c4190b75bade7c40ac1013147606b9ed36f872bc70f52b83861b` |
| `untack_binary.wasm.br` | `2de291cbac84d4d4b6747f1aa3fb65de5d8146c8a288ba41fe55d2c964145fc8` |
| Uncompressed reactor | `06a2695facc9721415bc7a5079299b42f84c9bbb4257b3a0b9ab77208cedaf22` |
