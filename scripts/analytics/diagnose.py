#!/usr/bin/env python3
"""Deterministic Dropoff Verification & Attribution Engine (Modules A-F).

Pure Python 3 standard library + in-memory sqlite3 window functions.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Support running both as `python3 scripts/analytics/diagnose.py` and imported as module
_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from reconcile import audit_raw_export
from sessions import Thresholds, parse_iso_ms, reconstruct_sessions
from stats_models import (
    compare_metrics,
    compute_markov,
    compute_split_half,
    compute_strata,
    compute_survival,
    wilson_ci,
)


def _percentile(sorted_vals: list[float], pct: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return float(sorted_vals[0])
    idx = (len(sorted_vals) - 1) * pct
    lo = int(math.floor(idx))
    hi = int(math.ceil(idx))
    if lo == hi:
        return float(sorted_vals[lo])
    frac = idx - lo
    return float(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac)


def _compute_summary(sessions: list[dict[str, Any]]) -> dict[str, Any]:
    non_probe = [s for s in sessions if not s.get("is_probe")]
    probe_count = sum(1 for s in sessions if s.get("is_probe"))
    n = len(non_probe)

    exit_counts = {
        "converted": 0,
        "good_exit": 0,
        "casual_exit": 0,
        "friction_exit": 0,
    }
    dwell_values: list[float] = []
    for s in non_probe:
        ec = s.get("exit_class")
        if ec in exit_counts:
            exit_counts[ec] += 1
        dwell_values.append(float(s.get("active_dwell_ms") or 0))

    dwell_values.sort()
    mean_dwell = round(sum(dwell_values) / n, 2) if n > 0 else 0.0
    median_dwell = round(_percentile(dwell_values, 0.50), 2)
    p90_dwell = round(_percentile(dwell_values, 0.90), 2)

    good_or_conv = exit_counts["converted"] + exit_counts["good_exit"]

    return {
        "total_sessions": n,
        "probe_sessions": probe_count,
        "exit_counts": exit_counts,
        "converted_sessions": exit_counts["converted"],
        "rates": {
            "converted": wilson_ci(exit_counts["converted"], n),
            "good_exit": wilson_ci(exit_counts["good_exit"], n),
            "casual_exit": wilson_ci(exit_counts["casual_exit"], n),
            "friction_exit": wilson_ci(exit_counts["friction_exit"], n),
            "good_or_converted": wilson_ci(good_or_conv, n),
        },
        "active_dwell_ms": {
            "mean": mean_dwell,
            "median": median_dwell,
            "p90": p90_dwell,
        },
    }


def _build_friction_replays(
    raw_data: dict[str, Any],
    sessions: list[dict[str, Any]],
    limit: int = 10,
) -> list[dict[str, Any]]:
    """Build up to `limit` top friction/aborted session replays with full timeline, perf, scroll, and Q&A."""
    clues_by_id: dict[str, dict[str, Any]] = {}
    for clue in raw_data.get("clues") or []:
        cid = clue.get("id")
        if isinstance(cid, str):
            clues_by_id[cid] = clue

    priority_rank = {
        "intake_client_abort": 5,
        "ask_stop_client_abort": 5,
        "assistant_client_abort": 5,
        "intake_timeout": 4,
        "intake_runtime_error": 4,
        "assistant_timeout": 4,
        "assistant_runtime_error": 4,
        "runtime_js_error": 3,
        "ask_hesitation_no_send": 2,
        "slow_page_bounce": 1,
    }

    friction_sessions = [
        s for s in sessions if not s.get("is_probe") and s.get("exit_class") == "friction_exit"
    ]
    friction_sessions.sort(
        key=lambda s: (
            priority_rank.get(str(s.get("friction_reason") or ""), 0),
            int(s.get("last_event_ts") or 0),
        ),
        reverse=True,
    )

    replays: list[dict[str, Any]] = []
    for s in friction_sessions[:limit]:
        intake_qa: list[dict[str, Any]] = []
        for item in s.get("linked_intake_events") or []:
            props = item.get("props") if isinstance(item.get("props"), dict) else {}
            clue_id = props.get("clueId")
            clue_obj = clues_by_id.get(clue_id) if isinstance(clue_id, str) else None
            intake_qa.append(
                {
                    "id": item.get("id"),
                    "at": item.get("at"),
                    "event": item.get("event"),
                    "failCode": item.get("failCode"),
                    "clientRequestId": props.get("clientRequestId"),
                    "clueId": clue_id,
                    "question": clue_obj.get("body") if clue_obj else None,
                    "answer": props.get("answer"),
                    "degradeReason": props.get("degradeReason"),
                    "waitMs": props.get("waitMs"),
                    "firstChunkMs": props.get("firstChunkMs"),
                    "elapsedMs": props.get("elapsedMs"),
                    "interrupted": props.get("interrupted"),
                    "model": props.get("model"),
                    "citations": props.get("citations") or [],
                }
            )

        assistant_qa: list[dict[str, Any]] = []
        for run in s.get("linked_assistant_runs") or []:
            assistant_qa.append(
                {
                    "id": run.get("id"),
                    "sessionId": run.get("sessionId"),
                    "createdAt": run.get("createdAt"),
                    "question": run.get("question"),
                    "answer": run.get("answer"),
                    "degradeReason": run.get("degradeReason"),
                    "elapsedMs": run.get("elapsedMs"),
                    "firstChunkMs": run.get("firstChunkMs"),
                    "source": run.get("source"),
                    "citations": run.get("citations") or [],
                }
            )

        timeline = [
            {
                "id": ev.get("id"),
                "eventId": ev.get("eventId"),
                "event": ev.get("event"),
                "clientTs": ev.get("clientTs"),
                "at": ev.get("at"),
                "path": ev.get("path"),
                "props": ev.get("props"),
            }
            for ev in s.get("events") or []
        ]

        replays.append(
            {
                "visitId": s.get("visitId"),
                "anonIdHash": s.get("anonIdHash"),
                "visitor_type": s.get("visitor_type"),
                "exit_class": s.get("exit_class"),
                "friction_reason": s.get("friction_reason"),
                "landing_page": s.get("landing_page"),
                "landing_path_raw": s.get("landing_path_raw"),
                "referrer_group": s.get("referrer_group"),
                "device_inapp": s.get("device_inapp"),
                "active_dwell_ms": s.get("active_dwell_ms"),
                "has_vis_hidden": s.get("has_vis_hidden"),
                "perf": s.get("perf"),
                "scroll_points": s.get("scroll_trajectory"),
                "markov_path": s.get("markov_path"),
                "timeline": timeline,
                "intake_qa": intake_qa,
                "assistant_qa": assistant_qa,
            }
        )

    return replays


def _write_jsonl(path: Path, rows: list[dict[str, Any]]) -> None:
    with path.open("w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")


def export_jsonl_tables(
    jsonl_dir: Path,
    raw_data: dict[str, Any],
    sessions: list[dict[str, Any]],
) -> None:
    """Export all 7 raw tables + reconstructed sessions as JSONL for DuckDB read_json_auto()."""
    jsonl_dir.mkdir(parents=True, exist_ok=True)
    table_map = {
        "journey_events.jsonl": raw_data.get("journeyEvents") or [],
        "intake_events.jsonl": raw_data.get("intakeEvents") or [],
        "assistant_runs.jsonl": raw_data.get("assistantRuns") or [],
        "clues.jsonl": raw_data.get("clues") or [],
        "search_misses.jsonl": raw_data.get("searchMisses") or [],
        "feedbacks.jsonl": raw_data.get("feedbacks") or [],
        "likes.jsonl": raw_data.get("likes") or [],
    }
    for filename, rows in table_map.items():
        _write_jsonl(jsonl_dir / filename, list(rows))

    session_rows: list[dict[str, Any]] = []
    for s in sessions:
        session_rows.append(
            {
                "visitId": s["visitId"],
                "anonIdHash": s["anonIdHash"],
                "visitor_type": s["visitor_type"],
                "is_probe": s["is_probe"],
                "exit_class": s["exit_class"],
                "converted": s["converted"],
                "friction_reason": s["friction_reason"],
                "first_event_ts": s["first_event_ts"],
                "last_event_ts": s["last_event_ts"],
                "span_ms": s["span_ms"],
                "active_dwell_ms": s["active_dwell_ms"],
                "article_active_dwell_ms": s["article_active_dwell_ms"],
                "event_count": s["event_count"],
                "act_count": s["act_count"],
                "scroll_point_count": s["scroll_point_count"],
                "has_vis_hidden": s["has_vis_hidden"],
                "landing_path_raw": s["landing_path_raw"],
                "landing_page": s["landing_page"],
                "locale": s["locale"],
                "referrer_group": s["referrer_group"],
                "device_inapp": s["device_inapp"],
                "lcpMs": s["perf"].get("lcpMs"),
                "ttfbMs": s["perf"].get("ttfbMs"),
                "max_scroll_pct": s["max_scroll_pct"],
                "article_max_scroll_pct": s["article_max_scroll_pct"],
                "markov_path": s["markov_path"],
            }
        )
    _write_jsonl(jsonl_dir / "sessions.jsonl", session_rows)


def run_diagnosis(
    raw_data: dict[str, Any],
    *,
    thresholds: Thresholds | None = None,
    seed: int = 42,
    api_log_path: str | Path | None = None,
    baseline_metrics: dict[str, Any] | None = None,
    post_metrics: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    """Run full deterministic analysis pipeline Modules A-F and return (metrics, replays, sessions)."""
    if thresholds is None:
        thresholds = Thresholds()

    recon = reconstruct_sessions(raw_data, thresholds=thresholds)
    sessions = recon["sessions"]

    audit = audit_raw_export(raw_data, sessions, api_log_path=api_log_path)
    summary = _compute_summary(sessions)
    strata = compute_strata(sessions)
    markov = compute_markov(sessions)
    survival = compute_survival(sessions)
    split_half = compute_split_half(sessions, seed=seed)

    metrics: dict[str, Any] = {
        "schema_version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "seed": seed,
        "thresholds": recon["thresholds"],
        "audit": audit,
        "summary": summary,
        "strata": strata,
        "markov": markov,
        "survival": survival,
        "split_half": split_half,
    }

    if baseline_metrics is not None:
        target_post = post_metrics if post_metrics is not None else metrics
        metrics["comparison"] = compare_metrics(baseline_metrics, target_post)

    replays = _build_friction_replays(raw_data, sessions, limit=10)
    return metrics, replays, sessions


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Deterministic visitor dropoff verification & attribution engine"
    )
    parser.add_argument("--input", type=str, default=None, help="Path to raw analytics JSON export")
    parser.add_argument("--out-dir", type=str, required=True, help="Output directory for metrics.json & friction_replays.json")
    parser.add_argument("--jsonl-dir", type=str, default=None, help="Optional directory to export normalized JSONL tables")
    parser.add_argument("--api-log", type=str, default=None, help="Optional path to Caddy/API JSON access/request log")
    parser.add_argument("--baseline", type=str, default=None, help="Baseline metrics.json for before/after comparison")
    parser.add_argument("--post", type=str, default=None, help="Post metrics.json for before/after comparison")
    parser.add_argument("--seed", type=int, default=42, help="Random seed for split-half stability check")
    parser.add_argument("--bounce-max-active-ms", type=int, default=5000, help="Active dwell threshold for slow-page bounce (ms)")
    parser.add_argument("--article-good-scroll-pct", type=int, default=65, help="Article scroll percentage threshold for good_exit")
    parser.add_argument("--article-good-dwell-ms", type=int, default=30000, help="Article active dwell threshold for good_exit (ms)")
    parser.add_argument("--hesitation-min-ms", type=int, default=5000, help="Minimum active dwell threshold for ask hesitation (ms)")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    baseline_data: dict[str, Any] | None = None
    post_data: dict[str, Any] | None = None
    if args.baseline:
        baseline_data = json.loads(Path(args.baseline).read_text(encoding="utf-8"))
    if args.post:
        post_data = json.loads(Path(args.post).read_text(encoding="utf-8"))

    if args.input is None:
        if baseline_data is None or post_data is None:
            parser.error("Provide --input <raw.json> or both --baseline and --post")
        comparison = compare_metrics(baseline_data, post_data)
        comp_path = out_dir / "comparison.json"
        comp_path.write_text(json.dumps(comparison, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return 0

    if (args.baseline is not None) ^ (args.post is not None):
        if args.baseline is None:
            parser.error("--post requires --baseline")
        # If --baseline + --input are provided without --post, compare baseline against current run

    raw_data = json.loads(Path(args.input).read_text(encoding="utf-8"))
    thresholds = Thresholds(
        bounce_max_active_ms=args.bounce_max_active_ms,
        article_good_scroll_pct=args.article_good_scroll_pct,
        article_good_dwell_ms=args.article_good_dwell_ms,
        hesitation_min_ms=args.hesitation_min_ms,
    )

    metrics, replays, sessions = run_diagnosis(
        raw_data,
        thresholds=thresholds,
        seed=args.seed,
        api_log_path=args.api_log,
        baseline_metrics=baseline_data,
        post_metrics=post_data,
    )

    (out_dir / "metrics.json").write_text(
        json.dumps(metrics, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    (out_dir / "friction_replays.json").write_text(
        json.dumps(replays, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    if "comparison" in metrics:
        (out_dir / "comparison.json").write_text(
            json.dumps(metrics["comparison"], ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

    if args.jsonl_dir:
        export_jsonl_tables(Path(args.jsonl_dir), raw_data, sessions)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
