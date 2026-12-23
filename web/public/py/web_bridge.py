"""Browser/Pyodide bridge for hou_scene_inspector.

Loads .hip bytes from the browser virtual filesystem, runs the real
``hou_scene_inspector`` parsers, and returns JSON payloads for the web UI.
"""

from __future__ import annotations

import difflib
import hashlib
import json
import posixpath
from pathlib import Path
from typing import Any

from hou_scene_inspector.cpio import CpioEntry
from hou_scene_inspector.jsonutil import json_safe
from hou_scene_inspector.scene import HipFile, Node

_LOADED_SCENES: dict[str, HipFile] = {}
_LOADED_RECORDS: dict[str, dict[str, CpioEntry]] = {}
_LOADED_FILENAMES: dict[str, str] = {}

NOISE_RECORD_NAMES = {
    ".start",
    ".variables",
    ".application",
    ".cwd",
    ".styles",
    ".takeconfig",
    ".OPpreferences",
    ".OPlibraries",
    ".scenefilevisualizers",
}


def _flags_dict(node: Node) -> dict[str, bool]:
    """Return a normalized dictionary of common node flags."""

    if not node.definition or not node.definition.flags:
        return {
            "display": False,
            "render": False,
            "bypass": False,
            "template": False,
            "locked": False,
            "hard_locked": False,
            "exposed": False,
        }
    f = node.definition.flags
    return {
        "display": bool(f.display),
        "render": bool(f.render),
        "bypass": bool(f.bypass),
        "template": bool(f.template),
        "locked": bool(f.locked),
        "hard_locked": bool(f.hard_locked),
        "exposed": bool(f.exposed),
    }


def _node_tree_dict(node: Node) -> dict[str, Any]:
    """Return a compact recursive tree representation for the sidebar."""

    flags = _flags_dict(node) if (node.definition and node.definition.flags) else None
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
    _LOADED_FILENAMES[slot] = safe_name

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


def swap_loaded_slots(left_slot: str = "primary", right_slot: str = "compare") -> str:
    """Swap two loaded scene slots in place."""

    if left_slot not in _LOADED_SCENES or right_slot not in _LOADED_SCENES:
        return json.dumps({"error": "Both slots must be loaded to swap."})
    _LOADED_SCENES[left_slot], _LOADED_SCENES[right_slot] = (
        _LOADED_SCENES[right_slot],
        _LOADED_SCENES[left_slot],
    )
    _LOADED_RECORDS[left_slot], _LOADED_RECORDS[right_slot] = (
        _LOADED_RECORDS[right_slot],
        _LOADED_RECORDS[left_slot],
    )
    _LOADED_FILENAMES[left_slot], _LOADED_FILENAMES[right_slot] = (
        _LOADED_FILENAMES[right_slot],
        _LOADED_FILENAMES[left_slot],
    )
    return json.dumps(
        {
            "ok": True,
            "left_filename": _LOADED_FILENAMES[left_slot],
            "right_filename": _LOADED_FILENAMES[right_slot],
        }
    )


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


def _side_by_side_diff(left_text: str, right_text: str, max_rows: int = 240) -> list[dict[str, Any]]:
    """Produce a compact line-numbered side-by-side diff for two text payloads."""

    left_lines = left_text.splitlines()
    right_lines = right_text.splitlines()
    matcher = difflib.SequenceMatcher(a=left_lines, b=right_lines)
    rows: list[dict[str, Any]] = []

    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            count = i2 - i1
            if count <= 4:
                for offset in range(count):
                    rows.append(
                        {
                            "kind": "equal",
                            "left_no": i1 + offset + 1,
                            "right_no": j1 + offset + 1,
                            "left": left_lines[i1 + offset],
                            "right": right_lines[j1 + offset],
                        }
                    )
            else:
                rows.append(
                    {
                        "kind": "equal",
                        "left_no": i1 + 1,
                        "right_no": j1 + 1,
                        "left": left_lines[i1],
                        "right": right_lines[j1],
                    }
                )
                rows.append(
                    {
                        "kind": "skip",
                        "left_no": None,
                        "right_no": None,
                        "left": f"… {count - 2} unchanged lines …",
                        "right": f"… {count - 2} unchanged lines …",
                    }
                )
                rows.append(
                    {
                        "kind": "equal",
                        "left_no": i2,
                        "right_no": j2,
                        "left": left_lines[i2 - 1],
                        "right": right_lines[j2 - 1],
                    }
                )
        elif tag == "replace":
            span = max(i2 - i1, j2 - j1)
            for offset in range(span):
                l_idx = i1 + offset if (i1 + offset) < i2 else None
                r_idx = j1 + offset if (j1 + offset) < j2 else None
                rows.append(
                    {
                        "kind": "replace",
                        "left_no": (l_idx + 1) if l_idx is not None else None,
                        "right_no": (r_idx + 1) if r_idx is not None else None,
                        "left": left_lines[l_idx] if l_idx is not None else "",
                        "right": right_lines[r_idx] if r_idx is not None else "",
                    }
                )
        elif tag == "delete":
            for l_idx in range(i1, i2):
                rows.append(
                    {
                        "kind": "del",
                        "left_no": l_idx + 1,
                        "right_no": None,
                        "left": left_lines[l_idx],
                        "right": "",
                    }
                )
        elif tag == "insert":
            for r_idx in range(j1, j2):
                rows.append(
                    {
                        "kind": "add",
                        "left_no": None,
                        "right_no": r_idx + 1,
                        "left": "",
                        "right": right_lines[r_idx],
                    }
                )
        if len(rows) >= max_rows:
            rows.append(
                {
                    "kind": "skip",
                    "left_no": None,
                    "right_no": None,
                    "left": "… truncated …",
                    "right": "… truncated …",
                }
            )
            break

    return rows


