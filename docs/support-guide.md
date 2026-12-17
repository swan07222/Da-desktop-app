# Model3D desktop app: support guide for team leaders / 组长支持指南

One page. Five common problems first, then where things are on a tasker's PC.
一页纸：先列最常见的五个问题，再说明文件在作业者电脑上的位置。

## 1. "My ZIP is not unpacking" / "ZIP 一直没有解压"
- In **Studio**, a red line under the shot list says why the ZIP could not be used.
  Studio 页面镜头列表下方的红字说明原因。
- **Most common cause:** the ZIP is broken or holds no shot. Ask the dispatcher for a new copy.
  最常见原因：文件损坏或不是镜头包。请分发人员重新发一份。
- **To clear it:** delete the ZIP from `Documents\Model3D Studio\jobs` (open it with Studio → Open folder).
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
- **Transfers resume by themselves** after a network drop or restart. Do not start again.
  传输会自动续传，不要重新开始。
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
- **New taskers cannot join in the app.** Invite them on the website; the app has no join form.
  新作业者不能在应用里申请加入，请在网站上邀请。

## Where things are / 文件位置
- **Shots / 镜头:** `Documents\Model3D Studio\jobs\<shot>`
- **Passed ZIPs / 通过的 ZIP:** `Documents\Model3D Studio\finished`
- **Downloads / 下载:** the folder in Settings (default: Downloads)
- **App settings and sign-in / 设置与登录:** `%APPDATA%\Model3D`
- **Signing out** never deletes shots. 退出登录不会删除镜头。

## Offline PCs (no internet) / 离线电脑
- **Do not sign in.** Studio works fully offline. 不登录即可离线使用。
- **Hand-in:** Studio → **Copy to USB** writes the passed ZIPs to a `Model3D-hand-in` folder on the stick.
  交付：Studio → 复制到 U 盘。
- **Set "This PC is for" in Settings** so the dispatcher knows whose USB files these are.
  请在设置里填写“这台电脑的使用者”。
