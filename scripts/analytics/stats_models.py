"""Modules D, E, F: Stratified Wilson 95% CIs, Markov Removal Effect, Kaplan-Meier Survival, Split-Half & Comparison.

Pure Python 3 standard library only.
"""

from __future__ import annotations

import math
import random
from typing import Any

Z_95 = 1.959963984540054
ABSORBING_STATES = ("CONVERTED", "GOOD_EXIT", "CASUAL_EXIT", "FRICTION_EXIT")


def wilson_ci(k: int, n: int) -> dict[str, Any]:
    """Compute rate and Wilson score 95% confidence interval for k successes out of n."""
    if n <= 0:
        return {
            "k": 0,
            "n": 0,
            "rate": 0.0,
            "ci_low": 0.0,
            "ci_high": 0.0,
            "insufficient_sample": True,
        }
    k_clamped = max(0, min(k, n))
    p = k_clamped / n
    z2 = Z_95 * Z_95
    denom = 1.0 + z2 / n
    center = (p + z2 / (2.0 * n)) / denom
    half = (Z_95 * math.sqrt((p * (1.0 - p) + z2 / (4.0 * n)) / n)) / denom
    ci_low = max(0.0, center - half)
    ci_high = min(1.0, center + half)
    return {
        "k": k_clamped,
        "n": n,
        "rate": round(p, 6),
        "ci_low": round(ci_low, 6),
        "ci_high": round(ci_high, 6),
        "insufficient_sample": n < 20,
    }


def _summarize_bucket(bucket_sessions: list[dict[str, Any]]) -> dict[str, Any]:
    n = len(bucket_sessions)
    exit_counts = {
        "converted": 0,
        "good_exit": 0,
        "casual_exit": 0,
        "friction_exit": 0,
    }
    for s in bucket_sessions:
        ec = s.get("exit_class")
        if ec in exit_counts:
            exit_counts[ec] += 1

    good_or_converted = exit_counts["converted"] + exit_counts["good_exit"]
    return {
        "total_sessions": n,
        "exit_counts": exit_counts,
        "friction_rate": wilson_ci(exit_counts["friction_exit"], n),
        "converted_rate": wilson_ci(exit_counts["converted"], n),
        "good_or_converted_rate": wilson_ci(good_or_converted, n),
        "casual_rate": wilson_ci(exit_counts["casual_exit"], n),
    }


