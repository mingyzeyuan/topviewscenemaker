# Modified in Topview Director (fork of Topview 3D Builder), 2026.
"""Stored-document helpers for static tools; never accept a caller's replacement scene."""
from __future__ import annotations

import copy
import math

from topview_3d_cli.director_document import CLIP_ARRAYS, fcurve_node_id, new_scene_operation_id


def node_in(document: dict, node_id: str) -> dict:
    node = next((n for n in document['content']['nodes'] if n['id'] == node_id), None)
    if node is None:
        raise ValueError(f'DIRECTOR_NODE_NOT_FOUND:{node_id}')
    return node


def camera_view(body: dict, camera_id: str | None) -> dict:
    if camera_id:
        camera = node_in(body['document'], camera_id)
        if camera.get('type') != 'camera':
            raise ValueError('DIRECTOR_CAMERA_REQUIRED')
        body['document']['content']['activeShotCameraNodeId'] = camera_id
        body['cameraNodeId'] = camera_id
    return body


def _detach_subject(camera: dict, subject: dict):
    binding = camera['camera'].pop('subject')
    if not binding.get('follow'):
        return
    rotation = subject['transform']['rotation']
    yaw = math.atan2(math.sin(math.radians(rotation['y'])),
                     math.cos(math.radians(rotation['x'])) * math.cos(math.radians(rotation['y']))) \
        if binding.get('followRotation') else 0
    position = subject['transform']['position']
    def world(offset):
        return {'x': position['x'] + offset['x'] * math.cos(yaw) + offset['z'] * math.sin(yaw),
                'y': position['y'] + offset['y'],
                'z': position['z'] - offset['x'] * math.sin(yaw) + offset['z'] * math.cos(yaw)}
    camera['transform']['position'] = world(binding['offset'])
    camera['camera']['lookAt'] = world(binding['lookAtOffset'])


def _points_at(facing, node_id: str) -> bool:
    # kind + nodeId, never dict equality: passthrough facings may carry extra keys (same rule as the TS pruner).
    return isinstance(facing, dict) and facing.get('kind') == 'node' and facing.get('nodeId') == node_id


def _clear_refs(clip: dict, node_id: str) -> dict:
    cleared = copy.deepcopy(clip)
    if cleared.get('addressee') == node_id:
        cleared.pop('addressee')
    if _points_at(cleared.get('startFacing'), node_id):
        cleared.pop('startFacing')
    for point in cleared.get('waypoints') or []:
        if isinstance(point, dict) and _points_at(point.get('facing'), node_id):
            point.pop('facing')
    return cleared


def _move_subject(clip: dict):
    director = clip.get('director')
    return director.get('subject') if isinstance(director, dict) else None


def _hold_of(clip: dict):
    """The move clip id a derived D-18 hold clip (``<cutId>__hold``) belongs to."""
    director = clip.get('director')
    return director.get('holdOf') if isinstance(director, dict) else None


def _framing_names(node: dict, node_id: str) -> bool:
    """A camera's ``director.framing.request`` names the node as a subject or as the over-the-shoulder node."""
    director = node.get('director')
    framing = director.get('framing') if isinstance(director, dict) else None
    request = framing.get('request') if isinstance(framing, dict) else None
    if not isinstance(request, dict):
        return False
    subjects = request.get('subjects') if isinstance(request.get('subjects'), list) else []
    return node_id in subjects or request.get('over') == node_id


def _clear_move_refs(editorial: dict, node_id: str):
    # The cut keeps its shot.move note; lint then reports CAMERA_MOVE_SUBJECT_MISSING for subject-bound moves.
    for sequence_item in editorial.get('sequences', []):
        for cut in sequence_item.get('clips', []):
            director = cut.get('director') if isinstance(cut, dict) else None
            move = director.get('move') if isinstance(director, dict) else None
            if not isinstance(move, dict):
                continue
            if move.get('subject') == node_id:
                move.pop('subject')
            if isinstance(move.get('aim'), str) and move['aim'] == node_id:
                move.pop('aim')


