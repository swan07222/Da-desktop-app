"""Make the guide: python guide-src/make_guide.py SCREENS --tools zh=DIR en=DIR --ux zh=DIR en=DIR
SCREENS: the folder tests/screens.py wrote; --tools: the folders of `tests/use.py OUT --tools --lang L`;
--ux: the folders of `tests/use.py OUT --stop work --lang L` (the practice shot).
Writes guide/guide-zh.html, guide/guide-en.html and guide/pics/*.jpg. The pages use nothing from the internet. Pictures are of
the practice shot only, never of a real one."""

import html
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / 'guide'

# (picture: ('screens' or 'tools', name with {L} for the language), zh, en); a None picture is text only
SECTIONS = [
    (
        '开始之前',
        'Before you start',
        [
            (
                None,
                '把整个工具文件夹放在短路径，例如 D:\\Ybtianke，至少留 5 GB 空间。不需要联网，也不需要管理员权限。',
                'Keep the whole tool folder in a short path such as D:\\Ybtianke, with 5 GB free. No internet and no admin rights are needed.',
            ),
            (
                None,
                '把分发人员给你的镜头文件夹或批量 ZIP 放进 jobs 文件夹，然后双击 Start Ybtianke.bat。',
                'Put the shot folders or batch ZIPs from your coordinator into the jobs folder, then double-click Start Ybtianke.bat.',
            ),
            (
                None,
                '每次打开时工具会先检查自己（第一次大约 20 秒）。如果有问题，它会说该怎么做。',
                'Each time it starts, the tool tests itself (about 20 seconds the first time). If something is wrong, it says what to do.',
            ),
            (
                None,
                '同一镜头有两个版本时，先查看新版本。选择“备份并换用新版本”后，原镜头保存在 jobs/.previous。选择镜头可恢复最近的备份。桌面应用关联的任务请在桌面应用中更新。',
                'Inspect a conflicting shot before choosing Back up and use this revision. Select the shot to restore a recent backup from jobs/.previous. Update a linked assignment through the desktop app.',
            ),
            (
                None,
                '点击问题帧按钮跳到对应画面。感叹号表示未通过。在帮助的设置中可开启快捷键。多人的脚部修正可一起预览，保留前请比较修改前后的动作。',
                'Click a QC frame to inspect it. An exclamation mark indicates a failure. Enable shortcuts in Help under Settings. For several people, compare the floor correction preview with the original before keeping the batch.',
            ),
            (
                None,
                '在人物的高级工具中分析动作，点击标出的区间检查脚是否滑动或穿入地面。选择实体物体后还可检查松手以及手、胸或胯可能穿入物体的位置。结果仅供参考，请对照原片判断，修改后重新分析。在相机面板中核对高亮的地标，如有错误可单独移除。',
                'In People → Advanced, use Inspect motion. Select a flagged range to review sliding or sunken feet. Choose a solid target to check hand releases and possible hand, chest or hip intersections. These are estimates. Compare against the video and rescan after edits. In Camera, check the highlighted landmark and remove just that point if it is wrong.',
            ),
            (
                None,
                '保存修改后请重新进行最终检查。备份失败时，先清理磁盘，再到以前的版本中选择“立即备份”。交接期间若 ZIP 改变，请核对最新版本并重新交接。',
                'Run Final check after saving edits. If a backup fails, free disk space and use Back up now in earlier saves. If a ZIP changes during handoff, verify the latest version and repeat the handoff.',
            ),
        ],
    ),
    (
        '1 选择',
        '1 Choose',
        [
            (
                ('screens', '{L}-1-choose'),
                '右边列出你的镜头和进度。最上面的彩色横条总是告诉你现在该做什么。第一次使用时可以先做五分钟练习：要按的按钮会变成蓝色，带一只小手。返修的镜头会显示审核员的要求。',
                'Your shots and how far you are are listed on the right. The coloured bar at the top always says what to do now. The first time, try the five-minute practice: the button to press turns blue, with a small hand. A shot sent back shows what the reviewer asked for.',
            ),
        ],
    ),
    (
        '2 识别',
        '2 Identify',
        [
            (
                ('screens', '{L}-2-question'),
                '工具自动检查画面尺寸和速度、原片、相机、地面和人物。描边的人是谁？在下面写出他在原片里的样子，例如“穿红大衣的男人”。',
                'The tool checks the picture size and speed, the video, the camera, the floor and the people by itself. Who is the outlined person? Describe them as seen in the video, for example “man in the red coat”.',
            ),
            (
                ('screens', '{L}-2-answered'),
                '每个人都写好后，点“保存并查找问题”。',
                'When everyone has a name, press “Save and find problems”.',
            ),
        ],
    ),
    (
        '要改的地方',
        'What to fix',
        [
            (
                ('ux', '3-found-first'),
                '镜头大部分已经做好，所以工具先在几秒钟内找出还要改的地方。每个问题一张卡片：蓝色按钮是安全的修改，会先给你预览；“带我去看”跳到那一帧并放大问题的位置，那里会闪黄色的圈（“看整个画面”可以缩回）。同一处的其他提醒写在同一张卡片里。返修的镜头，审核员的要求也显示在这里。',
                'The shot is mostly done already, so the tool first finds what is left to fix, in seconds. Each problem is a card: the blue button is a safe fix that shows a preview first; “Show me” jumps to the frame and zooms in on the problem, which flashes yellow (“Whole picture” zooms out). Other notes about the same place are in the same card. For a shot sent back, the reviewer’s notes are shown here too.',
            ),
        ],
    ),
    (
        '3 修改',
        '3 Fix',
        [
            (
                ('ux', '3-guided-preview'),
                '点“带我去看”查看问题。预览时，时间线上会标出整段修改范围。点第一帧、问题帧或最后一帧，在同一帧切换“改之前”和“改之后”。确认后点“保留并重新检查”，查看是否出现新问题。若要放弃，点“不要”。',
                'Press “Show me” to locate the issue. The timeline highlights the full proposed edit. Jump to First, Issue or Last and switch between Before and After on the same frame. Choose “Keep and recheck” to apply the fix and look for new problems, or “Do not keep it” to discard it.',
            ),
            (
                ('ux', '3-side-by-side'),
                '上方“并排对比”：左边是原片，右边是相机画面，始终是同一帧。拖动时间线或播放，就能逐帧对比动作和位置。再点一次回到一个画面。',
                '“Side by side” at the top: the original video on the left, the camera view on the right, always on the same frame. Drag the timeline or play to compare movement and position frame by frame. Press it again for one view.',
            ),
            (
                ('ux', '3-free-camera'),
                '“自由查看”可以从旁边看场景。黄色的锥形是相机：尖端是相机所在的位置，开口朝向它拍的方向，虚线是它在镜头里的移动路线。',
                '“Free view” shows the scene from the side. The yellow pyramid is the camera: the tip is where it stands, the open end points where it looks, and the dashed line is its path during the shot.',
            ),
            (
                ('tools', '02-dragged'),
                '需要自己动手时到“修改”：上面的按钮可以回到问题列表。在画面里拖动蓝色圆圈，让人物的姿势和原片一样，然后点“保存这个姿势”。下面的时间条上，菱形是保存过的姿势；上下键跳到下一个姿势。按 Ctrl+Z 可以撤销。',
                'Press “Edit manually” under Fix. Drag the blue circles until the pose matches the video, then press “Save this pose”. The diamonds on the timeline mark saved poses. Use Up and Down to jump between them and Ctrl+Z to undo. The button at the top leads back to the issue list.',
            ),
            (
                ('ux', 'tools-precision'),
                '在“精调”里选身体部位和方向，输入厘米数，用加减按钮微调。拖动身体前可以固定手脚。调整常用姿势时，可以只改上半身或下半身。',
                'Open Precision and choose a body part, direction and step in centimeters. Use the minus and plus buttons for small changes. Pin a hand or foot before moving the body. Apply a ready pose to just the upper or lower body.',
            ),
            (
                ('ux', 'tools-neighbors'),
                '在“更多姿势”中打开前后姿势显示。选择一个控制点后，橙色和绿色轮廓分别显示前后两个关键姿势。手肘或膝盖弯曲方向不对时，勾选“弯曲方向有误”再微调。',
                'Turn on neighboring poses under More poses. Select a handle to compare the previous and next key poses in orange and green. If a knee or elbow bends the wrong way, enable Wrong bend before adjusting its direction.',
            ),
            (
                ('ux', 'tools-wipe'),
                '在“相机”中打开当前帧划像，拖动分隔位置，比较模型与原片边缘。关闭划像后再切换到其他帧。',
                'In Camera, enable the frame wipe and move the divider across the subject to compare outlines. Turn the wipe off before changing frames.',
            ),
            (
                ('ux', 'tools-contact'),
                '在“接触”里分别选择左右脚的支撑物。测量间隙，选择站立区间，预览需要落地的脚。跟随移动物体时，选手或脚、目标物和接触点。',
                'In Contact, select each foot’s support and measure the two gaps. Choose the stance interval and preview the planted foot. To follow a moving prop, select a hand or foot, a target and a contact point.',
            ),
            (
                ('ux', 'tools-time'),
                '在“时间”里标记场景事件，再找到原片里的同一事件。检查帧差后预览移动关键姿势。先保护正确的姿势。用慢放检查变化。',
                'In Timing, mark a scene event and find the same event in the video. Check the frame offset before previewing a shift. Protect correct poses first. Use slow playback to check the change.',
            ),
            (
                ('ux', 'tools-framing'),
                '先锁定相机，检查多个人物是否偏向同一方向。用划像查看当前帧。匹配相机时要先解锁并检查开头、当前帧和结尾。',
                'Lock the camera while checking whether several people appear displaced in the same direction. Wipe across the current frame to inspect edges. Unlock before camera matching and check the start, current frame and end.',
            ),
            (
                ('tools', '04-pose-sit'),
                '“常用姿势”里有站、坐、走、跑等现成的姿势，选一个再拖动圆圈改细节。',
                '“Ready poses” has stand, sit, walk, run and more. Pick one, then drag the circles for the details.',
            ),
            (
                ('tools', '06-preview'),
                '“脚贴地面”等改动会先给你预览：对照原片，满意就点“保留”，不满意点“不要”。只改说明里写的帧。',
                'Changes such as “Feet on floor” show a preview first. Compare with the video, then press Keep or Don’t keep. Only the frames it names are changed.',
            ),
            (
                ('tools', '08-room'),
                '在“场景”里选一个物体，再点地面放下。“做一个房间”可以一次做好地面和墙。',
                'Under Room, choose a thing, then click on the floor to put it there. “Make a room” makes the floor and walls at once.',
            ),
            (
                ('screens', '{L}-5-models'),
                '“现成模型”有家具、家居、户外、车辆和建筑部件五类，每个都写了大小（米）。点名字，再点地面或桌面放下，不会悬空。用圆圈移动、转动、放大缩小。',
                '“Ready-made models” has five shelves: furniture, home, outdoor, vehicles and building parts, each with its size in metres. Click a name, then the floor or a table top: it stands on it, never in the air. Use the circles to move, turn and scale it.',
            ),
            (
                ('screens', '{L}-5-clip'),
                '身体穿进桌子、墙或别人时，在问题卡上点“把穿模移开”。这里写着哪几帧穿模、最深几厘米。东西不动时点“把东西移开”；否则点“在这些帧把人物移开”，前后几帧会慢慢过渡，不会跳。',
                'If a body goes into a table, a wall or another person, press “Move out of the thing” on the problem card. The page says on which frames and how deep. If the thing stands still, press “Move the thing out”; otherwise “Move the person out on these frames”, which eases in and out so nothing jumps.',
            ),
            (
                ('screens', '{L}-5-place'),
                '人物位置和原片对不上时，打开原片重叠，点“点原片里人物的脚”，再点原片里两脚中间的地面。也可以用箭头一点点移动。选“整个镜头”或“从这一帧开始”。',
                'If a person is not where the video shows them, turn the video overlay on, press “Click the feet in the video” and click the floor between the feet in the video. The arrows nudge the person too. Choose “Whole shot” or “From this frame on”.',
            ),
            (
                ('tools', '09-lines'),
                '在“相机”里用线对齐：把黄线、蓝线和圆点拖到原片里对应的位置，再点“按这些线放相机”。',
                'Under Camera, match with lines: drag the yellow and blue lines and the dots onto the matching places in the video, then press the button to place the camera.',
            ),
            (
                ('tools', '10-earlier'),
                '“以前的版本”可以回到较早保存的工作。现在的工作会先存成一个版本，不会丢。',
                '“Earlier versions” takes you back to work saved before. The work as it is now is kept as a version first, so nothing is lost.',
            ),
            (
                ('ux', '3-work'),
                '“快速检查”几秒钟就能找出悬空、穿地面和跳动，不用渲染。完整检查前先用它。',
                '“Quick check” finds floating feet, sinking and jumps in seconds, without drawing the frames. Use it before the full check.',
            ),
        ],
    ),
    (
        '4 完成',
        '4 Finish',
        [
            (
                None,
                '对照原片检查每个关键姿势。改动工程、原片或人物名称后，请重新检查。只交出当前通过检查的 ZIP，练习文件无需交出。',
                'Compare each key pose with the source video. Run the check again after changing the scene, video or names. Hand in only the verified ZIP for the current shot. Practice files stay separate.',
            ),
            (
                ('screens', '{L}-4-checking'),
                '点“检查我的工作”。检查会渲染每一帧，需要几分钟。可以随时取消，你的工作不会丢。',
                'Press “Check my work”. The check draws every frame and takes a few minutes. You can cancel at any time; your work is safe.',
            ),
            (
                ('screens', '{L}-4-problem'),
                '每个问题是一张卡片：哪里不对、为什么、在第几帧。“带我去看”跳到那一帧并放大问题的位置，那里会闪黄色的圈（“看整个画面”可以缩回），蓝色按钮是安全的修改。',
                'Each problem is a card: what is wrong, why it matters, and where. “Show me” jumps to the frame and zooms in on the problem, which flashes yellow (“Whole picture” zooms out); the blue button is a safe fix.',
            ),
            (
                ('screens', '{L}-4-how-to'),
                '“怎么改”给出几步做法。改完后点“再检查一次”。',
                '“How to” gives short steps. After fixing, press “Check again”.',
            ),
            (
                ('tools', '14-compare-over'),
                '“对照原片”可以叠在原片上、并排或只看线来比较。工具不能检查人物是否和原片对齐，高分不能证明画面一致，请自己看。',
                '“Compare with video” lays the work over the video, beside it, or as lines. The tool cannot check that people line up with the video; a high score does not prove a match, so look yourself.',
            ),
            (
                ('ux', '1-to-hand-in'),
                '通过后 ZIP 会放在 finished 文件夹，“1 选择”里的“要交出”会列出它。插上 U 盘，点“复制到 U 盘”。工具不会联网：组长会把 U 盘里的文件上传到网站。',
                'A passed ZIP goes into the finished folder and is listed under “To hand in” on 1 Choose. Plug in a USB stick and press “Copy to USB”. The tool never goes online: your team leader uploads what is on the stick.',
            ),
            (
                ('ux', '1-handed-in'),
                '工具把 ZIP 复制到 U 盘的 Ybtianke-hand-in 文件夹，再读一遍核对文件完整，然后标记为“已交出”。先在 Windows 里“安全弹出”U 盘再拔出，然后交给组长。U 盘满了、写保护或被拔出时，工具会告诉你，镜头不会被标记。',
                'Studio copies the ZIP into the Ybtianke-hand-in folder on the stick, reads it back to check it is whole, then marks the shot Handed in. Use “Safely remove” in Windows before pulling the stick out, then give it to your team leader. If the stick is full, write-protected or pulled out, Studio says so and the shot is not marked.',
            ),
        ],
    ),
    (
        '帮助',
        'Help',
        [
            (
                ('screens', '{L}-6-help'),
                '在“帮助”里可以调整文字大小、重新练习或生成求助文件。文件含设置、镜头信息、人物名称、备注、检查结果和日志。原片与工程可另行勾选。请在发送前检查内容。操作计时默认关闭，只在本机记录。',
                'Open Help to resize text, repeat practice or prepare a support ZIP. Review settings, shot details, actor labels, notes, results and logs before sharing. Video and work files are optional. Edit timing stays on this computer and is off by default.',
            ),
            (
                ('screens', '{L}-6-update'),
                '更新不需要联网：把分发人员给你的 studio-update-x.y.z.zip 放进工具文件夹，在“帮助”里点“安装更新”，然后关掉工具再打开。签名不对的更新不会被安装。之后还可以“回到”上一个版本。',
                'Updating needs no internet: put the studio-update-x.y.z.zip from your coordinator into the tool folder, press “Install the update” under Help, then close and start the tool again. An update without a good signature is refused. You can go back to the version before.',
            ),
        ],
    ),
    (
        '常见问题',
        'When something goes wrong',
        [
            (
                None,
                '返修包与本地镜头冲突时，请关闭工具，把本地镜头整个文件夹移到 jobs 外备份，再打开工具导入新版本。',
                'If a returned ZIP conflicts with a local shot, close Studio. Move the entire existing shot folder outside jobs as a backup. Reopen Studio to import the revision.',
            ),
            (
                None,
                '“工具还不能使用”：按屏幕上写的做，例如把文件夹移到短路径、腾出磁盘空间，或重新复制整个文件夹。',
                '“The tool cannot be used yet”: do what the screen says, for example move the folder to a short path, free disk space, or copy the whole folder again.',
            ),
            (
                None,
                '“上次检查被中断”：断电或关掉工具时检查没有完成。工作还在，再检查一次即可。',
                '“The last check was cut off”: the power went or the tool was closed during a check. Your work is still there; check again.',
            ),
            (
                None,
                '“这个镜头需要更新的工具”：在离线作业页下载新工具，或向分发人员要更新文件。',
                '“This shot needs a newer tool”: download the new tool from the offline page, or ask your coordinator for an update file.',
            ),
            (
                None,
                '快捷键（可以不用）：空格 播放，左右键 一帧，上下键 下一个姿势，Ctrl+Z 撤销，Ctrl+S 保存。',
                'Keys (optional): Space play, Left/Right one frame, Up/Down next pose, Ctrl+Z undo, Ctrl+S save.',
            ),
        ],
    ),
]

