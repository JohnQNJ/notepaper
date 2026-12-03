//! 窗口边缘吸附隐藏：拖到屏幕左/右/上边缘时自动滑出隐藏，
//! 鼠标靠近对应边缘时再滑入弹出。吸附后只露出 `reveal_px` 像素（默认 2，可为 0）。
//!
//! 实现要点：
//! - 拖动结束靠 `WindowEvent::Moved` 的防抖判定（180ms 内无新事件视为松手）。
//! - 0 像素完全隐藏后窗口不再接收鼠标事件，因此靠 Rust 后台线程轮询全局光标位置
//!   （Windows `GetCursorPos`）来触发弹出；非 Windows 平台退化为只贴边不隐藏。
//! - 隐藏/弹出动画在独立线程里按帧调用 `set_position` 实现滑出/滑入。

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow};

/// 吸附的屏幕边缘。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Edge {
    Left,
    Right,
    Top,
}

impl Edge {
    fn as_str(self) -> &'static str {
        match self {
            Edge::Left => "left",
            Edge::Right => "right",
            Edge::Top => "top",
        }
    }

    fn from_str(value: &str) -> Option<Edge> {
        match value {
            "left" => Some(Edge::Left),
            "right" => Some(Edge::Right),
            "top" => Some(Edge::Top),
            _ => None,
        }
    }
}

// 调参常量（物理像素 / 毫秒）。
const SNAP_THRESHOLD: i64 = 8; // 拖到距边缘多少像素内触发吸附
const TRIGGER_DEPTH: i32 = 3; // 鼠标距边缘多少像素内触发弹出
const DRAG_END_DELAY: Duration = Duration::from_millis(180); // 松手判定
const HIDE_DELAY: Duration = Duration::from_millis(350); // 鼠标离开后多久隐藏
const ANIMATION_MS: Duration = Duration::from_millis(200);
const FRAME_MS: Duration = Duration::from_millis(16);
const POLL_INTERVAL: Duration = Duration::from_millis(30);
const STARTUP_GRACE: Duration = Duration::from_millis(1500); // 启动初期忽略程序位移
const STAY_MARGIN: i32 = 30; // 鼠标在窗口外扩多少像素内仍保持显示
const MAX_REVEAL: u32 = 500;

struct Inner {
    enabled: bool,
    reveal_px: u32,
    dock: Option<Edge>,
    hidden: bool,
    animating: bool,
    anim_gen: u64,
    /// 程序主动移动（动画/贴齐）期间抑制 Moved 反馈，截止时刻。
    suppress_until: Option<Instant>,
    /// 启动后一段时间内忽略位移事件，避免恢复位置触发误吸附。
    startup_grace_until: Instant,
    pending_drag_end: bool,
    last_user_move: Option<Instant>,
    hide_after: Option<Instant>,
    cursor_supported: bool,
    probed: bool,
}

#[derive(Clone)]
pub struct DockManager {
    inner: Arc<Mutex<Inner>>,
}

impl DockManager {
    pub fn new(enabled: bool, reveal_px: u32) -> Self {
        let cursor_supported = cfg!(windows);
        Self {
            inner: Arc::new(Mutex::new(Inner {
                enabled,
                reveal_px: reveal_px.min(MAX_REVEAL),
                dock: None,
                hidden: false,
                animating: false,
                anim_gen: 0,
                suppress_until: None,
                startup_grace_until: Instant::now() + STARTUP_GRACE,
                pending_drag_end: false,
                last_user_move: None,
                hide_after: None,
                cursor_supported,
                probed: false,
            })),
        }
    }

    pub fn dock_edge(&self) -> Option<Edge> {
        self.inner.lock().unwrap().dock
    }

