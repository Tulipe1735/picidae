//! 像素坐标只能选中准备阶段绑定的同一 AX 对象。绝不退到 PID 或全局按键。
use super::{Control, Window, guard, local};
use crate::{
    change_gate::ChangeGate,
    protocol::{Op, Point, Rect},
    worker::Semantic,
};
use anyhow::{Result, bail, ensure};
use image::RgbImage;
use std::{
    cell::{Cell, RefCell},
    ffi::{CString, c_char},
    ptr,
    time::{Duration, Instant},
};

unsafe extern "C" {
    fn picidae_capture_ready() -> i32;
    fn picidae_stream_current() -> i32;
    fn picidae_stream_close(terminal: i32) -> i32;
    fn picidae_capture(
        pid: i32,
        title: *const c_char,
        rect: *const i32,
        window_id: *mut u32,
        size: *mut u32,
        bytes: *mut *mut u8,
        poll: i32,
    ) -> i32;
}

pub(super) fn close_stream(terminal: bool) -> bool {
    unsafe { picidae_stream_close(i32::from(terminal)) == 0 }
}

pub(super) fn ready() -> i32 {
    unsafe { picidae_capture_ready() }
}

#[derive(Default)]
pub(super) struct Visual {
    pub id: Cell<Option<u32>>,
    pub moved: Cell<bool>,
    dirty_geometry: Cell<bool>,
    geometry: Cell<Option<(Rect, u64)>>,
    pins: RefCell<Vec<Pin>>,
    started: Cell<Option<Instant>>,
}

impl Visual {
    // 即使首帧尺寸已过期，也不能在重试时重新按标题选择窗口。
    fn bind_id(&self, id: u32, status: i32) -> Result<()> {
        if id == 0 {
            ensure!(
                status != 0 && status != 8 && self.id.get().is_none(),
                "Missing SCStream window id"
            );
        } else {
            ensure!(
                self.id.get().is_none_or(|old| old == id),
                "SCStream window changed"
            );
            self.id.set(Some(id));
        }
        Ok(())
    }
}

// 任何身份或尺寸异常都要释放 Swift 桥分配的像素。
struct Pixels(*mut u8);
impl Drop for Pixels {
    fn drop(&mut self) {
        unsafe { libc::free(self.0.cast()) };
    }
}

enum Sample {
    Idle,
    Geometry,
    Pixels(RgbImage),
}

#[derive(PartialEq)]
struct Pin {
    control: Control,
    rect: Rect,
    identifier: Option<String>,
}

pub(super) struct Proof<'a> {
    gate: &'a ChangeGate,
    image: &'a RgbImage,
    point: Point,
}

// SCK 图像与 AX 窗口均含标题栏，不含阴影。换算只用局部坐标和实际像素尺寸。
fn to_local(point: Point, size: (u32, u32), [_, _, w, h]: Rect) -> Option<Point> {
    let (pw, ph) = (i32::try_from(size.0).ok()?, i32::try_from(size.1).ok()?);
    if w <= 0 || h <= 0 || !point.inside([0, 0, pw, ph]) {
        return None;
    }
    let axis = |v: i32, length: i32, pixels: i32| {
        (i64::from(v) * i64::from(length) / i64::from(pixels)) as i32
    };
    Some(Point {
        x: axis(point.x, w, pw),
        y: axis(point.y, h, ph),
    })
}

impl Control {
    pub(super) fn accepts(&self, op: Op) -> bool {
        match op {
            Op::Fill => matches!(self.role.as_str(), "AXTextField" | "AXTextArea"),
            Op::Click => matches!(self.role.as_str(), "AXButton" | "AXCheckBox" | "AXSwitch"),
        }
    }
}

impl Window {
    pub(super) fn single_window(&self) -> Result<RgbImage> {
        self.sample(false)?
            .ok_or_else(|| anyhow::anyhow!("Missing SCStream frame"))
    }

    pub(super) fn sample(&self, poll: bool) -> Result<Option<RgbImage>> {
        match self.capture_once(poll)? {
            Sample::Pixels(image) => return Ok(Some(image)),
            Sample::Idle => return Ok(None),
            Sample::Geometry if poll => {
                self.visual.dirty_geometry.set(true);
                return Ok(None);
            }
            Sample::Geometry => {}
        }
        // AX 与窗口服务器不一定在同一帧更新几何。丢掉不匹配的图，只读重采一次。
        self.verify()?;
        std::thread::sleep(Duration::from_millis(35));
        let Sample::Pixels(image) = self.capture_once(false)? else {
            bail!("AX and ScreenCaptureKit geometry mismatch");
        };
        self.visual.moved.set(true);
        Ok(Some(image))
    }

