# scriptc limitations

Contract: scriptc 0.6.0. Sources: [version-tagged limitations](https://github.com/vercel-labs/scriptc/blob/v0.6.0/docs/content/docs/limitations.mdx) and its [included sections](https://github.com/vercel-labs/scriptc/tree/v0.6.0/docs/content/limitations). Use `scriptc coverage` and a compiled reproduction for the concrete entry; support is operation-specific.

## Compile fences

- Reading a `void`-typed call result, or testing a void expression that can
  hold a value for truthiness, is refused with `SC1090`. Return a value or
  discard the result. Some partial record assertions with unproven key order
  are refused with `SC3001`; complete the record before asserting it.
- Conditional object spreads beyond supported simple shapes and variadic
  function values stored behind narrower signatures can be refused.

- Loose equality between represented primitives supports coercions. Object-to-primitive `==` / `!=` is unsupported; convert explicitly.
- Generic functions nested inside another function, generic class expressions, and generic methods requiring dynamic dispatch are unsupported. Generic function values need a concrete signature and immutable binding. Generic bases compile when each specialization has a concrete layout.
- Record shapes use exact native layouts. Extra fields can produce `SC2002`; accepted conversions to different shapes can copy.
- Narrow unions before operations that need incompatible layouts. Some widening and function/data unions remain unsupported; same-representation class methods and some shared field/array operations compile.
- Supported `any` operations use native checked values without an engine flag. `unknown` still needs a checked cast for operations beyond truthiness, `typeof`, property access, `+`, `switch`, and `throw`.
- Untyped locals, parameters, and returns compile; records and tuples may hold `unknown`. JavaScript instance fields and TypeScript `unknown` / `object` instance fields have checked storage. Explicit TypeScript `any` class fields and some untyped array/union/static-field representations remain unsupported.
- Builtin function values are API-specific: supported path/os functions and selected fs/util functions can be passed as values; other builtins remain call-only. Use the diagnostic rather than generalizing from one builtin.
- Declared-but-unlowered APIs produce `SC2020`. Passing project `tsc` does not prove scriptc lowering support. scriptc's declarations include `JSON.parse: unknown` and Promise reject reasons typed as `Error`.

## Runtime differences

- Supported array holes, missing reads, empty `pop()` / `shift()`, and missing dictionary keys return `undefined`. A missing value stored where `undefined` cannot fit throws `TypeError`; statically typed out-of-range ordinary array reads can still hard-trap. Preserve bounds checks unless the actual compiled path proves they are unnecessary. Hard traps cannot be caught; supported parsing, cast, filesystem, regex, and user-thrown errors can.
- `JSON.parse(s) as T` and conversions from checked values validate at runtime. Invalid shapes throw a path-specific error. Non-null assertions extracting a non-nullable value can also throw. Node's TypeScript assertions do not perform these checks.
- Converting records between field shapes can copy. Supported records, arrays, classes, and handles retain identity through checked storage. `SC6001` flags observable copy differences.
- Key enumeration follows source creation order where tracked, including
  supported spreads into declared records. `SC6002` flags cases where only
  declaration order can be retained. `SC6014` flags types whose key order is
  observed but not always tracked; it does not prove an output difference.
  Checked JSON records retain extra keys; copying layouts can discard them.
- Strings use UTF-16 semantics, including relational comparisons and lone surrogates. String-pattern split/replace does not match half a surrogate pair; encoded output substitutes U+FFFD for lone surrogates.
- `sort` / `toSorted` use stable natural merge sort; explicit comparator call order may differ from Node. `localeCompare` supports default root collation for Latin-script text and falls back to code-point order outside it; locales/options are unsupported (`SC6003` warns for relevant literals).
- `process.argv[0]` is `"scriptc"`, `argv[1]` is the executable path. Uncaught
  errors start with `Uncaught <value>`. Release stack frames record call and
  throw positions, and `Error.prepareStackTrace` works as program state.
  Async/generator frames stop at that function, not its awaiters. Runtime
  errors expose typed `message` and `code`; further properties require an
  untyped view.
- On 64-bit native targets, async fibers use an 8 MiB stack; WASI and
  32-bit fibers use 512 KiB. Stack exhaustion behavior depends on target.
- Deleting a required record field through an untyped view removes it from
  that view, but a typed read still returns the native field value.
- Memory is reference-counted. Do not infer garbage-collector behavior from Node.

## Packages and runtime evaluation

Native-compiled code uses no embedded engine. `--dynamic` and the quickjs-ng engine were removed in 0.3, but Node islands introduced in 0.4.6 can load Node.js in-process for unsupported modules. This changes startup and deployment assumptions. The 0.6.0 help still labels island flags report-only; verify the concrete
package through build and execution. An island build requires the matching target libnode pack, and native bindings need their install scripts. Coverage describes the islands a build selects, and `--native=<package>` requires native compilation.

In native-compiled code, runtime source evaluation (`eval`, `Function`) throws a catchable `EvalError` (`SC6010` in npm package code); `vm` is refused. Build-time evaluation is a separate experimental facility. npm native addons require supported static bindings or replacement, not ordinary dynamic loading.

Across native/island boundaries, event ordering, timer turns, object conversions and machine-dependent module initialization have documented differences. Inspect the [version-tagged boundary limits](https://github.com/vercel-labs/scriptc/tree/v0.6.0/docs/content/limitations/runtime-differences-from-node-js) before depending on shared identity or scheduling.

## WebAssembly modules

Build-discovered modules support SIMD and relaxed SIMD in 0.5.1+. SIMD
memory accesses are bounds-checked. A `v128` has no JavaScript representation,
so exported signatures or globals using it cannot cross that boundary. Threads,
exception handling, memory64, and multiple memories remain unsupported.
See the [tagged module limitations](https://github.com/vercel-labs/scriptc/blob/v0.6.0/docs/content/limitations/webassembly-modules.mdx).

## WASI

WASI Preview 1 lacks sockets/fetch, process spawning, signals, network interfaces, and filesystem notifications. These and unsupported host-specific os calls fail before linking with `SC3002`. No sanitizer or native FFI. Library mode emits an async-free reactor. Filesystem access is limited to host preopens; `scriptc run` maps cwd to `/` and the host's temporary directory to `/tmp`.
