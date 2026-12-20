//! The accessibility tree (UI Automation) of the window the person works in, on Windows. This is the main source of
//! the screen map: buttons, fields, text and positions, with no model and no pixels.
use std::cell::RefCell;
use std::sync::atomic::{AtomicIsize, Ordering};
use windows::core::{Interface, BSTR, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::System::Com::*;
use windows::Win32::System::Ole::{SafeArrayDestroy, SafeArrayGetElement, SafeArrayGetLBound, SafeArrayGetUBound};
use windows::Win32::System::Threading::*;
use windows::Win32::System::Variant::*;
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::WindowsAndMessaging::*;

/// The window the last map was read from: where the keyboard goes back to when our own island holds it.
pub static TARGET: AtomicIsize = AtomicIsize::new(0);

/// `live`: every property is asked for one by one instead of arriving in one batch with the element. Slower; used
/// where the batch form is missing or gives nothing.
struct Ctx { uia: IUIAutomation, cache: IUIAutomationCacheRequest, all: IUIAutomationCondition, live: std::cell::Cell<bool> }
thread_local! { static UIA: RefCell<Option<Ctx>> = const { RefCell::new(None) }; }

/// One owned reference to an accessible element.
pub struct Obj(IUIAutomationElement);
unsafe impl Send for Obj {}

pub fn init() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let uia: IUIAutomation = match CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).or_else(|_| CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)) { Ok(u) => u, Err(e) => { eprintln!("UI Automation is not available: {e}"); return; } };
        // an application that hangs must not hang us
        if let Ok(u2) = uia.cast::<IUIAutomation2>() { let _ = u2.SetConnectionTimeout(1500); let _ = u2.SetTransactionTimeout(2500); }
        let cache = match uia.CreateCacheRequest() { Ok(c) => c, Err(e) => { eprintln!("UI Automation: no cache request: {e}"); return; } };
        for p in [UIA_ControlTypePropertyId, UIA_NamePropertyId, UIA_BoundingRectanglePropertyId, UIA_IsEnabledPropertyId, UIA_HasKeyboardFocusPropertyId,
            UIA_IsKeyboardFocusablePropertyId, UIA_IsPasswordPropertyId, UIA_IsOffscreenPropertyId, UIA_ValueValuePropertyId, UIA_ValueIsReadOnlyPropertyId,
            UIA_ToggleToggleStatePropertyId, UIA_SelectionItemIsSelectedPropertyId, UIA_ExpandCollapseExpandCollapseStatePropertyId, UIA_IsValuePatternAvailablePropertyId] { let _ = cache.AddProperty(p); }
        // the tree is walked in the control view (what a person can use); within it every child is taken
        if let Ok(view) = uia.ControlViewCondition() { let _ = cache.SetTreeFilter(&view); }
        let all = match uia.CreateTrueCondition() { Ok(c) => c, Err(e) => { eprintln!("UI Automation: no condition: {e}"); return; } };
        let live = matches!(uia.ElementFromHandleBuildCache(GetDesktopWindow(), &cache), Err(e) if e.code() == E_NOTIMPL);
        UIA.with(|u| *u.borrow_mut() = Some(Ctx { uia, cache, all, live: std::cell::Cell::new(live) }));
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

fn short(s: &str, n: usize) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() > n { s.chars().take(n).collect::<String>() + "…" } else { s }
}

/// A cached property as a number (numbers and booleans) or as text.
unsafe fn num(el: &IUIAutomationElement, id: UIA_PROPERTY_ID, live: bool) -> Option<i32> {
    let mut v = if live { el.GetCurrentPropertyValue(id) } else { el.GetCachedPropertyValue(id) }.ok()?;
    let a = &v.Anonymous.Anonymous;
    let out = if a.vt == VT_I4 { Some(a.Anonymous.lVal) } else if a.vt == VT_BOOL { Some((a.Anonymous.boolVal.0 != 0) as i32) } else { None };
    let _ = VariantClear(&mut v);
    out
}
unsafe fn text(el: &IUIAutomationElement, id: UIA_PROPERTY_ID, live: bool) -> Option<String> {
    let mut v = if live { el.GetCurrentPropertyValue(id) } else { el.GetCachedPropertyValue(id) }.ok()?;
    let a = &v.Anonymous.Anonymous;
    let out = if a.vt == VT_BSTR { Some(a.Anonymous.bstrVal.to_string()) } else { None };
    let _ = VariantClear(&mut v);
    out
}
/// The element's own identity for as long as it lives, as the application gives it.
unsafe fn runtime_id(el: &IUIAutomationElement) -> Option<String> {
    let sa = el.GetRuntimeId().ok()?;
    if sa.is_null() { return None; }
    let (lo, hi) = (SafeArrayGetLBound(sa, 1).unwrap_or(0), SafeArrayGetUBound(sa, 1).unwrap_or(-1));
    let mut parts = vec![];
    for i in lo..=hi.min(lo + 15) { let mut x = 0i32; if SafeArrayGetElement(sa, &i, &mut x as *mut i32 as *mut _).is_ok() { parts.push(format!("{x:x}")); } }
    let _ = SafeArrayDestroy(sa);
    if parts.is_empty() { None } else { Some(parts.join(".")) }
}

