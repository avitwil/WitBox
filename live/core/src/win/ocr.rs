//! Local OCR of one screen region with the recogniser built into Windows (Windows.Media.Ocr). It runs on this
//! computer; the pixels are handed to it in memory and go nowhere else.
use crate::capture::Capture;
use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::DataWriter;

type Found = Vec<(String, (i32, i32, i32, i32))>;

pub fn ocr(cap: &mut Capture, rect: (i32, i32, i32, i32)) -> Found { read(cap, rect).unwrap_or_default() }

fn read(cap: &mut Capture, rect: (i32, i32, i32, i32)) -> windows::core::Result<Found> {
    let max = OcrEngine::MaxImageDimension().unwrap_or(4000) as i32;
    let (bgra, ox, oy, w, h) = cap.region_bgra(rect.0, rect.1, rect.2.min(max), rect.3.min(max));
    let writer = DataWriter::new()?;
    writer.WriteBytes(&bgra)?;
    let bmp = SoftwareBitmap::CreateCopyFromBuffer(&writer.DetachBuffer()?, BitmapPixelFormat::Bgra8, w, h)?;
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()?;
    let result = engine.RecognizeAsync(&bmp)?.join()?;
    let mut out: Found = vec![];
    for line in result.Lines()? {
        // one row of the screen often holds several things (a menu bar, a toolbar): words far apart are separate items
        let mut cur: Option<(Vec<String>, f32, f32, f32, f32)> = None;
        for word in line.Words()? {
            let (b, t) = (word.BoundingRect()?, word.Text()?.to_string());
            match &mut cur {
                Some(c) if b.X - c.3 < b.Height.max(c.4 - c.2) * 1.6 && b.X + b.Width > c.1 - b.Height * 1.6 => { c.0.push(t); c.1 = c.1.min(b.X); c.2 = c.2.min(b.Y); c.3 = c.3.max(b.X + b.Width); c.4 = c.4.max(b.Y + b.Height); }
                _ => { if let Some(c) = cur.take() { out.push((c.0.join(" "), (ox + c.1 as i32, oy + c.2 as i32, (c.3 - c.1) as i32, (c.4 - c.2) as i32))); } cur = Some((vec![t], b.X, b.Y, b.X + b.Width, b.Y + b.Height)); }
            }
        }
        if let Some(c) = cur { out.push((c.0.join(" "), (ox + c.1 as i32, oy + c.2 as i32, (c.3 - c.1) as i32, (c.4 - c.2) as i32))); }
        if out.len() >= 120 { break; }
    }
    Ok(out)
}
