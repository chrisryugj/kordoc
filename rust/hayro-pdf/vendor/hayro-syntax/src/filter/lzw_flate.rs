// kordoc 이 고친 파일: 이 크레이트의 KORDOC-CHANGES.md
pub(crate) mod flate {
    use crate::filter::predictor;
    use crate::object::Dict;
    use crate::object::stream::DecodeFailure;
    use alloc::vec::Vec;

    /// `TooLarge` when the output would be longer than `limit` bytes. The output buffer doubles
    /// as it fills, so without a limit a small stream could take gigabytes.
    pub(crate) fn decode(
        data: &[u8],
        params: &Dict<'_>,
        limit: usize,
    ) -> Result<Vec<u8>, DecodeFailure> {
        let data = zlib_body(data).unwrap_or(data);
        // Broken encoders can refer to data before the start, which should read as zeros.
        let decoded = match inflate(data, false, limit) {
            Some(Ok(decoded)) => decoded,
            Some(Err(_)) => match inflate(data, true, limit) {
                Some(Ok(decoded) | Err(decoded)) => decoded,
                None => return Err(DecodeFailure::TooLarge),
            },
            None => return Err(DecodeFailure::TooLarge),
        };
        predictor::apply(decoded, params).ok_or(DecodeFailure::StreamDecode)
    }

    const WINDOW_SIZE: usize = 32 * 1024;

    fn zlib_body(data: &[u8]) -> Option<&[u8]> {
        let [cmf, flg, body @ ..] = data else {
            return None;
        };

        ((cmf & 0x0f) == 0x08
            && (u16::from(*cmf) << 8 | u16::from(*flg)).is_multiple_of(31)
            && (flg & 0x20) == 0)
            .then_some(body)
    }

    /// `None` when the output is longer than `limit`, otherwise the output or, on an error,
    /// what was decoded before it.
    #[cfg(feature = "unsafe")]
    fn inflate(
        mut data: &[u8],
        zero_window: bool,
        limit: usize,
    ) -> Option<Result<Vec<u8>, Vec<u8>>> {
        use zlib_rs::{Inflate, InflateFlush, Status};

        static ZEROS: [u8; WINDOW_SIZE] = [0; WINDOW_SIZE];

        // TODO: Reuse the inflater across streams instead of allocating its state for each one.
        let mut inflate = Inflate::new(false, 15);
        if zero_window {
            inflate.set_dictionary(&ZEROS).ok();
        }
        let mut out = Vec::new();
        let mut written = 0;
        let initial = data.len().clamp(512, WINDOW_SIZE);
        // One byte more than the limit tells a full buffer from a longer output.
        let cap = limit.saturating_add(1);

        loop {
            if out.len() >= cap {
                return None;
            }
            out.resize((out.len() * 2).max(initial).min(cap), 0);

            let (total_in, total_out) = (inflate.total_in(), inflate.total_out());
            let result = inflate.decompress(data, &mut out[written..], InflateFlush::Finish);
            let consumed = (inflate.total_in() - total_in) as usize;
            let produced = (inflate.total_out() - total_out) as usize;
            written += produced;
            data = data.get(consumed..).unwrap_or_default();

            match result {
                Ok(Status::Ok | Status::BufError) if consumed != 0 || produced != 0 => {}
                _ if written > limit => return None,
                Ok(_) => {
                    out.truncate(written);
                    return Some(Ok(out));
                }
                Err(_) => {
                    out.truncate(written);
                    return Some(Err(out));
                }
            }
        }
    }

