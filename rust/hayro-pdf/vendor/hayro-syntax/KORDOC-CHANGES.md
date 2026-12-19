# hayro-syntax 사본 (kordoc 수정본)

원본: https://github.com/LaurenzV/hayro 커밋 078e44a6092b30badee085d42398eeb3709c14c2 의 `hayro-syntax` (0.10.0).
라이선스: Apache-2.0 OR MIT (원본 그대로, 전문은 이 폴더의 LICENSE-APACHE·LICENSE-MIT). kordoc 은 Apache-2.0 을 고른다.
`rust/hayro-pdf/Cargo.toml` 의 `[patch]` 가 이 사본을 쓰게 한다. 나머지 hayro 크레이트는 같은 커밋의 원본을 그대로 쓴다.

kordoc 이 고친 파일(파일 첫 줄에 고친 사실을 적었다)과 이유:

| 파일 | 고친 것 |
|------|---------|
| `src/content/mod.rs` | 피연산자 수가 틀린 경로 연산자(`0 0 m 1 l S`)에서 내용 스트림 해석을 끝내지 않고 그 연산자만 건너뛴다. 읽을 수 없는 피연산자·연산자에서 멈췄는지 알린다(`stopped_early`) |
| `src/object/number.rs` | 지수 표기 수(`1e4`, `-1.5E-3`)를 수로 읽는다. 배열 안 `-1e30` 이 내용 스트림 해석을 끝내던 것 |
| `src/object/mod.rs`, `src/object/dict.rs`, `src/object/array.rs` | 512단 넘게 겹친 값은 되부르지 않고 괄호를 세어 건너뛴다(그 값을 담은 객체째 못 읽던 것). 객체를 끝내는 낱말에서는 멈춘다 |
| `src/xref.rs` | 복구 훑기가 읽기에 실패한 사전 안으로 16단 넘게 들어간 `<<` 는 읽어 보지 않는다(닫히지 않은 사전이 길게 이어지면 제곱 시간) |
| `src/object/stream.rs`, `src/filter/mod.rs`, `src/filter/lzw_flate.rs`, `src/filter/run_length.rs`, `src/page.rs`, `src/data.rs` | 필터마다 풀린 크기 상한(그림이 아니면 64MB, 그림은 그 크기만큼 512MB 까지)과 쪽 내용 스트림을 이은 크기 상한. 상한을 넘은 스트림은 문서 안에서 다시 풀지 않고, 넘은 횟수를 집계한다(`decode_limit_hits`) |
| `Cargo.toml` | 작업 공간 설정을 풀어 적었다(의존성 판·기능은 원본과 같다) |

업스트림에 낼 패치는 이 사본과 원본의 차이에서 첫 줄 표시를 뺀 것이다.
위 패치는 078e44a6 에 아직 없다(2026-12-19 대조). 그 커밋의 인라인 그림 끝 판정은 내용 연산자를 해석하지 않으므로,
61f50b42 때 그 판정에만 남겨 둔 "잘못된 경로 연산자에서 멈춤"(`strict_paths`)은 없앴다.
