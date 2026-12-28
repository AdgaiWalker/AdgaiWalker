"""Module B & Module C: SQLite window-function session reconstruction and query-layer classification.

Pure Python 3 standard library + in-memory sqlite3 only.
All timestamps inside sqlite3 are stored as integer epoch ms (INTEGER) or ISO-8601 TEXT.
"""

from __future__ import annotations

import json
import re
import sqlite3
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

ARTICLE_PATH_RE = re.compile(r"^/(?:en/)?posts/([^/]+)$")
LOCALE_PREFIX_RE = re.compile(r"^/en(?=/|$)")

CONVERSION_ACTIONS = frozenset({"outbound_link", "qr_view", "copy"})
ABORT_FAIL_CODES = frozenset({"client-abort", "timeout", "runtime-error"})

SEARCH_REFERRER_HINTS = (
    "google.",
    "bing.",
    "baidu.",
    "duckduckgo.",
    "yahoo.",
    "sogou.",
    "so.com",
    "yandex.",
    "ecosia.",
    "perplexity.",
    "chatgpt.",
    "claude.",
    "search.brave.",
)

SOCIAL_REFERRER_HINTS = (
    "t.co",
    "twitter.",
    "x.com",
    "weixin",
    "wechat",
    "mp.weixin.qq.com",
    "weibo.",
    "zhihu.",
    "reddit.",
    "news.ycombinator.com",
    "github.com",
    "linkedin.",
    "facebook.",
    "fb.com",
    "instagram.",
    "threads.net",
    "tiktok.",
    "douyin.",
    "bilibili.",
    "xiaohongshu.",
    "v2ex.",
    "okjike.",
)

OWN_HOSTS = frozenset({"iwalk.pro", "www.iwalk.pro", "localhost", "127.0.0.1"})


@dataclass(frozen=True)
class Thresholds:
    bounce_max_active_ms: int = 5000
    article_good_scroll_pct: int = 65
    article_good_dwell_ms: int = 30000
    hesitation_min_ms: int = 5000


def parse_iso_ms(value: Any) -> int | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if value > 0:
            return int(round(value))
        return None
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(round(dt.timestamp() * 1000))


def normalize_path_bucket(path: str | None) -> tuple[str, str]:
    """Return (normalized_bucket, locale) for a raw URL pathname."""
    if not path or not isinstance(path, str):
        return "/", "zh"
    clean = path.split("?", 1)[0].split("#", 1)[0].strip()
    if not clean.startswith("/"):
        clean = "/" + clean
    if len(clean) > 1 and clean.endswith("/"):
        clean = clean[:-1]

    locale = "en" if LOCALE_PREFIX_RE.match(clean) else "zh"
    stripped = LOCALE_PREFIX_RE.sub("", clean) or "/"

    if ARTICLE_PATH_RE.match(clean):
        return "/posts/:slug", locale
    if stripped in ("/", "/posts", "/tools", "/me", "/graph"):
        return stripped, locale
    return stripped, locale


def is_article_path(path: str | None) -> bool:
    if not path or not isinstance(path, str):
        return False
    clean = path.split("?", 1)[0].split("#", 1)[0].strip()
    if len(clean) > 1 and clean.endswith("/"):
        clean = clean[:-1]
    return bool(ARTICLE_PATH_RE.match(clean))


def path_to_markov_state(path: str | None) -> str:
    bucket, _ = normalize_path_bucket(path)
    if bucket == "/":
        return "HOME"
    if bucket == "/posts":
        return "POST_LIST"
    if bucket == "/posts/:slug":
        return "POST_READ"
    if bucket == "/tools":
        return "TOOLS_VIEW"
    if bucket == "/me":
        return "ME_VIEW"
    if bucket == "/graph":
        return "GRAPH_VIEW"
    return "OTHER_PAGE"


def classify_referrer_group(
    referrer_host: str | None,
    utm_source: str | None,
    utm_medium: str | None,
) -> str:
    host = (referrer_host or "").strip().lower()
    source = (utm_source or "").strip().lower()
    medium = (utm_medium or "").strip().lower()

    if host in OWN_HOSTS:
        host = ""

    if not host and not source:
        return "direct"

    combined = f"{host} {source}".strip()
    if any(hint in combined for hint in SEARCH_REFERRER_HINTS) or medium in (
        "organic",
        "search",
        "cpc",
        "sem",
    ):
        return "search"

    if any(hint in combined for hint in SOCIAL_REFERRER_HINTS) or medium in (
        "social",
        "social-media",
        "community",
    ):
        return "social"

    return "other"


