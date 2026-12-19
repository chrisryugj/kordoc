// kordoc 이 고친 파일: 이 크레이트의 KORDOC-CHANGES.md
use crate::object::stream::DecodeFailure;
use crate::reader::Reader;
use alloc::vec;
use alloc::vec::Vec;

/// `TooLarge` when the output would be longer than `limit` bytes (a run expands 2 bytes to 128).
pub(crate) fn decode(data: &[u8], limit: usize) -> Result<Vec<u8>, DecodeFailure> {
    let decoded = decode_runs(data, limit).ok_or(DecodeFailure::StreamDecode)?;

    if decoded.len() > limit {
        return Err(DecodeFailure::TooLarge);
    }

    Ok(decoded)
}

fn decode_runs(data: &[u8], limit: usize) -> Option<Vec<u8>> {
    let mut reader = Reader::new(data);
    let mut decoded = vec![];

    // Each run adds at most 128 bytes.
    while decoded.len() <= limit {
        let length = reader.read_byte()?;

        match length {
            128 => break,
            0..=127 => {
                // PDFBOX-3990, just abort early if stream is invalid.
                let Some(bytes) = reader.read_bytes(length as usize + 1) else {
                    break;
                };

                decoded.extend(bytes);
            }
            _ => {
                let length = 257 - length as usize;
                let byte = reader.read_byte()?;
                decoded.reserve(length);
                decoded.resize(decoded.len() + length, byte);
            }
        }
    }

    Some(decoded)
}

#[cfg(test)]
mod tests {
    use crate::filter::run_length::decode;

    #[test]
    fn run_length() {
        let input = vec![4, 10, 11, 12, 13, 14, 253, 3, 128];
        assert_eq!(
            decode(&input, usize::MAX).unwrap(),
            vec![10, 11, 12, 13, 14, 3, 3, 3, 3]
        );
        assert_eq!(decode(&input, 9).unwrap().len(), 9);
        assert!(decode(&input, 8).is_err());
        assert_eq!(
            decode(&input, usize::MAX).unwrap(),
            vec![10, 11, 12, 13, 14, 3, 3, 3, 3]
        );
    }

    #[test]
    fn consecutive_maximum_runs() {
        let output = decode(&[129, 3, 129, 4, 128], usize::MAX).unwrap();
        assert_eq!(output, [[3; 128], [4; 128]].concat());
    }
}