def _is_save_noise_record(name: str, left_text: str | None, right_text: str | None) -> bool:
    """Heuristically classify Houdini save-metadata noise records."""

    if name in NOISE_RECORD_NAMES or name.endswith(".net"):
        return True
    if name.endswith(".def") and left_text is not None and right_text is not None:
        # Strip stat/timestamp lines from .def to see if anything meaningful changed
        def _strip_stat(text: str) -> list[str]:
            return [
                line
                for line in text.splitlines()
                if not line.strip().startswith(("create ", "modify ", "author ", "access "))
            ]

        if _strip_stat(left_text) == _strip_stat(right_text):
            return True
    return False


def _channel_expr_summary(node: Node) -> dict[str, dict[str, Any]]:
    """Return a compact map of channel_name -> expressions/segment count."""

    out: dict[str, dict[str, Any]] = {}
    for name, ch in node.channels.items():
        exprs = [seg.expression for seg in ch.segments if seg.expression]
        out[name] = {
            "expressions": exprs,
            "segments": len(ch.segments),
            "is_keyframed": ch.is_keyframed,
            "is_expression": ch.is_expression,
        }
    return out


def _node_summary(node: Node) -> dict[str, Any]:
    """Return compact metadata for diff lists and graph diff."""

    pos = list(node.definition.position) if (node.definition and node.definition.position) else None
    return {
        "path": node.path,
        "name": node.name,
        "parent": posixpath.dirname(node.path) or "/",
        "node_type": node.node_type,
        "position": pos,
        "flags": _flags_dict(node),
        "parms": {k: json_safe(v.value) for k, v in node.parms.items()},
        "channels": _channel_expr_summary(node),
        "child_count": len(node.children),
    }


