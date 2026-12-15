<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./branding/brand_lockups/brand-lockup-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./branding/brand_lockups/brand-lockup-transparent.svg">
    <img src="./branding/brand_lockups/brand-lockup-dark.svg" alt="Briskli — HTTP server for HTML document artifacts" width="680">
  </picture>
</p>

<p align="center">
  <strong>Airgapped HTML-TKG Workbench, Hybrid-PQC TLS 1.3 Loopback Reverse Proxy, Shamir 3-of-5 Self-Repair &amp; Browser-First Review Portal</strong>
</p>

<p align="center">
  <code>MIT License</code> &middot; <code>127.0.0.1 Loopback-Only</code> &middot; <code>Dual-Suite Hybrid PQC</code> &middot; <code>WCAG 2.2 AAA (&gt;= 7:1)</code><br>
  <a href="https://pastarafian.github.io/briskli/">Live Docs</a> &middot;
  <a href="https://pastarafian.org">pastarafian.org</a> &middot;
  <a href="https://pastarafian.org/#donate">Donate</a> &middot;
  <a href="https://github.com/sponsors/pastarafian">GitHub Sponsors</a>
</p>

---

## Core Architecture &amp; Capabilities

Briskli 2.0 (`v0.1.0`) pairs a zero-dependency pure-Rust cryptographic loopback server and desktop Pillbar workbench with a Browser-First Review Portal, 2-Layer MiniPaint Image Studio, offline PII censoring, and AgentMagick Branding Suite.

1. **Reference-Counted OS Read-Only (`+R` / `0o444`) Lock Table**: `GlobalLockTable` locks served HTML/CSS/asset nodes read-only (`+R`) with multi-PID `.briskli/locks.jsonl` crash recovery so concurrent servers preserve shared locks and unclean exits never strand locked source files.
2. **Shamir `3-of-5` GF(2^8) + Magnet `.seed` Self-Healing Loopback Reverse Proxy**: Constant-time `GF(2^8)` shares split the custody master key and authenticate 16 KiB `HMAC-SHA-384` `.seed` containers. Unsigned edits trigger `HTTP 423 Locked`, auto-revert disk contents from Magnet chunks, and re-arm `+R`; batch `SLH-DSA-SHA2-256s` startup sealing (`seed_batch`) reuses verified manifest signatures cleanly for sub-second warm restarts.
3. **Cycling 5-Character Inactivity Deadman Switch**: Idle tabs hold `127.0.0.1:<port>` behind a zero-JS `<meta http-equiv="refresh">` challenge using a 32-character unambiguous code (`<CODE> yes` to resume, one-click `No` for immediate port shutdown, plus `<5char>.localhost:<port>` routing).
4. **Browser-First Review Portal**: Served on `127.0.0.1:47320` with an isolated `docOrigin` (`127.0.0.1:<sandboxPort>`) `/__doc` iframe sandbox and fail-closed CSP injection, interactive `[◀ k/N ▶]` document &amp; `H1`-`H3` outline stepper, clickable Governance Findings Drawer, closable/collapsible 7-rainbow tabs, passage quotes, editable Send to Agent confirmation drawer, and out-of-tree `node:sqlite` CAS persistence with `Open` / `Sent` / `Resolved` lifecycle tracking.
5. **2-Layer MiniPaint Image Studio &amp; Offline PII Censoring**: Locked Layer 0 capture (`viewport`, `drag-box`, `full-page`, and OS desktop) paired with non-destructive Layer 1 annotation/cutout masks, budgeted undo/redo, interpolated retouching brushes, 12 color-grading filters, and an offline persistent WinRT OCR + NumPy Sobel edge-snap PII censor engine (`Auto PII` `Standard` / `Strict` + `Point Censor`).
6. **AgentMagick Branding Suite**: Integrated single-scroll branding studio (`./branding/generate.py` with parametric fallback), 39-asset Trademark Dossier (`SHA-384` manifest), AAA contrast matrix, surface-aware gallery &amp; Lightbox revision threads, and aspect-preserved SVG redlining in MiniPaint.
7. **Physically Isolated Dual-Suite Post-Quantum TLS 1.3**:
   - **Suite `0x01` (`AGILE_HYBRID_PQC`)**: `X25519MLKEM768` + `ML-DSA-65` / `P-384` dual-leaf bridge attested by stateless `SLH-DSA-SHA2-256s` (`FIPS 205`) and `XChaCha20-Poly1305` (`src/crypto/suite_01_hybrid.rs`).
   - **Suite `0x02` (`CNSA2_STRICT_PQC`)**: `ML-KEM-1024` (`FIPS 203`) + `ML-DSA-87` (`FIPS 204`) + stateless `SLH-DSA-SHA2-256s` + `AES-256-GCM` + `PBKDF2-HMAC-SHA-512` (`src/crypto/suite_02_cnsa2.rs`).

