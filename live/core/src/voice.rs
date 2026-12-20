//! Voice, all of it local: the microphone (PipeWire on Linux, the system's wave input on Windows: `mic`), a simple
//! voice-activity detector, and whisper.cpp for the text. A small model gives the words while the person is still talking; the large model gives the final sentence.
//! Audio is kept in memory only and goes to our own child processes: through a private unix socket on Linux, on the
//! loopback interface on Windows. Nobody else can stand in for the engine or reach it: each one is reached under a path
//! that is a secret of this run (whisper-server's `--request-path` covers every route, `/load` too, so a web page or
//! another user cannot kill it or make it load a file), and every connection is checked to end at the very process
//! this program started before a byte of audio goes out.
use serde_json::Value;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::time::{Duration, Instant};

pub const RATE: usize = 16000;
const FRAME: usize = 320; // 20 ms

/// `Note`: a word about the voice itself while it gets ready ("" = ready and listening).
pub enum Heard { Start, Partial(String), Final(String, u64, f32), Error(String), Note(String) }
pub enum Cmd { Listen { mic: String, lang: String }, Mute, Quit }

pub use crate::mic::{microphones, tied};

/// A connection to an engine, already checked to end at our own child.
pub trait Conn: Read + Write {}
impl<T: Read + Write> Conn for T {}

/// 128 bits from the system's random source, as hex.
pub fn secret() -> Option<String> { let mut b = [0u8; 16]; getrandom::getrandom(&mut b).ok()?; Some(b.iter().map(|x| format!("{x:02x}")).collect()) }

/// Where one engine listens: a unix socket in our private folder (Linux) or a port picked for this run (Windows),
/// the secret path in front of every route, and the process that must be at the other end.
#[derive(Clone)]
struct Spot { sock: Option<String>, port: u16, path: String, pid: u32 }
impl Spot { fn dial(&self) -> Result<Box<dyn Conn + Send>, String> { crate::mic::dial(self.sock.as_deref(), self.port, self.pid) } }

/// One local speech engine: our own child.
struct Engine { child: Child, at: Spot }
impl Engine {
    fn spawn(model: &str, name: &str, threads: &str) -> Option<Self> {
        let path = format!("/{}", secret()?);
        let sock = crate::mic::socket(name);
        // a port no one else holds right now; if another process takes it before the engine binds, the engine exits
        // and `ready` says so, and if anything else answers there, `dial` refuses it
        let port = if sock.is_some() { 1 } else { std::net::TcpListener::bind(("127.0.0.1", 0)).ok()?.local_addr().ok()?.port() };
        let mut c = Command::new(crate::mic::engine());
        c.args(["-m", model, "-t", threads, "--host", sock.as_deref().unwrap_or("127.0.0.1"), "--port", &port.to_string(), "--request-path", &path, "-nt"])
            // no folder of static files: nothing at all is served outside the secret path
            .args(["--public", &format!("wbl-none{path}")]).stdout(Stdio::null()).stderr(Stdio::null());
        let child = tied(&mut c).spawn().ok()?;
        crate::mic::adopt(&child);
        let pid = child.id();
        Some(Self { child, at: Spot { sock, port, path, pid } })
    }
    fn alive(&mut self) -> bool { matches!(self.child.try_wait(), Ok(None)) }
    /// Up only when our own child is still running and answers on our secret path; something else that merely accepts
    /// a connection there is not our engine.
    fn ready(&mut self, max: Duration) -> bool {
        let t = Instant::now();
        while t.elapsed() < max {
            if !self.alive() { return false; }
            if let Ok(mut s) = self.at.dial() {
                let req = format!("GET {}/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n", self.at.path);
                let mut out = Vec::new();
                if s.write_all(req.as_bytes()).is_ok() { let _ = s.read_to_end(&mut out); }
                if out.starts_with(b"HTTP/1.1 200") { return true; }
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        false
    }
}
impl Drop for Engine { fn drop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); crate::mic::unsocket(self.at.sock.as_deref()); } }

struct Stt { fast: Option<Engine>, fin: Option<Engine> }
impl Stt {
    fn start(models: &Models) -> Self {
        Self { fast: models.fast.as_deref().and_then(|m| Engine::spawn(m, "fast", "4")), fin: Engine::spawn(&models.fin, "final", &models.threads) }
    }
}