    /// 设置开关。关闭时若处于吸附隐藏状态，滑回可见并解除吸附。
    pub fn set_enabled(&self, app: &AppHandle, enabled: bool) {
        let prev = {
            let mut s = self.inner.lock().unwrap();
            let prev = s.enabled;
            s.enabled = enabled;
            if !enabled {
                s.pending_drag_end = false;
                s.hide_after = None;
            }
            prev
        };
        if prev == enabled {
            return;
        }
        if enabled {
            return;
        }
        // 关闭：解除吸附，必要时先滑回可见位置。
        let (dock, hidden) = {
            let mut s = self.inner.lock().unwrap();
            let dock = s.dock;
            let hidden = s.hidden;
            s.dock = None;
            s.hidden = false;
            (dock, hidden)
        };
        let Some(edge) = dock else { return };
        if !hidden {
            return;
        }
        let Some(win) = app.get_webview_window("main") else { return };
        let Some(geom) = window_geometry(&win) else { return };
        let (cx, cy) = rect_center(geom.outer);
        let Some(mon) = monitor_bounds_for(&win, cx, cy) else { return };
        let target = visible_pos(edge, mon, geom);
        self.animate(app, target);
    }

    /// 设置露出像素。吸附隐藏中则按新值重新贴齐。
    pub fn set_reveal(&self, app: &AppHandle, reveal: u32) {
        let reveal = reveal.min(MAX_REVEAL);
        let (changed, dock, hidden) = {
            let mut s = self.inner.lock().unwrap();
            let changed = s.reveal_px != reveal;
            s.reveal_px = reveal;
            (changed, s.dock, s.hidden)
        };
        if !changed || !dock.is_some() || !hidden {
            return;
        }
        let Some(win) = app.get_webview_window("main") else { return };
        let Some(geom) = window_geometry(&win) else { return };
        let (cx, cy) = rect_center(geom.outer);
        let Some(mon) = monitor_bounds_for(&win, cx, cy) else { return };
        let target = hidden_pos(dock.unwrap(), mon, geom, reveal);
        self.move_instant(app, target);
    }

    /// 窗口位置变化（用户拖动或程序移动都会触发）。
    pub fn on_window_moved(&self, _app: &AppHandle, _x: i32, _y: i32) {
        let mut s = self.inner.lock().unwrap();
        if !s.enabled || s.animating {
            return;
        }
        let now = Instant::now();
        if now < s.startup_grace_until {
            return;
        }
        if let Some(until) = s.suppress_until {
            if now < until {
                return;
            }
        }
        s.last_user_move = Some(now);
        s.pending_drag_end = true;
    }

    /// 后台轮询入口：处理松手吸附与鼠标靠近弹出/离开隐藏。
    pub fn tick(&self, app: &AppHandle) {
        let snapshot = {
            let s = self.inner.lock().unwrap();
            Snapshot {
                enabled: s.enabled,
                dock: s.dock,
                hidden: s.hidden,
                animating: s.animating,
                pending: s.pending_drag_end,
                last_move: s.last_user_move,
                reveal: s.reveal_px,
                cursor_supported: s.cursor_supported,
            }
        };
        if !snapshot.enabled {
            return;
        }
        let Some(win) = app.get_webview_window("main") else {
            return;
        };
        if win.is_minimized().unwrap_or(false) {
            return;
        }
        let Some(geom) = window_geometry(&win) else {
            return;
        };

        // 启动后首次轮询打印一次窗口几何，用于核对 DWM 边框偏移。
        if !self.inner.lock().unwrap().probed {
            self.inner.lock().unwrap().probed = true;
            let (cx, cy) = rect_center(geom.outer);
            let mon = monitor_bounds_for(&win, cx, cy);
            eprintln!(
                "[edge-dock] probe outer=({},{} {}x{}) inner=({},{} {}x{}) fi=({},{}) mon={:?}",
                geom.outer.0, geom.outer.1, geom.outer.2, geom.outer.3,
                geom.inner.0, geom.inner.1, geom.inner.2, geom.inner.3,
                geom.frame_inset_x(), geom.frame_inset_y(),
                mon,
            );
        }

        // 1. 松手后的吸附/解除吸附判定。
        if snapshot.pending && !snapshot.animating {
            if let Some(t) = snapshot.last_move {
                if t.elapsed() >= DRAG_END_DELAY {
                    self.process_drag_end(app, &win, geom);
                    return;
                }
            }
        }

        let Some(dock) = snapshot.dock else {
            return;
        };
        if !snapshot.cursor_supported || snapshot.animating {
            return;
        }
        let Some(cur) = global_cursor_pos() else {
            return;
        };
        let (cx, cy) = rect_center(geom.outer);
        let Some(mon) = monitor_bounds_for(&win, cx, cy) else {
            return;
        };

        if snapshot.hidden {
            if in_reveal_zone(dock, cur, mon, geom.outer, snapshot.reveal) {
                self.reveal(app, dock, mon, geom);
            }
        } else if win.is_focused().unwrap_or(false) {
            // 正在编辑/聚焦时保持显示，避免鼠标短暂离开就隐藏。
            let mut s = self.inner.lock().unwrap();
            s.hide_after = None;
        } else if in_stay_zone(cur, geom.outer) {
            let mut s = self.inner.lock().unwrap();
            s.hide_after = None;
        } else {
            let mut s = self.inner.lock().unwrap();
            let now = Instant::now();
            let target = s.hide_after.unwrap_or_else(|| now + HIDE_DELAY);
            if now >= target {
                s.hide_after = None;
                drop(s);
                self.hide(app, dock, mon, geom);
            } else {
                s.hide_after = Some(target);
            }
        }
    }

