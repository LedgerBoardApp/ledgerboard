# Bundled fonts

LedgerBoard embeds these variable WOFF2 fonts as data addresses. The site and
VS Code panel use the same files; they do not request fonts from a network
service. Both fonts are distributed under the SIL Open Font License 1.1;
their full licence texts are beside them and are included in the extension
and in the application's About dialog.

| Font | Google Fonts source | Original SHA-256 | Bundled subset SHA-256 |
| --- | --- | --- | --- |
| Schibsted Grotesk | `github.com/google/fonts` / `ofl/schibstedgrotesk` | `6ceeadf6be8e1fd7687011c7fa38ed0edd1abe967a0b73d97caec183552e823d` | `3cc1fa66f23e26ff2c16d62b0f0e52824600aa60fe8546cc059bbbdd1ccdba47` |
| Atkinson Hyperlegible Mono | `github.com/google/fonts` / `ofl/atkinsonhyperlegiblemono` | `5ce8b1698d1ded7dff2178c1a3ad159470085a58ea239e8b2cb88f4fb4a6f646` | `42653f0e1ae1a3d41f742afb1b8d9da20939217fe60fe7d9230a3d19276fae49` |

The bundled subsets cover Latin, Latin Extended-A, common punctuation,
currency and arrows. The original hashes identify the upstream fonts; the
bundled hashes identify these subsets. System fonts remain the fallback for other scripts.
Neither licence reserves a font name.
