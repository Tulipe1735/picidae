mod atspi;
mod pixel;

use crate::{
    Selector,
    change_gate::bgrx,
    interrupt,
    protocol::{Contents, Op, Point, Track},
    unique,
    worker::{Desktop, Semantic},
};
use anyhow::{Result, bail, ensure};
use image::RgbImage;
use std::{fs, thread};
use x11rb::{
    connection::Connection,
    protocol::{
        Event,
        composite::{ConnectionExt as _, Redirect},
        xproto::*,
    },
    rust_connection::RustConnection,
};

x11rb::atom_manager! {
    Atoms: AtomsCookie {
        _NET_WM_NAME, _NET_WM_PID, _NET_CLIENT_LIST, _NET_ACTIVE_WINDOW,
    }
}

pub struct Window {
    conn: RustConnection,
    atoms: Atoms,
    selector: Selector,
    root: u32,
    id: u32,
    pid: u32,
    birth: String,
    tree: Option<atspi::Tree>,
}

fn start_time(pid: u32) -> Result<String> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat"))?;
    Ok(stat
        .rsplit(')')
        .next()
        .and_then(|s| s.split_whitespace().nth(19))
        .ok_or_else(|| anyhow::anyhow!("Process changed"))?
        .into())
}

fn property(c: &RustConnection, id: u32, atom: Atom) -> Result<Vec<u32>> {
    let reply = c
        .get_property(false, id, atom, AtomEnum::ANY, 0, u32::MAX)?
        .reply()?;
    Ok(reply.value32().into_iter().flatten().collect())
}

fn watch(id: u32, root: u32, active: Atom) -> Result<()> {
    let (c, _) = x11rb::connect(None)?;
    c.change_window_attributes(
        id,
        &ChangeWindowAttributesAux::new()
            .event_mask(EventMask::FOCUS_CHANGE | EventMask::STRUCTURE_NOTIFY),
    )?
    .check()?;
    c.change_window_attributes(
        root,
        &ChangeWindowAttributesAux::new().event_mask(EventMask::PROPERTY_CHANGE),
    )?
    .check()?;
    thread::spawn(move || {
        loop {
            match c.wait_for_event() {
                Ok(Event::FocusIn(_)) => interrupt("User takeover"),
                Ok(Event::UnmapNotify(_) | Event::DestroyNotify(_)) => {
                    interrupt("Window disappeared")
                }
                Ok(Event::PropertyNotify(e)) if e.atom == active => {
                    if property(&c, root, active).is_ok_and(|front| front == [id]) {
                        interrupt("User takeover")
                    }
                }
                Err(_) => interrupt("Window disappeared"),
                _ => {}
            }
        }
    });
    Ok(())
}

fn is_supported_pixmap(depth: u8, w: u32, h: u32, byte_len: usize) -> bool {
    matches!(depth, 24 | 32)
        && w > 0
        && h > 0
        && u64::from(w) * u64::from(h) <= 4096 * 4096
        && byte_len == (w as usize) * (h as usize) * 4
}

fn decode_wm_name(net_wm_name: &[u8], legacy_wm_name: &[u8]) -> String {
    if !net_wm_name.is_empty() {
        String::from_utf8_lossy(net_wm_name).into_owned()
    } else {
        String::from_utf8_lossy(legacy_wm_name).into_owned()
    }
}

impl Window {
    pub fn open(selector: Selector) -> Result<Self> {
        let (conn, screen) = x11rb::connect(None)?;
        let root = conn.setup().roots[screen].root;
        let atoms = Atoms::new(&conn)?.reply()?;
        conn.composite_query_version(0, 4)?.reply()?;
        let mut window = Self {
            conn,
            root,
            atoms,
            selector,
            id: 0,
            pid: 0,
            birth: String::new(),
            tree: None,
        };
        (window.id, window.pid) = window.find()?;
        window.birth = start_time(window.pid)?;
        watch(window.id, root, window.atoms._NET_ACTIVE_WINDOW)?;
        window.guard(false)?;
        window
            .conn
            .composite_redirect_window(window.id, Redirect::AUTOMATIC)?
            .check()?;
        window.tree = atspi::Tree::open(window.pid, &window.name(window.id)?)?;
        Ok(window)
    }
    fn name(&self, id: u32) -> Result<String> {
        let raw = self
            .conn
            .get_property(
                false,
                id,
                self.atoms._NET_WM_NAME,
                AtomEnum::ANY,
                0,
                u32::MAX,
            )?
            .reply()?
            .value;
        if !raw.is_empty() {
            return Ok(decode_wm_name(&raw, &[]));
        }
        let legacy = self
            .conn
            .get_property(false, id, AtomEnum::WM_NAME, AtomEnum::ANY, 0, u32::MAX)?
            .reply()?
            .value;
        Ok(decode_wm_name(&raw, &legacy))
    }
    fn find(&self) -> Result<(u32, u32)> {
        let mut matches = vec![];
        for id in property(&self.conn, self.root, self.atoms._NET_CLIENT_LIST)? {
            let pids = property(&self.conn, id, self.atoms._NET_WM_PID)?;
            let &[pid] = pids.as_slice() else { continue };
            if self.selector.pid != 0 && self.selector.pid != pid {
                continue;
            }
            if self.selector.matches(pid, &self.name(id)?, || {
                Ok(fs::read_to_string(format!("/proc/{pid}/comm"))?
                    .trim_end_matches('\n')
                    .into())
            })? {
                matches.push((id, pid))
            }
        }
        unique(matches)
    }
}