def diff_loaded_scenes(left_slot: str = "primary", right_slot: str = "compare") -> str:
    """Compute rich structural node/flag/wire/channel diffs and CPIO record diffs."""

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

        is_text = le.classification in {"text", "structured-text"} and re_.classification in {
            "text",
            "structured-text",
        }
        l_text = le.text() if is_text else None
        r_text = re_.text() if is_text else None
        is_noise = _is_save_noise_record(name, l_text, r_text)
        sbs = _side_by_side_diff(l_text, r_text) if (l_text is not None and r_text is not None) else None

        changed_records.append(
            {
                "name": name,
                "left_size": le.size,
                "right_size": re_.size,
                "size_delta": re_.size - le.size,
                "left_classification": le.classification,
                "right_classification": re_.classification,
                "is_noise": is_noise,
                "side_by_side": sbs,
            }
        )

    # Connections lookup by destination node
    left_conns_set = {
        (c.source_path, c.destination_path, c.destination_input)
        for c in left_hip.connections()
    }
    right_conns_set = {
        (c.source_path, c.destination_path, c.destination_input)
        for c in right_hip.connections()
    }

    left_conns_by_dst: dict[str, set[tuple[str, int]]] = {}
    for src, dst, idx in left_conns_set:
        left_conns_by_dst.setdefault(dst, set()).add((src, idx))
    right_conns_by_dst: dict[str, set[tuple[str, int]]] = {}
    for src, dst, idx in right_conns_set:
        right_conns_by_dst.setdefault(dst, set()).add((src, idx))

    # Structural node, parameter, flag, wire, and channel diffs
    left_nodes = {n.path: n for n in left_hip.all_nodes()}
    right_nodes = {n.path: n for n in right_hip.all_nodes()}
    left_paths = set(left_nodes)
    right_paths = set(right_nodes)

    modified_nodes: list[dict[str, Any]] = []
    unchanged_nodes: list[dict[str, Any]] = []

    for path in sorted(left_paths & right_paths):
        ln = left_nodes[path]
        rn = right_nodes[path]

        type_change = (
            {"left": ln.node_type, "right": rn.node_type} if ln.node_type != rn.node_type else None
        )

        # Parameters (changed + unchanged list for optional toggle)
        parm_changes: list[dict[str, Any]] = []
        unchanged_parms: list[dict[str, Any]] = []
        for pname in sorted(set(ln.parms) | set(rn.parms)):
            lp = json_safe(ln.parms[pname].value) if pname in ln.parms else None
            rp = json_safe(rn.parms[pname].value) if pname in rn.parms else None
            if lp != rp:
                parm_changes.append({"name": pname, "left": lp, "right": rp})
            else:
                unchanged_parms.append({"name": pname, "value": lp})

        # Flags (ignore 'exposed' noise)
        lf = _flags_dict(ln)
        rf = _flags_dict(rn)
        flag_changes = [
            {"flag": key, "left": lf[key], "right": rf[key]}
            for key in ("display", "render", "bypass", "template", "locked", "hard_locked")
            if lf[key] != rf[key]
        ]

        # Wires
        lw = left_conns_by_dst.get(path, set())
        rw = right_conns_by_dst.get(path, set())
        wire_changes = [
            {"kind": "added", "source": src, "input_index": idx}
            for src, idx in sorted(rw - lw)
        ] + [
            {"kind": "removed", "source": src, "input_index": idx}
            for src, idx in sorted(lw - rw)
        ]

        # Channels / Expressions
        lc = _channel_expr_summary(ln)
        rc = _channel_expr_summary(rn)
        channel_changes: list[dict[str, Any]] = []
        for cname in sorted(set(lc) | set(rc)):
            if lc.get(cname) != rc.get(cname):
                channel_changes.append(
                    {
                        "name": cname,
                        "left": lc.get(cname),
                        "right": rc.get(cname),
                    }
                )

        if type_change or parm_changes or flag_changes or wire_changes or channel_changes:
            summary = _node_summary(rn)
            summary.update(
                {
                    "status": "modified",
                    "type_change": type_change,
                    "parm_changes": parm_changes,
                    "unchanged_parms": unchanged_parms,
                    "flag_changes": flag_changes,
                    "wire_changes": wire_changes,
                    "channel_changes": channel_changes,
                    "change_count": (
                        (1 if type_change else 0)
                        + len(parm_changes)
                        + len(flag_changes)
                        + len(wire_changes)
                        + len(channel_changes)
                    ),
                }
            )
            modified_nodes.append(summary)
        else:
            summary = _node_summary(rn)
            summary["status"] = "unchanged"
            unchanged_nodes.append(summary)

    added_nodes = []
    for p in sorted(right_paths - left_paths):
        s = _node_summary(right_nodes[p])
        s["status"] = "added"
        added_nodes.append(s)

    removed_nodes = []
    for p in sorted(left_paths - right_paths):
        s = _node_summary(left_nodes[p])
        s["status"] = "removed"
        removed_nodes.append(s)

    # Merged edges for Visual Graph Diff
    merged_edges: list[dict[str, Any]] = []
    for src, dst, idx in sorted(left_conns_set | right_conns_set):
        in_l = (src, dst, idx) in left_conns_set
        in_r = (src, dst, idx) in right_conns_set
        status = "unchanged" if (in_l and in_r) else ("added" if in_r else "removed")
        merged_edges.append(
            {
                "source_path": src,
                "destination_path": dst,
                "destination_input": idx,
                "status": status,
            }
        )

    result = {
        "left_filename": _LOADED_FILENAMES.get(left_slot, "A"),
        "right_filename": _LOADED_FILENAMES.get(right_slot, "B"),
        "records": {
            "added": sorted(right_names - left_names),
            "removed": sorted(left_names - right_names),
            "changed": changed_records,
            "unchanged_count": unchanged_count,
        },
        "nodes": {
            "added": added_nodes,
            "removed": removed_nodes,
            "modified": modified_nodes,
            "unchanged": unchanged_nodes,
        },
        "edges": merged_edges,
    }
    return json.dumps(json_safe(result))
