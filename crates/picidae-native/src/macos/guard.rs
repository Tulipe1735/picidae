//! 监听线程与 AX 查询互不等待。接管后直接终止当前 worker，不能切回后复用。
use super::{
    Window,
    ax::{Element, check},
};
use crate::{interrupt, protocol::Op};
use accessibility_sys::*;
use anyhow::{Context, Result, ensure};
use core_foundation::{
    base::{CFType, TCFType},
    runloop::{CFRunLoopAddSource, CFRunLoopGetCurrent, CFRunLoopRun, kCFRunLoopDefaultMode},
    string::{CFString, CFStringRef},
};
use std::{
    ffi::c_void,
    fs::File,
    io::Write,
    os::unix::fs::OpenOptionsExt,
    ptr,
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

static CANCELLED: AtomicBool = AtomicBool::new(false);
static AUDIT: OnceLock<Mutex<File>> = OnceLock::new();

pub(super) fn init_audit() -> Result<()> {
    if let Some(path) = std::env::var_os("PICIDAE_AX_AUDIT") {
        let file = File::options()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)?;
        ensure!(
            AUDIT.set(Mutex::new(file)).is_ok(),
            "AX audit already opened"
        );
    }
    Ok(())
}

// 仅实验时写入独立文件，使用和 Swift DispatchTime 相同的单调时钟，不记录输入值。
pub(super) fn record(event: &str, op: Option<Op>) -> Result<()> {
    if let Some(audit) = AUDIT.get() {
        let mut file = audit
            .lock()
            .map_err(|_| anyhow::anyhow!("AX audit unavailable"))?;
        let mut ts = libc::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        ensure!(
            unsafe { libc::clock_gettime(libc::CLOCK_UPTIME_RAW, &mut ts) } == 0,
            "Uptime unavailable"
        );
        let ns = ts.tv_sec as u64 * 1_000_000_000 + ts.tv_nsec as u64;
        let row = serde_json::json!({"atNs":ns.to_string(),"event":event,"op":op});
        writeln!(file, "{row}")?;
    }
    Ok(())
}

pub(crate) fn stop(reason: &str) -> ! {
    if !CANCELLED.swap(true, Ordering::SeqCst) {
        let _ = record("interrupt", None);
        interrupt(reason)
    }
    // 只有第一个终止源能写终态。进程将随它退出。
    loop {
        thread::park()
    }
}

pub(super) fn check_cancelled() {
    // 不让工作线程抢在观察线程之前退出，保留首个终止原因和时间戳。
    while CANCELLED.load(Ordering::SeqCst) {
        thread::park()
    }
}

unsafe extern "C" fn observed(
    _: AXObserverRef,
    _: AXUIElementRef,
    name: CFStringRef,
    _: *mut c_void,
) {
    let name = unsafe { CFString::wrap_under_get_rule(name) };
    let name = name.to_string();
    if name == kAXApplicationActivatedNotification {
        stop("User takeover")
    }
    if name == kAXApplicationHiddenNotification || name == kAXWindowMiniaturizedNotification {
        stop("Window hidden")
    }
    stop("Window disappeared")
}

pub(super) fn watch(pid: i32, title: String) -> Result<()> {
    let (tx, rx) = mpsc::sync_channel(1);
    thread::Builder::new()
        .name("ax-guard".into())
        .spawn(move || {
            let init = || -> Result<_> {
                let app = Element::app(pid)?;
                let bound = Window::by_title(&app, &title)?;
                let mut observer = ptr::null_mut();
                check(
                    unsafe { AXObserverCreate(pid, observed, &mut observer) },
                    "observer",
                )?;
                ensure!(!observer.is_null(), "Missing AX observer");
                let retained = unsafe { CFType::wrap_under_create_rule(observer.cast()) };
                for (target, event) in [
                    (&app, kAXApplicationActivatedNotification),
                    (&app, kAXApplicationHiddenNotification),
                    (&bound, kAXUIElementDestroyedNotification),
                    (&bound, kAXWindowMiniaturizedNotification),
                ] {
                    check(
                        unsafe {
                            AXObserverAddNotification(
                                observer,
                                target.raw(),
                                CFString::new(event).as_concrete_TypeRef(),
                                ptr::null_mut(),
                            )
                        },
                        event,
                    )?;
                }
                unsafe {
                    CFRunLoopAddSource(
                        CFRunLoopGetCurrent(),
                        AXObserverGetRunLoopSource(observer),
                        kCFRunLoopDefaultMode,
                    )
                };
                Ok((retained, app, bound))
            };
            match init() {
                Ok(_resources) => {
                    if tx.send(Ok(())).is_ok() {
                        unsafe { CFRunLoopRun() };
                        stop("Window disappeared")
                    }
                }
                Err(error) => {
                    let _ = tx.send(Err(error));
                }
            }
        })?;
    rx.recv_timeout(Duration::from_secs(3))
        .context("AX observer startup timed out")?
}