impl Desktop for Window {
    const TRACK: Track = Track::Atspi;
    fn guard(&mut self, identity: bool) -> Result<()> {
        if identity {
            ensure!(start_time(self.pid)? == self.birth, "Process changed");
            ensure!(self.find()? == (self.id, self.pid), "Window changed");
        }
        let front = property(&self.conn, self.root, self.atoms._NET_ACTIVE_WINDOW)?;
        ensure!(
            front.len() == 1 && front[0] != 0,
            "Unknown foreground window"
        );
        ensure!(front[0] != self.id, "User takeover");
        Ok(())
    }
    fn capture(&self) -> Result<RgbImage> {
        let c = &self.conn;
        ensure!(
            c.get_window_attributes(self.id)?.reply()?.map_state == MapState::VIEWABLE,
            "Window hidden"
        );
        let pix = c.generate_id()?;
        c.composite_name_window_pixmap(self.id, pix)?.check()?;
        let image = (|| -> Result<_> {
            let g = c.get_geometry(pix)?.reply()?;
            let (w, h) = (u32::from(g.width), u32::from(g.height));
            ensure!(
                matches!(g.depth, 24 | 32) && u64::from(w) * u64::from(h) <= 4096 * 4096,
                "Unsupported X11 image"
            );
            let data = c
                .get_image(
                    ImageFormat::Z_PIXMAP,
                    pix,
                    0,
                    0,
                    g.width,
                    g.height,
                    u32::MAX,
                )?
                .reply()?
                .data;
            ensure!(
                is_supported_pixmap(g.depth, w, h, data.len()),
                "Unsupported X11 image"
            );
            Ok(bgrx(&data, w, h))
        })();
        c.free_pixmap(pix)?.check()?;
        image
    }
    fn read(&self) -> Result<Contents> {
        match &self.tree {
            None => Ok(Contents::default()),
            Some(tree) => tree.read(self),
        }
    }
    fn semantic(
        &self,
        op: Op,
        target: &str,
        value: Option<&str>,
        point: Option<Point>,
    ) -> Result<Semantic> {
        if self.find()? != (self.id, self.pid) {
            bail!("Window changed")
        }
        match &self.tree {
            None => Ok(Semantic::Absent("No AT-SPI accessibility tree")),
            Some(tree) => tree.act(self, op, target, value, point),
        }
    }
    fn pointer(&self) -> Result<(i32, i32)> {
        let p = self.conn.query_pointer(self.root)?.reply()?;
        Ok((p.root_x.into(), p.root_y.into()))
    }
    fn pixel(&self, op: Op, point: Point, value: Option<&str>) -> Result<Option<&'static str>> {
        pixel::send(self, op, point, value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supports_24_and_32_bit_x11_pixmaps_only() {
        assert!(is_supported_pixmap(24, 1920, 1080, 1920 * 1080 * 4));
        assert!(is_supported_pixmap(32, 1280, 720, 1280 * 720 * 4));
        assert!(!is_supported_pixmap(16, 800, 600, 800 * 600 * 4));
        assert!(!is_supported_pixmap(32, 800, 600, 800 * 600 * 3));
        assert!(!is_supported_pixmap(32, 4097, 4097, 4097 * 4097 * 4));
        assert!(!is_supported_pixmap(24, 0, 100, 0));
    }

    #[test]
    fn falls_back_to_legacy_wm_name_and_tolerates_non_utf8() {
        assert_eq!(decode_wm_name(b"GIMP", b"Legacy"), "GIMP");
        assert_eq!(decode_wm_name(b"", b"Legacy Title"), "Legacy Title");
        assert_eq!(decode_wm_name(&[0xff, b'A'], b""), "\u{fffd}A");
    }
}
