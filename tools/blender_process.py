"""Trouve Blender, le lance sans fenêtre et l'arrête s'il dépasse son budget. Commun aux outils de tools/."""

import ctypes
import glob
import importlib.util
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

GB = 1024**3

EXIT_REFUSED = 2  # réglage ou fichier refusé
EXIT_NO_BLENDER = 3
EXIT_MEMORY = 4


class Refused(Exception):
    def __init__(self, message, code=EXIT_REFUSED):
        super().__init__(message)
        self.code = code


def memory_status():
    """(mémoire totale, mémoire libre) en octets, ou None si le système ne le dit pas."""
    if sys.platform == "win32":

        class Status(ctypes.Structure):
            _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong)] + [
                (name, ctypes.c_ulonglong) for name in ("total", "free", "page", "free_page", "virtual", "free_virtual", "extended")
            ]

        status = Status(length=ctypes.sizeof(Status))
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
            return status.total, status.free
    elif os.path.exists("/proc/meminfo"):
        fields = dict(line.split(":") for line in Path("/proc/meminfo").read_text().splitlines())
        return tuple(int(fields[name].split()[0]) * 1024 for name in ("MemTotal", "MemAvailable"))
    return None


def find_blender(wanted, script, minimum):
    """Commande qui ouvre Blender sans fenêtre sur ce script, ou None."""
    # Script lancé par Blender lui-même : c'est ce Blender-là qui sert, où qu'il soit installé.
    current = sys.modules["bpy"].app.binary_path if "bpy" in sys.modules else None
    candidates = [wanted] if wanted else [current, os.environ.get("BLENDER"), shutil.which("blender")]
    if not wanted and sys.platform == "win32":
        for root in filter(None, (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)"))):
            candidates += sorted(glob.glob(rf"{root}\Blender Foundation\Blender *\blender.exe"), reverse=True)
            candidates.append(rf"{root}\Steam\steamapps\common\Blender\blender.exe")
    if not wanted and sys.platform == "darwin":
        candidates.append("/Applications/Blender.app/Contents/MacOS/Blender")
    for path in filter(None, candidates):
        if not os.path.isfile(path):
            continue
        try:
            text = subprocess.run([path, "--version"], capture_output=True, text=True, timeout=120).stdout
        except (OSError, subprocess.SubprocessError):
            continue
        version = re.search(r"Blender (\d+)\.(\d+)", text)
        if version and tuple(map(int, version.groups())) >= minimum:
            name = f"Blender {version[1]}.{version[2]} ({path})"
            return name, [path, "--background", "--factory-startup", "--python-exit-code", "1", "--python", str(Path(script).resolve()), "--"]
        if version:
            print(f"! Blender {version[1]}.{version[2]} ignoré : il faut {minimum[0]}.{minimum[1]} ou plus récent ({path})", file=sys.stderr)
    if not wanted and importlib.util.find_spec("bpy"):
        return "Blender, installé comme module Python", [sys.executable, str(Path(script).resolve()), "--"]
    return None


def process_memory(process):
    """Mémoire occupée par un processus, en octets. 0 si le système ne le dit pas."""
    try:
        if sys.platform == "win32":

            class Counters(ctypes.Structure):
                _fields_ = [("size", ctypes.c_ulong), ("faults", ctypes.c_ulong)] + [
                    (name, ctypes.c_size_t)
                    for name in ("peak", "current", "a", "b", "c", "d", "pagefile", "peak_pagefile")
                ]

            counters = Counters(size=ctypes.sizeof(Counters))
            handle = ctypes.c_void_p(int(process._handle))
            ok = ctypes.windll.kernel32.K32GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.size)
            return max(counters.current, counters.pagefile) if ok else 0
        if os.path.exists(f"/proc/{process.pid}/status"):
            found = re.search(r"VmRSS:\s+(\d+)", Path(f"/proc/{process.pid}/status").read_text())
            return int(found[1]) * 1024 if found else 0
        text = subprocess.run(["ps", "-o", "rss=", "-p", str(process.pid)], capture_output=True, text=True).stdout
        return int(text or 0) * 1024
    except (OSError, ValueError):
        return 0


def run_watched(command, budget, env, hint="", timeout=None, output=None):
    """
    Lance Blender et l'arrête s'il dépasse le budget : un PC qui sature devient inutilisable.
    Retourne (secondes, mémoire maximale). `output` : fichier qui reçoit ses messages, au lieu du terminal.
    """
    peak, started = 0, time.monotonic()
    with tempfile.TemporaryDirectory(prefix="blender-", ignore_cleanup_errors=True) as folder:  # Vidé même s'il est arrêté net.
        temporary = {"TMPDIR": folder, "TEMP": folder, "TMP": folder}
        process = subprocess.Popen(command, env={**os.environ, **temporary, **env}, stdout=output, stderr=output)
        try:
            while process.poll() is None:
                peak = max(peak, process_memory(process))
                if peak > budget:
                    raise Refused(
                        f"Blender arrêté à {peak / GB:.1f} Go : budget de {budget / GB:.1f} Go dépassé. Rien n'a été écrit. {hint}".rstrip(),
                        EXIT_MEMORY,
                    )
                if timeout and time.monotonic() - started > timeout:
                    raise Refused(f"Blender arrêté après {timeout / 60:.0f} minutes de calcul.")
                time.sleep(0.2)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
    if process.returncode:
        raise Refused(f"Blender s'est arrêté avec le code {process.returncode}. Son message est plus haut.", max(process.returncode, 1))
    return time.monotonic() - started, peak


def choose_device(bpy, wanted):
    """Première famille de GPU utilisable, sinon le processeur. Ne lève jamais d'erreur en mode auto."""
    scene = bpy.context.scene
    scene.cycles.device = "CPU"
    if wanted == "cpu":
        return "processeur"
    try:
        preferences = bpy.context.preferences.addons["cycles"].preferences
        for family in ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"):
            try:
                preferences.compute_device_type = family
                preferences.refresh_devices()
            except (TypeError, RuntimeError):
                continue  # Famille absente de ce système.
            devices = [device for device in preferences.devices if device.type == family]
            if devices:
                for device in preferences.devices:
                    device.use = device.type == family
                scene.cycles.device = "GPU"
                return f"{devices[0].name} ({family})"
        preferences.compute_device_type = "NONE"
    except (KeyError, AttributeError, TypeError):
        pass
    if wanted == "gpu":
        raise Refused("Aucune carte graphique utilisable par Cycles. Relance avec --device auto.")
    return "processeur, faute de carte graphique utilisable"


def with_fallback(bpy, options, work):
    """Un pilote ancien ou une carte trop petite échoue en plein calcul : on recommence sur le processeur."""
    try:
        return work()
    except RuntimeError as error:
        if bpy.context.scene.cycles.device != "GPU" or options.device == "gpu":
            raise
        print(f"! La carte graphique a échoué ({str(error).strip()}). Nouvel essai sur le processeur.")
        bpy.context.scene.cycles.device = "CPU"
        return work()
