# Ybtianke desktop app: support guide for team leaders / 组长支持指南

The most common problems first, then where things are on a tasker's PC.
先列最常见的问题，再说明文件在作业者电脑上的位置。

## 1. "My ZIP is not unpacking" / "ZIP 一直没有解压"
- In **Studio**, a red line under the shot list says why the ZIP could not be used. **Remove** beside it takes the ZIP off the list (close Ybtianke Studio first).
  Studio 页面镜头列表下方的红字说明原因。点旁边的“移除”可以把它从列表里去掉（先关闭 Ybtianke Studio）。
- **Most common cause:** the ZIP is broken or holds no shot. Ask an admin for a new copy, then press **Add shots** again.
  最常见原因：文件损坏或不是镜头包。请管理员重新发一份，再点“添加镜头”。
- **"Not a shot: …":** choose the shot's own folder, a folder of shots, or a shot ZIP.
  “这些不是镜头：…”：请选择镜头文件夹、装有镜头的文件夹，或镜头 ZIP。
- **"Only the video is here":** the task came without a Blender file. Press **Add Blender file…** and choose the one to start from.
  “只有原片”：这个任务没有带 Blender 文件。点“添加 Blender 文件…”，选择起始文件。

## 2. "Fix does nothing" / "Blender does not open" / "点修改没反应 / Blender 打不开"
- **"Opening Blender…" stays for a long time:** the first start can take about 30 s on slow PCs. Wait once.
  第一次启动在慢电脑上可能要 30 秒左右。
- **"Blender is open on … Switch?":** Blender already has another shot open. Press **Switch**; the other shot's work is saved first.
  “Blender 正在打开…要切换吗？”：按“切换”，原镜头的工作会自动保存。
- **Ybtianke Studio or Blender was just installed:** the app finds it by itself; it does not have to be started again.
  刚刚安装了 Ybtianke Studio 或 Blender：应用会自动找到，不用重启应用。
- **Still nothing:** Studio → **Tools → Self-test**, then send a screenshot of the result in chat.
  仍不行：Studio → 工具 → 自检，把结果截图发到聊天里。

## 3. "Upload is refused" / "上传不了"
- **"This is the very ZIP that was returned":** the shot was not changed yet. Press **Fix**, change what the reviewer asked for, run **Check**, then upload.
  “这就是被退回的那个 ZIP”：镜头还没有修改。点“修改”，按检视意见改好，检查通过后再上传。
- **"This ZIP has not passed the check in Studio":** in Blender, run **Check** until it passes, then upload.
  “这个 ZIP 没有通过 Studio 的检查”：在 Blender 里点“检查”直到通过再上传。
- **Unchecked uploads:** a ZIP chosen by hand can still go up unchecked after confirming. The reviewer then sees a "not checked" mark and will usually return it.
  手动选择的 ZIP 确认后仍可上传，但检视员会看到“未检查”标记，通常会退回。
- **"This task now belongs to …":** the task was reassigned. The local work is kept; talk to the leader before doing anything.
  任务已转给别人，本地修改保留，请先联系组长。
- **"Nobody holds this task now …":** its time ran out, or it was given back. **Take it and upload** takes it again; when the time had run out, it pays half.
  “现在没有人在做这个任务…”：时间已用完，或任务被退回了作业组。点“领取并上传”会重新领取；如果是时间用完，报酬减半。

## 4. "A shot came back" / "镜头被退回"
- Tasks → **Returned**, or the Studio page, where the shot has the tag **Needs fixes** and the reviewer's words. **Fix** opens it in Studio with the notes and the marked frames.
  在“任务 → 已退回”里，或在 Studio 页面（带“返修”标签和检视意见）点“修改”，意见和标记图会一起带进 Studio。
- When someone else changed the shot since, Fix fetches the newer version. The copy that was on this PC moves to `previous-shots` in the Studio folder, with its date.
  如果别人之后改过这个镜头，“修改”会取回新版本。本机原来的那份会带日期移到 Studio 文件夹的 `previous-shots` 里。
