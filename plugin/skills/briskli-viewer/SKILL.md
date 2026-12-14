---
name: briskli-viewer
description: Launch Briskli 2.0 on 127.0.0.1, register the active session via register_session.mjs, and emit a clickable http://127.0.0.1:47320/ Portal link so HTML-TKG artifacts open automatically in whichever browser (Built-in or External) the user has selected.
---

# Briskli 2.0 Browser-First Portal Workflow

Use this skill whenever an HTML-TKG document or Stage 0 brief needs to be presented cleanly to the user so clicking the link opens in **whichever browser (Antigravity Built-in Browser or External OS Browser) the user selected**, with zero self-signed TLS prompts and full HTML-TKG governance review tooling.

## Steps

1. **Serve via Briskli 2.0 (`127.0.0.1`):**
   Launch `briskli serve` as a background daemon with `--telemetry-root` outside the project repository and capture `port`, `pin`, `bridge_pin`, and `suite` from `BRISKLI_READY_JSON:`.
2. **Register the Active Session & Capture `portalUrl`:**
   ```powershell
   node "$env:USERPROFILE/.gemini/config/plugins/briskli/scripts/register_session.mjs" `
     --root "<project_dir>" `
     --port <port> `
     --pin "<pin>" `
     --bridge-pin "<bridge_pin>" `
     --suite "<suite>" `
     --entry "<entry.html>" `
     --conv "<conversation_id>"
   ```
   Read `portalUrl` from the printed JSON (e.g., `http://127.0.0.1:47320/?port=<port>&doc=<entry.html>&conv=<conversation_id>`).
3. **Emit a Clickable Markdown Hyperlink to `portalUrl`:**
   Never wrap the URL in backticks and never emit `file://` as the primary viewer link. Present:
   ```markdown
   [Open <Title> in Briskli 2.0 Portal](http://127.0.0.1:47320/?port=<port>&doc=<entry.html>&conv=<conversation_id>)
   ```
   Inside the opened Browser Portal (`127.0.0.1:47320`), the user gets the clean documentation bar, rainbow knowledge-graph tabs, live `rgb(R, G, B)` swatch readouts inside color tokens, passage quoting & comments, Brief Placeholders, and 1-click **Send Now** / **Sign-Off** back to the conversation.
