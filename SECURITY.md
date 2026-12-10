# Security Policy

## Supported Versions

| Version | Security updates |
| --- | --- |
| `0.4.x` | Supported |
| `0.3.x` | Supported |
| `< 0.3.0` | Upgrade to a supported release |

## Reporting a Vulnerability

Use GitHub Private Vulnerability Reporting. Open the repository's [Security Advisories](https://github.com/Daytimeflow/agy-session-title/security/advisories) page and select **Report a vulnerability** to start a private report. If the button is unavailable, ask the maintainer for a private contact method in an issue that contains no vulnerability details.

Include the affected plugin version, OS, impact, and reproduction steps using synthetic data. Do not post real credentials or attach `ls_bridge.json` or `secrets.json` in a public issue.

## Local Permission Boundaries

- The hooks and MCP server run with the permissions of the OS user running Antigravity. The plugin reads local conversation data accessible to that user, opens the conversation summaries database read-only, and writes its own settings and title history in the plugin data directory.
- Title changes require an authenticated connection to the Antigravity language server. The adapter accepts HTTPS and loopback HTTP. Cached language-server credentials in `ls_bridge.json` expire after at most seven days.
- The plugin stores `ls_bridge.json` and `secrets.json` with file mode `0600` on macOS/Linux. On Windows, these files inherit the plugin data directory ACL. Saved model API keys are scoped to their configured endpoint.
- The default mode uses the current Antigravity assistant. When background generation or model-assisted preview is selected, relevant conversation excerpts go to the selected model through its CLI or API.
