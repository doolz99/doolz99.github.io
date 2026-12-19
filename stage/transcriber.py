# transcriber.py - live captions for the LiveChallenge stage, using faster-whisper.
# The stage starts this and pipes the live audio into it (16 kHz mono, 16-bit).
# It cuts the audio into phrases at natural pauses and prints one JSON line per phrase:
#   {"ready": true, "device": "cpu", "model": "medium.en"}     once the model has loaded
#   {"text": "...", "secs": 4.2, "took": 1.9}                   for each phrase
#
#   python transcriber.py medium.en auto          (run by the stage)
#   python transcriber.py --download medium.en    (used by the installer to fetch the model)

import inspect, json, queue, sys, threading, time, types
from pathlib import Path

# Windows App Control blocks PyAV's DLL on some PCs. We feed raw audio, so PyAV is never needed.
for _m in ("av", "av.audio", "av.audio.resampler", "av.container", "av.error"):
    sys.modules.setdefault(_m, types.ModuleType(_m))

import os

# On Windows, NVIDIA's CUDA libraries can come from pip (nvidia-cublas-cu12, nvidia-cudnn-cu12).
# Tell Windows where their DLLs are so Whisper can use the graphics card.
if sys.platform == "win32":
    try:
        import site
        roots = list(site.getsitepackages()) + [site.getusersitepackages()]
        for root in roots:
            for sub in ("cublas", "cudnn", "cuda_runtime", "cuda_nvrtc"):
                d = os.path.join(root, "nvidia", sub, "bin")
                if os.path.isdir(d):
                    os.add_dll_directory(d)
                    os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")
    except Exception:
        pass

import numpy as np
from faster_whisper import WhisperModel

RATE = 16000
BLOCK = RATE // 10            # 0.1 s
PAUSE_BLOCKS = 8              # 0.8 s of quiet ends a phrase
MIN_SPEECH_BLOCKS = 3         # ignore blips shorter than 0.3 s
MAX_BLOCKS = 150              # cut very long phrases at 15 s
PREROLL_BLOCKS = 3            # keep 0.3 s before speech starts


