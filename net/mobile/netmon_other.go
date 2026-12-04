//go:build !android

package mobile

// Off Android (tests on the build machine) tsnet reads the interfaces itself; SetNetwork only parses.
func applyDefaultRoute(ifName, gateway string) {}