def _compute_overlap_ms(
    active_intervals: list[tuple[int, int]],
    path_intervals: list[tuple[int, int, str]],
) -> int:
    total = 0
    for a_start, a_end in active_intervals:
        if a_end <= a_start:
            continue
        for p_start, p_end, p_path in path_intervals:
            if not is_article_path(p_path):
                continue
            start = max(a_start, p_start)
            end = min(a_end, p_end)
            if end > start:
                total += end - start
    return total


def _init_sqlite_db() -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.executescript(
        """
        CREATE TABLE journey_events (
            seq_input INTEGER PRIMARY KEY,
            id TEXT NOT NULL,
            event_id TEXT,
            visit_id TEXT NOT NULL,
            anon_id_hash TEXT,
            event_type TEXT NOT NULL,
            client_ts INTEGER NOT NULL,
            received_at_ms INTEGER NOT NULL,
            at_iso TEXT NOT NULL,
            received_at_iso TEXT NOT NULL,
            path TEXT NOT NULL,
            vis_state TEXT,
            props_json TEXT NOT NULL
        );

        CREATE INDEX idx_je_visit_ts ON journey_events(visit_id, client_ts, received_at_ms, id);
        CREATE INDEX idx_je_anon ON journey_events(anon_id_hash);

        CREATE TABLE scroll_points (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            visit_id TEXT NOT NULL,
            path TEXT NOT NULL,
            point_ts INTEGER NOT NULL,
            scroll_pct REAL NOT NULL
        );
        """
    )
    return conn


