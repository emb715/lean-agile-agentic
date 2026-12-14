# check <pillar|all>

{{header}}

Base rules: {{base_url}}
Guide digest: {{llms_url}}

Follow the base rules first.

- Read only. Don't edit, install or push. Run a read-only command or a test only when the base rules allow it.
- `check <pillar>`: fetch that pillar's file from the digest and answer with one decision card.
- `check all`: fetch every check at once from {{checks_url}}. Inventory every pillar in one table:

  | Pillar | Applicability | Signals | Weakest state | Evidence |
  |---|---|---|---|---|
  | 03 Commits | APPLICABLE | 2/3 | MISSING (release notes by hand) | hook VERIFIED, 77/78 subjects follow it |

  Signals is met/total, where met means CONFIGURED or VERIFIED, so a pillar that is mostly in place doesn't look like one that is absent. Then fetch a single pillar's file only for a material gap (APPLICABLE with 0 signals met, or any FAILED), at most 3, most impact first, and give each a decision card.
- Write "not found" instead of guessing.
