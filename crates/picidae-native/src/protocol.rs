use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub type Rect = [i32; 4];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Op {
    Click,
    Fill,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

// 允许原有裸坐标。直接 JSONL 客户端显式提供状态时，拒绝 blocked 或未知值。
#[cfg(target_os = "macos")]
fn visible_point<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Point, D::Error> {
    let raw = serde_json::Value::deserialize(d)?;
    if raw.get("status").is_some_and(|status| status != "visible") {
        return Err(serde::de::Error::custom("Invalid visual target"));
    }
    serde_json::from_value(raw).map_err(serde::de::Error::custom)
}

impl Point {
    pub fn inside(self, [x, y, w, h]: Rect) -> bool {
        self.x >= x && self.y >= y && self.x < x.saturating_add(w) && self.y < y.saturating_add(h)
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "command", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Read,
    #[cfg(target_os = "macos")]
    Cancel,
    #[cfg(target_os = "macos")]
    InspectAx {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<usize>,
    },
    ActSemantic {
        op: Op,
        target: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<serde_json::Value>,
    },
    Prepare {
        op: Op,
        target: String,
    },
    Commit {
        seq: u64,
        #[cfg_attr(target_os = "macos", serde(deserialize_with = "visible_point"))]
        point: Point,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<serde_json::Value>,
    },
}

#[derive(Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Contents {
    pub has_a11y: bool,
    pub fields: BTreeMap<String, String>,
    pub text: String,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Delivery {
    ConfirmedVisual,
    Uncertain,
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Track {
    Atspi,
    Uia,
    Ax,
    X11Pixel,
    Win32Pixel,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(
    tag = "decision",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum Decision {
    Fallback {
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        track: Option<Track>,
        #[serde(skip_serializing_if = "Option::is_none")]
        settle_ms: Option<u64>,
    },
    Blocked {
        track: Track,
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        settle_ms: Option<u64>,
    },
    Stale {
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        roi_mad: Option<f64>,
    },
    Dispatched {
        track: Track,
        #[serde(rename = "box", skip_serializing_if = "Option::is_none")]
        bounds: Option<Rect>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pointer_unchanged: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        delivery: Option<Delivery>,
        dispatch_ms: u64,
        settle_ms: u64,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub enum Response {
    Read(Contents),
    #[cfg(target_os = "macos")]
    Inspection {
        ax_tree: serde_json::Value,
    },
    Prepared {
        seq: u64,
        revision: u64,
        width: u32,
        height: u32,
        capture_ms: u64,
        png: String,
        #[cfg(target_os = "macos")]
        #[serde(skip_serializing_if = "Option::is_none")]
        window_id: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        window_rect: Option<Rect>,
    },
    Action {
        tier: u8,
        gate_ms: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        observed: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        revision: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        max_noise_mad: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        window_rect: Option<Rect>,
        #[serde(flatten)]
        result: Decision,
    },
    Interrupted {
        interrupted: String,
    },
    Error {
        error: String,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn all_commands_round_trip_and_accept_locator_metadata() {
        for request in [
            json!({"command":"read"}),
            json!({"command":"act_semantic","op":"fill","target":"Title","value":"中文"}),
            json!({"command":"act_semantic","op":"click","target":"Apply"}),
            json!({"command":"prepare","op":"click","target":"Apply"}),
            json!({"command":"commit","seq":1,"point":{"x":10,"y":4},"value":""}),
        ] {
            let decoded: Command = serde_json::from_value(request.clone()).unwrap();
            assert_eq!(serde_json::to_value(decoded).unwrap(), request);
        }
        let commit = json!({"command":"commit","seq":1,"point":{"status":"visible","x":1,"y":2,"output_tokens":3}});
        assert!(serde_json::from_value::<Command>(commit).is_ok());
        #[cfg(target_os = "macos")]
        assert!(
            serde_json::from_value::<Command>(
                json!({"command":"commit","seq":1,"point":{"status":"blocked","x":1,"y":2}})
            )
            .is_err()
        );
        for invalid in [
            json!({"command":"commit","seq":1,"point":{"x":false,"y":1}}),
            json!({"command":"commit","seq":1,"point":{"x":0.5,"y":1}}),
            json!({"command":"prepare","op":"fill","target":"Title","value":"secret"}),
            json!({"command":"act_semantic","op":"press","target":"Enter"}),
        ] {
            assert!(serde_json::from_value::<Command>(invalid).is_err())
        }
    }

    fn round_trip(wire: Value) {
        let response: Response = serde_json::from_str(&wire.to_string()).unwrap();
        assert_eq!(serde_json::to_value(response).unwrap(), wire)
    }

    #[test]
    fn all_responses_round_trip_with_platform_specific_fields() {
        for wire in [
            json!({"hasA11y":true,"fields":{"Title":"hello"},"text":"world"}),
            json!({"seq":1,"revision":1,"width":600,"height":400,"captureMs":4,"png":"AAAA"}),
            json!({"seq":1,"revision":1,"width":600,"height":400,"captureMs":4,"png":"AAAA","windowRect":[-10,23,600,400]}),
            json!({"decision":"fallback","tier":1,"gateMs":1,"reason":"No AT-SPI accessibility tree"}),
            json!({"decision":"fallback","tier":1,"gateMs":1,"track":"uia","windowRect":[-1,0,30,40],"reason":"No matching UIA control","observed":0,"settleMs":0}),
            json!({"decision":"dispatched","tier":1,"track":"atspi","box":[0,0,60,40],"observed":0,"gateMs":2,"dispatchMs":3,"settleMs":0}),
            json!({"interrupted":"User takeover"}),
            json!({"interrupted":"Window disappeared"}),
            json!({"error":"Point outside window"}),
        ] {
            round_trip(wire)
        }
        for mut wire in [
            json!({"decision":"stale","reason":"window_changed"}),
            json!({"decision":"stale","reason":"target_roi_changed","roiMad":4.25}),
            json!({"decision":"blocked","track":"atspi","reason":"Inactive control"}),
            json!({"decision":"blocked","track":"uia","reason":"UIA target changed","settleMs":0,"windowRect":[-1,0,30,40]}),
            json!({"decision":"blocked","track":"win32_pixel","reason":"Outside client area"}),
            json!({"decision":"dispatched","track":"uia","windowRect":[-1,0,30,40],"box":[0,0,30,40],"dispatchMs":4,"settleMs":0}),
            json!({"decision":"dispatched","track":"atspi","box":[0,0,30,40],"dispatchMs":4,"settleMs":80}),
            json!({"decision":"dispatched","track":"x11_pixel","pointerUnchanged":true,"delivery":"confirmed_visual","dispatchMs":4,"settleMs":160}),
            json!({"decision":"dispatched","track":"win32_pixel","pointerUnchanged":false,"delivery":"uncertain","dispatchMs":4,"settleMs":250,"windowRect":[-1,0,30,40]}),
        ] {
            wire.as_object_mut().unwrap().extend(
                json!({"tier":2,"gateMs":2,"revision":1,"observed":5,"maxNoiseMad":0.3})
                    .as_object()
                    .unwrap()
                    .clone(),
            );
            round_trip(wire)
        }
    }
}
