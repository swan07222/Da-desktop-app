"""Problem cards: every finding of the checker in plain words, and where to look. The words are in cards.json.

The checker's rules and limits are not repeated here. Numbers, frames and names come from the fields of its raw report; a finding this
file does not know still becomes a card, with the checker's own message."""

from __future__ import annotations

from dataclasses import dataclass, field
import json
from pathlib import Path

DATA = json.loads((Path(__file__).parent / 'cards.json').read_text('utf-8'))
GROUPS = ('you', 'tool', 'eyes', 'video')  # the order on screen
SECTIONS = ('fix', 'look', 'other')  # see section()
PARTS_OF_SCORE = ('D1', 'D2', 'D3', 'D4')


@dataclass
class Card:
    id: str
    level: str  # fail, warn
    group: str  # you, tool, eyes, video
    title: list
    text: list
    why: list
    do: list
    message: str  # the checker's own words, under Details
    fix: str | None = None
    who: str | None = None  # the character's object
    part: str | None = None
    object: str | None = None
    frames: list = field(default_factory=list)
    frame: int | None = None  # where Show me goes
    score_part: str | None = None


def frames_text(frames):
    """[38, 37, 36, 12] -> '12, 36-38'"""
    runs = []
    for f in sorted(set(frames)):
        if runs and f == runs[-1][1] + 1:
            runs[-1][1] = f
        else:
            runs.append([f, f])
    return ', '.join(str(a) if a == b else f'{a}-{b}' for a, b in runs)


def _cm(metres):
    return f'{float(metres) * 100:.1f}'.removesuffix('.0')


def _worst(where, key):
    return (where.get(key) or {}).get('worst') or {}


def _spot(kind, person, geometry, manifest):
    """(values for the text, frames with the worst one first, part, object) from the report's fields"""
    motion, camera = person.get('motion') or {}, geometry.get('camera') or {}
    if kind == 'contact':
        c = person['contact']
        up, down = _cm(c['max_float_m']), _cm(c['max_sink_m'])
        return (
            {
                'kind': 'up' if down == '0' else 'down' if up == '0' else '',
                'up': up,
                'down': down,
                'percent': f"{c['frac_violation'] * 100:.0f}",
            },
            c['worst_frames'],
            None,
            None,
        )
    if kind == 'floating':
        c = person['floating']
        return {'cm': _cm(c['max_gap_m'])}, c['worst_frames'], None, None
    if kind == 'person':
        return (
            {
                'count': (person.get('contact') or {}).get('void_frames', 0),
                'part': list(person.get('missing_parts') or []),
            },
            [],
            None,
            None,
        )
    if kind in ('jump', 'snap', 'turn'):
        spots = motion[kind + 's']
        s = spots[0]
        return (
            {'cm': _cm(s.get('step_m', 0)), 'deg': f"{s.get('deg', 0):.0f}"},
            [x['frame'] for x in spots if x.get('part') == s.get('part')],
            s.get('part'),
            None,
        )
    if kind == 'teleport':
        s = person['teleport']['offenders'][0]
        return {'cm': _cm(s['step_m'])}, [s['frame']], s['part'], None
    if kind == 'slide':
        s = _worst(person, 'foot_slide')
        return {}, list(range(s['frames'][0], s['frames'][1] + 1)), s['part'], None
    if kind == 'joint':
        s = _worst(person, 'joints')
        return {'cm': _cm(s['excess_m'])}, [s['frame']], s['joint'], None
    if kind == 'penetration':
        s = _worst(person, 'penetration')
        return {}, [s['frame']], s['part'], s['object']
    if kind == 'scale':
        s = person['scale']['worst_jump']
        return {}, [s['frame']], s['part'], None
    if kind == 'visibility':
        s = person['visibility']['mid_clip_switches'][0]
        return {}, [s['frame']], s['part'], None
    if kind == 'body':
        return {'cm': _cm(person['body']['height_m'])}, [], None, None
    if kind == 'object':
        s = geometry['static_objects']['floating'][0]
        return {'cm': _cm(s['height_above_floor_m'])}, [], None, s['object']
    if kind == 'camera_jump':
        s = camera['jumps'][0]
        return {'cm': _cm(s['step_m']), 'deg': f"{s['step_deg']:.0f}"}, [s['frame']], None, s['camera']
    if kind == 'camera_zoom':
        s = camera['zooms'][0]
        return {'from': f"{s['from']:g}", 'to': f"{s['to']:g}"}, [s['frame']], None, s['camera']
    if kind == 'cut':
        return {}, list(geometry.get('cut_frames') or []), None, None
    if kind == 'rebuild':
        s = (manifest.get('rebuild') or {}).get('worst') or {}
        return {}, [s['frame']] if s.get('frame') is not None else [], None, s.get('object')
    return {}, [], None, None