/// What a control type is called in the map, and whether it is kept only when it has a name.
/// The names are the ones the map already uses on Linux, so the rest of the program reads one vocabulary.
fn role_of(ct: i32, password: bool, focusable: bool) -> Option<(&'static str, bool)> {
    Some(match ct {
        50000 | 50031 => ("push button", false), 50002 => ("check box", false), 50003 => ("combo box", false),
        50004 => (if password { "password text" } else { "entry" }, false),
        50005 => ("link", false), 50006 => ("icon", true), 50007 | 50029 => ("list item", false), 50009 => ("menu", true), 50011 => ("menu item", false),
        50013 => ("radio button", false), 50015 => ("slider", false), 50016 => ("spin button", false), 50017 => ("status bar", true),
        50019 => ("page tab", false), 50020 => ("static", true), 50022 => ("tool tip", true), 50024 => ("tree item", false),
        50030 => ("document", !focusable), 50032 => ("dialog", true), 50035 => ("table cell", true),
        50025 | 50026 if focusable => ("item", true),
        _ => return None,
    })
}

const MAX_NODES: usize = 300;
const MAX_WALK: usize = 2500;

unsafe fn children(c: &Ctx, el: &IUIAutomationElement) -> Vec<IUIAutomationElement> {
    let list = if c.live.get() { el.FindAll(TreeScope_Children, &c.all) } else { el.FindAllBuildCache(TreeScope_Children, &c.all, &c.cache) };
    if let Ok(l) = list { return (0..l.Length().unwrap_or(0).clamp(0, 400)).filter_map(|i| l.GetElement(i).ok()).collect(); }
    if !c.live.get() { return vec![]; }
    // no list call either: step through the children one at a time
    let Ok(w) = c.uia.ControlViewWalker() else { return vec![] };
    let mut out = vec![];
    let mut k = w.GetFirstChildElement(el).ok();
    while let Some(e) = k { k = w.GetNextSiblingElement(&e).ok(); out.push(e); if out.len() >= 400 { break; } }
    out
}

