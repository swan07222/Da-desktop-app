"""One taskbar button with the desktop app (Windows).

Windows groups taskbar buttons by the AppUserModelID. The desktop app starts Studio (Blender) with its own ID in
MODEL3D_APP_ID and its exe in MODEL3D_APP_EXE, and Studio's windows take that ID: they sit under the app's button
instead of a second "Blender" one. Pinning the group starts the desktop app. Without the variables (Studio started
on its own, the tests) nothing changes. Any failure only leaves the old separate button.
"""

import os
import sys

PROPERTY_STORE = '{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}'
APP_USER_MODEL = '{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}'
RELAUNCH_COMMAND, RELAUNCH_ICON, RELAUNCH_NAME, APP_ID = 2, 3, 4, 5
VT_LPWSTR = 31


def app_id():
    """The desktop app's ID, or '' when Studio was not started by it"""
    v = os.environ.get('MODEL3D_APP_ID', '').strip()
    return v if sys.platform == 'win32' and 0 < len(v) <= 128 and all(c.isalnum() or c in '.-_' for c in v) else ''


def claim_process():
    """Windows that open from now on take the app's ID; call it as early as possible"""
    aid = app_id()
    if not aid:
        return False
    try:
        import ctypes

        return ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(ctypes.c_wchar_p(aid)) == 0
    except Exception:
        return False


def claim_windows():
    """Give the app's ID to this process's top-level windows that are already open (the main window); how many took it"""
    aid = app_id()
    if not aid:
        return 0
    try:
        return _claim(aid, os.environ.get('MODEL3D_APP_EXE', ''), os.environ.get('MODEL3D_APP_NAME', 'Ybtianke'))
    except Exception:
        return 0


def claim_windows_later():
    """For bpy.app.timers: once more, then stop"""
    claim_windows()
    return None


def _claim(aid, exe, name):
    import ctypes
    from ctypes import wintypes as w

    class GUID(ctypes.Structure):
        _fields_ = [('a', w.DWORD), ('b', w.WORD), ('c', w.WORD), ('d', ctypes.c_ubyte * 8)]

    class PROPERTYKEY(ctypes.Structure):
        _fields_ = [('fmtid', GUID), ('pid', w.DWORD)]

    class PROPVARIANT(ctypes.Structure):
        _fields_ = [
            ('vt', ctypes.c_ushort),
            ('r1', w.WORD),
            ('r2', w.WORD),
            ('r3', w.WORD),
            ('value', ctypes.c_wchar_p),
            ('pad', ctypes.c_void_p),
        ]

    ole = ctypes.windll.ole32
    ole.CoInitializeEx(None, 2)  # already set up on Blender's thread: then a harmless refusal

    def guid(text):
        g = GUID()
        ole.CLSIDFromString(ctypes.c_wchar_p(text), ctypes.byref(g))
        return g

    iid, fmt = guid(PROPERTY_STORE), guid(APP_USER_MODEL)
    user, shell = ctypes.windll.user32, ctypes.windll.shell32
    user.GetWindowThreadProcessId.argtypes = [w.HWND, ctypes.POINTER(w.DWORD)]
    shell.SHGetPropertyStoreForWindow.argtypes = [w.HWND, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p)]
    me = ctypes.windll.kernel32.GetCurrentProcessId()
    found = []

    @ctypes.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    def each(hwnd, _):
        pid = w.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if (
            pid.value == me and user.IsWindowVisible(hwnd) and not user.GetWindow(hwnd, 4)
        ):  # 4: GW_OWNER, owned popups follow their owner
            found.append(hwnd)
        return True

    user.EnumWindows(each, 0)
    values = []
    if exe and os.path.isfile(exe):
        values = [(RELAUNCH_COMMAND, '"%s"' % exe), (RELAUNCH_ICON, '%s,0' % exe), (RELAUNCH_NAME, name)]
    values.append((APP_ID, aid))  # last: Windows reads the relaunch values when the ID is set
    done = 0
    for hwnd in found:
        store = ctypes.c_void_p()
        if shell.SHGetPropertyStoreForWindow(hwnd, ctypes.byref(iid), ctypes.byref(store)) != 0 or not store.value:
            continue
        table = ctypes.cast(ctypes.cast(store, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
        set_value = ctypes.WINFUNCTYPE(
            ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(PROPERTYKEY), ctypes.POINTER(PROPVARIANT)
        )(table[6])
        commit = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p)(table[7])
        release = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(table[2])
        try:
            ok = True
            for pid, text in values:
                v = PROPVARIANT(vt=VT_LPWSTR, value=text)
                ok = set_value(store, ctypes.byref(PROPERTYKEY(fmt, pid)), ctypes.byref(v)) == 0 and ok
            if commit(store) == 0 and ok:
                done += 1
        finally:
            release(store)
    return done
