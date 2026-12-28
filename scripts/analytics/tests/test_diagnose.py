"""Comprehensive unit tests for M2 Deterministic Engine (Modules A-F)."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
import warnings
from pathlib import Path
from typing import Any

ANALYTICS_DIR = Path(__file__).resolve().parents[1]
if str(ANALYTICS_DIR) not in sys.path:
    sys.path.insert(0, str(ANALYTICS_DIR))

from diagnose import main as diagnose_main, run_diagnosis  # noqa: E402
from reconcile import audit_raw_export, parse_api_log  # noqa: E402
from sessions import Thresholds, reconstruct_sessions  # noqa: E402
from stats_models import (  # noqa: E402
    compare_metrics,
    compute_markov,
    compute_split_half,
    compute_strata,
    compute_survival,
    wilson_ci,
)


def _iso(ms: int) -> str:
    from datetime import datetime, timezone

    return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).isoformat()


def _make_ev(
    ev_id: str,
    visit_id: str,
    event_type: str,
    client_ts: int,
    path: str = "/",
    anon_hash: str | None = "anon_1",
    props_extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    props: dict[str, Any] = {
        "visitId": visit_id,
        "anonIdHash": anon_hash,
        "clientTs": client_ts,
        "path": path,
    }
    if props_extra:
        props.update(props_extra)
    return {
        "id": ev_id,
        "eventId": f"eid_{ev_id}",
        "at": _iso(client_ts),
        "receivedAt": _iso(client_ts + 15),
        "event": event_type,
        "props": props,
    }


def _wrap_raw(
    journey_events: list[dict[str, Any]],
    intake_events: list[dict[str, Any]] | None = None,
    assistant_runs: list[dict[str, Any]] | None = None,
    clues: list[dict[str, Any]] | None = None,
    search_misses: list[dict[str, Any]] | None = None,
    feedbacks: list[dict[str, Any]] | None = None,
    likes: list[dict[str, Any]] | None = None,
    count_overrides: dict[str, int] | None = None,
) -> dict[str, Any]:
    ie = intake_events or []
    ar = assistant_runs or []
    cl = clues or []
    sm = search_misses or []
    fb = feedbacks or []
    lk = likes or []
    counts = {
        "journeyEvents": len(journey_events),
        "journeyEventsDebugExcluded": 0,
        "intakeEvents": len(ie),
        "assistantRuns": len(ar),
        "clues": len(cl),
        "searchMisses": len(sm),
        "feedbacks": len(fb),
        "likes": len(lk),
    }
    if count_overrides:
        counts.update(count_overrides)
    return {
        "meta": {
            "exportedAt": _iso(1_700_000_999_000),
            "buildVersion": "test-build",
            "window": {
                "from": _iso(1_700_000_000_000),
                "to": _iso(1_700_000_999_000),
                "days": 14,
            },
            "includeDebug": True,
            "counts": counts,
        },
        "journeyEvents": journey_events,
        "intakeEvents": ie,
        "assistantRuns": ar,
        "clues": cl,
        "searchMisses": sm,
        "feedbacks": fb,
        "likes": lk,
    }


def _five_golden_raw() -> dict[str, Any]:
    base = 1_700_000_000_000
    je: list[dict[str, Any]] = []

    # Scenario 1: Home 1s bounce -> casual_exit (~1000ms)
    t1 = base
    je.extend(
        [
            _make_ev("s1_1", "v_s1", "perf", t1, "/", "a_s1", {"viewport": "mobile", "inAppBrowser": "wechat", "lcpMs": 1200, "ttfbMs": 180, "referrerHost": "t.co"}),
            _make_ev("s1_2", "v_s1", "nav", t1 + 10, "/", "a_s1", {"fromPath": None}),
            _make_ev("s1_3", "v_s1", "vis", t1 + 10, "/", "a_s1", {"state": "visible", "reason": "visibilitychange"}),
            _make_ev("s1_4", "v_s1", "vis", t1 + 1010, "/", "a_s1", {"state": "hidden", "reason": "pagehide"}),
        ]
    )

    # Scenario 2: Article deep read (80% scroll + 35s dwell) -> good_exit
    t2 = base + 100_000
    je.extend(
        [
            _make_ev("s2_1", "v_s2", "perf", t2, "/posts/design-principles", "a_s2", {"viewport": "desktop", "inAppBrowser": "none", "lcpMs": 900, "ttfbMs": 120, "referrerHost": "www.google.com"}),
            _make_ev("s2_2", "v_s2", "nav", t2, "/posts/design-principles", "a_s2", {"fromPath": None}),
            _make_ev("s2_3", "v_s2", "vis", t2, "/posts/design-principles", "a_s2", {"state": "visible"}),
            _make_ev("s2_4", "v_s2", "scroll", t2 + 15_000, "/posts/design-principles", "a_s2", {"points": [[1000, 20], [15000, 80]]}),
            _make_ev("s2_5", "v_s2", "vis", t2 + 35_000, "/posts/design-principles", "a_s2", {"state": "hidden", "reason": "visibilitychange"}),
        ]
    )

    # Scenario 3: /tools hesitation no-send -> friction_exit (ask_hesitation_no_send)
    t3 = base + 200_000
    je.extend(
        [
            _make_ev("s3_1", "v_s3", "perf", t3, "/tools", "a_s3", {"viewport": "desktop", "inAppBrowser": "none", "lcpMs": 1100, "ttfbMs": 140}),
            _make_ev("s3_2", "v_s3", "nav", t3, "/tools", "a_s3", {"fromPath": None}),
            _make_ev("s3_3", "v_s3", "vis", t3, "/tools", "a_s3", {"state": "visible"}),
            _make_ev("s3_4", "v_s3", "act", t3 + 2000, "/tools", "a_s3", {"action": "ask_focus", "surface": "tools"}),
            _make_ev("s3_5", "v_s3", "act", t3 + 4000, "/tools", "a_s3", {"action": "ask_starter_pick", "surface": "tools", "label": "Starter A"}),
            _make_ev("s3_6", "v_s3", "vis", t3 + 12_000, "/tools", "a_s3", {"state": "hidden", "reason": "pagehide"}),
        ]
    )

    # Scenario 4: /tools SSE client-abort -> friction_exit + matched clientRequestId
    t4 = base + 300_000
    req4 = "req-scenario-4"
    je.extend(
        [
            _make_ev("s4_1", "v_s4", "perf", t4, "/tools", "a_s4", {"viewport": "mobile", "inAppBrowser": "x", "lcpMs": 1300, "ttfbMs": 200}),
            _make_ev("s4_2", "v_s4", "nav", t4, "/tools", "a_s4", {"fromPath": None}),
            _make_ev("s4_3", "v_s4", "vis", t4, "/tools", "a_s4", {"state": "visible"}),
            _make_ev("s4_4", "v_s4", "act", t4 + 1000, "/tools", "a_s4", {"action": "ask_send", "surface": "tools", "clientRequestId": req4}),
            _make_ev("s4_5", "v_s4", "act", t4 + 2500, "/tools", "a_s4", {"action": "ask_stop", "surface": "tools", "clientRequestId": req4}),
            _make_ev("s4_6", "v_s4", "vis", t4 + 4000, "/tools", "a_s4", {"state": "hidden"}),
        ]
    )
    ie = [
        {
            "id": "in_s4_att",
            "eventId": "eid_in_s4_att",
            "at": _iso(t4 + 1020),
            "receivedAt": _iso(t4 + 1020),
            "event": "attempt",
            "failCode": None,
            "props": {"visitId": "v_s4", "clientRequestId": req4},
        },
        {
            "id": "in_s4_fail",
            "eventId": "eid_in_s4_fail",
            "at": _iso(t4 + 2520),
            "receivedAt": _iso(t4 + 2520),
            "event": "fail",
            "failCode": "client-abort",
            "props": {
                "visitId": "v_s4",
                "clientRequestId": req4,
                "waitMs": 1500,
                "firstChunkMs": None,
                "elapsedMs": 1500,
                "interrupted": True,
                "degradeReason": "client-abort",
                "answer": None,
            },
        },
    ]

    # Scenario 5: /me GitHub outbound link -> converted
    t5 = base + 400_000
    je.extend(
        [
            _make_ev("s5_1", "v_s5", "perf", t5, "/me", "a_s5", {"viewport": "desktop", "inAppBrowser": "none", "lcpMs": 800, "ttfbMs": 100}),
            _make_ev("s5_2", "v_s5", "nav", t5, "/me", "a_s5", {"fromPath": None}),
            _make_ev("s5_3", "v_s5", "vis", t5, "/me", "a_s5", {"state": "visible"}),
            _make_ev("s5_4", "v_s5", "act", t5 + 3000, "/me", "a_s5", {"action": "outbound_link", "surface": "me", "target": "https://github.com/AdgaiWalker"}),
            _make_ev("s5_5", "v_s5", "vis", t5 + 4000, "/me", "a_s5", {"state": "hidden"}),
        ]
    )

    return _wrap_raw(je, intake_events=ie)


class TestDiagnoseEngine(unittest.TestCase):
    def test_five_golden_scenarios_and_zero_warnings(self) -> None:
        raw = _five_golden_raw()
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            metrics, replays, sessions = run_diagnosis(raw, seed=42)
        self.assertEqual(caught, [])

        self.assertTrue(metrics["audit"]["counts_match"])
        self.assertEqual(metrics["summary"]["total_sessions"], 5)
        self.assertEqual(metrics["summary"]["probe_sessions"], 0)
        self.assertEqual(
            metrics["summary"]["exit_counts"],
            {"converted": 1, "good_exit": 1, "casual_exit": 1, "friction_exit": 2},
        )
        by_visit = {s["visitId"]: s for s in sessions}
        self.assertEqual(by_visit["v_s1"]["exit_class"], "casual_exit")
        self.assertEqual(by_visit["v_s1"]["active_dwell_ms"], 1000)

        self.assertEqual(by_visit["v_s2"]["exit_class"], "good_exit")
        self.assertEqual(by_visit["v_s2"]["article_max_scroll_pct"], 80.0)
        self.assertGreaterEqual(by_visit["v_s2"]["active_dwell_ms"], 30000)

        self.assertEqual(by_visit["v_s3"]["exit_class"], "friction_exit")
        self.assertEqual(by_visit["v_s3"]["friction_reason"], "ask_hesitation_no_send")

        self.assertEqual(by_visit["v_s4"]["exit_class"], "friction_exit")
        self.assertEqual(by_visit["v_s4"]["friction_reason"], "intake_client_abort")

        self.assertEqual(by_visit["v_s5"]["exit_class"], "converted")
        self.assertTrue(by_visit["v_s5"]["converted"])

        self.assertEqual(metrics["audit"]["ask_send_client"], 1)
        self.assertEqual(metrics["audit"]["intake_server_terminal"], 1)
        self.assertEqual(metrics["audit"]["intake_client_aborts"], 1)
        self.assertEqual(metrics["audit"]["matched_client_request_ids"], ["req-scenario-4"])

        self.assertEqual(len(replays), 2)
        replay_visits = {r["visitId"] for r in replays}
        self.assertEqual(replay_visits, {"v_s3", "v_s4"})

    def test_module_a_counts_mismatch_tools_vs_article_and_vis_missing_warning(self) -> None:
        base = 1_700_000_000_000
        # 2 non-probe sessions: 1 has vis:hidden, 1 misses vis:hidden => 0.50 > 0.30 warning
        # Also include an article ask_send which MUST NOT count as tools ask_send mismatch
        je = [
            _make_ev("e1", "v1", "nav", base, "/tools", "a1"),
            _make_ev("e2", "v1", "act", base + 500, "/tools", "a1", {"action": "ask_send", "surface": "tools", "clientRequestId": "req-t1"}),
            _make_ev("e3", "v2", "nav", base + 2000, "/posts/x", "a2"),
            _make_ev("e4", "v2", "act", base + 2500, "/posts/x", "a2", {"action": "ask_send", "surface": "article", "clientRequestId": "req-art1"}),
            _make_ev("e5", "v2", "vis", base + 3000, "/posts/x", "a2", {"state": "hidden"}),
        ]
        ie = [
            {
                "id": "in1",
                "eventId": "eid_in1",
                "at": _iso(base + 800),
                "receivedAt": _iso(base + 800),
                "event": "success",
                "failCode": None,
                "props": {"visitId": "v1", "clientRequestId": "req-t1"},
            },
            # Pre-execution validation failure without clientRequestId should not be flagged as unmatched server intake
            {
                "id": "in_val",
                "eventId": "eid_in_val",
                "at": _iso(base + 900),
                "receivedAt": _iso(base + 900),
                "event": "fail",
                "failCode": "validation-error",
                "props": {"visitId": "v1"},
            },
        ]
        raw = _wrap_raw(je, intake_events=ie, count_overrides={"journeyEvents": 99})
        sessions = reconstruct_sessions(raw)["sessions"]
        audit = audit_raw_export(raw, sessions)

        self.assertFalse(audit["counts_match"])
        self.assertEqual(audit["mismatches"][0]["table"], "journeyEvents")
        self.assertEqual(audit["ask_send_client"], 1)
        self.assertEqual(audit["matched_client_request_ids"], ["req-t1"])
        self.assertEqual(audit["unmatched_client_sends"], [])
        self.assertEqual(audit["unmatched_server_intakes"], [])
        self.assertAlmostEqual(audit["vis_hidden_missing_rate"], 0.5)
        self.assertIn("high_vis_hidden_missing_rate", audit["warnings"])
        self.assertIn("meta_counts_mismatch", audit["warnings"])

    def test_module_a_api_log_non_json_resilience(self) -> None:
        log_lines = [
            "==== api start 2026-12-28 ====",
            "",
            "{malformed json line",
            json.dumps({"msg": "startup_ok", "route": "/intake/stream"}),
            json.dumps({"msg": "http_request", "route": "/health", "interrupted": False}),
            json.dumps({"msg": "http_request", "route": "/intake/stream", "interrupted": False}),
            json.dumps({"msg": "http_request", "route": "/intake/stream", "interrupted": True}),
            json.dumps({"msg": "http_request", "route": "/intake", "interrupted": False}),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            log_path = Path(tmp) / "api.log"
            log_path.write_text("\n".join(log_lines) + "\n", encoding="utf-8")
            parsed = parse_api_log(log_path)

        self.assertTrue(parsed["api_log_present"])
        self.assertEqual(parsed["api_log_intake_requests"], 3)
        self.assertEqual(parsed["api_log_intake_interrupted"], 1)

    def test_module_b_vis_collapse_unclosed_cap_background_gap_probe_and_visitor_type(self) -> None:
        base = 1_700_000_000_000
        je = [
            # Visit 1: duplicate visible + duplicate hidden (visibilitychange + pagehide) + background gap + unclosed visible capped at scroll/act
            _make_ev("a1", "v_complex", "perf", base, "/", "anon_repeat"),
            _make_ev("a2", "v_complex", "nav", base, "/", "anon_repeat"),
            _make_ev("a3", "v_complex", "vis", base, "/", "anon_repeat", {"state": "visible"}),
            _make_ev("a4", "v_complex", "vis", base + 200, "/", "anon_repeat", {"state": "visible"}),
            _make_ev("a5", "v_complex", "vis", base + 5000, "/", "anon_repeat", {"state": "hidden", "reason": "visibilitychange"}),
            _make_ev("a6", "v_complex", "vis", base + 5005, "/", "anon_repeat", {"state": "hidden", "reason": "pagehide"}),
            # 60s background gap excluded
            _make_ev("a7", "v_complex", "vis", base + 65_000, "/", "anon_repeat", {"state": "visible"}),
            # No trailing hidden; last event at +68_000 => +3000ms active => total 5000 + 3000 = 8000ms
            _make_ev("a8", "v_complex", "act", base + 68_000, "/", "anon_repeat", {"action": "copy"}),

            # Visit 2: same anon_repeat later => returning
            _make_ev("b1", "v_return", "nav", base + 200_000, "/", "anon_repeat"),
            _make_ev("b2", "v_return", "vis", base + 201_000, "/", "anon_repeat", {"state": "hidden"}),

            # Visit 3: unknown anonIdHash
            _make_ev("c1", "v_anon_null", "nav", base + 300_000, "/", None),
            _make_ev("c2", "v_anon_null", "vis", base + 301_000, "/", None, {"state": "hidden"}),

            # Visit 4: probe (<300ms, 0 act, 0 scroll)
            _make_ev("p1", "v_probe", "perf", base + 400_000, "/", "anon_probe"),
            _make_ev("p2", "v_probe", "nav", base + 400_100, "/", "anon_probe"),
        ]
        raw = _wrap_raw(je)
        sessions = {s["visitId"]: s for s in reconstruct_sessions(raw)["sessions"]}

        self.assertEqual(sessions["v_complex"]["active_dwell_ms"], 8000)
        self.assertEqual(sessions["v_complex"]["visitor_type"], "new")
        self.assertFalse(sessions["v_complex"]["has_vis_hidden"] is False)
        self.assertEqual(sessions["v_complex"]["exit_class"], "converted")

        self.assertEqual(sessions["v_return"]["visitor_type"], "returning")
        self.assertEqual(sessions["v_return"]["active_dwell_ms"], 1000)

        self.assertEqual(sessions["v_anon_null"]["visitor_type"], "unknown")
        self.assertTrue(sessions["v_probe"]["is_probe"])
        self.assertEqual(sessions["v_probe"]["exit_class"], "probe")

    def test_module_c_en_posts_localization_precedence_and_threshold_reclassification(self) -> None:
        base = 1_700_000_000_000
        je = [
            # /en/posts/alpha with 70% scroll and 10s dwell -> good_exit at default 65%, casual_exit if threshold raised to 80%
            _make_ev("e1", "v_en", "nav", base, "/en/posts/alpha", "a_en"),
            _make_ev("e2", "v_en", "vis", base, "/en/posts/alpha", "a_en", {"state": "visible"}),
            _make_ev("e3", "v_en", "scroll", base + 5000, "/en/posts/alpha", "a_en", {"points": [[5000, 70]]}),
            _make_ev("e4", "v_en", "vis", base + 10_000, "/en/posts/alpha", "a_en", {"state": "hidden"}),

            # Precedence: slow LCP bounce WITH later outbound_link -> converted (has conversion),
            # vs slow LCP bounce without conversion -> friction_exit,
            # vs JS error followed by later copy -> converted, vs JS error without conversion -> friction_exit
            _make_ev("f1", "v_err_only", "perf", base + 20_000, "/posts/beta", "a_err", {"lcpMs": 800}),
            _make_ev("f2", "v_err_only", "err", base + 21_000, "/posts/beta", "a_err", {"kind": "onerror", "message": "Boom"}),
            _make_ev("f3", "v_err_only", "scroll", base + 22_000, "/posts/beta", "a_err", {"points": [[2000, 90]]}),
            _make_ev("f4", "v_err_only", "vis", base + 25_000, "/posts/beta", "a_err", {"state": "hidden"}),

            _make_ev("g1", "v_err_then_conv", "nav", base + 40_000, "/me", "a_ec"),
            _make_ev("g2", "v_err_then_conv", "err", base + 41_000, "/me", "a_ec", {"kind": "onerror", "message": "Minor"}),
            _make_ev("g3", "v_err_then_conv", "act", base + 42_000, "/me", "a_ec", {"action": "copy"}),
            _make_ev("g4", "v_err_then_conv", "vis", base + 43_000, "/me", "a_ec", {"state": "hidden"}),

            _make_ev("h1", "v_slow_bounce", "perf", base + 60_000, "/", "a_sb", {"lcpMs": 4500, "ttfbMs": 200}),
            _make_ev("h2", "v_slow_bounce", "vis", base + 60_000, "/", "a_sb", {"state": "visible"}),
            _make_ev("h3", "v_slow_bounce", "vis", base + 62_000, "/", "a_sb", {"state": "hidden"}),
        ]
        raw = _wrap_raw(je)

        default_s = {s["visitId"]: s for s in reconstruct_sessions(raw, Thresholds())["sessions"]}
        self.assertEqual(default_s["v_en"]["landing_page"], "/posts/:slug")
        self.assertEqual(default_s["v_en"]["locale"], "en")
        self.assertEqual(default_s["v_en"]["exit_class"], "good_exit")
        self.assertEqual(default_s["v_err_only"]["exit_class"], "friction_exit")
        self.assertEqual(default_s["v_err_then_conv"]["exit_class"], "converted")
        self.assertEqual(default_s["v_slow_bounce"]["exit_class"], "friction_exit")

        strict_s = {
            s["visitId"]: s
            for s in reconstruct_sessions(
                raw,
                Thresholds(article_good_scroll_pct=85, bounce_max_active_ms=1500),
            )["sessions"]
        }
        self.assertEqual(strict_s["v_en"]["exit_class"], "casual_exit")
        self.assertEqual(strict_s["v_slow_bounce"]["exit_class"], "casual_exit")

    def test_module_d_wilson_ci_and_insufficient_sample(self) -> None:
        small = wilson_ci(3, 10)
        self.assertTrue(small["insufficient_sample"])
        self.assertAlmostEqual(small["rate"], 0.3)
        self.assertGreater(small["ci_high"], small["rate"])
        self.assertLess(small["ci_low"], small["rate"])

        large = wilson_ci(10, 20)
        self.assertFalse(large["insufficient_sample"])
        self.assertAlmostEqual(large["rate"], 0.5)
        self.assertAlmostEqual(large["ci_low"], 0.299298, places=4)
        self.assertAlmostEqual(large["ci_high"], 0.700702, places=4)

        strata = compute_strata(reconstruct_sessions(_five_golden_raw())["sessions"])
        self.assertIn("referrer_group", strata)
        self.assertIn("visitor_type", strata)
        self.assertIn("device_inapp", strata)
        self.assertIn("landing_page", strata)
        self.assertTrue(strata["landing_page"]["/tools"]["friction_rate"]["insufficient_sample"])

    def test_module_e_markov_with_cycles_and_survival_curves(self) -> None:
        base = 1_700_000_000_000
        # Cyclic sessions: HOME <-> POST_READ, plus conversion and friction, and /tools patience attempts
        je = [
            # Session 1: cycle HOME -> POST_READ -> HOME -> ME_VIEW -> CONVERTED
            _make_ev("m1_1", "vm1", "nav", base, "/", "am1"),
            _make_ev("m1_2", "vm1", "nav", base + 1000, "/posts/a", "am1"),
            _make_ev("m1_3", "vm1", "scroll", base + 2000, "/posts/a", "am1", {"points": [[1000, 50]]}),
            _make_ev("m1_4", "vm1", "nav", base + 3000, "/", "am1"),
            _make_ev("m1_5", "vm1", "nav", base + 4000, "/me", "am1"),
            _make_ev("m1_6", "vm1", "act", base + 5000, "/me", "am1", {"action": "outbound_link"}),
            _make_ev("m1_7", "vm1", "vis", base + 6000, "/me", "am1", {"state": "hidden"}),

            # Session 2: POST_READ missing vis:hidden at 40% scroll (right-censored!)
            _make_ev("m2_1", "vm2", "nav", base + 20_000, "/posts/b", "am2"),
            _make_ev("m2_2", "vm2", "vis", base + 20_000, "/posts/b", "am2", {"state": "visible"}),
            _make_ev("m2_3", "vm2", "scroll", base + 28_000, "/posts/b", "am2", {"points": [[8000, 40]]}),

            # Session 3: /tools ask_send got first chunk at 1.2s (right-censored) + lingered 6s -> good_exit
            _make_ev("m3_1", "vm3", "nav", base + 40_000, "/tools", "am3"),
            _make_ev("m3_2", "vm3", "vis", base + 40_000, "/tools", "am3", {"state": "visible"}),
            _make_ev("m3_3", "vm3", "act", base + 41_000, "/tools", "am3", {"action": "ask_send", "surface": "tools", "clientRequestId": "req-fast"}),
            _make_ev("m3_4", "vm3", "act", base + 42_200, "/tools", "am3", {"action": "ask_first_chunk", "surface": "tools", "clientRequestId": "req-fast"}),
            _make_ev("m3_5", "vm3", "vis", base + 49_000, "/tools", "am3", {"state": "hidden"}),

            # Session 4: /tools ask_send aborted at 2.0s before first chunk (event=1) -> friction_exit
            _make_ev("m4_1", "vm4", "nav", base + 60_000, "/tools", "am4"),
            _make_ev("m4_2", "vm4", "vis", base + 60_000, "/tools", "am4", {"state": "visible"}),
            _make_ev("m4_3", "vm4", "act", base + 61_000, "/tools", "am4", {"action": "ask_send", "surface": "tools", "clientRequestId": "req-abort"}),
            _make_ev("m4_4", "vm4", "act", base + 63_000, "/tools", "am4", {"action": "ask_stop", "surface": "tools", "clientRequestId": "req-abort"}),
            _make_ev("m4_5", "vm4", "vis", base + 64_000, "/tools", "am4", {"state": "hidden"}),
        ]
        ie = [
            {
                "id": "in_fast",
                "eventId": "eid_in_fast",
                "at": _iso(base + 43_000),
                "receivedAt": _iso(base + 43_000),
                "event": "success",
                "failCode": None,
                "props": {"visitId": "vm3", "clientRequestId": "req-fast", "firstChunkMs": 1200, "elapsedMs": 2000, "interrupted": False, "answer": "Done"},
            },
            {
                "id": "in_abort",
                "eventId": "eid_in_abort",
                "at": _iso(base + 63_000),
                "receivedAt": _iso(base + 63_000),
                "event": "fail",
                "failCode": "client-abort",
                "props": {"visitId": "vm4", "clientRequestId": "req-abort", "waitMs": 2000, "firstChunkMs": None, "interrupted": True, "answer": None},
            },
        ]
        raw = _wrap_raw(je, intake_events=ie)
        sessions = reconstruct_sessions(raw)["sessions"]

        markov = compute_markov(sessions)
        self.assertEqual(markov["solver"], "gaussian_elimination")
        self.assertIn("POST_READ", markov["transitions"]["HOME"])
        self.assertIn("HOME", markov["transitions"]["POST_READ"])
        # Removing ME_VIEW must drop CONVERTED probability to 0.0 (removal_effect == 1.0)
        self.assertAlmostEqual(markov["removal_effects"]["ME_VIEW"]["converted"]["removal_effect"], 1.0)
        self.assertGreater(markov["removal_effects"]["TOOLS_VIEW"]["converted_or_good"]["removal_effect"], 0.0)

        survival = compute_survival(sessions)
        art = survival["article_reading"]
        self.assertEqual(art["n_sessions"], 2)
        scroll_map = {r["step"]: r for r in art["by_scroll_pct"]}
        # vm2 was right-censored at 40%, vm1 dropped at 50% -> at step 50, survival is still 1.0; at step 60, survival drops to 0.0
        self.assertAlmostEqual(scroll_map[40]["survival"], 1.0)
        self.assertAlmostEqual(scroll_map[50]["survival"], 1.0)
        self.assertAlmostEqual(scroll_map[60]["survival"], 0.0)

        patience = survival["tools_first_chunk_patience"]
        self.assertEqual(patience["n_attempts"], 2)
        self.assertEqual(patience["n_censored"], 1)
        self.assertEqual(patience["n_events"], 1)
        self.assertEqual(len(patience["curve"]), 61)
        p_map = {r["step_sec"]: r for r in patience["curve"]}
        self.assertAlmostEqual(p_map[0.0]["survival"], 1.0)
        self.assertAlmostEqual(p_map[1.5]["survival"], 1.0)
        # Abort at 2.0s drops survival at 2.0s step
        self.assertAlmostEqual(p_map[2.0]["survival"], 0.0)

    def test_module_f_split_half_stable_vs_unstable_and_baseline_post_comparison(self) -> None:
        base = 1_700_000_000_000
        # Build 12 identical /tools friction sessions => both halves have ASK_STARTER => stable
        je_stable: list[dict[str, Any]] = []
        for i in range(12):
            t = base + i * 30_000
            vid = f"vs_{i}"
            je_stable.extend(
                [
                    _make_ev(f"st_{i}_1", vid, "nav", t, "/tools", f"as_{i}"),
                    _make_ev(f"st_{i}_2", vid, "vis", t, "/tools", f"as_{i}", {"state": "visible"}),
                    _make_ev(f"st_{i}_3", vid, "act", t + 1000, "/tools", f"as_{i}", {"action": "ask_focus", "surface": "tools"}),
                    _make_ev(f"st_{i}_4", vid, "act", t + 2000, "/tools", f"as_{i}", {"action": "ask_starter_pick", "surface": "tools"}),
                    _make_ev(f"st_{i}_5", vid, "vis", t + 8000, "/tools", f"as_{i}", {"state": "hidden"}),
                ]
            )
        sessions_stable = reconstruct_sessions(_wrap_raw(je_stable))["sessions"]
        sh_stable = compute_split_half(sessions_stable, seed=42)
        self.assertEqual(sh_stable["stability"], "stable")
        self.assertEqual(sh_stable["top1_half_a"], "ASK_STARTER")
        self.assertEqual(sh_stable["top1_half_b"], "ASK_STARTER")

        # Build 2 divergent single-node friction types (one on /, one on /me) => 2 sessions total -> half A vs half B differ => unstable
        je_unstable = [
            _make_ev("u1_1", "vu1", "perf", base, "/", "au1", {"lcpMs": 5000}),
            _make_ev("u1_2", "vu1", "vis", base, "/", "au1", {"state": "visible"}),
            _make_ev("u1_3", "vu1", "vis", base + 1000, "/", "au1", {"state": "hidden"}),
            _make_ev("u2_1", "vu2", "nav", base + 20_000, "/me", "au2"),
            _make_ev("u2_2", "vu2", "err", base + 21_000, "/me", "au2", {"kind": "onerror", "message": "X"}),
            _make_ev("u2_3", "vu2", "vis", base + 22_000, "/me", "au2", {"state": "hidden"}),
        ]
        sessions_unstable = reconstruct_sessions(_wrap_raw(je_unstable))["sessions"]
        sh_unstable = compute_split_half(sessions_unstable, seed=42)
        self.assertEqual(sh_unstable["stability"], "unstable")

        # Baseline vs Post comparison
        m_base, _, _ = run_diagnosis(_wrap_raw(je_stable), seed=42)
        m_post, _, _ = run_diagnosis(_five_golden_raw(), seed=42)
        comp = compare_metrics(m_base, m_post)
        self.assertIn("overall", comp)
        self.assertIn("friction_exit", comp["overall"])
        self.assertTrue(comp["overall"]["friction_exit"]["insufficient_sample"])
        self.assertLess(comp["overall"]["friction_exit"]["delta_rate"], 0.0)

    def test_cli_jsonl_export_replays_and_comparison_mode(self) -> None:
        raw = _five_golden_raw()
        raw["clues"] = [{"id": "clue_1", "body": "How to start?", "source": "tools", "poolStatus": "open", "anonIdHash": "a_s4", "createdAt": _iso(1_700_000_301_000)}]
        raw["intakeEvents"][1]["props"]["clueId"] = "clue_1"
        raw["meta"]["counts"]["clues"] = 1

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            raw_path = tmp_path / "raw.json"
            raw_path.write_text(json.dumps(raw), encoding="utf-8")

            out1 = tmp_path / "out1"
            jsonl_dir = tmp_path / "jsonl"
            rc = diagnose_main(
                [
                    "--input",
                    str(raw_path),
                    "--out-dir",
                    str(out1),
                    "--jsonl-dir",
                    str(jsonl_dir),
                    "--seed",
                    "42",
                ]
            )
            self.assertEqual(rc, 0)
            self.assertTrue((out1 / "metrics.json").exists())
            self.assertTrue((out1 / "friction_replays.json").exists())

            expected_jsonl = [
                "journey_events.jsonl",
                "intake_events.jsonl",
                "assistant_runs.jsonl",
                "clues.jsonl",
                "search_misses.jsonl",
                "feedbacks.jsonl",
                "likes.jsonl",
                "sessions.jsonl",
            ]
            for name in expected_jsonl:
                p = jsonl_dir / name
                self.assertTrue(p.exists(), f"missing {name}")
                for line in p.read_text(encoding="utf-8").splitlines():
                    json.loads(line)

            replays = json.loads((out1 / "friction_replays.json").read_text(encoding="utf-8"))
            self.assertEqual(len(replays), 2)
            s4_replay = next(r for r in replays if r["visitId"] == "v_s4")
            s4_fail_qa = next(q for q in s4_replay["intake_qa"] if q["event"] == "fail")
            self.assertEqual(s4_fail_qa["question"], "How to start?")
            self.assertEqual(s4_fail_qa["failCode"], "client-abort")
            self.assertGreater(len(s4_replay["timeline"]), 0)

            # Comparison-only CLI invocation
            out2 = tmp_path / "out2"
            rc2 = diagnose_main(
                [
                    "--baseline",
                    str(out1 / "metrics.json"),
                    "--post",
                    str(out1 / "metrics.json"),
                    "--out-dir",
                    str(out2),
                ]
            )
            self.assertEqual(rc2, 0)
            comp = json.loads((out2 / "comparison.json").read_text(encoding="utf-8"))
            self.assertEqual(comp["overall"]["friction_exit"]["delta_rate"], 0.0)

            # Subprocess CLI execution with -W error to ensure zero Python 3.14 warnings
            proc = subprocess.run(
                [
                    sys.executable,
                    "-W",
                    "error",
                    str(ANALYTICS_DIR / "diagnose.py"),
                    "--input",
                    str(raw_path),
                    "--out-dir",
                    str(tmp_path / "out_sub"),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)

    def test_empty_dataset_singular_markov_fallback_and_cli_flags(self) -> None:
        from stats_models import _solve_absorption

        # Empty input must not crash
        metrics, replays, sessions = run_diagnosis(_wrap_raw([]))
        self.assertEqual(metrics["summary"]["total_sessions"], 0)
        self.assertEqual(metrics["split_half"]["stability"], "unstable")
        self.assertEqual(replays, [])
        self.assertEqual(sessions, [])

        # Singular (I - Q) closed cycle must invoke power_iteration_fallback
        q_singular = [[1.0]]
        r_singular = [[0.0, 0.0, 0.0, 0.0]]
        solved, solver = _solve_absorption(q_singular, r_singular)
        self.assertEqual(solver, "power_iteration_fallback")
        self.assertEqual(solved, [[0.0, 0.0, 0.0, 0.0]])

        # CLI with --hesitation-min-ms 20000 reclassifies Scenario 3 (12s dwell) as casual_exit
        raw = _five_golden_raw()
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            raw_path = tmp_path / "raw.json"
            raw_path.write_text(json.dumps(raw), encoding="utf-8")
            out_dir = tmp_path / "out_reclass"
            rc = diagnose_main(
                [
                    "--input",
                    str(raw_path),
                    "--out-dir",
                    str(out_dir),
                    "--hesitation-min-ms",
                    "20000",
                    "--article-good-scroll-pct",
                    "90",
                    "--article-good-dwell-ms",
                    "40000",
                ]
            )
            self.assertEqual(rc, 0)
            m = json.loads((out_dir / "metrics.json").read_text(encoding="utf-8"))
            self.assertEqual(m["summary"]["exit_counts"]["friction_exit"], 1)
            self.assertEqual(m["summary"]["exit_counts"]["good_exit"], 0)
            self.assertEqual(m["summary"]["exit_counts"]["casual_exit"], 3)


if __name__ == "__main__":
    unittest.main()
