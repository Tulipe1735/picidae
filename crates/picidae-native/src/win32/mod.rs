pub mod overlay;
mod pixel;
mod uia;

use crate::{
    Selector,
    change_gate::bgrx,
    interrupt,
    protocol::*,
    unique,
    worker::{Desktop, Semantic},
};
use anyhow::{Context, Result, ensure};
use image::RgbImage;
use std::{cell::Cell, path::Path, sync::mpsc, thread, time::Duration};
use windows::{
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow},
        System::Threading::*,
        UI::{
            Accessibility::{HWINEVENTHOOK, SetWinEventHook},
            HiDpi::*,
            WindowsAndMessaging::*,
        },
    },
    core::{BOOL, PWSTR},
};

fn owner(hwnd: HWND) -> Result<u32> {
    let mut pid = 0;
    ensure!(
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) } != 0,
        "Window disappeared"
    );
    Ok(pid)
}

fn rect(hwnd: HWND) -> Result<Rect> {
    let mut r = RECT::default();
    unsafe {
        GetWindowRect(hwnd, &mut r)?;
    }
    Ok([r.left, r.top, r.right - r.left, r.bottom - r.top])
}

fn guard(hwnd: HWND) -> Result<Rect> {
    unsafe {
        ensure!(
            IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool(),
            "Window disappeared"
        );
        let front = GetForegroundWindow();
        ensure!(!front.is_invalid(), "Unknown foreground window");
        ensure!(front != hwnd, "User takeover");
    }
    rect(hwnd)
}

struct Process(HANDLE);
impl Drop for Process {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}
impl Process {
    fn open(pid: u32) -> Result<Self> {
        Ok(Self(unsafe {
            OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)?
        }))
    }
    fn birth(&self) -> Result<u64> {
        let mut time = FILETIME::default();
        unsafe {
            GetProcessTimes(
                self.0,
                &mut time,
                &mut FILETIME::default(),
                &mut FILETIME::default(),
                &mut FILETIME::default(),
            )?;
        }
        Ok((u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime))
    }
    fn name(&self) -> Result<String> {
        let mut path = vec![0u16; 32768];
        let mut len = path.len() as u32;
        unsafe {
            QueryFullProcessImageNameW(
                self.0,
                PROCESS_NAME_WIN32,
                PWSTR(path.as_mut_ptr()),
                &mut len,
            )?;
        }
        Ok(Path::new(&String::from_utf16(&path[..len as usize])?)
            .file_name()
            .context("Missing process name")?
            .to_string_lossy()
            .into_owned())
    }
}

fn find(selector: &Selector) -> Result<HWND> {
    unsafe extern "system" fn visit(hwnd: HWND, arg: LPARAM) -> BOOL {
        // EnumWindows invokes this callback synchronously on the caller's thread.
        unsafe {
            if IsWindowVisible(hwnd).as_bool() {
                (*(arg.0 as *mut Vec<HWND>)).push(hwnd);
            }
        }
        TRUE
    }
    let mut windows = Vec::<HWND>::new();
    unsafe {
        EnumWindows(Some(visit), LPARAM((&raw mut windows) as isize))?;
    }
    let mut matches = vec![];
    for hwnd in windows {
        let size = unsafe { GetWindowTextLengthW(hwnd) };
        if size <= 0 {
            continue;
        }
        let mut data = vec![0u16; size as usize + 2];
        let n = unsafe { GetWindowTextW(hwnd, &mut data) };
        if n <= 0 || n > size {
            continue;
        }
        let title = String::from_utf16_lossy(&data[..n as usize]);
        let pid = owner(hwnd)?;
        if selector.matches(pid, &title, || Process::open(pid)?.name())? {
            matches.push(hwnd)
        }
    }
    unique(matches)
}

fn watch(hwnd: HWND) -> Result<()> {
    thread_local! {static BOUND:Cell<usize>=const{Cell::new(0)};}
    unsafe extern "system" fn event(
        _: HWINEVENTHOOK,
        kind: u32,
        hwnd: HWND,
        object: i32,
        child: i32,
        _: u32,
        _: u32,
    ) {
        if hwnd.0 as usize != BOUND.get() {
            return;
        }
        if kind == EVENT_SYSTEM_FOREGROUND {
            interrupt("User takeover")
        }
        if kind == EVENT_SYSTEM_MINIMIZESTART || (object == 0 && child == 0) {
            interrupt("Window disappeared")
        }
    }
    let id = hwnd.0 as usize;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || unsafe {
        BOUND.set(id);
        for kind in [
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_MINIMIZESTART,
            EVENT_OBJECT_HIDE,
            EVENT_OBJECT_DESTROY,
        ] {
            if SetWinEventHook(kind, kind, None, Some(event), 0, 0, WINEVENT_OUTOFCONTEXT)
                .is_invalid()
            {
                return;
            }
        }
        let _ = tx.send(());
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        interrupt("Window disappeared");
    });
    rx.recv_timeout(Duration::from_secs(3))
        .context("WinEvent hook initialization failed")
}

