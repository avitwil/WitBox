# Third-party material in the WitBox server

## Hermes Agent (MIT)

`server/providers/registry.mjs` — the table of model context windows (`CTX`), the list of provider base URLs and the
per-provider request quirks (which reasoning control a model takes, which providers want their reasoning echoed back)
are ported from Hermes Agent (`agent/model_metadata.py`, `hermes_cli/auth.py`, `plugins/model-providers/*`).
`server/engine/errors.mjs` follows the idea of its error classifier (`agent/error_classifier.py`): classify a failure
first, then decide between retry, fallback model and giving up. No code was copied; data and ideas were.

```
MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## QR Code generator (algorithm)
The small QR encoder in `web/providers.js` (shown on the subscription sign-in sheet) is written after the reference
algorithm of Project Nayuki's "QR Code generator library" — https://www.nayuki.io/page/qr-code-generator-library —
Copyright (c) Project Nayuki, MIT License. Only byte mode and error-correction level L are implemented.

## Built-in network sidecar (`runtime/witbox-net`, source in `net/`)
Built from Tailscale's `tsnet` — https://github.com/tailscale/tailscale — Copyright (c) Tailscale Inc & AUTHORS,
BSD 3-Clause License; with wireguard-go (MIT License, Copyright (c) WireGuard LLC) and gVisor netstack (Apache
License 2.0, Copyright The gVisor Authors). Full licence texts: the repositories above. Not affiliated with Tailscale.

## Watch installer (`net/adbw`, inside the Android app's `libwitboxnet.so`)
The pairing exchange, its SPAKE2 and the adb key format (`pair.go`, `spake2.go`, `key.go`) are adapted from the `wadb`
package of Pinky — https://github.com/DIYgod/pinky — Copyright its authors, Apache License 2.0. Curve arithmetic:
`filippo.io/edwards25519`, Copyright (c) The Go Authors, BSD 3-Clause License. The adb protocol itself is described in
the Android Open Source Project (`packages/modules/adb`).

