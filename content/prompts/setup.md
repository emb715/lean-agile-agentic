# setup <pillar>

{{header}}

Base rules: {{base_url}}
Guide digest: {{llms_url}}

Follow the base rules first, then check the pillar so you start from evidence.

1. Look for an existing equivalent first (another tool, an existing script or config). Reuse it instead of adding a second one.
2. Propose the smallest change that moves the pillar's signals to CONFIGURED: the files, and the diff in outline.
3. Stop and wait for the user's approval. Write nothing before it.
4. After approval, make the change on a new branch.
5. Run the positive test, then the pillar's negative test as the base rules allow.
6. Report a decision card. Mark VERIFIED only what an observed test proved, and leave the rest CONFIGURED or UNKNOWN.