unsafe fn walk(c: &Ctx, el: &IUIAutomationElement, path: &str, depth: usize, out: &mut Vec<Node>, walked: &mut usize) {
    if out.len() >= MAX_NODES || *walked >= MAX_WALK || depth > 40 { return; }
    *walked += 1;
    let live = c.live.get();
    let flag = |cached: windows::core::Result<windows::core::BOOL>, id| if live { num(el, id, true) == Some(1) } else { cached.map(|b| b.as_bool()).unwrap_or(false) };
    if depth > 0 && flag(el.CachedIsOffscreen(), UIA_IsOffscreenPropertyId) { return; } // a hidden subtree is not on the screen
    let ct = if live { el.CurrentControlType() } else { el.CachedControlType() }.map(|c| c.0).unwrap_or(0);
    let password = flag(el.CachedIsPassword(), UIA_IsPasswordPropertyId);
    let focusable = flag(el.CachedIsKeyboardFocusable(), UIA_IsKeyboardFocusablePropertyId);
    let mut mine = None;
    let before = out.len();
    if let Some((role, needs_name)) = role_of(ct, password, focusable).filter(|_| depth > 0 || ct != 50032) {
        let name = short(&if live { el.CurrentName() } else { el.CachedName() }.map(|b| b.to_string()).unwrap_or_default(), 120);
        let has_value = num(el, UIA_IsValuePatternAvailablePropertyId, live) == Some(1);
        let read_only = || num(el, UIA_ValueIsReadOnlyPropertyId, live);
        let editable = !password && ((ct == 50004 && !(has_value && read_only() == Some(1))) || (ct == 50030 && has_value && read_only() == Some(0)));
        let mut value = None;
        if !password && has_value && matches!(ct, 50004 | 50003 | 50016 | 50015 | 50030) {
            let v = short(&text(el, UIA_ValueValuePropertyId, live).unwrap_or_default(), 120);
            if editable || (!v.is_empty() && v != name) { value = Some(v); }
        }
        let r = if live { el.CurrentBoundingRectangle() } else { el.CachedBoundingRectangle() }.unwrap_or_default();
        let rect = (r.left, r.top, r.right - r.left, r.bottom - r.top);
        if rect.2 > 0 && rect.3 > 0 && (!needs_name || !name.is_empty() || value.is_some()) {
            let key = match runtime_id(el) { Some(id) => format!("rt{id}|{role}"), None => format!("{path}|{role}|{name}") };
            let st = |id| num(el, id, live).unwrap_or(0);
            out.push(Node {
                key, role: role.to_string(), name, value, rect,
                flags: Flags { focused: flag(el.CachedHasKeyboardFocus(), UIA_HasKeyboardFocusPropertyId), checked: st(UIA_ToggleToggleStatePropertyId) == 1, disabled: num(el, UIA_IsEnabledPropertyId, live) == Some(0),
                    selected: st(UIA_SelectionItemIsSelectedPropertyId) == 1, expanded: st(UIA_ExpandCollapseExpandCollapseStatePropertyId) == 1, editable },
                obj: Some(Obj(el.clone())),
            });
            mine = Some(out.len() - 1);
        }
    }
    for (i, k) in children(c, el).iter().enumerate() { walk(c, k, &format!("{path}/{i}"), depth + 1, out, walked); }
    // a large area with nothing readable in it (a drawing surface, a picture, a map): the map says where it is, so
    // it can be clicked and drawn in. Pane, custom control, image, group.
    if out.len() == before && depth > 0 && out.len() < MAX_NODES && matches!(ct, 50033 | 50025 | 50006 | 50026) {
        let r = if live { el.CurrentBoundingRectangle() } else { el.CachedBoundingRectangle() }.unwrap_or_default();
        let rect = (r.left, r.top, r.right - r.left, r.bottom - r.top);
        if rect.2 >= 200 && rect.3 >= 150 {
            let name = short(&if live { el.CurrentName() } else { el.CachedName() }.map(|b| b.to_string()).unwrap_or_default(), 120);
            let key = match runtime_id(el) { Some(id) => format!("rt{id}|canvas"), None => format!("{path}|canvas") };
            out.push(Node { key, role: "canvas".into(), name, value: None, rect, flags: Flags { focused: flag(el.CachedHasKeyboardFocus(), UIA_HasKeyboardFocusPropertyId), ..Flags::default() }, obj: Some(Obj(el.clone())) });
        }
    }
    // a text editor with nothing inside it (a plain editor's page): show the start of what is written there
    if let Some(i) = mine {
        if i + 1 == out.len() && out[i].value.is_none() && matches!(ct, 50004 | 50030) && !password && focusable {
            if let Ok(t) = el.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId) {
                if let Ok(s) = t.DocumentRange().and_then(|r| r.GetText(121)) { out[i].value = Some(short(&s.to_string(), 120)); out[i].flags.editable = true; }
            }
        }
    }
}

struct Top { hwnd: HWND, title: String, pid: u32, owned: bool, topmost: bool, class: String }

unsafe extern "system" fn each(hwnd: HWND, l: LPARAM) -> windows::core::BOOL { (*(l.0 as *mut Vec<HWND>)).push(hwnd); true.into() }

unsafe fn class_of(h: HWND) -> String { let mut b = [0u16; 128]; let n = GetClassNameW(h, &mut b); String::from_utf16_lossy(&b[..n.max(0) as usize]) }
unsafe fn title_of(h: HWND) -> String { let mut b = [0u16; 300]; let n = GetWindowTextW(h, &mut b); short(&String::from_utf16_lossy(&b[..n.max(0) as usize]), 80) }
unsafe fn pid_of(h: HWND) -> u32 { let mut p = 0u32; GetWindowThreadProcessId(h, Some(&mut p)); p }
unsafe fn app_of(pid: u32) -> String {
    let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return String::new() };
    let (mut b, mut n) = ([0u16; 600], 600u32);
    let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(b.as_mut_ptr()), &mut n).is_ok();
    let _ = CloseHandle(h);
    if !ok { return String::new(); }
    let p = String::from_utf16_lossy(&b[..n as usize]);
    p.rsplit(['\\', '/']).next().unwrap_or("").trim_end_matches(".exe").trim_end_matches(".EXE").to_string()
}
/// The windows a person can see, front to back. Our own windows are never among them.
unsafe fn tops() -> Vec<Top> {
    let mut all: Vec<HWND> = vec![];
    let _ = EnumWindows(Some(each), LPARAM(&mut all as *mut _ as isize));
    let me = GetCurrentProcessId();
    let mut out = vec![];
    for h in all {
        if !IsWindowVisible(h).as_bool() || IsIconic(h).as_bool() { continue; }
        let pid = pid_of(h);
        if pid == me { continue; }
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut u32 as *mut _, 4);
        if cloaked != 0 { continue; }
        let mut r = RECT::default();
        if GetWindowRect(h, &mut r).is_err() || r.right - r.left < 2 || r.bottom - r.top < 2 { continue; }
        let ex = GetWindowLongW(h, GWL_EXSTYLE) as u32;
        let class = class_of(h);
        if matches!(class.as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd") { continue; }
        out.push(Top { hwnd: h, title: title_of(h), pid, owned: GetWindow(h, GW_OWNER).map(|o| !o.0.is_null()).unwrap_or(false) || ex & WS_EX_TOOLWINDOW.0 != 0, topmost: ex & WS_EX_TOPMOST.0 != 0, class });
    }
    out
}

