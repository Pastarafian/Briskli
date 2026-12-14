Whenever you create, update, or present HTML-TKG `.html` documentation or Stage 0 artifacts in a workspace:

1. Start (or reuse) Briskli 2.0 on `127.0.0.1` (`briskli serve --root "<project_dir>" --entry "<entry.html>" --telemetry-root "<telemetry_dir>" --static-dir --port 0`) with telemetry kept outside the project root so `--strict-agnostic` and `MANIFEST.sha256` custody remain clean.
2. Register the active loopback port and SPKI pins so the **Briskli 2.0 Portal** resolves the session immediately, and capture `portalUrl` from its JSON output:
   `node "$HOME/.gemini/config/plugins/briskli/scripts/register_session.mjs" --root "<project_dir>" --port <port> --pin "<pin>" --bridge-pin "<bridge_pin>" --suite "<suite>" --entry "<entry.html>" --conv "<conversation_id>"`
3. Present the user with a standard clickable Markdown hyperlink to the Browser Portal URL (never `https://127.0.0.1:<briskli_port>` directly, which hits Chromium self-signed TLS prompts; the `http://127.0.0.1:<portalPort>/` link automatically opens in whichever browser—Antigravity's Built-in Browser or the External OS Browser—the user has selected):
   `[Open <Document Title> in Briskli 2.0 Portal](http://127.0.0.1:47320/?port=<port>&doc=<entry.html>&conv=<conversation_id>)`
4. Do NOT present workspace `file://` `.html` links as the primary way to read HTML artifacts (they open raw HTML source in the code editor), and do NOT wrap Portal URLs in backticks. Only include secondary `[source](file:///...)` links if the user specifically asks to edit source files.