    /// 启动时恢复上次的吸附边缘，并立即贴到隐藏位置。
    pub fn restore_dock(&self, app: &AppHandle, edge: Edge) {
        let enabled = self.inner.lock().unwrap().enabled;
        if !enabled {
            return;
        }
        {
            let mut s = self.inner.lock().unwrap();
            s.dock = Some(edge);
            s.hidden = true;
            s.hide_after = None;
        }
        let Some(win) = app.get_webview_window("main") else { return };
        let Some(geom) = window_geometry(&win) else { return };
        let (cx, cy) = rect_center(geom.outer);
        let Some(mon) = monitor_bounds_for(&win, cx, cy) else { return };
        let reveal = self.inner.lock().unwrap().reveal_px;
        let target = hidden_pos(edge, mon, geom, reveal);
        self.move_instant(app, target);
    }

    fn process_drag_end(&self, app: &AppHandle, win: &WebviewWindow, geom: WindowGeometry) {
        let (cx, cy) = rect_center(geom.outer);
        let Some(mon) = monitor_bounds_for(win, cx, cy) else {
            self.inner.lock().unwrap().pending_drag_end = false;
            return;
        };
        let (mx, _my, mw, _mh) = mon;
        // 用内容区（inner）坐标判定是否贴近边缘，避免 DWM 边框偏移导致误判。
        let (ix, iy, iw, _ih) = geom.inner;
        let left_gap = ix as i64 - mx as i64;
        let right_gap = (mx as i64 + mw as i64) - (ix as i64 + iw as i64);
        let top_gap = iy as i64 - mon.1 as i64;

        let near = |gap: i64| gap <= SNAP_THRESHOLD;

        let mut s = self.inner.lock().unwrap();
        s.pending_drag_end = false;

        if let Some(cur) = s.dock {
            // 已吸附且仍在原边缘：贴齐并保持可见。
            let still = match cur {
                Edge::Left => near(left_gap),
                Edge::Right => near(right_gap),
                Edge::Top => near(top_gap),
            };
            if still {
                s.hidden = false;
                s.hide_after = None;
                drop(s);
                let target = visible_pos(cur, mon, geom);
                self.move_instant(app, target);
                return;
            }
            // 被拖离原边缘：解除吸附，继续尝试吸附到新边缘（支持在边缘间移动）。
            s.dock = None;
            s.hidden = false;
            s.hide_after = None;
        }

        // 取最近的一条边缘吸附。
        let mut best: Option<(Edge, i64)> = None;
        let consider = |best: &mut Option<(Edge, i64)>, edge, gap: i64| {
            if near(gap) {
                let d = gap.abs();
                if best.map(|(_, b)| d < b).unwrap_or(true) {
                    *best = Some((edge, d));
                }
            }
        };
        consider(&mut best, Edge::Left, left_gap);
        consider(&mut best, Edge::Right, right_gap);
        consider(&mut best, Edge::Top, top_gap);
        let Some((edge, _)) = best else {
            return;
        };
        s.dock = Some(edge);
        s.hidden = true;
        s.hide_after = None;
        drop(s);
        let reveal = self.inner.lock().unwrap().reveal_px;
        let target = hidden_pos(edge, mon, geom, reveal);
        log_snap("snap-hide", edge, mon, geom, reveal, target);
        self.animate(app, target);
    }

