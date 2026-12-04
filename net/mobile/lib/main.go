//go:build android

// libwitboxnet.so: package mobile behind JNI, for net.witbox.net.Native (../java). Built with
// -buildmode=c-shared by ../build.sh; the C half is jni.c. Strings go down as (modified) UTF-8 and come back as
// byte arrays, so Java decodes real UTF-8 and nothing here depends on JNI's string encoding.
package main

/*
#cgo LDFLAGS: -llog
#include <stdlib.h>
#include <android/log.h>

static void wb_log(const char* s) { __android_log_write(ANDROID_LOG_INFO, "WitBoxNet", s); }
*/
import "C"

import (
	"fmt"
	"strings"
	"unsafe"

	"witbox.local/net/mobile"
)

func init() {
	mobile.Logf = func(format string, args ...any) {
		line := fmt.Sprintf(format, args...)
		if strings.Contains(line, "go to: ") { // tsnet prints the sign-in link; the app shows it, logcat need not keep it
			return
		}
		s := C.CString(line)
		C.wb_log(s)
		C.free(unsafe.Pointer(s))
	}
}

// out hands a Go string to C (freed there); "" becomes NULL.
func out(s string) *C.char {
	if s == "" {
		return nil
	}
	return C.CString(s)
}

func errText(err error) *C.char {
	if err == nil {
		return nil
	}
	return C.CString(err.Error())
}

//export wbStart
func wbStart(dir, hostname, controlURL, target *C.char) *C.char {
	return errText(mobile.Start(C.GoString(dir), C.GoString(hostname), C.GoString(controlURL), C.GoString(target)))
}

//export wbStop
func wbStop() { mobile.Stop() }

//export wbLogout
func wbLogout() *C.char { return errText(mobile.Logout()) }

//export wbStatus
func wbStatus() *C.char { return out(mobile.Status()) }

//export wbWaitStatus
func wbWaitStatus(since C.longlong, timeoutMs C.int) *C.char {
	return out(mobile.WaitStatus(uint64(since), int(timeoutMs)))
}

//export wbEnterURL
func wbEnterURL(next *C.char) *C.char { return out(mobile.EnterURL(C.GoString(next))) }

//export wbToken
func wbToken() *C.char { return out(mobile.Token()) }

//export wbSetNetwork
func wbSetNetwork(json *C.char) *C.char { return errText(mobile.SetNetwork(C.GoString(json))) }

func main() {}
