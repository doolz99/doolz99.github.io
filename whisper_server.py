# whisper_server.py
# Local server for silence-timer.html:
#   - Whisper transcription (POST /transcribe)               [this PC only]
#   - serves silence-timer.html at http://127.0.0.1:8787/    [this PC only]
#   - live text feed: page POSTs /feed, viewers read /feed/events
#   - video relay: /hls/... passes the MediaMTX stream through to viewers
#   - with --live: also starts mediamtx.exe + cloudflared.exe and makes a public link
#
# Install (once):
#   python -m pip install faster-whisper fastapi uvicorn python-multipart
#
# Run (normal):   double-click start.bat
# Run (manual):   python whisper_server.py --live --open
# Old way still works (no live stuff):
#   python -m uvicorn whisper_server:app --host 127.0.0.1 --port 8787

import asyncio, atexit, io, json, re, subprocess, sys, threading, time, types, wave
import urllib.request, urllib.error
from collections import deque
from datetime import datetime
from pathlib import Path

import numpy as np

# Work around Windows App Control blocking PyAV's native DLL (_bundle).
# We feed decoded numpy audio directly, so PyAV is never used.
for _m in ("av", "av.audio", "av.audio.resampler", "av.container", "av.error"):
    sys.modules.setdefault(_m, types.ModuleType(_m))

from fastapi import FastAPI, UploadFile, File, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from faster_whisper import WhisperModel

MODEL_SIZE = "base.en"  # options: tiny.en, base.en, small.en, medium.en, small, medium
PORT = 8787
HERE = Path(__file__).resolve().parent
SESSIONS = HERE / "sessions"          # transcripts + logs (ignored by git)
SESSIONS.mkdir(exist_ok=True)

HLS_UPSTREAM = "http://127.0.0.1:8888"  # MediaMTX HLS (local only)
STREAM_NAME = "livechallenge"              # OBS stream key
SITE_LIVE_PAGE = "https://doolz99.github.io/live.html"

# Only these paths may be reached from the internet (through the tunnel).
PUBLIC_PREFIXES = ("/feed/events", "/hls/", "/health")

PUBLIC_URL = None   # set when cloudflared reports its address

app = FastAPI()


@app.middleware("http")
async def public_guard(request: Request, call_next):
    # cloudflared adds these headers; local requests from this PC don't have them.
    from_internet = "cf-connecting-ip" in request.headers or "x-forwarded-for" in request.headers
    if from_internet and not request.url.path.startswith(PUBLIC_PREFIXES):
        return JSONResponse({"error": "not found"}, status_code=404)
    return await call_next(request)


app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

print(f"Loading Whisper model '{MODEL_SIZE}' (first run will download it)...")
model = WhisperModel(MODEL_SIZE, device="cpu", compute_type="int8")
print("Model ready.")


@app.get("/health")
async def health():
    return {"ok": True}


# ---------------------------------------------------------------- Whisper

