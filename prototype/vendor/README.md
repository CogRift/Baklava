# Vendored browser libraries

## Drawflow
- Package: drawflow 0.0.60
- License: MIT (see LICENSE.drawflow)
- Upstream: https://github.com/jerosoler/Drawflow
- SHA-256: `drawflow.min.js` caf8c4f15b75e27169632ed2122715e52aeb5930b9adca6f519bd82a485a31e2
- SHA-256: `drawflow.min.css` 57e5b37f72d95f97597263f17ef0ae9f0a0cd7b966e039b9f43508040d5dedf2

## TweetNaCl
- Upstream: https://github.com/dchest/tweetnacl-js
- File: `nacl-fast.min.js`
- License: public domain / Unlicense (see LICENSE.tweetnacl)
- SHA-256: 3ec535c004aeeb225785d8e93fb33bf99f52e399bd7dfc01969b5629baea5131
- Runtime use: Ed25519 detached-signature verification in the HTTP CryptoProvider fallback.

All browser dependencies are served from local files. No runtime CDN access or package download is required.
