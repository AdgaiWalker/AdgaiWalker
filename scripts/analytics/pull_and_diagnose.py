#!/usr/bin/env python3
"""Pull raw analytics from iwalk.pro (via SSH or direct HTTP) and run diagnose.py.

Pure Python 3 standard library only. Never prints or logs admin tokens.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


DEFAULT_SSH_HOST = "walker-tencent-via-sv"
DEFAULT_DAYS = 14
MIN_DAYS = 1
MAX_DAYS = 90
DEFAULT_SEED = 42
DEFAULT_RUNS_ROOT = Path.home() / "Desktop" / "personal-presence" / "analytics" / "runs"

RAW_BEGIN_MARKER = "__WALKER_RAW_JSON_BEGIN__"
RAW_END_MARKER = "__WALKER_RAW_JSON_END__"
API_LOG_STATUS_PREFIX = "__WALKER_API_LOG_STATUS__:"
API_LOG_BEGIN_MARKER = "__WALKER_API_LOG_BEGIN__"
API_LOG_END_MARKER = "__WALKER_API_LOG_END__"

SAFE_PS_PARAM_RE = re.compile(r"^[A-Za-z0-9=&_%:TZ.-]+$")
SAFE_SSH_HOST_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$")

# Fixed, pure-ASCII PowerShell 5.1+ body. Parameters are passed strictly via
# validated typed arguments to this script block; no user strings are interpolated.
FIXED_REMOTE_PS_BODY = r"""
param(
  [string]$Query,
  [string]$FromIso,
  [string]$ToIso,
  [int]$WithApiLog
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$envPath = 'C:\Walker\app\apps\api\.env'
if (-not (Test-Path -LiteralPath $envPath)) {
  [Console]::Error.WriteLine("Missing remote API env file: $envPath")
  exit 2
}

$adminToken = ''
foreach ($line in [System.IO.File]::ReadLines($envPath, [System.Text.Encoding]::UTF8)) {
  $trimmed = $line.Trim()
  if ([string]::IsNullOrWhiteSpace($trimmed) -or $trimmed.StartsWith('#')) {
    continue
  }
  if ($trimmed -match '^\s*WALKER_ADMIN_TOKEN\s*=\s*(.*)$') {
    $val = $Matches[1].Trim()
    if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
      if ($val.Length -ge 2) {
        $val = $val.Substring(1, $val.Length - 2)
      }
    }
    $adminToken = $val
    break
  }
}

$targetUrl = "http://127.0.0.1:8788/ops/analytics/raw?$Query"
$wc = New-Object System.Net.WebClient
$wc.Encoding = [System.Text.Encoding]::UTF8
$wc.Headers.Add('Accept', 'application/json')
if (-not [string]::IsNullOrWhiteSpace($adminToken)) {
  $wc.Headers.Add('x-admin-token', $adminToken)
}

try {
  $rawBody = $wc.DownloadString($targetUrl)
} catch [System.Net.WebException] {
  $statusCode = 0
  if ($_.Exception.Response -ne $null) {
    $statusCode = [int]$_.Exception.Response.StatusCode
  }
  [Console]::Error.WriteLine("Remote API request failed (HTTP $statusCode) for /ops/analytics/raw")
  exit 3
} finally {
  $wc.Dispose()
}

[Console]::Out.WriteLine('__WALKER_RAW_JSON_BEGIN__')
[Console]::Out.WriteLine($rawBody)
[Console]::Out.WriteLine('__WALKER_RAW_JSON_END__')

if ($WithApiLog -ne 1) {
  [Console]::Out.WriteLine('__WALKER_API_LOG_STATUS__:skipped')
  exit 0
}

$logPath = 'C:\Walker\logs\api.log'
if (-not (Test-Path -LiteralPath $logPath)) {
  [Console]::Out.WriteLine('__WALKER_API_LOG_STATUS__:missing')
  [Console]::Out.WriteLine('__WALKER_API_LOG_BEGIN__')
  [Console]::Out.WriteLine('__WALKER_API_LOG_END__')
  exit 0
}

[Console]::Out.WriteLine('__WALKER_API_LOG_STATUS__:present')
[Console]::Out.WriteLine('__WALKER_API_LOG_BEGIN__')

