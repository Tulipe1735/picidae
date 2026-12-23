use super::Window;
use crate::{
    protocol::{Contents, Op, Point, Rect},
    unique,
    worker::{Semantic, ms},
};
use anyhow::{Result, ensure};
use std::time::Instant;
use x11rb::protocol::xproto::ConnectionExt;
use zbus::{
    blocking::{Connection, Proxy, connection::Builder, proxy},
    proxy::CacheProperties,
    zvariant::OwnedObjectPath,
};

// AT-SPI2 Accessible.GetRole and the first word of Accessible.GetState.
const CHECK_BOX: u32 = 7;
const CHECK_MENU_ITEM: u32 = 8;
const DIALOG: u32 = 16;
const FRAME: u32 = 23;
const LABEL: u32 = 29;
const MENU: u32 = 32;
const MENU_ITEM: u32 = 34;
const PAGE_TAB: u32 = 37;
const PASSWORD_TEXT: u32 = 39;
const BUTTON: u32 = 43;
const RADIO_BUTTON: u32 = 44;
const RADIO_MENU_ITEM: u32 = 45;
const SPIN_BUTTON: u32 = 52;
const TEXT: u32 = 61;
const TOGGLE_BUTTON: u32 = 62;
const LINK: u32 = 88;
const CHECKED: u32 = 1 << 4;
const EDITABLE: u32 = 1 << 7;
const ENABLED: u32 = 1 << 8;
const SHOWING: u32 = 1 << 25;
const VISIBLE: u32 = 1 << 30;
const MAX_ATSPI_NODES: usize = 2500;

type Node = (String, OwnedObjectPath);
pub struct Tree {
    bus: Connection,
    frame: Node,
}

fn normalize_label(s: &str) -> String {
    s.replace('_', "").trim().to_string()
}

fn select_action_index<'a>(names: impl IntoIterator<Item = &'a str>) -> Option<i32> {
    let mut preferred = vec![];
    let mut fallback = vec![];
    for (i, name) in names.into_iter().enumerate() {
        if name == "click" {
            preferred.push(i as i32);
        } else if matches!(name, "press" | "activate" | "toggle") {
            fallback.push(i as i32);
        }
    }
    if !preferred.is_empty() {
        unique(preferred).ok()
    } else if !fallback.is_empty() {
        unique(fallback).ok()
    } else {
        None
    }
}

#[derive(Debug, PartialEq, Eq)]
enum PointHit<T> {
    Matched(T, Rect),
    Ambiguous,
    Disagree,
    Absent,
}

fn resolve_point_hit<T: Copy>(
    wanted_hits: &[(T, Rect)],
    other_hits: &[Rect],
    win_area: i64,
) -> PointHit<T> {
    if !wanted_hits.is_empty() {
        let mut sorted: Vec<(T, Rect, i64)> = wanted_hits
            .iter()
            .map(|&(item, rect)| (item, rect, i64::from(rect[2]) * i64::from(rect[3])))
            .collect();
        sorted.sort_by_key(|(_, _, area)| *area);
        let min_area = sorted[0].2;
        if sorted.iter().take_while(|(_, _, a)| *a == min_area).count() > 1 {
            return PointHit::Ambiguous;
        }
        return PointHit::Matched(sorted[0].0, sorted[0].1);
    }
    if let Some(min_other_area) = other_hits
        .iter()
        .map(|r| i64::from(r[2]) * i64::from(r[3]))
        .min()
    {
        if win_area > 0 && min_other_area.saturating_mul(4) >= win_area {
            return PointHit::Absent;
        }
        return PointHit::Disagree;
    }
    PointHit::Absent
}

fn proxy<'a>(bus: &Connection, n: &'a Node, interface: &str) -> Result<Proxy<'a>> {
    Ok(proxy::Builder::<Proxy>::new(bus)
        .destination(n.0.as_str())?
        .path(n.1.as_str())?
        .interface(format!("org.a11y.atspi.{interface}"))?
        .cache_properties(CacheProperties::No)
        .build()?)
}
fn accessible<'a>(bus: &Connection, n: &'a Node) -> Result<Proxy<'a>> {
    proxy(bus, n, "Accessible")
}
fn children(bus: &Connection, n: &Node) -> Result<Vec<Node>> {
    Ok(accessible(bus, n)?.call("GetChildren", &())?)
}
fn states(bus: &Connection, n: &Node) -> Result<u32> {
    let words: Vec<u32> = accessible(bus, n)?.call("GetState", &())?;
    Ok(words.first().copied().unwrap_or_default())
}

