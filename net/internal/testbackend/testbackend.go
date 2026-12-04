// Package testbackend is a stand-in for the WitBox Node server, used by the unit tests and the Headscale e2e test.
package testbackend

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Handler serves:
//
//	/headers  JSON {host, method, url, headers} of the request as the backend received it
//	/ws       WebSocket echo (text and binary)
//	/stream   ?n=5&delay=300ms: n lines "chunk <i>\n", flushed one by one with the delay in between
//	/         a page that exercises the above from a browser / web view and POSTs what it saw to /report
//	/ws/notify, /ws/device   the app's native sockets: accepted, pinged like the real server does
func Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, page)
	})
	mux.HandleFunc("/report", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	mux.HandleFunc("/ws/", func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		defer c.CloseNow()
		go func() {
			for {
				if c.Write(r.Context(), websocket.MessageText, []byte(`{"type":"ping"}`)) != nil {
					return
				}
				time.Sleep(2 * time.Second)
			}
		}()
		for {
			if _, _, err := c.Read(r.Context()); err != nil {
				return
			}
		}
	})
	mux.HandleFunc("/headers", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"host": r.Host, "method": r.Method, "url": r.URL.String(), "headers": r.Header})
	})
	mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		defer c.CloseNow()
		c.SetReadLimit(-1)
		for {
			typ, msg, err := c.Read(r.Context())
			if err != nil {
				return
			}
			if c.Write(r.Context(), typ, append([]byte("echo:"), msg...)) != nil {
				return
			}
		}
	})
	mux.HandleFunc("/stream", func(w http.ResponseWriter, r *http.Request) {
		n, _ := strconv.Atoi(r.URL.Query().Get("n"))
		delay, _ := time.ParseDuration(r.URL.Query().Get("delay"))
		w.Header().Set("Content-Type", "text/plain")
		for i := 0; i < n; i++ {
			if i > 0 {
				time.Sleep(delay)
			}
			fmt.Fprintf(w, "chunk %d\n", i)
			w.(http.Flusher).Flush()
		}
	})
	return mux
}

// ListenUnix listens on a fresh unix socket with mode 600, like the Node server does.
func ListenUnix(path string) (net.Listener, error) {
	os.Remove(path)
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	return ln, os.Chmod(path, 0o600)
}

// page runs in the web view under test: same-origin fetch, WebSocket echo and the native bridge, reported back
// to the backend (so the test can read the result from the request log) and shown on screen.
const page = `<!doctype html><html><head><meta charset="utf-8"><title>WitBox test backend</title>
<style>body{background:#0B0B0C;color:#ECEAE6;font:16px system-ui;padding:32px}h1{color:#D97757}pre{white-space:pre-wrap}</style></head>
<body><h1>WitBox test backend</h1><pre id="out">running…</pre><script>
(async function () {
  var r = {origin: location.origin, secure: window.isSecureContext, cookie: document.cookie};
  try { var h = await (await fetch("/headers")).json(); r.login = (h.headers["Tailscale-User-Login"] || [""])[0]; r.host = h.host; } catch (e) { r.fetchError = String(e); }
  r.ws = await new Promise(function (done) {
    try { var ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws");
      ws.onopen = function () { ws.send("from the web view"); }; ws.onmessage = function (m) { done(m.data); ws.close(); };
      ws.onerror = function () { done("error"); }; } catch (e) { done(String(e)); }
    setTimeout(function () { done("timeout"); }, 8000);
  });
  r.device = await new Promise(function (done) {
    if (!window.ipc) return done(null);
    window.cbNative = {resolve: function (id, res) { done(res); }, emit: function () {}};
    window.ipc.postMessage(JSON.stringify({id: 1, cmd: "getDeviceInfo", args: {}}));
    setTimeout(function () { done("timeout"); }, 5000);
  });
  document.getElementById("out").textContent = JSON.stringify(r, null, 2);
  fetch("/report", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(r)});
})();
</script></body></html>`

// Logged appends one JSON line per request ({method, url, host, headers, body}) to path before handing it on.
func Logged(h http.Handler, path string) http.Handler {
	var mu sync.Mutex
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		entry := map[string]any{"method": r.Method, "url": r.URL.String(), "host": r.Host, "headers": r.Header}
		if r.URL.Path == "/report" {
			b, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
			entry["body"] = string(b)
		}
		line, _ := json.Marshal(entry)
		mu.Lock()
		if f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
			f.Write(append(line, '\n'))
			f.Close()
		}
		mu.Unlock()
		h.ServeHTTP(w, r)
	})
}