    /// `None` when the output is longer than `limit`, otherwise the output or, on an error,
    /// what was decoded before it.
    #[cfg(not(feature = "unsafe"))]
    fn inflate(
        mut data: &[u8],
        zero_window: bool,
        limit: usize,
    ) -> Option<Result<Vec<u8>, Vec<u8>>> {
        use alloc::boxed::Box;
        use alloc::vec;
        use miniz_oxide::inflate::TINFLStatus;
        use miniz_oxide::inflate::core::inflate_flags::TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF;
        use miniz_oxide::inflate::core::{DecompressorOxide, decompress};

        let start = if zero_window { WINDOW_SIZE } else { 0 };
        let mut decompressor = Box::<DecompressorOxide>::default();
        let mut out = vec![0; start];
        let mut written = start;
        let initial = data.len().clamp(512, WINDOW_SIZE);
        // One byte more than the limit tells a full buffer from a longer output.
        let cap = start.saturating_add(limit).saturating_add(1);

        loop {
            if out.len() >= cap {
                return None;
            }
            out.resize((out.len() * 2).max(initial).min(cap), 0);

            let (status, consumed, produced) = decompress(
                &mut decompressor,
                data,
                &mut out,
                written,
                TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF,
            );
            written += produced;
            data = data.get(consumed..).unwrap_or_default();

            if status != TINFLStatus::HasMoreOutput {
                if written - start > limit {
                    return None;
                }

                out.truncate(written);
                out.drain(..start);

                return Some(match status {
                    TINFLStatus::Done | TINFLStatus::FailedCannotMakeProgress => Ok(out),
                    _ => Err(out),
                });
            }
        }
    }
}

pub(crate) mod lzw {
    use crate::bit_reader::BitReader;
    use crate::filter::predictor;
    use crate::object::Dict;
    use crate::object::dict::keys::EARLY_CHANGE;
    use crate::object::stream::DecodeFailure;
    use alloc::vec;
    use alloc::vec::Vec;

    /// `TooLarge` when the output would be longer than `limit` bytes (one code can expand to
    /// 4096 bytes, so a few kilobytes of codes make gigabytes).
    pub(crate) fn decode(
        data: &[u8],
        params: &Dict<'_>,
        limit: usize,
    ) -> Result<Vec<u8>, DecodeFailure> {
        let early_change = params
            .get::<u8>(EARLY_CHANGE)
            .map(|e| e != 0)
            .unwrap_or(true);
        let decoded = decode_impl(data, early_change, limit).ok_or(DecodeFailure::StreamDecode)?;

        if decoded.len() > limit {
            return Err(DecodeFailure::TooLarge);
        }

        predictor::apply(decoded, params).ok_or(DecodeFailure::StreamDecode)
    }

    const CLEAR_TABLE: usize = 256;
    const EOD: usize = 257;
    const MAX_ENTRIES: usize = 4096;
    const INITIAL_SIZE: u16 = 258;

    /// Stops as soon as the output is longer than `limit` (the caller checks the length).
    fn decode_impl(data: &[u8], early_change: bool, limit: usize) -> Option<Vec<u8>> {
        let mut table = Table::new(early_change);
        let mut bit_size = table.code_length();
        let mut reader = BitReader::new(data);
        let mut decoded = vec![];
        let mut prev = None;

        loop {
            if decoded.len() > limit {
                return Some(decoded);
            }

            let next = match reader.read(bit_size) {
                Some(code) => code as usize,
                None => {
                    return Some(decoded);
                }
            };

            match next {
                CLEAR_TABLE => {
                    table.clear();
                    prev = None;
                    bit_size = table.code_length();
                }
                EOD => return Some(decoded),
                new => {
                    if new > table.size() {
                        return None;
                    }

                    if new < table.size() {
                        let entry = table.get(new)?;
                        let first_byte = entry[0];
                        decoded.extend_from_slice(entry);

                        if let Some(prev_code) = prev {
                            table.register(prev_code, first_byte);
                        }
                    } else if new == table.size() && prev.is_some() {
                        let prev_code = prev.unwrap();
                        let prev_entry = table.get(prev_code)?;
                        let first_byte = prev_entry[0];

                        let new_entry = table.register(prev_code, first_byte)?;
                        decoded.extend_from_slice(new_entry);
                    } else {
                        return None;
                    }

                    bit_size = table.code_length();
                    prev = Some(new);
                }
            }
        }
    }

