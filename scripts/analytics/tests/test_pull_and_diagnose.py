#!/usr/bin/env python3
"""Unit tests for scripts/analytics/pull_and_diagnose.py (pure stdlib unittest)."""

from __future__ import annotations

from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

ANALYTICS_DIR = Path(__file__).resolve().parents[1]
if str(ANALYTICS_DIR) not in sys.path:
    sys.path.insert(0, str(ANALYTICS_DIR))

import pull_and_diagnose  # noqa: E402


def sample_raw_payload(days: int = 14) -> dict:
    return {
        "meta": {
            "exportedAt": "2026-12-28T12:00:00Z",
            "buildVersion": "test-sha",
            "window": {
                "from": "2026-12-14T12:00:00Z",
                "to": "2026-12-28T12:00:00Z",
                "days": days,
            },
            "includeDebug": False,
            "counts": {
                "journeyEvents": 2,
                "journeyEventsDebugExcluded": 0,
                "intakeEvents": 0,
                "assistantRuns": 0,
                "clues": 0,
                "searchMisses": 0,
                "feedbacks": 0,
                "likes": 0,
            },
        },
        "journeyEvents": [
            {
                "id": "je-1",
                "eventId": "ev-1",
                "at": "2026-12-28T10:00:00Z",
                "receivedAt": "2026-12-28T10:00:00Z",
                "event": "nav",
                "props": {"visitId": "visit-000001", "clientTs": 1798452000000, "path": "/"},
            },
            {
                "id": "je-2",
                "eventId": "ev-2",
                "at": "2026-12-28T10:00:02Z",
                "receivedAt": "2026-12-28T10:00:02Z",
                "event": "vis",
                "props": {
                    "visitId": "visit-000001",
                    "clientTs": 1798452002000,
                    "path": "/",
                    "state": "hidden",
                },
            },
        ],
        "intakeEvents": [],
        "assistantRuns": [],
        "clues": [],
        "searchMisses": [],
        "feedbacks": [],
        "likes": [],
    }


def sample_metrics_payload() -> dict:
    return {
        "schema_version": 1,
        "audit": {
            "counts_match": True,
            "mismatches": [],
            "ask_send_client": 0,
            "intake_server_attempts": 0,
            "intake_server_terminal": 0,
            "intake_client_aborts": 0,
            "vis_hidden_missing_rate": 0.0,
            "warnings": [],
        },
        "summary": {
            "total_sessions": 1,
            "probe_sessions": 0,
            "exit_counts": {
                "converted": 0,
                "good_exit": 0,
                "casual_exit": 1,
                "friction_exit": 0,
            },
            "rates": {
                "friction_exit": {
                    "k": 0,
                    "n": 1,
                    "rate": 0.0,
                    "ci_low": 0.0,
                    "ci_high": 0.7935,
                    "insufficient_sample": True,
                },
                "good_or_converted": {
                    "k": 0,
                    "n": 1,
                    "rate": 0.0,
                    "ci_low": 0.0,
                    "ci_high": 0.7935,
                    "insufficient_sample": True,
                },
            },
            "active_dwell_ms": {"mean": 2000.0, "median": 2000.0, "p90": 2000.0},
        },
        "split_half": {
            "seed": 42,
            "stability": "unstable",
            "top1_half_a": None,
            "top1_half_b": None,
        },
    }


def write_stub_diagnose_script(path: Path, record_file: Path) -> None:
    script = f"""#!/usr/bin/env python3
import argparse, json
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument('--input', required=True)
p.add_argument('--out-dir', required=True)
p.add_argument('--jsonl-dir')
p.add_argument('--api-log')
p.add_argument('--seed', type=int, default=42)
args = p.parse_args()

out_dir = Path(args.out_dir)
out_dir.mkdir(parents=True, exist_ok=True)
if args.jsonl_dir:
    jdir = Path(args.jsonl_dir)
    jdir.mkdir(parents=True, exist_ok=True)
    (jdir / 'sessions.jsonl').write_text('{{"visit_id":"visit-000001"}}\\n', encoding='utf-8')

(out_dir / 'metrics.json').write_text({json.dumps(json.dumps(sample_metrics_payload()))}, encoding='utf-8')
(out_dir / 'friction_replays.json').write_text('[]\\n', encoding='utf-8')
Path({json.dumps(str(record_file))}).write_text(json.dumps({{
    'input': args.input,
    'out_dir': args.out_dir,
    'jsonl_dir': args.jsonl_dir,
    'api_log': args.api_log,
    'seed': args.seed,
}}), encoding='utf-8')
"""
    path.write_text(script, encoding="utf-8")


