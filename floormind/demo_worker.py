"""Stage a demo replay worker, then attach it to an authoritative session."""

import os
import subprocess
import sys
from contextlib import contextmanager
from importlib.util import find_spec
from pathlib import Path
from select import select
from threading import Thread

ROOT = Path(__file__).resolve().parent.parent


@contextmanager
def prepare_replay_worker(base_url, venue_id, replay, evidence_root, speed, token):
    clip_root = Path(os.environ.get("FLOORMIND_DEMO_CLIP_ROOT", ROOT)).resolve()
    if find_spec("ultralytics") is None or find_spec("cv2") is None:
        raise OSError("Replay vision dependencies are unavailable.")
    with (clip_root / replay["clip"]).open("rb") as clip:
        if clip.read(42).startswith(b"version https://git-lfs.github.com/spec/v1"):
            raise OSError("Replay clip is a Git LFS pointer.")

    ready_read, ready_write = os.pipe()
    control_read, control_write = os.pipe()
    worker = None
    attached = False

    def wait_for(signal, timeout):
        if not select([ready_read], [], [], timeout)[0] or os.read(ready_read, 1) != signal:
            raise OSError("Replay worker did not confirm startup.")

    def attach(session_id):
        nonlocal attached
        os.write(control_write, f"{session_id}\n".encode())
        wait_for(b"A", 2)
        attached = True

    try:
        try:
            worker = subprocess.Popen(
                [sys.executable, "-m", "floormind.replay", replay["replay_id"],
                 "--venue", venue_id, "--ready-fd", str(ready_write),
                 "--demo-control-fd", str(control_read),
                 "--base-url", base_url, "--evidence-root", str(evidence_root),
                 "--clip-root", str(clip_root),
                 "--weights", os.environ.get("FLOORMIND_DEMO_WEIGHTS", "yolo26s.pt"),
                 "--playback-speed", str(speed)],
                cwd=ROOT, pass_fds=(ready_write, control_read),
                env={**os.environ, "FLOORMIND_WORKER_TOKEN": token},
            )
        finally:
            os.close(ready_write)
            os.close(control_read)
        wait_for(b"1", 8)
        yield attach
    finally:
        os.close(ready_read)
        os.close(control_write)
        if worker is not None:
            if not attached:
                worker.kill()
                worker.wait()
            else:
                Thread(target=worker.wait, daemon=True).start()
