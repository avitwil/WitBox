// Package testbackend is a stand-in for the WitBox Node server, used by the unit tests and the Headscale e2e test.
package testbackend

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"strconv"
	"time"

	"github.com/coder/websocket"
)

// Handler serves:
//
//	/headers  JSON {host, method, url, headers} of the request as the backend received it
//	/ws       WebSocket echo (text and binary)
//	/stream   ?n=5&delay=300ms: n lines "chunk <i>\n", flushed one by one with the delay in between
func Handler() http.Handler {
	mux := http.NewServeMux()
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