fn find_frame(bus: &Connection, pid: u32, title: &str) -> Result<Option<Node>> {
    let root = (
        "org.a11y.atspi.Registry".into(),
        OwnedObjectPath::try_from("/org/a11y/atspi/accessible/root")?,
    );
    let dbus = Proxy::new(
        bus,
        "org.freedesktop.DBus",
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
    )?;
    let mut apps = vec![];
    for app in children(bus, &root)? {
        let Ok(owner): Result<u32, _> = dbus.call("GetConnectionUnixProcessID", &(app.0.as_str(),))
        else {
            continue;
        };
        if owner == pid {
            apps.push(app)
        }
    }
    if apps.is_empty() {
        return Ok(None);
    }
    let mut frames = vec![];
    for n in children(bus, &unique(apps)?)? {
        let Ok(a) = accessible(bus, &n) else {
            continue;
        };
        let Ok(role): Result<u32, _> = a.call("GetRole", &()) else {
            continue;
        };
        if matches!(role, FRAME | DIALOG)
            && a.get_property::<String>("Name").is_ok_and(|name| name == title)
        {
            frames.push(n.clone());
        }
    }
    if frames.is_empty() {
        Ok(None)
    } else {
        Ok(Some(unique(frames)?))
    }
}

impl Tree {
    pub fn open(pid: u32, title: &str) -> Result<Option<Self>> {
        let address = if let Ok(address) = std::env::var("AT_SPI_BUS_ADDRESS") {
            address
        } else {
            let Ok(session) = Connection::session() else {
                return Ok(None);
            };
            let bus = Proxy::new(&session, "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus")?;
            let Ok(address) = bus.call::<_, _, String>("GetAddress", &()) else {
                return Ok(None);
            };
            address
        };
        let bus = Builder::address(address.as_str())?.build()?;
        Ok(find_frame(&bus, pid, title)?.map(|frame| Self { bus, frame }))
    }
    fn controls(&self, w: &Window) -> Result<Vec<(Node, u32)>> {
        ensure!(
            find_frame(&self.bus, w.pid, &w.name(w.id)?)?.as_ref() == Some(&self.frame),
            "Window changed"
        );
        let mut controls = vec![];
        let mut stack = children(&self.bus, &self.frame)?;
        stack.reverse();
        let mut visited = 0usize;
        while let Some(n) = stack.pop() {
            visited += 1;
            if visited > MAX_ATSPI_NODES {
                break;
            }
            let Ok(role): Result<u32, _> = accessible(&self.bus, &n)
                .ok()
                .ok_or(())
                .and_then(|a| a.call("GetRole", &()).map_err(|_| ()))
            else {
                continue;
            };
            if matches!(
                role,
                LABEL
                    | BUTTON
                    | TOGGLE_BUTTON
                    | TEXT
                    | PASSWORD_TEXT
                    | SPIN_BUTTON
                    | CHECK_BOX
                    | RADIO_BUTTON
                    | MENU
                    | MENU_ITEM
                    | CHECK_MENU_ITEM
                    | RADIO_MENU_ITEM
                    | PAGE_TAB
                    | LINK
            ) {
                controls.push((n, role))
            } else if let Ok(kids) = children(&self.bus, &n) {
                stack.extend(kids.into_iter().rev())
            }
        }
        Ok(controls)
    }
    pub fn read(&self, w: &Window) -> Result<Contents> {
        let mut result = Contents {
            has_a11y: true,
            ..Default::default()
        };
        let mut labels = vec![];
        for (n, role) in self.controls(w)? {
            if role == BUTTON {
                continue;
            }
            let Ok(st) = states(&self.bus, &n) else {
                continue;
            };
            if st & SHOWING == 0 {
                continue;
            }
            let Ok(name): Result<String, _> = accessible(&self.bus, &n)
                .ok()
                .ok_or(())
                .and_then(|a| a.get_property::<String>("Name").map_err(|_| ()))
            else {
                continue;
            };
            if role == LABEL {
                labels.push(name)
            } else if matches!(role, CHECK_BOX | RADIO_BUTTON) {
                let checked = st & CHECKED != 0;
                ensure!(
                    result.fields.insert(name, checked.to_string()).is_none(),
                    "Ambiguous field"
                );
            } else if matches!(role, TEXT | PASSWORD_TEXT | SPIN_BUTTON) {
                let Ok(text): Result<String, _> = proxy(&self.bus, &n, "Text")
                    .ok()
                    .ok_or(())
                    .and_then(|p| p.call("GetText", &(0i32, -1i32)).map_err(|_| ()))
                else {
                    continue;
                };
                ensure!(
                    result.fields.insert(name, text).is_none(),
                    "Ambiguous field"
                );
            }
        }
        result.text = labels.join("\n");
        Ok(result)
    }

