use super::Surface;
use crate::protocol::Rect;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{
    collections::VecDeque,
    io,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tiny_skia::{
    Color, FillRule, GradientStop, LineJoin, LinearGradient, Paint, Path, PathBuilder, Pixmap,
    PixmapMut, PixmapPaint, Point, SpreadMode, Stroke, Transform,
};
use windows::{
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        UI::{HiDpi::*, WindowsAndMessaging::*},
    },
    core::w,
};

const MARGIN: i32 = 56;
type Rgb = [u8; 3];
const GREEN: Rgb = [22, 202, 148];
const SKY: Rgb = [41, 181, 255];

#[derive(Deserialize)]
#[serde(tag = "event", rename_all = "lowercase")]
enum Event {
    Bind {
        rect: Rect,
    },
    Locate {
        tier: u8,
    },
    Move {
        x: i32,
        y: i32,
        tier: u8,
        label: Option<String>,
        #[serde(rename = "box")]
        bounds: Option<Rect>,
    },
    Click,
    Fill,
    Stale,
    Takeover,
    Done,
}

struct Overlay {
    hwnd: HWND,
    rect: Rect,
    surface: Option<Surface>,
    pending: VecDeque<Event>,
    phase: Event,
    aborted: bool,
    started: f32,
    hold: f32,
    fade: f32,
    frames: usize,
    from: Point,
    cursor: Point,
    destination: Point,
    accent: Rgb,
    highlight: Option<Path>,
    caption: Pixmap,
}

