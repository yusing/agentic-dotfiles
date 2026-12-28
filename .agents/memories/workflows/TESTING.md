# Testing

## Coverage

- Keep Go and Rust CI fast (<3m p50) and strict: `golangci-lint`,
  `cargo clippy -- -D warnings`, `cargo-nextest`, `sccache` and
  `gotestsum` (`go test -race -shuffle=on`).
- Drive changed behavior through its normal consumer and reuse existing fixtures
  where possible. For mutations, cover invalid input, stale state, ownership,
  and neighboring valid cases so rejection preserves state and success works
  end-to-end.
- Avoid tautological, change-detector, or path-bypassing tests, and test-only
  production code.
- After removing a feature or behavior, delete tests whose subject was the
  removed behavior rather than renaming or rewriting them to assert what
  remains. Edit a test only when its subject survives and the removal changes a
  value it asserts.
- Git fixtures must disable inherited global and system settings before their
  first command while keeping fixture-local settings under test.
- Cite the ledger line behind any new or changed expected value, snapshot, or
  golden in the task record, not in test code; update an existing one only when
  a ledger line changes it.
- Validate visual appearance by rendering it, and text delivery through its
  consuming interface. Only added or moved delivery paths need new text checks
  (referencing their owner); rewording alone does not. Prove explicit size,
  latency, or resource targets empirically through the consumer; report any
  unmeasured target.
- Skip redundant runs that supply the same coverage (such as a task-runner
  wrapper plus its identical underlying command), and reuse unchanged passing
  results after targeted reruns.
- Default read-only review requests to static inspection; do not launch full
  test suites during a review unless asked or targeted to reproduce a finding.
- Serialize Cargo build and test runs per worktree by combining targeted
  filters into one invocation instead of overlapping commands against the same
  `target/` directory.
