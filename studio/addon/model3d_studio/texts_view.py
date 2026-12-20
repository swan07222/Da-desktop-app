"""The words drawn over the picture and the timeline (picture.py): (Chinese, English)"""

TEXTS = {
    # big frame and time in the corner of the picture
    'frame_big': ('第 {n} / {of} 帧 · {sec} 秒', 'Frame {n} / {of} · {sec} s'),
    # buttons over the picture
    'back_to_camera': ('回到相机画面', 'Back to camera view'),
    'keys_button': ('快捷键', 'Keys'),
    # the keys card
    'keys_title': ('快捷键', 'Keys'),
    'key_frame': ('左 / 右键：前后一帧', 'Left / Right: one frame'),
    'key_pose': ('上 / 下键：上 / 下一个姿势', 'Up / Down: previous / next pose'),
    'key_problem': ('N / Shift+N：下 / 上一个问题', 'N / Shift+N: next / previous problem'),
    'key_loop': ('P：反复播放这个问题', 'P: play the problem again and again'),
    'key_slow': ('L：同上，但是慢放', 'L: the same, but slowly'),
    'key_video': ('V：原片叠加 开 / 关', 'V: video overlay on / off'),
    'key_space': ('空格：播放 / 停止', 'Space: play / stop'),
    'key_undo': ('Ctrl+Z：撤销', 'Ctrl+Z: undo'),
    'key_light': ('Shift+L：轻量模式', 'Shift+L: Light mode'),
    'key_hide': ('H：收起这张卡片', 'H: put this card away'),
    'ring_drag': ('蓝圈：拖动它来改动', 'Blue circle: drag it to change'),
    'ring_chosen': ('黄圈带点：正在改的部位', 'Yellow circle with a dot: the part in use'),
    'ring_bad': ('红圈带叉：问题在这里', 'Red circle with a cross: the problem is here'),
    # looping a problem
    'looping': ('循环播放第 {a}–{b} 帧', 'Playing frames {a}–{b} again and again'),
    'looping_slow': ('慢放循环第 {a}–{b} 帧', 'Slow motion, frames {a}–{b} again and again'),
    'loop_stops': ('按 P、L 或 Esc 停止', 'P, L or Esc stops it'),
    # the tips of the keys (shown when the pointer rests on a button of them)
    'tip_overlay': ('打开或关闭原片叠加（V 键）', 'Video overlay on or off (V key)'),
    'tip_problem': ('下一个问题（N 键），Shift+N 回到上一个', 'Next problem (N key); Shift+N goes back'),
    'tip_loop': ('反复播放有问题的这几帧（P 键）', 'Play the problem frames again and again (P key)'),
    'tip_slow': ('反复慢放有问题的这几帧（L 键）', 'Play the problem frames again and again, slowly (L key)'),
    'tip_loop_stop': ('停止反复播放（Esc 键）', 'Stop playing again and again (Esc key)'),
    'tip_light': (
        '轻量模式：画面更流畅，细节更少（Shift+L 键）',
        'Light mode: a smoother picture with less detail (Shift+L key)',
    ),
    'tip_keys': ('显示或收起快捷键卡片（H 键）', 'Show or put away the keys card (H key)'),
    # a slow PC
    'heavy_scene': (
        '场景很大（{n} 个面），画面可能会卡。按 Shift+L 打开轻量模式。',
        'Big scene ({n} faces): the view may be slow. Shift+L turns on Light mode.',
    ),
    'light_on': (
        '轻量模式已打开：更流畅，细节更少（Shift+L 关闭）',
        'Light mode is on: smoother, less detail (Shift+L turns it off)',
    ),
    # timeline
    'sec_label': ('{n} 秒', '{n} s'),
    # guides for problems about the edge of the picture
    'safe_edge': ('画面边缘', 'Edge of the picture'),
    'safe_area': ('安全区（90%）', 'Safe area (90%)'),
    'safe_title': ('字幕区（80%）', 'Title area (80%)'),
    # measurements in the picture
    'slid': ('滑了约 {n} 厘米', 'Slides about {n} cm'),
    'jump_between': ('第 {a} → {b} 帧', 'Frame {a} → {b}'),
}