    fn reveal(&self, app: &AppHandle, edge: Edge, mon: Monitor, geom: WindowGeometry) {
        {
            let mut s = self.inner.lock().unwrap();
            s.hidden = false;
            s.hide_after = None;
        }
        let target = visible_pos(edge, mon, geom);
        log_snap("reveal", edge, mon, geom, 0, target);
        self.animate(app, target);
    }

    fn hide(&self, app: &AppHandle, edge: Edge, mon: Monitor, geom: WindowGeometry) {
        let reveal = self.inner.lock().unwrap().reveal_px;
        {
            let mut s = self.inner.lock().unwrap();
            s.hidden = true;
        }
        let target = hidden_pos(edge, mon, geom, reveal);
        log_snap("hide", edge, mon, geom, reveal, target);
        self.animate(app, target);
    }

    /// 立即移动到目标位置（不带动画），并抑制 Moved 反馈。
    fn move_instant(&self, app: &AppHandle, target: (i32, i32)) {
        {
            let mut s = self.inner.lock().unwrap();
            s.suppress_until = Some(Instant::now() + ANIMATION_MS + Duration::from_millis(120));
        }
        let Some(win) = app.get_webview_window("main") else { return };
        let _ = win.set_position(PhysicalPosition::new(target.0, target.1));
    }

    /// 动画滑到目标位置。独立线程逐帧 set_position，新动画会顶替旧动画。
    fn animate(&self, app: &AppHandle, target: (i32, i32)) {
        let gen = {
            let mut s = self.inner.lock().unwrap();
            s.animating = true;
            s.anim_gen += 1;
            s.suppress_until = Some(Instant::now() + ANIMATION_MS + Duration::from_millis(120));
            s.anim_gen
        };
        let manager = self.clone();
        let app = app.clone();
        std::thread::spawn(move || {
            let Some(win) = app.get_webview_window("main") else {
                return;
            };
            let start = match win.outer_position() {
                Ok(p) => (p.x, p.y),
                Err(_) => return,
            };
            let begun = Instant::now();
            loop {
                let (cur_gen, animating) = {
                    let s = manager.inner.lock().unwrap();
                    (s.anim_gen, s.animating)
                };
                if cur_gen != gen || !animating {
                    return;
                }
                let elapsed = begun.elapsed();
                let t = if elapsed >= ANIMATION_MS {
                    1.0
                } else {
                    elapsed.as_secs_f64() / ANIMATION_MS.as_secs_f64()
                };
                let eased = 1.0 - (1.0 - t).powi(3); // ease-out cubic
                let x = start.0 + ((target.0 - start.0) as f64 * eased) as i32;
                let y = start.1 + ((target.1 - start.1) as f64 * eased) as i32;
                let _ = win.set_position(PhysicalPosition::new(x, y));
                if t >= 1.0 {
                    break;
                }
                std::thread::sleep(FRAME_MS);
            }
            let mut s = manager.inner.lock().unwrap();
            if s.anim_gen == gen {
                s.animating = false;
            }
        });
    }
}

// 快照，避免长时持锁。
struct Snapshot {
    enabled: bool,
    dock: Option<Edge>,
    hidden: bool,
    animating: bool,
    pending: bool,
    last_move: Option<Instant>,
    reveal: u32,
    cursor_supported: bool,
}

