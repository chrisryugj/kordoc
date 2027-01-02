# Offline (air-gapped) deployment guide

How to bring kordoc into a network with no internet access, install it and run it there, with the evidence that security reviews
usually ask for. Applies to **4.15.0 and later**. The Korean guide ([offline-deployment.md](offline-deployment.md)) is the reference.

## 1. Summary

| Item | kordoc |
|------|--------|
| Always-on outbound traffic | None — parsing, generation and conversion all run locally |
| Conditional outbound traffic | One-time OCR model download, `watch --webhook` (both opt-in) |
| Blocking outbound traffic | `KORDOC_OFFLINE=1` — blocked before a request is sent |
| Limiting file access | `KORDOC_ROOT=<dir>` — MCP reads and writes stay under that directory |
| Accounts and API keys | None (no authentication of any kind) |
| Telemetry and usage statistics | kordoc sends none; ONNX POSIX telemetry is disabled before the engine initializes |
| Installation | Offline tarball (no npm registry needed) |

## 2. Build the transfer bundle (on a PC with internet)

The bundle contains native modules, so build it on **the same OS and CPU as the target**.
The platform is part of the bundle file name (`kordoc-offline-4.7.2-linux-x64.tar.gz`).

```bash
git clone https://github.com/chrisryugj/kordoc.git && cd kordoc
npm ci && npm run build

# Default (parser only, small)
node scripts/pack-offline.mjs

# Include the OCR engine and models
node scripts/pack-offline.mjs --with-ocr --with-models
```

`--with-models` copies the models from the local cache after verifying their SHA-256. If the cache is empty, download them
first with `kordoc check-ocr-models` / `kordoc check-formula-models`.

The output goes to `dist-offline/`, and the archive includes an `INSTALL.md`.

## 3. Install (on the internal PC)

```bash
tar -xzf kordoc-offline-<version>-<platform>.tar.gz
cd kordoc-offline-<version>-<platform>
node node_modules/kordoc/dist/cli.js --version
```

This makes no npm registry requests. If you brought the models in separately:

```bash
node node_modules/kordoc/dist/cli.js models --import ./models   # includes SHA-256 verification
node node_modules/kordoc/dist/cli.js models --status
```

The optional models are not in the `models` / `--with-models` bundle: server det (`ocrDet: "server"`, 88 MB), v6 medium det
(`ocrDet: "medium"`, 62 MB), and the handwriting rec v1.2 (`ocrRec: "handwriting"`, 15 MB + 0.1 MB dictionary) and v1.0 (15 MB —
the default setting downloads it and re-reads when it meets handwriting). If they cannot be downloaded inside the network, the default
setting keeps the regular rec result (`ocrRec: "printed"` turns this off entirely), and `ocrRec: "handwriting"` fails with a
missing-model error. To use them inside the network, either bring the same files into the model cache as `ppocr/det_server.onnx`,
`ppocr/det_v6_medium.onnx`, `ppocr/rec_korean_hw_v1.2.onnx`, `ppocr/rec_korean_hw_v1.2.yml` (the v1.2 dictionary) and
`ppocr/rec_korean_hw.onnx` (v1.0) (the engine verifies their SHA-256), or pass local files as `{path, sha256}` to `ocrDet`, `ocrRec`
and `ocrRecDict` — local files are not copied into the cache; they are read and checked at that path.

The name and address model for personal-data redaction (`redact --model`, MCP `use_model`, schift-ko-pii-ax-v1) is not in the
`models` / `--with-models` bundle either. To use it inside the network, turn it on once on a PC with internet, then bring
`schift-pii/tokenizer.json` and `schift-pii/pii_int8.onnx` (151 MB; with `--model q4`, `schift-pii/pii_q4b128.onnx`, 81 MB) into the
same place in the internal PC's model cache (their SHA-256 is verified). Without them, `--model` fails with a missing-model error;
redaction without `--model` is not affected. The model has its own terms of use (Schift License): read the `redact --model` notes in
the [usage guide](usage-en.md) before using it in an institution's work.

## 4. Restricted mode in operation

We recommend **pinning both variables** in the system environment or the service definition.

```bash
export KORDOC_OFFLINE=1
export KORDOC_ROOT=/srv/kordoc/work
```

