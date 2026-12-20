# Libraries that are part of WitBox

Files here are served by WitBox itself, so a page that needs them asks nothing of another site.

| File | What | Version | From | SHA-256 |
|---|---|---|---|---|
| `mermaid.min.js` | Mermaid, draws a bot's diagrams (artifact type `mermaid`) | 11.17.2 | npm package `mermaid@11.17.2`, file `dist/mermaid.min.js` (package integrity `sha512-V6K3C8EBdEsPFZXSKMJe6ppQOENxuHARr9GvHX4hh47lAbhMRD9qf4oEK7LoaRQxULMa80/qt5gHO73aCleBBg==`) | `581ed7d74bd9048d0e3a91363927d72ef22942d7722546b27f7cc29e35390eb8` |

Mermaid is MIT licensed: `mermaid.LICENSE`. To update it: `npm pack mermaid@<version>` (npm checks the integrity), copy
`package/dist/mermaid.min.js` and `package/LICENSE` here, and update the row above and the hash in `tests/release.test.mjs`.