PAGE = """<!DOCTYPE html>
<html lang="{lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>
body {{ font: 16px/1.6 "Microsoft YaHei", "Segoe UI", sans-serif; margin: 0; background: #f4f4f2; color: #222; }}
main {{ max-width: 980px; margin: 0 auto; padding: 24px 20px 60px; }}
h1 {{ font-size: 28px; margin: 0 0 4px; }} h2 {{ font-size: 22px; margin: 40px 0 12px; border-bottom: 2px solid #2d6fd2; padding-bottom: 4px; }}
nav a, .other {{ color: #2d6fd2; margin-right: 14px; }} figure {{ margin: 18px 0 26px; }}
img {{ width: 100%; height: auto; border: 1px solid #ccc; border-radius: 4px; display: block; }}
figcaption, p {{ margin: 8px 0; max-width: 46em; }}
</style></head><body><main>
<h1>{title}</h1><p>{version} · {others}</p>
<nav>{nav}</nav>
{body}
</main></body></html>
"""


def picture(sources, where, lang):
    kind, name = where
    source = sources[kind if kind == 'screens' else f'{kind}-{lang}'] / (name.format(L=lang) + '.png')
    target = OUT / 'pics' / f"{lang}-{name.format(L=lang).replace(f'{lang}-', '')}.jpg"
    Image.open(source).convert('RGB').save(target, quality=80, optimize=True)
    return f'pics/{target.name}'