impl Overlay {
    fn new() -> Result<Self> {
        let styles =
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
        let hwnd = unsafe {
            SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)?;
            let hwnd = CreateWindowExW(
                styles,
                w!("STATIC"),
                w!("CU Cursor Overlay"),
                WS_POPUP,
                0,
                0,
                1,
                1,
                None,
                None,
                None,
                None,
            )?;
            ensure!(
                (GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & styles.0) == styles.0,
                "Unsafe overlay styles"
            );
            hwnd
        };
        Ok(Self {
            hwnd,
            rect: [0; 4],
            surface: None,
            pending: VecDeque::new(),
            phase: Event::Done,
            aborted: false,
            started: 0.,
            hold: 0.,
            fade: f32::INFINITY,
            frames: 0,
            from: Point::default(),
            cursor: Point::default(),
            destination: Point::default(),
            accent: GREEN,
            highlight: None,
            caption: text("CU")?,
        })
    }

    fn receive(&mut self, event: Event) -> Result<()> {
        if self.aborted {
            return Ok(());
        }
        if let Event::Bind { rect } = event {
            let [x, y, w, h] = rect;
            ensure!(
                w > 0 && h > 0 && i64::from(w) * i64::from(h) <= 4096 * 4096,
                "Unsupported window dimensions"
            );
            if self.surface.is_none() {
                self.cursor = Point::from_xy(32., (h - 38).max(30) as f32);
                self.destination = self.cursor;
            }
            if rect[2..] != self.rect[2..] {
                self.surface = Some(Surface::new(w + 2 * MARGIN, h + 2 * MARGIN)?);
            }
            self.rect = rect;
            unsafe {
                SetWindowPos(
                    self.hwnd,
                    Some(HWND_TOPMOST),
                    x - MARGIN,
                    y - MARGIN,
                    w + 2 * MARGIN,
                    h + 2 * MARGIN,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                )?;
            }
        } else {
            if matches!(event, Event::Takeover) {
                self.aborted = true;
                self.pending.clear();
                self.hold = 0.;
            }
            self.pending.push_back(event);
        }
        Ok(())
    }

    fn apply(&mut self, event: Event, now: f32) -> Result<()> {
        if matches!(event, Event::Done) {
            self.fade = self.fade.min(now);
            return Ok(());
        }
        self.fade = f32::INFINITY;
        if matches!(event, Event::Click | Event::Fill) {
            self.phase = event;
            self.hold = self.started + 690.;
            return Ok(());
        }
        self.started = now;
        self.from = self.cursor;
        match &event {
            Event::Locate { tier } => {
                self.accent = if *tier == 1 { GREEN } else { SKY };
                self.caption = text(&format!("CU  ·  Tier {tier}"))?;
                self.highlight = None;
            }
            Event::Move {
                x,
                y,
                tier,
                label,
                bounds,
            } => {
                self.accent = if *tier == 1 { GREEN } else { SKY };
                self.destination = Point::from_xy(*x as f32, *y as f32);
                let label = label.as_deref().unwrap_or("Working");
                let short = if label.chars().count() > 26 {
                    label.chars().take(25).collect::<String>() + "…"
                } else {
                    label.into()
                };
                self.caption = text(&format!("CU  ·  {short}"))?;
                let [x, y, w, h] = bounds.unwrap_or([x - 30, y - 16, 60, 32]);
                self.highlight = Some(rounded(
                    (x - 3) as f32,
                    (y - 3) as f32,
                    (w + 6) as f32,
                    (h + 6) as f32,
                    10.,
                ));
            }
            Event::Stale | Event::Takeover => {
                let stop = matches!(event, Event::Takeover);
                self.accent = if stop { [255, 93, 91] } else { [255, 179, 51] };
                self.caption = text(if stop {
                    "User Takeover · Aborted"
                } else {
                    "UI Changed · Relocating"
                })?;
                self.highlight = Some(rounded(
                    1.,
                    1.,
                    self.rect[2] as f32 - 2.,
                    self.rect[3] as f32 - 2.,
                    10.,
                ));
                self.hold = now + if stop { 640. } else { 480. };
                if stop {
                    self.fade = self.hold;
                }
            }
            _ => {}
        }
        self.phase = event;
        Ok(())
    }

    fn render(&mut self, now: f32) -> Result<()> {
        let Some(surface) = self.surface.as_mut() else {
            return Ok(());
        };
        let [left, top, width, height] = self.rect;
        let size = SIZE {
            cx: width + 2 * MARGIN,
            cy: height + 2 * MARGIN,
        };
        let dst = POINT {
            x: left - MARGIN,
            y: top - MARGIN,
        };
        let margin = MARGIN as f32;
        let translate = Transform::from_translate(margin, margin);
        let mut canvas = PixmapMut::from_bytes(surface.pixels(), size.cx as u32, size.cy as u32)
            .context("Invalid overlay bitmap")?;
        canvas.fill(Color::TRANSPARENT);
        let age = now - self.started;
        let pulse = 0.5 + 0.5 * (age / 145.).sin();
        if matches!(self.phase, Event::Move { .. } | Event::Click | Event::Fill) {
            let t = 1. - (1. - unit(age / 220.)).powi(3);
            self.cursor = self.from + (self.destination - self.from) * Point::from_xy(t, t);
        }
        let accent = self.accent;
        if let Some(path) = &self.highlight {
            let glow = if matches!(self.phase, Event::Fill) {
                (std::f32::consts::PI * unit((age - 220.) / 435.)).sin()
            } else {
                0.32 * pulse
            };
            for width in [15., 12., 9., 6.] {
                stroke(
                    &mut canvas,
                    path,
                    accent,
                    0.045 + glow * 0.035,
                    width,
                    translate,
                );
            }
            fill(&mut canvas, path, accent, 0.045 + 0.15 * glow, translate);
            stroke(
                &mut canvas,
                path,
                accent,
                0.72 + 0.26 * pulse,
                2.4,
                translate,
            );
        }
        let Point { x, y } = self.cursor;
        if matches!(self.phase, Event::Click) && age > 220. {
            for delay in [0., 80.] {
                let t = unit((age - 220. - delay) / 365.);
                let radius = 6. + 38. * (1. - (1. - t).powi(2));
                stroke(
                    &mut canvas,
                    &PathBuilder::from_circle(x, y, radius).unwrap(),
                    accent,
                    1. - t,
                    3. - t,
                    translate,
                );
            }
        }
        let retract = if matches!(self.phase, Event::Takeover) {
            unit(age / 470.)
        } else {
            0.
        };
        let bob = if matches!(self.phase, Event::Locate { .. }) {
            2. * (age / 160.).sin()
        } else {
            0.
        };
        let scale =
            1. - 0.2 * (std::f32::consts::PI * unit((age - 220.) / 175.)).sin() - 0.4 * retract;
        let arrow_transform = Transform::from_row(
            scale,
            0.,
            0.,
            scale,
            x + margin + 24. * retract,
            y + margin + 23. * retract + bob,
        );
        let mut arrow = PathBuilder::new();
        arrow.move_to(0., 0.);
        for (ax, ay) in [
            (3., 29.),
            (10., 22.),
            (16., 34.),
            (22., 31.),
            (16., 19.),
            (27., 18.),
        ] {
            arrow.line_to(ax, ay);
        }
        arrow.close();
        let arrow = arrow.finish().unwrap();
        let opacity = 1. - retract;
        stroke(
            &mut canvas,
            &arrow,
            [0; 3],
            0.28 * opacity,
            6.,
            arrow_transform.post_translate(1., 2.),
        );
        stroke(
            &mut canvas,
            &arrow,
            accent,
            0.2 * opacity,
            8.,
            arrow_transform,
        );
        let ocean = Paint {
            shader: LinearGradient::new(
                Point::from_xy(0., 0.),
                Point::from_xy(14., 34.),
                vec![
                    GradientStop::new(0., color([32, 238, 220], opacity)),
                    GradientStop::new(1., color([4, 120, 202], opacity)),
                ],
                SpreadMode::Pad,
                Transform::identity(),
            )
            .unwrap(),
            ..Default::default()
        };
        canvas.fill_path(&arrow, &ocean, FillRule::Winding, arrow_transform, None);
        stroke(&mut canvas, &arrow, [255; 3], opacity, 2.4, arrow_transform);
        let len = self.caption.width() as f32 + 42.;
        let px = (if x + 24. + len > width as f32 + margin - 6. {
            x - len - 12.
        } else {
            x + 24.
        })
        .max(4. - margin);
        let py = if y + 58. > height as f32 + margin - 6. {
            y - 38.
        } else {
            y + 26.
        };
        let pill = rounded(px, py, len, 32., 16.);
        fill(
            &mut canvas,
            &pill,
            [0; 3],
            0.18,
            translate.post_translate(0., 3.),
        );
        fill(&mut canvas, &pill, [11, 31, 48], 0.96, translate);
        stroke(&mut canvas, &pill, accent, 0.85, 1.4, translate);
        fill(
            &mut canvas,
            &PathBuilder::from_circle(px + 15., py + 16., 4.).unwrap(),
            accent,
            1.,
            translate,
        );
        canvas.draw_pixmap(
            (px + 26.) as i32,
            (py + 16.) as i32 - self.caption.height() as i32 / 2,
            self.caption.as_ref(),
            &PixmapPaint::default(),
            translate,
            None,
        );
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: (255. * (1. - unit((now - self.fade) / 220.))) as u8,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        unsafe {
            UpdateLayeredWindow(
                self.hwnd,
                None,
                Some(&dst),
                Some(&size),
                Some(surface.dc),
                Some(&POINT::default()),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            )?;
            self.frames += 1;
            SetPropW(
                self.hwnd,
                w!("CU.RenderedFrames"),
                Some(HANDLE(self.frames as _)),
            )?;
        }
        Ok(())
    }
}