- **Team leaders and reviewers:** open the shot under **Review**, stop the video on a bad frame, press **Mark this frame**, then **Return for fixes** or **Approve**. Only one person reviews a shot at a time; **Take over** when the other person has left.
  组长和检视员：在“检视”里打开镜头，停在有问题的画面，点“标记这一帧”，然后“退回修改”或“通过”。同一时间只有一个人检视；对方已离开时点“接手检视”。
- **Fixing it yourself:** Review → ⋯ → **Fix in Studio**, check it there, then **Upload** on the Studio page. Another reviewer then decides on it.
  自己修改：检视 → ⋯ → “在 Studio 中修改”，检查通过后在 Studio 页面点“上传”。之后由另一位检视员决定。

## 5. "Upload/download stopped" / "上传或下载中断"
- Use **Pause** or **Resume** beside a file in the transfer panel. Adjust **Settings → Advanced → Simultaneous transfers** from 1 to 4. The default is 2.
  在传输面板中点击文件旁的“暂停”或“继续”。在“设置 → 高级 → 同时传输的文件数”中选择 1 到 4，默认是 2。
- After a restart, sign back in to the same account on the same site. Regular downloads return automatically. A paused download waits for **Resume**. If the server cannot confirm the file version, the download starts from the beginning.
  重启后请登录同一网站的原账号。普通下载会自动恢复，已暂停的下载要点“继续”。服务器无法确认文件版本时会重新下载。
- For interrupted Studio tasks or uploads, open **Settings → Transfer history**. Confirm the upload or select the original ZIP again. If it has changed, run Studio's check before uploading. Clearing history removes these shortcuts and leaves the local files in place.
  Studio 任务或上传中断后，请打开“设置 → 传输记录”，确认上传或重新选择原 ZIP。文件已修改时，请先在 Studio 里重新检查。清空记录会移除恢复入口，本地文件会保留。
- **"The file could not be saved":** the folder cannot be written to, or another program has the file open. Close that program, or choose another folder under **Settings → Advanced → Download folder**, then press **Retry**.
  “文件没能保存”：文件夹不能写入，或文件正被别的程序使用。关闭那个程序，或在“设置 → 高级 → 下载文件夹”里换一个文件夹，然后点“重试”。
- **"Downloaded. It goes in once Ybtianke Studio is closed":** close Ybtianke Studio; the shot then goes in by itself.
  “已下载。关闭 Ybtianke Studio 后会放进去”：关闭 Ybtianke Studio，镜头会自动放进去。

## 6. "I can't sign in" / "登录不了"
- **Forgotten password:** an admin gives a temporary password. When the account name is an email address, **Forgot password?** on the sign-in screen also opens the website's reset page.
  忘记密码：请管理员发一个临时密码。账号名是邮箱地址时，也可以点登录页的“忘记密码？”，在网站上重设。
- **"Choose your password":** a new account does this once, in the app. **Two-step sign-in** is turned on on the website: its page opens by itself in the browser. Finish it there, then try again in the app.
  “设置你的密码”：新账号在应用里设置一次。两步验证在网站上开启：浏览器会自动打开那个页面，完成后回到应用再试一次。
- **The sign-in screen says why a sign-in ended:** it expired, it was ended on another device, or the app could not read its settings and began again. Shots are never affected.
  登录页会说明为什么退出：登录过期、在其他设备上被结束，或应用读不了设置而重新开始。镜头不受影响。
- **"The date or time on this PC may be wrong":** Windows Settings → Time & language → turn on **Set time automatically**.
  “这台电脑的日期或时间可能不对”：Windows 设置 → 时间和语言 → 打开“自动设置时间”。
- **A message about a proxy or a safe connection:** the network or an antivirus program is in between. Try another network, or ask whoever looks after the PC or the network.
  提示代理或安全连接：网络或杀毒软件挡住了。换一个网络，或请管理电脑或网络的人处理。