    fn capture_once(&self, poll: bool) -> Result<Sample> {
        let rect = self.window.rect()?;
        let epoch = guard::geometry_epoch();
        let mut id = self.visual.id.get().unwrap_or(0);
        let mut size = [0u32; 3];
        // 推理中移动或缩放就锁存过期，不为动画的每个中间尺寸重启采集。
        if poll
            && (self.visual.dirty_geometry.get()
                || self.visual.geometry.get() != Some((rect, epoch)))
        {
            self.visual.dirty_geometry.set(true);
            return Ok(Sample::Idle);
        }
        let mut data = ptr::null_mut();
        let title = CString::new(self.title.as_bytes())?;
        let status = guard::capture(|| unsafe {
            picidae_capture(
                self.pid,
                title.as_ptr(),
                rect.as_ptr(),
                &mut id,
                size.as_mut_ptr(),
                &mut data,
                i32::from(poll),
            )
        });
        let data = Pixels(data);
        self.visual.bind_id(id, status)?;
        match status {
            0 => {}
            1 => bail!("ScreenCaptureKit needs macOS 14.2 and screen recording permission"),
            2 => bail!("ScreenCaptureKit inventory unavailable or timed out"),
            3 => bail!("Missing, changed or ambiguous ScreenCaptureKit window"),
            4 => return Ok(Sample::Geometry),
            5 => bail!("Unsupported capture dimensions"),
            6 => bail!("SCStream fresh frame timed out"),
            8 if poll => return Ok(Sample::Idle),
            9 => bail!("SCStream inactive or stopped"),
            -3801 => bail!("SCStream permission denied"),
            -3817 => bail!("SCStream stopped by user"),
            -3821 => bail!("SCStream stopped by system"),
            _ => bail!("Invalid SCStream frame or stream error ({status})"),
        }
        // Swift 桥返回紧密排列的 BGRA，转为 worker 的 RGB 后立即释放。
        ensure!(!data.0.is_null(), "Missing capture buffer");
        let [w, h, skipped] = size;
        ensure!(
            (1..=16384).contains(&w) && (1..=16384).contains(&h) && w * h <= 16_777_216,
            "Invalid capture dimensions"
        );
        let bgra = unsafe { std::slice::from_raw_parts(data.0, (w * h * 4) as usize) };
        let mut image = RgbImage::new(w, h);
        for (rgb, src) in image
            .as_mut()
            .as_chunks_mut::<3>()
            .0
            .iter_mut()
            .zip(bgra.as_chunks::<4>().0)
        {
            *rgb = [src[2], src[1], src[0]];
        }
        drop(data);
        self.verify()?;
        if self.window.rect()? != rect || epoch != guard::geometry_epoch() {
            return Ok(Sample::Geometry);
        }
        let geometry = (rect, epoch);
        let shifted = self.visual.dirty_geometry.replace(false);
        self.visual.moved.set(
            self.visual
                .geometry
                .replace(Some(geometry))
                .is_some_and(|old| old != geometry || skipped != 0)
                || shifted,
        );
        Ok(Sample::Pixels(image))
    }

    fn candidates(&self) -> Result<Vec<Pin>> {
        let window = self.window.rect()?;
        let mut pins = Vec::new();
        for control in self.controls()? {
            if !control.accepts(Op::Fill) && !control.accepts(Op::Click) {
                continue;
            }
            let el = &control.el;
            if let Some(rect) = local(el.rect()?, window) {
                let identifier = el
                    .string("AXDOMIdentifier")?
                    .filter(|s| !s.is_empty())
                    .or(el.string("AXIdentifier")?);
                pins.push(Pin {
                    control,
                    rect,
                    identifier,
                });
            }
        }
        Ok(pins)
    }

    pub(super) fn pin(&self, _: Op) -> Result<()> {
        ensure!(!self.uncertain.get(), "Previous AX delivery uncertain");
        ensure!(
            ready() == 1,
            "ScreenCaptureKit needs macOS 14.2 and screen recording permission"
        );
        self.visual.started.set(Some(Instant::now()));
        self.visual.geometry.set(None);
        self.visual.dirty_geometry.set(false);
        *self.visual.pins.borrow_mut() = self.candidates()?;
        self.verify()
    }