fn unit(x: f32) -> f32 {
    x.clamp(0., 1.)
}
// Write premultiplied BGRA directly into the 32-bit DIB.
fn color([r, g, b]: Rgb, a: f32) -> Color {
    Color::from_rgba8(b, g, r, (unit(a) * 255.) as u8)
}
fn fill(canvas: &mut PixmapMut, path: &Path, rgb: Rgb, a: f32, transform: Transform) {
    let mut paint = Paint::default();
    paint.set_color(color(rgb, a));
    canvas.fill_path(path, &paint, FillRule::Winding, transform, None);
}
fn stroke(canvas: &mut PixmapMut, path: &Path, rgb: Rgb, a: f32, width: f32, transform: Transform) {
    let mut paint = Paint::default();
    paint.set_color(color(rgb, a));
    let style = Stroke {
        width,
        line_join: LineJoin::Round,
        ..Default::default()
    };
    canvas.stroke_path(path, &paint, &style, transform, None);
}
fn rounded(x: f32, y: f32, w: f32, h: f32, r: f32) -> Path {
    let mut path = PathBuilder::new();
    path.move_to(x + r, y);
    path.line_to(x + w - r, y);
    path.quad_to(x + w, y, x + w, y + r);
    path.line_to(x + w, y + h - r);
    path.quad_to(x + w, y + h, x + w - r, y + h);
    path.line_to(x + r, y + h);
    path.quad_to(x, y + h, x, y + h - r);
    path.line_to(x, y + r);
    path.quad_to(x, y, x + r, y);
    path.close();
    path.finish().unwrap()
}

