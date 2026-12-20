"""Ybtianke Offline Studio without its panels: test the folder, list the jobs, check one.

studio.bat                      start-up test, the jobs, then asks which to check
studio.bat selftest | list | check PACKAGE [--who "character=person in the video"]...
studio.bat help-file [PACKAGE] [--video] [--blend]    a help file for the coordinator, in the help folder
studio.bat update | go-back                           install the studio-update ZIP in the folder, or return to the version before
studio.bat hand-in [E:]                                copy the passed ZIPs not handed in yet onto a USB stick (Ybtianke-hand-in)
"""

import argparse
from pathlib import Path
import sys
import threading

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'addon'))

from model3d_studio import checks, coordinator, helpfile, jobs, selftest, storage, update, upload  # noqa: E402
from model3d_studio.bundle import Bundle  # noqa: E402
from model3d_studio.packcheck import Stop  # noqa: E402

STATUS = {
    'new': '未开始 new',
    'working': '进行中 working',
    'problems': '有问题 problems',
    'ready': '已完成 ready',
    'broken': '不能用 cannot be used',
}
OUTCOME = {
    'passed': '通过 PASSED',
    'problems': '有问题 PROBLEMS FOUND',
    'unfinished': '没有完成 NOT FINISHED',
    'cancelled': '已取消 CANCELLED',
}
STAGE = {
    'copy': '复制工程 copying',
    'pack': '打包 packing',
    'render': '渲染 rendering',
    'check': '自检 checking',
    'deliver': '生成 ZIP making the ZIP',
}


def self_test(bundle, full=False):
    ok = True
    for r in selftest.run(bundle, full=full):
        if r['ok']:
            print(f"  ok    {r['id']}")
        else:
            ok = False
            print(
                f"  FAIL  {r['id']}: {r['zh']}{r['do_zh']}\n        {r['en']} {r['do_en']}\n        {r['details'][:500]}"
            )
    return ok


def show_jobs(bundle):
    found, errors = jobs.load_all(bundle.jobs)
    for name, stop in errors:
        print(f'  ! {name}: {stop}')
    for i, job in enumerate(found, 1):
        status = job.status
        if status == jobs.READY and not upload.finished_zip(bundle, job):
            status = jobs.WORKING
        print(
            f"  {i}. {job.package}{' (返修 fix)' if job.fix else ''}  {STATUS[status]}"
            + (f'\n     {job.problem}' if job.problem else '')
        )
    if not found:
        print('  把镜头文件夹或批量 ZIP 放进 jobs 文件夹。\n  Put job folders or batch ZIPs into the jobs folder.')
    return found


def ask_people(characters):
    links = {}
    for name in characters:
        while True:
            who = input(f'  {name}: 这是原片里的谁？ Who is this in the original video? > ').strip()
            if who and who not in links.values():
                links[name] = who
                break
            print('  不能留空或重复。 It cannot be empty or the same as another.')
    return links


def hand_in(bundle, found, drive):
    sticks = upload.drives()
    if drive:
        root = drive.rstrip('\\/') + '\\'
    elif len(sticks) == 1:
        root = sticks[0]['root']
    else:
        print(
            '  请写出 U 盘的盘符，例如 studio.bat hand-in E:  Name the USB stick, for example: studio.bat hand-in E:'
            if sticks
            else '  没有找到 U 盘，请插上后再试。 No USB stick found. Plug one in and try again.'
        )
        for d in sticks:
            print(f"    {d['name']}")
        return 1
    waiting = [
        j for j in found if j.status == jobs.READY and upload.finished_zip(bundle, j) and not upload.uploaded(bundle, j)
    ]
    for package, what in upload.to_usb(bundle, waiting, root):
        print(f"  {package}: {'已复制 copied' if what == 'copied' else '已经在 U 盘上 already on the stick'}")
    print(
        f'  在 {root}{upload.HAND_IN}。请先安全弹出 U 盘再拔出。 In {root}{upload.HAND_IN}. Safely remove the stick before pulling it out.'
    )
    return 0


