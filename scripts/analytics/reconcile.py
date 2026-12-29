"""Module A: Cross-Source Reconciliation Audit.

Checks:
  1. Exported array lengths vs meta.counts across all 7 tables.
  2. Client /tools act:ask_send (surface == 'tools') vs server match.intake + clientRequestId matching.
  3. Optional api.log http_request reconciliation for /intake/stream and /intake.
  4. vis:hidden missing rate and high_vis_hidden_missing_rate warning (> 0.30).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

RAW_TABLES = (
    "journeyEvents",
    "intakeEvents",
    "assistantRuns",
    "clues",
    "searchMisses",
    "feedbacks",
    "likes",
)

PRE_EXECUTION_FAIL_CODES = frozenset(
    {"validation-error", "rate-limited", "storage-unavailable", "guest-quota-exceeded"}
)


def parse_api_log(api_log_path: str | Path) -> dict[str, Any]:
    """Safely parse Caddy/API JSON lines, ignoring non-JSON and non-http_request entries."""
    path = Path(api_log_path)
    total_lines = 0
    parsed_json_lines = 0
    intake_requests = 0
    intake_interrupted = 0

    with path.open("r", encoding="utf-8", errors="replace") as fh:
        for raw_line in fh:
            total_lines += 1
            line = raw_line.strip()
            if not line or not line.startswith("{"):
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(obj, dict):
                continue
            parsed_json_lines += 1
            if obj.get("msg") != "http_request":
                continue
            route = obj.get("route")
            if route in ("/intake/stream", "/intake"):
                intake_requests += 1
                if obj.get("interrupted") is True:
                    intake_interrupted += 1

    return {
        "api_log_present": True,
        "api_log_total_lines": total_lines,
        "api_log_json_lines": parsed_json_lines,
        "api_log_intake_requests": intake_requests,
        "api_log_intake_interrupted": intake_interrupted,
    }


def audit_raw_export(
    raw_data: dict[str, Any],
    sessions: list[dict[str, Any]],
    api_log_path: str | Path | None = None,
) -> dict[str, Any]:
    """Run Module A cross-source reconciliation audit."""
    meta = raw_data.get("meta") if isinstance(raw_data.get("meta"), dict) else {}
    meta_counts = meta.get("counts") if isinstance(meta.get("counts"), dict) else {}

    mismatches: list[dict[str, Any]] = []
    table_counts: dict[str, dict[str, int]] = {}
    for table in RAW_TABLES:
        rows = raw_data.get(table)
        actual = len(rows) if isinstance(rows, list) else 0
        expected = meta_counts.get(table)
        expected_int = int(expected) if isinstance(expected, (int, float)) and not isinstance(expected, bool) else None
        table_counts[table] = {
            "actual": actual,
            "expected": expected_int if expected_int is not None else actual,
        }
        if expected_int is not None and actual != expected_int:
            mismatches.append(
                {
                    "table": table,
                    "expected": expected_int,
                    "actual": actual,
                    "delta": actual - expected_int,
                }
            )
        elif expected_int is None and meta_counts:
            mismatches.append(
                {
                    "table": table,
                    "expected": None,
                    "actual": actual,
                    "delta": None,
                }
            )

    counts_match = len(mismatches) == 0

    # 2. Client /tools ask_send vs server match.intake reconciliation
    journey_events: list[dict[str, Any]] = list(raw_data.get("journeyEvents") or [])
    intake_events: list[dict[str, Any]] = list(raw_data.get("intakeEvents") or [])

    # Distinct (visitId, clientRequestId) for surface == 'tools'
    client_sends_by_key: dict[tuple[str, str], dict[str, Any]] = {}
    client_req_ids: dict[str, dict[str, Any]] = {}
    for idx, ev in enumerate(journey_events):
        if ev.get("event") != "act":
            continue
        props = ev.get("props") if isinstance(ev.get("props"), dict) else {}
        if props.get("action") != "ask_send":
            continue
        if props.get("surface") != "tools":
            continue
        visit_id = str(props.get("visitId") or f"__unknown_{idx}")
        req_id = props.get("clientRequestId")
        ev_id = str(ev.get("eventId") or ev.get("id") or f"ev_{idx}")
        if isinstance(req_id, str) and req_id.strip():
            req_clean = req_id.strip()
            key = (visit_id, req_clean)
            client_req_ids[req_clean] = {"visitId": visit_id, "clientRequestId": req_clean}
        else:
            key = (visit_id, f"__no_req_{ev_id}")
        client_sends_by_key.setdefault(
            key,
            {
                "visitId": visit_id,
                "clientRequestId": req_id.strip() if isinstance(req_id, str) and req_id.strip() else None,
                "eventId": ev_id,
            },
        )

    intake_attempts = 0
    intake_terminal = 0
    intake_client_aborts = 0
    server_terminal_by_req: dict[str, dict[str, Any]] = {}
    server_terminal_unlinked: list[dict[str, Any]] = []

    for idx, item in enumerate(intake_events):
        ev_kind = item.get("event")
        fail_code = item.get("failCode")
        props = item.get("props") if isinstance(item.get("props"), dict) else {}
        visit_id = props.get("visitId")
        req_id = props.get("clientRequestId")

        if ev_kind == "attempt":
            intake_attempts += 1
            continue

        if ev_kind in ("success", "fail"):
            intake_terminal += 1
            if ev_kind == "fail" and (
                fail_code == "client-abort" or props.get("interrupted") is True
            ):
                intake_client_aborts += 1

            is_pre_exec_no_req = (
                ev_kind == "fail"
                and fail_code in PRE_EXECUTION_FAIL_CODES
                and not (isinstance(req_id, str) and req_id.strip())
            )
            if is_pre_exec_no_req:
                continue

            if isinstance(req_id, str) and req_id.strip():
                req_clean = req_id.strip()
                server_terminal_by_req[req_clean] = {
                    "id": item.get("id") or f"intake_{idx}",
                    "visitId": visit_id,
                    "clientRequestId": req_clean,
                    "event": ev_kind,
                    "failCode": fail_code,
                }
            else:
                server_terminal_unlinked.append(
                    {
                        "id": item.get("id") or f"intake_{idx}",
                        "visitId": visit_id,
                        "clientRequestId": None,
                        "event": ev_kind,
                        "failCode": fail_code,
                    }
                )

    matched_ids = sorted(set(client_req_ids.keys()) & set(server_terminal_by_req.keys()))
    matched_set = set(matched_ids)

    unmatched_client_sends = [
        info
        for info in client_sends_by_key.values()
        if info["clientRequestId"] is None or info["clientRequestId"] not in matched_set
    ]
    unmatched_server_intakes = [
        info
        for req_id, info in server_terminal_by_req.items()
        if req_id not in matched_set
    ] + server_terminal_unlinked

    # 3. Optional api.log reconciliation
    api_log_info: dict[str, Any] = {
        "api_log_present": False,
        "api_log_intake_requests": 0,
        "api_log_intake_interrupted": 0,
    }
    if api_log_path is not None:
        api_log_info = parse_api_log(api_log_path)
    elif isinstance(raw_data.get("apiLogSummary"), dict):
        summary = raw_data["apiLogSummary"]
        api_log_info = {
            "api_log_present": True,
            "api_log_intake_requests": int(summary.get("intakeRequests") or summary.get("api_log_intake_requests") or 0),
            "api_log_intake_interrupted": int(summary.get("intakeInterrupted") or summary.get("api_log_intake_interrupted") or 0),
        }

    # 4. vis:hidden missing rate over non-probe sessions
    eligible = [s for s in sessions if not s.get("is_probe")]
    missing_hidden = sum(1 for s in eligible if not s.get("has_vis_hidden"))
    vis_hidden_missing_rate = (
        round(missing_hidden / len(eligible), 6) if eligible else 0.0
    )

    warnings: list[str] = []
    if not counts_match:
        warnings.append("meta_counts_mismatch")
    if vis_hidden_missing_rate > 0.30:
        warnings.append("high_vis_hidden_missing_rate")

    return {
        "counts_match": counts_match,
        "mismatches": mismatches,
        "table_counts": table_counts,
        "ask_send_client": len(client_sends_by_key),
        "intake_server_attempts": intake_attempts,
        "intake_server_terminal": intake_terminal,
        "intake_client_aborts": intake_client_aborts,
        "matched_client_request_ids": matched_ids,
        "unmatched_client_sends": unmatched_client_sends,
        "unmatched_server_intakes": unmatched_server_intakes,
        **api_log_info,
        "vis_hidden_missing_sessions": missing_hidden,
        "vis_hidden_eligible_sessions": len(eligible),
        "vis_hidden_missing_rate": vis_hidden_missing_rate,
        "warnings": warnings,
    }
