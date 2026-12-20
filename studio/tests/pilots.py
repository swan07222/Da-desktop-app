"""Optional offline experiments on approved inputs. No Blender access, keys, or QC decisions."""

import argparse
import csv
import json
from statistics import median


def track(frames, xy, cuts=(), radius=4, reach=8, confidence=0.85):
    """Normalized patch correlation against the first patch. Zero-based frames and pixel coordinates."""
    import numpy as np

    frames = np.asarray(frames, dtype=float)
    x, y = map(int, xy)
    r = radius
    height, width = frames.shape[1:]
    if not (r <= x < width - r and r <= y < height - r):
        raise ValueError('Select a point away from the border')
    ref = frames[0, y - r : y + r + 1, x - r : x + r + 1].copy()
    ref -= ref.mean()
    if np.linalg.norm(ref) < 1e-6:
        return []
    ref /= np.linalg.norm(ref)
    result = [[0, x, y, 1.0]]
    for f, frame in enumerate(frames[1:], 1):
        if f in cuts:
            break
        left, top = max(0, x - reach - r), max(0, y - reach - r)
        area = frame[top : y + reach + r + 1, left : x + reach + r + 1]
        patches = np.lib.stride_tricks.sliding_window_view(area, ref.shape)
        centered = patches - patches.mean(axis=(-1, -2), keepdims=True)
        scores = (ref * centered).sum(axis=(-1, -2)) / np.maximum(1e-8, np.linalg.norm(centered, axis=(-1, -2)))
        j, i = np.unravel_index(scores.argmax(), scores.shape)
        best = float(scores[j, i])
        scores[max(0, j - 1) : j + 2, max(0, i - 1) : i + 2] = -1
        if best < confidence or best - scores.max() < 0.04:
            break
        x, y = int(left + i + r), int(top + j + r)
        result.append([f, x, y, round(best, 4)])
    return result


def pan_zoom(first, last, tolerance=2):
    """Fit a common image scale and pixel translation. Reject parallax or contradictory marks."""
    import numpy as np

    a, b = np.asarray(first, dtype=float), np.asarray(last, dtype=float)
    if a.shape != b.shape or a.ndim != 2 or a.shape[1] != 2 or len(a) < 3 or not np.isfinite([a, b]).all():
        return None
    centered = a - a.mean(axis=0)
    den = (centered**2).sum()
    if den < 100:
        return None
    scale = float((centered * (b - b.mean(axis=0))).sum() / den)
    offset = (b - scale * a).mean(axis=0)
    residual = float(np.linalg.norm(scale * a + offset - b, axis=1).max())
    if residual > tolerance or not 0.5 < scale < 2:
        return None
    return dict(scale=scale, offset=offset.tolist(), max_error=residual)


def silhouettes(reference, model, groups, threshold=0.7):
    """Compare paired binary masks of known matching poses, grouped by occlusion or clothing."""
    import numpy as np

    if reference.shape != model.shape or len(reference) != len(groups):
        raise ValueError('Expected matching masks and group labels')
    result = {}
    for a, b, label in zip(reference, model, groups):
        total = np.logical_or(a, b).sum()
        if total:
            iou = float(np.logical_and(a, b).sum() / total)
            data = result.setdefault(str(label), dict(n=0, false_alarms=0))
            data['n'] += 1
            data['false_alarms'] += int(iou < threshold)
    return result


def parity(rows):
    """One row per package with two independently recorded outcomes and checker versions."""
    compared = set()
    differences = []
    failures = 0
    for row in rows:
        name = row['package'].strip()
        if not name or name in compared:
            raise ValueError('Expected unique package IDs')
        compared.add(name)

        def result(key):
            outcome = row[key + '_status'].strip()
            version = row[key + '_qc'].strip()
            ids = sorted(set(row[key + '_ids'].split()))
            if outcome not in ('passed', 'problems') or not version or (outcome == 'problems' and not ids):
                raise ValueError('Missing status, version or failure IDs for ' + name)
            return outcome, version, ids

        server = result('server')
        failures += int(server[0] == 'problems')
        if result('local') != server:
            differences.append(name)
    return dict(
        n=len(compared), failures=failures, enough=len(compared) >= 10 and failures >= 5, investigate=differences
    )


def effort(rows):
    """Paired held-out experiment, with an independent 0–5 visual rating and a disjoint training list."""
    training = {r['shot'] for r in rows if r['arm'] == 'training'}
    by_arm = {'baseline': {}, 'suggested': {}}
    for r in rows:
        name, arm = r['shot'], r['arm']
        if arm == 'training':
            continue
        if name in training or name in by_arm[arm]:
            raise ValueError('Repeated or training shot in evaluation set')
        data = float(r['seconds']), int(r['undos']), float(r['quality'])
        if not (0 < data[0] < 86400 and data[1] >= 0 and 0 <= data[2] <= 5):
            raise ValueError('Invalid measurement')
        by_arm[arm][name] = data
    if not training or not by_arm['baseline'] or by_arm['baseline'].keys() != by_arm['suggested'].keys():
        raise ValueError('Provide training shots and paired held-out results')
    a, b = [list(zip(*group.values())) for group in by_arm.values()]
    return dict(
        n=len(a[0]),
        median_seconds=[median(a[0]), median(b[0])],
        undos=[sum(a[1]), sum(b[1])],
        quality=[median(a[2]), median(b[2])],
        stop=sum(b[1]) > sum(a[1]) or median(b[2]) < median(a[2]),
    )


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('mode', choices=('track', 'pan', 'masks', 'parity', 'effort'))
    p.add_argument('file')
    args = p.parse_args()
    if args.mode in ('parity', 'effort'):
        with open(args.file, encoding='utf-8-sig', newline='') as f:
            value = (parity if args.mode == 'parity' else effort)(list(csv.DictReader(f)))
    else:
        import numpy as np

        with np.load(args.file, allow_pickle=False) as arrays:
            value = {'track': track, 'pan': pan_zoom, 'masks': silhouettes}[args.mode](**arrays)
    print(json.dumps(value, indent=2))