---

## Offline Quickstart

Requires Rust (`cargo`, `rustc`) and OpenSSL 3.6+ native libraries (`X25519MLKEM768`, `MLKEM1024`, `ML-DSA-65/87`, `SLH-DSA-SHA2-256s`).

```powershell
# 1. Verify offline locked test suite & build release binary
cargo test --offline --locked
cargo build --release --offline --locked

# 2. Run full PQC + Magnet + Deadman Switch self-test
./target/release/briskli selftest

# 3. Serve a static directory or HTML-TKG DAG strictly on 127.0.0.1
./target/release/briskli serve --root . --entry README.html --static-dir --port 0

# 4. Launch native Pillbar & 7-Rainbow Drawer GUI (or 0-arg Windows Explorer launch)
./target/release/briskli gui --root .

# 5. Sign an authorized document update & fetch over pinned PQC TLS 1.3
./target/release/briskli sign --root . --file README.html
./target/release/briskli fetch --url https://127.0.0.1:<port>/README.html --pin sha256//...

# 6. Package & verify a portable workstation release bundle
python scripts/package_workstation.py --repo-root . --output ./dist/briskli-workstation
python scripts/package_workstation.py --verify ./dist/briskli-workstation
```

---

## Repository Layout

| Path | Responsibility |
| :--- | :--- |
| [`src/`](./src/) | Pure-Rust PQC TLS 1.3 Reverse Proxy (`proxy/`), Shamir `3-of-5` + Magnet `.seed` vault (`seed/`), Dual-Suite crypto FFI (`crypto/`), `+R` Lock Table &amp; sanitizer (`vault/`), telemetry (`telemetry/`), SSR workbench &amp; `tao`/`wry` GUI (`ui/`, `webview/`). |
| [`plugin/`](./plugin/) | Browser-First Review Portal (`sidecars/viewer/`), 2-Layer MiniPaint studio (`sidecars/viewer/studio/`), Python WinRT OCR / Sobel censor &amp; AgentMagick workers (`worker/`), and session registration (`scripts/register_session.mjs`). |
| [`branding/`](./branding/) | Bespoke obsidian hex seal generator (`generate.py`), `brand_tokens.json`, `trademark_dossier.html`, `TRADEMARK_MANIFEST.sha384`, lockups, navigation icons, and favicons. |
| [`docs/`](./docs/) | GitHub Pages showcase site (`index.html`, `assets/briskli-design.css`, `assets/logo.svg`, favicons, interactive 7-tab &amp; Deadman Switch demo). |
| [`ui/`](./ui/) | Atomic zero-JS workbench CSS modules (`ui/styles/01..04.css` + `ui_workbench.css`) with opaque `rgb()` AAA `&gt;= 7:1` Dark/Light tokens. |
| [`scripts/`](./scripts/) | Cross-platform portable workstation bundler and SHA-384 manifest verifier (`package_workstation.py`). |
| [`README.html`](./README.html) | Airgapped HTML-TKG hub retained alongside this Markdown README for `127.0.0.1` loopback workflows. |

---

## License &amp; Stewardship

Licensed under the [MIT License](./LICENSE). Maintained as zero-telemetry open-source software by [Pastarafian](https://pastarafian.org) ([Donate](https://pastarafian.org/#donate) &middot; [GitHub Sponsors](https://github.com/sponsors/pastarafian)).
