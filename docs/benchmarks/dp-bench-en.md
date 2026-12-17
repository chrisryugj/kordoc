# Benchmark details: Upstage DP-Bench

[Benchmark details: contents](../benchmarks-en.md)

## Upstage DP-Bench

DP-Bench and the OpenDataLoader benchmark above use the same 200 PDFs, byte for byte. The baseline below uses [Upstage's official reference and evaluator](https://huggingface.co/datasets/upstage/dp-bench/tree/24702c61a2fb13325534be664653bc6e60250d13).

Thanks to 강정석 for sharing his DP-Bench evaluation and prompting this run. [Threads post](https://www.threads.com/@catlovessubakba/post/DgM5gnukkVY)

| kordoc | Setting | NID | TEDS | TEDS-S | Table detection F1 | Matched tables |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 4.25.22 (`f30697d0`) | `ocr: false` | 96.12 | 99.11 | 99.65 | 97.20 | 52 / 55 |

Scores are on a 0–100 scale. All 200 PDFs were scored with zero failures or missing predictions. TEDS and TEDS-S average matched tables. Table detection F1 accounts for missed and extra tables.

Predictions preserve kordoc's PDF block order and table cell spans. The runner normalizes coordinates by page size, following Upstage's public predictions. The reference at this revision uses pixel coordinates. The official evaluator passes both coordinate systems to its spatial filter as supplied.

### Reproduce

Run the commands from the repository root with Node.js, `uv`, and Poppler's `pdfinfo` installed. The evaluator writes `bench/out/dp-bench-kordoc.eval.json`.

```bash
dp_bench_dir=bench/out/dp-bench
dp_prediction=bench/out/dp-bench-kordoc.json

uvx --from huggingface-hub hf download upstage/dp-bench --repo-type dataset \
  --revision 24702c61a2fb13325534be664653bc6e60250d13 --local-dir "$dp_bench_dir"
npm ci
npm run build
node bench/dp-bench.mjs "$dp_bench_dir" "$dp_prediction" &&
  uv run --no-project --python 3.11 --with-requirements "$dp_bench_dir/requirements.txt" \
    python "$dp_bench_dir/evaluate.py" --ref-path "$dp_bench_dir/dataset/reference.json" \
    --pred-path "$dp_prediction" --mode all
```