| Variable | Effect | On violation |
|------|------|--------------|
| `KORDOC_OFFLINE` | Blocks every outbound attempt (model downloads, webhooks and so on) before it is made | Throws, with instructions for sideloading |
| `KORDOC_ROOT` | Confines the MCP server's file reads and writes to that directory | Throws `KORDOC_ROOT 밖의 경로입니다` (path outside `KORDOC_ROOT`) |
| `KORDOC_NO_HANCOM` | When `1`, kordoc does not launch Hancom Office Hangul through automation (COM) on Windows, even for DRM HWPX or distribution HWP files. `to-hwpx --engine auto` does not choose Hangul either, and `--engine hancom` fails with an error that names this setting | Ends with the DRM / distribution-document message (same as `hancomFallback: false` in the library) |

On Windows, without that variable, kordoc reads DRM HWPX and distribution HWP files by launching Hangul in a hidden window through
`%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` (full path) and collecting the text page by page (up to 2 minutes,
asynchronous). Servers and wrapping apps that must not open a Hangul window or process should pin this variable.
Pass a CLI document password through the `KORDOC_PASSWORD` environment variable instead of `--password` so it does not appear in the
process list.

`KORDOC_ROOT` is checked against the real path with symbolic links resolved (realpath), so a link cannot escape it, and a sibling
directory (`/srv/kordoc/work-old`) does not pass either.

The MCP server writes one line to stderr at startup with the restrictions in effect (the label `제한 모드` means "restricted mode"):

```
[kordoc-mcp] 제한 모드: offline, root=/srv/kordoc/work
```

When you run `kordoc setup` in offline mode, the MCP registration uses the absolute path of the installed `dist/mcp.js` instead of
`npx`, and both variables are written into the `env` of the configuration file.

