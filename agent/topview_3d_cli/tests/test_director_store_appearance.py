"""D-09 (Phase 9): prop / primitive colours and labels and group label / layout survive the CLI store."""
from __future__ import annotations

import copy

from topview_3d_cli.director_document import empty_director_document, validate_director_document
from topview_3d_cli.director_operations import genesis_store

LABEL = {"showLabel": True, "scale": 1.5, "yOffset": 0.1}


def _node(node_id: str, node_type: str, member: dict, parent: str | None = None) -> dict:
    node = {"id": node_id, "type": node_type, "name": node_id, node_type: member}
    if parent:
        node["parentId"] = parent
    return node


def test_set_colours_and_labels_survive_the_store():
    document = empty_director_document()
    primitive = {"kind": "cube", "parameters": {}, "appearance": {"color": "#ff0000"}, "label": dict(LABEL)}
    prop = {"category": "set", "appearance": {"color": "#00ff00"}, "label": {"showLabel": False}}
    group = {"appearance": {"color": "#123456"}, "kind": "set", "label": dict(LABEL), "layout": {"mode": "row"}}
    broken = {"kind": "set", "appearance": {"color": "#654321"}, "label": {"scale": 2}}
    document["content"]["nodes"] += [
        _node("grp", "group", copy.deepcopy(group)) | {"children": ["box"]},
        _node("box", "primitive", copy.deepcopy(primitive), parent="grp"),
        _node("crate", "prop", copy.deepcopy(prop)),
        _node("grp_broken", "group", copy.deepcopy(broken)),
    ]

    assembled = genesis_store(document).assemble()["document"]
    nodes = {node["id"]: node for node in assembled["content"]["nodes"]}

    assert nodes["box"]["primitive"]["appearance"] == primitive["appearance"]
    assert nodes["box"]["primitive"]["label"] == primitive["label"]
    assert nodes["crate"]["prop"] == prop
    for member in ("appearance", "kind", "label", "layout"):
        assert nodes["grp"]["group"][member] == group[member]
    assert "label" not in nodes["grp_broken"]["group"]
    validate_director_document(assembled)
