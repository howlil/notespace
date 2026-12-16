#!/usr/bin/env python3
"""Independent, read-only library inventory for real MSI N -> N+1 upgrade tests.

Uses only Python stdlib SQLite. Snapshots stable user-owned row identities, not
physical file hashes (which legitimately change under SQLite WAL/migrations).
"""
import argparse
import hashlib
import json
import sqlite3
import zlib
from pathlib import Path

# Stable domain identity contracts. Derived FTS, schema state, and revision-only
# metadata are not user records and are intentionally excluded.
IDENTITIES = {
    "categories": ("id",),
    "projects": ("id",),
    "workspace_canvas": ("workspace_id",),
    "canvas_notes": ("id",),
    "canvas_note_instances": ("id",),
    "workspace_assets": ("workspace_id", "id"),
    "workspace_trash": ("id",),
}


def field_digest(value):
    if isinstance(value, bytes):
        raw = b"binary\0" + value
    else:
        if isinstance(value, str) and value.lstrip().startswith(("{", "[")):
            try:
                value = json.loads(value)
            except ValueError:
                pass
        raw = json.dumps(value, sort_keys=True, separators=(",", ":"),
                         ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def note_key(note_id):
    return json.dumps([note_id], separators=(",", ":"), ensure_ascii=False)


# Migration 0035 replaces categories with recursive workspace parent_id and
# re-encodes workspace_trash.payload envelopes (NSTR\x02 + zlib JSON) to carry
# parentId/childCount instead of categoryId. Verify all authored workspace,
# canvas, asset, and note-instance content inside the envelope stays identical.
TRASH_ENVELOPE_MAGIC_V2 = b"NSTR\x02"
HIERARCHY_PROJECT_SCHEMA_KEYS = frozenset({
    "categoryId",
    "parentId",
    "childCount",
    "ancestors",
    "restoredToRoot",
})


def trash_payload_content_digest(value):
    if isinstance(value, memoryview):
        value = value.tobytes()
    if isinstance(value, bytes):
        raw_json = zlib.decompress(value[len(TRASH_ENVELOPE_MAGIC_V2):]) if value.startswith(TRASH_ENVELOPE_MAGIC_V2) else value
    elif isinstance(value, str):
        raw_json = value.encode("utf-8")
    else:
        return None
    try:
        envelope = json.loads(raw_json.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, zlib.error):
        return None
    if not isinstance(envelope, dict) or not isinstance(envelope.get("project"), dict):
        return None
    project = {
        k: v for k, v in envelope["project"].items()
        if k not in HIERARCHY_PROJECT_SCHEMA_KEYS
    }
    canonical = {
        "project": project,
        "assets": envelope.get("assets") or [],
        "noteInstances": envelope.get("noteInstances") or [],
    }
    return field_digest(canonical)


# Migration 0033 rewrites a rich Note as Markdown and advances its revision, keeping
# the original document in canvas_note_legacy_documents. Migration 0045 upgrades a
# Markdown (or legacy) Note to Canonical Block Document JSON v2 and advances its
# revision, keeping the pre-0045 document in canvas_note_markdown_legacy_documents.
# Those two fields may change only when the original is preserved unchanged and the
# Note carries the expected target document format.
CONVERTED_NOTE_FIELDS = ("document_state", "revision")


def snapshot(database):
    path = Path(database).resolve(strict=True)
    con = sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)
    try:
        quick = [x[0] for x in con.execute("PRAGMA quick_check")]
        if quick != ["ok"]:
            raise RuntimeError(f"SQLite quick_check failed: {quick!r}")
        violations = list(con.execute("PRAGMA foreign_key_check"))
        if violations:
            raise RuntimeError(f"Foreign key violations: {violations[:3]!r}")
        available = {r[0] for r in con.execute(
            "SELECT name FROM sqlite_schema WHERE type='table'"
        )}
        results = {}
        for table, identity in IDENTITIES.items():
            if table not in available:
                continue
            columns = {r[1] for r in con.execute(f"PRAGMA table_info({table})")}
            if not set(identity).issubset(columns):
                raise RuntimeError(f"{table} changed identity columns")
            select = ", ".join(identity)
            rows = [list(row) for row in con.execute(f"SELECT {select} FROM {table}")]
            # JSON encoding stable independent of SQLite row ordering.
            results[table] = sorted(json.dumps(row, separators=(",", ":")) for row in rows)
        if "projects" not in results or "workspace_canvas" not in results:
            raise RuntimeError("Upgrade fixture requires canonical workspace + canvas tables")
        if not results["projects"] or not results["workspace_canvas"]:
            raise RuntimeError("Upgrade proof must contain authored Workspace and Canvas data")

        # Preserve a per-field digest for every existing user-owned row.
        # An ID-only inventory cannot detect overwritten Note/Canvas/task text.
        # Hash each field individually so additive columns in newer releases
        # are allowed without silently ignoring changes to old data.
        fields = {}
        for table, identity in IDENTITIES.items():
            if table not in results:
                continue
            cursor = con.execute(f"SELECT * FROM {table}")
            columns = [column[0] for column in cursor.description]
            records = {}
            for row in cursor:
                key = json.dumps([row[columns.index(field)] for field in identity],
                                 separators=(",", ":"), ensure_ascii=False)
                records[key] = {name: field_digest(value) for name, value in zip(columns, row) if name not in identity}
            fields[table] = records

        assets = {}
        if "workspace_assets" in results:
            for workspace_id, asset_id, data in con.execute(
                "SELECT workspace_id,id,data FROM workspace_assets"
            ):
                assets[f"{workspace_id}:{asset_id}"] = hashlib.sha256(data).hexdigest()
        schema_history = sorted(
            row[0] for row in con.execute("SELECT name FROM schema_migrations")
        ) if "schema_migrations" in available else []
        legacy_notes = {}
        markdown_legacy_notes = {}
        markdown_notes = []
        doc_v2_notes = []
        if "canvas_note_legacy_documents" in available:
            for note_id, document in con.execute("SELECT note_id,document_state FROM canvas_note_legacy_documents"):
                legacy_notes[note_key(note_id)] = field_digest(document)
        if "canvas_note_markdown_legacy_documents" in available:
            for note_id, document in con.execute(
                "SELECT note_id,document_state FROM canvas_note_markdown_legacy_documents"
            ):
                markdown_legacy_notes[note_key(note_id)] = field_digest(document)
        if "canvas_notes" in available:
            for note_id, document in con.execute("SELECT id,document_state FROM canvas_notes"):
                try:
                    parsed = json.loads(document)
                    if not isinstance(parsed, dict):
                        continue
                    if parsed.get("type") == "markdown":
                        markdown_notes.append(note_key(note_id))
                    elif parsed.get("type") == "doc" and parsed.get("version") == 2:
                        doc_v2_notes.append(note_key(note_id))
                except (ValueError, AttributeError):
                    pass
        trash_payload_content = {}
        if "workspace_trash" in available:
            for trash_id, payload in con.execute("SELECT id,payload FROM workspace_trash"):
                try:
                    digest = trash_payload_content_digest(payload)
                except zlib.error:
                    digest = None
                if digest is not None:
                    trash_payload_content[note_key(trash_id)] = digest
        return {
            "identities": results,
            "field_sha256": fields,
            "asset_sha256": assets,
            "schema_migrations": schema_history,
            "legacy_note_sha256": legacy_notes,
            "markdown_legacy_note_sha256": markdown_legacy_notes,
            "markdown_notes": sorted(markdown_notes),
            "doc_v2_notes": sorted(doc_v2_notes),
            "trash_payload_content_sha256": trash_payload_content,
        }
    finally:
        con.close()


