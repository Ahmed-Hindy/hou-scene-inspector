"""Browser/Pyodide bridge for hou_scene_inspector.

Loads .hip bytes from the browser virtual filesystem, runs the real
``hou_scene_inspector`` parsers, and returns JSON payloads for the web UI.
"""

from __future__ import annotations

import difflib
import hashlib
import json
from pathlib import Path
from typing import Any

from hou_scene_inspector.cpio import CpioEntry, read_entries
from hou_scene_inspector.jsonutil import json_safe
from hou_scene_inspector.scene import HipFile, Node

_LOADED_SCENES: dict[str, HipFile] = {}
_LOADED_RECORDS: dict[str, dict[str, CpioEntry]] = {}


def _node_tree_dict(node: Node) -> dict[str, Any]:
    """Return a compact recursive tree representation for the sidebar."""

    flags = None
    if node.definition and node.definition.flags:
        f = node.definition.flags
        flags = {
            "display": f.display,
            "render": f.render,
            "bypass": f.bypass,
            "template": f.template,
            "locked": f.locked,
            "hard_locked": f.hard_locked,
            "exposed": f.exposed,
        }
    return {
        "path": node.path,
        "name": node.name,
        "node_type": node.node_type,
        "child_count": len(node.children),
        "parm_count": len(node.parms),
        "channel_count": len(node.channels),
        "spare_parm_count": len(node.spareparm_templates),
        "binary_count": len(node.binary_records),
        "flags": flags,
        "children": [_node_tree_dict(child) for child in node.children.values()],
    }


def load_hip_bytes(slot: str, filename: str, raw_bytes: bytes) -> str:
    """Parse a .hip file from raw bytes and store it under ``slot``."""

    tmp_dir = Path("/tmp/hip_inspector")
    tmp_dir.mkdir(parents=True, exist_ok=True)
    safe_name = Path(filename).name or f"{slot}.hip"
    tmp_path = tmp_dir / f"{slot}_{safe_name}"
    tmp_path.write_bytes(bytes(raw_bytes))

    hip = HipFile.load(tmp_path)
    _LOADED_SCENES[slot] = hip
    _LOADED_RECORDS[slot] = {entry.name: entry for entry in hip.records}

    tree = {
        context: [_node_tree_dict(node) for node in nodes.values()]
        for context, nodes in sorted(hip.networks.items())
    }
    records_meta = [
        {
            "name": entry.name,
            "size": entry.size,
            "mode": entry.mode,
            "mtime": entry.mtime,
            "header_offset": entry.header_offset,
            "data_offset": entry.data_offset,
            "classification": entry.classification,
        }
        for entry in hip.records
    ]

    payload = hip.to_dict()
    payload["filename"] = safe_name
    payload["file_size"] = len(raw_bytes)
    payload["tree"] = tree
    payload["record_entries"] = records_meta
    return json.dumps(json_safe(payload))


def get_record_content(slot: str, record_name: str, max_hex_bytes: int = 4096) -> str:
    """Return decoded text or hex preview for a single CPIO record."""

    records = _LOADED_RECORDS.get(slot, {})
    entry = records.get(record_name)
    if entry is None:
        return json.dumps({"error": f"Record not found: {record_name}"})

    is_text = entry.classification in {"text", "structured-text", "empty"}
    if is_text:
        return json.dumps(
            {
                "name": entry.name,
                "size": entry.size,
                "classification": entry.classification,
                "is_text": True,
                "text": entry.text(),
                "sha256": hashlib.sha256(entry.content).hexdigest(),
            }
        )

    preview = entry.content[:max_hex_bytes]
    hex_lines: list[str] = []
    for offset in range(0, len(preview), 16):
        chunk = preview[offset : offset + 16]
        hex_part = " ".join(f"{b:02x}" for b in chunk)
        ascii_part = "".join(chr(b) if 32 <= b < 127 else "." for b in chunk)
        hex_lines.append(f"{offset:08x}  {hex_part:<47}  |{ascii_part}|")

    return json.dumps(
        {
            "name": entry.name,
            "size": entry.size,
            "classification": entry.classification,
            "is_text": False,
            "truncated": entry.size > max_hex_bytes,
            "hex_dump": "\n".join(hex_lines),
            "sha256": hashlib.sha256(entry.content).hexdigest(),
        }
    )


