"""More local voices for WitBox voice chat: BlueTTS (ONNX, CPU), Hebrew and English, several male and female voices.
Listens on a private unix socket; POST / {"text": "...", "rate": 1.0, "voice": "noa"} -> audio/wav. Nothing leaves this
machine. Arguments: the socket, the bundle folder (onnx/, voices/, frontend/renikud/)."""
import io, json, os, re, sys, threading
from http.server import BaseHTTPRequestHandler
from socketserver import ThreadingMixIn, UnixStreamServer
import soundfile as sf
from blue_onnx import BlueTTS, load_voice_style

# The server that started this worker is its only client: when it is gone (killed, crashed, out of memory) the worker
# leaves too, instead of holding its models in memory for nobody.
def _leave_with_parent(ppid=__import__('os').getppid()):
    import os, time
    while True:
        time.sleep(2)
        if os.getppid() != ppid: os._exit(0)
__import__('threading').Thread(target=_leave_with_parent, daemon=True).start()


SOCK, BUNDLE = sys.argv[1], sys.argv[2]
VOICES = os.path.join(BUNDLE, 'voices')
names = sorted(f[:-5] for f in os.listdir(VOICES) if re.fullmatch(r'[a-z0-9_-]{1,40}\.json', f))
first = 'noa' if 'noa' in names else names[0]
tts = BlueTTS(onnx_dir=os.path.join(BUNDLE, 'onnx'), style_json=os.path.join(VOICES, first + '.json'))
styles = {}  # name -> style, loaded when first asked for
lock = threading.Lock()

def synth(text, rate, name):
    text = re.sub(r'\s+', ' ', text).strip()[:1200]
    name = name if name in names else first
    lang = 'he' if re.search(r'[֐-׿]', text) else 'en'
    with lock:
        if name not in styles: styles[name] = load_voice_style([os.path.join(VOICES, name + '.json')])
        samples, sr = tts.synthesize(text, lang=lang, speed=max(0.6, min(2.0, rate)), style=styles[name])
    buf = io.BytesIO(); sf.write(buf, samples.reshape(-1), sr, format='WAV', subtype='PCM_16')
    return buf.getvalue()

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def address_string(self): return 'local'
    def do_POST(self):
        try:
            body = json.loads(self.rfile.read(int(self.headers.get('content-length', 0))) or b'{}')
            wav = synth(str(body.get('text', '')), float(body.get('rate') or 1), str(body.get('voice') or ''))
            self.send_response(200); self.send_header('content-type', 'audio/wav'); self.send_header('content-length', str(len(wav))); self.end_headers(); self.wfile.write(wav)
        except Exception as e:
            msg = str(e).encode(); self.send_response(500); self.send_header('content-length', str(len(msg))); self.end_headers(); self.wfile.write(msg)

class Server(ThreadingMixIn, UnixStreamServer):
    daemon_threads = True
    def get_request(self):
        r, _ = super().get_request(); return r, ('local', 0)

try: os.unlink(SOCK)
except FileNotFoundError: pass
old = os.umask(0o177); srv = Server(SOCK, H); os.umask(old)
synth('שלום', 1.0, first)  # warm up
print('tts ready', flush=True)
srv.serve_forever()