def delete_node_operations(snapshot: dict, node_id: str, *, max_operations: int | None = 64) -> tuple[dict, dict]:
    document = snapshot['document']
    target = node_in(document, node_id)
    if target.get('locked'):
        raise ValueError(f'DIRECTOR_NODE_LOCKED:{node_id}')
    nodes = document['content']['nodes']
    cameras = [n for n in nodes if n['type'] == 'camera' and n['id'] != node_id]
    if target['type'] == 'camera' and not cameras:
        raise ValueError('DIRECTOR_LAST_CAMERA_REQUIRED')
    if target.get('children'):
        raise ValueError('DIRECTOR_DELETE_CHILDREN_FIRST')
    sequence = snapshot.get('sceneSequence', 0)
    versions = snapshot.get('entityVersions') or {}
    operations = []
    def add(kind, entity_id, payload):
        operations.append({'kind': kind, 'entityId': entity_id, 'payload': payload,
                           'operationId': new_scene_operation_id('static_delete'),
                           'baseSequence': sequence, 'expectedEntityVersion': versions.get(entity_id)})
    add('director.node.delete', node_id, {})
    detached = []
    for original in nodes:
        if original['id'] == node_id:
            continue
        node = copy.deepcopy(original)
        if node.get('camera', {}).get('subject', {}).get('nodeId') == node_id:
            _detach_subject(node, target)
            detached.append(node['id'])
        if node.get('camera', {}).get('lookAtTarget', {}).get('nodeId') == node_id:
            look_target = node['camera'].pop('lookAtTarget')
            offset = look_target.get('offset') or {'x': 0, 'y': 1.2, 'z': 0}
            node['camera']['lookAt'] = {
                axis: target['transform']['position'][axis] + offset[axis]
                for axis in ('x', 'y', 'z')}
            if node['id'] not in detached:
                detached.append(node['id'])
        if node_id in node.get('children', []):
            node['children'] = [n for n in node['children'] if n != node_id]
        if node.get('type') == 'camera' and _framing_names(node, node_id):
            node['director'].pop('framing')
            if not node['director']:
                node.pop('director')
        if node != original:
            add('director.node.upsert', node['id'], {'node': node})
    content = document['content']
    removed_clips = []
    animation = content['timeline']['animation']
    for key in tuple(CLIP_ARRAYS.values()):
        for clip in animation.get(key, []):
            if (clip.get('target', {}).get('nodeId') == node_id or clip.get('pathNodeId') == node_id
                    or (key == CLIP_ARRAYS['cameraMotion'] and _move_subject(clip) == node_id)):
                add('director.clip.delete', clip['id'], {})
                removed_clips.append(clip['id'])
    # D-18 (05-25): a removed move clip takes its derived hold clip with it (same batch)
    for clip in animation.get(CLIP_ARRAYS['cameraMotion'], []):
        if clip['id'] not in removed_clips and _hold_of(clip) in removed_clips:
            add('director.clip.delete', clip['id'], {})
            removed_clips.append(clip['id'])
    cleared = []
    for clip_kind, key in CLIP_ARRAYS.items():
        for clip in animation.get(key, []):
            if clip['id'] in removed_clips:
                continue
            kept_clip = _clear_refs(clip, node_id)
            if kept_clip != clip:
                add('director.clip.upsert', clip['id'], {'clipKind': clip_kind, 'clip': kept_clip})
                cleared.append(clip['id'])
    curves_id = 'fcurves__' + node_id
    curves = snapshot.get('fcurves') or {}
    if curves_id in versions or curves_id in curves or any(fcurve_node_id(c) == node_id for c in curves.get('fcurves', [])):
        add('director.fcurves.delete', curves_id, {})
    # Scene-level patch preserves unrelated environment/timeline data.
    scene = {}
    animation_patch = {}
    for key in ('fcurves', 'motionTransitions'):
        original = animation.get(key, [])
        kept_entries = [entry for entry in original if not (
            isinstance(entry, dict) and (
                entry.get('nodeId') == node_id
                or entry.get('targetNodeId') == node_id
                or (isinstance(entry.get('target'), dict) and entry['target'].get('nodeId') == node_id)
                or any(entry.get(field) in removed_clips for field in ('fromClipId', 'toClipId'))))]
        if kept_entries != original:
            animation_patch[key] = kept_entries
    if animation_patch:
        # scene.set replaces content.timeline as a whole, so send the full timeline.
        timeline = copy.deepcopy(content['timeline'])
        timeline['animation'] = {
            key: value for key, value in timeline['animation'].items()
            if key not in tuple(CLIP_ARRAYS.values())}
        timeline['animation'].update(animation_patch)
        scene['timeline'] = timeline
    if content.get('activeShotCameraNodeId') == node_id:
        scene['activeShotCameraNodeId'] = cameras[0]['id']
    editorial = copy.deepcopy(content.get('editorial'))
    if isinstance(editorial, dict):
        for sequence_item in editorial.get('sequences', []):
            sequence_item['clips'] = [c for c in sequence_item.get('clips', []) if c.get('cameraNodeId') != node_id]
        _clear_move_refs(editorial, node_id)
        if editorial != content['editorial']:
            scene['editorial'] = editorial
    constraints = content.get('physicalConstraints', [])
    kept = [c for c in constraints if not (isinstance(c, dict) and any(
        c.get(key) == node_id for key in ('nodeId', 'targetNodeId', 'sourceNodeId', 'supportNodeId')))]
    if kept != constraints:
        scene['physicalConstraints'] = kept
    if scene:
        add('director.scene.set', 'director', {'scene': {'content': {'version': 1, **scene}}})
    if max_operations is not None and len(operations) > max_operations:
        raise ValueError('DIRECTOR_DELETE_TOO_MANY_DEPENDENCIES')
    return ({'schemaVersion': 2, 'batchId': new_scene_operation_id('delete_node'), 'operations': operations},
            {'deletedNodeId': node_id, 'deletedClipIds': removed_clips, 'detachedCameraIds': detached,
             'clearedReferenceClipIds': sorted(cleared)})