/// The window the person works in with its elements, and the titles of the other windows. The window with the
/// keyboard is used; when our own island has the keyboard, it is the window right behind it.
pub fn snapshot(_last: Option<&str>) -> Option<Window> {
    UIA.with(|u| { let u = u.borrow(); let c = u.as_ref()?; unsafe { read(c) } })
}
unsafe fn read(c: &Ctx) -> Option<Window> {
    let list = tops();
    if std::env::var_os("WBL_DEBUG").is_some() { for t in &list { eprintln!("top {:?} \"{}\" class {} pid {} owned {} topmost {}", t.hwnd.0, t.title, t.class, t.pid, t.owned, t.topmost); } eprintln!("foreground {:?}", GetForegroundWindow().0); }
    let me = GetCurrentProcessId();
    let fg = GetForegroundWindow();
    let main = |t: &&Top| !t.title.is_empty() && !t.owned;
    let hwnd = if !fg.0.is_null() && pid_of(fg) != me && IsWindowVisible(fg).as_bool() { fg }
        else { list.iter().filter(main).find(|t| !t.topmost).or_else(|| list.iter().find(main)).or_else(|| list.first())?.hwnd };
    TARGET.store(hwnd.0 as isize, Ordering::Relaxed);
    let pid = pid_of(hwnd);
    let mut title = title_of(hwnd);
    if title.is_empty() { title = class_of(hwnd); }
    let mut r = RECT::default();
    let _ = GetWindowRect(hwnd, &mut r);
    // menus and drop-down lists open as small windows of their own beside the window they belong to
    let mut roots = vec![hwnd];
    for t in &list { if t.hwnd != hwnd && roots.len() < 5 && (t.class == "#32768" || (t.pid == pid && (t.owned || t.title.is_empty()))) { roots.push(t.hwnd); } }
    let debug = std::env::var_os("WBL_DEBUG").is_some();
    let (mut nodes, mut walked) = (vec![], 0);
    for round in 0..3 {
        nodes.clear(); walked = 0;
        for (i, h) in roots.iter().enumerate() {
            let el = if c.live.get() { c.uia.ElementFromHandle(*h) } else { c.uia.ElementFromHandleBuildCache(*h, &c.cache) };
            match el { Ok(el) => walk(c, &el, &format!("w{i}"), if i == 0 { 0 } else { 1 }, &mut nodes, &mut walked), Err(e) => if debug { eprintln!("element of window {:?}: {e}", h.0) } }
        }
        if nodes.iter().filter(|n| n.role != "static" && n.role != "canvas").count() >= 3 || round == 2 { break; }
        // the batch form gave nothing at all: ask property by property from now on
        if nodes.is_empty() && walked <= 1 && !c.live.get() { c.live.set(true); continue; }
        // a browser builds its tree only once somebody asks for it: ask again a moment later
        if round == 0 { std::thread::sleep(std::time::Duration::from_millis(350)); } else { break; }
    }
    let others = list.iter().filter(|t| t.hwnd != hwnd && !t.title.is_empty() && !t.owned).map(|t| t.title.clone()).collect();
    Some(Window { title, app: app_of(pid), rect: (r.left, r.top, r.right - r.left, r.bottom - r.top), nodes, others, walked })
}

/// Replace a field's text through the accessibility interface. Refused for password fields by the caller.
pub fn set_text(o: &Obj, text: &str) -> bool {
    unsafe { o.0.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).and_then(|p| p.SetValue(&BSTR::from(text))).is_ok() }
}
pub fn read_text(o: &Obj) -> Option<String> {
    unsafe { o.0.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).and_then(|p| p.CurrentValue()).ok().map(|b| b.to_string().replace("\r\n", "\n").replace('\r', "\n")) }
}
/// The element's own default action (press, activate), for elements with no usable position.
pub fn default_action(o: &Obj) -> bool {
    unsafe {
        if o.0.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId).and_then(|p| p.Invoke()).is_ok() { return true; }
        o.0.GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(UIA_LegacyIAccessiblePatternId).and_then(|p| p.DoDefaultAction()).is_ok()
    }
}