    struct Table {
        early_change: bool,
        entries: Vec<Option<Vec<u8>>>,
    }

    impl Table {
        fn new(early_change: bool) -> Self {
            let mut entries: Vec<_> = (0..=255).map(|b| Some(vec![b])).collect();

            entries.push(None);
            entries.push(None);

            Self {
                early_change,
                entries,
            }
        }

        fn push(&mut self, entry: Vec<u8>) -> Option<&[u8]> {
            if self.entries.len() >= MAX_ENTRIES {
                None
            } else {
                self.entries.push(Some(entry));
                self.entries.last()?.as_ref().map(|v| &**v)
            }
        }

        fn register(&mut self, prev: usize, new_byte: u8) -> Option<&[u8]> {
            let prev_entry = self.get(prev)?;

            let mut new_entry = Vec::with_capacity(prev_entry.len() + 1);
            new_entry.extend(prev_entry);
            new_entry.push(new_byte);
            self.push(new_entry)
        }

        fn get(&self, index: usize) -> Option<&[u8]> {
            self.entries.get(index)?.as_ref().map(|v| &**v)
        }

        fn clear(&mut self) {
            self.entries.truncate(INITIAL_SIZE as usize);
        }

        fn size(&self) -> usize {
            self.entries.len()
        }

        fn code_length(&self) -> u8 {
            const TEN: usize = 512;
            const ELEVEN: usize = 1024;
            const TWELVE: usize = 2048;

            let adjusted = self.entries.len() + (if self.early_change { 1 } else { 0 });

            if adjusted >= TWELVE {
                12
            } else if adjusted >= ELEVEN {
                11
            } else if adjusted >= TEN {
                10
            } else {
                9
            }
        }
    }
}

#[cfg(test)]
#[rustfmt::skip]
mod tests {
    use crate::filter::lzw_flate::{flate, lzw};
    use crate::object::Dict;
    use crate::object::stream::DecodeFailure;

    #[test]
    fn decode_lzw() {
        let input = [0x80, 0x0B, 0x60, 0x50, 0x22, 0x0C, 0x0C, 0x85, 0x01];
        let decoded = lzw::decode(&input, &Dict::default(), usize::MAX).unwrap();

        assert_eq!(decoded, vec![45, 45, 45, 45, 45, 65, 45, 45, 45, 66]);
        assert_eq!(lzw::decode(&input, &Dict::default(), 10).unwrap().len(), 10);
        assert!(matches!(lzw::decode(&input, &Dict::default(), 9), Err(DecodeFailure::TooLarge)));
    }

    #[test]
    fn flate_output_limit() {
        // 100,000 zeros, raw deflate.
        let input = miniz_oxide::deflate::compress_to_vec(&[0; 100_000], 6);
        assert_eq!(flate::decode(&input, &Dict::default(), 100_000).unwrap().len(), 100_000);
        assert!(matches!(flate::decode(&input, &Dict::default(), 99_999), Err(DecodeFailure::TooLarge)));
        assert!(matches!(flate::decode(&input, &Dict::default(), 1_000), Err(DecodeFailure::TooLarge)));
    }

    #[test]
    fn decode_flate_zlib() {
        let input = [
            0x78, 0x9c, 0xf3, 0x48, 0xcd, 0xc9, 0xc9, 0x7, 0x0, 0x5, 0x8c, 0x1, 0xf5,
        ];

        let decoded = flate::decode(&input, &Dict::default(), usize::MAX).unwrap();
        assert_eq!(decoded, b"Hello");
    }

    #[test]
    fn decode_flate() {
        let input = [0xf3, 0x48, 0xcd, 0xc9, 0xc9, 0x7, 0x0];

        let decoded = flate::decode(&input, &Dict::default(), usize::MAX).unwrap();
        assert_eq!(decoded, b"Hello");
    }
}
