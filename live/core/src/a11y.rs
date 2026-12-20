//! The accessibility tree (AT-SPI) of the focused window, read through libatspi. This is the main source of the
//! screen map: buttons, fields, text and positions, with no model and no pixels.
use std::ffi::{c_char, c_int, c_uint, c_void, CStr, CString};
use std::ptr::null_mut;

type P = *mut c_void;
#[repr(C)]
struct Rect { x: c_int, y: c_int, w: c_int, h: c_int }

extern "C" {
    fn atspi_init() -> c_int;
    fn atspi_set_timeout(val: c_int, startup: c_int);
    fn atspi_set_main_context(cx: P);
    fn g_main_context_new() -> P;
    fn atspi_get_desktop(i: c_int) -> P;
    fn atspi_accessible_get_child_count(o: P, e: P) -> c_int;
    fn atspi_accessible_get_child_at_index(o: P, i: c_int, e: P) -> P;
    fn atspi_accessible_get_name(o: P, e: P) -> *mut c_char;
    fn atspi_accessible_get_role_name(o: P, e: P) -> *mut c_char;
    fn atspi_accessible_get_state_set(o: P) -> P;
    fn atspi_state_set_contains(s: P, t: c_uint) -> c_int;
    fn atspi_accessible_get_component_iface(o: P) -> P;
    fn atspi_component_get_extents(c: P, ctype: c_uint, e: P) -> *mut Rect;
    fn atspi_accessible_get_text_iface(o: P) -> P;
    fn atspi_text_get_text(t: P, a: c_int, b: c_int, e: P) -> *mut c_char;
    fn atspi_accessible_get_editable_text_iface(o: P) -> P;
    fn atspi_editable_text_set_text_contents(t: P, s: *const c_char, e: P) -> c_int;
    fn atspi_accessible_get_action_iface(o: P) -> P;
    fn atspi_action_get_n_actions(a: P, e: P) -> c_int;
    fn atspi_action_do_action(a: P, i: c_int, e: P) -> c_int;
    fn g_object_unref(o: P);
    fn g_free(p: P);
}

const ACTIVE: c_uint = 1; const CHECKED: c_uint = 4; const EDITABLE: c_uint = 7; const ENABLED: c_uint = 8;
const EXPANDED: c_uint = 10; const FOCUSED: c_uint = 12; const SELECTED: c_uint = 23; const SHOWING: c_uint = 25; const VISIBLE: c_uint = 30;

/// One owned reference to an accessible object.
pub struct Obj(P);
unsafe impl Send for Obj {}
impl Drop for Obj { fn drop(&mut self) { if !self.0.is_null() { unsafe { g_object_unref(self.0) } } } }

fn take(s: *mut c_char) -> String {
    if s.is_null() { return String::new(); }
    let out = unsafe { CStr::from_ptr(s) }.to_string_lossy().into_owned();
    unsafe { g_free(s as P) };
    out
}
struct States(P);
impl States {
    fn of(o: P) -> Self { Self(unsafe { atspi_accessible_get_state_set(o) }) }
    fn has(&self, t: c_uint) -> bool { !self.0.is_null() && unsafe { atspi_state_set_contains(self.0, t) } != 0 }
}
impl Drop for States { fn drop(&mut self) { if !self.0.is_null() { unsafe { g_object_unref(self.0) } } } }

pub fn init() {
    unsafe {
        // its own main context: the island's GTK loop must never dispatch this connection
        atspi_set_main_context(g_main_context_new());
        atspi_init();
        atspi_set_timeout(400, 1500);
    }
}

#[derive(Clone, Default)]
pub struct Flags { pub focused: bool, pub checked: bool, pub disabled: bool, pub selected: bool, pub expanded: bool, pub editable: bool }

pub struct Node {
    pub key: String,
    pub role: String,
    pub name: String,
    pub value: Option<String>,
    pub rect: (i32, i32, i32, i32),
    pub flags: Flags,
    pub obj: Option<Obj>,
}
pub struct Window { pub title: String, pub app: String, pub rect: (i32, i32, i32, i32), pub nodes: Vec<Node>, pub others: Vec<String>, pub walked: usize }

