# 벤치마크 상세: HWP·HWPX → Markdown (HwpForge 비교)

[벤치마크 상세 목차](../benchmarks.md)

## HWP·HWPX → Markdown — HwpForge 비교

같은 코퍼스를 [HwpForge](https://github.com/ai-screams/HwpForge) 0.16.6(`to_md`, lossy)과 kordoc 으로 변환해 **원본 HWPX XML 을 정답**으로 같은 채점기에 넣었습니다. 표는 두 출력 모두 같은 Markdown 표 파서로 격자화하고 1열 표는 뺐습니다.

- **표 점수 차이** — HwpForge 는 생성·편집 중심이고 Markdown 표가 파이프 표뿐이라 병합 칸을 못 나타냅니다.
- **1열 표를 뺀 이유** — 1열 표(1,288개)는 제목·본문 상자 43%·빈 여백 틀 28%·목록형 3% 인 꾸밈 틀이라 표/줄 글은 표현 선택이고, 그 글은 글 재현율이 채점합니다. 1열 표를 넣으면 HWPX 10,392표 kordoc 90.6%·HwpForge 36.0%, HWP 3,500표 92.8%·32.1%.
- **HWP 문서 수** — 짝 HWPX 가 배포용 암호라 정답이 없는 1건을 뺀 값입니다.
- **재현** — `bench/hwpforge-bench.py` → `node bench/compare-md-parsers.mjs <출력 폴더>`(1열 표 포함은 `--include-single-col`).

### v4.16 시점 비교 기록 (종전 HWPX XML 구조 기준, 현재 보이는 표 기준과 별도)

| | kordoc | HwpForge 0.16.6 |
| --- | ---: | ---: |
| HWPX 2,305문서 — 변환 실패 | **0** | 123 |
| HWPX — 글 재현율 (변환 성공 문서만) | **100.00%** (100.00%) | 59.23% (98.64%) |
| HWPX — 표 완전 일치 (9,123표) | **100.0%** (9,122) | 32.2% |
| HWPX — 칸 F1 | **1.000** | 0.428 |
| HWP 5.x 1,108문서 — 변환 실패 | **0** | 19 |
| HWP — 글 재현율 | **100.00%** | 86.41% |
| HWP — 표 완전 일치 (3,111표) | **100%** | 27.0% |
| HWP — 칸 F1 | **1.000** | 0.349 |
