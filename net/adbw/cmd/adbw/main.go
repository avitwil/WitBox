// adbw: the package's functions from a command line, for testing against a real device's Wireless debugging.
//
//	adbw pair <host:port> <code>      adbw shell <host:port> <command>      adbw install <host:port> <file.apk>
//
// The key is kept in $ADBW_KEYS (default ./adbw-keys).
package main

import (
	"context"
	"fmt"
	"os"
	"strings"
	"time"

	"witbox.local/net/adbw"
)

func main() {
	if len(os.Args) < 4 {
		fmt.Fprintln(os.Stderr, "usage: adbw pair|shell|install <host:port> <code|command|file>")
		os.Exit(2)
	}
	dir := os.Getenv("ADBW_KEYS")
	if dir == "" {
		dir = "adbw-keys"
	}
	key, err := adbw.LoadKey(dir)
	check(err)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	switch os.Args[1] {
	case "pair":
		guid, err := adbw.Pair(ctx, os.Args[2], os.Args[3], key, "WitBox test")
		check(err)
		fmt.Println("paired with", guid)
	case "shell":
		c, err := adbw.Dial(ctx, os.Args[2], key)
		check(err)
		defer c.Close()
		out, err := c.Shell(ctx, strings.Join(os.Args[3:], " "))
		fmt.Print(out)
		check(err)
	case "install":
		c, err := adbw.Dial(ctx, os.Args[2], key)
		check(err)
		defer c.Close()
		f, err := os.Open(os.Args[3])
		check(err)
		st, _ := f.Stat()
		last := int64(0)
		res, err := c.Install(ctx, f, st.Size(), func(n int64) {
			if n-last > 2<<20 || n == st.Size() {
				last = n
				fmt.Printf("%d%%\n", n*100/st.Size())
			}
		})
		fmt.Println(res)
		check(err)
	default:
		fmt.Fprintln(os.Stderr, "unknown command")
		os.Exit(2)
	}
}

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
