use crate::{
    change_gate::{ChangeGate, Frame, FrameRing, rounded},
    protocol::*,
};
use anyhow::{Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageEncoder, RgbImage, codecs::png::PngEncoder};
use std::{
    io,
    sync::{Arc, mpsc},
    thread,
    time::{Duration, Instant},
};

pub fn ms(start: Instant) -> u64 {
    (start.elapsed().as_secs_f64() * 1000.).round() as u64
}

pub enum Semantic {
    Absent(&'static str),
    Unsafe(&'static str),
    Sent(Rect, u64),
    #[cfg(target_os = "macos")]
    Uncertain(Rect, u64),
}

pub trait Desktop {
    const TRACK: Track;
    fn guard(&mut self, identity: bool) -> Result<()>;
    fn window_rect(&self) -> Option<Rect> {
        None
    }
    fn read(&self) -> Result<Contents>;
    fn capture(&self) -> Result<RgbImage>;
    fn semantic(
        &self,
        op: Op,
        target: &str,
        value: Option<&str>,
        point: Option<Point>,
    ) -> Result<Semantic>;
    fn wait_for_frame(&self, start: Instant, budget: Duration) -> bool {
        if start.elapsed() >= budget {
            return false;
        }
        let tick = Duration::from_millis(40);
        thread::sleep(if Self::TRACK == Track::Uia {
            tick
        } else {
            tick.min(budget.saturating_sub(start.elapsed()))
        });
        true
    }
    fn pointer(&self) -> Result<(i32, i32)>;
    // Invalid inputs are blocked before the first event. OS errors are fatal.
    fn pixel(&self, op: Op, point: Point, value: Option<&str>) -> Result<Option<&'static str>>;
}

struct Pending {
    frame: Frame,
    op: Op,
    target: String,
    image: Arc<RgbImage>,
    noise: f64,
}

pub struct Worker<D> {
    desktop: D,
    gate: ChangeGate,
    ring: FrameRing,
    pending: Option<Pending>,
}

impl<D: Desktop> Worker<D> {
    const WINDOWS: bool = matches!(D::TRACK, Track::Uia);

    pub fn new(desktop: D, gate: ChangeGate) -> Self {
        Self {
            desktop,
            gate,
            ring: FrameRing::new(8),
            pending: None,
        }
    }

    fn observe(&mut self) -> Result<Frame> {
        self.desktop.guard(false)?;
        let image = self.desktop.capture()?;
        let obs = self.gate.observe(&image);
        let frame = self.ring.push(image, obs);
        if !frame.changed
            && let Some(p) = &mut self.pending
        {
            p.noise = p.noise.max(frame.mad);
        }
        Ok(frame)
    }

    fn prepare(&mut self, op: Op, target: String) -> Result<Response> {
        let start = Instant::now();
        self.desktop.guard(true)?;
        let frame = self.observe()?;
        let image = self.ring.latest().clone();
        let (width, height) = image.dimensions();
        let mut png = Vec::new();
        PngEncoder::new(&mut png).write_image(
            &image,
            width,
            height,
            image::ExtendedColorType::Rgb8,
        )?;
        self.pending = Some(Pending {
            frame,
            op,
            target,
            image,
            noise: 0.,
        });
        Ok(Response::Prepared {
            seq: frame.seq,
            revision: frame.revision,
            width,
            height,
            capture_ms: ms(start),
            png: STANDARD.encode(png),
            window_rect: self.desktop.window_rect(),
        })
    }

    fn fast(&mut self, op: Op, target: &str, value: Option<&str>) -> Result<Response> {
        let start = Instant::now();
        self.desktop.guard(true)?;
        let rect = self.desktop.window_rect();
        let outcome = self.desktop.semantic(op, target, value, None)?;
        self.desktop.guard(false)?;
        let (result, dispatch, observed) = match outcome {
            #[cfg(target_os = "macos")]
            Semantic::Uncertain(bounds, dispatch_ms) => (
                Decision::Dispatched {
                    track: D::TRACK,
                    bounds: Some(bounds),
                    pointer_unchanged: None,
                    delivery: Some(Delivery::Uncertain),
                    dispatch_ms,
                    settle_ms: 0,
                },
                dispatch_ms,
                Some(0),
            ),
            Semantic::Sent(bounds, dispatch_ms) => (
                Decision::Dispatched {
                    track: D::TRACK,
                    bounds: Some(bounds),
                    pointer_unchanged: None,
                    delivery: None,
                    dispatch_ms,
                    settle_ms: 0,
                },
                dispatch_ms,
                Some(0),
            ),
            // macOS 首版只允许 AX，不把禁用、歧义或缺失的控件降级为键鼠输入。
            Semantic::Absent(reason) | Semantic::Unsafe(reason) if D::TRACK == Track::Ax => (
                Decision::Blocked {
                    reason: reason.into(),
                    track: D::TRACK,
                    settle_ms: Some(0),
                },
                0,
                Some(0),
            ),
            Semantic::Absent(reason) | Semantic::Unsafe(reason) => (
                Decision::Fallback {
                    reason: reason.into(),
                    track: Self::WINDOWS.then_some(D::TRACK),
                    settle_ms: Self::WINDOWS.then_some(0),
                },
                0,
                Self::WINDOWS.then_some(0),
            ),
        };
        Ok(Response::Action {
            tier: 1,
            gate_ms: ms(start).saturating_sub(dispatch),
            window_rect: rect,
            observed,
            revision: None,
            max_noise_mad: None,
            result,
        })
    }

    fn settle(&mut self, point: Option<Point>) -> Result<(u64, Delivery)> {
        let start = Instant::now();
        let budget = Duration::from_millis(if Self::WINDOWS {
            250
        } else if point.is_some() {
            200
        } else {
            160
        });
        let mut previous = self.ring.latest().clone();
        let mut reacted = false;
        let mut stable = 0;
        while self.desktop.wait_for_frame(start, budget) {
            let frame = self.observe()?;
            let current = self.ring.latest();
            if frame.changed
                || point.is_some_and(|p| self.gate.roi_changed(&previous, current, p).0)
            {
                reacted = true;
                stable = 0;
                previous = current.clone();
            } else if reacted || point.is_none() {
                stable += 1;
                if stable >= 2 {
                    break;
                }
            }
        }
        Ok((
            ms(start),
            if reacted && stable >= 2 {
                Delivery::ConfirmedVisual
            } else {
                Delivery::Uncertain
            },
        ))
    }

    fn commit(&mut self, seq: u64, point: Point, value: Option<&str>) -> Result<Response> {
        let start = Instant::now();
        let Some(mut p) = self.pending.take().filter(|p| p.frame.seq == seq) else {
            bail!("Decision expired or already consumed")
        };
        let inside = point.inside([0, 0, p.image.width() as i32, p.image.height() as i32]);
        ensure!(!Self::WINDOWS || inside, "Point outside window");
        self.desktop.guard(true)?;
        let mut frame = self.observe()?;
        let mut rect = self.desktop.window_rect();
        if Self::WINDOWS && !frame.changed {
            p.noise = p.noise.max(frame.mad);
        }
        let response = |f: Frame, noise, window_rect, gate_ms, result| Response::Action {
            tier: 2,
            observed: Some(f.seq - seq),
            revision: Some(f.revision),
            max_noise_mad: Some(rounded(noise)),
            window_rect,
            gate_ms,
            result,
        };
        let stale = |f, noise, roi_mad: Option<f64>| {
            response(
                f,
                noise,
                rect,
                ms(start),
                Decision::Stale {
                    reason: if roi_mad.is_some() {
                        "target_roi_changed"
                    } else {
                        "window_changed"
                    }
                    .into(),
                    roi_mad: roi_mad.map(rounded),
                },
            )
        };
        if frame.revision != p.frame.revision {
            return Ok(stale(frame, p.noise, None));
        }
        ensure!(inside, "Point outside window");
        let (changed, mad) = self.gate.roi_changed(&p.image, self.ring.latest(), point);
        if changed {
            return Ok(stale(frame, p.noise, Some(mad)));
        }
        if Self::WINDOWS {
            self.desktop.guard(true)?;
        }
        let outcome = self.desktop.semantic(p.op, &p.target, value, Some(point))?;
        if Self::WINDOWS {
            self.desktop.guard(false)?;
        }
        match outcome {
            Semantic::Unsafe(reason) => {
                return Ok(response(
                    frame,
                    p.noise,
                    rect,
                    ms(start),
                    Decision::Blocked {
                        reason: reason.into(),
                        track: D::TRACK,
                        settle_ms: Self::WINDOWS.then_some(0),
                    },
                ));
            }
            #[cfg(target_os = "macos")]
            Semantic::Uncertain(_, _) => bail!("AX delivery uncertain"),
            Semantic::Sent(bounds, dispatch_ms) => {
                if !Self::WINDOWS {
                    self.desktop.guard(false)?;
                }
                let gate_ms = ms(start).saturating_sub(dispatch_ms);
                let settle_ms = if Self::WINDOWS {
                    0
                } else {
                    self.settle(None)?.0
                };
                return Ok(response(
                    frame,
                    p.noise,
                    rect,
                    gate_ms,
                    Decision::Dispatched {
                        track: D::TRACK,
                        bounds: Some(bounds),
                        dispatch_ms,
                        settle_ms,
                        pointer_unchanged: None,
                        delivery: None,
                    },
                ));
            }
            Semantic::Absent(_) => {}
        }
        self.desktop.guard(true)?;
        if Self::WINDOWS {
            // A UIA provider walk can block long enough to invalidate the point.
            frame = self.observe()?;
            if frame.revision != p.frame.revision
                || self.gate.roi_changed(&p.image, self.ring.latest(), point).0
            {
                return Ok(stale(frame, p.noise, None));
            }
            p.noise = p.noise.max(frame.mad);
            self.desktop.guard(false)?;
            rect = self.desktop.window_rect();
        }
        let track = if Self::WINDOWS {
            Track::Win32Pixel
        } else {
            Track::X11Pixel
        };
        let before = self.desktop.pointer()?;
        let gate_ms = ms(start);
        let dispatch = Instant::now();
        if let Some(reason) = self.desktop.pixel(p.op, point, value)? {
            return Ok(response(
                frame,
                p.noise,
                rect,
                gate_ms,
                Decision::Blocked {
                    reason: reason.into(),
                    track,
                    settle_ms: None,
                },
            ));
        }
        self.desktop.guard(false)?;
        let unchanged = before == self.desktop.pointer()?;
        let dispatch_ms = ms(dispatch);
        let (settle_ms, delivery) = self.settle(Some(point))?;
        Ok(response(
            frame,
            p.noise,
            rect,
            gate_ms,
            Decision::Dispatched {
                track,
                bounds: None,
                dispatch_ms,
                settle_ms,
                pointer_unchanged: Some(unchanged),
                delivery: Some(delivery),
            },
        ))
    }

    fn handle(&mut self, command: Command) -> Result<Response> {
        match command {
            Command::Read => {
                self.desktop.guard(true)?;
                let contents = self.desktop.read()?;
                self.desktop.guard(false)?;
                Ok(Response::Read(contents))
            }
            Command::ActSemantic { op, target, value } => {
                self.fast(op, &target, value.as_ref().and_then(|v| v.as_str()))
            }
            Command::Prepare { op, target } => self.prepare(op, target),
            Command::Commit { seq, point, value } => {
                let result = self.commit(seq, point, value.as_ref().and_then(|v| v.as_str()));
                self.ring.release_image();
                result
            }
        }
    }

    pub fn run(mut self) -> Result<()> {
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            for line in io::stdin().lines() {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let period = Duration::from_millis(50);
        let mut next = Instant::now();
        loop {
            let line = if self.pending.is_some() {
                match rx.recv_timeout(next.saturating_duration_since(Instant::now())) {
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        next = Instant::now() + period;
                        self.observe()?;
                        continue;
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Ok(line) => line,
                }
            } else if let Ok(line) = rx.recv() {
                line
            } else {
                break;
            };
            let command = serde_json::from_str(&line?)?;
            let response = self.handle(command)?;
            crate::emit(&response)?;
            next = Instant::now() + period;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;
    use serde_json::json;
    use std::{
        cell::{Cell, RefCell},
        collections::VecDeque,
    };

    struct Mock<const WINDOWS: bool> {
        images: RefCell<VecDeque<RgbImage>>,
        sent: Cell<u32>,
        unsafe_target: bool,
    }

    impl<const WINDOWS: bool> Desktop for Mock<WINDOWS> {
        const TRACK: Track = if WINDOWS { Track::Uia } else { Track::Atspi };
        fn guard(&mut self, _: bool) -> Result<()> {
            Ok(())
        }
        fn capture(&self) -> Result<RgbImage> {
            Ok(self
                .images
                .borrow_mut()
                .pop_front()
                .expect("unexpected capture"))
        }
        fn read(&self) -> Result<Contents> {
            Ok(Contents::default())
        }
        fn semantic(
            &self,
            _: Op,
            target: &str,
            _: Option<&str>,
            _: Option<Point>,
        ) -> Result<Semantic> {
            Ok(if self.unsafe_target {
                Semantic::Unsafe("Inactive control")
            } else if target == "matched" {
                Semantic::Sent([0, 0, 10, 10], 0)
            } else {
                Semantic::Absent("No AT-SPI accessibility tree")
            })
        }
        fn wait_for_frame(&self, _: Instant, _: Duration) -> bool {
            !self.images.borrow().is_empty()
        }
        fn pointer(&self) -> Result<(i32, i32)> {
            Ok((1, 2))
        }
        fn pixel(&self, op: Op, _: Point, value: Option<&str>) -> Result<Option<&'static str>> {
            if op == Op::Fill && !value.is_some_and(str::is_ascii) {
                return Ok(Some("Unmappable character"));
            }
            self.sent.set(self.sent.get() + 1);
            Ok(None)
        }
    }

    fn image(kind: char) -> RgbImage {
        let mut frame = RgbImage::from_pixel(600, 400, Rgb([255; 3]));
        let (xs, ys) = match kind {
            'b' => return frame,
            'r' => (95..=105, 95..=105),
            'f' => (300..=500, 200..=300),
            _ => panic!(),
        };
        for x in xs {
            for y in ys.clone() {
                frame[(x, y)] = Rgb([0; 3]);
            }
        }
        frame
    }

    fn worker<const WINDOWS: bool>(frames: &str) -> Worker<Mock<WINDOWS>> {
        Worker::new(
            Mock {
                images: RefCell::new(frames.chars().map(image).collect()),
                sent: Cell::new(0),
                unsafe_target: false,
            },
            ChangeGate::new(1.2, 3.),
        )
    }
    fn commit(seq: u64) -> Command {
        Command::Commit {
            seq,
            point: Point { x: 100, y: 100 },
            value: Some(json!("é")),
        }
    }
    fn prepare(op: Op) -> Command {
        Command::Prepare {
            op,
            target: "Title".into(),
        }
    }

    #[test]
    fn tier_one_and_read_never_sample() {
        let mut w = worker::<false>("");
        assert_eq!(
            serde_json::to_value(w.handle(Command::Read).unwrap()).unwrap(),
            json!({"hasA11y":false,"fields":{},"text":""})
        );
        for (target, decision) in [("matched", "dispatched"), ("other", "fallback")] {
            let r = serde_json::to_value(
                w.handle(Command::ActSemantic {
                    op: Op::Click,
                    target: target.into(),
                    value: None,
                })
                .unwrap(),
            )
            .unwrap();
            assert_eq!(r["decision"], decision);
            assert!(w.pending.is_none() && !w.ring.has_image());
        }
    }

    #[test]
    fn pixel_delivery_needs_reaction_then_two_stable_frames() {
        for (frames, expected) in [
            ("bbbbbbbbbb", "uncertain"),
            ("rbrbrbrbrb", "uncertain"),
            ("brrr", "confirmed_visual"),
            ("fff", "confirmed_visual"),
        ] {
            let mut w = worker::<false>(&format!("bb{frames}"));
            w.handle(prepare(Op::Click)).unwrap();
            let r = serde_json::to_value(w.handle(commit(1)).unwrap()).unwrap();
            assert_eq!(r["delivery"], expected);
            assert_eq!(r["track"], "x11_pixel");
            assert_eq!(r["pointerUnchanged"], true);
            assert_eq!(w.desktop.sent.get(), 1);
            assert!(w.pending.is_none() && !w.ring.has_image());
            assert!(w.handle(commit(1)).is_err());
        }
    }

    #[test]
    fn blocked_stale_and_expired_never_dispatch_and_always_release() {
        for (frames, unsafe_target, reason) in [
            ("bb", false, "Unmappable character"),
            ("bb", true, "Inactive control"),
            ("br", false, "target_roi_changed"),
            ("bf", false, "window_changed"),
        ] {
            let mut w = worker::<false>(frames);
            w.desktop.unsafe_target = unsafe_target;
            w.handle(prepare(Op::Fill)).unwrap();
            let r = serde_json::to_value(w.handle(commit(1)).unwrap()).unwrap();
            assert_eq!(r["reason"], reason);
            assert_eq!(
                r["decision"],
                if frames == "bb" { "blocked" } else { "stale" }
            );
            assert_eq!(w.desktop.sent.get(), 0);
            assert!(w.pending.is_none() && !w.ring.has_image());
        }
        let mut w = worker::<false>("b");
        w.handle(prepare(Op::Click)).unwrap();
        assert!(w.handle(commit(2)).is_err());
        assert!(w.pending.is_none() && !w.ring.has_image());
    }

    #[test]
    fn windows_rechecks_pixels_after_provider_lookup() {
        let mut w = worker::<true>("bbr");
        w.handle(prepare(Op::Click)).unwrap();
        let r = serde_json::to_value(w.handle(commit(1)).unwrap()).unwrap();
        assert_eq!(r["decision"], "stale");
        assert_eq!(r["observed"], 2);
        assert_eq!(w.desktop.sent.get(), 0);
    }
}