fn text(label: &str) -> Result<Pixmap> {
    let data: Vec<u16> = label.encode_utf16().collect();
    let mut mask = Surface::new(1024, 40)?;
    mask.pixels().fill(0);
    let mut size = SIZE::default();
    unsafe {
        let font = CreateFontW(
            -14,
            0,
            0,
            0,
            FW_SEMIBOLD.0 as i32,
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            ANTIALIASED_QUALITY,
            0,
            w!("Segoe UI"),
        );
        ensure!(!font.is_invalid(), "CreateFontW failed");
        let old = SelectObject(mask.dc, font.into());
        SetTextColor(mask.dc, COLORREF(0xffffff));
        SetBkMode(mask.dc, TRANSPARENT);
        let measured = GetTextExtentPoint32W(mask.dc, &data, &mut size);
        let written = TextOutW(mask.dc, 0, 0, &data);
        SelectObject(mask.dc, old);
        let _ = DeleteObject(font.into());
        measured.ok()?;
        written.ok()?;
    }
    let mut out = Pixmap::new(size.cx.clamp(1, 1024) as u32, size.cy.clamp(1, 40) as u32)
        .context("Caption too large")?;
    let width = out.width() as usize;
    let bytes = mask.pixels();
    for (i, px) in out.data_mut().as_chunks_mut::<4>().0.iter_mut().enumerate() {
        px.fill(bytes[(i / width * 1024 + i % width) * 4]);
    }
    Ok(out)
}

pub fn run() -> Result<()> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in io::stdin().lines().map_while(Result::ok) {
            if let Ok(event) = serde_json::from_str(&line)
                && tx.send(event).is_err()
            {
                return;
            }
        }
        drop(tx);
        thread::sleep(Duration::from_millis(2500));
        std::process::exit(0)
    });
    let mut overlay = Overlay::new()?;
    let start = Instant::now();
    let mut ending = false;
    let mut next = Instant::now();
    loop {
        unsafe {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                if msg.message == WM_QUIT {
                    return Ok(());
                }
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        loop {
            match rx.try_recv() {
                Ok(event) => overlay.receive(event)?,
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => {
                    ending = true;
                    break;
                }
            }
        }
        let now = start.elapsed().as_secs_f32() * 1000.;
        while now >= overlay.hold
            && let Some(event) = overlay.pending.pop_front()
        {
            overlay.apply(event, now)?;
        }
        if ending && overlay.pending.is_empty() && now >= overlay.hold {
            if overlay.surface.is_none() || now >= overlay.fade + 240. {
                break;
            }
            overlay.fade = overlay.fade.min(now);
        }
        if now < overlay.fade + 300. {
            overlay.render(now)?;
        }
        next = (next + Duration::from_micros(16667)).max(Instant::now());
        thread::sleep(next.saturating_duration_since(Instant::now()));
    }
    unsafe {
        DestroyWindow(overlay.hwnd)?;
    }
    Ok(())
}
