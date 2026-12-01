# Reader documentation

Keep affected documents true and usable for their readers:

- README: what users need to understand, choose, or do, including limits and side effects.
- Spec: intent, scope, non-goals, journeys, and rationale.
- Contract: types, schemas, errors, SLAs, and compatibility.

Keep specs, contracts, and code distinct. Describe behavior readers decide on or rely on, leaving
internal mechanics to code and tests unless readers must account for them. Put each fact in its
owning topic and link from other documents rather than copying.

Update documents when a change alters what readers must understand, decide, or rely on; internal
implementation changes alone need no prose updates. Replace superseded descriptions rather than
appending task history, distinguish planned from available behavior where relevant, and back claims
about validation or measured behavior with evidence.
