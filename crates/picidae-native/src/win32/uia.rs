use crate::{
    protocol::*,
    worker::{Semantic, ms},
};
use anyhow::{Result, ensure};
use std::time::Instant;
use windows::{
    Win32::{
        Foundation::*,
        Graphics::Gdi::ClientToScreen,
        System::Com::*,
        UI::{Accessibility::*, WindowsAndMessaging::GetClientRect},
    },
    core::{BSTR, Interface},
};

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

pub struct Client {
    automation: IUIAutomation2,
    _apartment: Apartment,
}

struct Node {
    element: IUIAutomationElement,
    name: String,
    edit: bool,
    label: bool,
    bounds: Rect,
}

fn local(b: RECT, r: Rect) -> Rect {
    [
        b.left.saturating_sub(r[0]),
        b.top.saturating_sub(r[1]),
        b.right.saturating_sub(b.left),
        b.bottom.saturating_sub(b.top),
    ]
}
impl Node {
    fn inside(&self, r: Rect) -> bool {
        let [x, y, w, h] = self.bounds;
        x >= 0
            && y >= 0
            && w > 0
            && h > 0
            && x.saturating_add(w) <= r[2]
            && y.saturating_add(h) <= r[3]
    }
    fn pattern<T: Interface>(&self, id: UIA_PATTERN_ID) -> Result<Option<T>> {
        // UIA returns S_OK with a null pointer for unsupported patterns.
        match unsafe { self.element.GetCurrentPattern(id) } {
            Ok(pattern) => Ok(Some(pattern.cast()?)),
            Err(e) if e.code() == E_POINTER || e.code().0 as u32 == UIA_E_NOTSUPPORTED => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
}

impl Client {
    pub fn new() -> Result<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            let apartment = Apartment;
            let automation: IUIAutomation2 =
                CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
            automation.SetAutoSetFocus(false)?;
            Ok(Self {
                automation,
                _apartment: apartment,
            })
        }
    }

    fn controls(&self, hwnd: HWND, r: Rect) -> Result<Vec<Node>> {
        unsafe {
            let root = self.automation.ElementFromHandle(hwnd)?;
            let mut area = RECT::default();
            GetClientRect(hwnd, &mut area)?;
            let mut origin = POINT::default();
            ClientToScreen(hwnd, &mut origin).ok()?;
            let all = root.FindAll(
                TreeScope_Descendants,
                &self.automation.CreateTrueCondition()?,
            )?;
            let mut nodes = vec![];
            for i in 0..all.Length()? {
                let element = all.GetElement(i)?;
                let role = element.CurrentControlType()?;
                let edit = role == UIA_EditControlTypeId || role == UIA_DocumentControlTypeId;
                let label = role == UIA_TextControlTypeId;
                if !edit
                    && !label
                    && ![
                        UIA_ButtonControlTypeId,
                        UIA_CheckBoxControlTypeId,
                        UIA_MenuItemControlTypeId,
                        UIA_ListItemControlTypeId,
                    ]
                    .contains(&role)
                {
                    continue;
                }
                let b = element.CurrentBoundingRectangle()?;
                if b.bottom <= origin.y
                    || b.top >= origin.y + area.bottom
                    || b.right <= origin.x
                    || b.left >= origin.x + area.right
                {
                    continue;
                }
                let name = element.CurrentName()?.to_string();
                nodes.push(Node {
                    element,
                    name,
                    edit,
                    label,
                    bounds: local(b, r),
                });
            }
            Ok(nodes)
        }
    }

    pub fn read(&self, hwnd: HWND, r: Rect) -> Result<Contents> {
        let mut result = Contents::default();
        let mut labels = vec![];
        for node in self.controls(hwnd, r)? {
            unsafe {
                if !node.inside(r) || node.element.CurrentIsOffscreen()?.as_bool() {
                    continue;
                }
                result.has_a11y = true;
                if node.label {
                    labels.push(node.name)
                } else if node.edit
                    && !node.element.CurrentIsPassword()?.as_bool()
                    && let Some(reader) =
                        node.pattern::<IUIAutomationValuePattern>(UIA_ValuePatternId)?
                {
                    ensure!(
                        result
                            .fields
                            .insert(node.name, reader.CurrentValue()?.to_string())
                            .is_none(),
                        "Ambiguous field"
                    );
                }
            }
        }
        result.text = labels.join("\n");
        Ok(result)
    }

    pub fn act(
        &self,
        hwnd: HWND,
        r: Rect,
        op: Op,
        target: &str,
        value: Option<&str>,
        point: Option<Point>,
    ) -> Result<Semantic> {
        let fill = op == Op::Fill;
        ensure!(!fill || value.is_some(), "Invalid action");
        let controls = self.controls(hwnd, r)?;
        let mut named = vec![];
        let mut hits = vec![];
        for node in controls.iter().filter(|n| !n.label) {
            if node.edit == fill && node.name == target {
                named.push(node)
            }
            if point.is_some_and(|p| p.inside(node.bounds)) {
                hits.push(node)
            }
        }
        if let Some(p) = point
            && (hits.len() > 1
                || hits.first().is_some_and(|n| n.edit != fill)
                || (named.len() == 1 && !p.inside(named[0].bounds)))
        {
            return Ok(Semantic::Unsafe("Point disagrees with UIA control"));
        }
        let matches = if point.is_none() { &named } else { &hits };
        if matches.is_empty() && named.is_empty() {
            return Ok(Semantic::Absent("No matching UIA control"));
        }
        let &[node] = matches.as_slice() else {
            return Ok(Semantic::Unsafe("Ambiguous UIA control"));
        };
        let el = &node.element;
        unsafe {
            let enabled = || -> windows::core::Result<bool> {
                Ok(el.CurrentIsEnabled()?.as_bool() && !el.CurrentIsOffscreen()?.as_bool())
            };
            if !node.inside(r) || !enabled()? {
                return Ok(Semantic::Unsafe("Inactive or clipped UIA control"));
            }
            let action: Box<dyn FnOnce() -> windows::core::Result<()>> = if fill {
                let Some(writer) = node.pattern::<IUIAutomationValuePattern>(UIA_ValuePatternId)?
                else {
                    return Ok(Semantic::Unsafe("No writable ValuePattern"));
                };
                if writer.CurrentIsReadOnly()?.as_bool() {
                    return Ok(Semantic::Unsafe("No writable ValuePattern"));
                }
                let text = BSTR::from(value.unwrap());
                Box::new(move || writer.SetValue(&text))
            } else if let Some(pattern) =
                node.pattern::<IUIAutomationInvokePattern>(UIA_InvokePatternId)?
            {
                Box::new(move || pattern.Invoke())
            } else if let Some(pattern) =
                node.pattern::<IUIAutomationTogglePattern>(UIA_TogglePatternId)?
            {
                Box::new(move || pattern.Toggle())
            } else if let Some(pattern) =
                node.pattern::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)?
            {
                Box::new(move || pattern.Select())
            } else {
                return Ok(Semantic::Unsafe("No supported click pattern"));
            };
            if local(el.CurrentBoundingRectangle()?, r) != node.bounds
                || !enabled()?
                || self.automation.AutoSetFocus()?.as_bool()
                || super::guard(hwnd)? != r
            {
                return Ok(Semantic::Unsafe("UIA target changed"));
            }
            let start = Instant::now();
            action()?;
            Ok(Semantic::Sent(node.bounds, ms(start)))
        }
    }
}