def main():
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument('screens', type=Path)
    ap.add_argument('--tools', nargs=2, required=True)
    ap.add_argument('--ux', nargs=2, required=True)
    ns = ap.parse_args()
    sources = {'screens': ns.screens}
    for kind in ('tools', 'ux'):
        for item in getattr(ns, kind):
            lang, folder = item.split('=', 1)
            sources[f'{kind}-{lang}'] = Path(folder)
    names = {'zh': '中文', 'en': 'English'}

    def words(pair, lang):
        return pair[0] if lang == 'zh' else pair[1]

    version = __import__('json').loads((HERE.parent / 'package.json').read_text('utf-8'))['version']
    (OUT / 'pics').mkdir(parents=True, exist_ok=True)
    for lang in names:
        nav, body = [], []
        for n, (zh, en, items) in enumerate(SECTIONS):
            title = words((zh, en), lang)
            nav.append(f'<a href="#s{n}">{html.escape(title)}</a>')
            body.append(f'<h2 id="s{n}">{html.escape(title)}</h2>')
            for where, *said in items:
                text = html.escape(words(said, lang))
                if where:
                    body.append(
                        f'<figure><img src="{picture(sources, where, lang)}" alt="" loading="lazy"><figcaption>{text}</figcaption></figure>'
                    )
                else:
                    body.append(f'<p>{text}</p>')
        (OUT / f'guide-{lang}.html').write_text(
            PAGE.format(
                lang=lang,
                title=words(('Ybtianke Studio 使用指南', 'Ybtianke Studio guide'), lang),
                version=words(('工具版本 ', 'Tool version '), lang) + version,
                others=' '.join(
                    f'<a class="other" href="guide-{c}.html">{n}</a>' for c, n in names.items() if c != lang
                ),
                nav=''.join(nav),
                body='\n'.join(body),
            ),
            'utf-8',
        )
    size = sum(p.stat().st_size for p in OUT.rglob('*') if p.is_file())
    print(f'Wrote {OUT} ({size / 1e6:.1f} MB)')


if __name__ == '__main__':
    main()