def reconstruct_sessions(
    raw_data: dict[str, Any],
    thresholds: Thresholds | None = None,
) -> dict[str, Any]:
    """Reconstruct ordered visitor sessions using sqlite3 window functions and classify exits."""
    if thresholds is None:
        thresholds = Thresholds()

    journey_events: list[dict[str, Any]] = list(raw_data.get("journeyEvents") or [])
    intake_events: list[dict[str, Any]] = list(raw_data.get("intakeEvents") or [])
    assistant_runs: list[dict[str, Any]] = list(raw_data.get("assistantRuns") or [])

    conn = _init_sqlite_db()
    try:
        rows_to_insert: list[tuple[Any, ...]] = []
        raw_by_id: dict[str, dict[str, Any]] = {}

        for idx, ev in enumerate(journey_events):
            ev_id = str(ev.get("id") or f"ev_{idx}")
            raw_by_id[ev_id] = ev
            props = ev.get("props")
            if not isinstance(props, dict):
                props = {}
            visit_id = props.get("visitId")
            if not isinstance(visit_id, str) or not visit_id.strip():
                visit_id = f"__unknown_visit_{ev_id}"
            anon_hash = props.get("anonIdHash")
            if not isinstance(anon_hash, str) or not anon_hash.strip():
                anon_hash = None
            else:
                anon_hash = anon_hash.strip()

            at_iso = str(ev.get("at") or "")
            received_iso = str(ev.get("receivedAt") or at_iso)
            received_ms = parse_iso_ms(received_iso)
            if received_ms is None:
                received_ms = parse_iso_ms(at_iso) or 0
            client_ts = parse_iso_ms(props.get("clientTs"))
            if client_ts is None:
                client_ts = parse_iso_ms(at_iso)
            if client_ts is None:
                client_ts = received_ms

            path = props.get("path")
            if not isinstance(path, str) or not path.strip():
                path = "/"
            event_type = str(ev.get("event") or "")
            vis_state = None
            if event_type == "vis":
                raw_state = props.get("state")
                if raw_state in ("visible", "hidden"):
                    vis_state = raw_state

            rows_to_insert.append(
                (
                    idx,
                    ev_id,
                    ev.get("eventId"),
                    visit_id,
                    anon_hash,
                    event_type,
                    int(client_ts),
                    int(received_ms),
                    at_iso,
                    received_iso,
                    path,
                    vis_state,
                    json.dumps(props, ensure_ascii=False),
                )
            )

        conn.executemany(
            """
            INSERT INTO journey_events (
                seq_input, id, event_id, visit_id, anon_id_hash, event_type,
                client_ts, received_at_ms, at_iso, received_at_iso, path, vis_state, props_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            rows_to_insert,
        )

        # Ordered events with running last nav timestamp and session sequence number
        ordered_rows = conn.execute(
            """
            WITH ordered AS (
                SELECT
                    seq_input,
                    id,
                    event_id,
                    visit_id,
                    anon_id_hash,
                    event_type,
                    client_ts,
                    received_at_ms,
                    at_iso,
                    received_at_iso,
                    path,
                    vis_state,
                    props_json,
                    ROW_NUMBER() OVER (
                        PARTITION BY visit_id
                        ORDER BY client_ts ASC, received_at_ms ASC, id ASC
                    ) AS seq_num,
                    FIRST_VALUE(client_ts) OVER (
                        PARTITION BY visit_id
                        ORDER BY client_ts ASC, received_at_ms ASC, id ASC
                    ) AS first_client_ts,
                    MAX(CASE WHEN event_type = 'nav' THEN client_ts ELSE NULL END) OVER (
                        PARTITION BY visit_id
                        ORDER BY client_ts ASC, received_at_ms ASC, id ASC
                        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                    ) AS last_nav_ts
                FROM journey_events
            )
            SELECT
                *,
                COALESCE(last_nav_ts, first_client_ts) AS nav_anchor_ts
            FROM ordered
            ORDER BY visit_id ASC, seq_num ASC
            """
        ).fetchall()

        # Expand scroll points using nav_anchor_ts so lastEventTs and max_scroll_pct are exact
        scroll_inserts: list[tuple[Any, ...]] = []
        events_by_visit: dict[str, list[dict[str, Any]]] = {}

        for row in ordered_rows:
            props = json.loads(row["props_json"])
            ev_dict = {
                "id": row["id"],
                "eventId": row["event_id"],
                "visitId": row["visit_id"],
                "anonIdHash": row["anon_id_hash"],
                "event": row["event_type"],
                "clientTs": int(row["client_ts"]),
                "receivedAtMs": int(row["received_at_ms"]),
                "at": row["at_iso"],
                "receivedAt": row["received_at_iso"],
                "path": row["path"],
                "visState": row["vis_state"],
                "seq": int(row["seq_num"]),
                "navAnchorTs": int(row["nav_anchor_ts"]),
                "props": props,
            }
            events_by_visit.setdefault(row["visit_id"], []).append(ev_dict)

            if row["event_type"] == "scroll":
                points = props.get("points")
                if isinstance(points, list):
                    for pt in points:
                        if isinstance(pt, (list, tuple)) and len(pt) >= 2:
                            try:
                                offset_ms = max(0, int(round(float(pt[0]))))
                                pct = max(0.0, min(100.0, float(pt[1])))
                            except (TypeError, ValueError):
                                continue
                            point_ts = max(
                                int(row["nav_anchor_ts"]) + offset_ms,
                                int(row["client_ts"]),
                            ) if offset_ms == 0 else int(row["nav_anchor_ts"]) + offset_ms
                            scroll_inserts.append(
                                (row["visit_id"], row["path"], point_ts, pct)
                            )

        if scroll_inserts:
            conn.executemany(
                "INSERT INTO scroll_points (visit_id, path, point_ts, scroll_pct) VALUES (?, ?, ?, ?)",
                scroll_inserts,
            )

        # Compute session bounds, visitor_type, active_intervals, and activeDwellMs via SQL window functions
        session_summary_rows = conn.execute(
            """
            WITH visit_bounds AS (
                SELECT
                    je.visit_id,
                    MIN(je.client_ts) AS first_event_ts,
                    MAX(
                        MAX(je.client_ts),
                        COALESCE((SELECT MAX(sp.point_ts) FROM scroll_points sp WHERE sp.visit_id = je.visit_id), 0)
                    ) AS last_event_ts,
                    COUNT(*) AS event_count,
                    SUM(CASE WHEN je.event_type = 'act' THEN 1 ELSE 0 END) AS act_count,
                    COALESCE((SELECT COUNT(*) FROM scroll_points sp WHERE sp.visit_id = je.visit_id), 0) AS scroll_point_count,
                    SUM(CASE WHEN je.event_type = 'vis' AND je.vis_state = 'hidden' THEN 1 ELSE 0 END) AS vis_hidden_count,
                    MAX(je.anon_id_hash) AS anon_id_hash
                FROM journey_events je
                GROUP BY je.visit_id
            ),
            visitor_ranked AS (
                SELECT
                    vb.*,
                    CASE
                        WHEN vb.anon_id_hash IS NULL OR vb.anon_id_hash = '' THEN 'unknown'
                        WHEN ROW_NUMBER() OVER (
                            PARTITION BY vb.anon_id_hash
                            ORDER BY vb.first_event_ts ASC, vb.visit_id ASC
                        ) = 1 THEN 'new'
                        ELSE 'returning'
                    END AS visitor_type
                FROM visit_bounds vb
            )
            SELECT * FROM visitor_ranked
            ORDER BY first_event_ts ASC, visit_id ASC
            """
        ).fetchall()

        # SQL window function vis collapse & active interval pairing
        active_interval_rows = conn.execute(
            """
            WITH visit_bounds AS (
                SELECT
                    je.visit_id,
                    MIN(je.client_ts) AS first_event_ts,
                    MAX(
                        MAX(je.client_ts),
                        COALESCE((SELECT MAX(sp.point_ts) FROM scroll_points sp WHERE sp.visit_id = je.visit_id), 0)
                    ) AS last_event_ts
                FROM journey_events je
                GROUP BY je.visit_id
            ),
            ordered_vis AS (
                SELECT
                    je.visit_id,
                    je.client_ts AS ts,
                    ROW_NUMBER() OVER (
                        PARTITION BY je.visit_id
                        ORDER BY je.client_ts ASC, je.received_at_ms ASC, je.id ASC
                    ) AS seq,
                    je.vis_state AS state
                FROM journey_events je
                WHERE je.event_type = 'vis' AND je.vis_state IN ('visible', 'hidden')
            ),
            first_vis AS (
                SELECT visit_id, state AS first_state
                FROM ordered_vis
                WHERE seq = 1
            ),
            vis_with_implicit AS (
                SELECT visit_id, ts, seq, state FROM ordered_vis
                UNION ALL
                SELECT
                    vb.visit_id,
                    vb.first_event_ts AS ts,
                    0 AS seq,
                    'visible' AS state
                FROM visit_bounds vb
                LEFT JOIN first_vis fv ON fv.visit_id = vb.visit_id
                WHERE fv.first_state IS NULL OR fv.first_state = 'hidden'
            ),
            vis_lagged AS (
                SELECT
                    visit_id,
                    ts,
                    seq,
                    state,
                    LAG(state) OVER (
                        PARTITION BY visit_id
                        ORDER BY ts ASC, seq ASC
                    ) AS prev_state
                FROM vis_with_implicit
            ),
            vis_collapsed AS (
                SELECT visit_id, ts, seq, state
                FROM vis_lagged
                WHERE prev_state IS NULL OR state != prev_state
            ),
            vis_paired AS (
                SELECT
                    vc.visit_id,
                    vc.ts AS start_ts,
                    vc.state,
                    LEAD(vc.ts) OVER (
                        PARTITION BY vc.visit_id
                        ORDER BY vc.ts ASC, vc.seq ASC
                    ) AS next_ts,
                    LEAD(vc.state) OVER (
                        PARTITION BY vc.visit_id
                        ORDER BY vc.ts ASC, vc.seq ASC
                    ) AS next_state,
                    vb.last_event_ts
                FROM vis_collapsed vc
                JOIN visit_bounds vb ON vb.visit_id = vc.visit_id
            )
            SELECT
                visit_id,
                start_ts,
                CASE
                    WHEN next_ts IS NOT NULL THEN next_ts
                    ELSE last_event_ts
                END AS end_ts
            FROM vis_paired
            WHERE state = 'visible'
              AND (CASE WHEN next_ts IS NOT NULL THEN next_ts ELSE last_event_ts END) > start_ts
            ORDER BY visit_id ASC, start_ts ASC
            """
        ).fetchall()

        # Nav path intervals via SQL LEAD window function
        nav_interval_rows = conn.execute(
            """
            WITH visit_bounds AS (
                SELECT
                    je.visit_id,
                    MIN(je.client_ts) AS first_event_ts,
                    MAX(
                        MAX(je.client_ts),
                        COALESCE((SELECT MAX(sp.point_ts) FROM scroll_points sp WHERE sp.visit_id = je.visit_id), 0)
                    ) AS last_event_ts
                FROM journey_events je
                GROUP BY je.visit_id
            ),
            nav_events AS (
                SELECT
                    je.visit_id,
                    je.client_ts AS ts,
                    ROW_NUMBER() OVER (
                        PARTITION BY je.visit_id
                        ORDER BY je.client_ts ASC, je.received_at_ms ASC, je.id ASC
                    ) AS nav_seq,
                    je.path
                FROM journey_events je
                WHERE je.event_type = 'nav'
            ),
            first_path AS (
                SELECT
                    je.visit_id,
                    je.path,
                    ROW_NUMBER() OVER (
                        PARTITION BY je.visit_id
                        ORDER BY je.client_ts ASC, je.received_at_ms ASC, je.id ASC
                    ) AS rn
                FROM journey_events je
            ),
            nav_with_fallback AS (
                SELECT visit_id, ts, nav_seq, path FROM nav_events
                UNION ALL
                SELECT vb.visit_id, vb.first_event_ts AS ts, 0 AS nav_seq, fp.path
                FROM visit_bounds vb
                JOIN first_path fp ON fp.visit_id = vb.visit_id AND fp.rn = 1
                WHERE NOT EXISTS (SELECT 1 FROM nav_events ne WHERE ne.visit_id = vb.visit_id)
            ),
            nav_paired AS (
                SELECT
                    n.visit_id,
                    n.ts AS start_ts,
                    COALESCE(
                        LEAD(n.ts) OVER (PARTITION BY n.visit_id ORDER BY n.ts ASC, n.nav_seq ASC),
                        vb.last_event_ts + 1
                    ) AS end_ts,
                    n.path
                FROM nav_with_fallback n
                JOIN visit_bounds vb ON vb.visit_id = n.visit_id
            )
            SELECT visit_id, start_ts, end_ts, path
            FROM nav_paired
            ORDER BY visit_id ASC, start_ts ASC
            """
        ).fetchall()

        active_intervals_by_visit: dict[str, list[tuple[int, int]]] = {}
        for row in active_interval_rows:
            active_intervals_by_visit.setdefault(row["visit_id"], []).append(
                (int(row["start_ts"]), int(row["end_ts"]))
            )

        nav_intervals_by_visit: dict[str, list[tuple[int, int, str]]] = {}
        for row in nav_interval_rows:
            nav_intervals_by_visit.setdefault(row["visit_id"], []).append(
                (int(row["start_ts"]), int(row["end_ts"]), str(row["path"]))
            )

        # Index intakeEvents and assistantRuns by visitId and clientRequestId for linking
        intakes_by_visit: dict[str, list[dict[str, Any]]] = {}
        intakes_by_req: dict[str, list[dict[str, Any]]] = {}
        for item in intake_events:
            props = item.get("props") if isinstance(item.get("props"), dict) else {}
            vid = props.get("visitId")
            req_id = props.get("clientRequestId")
            if isinstance(vid, str) and vid.strip():
                intakes_by_visit.setdefault(vid.strip(), []).append(item)
            if isinstance(req_id, str) and req_id.strip():
                intakes_by_req.setdefault(req_id.strip(), []).append(item)

        runs_by_anon: dict[str, list[dict[str, Any]]] = {}
        for run in assistant_runs:
            ah = run.get("anonIdHash")
            if isinstance(ah, str) and ah.strip():
                runs_by_anon.setdefault(ah.strip(), []).append(run)

        sessions: list[dict[str, Any]] = []
        for srow in session_summary_rows:
            visit_id = str(srow["visit_id"])
            anon_hash = srow["anon_id_hash"]
            first_ts = int(srow["first_event_ts"])
            last_ts = int(srow["last_event_ts"])
            span_ms = max(0, last_ts - first_ts)
            event_count = int(srow["event_count"])
            act_count = int(srow["act_count"])
            scroll_point_count = int(srow["scroll_point_count"])
            vis_hidden_count = int(srow["vis_hidden_count"])
            visitor_type = str(srow["visitor_type"])

            is_probe = (span_ms < 300) and (act_count == 0) and (scroll_point_count == 0)

            intervals = active_intervals_by_visit.get(visit_id, [])
            active_dwell_ms = sum(end - start for start, end in intervals)

            nav_intervals = nav_intervals_by_visit.get(visit_id, [])
            article_active_dwell_ms = _compute_overlap_ms(intervals, nav_intervals)

            events = events_by_visit.get(visit_id, [])

            # Extract perf, scroll, act, err metadata
            perf_data: dict[str, Any] = {}
            landing_raw = "/"
            for ev in events:
                if ev["event"] == "nav":
                    landing_raw = ev["path"]
                    break
            else:
                if events:
                    landing_raw = events[0]["path"]

            for ev in events:
                if ev["event"] == "perf":
                    perf_data = dict(ev["props"])
                    if ev["path"] and landing_raw == "/":
                        landing_raw = ev["path"]
                    break

            landing_page, locale = normalize_path_bucket(landing_raw)
            viewport = str(perf_data.get("viewport") or "unknown")
            in_app = str(perf_data.get("inAppBrowser") or "none")
            device_inapp = f"{viewport}:{in_app}"
            referrer_host = perf_data.get("referrerHost")
            utm_source = perf_data.get("utmSource")
            utm_medium = perf_data.get("utmMedium")
            referrer_group = classify_referrer_group(referrer_host, utm_source, utm_medium)

            scroll_trajectory: list[dict[str, Any]] = []
            max_scroll_pct = 0.0
            article_max_scroll_pct = 0.0
            visited_article = False

            for _, _, p_path in nav_intervals:
                if is_article_path(p_path):
                    visited_article = True

            for ev in events:
                if is_article_path(ev["path"]):
                    visited_article = True
                if ev["event"] == "scroll":
                    pts = ev["props"].get("points")
                    if isinstance(pts, list):
                        for pt in pts:
                            if isinstance(pt, (list, tuple)) and len(pt) >= 2:
                                try:
                                    off = max(0, int(round(float(pt[0]))))
                                    pct = max(0.0, min(100.0, float(pt[1])))
                                except (TypeError, ValueError):
                                    continue
                                pts_ts = int(ev["navAnchorTs"]) + off
                                scroll_trajectory.append(
                                    {
                                        "path": ev["path"],
                                        "offsetMs": off,
                                        "ts": pts_ts,
                                        "scrollPct": pct,
                                    }
                                )
                                if pct > max_scroll_pct:
                                    max_scroll_pct = pct
                                if is_article_path(ev["path"]) and pct > article_max_scroll_pct:
                                    article_max_scroll_pct = pct

            # Collect linked intakeEvents (by visitId or clientRequestId)
            linked_intakes_map: dict[str, dict[str, Any]] = {}
            for item in intakes_by_visit.get(visit_id, []):
                linked_intakes_map[str(item.get("id") or len(linked_intakes_map))] = item
            for ev in events:
                if ev["event"] == "act":
                    req_id = ev["props"].get("clientRequestId")
                    if isinstance(req_id, str) and req_id.strip():
                        for item in intakes_by_req.get(req_id.strip(), []):
                            linked_intakes_map[str(item.get("id") or len(linked_intakes_map))] = item
            linked_intakes = sorted(
                linked_intakes_map.values(),
                key=lambda x: parse_iso_ms(x.get("at")) or parse_iso_ms(x.get("receivedAt")) or 0,
            )

            # Link assistantRuns by anonIdHash falling inside session [first_ts - 1000, last_ts + 5000]
            linked_runs: list[dict[str, Any]] = []
            if anon_hash and anon_hash in runs_by_anon:
                for run in runs_by_anon[anon_hash]:
                    r_ts = parse_iso_ms(run.get("createdAt"))
                    if r_ts is not None and (first_ts - 1000) <= r_ts <= (last_ts + 5000):
                        linked_runs.append(run)

            session_obj: dict[str, Any] = {
                "visitId": visit_id,
                "anonIdHash": anon_hash,
                "visitor_type": visitor_type,
                "is_probe": is_probe,
                "first_event_ts": first_ts,
                "last_event_ts": last_ts,
                "span_ms": span_ms,
                "active_dwell_ms": active_dwell_ms,
                "article_active_dwell_ms": article_active_dwell_ms,
                "active_intervals": intervals,
                "event_count": event_count,
                "act_count": act_count,
                "scroll_point_count": scroll_point_count,
                "has_vis_hidden": vis_hidden_count > 0,
                "vis_hidden_count": vis_hidden_count,
                "landing_path_raw": landing_raw,
                "landing_page": landing_page,
                "locale": locale,
                "referrer_group": referrer_group,
                "referrer_host": referrer_host,
                "utm_source": utm_source,
                "utm_medium": utm_medium,
                "utm_campaign": perf_data.get("utmCampaign"),
                "viewport": viewport,
                "in_app_browser": in_app,
                "device_inapp": device_inapp,
                "perf": {
                    "dnsMs": perf_data.get("dnsMs"),
                    "tlsMs": perf_data.get("tlsMs"),
                    "ttfbMs": perf_data.get("ttfbMs"),
                    "domReadyMs": perf_data.get("domReadyMs"),
                    "lcpMs": perf_data.get("lcpMs"),
                },
                "visited_article": visited_article,
                "max_scroll_pct": round(max_scroll_pct, 2),
                "article_max_scroll_pct": round(article_max_scroll_pct, 2),
                "scroll_trajectory": scroll_trajectory,
                "events": events,
                "linked_intake_events": linked_intakes,
                "linked_assistant_runs": linked_runs,
            }

            classified = classify_session(session_obj, thresholds)
            session_obj.update(classified)
            session_obj["markov_path"] = build_markov_path(session_obj)
            sessions.append(session_obj)

        return {
            "sessions": sessions,
            "thresholds": {
                "bounce_max_active_ms": thresholds.bounce_max_active_ms,
                "article_good_scroll_pct": thresholds.article_good_scroll_pct,
                "article_good_dwell_ms": thresholds.article_good_dwell_ms,
                "hesitation_min_ms": thresholds.hesitation_min_ms,
            },
        }
    finally:
        conn.close()


def classify_session(session: dict[str, Any], thresholds: Thresholds) -> dict[str, Any]:
    """Module C: Query-layer exit classification with strict precedence.

    Precedence:
      1. friction_exit (unresolved err, abort/fail without later success/conversion,
                        ask hesitation without send, or slow page bounce)
      2. converted (outbound_link, qr_view, or copy)
      3. good_exit (article scroll/dwell threshold or completed ask + linger/citation)
      4. casual_exit
    """
    if session["is_probe"]:
        return {
            "exit_class": "probe",
            "converted": False,
            "friction_reason": None,
        }

    events: list[dict[str, Any]] = session["events"]
    linked_intakes: list[dict[str, Any]] = session["linked_intake_events"]
    linked_runs: list[dict[str, Any]] = session["linked_assistant_runs"]
    active_dwell_ms: int = int(session["active_dwell_ms"])

    conversion_ts_list: list[int] = []
    err_ts_list: list[int] = []
    stop_ts_list: list[int] = []
    focus_or_pick_ts_list: list[int] = []
    send_ts_list: list[int] = []
    first_chunk_ts_list: list[int] = []
    citation_click_count = 0

    for ev in events:
        etype = ev["event"]
        ts = int(ev["clientTs"])
        props = ev["props"]
        if etype == "err":
            err_ts_list.append(ts)
        elif etype == "act":
            action = props.get("action")
            if action in CONVERSION_ACTIONS:
                conversion_ts_list.append(ts)
            elif action == "ask_stop":
                stop_ts_list.append(ts)
            elif action in ("ask_focus", "ask_starter_pick"):
                focus_or_pick_ts_list.append(ts)
            elif action == "ask_send":
                send_ts_list.append(ts)
            elif action == "ask_first_chunk":
                first_chunk_ts_list.append(ts)
            elif action == "citation_click":
                citation_click_count += 1

    last_conversion_ts = max(conversion_ts_list) if conversion_ts_list else None

    # Gather server intake terminal states & assistant run states
    intake_success_ts: list[int] = []
    intake_abort_events: list[tuple[int, str]] = []
    for item in linked_intakes:
        ev_kind = item.get("event")
        fail_code = item.get("failCode")
        props = item.get("props") if isinstance(item.get("props"), dict) else {}
        ts = parse_iso_ms(item.get("at")) or parse_iso_ms(item.get("receivedAt")) or 0
        if ev_kind == "success" and not props.get("interrupted"):
            intake_success_ts.append(ts)
        elif ev_kind == "fail" and (
            fail_code in ABORT_FAIL_CODES or props.get("interrupted") is True
        ):
            reason = str(fail_code or "client-abort")
            intake_abort_events.append((ts, reason))

    run_success_ts: list[int] = []
    run_abort_events: list[tuple[int, str]] = []
    for run in linked_runs:
        r_ts = parse_iso_ms(run.get("createdAt")) or 0
        dr = run.get("degradeReason")
        if dr in ABORT_FAIL_CODES:
            run_abort_events.append((r_ts, str(dr)))
        else:
            run_success_ts.append(r_ts)

    all_success_ts = intake_success_ts + run_success_ts
    last_success_ts = max(all_success_ts) if all_success_ts else None

    # 1a. Unresolved JS error (no later conversion)
    if err_ts_list:
        latest_err = max(err_ts_list)
        if last_conversion_ts is None or last_conversion_ts <= latest_err:
            return {
                "exit_class": "friction_exit",
                "converted": False,
                "friction_reason": "runtime_js_error",
            }

    # 1b. ask_stop or server failCode in ('client-abort', 'timeout', 'runtime-error')
    # without a later successful intake/run or conversion in the same session
    abort_candidates: list[tuple[int, str]] = []
    for ts in stop_ts_list:
        abort_candidates.append((ts, "ask_stop_client_abort"))
    for ts, code in intake_abort_events:
        abort_candidates.append((ts, f"intake_{code.replace('-', '_')}"))
    for ts, code in run_abort_events:
        abort_candidates.append((ts, f"assistant_{code.replace('-', '_')}"))

    if abort_candidates:
        latest_abort_ts, abort_reason = max(abort_candidates, key=lambda x: x[0])
        has_later_success = last_success_ts is not None and last_success_ts > latest_abort_ts
        has_later_conversion = last_conversion_ts is not None and last_conversion_ts > latest_abort_ts
        if not has_later_success and not has_later_conversion:
            return {
                "exit_class": "friction_exit",
                "converted": False,
                "friction_reason": abort_reason,
            }

    # 1c. /tools or assistant hesitation: ask_focus or ask_starter_pick without ask_send
    if focus_or_pick_ts_list and not send_ts_list and not intake_success_ts and not run_success_ts:
        latest_focus = max(focus_or_pick_ts_list)
        has_later_conversion = last_conversion_ts is not None and last_conversion_ts > latest_focus
        if not has_later_conversion and active_dwell_ms >= thresholds.hesitation_min_ms:
            return {
                "exit_class": "friction_exit",
                "converted": False,
                "friction_reason": "ask_hesitation_no_send",
            }

    # 1d. Slow page bounce (lcpMs > 4000 or ttfbMs > 1500) with < bounce_max_active_ms and no conversion
    perf = session["perf"]
    lcp_ms = perf.get("lcpMs")
    ttfb_ms = perf.get("ttfbMs")
    is_slow_page = (
        isinstance(lcp_ms, (int, float)) and not isinstance(lcp_ms, bool) and lcp_ms > 4000
    ) or (
        isinstance(ttfb_ms, (int, float)) and not isinstance(ttfb_ms, bool) and ttfb_ms > 1500
    )
    if is_slow_page and active_dwell_ms < thresholds.bounce_max_active_ms and last_conversion_ts is None:
        return {
            "exit_class": "friction_exit",
            "converted": False,
            "friction_reason": "slow_page_bounce",
        }

    # 2. converted (outbound_link, qr_view, or copy)
    if last_conversion_ts is not None:
        return {
            "exit_class": "converted",
            "converted": True,
            "friction_reason": None,
        }

    # 3. good_exit
    if session["visited_article"] and (
        session["article_max_scroll_pct"] >= thresholds.article_good_scroll_pct
        or active_dwell_ms >= thresholds.article_good_dwell_ms
    ):
        return {
            "exit_class": "good_exit",
            "converted": False,
            "friction_reason": None,
        }

    has_completed_ask = bool(send_ts_list) and (
        bool(intake_success_ts) or bool(run_success_ts) or (bool(first_chunk_ts_list) and not stop_ts_list)
    )
    if has_completed_ask:
        anchor_ts = max(first_chunk_ts_list or send_ts_list)
        linger_after_ask_ms = max(0, int(session["last_event_ts"]) - anchor_ts)
        if linger_after_ask_ms >= 5000 or citation_click_count > 0:
            return {
                "exit_class": "good_exit",
                "converted": False,
                "friction_reason": None,
            }

    # 4. casual_exit
    return {
        "exit_class": "casual_exit",
        "converted": False,
        "friction_reason": None,
    }


def build_markov_path(session: dict[str, Any]) -> list[str]:
    """Convert ordered session events into a collapsed first-order Markov state sequence."""
    if session["is_probe"]:
        return []

    raw_states: list[str] = ["START"]
    last_page_state: str | None = None

    for ev in session["events"]:
        etype = ev["event"]
        if etype == "nav":
            st = path_to_markov_state(ev["path"])
            raw_states.append(st)
            last_page_state = st
        elif etype == "perf":
            if last_page_state is None:
                st = path_to_markov_state(ev["path"])
                raw_states.append(st)
                last_page_state = st
        elif etype == "act":
            action = ev["props"].get("action")
            if action == "ask_focus":
                raw_states.append("ASK_FOCUS")
            elif action == "ask_starter_pick":
                raw_states.append("ASK_STARTER")
            elif action == "ask_send":
                raw_states.append("ASK_SEND")
            elif action == "ask_stop":
                raw_states.append("ASK_STOP")
            elif action == "citation_click":
                raw_states.append("CITATION_CLICK")
            elif action == "graph_node":
                raw_states.append("GRAPH_NODE")
            elif action == "search_open":
                raw_states.append("SEARCH_OPEN")

    # Ensure at least one page state between START and absorbing state
    if len(raw_states) == 1:
        raw_states.append(path_to_markov_state(session.get("landing_path_raw")))

    # Collapse consecutive duplicates
    collapsed: list[str] = []
    for st in raw_states:
        if not collapsed or collapsed[-1] != st:
            collapsed.append(st)

    absorbing_map = {
        "converted": "CONVERTED",
        "good_exit": "GOOD_EXIT",
        "casual_exit": "CASUAL_EXIT",
        "friction_exit": "FRICTION_EXIT",
    }
    collapsed.append(absorbing_map.get(session["exit_class"], "CASUAL_EXIT"))
    return collapsed
