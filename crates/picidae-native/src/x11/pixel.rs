use crate::protocol::Point;
use anyhow::Result;

type Key = (u8, u16);
const SHIFT: u16 = 1;
const CONTROL: u16 = 4;
const BACKSPACE: u32 = 0xff08;

struct Keymap<'a> {
    first: u8,
    levels: usize,
    symbols: &'a [u32],
}

impl Keymap<'_> {
    fn lookup(&self, symbol: u32) -> Option<Key> {
        for level in [0, 1] {
            for (offset, row) in self.symbols.chunks(self.levels).enumerate() {
                if row.get(level) == Some(&symbol) {
                    return Some((
                        self.first + offset as u8,
                        if level == 0 { 0 } else { SHIFT },
                    ));
                }
            }
        }
        None
    }
    fn character(&self, ch: char) -> Result<Key, &'static str> {
        (' '..='~')
            .contains(&ch)
            .then(|| self.lookup(ch as u32))
            .flatten()
            .ok_or("Unmappable character for X11 printable ASCII input")
    }
    fn replacement(&self, text: Option<&str>) -> Result<Vec<Key>, &'static str> {
        let mut keys = vec![(0, 0); 2];
        for ch in text.ok_or("Missing field value")?.chars() {
            keys.push(self.character(ch)?);
        }
        let (Some((select, 0)), Some((erase, 0))) =
            (self.lookup('a' as u32), self.lookup(BACKSPACE))
        else {
            return Err("Cannot map X11 field replacement keys");
        };
        keys[0] = (select, CONTROL);
        keys[1] = (erase, 0);
        Ok(keys)
    }
}

struct Child {
    id: u32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    border: i32,
    visible: bool,
}

fn resolve(
    mut window: u32,
    mut p: Point,
    mut children: impl FnMut(u32) -> Result<Vec<Child>>,
) -> Result<(u32, Point)> {
    loop {
        let mut next = None;
        for child in children(window)?.into_iter().rev().filter(|c| c.visible) {
            let local = Point {
                x: p.x - child.x - child.border,
                y: p.y - child.y - child.border,
            };
            if local.inside([0, 0, child.w, child.h]) {
                next = Some((child.id, local));
                break;
            }
        }
        match next {
            Some(hit) => (window, p) = hit,
            None => return Ok((window, p)),
        }
    }
}

#[cfg(target_os = "linux")]
pub(super) fn send(
    w: &super::Window,
    op: crate::protocol::Op,
    p: Point,
    value: Option<&str>,
) -> Result<Option<&'static str>> {
    use x11rb::{connection::Connection, protocol::xproto::*, wrapper::ConnectionExt as _};
    let c = &w.conn;
    let keys = if op == crate::protocol::Op::Fill {
        let first = c.setup().min_keycode;
        let mapping = c
            .get_keyboard_mapping(first, c.setup().max_keycode - first + 1)?
            .reply()?;
        let map = Keymap {
            first,
            levels: mapping.keysyms_per_keycode.into(),
            symbols: &mapping.keysyms,
        };
        match map.replacement(value) {
            Ok(keys) => keys,
            Err(reason) => return Ok(Some(reason)),
        }
    } else {
        vec![]
    };
    let pos = c
        .translate_coordinates(w.id, w.root, p.x.try_into()?, p.y.try_into()?)?
        .reply()?;
    let (event, local) = resolve(w.id, p, |parent| {
        let mut children = vec![];
        for id in c.query_tree(parent)?.reply()?.children {
            if c.get_window_attributes(id)?.reply()?.map_state != MapState::VIEWABLE {
                continue;
            }
            let g = c.get_geometry(id)?.reply()?;
            children.push(Child {
                id,
                x: g.x.into(),
                y: g.y.into(),
                w: g.width.into(),
                h: g.height.into(),
                border: g.border_width.into(),
                visible: true,
            });
        }
        Ok(children)
    })?;
    let (event_x, event_y) = (local.x.try_into()?, local.y.try_into()?);
    let (root_x, root_y) = (pos.dst_x, pos.dst_y);
    let root = w.root;
    for (response_type, state, mask) in [
        (
            BUTTON_PRESS_EVENT,
            KeyButMask::default(),
            EventMask::BUTTON_PRESS,
        ),
        (
            BUTTON_RELEASE_EVENT,
            KeyButMask::BUTTON1,
            EventMask::BUTTON_RELEASE,
        ),
    ] {
        c.send_event(
            false,
            event,
            mask,
            ButtonPressEvent {
                response_type,
                detail: 1,
                state,
                root,
                event,
                root_x,
                root_y,
                event_x,
                event_y,
                same_screen: true,
                ..Default::default()
            },
        )?
        .check()?;
    }
    for (detail, state) in keys {
        for (response_type, mask) in [
            (KEY_PRESS_EVENT, EventMask::KEY_PRESS),
            (KEY_RELEASE_EVENT, EventMask::KEY_RELEASE),
        ] {
            c.send_event(
                false,
                event,
                mask,
                KeyPressEvent {
                    response_type,
                    detail,
                    state: state.into(),
                    root,
                    event,
                    root_x,
                    root_y,
                    event_x,
                    event_y,
                    same_screen: true,
                    ..Default::default()
                },
            )?;
        }
    }
    c.sync()?;
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shift_levels_and_all_or_nothing_replacement() {
        let mut table = vec![0; 130];
        for (key, levels) in [(38, "aA"), (10, "1!"), (47, ";:"), (65, " ")] {
            for (level, ch) in levels.chars().enumerate() {
                table[(key - 1) * 2 + level] = ch as u32;
            }
        }
        table[42] = BACKSPACE;
        let map = Keymap {
            first: 1,
            levels: 2,
            symbols: &table,
        };
        assert_eq!(
            map.replacement(Some("aA1!;: ")).unwrap(),
            [
                (38, 4),
                (22, 0),
                (38, 0),
                (38, 1),
                (10, 0),
                (10, 1),
                (47, 0),
                (47, 1),
                (65, 0)
            ]
        );
        assert_eq!(map.replacement(Some("")).unwrap(), [(38, 4), (22, 0)]);
        for text in ["aaé", "aA!😊", "a?", "a\n", "a\x7f"] {
            assert!(
                map.replacement(Some(text))
                    .unwrap_err()
                    .contains("Unmappable")
            );
        }
        assert!(map.replacement(None).is_err());
    }
    #[test]
    fn deepest_visible_child_in_reverse_stacking_order() {
        let child = |id, x, y, visible| Child {
            id,
            x,
            y,
            w: 80,
            h: 80,
            border: 1,
            visible,
        };
        let p = Point { x: 30, y: 35 };
        let (id, local) = resolve(0, p, |parent| {
            Ok(match parent {
                0 => vec![
                    child(1, 0, 0, true),
                    child(2, 10, 20, true),
                    child(3, 0, 0, false),
                    child(4, 60, 60, true),
                ],
                2 => vec![child(5, 4, 2, true)],
                _ => vec![],
            })
        })
        .unwrap();
        assert_eq!(
            (id, local.x, local.y, p.x + 200, p.y + 90),
            (5, 14, 11, 230, 125)
        );
    }
}