def verify(before, after, database):
    upgraded_to_hierarchy = "categories" in before["identities"] and "categories" not in after["identities"]
    for table, keys in before["identities"].items():
        if table == "categories" and upgraded_to_hierarchy:
            continue
        present = after["identities"].get(table)
        if present is None:
            raise AssertionError(f"Data table {table} disappeared during upgrade")
        missing = set(keys) - set(present)
        if missing:
            raise AssertionError(f"Data lost from {table}: {sorted(missing)[:5]}")
    for table, rows in before.get("field_sha256", {}).items():
        if table == "categories" and upgraded_to_hierarchy:
            continue
        current = after.get("field_sha256", {}).get(table, {})
        for identity, previous_fields in rows.items():
            if identity not in current:
                raise AssertionError(f"User data missing in {table}: {identity}")
            previous_doc_digest = previous_fields.get("document_state")
            converted_to_markdown = (
                table == "canvas_notes"
                and after.get("legacy_note_sha256", {}).get(identity) == previous_doc_digest
                and identity in after.get("markdown_notes", [])
            )
            converted_to_doc_v2 = (
                table == "canvas_notes"
                and identity in after.get("doc_v2_notes", [])
                and (
                    after.get("markdown_legacy_note_sha256", {}).get(identity) == previous_doc_digest
                    or after.get("legacy_note_sha256", {}).get(identity) == previous_doc_digest
                )
            )
            converted = converted_to_markdown or converted_to_doc_v2
            for column, digest in previous_fields.items():
                if upgraded_to_hierarchy and column == "category_id" and table in ("projects", "workspace_trash"):
                    continue
                if current[identity].get(column) == digest:
                    continue
                if (
                    upgraded_to_hierarchy
                    and table == "workspace_trash"
                    and column == "payload"
                    and before.get("trash_payload_content_sha256", {}).get(identity) is not None
                    and before["trash_payload_content_sha256"][identity]
                    == after.get("trash_payload_content_sha256", {}).get(identity)
                ):
                    continue
                if converted and column in CONVERTED_NOTE_FIELDS:
                    continue
                raise AssertionError(f"User data content changed in {table} field {column}: {identity}")
    for key, digest in before["asset_sha256"].items():
        if after["asset_sha256"].get(key) != digest:
            raise AssertionError(f"Durable binary asset changed or disappeared: {key}")
    old_schema = set(before["schema_migrations"])
    new_schema = set(after["schema_migrations"])
    if not old_schema.issubset(new_schema):
        raise AssertionError("Upgrade removed recorded SQL migrations")
    if new_schema != old_schema:
        recovery = sorted(Path(str(database) + ".recovery").glob("pre-migration-*.db"))
        if not recovery:
            raise AssertionError("Database migrated but no M1 recovery snapshot exists")
        # Verify independently readable pre-upgrade snapshot exists. M1 owns the
        # full physical integrity check on creation.
        if not any(snapshot(p)["schema_migrations"] == before["schema_migrations"] for p in recovery):
            raise AssertionError("No recovery snapshot matches the pre-upgrade schema")


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("operation", choices=["capture", "verify"])
    cli.add_argument("database", type=Path)
    cli.add_argument("inventory", type=Path)
    args = cli.parse_args()
    current = snapshot(args.database)
    if args.operation == "capture":
        args.inventory.parent.mkdir(parents=True, exist_ok=True)
        with args.inventory.open("x", encoding="utf-8") as file:
            json.dump(current, file, indent=2, sort_keys=True)
        print(f"Recorded durable identities from {args.database}")
    else:
        before = json.loads(args.inventory.read_text(encoding="utf-8"))
        verify(before, current, args.database)
        print("PASS: authored SQLite identities and durable assets survive version upgrade")


if __name__ == "__main__":
    main()
