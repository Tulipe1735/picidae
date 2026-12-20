//! AppKit 首版只对后台窗口进行语义操作。未实现的路径不投递全局输入。
mod ax;
mod guard;
use crate::{
    Selector,
    protocol::{Contents, Op, Point, Rect, Track},
    unique,
    worker::{Desktop, Semantic, ms},
};
use accessibility_sys::{AXIsProcessTrusted, kAXErrorSuccess};
use anyhow::{Context, Result, bail, ensure};
use ax::Element;
pub(crate) use guard::stop;
use image::RgbImage;
use objc2::rc::autoreleasepool;
use objc2_app_kit::NSWorkspace;
use std::{
    cell::Cell,
    mem::{MaybeUninit, size_of},
    time::{Duration, Instant},
};

pub fn capabilities(mut caps: serde_json::Value) -> serde_json::Value {
    caps["accessibility"] = unsafe { AXIsProcessTrusted() }.into();
    caps["semantic"] = true.into();
    caps["vision"] = false.into();
    caps
}

type Birth = (u64, u64);

fn birth(pid: i32) -> Result<Birth> {
    let mut proc = MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let len = size_of::<libc::proc_bsdinfo>() as i32;
    let read = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            proc.as_mut_ptr().cast(),
            len,
        )
    };
    ensure!(read == len, "Window disappeared");
    let proc = unsafe { proc.assume_init() };
    Ok((proc.pbi_start_tvsec, proc.pbi_start_tvusec))
}

fn process_name(pid: i32) -> Result<String> {
    let mut name = [0u8; 1024];
    let n = unsafe { libc::proc_name(pid, name.as_mut_ptr().cast(), name.len() as u32) };
    ensure!(n > 0, "Process changed");
    Ok(std::str::from_utf8(&name[..n as usize])?.into())
}

pub struct Window {
    pid: i32,
    birth: Birth,
    title: String,
    app: Element,
    window: Element,
    uncertain: Cell<bool>,
}

struct Control {
    name: String,
    role: String,
    el: Element,
}

fn label(el: &Element) -> Result<String> {
    for attr in ["AXTitle", "AXDescription", "AXIdentifier"] {
        if let Some(s) = el.string(attr)?
            && !s.is_empty()
        {
            return Ok(s);
        }
    }
    if let Some(title) = el.element("AXTitleUIElement")? {
        return Ok(title.string("AXValue")?.unwrap_or_default());
    }
    Ok(String::new())
}

fn local([x, y, w, h]: Rect, [left, top, width, height]: Rect) -> Option<Rect> {
    let x = x.checked_sub(left)?;
    let y = y.checked_sub(top)?;
    (x >= 0
        && y >= 0
        && w > 0
        && h > 0
        && x.checked_add(w)? <= width
        && y.checked_add(h)? <= height)
        .then_some([x, y, w, h])
}

impl Window {
    pub fn open(selector: Selector) -> Result<Self> {
        ensure!(
            unsafe { AXIsProcessTrusted() },
            "Accessibility permission required"
        );
        guard::init_audit()?;
        let pids = if selector.pid != 0 {
            vec![i32::try_from(selector.pid)?]
        } else {
            autoreleasepool(|_| {
                NSWorkspace::sharedWorkspace()
                    .runningApplications()
                    .to_vec()
                    .iter()
                    .map(|app| app.processIdentifier())
                    .filter(|&pid| pid > 0)
                    .collect()
            })
        };
        let mut matches = Vec::new();
        for pid in pids {
            if !selector.process.is_empty()
                && process_name(pid).ok().as_ref() != Some(&selector.process)
            {
                continue;
            }
            let app = Element::app(pid)?;
            let windows = match app.children("AXWindows", 256) {
                Ok(windows) => windows,
                Err(_) if selector.pid == 0 => continue,
                Err(e) => return Err(e),
            };
            for window in windows {
                let Some(title) = window.string("AXTitle")? else {
                    continue;
                };
                if selector.matches(pid as u32, &title, || process_name(pid))? {
                    matches.push(Self {
                        pid,
                        birth: birth(pid)?,
                        app: app.clone(),
                        window,
                        uncertain: Cell::new(false),
                        title,
                    })
                }
            }
        }
        let bound = unique(matches)?;
        bound.verify()?;
        guard::watch(bound.pid, bound.title.clone())?;
        bound.verify()?;
        Ok(bound)
    }

    fn by_title(app: &Element, title: &str) -> Result<Element> {
        let mut matches = vec![];
        for win in app.children("AXWindows", 256)? {
            if win.string("AXTitle")?.as_deref() == Some(title) {
                matches.push(win);
            }
        }
        unique(matches)
    }

    fn verify(&self) -> Result<()> {
        guard::check_cancelled();
        ensure!(
            unsafe { AXIsProcessTrusted() },
            "Accessibility permission required"
        );
        ensure!(birth(self.pid)? == self.birth, "Process changed");
        ensure!(
            Self::by_title(&self.app, &self.title)? == self.window
                && self.window.pid()? == self.pid,
            "Window changed"
        );
        ensure!(
            self.app.flag("AXHidden")? == Some(false)
                && self.window.flag("AXMinimized")? == Some(false),
            "Window hidden"
        );
        match self.app.flag("AXFrontmost")? {
            Some(true) => guard::stop("User takeover"),
            None => bail!("Unknown foreground window"),
            Some(false) => {
                guard::check_cancelled();
                Ok(())
            }
        }
    }

