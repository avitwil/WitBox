// Dummy WitBox server for the e2e tests: the testbackend handler on a unix socket.
// Usage: backend <socket> [request-log]
package main

import (
	"log"
	"net/http"
	"os"

	"witbox.local/net/internal/testbackend"
)

func main() {
	ln, err := testbackend.ListenUnix(os.Args[1])
	if err != nil {
		log.Fatal(err)
	}
	h := testbackend.Handler()
	if len(os.Args) > 2 { // request log, one JSON object per line
		h = testbackend.Logged(h, os.Args[2])
	}
	log.Fatal(http.Serve(ln, h))
}