The parsing workers of `kordoc serve` run with `KORDOC_OFFLINE=1` and `KORDOC_NO_HANCOM=1`. To use OCR, bring the models into the
model cache of the account that runs the server first. HTTP requests process uploaded files, and the job storage location is set with
`--data-dir` when the server starts. [HTTP API](usage-en.md#http-api)

## 5. Complete list of outbound traffic

There are only three places in the source that call `fetch`, and only the first two leave the machine.

| # | Location | Destination | When | Blocked by |
|---|------|--------|-----------|------|
| 1 | `src/pdf/formula/models.ts` | `huggingface.co` | OCR / formula features or `redact --model` with no cached model (first time only) | `KORDOC_OFFLINE=1` |
| 2 | `src/watch.ts` | URL set by the operator | Only when `kordoc watch --webhook <url>` is given | `KORDOC_OFFLINE=1` |
| 3 | `src/pdf/hayro.ts` | A file inside the package (`hayro-pdf.wasm`, same origin as the bundle) | When reading a PDF in a browser. Node reads it as a file and does not call `fetch` | Not outbound |

Verification (reproducible):

```bash
grep -rnE '\bfetch\(' src --include='*.ts'          # 3 in the source
grep -rn 'await fetch(' dist/*.js dist/*.cjs        # in the build output (ESM/CJS duplicates included)
```

The Chromium page used for print and rendered PDF output disables JavaScript in `launchLockedPage` and blocks every request except
`data:` and `about:`. This applies regardless of `KORDOC_OFFLINE`, so external images, CSS and fonts referenced by a document are not
fetched either.

Since 4.18.4, the native OCR and formula engines (and the name and address model of `redact --model`) set `ORT_DISABLE_TELEMETRY=1`
before dynamically loading ONNX Runtime and Transformers. With this value, the POSIX implementation of ONNX Runtime 1.29 skips
creating the statistics uploader, events and the persistent device identifier. This also prevents a crash in which the statistics
thread uses an already-freed mutex during process exit. It does not apply retroactively to a runtime that another library created
before kordoc initialized it. Nor does it apply when kordoc is called inside a `worker_threads` worker: `process.env` there is a copy,
so the value never reaches the native environment. In that case start the process with `ORT_DISABLE_TELEMETRY=1`, or open the worker
with `new Worker(file, { env: SHARE_ENV })`. Windows ETW is not controlled by this environment variable, so check the operating system's tracing
policy separately.
Sources: [ONNX Runtime 1.29 setting](https://github.com/microsoft/onnxruntime/blob/v1.29.0/onnxruntime/core/platform/telemetry_environment.h),
[POSIX initialization](https://github.com/microsoft/onnxruntime/blob/v1.29.0/onnxruntime/core/platform/posix/telemetry.cc).

Both outbound paths go through `assertNetworkAllowed()` (`src/shared/offline.ts`) first. Any new network path is required to go
through this function, so there is a single point to audit.

Webhooks always have SSRF protection, regardless of `KORDOC_OFFLINE` — only http and https are allowed; private ranges, loopback,
link-local and cloud metadata addresses are blocked twice, by string checks and by re-checking the DNS result; and redirects are
refused. In other words, a webhook cannot be sent to an internal address in the first place.

## 6. Data flow

Input documents are processed only in process memory, and results are written only to standard output or to the output path the user
gives. There is no path that sends source documents or parse results out (the table in section 5 is complete).

The only temporary files are the `.part` files of model downloads, created only inside the cache directory
(`~/.cache/kordoc/models/`, configurable with `KORDOC_MODEL_CACHE`). The temporary file of an interrupted model download records its
host and process scope and its PID. When a model check or download runs again, it deletes only files in the same scope whose owning
process can be confirmed to have exited. The same cleanup runs on the path that reuses an already verified model. Files whose PID is
still running, whose PID cannot be checked because of permissions, or that belong to another host or process scope are kept, and no
file is deleted just because it is old. On Linux the scope also includes the kernel boot ID and the PID namespace. Other operating
systems use the host name and the system PID space, so do not share a model cache between machines with the same host name.

Older UUID-only `.part` files and files from a previous boot or namespace cannot be proven to belong to anyone, so they are not
deleted automatically. Clean them up by hand after confirming that every download sharing the cache has finished.
On normal error paths (streaming, checksum or publishing errors), the download's temporary file is removed immediately.

The Java and Python SDKs (`sdk/java`, `sdk/python`) create two more kinds of files on the SDK side.
`parseBytes` / `parse_bytes` write the received bytes to a file in the SDK temporary directory (by default `kordoc-sdk-*` under the
system temporary folder; setting `tempDir` / `temp_dir`), parse it, and delete it when the request ends, whether it succeeded, failed
or was cancelled. The directory itself is deleted when the client is closed.
Image file transport (`transport.images: "files"` in `parse-worker --protocol 2`) creates a per-request directory under the directory
the caller gives and writes the image bytes there. These files belong to the caller, so neither the worker nor the SDK deletes them;
only the directory of a request whose response could not be sent is deleted. If the worker is killed before responding (an SDK
timeout, cancellation or close), that request's `kordoc-<id>-*` directory may remain; the caller cleans it up.
To use the engine from an SDK, point the SDK's `cli` setting at `node_modules/kordoc/dist/cli.js` inside the bundle and put
`KORDOC_OFFLINE=1` in the worker's environment.

## 7. Dependencies

There are five required runtime dependencies (`@modelcontextprotocol/sdk`, `commander`, `jszip`, `markdown-it`, `zod`). `commander` is loaded by the CLI (`dist/cli.js`).
`cfb` is also declared in `dependencies`, but it is inlined into the bundle at build time, so the published build has no module
reference to it. The XML parser (quick-xml) is built to wasm and shipped in the build, so nothing extra is installed. OCR, PDF and
print features are split into optional dependencies, so they need not be installed if you do not use them
(the `pack-offline.mjs` default leaves them out).

For license notices see [`NOTICE`](../NOTICE) and [`THIRD_PARTY/`](../THIRD_PARTY).
`npm audit --omit=dev` reports zero known vulnerabilities.

## 8. Review checklist

- [ ] Was the transfer bundle built on the same OS and CPU as the target?
- [ ] Is `KORDOC_OFFLINE=1` pinned as a system environment variable?
- [ ] Is `KORDOC_ROOT` pinned to the working directory (when using MCP)?
- [ ] If models were brought in, does `models --status` show `verified: true` for every entry?
- [ ] Does the MCP server's startup log show the `제한 모드:` (restricted mode) line?
- [ ] Has network monitoring confirmed that there are no outbound connections while documents are processed?
