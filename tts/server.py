"""Local Hebrew neural text-to-speech for ClaudeBot voice chat (Phonikud diacritics + Piper voice, CPU).
Listens on a private unix socket; POST / {"text": "...", "rate": 1.0} -> audio/wav. Nothing leaves this machine."""
import io, json, os, re, socket, sys, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn, UnixStreamServer
from phonikud_onnx import Phonikud
from phonikud import phonemize
from piper_onnx import Piper
import soundfile as sf

# The server that started this worker is its only client: when it is gone (killed, crashed, out of memory) the worker
# leaves too, instead of holding its models in memory for nobody.
def _leave_with_parent(ppid=__import__('os').getppid()):
    import os, time
    while True:
        time.sleep(2)
        if os.getppid() != ppid: os._exit(0)
__import__('threading').Thread(target=_leave_with_parent, daemon=True).start()


HERE = os.path.dirname(os.path.abspath(__file__))
SOCK = sys.argv[1]
phonikud = Phonikud(os.path.join(HERE, 'models/phonikud-1.0.int8.onnx'))
MODELS = os.path.join(HERE, 'models'); CONFIG = os.path.join(MODELS, 'model.config.json')
voices = {}  # name -> Piper, loaded when first asked for (every *.onnx beside the diacritics model is a voice)
def voice(name):
    name = name if re.fullmatch(r'[a-z0-9_-]{1,40}', name or '') and os.path.exists(os.path.join(MODELS, name + '.onnx')) else 'shaul'
    if name not in voices: voices[name] = Piper(os.path.join(MODELS, name + '.onnx'), CONFIG)
    return voices[name]
lock = threading.Lock()

def synth(text, rate, name='shaul'):
    text = re.sub(r'\s+', ' ', text).strip()[:1200]
    with lock:
        phonemes = phonemize(phonikud.add_diacritics(text))
        samples, sr = voice(name).create(phonemes, is_phonemes=True, length_scale=1.0 / max(0.6, min(2.0, rate)))
    buf = io.BytesIO(); sf.write(buf, samples, sr, format='WAV', subtype='PCM_16')
    return buf.getvalue()

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def address_string(self): return 'local'
    def do_POST(self):
        try:
            body = json.loads(self.rfile.read(int(self.headers.get('content-length', 0))) or b'{}')
            wav = synth(str(body.get('text', '')), float(body.get('rate') or 1), str(body.get('voice') or 'shaul'))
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
synth('שלום', 1.0)  # warm up
print('tts ready', flush=True)
srv.serve_forever()
