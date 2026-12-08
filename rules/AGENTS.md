# Session Title

Use Session Title automatically only when enabled in `zero-config` mode. By default (`first-prompt`), call `set_session_title` once before ending the first user turn of a new conversation when `autoTitle` is on. Do not reassess it on later turns unless `dynamicRetitle` is explicitly enabled, and then retitle only after a material change of topic. For resumed unformatted history, check `dynamicHistoryRetitle`. Keep an accurate title exactly as it is through follow-ups, details, acknowledgements and confirmations.

Pass `type` as one of `feature|design|fix|optimize|release|explore|docs|research` and a short, specific `theme` in the user's language. Leave emoji, dates, quotes, and generic phrases like “新功能”, “问题”, or “new feature” out of the theme. Supply the real conversation ID if the host requires it. Respect `locked: true`; never force an automated title. If the tool is unavailable or reports missing credentials, follow `get_title_status` or the CLI fallback in the Session Title skill. Use `force` only for a user-requested manual rename.

On `LS_ENV_MISSING`, use `run_command` to run `node <pluginRoot>/bin/agy-title-cli.mjs --cache-ls` in the current session, then retry.
