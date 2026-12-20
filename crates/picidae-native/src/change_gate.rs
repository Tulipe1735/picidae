use std::{collections::VecDeque, sync::Arc};

use crate::protocol::Point;
use image::{GrayImage, Rgb, RgbImage};

#[cfg(any(windows, target_os = "linux"))]
pub fn bgrx(data: &[u8], w: u32, h: u32) -> RgbImage {
    RgbImage::from_fn(w, h, |x, y| {
        let i = ((y * w + x) * 4) as usize;
        Rgb([data[i + 2], data[i + 1], data[i]])
    })
}

fn luma(&Rgb([r, g, b]): &Rgb<u8>) -> u8 {
    // Pillow's fixed-point RGB -> L transform.
    ((19595 * u32::from(r) + 38470 * u32::from(g) + 7471 * u32::from(b) + 32768) >> 16) as u8
}

// Pillow scales the triangle filter for downsampling and rounds each pass
// to 8 bits. Keep the intermediate just 64 pixels wide, even for a 4K frame.
struct Kernel {
    first: usize,
    weights: Vec<u32>,
}

impl Kernel {
    const SCALE: u32 = 1 << 22;

    fn axis(length: u32) -> [Self; 64] {
        let step = f64::from(length) / 64.;
        let radius = step.max(1.);
        std::array::from_fn(|i| {
            let center = (i as f64 + 0.5) * step;
            let first = (center - radius + 0.5) as usize;
            let end = ((center + radius + 0.5) as usize).min(length as usize);
            let weight = |j: usize| (1. - (j as f64 + 0.5 - center).abs() / radius).max(0.);
            let sum = (first..end).map(weight).sum::<f64>();
            let weights = (first..end)
                .map(|j| (weight(j) / sum * f64::from(Self::SCALE)).round() as u32)
                .collect();
            Self { first, weights }
        })
    }

    fn apply(&self, sample: impl Fn(usize) -> u8) -> u8 {
        let sum = self
            .weights
            .iter()
            .enumerate()
            .map(|(i, w)| w * u32::from(sample(self.first + i)))
            .sum::<u32>();
        ((sum + Self::SCALE / 2) / Self::SCALE).min(255) as u8
    }
}

fn thumbnail(image: &RgbImage) -> GrayImage {
    let horizontal = Kernel::axis(image.width());
    let vertical = Kernel::axis(image.height());
    let mut rows = Vec::<[u8; 64]>::with_capacity(image.height() as usize);
    let mut gray = vec![0; image.width() as usize];
    for row in image.rows() {
        for (out, pixel) in gray.iter_mut().zip(row) {
            *out = luma(pixel);
        }
        rows.push(std::array::from_fn(|x| horizontal[x].apply(|i| gray[i])));
    }
    GrayImage::from_fn(64, 64, |x, y| {
        image::Luma([vertical[y as usize].apply(|i| rows[i][x as usize])])
    })
}

pub fn rounded(n: f64) -> f64 {
    (n * 1000.).round_ties_even() / 1000.
}

pub struct ChangeGate {
    threshold: f64,
    roi_threshold: f64,
    baseline: Option<((u32, u32), GrayImage)>,
}

impl ChangeGate {
    pub fn new(threshold: f64, roi_threshold: f64) -> Self {
        Self {
            threshold,
            roi_threshold,
            baseline: None,
        }
    }

    pub fn observe(&mut self, image: &RgbImage) -> (bool, f64) {
        let size = image.dimensions();
        let thumb = thumbnail(image);
        if let Some((_, old)) = self.baseline.as_ref().filter(|(s, _)| *s == size) {
            let mad = old
                .iter()
                .zip(thumb.iter())
                .map(|(a, b)| u32::from(a.abs_diff(*b)))
                .sum::<u32>() as f64
                / 4096.;
            if mad < self.threshold {
                return (false, mad);
            }
            self.baseline = Some((size, thumb));
            (true, mad)
        } else {
            self.baseline = Some((size, thumb));
            (true, 255.)
        }
    }

    #[cfg(target_os = "macos")]
    pub fn stale(&self, before: &RgbImage, after: &RgbImage, p: Point) -> bool {
        let mut check = Self::new(self.threshold, self.roi_threshold);
        check.observe(before);
        check.observe(after).0 || self.roi_changed(before, after, p).0
    }