$fromBound = ([DateTimeOffset]::Parse($FromIso)).UtcDateTime.AddHours(-24)
$toBound = ([DateTimeOffset]::Parse($ToIso)).UtcDateTime.AddHours(24)
$sectionLines = New-Object System.Collections.Generic.List[string]
$sectionAfterWindow = $false
$maxLines = 50000
$emittedCount = 0

foreach ($logLine in [System.IO.File]::ReadLines($logPath, [System.Text.Encoding]::UTF8)) {
  if ($logLine -match '^==== api start (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})') {
    foreach ($prevLine in $sectionLines) {
      if ($emittedCount -ge $maxLines) { break }
      [Console]::Out.WriteLine($prevLine)
      $emittedCount++
    }
    $sectionLines.Clear()
    $startDt = [DateTime]::SpecifyKind([DateTime]::ParseExact($Matches[1], 'yyyy-MM-dd HH:mm:ss', [System.Globalization.CultureInfo]::InvariantCulture), [System.DateTimeKind]::Local).ToUniversalTime()
    $sectionAfterWindow = ($startDt -gt $toBound)
    continue
  }
  if ($logLine -match '^==== api exit \d+ at (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})') {
    $exitDt = [DateTime]::SpecifyKind([DateTime]::ParseExact($Matches[1], 'yyyy-MM-dd HH:mm:ss', [System.Globalization.CultureInfo]::InvariantCulture), [System.DateTimeKind]::Local).ToUniversalTime()
    if ($exitDt -lt $fromBound) {
      $sectionLines.Clear()
    }
    continue
  }
  if ($sectionAfterWindow) {
    continue
  }
  $t = $logLine.Trim()
  if (-not $t.StartsWith('{') -or ($t.IndexOf('"http_request"') -lt 0)) {
    continue
  }
  if ($sectionLines.Count -lt $maxLines) {
    $sectionLines.Add($t)
  }
}

foreach ($tailLine in $sectionLines) {
  if ($emittedCount -ge $maxLines) { break }
  [Console]::Out.WriteLine($tailLine)
  $emittedCount++
}

