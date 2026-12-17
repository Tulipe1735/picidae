type Message = (u32, usize, isize);

fn valid(code: u32) -> bool {
    matches!(code,0x20..=0x7e | 0xa0..=0xd7ff | 0xe000..=0xffff)
}

fn replacement(value: Option<&str>) -> Result<(bool, Vec<Message>), &'static str> {
    let text = value
        .filter(|s| s.chars().all(|ch| valid(ch as u32)))
        .ok_or("Unmappable character in Win32 fill")?;
    // EM_SETSEL, WM_CHAR(Backspace), then one WM_CHAR per BMP code unit.
    let mut messages = vec![(0xb1, 0, -1), (0x102, 8, 1)];
    messages.extend(text.chars().map(|ch| (0x102, ch as usize, 1)));
    Ok((!text.is_ascii(), messages))
}

#[cfg(windows)]
pub(super) fn send(
    hwnd: windows::Win32::Foundation::HWND,
    p: crate::protocol::Point,
    op: crate::protocol::Op,
    value: Option<&str>,
) -> anyhow::Result<Option<&'static str>> {
    use windows::Win32::{
        Foundation::*,
        Graphics::Gdi::{ClientToScreen, ScreenToClient},
        UI::WindowsAndMessaging::*,
    };
    let (unicode, messages) = if op == crate::protocol::Op::Fill {
        match replacement(value) {
            Ok(plan) => plan,
            Err(reason) => return Ok(Some(reason)),
        }
    } else {
        (false, vec![])
    };
    let [x, y, _, _] = super::rect(hwnd)?;
    let mut point = POINT {
        x: x + p.x,
        y: y + p.y,
    };
    let pid = super::owner(hwnd)?;
    let mut target = hwnd;
    unsafe {
        ScreenToClient(target, &mut point).ok()?;
        loop {
            let mut area = RECT::default();
            GetClientRect(target, &mut area)?;
            if point.x < 0 || point.y < 0 || point.x >= area.right || point.y >= area.bottom {
                return Ok(Some("Outside client area"));
            }
            let child = ChildWindowFromPointEx(target, point, CWP_SKIPINVISIBLE | CWP_SKIPDISABLED);
            if child == target {
                break;
            }
            if super::owner(child)? != pid {
                return Ok(Some("Foreign child window"));
            }
            ClientToScreen(target, &mut point).ok()?;
            ScreenToClient(child, &mut point).ok()?;
            target = child;
        }
        if point.x.max(point.y) > 32767 {
            return Ok(Some("Client coordinates out of range"));
        }
        if unicode && !IsWindowUnicode(target).as_bool() {
            return Ok(Some("Unicode fill requires a Unicode child window"));
        }
        let coords = LPARAM((point.x | point.y << 16) as isize);
        PostMessageW(Some(target), WM_LBUTTONDOWN, WPARAM(1), coords)?;
        PostMessageW(Some(target), WM_LBUTTONUP, WPARAM(0), coords)?;
        for (msg, key, data) in messages {
            PostMessageW(Some(target), msg, WPARAM(key), LPARAM(data))?;
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_control_surrogate_and_supplementary_before_click() {
        for input in [
            None,
            Some("ok\0"),
            Some("ok\x1f"),
            Some("bad\n"),
            Some("bad\t"),
            Some("bad\x7f"),
            Some("ok\u{85}"),
            Some("ok😊"),
        ] {
            assert!(replacement(input).is_err());
        }
        for code in [0xd800, 0xdfff, 0x10000] {
            assert!(!valid(code))
        }
        for code in [32, 126, 160, 0xd7ff, 0xe000, 0xffff] {
            assert!(valid(code))
        }
    }
    #[test]
    fn bmp_replacement_sequence() {
        for text in ["A ~", "中文，测试 café", ""] {
            let (unicode, messages) = replacement(Some(text)).unwrap();
            assert_eq!(unicode, !text.is_ascii());
            assert_eq!(messages[..2], [(0xb1, 0, -1), (0x102, 8, 1)]);
            assert_eq!(
                messages[2..],
                text.encode_utf16()
                    .map(|ch| (0x102, ch as usize, 1))
                    .collect::<Vec<_>>()
            );
        }
    }
}
