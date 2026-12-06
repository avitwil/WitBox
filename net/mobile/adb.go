package mobile

// The phone app installs the watch app over the watch's Wireless debugging (package adbw). These are the calls the
// app makes, with JSON answers: {"ok":true,...} or {"error":"..."}; the errors "wrong code" and "unauthorized" are
// the two the app explains in words.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"witbox.local/net/adbw"
)

var adbSent, adbTotal atomic.Int64

func adbAnswer(v map[string]any, err error) string {
	if err != nil {
		msg := err.Error()
		switch {
		case errors.Is(err, adbw.ErrWrongCode):
			msg = "wrong code"
		case errors.Is(err, adbw.ErrUnauthorized):
			msg = "unauthorized"
		}
		v = map[string]any{"error": msg}
	} else {
		if v == nil {
			v = map[string]any{}
		}
		v["ok"] = true
	}
	b, _ := json.Marshal(v)
	return string(b)
}

// AdbPair pairs this app's key (kept in dir) with the device whose pairing dialog shows code at addr.
func AdbPair(dir, addr, code, name string) string {
	key, err := adbw.LoadKey(dir)
	if err != nil {
		return adbAnswer(nil, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	guid, err := adbw.Pair(ctx, addr, code, key, name)
	return adbAnswer(map[string]any{"guid": guid}, err)
}

// AdbShell runs one command on the device at addr.
func AdbShell(dir, addr, cmd string) string {
	key, err := adbw.LoadKey(dir)
	if err != nil {
		return adbAnswer(nil, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	c, err := adbw.Dial(ctx, addr, key)
	if err != nil {
		return adbAnswer(nil, err)
	}
	defer c.Close()
	out, err := c.Shell(ctx, cmd)
	return adbAnswer(map[string]any{"out": out}, err)
}

// AdbInstall installs the package file on the device at addr; AdbProgress says how far the file went.
func AdbInstall(dir, addr, file string) string {
	key, err := adbw.LoadKey(dir)
	if err != nil {
		return adbAnswer(nil, err)
	}
	f, err := os.Open(file)
	if err != nil {
		return adbAnswer(nil, err)
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return adbAnswer(nil, err)
	}
	adbSent.Store(0)
	adbTotal.Store(st.Size())
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()
	c, err := adbw.Dial(ctx, addr, key)
	if err != nil {
		return adbAnswer(nil, err)
	}
	defer c.Close()
	res, err := c.Install(ctx, f, st.Size(), func(n int64) { adbSent.Store(n) })
	return adbAnswer(map[string]any{"result": res}, err)
}

// AdbProgress is "sent/total" of the running (or last) AdbInstall.
func AdbProgress() string {
	return fmt.Sprintf("%d/%d", adbSent.Load(), adbTotal.Load())
}

// AdbFindPort looks for Wireless debugging's port on host when the network did not announce it: the port is a
// random one between 30000 and 49999, so each open port there is asked whether it speaks adb with this key.
func AdbFindPort(dir, host string) string {
	key, err := adbw.LoadKey(dir)
	if err != nil {
		return adbAnswer(nil, err)
	}
	var (
		mu   sync.Mutex
		open []int
		wg   sync.WaitGroup
		sem  = make(chan struct{}, 200)
	)
	for p := 30000; p < 50000; p++ {
		wg.Add(1)
		sem <- struct{}{}
		go func(p int) {
			defer wg.Done()
			defer func() { <-sem }()
			c, err := net.DialTimeout("tcp", net.JoinHostPort(host, strconv.Itoa(p)), 700*time.Millisecond)
			if err == nil {
				c.Close()
				mu.Lock()
				open = append(open, p)
				mu.Unlock()
			}
		}(p)
	}
	wg.Wait()
	var last error = errors.New("no open port")
	for _, p := range open {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		c, err := adbw.Dial(ctx, net.JoinHostPort(host, strconv.Itoa(p)), key)
		cancel()
		if err == nil {
			c.Close()
			return adbAnswer(map[string]any{"port": p}, nil)
		}
		if errors.Is(err, adbw.ErrUnauthorized) {
			last = err
		}
	}
	return adbAnswer(nil, last)
}
