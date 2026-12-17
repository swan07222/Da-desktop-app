"""The words of the problem cards' lists, the Finish step and the safety notes: (Chinese, English).
Merged last into texts.TEXTS, so a key that is also in texts.py or texts_work.py is the one below (marked "was:" where it is a new wording)."""

TEXTS = {
    # ---- one name for each of the two checks, on every screen (was: Check my work / Quick check) ----
    'check_work': ('最终检查', 'Final check'),                          # was: Check my work
    'check_again': ('再做一次最终检查', 'Final check again'),            # was: Check again
    'fix_check_again': ('再做一次最终检查', 'Final check again'),
    'quick_check': ('查找问题', 'Find problems'),                       # was: Quick check; the same words as the button on Identify
    'quick_again': ('再查找一次', 'Find problems again'),
    'quick_title': ('查找问题的结果', 'Find problems: result'),
    'quick_running': ('正在查找问题', 'Looking for problems'),
    'quick_0': ('没有发现问题', 'No problem found'),
    'quick_about': ('“查找问题”不会渲染视频、验证 ZIP 或重建工程，这些要等最终检查。', '“Find problems” does not draw the video, check the ZIP or rebuild the scene. The final check does.'),
    'now_final': ('点“{b}”。', 'Press “{b}”.'),
    'coach_check_work': ('问题没有了！点蓝色的“{b}”。', 'The problem is gone! Press the blue button “{b}”.'),
    # ---- earlier saves (was: earlier versions) ----
    'earlier': ('回到更早的保存', 'Go back to an earlier save'),
    'earlier_short': ('更早的保存', 'Earlier saves'),
    'earlier_about': ('现在的工作会先自动保存，之后还能回来。', 'Your work as it is now is saved first, so you can come back to it.'),
    'earlier_none': ('还没有更早的保存。', 'There is no earlier save yet.'),
    'went_back': ('已回到 {time} 的保存。', 'You are back at the save of {time}.'),
    'tip_page_earlier': ('回到更早的保存。现在的工作会先保存。', 'Go back to an earlier save. Your work as it is now is saved first.'),
    'save_check': ('检查前自动保存', 'Saved before a check'),
    'save_going_back': ('回到更早保存之前', 'Before you went back'),
    # ---- the list of problem cards ----
    'group_look': ('请你自己看一看（{n}）', 'Look yourself ({n})'),
    'group_other': ('不是你的作品造成的（{n}）', 'Not caused by your work ({n})'),
    'group_other_about': ('这些来自原片或工具，不是你改的。可以不用管。', 'These come from the video or the tool, not from what you did. You can leave them.'),
    'costs': ('{part}：现在 {n} 分（满分 5）。', '{part}: {n} of 5 now.'),
    # ---- score ----
    'score_legend': ('分数：5 直接通过，4 有小瑕疵但可用，3 要人工确认，2 及以下会被退回。目标是 4 分或更高。分数只来自工具的测量；审核员还会看画面，所以他的分数可能不同。',
                     'Score: 5 accepted as it is, 4 small flaws but usable, 3 a person must confirm, 2 or less is sent back. Aim for 4 or more. It comes from the tool’s measurements only; the reviewer also looks at the picture, so their score can differ.'),
    'score_of': ('分数 {n}（满分 5）', 'Score {n} of 5'),
    'history': ('检查记录：{list}', 'Your checks: {list}'),
    'flags_open': ('你标记的不符：还有 {n} 处没处理', 'Mismatches you flagged and not closed: {n}'),
    # ---- the ZIP and handing in ----
    'zip_blocked': ('还有问题没改好，所以还没有 ZIP。先改好上面的问题。', 'No ZIP yet: fix the problems above first.'),
    'zip_line': ('文件：{zip} · {size} MB', 'File: {zip} · {size} MB'),
    'zip_where': ('把它复制到 U 盘交给组长。它也列在“1 选择”的“要交出”里。', 'Copy it to a USB stick for your team leader. It is also listed under “To hand in” on 1 Choose.'),
    'usb_retry': ('再试一次：复制到 U 盘 {drive}', 'Try again: copy to USB {drive}'),
    'usb_copying': ('正在复制到 U 盘… {pct}%', 'Copying to USB… {pct}%'),
    'handed_to': ('已复制到 {drive} · {time}', 'Copied to {drive} · {time}'),
    'handed_by_hand': ('已自己复制 · {time}', 'Copied by hand · {time}'),
    'next_shot': ('选择下一个镜头', 'Choose the next shot'),
    'cant_fix': ('我改不了：做求助文件', 'I can’t fix this: make a help file'),
    'cant_fix_about': ('改不了的时候，不要硬凑通过。做一个求助文件，发给分发人员，他会告诉你下一步。',
                       'If you cannot fix it, do not force a pass. Make a help file and send it to your coordinator; they tell you what to do next.'),
    'copy_for_coordinator': ('复制给分发人员', 'Copy for my coordinator'),
    'copied_for_coordinator': ('已复制。粘贴给分发人员就行。', 'Copied. Paste it to your coordinator.'),
    # ---- why a button cannot be used now, and what makes it work (tooltip and message of the "Not now" button) ----
    'blocked_names_same': ('每个人的名称要不一样：在上面的框里改掉一个。', 'Give each person a different name: change one in the box above.'),
    'blocked_name_first': ('先在上面的框里写出这个人是谁，然后这个按钮就能用。', 'Type who this is in the box above, then this button works.'),
    'blocked_zip_blocked': ('改好所有“必须改”的问题，再做最终检查，就会生成 ZIP。', 'Fix every “Must fix” problem and run the final check; the ZIP is made then.'),
    'blocked_cancelling': ('正在取消，请等几秒钟。', 'Cancelling. Wait a few seconds.'),
    'trouble_help': ('还是不行？做一个求助文件，发给分发人员。', 'Still not working? Make a help file and send it to your coordinator.'),
    # ---- Help ----
    'locked_inputs': ('为什么不能替换起始文件和原片？工具会核对它们和分发人员发来的是否一模一样，被改过或被换掉的文件会被拒绝，这样每个人检查的都是同一份素材。你自己的工作存在另一个文件里，不用动它们。要新的起始文件，请向分发人员要。',
                      'Why can the starter file and the video not be replaced? The tool checks them against what your coordinator sent, and a file that was changed or swapped is refused, so everyone is checked on the same material. Your own work is kept in a separate file, so you never need to change them. For a new starter file, ask your coordinator.'),
}
