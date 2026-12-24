# Ybtianke desktop app: support guide for team leaders / 组长支持指南

One page. Five common problems first, then where things are on a tasker's PC.
一页纸：先列最常见的五个问题，再说明文件在作业者电脑上的位置。

## 1. "My ZIP is not unpacking" / "ZIP 一直没有解压"
- In **Studio**, a red line under the shot list says why the ZIP could not be used.
  Studio 页面镜头列表下方的红字说明原因。
- **Most common cause:** the ZIP is broken or holds no shot. Ask the dispatcher for a new copy.
  最常见原因：文件损坏或不是镜头包。请分发人员重新发一份。
- **To clear it:** delete the ZIP from `Documents\Ybtianke Studio\jobs` (open it with Studio → Open folder).
  删除方法：Studio → 打开文件夹，把它从 `jobs` 里删掉。

## 2. "Fix does nothing" / "Blender does not open" / "点修改没反应 / Blender 打不开"
- **"Opening Blender…" stays for a long time:** the first start can take about 30 s on slow PCs. Wait once.
  第一次启动在慢电脑上可能要 30 秒左右。
- **"Blender is open on … Switch?":** Blender already has another shot open. Press **Switch**; the other shot's work is saved first.
  “Blender 正在打开…要切换吗？”：按“切换”，原镜头的工作会自动保存。
- **Still nothing:** Studio → **Self-test**, then send a screenshot of the result in chat.
  仍不行：Studio → 自检，把结果截图发到聊天里。

## 3. "Upload says not checked" / "上传提示未检查"
- The shot has not passed Studio's check. In Blender, run **Check** until it passes, then upload.
  镜头还没有通过 Studio 检查。在 Blender 里点“检查”直到通过再上传。
- **Unchecked uploads:** the tasker can still upload unchecked after confirming. The reviewer then sees "not checked by Studio" and will usually return it.
  确认后仍可上传，但审核会看到“未经 Studio 检查”，通常会退回。

## 4. "Upload/download stopped" / "上传或下载中断"
- Use **Pause** or **Resume** beside a file in the transfer panel. Adjust **Settings → Advanced → Simultaneous transfers** from 1 to 4. The default is 2.
  在传输面板中点击文件旁的“暂停”或“继续”。在“设置 → 高级 → 同时传输的文件数”中选择 1 到 4，默认是 2。
- After a restart, sign back in to the same account on the same site. Regular downloads return automatically. A paused download waits for **Resume**. If the server cannot confirm the file version, the download starts from the beginning.
  重启后请登录同一网站的原账号。普通下载会自动恢复，已暂停的下载要点“继续”。服务器无法确认文件版本时会重新下载。
- For interrupted Studio tasks or uploads, open **Settings → Transfer history**. Confirm the upload or select the original ZIP again. If it has changed, run Studio's check before uploading. Clearing history removes these shortcuts and leaves the local files in place.
  Studio 任务或上传中断后，请打开“设置 → 传输记录”，确认上传或重新选择原 ZIP。文件已修改时，请先在 Studio 里重新检查。清空记录会移除恢复入口，本地文件会保留。
- A returned shot stays in place during download. After the replacement arrives, look for the dated original under `previous-shots` in the Studio folder.
  下载退回任务时旧镜头保留在原处。新文件下载完成后，可在 Studio 文件夹的 `previous-shots` 中找到带日期的旧副本。
- **"Not yours":** the task was reassigned. The local work is kept; talk to the leader before doing anything.
  任务已转给别人，本地修改保留，请先联系组长。
- **"Password / two-step needed":** press **Open website**, finish it there, then come back.
  按“打开网站”，在网站完成后回来。

## 5. "I can't sign in / my status is not shown" / "登录不了 / 组长看不到我的状态"
- **Status is shared only while Studio is open and the tasker is signed in.**
  只有登录并打开 Studio 时才会共享状态。
- **What is shared:** shot, step and score; nothing else.
  共享内容只有：镜头、步骤、分数。
- **Team now shows "last seen":** an old time means the PC is offline or Studio is closed.
  “Team now”显示最后在线时间；时间很久说明电脑离线或 Studio 已关闭。
- **New taskers** can choose **Join** on the sign-in screen; an administrator approves the account.
  新作业者可在登录页选择“加入”提交申请，由管理员审批。

## Where things are / 文件位置
- **Shots / 镜头:** `Documents\Ybtianke Studio\jobs\<shot>`
- **Passed ZIPs / 通过的 ZIP:** `Documents\Ybtianke Studio\finished`
- **Downloads / 下载:** the folder in Settings (default: Downloads)
- **App data / 应用数据:** `%APPDATA%\Ybtianke` (older profiles may use `%APPDATA%\Model3D`).
  - `desktop.sqlite` holds settings, transfer records and encrypted chat cache. 保存设置、传输记录和加密聊天缓存。
  - `session.bin` holds the encrypted sign-in. 保存加密登录信息。
- **Signing out** never deletes shots. 退出登录不会删除镜头。

## Offline PCs (no internet) / 离线电脑
- **Do not sign in.** Studio works fully offline. 不登录即可离线使用。
- **Hand-in:** Studio → **Copy to USB** writes the passed ZIPs to a `Ybtianke-hand-in` folder on the stick.
  交付：Studio → 复制到 U 盘。
- **Set "This PC is for" in Settings** so the dispatcher knows whose USB files these are.
  请在设置里填写“这台电脑的使用者”。