def check(bundle, job, links=None, **options):
    stop, last = threading.Event(), [None]

    def progress(stage, done, total):
        text = STAGE[stage] + (f' {done}/{total}' if stage == 'render' and total else '')
        if text != last[0]:
            last[0] = text
            print(f'\r  {text}            ', end='', flush=True)

    box = {}
    work = threading.Thread(
        target=lambda: box.update(
            r=checks.full_check(
                bundle,
                job,
                links=links,
                **options,
                ask=ask_people if sys.stdin.isatty() else None,
                progress=progress,
                cancelled=stop.is_set,
            )
        )
    )
    work.start()
    while work.is_alive():
        try:
            work.join(0.3)
        except KeyboardInterrupt:
            print('\n  正在取消… Cancelling…')
            stop.set()
    r = box.get('r') or {'outcome': 'unfinished', 'findings': [], 'left_out': [], 'score': None, 'seconds': 0}
    print(f"\n  {OUTCOME[r['outcome']]}   score {r['score']}   {r['seconds']} s")
    if r.get('zh'):
        print(f"  {r['zh']}\n  {r['en']}")
    for f in r['findings']:
        print(f"   - [{f['level']}] {f['id']}: {f['msg'][:200]}")
    for x in r['left_out']:
        print(f'   ! 没有检查 not checked: {x[:200]}')
    if r.get('zip'):
        print(f"  finished/{r['zip']}")
    return r


def main():
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser()
    parser.add_argument(
        'command',
        nargs='?',
        choices=(
            'selftest',
            'list',
            'check',
            'help-file',
            'update',
            'go-back',
            'queue',
            'run-queue',
            'handoff',
            'review-sheet',
            'hand-in',
        ),
    )
    parser.add_argument('package', nargs='?')
    parser.add_argument('--who', action='append', default=[])
    parser.add_argument('--video', action='store_true')
    parser.add_argument('--blend', action='store_true')
    ns = parser.parse_args()
    bundle = Bundle(HERE.parent)
    jobs.know_versions(bundle)
    if ns.command == 'selftest':
        return 0 if self_test(bundle, full=True) else 1  # asked for: every tool file is read again
    if ns.command == 'help-file':
        job = next((j for j in jobs.load_all(bundle.jobs)[0] if j.package == ns.package), None) if ns.package else None
        print(f'  {helpfile.make(bundle, job, ns.video, ns.blend)}')
        return 0
    if ns.command == 'update':
        for f in update.look(bundle, declined_too=True):
            print(f"  {f.file.name}: {f.version}" + (f'  {f.problem}' if f.problem else ''))
        found = update.offered(bundle, declined_too=True)  # asked for by name: also a version gone back from
        if found is None:
            print('  没有可以安装的更新。 No update to install.')
            return 1
        print(f'  现在是 {update.install(bundle, found)} 版。 Version {found.version} is in place.')
        return 0
    if ns.command == 'go-back':
        print(f'  现在是 {update.go_back(bundle)} 版。 Back to the version before.')
        return 0
    if ns.command is None:
        print('启动检查 Start-up test')
        if not self_test(bundle):
            return 1
    for package in checks.recover(bundle):
        print(f'  {package}: 上次检查被中断，请再检查一次。 The last check was cut off. Check again.')
    print('镜头 Jobs')
    found = show_jobs(bundle)
    if ns.command == 'handoff':
        print(storage.handoff(bundle, found))
        return 0
    if ns.command == 'hand-in':
        return hand_in(bundle, found, ns.package)
    if ns.command == 'run-queue':
        try:
            return 0 if coordinator.drain(bundle, found, check) else 1
        except Stop as stop:  # the queue runs in another window: said, and ended as any other stop
            print(f'  {stop}')
            return 1
    if ns.command == 'list' or not found:
        return 0
    if ns.command is None:
        pick = input('要检查哪一个？输入编号。 Which one to check? Type its number. > ').strip()
        job = found[int(pick) - 1] if pick.isdigit() and 0 < int(pick) <= len(found) else None
    else:
        job = next((j for j in found if j.package == ns.package), None)
    if job is None:
        print('  没有这个镜头。 No such job.')
        return 1
    if ns.command == 'queue':
        print(coordinator.enqueue(bundle, job))
        return 0
    if ns.command == 'review-sheet':
        print(coordinator.sheet(bundle, job))
        return 0
    return 0 if check(bundle, job, dict(w.split('=', 1) for w in ns.who) or None)['outcome'] == 'passed' else 1


if __name__ == '__main__':
    try:
        code = main()
    except (Stop, OSError) as stop:
        print(stop)
        code = 1
    sys.exit(code)
