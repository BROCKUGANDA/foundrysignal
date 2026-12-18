# Runbook: AI failure

The analyst returns an answer that is wrong, uncited, unsafe, or appears to
ignore "insufficient evidence".

## Classify

- **Grounded but wrong** — cites real evidence and misreads it.
- **Ungrounded** — asserts something with no evidence anchor (the serious one).
- **Unsafe** — follows instructions found inside fetched content instead of
  treating it as data.
- **Unavailable** — provider error, timeout, quota.

## Contain

1. If the output is already visible to a user, mark it suspect: do not rely on
   it in a gate, trade or billing decision. The platform never executes an
   action from model text alone.
2. If prompt-injection is suspected, preserve the exact source content (it is
   stored as content-hashed evidence) and the input that triggered it.
3. Disable or degrade the feature if the fault repeats. An honest
   "insufficient evidence" is always preferable to a confident guess.

## Investigate

- The evidence anchors in the output: do they exist in the database for this
  venture/tenant? Citation validation should have rejected unknown ones.
- The retrieved passages: is the injection filter stripping obvious markers, and
  is tenant-scoped retrieval returning only this workspace's evidence?
- The model/provider and prompt version used for that run.

## Recover

- Re-run the report once the cause is known. Do not "patch" the stored output
  by hand; a corrected report is a new, auditable run.
- Add the failing input to the tests that cover citation validation and
  injection handling.

## Do not

- Do not paste private venture data into an external chat to debug it.
- Do not treat a re-generated answer as confirmation of the first one.
