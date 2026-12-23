"""Speaks into the microphone of the virtual phone, through the control port of the emulator.

The emulator has to be started with "-grpc 8554". Its own description of that port comes with
the Android SDK (emulator/lib/emulator_controller.proto).
"""

from __future__ import annotations

import importlib
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

CLIPS = Path(__file__).resolve().parents[2] / 'supabase' / 'tests' / 'audio'
RATE = 16000
CHUNK = RATE // 50 * 2  # 20 ms of 16-bit sound


def _control():
    import grpc_tools

    sdk = Path(os.environ.get('ANDROID_HOME') or os.environ['ANDROID_SDK_ROOT'])
    protos = sdk / 'emulator' / 'lib'
    out = tempfile.mkdtemp()
    subprocess.run(
        [
            sys.executable, '-m', 'grpc_tools.protoc', f'-I{protos}', f"-I{Path(grpc_tools.__file__).parent / '_proto'}",
            f'--python_out={out}', f'--grpc_python_out={out}', 'emulator_controller.proto',
        ],
        check=True,
    )
    sys.path.insert(0, out)
    return importlib.import_module('emulator_controller_pb2'), importlib.import_module('emulator_controller_pb2_grpc')


def sound(clip: Path) -> bytes:
    """The clip as someone close to the phone says it in a quiet room, with a pause before and after."""
    import imageio_ffmpeg

    room = 'anoisesrc=r=16000:a=0.0015:c=pink'
    mix = f'[0]loudnorm=I=-20:TP=-3,aresample={RATE},adelay=700:all=1,apad=pad_dur=3[voice];[1][voice]amix=inputs=2:duration=shortest:normalize=0'
    done = subprocess.run(
        [
            imageio_ffmpeg.get_ffmpeg_exe(), '-v', 'error', '-i', str(clip), '-f', 'lavfi', '-i', room,
            '-filter_complex', mix, '-ac', '1', '-ar', str(RATE), '-f', 's16le', '-',
        ],
        check=True,
        capture_output=True,
    )
    return done.stdout


class Microphone:
    def __init__(self, port: int = 8554):
        import grpc

        self.kinds, services = _control()
        self.emulator = services.EmulatorControllerStub(grpc.insecure_channel(f'localhost:{port}'))

    def say(self, name: str) -> float:
        """Plays a clip into the microphone, as fast as it is spoken. Answers how many seconds it was."""
        pcm = sound(CLIPS / name)
        kind = self.kinds.AudioFormat
        shape = kind(samplingRate=RATE, channels=kind.Mono, format=kind.AUD_FMT_S16)

        def packets():
            began = time.monotonic()
            for i in range(0, len(pcm), CHUNK):
                yield self.kinds.AudioPacket(format=shape, timestamp=int(time.time() * 1e6), audio=pcm[i : i + CHUNK])
                time.sleep(max(0.0, began + (i + CHUNK) / 2 / RATE - 0.1 - time.monotonic()))

        import grpc

        seconds = len(pcm) / 2 / RATE
        try:
            self.emulator.injectAudio(packets(), timeout=seconds + 2)
        except grpc.RpcError as err:
            # the app has heard enough and closed its microphone: nobody takes the rest of the clip
            if err.code() != grpc.StatusCode.DEADLINE_EXCEEDED:
                raise
        return seconds
