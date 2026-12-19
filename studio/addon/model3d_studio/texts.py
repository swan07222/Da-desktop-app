"""Every word on the screen, Chinese and English. Problem cards have theirs in cards.json."""

from .texts_work import TEXTS as _WORK
from .texts_more import TEXTS as _MORE
from .texts_view import TEXTS as _VIEW
from .texts_desk import TEXTS as _DESK

language = 'zh'
LANGUAGES = {'zh': '中文', 'en': 'English'}

TEXTS = {
    'product': ('Ybtianke Studio', 'Ybtianke Studio'),
    'step_1': ('选择', 'Choose'), 'step_2': ('识别', 'Identify'), 'step_3': ('修改', 'Fix'), 'step_4': ('完成', 'Finish'),
    'finding_n': ('问题 {n} / {of}', 'Issue {n} of {of}'),
    'related_notes': ('相关提示 {n} 条，见详情', 'Related notes in Details ({n})'),
    'finish_title': ('最终检查', 'Final check'),
    'manual_edit': ('手动修改', 'Edit manually'),
    'preview_first': ('第一帧', 'First'),
    'preview_issue': ('问题帧', 'Issue'),
    'preview_last': ('最后一帧', 'Last'),
    'keep_recheck': ('保留并重新检查', 'Keep and recheck'),
    'show_after': ('查看修改效果', 'Show proposed change'),
    'choose_real': ('选择真正的镜头', 'Choose a real shot'),
    'now_before': ('这是修改前的画面。点“{b}”再决定。', 'This is the original. Press “{b}” to review the fix.'),
    'new_findings': ('新增问题 {n} 个', 'New findings ({n})'),
    'saved': ('已保存 {time}', 'Saved {time}'), 'unsaved': ('没有保存', 'Not saved'), 'help': ('帮助', 'Help'), 'advanced': ('完整 Blender', 'Full Blender'), 'simple': ('返回简单界面', 'Back to simple view'),
    'language': ('语言', 'Language'), 'other_language': ('English', '中文'),
    # help
    'open_guide': ('打开使用指南', 'Open the guide'), 'practice_again': ('再做一次练习', 'Practice again'),
    'help_file': ('求助文件', 'Help file'),
    'reading_still': ('读取原片画面', 'Reading reference frame'),
    'reading_model': ('正在导入模型', 'Importing model'),
    'help_file_about': ('含版本、设置、镜头信息、人物名称、备注、检查结果和日志。发送前请检查。原片和工程需要单独勾选。',
                        'Includes versions, settings, shot details, actor labels, notes, results and logs. Review before sharing. Video and work files are optional.'),
    'help_video': ('放入原片', 'Add the original video'), 'help_blend': ('放入我的工程文件（.blend）', 'Add my work (.blend)'),
    'make_help_file': ('生成求助文件', 'Make help file'), 'making_help': ('正在生成求助文件', 'Making the help file'),
    'help_made': ('已保存在 help 文件夹：{file}。把它发给分发人员。', 'Saved in the help folder: {file}. Send it to your coordinator.'),
    'updates': ('更新', 'Updates'), 'no_update': ('没有新的更新。把 studio-update 开头的 ZIP 放进工具文件夹，再点“重新查找”。', 'No new update. Put a studio-update ZIP into the tool folder, then press Look again.'),
    'update_ready': ('可以安装 {version} 版。你的镜头和工作都会保留，Blender 不会更换。', 'Version {version} can be installed. Your shots and work are kept; Blender is not replaced.'),
    'install_update': ('安装更新', 'Install the update'), 'updating': ('正在更新', 'Updating'),
    'go_back_to': ('回到 {version} 版', 'Go back to version {version}'),
    'restart': ('现在是 {version} 版', 'Version {version} is in place'), 'restart_about': ('新版本要在工具重新打开后才生效。在那之前不能继续工作。你的工作会先保存。', 'The new version works once the tool starts again. Until then nothing more can be done here. Your work is saved first.'),
    'versions': ('工具 {tool} · QC {qc} · Blender {blender} · FFmpeg {ffmpeg}', 'Tool {tool} · QC {qc} · Blender {blender} · FFmpeg {ffmpeg}'),
    'keys_about': ('快捷键（可以不用）：空格 播放，左右键 一帧，上下键 下一个姿势，N / Shift+N 下一个 / 上一个问题，P 循环播放问题段，L 慢速循环，V 叠加原片，H 显示或隐藏快捷键卡，Shift+L 轻量模式，Ctrl+Z 撤销，Ctrl+S 保存。', 'Keys (optional): Space play, Left/Right one frame, Up/Down next pose, N / Shift+N next / previous problem, P loop the problem, L loop slowly, V video overlay, H show or hide the keys card, Shift+L light mode, Ctrl+Z undo, Ctrl+S save.'),
    'advanced_about': ('完整 Blender：Blender 自己的界面，给熟悉 Blender 的人用。工具的向导和问题卡片会隐藏，被锁住的按键会恢复。上方“返回简单界面”可以回来。',
                       'Full Blender: Blender’s own window, for people who know Blender. The tool’s guides and problem cards are hidden and the keys it locks work again. “Back to simple view” at the top returns here.'),
    'to_problems': ('还有 {n} 个问题', '{n} left to fix'),
    'also_found': ('同一处还发现：{title}。', 'Also found here: {title}.'), 'last_score': ('上次检查：{n} 分（满分 5）', 'Last check: {n} of 5'),
    'to_upload': ('要交出：{n} 个', 'To hand in: {n}'),
    'upload_about': ('这些镜头已通过检查。插上 U 盘，按“复制到 U 盘”，然后把 U 盘交给组长。本工具不会联网。', 'These shots passed. Plug in a USB stick, press “Copy to USB”, then give the stick to your team leader. This tool never goes online.'),
    'usb_all': ('全部 {n} 个复制到 U 盘 {drive}', 'Copy all {n} to USB {drive}'),
    'usb_one': ('复制到 U 盘 {drive}', 'Copy to USB {drive}'),
    'usb_tip': ('把通过检查的 ZIP 复制到 U 盘的 Ybtianke-hand-in 文件夹，复制后会核对文件是否完整', 'Copy the passed ZIP into the Ybtianke-hand-in folder on the stick; the copy is checked to be whole'),
    'usb_none': ('没有找到 U 盘。插上 U 盘，然后按“重新查找”。', 'No USB stick found. Plug one in, then press “Look again”.'),
    'handed': ('{n} 个 ZIP 已复制到 U 盘 {drive}', '{n} ZIP(s) copied to USB {drive}'),
    'handed_about': ('已核对，文件完整。在 Windows 里先“安全弹出”U 盘再拔出，然后交给组长。', 'Checked: the copies are whole. Use “Safely remove” in Windows before pulling the stick out, then give it to your team leader.'),
    'upload_show': ('显示文件', 'Show file'),
    'upload_copy': ('复制文件', 'Copy file'),
    'upload_done': ('已自己复制', 'Copied by hand'),
    'copied': ('已复制', 'copied'),
    'copied_about': ('粘贴到 U 盘的 Ybtianke-hand-in 文件夹（旧 U 盘上已有的 Model3D-hand-in 也可以）。', 'Paste it into the Ybtianke-hand-in folder on a USB stick (or into the Model3D-hand-in folder a stick already has).'),
    'uploaded': ('已交出', 'Handed in'),
    'uploaded_at': ('已交出 · {time}', 'Handed in · {time}'),
    'not_uploaded': ('其实还没交出', 'Not handed in'),
    'upload_tip_show': ('在文件夹里显示这个 ZIP', 'Show this ZIP in its folder'),
    'upload_tip_copy': ('把 ZIP 复制到剪贴板，再粘贴到 U 盘', 'Put the ZIP on the clipboard to paste onto a USB stick'),
    'upload_tip_done': ('已经自己复制过了：点这里，它就不再列出', 'Already copied by hand: press it and it leaves this list'),
    'upload_tip_undo': ('其实还没交出：放回要交出的列表', 'Not handed in after all: back on the list'),
    'progress': ('{n} 个镜头 · 已交出 {sent} · 待交出 {ready} · 还要做 {left}', '{n} shots · {sent} handed in · {ready} to hand in · {left} to do'),
    'whole_picture': ('看整个画面', 'Whole picture'),
    'all_tools': ('全部工具', 'All tools'),
    'fewer_tools': ('只看常用工具', 'Fewer tools'),
    'coach': ('练习第 {i}/{of} 步：', 'Practice step {i} of {of}: '),
    'now_no_shots': ('把镜头文件夹或 ZIP 放进 jobs 文件夹，然后点“重新查找”。', 'Put shot folders or ZIPs into the jobs folder, then press “Look again”.'),
    'now_upload': ('有 {n} 个 ZIP 要复制到 U 盘（在下面），或者打开一个镜头。', 'Copy the finished ZIPs ({n}) to a USB stick (below), or open a shot.'),
    'coach_name': ('欢迎！这是一个练习镜头。先在右边的框里写出描边的人是谁，例如“穿黑衣服的男人”，然后按回车。',
                   'Welcome! This is a practice shot. Type who the outlined person is in the box on the right, for example “man in black”, then press Enter.'),
    'coach_start_work': ('写好名字后，点蓝色的“{b}”。', 'Press the blue button “{b}”.'),
    'coach_show_me': ('点蓝色的“{b}”，看看问题在哪里。', 'Press the blue button “{b}” to see where the problem is.'),
    'coach_fix': ('点蓝色的“{b}”。工具会先给你看改好的样子。', 'Press the blue button “{b}”. You see the change before it is kept.'),
    'coach_keep': ('看看改好的样子，然后点蓝色的“{b}”。', 'Look at the change, then press the blue button “{b}”.'),
    'now_choose': ('选一个镜头，然后点“打开”。', 'Choose a shot, then press “Open”.'),
    'now_name': ('写出描边的人在原片里是谁。', 'Say who the outlined person is in the video.'),
    'now_find': ('点“{b}”。', 'Press “{b}”.'),
    'now_keep': ('看看改动，然后点“{b}”或“{c}”。', 'Look at the change, then press “{b}” or “{c}”.'),
    'now_compare': ('和原片比一比，每个姿势回答一次。', 'Compare with the video and answer for each position.'),
    'now_tool': ('用这个工具改好，再点“返回”。', 'Use this tool, then press “Back”.'),
    'now_fix_n': ('还有 {n} 个问题。改好后点“{b}”。', '{n} problems left. Fix them, then press “{b}”.'),
    'now_fix_n_1': ('还有 1 个问题。改好后点“{b}”。', '1 problem left. Fix it, then press “{b}”.'),
    'now_work': ('把和原片不一样的地方改好，然后点“{b}”。', 'Change what differs from the video, then press “{b}”.'),
    'now_quick_fix': ('还有 {n} 个问题：点卡片上的蓝色按钮。', '{n} problems left: press the blue button on a card.'),
    'now_quick_fix_1': ('还有 1 个问题：点卡片上的蓝色按钮。', '1 problem left: press the blue button on the card.'),
    'now_changed': ('作品改过了：点“{b}”。', 'The work changed: press “{b}”.'),
    'now_passed': ('通过了！在“1 选择”里交出 ZIP。', 'Passed! Hand in the ZIP from 1 Choose.'),
    'models': ('现成模型', 'Ready-made models'),
    'ready_models': ('现成模型（家具、树、车…）', 'Ready-made models (furniture, trees, cars…)'),
    'models_about': ('点一个模型，再点地面放下。不用自己搭。', 'Press a model, then click on the floor to put it there. No need to build it.'),
    'models_room': ('室内', 'Indoors'),
    'models_outside': ('室外', 'Outdoors'),
    'models_own': ('我的模型', 'My models'),
    'models_furniture': ('家具', 'Furniture'),
    'models_home': ('家居', 'Home'),
    'models_outdoor': ('户外', 'Outdoor'),
    'models_vehicles': ('车辆', 'Vehicles'),
    'models_building': ('建筑部件', 'Building parts'),
    'no_own_models': ('还没有自己的模型。', 'No models of your own yet.'),
    'add_model': ('添加模型文件…', 'Add a model file…'),
    'add_model_about': ('可以用 .blend、.obj、.fbx、.glb、.gltf 或 .stl 文件。工具只保留一个灰色模型，文件里的其他东西都不会进到作品里。', 'A .blend, .obj, .fbx, .glb, .gltf or .stl file. The tool keeps one plain grey model of it; nothing else of the file goes into the work.'),
    'model_added': ('已添加“{name}”。点它，再点地面放下。', 'Added “{name}”. Press it, then click on the floor.'),
    'model_bad': ('没有添加：{why}', 'Not added: {why}'),
    'model_gone': ('这个模型已经不在了。', 'This model is not there any more.'),
    'skip_practice': ('跳过练习', 'Skip the practice'),
    'text_size': ('文字大小', 'Text size'),
    'side_by_side': ('并排对比', 'Side by side'), 'video_side': ('原片', 'Original video'), 'camera_side': ('相机画面', 'Camera view'),
    'camera_here': ('相机', 'Camera'), 'camera_way': ('相机在这边', 'Camera this way'),
    'stage_help': ('打包', 'packing'), 'stage_update': ('安装', 'installing'),
    'camera_view': ('相机画面', 'Camera view'), 'free_view': ('自由查看', 'Free view'), 'video': ('叠加原片', 'Video overlay'),
    # 1 choose
    'choose': ('选择镜头', 'Choose a shot'), 'fix': ('返修', 'Sent back'),
    'new': ('未开始', 'New'), 'working': ('进行中', 'Working'), 'problems': ('有问题', 'Problems'), 'ready': ('可以交出', 'Ready to hand in'), 'broken': ('不能打开', 'Cannot open'),
    'notes': ('审核员的要求', 'What the reviewer asked for'), 'marks': ('查看审核员的标记', 'See the reviewer’s marks'), 'open': ('打开 {shot}', 'Open {shot}'), 'open_working': ('继续 {shot}', 'Continue {shot}'), 'open_problems': ('修改 {shot}', 'Fix {shot}'),
    'undo': ('撤销', 'Undo'), 'redo': ('重做', 'Redo'), 'next_problem': ('下一个问题', 'Next problem'), 'prev_problem': ('上一个问题', 'Previous problem'),
    'no_jobs': ('把镜头文件夹或 ZIP 放进 jobs 文件夹。', 'Put shot folders or ZIPs into the jobs folder.'), 'look_again': ('重新查找', 'Look again'),
    'first_time': ('第一次使用？', 'First time here?'), 'first_about': ('先做五分钟练习。不会影响真正的镜头。', 'Try the five-minute practice. It does not touch your real shots.'), 'skip': ('跳过', 'Skip'),
    'practice_shot': ('练习', 'Practice'), 'unfit': ('工具还不能使用', 'The tool cannot be used yet'), 'zip_bad': ('有 ZIP 打不开', 'A ZIP could not be opened'),
    'cut': ('上次检查被中断，请再检查一次：', 'The last check was cut off. Check again: '), 'trouble': ('没有完成', 'Not finished'),
    'practice': ('五分钟练习', 'Five-minute practice'), 'practice_about': ('改好一处悬空，再做一次检查。', 'Fix one floating person, then check the shot.'),
    # 2 prepare
    'prepare': ('识别人物', 'Identify the people'), 'size_speed': ('画面尺寸和速度', 'Picture size and speed'), 'original': ('原片', 'Original video'),
    'camera_there': ('相机', 'Camera'), 'floor_there': ('地面', 'Floor'), 'people_there': ('人物', 'People'), 'names': ('人物名称', 'Names of people'), 'ok': ('好了', 'Ready'), 'look': ('请看下面', 'See below'), 'missing': ('没有', 'Missing'), 'to_answer': ('还差 {n} 个', '{n} to answer'),
    'who': ('描边的人是谁？', 'Who is the outlined person?'), 'describe': ('写出他在原片里的样子：', 'Describe them as seen in the video:'),
    'play_video': ('播放原片', 'Play the video'), 'start_work': ('保存并查找问题', 'Save and find problems'), 'name_first': ('先写出这个人是谁', 'First say who this is'),
    'next_person': ('下一个人', 'Next person'), 'person_n': ('第 {n} 个人，共 {of} 个', 'Person {n} of {of}'), 'names_same': ('两个人的名称不能一样', 'Two people have the same name'),
    'other_length': ('起始文件有 {a} 帧，原片有 {b} 帧。已按原片设置，请对照动作。', 'The starter has {a} frames, the video {b}. It now follows the video; compare the movement.'),
    'no_camera': ('起始文件里没有相机。请在“修改”里处理。', 'The starter file has no camera. Add one under Fix.'),
    'no_floor': ('有人物脚下没有地面。请在“修改”里添加。', 'There is no floor under a person. Add one under Fix.'),
    'no_people': ('没有找到人物。如果原片里有人，请告诉分发人员。', 'No people were found. If the video shows people, tell your coordinator.'),
    'kept': ('有人物不能安全地转换，所以保留了原来的样子。', 'A person could not be converted safely, so the original was kept.'),
    'open_work': ('查找问题', 'Find problems'),
    # 3 work
    'work': ('修改', 'Fix'), 'people': ('人物', 'People'), 'room': ('场景', 'Room'), 'camera': ('相机', 'Camera'),
    'drag': ('在画面里拖动蓝色圆圈。', 'Drag a blue circle in the picture.'), 'save_pose': ('保存这个姿势', 'Save this pose'),
    'copy_pose': ('复制姿势', 'Copy pose'), 'mirror_pose': ('左右翻转', 'Mirror pose'), 'feet_on_floor': ('脚贴地面', 'Feet on floor'), 'pin_foot': ('固定脚', 'Keep foot still'),
    'ready_poses': ('常用姿势', 'Ready poses'), 'walk': ('沿线行走', 'Walk on a line'),
    'room_about': ('选一个物体，再点地面放下。', 'Choose a thing, then click on the floor.'),
    'floor': ('地面', 'Floor'), 'wall': ('墙', 'Wall'), 'box': ('方块', 'Box'), 'stairs': ('楼梯', 'Stairs'), 'table': ('桌子', 'Table'), 'chair': ('椅子', 'Chair'), 'bed': ('床', 'Bed'), 'more': ('更多…', 'More…'), 'make_room': ('做一个房间', 'Make a room'),
    'camera_about': ('让地面和墙的线对齐原片。在自由视角里拖红、绿、蓝箭头（X、Y、Z）可以移动相机，它的整条路线一起移动。', 'Line up the floor and walls with the video. In Free view, drag the red, green or blue arrow (X, Y, Z) to move the camera; its whole path moves with it.'), 'match_lines': ('用线对齐', 'Match with lines'), 'move_camera': ('移动相机', 'Move camera'), 'save_camera': ('保存相机', 'Save camera'),
    # 4 check
    'not_checked': ('还没有检查', 'Not checked yet'), 'not_checked_about': ('检查会渲染每一帧，需要几分钟。', 'The check draws every frame. It takes a few minutes.'),
    'was_cancelled': ('检查已取消，没有新结果。', 'The check was cancelled. There is no new result.'), 'stale': ('检查后又有改动。下面是旧的结果。', 'The work changed after this check. These are the old results.'),
    'unfinished': ('检查没有完成', 'The check did not finish'), 'left_out': ('有些地方没有检查，所以没有生成 ZIP。', 'Some things were not checked, so no ZIP was made.'),
    'zip_ready': ('ZIP 已生成', 'The ZIP is ready'), 'show_folder': ('打开文件夹', 'Open the folder'),
    'practice_done': ('练习完成，你已经准备好了', 'Practice finished. You are ready'), 'practice_next': ('做得好！现在可以选择真正的镜头。', 'Well done! Now choose a real shot.'),
    'count_0': ('没有要改的问题', 'Nothing to fix'), 'count_1': ('有 1 个问题要改', '1 problem to fix'), 'count_n': ('有 {n} 个问题要改', '{n} problems to fix'),
    'show_me': ('带我去看', 'Show me'), 'how_to': ('怎么改', 'How to'), 'details': ('详细信息', 'Details'), 'why': ('为什么要改', 'Why it matters'),
    'must_fix': ('必须改', 'Must fix'), 'improve': ('可以改进', 'Could be better'), 'by_eye': ('请你看一看', 'Please look yourself'), 'from_video': ('来自原片', 'From the original video'), 'by_tool': ('由工具处理', 'For the tool'),
    'score': ('现在的分数：{n}', 'Score now: {n}'), 'D1': ('文件', 'Files'), 'D2': ('接触地面', 'Floor contact'), 'D3': ('动作', 'Movement'), 'D4': ('场景相机', 'Scene'),
    'no_proof': ('请自己对照原片。高分不能证明画面一致。', 'Compare with the video yourself. A high score does not prove a match.'),
    'make_zip': ('生成 ZIP', 'Make the ZIP'),
    'all_findings': ('另外 {n} 条提醒', '{n} more notes'), 'back': ('返回', 'Back'),
    'checking': ('正在检查', 'Checking'), 'stage': ('第 {n} 步，共 {of} 步：{name}', 'Step {n} of {of}: {name}'),
    'starting': ('正在准备', 'Getting ready'), 'starting_about': ('第一次大约需要 20 秒。', 'The first time takes about 20 seconds.'), 'listing': ('正在查找镜头', 'Looking for shots'), 'opening': ('正在准备镜头', 'Preparing the shot'), 'cancelling': ('正在取消…', 'Cancelling…'),
    'stage_files': ('检查文件', 'checking the files'), 'stage_video': ('读取原片', 'reading the video'), 'stage_people': ('准备人物', 'preparing the people'), 'stage_deliver': ('生成 ZIP', 'making the ZIP'), 'stage_copy': ('复制', 'copying'), 'stage_pack': ('打包', 'packing'), 'stage_render': ('渲染第 {a} 帧，共 {b} 帧', 'frame {a} of {b}'), 'stage_check': ('自检', 'checking'),
    'time_passed': ('已用 {time}', 'Time passed: {time}'), 'cancel': ('取消', 'Cancel'), 'cancel_safe': ('可以随时取消，你的工作不会丢。', 'You can cancel at any time. Your work is safe.'),
    # fixes a card can offer
    'fix_feet_on_floor': ('把脚放到地面', 'Put feet on floor'), 'fix_add_floor': ('添加地面', 'Add floor'), 'fix_smooth': ('把动作改顺', 'Smooth the movement'), 'fix_smooth_camera': ('把相机改顺', 'Smooth the camera'),
    'fix_choose_camera': ('选择相机', 'Choose the camera'), 'fix_name_people': ('填写人物', 'Name the people'), 'fix_prepare': ('回到识别', 'Go to Identify'),
    'fix_compare': ('对照原片', 'Compare with video'), 'fix_clip': ('把穿模移开', 'Move out of the thing'), 'fix_place': ('移动到原片位置', 'Move to the video place'), 'fix_object_down': ('放到下面的面上', 'Put it on the surface'), 'fix_help_file': ('做求助文件', 'Make help file'), 'fix_pin_foot': ('固定脚', 'Keep foot still'),
    # bottom
    'prev_pose': ('上一姿势', 'Prev pose'), 'next_pose': ('下一姿势', 'Next pose'), 'play': ('播放', 'Play'), 'stop': ('停止', 'Stop'), 'frame': ('第 {n} 帧', 'Frame {n}'),
    # in the picture
    'hint_2': ('请说明描边的人是谁', 'The outlined person is the one to name'),
    'hint_3': ('拖动圆圈来移动身体。按 Ctrl+Z 可以撤销。', 'Drag a circle to move that part. Ctrl+Z goes back.'), 'hint_room': ('先选物体，再点地面。', 'Choose a thing, then click on the floor.'), 'hint_camera': ('让地面和墙对齐原片。', 'Line up the floor and walls with the video.'),
    'hint_4': ('红色的线标出问题', 'The red line shows the problem'),
    'cm': ('{n} 厘米', '{n} cm'), 'not_yet': ('这个按钮还没有接通。', 'This button is not connected yet.'),
    # the first minute, Choose, Identify and the top bar
    'purpose': ('改好问题，检查，交出。', 'Fix the problems, check, hand in.'),
    'strip_open': ('打开', 'Open'), 'strip_fix': ('修改', 'Fix'), 'strip_check': ('检查', 'Check'), 'strip_send': ('交出', 'Hand in'),
    'practice_ready_title': ('你准备好了', 'You are ready'),
    'practice_ready_about': ('真正的镜头和练习一样：打开，改好问题，检查，再复制到 U 盘交给组长。不同的是，真正的镜头会保存，做好的 ZIP 会列在“要交出”里。',
                    'A real shot works like the practice: open it, fix the problems, check it, then copy it to a USB stick for your team leader. The difference: a real shot is kept, and its ZIP is listed under “To hand in”.'),
    'stuck': ('卡住了？', 'Stuck?'),
    'stuck_tip': ('打开帮助：使用指南、再做一次练习，或者做一个求助文件发给分发人员。', 'Opens Help: the guide, the practice again, or a help file to send to your coordinator.'),
    'language_tip': ('现在的语言是{now}。点这里换成{other}。', 'The language is {now} now. Press to change it to {other}.'),
    'step_here': ('你现在在这一步', 'You are on this step'),
    'step_tip_1': ('回到镜头列表。你的工作会先保存。', 'Back to the list of shots. Your work is saved first.'),
    'step_tip_2': ('写出每个人是谁', 'Say who each person is'),
    'step_tip_3': ('改好问题', 'Fix the problems'),
    'step_tip_4': ('做最终检查', 'Do the final check'),
    'step_wait_open': ('先打开一个镜头', 'Open a shot first'),
    'step_wait_names': ('先写出每个人是谁', 'Name the people first'),
    'step_wait_busy': ('先做完或关掉眼前这件事', 'Finish or close what is open first'),
    'saved_now': ('刚刚已保存', 'Saved just now'), 'saved_ago': ('{n} 分钟前已保存', 'Saved {n} min ago'), 'unsaved_changes': ('有未保存的改动', 'Unsaved changes'),
    'save_now': ('保存', 'Save'), 'save_tip': ('现在保存你的工作。工具每分钟也会自己保存。', 'Save your work now. The tool also saves by itself every minute.'),
    'read_only_tag': ('只读', 'read-only'),
    'full_title': ('进入完整 Blender？', 'Go to Full Blender?'),
    'full_warn': ('工具的向导和问题卡片会隐藏，被锁住的按键会恢复。你的工作不会丢。', 'The tool’s guides and problem cards are hidden and the keys it locks work again. Your work is not lost.'),
    'full_go': ('进入完整 Blender', 'Go to Full Blender'),
    'sent_back_about': ('审核员把这个镜头退回来了。', 'The reviewer sent this shot back.'),
    'from_site': ('来自网站', 'From the website'), 'from_usb': ('来自 U 盘或文件夹', 'From a USB stick or a folder'),
    'handed_group': ('已交出的镜头：{n} 个', 'Handed in: {n} shots'),
    'unknown_person': ('“{name}”看不出是一个人物：需要头、躯干、两只手臂和两条腿，共 10 个部分，现在找到 {n} 个。缺少：{missing}。',
                       '“{name}” is not seen as a person: it needs a head, a torso, two arms and two legs (10 parts), and {n} were found. Missing: {missing}.'),
    'help_for_coordinator': ('做一个求助文件给分发人员', 'Make a help file for my coordinator'),
    'id_add_remove': ('添加或删除人物', 'Add or remove a person'),
    'id_add_about': ('点一下，再点地面放一个新人物。然后写出他是谁。', 'Press it, then click on the floor to put a new person there. Then say who it is.'),
    'id_add': ('添加人物', 'Add a person'), 'id_this_person': ('这个人', 'this person'),
    'id_remove_about': ('原片里没有“{who}”时才删除。可以用 Ctrl+Z 撤销。', 'Only remove {who} if they are not in the video. Ctrl+Z brings them back.'),
    'id_remove': ('删除 {who}', 'Remove {who}'),
}


def merge(base, *tables):
    """One table of all texts. A key in two tables would leave one wording unused without a word: it raises instead"""
    merged = dict(base)
    for table in tables:
        twice = sorted(set(merged) & set(table))
        if twice:
            raise KeyError(f'texts defined twice: {", ".join(twice)}')
        merged.update(table)
    return merged


TEXTS = merge(TEXTS, _WORK, _MORE, _VIEW, _DESK)


def pick(pair):
    return pair[0 if language == 'zh' else 1]


def t(key, **values):
    text = pick(TEXTS[key])
    return text.format(**values) if values else text


def choose(code):
    global language
    language = code if code in LANGUAGES else 'zh'