class PullAndDiagnoseTests(unittest.TestCase):
    def test_arg_validation_rejects_invalid_inputs(self) -> None:
        invalid_cases = [
            ["--days", "0"],
            ["--days", "91"],
            ["--days", "7", "--from", "2026-12-01T00:00:00Z"],
            ["--to", "2026-12-10T00:00:00Z"],
            ["--from", "not-a-date", "--to", "2026-12-10T00:00:00Z"],
            ["--from", "2026-12-20T00:00:00Z", "--to", "2026-12-10T00:00:00Z"],
            ["--from", "2026-01-01T00:00:00Z", "--to", "2026-06-01T00:00:00Z"],
            ["--url", "ftp://example.com"],
            ["--ssh-host", "-oProxyCommand=evil"],
            ["--ssh-host", "bad host"],
        ]
        for argv in invalid_cases:
            with self.subTest(argv=argv):
                buf = io.StringIO()
                with redirect_stderr(buf):
                    with self.assertRaises(SystemExit) as ctx:
                        pull_and_diagnose.parse_args(argv)
                self.assertNotEqual(ctx.exception.code, 0)

    def test_http_mode_with_env_token_and_secrecy(self) -> None:
        secret_token = "super-secret-admin-token-xyz-987"
        captured_requests: list[dict] = []
        raw_payload = sample_raw_payload(days=7)

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                captured_requests.append(
                    {
                        "path": self.path,
                        "token": self.headers.get("x-admin-token"),
                        "accept": self.headers.get("accept"),
                    }
                )
                if self.headers.get("x-admin-token") != secret_token:
                    self.send_response(401)
                    self.end_headers()
                    self.wfile.write(b'{"code":"admin-auth-required"}')
                    return
                body = json.dumps(raw_payload).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format: str, *args) -> None:  # noqa: A002
                return

        server = HTTPServer(("127.0.0.1", 0), Handler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        try:
            with tempfile.TemporaryDirectory() as tmpdir:
                tmp = Path(tmpdir)
                out_dir = tmp / "run-http"
                stub_diag = tmp / "stub_diagnose.py"
                record_file = tmp / "diag_args.json"
                write_stub_diagnose_script(stub_diag, record_file)

                stdout_buf = io.StringIO()
                stderr_buf = io.StringIO()
                with mock.patch.dict(os.environ, {"WALKER_ADMIN_TOKEN": secret_token}):
                    with redirect_stdout(stdout_buf), redirect_stderr(stderr_buf):
                        rc = pull_and_diagnose.main(
                            [
                                "--url",
                                f"http://127.0.0.1:{port}",
                                "--days",
                                "7",
                                "--include-debug",
                                "--out-dir",
                                str(out_dir),
                                "--seed",
                                "123",
                                "--diagnose-script",
                                str(stub_diag),
                            ]
                        )

                self.assertEqual(rc, 0, stderr_buf.getvalue())
                self.assertEqual(len(captured_requests), 1)
                self.assertEqual(
                    captured_requests[0]["path"],
                    "/ops/analytics/raw?days=7&includeDebug=1",
                )
                self.assertEqual(captured_requests[0]["token"], secret_token)

                # Token must never leak into stdout, stderr, or generated artifacts
                out_text = stdout_buf.getvalue()
                err_text = stderr_buf.getvalue()
                self.assertNotIn(secret_token, out_text)
                self.assertNotIn(secret_token, err_text)
                self.assertIn("raw.json", out_text)
                self.assertIn("metrics.json", out_text)
                self.assertIn("friction_replays.json", out_text)

                self.assertTrue((out_dir / "raw.json").is_file())
                self.assertTrue((out_dir / "metrics.json").is_file())
                self.assertTrue((out_dir / "friction_replays.json").is_file())
                self.assertTrue((out_dir / "jsonl" / "sessions.jsonl").is_file())

                diag_args = json.loads(record_file.read_text(encoding="utf-8"))
                self.assertEqual(diag_args["seed"], 123)
                self.assertEqual(Path(diag_args["jsonl_dir"]).resolve(), (out_dir / "jsonl").resolve())
                self.assertIsNone(diag_args["api_log"])
        finally:
            server.shutdown()
            server.server_close()

    def test_http_error_redacts_token(self) -> None:
        secret_token = "tok-leak-check-0001"

        class ErrorHandler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                body = f'{{"code":"unauthorized","echo":"{secret_token}"}}'.encode("utf-8")
                self.send_response(401)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format: str, *args) -> None:  # noqa: A002
                return

        server = HTTPServer(("127.0.0.1", 0), ErrorHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as tmpdir:
                stderr_buf = io.StringIO()
                with redirect_stderr(stderr_buf):
                    rc = pull_and_diagnose.main(
                        [
                            "--url",
                            f"http://127.0.0.1:{port}",
                            "--token",
                            secret_token,
                            "--out-dir",
                            str(Path(tmpdir) / "run-err"),
                        ]
                    )
                self.assertEqual(rc, 1)
                self.assertNotIn(secret_token, stderr_buf.getvalue())
                self.assertIn("[REDACTED]", stderr_buf.getvalue())
        finally:
            server.shutdown()
            server.server_close()

    def test_ssh_mode_command_and_api_log_extraction(self) -> None:
        raw_payload = sample_raw_payload(days=14)
        api_log_line = json.dumps(
            {
                "level": "info",
                "msg": "http_request",
                "requestId": "req-1",
                "method": "POST",
                "route": "/intake/stream",
                "status": 200,
                "ms": 450,
                "interrupted": True,
            }
        )
        fake_ssh_stdout = "\n".join(
            [
                pull_and_diagnose.RAW_BEGIN_MARKER,
                json.dumps(raw_payload),
                pull_and_diagnose.RAW_END_MARKER,
                f"{pull_and_diagnose.API_LOG_STATUS_PREFIX}present",
                pull_and_diagnose.API_LOG_BEGIN_MARKER,
                api_log_line,
                pull_and_diagnose.API_LOG_END_MARKER,
            ]
        )

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            out_dir = tmp / "run-ssh"
            stub_diag = tmp / "stub_diagnose.py"
            record_file = tmp / "diag_args.json"
            write_stub_diagnose_script(stub_diag, record_file)

            calls: list[dict] = []
            real_subprocess_run = subprocess.run

            def fake_run(cmd, *args, **kwargs):
                if cmd and cmd[0] == "ssh":
                    calls.append({"cmd": cmd, "kwargs": kwargs})
                    return subprocess.CompletedProcess(
                        args=cmd, returncode=0, stdout=fake_ssh_stdout, stderr=""
                    )
                return real_subprocess_run(cmd, *args, **kwargs)

            stdout_buf = io.StringIO()
            with mock.patch.object(pull_and_diagnose.subprocess, "run", side_effect=fake_run):
                with redirect_stdout(stdout_buf):
                    rc = pull_and_diagnose.main(
                        [
                            "--days",
                            "14",
                            "--include-debug",
                            "--out-dir",
                            str(out_dir),
                            "--diagnose-script",
                            str(stub_diag),
                        ]
                    )

            self.assertEqual(rc, 0)
            self.assertEqual(len(calls), 1)
            ssh_cmd = calls[0]["cmd"]
            self.assertEqual(
                ssh_cmd,
                [
                    "ssh",
                    "walker-tencent-via-sv",
                    "powershell",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "-",
                ],
            )
            ps_input = calls[0]["kwargs"]["input"]
            self.assertIn(r"C:\Walker\app\apps\api\.env", ps_input)
            self.assertIn("http://127.0.0.1:8788/ops/analytics/raw?$Query", ps_input)
            self.assertIn("'days=14&includeDebug=1'", ps_input)
            self.assertIn(r"C:\Walker\logs\api.log", ps_input)

            self.assertTrue((out_dir / "raw.json").is_file())
            self.assertTrue((out_dir / "api_window.log").is_file())
            self.assertIn("/intake/stream", (out_dir / "api_window.log").read_text(encoding="utf-8"))

            diag_args = json.loads(record_file.read_text(encoding="utf-8"))
            self.assertEqual(Path(diag_args["api_log"]).resolve(), (out_dir / "api_window.log").resolve())

    def test_ssh_mode_missing_api_log_fallback(self) -> None:
        raw_payload = sample_raw_payload(days=7)
        fake_ssh_stdout = "\n".join(
            [
                pull_and_diagnose.RAW_BEGIN_MARKER,
                json.dumps(raw_payload),
                pull_and_diagnose.RAW_END_MARKER,
                f"{pull_and_diagnose.API_LOG_STATUS_PREFIX}missing",
                pull_and_diagnose.API_LOG_BEGIN_MARKER,
                pull_and_diagnose.API_LOG_END_MARKER,
            ]
        )

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            out_dir = tmp / "run-ssh-nolog"
            stub_diag = tmp / "stub_diagnose.py"
            record_file = tmp / "diag_args.json"
            write_stub_diagnose_script(stub_diag, record_file)

            real_subprocess_run = subprocess.run

            def fake_run(cmd, *args, **kwargs):
                if cmd and cmd[0] == "ssh":
                    return subprocess.CompletedProcess(
                        args=cmd, returncode=0, stdout=fake_ssh_stdout, stderr=""
                    )
                return real_subprocess_run(cmd, *args, **kwargs)

            stdout_buf = io.StringIO()
            with mock.patch.object(pull_and_diagnose.subprocess, "run", side_effect=fake_run):
                with redirect_stdout(stdout_buf):
                    rc = pull_and_diagnose.main(
                        [
                            "--ssh-host",
                            "custom-box",
                            "--from",
                            "2026-12-20T00:00:00Z",
                            "--to",
                            "2026-12-27T00:00:00Z",
                            "--out-dir",
                            str(out_dir),
                            "--diagnose-script",
                            str(stub_diag),
                        ]
                    )

            self.assertEqual(rc, 0)
            self.assertFalse((out_dir / "api_window.log").exists())
            diag_args = json.loads(record_file.read_text(encoding="utf-8"))
            self.assertIsNone(diag_args["api_log"])
            self.assertIn("ssh:custom-box", stdout_buf.getvalue())

    def test_default_out_dir_and_from_to_query(self) -> None:
        opts = pull_and_diagnose.parse_args(
            ["--from", "2026-12-01T00:00:00Z", "--to", "2026-12-10T12:30:00Z"]
        )
        self.assertEqual(opts.mode, "ssh")
        self.assertIsNone(opts.days)
        self.assertTrue(
            str(opts.out_dir).startswith(str(pull_and_diagnose.DEFAULT_RUNS_ROOT.resolve()))
        )
        qs = pull_and_diagnose.build_query_string(
            days=opts.days,
            window_from=opts.window_from,
            window_to=opts.window_to,
            include_debug=False,
        )
        self.assertEqual(qs, "from=2026-12-01T00%3A00%3A00Z&to=2026-12-10T12%3A30%3A00Z")

    def test_diagnose_nonzero_exit_propagates_as_failure(self) -> None:
        raw_payload = sample_raw_payload(days=7)
        fake_ssh_stdout = "\n".join(
            [
                pull_and_diagnose.RAW_BEGIN_MARKER,
                json.dumps(raw_payload),
                pull_and_diagnose.RAW_END_MARKER,
                f"{pull_and_diagnose.API_LOG_STATUS_PREFIX}skipped",
            ]
        )
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            bad_diag = tmp / "bad_diagnose.py"
            bad_diag.write_text("import sys; sys.stderr.write('boom'); sys.exit(2)\n", encoding="utf-8")
            out_dir = tmp / "run-fail-diag"
            real_subprocess_run = subprocess.run

            def fake_run(cmd, *args, **kwargs):
                if cmd and cmd[0] == "ssh":
                    return subprocess.CompletedProcess(
                        args=cmd, returncode=0, stdout=fake_ssh_stdout, stderr=""
                    )
                return real_subprocess_run(cmd, *args, **kwargs)

            stderr_buf = io.StringIO()
            with mock.patch.object(pull_and_diagnose.subprocess, "run", side_effect=fake_run):
                with redirect_stderr(stderr_buf):
                    rc = pull_and_diagnose.main(
                        [
                            "--no-api-log",
                            "--out-dir",
                            str(out_dir),
                            "--diagnose-script",
                            str(bad_diag),
                        ]
                    )
            self.assertEqual(rc, 1)
            self.assertIn("diagnose.py failed", stderr_buf.getvalue())

    def test_real_diagnose_integration_when_present(self) -> None:
        real_diagnose = ANALYTICS_DIR / "diagnose.py"
        if not real_diagnose.is_file():
            self.skipTest("scripts/analytics/diagnose.py not yet present")

        raw_payload = sample_raw_payload(days=14)
        fake_ssh_stdout = "\n".join(
            [
                pull_and_diagnose.RAW_BEGIN_MARKER,
                json.dumps(raw_payload),
                pull_and_diagnose.RAW_END_MARKER,
                f"{pull_and_diagnose.API_LOG_STATUS_PREFIX}skipped",
            ]
        )
        with tempfile.TemporaryDirectory() as tmpdir:
            out_dir = Path(tmpdir) / "run-real-diag"
            real_subprocess_run = subprocess.run

            def fake_run(cmd, *args, **kwargs):
                if cmd and cmd[0] == "ssh":
                    return subprocess.CompletedProcess(
                        args=cmd, returncode=0, stdout=fake_ssh_stdout, stderr=""
                    )
                return real_subprocess_run(cmd, *args, **kwargs)

            stdout_buf = io.StringIO()
            with mock.patch.object(pull_and_diagnose.subprocess, "run", side_effect=fake_run):
                with redirect_stdout(stdout_buf):
                    rc = pull_and_diagnose.main(
                        ["--no-api-log", "--out-dir", str(out_dir)]
                    )
            self.assertEqual(rc, 0)
            self.assertTrue((out_dir / "metrics.json").is_file())
            self.assertTrue((out_dir / "friction_replays.json").is_file())
            self.assertTrue((out_dir / "jsonl" / "sessions.jsonl").is_file())


if __name__ == "__main__":
    unittest.main()
