pub const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_IMAGE_DIMENSION: u32 = 8_192;

const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
const CLEAN_JFIF_APP0: [u8; 18] = [
    0xFF, 0xE0, 0x00, 0x10,
    b'J', b'F', b'I', b'F', 0x00,
    0x01, 0x01, 0x00,
    0x00, 0x01, 0x00, 0x01,
    0x00, 0x00,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageFormat {
    Png,
    Jpeg,
    Webp,
}

impl ImageFormat {
    pub fn from_content_type(raw: &str) -> Option<Self> {
        let essence = raw.split(';').next()?.trim().to_ascii_lowercase();
        match essence.as_str() {
            "image/png" => Some(ImageFormat::Png),
            "image/jpeg" => Some(ImageFormat::Jpeg),
            "image/webp" => Some(ImageFormat::Webp),
            _ => None,
        }
    }

    pub const fn mime(self) -> &'static str {
        match self {
            ImageFormat::Png => "image/png",
            ImageFormat::Jpeg => "image/jpeg",
            ImageFormat::Webp => "image/webp",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct SanitizedImage {
    pub format: ImageFormat,
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageError {
    TooLarge,
    Invalid(&'static str),
}

pub fn sanitize_image(format: ImageFormat, raw: &[u8]) -> Result<SanitizedImage, ImageError> {
    if raw.is_empty() {
        return Err(ImageError::Invalid("이미지 본문이 비어 있습니다"));
    }
    if raw.len() > MAX_IMAGE_BYTES {
        return Err(ImageError::TooLarge);
    }
    match format {
        ImageFormat::Png => strip_png(raw),
        ImageFormat::Jpeg => strip_jpeg(raw),
        ImageFormat::Webp => strip_webp(raw),
    }
}

fn check_dimensions(width: u32, height: u32) -> Result<(), ImageError> {
    if !(1..=MAX_IMAGE_DIMENSION).contains(&width) || !(1..=MAX_IMAGE_DIMENSION).contains(&height) {
        return Err(ImageError::Invalid("이미지 크기는 1px 이상 8192px 이하여야 합니다"));
    }
    Ok(())
}

fn strip_png(raw: &[u8]) -> Result<SanitizedImage, ImageError> {
    if raw.len() < PNG_SIGNATURE.len() || raw[..8] != PNG_SIGNATURE {
        return Err(ImageError::Invalid("PNG 서명이 맞지 않습니다"));
    }
    let mut out = Vec::with_capacity(raw.len());
    out.extend_from_slice(&PNG_SIGNATURE);

    let mut pos = 8usize;
    let mut dimensions: Option<(u32, u32)> = None;
    let mut has_idat = false;
    let mut has_iend = false;

    while pos < raw.len() {
        if raw.len() - pos < 12 {
            return Err(ImageError::Invalid("PNG 청크 헤더가 잘려 있습니다"));
        }
        let data_len = u32::from_be_bytes([raw[pos], raw[pos + 1], raw[pos + 2], raw[pos + 3]]) as usize;
        let chunk_type = &raw[pos + 4..pos + 8];
        let total = data_len.checked_add(12).ok_or(ImageError::Invalid("PNG 청크 크기가 잘못되었습니다"))?;
        let chunk_end = pos.checked_add(total).ok_or(ImageError::Invalid("PNG 청크 경계가 잘못되었습니다"))?;
        if chunk_end > raw.len() {
            return Err(ImageError::Invalid("PNG 청크 데이터가 잘려 있습니다"));
        }
        let data = &raw[pos + 8..pos + 8 + data_len];

        if dimensions.is_none() {
            if chunk_type != b"IHDR" || data_len != 13 {
                return Err(ImageError::Invalid("PNG 첫 청크는 올바른 IHDR이어야 합니다"));
            }
            let width = u32::from_be_bytes([data[0], data[1], data[2], data[3]]);
            let height = u32::from_be_bytes([data[4], data[5], data[6], data[7]]);
            check_dimensions(width, height)?;
            dimensions = Some((width, height));
            out.extend_from_slice(&raw[pos..chunk_end]);
        } else {
            match chunk_type {
                b"PLTE" | b"tRNS" => out.extend_from_slice(&raw[pos..chunk_end]),
                b"IDAT" => {
                    has_idat = true;
                    out.extend_from_slice(&raw[pos..chunk_end]);
                }
                b"IEND" => {
                    if data_len != 0 {
                        return Err(ImageError::Invalid("PNG IEND 청크 길이는 0이어야 합니다"));
                    }
                    out.extend_from_slice(&raw[pos..chunk_end]);
                    has_iend = true;
                    break;
                }
                _ => {}
            }
        }
        pos = chunk_end;
    }

    let Some((width, height)) = dimensions else {
        return Err(ImageError::Invalid("PNG IHDR 청크가 없습니다"));
    };
    if !has_idat || !has_iend {
        return Err(ImageError::Invalid("PNG 구조가 완전하지 않습니다"));
    }
    Ok(SanitizedImage { format: ImageFormat::Png, bytes: out, width, height })
}

fn is_sof_marker(marker: u8) -> bool {
    matches!(marker, 0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF)
}

fn strip_jpeg(raw: &[u8]) -> Result<SanitizedImage, ImageError> {
    if raw.len() < 4 || raw[0] != 0xFF || raw[1] != 0xD8 {
        return Err(ImageError::Invalid("JPEG 시작 마커가 맞지 않습니다"));
    }
    let mut out = Vec::with_capacity(raw.len() + CLEAN_JFIF_APP0.len());
    out.extend_from_slice(&[0xFF, 0xD8]);
    out.extend_from_slice(&CLEAN_JFIF_APP0);

    let mut pos = 2usize;
    let mut dimensions: Option<(u32, u32)> = None;
    let mut has_sos = false;
    let mut has_eoi = false;

    while pos < raw.len() {
        if raw[pos] != 0xFF {
            return Err(ImageError::Invalid("JPEG 마커 정렬이 맞지 않습니다"));
        }
        while pos < raw.len() && raw[pos] == 0xFF {
            pos += 1;
        }
        if pos >= raw.len() {
            return Err(ImageError::Invalid("JPEG 마커가 끝에서 잘렸습니다"));
        }
        let marker = raw[pos];
        pos += 1;

        if marker == 0xD9 {
            out.extend_from_slice(&[0xFF, 0xD9]);
            has_eoi = true;
            break;
        }
        if marker == 0x00 || marker == 0xD8 {
            return Err(ImageError::Invalid("잘못된 JPEG 마커입니다"));
        }
        if marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if raw.len() - pos < 2 {
            return Err(ImageError::Invalid("JPEG 세그먼트 길이가 잘려 있습니다"));
        }
        let seg_len = u16::from_be_bytes([raw[pos], raw[pos + 1]]) as usize;
        if seg_len < 2 || raw.len() - pos < seg_len {
            return Err(ImageError::Invalid("JPEG 세그먼트 길이가 범위를 벗어났습니다"));
        }
        let seg = &raw[pos..pos + seg_len];
        pos += seg_len;

        if (0xE0..=0xEF).contains(&marker) || marker == 0xFE {
            continue;
        }
        if is_sof_marker(marker) {
            if seg_len < 7 {
                return Err(ImageError::Invalid("JPEG SOF 세그먼트가 너무 짧습니다"));
            }
            let height = u32::from(u16::from_be_bytes([seg[3], seg[4]]));
            let width = u32::from(u16::from_be_bytes([seg[5], seg[6]]));
            check_dimensions(width, height)?;
            dimensions = Some((width, height));
            out.extend_from_slice(&[0xFF, marker]);
            out.extend_from_slice(seg);
        } else if matches!(marker, 0xDB | 0xC4 | 0xCC | 0xDD) {
            out.extend_from_slice(&[0xFF, marker]);
            out.extend_from_slice(seg);
        } else if marker == 0xDA {
            has_sos = true;
            out.extend_from_slice(&[0xFF, marker]);
            out.extend_from_slice(seg);
            while pos < raw.len() {
                let byte = raw[pos];
                if byte != 0xFF {
                    out.push(byte);
                    pos += 1;
                    continue;
                }
                let marker_start = pos;
                let mut next = pos + 1;
                while next < raw.len() && raw[next] == 0xFF {
                    next += 1;
                }
                if next >= raw.len() {
                    return Err(ImageError::Invalid("JPEG 스캔 데이터가 잘려 있습니다"));
                }
                let code = raw[next];
                if code == 0x00 || (0xD0..=0xD7).contains(&code) {
                    out.push(0xFF);
                    out.push(code);
                    pos = next + 1;
                } else {
                    pos = marker_start;
                    break;
                }
            }
        }
    }

    let Some((width, height)) = dimensions else {
        return Err(ImageError::Invalid("JPEG SOF 크기 정보가 없습니다"));
    };
    if !has_sos || !has_eoi {
        return Err(ImageError::Invalid("JPEG 구조가 완전하지 않습니다"));
    }
    Ok(SanitizedImage { format: ImageFormat::Jpeg, bytes: out, width, height })
}

fn strip_webp(raw: &[u8]) -> Result<SanitizedImage, ImageError> {
    if raw.len() < 12 || &raw[0..4] != b"RIFF" || &raw[8..12] != b"WEBP" {
        return Err(ImageError::Invalid("WebP RIFF 헤더가 맞지 않습니다"));
    }
    let riff_size = u32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]) as usize;
    let riff_end = riff_size.checked_add(8).ok_or(ImageError::Invalid("WebP RIFF 크기가 잘못되었습니다"))?;
    if riff_end > raw.len() || riff_end < 12 {
        return Err(ImageError::Invalid("WebP RIFF 길이가 파일 크기를 벗어났습니다"));
    }

    let mut kept = Vec::with_capacity(riff_end - 12);
    let mut pos = 12usize;
    let mut dimensions: Option<(u32, u32)> = None;
    let mut has_bitstream = false;

    while pos < riff_end {
        if riff_end - pos < 8 {
            return Err(ImageError::Invalid("WebP 청크 헤더가 잘려 있습니다"));
        }
        let fourcc = &raw[pos..pos + 4];
        let chunk_len = u32::from_le_bytes([raw[pos + 4], raw[pos + 5], raw[pos + 6], raw[pos + 7]]) as usize;
        let data_start = pos + 8;
        let data_end = data_start.checked_add(chunk_len).ok_or(ImageError::Invalid("WebP 청크 크기가 잘못되었습니다"))?;
        let padded_end = data_end.checked_add(chunk_len & 1).ok_or(ImageError::Invalid("WebP 청크 패딩이 잘못되었습니다"))?;
        if data_end > riff_end || padded_end > riff_end {
            return Err(ImageError::Invalid("WebP 청크 데이터가 잘려 있습니다"));
        }
        let data = &raw[data_start..data_end];

        match fourcc {
            b"EXIF" | b"XMP " | b"ICCP" => {}
            b"VP8X" => {
                if chunk_len != 10 {
                    return Err(ImageError::Invalid("WebP VP8X 길이는 10이어야 합니다"));
                }
                let mut payload = [0u8; 10];
                payload.copy_from_slice(data);
                payload[0] &= !(0x08 | 0x04 | 0x20);
                let width = 1 + u32::from_le_bytes([payload[4], payload[5], payload[6], 0]);
                let height = 1 + u32::from_le_bytes([payload[7], payload[8], payload[9], 0]);
                check_dimensions(width, height)?;
                dimensions = Some((width, height));
                kept.extend_from_slice(b"VP8X");
                kept.extend_from_slice(&10u32.to_le_bytes());
                kept.extend_from_slice(&payload);
            }
            b"VP8 " => {
                if dimensions.is_none() {
                    if data.len() < 10 || (data[0] & 0x01) != 0 || data[3..6] != [0x9D, 0x01, 0x2A] {
                        return Err(ImageError::Invalid("WebP VP8 키프레임 헤더가 맞지 않습니다"));
                    }
                    let width = u32::from(u16::from_le_bytes([data[6], data[7]]) & 0x3FFF);
                    let height = u32::from(u16::from_le_bytes([data[8], data[9]]) & 0x3FFF);
                    check_dimensions(width, height)?;
                    dimensions = Some((width, height));
                }
                has_bitstream = true;
                kept.extend_from_slice(&raw[pos..data_end]);
                if (chunk_len & 1) == 1 {
                    kept.push(0);
                }
            }
            b"VP8L" => {
                if dimensions.is_none() {
                    if data.len() < 5 || data[0] != 0x2F {
                        return Err(ImageError::Invalid("WebP VP8L 헤더가 맞지 않습니다"));
                    }
                    let bits = u32::from_le_bytes([data[1], data[2], data[3], data[4]]);
                    let width = (bits & 0x3FFF) + 1;
                    let height = ((bits >> 14) & 0x3FFF) + 1;
                    check_dimensions(width, height)?;
                    dimensions = Some((width, height));
                }
                has_bitstream = true;
                kept.extend_from_slice(&raw[pos..data_end]);
                if (chunk_len & 1) == 1 {
                    kept.push(0);
                }
            }
            b"ALPH" | b"ANIM" | b"ANMF" => {
                if fourcc == b"ANMF" {
                    has_bitstream = true;
                }
                kept.extend_from_slice(&raw[pos..data_end]);
                if (chunk_len & 1) == 1 {
                    kept.push(0);
                }
            }
            _ => {}
        }
        pos = padded_end;
    }

    let Some((width, height)) = dimensions else {
        return Err(ImageError::Invalid("WebP 크기 정보가 없습니다"));
    };
    if !has_bitstream {
        return Err(ImageError::Invalid("WebP 이미지 데이터가 없습니다"));
    }
    let out_riff_size = u32::try_from(4usize.checked_add(kept.len()).ok_or(ImageError::TooLarge)?).map_err(|_| ImageError::TooLarge)?;
    let mut out = Vec::with_capacity(12 + kept.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&out_riff_size.to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&kept);
    Ok(SanitizedImage { format: ImageFormat::Webp, bytes: out, width, height })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png_chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        out.extend_from_slice(&[0u8; 4]);
        out
    }

    #[test]
    fn png_strips_exif_and_text_chunks_while_preserving_image() {
        let mut raw = PNG_SIGNATURE.to_vec();
        let mut ihdr = [0u8; 13];
        ihdr[0..4].copy_from_slice(&16u32.to_be_bytes());
        ihdr[4..8].copy_from_slice(&24u32.to_be_bytes());
        ihdr[8] = 8;
        ihdr[9] = 2;
        raw.extend_from_slice(&png_chunk(b"IHDR", &ihdr));
        raw.extend_from_slice(&png_chunk(b"eXIf", b"Exif\0\0GPS-SECRET-LOCATION"));
        raw.extend_from_slice(&png_chunk(b"tEXt", b"Author\0PrivateUser"));
        raw.extend_from_slice(&png_chunk(b"IDAT", &[1, 2, 3, 4]));
        raw.extend_from_slice(&png_chunk(b"IEND", &[]));

        let clean = sanitize_image(ImageFormat::Png, &raw).unwrap();
        assert_eq!((clean.width, clean.height), (16, 24));
        assert!(clean.bytes.starts_with(&PNG_SIGNATURE));
        assert!(!clean.bytes.windows(4).any(|window| window == b"eXIf" || window == b"tEXt" || window == b"Exif"));
        assert!(!clean.bytes.windows(3).any(|window| window == b"GPS"));
        assert!(clean.bytes.windows(4).any(|window| window == b"IDAT"));
        assert!(clean.bytes.windows(4).any(|window| window == b"IEND"));
    }

    #[test]
    fn jpeg_strips_app1_exif_and_com_segments_and_emits_clean_jfif() {
        let mut raw = vec![0xFF, 0xD8];
        let exif = b"Exif\0\0iPhone15Pro-GPS-37.5665";
        raw.extend_from_slice(&[0xFF, 0xE1]);
        raw.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
        raw.extend_from_slice(exif);
        let comment = b"secret camera comment";
        raw.extend_from_slice(&[0xFF, 0xFE]);
        raw.extend_from_slice(&((comment.len() + 2) as u16).to_be_bytes());
        raw.extend_from_slice(comment);
        raw.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0x20, 0x00, 0x40, 0x01, 0x01, 0x11, 0x00]);
        raw.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]);
        raw.extend_from_slice(&[0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56]);
        raw.extend_from_slice(&[0xFF, 0xD9]);

        let clean = sanitize_image(ImageFormat::Jpeg, &raw).unwrap();
        assert_eq!((clean.width, clean.height), (64, 32));
        assert!(clean.bytes.starts_with(&[0xFF, 0xD8]));
        assert!(clean.bytes.ends_with(&[0xFF, 0xD9]));
        assert!(!clean.bytes.windows(4).any(|window| window == b"Exif"));
        assert!(!clean.bytes.windows(6).any(|window| window == b"iPhone"));
        assert!(!clean.bytes.windows(6).any(|window| window == b"secret"));
    }

    #[test]
    fn webp_strips_exif_and_xmp_and_clears_vp8x_flags() {
        let mut chunks = Vec::new();
        chunks.extend_from_slice(b"VP8X");
        chunks.extend_from_slice(&10u32.to_le_bytes());
        chunks.extend_from_slice(&[0x08 | 0x04 | 0x20, 0, 0, 0, 9, 0, 0, 19, 0, 0]);
        chunks.extend_from_slice(b"VP8L");
        chunks.extend_from_slice(&5u32.to_le_bytes());
        chunks.extend_from_slice(&[0x2F, 9, 0, 0, 0]);
        chunks.push(0);
        chunks.extend_from_slice(b"EXIF");
        chunks.extend_from_slice(&10u32.to_le_bytes());
        chunks.extend_from_slice(b"ExifSecret");

        let mut raw = Vec::new();
        raw.extend_from_slice(b"RIFF");
        raw.extend_from_slice(&((4 + chunks.len()) as u32).to_le_bytes());
        raw.extend_from_slice(b"WEBP");
        raw.extend_from_slice(&chunks);

        let clean = sanitize_image(ImageFormat::Webp, &raw).unwrap();
        assert_eq!((clean.width, clean.height), (10, 20));
        assert!(!clean.bytes.windows(4).any(|window| window == b"EXIF" || window == b"Exif"));
        assert_eq!(clean.bytes[20] & (0x08 | 0x04 | 0x20), 0);
    }
}