    pub fn roi_changed(&self, before: &RgbImage, after: &RgbImage, p: Point) -> (bool, f64) {
        if before.dimensions() != after.dimensions() {
            return (true, 255.);
        }
        let mut sum = 0u32;
        let mut count = 0;
        for y in p.y.saturating_sub(40).max(0)..p.y.saturating_add(40).min(before.height() as i32) {
            for x in
                p.x.saturating_sub(40).max(0)..p.x.saturating_add(40).min(before.width() as i32)
            {
                let pos = (x as u32, y as u32);
                sum += u32::from(luma(&before[pos]).abs_diff(luma(&after[pos])));
                count += 1;
            }
        }
        if count == 0 {
            return (false, 0.);
        }
        let mad = f64::from(sum) / f64::from(count);
        (mad >= self.roi_threshold, mad)
    }
}

#[derive(Copy, Clone, Default)]
pub struct Frame {
    pub seq: u64,
    pub revision: u64,
    pub changed: bool,
    pub mad: f64,
}

pub struct FrameRing {
    capacity: usize,
    history: VecDeque<Frame>,
    latest_image: Option<Arc<RgbImage>>,
}

impl FrameRing {
    pub fn new(capacity: usize) -> Self {
        assert!(capacity > 0);
        Self {
            capacity,
            history: VecDeque::with_capacity(capacity),
            latest_image: None,
        }
    }
    pub fn push(&mut self, image: RgbImage, (changed, mad): (bool, f64)) -> Frame {
        let last = self.history.back().copied().unwrap_or_default();
        let frame = Frame {
            seq: last.seq + 1,
            revision: last.revision + u64::from(changed),
            changed,
            mad,
        };
        if self.history.len() == self.capacity {
            self.history.pop_front();
        }
        self.history.push_back(frame);
        self.latest_image = Some(Arc::new(image));
        frame
    }
    pub fn latest(&self) -> &Arc<RgbImage> {
        self.latest_image.as_ref().expect("capture required")
    }
    #[cfg(test)]
    pub fn has_image(&self) -> bool {
        self.latest_image.is_some()
    }
    pub fn release_image(&mut self) {
        self.latest_image = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn blink_resize_restore_and_roi() {
        let mut gate = ChangeGate::new(1.2, 3.);
        let mut ring = FrameRing::new(8);
        let blank = |w, h| RgbImage::from_pixel(w, h, Rgb([240; 3]));
        let mut blink = blank(350, 150);
        for x in 340..346 {
            for y in 140..146 {
                blink[(x, y)] = Rgb([20; 3]);
            }
        }
        for (img, rev) in [
            (blank(350, 150), 1),
            (blink, 1),
            (blank(490, 180), 2),
            (blank(350, 150), 3),
        ] {
            let obs = gate.observe(&img);
            if !obs.0 {
                assert_eq!(obs.1, 0.15771484375);
            }
            assert_eq!(ring.push(img, obs).revision, rev);
        }
        let a = blank(600, 400);
        let mut b = a.clone();
        for x in 90..=150 {
            for y in 90..=115 {
                b[(x, y)] = Rgb([30; 3]);
            }
        }
        assert!(gate.roi_changed(&a, &b, Point { x: 120, y: 100 }).0);
        assert!(!gate.roi_changed(&a, &b, Point { x: 0, y: 0 }).0);
    }
    #[test]
    fn eviction_and_release() {
        let mut ring = FrameRing::new(2);
        let mut gate = ChangeGate::new(1.2, 3.);
        for color in [255, 0, 255, 255] {
            let image = RgbImage::from_pixel(64, 64, Rgb([color; 3]));
            let obs = gate.observe(&image);
            ring.push(image, obs);
        }
        assert_eq!(ring.history.back().unwrap().revision, 3);
        assert_eq!(
            ring.history.iter().map(|f| f.seq).collect::<Vec<_>>(),
            [3, 4]
        );
        let weak = Arc::downgrade(ring.latest());
        ring.release_image();
        assert!(weak.upgrade().is_none());
    }
}
