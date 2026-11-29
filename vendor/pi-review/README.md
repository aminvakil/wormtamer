# Upstream review prompts

Source: [earendil-works/pi-review](https://github.com/earendil-works/pi-review/blob/f1de050504936046c0f85b21fec0e0a93ef394eb/review.ts), commit `f1de050504936046c0f85b21fec0e0a93ef394eb`.

`rubric.txt` is the exact runtime string of `REVIEW_RUBRIC`; `base-branch.txt` is the exact runtime string of `BASE_BRANCH_PROMPT_WITH_MERGE_BASE`. Files intentionally have no added trailing newline. Neither prompt is customized. The interactive coding-agent extension itself is not loaded into Pi Durable.

The upstream MIT license is in [LICENSE](LICENSE). Review target placeholders are substituted at runtime. The upstream prompt-composition text and optional project-guidelines suffix are retained in `src/prompts.ts`.