def diff_loaded_scenes(left_slot: str = "primary", right_slot: str = "compare") -> str:
    """Compute both CPIO record diff and structural node/parameter diff."""

    left_hip = _LOADED_SCENES.get(left_slot)
    right_hip = _LOADED_SCENES.get(right_slot)
    if left_hip is None or right_hip is None:
        return json.dumps({"error": "Load both a primary and a comparison .hip file first."})

    left_records = _LOADED_RECORDS[left_slot]
    right_records = _LOADED_RECORDS[right_slot]
    left_names = set(left_records)
    right_names = set(right_records)

    changed_records: list[dict[str, Any]] = []
    unchanged_count = 0
    for name in sorted(left_names & right_names):
        le = left_records[name]
        re_ = right_records[name]
        lh = hashlib.sha256(le.content).hexdigest()
        rh = hashlib.sha256(re_.content).hexdigest()
        if le.size == re_.size and lh == rh:
            unchanged_count += 1
            continue

        unified_diff: str | None = None
        if le.classification in {"text", "structured-text"} and re_.classification in {
            "text",
            "structured-text",
        }:
            diff_lines = list(
                difflib.unified_diff(
                    le.text().splitlines(),
                    re_.text().splitlines(),
                    fromfile=f"left/{name}",
                    tofile=f"right/{name}",
                    lineterm="",
                    n=2,
                )
            )
            if len(diff_lines) > 250:
                diff_lines = diff_lines[:250] + ["... (diff truncated at 250 lines)"]
            unified_diff = "\n".join(diff_lines)

        changed_records.append(
            {
                "name": name,
                "left_size": le.size,
                "right_size": re_.size,
                "size_delta": re_.size - le.size,
                "left_classification": le.classification,
                "right_classification": re_.classification,
                "unified_diff": unified_diff,
            }
        )

    # Structural node & parameter diff
    left_nodes = {n.path: n for n in left_hip.all_nodes()}
    right_nodes = {n.path: n for n in right_hip.all_nodes()}
    left_paths = set(left_nodes)
    right_paths = set(right_nodes)

    modified_nodes: list[dict[str, Any]] = []
    for path in sorted(left_paths & right_paths):
        ln = left_nodes[path]
        rn = right_nodes[path]
        changes: list[dict[str, Any]] = []
        if ln.node_type != rn.node_type:
            changes.append(
                {"kind": "type", "name": "node_type", "left": ln.node_type, "right": rn.node_type}
            )
        all_parms = sorted(set(ln.parms) | set(rn.parms))
        for pname in all_parms:
            lp = json_safe(ln.parms[pname].value) if pname in ln.parms else None
            rp = json_safe(rn.parms[pname].value) if pname in rn.parms else None
            if lp != rp:
                changes.append({"kind": "parm", "name": pname, "left": lp, "right": rp})
        if changes:
            modified_nodes.append(
                {
                    "path": path,
                    "node_type": rn.node_type or ln.node_type,
                    "changes": changes,
                }
            )

    result = {
        "records": {
            "added": sorted(right_names - left_names),
            "removed": sorted(left_names - right_names),
            "changed": changed_records,
            "unchanged_count": unchanged_count,
        },
        "nodes": {
            "added": [
                {"path": p, "node_type": right_nodes[p].node_type}
                for p in sorted(right_paths - left_paths)
            ],
            "removed": [
                {"path": p, "node_type": left_nodes[p].node_type}
                for p in sorted(left_paths - right_paths)
            ],
            "modified": modified_nodes,
        },
    }
    return json.dumps(json_safe(result))
