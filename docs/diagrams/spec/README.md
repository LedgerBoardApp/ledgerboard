# `.ledgerdraw` specification files

This directory is the machine-readable part of the [version 2 specification](../format.md).
It can be copied together with that specification without any runtime dependency. The schemas
use only relative references; the corpus contains plain UTF-8 inputs and outputs, a JSON manifest
and SHA-256 checksums. No JavaScript is required to consume them.

## Schemas

Start at [`schema/schema.schema.json`](schema/schema.schema.json) for a single record, or load a
specific file such as [`schema/header.schema.json`](schema/header.schema.json). The other record
files are `page`, `shape`, `text`, `arrow`, `line`, `ink` and `group`. Shared files cover options,
endpoints, IDs, extension namespaces and JSON data. `layers.schema.json` is an advisory schema for
LedgerBoard's layer values; generic record schemas preserve `L` as opaque JSON. Use a draft 2020-12
validator and resolve relative references from this directory; do not fetch remote schemas.
`container.schema.json` describes the known `app.ledgerboard.container` group extension; direct
membership and frame uniqueness are semantic rules covered by the conformance corpus.

The repository regenerates the schemas from the reference constants with
`npm run generate:diagram-schemas`. The checked-in outputs are the public files; the generator
is not needed to use them.

## Conformance corpus

[`conformance/manifest.json`](conformance/manifest.json) is the entry point. Every case has a
unique `id`, an `input` path, a `kind`, an `expected` result and `rules` from the specification.
Paths are relative to the manifest. Small inputs and outputs are checked-in files; generated
inputs have a `generator` recipe and a virtual `generated/` path, not a large committed file.
The top-level `generatorRecipes` describes each algorithm and `base` gives the shared records.
Generated files end in LF unless their recipe says otherwise.

| Kind | Expected result |
| --- | --- |
| `valid` | `accepted: true`; re-encoding gives `output` (a file, or `same` for the input bytes) |
| `canonical` | `accepted: true`; non-canonical input re-encodes to the named `output` file |
| `invalid` | `accepted: false`; `line` is 1-based or `null` for a whole-file error |
| `peek` | `header` is the header object or `null`; optional `read` is the higher-version wrapper result |
| `limit` | `accepted` and `line` as above; accepted inputs may name an `output` |

`message` is informative reference text, not a requirement for another implementation. `source:
"same"` in a `read` result means the original source must be preserved unchanged. `assertions`
are optional JSON Pointer checks on the decoded document; `bytes` and `codeUnits` assert generated
input sizes. The `lone-surrogate` recipe describes an input string with U+D800 (not an ASCII JSON
escape); strict UTF-8 decoders should reject an equivalent malformed byte sequence. The corpus
also includes a real UTF-8 BOM, CRLF and a missing final newline, so copy it byte-for-byte.

[`conformance/sha256.json`](conformance/sha256.json) pins every checked-in corpus input, output
and the manifest. It is not a checksum of itself. The reference repository also runs the corpus
against its codec with `node --test test/unit/diagram-conformance.test.js`.
After an intentional corpus edit, regenerate the pins with `npm run hash:diagram-conformance`.