#[derive(Clone)]
/// `source`: the owner's WitBox server, where a computer that does not have the models yet gets them (Windows).
pub struct Models { pub fast: Option<String>, pub fin: String, pub threads: String, #[allow(dead_code)] pub source: Option<String> }

fn wav(pcm: &[i16]) -> Vec<u8> {
    let n = (pcm.len() * 2) as u32; let mut w = Vec::with_capacity(44 + n as usize);
    w.extend_from_slice(b"RIFF"); w.extend_from_slice(&(36 + n).to_le_bytes()); w.extend_from_slice(b"WAVEfmt ");
    w.extend_from_slice(&16u32.to_le_bytes()); w.extend_from_slice(&1u16.to_le_bytes()); w.extend_from_slice(&1u16.to_le_bytes());
    w.extend_from_slice(&(RATE as u32).to_le_bytes()); w.extend_from_slice(&(RATE as u32 * 2).to_le_bytes());
    w.extend_from_slice(&2u16.to_le_bytes()); w.extend_from_slice(&16u16.to_le_bytes());
    w.extend_from_slice(b"data"); w.extend_from_slice(&n.to_le_bytes());
    for s in pcm { w.extend_from_slice(&s.to_le_bytes()); }
    w
}

/// One transcription on a local whisper server. `ctx` shortens the model's audio window for short clips.
fn transcribe(at: &Spot, pcm: &[i16], lang: &str, ctx: Option<usize>) -> Result<String, String> {
    const B: &str = "wbliveboundary7d1";
    let mut body = Vec::new();
    let mut field = |name: &str, value: &str| body.extend_from_slice(format!("--{B}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes());
    field("response_format", "json"); field("language", lang);
    if let Some(c) = ctx { field("audio_ctx", &c.to_string()); }
    body.extend_from_slice(format!("--{B}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.wav\"\r\nContent-Type: audio/wav\r\n\r\n").as_bytes());
    body.extend_from_slice(&wav(pcm)); body.extend_from_slice(format!("\r\n--{B}--\r\n").as_bytes());
    let mut s = at.dial().map_err(|e| format!("the speech engine is not running: {e}"))?;
    s.write_all(format!("POST {}/inference HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: multipart/form-data; boundary={B}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", at.path, body.len()).as_bytes()).map_err(|e| e.to_string())?;
    s.write_all(&body).map_err(|e| e.to_string())?;
    let mut out = Vec::new(); let _ = s.read_to_end(&mut out);
    let text = String::from_utf8_lossy(&out);
    let (a, b) = (text.find('{').ok_or("no answer from the speech engine")?, text.rfind('}').ok_or("no answer from the speech engine")?);
    let v: Value = serde_json::from_str(&text[a..=b]).map_err(|e| e.to_string())?;
    Ok(clean(v["text"].as_str().unwrap_or("")))
}
/// Whisper's stock phrases for silence and noise are not speech.
fn clean(t: &str) -> String {
    let t: String = t.chars().filter(|c| !matches!(*c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{fffd}')).collect();
    let mut t = t.replace(['\n', '\r'], " ").split_whitespace().collect::<Vec<_>>().join(" ");
    let words: Vec<&str> = t.split(' ').collect();
    for n in 3..=words.len() / 2 {
        // the first n words come straight back: keep one copy and drop the echo, however far it ran
        if words[..n] == words[n..2 * n] { t = words[..n].join(" "); break; }
        let head: Vec<String> = words[..n].iter().map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()).to_string()).collect();
        let next: Vec<String> = words[n..2 * n].iter().map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()).to_string()).collect();
        if head == next { t = words[..n].join(" "); break; }
    }
    let bare = t.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
    if bare.is_empty() || ["תודה רבה", "תודה", "thank you", "thanks for watching", "you", "כתוביות", "תרגום"].contains(&bare.as_str()) || t.starts_with('[') || t.starts_with('(') { return String::new(); }
    t
}

/// Where the samples come from: the microphone, or (for tests) recordings played on a timeline.
enum Source { Mic(crate::mic::Mic), Files { clips: Vec<(f32, Vec<i16>)>, t0: Instant, pos: usize } }
impl Source {
    fn mic(name: &str) -> Result<Self, String> { crate::mic::Mic::open(name).map(Source::Mic) }
    /// "2:task.wav,9:stop.wav" — each 16 kHz mono recording starts at its second.
    fn files(spec: &str) -> Result<Self, String> {
        let mut clips = vec![];
        for part in spec.split(',') {
            let (at, path) = part.split_once(':').ok_or("audio file spec is seconds:path")?;
            let raw = std::fs::read(path).map_err(|e| format!("{path}: {e}"))?;
            let data = raw.windows(4).position(|w| w == b"data").map(|i| i + 8).unwrap_or(44);
            clips.push((at.parse::<f32>().map_err(|_| "bad start second")?, raw[data.min(raw.len())..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect()));
        }
        Ok(Source::Files { clips, t0: Instant::now(), pos: 0 })
    }
    /// The next 20 ms. Blocks for real time.
    fn frame(&mut self, buf: &mut [i16; FRAME]) -> bool {
        match self {
            Source::Mic(m) => m.frame(buf),
            Source::Files { clips, t0, pos } => {
                let due = t0.elapsed().as_secs_f64() * RATE as f64;
                if (*pos as f64) > due { std::thread::sleep(Duration::from_secs_f64((*pos as f64 - due) / RATE as f64)); }
                for (i, s) in buf.iter_mut().enumerate() {
                    let p = *pos + i;
                    // quiet room noise under the clips, so the detector sees a realistic floor
                    *s = (((p as u64).wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407) >> 33) % 41) as i16 - 20;
                    for (at, pcm) in clips.iter() { let a = (*at * RATE as f32) as usize; if p >= a && p - a < pcm.len() { *s = pcm[p - a]; } }
                }
                *pos += FRAME;
                true
            }
        }
    }
}

fn rms(f: &[i16]) -> f32 { (f.iter().map(|s| (*s as f32) * (*s as f32)).sum::<f32>() / f.len() as f32).sqrt() }

/// The voice thread: listens when told to, and reports what it hears.
pub fn start(models: Models, test_audio: Option<String>, heard: Sender<Heard>) -> Sender<Cmd> {
    let (tx, rx) = channel::<Cmd>();
    std::thread::spawn(move || run(models, test_audio, rx, heard));
    tx
}

fn run(models: Models, test_audio: Option<String>, rx: Receiver<Cmd>, heard: Sender<Heard>) {
    let mut stt: Option<Stt> = None;
    loop {
        // muted: wait for the order to listen
        let (mic, lang) = match rx.recv() { Ok(Cmd::Listen { mic, lang }) => (mic, lang), Ok(Cmd::Mute) => continue, _ => return };
        // an engine that went away (killed, crashed) is not ours any more: it is closed and started afresh
        if stt.as_mut().is_some_and(|s| !s.fin.as_mut().is_some_and(Engine::alive)) { stt = None; }
        if stt.is_none() {
            // a computer that does not have the speech models yet gets them now, once
            if let Err(e) = crate::mic::prepare(&models, &|t: &str| { let _ = heard.send(Heard::Note(t.to_string())); }) { let _ = heard.send(Heard::Error(e)); continue; }
            let _ = heard.send(Heard::Note(crate::tr("מפעיל את מנוע הדיבור המקומי…", "Starting the local speech engine…").into()));
            let mut s = Stt::start(&models);
            if !s.fin.as_mut().is_some_and(|e| e.ready(Duration::from_secs(90))) { drop(s); let _ = heard.send(Heard::Error(crate::tr("מנוע הדיבור המקומי לא עלה (whisper-server)", "The local speech engine did not start (whisper-server)").into())); continue; }
            stt = Some(s);
            let _ = heard.send(Heard::Note(String::new()));
        }
        let Some(eng) = stt.as_mut() else { continue };
        let fast = eng.fast.as_mut().filter(|_| models.fast.is_some()).and_then(|e| e.ready(Duration::from_secs(20)).then(|| e.at.clone()));
        let fin = eng.fin.as_ref().map(|e| e.at.clone()).expect("checked above");
        let has_fast = fast.is_some();
        let mut src = match test_audio.as_deref().map(Source::files).unwrap_or_else(|| Source::mic(&mic)) { Ok(s) => s, Err(e) => { let _ = heard.send(Heard::Error(e)); continue; } };
        let mut frame = [0i16; FRAME];
        let (mut floor, mut speech, mut quiet, mut talking) = (60.0f32, 0usize, 0usize, false);
        let mut pre: std::collections::VecDeque<i16> = Default::default(); // 300 ms before the voice was noticed
        let mut utt: Vec<i16> = vec![];
        let (ptx, prx) = channel::<String>();
        let (mut partial_busy, mut last_partial) = (false, Instant::now());
        'listen: loop {
            match rx.try_recv() { Ok(Cmd::Mute) => break 'listen, Ok(Cmd::Quit) | Err(std::sync::mpsc::TryRecvError::Disconnected) => return, _ => {} }
            if !src.frame(&mut frame) { let _ = heard.send(Heard::Error("the microphone stopped".into())); break 'listen; }
            let level = rms(&frame);
            let loud = level > (floor * 3.0).max(220.0);
            if !talking {
                if !loud { floor = floor * 0.97 + level * 0.03; }
                pre.extend(frame.iter()); while pre.len() > RATE * 3 / 10 { pre.pop_front(); }
                speech = if loud { speech + 1 } else { 0 };
                if speech >= 8 { // 160 ms of voice: someone is talking
                    talking = true; quiet = 0; utt = pre.iter().copied().collect(); partial_busy = false; last_partial = Instant::now();
                    let _ = heard.send(Heard::Start);
                }
                continue;
            }
            utt.extend_from_slice(&frame);
            quiet = if loud { 0 } else { quiet + 1 };
            while let Ok(t) = prx.try_recv() { partial_busy = false; if !t.is_empty() { let _ = heard.send(Heard::Partial(t)); } }
            if has_fast && !partial_busy && last_partial.elapsed() > Duration::from_millis(600) && utt.len() > RATE / 2 {
                partial_busy = true; last_partial = Instant::now();
                let (pcm, lang, ptx, at) = (utt.clone(), lang.clone(), ptx.clone(), fast.clone().expect("has_fast"));
                std::thread::spawn(move || { let _ = ptx.send(transcribe(&at, &pcm, &lang, None).unwrap_or_default()); });
            }
            let secs = utt.len() as f32 / RATE as f32;
            if quiet >= 30 || secs > 25.0 { // 600 ms of silence ends the sentence
                talking = false; speech = 0; pre.clear();
                let voiced = secs - quiet as f32 * 0.02;
                if voiced < 0.35 { let _ = heard.send(Heard::Final(String::new(), 0, secs)); continue; }
                // the fast reading of the whole sentence first: a spoken "stop" must not wait for the large model
                if let Some(at) = &fast { if let Ok(p) = transcribe(at, &utt, &lang, None) { if !p.is_empty() { let _ = heard.send(Heard::Partial(p)); } } }
                while prx.try_recv().is_ok() {}
                let t = Instant::now();
                // the audio window covers the clip with room to spare; a window that is too tight makes whisper repeat itself
                // most of the closing silence is cut: whisper tends to fill silence with a repeat of the sentence
                utt.truncate(utt.len().saturating_sub(quiet.saturating_sub(10) * FRAME));
                let ctx = ((utt.len() as f32 / RATE as f32 * 50.0) as usize + 220).clamp(512, 1500);
                match transcribe(&fin, &utt, &lang, Some(ctx)) {
                    Ok(text) => { let _ = heard.send(Heard::Final(text, t.elapsed().as_millis() as u64, secs)); }
                    Err(e) => { let _ = heard.send(Heard::Error(e)); }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::clean;
    #[test]
    fn an_echoed_sentence_is_kept_once() {
        let one = "תופס ההזמנה, סמן את הטבע של עטיפק מתנה ובחר את הגודל הגדול.";
        assert_eq!(clean(&format!("\u{202b}{one} \u{202b}{one}\n")), one);
        assert_eq!(clean(&format!("{one} {one} תופס ההזמ\u{fffd}")), one);
        assert_eq!(clean(&format!("{one} {one} {one} {one}")), one);
        assert_eq!(clean("עצור רגע, אל תמשיך"), "עצור רגע, אל תמשיך");
        assert_eq!(clean(" תודה רבה. "), "");
    }
}
