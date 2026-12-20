//! 只在这一层转换 AX/CF 的所有权。树中的对象保留引用，不能缓存裸指针。
use accessibility_sys::*;
use anyhow::{Context, Result, ensure};
use core_foundation::{
    array::CFArray,
    base::{CFType, TCFType},
    boolean::CFBoolean,
    string::CFString,
};
use std::ptr;

pub(super) fn check(code: AXError, operation: &str) -> Result<()> {
    ensure!(code == kAXErrorSuccess, "AX {operation} failed ({code})");
    Ok(())
}

#[derive(Clone, PartialEq)]
pub(super) struct Element(CFType);

impl Element {
    pub fn app(pid: i32) -> Result<Self> {
        let app = unsafe { AXUIElementCreateApplication(pid) };
        ensure!(!app.is_null(), "Missing AX application");
        Self::checked(unsafe { CFType::wrap_under_create_rule(app.cast()) })
    }

    fn checked(value: CFType) -> Result<Self> {
        ensure!(
            value.type_of() == unsafe { AXUIElementGetTypeID() },
            "Invalid AX element"
        );
        let el = Self(value);
        check(
            unsafe { AXUIElementSetMessagingTimeout(el.raw(), 0.25) },
            "set timeout",
        )?;
        Ok(el)
    }

    pub fn raw(&self) -> AXUIElementRef {
        self.0.as_CFTypeRef().cast_mut().cast()
    }

    pub fn pid(&self) -> Result<i32> {
        let mut pid = 0;
        check(unsafe { AXUIElementGetPid(self.raw(), &mut pid) }, "pid")?;
        Ok(pid)
    }

    fn attr(&self, name: &str) -> Result<Option<CFType>> {
        let name_cf = CFString::new(name);
        let mut value = ptr::null();
        let result = unsafe {
            AXUIElementCopyAttributeValue(self.raw(), name_cf.as_concrete_TypeRef(), &mut value)
        };
        if [kAXErrorNoValue, kAXErrorAttributeUnsupported].contains(&result) {
            return Ok(None);
        }
        check(result, name)?;
        ensure!(!value.is_null(), "Empty AX attribute {name}");
        Ok(Some(unsafe { CFType::wrap_under_create_rule(value) }))
    }

    pub fn string(&self, name: &str) -> Result<Option<String>> {
        Ok(self
            .attr(name)?
            .and_then(|v| v.downcast::<CFString>())
            .map(|s| s.to_string()))
    }

    pub fn flag(&self, name: &str) -> Result<Option<bool>> {
        Ok(self
            .attr(name)?
            .and_then(|v| v.downcast::<CFBoolean>())
            .map(bool::from))
    }

    pub fn element(&self, name: &str) -> Result<Option<Self>> {
        self.attr(name)?.map(Self::checked).transpose()
    }

    pub fn children(&self, name: &str, limit: usize) -> Result<Vec<Self>> {
        let Some(value) = self.attr(name)? else {
            return Ok(vec![]);
        };
        let array = value.downcast::<CFArray>().context("Invalid AX children")?;
        ensure!(array.len() as usize <= limit, "AX traversal limit exceeded");
        array
            .iter()
            .map(|item| Self::checked(unsafe { CFType::wrap_under_get_rule(*item) }))
            .collect()
    }

    // 64 位 macOS 上 CGPoint 和 CGSize 均由两个连续的 CGFloat 组成。
    fn pair(&self, name: &str, kind: AXValueType) -> Result<[f64; 2]> {
        let value = self.attr(name)?.context("AX geometry unavailable")?;
        ensure!(
            value.type_of() == unsafe { AXValueGetTypeID() },
            "Invalid AX geometry"
        );
        let mut pair = [0.0_f64; 2];
        let ok = unsafe {
            AXValueGetValue(
                value.as_CFTypeRef().cast_mut().cast(),
                kind,
                pair.as_mut_ptr().cast(),
            )
        };
        ensure!(
            ok && pair.iter().all(|x| x.is_finite()),
            "Invalid AX geometry"
        );
        Ok(pair)
    }

    pub fn rect(&self) -> Result<crate::protocol::Rect> {
        let [x, y] = self.pair("AXPosition", kAXValueTypeCGPoint)?;
        let [w, h] = self.pair("AXSize", kAXValueTypeCGSize)?;
        Ok([
            x.round() as i32,
            y.round() as i32,
            w.round() as i32,
            h.round() as i32,
        ])
    }

    pub fn can_press(&self) -> Result<bool> {
        let mut result = ptr::null();
        check(
            unsafe { AXUIElementCopyActionNames(self.raw(), &mut result) },
            "read actions",
        )?;
        ensure!(!result.is_null(), "Missing AX actions");
        let names: CFArray = unsafe { CFArray::wrap_under_create_rule(result) };
        let press = CFString::new(kAXPressAction);
        Ok(names.iter().any(|entry| unsafe {
            core_foundation::base::CFEqual(*entry, press.as_CFTypeRef()) != 0
        }))
    }

    pub fn writable(&self, name: &str) -> Result<bool> {
        let mut settable = 0;
        check(
            unsafe {
                AXUIElementIsAttributeSettable(
                    self.raw(),
                    CFString::new(name).as_concrete_TypeRef(),
                    &mut settable,
                )
            },
            "writable",
        )?;
        Ok(settable != 0)
    }

    pub fn enable(&self, attribute: &str) -> Result<()> {
        let name = CFString::new(attribute);
        let value = CFBoolean::true_value();
        super::guard::check_cancelled();
        check(
            unsafe {
                AXUIElementSetAttributeValue(
                    self.raw(),
                    name.as_concrete_TypeRef(),
                    value.as_CFTypeRef(),
                )
            },
            attribute,
        )
    }

    // 在最后的焦点核验之前准备好 CF 对象，尽量缩短检查与调用之间的间隔。
    pub fn prepare(&self, text: Option<&str>) -> impl FnOnce() -> AXError + '_ {
        let attr = CFString::new(if text.is_some() {
            "AXValue"
        } else {
            kAXPressAction
        });
        let value = text.map(CFString::new);
        move || unsafe {
            match value {
                Some(value) => AXUIElementSetAttributeValue(
                    self.raw(),
                    attr.as_concrete_TypeRef(),
                    value.as_CFTypeRef(),
                ),
                None => AXUIElementPerformAction(self.raw(), attr.as_concrete_TypeRef()),
            }
        }
    }
}
