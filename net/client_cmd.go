package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"flag"
	"io"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"witbox.local/net/client"
)

// writeJSON replaces path atomically (mode 600) when the content changed; last holds the previous content.
func writeJSON(path string, v any, last *[]byte) {
	b, _ := json.MarshalIndent(v, "", "  ")
	if path == "" || bytes.Equal(b, *last) {
		return
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		log.Printf("status file: %v", err)
		return
	}
	if err := os.Rename(tmp, path); err != nil {
		log.Printf("status file: %v", err)
		return
	}
	*last = b
}

// clientMain is `witbox-net client …`: the built-in connection of the desktop app (see client/ and README.md).
func clientMain(args []string) {
	fs := flag.NewFlagSet("witbox-net client", flag.ExitOnError)
	dir := fs.String("dir", env("WITBOX_NET_DIR", ""), "state directory (node keys; created with mode 700)")
	hostname := fs.String("hostname", env("WITBOX_NET_HOSTNAME", "witbox-app"), "name of this node on the tailnet")
	target := fs.String("target", env("WITBOX_NET_TARGET", ""), "the WitBox server, e.g. https://witbox.example.ts.net")
	controlURL := fs.String("control-url", env("WITBOX_NET_CONTROL_URL", ""), "alternative control server (Headscale, tests)")
	authKey := fs.String("authkey", env("WITBOX_NET_AUTHKEY", ""), "optional auth key; without it the status file carries a login link")
	statusPath := fs.String("status-file", env("WITBOX_NET_STATUS_FILE", ""), "where to write the JSON status")
	listen := fs.String("listen", env("WITBOX_NET_LISTEN", "127.0.0.1:0"), "loopback address of the proxy (port 0: the previous port if free)")
	tokenFile := fs.String("token-file", env("WITBOX_NET_TOKEN_FILE", ""), "write the access token here (mode 600) when WITBOX_NET_TOKEN is not set; default <dir>/token")
	parentStdin := fs.Bool("parent-stdin", env("WITBOX_NET_PARENT_STDIN", "") == "1", "exit when stdin is closed (the parent keeps the other end: no orphan after it dies)")
	fs.Parse(args)
	if *dir == "" || *target == "" {
		log.Fatal("witbox-net client: --dir and --target are required")
	}
	// The token comes through the environment (never argv, never the log). Standalone use: generated and written
	// to a private file.
	token := os.Getenv("WITBOX_NET_TOKEN")
	os.Unsetenv("WITBOX_NET_TOKEN")
	if token == "" {
		b := make([]byte, 32)
		if _, err := rand.Read(b); err != nil {
			log.Fatalf("witbox-net client: %v", err)
		}
		token = hex.EncodeToString(b)
		if *tokenFile == "" {
			*tokenFile = filepath.Join(*dir, "token")
		}
		if err := os.MkdirAll(*dir, 0o700); err != nil {
			log.Fatalf("witbox-net client: %v", err)
		}
		if err := os.WriteFile(*tokenFile, []byte(token+"\n"), 0o600); err != nil {
			log.Fatalf("witbox-net client: %v", err)
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	var last []byte
	onStatus := func(s client.Status) {
		before := len(last)
		writeJSON(*statusPath, s, &last)
		if before != len(last) || s.State == "stopped" {
			log.Printf("status: state=%s addr=%s reachable=%v dns=%s authUrl=%v err=%q", s.State, s.Addr, s.Reachable, s.DNSName, s.AuthURL != "", s.Error+s.TargetError)
		}
	}
	c, err := client.Start(client.Options{Dir: *dir, Hostname: *hostname, ControlURL: *controlURL, AuthKey: *authKey, Target: *target, Listen: *listen, Token: token, OnStatus: onStatus})
	if err != nil {
		writeJSON(*statusPath, client.Status{Mode: "client", State: "error", Error: err.Error(), Target: *target, Hostname: *hostname, TailnetIPs: []string{}, PID: os.Getpid()}, &last)
		log.Fatalf("witbox-net client: %v", err)
	}
	if *parentStdin {
		go func() {
			io.Copy(io.Discard, os.Stdin)
			log.Printf("stdin closed: the parent is gone, stopping")
			stop()
		}()
	}
	<-ctx.Done()
	c.Close()
}
