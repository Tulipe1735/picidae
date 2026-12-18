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
const RADIO_BUTTON: u32 = 44;
const CHECKED: u32 = 1 << 4;
const FRAME: u32 = 23;
const LABEL: u32 = 29;
const BUTTON: u32 = 43;
const TEXT: u32 = 61;
const EDITABLE: u32 = 1 << 7;
const ENABLED: u32 = 1 << 8;
const SHOWING: u32 = 1 << 25;
const VISIBLE: u32 = 1 << 30;

type Node = (String, OwnedObjectPath);
pub struct Tree {
    bus: Connection,
    frame: Node,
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
        let owner: u32 = dbus.call("GetConnectionUnixProcessID", &(app.0.as_str(),))?;
        if owner == pid {
            apps.push(app)
        }
    }
    if apps.is_empty() {
        return Ok(None);
    }
    let mut frames = vec![];
    for n in children(bus, &unique(apps)?)? {
        let a = accessible(bus, &n)?;
        let role: u32 = a.call("GetRole", &())?;
        if role == FRAME && a.get_property::<String>("Name")? == title {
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
        while let Some(n) = stack.pop() {
            let role = accessible(&self.bus, &n)?.call("GetRole", &())?;
            if matches!(role, LABEL | BUTTON | TEXT | CHECK_BOX | RADIO_BUTTON) {
                controls.push((n, role))
            } else {
                stack.extend(children(&self.bus, &n)?.into_iter().rev())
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
            if role == BUTTON || states(&self.bus, &n)? & SHOWING == 0 {
                continue;
            }
            let name = accessible(&self.bus, &n)?.get_property::<String>("Name")?;
            if role == LABEL {
                labels.push(name)
            } else if matches!(role, CHECK_BOX | RADIO_BUTTON) {
                let checked = states(&self.bus, &n)? & CHECKED != 0;
                ensure!(
                    result.fields.insert(name, checked.to_string()).is_none(),
                    "Ambiguous field"
                );
            } else {
                let text = proxy(&self.bus, &n, "Text")?.call("GetText", &(0i32, -1i32))?;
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
            Op::Fill => role == TEXT,
            Op::Click => matches!(role, BUTTON | CHECK_BOX | RADIO_BUTTON),
        };
        let mut named = vec![];
        for (n, role) in &controls {
            if wanted(*role) && accessible(&self.bus, n)?.get_property::<String>("Name")? == target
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
            let rect = bounds(node)?;
            if let Some(reason) = ready(node, rect)? {
                return Ok(Semantic::Unsafe(reason));
            }
            if point.is_some_and(|p| !p.inside(rect)) {
                return Ok(Semantic::Unsafe(DISAGREE));
            }
            (node, rect)
        } else if let Some(p) = point {
            let mut hits = vec![];
            for (n, role) in &controls {
                if *role == LABEL {
                    continue;
                }
                let rect = bounds(n)?;
                if !p.inside(rect) {
                    continue;
                }
                if !wanted(*role) {
                    return Ok(Semantic::Unsafe(DISAGREE));
                }
                if let Some(reason) = ready(n, rect)? {
                    return Ok(Semantic::Unsafe(reason));
                }
                hits.push((n, rect))
            }
            match hits.as_slice() {
                [] => return Ok(Semantic::Absent(AMBIGUOUS)),
                &[hit] => hit,
                _ => return Ok(Semantic::Unsafe(AMBIGUOUS)),
            }
        } else {
            return Ok(Semantic::Unsafe(AMBIGUOUS));
        };
        let start = Instant::now();
        let delivered: bool = if op == Op::Fill {
            let text = value.ok_or_else(|| anyhow::anyhow!("Missing field value"))?;
            proxy(&self.bus, node, "EditableText")?.call("SetTextContents", &(text,))?
        } else {
            let action = proxy(&self.bus, node, "Action")?;
            let count: i32 = action.get_property("NActions")?;
            let mut clicks = vec![];
            for i in 0..count {
                let name: String = action.call("GetName", &(i,))?;
                if name == "click" {
                    clicks.push(i)
                }
            }
            action.call("DoAction", &(unique(clicks)?,))?
        };
        ensure!(delivered, "Dispatch unconfirmed");
        Ok(Semantic::Sent(rect, ms(start)))
    }
}