type Rect = (i32, i32, u32, u32); // x, y, w, h
type Monitor = (i32, i32, u32, u32); // x, y, w, h

/// 同时取外框（含 DWM 不可见边框/阴影）与客户区（可见内容）的位置和尺寸。
/// Windows 上 outer 比 inner 多出一圈不可见边框，必须用 inner + 实测边框偏移来定位，
/// 否则按 outer 宽度滑出会把可见内容多推出去一截，导致露出像素不准甚至归零。
#[derive(Copy, Clone)]
struct WindowGeometry {
    outer: Rect,
    inner: Rect,
}

impl WindowGeometry {
    fn frame_inset_x(self) -> i32 {
        self.outer.0 - self.inner.0
    }
    fn frame_inset_y(self) -> i32 {
        self.outer.1 - self.inner.1
    }
}

fn window_geometry(win: &WebviewWindow) -> Option<WindowGeometry> {
    let outer_pos = win.outer_position().ok()?;
    let outer_size = win.outer_size().ok()?;
    let inner_pos = win.inner_position().ok()?;
    let inner_size = win.inner_size().ok()?;
    if outer_size.width == 0 || outer_size.height == 0 {
        return None;
    }
    Some(WindowGeometry {
        outer: (outer_pos.x, outer_pos.y, outer_size.width, outer_size.height),
        inner: (inner_pos.x, inner_pos.y, inner_size.width, inner_size.height),
    })
}

fn rect_center(rect: Rect) -> (i32, i32) {
    (rect.0 + rect.2 as i32 / 2, rect.1 + rect.3 as i32 / 2)
}

/// 找到包含指定点的显示器，返回其全屏边界（物理像素）。
fn monitor_bounds_for(win: &WebviewWindow, px: i32, py: i32) -> Option<Monitor> {
    let monitors = win.available_monitors().ok()?;
    for m in &monitors {
        let origin = m.position();
        let size = m.size();
        if px >= origin.x
            && px < origin.x + size.width as i32
            && py >= origin.y
            && py < origin.y + size.height as i32
        {
            return Some((origin.x, origin.y, size.width, size.height));
        }
    }
    // 回退：主显示器。
    monitors.first().map(|m| {
        let origin = m.position();
        let size = m.size();
        (origin.x, origin.y, size.width, size.height)
    })
}

fn clamp_i32(value: i32, lo: i32, hi: i32) -> i32 {
    value.max(lo).min(hi)
}

/// 完全可见时应处的位置：内容区贴齐屏幕边缘（用 inner + 实测边框偏移抵消 DWM 边框），
/// 另一轴保持用户放置的位置并夹在屏内。
fn visible_pos(edge: Edge, mon: Monitor, geom: WindowGeometry) -> (i32, i32) {
    let (mx, my, mw, mh) = mon;
    let (ox, oy, ow, oh) = geom.outer;
    let (_ix, _iy, iw, _ih) = geom.inner;
    let fi_x = geom.frame_inset_x();
    let fi_y = geom.frame_inset_y();
    let clamp_y = clamp_i32(oy, my, my + mh as i32 - oh as i32);
    let clamp_x = clamp_i32(ox, mx, mx + mw as i32 - ow as i32);
    match edge {
        // 内容区左缘贴屏幕左缘：outer_x = inner_x + fi_x = mx + fi_x
        Edge::Left => (mx + fi_x, clamp_y),
        // 内容区右缘贴屏幕右缘：content_left = mx + mw - iw -> outer_x = content_left + fi_x
        Edge::Right => (mx + mw as i32 - iw as i32 + fi_x, clamp_y),
        // 内容区上缘贴屏幕上缘：outer_y = my + fi_y
        Edge::Top => (clamp_x, my + fi_y),
    }
}