/// Roles that carry something a person would act on or read.
fn useful(role: &str) -> bool {
    matches!(role, "push button" | "button" | "toggle button" | "check box" | "radio button" | "menu item" | "check menu item"
        | "radio menu item" | "entry" | "password text" | "text" | "combo box" | "link" | "page tab" | "list item" | "tree item"
        | "table cell" | "slider" | "spin button" | "menu" | "heading" | "paragraph" | "label" | "static" | "option" | "icon"
        | "search box" | "switch" | "tool tip" | "alert" | "dialog" | "status bar")
}
fn is_field(role: &str) -> bool { matches!(role, "entry" | "text" | "search box" | "spin button" | "combo box" | "paragraph") }
fn short(s: &str, n: usize) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() > n { s.chars().take(n).collect::<String>() + "…" } else { s }
}

const MAX_NODES: usize = 300;
const MAX_WALK: usize = 2500;

fn walk(o: P, path: &str, depth: usize, out: &mut Vec<Node>, walked: &mut usize) {
    if out.len() >= MAX_NODES || *walked >= MAX_WALK || depth > 40 { return; }
    *walked += 1;
    let before = out.len();
    let role = take(unsafe { atspi_accessible_get_role_name(o, null_mut()) });
    let st = States::of(o);
    let shown = st.has(SHOWING) && st.has(VISIBLE);
    if !shown && depth > 0 { return; } // a hidden subtree is not on the screen
    if useful(&role) {
        let name = short(&take(unsafe { atspi_accessible_get_name(o, null_mut()) }), 120);
        let secret = role == "password text";
        let editable = st.has(EDITABLE);
        let mut value = None;
        if !secret && (editable || is_field(&role)) {
            let t = unsafe { atspi_accessible_get_text_iface(o) };
            if !t.is_null() {
                let v = short(&take(unsafe { atspi_text_get_text(t, 0, -1, null_mut()) }), 120);
                unsafe { g_object_unref(t) };
                if editable || (!v.is_empty() && v != name) { value = Some(v); }
            }
        }
        let rect = extents(o);
        let text_only = matches!(role.as_str(), "paragraph" | "label" | "static" | "heading" | "text") && !editable;
        let keep = rect.2 > 0 && rect.3 > 0 && (!name.is_empty() || value.is_some() || !text_only) && !(text_only && name.is_empty() && value.as_deref().unwrap_or("").is_empty());
        if keep {
            unsafe { g_object_ref(o) };
            out.push(Node {
                key: format!("{path}|{role}|{name}"), role: role.clone(), name, value, rect,
                flags: Flags { focused: st.has(FOCUSED), checked: st.has(CHECKED), disabled: !st.has(ENABLED), selected: st.has(SELECTED), expanded: st.has(EXPANDED), editable },
                obj: Some(Obj(o)),
            });
        }
    }
    let n = unsafe { atspi_accessible_get_child_count(o, null_mut()) }.clamp(0, 400);
    for i in 0..n {
        let c = unsafe { atspi_accessible_get_child_at_index(o, i, null_mut()) };
        if c.is_null() { continue; }
        walk(c, &format!("{path}/{i}"), depth + 1, out, walked);
        unsafe { g_object_unref(c) };
    }
    // a large area with nothing readable in it (a drawing surface, a picture, a map): the map says where it is, so
    // it can be clicked and drawn in
    if out.len() == before && depth > 0 && out.len() < MAX_NODES && blank(&role) {
        let rect = extents(o);
        if rect.2 >= 200 && rect.3 >= 150 {
            let name = short(&take(unsafe { atspi_accessible_get_name(o, null_mut()) }), 120);
            unsafe { g_object_ref(o) };
            out.push(Node { key: format!("{path}|canvas"), role: "canvas".into(), name, value: None, rect, flags: Flags { focused: st.has(FOCUSED), ..Flags::default() }, obj: Some(Obj(o)) });
        }
    }
}
fn blank(role: &str) -> bool { matches!(role, "canvas" | "drawing area" | "image" | "panel" | "filler" | "scroll pane" | "viewport" | "layered pane" | "animation" | "unknown") }
fn extents(o: P) -> (i32, i32, i32, i32) {
    let mut rect = (0, 0, 0, 0);
    let c = unsafe { atspi_accessible_get_component_iface(o) };
    if !c.is_null() {
        let r = unsafe { atspi_component_get_extents(c, 0, null_mut()) };
        if !r.is_null() { unsafe { rect = ((*r).x, (*r).y, (*r).w, (*r).h); g_free(r as P); } }
        unsafe { g_object_unref(c) };
    }
    rect
}
extern "C" { fn g_object_ref(o: P) -> P; }