def read_wav_as_float32(data: bytes):
    with wave.open(io.BytesIO(data), "rb") as wf:
        n_channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        rate = wf.getframerate()
        pcm = wf.readframes(wf.getnframes())

    if sampwidth == 2:
        audio = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
    elif sampwidth == 4:
        audio = np.frombuffer(pcm, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {sampwidth}")

    if n_channels > 1:
        audio = audio.reshape(-1, n_channels).mean(axis=1)

    target = 16000
    if rate != target:
        x_old = np.linspace(0.0, 1.0, num=len(audio), endpoint=False)
        x_new = np.linspace(0.0, 1.0, num=int(len(audio) * target / rate), endpoint=False)
        audio = np.interp(x_new, x_old, audio).astype(np.float32)
    return audio


@app.post("/transcribe")
async def transcribe(file: UploadFile = File(...)):
    data = await file.read()
    try:
        audio = read_wav_as_float32(data)
    except Exception as e:
        return {"text": "", "error": f"Could not read audio: {e}"}
    if audio.size == 0:
        return {"text": ""}
    segments, _ = await run_in_threadpool(
        lambda: model.transcribe(audio, beam_size=1, vad_filter=True))
    text = await run_in_threadpool(lambda: " ".join(s.text.strip() for s in segments).strip())
    return {"text": text}


# ---------------------------------------------------------------- live text feed

FEED_TYPES = {"caption", "question", "ghost", "marker", "status"}
feed_history = deque(maxlen=400)
feed_seq = 0
subscribers = set()


def feed_log_path():
    return SESSIONS / f"feed-{datetime.now():%Y-%m-%d}.jsonl"


def broadcast(event, keep=True):
    if keep:
        feed_history.append(event)
    for q in list(subscribers):
        try:
            q.put_nowait(event)
        except asyncio.QueueFull:
            pass  # slow viewer: skip rather than stall everyone


def broadcast_viewers():
    broadcast({"id": 0, "t": time.time(), "type": "viewers", "text": str(len(subscribers))}, keep=False)


@app.post("/feed")
async def feed_post(request: Request):
    global feed_seq
    try:
        data = await request.json()
    except Exception:
        return JSONResponse({"error": "bad json"}, status_code=400)
    kind = str(data.get("type", ""))
    text = str(data.get("text", "")).strip()[:600]
    if kind not in FEED_TYPES or not text:
        return JSONResponse({"error": "bad event"}, status_code=400)
    feed_seq += 1
    event = {"id": feed_seq, "t": time.time(), "type": kind, "text": text}
    broadcast(event)
    try:
        with open(feed_log_path(), "a", encoding="utf-8") as f:
            f.write(json.dumps(event, ensure_ascii=False) + "\n")
    except Exception as e:
        print("Feed log write failed:", e)
    return {"ok": True, "id": feed_seq}


def sse(event):
    data = f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
    # Viewer counts carry no id, so a reconnecting viewer resumes from the last real line.
    return (f"id: {event['id']}\n" + data) if event.get("id") else data


@app.get("/feed/events")
async def feed_events(request: Request):
    try:
        last_id = int(request.headers.get("last-event-id") or 0)
    except ValueError:
        last_id = 0

    async def gen():
        q = asyncio.Queue(maxsize=200)
        subscribers.add(q)
        broadcast_viewers()
        try:
            yield "retry: 3000\n\n"
            backlog = [e for e in feed_history if e["id"] > last_id] if last_id else list(feed_history)[-60:]
            for e in backlog:
                yield sse(e)
            while True:
                try:
                    e = await asyncio.wait_for(q.get(), timeout=15)
                    yield sse(e)
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            subscribers.discard(q)
            broadcast_viewers()

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ---------------------------------------------------------------- video relay (MediaMTX HLS)

SAFE_PATH = re.compile(r"^[A-Za-z0-9_\-.]+(/[A-Za-z0-9_\-.]+)*$")


def fetch_upstream(url):
    try:
        with urllib.request.urlopen(url, timeout=10) as r:
            return r.status, r.headers.get("Content-Type", "application/octet-stream"), r.read()
    except urllib.error.HTTPError as e:
        return e.code, "text/plain", b""
    except Exception:
        return 503, "text/plain", b"stream offline"


@app.get("/hls/{path:path}")
async def hls_proxy(path: str):
    if not SAFE_PATH.match(path) or ".." in path:
        return Response(status_code=404)
    status, ctype, body = await run_in_threadpool(
        fetch_upstream, f"{HLS_UPSTREAM}/{STREAM_NAME}/{path}")
    cache = "no-cache" if path.endswith(".m3u8") else "public, max-age=60"
    return Response(content=body, status_code=status, media_type=ctype,
                    headers={"Cache-Control": cache})


@app.get("/live-info")
async def live_info():
    link = f"{SITE_LIVE_PAGE}?src={PUBLIC_URL}" if PUBLIC_URL else None
    return {"public_url": PUBLIC_URL, "share_link": link, "text_viewers": len(subscribers)}


# Local page files (silence-timer.html etc). Blocked from the internet by public_guard.
app.mount("/", StaticFiles(directory=str(HERE), html=True), name="site")


# ---------------------------------------------------------------- helpers launcher (--live)

children = []


def _pump(proc, name, on_line=None, show=lambda l: True):
    for raw in iter(proc.stdout.readline, b""):
        line = raw.decode("utf-8", "replace").rstrip()
        if on_line:
            on_line(line)
        if show(line):
            print(f"[{name}] {line}")


def start_helper(name, args, on_line=None, show=lambda l: True):
    exe = HERE / args[0]
    if not exe.exists():
        print(f"!! {args[0]} not found in {HERE} - skipping {name}. See LIVE-SETUP.txt.")
        return None
    try:
        proc = subprocess.Popen([str(exe)] + args[1:], cwd=str(HERE),
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    except OSError as e:
        print(f"!! Could not start {name}: {e}")
        print("   (If Windows App Control blocked it, that's the cause.)")
        return None
    children.append(proc)
    threading.Thread(target=_pump, args=(proc, name, on_line, show), daemon=True).start()
    return proc


def stop_children():
    for p in children:
        try:
            p.terminate()
        except Exception:
            pass


atexit.register(stop_children)


def on_cloudflared_line(line):
    global PUBLIC_URL
    m = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", line)
    if m and not PUBLIC_URL:
        PUBLIC_URL = m.group(0)
        link = f"{SITE_LIVE_PAGE}?src={PUBLIC_URL}"
        (SESSIONS / "live-link.txt").write_text(link + "\n", encoding="utf-8")
        try:
            subprocess.run("clip", input=link.encode(), check=False, shell=True)
            copied = " (copied to clipboard)"
        except Exception:
            copied = ""
        print("\n" + "=" * 70)
        print(f"  LIVE LINK{copied}:\n  {link}")
        print("=" * 70 + "\n")


def open_page_when_ready():
    url = f"http://127.0.0.1:{PORT}/silence-timer.html"
    for _ in range(120):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{PORT}/health", timeout=1)
            break
        except Exception:
            time.sleep(0.5)
    try:
        # Chrome "app mode": its own window, no tabs or address bar.
        subprocess.Popen(f'start "" chrome --app={url}', shell=True)
    except Exception:
        import webbrowser
        webbrowser.open(url)


def main():
    import uvicorn
    live = "--live" in sys.argv
    if live:
        start_helper("mediamtx", ["mediamtx.exe", "mediamtx.yml"],
                     show=lambda l: "ERR" in l or "WAR" in l or "is publishing" in l or "listener opened" in l)
        start_helper("tunnel", ["cloudflared.exe", "tunnel", "--no-autoupdate",
                                "--url", f"http://127.0.0.1:{PORT}"],
                     on_line=on_cloudflared_line,
                     show=lambda l: " ERR " in l or "Registered tunnel" in l)
    if "--open" in sys.argv:
        threading.Thread(target=open_page_when_ready, daemon=True).start()
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")


if __name__ == "__main__":
    main()