/// 隐藏后应处的位置：让内容区仅露出 reveal 像素在屏幕边缘内。
/// 以 visible_pos 的贴齐位置为另一轴基准，保证滑入/滑出同轴。
fn hidden_pos(edge: Edge, mon: Monitor, geom: WindowGeometry, reveal: u32) -> (i32, i32) {
    let (mx, my, mw, _mh) = mon;
    let (_ix, _iy, iw, ih) = geom.inner;
    let fi_x = geom.frame_inset_x();
    let fi_y = geom.frame_inset_y();
    let flush = visible_pos(edge, mon, geom);
    let r = reveal.min(iw).min(ih) as i32;
    match edge {
        // 内容区右缘落在 mx + r：content_left = mx + r - iw -> outer_x = content_left + fi_x
        Edge::Left => (mx + r - iw as i32 + fi_x, flush.1),
        // 内容区左缘落在 mx + mw - r
        Edge::Right => (mx + mw as i32 - r + fi_x, flush.1),
        // 内容区下缘落在 my + r
        Edge::Top => (flush.0, my + r - ih as i32 + fi_y),
    }
}

/// 诊断日志：打印吸附/隐藏/弹出时的几何参数，便于核对露出像素是否准确。
fn log_snap(action: &str, edge: Edge, mon: Monitor, geom: WindowGeometry, reveal: u32, target: (i32, i32)) {
    eprintln!(
        "[edge-dock] {} edge={:?} mon=({},{} {}x{}) outer=({},{} {}x{}) inner=({},{} {}x{}) fi=({},{}) reveal={} target=({},{})",
        action,
        edge,
        mon.0, mon.1, mon.2, mon.3,
        geom.outer.0, geom.outer.1, geom.outer.2, geom.outer.3,
        geom.inner.0, geom.inner.1, geom.inner.2, geom.inner.3,
        geom.frame_inset_x(), geom.frame_inset_y(),
        reveal,
        target.0, target.1,
    );
}

/// 鼠标是否处于弹出触发区（覆盖整条露出部分 + 边缘窄带，且落在窗口另一轴范围内）。
/// reveal 取 max(TRIGGER_DEPTH, reveal)：露出像素较大时覆盖整条可见条，为 0 时退化为贴边窄带。
fn in_reveal_zone(edge: Edge, cur: (i32, i32), mon: Monitor, rect: Rect, reveal: u32) -> bool {
    let (cx, cy) = cur;
    let (mx, my, mw, _mh) = mon;
    let (x, y, w, h) = rect;
    let depth = TRIGGER_DEPTH.max(reveal as i32);
    let in_y = cy >= y && cy <= y + h as i32;
    let in_x = cx >= x && cx <= x + w as i32;
    match edge {
        Edge::Left => cx <= mx + depth && in_y,
        Edge::Right => cx >= mx + mw as i32 - depth && in_y,
        Edge::Top => cy <= my + depth && in_x,
    }
}

/// 鼠标是否处于“保持显示”区域（窗口外扩一圈）。
fn in_stay_zone(cur: (i32, i32), rect: Rect) -> bool {
    let (cx, cy) = cur;
    let (x, y, w, h) = rect;
    cx >= x - STAY_MARGIN
        && cx <= x + w as i32 + STAY_MARGIN
        && cy >= y - STAY_MARGIN
        && cy <= y + h as i32 + STAY_MARGIN
}

pub fn edge_to_string(edge: Edge) -> String {
    edge.as_str().to_string()
}

pub fn edge_from_string(value: &str) -> Option<Edge> {
    Edge::from_str(value)
}

pub fn poll_interval() -> Duration {
    POLL_INTERVAL
}

#[cfg(windows)]
#[repr(C)]
struct WinPoint {
    x: i32,
    y: i32,
}

#[cfg(windows)]
#[link(name = "user32")]
extern "system" {
    fn GetCursorPos(lp_point: *mut WinPoint) -> i32;
}

/// 全局光标位置（物理像素）。非 Windows 平台暂不支持，返回 None。
fn global_cursor_pos() -> Option<(i32, i32)> {
    #[cfg(windows)]
    {
        let mut p = WinPoint { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut p) } != 0 {
            Some((p.x, p.y))
        } else {
            None
        }
    }
    #[cfg(not(windows))]
    {
        None
    }
}
