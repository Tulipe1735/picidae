mod change_gate;
#[cfg(target_os = "macos")]
mod macos;
mod protocol;
#[cfg(windows)]
mod win32;
#[cfg(all(test, not(windows)))]
#[path = "win32/pixel.rs"]
mod win32_pixel;
mod worker;
#[cfg(target_os = "linux")]
mod x11;
#[cfg(all(test, not(target_os = "linux")))]
#[path = "x11/pixel.rs"]
mod x11_pixel;

use anyhow::{Result, bail, ensure};
use protocol::Response;
use regex::Regex;
use std::{
    env,
    io::{self, Write},
    process,
    sync::atomic::{AtomicBool, Ordering},
};

#[cfg(target_os = "macos")]
use macos as host;
#[cfg(windows)]
use win32 as host;
#[cfg(target_os = "linux")]
use x11 as host;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const PLATFORM: &str = if cfg!(windows) {
    "win32"
} else if cfg!(target_os = "macos") {
    "macos"
} else {
    "x11"
};

fn capabilities() -> serde_json::Value {
    let caps = serde_json::json!({
        "os":env::consts::OS,"platforms":[PLATFORM],"overlay":cfg!(windows),"version":VERSION
    });
    #[cfg(target_os = "macos")]
    let caps = macos::capabilities(caps);
    caps
}

#[derive(Default)]
struct Selector {
    pid: u32,
    title: String,
    pattern: Option<Regex>,
    process: String,
    #[cfg(target_os = "macos")]
    ax_mode: macos::AxMode,
}

impl Selector {
    fn matches(
        &self,
        pid: u32,
        title: &str,
        process: impl FnOnce() -> Result<String>,
    ) -> Result<bool> {
        if pid == 0
            || (self.pid != 0 && self.pid != pid)
            || title.is_empty()
            || (!self.title.is_empty() && self.title != title)
            || self.pattern.as_ref().is_some_and(|r| !r.is_match(title))
        {
            return Ok(false);
        }
        if self.process.is_empty() {
            return Ok(true);
        }
        let actual = process()?;
        Ok(if cfg!(windows) {
            actual.to_lowercase() == self.process.to_lowercase()
        } else {
            actual == self.process
        })
    }
}

fn unique<T>(items: impl IntoIterator<Item = T>) -> Result<T> {
    let mut iter = items.into_iter();
    match (iter.next(), iter.next()) {
        (Some(item), None) => Ok(item),
        _ => bail!("Missing or ambiguous target"),
    }
}

fn emit(message: &Response) -> Result<()> {
    let line = serde_json::to_string(message)?;
    // A watcher and the command thread may notice the same takeover.
    // Serialize their terminal response with any in-flight stdout write.
    static FINISHED: AtomicBool = AtomicBool::new(false);
    let mut out = io::stdout().lock();
    if FINISHED.load(Ordering::Relaxed) {
        return Ok(());
    }
    if matches!(
        message,
        Response::Interrupted { .. } | Response::Error { .. }
    ) {
        FINISHED.store(true, Ordering::Relaxed);
    }
    writeln!(out, "{line}")?;
    out.flush()?;
    Ok(())
}

// Watchers must be able to interrupt even a stalled accessibility call.
fn interrupt(reason: &str) -> ! {
    let _ = emit(&Response::Interrupted {
        interrupted: reason.into(),
    });
    // 先通知上层取消推理，再允许已有的单窗采集完成清理。
    #[cfg(target_os = "macos")]
    if !macos::finish_capture() {
        process::exit(2)
    }
    process::exit(0)
}

fn run() -> Result<()> {
    let mut args = env::args().skip(1);
    match args.next().as_deref() {
        Some("--version") => println!("picidae-native {VERSION}"),
        Some("capabilities") => println!("{}", capabilities()),
        Some("overlay") => {
            #[cfg(windows)]
            win32::overlay::run()?;
        }
        Some("worker") => {
            let mut selector = Selector::default();
            let mut platform = String::new();
            let mut mad: f64 = 1.2;
            let mut roi: f64 = 3.;
            while let Some(flag) = args.next() {
                let Some(value) = args.next() else {
                    bail!("Missing option value")
                };
                match flag.as_str() {
                    "--platform" => platform = value,
                    "--pid" => selector.pid = value.parse()?,
                    "--title" => selector.title = value,
                    "--title-pattern" if value.is_empty() => selector.pattern = None,
                    "--title-pattern" => selector.pattern = Some(Regex::new(&value)?),
                    "--process-name" => selector.process = value,
                    #[cfg(target_os = "macos")]
                    "--ax-mode" => selector.ax_mode = value.parse()?,
                    "--mad-threshold" => mad = value.parse()?,
                    "--roi-threshold" => roi = value.parse()?,
                    _ => bail!("Unknown worker option"),
                }
            }
            ensure!(
                platform == PLATFORM,
                "Unsupported native platform on this host"
            );
            ensure!(
                !selector.process.contains(['/', '\\'])
                    && (selector.pid != 0
                        || !selector.title.is_empty()
                        || selector.pattern.is_some()
                        || !selector.process.is_empty()),
                "Invalid native window selector"
            );
            ensure!(
                mad.is_finite() && roi.is_finite() && mad >= 0. && roi >= 0.,
                "Invalid change threshold"
            );
            // macOS 启用 Electron 辅助功能时就必须能够接收取消。
            #[cfg(target_os = "macos")]
            let input = {
                macos::init_audit()?;
                worker::commands()
            };
            let desktop = host::Window::open(selector)?;
            #[cfg(not(target_os = "macos"))]
            let input = worker::commands();
            worker::Worker::new(desktop, change_gate::ChangeGate::new(mad, roi)).run(input)?;
            #[cfg(target_os = "macos")]
            if !macos::finish_capture() {
                let _ = emit(&Response::Error {
                    error: "SCStream shutdown incomplete".into(),
                });
                process::exit(2)
            }
        }
        _ => bail!("Expected worker, overlay, capabilities or --version"),
    }
    Ok(())
}

fn main() {
    if let Err(e) = run() {
        let error = e.to_string();
        if matches!(
            error.as_str(),
            "User takeover" | "Window disappeared" | "Window hidden"
        ) {
            #[cfg(target_os = "macos")]
            macos::stop(&error);
            #[cfg(not(target_os = "macos"))]
            interrupt(&error)
        }
        let _ = emit(&Response::Error { error });
        #[cfg(target_os = "macos")]
        if !macos::finish_capture() {
            process::exit(2)
        }
        process::exit(1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dynamic_titles_and_process_require_unique_match() {
        let mut selector = Selector {
            pattern: Some(Regex::new(r"^\*?draft\.txt - Editor$").unwrap()),
            process: "python3".into(),
            ..Default::default()
        };
        let matches = |s: &Selector, titles: &[&str]| {
            unique(
                titles
                    .iter()
                    .enumerate()
                    .filter(|(_, name)| s.matches(42, name, || Ok("python3".into())).unwrap())
                    .map(|(i, _)| i),
            )
        };
        let titles = ["draft.txt - Editor", "*draft.txt - Editor"];
        assert_eq!(matches(&selector, &titles[..1]).unwrap(), 0);
        assert_eq!(matches(&selector, &titles[1..]).unwrap(), 0);
        assert!(matches(&selector, &titles).is_err());
        selector.process = "other".into();
        assert!(matches(&selector, &titles[..1]).is_err());
        selector = Selector {
            pid: 42,
            title: titles[1].into(),
            ..Default::default()
        };
        assert_eq!(matches(&selector, &titles).unwrap(), 1);
    }
}