[Console]::Out.WriteLine('__WALKER_API_LOG_END__')
"""


@dataclass(frozen=True)
class PullOptions:
    mode: str  # "ssh" | "http"
    ssh_host: str
    url: str | None
    token: str | None
    days: int | None
    window_from: datetime
    window_to: datetime
    include_debug: bool
    with_api_log: bool
    local_api_log: Path | None
    out_dir: Path
    seed: int
    diagnose_script: Path


def redact_secret(text: str, secret: str | None) -> str:
    if not secret:
        return text
    return text.replace(secret, "[REDACTED]")


def parse_iso_utc(raw_value: str, label: str) -> datetime:
    value = raw_value.strip()
    if not value:
        raise ValueError(f"{label} must not be empty")
    normalized = value[:-1] + "+00:00" if value.endswith("Z") else value
    try:
        dt = datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise ValueError(f"Invalid ISO-8601 timestamp for {label}: {raw_value}") from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)
    return dt


def format_iso_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def build_query_string(
    *,
    days: int | None,
    window_from: datetime,
    window_to: datetime,
    include_debug: bool,
) -> str:
    params: list[tuple[str, str]] = []
    if days is not None:
        params.append(("days", str(days)))
    else:
        params.append(("from", format_iso_utc(window_from)))
        params.append(("to", format_iso_utc(window_to)))
    if include_debug:
        params.append(("includeDebug", "1"))
    return urllib.parse.urlencode(params)


def build_remote_ps_script(
    *,
    query_string: str,
    window_from: datetime,
    window_to: datetime,
    with_api_log: bool,
) -> str:
    from_iso = format_iso_utc(window_from)
    to_iso = format_iso_utc(window_to)
    with_log_flag = 1 if with_api_log else 0

    for label, val in (
        ("query_string", query_string),
        ("from_iso", from_iso),
        ("to_iso", to_iso),
    ):
        if not SAFE_PS_PARAM_RE.fullmatch(val):
            raise ValueError(f"Unsafe parameter characters in {label}")

    invocation = (
        f"$WalkerFn = {{\n{FIXED_REMOTE_PS_BODY.strip()}\n}}\n"
        f"& $WalkerFn '{query_string}' '{from_iso}' '{to_iso}' {with_log_flag}\n"
    )
    return invocation


def parse_args(argv: list[str] | None = None, now: datetime | None = None) -> PullOptions:
    parser = argparse.ArgumentParser(
        description="Pull raw analytics from iwalk.pro and run scripts/analytics/diagnose.py."
    )
    parser.add_argument(
        "--url",
        default=None,
        help="Direct HTTP base URL (e.g. http://127.0.0.1:8788 or https://admin.iwalk.pro/api). If omitted, uses SSH mode.",
    )
    parser.add_argument(
        "--token",
        default=None,
        help="Admin token for HTTP mode (falls back to WALKER_ADMIN_TOKEN env var; never logged).",
    )
    parser.add_argument(
        "--ssh-host",
        default=DEFAULT_SSH_HOST,
        help=f"SSH host alias for default SSH mode (default: {DEFAULT_SSH_HOST}).",
    )
    parser.add_argument(
        "--days",
        type=int,
        default=None,
        help=f"Lookback window in days ({MIN_DAYS}..{MAX_DAYS}, default: {DEFAULT_DAYS} when --from/--to not set).",
    )
    parser.add_argument(
        "--from",
        dest="from_ts",
        default=None,
        help="Window start ISO-8601 timestamp (cannot combine with --days).",
    )
    parser.add_argument(
        "--to",
        dest="to_ts",
        default=None,
        help="Window end ISO-8601 timestamp (defaults to current UTC time if --from is provided).",
    )
    parser.add_argument(
        "--include-debug",
        action="store_true",
        help="Include debug_journey=1 events (includeDebug=1).",
    )

    api_log_group = parser.add_mutually_exclusive_group()
    api_log_group.add_argument(
        "--with-api-log",
        dest="with_api_log",
        action="store_true",
        default=None,
        help="Collect C:\\Walker\\logs\\api.log http_request lines in SSH mode (default: enabled).",
    )
    api_log_group.add_argument(
        "--no-api-log",
        dest="with_api_log",
        action="store_false",
        help="Skip C:\\Walker\\logs\\api.log collection in SSH mode.",
    )
    parser.add_argument(
        "--api-log",
        dest="local_api_log",
        default=None,
        help="Optional local api.log path to forward to diagnose.py in --url mode.",
    )
    parser.add_argument(
        "--out-dir",
        default=None,
        help="Output run directory (default: ~/Desktop/personal-presence/analytics/runs/<YYYYMMDD-HHMMSS>).",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=DEFAULT_SEED,
        help=f"Random seed forwarded to diagnose.py split-half (default: {DEFAULT_SEED}).",
    )
    parser.add_argument(
        "--diagnose-script",
        default=None,
        help=argparse.SUPPRESS,
    )

    ns = parser.parse_args(argv)
    current_utc = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)

    # Validate mode & target
    url: str | None = None
    if ns.url is not None:
        raw_url = ns.url.strip()
        parsed_url = urllib.parse.urlparse(raw_url)
        if parsed_url.scheme not in ("http", "https") or not parsed_url.netloc:
            parser.error("--url must be a valid http:// or https:// URL")
        url = raw_url.rstrip("/")
        mode = "http"
    else:
        mode = "ssh"

    ssh_host = ns.ssh_host.strip()
    if mode == "ssh" and not SAFE_SSH_HOST_RE.fullmatch(ssh_host):
        parser.error("--ssh-host contains invalid or unsafe characters")

    # Validate window parameters
    if ns.days is not None and (ns.from_ts is not None or ns.to_ts is not None):
        parser.error("--days cannot be combined with --from or --to")
    if ns.to_ts is not None and ns.from_ts is None:
        parser.error("--to requires --from")

    days: int | None = None
    if ns.from_ts is not None:
        try:
            window_from = parse_iso_utc(ns.from_ts, "--from")
            window_to = (
                parse_iso_utc(ns.to_ts, "--to") if ns.to_ts is not None else current_utc
            )
        except ValueError as exc:
            parser.error(str(exc))
        if window_from > window_to:
            parser.error("--from must be <= --to")
        if (window_to - window_from).total_seconds() > MAX_DAYS * 86400:
            parser.error(f"time window must not exceed {MAX_DAYS} days")
    else:
        days = DEFAULT_DAYS if ns.days is None else ns.days
        if days < MIN_DAYS or days > MAX_DAYS:
            parser.error(f"--days must be between {MIN_DAYS} and {MAX_DAYS}")
        window_to = current_utc
        window_from = current_utc - timedelta(days=days)

    # Resolve token without echoing
    raw_token = ns.token if ns.token is not None else os.environ.get("WALKER_ADMIN_TOKEN")
    token = raw_token.strip() if raw_token and raw_token.strip() else None

    with_api_log = True if ns.with_api_log is None else bool(ns.with_api_log)

    local_api_log: Path | None = None
    if ns.local_api_log:
        local_api_log = Path(ns.local_api_log).expanduser().resolve()
        if not local_api_log.is_file():
            parser.error(f"--api-log file does not exist: {local_api_log}")

    if ns.out_dir:
        out_dir = Path(ns.out_dir).expanduser().resolve()
    else:
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        out_dir = (DEFAULT_RUNS_ROOT / stamp).resolve()

    if ns.diagnose_script:
        diagnose_script = Path(ns.diagnose_script).expanduser().resolve()
    else:
        diagnose_script = Path(__file__).resolve().with_name("diagnose.py")

    return PullOptions(
        mode=mode,
        ssh_host=ssh_host,
        url=url,
        token=token,
        days=days,
        window_from=window_from,
        window_to=window_to,
        include_debug=bool(ns.include_debug),
        with_api_log=with_api_log,
        local_api_log=local_api_log,
        out_dir=out_dir,
        seed=ns.seed,
        diagnose_script=diagnose_script,
    )


def build_http_raw_url(base_url: str, query_string: str) -> str:
    clean = base_url.rstrip("/")
    if clean.endswith("/ops/analytics/raw"):
        endpoint = clean
    else:
        endpoint = f"{clean}/ops/analytics/raw"
    return f"{endpoint}?{query_string}"


def fetch_via_http(options: PullOptions, query_string: str) -> tuple[dict[str, Any], list[str], str]:
    assert options.url is not None
    target_url = build_http_raw_url(options.url, query_string)
    headers = {
        "Accept": "application/json",
        "User-Agent": "walker-pull-and-diagnose/1.0",
    }
    if options.token:
        headers["x-admin-token"] = options.token

    req = urllib.request.Request(target_url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            body_bytes = resp.read()
    except urllib.error.HTTPError as exc:
        err_text = ""
        try:
            err_text = exc.read().decode("utf-8", errors="replace").strip()
        except Exception:
            err_text = ""
        safe_err = redact_secret(err_text, options.token)
        raise RuntimeError(
            f"HTTP {exc.code} from {build_http_raw_url(options.url, query_string)}: {safe_err[:300]}"
        ) from None
    except urllib.error.URLError as exc:
        safe_reason = redact_secret(str(exc.reason), options.token)
        raise RuntimeError(f"Failed to reach {options.url}: {safe_reason}") from None

    try:
        payload = json.loads(body_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Invalid JSON returned from {options.url}: {exc}") from None

    if not isinstance(payload, dict):
        raise RuntimeError("Unexpected response format from /ops/analytics/raw (expected JSON object)")

    return payload, [], "skipped"


def extract_between_markers(text: str, begin_marker: str, end_marker: str) -> str | None:
    lines = text.splitlines()
    begin_idx: int | None = None
    end_idx: int | None = None
    for idx, line in enumerate(lines):
        stripped = line.strip()
        if stripped == begin_marker and begin_idx is None:
            begin_idx = idx
        elif stripped == end_marker and begin_idx is not None:
            end_idx = idx
            break
    if begin_idx is None or end_idx is None or end_idx <= begin_idx:
        return None
    return "\n".join(lines[begin_idx + 1 : end_idx])


def parse_ssh_stdout(stdout: str) -> tuple[dict[str, Any], list[str], str]:
    raw_block = extract_between_markers(stdout, RAW_BEGIN_MARKER, RAW_END_MARKER)
    if raw_block is None:
        raise RuntimeError("Remote SSH output missing raw JSON markers")
    try:
        payload = json.loads(raw_block.strip())
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"Remote /ops/analytics/raw returned invalid JSON: {exc}") from None
    if not isinstance(payload, dict):
        raise RuntimeError("Remote /ops/analytics/raw did not return a JSON object")

    api_log_status = "skipped"
    for line in stdout.splitlines():
        stripped = line.strip()
        if stripped.startswith(API_LOG_STATUS_PREFIX):
            api_log_status = stripped[len(API_LOG_STATUS_PREFIX) :].strip() or "skipped"
            break

    api_log_lines: list[str] = []
    if api_log_status == "present":
        api_block = extract_between_markers(stdout, API_LOG_BEGIN_MARKER, API_LOG_END_MARKER)
        if api_block is not None:
            api_log_lines = [ln for ln in api_block.splitlines() if ln.strip()]

    return payload, api_log_lines, api_log_status


def fetch_via_ssh(options: PullOptions, query_string: str) -> tuple[dict[str, Any], list[str], str]:
    ps_script = build_remote_ps_script(
        query_string=query_string,
        window_from=options.window_from,
        window_to=options.window_to,
        with_api_log=options.with_api_log,
    )
    cmd = [
        "ssh",
        options.ssh_host,
        "powershell",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "-",
    ]
    proc = subprocess.run(
        cmd,
        input=ps_script,
        text=True,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
        check=False,
    )
    if proc.returncode != 0:
        err_msg = redact_secret((proc.stderr or proc.stdout or "").strip(), options.token)
        raise RuntimeError(
            f"SSH pull failed on host '{options.ssh_host}' (exit {proc.returncode}): {err_msg[:400]}"
        )
    return parse_ssh_stdout(proc.stdout)


def invoke_diagnose(
    *,
    diagnose_script: Path,
    raw_path: Path,
    out_dir: Path,
    jsonl_dir: Path,
    api_log_path: Path | None,
    seed: int,
) -> None:
    if not diagnose_script.is_file():
        raise RuntimeError(f"diagnose.py not found at {diagnose_script}")

    cmd = [
        sys.executable,
        str(diagnose_script),
        "--input",
        str(raw_path),
        "--out-dir",
        str(out_dir),
        "--jsonl-dir",
        str(jsonl_dir),
        "--seed",
        str(seed),
    ]
    if api_log_path is not None:
        cmd.extend(["--api-log", str(api_log_path)])

    proc = subprocess.run(
        cmd,
        text=True,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
        check=False,
    )
    if proc.returncode != 0:
        err_msg = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError(f"diagnose.py failed (exit {proc.returncode}): {err_msg[:500]}")


def _fmt_rate(rate_obj: dict[str, Any] | None) -> str:
    if not isinstance(rate_obj, dict):
        return "n/a"
    k = rate_obj.get("k", 0)
    n = rate_obj.get("n", 0)
    rate = rate_obj.get("rate")
    ci_low = rate_obj.get("ci_low")
    ci_high = rate_obj.get("ci_high")
    insuff = rate_obj.get("insufficient_sample")
    if rate is None:
        return f"{k}/{n}"
    pct = rate * 100.0
    lo = (ci_low or 0.0) * 100.0
    hi = (ci_high or 0.0) * 100.0
    suffix = " [insufficient_sample: n<20]" if insuff else ""
    return f"{k}/{n} = {pct:.1f}% (95% CI [{lo:.1f}%, {hi:.1f}%]){suffix}"


def format_summary(
    *,
    options: PullOptions,
    raw_payload: dict[str, Any],
    metrics: dict[str, Any],
    raw_path: Path,
    api_log_path: Path | None,
    api_log_status: str,
    metrics_path: Path,
    replays_path: Path,
    jsonl_dir: Path,
) -> str:
    meta = raw_payload.get("meta") if isinstance(raw_payload.get("meta"), dict) else {}
    window = meta.get("window") if isinstance(meta.get("window"), dict) else {}
    audit = metrics.get("audit") if isinstance(metrics.get("audit"), dict) else {}
    summary = metrics.get("summary") if isinstance(metrics.get("summary"), dict) else {}
    rates = summary.get("rates") if isinstance(summary.get("rates"), dict) else {}
    exit_counts = summary.get("exit_counts") if isinstance(summary.get("exit_counts"), dict) else {}
    dwell = summary.get("active_dwell_ms") if isinstance(summary.get("active_dwell_ms"), dict) else {}
    split_half = metrics.get("split_half") if isinstance(metrics.get("split_half"), dict) else {}

    source_desc = options.url if options.mode == "http" else f"ssh:{options.ssh_host}"
    lines = [
        "=== Walker Analytics Pull & Diagnose ===",
        f"Source        : {source_desc}",
        f"Window        : {window.get('from', format_iso_utc(options.window_from))} -> {window.get('to', format_iso_utc(options.window_to))}",
        f"Build Version : {meta.get('buildVersion')}",
        f"API Log       : {api_log_status}",
        "",
        "[Module A Audit]",
        f"  counts_match             : {audit.get('counts_match')}",
        f"  ask_send vs intake       : client={audit.get('ask_send_client')} | server_terminal={audit.get('intake_server_terminal')} | aborts={audit.get('intake_client_aborts')}",
        f"  vis_hidden_missing_rate  : {audit.get('vis_hidden_missing_rate')}",
        f"  warnings                 : {audit.get('warnings')}",
        "",
        "[Summary]",
        f"  total_sessions           : {summary.get('total_sessions')} (probe_sessions={summary.get('probe_sessions')})",
        f"  exit_counts              : {exit_counts}",
        f"  friction_rate            : {_fmt_rate(rates.get('friction_exit'))}",
        f"  good_or_converted_rate   : {_fmt_rate(rates.get('good_or_converted'))}",
        f"  active_dwell_ms          : median={dwell.get('median')} p90={dwell.get('p90')}",
        f"  split_half               : stability={split_half.get('stability')} ({split_half.get('top1_half_a')} vs {split_half.get('top1_half_b')})",
        "",
        "[Artifacts]",
        f"  raw.json                 : {raw_path}",
    ]
    if api_log_path is not None:
        lines.append(f"  api_window.log           : {api_log_path}")
    lines.extend(
        [
            f"  metrics.json             : {metrics_path}",
            f"  friction_replays.json    : {replays_path}",
            f"  jsonl/                   : {jsonl_dir}",
        ]
    )
    return "\n".join(lines)


def run(options: PullOptions) -> int:
    query_string = build_query_string(
        days=options.days,
        window_from=options.window_from,
        window_to=options.window_to,
        include_debug=options.include_debug,
    )

    if options.mode == "http":
        raw_payload, api_log_lines, api_log_status = fetch_via_http(options, query_string)
    else:
        raw_payload, api_log_lines, api_log_status = fetch_via_ssh(options, query_string)

    options.out_dir.mkdir(parents=True, exist_ok=True)
    jsonl_dir = options.out_dir / "jsonl"
    jsonl_dir.mkdir(parents=True, exist_ok=True)

    raw_path = options.out_dir / "raw.json"
    raw_path.write_text(json.dumps(raw_payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    api_log_path: Path | None = None
    if options.mode == "ssh" and api_log_status == "present":
        api_log_path = options.out_dir / "api_window.log"
        content = "\n".join(api_log_lines) + ("\n" if api_log_lines else "")
        api_log_path.write_text(content, encoding="utf-8")
    elif options.mode == "http" and options.local_api_log is not None:
        api_log_path = options.local_api_log
        api_log_status = "local"

    invoke_diagnose(
        diagnose_script=options.diagnose_script,
        raw_path=raw_path,
        out_dir=options.out_dir,
        jsonl_dir=jsonl_dir,
        api_log_path=api_log_path,
        seed=options.seed,
    )

    metrics_path = options.out_dir / "metrics.json"
    replays_path = options.out_dir / "friction_replays.json"
    metrics: dict[str, Any] = {}
    if metrics_path.is_file():
        metrics = json.loads(metrics_path.read_text(encoding="utf-8"))

    print(
        format_summary(
            options=options,
            raw_payload=raw_payload,
            metrics=metrics,
            raw_path=raw_path,
            api_log_path=api_log_path,
            api_log_status=api_log_status,
            metrics_path=metrics_path,
            replays_path=replays_path,
            jsonl_dir=jsonl_dir,
        )
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    options = parse_args(argv)
    try:
        return run(options)
    except Exception as exc:
        safe_msg = redact_secret(str(exc), options.token)
        print(f"Error: {safe_msg}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