    // 遍历预算耗尽时拒绝继续，避免把部分结果当成唯一命中。
    fn controls(&self) -> Result<Vec<Control>> {
        let mut stack = vec![(self.window.clone(), 0)];
        let mut out = vec![];
        let start = Instant::now();
        let mut remaining = 2000;
        while let Some((el, depth)) = stack.pop() {
            guard::check_cancelled();
            ensure!(
                depth <= 40 && start.elapsed() < Duration::from_secs(2),
                "AX traversal limit exceeded"
            );
            let role = el.string("AXRole")?.context("Unknown AX role")?;
            if role == "AXSheet" || role == "AXDialog" {
                bail!("Window blocked by modal surface")
            }
            if matches!(
                role.as_str(),
                "AXButton" | "AXCheckBox" | "AXTextField" | "AXTextArea" | "AXStaticText"
            ) {
                if el.string("AXSubrole")?.as_deref() != Some("AXSecureTextField") {
                    out.push(Control {
                        name: label(&el)?,
                        role,
                        el,
                    });
                }
            } else {
                let children = el.children("AXChildren", remaining)?;
                remaining -= children.len();
                stack.extend(children.into_iter().rev().map(|child| (child, depth + 1)));
            }
        }
        Ok(out)
    }
}

impl Desktop for Window {
    const TRACK: Track = Track::Ax;
    fn guard(&mut self, _: bool) -> Result<()> {
        self.verify()
    }
    fn read(&self) -> Result<Contents> {
        let mut contents = Contents {
            has_a11y: true,
            ..Default::default()
        };
        let mut lines = vec![];
        for control in self.controls()? {
            match control.role.as_str() {
                "AXStaticText" => {
                    if let Some(text) = control.el.string("AXValue")? {
                        lines.push(text)
                    }
                }
                "AXTextField" | "AXTextArea" if !control.name.is_empty() => {
                    if let Some(value) = control.el.string("AXValue")? {
                        ensure!(
                            contents.fields.insert(control.name, value).is_none(),
                            "Ambiguous AX field"
                        );
                    }
                }
                _ => {}
            }
        }
        contents.text = lines.join("\n");
        Ok(contents)
    }
    fn semantic(
        &self,
        op: Op,
        target: &str,
        value: Option<&str>,
        point: Option<Point>,
    ) -> Result<Semantic> {
        ensure!(
            point.is_none() && !target.is_empty(),
            "Unsupported AX target"
        );
        if self.uncertain.get() {
            return Ok(Semantic::Unsafe("Previous AX delivery uncertain"));
        }
        let mut hits = self.controls()?.into_iter().filter(|c| {
            c.name == target
                && match op {
                    Op::Fill => matches!(c.role.as_str(), "AXTextField" | "AXTextArea"),
                    Op::Click => matches!(c.role.as_str(), "AXButton" | "AXCheckBox"),
                }
        });
        let Some(control) = hits.next() else {
            return Ok(Semantic::Absent("No matching AX control"));
        };
        if hits.next().is_some() {
            return Ok(Semantic::Unsafe("Ambiguous AX control"));
        }
        let el = control.el;
        let text = match op {
            Op::Fill if el.writable()? => Some(value.context("Missing field value")?),
            Op::Click
                if !target.ends_with('…') && !target.ends_with("...") && el.can_press()? =>
            {
                None
            }
            _ => return Ok(Semantic::Unsafe("Unsupported or read-only AX control")),
        };
        let Some(rect) = local(el.rect()?, self.window.rect()?) else {
            return Ok(Semantic::Unsafe("Control outside window"));
        };
        // 不依靠名称或坐标跨窗口重新绑定。最后一次检查紧邻实际提交。
        if el.pid()? != self.pid
            || el.element("AXWindow")?.as_ref() != Some(&self.window)
            || el.flag("AXEnabled")? != Some(true)
            || label(&el)? != target
        {
            return Ok(Semantic::Unsafe("Inactive or changed AX control"));
        }
        let send = el.prepare(text);
        self.verify()?;
        guard::record("dispatch", Some(op))?;
        guard::check_cancelled();
        let start = Instant::now();
        let code = send();
        let elapsed = ms(start);
        guard::record("returned", Some(op))?;
        // AX 超时也可能已经生效，绝不能再次补发。
        if code != kAXErrorSuccess
            || text.is_some_and(|s| el.string("AXValue").ok().flatten().as_deref() != Some(s))
        {
            self.uncertain.set(true);
            return Ok(Semantic::Uncertain(rect, elapsed));
        }
        Ok(Semantic::Sent(rect, elapsed))
    }
    fn capture(&self) -> Result<RgbImage> {
        bail!("Unsupported macOS visual capture")
    }
    fn pointer(&self) -> Result<(i32, i32)> {
        bail!("Unsupported macOS pointer input")
    }
    fn pixel(&self, _: Op, _: Point, _: Option<&str>) -> Result<Option<&'static str>> {
        Ok(Some("Unsupported macOS pixel input"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_admit_controls_inside_bound_window() {
        let r = [-350, 42, 600, 300];
        assert_eq!(local([-325, 52, 34, 20], r), Some([25, 10, 34, 20]));
        assert_eq!(local([-325, 52, 600, 20], r), None);
        assert_eq!(local([i32::MAX, 52, 1, 1], r), None);
        assert_eq!(local([-325, 52, 34, 0], r), None);
    }
}
