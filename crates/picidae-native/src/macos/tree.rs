//! 诊断树只读。编号仅在快照内有效，不提供按编号变更控件的接口。
use super::{Element, Window, guard, label, local};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::HashMap,
    time::{Duration, Instant},
};

#[derive(Default)]
pub(super) struct History(RefCell<HashMap<(String, String), Option<Element>>>);

impl Window {
    // 动作与诊断共用遍历上限。诊断保留不完整的前缀，执行必须拿到完整结果。
    pub(super) fn walk(
        &self,
        limit: usize,
        mut visit: impl FnMut(&Element, &str, Option<usize>, usize) -> Result<bool>,
    ) -> Result<()> {
        ensure!((1..=2000).contains(&limit), "Invalid AX tree limit");
        let start = Instant::now();
        let mut stack = vec![(self.window.clone(), None, 0)];
        let mut remaining = limit - 1;
        let mut index = 0;
        while let Some((el, parent, depth)) = stack.pop() {
            guard::check_cancelled();
            ensure!(depth <= 40, "AX traversal limit exceeded");
            ensure!(
                start.elapsed() < Duration::from_secs(2),
                "AX traversal timeout"
            );
            let role = el.string("AXRole")?.context("Unknown AX role")?;
            if visit(&el, &role, parent, index)? {
                let children = el.children("AXChildren", remaining)?;
                remaining -= children.len();
                stack.extend(
                    children
                        .into_iter()
                        .rev()
                        .map(|child| (child, Some(index), depth + 1)),
                );
            }
            index += 1;
        }
        ensure!(
            start.elapsed() < Duration::from_secs(2),
            "AX traversal timeout"
        );
        Ok(())
    }

    pub(super) fn inspect(&self, limit: usize) -> Result<Value> {
        let start = Instant::now();
        let window = self.window.rect()?;
        let mut nodes = vec![];
        let mut history = self.inspection.0.borrow_mut();
        let mut fresh = HashMap::new();
        let result = self.walk(limit, |el, role, parent, index| {
            let subrole = el.string("AXSubrole")?;
            let secure = subrole.as_deref() == Some("AXSecureTextField");
            let identifier = el
                .string("AXDOMIdentifier")?
                .filter(|v| !v.is_empty())
                .or(el.string("AXIdentifier")?);
            let owned = el.pid()? == self.pid
                && (el == &self.window || el.element("AXWindow")?.as_ref() == Some(&self.window));
            let accessible = el
                .string("AXTitle")?
                .filter(|s| !s.is_empty())
                .or(el.string("AXDescription")?)
                .unwrap_or_default();
            let mut name = label(el)?;
            if role == "AXStaticText" && name.is_empty() {
                name = el.string("AXValue")?.unwrap_or_default();
            }
            // 旧对象只用于比较。相同标识同时出现多次时，下一次读不报告身份连续。
            let key = (
                role.to_owned(),
                identifier.clone().unwrap_or_else(|| name.clone()),
            );
            let same = history
                .get(&key)
                .and_then(Option::as_ref)
                .map(|old| old == el);
            fresh
                .entry(key)
                .and_modify(|old| *old = None)
                .or_insert_with(|| Some(el.clone()));
            let bounds = match el.rect() {
                Ok(rect) => local(rect, window),
                Err(e) if e.to_string() == "AX geometry unavailable" => None,
                Err(e) => return Err(e),
            };
            let value = if secure { None } else { el.scalar()? };
            let enabled = el.enabled()?;
            nodes.push(json!({
                "index": index, "parent": parent, "role": role, "subrole": subrole,
                "name": name, "identifier": identifier, "accessibleName": accessible,
                "value": value, "secure": secure, "enabled": enabled.value(),
                "enabledDenial": enabled.denial(),
                "selected": el.flag("AXSelected")?, "focused": el.flag("AXFocused")?,
                "writable": !secure && el.writable("AXValue")?, "actions": el.actions()?,
                "bounds": bounds, "owned": owned, "sameObjectAsPrevious": same,
            }));
            Ok(!secure)
        });
        if result.is_ok() {
            *history = fresh;
        } else {
            history.clear();
        }
        let issue = result.err().map(|e| e.to_string());
        let reason = issue.as_deref().unwrap_or_default();
        Ok(
            json!({"pid":self.pid,"title":self.title,"windowRect":window,
            "readMs":start.elapsed().as_secs_f64()*1000.,"nodeCount":nodes.len(),"nodes":nodes,
            "partial":issue.is_some(),"truncated":reason.contains("limit"),
            "timeout":reason.contains("timeout")||reason.contains("-25204"),
            "permissionDenied":reason.contains("-25211"),"error":issue}),
        )
    }
}
