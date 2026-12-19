//! 离线二维码解码（使用 `rqrr` 纯 Rust 识别灰度像素网格）。

use std::path::Path;

use crate::core::Result;

use super::storage::decode_image_to_rgba;

/// 从磁盘图片中解码全部二维码内容（去重、保持检出顺序；未检测到二维码时返回空列表）。
pub fn decode_qr_from_image(path: &Path) -> Result<Vec<String>> {
    let dynamic_img = decode_image_to_rgba(path)?;
    let luma = dynamic_img.to_luma8();
    let mut prepared = rqrr::PreparedImage::prepare(luma);
    let grids = prepared.detect_grids();

    let mut results = Vec::new();
    for grid in grids {
        if let Ok((_meta, content)) = grid.decode() {
            let trimmed = content.trim();
            if !trimmed.is_empty() && !results.iter().any(|existing| existing == trimmed) {
                results.push(trimmed.to_owned());
            }
        }
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_qr_returns_empty_on_blank_png_and_errors_on_missing() {
        let missing = std::env::temp_dir().join("klipkit-missing-qr-test.png");
        assert!(decode_qr_from_image(&missing).is_err());

        let blank_path =
            std::env::temp_dir().join(format!("klipkit-blank-qr-{}.png", uuid::Uuid::new_v4()));
        let img = image::RgbaImage::from_pixel(64, 64, image::Rgba([255, 255, 255, 255]));
        image::DynamicImage::ImageRgba8(img)
            .save_with_format(&blank_path, image::ImageFormat::Png)
            .unwrap();

        let decoded = decode_qr_from_image(&blank_path).unwrap();
        let _ = std::fs::remove_file(&blank_path);
        assert!(decoded.is_empty());
    }
}
