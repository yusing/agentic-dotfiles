# Testing

## Coverage

- Drive changed behavior through its normal consumer and reuse existing fixtures
  where possible. For mutations, cover invalid input, stale state, ownership,
  and neighboring valid cases so rejection preserves state and success works
  end-to-end.
- Avoid tautological, change-detector, or path-bypassing tests, and test-only
  production code.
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

## Execution

- Run focused affected checks while changes are still moving, then the affected
  regression suite once settled. Resolve compilation failures before expensive
  checks, and add race or stress checks when the contract warrants them.
- Skip redundant runs that supply the same coverage (such as a task-runner
  wrapper plus its identical underlying command). After a failure, rerun failed
  checks and any checks whose covered behavior changed; unchanged passing
  results remain valid evidence.