def say(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def warm(model):
    list(model.transcribe(np.zeros(RATE, dtype=np.float32), language="en", beam_size=1)[0])


def load(name, device):
    # Try the graphics card first. Missing NVIDIA libraries only show up on first use,
    # so test it with a warm-up and fall back to the processor if it fails.
    if device in ("auto", "cuda"):
        try:
            try:                                  # 8-bit weights: about half the graphics memory, nearly the same accuracy
                m = WhisperModel(name, device="cuda", compute_type="int8_float16")
                warm(m)
            except Exception:
                m = WhisperModel(name, device="cuda", compute_type="float16")
                warm(m)
            return m, "graphics card"
        except Exception as e:
            print(f"Graphics card not usable for captions ({str(e)[:120]}) - using the processor.", file=sys.stderr)
    m = WhisperModel(name, device="cpu", compute_type="int8")
    warm(m)
    return m, "processor"


def main():
    if sys.argv[1:2] == ["--download"]:
        name = sys.argv[2] if len(sys.argv) > 2 else "medium.en"
        WhisperModel(name, device="cpu", compute_type="int8")
        print(f"{name} downloaded.")
        return

    name = sys.argv[1] if len(sys.argv) > 1 else "medium.en"
    device = sys.argv[2] if len(sys.argv) > 2 else "auto"
    model, used = load(name, device)
    say({"ready": True, "device": used, "model": name})

    phrases = queue.Queue(maxsize=4)

    def segmenter():
        stdin = sys.stdin.buffer
        noise = 0.01
        pre, buf = [], []
        in_speech, quiet, speech = False, 0, 0
        pending = b""
        while True:
            data = stdin.read(BLOCK * 2)
            if not data:
                break
            pending += data
            while len(pending) >= BLOCK * 2:
                raw, pending = pending[:BLOCK * 2], pending[BLOCK * 2:]
                block = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
                rms = float(np.sqrt(np.mean(block * block)))
                if not in_speech:
                    noise = 0.95 * noise + 0.05 * min(rms, 0.05)       # slowly track background noise
                loud = rms > max(0.012, noise * 3)
                if not in_speech:
                    pre = (pre + [block])[-PREROLL_BLOCKS:]
                    if loud:
                        in_speech, buf, quiet, speech = True, list(pre), 0, 1
                        buf.append(block)
                    continue
                buf.append(block)
                if loud:
                    speech += 1
                    quiet = 0
                else:
                    quiet += 1
                if quiet >= PAUSE_BLOCKS or len(buf) >= MAX_BLOCKS:
                    if speech >= MIN_SPEECH_BLOCKS:
                        audio = np.concatenate(buf)
                        if phrases.full():
                            try:
                                phrases.get_nowait()
                                print("Captions are falling behind - a phrase was skipped", file=sys.stderr)
                            except queue.Empty:
                                pass
                        phrases.put(audio)
                    in_speech, buf, pre, quiet, speech = False, [], [], 0, 0

    threading.Thread(target=segmenter, daemon=True).start()

    max_beam = 3 if used == "graphics card" else 2
    beam = max_beam
    load_avg = 0.5                    # recent seconds of work per second of speech
    try:
        hotwords_ok = ["hotwords" in inspect.signature(model.transcribe).parameters]
    except Exception:
        hotwords_ok = [False]
    use_vad = True
    context = ""                      # the last few sentences, so names and topics carry over
    stats = []
    jobs = Path(__file__).resolve().parent / "jobs"

    def name_jobs():
        """Short clips the stage wants named exactly (a topic said on its own): transcribed carefully, first."""
        if not jobs.exists():
            return
        for wav in sorted(jobs.glob("*.wav")):
            out = wav.with_suffix(".txt")
            try:
                import wave
                with wave.open(str(wav), "rb") as w:
                    rate, raw = w.getframerate(), w.readframes(w.getnframes())
                a = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
                if rate != RATE:
                    a = np.interp(np.arange(0, len(a), rate / RATE), np.arange(len(a)), a).astype(np.float32)
                a = np.concatenate([np.zeros(RATE // 4, np.float32), a, np.zeros(RATE // 4, np.float32)])
                o = dict(language="en", beam_size=5, condition_on_previous_text=False, without_timestamps=True,
                         initial_prompt="A short topic name, said on its own.")
                hw = hotwords()
                if hw and hotwords_ok[0]:
                    o["hotwords"] = hw
                text = " ".join(x.text.strip() for x in model.transcribe(a, **o)[0]).strip()
            except Exception as e:
                text = ""
                print("naming error:", e, file=sys.stderr)
            tmp = out.with_suffix(".tmp")
            tmp.write_text(text, encoding="utf-8")
            tmp.replace(out)
            try:
                wav.unlink()
            except Exception:
                pass

    while True:
        name_jobs()
        try:
            audio = phrases.get(timeout=0.2)
        except queue.Empty:
            continue
        # behind? join whatever else is waiting into one go (cheaper than one by one) instead of skipping it
        extra = []
        while not phrases.empty() and len(audio) + sum(len(a) for a in extra) < RATE * 25:
            try:
                extra.append(phrases.get_nowait())
            except queue.Empty:
                break
        if extra:
            audio = np.concatenate([audio] + extra)
        t0 = time.time()
        opts = dict(language="en", beam_size=beam, condition_on_previous_text=False, without_timestamps=True,
                    initial_prompt=context[-300:] or None)
        hw = hotwords()
        if hw and hotwords_ok[0]:
            opts["hotwords"] = hw                 # names to listen out for (topics, places, your own words)
        try:
            try:
                segs, _ = model.transcribe(audio, vad_filter=use_vad,
                                           vad_parameters={"min_silence_duration_ms": 500} if use_vad else None, **opts)
                segs = list(segs)
            except Exception as e:
                if not use_vad:
                    raise
                use_vad = False       # voice-activity filter unavailable on this PC - carry on without it
                print(f"(speech trimming unavailable: {str(e)[:80]})", file=sys.stderr)
                segs = list(model.transcribe(audio, **opts)[0])
            text = " ".join(s.text.strip() for s in segs).strip()
            lp = sum(getattr(s, "avg_logprob", 0) for s in segs) / len(segs) if segs else 0
            nsp = max((getattr(s, "no_speech_prob", 0) for s in segs), default=0)
        except Exception as e:
            print("transcribe error:", e, file=sys.stderr)
            continue
        took = time.time() - t0
        ratio = took / max(0.1, len(audio) / RATE)
        stats.append(ratio)
        # ease off when struggling, step back up when there's room (beam = how many readings it compares)
        load_avg = load_avg * 0.7 + ratio * 0.3
        if (load_avg > 0.7 or extra) and beam > 1:
            beam = 1
            print(f"captions: easing off to keep up ({load_avg:.2f}s of work per second)", file=sys.stderr)
        elif load_avg < 0.35 and phrases.empty() and beam < max_beam:
            beam += 1
        if len(stats) == 20:
            avg = sum(stats) / len(stats)
            verdict = "keeping up" if avg < 0.6 else "only just keeping up" if avg < 1 else "struggling - small.en would be lighter"
            print(f"captions: {used}, {avg:.2f}s of work per second of speech ({verdict}, beam {beam})", file=sys.stderr)
            stats = []
        if text:
            context = (context + " " + text)[-600:]
            say({"text": text, "secs": round(len(audio) / RATE, 1), "took": round(took, 1),
                 "lp": round(lp, 2), "nsp": round(nsp, 2)})


_hw = {"mtime": 0, "text": ""}


def hotwords():
    f = Path(__file__).resolve().parent / "hotwords.txt"
    try:
        m = f.stat().st_mtime
        if m != _hw["mtime"]:
            _hw["mtime"], _hw["text"] = m, f.read_text(encoding="utf-8").strip()[:400]
    except Exception:
        _hw["text"] = ""
    return _hw["text"] or None


if __name__ == "__main__":
    main()
