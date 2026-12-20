"""Make a copy of the work fit its video. Stage 2 only needs the exact speed; the rest of the Prepare step follows."""

from __future__ import annotations

from fractions import Fraction
import json
from pathlib import Path
import struct

from .packcheck import Stop, run

MOST_FPS = 32767  # what Blender takes


def blender_speed(rate):
    """(fps, fps_base) that Blender stores without rounding. It keeps fps_base in single precision, so the usual 24 / 1.001 is never
    exactly 24000/1001, and the packer compares exactly."""
    for k in (1, 2, 4, 8, 16, *range(3, rate.numerator + 1)):
        fps, base = Fraction(rate.numerator, k), rate.denominator / k
        if fps.denominator == 1 and fps <= MOST_FPS and struct.unpack('f', struct.pack('f', base))[0] == base:
            return int(fps), base
    return None


def probe_video(tools, video, log):
    """{width, height, rate, frames} of a video, its frames counted"""
    # the answer (JSON) is on stdout alone: a decoder warning on stderr must not make a playable video look broken
    answer = Path(log).with_name(Path(log).stem + '.json')
    code, said = run(
        tools,
        [
            tools.ffprobe,
            '-v',
            'error',
            '-select_streams',
            'v:0',
            '-count_frames',
            '-show_entries',
            'stream=width,height,r_frame_rate,nb_read_frames',
            '-of',
            'json',
            video,
        ],
        log,
        out=answer,
        ceiling=30 * 60,
    )
    try:
        text = answer.read_text('utf-8', 'replace')
    except OSError:
        text = ''
    try:
        v = json.loads(text)['streams'][0]
        facts = {
            'width': int(v['width']),
            'height': int(v['height']),
            'rate': Fraction(v['r_frame_rate']),
            'frames': int(v['nb_read_frames']),
        }
    except (ValueError, KeyError, IndexError, TypeError, ZeroDivisionError):
        facts = None
    if code or not facts or facts['rate'] <= 0 or facts['frames'] <= 0 or facts['width'] <= 0 or facts['height'] <= 0:
        raise Stop(
            '原片打不开。请向分发人员重新要一份。',
            'The original video cannot be opened. Ask your coordinator for a new copy.',
            (said + text)[-2000:],
        )
    return facts


def exact_speed(tools, blend, rate, log):
    """Write the video's exact speed into blend (a copy), when its speed is the same but for Blender's rounding"""
    speed = blender_speed(rate)
    if not speed:
        return False
    script = Path(__file__).parent / 'in_blender/exact_speed.py'
    code, said = run(
        tools,
        [
            tools.blender,
            '-b',
            '--factory-startup',
            '--disable-autoexec',
            blend,
            '--python-exit-code',
            '3',
            '--python',
            script,
            '--',
            rate.numerator,
            rate.denominator,
            *speed,
        ],
        log,
    )
    if code:
        raise Stop(
            '工程打不开。请回到较早的版本再试。',
            'The work file cannot be opened. Go back to an earlier version and try again.',
            said[-3000:],
        )
    return 'MODEL3D speed set' in said