- **New taskers** choose **Create account** on the sign-in screen and are signed in at once. Then they ask to join a team under **Teams**.
  新作业者在登录页选择“注册”，注册后直接登录，再到“团队”里申请加入团队。

## 7. "My status is not shown" / "组长看不到我的状态"
- **Status is shared only while Studio is open and the tasker is signed in.**
  只有登录并打开 Studio 时才会共享状态。
- **What is shared:** shot, step and score; nothing else.
  共享内容只有：镜头、步骤、分数。
- **Team now shows "Studio closed":** Studio was closed, or the PC is offline. It is no longer counted as working.
  “团队动态”显示“Studio 已关闭”：Studio 已关闭或电脑离线，不再算作正在做。

## 8. "My message did not go" / "消息没有发出去"
- **Not sent** stays under the message with the reason. Press **Try again**, **Edit** or **Discard**. The chat list shows it too.
  消息下会显示“未发送”和原因。点“重试”“编辑”或“丢弃”。聊天列表里也会显示。
- **No connection:** the chats saved on this PC can still be read (**Saved chats**).
  没有网络时，仍可查看保存在本机的聊天（“已保存的聊天”）。

## 9. "The app does not update" / "应用没有更新"
- The bar at the top says what the update waits for: Ybtianke Studio, a call, a transfer or a message on its way. It goes on when that ends.
  顶部会说明更新在等什么：Ybtianke Studio、通话、文件传输或正在发送的消息。结束后会自动继续。
- **Not now** puts it off. A required update has no such button and counts down 60 s before it restarts the app.
  “暂不重启”可以推迟。必须安装的更新没有这个按钮，会倒计时 60 秒后重启。
- **A new version has a problem:** Settings → App updates → **Go back to the previous app version**. The shots stay.
  新版本有问题：设置 → 应用更新 → “回到上一个应用版本”。镜头会保留。

## Where things are / 文件位置
- **Shots / 镜头:** `Documents\Ybtianke Studio\jobs\<shot>`
- **Passed ZIPs / 通过的 ZIP:** `Documents\Ybtianke Studio\finished`
- **Older copies / 旧副本:** `Documents\Ybtianke Studio\previous-shots`
- **Downloads / 下载:** the folder chosen at the first download; change it under **Settings → Advanced → Download folder**. 第一次下载时选择的文件夹；在“设置 → 高级 → 下载文件夹”里更改。
- **App data / 应用数据:** `%APPDATA%\Ybtianke` (older profiles may use `%APPDATA%\Model3D`).
  - `desktop.sqlite` holds settings, transfer records, and the encrypted chat cache, drafts and unsent messages. 保存设置、传输记录，以及加密的聊天缓存、草稿和未发送的消息。
  - `session.bin` holds the encrypted sign-in. 保存加密登录信息。
- **Signing out** never deletes shots. It deletes the saved chats, drafts and messages that were not sent; the app asks first when there are any.
  退出登录不会删除镜头，但会删除本机的聊天缓存、草稿和未发送的消息；有这些内容时会先询问。

## Offline PCs (no internet) / 离线电脑
- **Do not sign in.** Studio works fully offline. 不登录即可离线使用。
- **Hand-in:** Studio → **Copy to USB** writes the passed ZIPs to a `Ybtianke-hand-in` folder on the stick you pick.
  交付：Studio → “复制到 U 盘”，写到所选 U 盘的 `Ybtianke-hand-in` 文件夹。
- **Website tasks are uploaded, not copied.** The button takes only shots of no website task. One task's ZIP can be copied from its ⋯ menu; the website does not have it until someone uploads it.
  网站任务要上传，不走 U 盘。这个按钮只复制不属于网站任务的镜头。单个任务的 ZIP 可以从 ⋯ 菜单复制，但在有人上传之前网站并没有收到。
- **Set "This PC is for" in Settings** so the admins know whose USB files these are.
  请在设置里填写“这台电脑给谁用”。