// Top-down 32-bit DIB shared by PrintWindow capture and layered overlay rendering.
struct Surface {
    dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
    bits: *mut u8,
    len: usize,
}
impl Surface {
    fn new(width: i32, height: i32) -> Result<Self> {
        ensure!(
            width > 0 && height > 0 && i64::from(width) * i64::from(height) <= 32 * 1024 * 1024,
            "Unsupported window dimensions"
        );
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        unsafe {
            let dc = CreateCompatibleDC(None);
            ensure!(!dc.is_invalid(), "CreateCompatibleDC failed");
            let mut surface = Self {
                dc,
                bitmap: HBITMAP::default(),
                previous: HGDIOBJ::default(),
                bits: std::ptr::null_mut(),
                len: (width * height * 4) as usize,
            };
            let mut bits = std::ptr::null_mut();
            surface.bitmap = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0)?;
            surface.bits = bits.cast();
            surface.previous = SelectObject(dc, surface.bitmap.into());
            ensure!(
                !surface.previous.is_invalid() && !surface.bits.is_null(),
                "SelectObject failed"
            );
            Ok(surface)
        }
    }
    fn pixels(&mut self) -> &mut [u8] {
        // DIB lifetime is tied to this Surface. Flush queued GDI writes before CPU access.
        unsafe {
            let _ = GdiFlush();
            std::slice::from_raw_parts_mut(self.bits, self.len)
        }
    }
}
impl Drop for Surface {
    fn drop(&mut self) {
        unsafe {
            if !self.previous.is_invalid() {
                SelectObject(self.dc, self.previous);
            }
            if !self.bitmap.is_invalid() {
                let _ = DeleteObject(self.bitmap.into());
            }
            let _ = DeleteDC(self.dc);
        }
    }
}

pub struct Window {
    selector: Selector,
    hwnd: HWND,
    pid: u32,
    birth: u64,
    rect: Rect,
    uia: uia::Client,
}
impl Window {
    pub fn open(selector: Selector) -> Result<Self> {
        unsafe {
            SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)?;
        }
        let hwnd = find(&selector)?;
        let pid = owner(hwnd)?;
        let birth = Process::open(pid)?.birth()?;
        watch(hwnd)?;
        Ok(Self {
            hwnd,
            selector,
            pid,
            birth,
            rect: guard(hwnd)?,
            uia: uia::Client::new()?,
        })
    }
}

impl Desktop for Window {
    const TRACK: Track = Track::Uia;
    fn guard(&mut self, identity: bool) -> Result<()> {
        self.rect = guard(self.hwnd)?;
        if identity {
            ensure!(
                owner(self.hwnd)? == self.pid && Process::open(self.pid)?.birth()? == self.birth,
                "Process changed"
            );
            ensure!(find(&self.selector)? == self.hwnd, "Window changed");
        }
        Ok(())
    }
    fn window_rect(&self) -> Option<Rect> {
        Some(self.rect)
    }
    fn capture(&self) -> Result<RgbImage> {
        let [_, _, w, h] = self.rect;
        ensure!(
            i64::from(w) * i64::from(h) <= 4096 * 4096,
            "Unsupported window dimensions"
        );
        let mut surface = Surface::new(w, h)?;
        const PW_RENDERFULLCONTENT: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(2);
        unsafe {
            PrintWindow(self.hwnd, surface.dc, PW_RENDERFULLCONTENT).ok()?;
        }
        Ok(bgrx(surface.pixels(), w as u32, h as u32))
    }
    fn read(&self) -> Result<Contents> {
        self.uia.read(self.hwnd, self.rect)
    }
    fn semantic(
        &self,
        op: Op,
        target: &str,
        value: Option<&str>,
        point: Option<Point>,
    ) -> Result<Semantic> {
        self.uia.act(self.hwnd, self.rect, op, target, value, point)
    }
    fn pointer(&self) -> Result<(i32, i32)> {
        let mut p = POINT::default();
        unsafe {
            GetCursorPos(&mut p)?;
        }
        Ok((p.x, p.y))
    }
    fn pixel(&self, op: Op, point: Point, value: Option<&str>) -> Result<Option<&'static str>> {
        pixel::send(self.hwnd, point, op, value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::core::{HSTRING, w};

    struct Fixture(HWND);
    impl Drop for Fixture {
        fn drop(&mut self) {
            unsafe {
                let _ = DestroyWindow(self.0);
            }
        }
    }

    #[test]
    fn live_isolated_unicode_edit_and_dynamic_process_matching() -> Result<()> {
        unsafe {
            let styles = WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
            let edit = Fixture(CreateWindowExW(
                styles,
                w!("EDIT"),
                w!("old"),
                WS_POPUP,
                -20000,
                -20000,
                240,
                40,
                None,
                None,
                None,
                None,
            )?);
            let text = "中文测试 café";
            assert!(pixel::send(edit.0, Point { x: 10, y: 10 }, Op::Fill, Some(text))?.is_none());
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&msg);
            }
            let mut data = [0u16; 256];
            let len = GetWindowTextW(edit.0, &mut data);
            assert_eq!(String::from_utf16(&data[..len as usize])?, text);
            let pid = std::process::id();
            let name = Process::open(pid)?.name()?.to_uppercase();
            let title = format!("Picidae runtime {pid}");
            let pattern = regex::Regex::new(&format!(r"^{title} \(v\d+\)$"))?;
            let mut selector = Selector {
                process: name,
                pattern: Some(pattern),
                ..Default::default()
            };
            let create = |n: u8| -> Result<Fixture> {
                let hwnd = CreateWindowExW(
                    styles,
                    w!("STATIC"),
                    &HSTRING::from(format!("{title} (v{n})")),
                    WS_POPUP,
                    -20000,
                    -20000,
                    240,
                    40,
                    None,
                    None,
                    None,
                    None,
                )?;
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                Ok(Fixture(hwnd))
            };
            let first = create(1)?;
            assert_eq!(find(&selector)?, first.0);
            SetWindowTextW(first.0, &HSTRING::from(format!("{title} (v2)")))?;
            assert_eq!(find(&selector)?, first.0);
            let second = create(3)?;
            assert!(find(&selector).is_err());
            selector.process = "other.exe".into();
            assert!(find(&selector).is_err());
            assert!(![first.0, second.0, edit.0].contains(&GetForegroundWindow()));
        }
        Ok(())
    }
}
