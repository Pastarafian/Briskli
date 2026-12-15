#!/usr/bin/env python3
"""
Briskli 2.0 On-Demand Python AI Censoring & AgentMagick Branding Worker.
Communicates over stdio using newline-delimited JSON-RPC so zero GPU/VRAM
is consumed until invoked, and releases everything cleanly on shutdown.
"""
import json
import sys
import traceback


def dispatch(method: str, params: dict) -> dict:
    if method == "ping":
        return {"ok": True, "worker": "briskli-py-worker", "protocol": 1}

    if method == "auto_censor":
        import censor_engine

        return censor_engine.auto_censor(
            image_data_url=params.get("imageDataUrl", ""),
            mode=params.get("mode", "solid"),
            sensitivity=params.get("sensitivity", "standard"),
        )

    if method == "point_censor":
        import censor_engine

        return censor_engine.point_censor(
            image_data_url=params.get("imageDataUrl", ""),
            x=int(params.get("x", 0)),
            y=int(params.get("y", 0)),
            mode=params.get("mode", "solid"),
        )

    if method == "slm_command":
        import slm_cli

        return slm_cli.run_slm_command(
            command=params.get("command", ""),
            config=params.get("config") or {},
            use_local_slm=bool(params.get("useLocalSlm", False)),
            endpoint=params.get("endpoint") or "",
        )

    if method == "branding_compile":
        import branding_engine

        return branding_engine.compile_trademark_dossier(
            project_root=params.get("projectRoot", "."),
            brand_dir=params.get("brandDir", "branding"),
            output_dir=params.get("outputDir", ""),
            config=params.get("config") or {},
        )

    if method == "shutdown":
        return {"ok": True, "shuttingDown": True}

    raise ValueError(f"Unknown worker method: {method}")


def main() -> None:
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            method = str(req.get("method", ""))
            params = req.get("params") or {}
            result = dispatch(method, params)
            sys.stdout.write(json.dumps({"id": req_id, "result": result}) + "\n")
            sys.stdout.flush()
            if method == "shutdown":
                break
        except Exception as exc:
            err_msg = f"{exc}"
            sys.stderr.write(traceback.format_exc() + "\n")
            sys.stderr.flush()
            sys.stdout.write(json.dumps({"id": req_id, "error": err_msg}) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
