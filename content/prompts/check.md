# check <pillar|all>

{{header}}

Base rules: {{base_url}}
Guide digest: {{llms_url}}

Follow the base rules first.

- Read only. Don't edit, install or push. Run a read-only command or a test only when the base rules allow it.
- `check <pillar>`: fetch that pillar's file from the digest and answer with one decision card.
- `check all`: fetch every check at once from {{checks_url}}. Inventory every pillar in one table: pillar, applicability, the weakest signal's state, one line of evidence. Then fetch a single pillar's file only for a material gap (APPLICABLE and MISSING or FAILED), at most 3, most impact first, and give each a decision card.
- Write "not found" instead of guessing.