def compute_strata(sessions: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Module D: Stratify non-probe sessions across 4 dimensions with Wilson 95% CIs."""
    non_probe = [s for s in sessions if not s.get("is_probe")]
    dimensions = ("referrer_group", "visitor_type", "device_inapp", "landing_page")
    result: dict[str, dict[str, Any]] = {}
    for dim in dimensions:
        groups: dict[str, list[dict[str, Any]]] = {}
        for s in non_probe:
            key = str(s.get(dim) or "unknown")
            groups.setdefault(key, []).append(s)
        result[dim] = {
            key: _summarize_bucket(groups[key])
            for key in sorted(groups.keys())
        }
    return result


def _solve_linear_system(a_matrix: list[list[float]], b_matrix: list[list[float]]) -> list[list[float]] | None:
    """Pure Python Gaussian elimination with partial pivoting for A * X = B.

    Returns None if matrix A is singular/near-singular.
    """
    n = len(a_matrix)
    if n == 0:
        return []
    m = len(b_matrix[0]) if b_matrix else 0

    aug = [
        [float(a_matrix[i][j]) for j in range(n)] + [float(b_matrix[i][j]) for j in range(m)]
        for i in range(n)
    ]

    for col in range(n):
        pivot_row = max(range(col, n), key=lambda r: abs(aug[r][col]))
        pivot_val = aug[pivot_row][col]
        if abs(pivot_val) < 1e-12:
            return None
        if pivot_row != col:
            aug[col], aug[pivot_row] = aug[pivot_row], aug[col]

        inv_pivot = 1.0 / aug[col][col]
        for j in range(col, n + m):
            aug[col][j] *= inv_pivot

        for r in range(n):
            if r == col:
                continue
            factor = aug[r][col]
            if factor == 0.0:
                continue
            for j in range(col, n + m):
                aug[r][j] -= factor * aug[col][j]

    return [[aug[i][n + j] for j in range(m)] for i in range(n)]


def _power_iteration_absorption(
    q_matrix: list[list[float]],
    r_matrix: list[list[float]],
    max_iter: int = 1000,
    tol: float = 1e-11,
) -> list[list[float]]:
    """Fallback solver B = R + Q * B when (I - Q) is singular (e.g. closed cycles)."""
    n = len(q_matrix)
    m = len(r_matrix[0]) if r_matrix else 0
    b_curr = [[0.0] * m for _ in range(n)]
    for _ in range(max_iter):
        b_next = [[0.0] * m for _ in range(n)]
        max_diff = 0.0
        for i in range(n):
            for k in range(m):
                val = r_matrix[i][k]
                for j in range(n):
                    val += q_matrix[i][j] * b_curr[j][k]
                b_next[i][k] = val
                diff = abs(val - b_curr[i][k])
                if diff > max_diff:
                    max_diff = diff
        b_curr = b_next
        if max_diff < tol:
            break
    return b_curr


def _solve_absorption(
    q_matrix: list[list[float]],
    r_matrix: list[list[float]],
) -> tuple[list[list[float]], str]:
    n = len(q_matrix)
    if n == 0:
        return [], "gaussian_elimination"
    i_minus_q = [
        [(1.0 if i == j else 0.0) - q_matrix[i][j] for j in range(n)]
        for i in range(n)
    ]
    solved = _solve_linear_system(i_minus_q, r_matrix)
    if solved is not None:
        return solved, "gaussian_elimination"
    return _power_iteration_absorption(q_matrix, r_matrix), "power_iteration_fallback"


def compute_markov(sessions: list[dict[str, Any]]) -> dict[str, Any]:
    """Module E (part 1): First-order Markov transition matrix and exact (I-Q)^(-1) R removal effect."""
    non_probe = [s for s in sessions if not s.get("is_probe")]
    paths = [s.get("markov_path") or [] for s in non_probe if s.get("markov_path")]

    transient_set: set[str] = {"START"}
    counts: dict[str, dict[str, int]] = {}
    for path in paths:
        for st in path:
            if st not in ABSORBING_STATES:
                transient_set.add(st)
        for u, v in zip(path, path[1:]):
            counts.setdefault(u, {})[v] = counts.get(u, {}).get(v, 0) + 1

    transient_states = ["START"] + sorted(st for st in transient_set if st != "START")
    all_states = transient_states + list(ABSORBING_STATES)

    transitions: dict[str, dict[str, dict[str, Any]]] = {}
    for u in transient_states:
        row_counts = counts.get(u, {})
        total = sum(row_counts.values())
        if total <= 0:
            transitions[u] = {}
            continue
        transitions[u] = {
            v: {"count": c, "prob": round(c / total, 6)}
            for v, c in sorted(row_counts.items())
        }

    t_idx = {st: i for i, st in enumerate(transient_states)}
    a_idx = {st: i for i, st in enumerate(ABSORBING_STATES)}
    m = len(transient_states)
    k_abs = len(ABSORBING_STATES)

    q_mat = [[0.0] * m for _ in range(m)]
    r_mat = [[0.0] * k_abs for _ in range(m)]

    for u, row_counts in counts.items():
        if u not in t_idx:
            continue
        i = t_idx[u]
        total = sum(row_counts.values())
        if total <= 0:
            continue
        for v, c in row_counts.items():
            prob = c / total
            if v in t_idx:
                q_mat[i][t_idx[v]] = prob
            elif v in a_idx:
                r_mat[i][a_idx[v]] = prob

    base_b, solver_used = _solve_absorption(q_mat, r_mat)
    start_row = base_b[0] if base_b else [0.0] * k_abs

    p_base_converted = max(0.0, min(1.0, start_row[a_idx["CONVERTED"]]))
    p_base_good = max(0.0, min(1.0, start_row[a_idx["GOOD_EXIT"]]))
    p_base_casual = max(0.0, min(1.0, start_row[a_idx["CASUAL_EXIT"]]))
    p_base_friction = max(0.0, min(1.0, start_row[a_idx["FRICTION_EXIT"]]))
    p_base_conv_or_good = max(0.0, min(1.0, p_base_converted + p_base_good))

    baseline_absorption = {
        "CONVERTED": round(p_base_converted, 6),
        "GOOD_EXIT": round(p_base_good, 6),
        "CASUAL_EXIT": round(p_base_casual, 6),
        "FRICTION_EXIT": round(p_base_friction, 6),
        "CONVERTED_OR_GOOD_EXIT": round(p_base_conv_or_good, 6),
    }

    removal_effects: dict[str, dict[str, Any]] = {}
    for st in transient_states:
        if st == "START":
            continue
        s_i = t_idx[st]
        q_rem = [row[:] for row in q_mat]
        r_rem = [row[:] for row in r_mat]
        # Removing transient state st: reaching st absorbs into removed sink (zero outgoing probabilities)
        q_rem[s_i] = [0.0] * m
        r_rem[s_i] = [0.0] * k_abs

        rem_b, rem_solver = _solve_absorption(q_rem, r_rem)
        if rem_solver != "gaussian_elimination":
            solver_used = rem_solver
        rem_start = rem_b[0] if rem_b else [0.0] * k_abs

        p_wo_conv = max(0.0, min(1.0, rem_start[a_idx["CONVERTED"]]))
        p_wo_good = max(0.0, min(1.0, rem_start[a_idx["GOOD_EXIT"]]))
        p_wo_conv_or_good = max(0.0, min(1.0, p_wo_conv + p_wo_good))
        p_wo_friction = max(0.0, min(1.0, rem_start[a_idx["FRICTION_EXIT"]]))

        def _metric(base_val: float, wo_val: float) -> dict[str, float]:
            delta = base_val - wo_val
            rel = (delta / base_val) if base_val > 1e-12 else 0.0
            return {
                "p_base": round(base_val, 6),
                "p_without": round(wo_val, 6),
                "delta_p": round(delta, 6),
                "removal_effect": round(rel, 6),
            }

        removal_effects[st] = {
            "converted": _metric(p_base_converted, p_wo_conv),
            "converted_or_good": _metric(p_base_conv_or_good, p_wo_conv_or_good),
            "friction_exit": _metric(p_base_friction, p_wo_friction),
        }

    # Friction node summary
    friction_counts: dict[str, int] = {}
    friction_depths: dict[str, list[int]] = {}
    for s in non_probe:
        if s.get("exit_class") != "friction_exit":
            continue
        seen_in_session: set[str] = set()
        for idx, st in enumerate(s.get("markov_path") or []):
            if st == "START" or st in ABSORBING_STATES:
                continue
            if st not in seen_in_session:
                seen_in_session.add(st)
                friction_counts[st] = friction_counts.get(st, 0) + 1
                friction_depths.setdefault(st, []).append(idx)

    friction_nodes = []
    for st, cnt in friction_counts.items():
        depths = friction_depths.get(st, [0])
        mean_depth = sum(depths) / len(depths)
        rem_eff = removal_effects.get(st, {}).get("friction_exit", {}).get("removal_effect", 0.0)
        friction_nodes.append(
            {
                "state": st,
                "friction_sessions": cnt,
                "mean_depth": round(mean_depth, 4),
                "removal_effect_friction": rem_eff,
            }
        )
    friction_nodes.sort(
        key=lambda item: (
            item["friction_sessions"],
            item["removal_effect_friction"],
            item["mean_depth"],
        ),
        reverse=True,
    )

    return {
        "states": all_states,
        "transient_states": transient_states,
        "absorbing_states": list(ABSORBING_STATES),
        "baseline_absorption": baseline_absorption,
        "transitions": transitions,
        "removal_effects": removal_effects,
        "friction_nodes": friction_nodes,
        "solver": solver_used,
    }


def _kaplan_meier_grid(
    observations: list[tuple[float, int]],
    grid: list[float],
    inclusive_event: bool = False,
) -> list[dict[str, Any]]:
    """Compute Kaplan-Meier survival probabilities over a fixed numeric grid.

    observations: list of (duration_or_depth, event_indicator) where event=1 is drop/abandonment,
                  event=0 is right-censored.
    inclusive_event=False: S(g) = prod_{u < g} (1 - d_u / n_u)  (depth/dwell reached >= g)
    inclusive_event=True:  S(g) = prod_{u <= g} (1 - d_u / n_u) (survived past g)
    """
    unique_event_times = sorted({t for t, e in observations if e == 1})

    curve: list[dict[str, Any]] = []
    prev_step: float | None = None
    for step in grid:
        surv = 1.0
        for u in unique_event_times:
            if (u <= step) if inclusive_event else (u < step):
                n_u = sum(1 for t, _ in observations if t >= u)
                d_u = sum(1 for t, e in observations if t == u and e == 1)
                if n_u > 0:
                    surv *= 1.0 - (d_u / n_u)
            else:
                break

        at_risk = sum(1 for t, _ in observations if t >= step)
        if prev_step is None:
            if inclusive_event:
                events_bucket = sum(1 for t, e in observations if t <= step and e == 1)
                censored_bucket = sum(1 for t, e in observations if t <= step and e == 0)
            else:
                events_bucket = 0
                censored_bucket = 0
        else:
            if inclusive_event:
                events_bucket = sum(
                    1 for t, e in observations if prev_step < t <= step and e == 1
                )
                censored_bucket = sum(
                    1 for t, e in observations if prev_step < t <= step and e == 0
                )
            else:
                events_bucket = sum(
                    1 for t, e in observations if prev_step <= t < step and e == 1
                )
                censored_bucket = sum(
                    1 for t, e in observations if prev_step <= t < step and e == 0
                )

        curve.append(
            {
                "step": step,
                "at_risk": at_risk,
                "events": events_bucket,
                "censored": censored_bucket,
                "survival": round(max(0.0, min(1.0, surv)), 6),
            }
        )
        prev_step = step

    return curve


def _extract_tools_patience_observations(
    sessions: list[dict[str, Any]],
) -> list[tuple[float, int]]:
    """Extract (wait_or_first_chunk_sec, event_abandoned) for /tools ask_send attempts."""
    observations: list[tuple[float, int]] = []

    for s in sessions:
        if s.get("is_probe"):
            continue
        events = s.get("events") or []
        linked_intakes = s.get("linked_intake_events") or []

        intakes_by_req: dict[str, dict[str, Any]] = {}
        for item in linked_intakes:
            if item.get("event") not in ("success", "fail"):
                continue
            props = item.get("props") if isinstance(item.get("props"), dict) else {}
            req_id = props.get("clientRequestId")
            if isinstance(req_id, str) and req_id.strip():
                intakes_by_req[req_id.strip()] = item

        # Collect tools ask_send attempts in chronological order
        ask_sends: list[dict[str, Any]] = []
        first_chunks: list[dict[str, Any]] = []
        ask_stops: list[dict[str, Any]] = []
        for ev in events:
            if ev.get("event") != "act":
                continue
            props = ev.get("props") or {}
            action = props.get("action")
            surface = props.get("surface")
            path = str(ev.get("path") or "")
            is_tools = surface == "tools" or (surface is None and path.rstrip("/") in ("/tools", "/en/tools"))
            if action == "ask_send" and is_tools:
                ask_sends.append(ev)
            elif action == "ask_first_chunk":
                first_chunks.append(ev)
            elif action == "ask_stop":
                ask_stops.append(ev)

        for idx, send_ev in enumerate(ask_sends):
            send_ts = int(send_ev["clientTs"])
            next_send_ts = int(ask_sends[idx + 1]["clientTs"]) if idx + 1 < len(ask_sends) else None
            req_id = send_ev["props"].get("clientRequestId")
            req_clean = req_id.strip() if isinstance(req_id, str) and req_id.strip() else None

            # Match client ask_first_chunk
            matched_fc_ms: float | None = None
            for fc in first_chunks:
                fc_ts = int(fc["clientTs"])
                fc_req = fc["props"].get("clientRequestId")
                if req_clean and isinstance(fc_req, str) and fc_req.strip() == req_clean:
                    matched_fc_ms = max(0.0, float(fc_ts - send_ts))
                    break
                if not req_clean and fc_ts >= send_ts and (next_send_ts is None or fc_ts < next_send_ts):
                    matched_fc_ms = max(0.0, float(fc_ts - send_ts))
                    break

            # Match client ask_stop
            matched_stop_ms: float | None = None
            for st in ask_stops:
                st_ts = int(st["clientTs"])
                st_req = st["props"].get("clientRequestId")
                if req_clean and isinstance(st_req, str) and st_req.strip() == req_clean:
                    matched_stop_ms = max(0.0, float(st_ts - send_ts))
                    break
                if not req_clean and st_ts >= send_ts and (next_send_ts is None or st_ts < next_send_ts):
                    matched_stop_ms = max(0.0, float(st_ts - send_ts))
                    break

            # Match server match.intake
            intake_item = intakes_by_req.get(req_clean) if req_clean else None
            server_fc_ms: float | None = None
            server_wait_ms: float | None = None
            server_aborted = False
            server_succeeded = False
            if intake_item is not None:
                ip = intake_item.get("props") if isinstance(intake_item.get("props"), dict) else {}
                raw_fc = ip.get("firstChunkMs")
                if isinstance(raw_fc, (int, float)) and not isinstance(raw_fc, bool) and raw_fc >= 0:
                    server_fc_ms = float(raw_fc)
                raw_wait = ip.get("waitMs")
                if isinstance(raw_wait, (int, float)) and not isinstance(raw_wait, bool) and raw_wait >= 0:
                    server_wait_ms = float(raw_wait)
                elif isinstance(ip.get("elapsedMs"), (int, float)) and not isinstance(ip.get("elapsedMs"), bool):
                    server_wait_ms = max(0.0, float(ip["elapsedMs"]))

                if intake_item.get("event") == "fail" and (
                    intake_item.get("failCode") in ("client-abort", "timeout", "runtime-error")
                    or ip.get("interrupted") is True
                ):
                    server_aborted = True
                elif intake_item.get("event") == "success":
                    server_succeeded = True

            effective_fc_ms = server_fc_ms if server_fc_ms is not None else matched_fc_ms

            if effective_fc_ms is not None and (
                matched_stop_ms is None or effective_fc_ms <= matched_stop_ms
            ):
                # First chunk arrived before any abort -> right-censored at firstChunkMs
                observations.append((effective_fc_ms / 1000.0, 0))
            elif matched_stop_ms is not None or server_aborted:
                # Abandoned before first chunk -> event=1 at waitMs
                wait_ms = (
                    server_wait_ms
                    if server_wait_ms is not None
                    else (
                        matched_stop_ms
                        if matched_stop_ms is not None
                        else max(0.0, float(int(s["last_event_ts"]) - send_ts))
                    )
                )
                observations.append((wait_ms / 1000.0, 1))
            elif server_succeeded and server_wait_ms is not None:
                # Completed without streaming firstChunkMs (e.g., rule fallback) -> censored
                observations.append((server_wait_ms / 1000.0, 0))
            else:
                # Left without first chunk and without explicit stop
                wait_ms = max(0.0, float(int(s["last_event_ts"]) - send_ts))
                observations.append((wait_ms / 1000.0, 1))

    return observations


def compute_survival(sessions: list[dict[str, Any]]) -> dict[str, Any]:
    """Module E (part 2): Kaplan-Meier curves for article reading and /tools first-chunk patience."""
    non_probe = [s for s in sessions if not s.get("is_probe")]
    article_sessions = [s for s in non_probe if s.get("visited_article")]

    scroll_obs: list[tuple[float, int]] = []
    dwell_obs: list[tuple[float, int]] = []
    for s in article_sessions:
        scroll_pct = float(s.get("article_max_scroll_pct") or 0.0)
        has_hidden = bool(s.get("has_vis_hidden"))
        # Reaching 100% is full completion (censored at 100), missing vis:hidden < 100 is right-censored
        scroll_event = 0 if (scroll_pct >= 100.0 or not has_hidden) else 1
        scroll_obs.append((scroll_pct, scroll_event))

        dwell_sec = round(float(s.get("article_active_dwell_ms") or 0.0) / 1000.0, 3)
        dwell_event = 1 if has_hidden else 0
        dwell_obs.append((dwell_sec, dwell_event))

    scroll_grid = [float(x) for x in range(0, 101, 10)]
    dwell_grid = [float(x) for x in range(0, 121, 5)]

    by_scroll = _kaplan_meier_grid(scroll_obs, scroll_grid, inclusive_event=False)
    for row in by_scroll:
        row["step"] = int(row["step"])

    by_dwell = _kaplan_meier_grid(dwell_obs, dwell_grid, inclusive_event=False)
    for row in by_dwell:
        row["step"] = int(row["step"])

    patience_obs = _extract_tools_patience_observations(non_probe)
    patience_grid = [round(i * 0.5, 1) for i in range(0, 61)]
    patience_curve_raw = _kaplan_meier_grid(patience_obs, patience_grid, inclusive_event=True)
    patience_curve = [
        {
            "step_sec": float(row["step"]),
            "at_risk": row["at_risk"],
            "events": row["events"],
            "censored": row["censored"],
            "survival": row["survival"],
        }
        for row in patience_curve_raw
    ]

    return {
        "article_reading": {
            "n_sessions": len(article_sessions),
            "by_scroll_pct": by_scroll,
            "by_active_sec": by_dwell,
        },
        "tools_first_chunk_patience": {
            "n_attempts": len(patience_obs),
            "n_events": sum(1 for _, e in patience_obs if e == 1),
            "n_censored": sum(1 for _, e in patience_obs if e == 0),
            "curve": patience_curve,
        },
    }


def _top1_friction_node(half_sessions: list[dict[str, Any]]) -> dict[str, Any]:
    markov = compute_markov(half_sessions)
    nodes: list[dict[str, Any]] = markov.get("friction_nodes") or []
    counts = {n["state"]: n["friction_sessions"] for n in nodes}
    if not nodes:
        return {"top1": None, "tie": False, "counts": counts}

    top = nodes[0]
    top_key = (
        top["friction_sessions"],
        top["removal_effect_friction"],
        top["mean_depth"],
    )
    tied = [
        n
        for n in nodes
        if (n["friction_sessions"], n["removal_effect_friction"], n["mean_depth"]) == top_key
    ]
    return {
        "top1": top["state"],
        "tie": len(tied) > 1,
        "tied_nodes": [n["state"] for n in tied],
        "counts": counts,
    }


def compute_split_half(sessions: list[dict[str, Any]], seed: int = 42) -> dict[str, Any]:
    """Module F (part 1): Deterministic fixed-seed split-half Top-1 friction stability check."""
    non_probe = sorted(
        (s for s in sessions if not s.get("is_probe")),
        key=lambda s: (int(s.get("first_event_ts") or 0), str(s.get("visitId") or "")),
    )
    shuffled = list(non_probe)
    random.Random(seed).shuffle(shuffled)
    mid = len(shuffled) // 2
    half_a = shuffled[:mid]
    half_b = shuffled[mid:]

    res_a = _top1_friction_node(half_a)
    res_b = _top1_friction_node(half_b)

    top1_a = res_a["top1"]
    top1_b = res_b["top1"]

    if top1_a is None or top1_b is None:
        stability = "unstable"
        reason = "zero_friction_in_half"
    elif res_a["tie"] or res_b["tie"]:
        stability = "unstable"
        reason = "tie_ambiguity_in_half"
    elif top1_a != top1_b:
        stability = "unstable"
        reason = f"mismatch:{top1_a}_vs_{top1_b}"
    else:
        stability = "stable"
        reason = f"consistent:{top1_a}"

    return {
        "seed": seed,
        "n_total": len(shuffled),
        "n_half_a": len(half_a),
        "n_half_b": len(half_b),
        "top1_half_a": top1_a,
        "top1_half_b": top1_b,
        "half_a_counts": res_a["counts"],
        "half_b_counts": res_b["counts"],
        "stability": stability,
        "reason": reason,
    }


def _compare_ci_pair(base_ci: dict[str, Any], post_ci: dict[str, Any]) -> dict[str, Any]:
    delta = round(float(post_ci["rate"]) - float(base_ci["rate"]), 6)
    overlap = not (
        float(post_ci["ci_high"]) < float(base_ci["ci_low"])
        or float(base_ci["ci_high"]) < float(post_ci["ci_low"])
    )
    insuff = bool(base_ci.get("insufficient_sample")) or bool(post_ci.get("insufficient_sample"))
    if insuff:
        note = "insufficient_sample"
    elif not overlap:
        note = "ci_separated"
    else:
        note = "ci_overlap"
    return {
        "baseline": base_ci,
        "post": post_ci,
        "delta_rate": delta,
        "ci_overlap": overlap,
        "insufficient_sample": insuff,
        "note": note,
    }


def compare_metrics(baseline: dict[str, Any], post: dict[str, Any]) -> dict[str, Any]:
    """Module F (part 2): Compare baseline vs post metrics.json with Wilson 95% CIs."""
    base_rates = (baseline.get("summary") or {}).get("rates") or {}
    post_rates = (post.get("summary") or {}).get("rates") or {}

    overall: dict[str, Any] = {}
    for key in ("friction_exit", "good_or_converted", "converted", "casual_exit"):
        b_ci = base_rates.get(key) or wilson_ci(0, 0)
        p_ci = post_rates.get(key) or wilson_ci(0, 0)
        overall[key] = _compare_ci_pair(b_ci, p_ci)

    base_strata = baseline.get("strata") or {}
    post_strata = post.get("strata") or {}
    strata_cmp: dict[str, dict[str, Any]] = {}

    for dim in ("referrer_group", "visitor_type", "device_inapp", "landing_page"):
        b_dim = base_strata.get(dim) or {}
        p_dim = post_strata.get(dim) or {}
        all_keys = sorted(set(b_dim.keys()) | set(p_dim.keys()))
        dim_res: dict[str, Any] = {}
        for k in all_keys:
            b_bucket = b_dim.get(k) or {}
            p_bucket = p_dim.get(k) or {}
            dim_res[k] = {
                "friction_rate": _compare_ci_pair(
                    b_bucket.get("friction_rate") or wilson_ci(0, 0),
                    p_bucket.get("friction_rate") or wilson_ci(0, 0),
                ),
                "good_or_converted_rate": _compare_ci_pair(
                    b_bucket.get("good_or_converted_rate") or wilson_ci(0, 0),
                    p_bucket.get("good_or_converted_rate") or wilson_ci(0, 0),
                ),
            }
        strata_cmp[dim] = dim_res

    return {
        "overall": overall,
        "strata": strata_cmp,
    }
