//go:build android

// The JNI half of libwitboxnet.so: net.witbox.net.Native's methods, each a thin call into the Go exports.
#include <jni.h>
#include <stdlib.h>
#include <string.h>
#include "_cgo_export.h"

// A C string from Go (may be NULL) as a Java byte[] of UTF-8, or null; frees the C string.
static jbyteArray bytes(JNIEnv* env, char* s) {
    if (s == NULL) return NULL;
    jsize n = (jsize)strlen(s);
    jbyteArray a = (*env)->NewByteArray(env, n);
    if (a != NULL) (*env)->SetByteArrayRegion(env, a, 0, n, (const jbyte*)s);
    free(s);
    return a;
}

static const char* in(JNIEnv* env, jstring s) { return s == NULL ? NULL : (*env)->GetStringUTFChars(env, s, NULL); }
static void done(JNIEnv* env, jstring s, const char* c) { if (c != NULL) (*env)->ReleaseStringUTFChars(env, s, c); }
#define STR(c) ((char*)((c) != NULL ? (c) : ""))

JNIEXPORT jbyteArray JNICALL Java_net_witbox_net_Native_start(JNIEnv* env, jclass cls, jstring dir, jstring hostname, jstring controlUrl, jstring target) {
    const char *d = in(env, dir), *h = in(env, hostname), *c = in(env, controlUrl), *t = in(env, target);
    char* err = wbStart(STR(d), STR(h), STR(c), STR(t));
    done(env, dir, d); done(env, hostname, h); done(env, controlUrl, c); done(env, target, t);
    return bytes(env, err);
}

JNIEXPORT void JNICALL Java_net_witbox_net_Native_stop(JNIEnv* env, jclass cls) { wbStop(); }

JNIEXPORT jbyteArray JNICALL Java_net_witbox_net_Native_logout(JNIEnv* env, jclass cls) { return bytes(env, wbLogout()); }

JNIEXPORT jbyteArray JNICALL Java_net_witbox_net_Native_status(JNIEnv* env, jclass cls) { return bytes(env, wbStatus()); }

JNIEXPORT jbyteArray JNICALL Java_net_witbox_net_Native_waitStatus(JNIEnv* env, jclass cls, jlong since, jint timeoutMs) {
    return bytes(env, wbWaitStatus((long long)since, (int)timeoutMs));
}

JNIEXPORT jbyteArray JNICALL Java_net_witbox_net_Native_enterUrl(JNIEnv* env, jclass cls, jstring next) {
    const char* n = in(env, next);
    char* r = wbEnterURL(STR(n));
    done(env, next, n);
    return bytes(env, r);
}

JNIEXPORT jbyteArray JNICALL Java_net_witbox_net_Native_token(JNIEnv* env, jclass cls) { return bytes(env, wbToken()); }

JNIEXPORT jbyteArray JNICALL Java_net_witbox_net_Native_setNetwork(JNIEnv* env, jclass cls, jstring json) {
    const char* j = in(env, json);
    char* err = wbSetNetwork(STR(j));
    done(env, json, j);
    return bytes(env, err);
}
