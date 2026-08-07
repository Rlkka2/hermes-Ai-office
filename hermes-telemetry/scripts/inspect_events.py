"""Inspect the local Hermes telemetry queue without third-party dependencies."""

from __future__ import annotations

import argparse
import json
import sqlite3
from pathlib import Path


PLUGIN_ROOT = Path(__file__).resolve().parents[1]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Inspect local Hermes telemetry events")
    parser.add_argument(
        "--database",
        type=Path,
        default=PLUGIN_ROOT / "data" / "telemetry.db",
        help="Path to telemetry.db",
    )
    parser.add_argument("--limit", type=int, default=10, help="Number of recent events")
    parser.add_argument("--pretty", action="store_true", help="Pretty-print event JSON")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if not args.database.exists():
        print(f"Database not found: {args.database}")
        print("Start Hermes with the plugin enabled to create it.")
        return 1

    connection = sqlite3.connect(f"file:{args.database}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        rows = connection.execute(
            "SELECT state, COUNT(*) AS count FROM events GROUP BY state"
        ).fetchall()
        counts = {str(row["state"]): int(row["count"]) for row in rows}
        metadata = {
            str(row["key"]): str(row["value"])
            for row in connection.execute("SELECT key, value FROM metadata").fetchall()
        }
        print(
            f"machine_id={metadata.get('machine_id', 'unknown')} "
            f"pending={counts.get('pending', 0)} "
            f"dead={counts.get('dead', 0)} "
            f"dropped={metadata.get('dropped_events', '0')}"
        )

        events = connection.execute(
            """
            SELECT body, state, attempts, last_error
            FROM events
            ORDER BY created_at DESC
            LIMIT ?
            """,
            (max(0, args.limit),),
        ).fetchall()
        for row in reversed(events):
            event = json.loads(row["body"])
            event["_delivery"] = {
                "state": row["state"],
                "attempts": row["attempts"],
                "last_error": row["last_error"],
            }
            if args.pretty:
                print(json.dumps(event, ensure_ascii=False, indent=2, sort_keys=True))
            else:
                print(json.dumps(event, ensure_ascii=False, separators=(",", ":")))
    finally:
        connection.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
