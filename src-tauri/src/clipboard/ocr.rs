//! Offline local image OCR using OS-provided text recognition.

use std::path::Path;

use crate::core::{AppError, Result};

/// Extracts recognized lines of text from an image file on disk.
///
/// On Windows this delegates to the built-in `Windows.Media.Ocr` WinRT engine
/// (completely offline, using installed system language packs).
pub async fn recognize_image_text(image_path: &Path) -> Result<String> {
    if !image_path.is_file() {
        return Err(AppError::Other(anyhow::anyhow!(
            "image file does not exist: {}",
            image_path.display()
        )));
    }

    #[cfg(target_os = "windows")]
    {
        let owned_path = image_path.to_path_buf();
        tauri::async_runtime::spawn_blocking(move || windows_impl::recognize(&owned_path))
            .await
            .map_err(|err| AppError::Other(anyhow::anyhow!("OCR task failed: {err}")))?
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err(AppError::Other(anyhow::anyhow!(
            "offline OCR is currently only supported on Windows"
        )))
    }
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use std::path::Path;

    use anyhow::Context;
    use windows::{
        Graphics::Imaging::{BitmapDecoder, BitmapTransform},
        Media::Ocr::OcrEngine,
        Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
        Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED},
    };

    use crate::core::{AppError, Result};

    struct ComScope {
        initialized: bool,
    }

    impl ComScope {
        fn init_multithreaded() -> Result<Self> {
            unsafe {
                match CoInitializeEx(None, COINIT_MULTITHREADED) {
                    Ok(()) => Ok(Self { initialized: true }),
                    // RPC_E_CHANGED_MODE (0x80010106) means COM is already initialized on this thread.
                    Err(err) if err.code().0 == -2_147_417_850 => Ok(Self { initialized: false }),
                    Err(err) => Err(AppError::Other(anyhow::anyhow!(
                        "failed to initialize Windows COM runtime for OCR: {err}"
                    ))),
                }
            }
        }
    }

    impl Drop for ComScope {
        fn drop(&mut self) {
            if self.initialized {
                unsafe {
                    CoUninitialize();
                }
            }
        }
    }

    fn create_ocr_engine() -> Result<OcrEngine> {
        if let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() {
            return Ok(engine);
        }

        let languages = OcrEngine::AvailableRecognizerLanguages()
            .context("failed to query available Windows OCR languages")?;
        let count = languages
            .Size()
            .context("failed to read Windows OCR language count")?;
        if count == 0 {
            return Err(AppError::Other(anyhow::anyhow!(
                "no Windows OCR language pack is installed"
            )));
        }

        let mut preferred = None;
        let mut fallback = None;

        for idx in 0..count {
            let lang = languages
                .GetAt(idx)
                .context("failed to read Windows OCR language entry")?;
            let tag = lang
                .LanguageTag()
                .map(|s| s.to_string_lossy().to_lowercase())
                .unwrap_or_default();

            if fallback.is_none() {
                fallback = Some(lang.clone());
            }
            if tag.starts_with("zh") {
                preferred = Some(lang);
                break;
            }
            if preferred.is_none() && tag.starts_with("en") {
                preferred = Some(lang);
            }
        }

        let selected = preferred.or(fallback).ok_or_else(|| {
            AppError::Other(anyhow::anyhow!("no Windows OCR language pack is installed"))
        })?;
        OcrEngine::TryCreateFromLanguage(&selected)
            .context("failed to initialize Windows OCR engine")
            .map_err(Into::into)
    }

    pub(super) fn recognize(path: &Path) -> Result<String> {
        let _com = ComScope::init_multithreaded()?;
        let bytes = std::fs::read(path)
            .with_context(|| format!("failed to read image for OCR: {}", path.display()))?;

        let stream = InMemoryRandomAccessStream::new()
            .context("failed to allocate in-memory stream for OCR")?;
        let writer =
            DataWriter::CreateDataWriter(&stream).context("failed to create OCR stream writer")?;
        writer
            .WriteBytes(&bytes)
            .context("failed to buffer image bytes for OCR")?;
        writer
            .StoreAsync()
            .context("failed to store image bytes for OCR")?
            .get()
            .context("failed to flush OCR byte store operation")?;
        writer
            .FlushAsync()
            .context("failed to flush OCR writer")?
            .get()
            .context("failed to complete OCR writer flush")?;
        let _ = writer.DetachStream();
        stream
            .Seek(0)
            .context("failed to rewind OCR image stream")?;

        let decoder = BitmapDecoder::CreateAsync(&stream)
            .context("failed to start bitmap decoder for OCR")?
            .get()
            .context("failed to decode image for OCR")?;

        let max_dim = OcrEngine::MaxImageDimension().unwrap_or(4096);
        let width = decoder.PixelWidth().unwrap_or(0);
        let height = decoder.PixelHeight().unwrap_or(0);

        let bitmap = if width > max_dim || height > max_dim {
            let scale = (max_dim as f64) / (width.max(height) as f64);
            let transform = BitmapTransform::new()
                .context("failed to allocate bitmap transform for OCR resize")?;
            let scaled_w = ((width as f64) * scale).round().max(1.0) as u32;
            let scaled_h = ((height as f64) * scale).round().max(1.0) as u32;
            transform
                .SetScaledWidth(scaled_w)
                .context("failed to set OCR scaled width")?;
            transform
                .SetScaledHeight(scaled_h)
                .context("failed to set OCR scaled height")?;
            decoder
                .GetSoftwareBitmapTransformedAsync(
                    decoder
                        .BitmapPixelFormat()
                        .context("failed to query image pixel format")?,
                    decoder
                        .BitmapAlphaMode()
                        .context("failed to query image alpha mode")?,
                    &transform,
                    windows::Graphics::Imaging::ExifOrientationMode::RespectExifOrientation,
                    windows::Graphics::Imaging::ColorManagementMode::ColorManageToSRgb,
                )
                .context("failed to start scaled bitmap conversion for OCR")?
                .get()
                .context("failed to obtain scaled bitmap for OCR")?
        } else {
            decoder
                .GetSoftwareBitmapAsync()
                .context("failed to extract software bitmap for OCR")?
                .get()
                .context("failed to complete software bitmap decoding for OCR")?
        };

        let engine = create_ocr_engine()?;
        let result = engine
            .RecognizeAsync(&bitmap)
            .context("failed to start Windows OCR recognition")?
            .get()
            .context("Windows OCR recognition failed")?;

        let lines = result.Lines().context("failed to read OCR result lines")?;
        let count = lines.Size().context("failed to read OCR line count")?;
        let mut extracted = Vec::with_capacity(count as usize);
        for idx in 0..count {
            let line = lines.GetAt(idx).context("failed to read OCR line")?;
            let text = line.Text().context("failed to read OCR line text")?;
            let trimmed = text.to_string_lossy().trim().to_owned();
            if !trimmed.is_empty() {
                extracted.push(trimmed);
            }
        }

        Ok(extracted.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[tokio::test]
    async fn recognize_image_text_errors_when_file_missing() {
        let missing = std::env::temp_dir().join("klipkit-missing-ocr-image.png");
        assert!(recognize_image_text(&missing).await.is_err());
    }

    #[cfg(target_os = "windows")]
    #[tokio::test]
    async fn recognize_image_text_handles_blank_png_without_panicking() {
        let dir = tempfile::TempDir::new().unwrap();
        let png_path = dir.path().join("blank.png");
        let img = image::RgbaImage::from_pixel(64, 32, image::Rgba([255, 255, 255, 255]));
        let mut buf = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut buf, image::ImageFormat::Png)
            .unwrap();
        std::fs::write(&png_path, buf.into_inner()).unwrap();

        match recognize_image_text(&png_path).await {
            Ok(text) => assert!(text.is_empty()),
            Err(err) => {
                // Environments without any OCR language pack may return an explicit error.
                assert!(err.to_string().contains("OCR"));
            }
        }
    }
}