/// The focused window with its elements, and the titles of the other windows. `last` is the title of the window used
/// last time, kept when nothing is marked active (our own island has the keyboard).
pub fn snapshot(last: Option<&str>) -> Option<Window> {
    let desk = unsafe { atspi_get_desktop(0) };
    if desk.is_null() { return None; }
    let mut frames: Vec<(P, String, String, bool)> = vec![];
    let apps = unsafe { atspi_accessible_get_child_count(desk, null_mut()) }.clamp(0, 200);
    for i in 0..apps {
        let app = unsafe { atspi_accessible_get_child_at_index(desk, i, null_mut()) };
        if app.is_null() { continue; }
        let app_name = take(unsafe { atspi_accessible_get_name(app, null_mut()) });
        // the desktop's own furniture is never the window the person works in
        if matches!(app_name.as_str(), "xfwm4" | "xfce4-panel" | "xfdesktop" | "xfce4-notifyd" | "gnome-shell" | "mutter" | "plasmashell" | "kwin_x11" | "marco" | "mate-panel" | "cinnamon") { unsafe { g_object_unref(app) }; continue; }
        let n = unsafe { atspi_accessible_get_child_count(app, null_mut()) }.clamp(0, 50);
        for j in 0..n {
            let f = unsafe { atspi_accessible_get_child_at_index(app, j, null_mut()) };
            if f.is_null() { continue; }
            let st = States::of(f);
            if !(st.has(SHOWING) && st.has(VISIBLE)) { unsafe { g_object_unref(f) }; continue; }
            let title = short(&take(unsafe { atspi_accessible_get_name(f, null_mut()) }), 80);
            frames.push((f, title, app_name.clone(), st.has(ACTIVE)));
        }
        unsafe { g_object_unref(app) };
    }
    unsafe { g_object_unref(desk) };
    let pick = frames.iter().position(|f| f.3)
        .or_else(|| last.and_then(|t| frames.iter().position(|f| f.1 == t)))
        .or_else(|| frames.iter().position(|f| !f.1.is_empty()));
    let mut win = None;
    if let Some(k) = pick {
        let (f, title, app, _) = (frames[k].0, frames[k].1.clone(), frames[k].2.clone(), ());
        let mut rect = (0, 0, 0, 0);
        let c = unsafe { atspi_accessible_get_component_iface(f) };
        if !c.is_null() {
            let r = unsafe { atspi_component_get_extents(c, 0, null_mut()) };
            if !r.is_null() { unsafe { rect = ((*r).x, (*r).y, (*r).w, (*r).h); g_free(r as P); } }
            unsafe { g_object_unref(c) };
        }
        let (mut nodes, mut walked) = (vec![], 0);
        walk(f, "", 0, &mut nodes, &mut walked);
        let others = frames.iter().enumerate().filter(|(i, f)| *i != k && !f.1.is_empty()).map(|(_, f)| f.1.clone()).collect();
        win = Some(Window { title, app, rect, nodes, others, walked });
    }
    for f in frames { unsafe { g_object_unref(f.0) }; }
    win
}

/// Replace a field's text through the accessibility interface. Refused for password fields by the caller.
pub fn set_text(o: &Obj, text: &str) -> bool {
    let t = unsafe { atspi_accessible_get_editable_text_iface(o.0) };
    if t.is_null() { return false; }
    let c = CString::new(text.replace('\0', "")).unwrap();
    let ok = unsafe { atspi_editable_text_set_text_contents(t, c.as_ptr(), null_mut()) } != 0;
    unsafe { g_object_unref(t) };
    ok
}
pub fn read_text(o: &Obj) -> Option<String> {
    let t = unsafe { atspi_accessible_get_text_iface(o.0) };
    if t.is_null() { return None; }
    let v = take(unsafe { atspi_text_get_text(t, 0, -1, null_mut()) });
    unsafe { g_object_unref(t) };
    Some(v)
}
/// The element's own default action (press, activate), for elements with no usable position.
pub fn default_action(o: &Obj) -> bool {
    let a = unsafe { atspi_accessible_get_action_iface(o.0) };
    if a.is_null() { return false; }
    let ok = unsafe { atspi_action_get_n_actions(a, null_mut()) > 0 && atspi_action_do_action(a, 0, null_mut()) != 0 };
    unsafe { g_object_unref(a) };
    ok
}
