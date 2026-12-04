package mobile

import (
	"encoding/json"
	"net"
	"os"
	"testing"
	"time"
)

func TestSetNetwork(t *testing.T) {
	if err := SetNetwork(`{"ifaces":[{"name":"wlan0","index":3,"mtu":1500,"up":true,"broadcast":true,"multicast":true,"addrs":["192.168.1.7/24","fe80::1/64","junk"]},{"name":"lo","index":1,"mtu":65536,"up":true,"loopback":true,"addrs":["127.0.0.1/8"]}],"default":"wlan0","gateway":"192.168.1.1","dns":["192.168.1.1"]}`); err != nil {
		t.Fatal(err)
	}
	list, ok := snapshot()
	if !ok || len(list) != 2 {
		t.Fatalf("snapshot = %v, %v", list, ok)
	}
	w := list[0]
	if w.Name != "wlan0" || w.Index != 3 || w.MTU != 1500 || w.Flags&net.FlagUp == 0 || w.Flags&net.FlagLoopback != 0 || len(w.addrs) != 2 {
		t.Fatalf("wlan0 = %+v", w)
	}
	if got := w.addrs[0].String(); got != "192.168.1.7/24" {
		t.Fatalf("addr = %s", got)
	}
	if list[1].Flags&net.FlagLoopback == 0 {
		t.Fatal("lo is not loopback")
	}
	if SetNetwork("{") == nil {
		t.Fatal("bad JSON accepted")
	}
}

// keepEnv puts HOME and TMPDIR back after a test (Start points them at the state directory).
func keepEnv(t *testing.T) {
	t.Setenv("HOME", os.Getenv("HOME"))
	t.Setenv("TMPDIR", os.TempDir())
}

func TestStatusBeforeStart(t *testing.T) {
	keepEnv(t)
	var s struct {
		State string
		Seq   uint64
	}
	if err := json.Unmarshal([]byte(Status()), &s); err != nil || s.State != "stopped" {
		t.Fatalf("status = %s (%v)", Status(), err)
	}
	if EnterURL("/") != "" || Token() != "" {
		t.Fatal("EnterURL/Token before Start")
	}
	t0 := time.Now()
	WaitStatus(s.Seq, 150)
	if d := time.Since(t0); d < 100*time.Millisecond || d > 2*time.Second {
		t.Fatalf("WaitStatus returned after %v", d)
	}
	if Start(t.TempDir(), "x", "", "not a url") == nil {
		t.Fatal("bad target accepted")
	}
	Stop() // not started: no-op
}

// Start must return (client.Start reports its first status from inside the call: a lock shared between Start and
// the status callback hangs the app's first start), and Stop/Start again keeps the token (the web view's cookie).
func TestStartStop(t *testing.T) {
	keepEnv(t)
	dir := t.TempDir()
	done := make(chan error, 1)
	go func() { done <- Start(dir, "witbox-test", "http://127.0.0.1:1", "http://witbox.invalid") }() // no control server there
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("Start did not return")
	}
	var s struct{ State, Addr string }
	json.Unmarshal([]byte(Status()), &s)
	if s.State == "stopped" || s.Addr == "" || EnterURL("/x") == "" || len(Token()) < 32 {
		t.Fatalf("after Start: %s", Status())
	}
	if Start(dir, "witbox-test", "", "http://witbox.invalid") == nil {
		t.Fatal("second Start accepted")
	}
	tok := Token()
	Stop()
	json.Unmarshal([]byte(Status()), &s)
	if s.State != "stopped" {
		t.Fatalf("after Stop: %s", Status())
	}
	if err := Start(dir, "witbox-test", "http://127.0.0.1:1", "http://witbox.invalid"); err != nil || Token() != tok {
		t.Fatalf("restart: %v, token kept: %v", err, Token() == tok)
	}
	Stop()
}