    pub fn act(
        &self,
        w: &Window,
        op: Op,
        target: &str,
        value: Option<&str>,
        point: Option<Point>,
    ) -> Result<Semantic> {
        let controls = self.controls(w)?;
        let wanted = |role| match op {
            Op::Fill => matches!(role, TEXT | PASSWORD_TEXT | SPIN_BUTTON),
            Op::Click => matches!(
                role,
                BUTTON
                    | TOGGLE_BUTTON
                    | CHECK_BOX
                    | RADIO_BUTTON
                    | MENU
                    | MENU_ITEM
                    | CHECK_MENU_ITEM
                    | RADIO_MENU_ITEM
                    | PAGE_TAB
                    | LINK
            ),
        };
        let mut named = vec![];
        let wanted_target = normalize_label(target);
        for (n, role) in &controls {
            if !wanted(*role) {
                continue;
            }
            let Ok(name): Result<String, _> = accessible(&self.bus, n)
                .ok()
                .ok_or(())
                .and_then(|a| a.get_property::<String>("Name").map_err(|_| ()))
            else {
                continue;
            };
            if name == target
                || (!wanted_target.is_empty()
                    && normalize_label(&name).eq_ignore_ascii_case(&wanted_target))
            {
                named.push(n)
            }
        }
        let geo = w.conn.get_geometry(w.id)?.reply()?;
        let origin = w.conn.translate_coordinates(w.id, w.root, 0, 0)?.reply()?;
        let bounds = |n: &Node| -> Result<Rect> {
            let (x, y, width, height): (i32, i32, i32, i32) =
                proxy(&self.bus, n, "Component")?.call("GetExtents", &(0u32,))?;
            Ok([
                x.saturating_sub(origin.dst_x.into()),
                y.saturating_sub(origin.dst_y.into()),
                width,
                height,
            ])
        };
        let ready = |n: &Node, [x, y, width, height]: Rect| -> Result<Option<&'static str>> {
            let state = states(&self.bus, n)?;
            let required = ENABLED | SHOWING | VISIBLE;
            Ok(if state & required != required {
                Some("Inactive control")
            } else if op == Op::Fill && state & EDITABLE == 0 {
                Some("Read-only field")
            } else if x < 0
                || y < 0
                || width <= 0
                || height <= 0
                || x.saturating_add(width) > geo.width.into()
                || y.saturating_add(height) > geo.height.into()
            {
                Some("Control outside window")
            } else {
                None
            })
        };
        const DISAGREE: &str = "Point disagrees with native control";
        const AMBIGUOUS: &str = "Missing or ambiguous semantic control";
        let (node, rect) = if let &[node] = named.as_slice() {
            let Ok(rect) = bounds(node) else {
                return Ok(Semantic::Absent(AMBIGUOUS));
            };
            if let Ok(Some(reason)) = ready(node, rect) {
                return Ok(Semantic::Unsafe(reason));
            }
            if point.is_some_and(|p| !p.inside(rect)) {
                return Ok(Semantic::Unsafe(DISAGREE));
            }
            (node, rect)
        } else if let Some(p) = point {
            let win_area = i64::from(geo.width) * i64::from(geo.height);
            let mut wanted_hits: Vec<(&Node, Rect)> = vec![];
            let mut other_hits: Vec<Rect> = vec![];
            for (n, role) in &controls {
                if *role == LABEL {
                    continue;
                }
                let Ok(rect) = bounds(n) else {
                    continue;
                };
                if rect[2] <= 0 || rect[3] <= 0 || !p.inside(rect) {
                    continue;
                }
                if wanted(*role) {
                    wanted_hits.push((n, rect));
                } else {
                    other_hits.push(rect);
                }
            }
            match resolve_point_hit(&wanted_hits, &other_hits, win_area) {
                PointHit::Matched(n, rect) => {
                    if let Ok(Some(reason)) = ready(n, rect) {
                        return Ok(Semantic::Unsafe(reason));
                    }
                    (n, rect)
                }
                PointHit::Ambiguous => return Ok(Semantic::Unsafe(AMBIGUOUS)),
                PointHit::Disagree => return Ok(Semantic::Unsafe(DISAGREE)),
                PointHit::Absent => return Ok(Semantic::Absent(AMBIGUOUS)),
            }
        } else {
            return Ok(Semantic::Unsafe(AMBIGUOUS));
        };
        let start = Instant::now();
        let delivered: bool = if op == Op::Fill {
            let text = value.ok_or_else(|| anyhow::anyhow!("Missing field value"))?;
            let Ok(editable) = proxy(&self.bus, node, "EditableText") else {
                return Ok(Semantic::Absent("EditableText interface unavailable"));
            };
            let Ok(ok): Result<bool, _> = editable.call("SetTextContents", &(text,)) else {
                return Ok(Semantic::Absent("EditableText SetTextContents failed"));
            };
            ok
        } else {
            let Ok(action) = proxy(&self.bus, node, "Action") else {
                return Ok(Semantic::Absent("Action interface unavailable"));
            };
            let Ok(count): Result<i32, _> = action.get_property("NActions") else {
                return Ok(Semantic::Absent("No AT-SPI Action interface"));
            };
            let mut action_names = vec![];
            for i in 0..count {
                action_names.push(
                    action
                        .call::<_, _, String>("GetName", &(i,))
                        .unwrap_or_default(),
                );
            }
            let Some(chosen) = select_action_index(action_names.iter().map(String::as_str)) else {
                return Ok(Semantic::Absent("No clickable AT-SPI action"));
            };
            let Ok(ok): Result<bool, _> = action.call("DoAction", &(chosen,)) else {
                return Ok(Semantic::Absent("AT-SPI DoAction failed"));
            };
            ok
        };
        ensure!(delivered, "Dispatch unconfirmed");
        Ok(Semantic::Sent(rect, ms(start)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_gtk_mnemonic_labels() {
        assert_eq!(normalize_label("_Colors"), "Colors");
        assert_eq!(normalize_label("  _Save As...  "), "Save As...");
        assert_eq!(normalize_label("OK"), "OK");
    }

    #[test]
    fn selects_click_before_press_activate_or_toggle() {
        assert_eq!(select_action_index(["press", "click"]), Some(1));
        assert_eq!(select_action_index(["activate"]), Some(0));
        assert_eq!(select_action_index(["toggle"]), Some(0));
        assert_eq!(select_action_index(["scroll", "focus"]), None);
        assert_eq!(select_action_index(["click", "click"]), None);
    }

    #[test]
    fn resolves_smallest_leaf_and_falls_through_on_large_container() {
        let win_area = 1920 * 1080;
        let menu = [0, 0, 400, 300];
        let leaf_btn = [10, 10, 80, 30];
        assert_eq!(
            resolve_point_hit(&[(1, menu), (2, leaf_btn)], &[], win_area),
            PointHit::Matched(2, leaf_btn)
        );
        // Equal-area tie remains ambiguous
        assert_eq!(
            resolve_point_hit(&[(1, leaf_btn), (2, leaf_btn)], &[], win_area),
            PointHit::Ambiguous
        );
        // Large enclosing document TEXT canvas (>= 25% of window) falls through to X11Pixel
        let doc_canvas = [0, 80, 1920, 900];
        assert_eq!(
            resolve_point_hit::<u32>(&[], &[doc_canvas], win_area),
            PointHit::Absent
        );
        // Small mismatched leaf control (< 25% of window) stays blocked as Disagree
        let small_text = [100, 100, 200, 30];
        assert_eq!(
            resolve_point_hit::<u32>(&[], &[small_text], win_area),
            PointHit::Disagree
        );
        // No controls at point -> Absent
        assert_eq!(
            resolve_point_hit::<u32>(&[], &[], win_area),
            PointHit::Absent
        );
    }
}
