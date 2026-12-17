# 벤치마크 상세: Upstage DP-Bench

[벤치마크 상세 목차](../benchmarks.md)

## Upstage DP-Bench

DP-Bench와 위 OpenDataLoader 벤치는 바이트가 같은 PDF 200개를 사용합니다. 아래 점수는 [Upstage 공식 정답과 채점기](https://huggingface.co/datasets/upstage/dp-bench/tree/24702c61a2fb13325534be664653bc6e60250d13)로 계산했습니다.

DP-Bench 평가 결과를 공유해 이번 측정의 계기를 준 강정석 님께 감사합니다. [Threads 게시물](https://www.threads.com/@catlovessubakba/post/DgM5gnukkVY)

| kordoc | 설정 | NID | TEDS | TEDS-S | 표 검출 F1 | 매칭 표 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 4.25.22 (`f30697d0`) | `ocr: false` | 96.12 | 99.11 | 99.65 | 97.20 | 52 / 55 |

점수는 100점 척도입니다. PDF 200개를 모두 채점했고 실패와 누락은 0건입니다. TEDS와 TEDS-S는 매칭된 표의 평균이며, 표 검출 F1은 누락과 오탐을 반영합니다.

예측 파일은 kordoc의 PDF 블록 순서와 표의 행·열 병합을 보존합니다. 좌표는 Upstage의 공개 예측 파일처럼 쪽 크기로 정규화합니다. 이 리비전의 정답은 픽셀 좌표를 쓰며, 공식 채점기는 두 좌표계를 변환하지 않고 영역 필터에 전달합니다.

### 재현

저장소 루트에서 Node.js, `uv`, Poppler의 `pdfinfo`를 사용합니다. 결과 JSON은 `bench/out/dp-bench-kordoc.eval.json`에 저장됩니다.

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

