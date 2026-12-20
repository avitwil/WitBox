//! The screen map: what the deciding model gets instead of pixels. One line per element, stable ids, and after the
//! first map only the lines that changed.
use crate::a11y::{self, Flags, Obj};
use crate::capture::Capture;
use std::collections::{BTreeMap, HashMap};
#[cfg(target_os = "linux")]
use std::io::Write;
#[cfg(target_os = "linux")]
use std::process::{Command, Stdio};
#[cfg(windows)]
use crate::ocr::ocr;

pub struct El { pub id: u32, pub role: String, pub name: String, pub value: Option<String>, pub rect: (i32, i32, i32, i32), pub flags: Flags, pub obj: Option<Obj>, pub secret: bool }
impl El { pub fn center(&self) -> (i32, i32) { (self.rect.0 + self.rect.2 / 2, self.rect.1 + self.rect.3 / 2) } }
pub struct Screen { pub title: String, pub app: String, pub rect: (i32, i32, i32, i32), pub els: Vec<El>, pub others: Vec<String>, pub source: &'static str, pub walked: usize }
impl Screen { pub fn get(&self, id: u32) -> Option<&El> { self.els.iter().find(|e| e.id == id) } }

#[derive(Default)]
pub struct Mapper { ids: HashMap<String, u32>, next: u32, last_title: Option<String>, sent: BTreeMap<u32, String>, sent_title: String }

fn role_short(r: &str) -> &str {
    match r { "push button" => "button", "password text" => "password", "check box" => "checkbox", "combo box" => "combo", "radio button" => "radio",
        "menu item" | "check menu item" | "radio menu item" => "menuitem", "page tab" => "tab", "list item" => "item", "tree item" => "item",
        "table cell" => "cell", "toggle button" => "toggle", "spin button" => "spin", "static" | "label" | "paragraph" => "text", o => o }
}
fn q(s: &str) -> String { s.replace('"', "'") }

impl Mapper {
    fn id_for(&mut self, key: &str) -> u32 {
        if let Some(i) = self.ids.get(key) { return *i; }
        self.next += 1; self.ids.insert(key.to_string(), self.next); self.next
    }

    /// Read the focused window. Accessibility tree first; a window that exposes almost nothing is read by local OCR.
    pub fn build(&mut self, cap: &mut Capture) -> Screen {
        let win = a11y::snapshot(self.last_title.as_deref());
        let (mut title, mut app, mut others, mut rect, mut walked) = (String::new(), String::new(), vec![], (0, 0, cap.w as i32, cap.h as i32), 0);
        let mut els: Vec<El> = vec![];
        let mut seen: HashMap<String, u32> = HashMap::new();
        if let Some(w) = win {
            title = w.title; app = w.app; others = w.others; walked = w.walked;
            if w.rect.2 > 60 && w.rect.3 > 60 { rect = w.rect; }
            for n in w.nodes {
                // the same key twice (two unnamed buttons of one parent position are already distinct; this is the rare tie)
                let k = { let c = seen.entry(n.key.clone()).or_insert(0); *c += 1; if *c > 1 { format!("{}#{}", n.key, c) } else { n.key.clone() } };
                let secret = n.role == "password text";
                els.push(El { id: self.id_for(&k), role: role_short(&n.role).to_string(), name: n.name, value: if secret { None } else { n.value }, rect: n.rect, flags: n.flags, obj: n.obj, secret });
            }
        }
        let mut source = "accessibility";
        if els.iter().filter(|e| e.role != "text" && e.role != "canvas").count() < 3 {
            let found = ocr(cap, rect);
            if !found.is_empty() { source = if els.is_empty() { "ocr" } else { "accessibility+ocr" }; }
            for (text, r) in found {
                let id = self.id_for(&format!("ocr|{text}|{}", r.1 / 24));
                els.push(El { id, role: "seen-text".into(), name: text, value: None, rect: r, flags: Flags::default(), obj: None, secret: false });
            }
        }
        if !title.is_empty() { self.last_title = Some(title.clone()); }
        Screen { title, app, rect, els, others, source, walked }
    }

