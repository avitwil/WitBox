// Dummy WitBox server for the e2e test: the testbackend handler on a unix socket.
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
	log.Fatal(http.Serve(ln, testbackend.Handler()))
}