def _part_names(parts):
    """[zh, en] of the checker's part names; unknown ones stay as they are"""
    known = [DATA['parts'].get(p, [p, p]) for p in parts]
    return ['、'.join(k[0] for k in known), ', '.join(k[1] for k in known)]


def card(finding, raw, names=None):
    """The Card of one finding. names: {character: what the tasker calls it}"""
    entry = DATA['cards'].get(finding['id']) or DATA['fallback']
    words = {**DATA['shared'].get(entry.get('same'), {}), **entry}
    layers = raw.get('layers') or {}
    geometry, manifest = layers.get('geometry') or {}, layers.get('manifest') or {}
    people, message = geometry.get('characters') or {}, str(finding.get('msg', ''))
    # the report has no field for the person a finding is about; its message always begins with the name
    who = next((p for p in sorted(people, key=len, reverse=True) if message.startswith(p)), None)
    values, frames, part, thing, text = {}, [], None, None, None
    try:
        values, frames, part, thing = _spot(words.get('show'), people.get(who) or {}, geometry, manifest)
        what = words.get('what_' + values.pop('kind', '')) or words.get('what')
        if what:
            label = (names or {}).get(who) or who
            parts = values.pop('part', None) or ([part] if part else [])
            shown = _part_names(parts)
            text = [
                w.format(**values, who=label, part=p, object=thing, frames=frames_text(frames))
                for w, p in zip(what, shown)
            ]
    except (KeyError, IndexError, TypeError, ValueError):
        pass  # another report layout: the checker's own message is shown instead
    score_part = next(
        (
            d
            for d in PARTS_OF_SCORE
            if finding['id'] in ((raw.get('dimensions') or {}).get(d) or {}).get('findings', [])
        ),
        None,
    )
    if text is None and not words.get('what') and finding['id'] in DATA['cards']:
        text = words['why']  # the checker's own words stay under Details
    return Card(
        id=finding['id'],
        level=finding['level'],
        group=words['group'],
        title=words['title'],
        text=text or [message, message],
        why=words['why'],
        do=words['do'],
        message=message,
        fix=words.get('fix'),
        who=who,
        part=part,
        object=thing,
        frames=sorted(frames),
        frame=frames[0] if frames else None,
        score_part=score_part,
    )


def section(card):
    """Where a card is listed: fix (what the tasker can change), look (to be judged by eye), other (comes from the video or the tool).
    A failure is always in fix: nothing that stops the ZIP is tucked away."""
    if card.level == 'fail' or card.group == 'you':
        return 'fix'
    return 'look' if card.group == 'eyes' else 'other'


def points_lost(card, raw):
    """How far below 5 the part of the score this card belongs to is (0 when it has none); the more, the more a fix is worth"""
    got = ((raw.get('dimensions') or {}).get(card.score_part) or {}).get('score') if card.score_part else None
    return max(0.0, 5 - got) if isinstance(got, (int, float)) else 0.0


def cards(raw, names=None, notes=False):
    """Every failure and warning of a report, what the tasker can do first: failures, then by the points they cost, then by group.
    notes: the checker's remarks as well"""
    levels = ('fail', 'warn', 'info') if notes else ('fail', 'warn')
    made = [card(f, raw, names) for f in raw.get('findings', []) if f.get('level') not in ('info',) or notes]

    def order(c):
        return (
            levels.index(c.level) if c.level in levels else 0,
            SECTIONS.index(section(c)),
            -points_lost(c, raw),
            GROUPS.index(c.group),
        )

    return sorted(made, key=order)


def identity(card):
    return card.id, card.who, card.part, card.object


def new_findings(before, after):
    """A warning becoming a failure counts as new, even when the count stays flat."""
    from collections import Counter

    counts = Counter((identity(c), c.level) for c in before)
    added = []
    for c in after:
        key = identity(c), c.level
        if counts[key]:
            counts[key] -= 1
        else:
            added.append(c)
    return added


def score(raw):
    """[(part, points)] and the total, as the checker gave them"""
    dims = raw.get('dimensions') or {}
    return [(d, (dims.get(d) or {}).get('score')) for d in PARTS_OF_SCORE], raw.get('score')