    pub(super) fn at_point(
        &self,
        op: Op,
        target: &str,
        value: Option<&str>,
        point: Point,
        gate: &ChangeGate,
        image: &RgbImage,
    ) -> Result<Semantic> {
        let Some(hit) = to_local(point, image.dimensions(), self.window.rect()?) else {
            return Ok(Semantic::Unsafe("Point outside window"));
        };
        let pins = self.visual.pins.take();
        let current = self.candidates()?;
        let mut hits = current.iter().filter(|pin| hit.inside(pin.rect));
        let Some(pin) = hits.next() else {
            return Ok(Semantic::Unsafe(
                "No AX control at point; macOS pixel input disabled",
            ));
        };
        if hits.next().is_some() || !pin.control.accepts(op) || target.is_empty() {
            return Ok(Semantic::Unsafe("Ambiguous or conflicting AX hit"));
        }
        // 重名时需要计划提供额外标识，模型猜中其中一个坐标不等于消歧。
        let matches = |p: &&Pin| {
            p.control.accepts(op)
                && (p.control.name == target
                    || target.rsplit_once(" #").is_some_and(|(name, id)| {
                        !id.is_empty()
                            && p.control.name == name
                            && p.identifier.as_deref() == Some(id)
                    }))
        };
        if current.iter().filter(matches).count() != 1 || !matches(&pin) {
            return Ok(Semantic::Unsafe("Visual point conflicts with AX target"));
        }
        if pins.iter().filter(matches).count() != 1 || !pins.contains(pin) {
            return Ok(Semantic::Unsafe("Stale AX control reference"));
        }
        let proof = Proof { gate, image, point };
        self.send_ax(op, &pin.control, value, Some(&proof))
    }

    // 最后几次 AX IPC 也可能跨过几何变更或时限。只在提交前检查，不做补发。
    pub(super) fn confirm_geometry(&self) -> Result<()> {
        ensure!(
            unsafe { picidae_stream_current() } == 1,
            "SCStream frame changed before dispatch"
        );
        let rect = self.window.rect()?;
        ensure!(
            self.visual.geometry.get() == Some((rect, guard::geometry_epoch())),
            "Visual geometry changed before dispatch"
        );
        ensure!(
            self.visual
                .started
                .get()
                .is_some_and(|t| t.elapsed() < Duration::from_secs(30)),
            "Visual decision expired"
        );
        Ok(())
    }

    // 慢 AX 查询之后再次拍摄。已经请求字段焦点时即使过期也不得再试。
    pub(super) fn fresh(&self, proof: &Proof<'_>) -> Result<bool> {
        self.verify()?;
        let after = self.single_window()?;
        self.confirm_geometry()?;
        Ok(!self.visual.moved.get() && !proof.gate.stale(proof.image, &after, proof.point))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retain_first_identity_even_when_geometry_requires_retry() {
        let v = Visual::default();
        assert!(v.bind_id(0, 0).is_err());
        v.bind_id(37, 4).unwrap();
        assert_eq!(v.id.get(), Some(37));
        assert!(v.bind_id(99, 0).is_err());
        assert!(v.bind_id(0, 4).is_err());
        assert!(v.bind_id(37, 0).is_ok());
    }

    #[test]
    fn retina_negative_origin_and_half_open_edges() {
        for scale in [1, 2] {
            let rect = [-800, -155, 400, 176];
            let size = ((400 * scale) as u32, (176 * scale) as u32);
            let p = to_local(
                Point {
                    x: 400 * scale - 1,
                    y: 176 * scale - 1,
                },
                size,
                rect,
            )
            .unwrap();
            assert_eq!((p.x, p.y), (399, 175));
            let p = to_local(
                Point {
                    x: 70 * scale,
                    y: 134 * scale,
                },
                size,
                rect,
            )
            .unwrap();
            assert!(p.inside(local([-786, -37, 112, 34], rect).unwrap()));
            for (x, y) in [(-1, 0), (0, -1), (400 * scale, 0), (0, 176 * scale)] {
                assert!(to_local(Point { x, y }, size, rect).is_none());
            }
        }
    }
}
