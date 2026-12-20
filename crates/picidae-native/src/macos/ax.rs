//! 只在这一层转换 AX/CF 的所有权。树中的对象保留引用，不能缓存裸指针。
use accessibility_sys::*;
use anyhow::{Context, Result, ensure};
use core_foundation::{
    array::CFArray,
    base::{CFType, TCFType},
    boolean::CFBoolean,
    number::CFNumber,
    string::CFString,
};
use std::ptr;

#[derive(Debug)]
pub(super) struct AxFailure {
    pub code: AXError,
    pub operation: String,
}

impl std::fmt::Display for AxFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "AX {} failed ({})", self.operation, self.code)
    }
}
impl std::error::Error for AxFailure {}

pub(super) fn check(code: AXError, operation: &str) -> Result<()> {
    ensure!(
        code == kAXErrorSuccess,
        AxFailure {
            code,
            operation: operation.into()
        }
    );
    Ok(())
}

enum Attribute {
    Unsupported,
    NoValue,
    Present(CFType),
}

// 区分提供程序没有暴露属性、没有值和类型不符。只有明确的 CFBoolean true 能通过。
#[derive(Debug, PartialEq)]
pub(super) enum Enabled {
    Boolean(bool),
    Unsupported,
    NoValue,
    InvalidType,
}

impl Enabled {
    fn from_attr(attr: Attribute) -> Self {
        match attr {
            Attribute::Unsupported => Self::Unsupported,
            Attribute::NoValue => Self::NoValue,
            Attribute::Present(value) => value
                .downcast::<CFBoolean>()
                .map(|v| Self::Boolean(v.into()))
                .unwrap_or(Self::InvalidType),
        }
    }

    pub fn value(&self) -> Option<bool> {
        if let Self::Boolean(value) = self {
            Some(*value)
        } else {
            None
        }
    }

    pub fn denial(&self) -> Option<&'static str> {
        match self {
            Self::Boolean(true) => None,
            Self::Boolean(false) => Some("AXEnabled is false"),
            Self::Unsupported => Some("AXEnabled attribute unsupported"),
            Self::NoValue => Some("AXEnabled has no value"),
            Self::InvalidType => Some("AXEnabled is not CFBoolean"),
        }
    }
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

    fn read_attr(&self, name: &str) -> Result<Attribute> {
        let name_cf = CFString::new(name);
        let mut value = ptr::null();
        let result = unsafe {
            AXUIElementCopyAttributeValue(self.raw(), name_cf.as_concrete_TypeRef(), &mut value)
        };
        if result == kAXErrorNoValue {
            return Ok(Attribute::NoValue);
        }
        if result == kAXErrorAttributeUnsupported {
            return Ok(Attribute::Unsupported);
        }
        check(result, name)?;
        ensure!(!value.is_null(), "Empty AX attribute {name}");
        Ok(Attribute::Present(unsafe {
            CFType::wrap_under_create_rule(value)
        }))
    }

    fn attr(&self, name: &str) -> Result<Option<CFType>> {
        Ok(match self.read_attr(name)? {
            Attribute::Present(value) => Some(value),
            Attribute::NoValue | Attribute::Unsupported => None,
        })
    }

    pub fn enabled(&self) -> Result<Enabled> {
        Ok(Enabled::from_attr(self.read_attr("AXEnabled")?))
    }

    pub fn string(&self, name: &str) -> Result<Option<String>> {
        Ok(self
            .attr(name)?
            .and_then(|v| v.downcast::<CFString>())
            .map(|s| s.to_string()))
    }

    pub fn scalar(&self) -> Result<Option<serde_json::Value>> {
        let Some(value) = self.attr("AXValue")? else {
            return Ok(None);
        };
        if let Some(s) = value.downcast::<CFString>() {
            return Ok(Some(s.to_string().into()));
        }
        if let Some(flag) = value.downcast::<CFBoolean>() {
            return Ok(Some(bool::from(flag).into()));
        }
        Ok(value
            .downcast::<CFNumber>()
            .and_then(|n| n.to_f64())
            .map(Into::into))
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

    pub fn actions(&self) -> Result<Vec<String>> {
        let mut result = ptr::null();
        check(
            unsafe { AXUIElementCopyActionNames(self.raw(), &mut result) },
            "read actions",
        )?;
        ensure!(!result.is_null(), "Missing AX actions");
        let names: CFArray = unsafe { CFArray::wrap_under_create_rule(result) };
        names
            .iter()
            .map(|entry| {
                unsafe { CFType::wrap_under_get_rule(*entry) }
                    .downcast::<CFString>()
                    .map(|s| s.to_string())
                    .context("Invalid AX action")
            })
            .collect()
    }

    pub fn can_press(&self) -> Result<bool> {
        Ok(self
            .actions()?
            .iter()
            .any(|action| action == kAXPressAction))
    }

    pub fn writable(&self, name: &str) -> Result<bool> {
        let mut settable = 0;
        let result = unsafe {
            AXUIElementIsAttributeSettable(
                self.raw(),
                CFString::new(name).as_concrete_TypeRef(),
                &mut settable,
            )
        };
        if result == kAXErrorAttributeUnsupported {
            return Ok(false);
        }
        check(result, "writable")?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enabled_requires_explicit_cfboolean_true() {
        let yes = Enabled::from_attr(Attribute::Present(CFBoolean::true_value().as_CFType()));
        assert_eq!(yes.value(), Some(true));
        assert_eq!(yes.denial(), None);
        let no = Enabled::from_attr(Attribute::Present(CFBoolean::false_value().as_CFType()));
        assert_eq!(no.value(), Some(false));
        assert!(no.denial().is_some());
        for (raw, expected) in [
            (
                Attribute::Present(CFNumber::from(1).as_CFType()),
                Enabled::InvalidType,
            ),
            (Attribute::NoValue, Enabled::NoValue),
            (Attribute::Unsupported, Enabled::Unsupported),
        ] {
            let enabled = Enabled::from_attr(raw);
            assert_eq!(enabled, expected);
            assert_eq!(enabled.value(), None);
            assert!(enabled.denial().is_some());
        }
    }
}