    fn line(e: &El) -> String {
        let (x, y) = e.center();
        let mut s = format!("{} {} \"{}\" @{},{}", e.id, e.role, q(&e.name), x, y);
        if e.rect.2 >= 200 && e.rect.3 >= 150 { s += &format!(" {}x{}", e.rect.2, e.rect.3); } // a large element: its size, so a point inside it can be chosen
        let f = &e.flags; let mut st = vec![];
        if f.focused { st.push("focused"); } if f.checked { st.push("checked"); } if f.selected { st.push("selected"); }
        if f.expanded { st.push("open"); } if f.disabled { st.push("disabled"); }
        if !st.is_empty() { s += &format!(" [{}]", st.join(",")); }
        if let Some(v) = &e.value { s += &format!(" =\"{}\"", q(v)); }
        s
    }
    fn lines(s: &Screen) -> BTreeMap<u32, String> { s.els.iter().map(|e| (e.id, Self::line(e))).collect() }
    fn head(s: &Screen) -> String {
        let mut h = format!("Window \"{}\" ({}) at {},{} size {}x{} — read by {}:", q(&s.title), q(&s.app), s.rect.0, s.rect.1, s.rect.2, s.rect.3, s.source);
        if !s.others.is_empty() { h += &format!("\nOther windows: {}", s.others.iter().take(8).map(|t| format!("\"{}\"", q(t))).collect::<Vec<_>>().join(", ")); }
        h
    }

    /// The whole map; what was sent is remembered for the next delta.
    pub fn full(&mut self, s: &Screen) -> String {
        self.sent = Self::lines(s); self.sent_title = s.title.clone();
        let body = if self.sent.is_empty() { "(no readable elements)".to_string() } else { self.sent.values().cloned().collect::<Vec<_>>().join("\n") };
        format!("{}\n{}", Self::head(s), body)
    }
    /// Only what changed since the last map that was sent. A different window, or a large change, is sent whole.
    pub fn delta(&mut self, s: &Screen) -> String {
        let now = Self::lines(s);
        if s.title != self.sent_title { return format!("The focused window changed.\n{}", self.full(s)); }
        let mut out = vec![];
        for (id, l) in &now { match self.sent.get(id) { None => out.push(format!("+ {l}")), Some(old) if old != l => out.push(format!("~ {l}")), _ => {} } }
        let gone: Vec<String> = self.sent.keys().filter(|id| !now.contains_key(id)).map(|i| i.to_string()).collect();
        if out.len() + gone.len() > now.len().max(8) * 6 / 10 { return format!("Most of the window changed.\n{}", self.full(s)); }
        self.sent = now;
        if !gone.is_empty() { out.push(format!("- gone: {}", gone.join(" "))); }
        if out.is_empty() { "No change in the window.".into() } else { format!("Changes (+ new, ~ changed, - gone):\n{}", out.join("\n")) }
    }
}

/// Local OCR of one screen region (Tesseract, CPU). The pixels go to a local process over a pipe and nowhere else.
#[cfg(target_os = "linux")]
fn ocr(cap: &mut Capture, rect: (i32, i32, i32, i32)) -> Vec<(String, (i32, i32, i32, i32))> {
    let (ppm, ox, oy) = cap.region_ppm(rect.0, rect.1, rect.2, rect.3);
    let Ok(mut ch) = Command::new("tesseract").args(["-", "-", "-l", "eng+heb", "--psm", "11", "tsv"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn() else { return vec![] };
    if let Some(mut i) = ch.stdin.take() { let _ = i.write_all(&ppm); }
    let Ok(out) = ch.wait_with_output() else { return vec![] };
    let mut rows: BTreeMap<(u32, u32, u32), (Vec<String>, i32, i32, i32, i32)> = BTreeMap::new();
    for l in String::from_utf8_lossy(&out.stdout).lines().skip(1) {
        let c: Vec<&str> = l.split('\t').collect();
        if c.len() < 12 || c[11].trim().is_empty() { continue; }
        if c[10].parse::<f32>().unwrap_or(0.0) < 55.0 { continue; }
        let n = |i: usize| c[i].parse::<i32>().unwrap_or(0);
        let k = (n(2) as u32, n(3) as u32, n(4) as u32);
        let (x, y, w, h) = (n(6), n(7), n(8), n(9));
        let e = rows.entry(k).or_insert((vec![], x, y, x + w, y + h));
        e.0.push(c[11].trim().to_string()); e.1 = e.1.min(x); e.2 = e.2.min(y); e.3 = e.3.max(x + w); e.4 = e.4.max(y + h);
    }
    rows.into_values().take(120).map(|(w, x0, y0, x1, y1)| (w.join(" "), (ox + x0, oy + y0, x1 - x0, y1 - y0))).collect()
}
