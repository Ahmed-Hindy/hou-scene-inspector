"""Sync hou_scene_inspector Python sources and sample .hip fixtures into web/public.

This keeps the static web app in sync with ``src/hou_scene_inspector`` without
duplicating parser logic.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SRC_PKG = REPO_ROOT / "src" / "hou_scene_inspector"
FIXTURES_GEN = REPO_ROOT / "tests" / "fixtures" / "hip" / "generated"
FIXTURES_TRUTH = REPO_ROOT / "tests" / "fixtures" / "hip" / "source_truth"
WEB_PUBLIC = REPO_ROOT / "web" / "public"
PY_DEST = WEB_PUBLIC / "py" / "hou_scene_inspector"
SAMPLES_DEST = WEB_PUBLIC / "samples"

PYTHON_FILES = [
    "__init__.py",
    "cpio.py",
    "jsonutil.py",
    "oracle.py",
    "oracle_matrix.py",
    "parsers.py",
    "scene.py",
]

CURATED_SAMPLES = [
    {
        "id": "merge_two_boxes",
        "label": "Merge Two Boxes",
        "description": "Multi-input SOP network with wired connections",
        "source": FIXTURES_GEN / "merge_two_boxes.hip",
    },
    {
        "id": "rop_and_materials",
        "label": "ROP & Materials",
        "description": "Multi-context scene (/obj, /mat, /out)",
        "source": FIXTURES_GEN / "rop_and_materials.hip",
    },
    {
        "id": "animated_translate",
        "label": "Animated Translate",
        "description": "Keyframed animation channels driving transform parms",
        "source": FIXTURES_GEN / "animated_translate.hip",
    },
    {
        "id": "custom_spare_parms",
        "label": "Custom Spare Parms",
        "description": "Node with custom spare parameter templates",
        "source": FIXTURES_GEN / "custom_spare_parms.hip",
    },
    {
        "id": "two_takes_changed_parm",
        "label": "Two Takes Override",
        "description": "Scene with multiple takes and parameter overrides",
        "source": FIXTURES_GEN / "two_takes_changed_parm.hip",
    },
    {
        "id": "nested_subnet",
        "label": "Nested Subnet",
        "description": "Nested operator hierarchies inside a SOP subnet",
        "source": FIXTURES_GEN / "nested_subnet.hip",
    },
    {
        "id": "locked_geometry_or_stash",
        "label": "Locked Geometry / Binary",
        "description": "Binary geometry records with SHA-256 and hex previews",
        "source": FIXTURES_GEN / "locked_geometry_or_stash.hip",
    },
]


def sync_bundle() -> None:
    """Copy pure-Python package files and curated sample .hip files into web/public."""

    PY_DEST.mkdir(parents=True, exist_ok=True)
    for filename in PYTHON_FILES:
        src = SRC_PKG / filename
        if not src.exists():
            raise FileNotFoundError(f"Missing package file: {src}")
        shutil.copy2(src, PY_DEST / filename)

    SAMPLES_DEST.mkdir(parents=True, exist_ok=True)
    manifest: list[dict[str, object]] = []
    for sample in CURATED_SAMPLES:
        src_path = sample["source"]
        if not isinstance(src_path, Path) or not src_path.exists():
            continue
        dest_name = f"{sample['id']}.hip"
        shutil.copy2(src_path, SAMPLES_DEST / dest_name)
        manifest.append(
            {
                "id": sample["id"],
                "label": sample["label"],
                "description": sample["description"],
                "filename": dest_name,
                "url": f"samples/{dest_name}",
                "size": src_path.stat().st_size,
            }
        )

    (SAMPLES_DEST / "manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Synced {len(PYTHON_FILES)} Python modules -> {PY_DEST}")
    print(f"Synced {len(manifest)} sample .hip files -> {SAMPLES_DEST}")


if __name__ == "__main__":
    sync_bundle()
