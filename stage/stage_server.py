# stage_server.py - the LiveChallenge "stage" (runs on the always-on Windows laptop)
#
# What it does:
#   - one streamer at a time sends video from golive.html (WebSocket /ingest)
#   - ffmpeg turns it into HLS video: live for viewers + the recording
#   - 2-minute grace if a streamer drops; the 24h clock keeps running
#   - when a run ends: kept forever if it lasted 24 hours, otherwise deleted
#   - live transcript feed, admin kill switch / delete
#   - starts a free Cloudflare tunnel and (with a GitHub token) publishes the current
#     address, finished transcripts and the past-streams list to the site (rotted.org)
#
# Setup + running: see README.txt in this folder.

import asyncio, base64, json, os, re, secrets, shutil, subprocess, sys, threading, time, types, urllib.parse
import urllib.request, urllib.error
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse, FileResponse

# ---------------------------------------------------------------- settings

STAGE = Path(__file__).resolve().parent
CONFIG_FILE = STAGE / "stage-config.json"
DEFAULT_CONFIG = {
    "data_dir": str(STAGE / "data"),   # put this on the WD drive, e.g. "E:\\LiveChallenge"
    "port": 8790,
    "github_repo": "doolz99/doolz99.github.io",
    "github_branch": "main",
    "site_url": "https://rotted.org",
    "target_hours": 24,
    "grace_seconds": 120,
    "min_free_gb": 15,
    "ollama_url": "http://127.0.0.1:11434",
    "ollama_model": "dolphin-mistral",   # smaller/faster options: "llama3.2:3b", "qwen2.5:3b"
    "ai_timeout_seconds": 120,
    "ai_keep_loaded": "0",         # how long the AI stays on the graphics card after a question ("0" = unload at once, frees it for captions)
    "whisper_python": "",          # Python that has faster-whisper (set by the installer)
    "whisper_model": "medium.en",  # smaller/faster: "small.en", "base.en"
    "whisper_device": "auto",      # auto | cpu | cuda
    "home_country": "au",          # places in this country win (Salisbury SA, not Salisbury UK)
    "allow_fair_use_pictures": True,   # false = no game covers, film posters or logos, only free pictures
    "mapillary_token": "",         # optional free token from mapillary.com for street-level photos of places
    "klipy_key": "",               # free key from klipy.com/developers: turns on GIFs in the picture pile
    "klipy_filter": "medium",      # KLIPY content filter: off | low | medium | high
    "auto_gifs": False,            # true = feeling words (laughing, crying...) pull GIFs by themselves
    "clipart": True,               # everyday things as clipart (false = photos)
}


def load_config():
    cfg = dict(DEFAULT_CONFIG)
    if CONFIG_FILE.exists():
        try:
            mine = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
            cfg.update(mine)
            if any(k not in mine for k in DEFAULT_CONFIG):   # add new settings to the file so they can be filled in
                CONFIG_FILE.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
        except Exception as e:
            print("!! stage-config.json could not be read:", e)
    else:
        CONFIG_FILE.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    return cfg


CFG = load_config()
TARGET_SECONDS = int(os.environ.get("LC_TARGET_SECONDS") or CFG["target_hours"] * 3600)
GRACE_SECONDS = int(os.environ.get("LC_GRACE_SECONDS") or CFG["grace_seconds"])
HOUR = int(os.environ.get("LC_HOUR_SECONDS") or 3600)      # chapter length (only changed for testing)
PORT = int(CFG["port"])

DATA = Path(CFG["data_dir"])
SESSIONS = DATA / "sessions"
SESSIONS.mkdir(parents=True, exist_ok=True)
PAST_FILE = DATA / "past.json"
SETTINGS_FILE = DATA / "settings.json"


def load_settings():
    try:
        return json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


SETTINGS = {"p2p": False, **load_settings()}   # viewer-to-viewer sharing: off until you switch it on

ADMIN_KEY_FILE = STAGE / "admin-key.txt"
if not ADMIN_KEY_FILE.exists():
    ADMIN_KEY_FILE.write_text(secrets.token_urlsafe(18), encoding="utf-8")
ADMIN_KEY = ADMIN_KEY_FILE.read_text(encoding="utf-8").strip()

TOKEN_FILE = STAGE / "github-token.txt"
GITHUB_TOKEN = TOKEN_FILE.read_text(encoding="utf-8").strip() if TOKEN_FILE.exists() else ""

FFMPEG = str(STAGE / "ffmpeg.exe") if (STAGE / "ffmpeg.exe").exists() else (shutil.which("ffmpeg") or "ffmpeg")

SEG_RE = re.compile(r"^seg_\d{6}\.ts$")
ID_RE = re.compile(r"^[0-9A-Za-z_-]{6,40}$")


def now():
    return time.time()


def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).isoformat(timespec="seconds")


# ---------------------------------------------------------------- GitHub publishing

def gh_request(method, path, body=None):
    url = f"https://api.github.com/repos/{CFG['github_repo']}/contents/{path}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "Authorization": f"Bearer {GITHUB_TOKEN}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "livechallenge-stage",
    })
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read() or b"{}")


def gh_sha(path):
    try:
        return gh_request("GET", f"{path}?ref={CFG['github_branch']}").get("sha")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def gh_put(path, content: bytes, message):
    if not GITHUB_TOKEN:
        return False
    try:
        body = {"message": message, "branch": CFG["github_branch"],
                "content": base64.b64encode(content).decode()}
        sha = gh_sha(path)
        if sha:
            body["sha"] = sha
        gh_request("PUT", path, body)
        return True
    except Exception as e:
        print(f"!! GitHub update of {path} failed: {e}")
        return False


def gh_delete(path, message):
    if not GITHUB_TOKEN:
        return False
    try:
        sha = gh_sha(path)
        if sha:
            gh_request("DELETE", path, {"message": message, "sha": sha, "branch": CFG["github_branch"]})
        return True
    except Exception as e:
        print(f"!! GitHub delete of {path} failed: {e}")
        return False


def publish_async(fn, *args):
    threading.Thread(target=fn, args=args, daemon=True).start()


# ---------------------------------------------------------------- past streams

def load_past():
    try:
        return json.loads(PAST_FILE.read_text(encoding="utf-8"))
    except Exception:
        return []


def save_past(items):
    PAST_FILE.write_text(json.dumps(items, indent=2, ensure_ascii=False), encoding="utf-8")


def publish_past():
    items = load_past()
    gh_put("past.json", json.dumps(items, indent=2, ensure_ascii=False).encode("utf-8"),
           "LiveChallenge: update past streams")


# ---------------------------------------------------------------- the live session

class Session:
    def __init__(self, name):
        stamp = datetime.now().strftime("%Y%m%d-%H%M")
        self.id = f"{stamp}-{secrets.token_hex(3)}"
        self.name = name
        self.token = secrets.token_urlsafe(24)
        self.started = now()
        self.last_data = self.started   # time video last arrived (the 24h check uses this)
        self.dir = SESSIONS / self.id
        self.dir.mkdir(parents=True)
        self.state = "live"          # live | grace
        self.grace_until = 0
        self.ffmpeg = None
        self.ws = None
        self.ws_connected = False
        self.last_question = ""
        self.last_question_at = 0
        self.master = None           # the master recording: exactly what the browser sends, kept as-is
        (self.dir / "meta.json").write_text(json.dumps({
            "id": self.id, "name": self.name, "started": self.started}), encoding="utf-8")

    @property
    def elapsed(self):
        return now() - self.started

    def open_master(self):
        """Each connection from the browser starts a new part of the master recording."""
        self.close_master()
        d = self.dir / "master"
        d.mkdir(exist_ok=True)
        parts = master_parts(self.dir)
        name = f"part_{len(parts) + 1:03d}.webm"
        parts.append({"file": name, "start": now()})
        (d / "parts.json").write_text(json.dumps(parts), encoding="utf-8")
        self.master = open(d / name, "ab")
        self.master_flushed = now()

    def close_master(self):
        f, self.master = getattr(self, "master", None), None
        if f:
            try:
                f.close()
            except Exception:
                pass

    def start_ffmpeg(self):
        self.open_master()
        args = [FFMPEG, "-hide_banner", "-loglevel", "error",
                "-fflags", "+genpts", "-i", "pipe:0",
                "-map", "0:v", "-map", "0:a?",
                "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency",
                "-b:v", "1800k", "-maxrate", "2000k", "-bufsize", "4000k",
                "-r", "24", "-g", "96", "-keyint_min", "96", "-sc_threshold", "0",
                "-vf", "scale=-2:720", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "96k", "-ar", "48000", "-ac", "1",
                "-f", "hls", "-hls_time", "4", "-hls_list_size", "0",
                "-hls_playlist_type", "event",
                "-hls_flags", "independent_segments+append_list",
                "-hls_segment_filename", "seg_%06d.ts", "index.m3u8",
                # second output: the audio as raw 16 kHz mono for live captions
                "-map", "0:a?", "-af", "pan=mono|c0=c0", "-ar", "16000", "-f", "s16le", "pipe:1"]
        flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
        self.ffmpeg = subprocess.Popen(args, cwd=str(self.dir), stdin=subprocess.PIPE,
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                       creationflags=flags)

        def audio_out(p):
            # Always read this, or ffmpeg would stall. Forward it to the caption engine if it's running.
            for chunk in iter(lambda: p.stdout.read(6400), b""):
                feed_transcriber(chunk)
        threading.Thread(target=audio_out, args=(self.ffmpeg,), daemon=True).start()

        def pump(p):
            for line in iter(p.stderr.readline, b""):
                print("[ffmpeg]", line.decode("utf-8", "replace").rstrip())
        threading.Thread(target=pump, args=(self.ffmpeg,), daemon=True).start()

    def write(self, data: bytes):
        f = self.master
        if f:                                   # master first: it's kept even if the stream encoder trips up
            try:
                f.write(data)
                if now() - self.master_flushed > 5:
                    f.flush()
                    self.master_flushed = now()
            except Exception as e:
                print("!! master recording write failed:", e)
                self.master = None
            self.last_data = now()
        p = self.ffmpeg
        if p and p.poll() is None:
            p.stdin.write(data)
            p.stdin.flush()
            self.last_data = now()

    def stop_ffmpeg(self):
        self.close_master()
        p, self.ffmpeg = self.ffmpeg, None
        if not p:
            return
        try:
            p.stdin.close()
        except Exception:
            pass
        try:
            p.wait(timeout=15)
        except subprocess.TimeoutExpired:
            p.kill()


current = None                  # the Session being streamed, or None
lock = asyncio.Lock()


def status_dict():
    s = current
    if not s:
        return {"state": "idle", "target": TARGET_SECONDS, "text_viewers": len(subscribers), "ai": ai_ok,
                "p2p": SETTINGS["p2p"], "captions": captions_ok}
    counted = (s.last_data if s.state == "grace" else now()) - s.started
    return {"state": s.state, "name": s.name, "session_id": s.id, "started": s.started,
            "elapsed": counted, "target": TARGET_SECONDS, "text_viewers": len(subscribers), "ai": ai_ok,
            "p2p": SETTINGS["p2p"], "captions": captions_ok, "topic": getattr(s, "topic", "")}


def remove_dir(path: Path):
    for _ in range(10):
        try:
            shutil.rmtree(path)
            return
        except FileNotFoundError:
            return
        except Exception:
            time.sleep(1)
    print(f"!! Could not delete {path}")


def finalize_blocking(s, force_delete=False, duration=None):
    """End a session: keep it if it reached the target, otherwise delete it."""
    s.stop_ffmpeg()
    if duration is None:
        # Count up to the last video received, so waiting out the reconnect grace doesn't count.
        duration = getattr(s, "last_data", now()) - s.started
    if duration >= TARGET_SECONDS and not force_delete:
        meta = {"id": s.id, "name": s.name, "started": iso(s.started),
                "duration": round(duration), "transcript": f"transcripts/{s.id}.jsonl",
                "chapters": [{"hour": c["hour"], "title": c["title"], "cover": bool(c.get("cover"))}
                             for c in getattr(s, "chapters", [])]}
        (s.dir / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
        items = [m for m in load_past() if m["id"] != s.id]
        items.insert(0, meta)
        save_past(items)
        tr = s.dir / "transcript.jsonl"
        if tr.exists():
            gh_put(meta["transcript"], tr.read_bytes(), f"LiveChallenge: transcript {s.id}")
        publish_past()
        print(f"== Run {s.id} by {s.name} KEPT ({duration/3600:.1f} h). Making the MP4...")
        threading.Thread(target=export_mp4, args=(s.id,), daemon=True).start()
    else:
        why = "removed by admin" if force_delete else f"only {duration/3600:.2f} h"
        if not force_delete and duration >= HOUR:
            keep_unfinished(s, duration)
        remove_dir(s.dir)
        print(f"== Run {s.id} by {s.name} deleted ({why}).")


UNFINISHED = DATA / "unfinished-runs"


def keep_unfinished(s, duration):
    """A run that stopped short of 24 hours: keep its hour MP4s and transcript (on this PC only, not published)."""
    try:
        if not build_from_master(s.id, s.started):
            for h in range(1, int(duration // HOUR) + 2):
                export_hour(s.id, s.started, h)
        dest = UNFINISHED / s.id
        dest.mkdir(parents=True, exist_ok=True)
        if (s.dir / "hours").exists():
            for f in (s.dir / "hours").glob("hour_*.mp4"):
                shutil.move(str(f), str(dest / f.name))
        if (s.dir / "run.mp4").exists():
            shutil.move(str(s.dir / "run.mp4"), str(dest / "run.mp4"))
        for name in ("transcript.jsonl", "pile.jsonl", "chapters.json", "meta.json"):
            if (s.dir / name).exists():
                shutil.copyfile(s.dir / name, dest / name)
        print(f"== Unfinished run kept on this PC: {dest}")
    except Exception as e:
        print("!! couldn't keep the unfinished run's hours:", e)


export_lock = threading.Lock()


def master_parts(d):
    try:
        return json.loads((d / "master" / "parts.json").read_text(encoding="utf-8"))
    except Exception:
        return []


def probe(path):
    """(duration in seconds, video codec) using ffmpeg itself (the stage has no ffprobe)."""
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    try:
        r = subprocess.run([FFMPEG, "-hide_banner", "-i", str(path)], capture_output=True, creationflags=flags, timeout=120)
        info = r.stderr.decode("utf-8", "replace")
    except Exception:
        return 0.0, ""
    m = re.search(r"Duration:\s*(\d+):(\d+):([\d.]+)", info)
    dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3)) if m else 0.0
    c = re.search(r"Stream #\S+.*?Video:\s*(\w+)", info)
    return dur, (c.group(1) if c else "")


def ff(args, timeout=None):
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    return subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", *args],
                          capture_output=True, creationflags=flags, timeout=timeout)


def build_from_master(sid, started):
    """Make the hour files and the full run.mp4 from the master recording (no second compression of the picture).
    Returns True if it worked. Only for H.264 masters (what Chrome and Edge send)."""
    d = SESSIONS / sid
    parts = master_parts(d)
    if not parts:
        return False
    work = d / "master"
    with export_lock:
        # 1. tidy each part (browser recordings have no index or duration), note how long it really is
        fixed = []
        for p in parts:
            src, out = work / p["file"], work / (p["file"].rsplit(".", 1)[0] + ".mkv")
            if not src.exists() or src.stat().st_size < 10000:
                continue
            if not out.exists():
                r = ff(["-fflags", "+genpts", "-i", str(src), "-map", "0", "-c", "copy", str(out)])
                if r.returncode != 0 or not out.exists():
                    print(f"!! master part {p['file']} couldn't be read: {r.stderr.decode('utf-8', 'replace')[-200:]}")
                    continue
            dur, _ = probe(out)
            if dur > 0:
                fixed.append({**p, "mkv": out, "dur": dur})
        if not fixed:
            return False
        codec = probe(fixed[0]["mkv"])[1]
        if codec != "h264":
            print(f"== master recording is {codec or 'unknown'}, not H.264 - using the stream copy for the MP4s")
            return False
        # 2. one continuous file (reconnect gaps close up, like the stream)
        lst = work / "parts.txt"
        lst.write_text("".join(f"file '{p['mkv'].as_posix()}'\n" for p in fixed), encoding="utf-8")
        whole = work / "whole.mkv"
        r = ff(["-f", "concat", "-safe", "0", "-i", str(lst), "-map", "0", "-c", "copy", str(whole)])
        if r.returncode != 0 or not whole.exists():
            print("!! master join failed:", r.stderr.decode("utf-8", "replace")[-200:])
            return False
        # 3. where each hour mark (run clock) falls in the joined file
        cuts, offset = [], 0.0
        total = sum(p["dur"] for p in fixed)
        h = 1
        while True:
            mark = started + h * HOUR
            if mark >= fixed[-1]["start"] + fixed[-1]["dur"]:
                break
            off = 0.0
            for p in fixed:
                if mark < p["start"]:
                    break                        # the mark fell in a gap: cut where the next part starts
                off_in = mark - p["start"]
                if off_in < p["dur"]:
                    off += off_in
                    break
                off += p["dur"]
            if 0 < off < total:
                cuts.append(round(off, 3))
            h += 1
        # 4. hour files (video copied exactly; Opus sound becomes AAC so editors like Vegas can read it)
        tmpdir = d / "hours.new"
        shutil.rmtree(tmpdir, ignore_errors=True)
        tmpdir.mkdir()
        seg = ["-f", "segment", "-segment_format", "mp4", "-segment_format_options", "movflags=+faststart",
               "-reset_timestamps", "1", "-segment_start_number", "1"]
        if cuts:
            seg += ["-segment_times", ",".join(str(c) for c in cuts)]
        else:
            seg += ["-segment_time", str(10 ** 9)]
        r = ff(["-i", str(whole), "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
                *seg, str(tmpdir / "hour_%02d.mp4")])
        if r.returncode != 0 or not list(tmpdir.glob("hour_*.mp4")):
            print("!! master hour files failed:", r.stderr.decode("utf-8", "replace")[-200:])
            shutil.rmtree(tmpdir, ignore_errors=True)
            return False
        # 5. the whole run as one MP4
        run_tmp = d / "run.tmp.mp4"
        r = ff(["-i", str(whole), "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
                "-movflags", "+faststart", str(run_tmp)])
        if r.returncode != 0 or not run_tmp.exists() or run_tmp.stat().st_size < whole.stat().st_size * 0.8:
            print("!! master run.mp4 failed:", r.stderr.decode("utf-8", "replace")[-200:])
            shutil.rmtree(tmpdir, ignore_errors=True)
            return False
        # 6. swap in the master-quality files, then clear the working copies
        shutil.rmtree(d / "hours", ignore_errors=True)
        tmpdir.replace(d / "hours")
        run_tmp.replace(d / "run.mp4")
        shutil.rmtree(work, ignore_errors=True)
    n = len(list((d / "hours").glob("hour_*.mp4")))
    print(f"== master-quality MP4s ready: run.mp4 + {n} hour files ({(d / 'run.mp4').stat().st_size / 1e9:.1f} GB)")
    return True


def export_mp4(sid):
    """Join a kept run's pieces into one MP4 (no re-encoding), check it, then delete the pieces."""
    d = SESSIONS / sid
    playlist, out, tmp = d / "index.m3u8", d / "run.mp4", d / "run.tmp.mp4"
    if out.exists() or not (playlist.exists() or (d / "master").exists()):
        return
    try:
        meta_started = json.loads((d / "meta.json").read_text(encoding="utf-8"))["started"]
        if isinstance(meta_started, str):
            meta_started = datetime.fromisoformat(meta_started).timestamp()
        if build_from_master(sid, meta_started):
            for p in d.glob("seg_*.ts"):           # the stream pieces aren't needed any more
                try:
                    p.unlink()
                except Exception:
                    pass
            try:
                playlist.unlink()
            except Exception:
                pass
            items = load_past()
            for m in items:
                if m["id"] == sid:
                    m["mp4"] = True
                    m["mp4_gb"] = round(out.stat().st_size / 1e9, 2)
            save_past(items)
            publish_past()
            return
    except Exception as e:
        print("!! master recording export:", e)
    if not playlist.exists():
        return
    try:                                    # any hour not saved yet (the last one, or after a crash) - before the pieces go
        started = json.loads((d / "meta.json").read_text(encoding="utf-8"))["started"]
        if isinstance(started, str):
            started = datetime.fromisoformat(started).timestamp()
        segs = sorted(d.glob("seg_*.ts"))
        if segs:
            last = segs[-1].stat().st_mtime
            for h in range(1, int((last - started) // HOUR) + 2):
                export_hour(sid, started, h)
    except Exception as e:
        print("!! hourly MP4s:", e)
    with export_lock:                       # one export at a time
        segs = sorted(d.glob("seg_*.ts"))
        seg_bytes = sum(p.stat().st_size for p in segs)
        flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
        r = subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y",
                            "-allowed_extensions", "ALL", "-i", str(playlist),
                            "-c", "copy", "-bsf:a", "aac_adtstoasc", "-movflags", "+faststart", str(tmp)],
                           capture_output=True, creationflags=flags)
        ok = r.returncode == 0 and tmp.exists() and tmp.stat().st_size > seg_bytes * 0.8
        if not ok:
            print(f"!! MP4 for {sid} failed - keeping the pieces. {r.stderr.decode('utf-8', 'replace')[-300:]}")
            try:
                tmp.unlink()
            except Exception:
                pass
            return
        tmp.replace(out)
        for p in segs:
            try:
                p.unlink()
            except Exception:
                pass
        try:
            playlist.unlink()
        except Exception:
            pass
    items = load_past()
    for m in items:
        if m["id"] == sid:
            m["mp4"] = True
            m["mp4_gb"] = round(out.stat().st_size / 1e9, 2)
    save_past(items)
    publish_past()
    print(f"== MP4 ready: {out}")


async def end_session(force_delete=False, reason="ended"):
    global current
    async with lock:
        s = current
        if not s:
            return
        current = None
    if s.ws is not None:
        try:
            kept = (s.last_data - s.started) >= TARGET_SECONDS and not force_delete
            await s.ws.send_json({"ended": True, "reason": reason, "kept": kept})
            await s.ws.close()
        except Exception:
            pass
    broadcast({"id": 0, "t": now(), "type": "session",
               "text": json.dumps({"state": "idle", "reason": reason})}, keep=False)
    await run_in_threadpool(finalize_blocking, s, force_delete)


async def grace_watcher():
    while True:
        await asyncio.sleep(3)
        s = current
        if s and s.state == "grace" and now() > s.grace_until:
            print(f"== {s.name} did not reconnect in time.")
            await end_session(reason="disconnected")


def recover_unfinished():
    """After a crash/restart: keep finished runs, delete unfinished ones, finish interrupted MP4s."""
    for m in load_past():
        d = SESSIONS / m["id"]
        if not m.get("mp4") and (d / "index.m3u8").exists():
            (d / "run.tmp.mp4").unlink(missing_ok=True)
            threading.Thread(target=export_mp4, args=(m["id"],), daemon=True).start()
    past_ids = {m["id"] for m in load_past()}
    for d in SESSIONS.iterdir():
        if not d.is_dir() or d.name in past_ids:
            continue
        try:
            meta = json.loads((d / "meta.json").read_text(encoding="utf-8"))
            segs = sorted(d.glob("seg_*.ts"))
            last = segs[-1].stat().st_mtime if segs else meta["started"]
            if last - meta["started"] >= TARGET_SECONDS:
                old = types.SimpleNamespace(id=meta["id"], name=meta["name"], dir=d,
                                            started=meta["started"], stop_ffmpeg=lambda: None)
                finalize_blocking(old, duration=last - meta["started"])
            else:
                remove_dir(d)
                print(f"== Cleaned up unfinished run {d.name}.")
        except Exception as e:
            print(f"!! Could not check {d}: {e}")


# ---------------------------------------------------------------- AI interviewer (Ollama on this laptop)

OLLAMA = CFG["ollama_url"].rstrip("/")
AI_MODEL = CFG["ollama_model"]
ai_ok = False                    # model installed and Ollama answering
ai_busy = asyncio.Lock()

MOVE_INSTRUCTIONS = {
    "deepen": "Ask why, or what is underneath the main thing they have been talking about.",
    "concrete": "Ask for one specific, concrete example or memory of the main thing they have been talking about.",
    "theme": "They keep coming back to the recurring words listed. Ask about that pattern - why it keeps coming up.",
    "callback": "Connect the earlier thing they said with what they are talking about now.",
    "topic": "They just started a new topic (named above). Ask an opening question that gets them going on it.",
    "stuck": "They have been going quiet a lot (see the facts). Gently ask what is getting in the way, or offer a fresh way in.",
    "open": "Ask an open, personal question that follows on from what they have been saying.",
    "provoke": "Ask a bold, lurid, uncomfortable question that follows from what they've been saying: secrets, "
               "vices, embarrassing moments, grudges, guilty pleasures, taboo opinions, dark thoughts, weird desires, "
               "the thing they'd never say at a dinner party. Make it hard to dodge.",
}
SPICY = ("STYLE: spicy. This streamer opted in to a provocative interviewer. Be nosy, cheeky and unfiltered - push for "
         "the juicy, sordid, shameful or taboo side of what they're talking about. Swearing is fine. Limits that "
         "always apply: no questions about self-harm or suicide; nothing sexual about anyone under 18 or about their "
         "childhood; if they sound genuinely upset or distressed, ease off and be kind instead.\n")


def ollama_call(path, body=None, timeout=10):
    if body is not None and path == "/api/generate":
        body = {**body, "think": False}          # Qwen3 and other 'thinking' models: answer straight away
    for attempt in (0, 1):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(OLLAMA + path, data=data, method="POST" if data else "GET",
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                out = json.loads(r.read() or b"{}")
            if isinstance(out.get("response"), str):
                out["response"] = re.sub(r"(?s)<think>.*?(</think>|$)", "", out["response"]).strip()
            return out
        except urllib.error.HTTPError as e:
            if attempt == 0 and body and "think" in body and e.code == 400:
                body = {k: v for k, v in body.items() if k != "think"}   # older models don't know the setting
                continue
            raise


def check_ai():
    global ai_ok
    try:
        tags = ollama_call("/api/tags", timeout=5)
        names = {m.get("name", "") for m in tags.get("models", [])}
        ai_ok = any(n == AI_MODEL or n.split(":")[0] == AI_MODEL.split(":")[0] for n in names)
        if not ai_ok:
            print(f"!! Ollama is running but the model '{AI_MODEL}' isn't installed (run: ollama pull {AI_MODEL}).")
    except Exception:
        ai_ok = False
    return ai_ok


def start_ollama_if_needed():
    if check_ai():
        print(f"AI interviewer: {AI_MODEL} ready.")
        return
    exe = shutil.which("ollama")
    if not exe:
        cand = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama" / "ollama.exe"
        exe = str(cand) if cand.exists() else None
    if not exe:
        print("AI interviewer: Ollama not installed - no AI questions until it is.")
        return
    try:
        flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
        children.append(subprocess.Popen([exe, "serve"], stdout=subprocess.DEVNULL,
                                         stderr=subprocess.DEVNULL, creationflags=flags))
    except OSError:
        pass
    for _ in range(20):
        time.sleep(1)
        if check_ai():
            print(f"AI interviewer: {AI_MODEL} ready.")
            return
    print("AI interviewer: not available - no AI questions until Ollama is running.")


AI_KEEP = str(CFG.get("ai_keep_loaded", "0"))


def warm_up_ai():
    """Load the model into memory when someone goes live, so the first question isn't slow."""
    if not ai_ok:
        return
    try:
        # load and unload straight away: the model file is then cached in memory, so each question loads fast
        ollama_call("/api/generate", {"model": AI_MODEL, "prompt": "", "keep_alive": AI_KEEP}, timeout=120)
    except Exception:
        pass


def content_words(text):
    return [w for w in re.findall(r"[a-z']{3,}", text.lower()) if w not in VERY_COMMON and w not in NOT_NAMES
            and not w.endswith("'s")]


def interview_context(s, silent_for=0, long_silences=0):
    """Everything the interviewer bases its question on - all from what was said, nothing from the clock."""
    t = now()
    lines = getattr(s, "lines", [])
    good = [l for l in lines if l[2]]                       # only lines Whisper was sure about
    recent = [l for l in good if t - l[0] < 480]
    if sum(len(l[1].split()) for l in recent) < 15:          # not enough sure lines: use everything recent
        recent = [l for l in lines if t - l[0] < 480]
    recent_text = " ".join(l[1] for l in recent)[-1500:]
    since_q = [l for l in lines if l[0] > s.last_question_at]
    words_since_q = sum(len(l[1].split()) for l in since_q)
    counts = {}
    for l in good:
        if t - l[0] < 900:
            for w in content_words(l[1]):
                counts[w] = counts.get(w, 0) + 1
    repeated = [w for w, n in sorted(counts.items(), key=lambda x: -x[1]) if n >= 3][:5]
    callback = ""
    now_words = set(w for l in good if t - l[0] < 180 for w in content_words(l[1]) if len(w) >= 5)
    old = [l for l in good if t - l[0] > 900 and now_words & set(content_words(l[1]))]
    if old:
        callback = old[int(t) % len(old)][1]
    topic = getattr(s, "topic", "")
    topic_fresh = bool(topic) and t - getattr(s, "topic_at", 0) < 240 and s.last_question_at < getattr(s, "topic_at", 0)
    return {"recent": recent_text, "words_since_q": words_since_q, "repeated": repeated, "callback": callback,
            "topic": topic, "topic_fresh": topic_fresh, "silent_for": silent_for, "long_silences": long_silences}


def choose_move(c, last_move, spicy=False):
    w = {"open": 1, "deepen": 2, "concrete": 1}
    if spicy:
        w["provoke"] = 5
    if c["words_since_q"] >= 60:
        w["deepen"] += 3; w["concrete"] += 2
    if c["words_since_q"] < 12:
        w["open"] += 2; w["deepen"] = 0; w["concrete"] = 0
    if c["repeated"]:
        w["theme"] = 4
    if c["callback"]:
        w["callback"] = 4
    if c["topic_fresh"]:
        w["topic"] = 8
    if c["long_silences"] >= 2 or c["silent_for"] >= 30:
        w["stuck"] = 5
    if last_move in w and len(w) > 1:
        w[last_move] = 0                                     # don't ask the same kind twice in a row
    total = sum(w.values()) or 1
    r = secrets.randbelow(10_000) / 10_000 * total
    for k, v in w.items():
        r -= v
        if r <= 0:
            return k
    return "open"


def ask_ai(move, c, last_question, spicy=False, passed=""):
    facts = []
    if passed:
        facts.append(f'They chose to pass on your last question ("{passed[:160]}") - go somewhere different')
    if c["topic"]:
        facts.append(f'The topic they chose: "{c["topic"]}"')
    if c["repeated"]:
        facts.append("Words they keep repeating: " + ", ".join(c["repeated"]))
    if c["long_silences"]:
        facts.append(f"They have gone quiet for 30+ seconds {c['long_silences']} times in the last 15 minutes")
    if c["silent_for"] >= 20:
        facts.append(f"They have been silent for {int(c['silent_for'])} seconds right now")
    prompt = ("You are a calm, curious interviewer in a live challenge where someone thinks out loud for 24 hours. "
              "You are not judging them. Be direct but human.\n"
              + (SPICY if spicy else "")
              + "IMPORTANT: the transcript comes from speech recognition and has mistakes. Respond to the overall gist, "
              "never to a single odd word. Do not quote their words back unless they appear in the repeated-words "
              "list. If you are unsure what they meant, you may say 'it sounded like...'.\n"
              + (f'What they have been saying lately: "{c["recent"]}"\n' if c["recent"] else "")
              + (f'Something they said much earlier that connects: "{c["callback"][-300:]}"\n' if move == "callback" and c["callback"] else "")
              + ("Facts: " + "; ".join(facts) + "\n" if facts else "")
              + (f'Do NOT repeat this previous question: "{last_question}"\n' if last_question else "")
              + MOVE_INSTRUCTIONS.get(move, MOVE_INSTRUCTIONS["open"])
              + "\nReply with exactly ONE short question (under 20 words). No preamble, no explanation, no quotes.")
    out = ollama_call("/api/generate", {
        "model": AI_MODEL, "prompt": prompt, "stream": False, "keep_alive": AI_KEEP,
        "options": {"num_predict": 60, "temperature": 0.8},
    }, timeout=max(90, int(CFG["ai_timeout_seconds"])))
    resp = re.sub(r"(?s)<think>.*?(</think>|$)", "", out.get("response") or "")
    line = next((l.strip() for l in resp.splitlines() if l.strip()), "")
    line = re.sub(r"^(question|follow-?up question|q)\s*[:\-]\s*", "", line, flags=re.I)
    line = line.strip("\"'` *")
    return line[:240]


# ---------------------------------------------------------------- interviewer voice (Windows voices)

TTS_PS = r"""
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$v = $s.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo } | Where-Object { $_.Gender -eq 'Male' -and $_.Culture.Name -like 'en*' } | Select-Object -First 1
if ($v) { $s.SelectVoice($v.Name) }
$s.Rate = -2
$s.SetOutputToWaveFile($env:LC_TTS_OUT)
$s.Speak($env:LC_TTS_TEXT)
$s.Dispose()
"""
tts_lock = threading.Lock()
tts_cache = {}


def synth_wav(text):
    """Turn a question into WAV audio. Returns bytes, or None if no voice is available."""
    text = re.sub(r"\s+", " ", text).strip()[:300]
    if not text:
        return None
    if text in tts_cache:
        return tts_cache[text]
    out = SESSIONS.parent / f"tts-{secrets.token_hex(4)}.wav"
    env = dict(os.environ, LC_TTS_TEXT=text, LC_TTS_OUT=str(out))   # text passed safely, never as code
    try:
        with tts_lock:
            if sys.platform == "win32":
                subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", TTS_PS], env=env,
                               timeout=30, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               creationflags=subprocess.CREATE_NO_WINDOW)
            else:
                engine = shutil.which("espeak-ng") or shutil.which("espeak")
                if not engine:
                    return None
                subprocess.run([engine, "-s", "140", "-w", str(out), text], timeout=30,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        data = out.read_bytes() if out.exists() else None
    except Exception as e:
        print("!! voice failed:", e)
        data = None
    finally:
        try:
            out.unlink()
        except Exception:
            pass
    if data and len(data) > 1000:
        if len(tts_cache) > 50:
            tts_cache.clear()
        tts_cache[text] = data
        return data
    return None


# ---------------------------------------------------------------- live captions (Whisper on this PC)

captions_ok = False
transcriber = None
MAIN_LOOP = None
CAPTION_JUNK = re.compile(r"^(\[.*\]|\(.*\)|you\.?|thank you\.?|thanks for watching!?|bye\.?|\.+|okay\.?)$", re.I)


def find_whisper_python():
    cands = [CFG.get("whisper_python") or "", sys.executable]
    for c in cands:
        if not c or not Path(c).exists():
            continue
        r = subprocess.run([c, "-c", "import faster_whisper"], capture_output=True,
                           creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0)
        if r.returncode == 0:
            return c
    return None


caption_restarts = []           # times Whisper had to be restarted
caption_load = []               # (seconds of work, seconds of speech) for recent phrases
strain = {"until": 0.0}         # while captions struggle, the AI interviewer waits (it shares the graphics card)
STRAIN_COOLDOWN = 300


def caption_strained(reason):
    fresh = strain["until"] < now()
    strain["until"] = now() + STRAIN_COOLDOWN
    if fresh:
        print(f"== captions are struggling ({reason}) - AI questions paused for {STRAIN_COOLDOWN // 60} min")
shutting_down = [False]


def start_transcriber(model=None, device=None):
    global transcriber, captions_ok
    model, device = model or CFG["whisper_model"], device or CFG["whisper_device"]
    py = find_whisper_python()
    if not py:
        print("Live captions: faster-whisper not found - streamers' browsers will do captions instead.")
        return
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    print(f"Live captions: loading Whisper {model} on {device} (first time can take a minute)...")
    try:
        transcriber = subprocess.Popen([py, str(STAGE / "transcriber.py"), model, device],
                                       stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                       creationflags=flags)
    except OSError as e:
        print("!! Live captions could not start:", e)
        return
    children.append(transcriber)

    def errs(p):
        for raw in iter(p.stderr.readline, b""):
            line = raw.decode("utf-8", "replace").rstrip()
            if line and "Warning" not in line and "%|" not in line:
                print("[captions]", line)
            if "falling behind" in line.lower() or "easing off" in line.lower():
                caption_strained("falling behind")

    def outs(p):
        global captions_ok
        for raw in iter(p.stdout.readline, b""):
            try:
                msg = json.loads(raw)
            except Exception:
                continue
            if msg.get("ready"):
                captions_ok = True
                print(f"Live captions: Whisper {msg.get('model')} ready ({msg.get('device')}).")
            elif msg.get("text") and MAIN_LOOP:
                if msg.get("secs"):
                    caption_load.append((float(msg.get("took") or 0), float(msg["secs"])))
                    del caption_load[:-8]
                    work, speech = sum(a for a, _ in caption_load), sum(b for _, b in caption_load)
                    if len(caption_load) >= 4 and speech and work / speech > 0.85:
                        caption_strained(f"{work / speech:.2f}s of work per second of speech")
                sure = msg.get("lp") is None or (msg.get("lp", 0) > -0.9 and msg.get("nsp", 0) < 0.6)
                lag = float(msg.get("took") or 0) + 0.5      # roughly how long ago the phrase ended
                asyncio.run_coroutine_threadsafe(on_server_caption(msg["text"], sure, lag), MAIN_LOOP)
        captions_ok = False
        if shutting_down[0]:
            return
        # Whisper stopped (often: the graphics card ran out of memory when the AI loaded). Start it again.
        caption_restarts.append(now())
        recent = [t for t in caption_restarts if now() - t < 600]
        if len(recent) <= 4:
            use_model, use_device = model, device
            if len(recent) >= 2 and device != "cpu":      # keeps crashing on the graphics card: use the processor
                use_model, use_device = ("small.en" if model.startswith(("medium", "large")) else model), "cpu"
                print("!! Live captions keep stopping on the graphics card - switching to the processor (small.en).")
            print(f"!! Live captions stopped (exit code {p.poll()}) - restarting them...")
            if MAIN_LOOP:
                asyncio.run_coroutine_threadsafe(tell_streamer({"notice": "Captions restarting - a few seconds..."}), MAIN_LOOP)
            time.sleep(3)
            start_transcriber(use_model, use_device)
            return
        print("!! Live captions keep stopping - streamers' browsers will take over.")
        if MAIN_LOOP:
            asyncio.run_coroutine_threadsafe(tell_streamer({"captions": False}), MAIN_LOOP)

    threading.Thread(target=errs, args=(transcriber,), daemon=True).start()
    threading.Thread(target=outs, args=(transcriber,), daemon=True).start()


def feed_transcriber(chunk):
    p = transcriber
    if captions_ok and p and p.poll() is None:
        try:
            p.stdin.write(chunk)
            p.stdin.flush()
        except Exception:
            pass


def _words(t):
    return set(re.findall(r"[a-z']+", t.lower()))


async def tell_streamer(msg):
    s = current
    if s and s.ws is not None:
        try:
            await s.ws.send_json(msg)
        except Exception:
            pass


TOPIC_ALONE = re.compile(r"^\W*(?:(?:ok(?:ay)?|so|right|alright)\W+){0,2}(?:new\s+)?topic\W*$", re.I)
TOPIC_CMD = re.compile(r"(?:^|[.!?]\s+)(?:(?:ok(?:ay)?|so|right|alright)[,.]?\s+){0,2}(?:new\s+)?topic\s*(?:is\s*)?[,.:;-]?\s+([^.!?]{1,40}?)\s*(?:[.!?]|$)", re.I)
END_TOPIC = re.compile(r"(?:^|[.!?]\s+)(?:end|no|close|stop)\s+(?:the\s+)?topic\b[.!?]?", re.I)


def split_topic(text):
    """'Topic, Bob.' -> ('Bob', rest of the text). 'End topic' -> ('', rest). Otherwise (None, text)."""
    m = END_TOPIC.search(text)
    if m:
        return "", (text[:m.start()] + " " + text[m.end():]).strip()
    m = TOPIC_CMD.search(text)
    if m:
        name = m.group(1).strip(" ,;:-'\"")
        if name and len(name.split()) <= 6:
            name = name[0].upper() + name[1:]
            return name, (text[:m.start()] + " " + text[m.end():]).strip()
    return None, text


def set_topic(s, name, from_streamer=False):
    s.topic, s.topic_at = name, now()
    s.topics = getattr(s, "topics", []) + ([name] if name else [])
    add_feed_event(s, "topic", name or "(end of topic)")
    print(f"== topic: {name or '(ended)'}")
    write_hotwords(s)
    if not from_streamer:
        asyncio.create_task(tell_streamer({"topic": name}))


def remember_line(s, text, sure=True):
    s.lines = (getattr(s, "lines", []) + [(now(), text, sure)])[-600:]


def write_hotwords(s):
    """Names Whisper should listen out for: topics, names that got pictures this run, and mywords.txt."""
    words = list(dict.fromkeys(getattr(s, "topics", [])[::-1]))
    words += [k.split(":", 1)[1] for k in getattr(s, "pile_counts", {}) if k.startswith("name:") and
              (LIB.get(k) or {}).get("pics") and not k.split(":", 1)[1].islower()]
    try:
        words += [l.split("=")[0].strip() for l in (STAGE / "mywords.txt").read_text(encoding="utf-8").splitlines()
                  if l.strip() and not l.startswith("#")]
    except Exception:
        pass
    text = ", ".join(dict.fromkeys(w for w in words if w))[:400]
    try:
        f = STAGE / "hotwords.txt"
        if not f.exists() or f.read_text(encoding="utf-8") != text:
            f.write_text(text, encoding="utf-8")
    except Exception:
        pass


async def on_server_caption(text, sure=True, lag=0.0):
    s = current
    text = text.strip()
    if not s or not text or CAPTION_JUNK.match(text):
        return
    # Skip the interviewer's own voice being picked up (it's mixed into the stream).
    if s.last_question and now() - s.last_question_at < 40:
        w = _words(text)
        if w and len(w & _words(s.last_question)) / len(w) > 0.6:
            return
    if TOPIC_ALONE.match(text):                       # "Topic." ... pause ... "Bob." arrives as the next phrase
        s.topic_pending = now()
        return
    if now() - getattr(s, "topic_pending", 0) < 10 and now() - getattr(s, "topic_at", 0) > 10:
        s.topic_pending = 0
        first = re.sub(r"^\W*(?:(?:ok(?:ay)?|so|um+|uh+|right|alright|well)\W+)+", "", re.split(r"[.!?]", text, 1)[0]).strip()
        if first and len(first.split()) <= 4 and not re.search(r"\b(is|was|are|it's|i|i'm)\b", first, re.I):
            text = "Topic, " + text
    topic, text = split_topic(text)
    if topic is not None:
        set_topic(s, topic)
    if not text or CAPTION_JUNK.match(text):
        return
    remember_line(s, text, sure)
    add_feed_event(s, "caption", text)
    await tell_streamer({"caption": text, "sure": sure, "lag": round(lag, 2)})
    if sure or len(text.split()) > 3:
        await pictures_from_text(s, text)


SHOW_FILLER = set("""it its that this these those them him her his they he she we you your me us my something
anything everything nothing thing things stuff what whatever which who how why where there here one ones some
again more all now then the a an of to for your what's that's it's what you got real quick please""".split())


async def pictures_from_text(s, text):
    """'show me ...' requests first, otherwise everything picturable in what was said."""
    asks = []
    for m in SHOW_ME.finditer(text):                   # "show me X show me Y" -> X, Y (each just once)
        gif = bool(re.match(r"\s*(?:gifs?\s+of|(?:show me|show us|pull up)\s+(?:a |an |some )?gifs?\b)", m.group(0), re.I))
        for q in re.split(r"\b(?:show me|show us|picture of|pull up|image of|gifs? of)\b|[.,!?]", m.group(1), flags=re.I):
            q = re.sub(r"^(?:a|an|the|some|me)\s+", "", q.strip(), flags=re.I)
            q = ("gif of " + q) if gif and q.strip() else q
            q = re.sub(r"\s*\b(poster|picture|photo|image|pic)s?\b", "", q, flags=re.I).strip()
            q = re.sub(r"(\s+(?:and|then|please|now|for me|for us|real quick|quickly))+$", "", q, flags=re.I).strip()
            words = re.findall(r"[a-z']+", q.lower())
            if words and all(w in SHOW_FILLER or w in NOT_NAMES for w in words):
                continue                           # "show me it", "show me that", "pull up something": nothing to show
            if len(q) > 1 and q.lower() not in [a.lower() for a in asks]:
                asks.append(q)
    for q in asks[:2]:
        asyncio.create_task(show_requested(s, q))
    if not asks:
        await on_mentions(s, text)


# ---------------------------------------------------------------- app

from contextlib import asynccontextmanager


@asynccontextmanager
async def lifespan(_app):
    global MAIN_LOOP
    MAIN_LOOP = asyncio.get_running_loop()
    task = asyncio.create_task(grace_watcher())
    asyncio.create_task(chapter_watcher())
    asyncio.create_task(library_filler())
    asyncio.create_task(run_in_threadpool(fetch_school_sounds))

    async def ai_watch():          # notice if Ollama starts/stops later
        while True:
            await asyncio.sleep(120)
            await run_in_threadpool(check_ai)
    ai_task = asyncio.create_task(ai_watch())
    yield
    ai_task.cancel()
    task.cancel()


app = FastAPI(lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


# ---------------------------------------------------------------- pictures (Openverse) + hourly chapters

OPENVERSE = "https://api.openverse.org/v1/images/"
SHOW_ME = re.compile(r"\b(?:show me|show us|picture of|pull up|image of|gifs? of)\s+(?:a |an |the |some |me )?(.{2,60}?)(?=\s*(?:show me|show us|[.,!?]|$))", re.I)
pic_lock = threading.Lock()
pic_cache = {}


HOST_BACKOFF = {}                        # host -> {"until", "secs"}: that site said "too many requests"
WIKI_HOSTS = ("en.wikipedia.org", "commons.wikimedia.org", "upload.wikimedia.org")


def paused_for(host):
    return max(0.0, HOST_BACKOFF.get(host, {}).get("until", 0) - now())


def wiki_paused():
    return max(paused_for(h) for h in WIKI_HOSTS)


class TooMany(Exception):
    pass


def http_get(url, timeout=20, limit=6_000_000):
    host = urllib.parse.urlparse(url).netloc
    wait = paused_for(host)
    if wait > 0:
        raise TooMany(f"{host}: waiting {int(wait)}s more")
    req = urllib.request.Request(url, headers={
        "User-Agent": "LiveChallenge/1.1 (https://rotted.org/live.html; stream picture pile) python-urllib"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            HOST_BACKOFF.pop(host, None)
            return r.read(limit), r.headers.get("Content-Type", "")
    except urllib.error.HTTPError as e:
        if e.code == 429:
            try:
                after = int(e.headers.get("Retry-After") or 0)
            except ValueError:
                after = 0
            b = HOST_BACKOFF.setdefault(host, {"secs": 0, "until": 0})
            b["secs"] = min(600 if "wiki" in host else 1800, max(min(after, 600), b["secs"] * 2 or 60))
            b["until"] = now() + b["secs"]
            print(f"!! {host} says too many requests - not asking it again for {b['secs']}s (other sites carry on)")
            raise TooMany(str(e))
        raise


BLOCKED_WORDS = re.compile(r"\b(nude|naked|nsfw|porn\w*|sex\w*|xxx|genital\w*|penis|vagina|breasts?|boobs?|"
                           r"gore|corpse|dead body|beheading|suicide|self.?harm|swastika|nazi)\b", re.I)
COMMONS = "https://commons.wikimedia.org/w/api.php"


def strip_html(t):
    return re.sub(r"<[^>]+>", "", str(t or "")).strip()


def find_picture(query):
    """Find an openly licensed picture: Openverse first (adult content filtered), then Wikimedia Commons.
    Returns a result dict or None, and says what happened in the stage window."""
    q = re.sub(r"[^\w\s'-]", " ", query).strip()[:80]
    if not q:
        return None
    if BLOCKED_WORDS.search(q):
        print(f"== picture: '{q}' blocked")
        return None
    if q.lower() in pic_cache:
        return pic_cache[q.lower()]
    with pic_lock:
        res = commons_picture(q) or openverse_picture(q)
    print(f"== picture: '{q}' -> " + (f"found ({res['creator']}, {res['license']})" if res else "nothing found"))
    if res:
        pic_cache[q.lower()] = res
    return res


def download_image(url):
    try:
        img, ctype = http_get(url)
        if len(img) > 2000 and ("image" in ctype or url.lower().split("?")[0].endswith((".jpg", ".jpeg", ".png", ".webp"))):
            return img
    except TooMany:
        raise
    except Exception:
        pass
    return None


def commons_picture(q):
    try:
        data, _ = http_get(COMMONS + "?" + urllib.parse.urlencode({
            "action": "query", "format": "json", "generator": "search", "gsrsearch": f"{q} filetype:bitmap",
            "gsrnamespace": 6, "gsrlimit": 8, "prop": "imageinfo", "iiprop": "url|extmetadata|mime", "iiurlwidth": 960}))
        pages = sorted(json.loads(data).get("query", {}).get("pages", {}).values(), key=lambda p: p.get("index", 99))
    except TooMany:
        raise
    except Exception as e:
        print(f"!! Wikimedia Commons search failed ({q}): {e}")
        return None
    for p in pages:
        ii = (p.get("imageinfo") or [{}])[0]
        if ii.get("mime") not in ("image/jpeg", "image/png", "image/webp"):
            continue
        meta = ii.get("extmetadata") or {}
        if BLOCKED_WORDS.search(p.get("title", "")):
            continue
        img = download_image(ii.get("thumburl") or ii.get("url") or "")
        if img:
            return {"bytes": img, "query": q, "title": strip_html(p.get("title", ""))[:80],
                    "creator": strip_html((meta.get("Artist") or {}).get("value", "unknown"))[:60] or "unknown",
                    "license": strip_html((meta.get("LicenseShortName") or {}).get("value", "see source"))[:30],
                    "source": ii.get("descriptionurl", "")}
    return None


def openverse_picture(q):
    if paused_for("api.openverse.org"):
        return None
    try:
        data, _ = http_get(OPENVERSE + "?" + urllib.parse.urlencode({"q": q, "page_size": 8, "mature": "false"}))
        results = json.loads(data).get("results", [])
    except TooMany:
        raise
    except Exception as e:
        print(f"!! Openverse search failed ({q}): {e} - trying Wikimedia Commons")
        return None
    for r in results:
        if r.get("mature") or str(r.get("filetype") or "jpg").lower() not in ("jpg", "jpeg", "png", "webp"):
            continue
        if BLOCKED_WORDS.search(r.get("title") or ""):
            continue
        for url in (r.get("url"), r.get("thumbnail")):
            img = download_image(url) if url else None
            if img:
                return {"bytes": img, "query": q, "title": (r.get("title") or "")[:80],
                        "creator": (r.get("creator") or "unknown")[:60],
                        "license": f"CC {str(r.get('license', '')).upper()} {r.get('license_version') or ''}".strip(),
                        "source": r.get("foreign_landing_url") or ""}
    return None


def save_picture(s, pic, name):
    d = s.dir / "pics"
    d.mkdir(exist_ok=True)
    (d / name).write_bytes(pic["bytes"])
    return {"url": f"/pic/{s.id}/{name}", "query": pic["query"], "title": pic["title"],
            "creator": pic["creator"], "license": pic["license"], "source": pic["source"]}


def ai_short(prompt, max_tokens=16):
    if not ai_ok:
        return ""
    try:
        out = ollama_call("/api/generate", {"model": AI_MODEL, "prompt": prompt, "stream": False, "keep_alive": AI_KEEP,
                                            "options": {"num_predict": max_tokens, "temperature": 0.4}}, timeout=60)
        line = next((l.strip() for l in (out.get("response") or "").splitlines() if l.strip()), "")
        return line.strip("\"'`.* ").strip()[:60]
    except Exception:
        return ""


def picture_query(text):
    """Ask the AI for one concrete, picturable thing in what was said (or nothing)."""
    q = ai_short("From this piece of someone talking, name ONE concrete thing that could be shown as a photo "
                 "(an object, place, animal or scene), in 1 to 4 words. If nothing concrete is mentioned, reply NONE.\n"
                 f'Text: "{text[-700:]}"\nReply with only the words.', 12)
    return "" if not q or "none" in q.lower() else q


def run_pics(sid):
    d = SESSIONS / sid / "pics"
    return len(list(d.glob("*"))) if d.exists() else 0


@app.post("/illustrate")
async def illustrate(request: Request):
    """kind=page: pick something from the text to illustrate. kind=request: show exactly what was asked for."""
    s = current
    tok = request.headers.get("x-session-token", "")
    if not s or not secrets.compare_digest(tok, s.token):
        return JSONResponse({"error": "not the live streamer"}, status_code=403)
    data = await request.json()
    kind, text = str(data.get("kind", "page")), str(data.get("text", ""))[:1500]
    query = text.strip() if kind == "request" else await run_in_threadpool(picture_query, text)
    if not query:
        return {"none": True}
    pic = await run_in_threadpool(find_picture, query)
    if not pic:
        return {"none": True, "query": query}
    info = save_picture(s, pic, f"{run_pics(s.id) + 1:04d}.jpg")
    add_feed_event(s, "image", f"[image: {info['query']}] {info['creator']}, {info['license']}")
    return info


async def show_requested(s, query):
    """'show me ...': that picture lands big on the pile."""
    print(f"== 'show me' heard: {query}")
    if BLOCKED_WORDS.search(query):
        await tell_streamer({"notice": f"Not showing: {query}"})
        return
    await tell_streamer({"notice": f"Looking for a picture of: {query}..."})
    pile_ready(s)
    g = re.match(r"^(?:a\s+|an\s+)?gifs?\s+(?:of\s+)?(?:a |an |the |some )?(.+)", query, re.I)
    if g:                                              # "show me a gif of X" / "gif of X"
        if not KLIPY_KEY:
            await tell_streamer({"notice": "GIFs aren't set up on the stage (no KLIPY key)."})
            return
        q = g.group(1).strip()
        key = f"gif:{q.lower()}"
        s.pile_counts[key] = s.pile_counts.get(key, 0) + 1
        s.pile_urgent.append(("gif", q.lower(), q, key, True))
        return
    query = re.sub(r"\b(poster|picture|photo|image|pic)s?\b", "", query, flags=re.I).strip() or query
    found = [m for m in mentions(query) if m[0] == "name"] or [("thing", query.lower(), query)]
    for kind, label, search in found[:2]:
        search = "?" + search
        key = f"{kind}:{label.lower()}"
        s.pile_counts[key] = s.pile_counts.get(key, 0) + 1
        s.pile_urgent.append((kind, label, search, key, True))


# ---------------------------------------------------------------- the picture pile
# Every picturable thing said gets a picture straight away: everyday things from a word list
# (stage/picwords.txt, plus your own stage/mywords.txt), named places (real photos of that place),
# and names of games, products, bands, films... (their Wikipedia picture).
# Pictures are kept in a library on this PC, so each thing is only ever looked up once.

LIBRARY = DATA / "picture-library"
LIBRARY.mkdir(parents=True, exist_ok=True)
LIB_INDEX = LIBRARY / "index.json"
WIKI_API = "https://en.wikipedia.org/w/api.php"
NOMINATIM = "https://nominatim.openstreetmap.org/search"
FAIR_USE = bool(CFG.get("allow_fair_use_pictures", True))     # game covers, posters, logos from Wikipedia
HOME_COUNTRY = str(CFG.get("home_country", "au") or "").lower()
MAPILLARY = str(CFG.get("mapillary_token", "") or "")
lib_lock = threading.RLock()
net_lock = threading.Lock()          # one lookup at a time: be polite to the free services
nominatim_last = [0.0]
try:
    LIB = json.loads(LIB_INDEX.read_text(encoding="utf-8"))
except Exception:
    LIB = {}
lib_dirty = [0.0]
if LIB.get("_v") != 2:                # forget "nothing found" results saved while Wikimedia was refusing downloads
    LIB = {k: v for k, v in LIB.items() if isinstance(v, dict) and v.get("pics")}
    LIB["_v"] = 2


def lib_save(force=False):
    with lib_lock:
        if not force and now() - lib_dirty[0] < 15:
            return
        lib_dirty[0] = now()
        tmp = LIB_INDEX.with_suffix(".tmp")
        tmp.write_text(json.dumps(LIB, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, LIB_INDEX)


def plural_forms(w):
    last = w.split(" ")[-1]
    head = w[: len(w) - len(last)]
    forms = {last, last + "s"}
    if re.search(r"(s|x|z|ch|sh)$", last):
        forms.add(last + "es")
    if re.search(r"[^aeiou]y$", last):
        forms.add(last[:-1] + "ies")
    if last.endswith("f"):
        forms.add(last[:-1] + "ves")
    if last.endswith("fe"):
        forms.add(last[:-2] + "ves")
    irregular = {"mouse": "mice", "goose": "geese", "child": "children", "foot": "feet", "tooth": "teeth",
                 "sheep": "sheep", "fish": "fish", "deer": "deer", "man": "men", "woman": "women", "person": "people"}
    if last in irregular:
        forms.add(irregular[last])
    return {head + f for f in forms}


def load_words():
    words = {}
    for f in (STAGE / "picwords.txt", STAGE / "mywords.txt"):
        if not f.exists():
            continue
        for line in f.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            word, _, search = line.partition("=")
            word = word.strip().lower()
            if not word or BLOCKED_WORDS.search(word):
                continue
            if word in words:                          # 'keys' when 'key' is already listed: same picture
                continue
            for form in plural_forms(word):
                words.setdefault(form, (word, search.strip() or word))
    return words


def refresh_word_list():
    """Older launchers only update the .py files, so fetch the latest word lists here too."""
    for name in ("picwords.txt", "commonwords.txt"):
        try:
            data, _ = http_get(CFG["site_url"].rstrip("/") + "/stage/" + name, timeout=15)
            if len(data) > 1000 and data.lstrip().startswith(b"#"):
                (STAGE / name).write_bytes(data)
        except Exception as e:
            if not (STAGE / name).exists():
                print(f"!! Couldn't download {name}:", e)


def load_common():
    try:
        return [l.strip() for l in (STAGE / "commonwords.txt").read_text(encoding="utf-8").splitlines()
                if l.strip() and not l.startswith("#")]
    except Exception:
        return []


refresh_word_list()
WORDS = load_words()
_common = load_common()
COMMON = set(_common)          # everyday words; anything rarer gets looked up on Wikipedia (gremlin, minecraft...)
VERY_COMMON = set(_common[:1500])   # 'now', 'so', 'well'... never names on their own, even with a capital
print(f"Picture pile: {len(set(WORDS.values()))} words, {len(LIB)} things in the picture library.")
if not (STAGE / "mywords.txt").exists():
    try:
        (STAGE / "mywords.txt").write_text(
            "# Your own words for the picture pile, one per line (never overwritten by updates).\n"
            "# 'word = what to search for' picks the picture, e.g.  bingo = blue heeler dog\n", encoding="utf-8")
    except Exception:
        pass

# Feelings and actions have no picture, so they get a GIF (only when a KLIPY key is set).
KLIPY_KEY = str(CFG.get("klipy_key", "") or "").strip()
GIF_WORDS = {}
for _search, _forms in {
    "laughing": "laugh laughs laughed laughing lol haha hahaha", "crying": "cry cries cried crying sobbing tears",
    "dancing": "dance dances danced dancing", "screaming": "scream screams screamed screaming yelling",
    "explosion": "explode explodes exploded exploding explosion boom", "running away": "ran running sprinting",
    "fight": "fight fighting fought punched", "falling over": "fell falling tripped slipped",
    "panic": "panic panicking panicked freaking", "angry": "angry furious raging pissed fuming",
    "shocked": "shocked shook stunned gasp", "cringe": "cringe cringey cringy cringing", "facepalm": "facepalm",
    "shrug": "shrug whatever", "confused": "confused confusing huh", "celebrate": "celebrate celebrating celebration",
    "party": "party partying", "tired": "tired exhausted sleepy yawn", "sleeping": "sleep sleeping slept asleep",
    "scared": "scared terrified frightened", "bored": "bored boring", "awkward": "awkward", "mind blown": "mindblown",
    "hug": "hug hugs hugged hugging", "waving": "wave waving waved", "applause": "clap clapping applause",
    "sad": "sad depressed miserable", "happy": "happy joy", "excited": "excited hyped pumped stoked",
    "nervous": "nervous anxious sweating", "chaos": "chaos chaotic", "crazy": "crazy insane mental",
    "eating": "eating ate munching", "thinking": "thinking pondering", "no": "nope", "yes": "yay yess",
    "disgusted": "gross disgusting ew eww", "evil laugh": "muahaha", "sneaking": "sneak sneaking sneaky",
    "rage quit": "ragequit", "mic drop": "micdrop", "awesome": "awesome epic", "wow": "wow whoa woah",
}.items():
    for _f in _forms.split():
        GIF_WORDS[_f] = _search
GIF_COOLDOWN = 20                # at most one automatic GIF this often (seconds); 'show me a gif' always works
klipy_calls = []                 # times of recent KLIPY requests (testing keys: 100 an hour)


def klipy_gifs(q):
    """Up to 3 GIFs (as mp4 video) for a search, from KLIPY."""
    klipy_calls[:] = [t for t in klipy_calls if now() - t < 3600]
    if len(klipy_calls) >= 90:
        raise TooMany("KLIPY hourly limit reached")
    klipy_calls.append(now())
    data, _ = http_get(f"https://api.klipy.com/api/v1/{urllib.parse.quote(KLIPY_KEY)}/gifs/search?" + urllib.parse.urlencode({
        "q": q, "per_page": 8, "customer_id": "livechallenge-stage", "locale": HOME_COUNTRY or "us",
        "content_filter": CFG.get("klipy_filter", "medium"), "format_filter": "mp4,gif"}))
    body = json.loads(data)
    d = body.get("data", {})
    items = d.get("data", []) if isinstance(d, dict) else d if isinstance(d, list) else []

    def urls(node, fmt, size=""):                   # every (size, url) for a format, wherever it sits
        out = []
        if isinstance(node, dict):
            for k, v in node.items():
                if k == fmt and isinstance(v, dict) and v.get("url"):
                    out.append((size, v["url"]))
                elif k == fmt and isinstance(v, str) and v.startswith("http"):
                    out.append((size, v))
                else:
                    out += urls(v, fmt, k if k in ("hd", "md", "sm", "xs") else size)
        elif isinstance(node, list):
            for v in node:
                out += urls(v, fmt, size)
        return out
    rank = {"md": 0, "sm": 1, "hd": 2, "xs": 3, "": 4}
    got = []
    for it in items:
        if BLOCKED_WORDS.search(str(it.get("title", "")) + " " + " ".join(map(str, it.get("tags", []) or []))):
            continue
        for fmt in ("mp4", "gif"):
            cands = sorted(urls(it, fmt), key=lambda x: rank.get(x[0], 4))
            vid = None
            for _, u in cands[:2]:
                try:
                    b, _ = http_get(u, timeout=30, limit=15_000_000)
                    if len(b) > 2000:
                        vid = b
                        break
                except TooMany:
                    raise
                except Exception:
                    pass
            if vid and fmt == "gif":
                vid = gif_to_mp4(vid)
            if vid:
                got.append({"bytes": vid, "ext": "mp4", "title": str(it.get("title", q))[:80], "creator": "KLIPY",
                            "license": "GIFs by KLIPY", "source": "https://klipy.com"})
                break
        if len(got) >= 3:
            break
    return got


def gif_to_mp4(gif):
    tmp = LIBRARY / f"tmp_{secrets.token_hex(4)}"
    try:
        (tmp.with_suffix(".gif")).write_bytes(gif)
        subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", str(tmp.with_suffix(".gif")), "-movflags", "+faststart",
                        "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-an", str(tmp.with_suffix(".mp4"))],
                       timeout=60, check=True)
        return tmp.with_suffix(".mp4").read_bytes()
    except Exception:
        return None
    finally:
        for ext in (".gif", ".mp4"):
            try:
                tmp.with_suffix(ext).unlink()
            except Exception:
                pass


ADDRESS = re.compile(r"\b\d+[a-z]?\s+(?:[A-Za-z]+\s+){1,3}(?:street|st|road|rd|avenue|ave|court|ct|crescent|cres|"
                     r"drive|dr|place|pl|lane|ln|way|terrace|tce|parade|pde|close|grove|boulevard|blvd|highway|hwy|"
                     r"circuit|cct|square|walk)\b", re.I)
NOT_NAMES = set("""i i'm i'll i've i'd im it's okay ok yeah yes no oh um uh like so and but the a an
monday tuesday wednesday thursday friday saturday sunday january february march april may june july august
september october november december god christmas easter english australian american mum dad mr mrs ms dr
lord jesus christ hello hey um uh uhm hmm mhm mmm er erm ah ahh lol haha yep nah gonna wanna gotta""".split())
MEDIA_HINT = {"movie": "film", "movies": "film", "film": "film", "game": "video game", "games": "video game",
              "band": "band", "show": "TV series", "series": "TV series", "song": "song", "album": "album",
              "book": "novel", "novel": "novel", "anime": "TV series", "cartoon": "TV series"}


def mentions(text):
    """Picturable things in a caption: [(kind, label, search)] where kind is 'thing' or 'name'."""
    text = ADDRESS.sub(" . ", text)                      # never look up a street address
    toks = [(m.group(0), m.start()) for m in re.finditer(r"[A-Za-z][A-Za-z0-9'&.-]*[A-Za-z0-9]|[A-Za-z0-9]", text)]
    out, used = [], set()
    # names: runs of capitalised words (not the first word of a sentence on its own)
    i = 0
    while i < len(toks):
        w, pos = toks[i]
        base = re.sub(r"(?:'(?:s|re|ll|ve|d|m|t)|n't)$", "", w.lower().replace("\u2019", "'"))
        contraction = base != w.lower() and (not w.lower().endswith("'s") or base in VERY_COMMON)
        if w[0].isupper() and base not in NOT_NAMES and not (contraction and base in COMMON):
            j = i
            while j + 1 < len(toks) and j - i < 3 and (toks[j + 1][0][0].isupper() or toks[j + 1][0][0].isdigit()) \
                    and toks[j + 1][0].lower() not in NOT_NAMES and not re.search(r"[.!?]\s*$", text[toks[j][1]:toks[j + 1][1]]):
                j += 1
            span = " ".join(t for t, _ in toks[i:j + 1]).strip(".")
            span = re.sub(r"'s$", "", span)
            sentence_start = i == 0 or re.search(r"[.!?]\s*$", text[:pos])
            # a lone capitalised word starting a sentence only counts if it isn't an everyday word
            ok = (j > i or not sentence_start or (base not in COMMON and base not in WORDS)) \
                and not (j == i and (base in VERY_COMMON or base in WORDS))   # 'Book' -> the thing, below
            if ok and len(span) > 2 and not BLOCKED_WORDS.search(span):
                nxt = toks[j + 1][0].lower() if j + 1 < len(toks) else ""
                out.append(("name", span, span + ("|" + MEDIA_HINT[nxt] if nxt in MEDIA_HINT else "")))
                used.update(range(i, j + 1))
            i = j + 1
            continue
        i += 1
    # everyday things from the word list (longest match first: 'ice cream' before 'cream')
    i = 0
    while i < len(toks):
        hit = None
        for n in (3, 2, 1):
            if i + n <= len(toks) and not any(k in used for k in range(i, i + n)):
                phrase = re.sub(r"'s$", "", " ".join(t for t, _ in toks[i:i + n]).lower())
                if phrase in WORDS:
                    hit = (n, WORDS[phrase])
                    break
        if hit:
            out.append(("thing", hit[1][0], hit[1][1]))
            i += hit[0]
            continue
        w = toks[i][0].lower()
        if i not in used and w.isalpha() and len(w) >= 4 and COMMON and w not in COMMON and w not in NOT_NAMES \
                and not (w.endswith("s") and w[:-1] in COMMON) and not re.search(r"(ing|ly|ed)$", w) \
                and not BLOCKED_WORDS.search(w):
            nxt = toks[i + 1][0].lower() if i + 1 < len(toks) else ""
            out.append(("name", w, w + "|" + MEDIA_HINT.get(nxt, "-")))   # rare word: Wikipedia only, no map search
        i += 1
    if KLIPY_KEY and CFG.get("auto_gifs", False):     # feeling words -> GIFs (off unless switched on)
        for t, _ in toks:
            g = GIF_WORDS.get(t.lower())
            if g:
                out.append(("gif", g, g))
    seen, uniq = set(), []
    for m in out:
        k = (m[0], m[1].lower())
        if k not in seen:
            seen.add(k)
            uniq.append(m)
    return uniq


def thumb_info(filename, site=WIKI_API):
    """Credit and a 640px copy of a Wikipedia/Commons file."""
    data, _ = http_get(site + "?" + urllib.parse.urlencode({
        "action": "query", "format": "json", "titles": "File:" + filename, "prop": "imageinfo",
        "iiprop": "url|extmetadata|mime", "iiurlwidth": 500}))
    page = next(iter(json.loads(data).get("query", {}).get("pages", {}).values()), {})
    ii = (page.get("imageinfo") or [{}])[0]
    meta = ii.get("extmetadata") or {}
    lic = strip_html((meta.get("LicenseShortName") or {}).get("value", ""))[:30]
    free = page.get("imagerepository") == "shared" or "non-free" not in (meta.get("NonFree") or {}).get("value", "").lower()
    if (meta.get("NonFree") or {}).get("value"):
        free = False
    return {"url": ii.get("thumburl") or ii.get("url"), "mime": ii.get("mime", ""),
            "creator": strip_html((meta.get("Artist") or {}).get("value", ""))[:60] or "Wikipedia",
            "license": lic or ("fair use" if not free else "see source"), "free": free,
            "source": ii.get("descriptionurl", "")}


PERSONISH = re.compile(r"given name|surname|family name|disambiguation|first name|unisex name|masculine name|"
                       r"feminine name|list of|topics referred to", re.I)


def wiki_picture(title, label, allow_people_names=False, search=False):
    """The main picture of the Wikipedia article for a title (or, with search, the best search result), or None."""
    q = {"action": "query", "format": "json", "redirects": 1, "prop": "pageimages|pageprops|description",
         "piprop": "name", "pilicense": "any" if FAIR_USE else "free", "ppprop": "disambiguation"}
    if search:
        q.update({"generator": "search", "gsrsearch": title, "gsrlimit": 3, "gsrnamespace": 0})
    else:
        q["titles"] = title
    data, _ = http_get(WIKI_API + "?" + urllib.parse.urlencode(q))
    pages = sorted(json.loads(data).get("query", {}).get("pages", {}).values(), key=lambda p: p.get("index", 0))
    if search:                                         # best-ranked result that has a picture
        pages = [p for p in pages if p.get("pageimage") and "disambiguation" not in (p.get("pageprops") or {})] or pages
    page = pages[0] if pages else {}
    if "missing" in page or "disambiguation" in (page.get("pageprops") or {}):
        return None
    desc = page.get("description", "")
    if (not allow_people_names and PERSONISH.search(desc)) or BLOCKED_WORDS.search(desc + " " + page.get("title", "")):
        return None
    name = page.get("pageimage")
    if not name:
        return None
    info = thumb_info(name)
    if not info["url"] or info["mime"] not in ("image/jpeg", "image/png", "image/webp", "image/svg+xml", "image/gif"):
        return None
    if not info["free"] and not FAIR_USE:
        return None
    img = download_image(info["url"])
    if not img:
        return None
    return {"bytes": img, "query": label, "title": page.get("title", "")[:80], "creator": info["creator"],
            "license": info["license"], "source": info["source"] or f"https://en.wikipedia.org/wiki/{urllib.parse.quote(page.get('title', ''))}"}


PLACE_CLASSES = {"place", "boundary", "natural", "leisure", "tourism", "historic", "amenity", "aeroway", "railway",
                 "waterway", "landuse", "man_made", "shop", "building"}
BAD_PLACE_TYPES = {"road", "house", "house_number", "residential", "street", "postcode", "highway", "yes",
                   "apartments", "detached", "terrace", "semidetached_house"}


def find_place(name):
    """A real place with this exact name (home country first), or None. Never streets or houses."""
    for countries, min_importance in ((HOME_COUNTRY, 0.0), ("", 0.45)):
        if countries == "" and not HOME_COUNTRY:
            continue
        wait = 1.1 - (now() - nominatim_last[0])
        if wait > 0:
            time.sleep(wait)
        nominatim_last[0] = now()
        q = {"q": name, "format": "jsonv2", "limit": 5, "extratags": 1, "addressdetails": 0}
        if countries:
            q["countrycodes"] = countries
        try:
            data, _ = http_get(NOMINATIM + "?" + urllib.parse.urlencode(q))
            results = json.loads(data)
        except TooMany:
            raise
        except Exception as e:
            print(f"!! place search failed ({name}): {e}")
            return None
        for r in results:
            if r.get("category") not in PLACE_CLASSES or r.get("type") in BAD_PLACE_TYPES \
                    or r.get("addresstype") in BAD_PLACE_TYPES:
                continue
            if (r.get("name") or "").lower() != name.lower():
                continue
            if float(r.get("importance") or 0) < min_importance:
                continue
            return {"lat": float(r["lat"]), "lon": float(r["lon"]), "kind": r.get("category"),
                    "type": r.get("type"), "wiki": (r.get("extratags") or {}).get("wikipedia", ""),
                    "label": r.get("display_name", name)}
    return None


def commons_nearby(lat, lon, n=3):
    try:
        data, _ = http_get(COMMONS + "?" + urllib.parse.urlencode({
            "action": "query", "format": "json", "generator": "geosearch", "ggscoord": f"{lat}|{lon}",
            "ggsradius": 1500, "ggsnamespace": 6, "ggslimit": 20, "prop": "imageinfo",
            "iiprop": "url|extmetadata|mime", "iiurlwidth": 500}))
        pages = list(json.loads(data).get("query", {}).get("pages", {}).values())
    except TooMany:
        raise
    except Exception:
        return []
    out = []
    for p in sorted(pages, key=lambda p: p.get("index", 99)):
        ii = (p.get("imageinfo") or [{}])[0]
        if ii.get("mime") != "image/jpeg" or BLOCKED_WORDS.search(p.get("title", "")):
            continue
        img = download_image(ii.get("thumburl") or "")
        if img:
            meta = ii.get("extmetadata") or {}
            out.append({"bytes": img, "title": strip_html(p.get("title", ""))[:80],
                        "creator": strip_html((meta.get("Artist") or {}).get("value", "unknown"))[:60] or "unknown",
                        "license": strip_html((meta.get("LicenseShortName") or {}).get("value", "see source"))[:30],
                        "source": ii.get("descriptionurl", "")})
        if len(out) >= n:
            break
    return out


def mapillary_view(lat, lon):
    if not MAPILLARY:
        return None
    try:
        d = 0.004
        data, _ = http_get("https://graph.mapillary.com/images?" + urllib.parse.urlencode({
            "access_token": MAPILLARY, "fields": "thumb_1024_url,creator", "limit": 3,
            "bbox": f"{lon - d},{lat - d},{lon + d},{lat + d}"}))
        for r in json.loads(data).get("data", []):
            img = download_image(r.get("thumb_1024_url", ""))
            if img:
                return {"bytes": img, "title": "street view", "license": "CC BY-SA 4.0",
                        "creator": ((r.get("creator") or {}).get("username") or "Mapillary")[:60],
                        "source": "https://www.mapillary.com"}
    except Exception as e:
        print(f"!! Mapillary failed: {e}")
    return None


def map_tile(lat, lon, zoom=15):
    import math
    n = 2 ** zoom
    x = int((lon + 180) / 360 * n)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    img = download_image(f"https://tile.openstreetmap.org/{zoom}/{x}/{y}.png")
    return {"bytes": img, "title": "map", "creator": "OpenStreetMap contributors", "license": "ODbL",
            "source": "https://www.openstreetmap.org/copyright"} if img else None


# ---------- clipart: everyday things as matching clipart (Microsoft Fluent Emoji first), from Iconify
CLIP_SETS = ["fluent-emoji-flat", "noto", "openmoji"]
CLIP_CREDIT = {"fluent-emoji-flat": ("Microsoft Fluent Emoji", "MIT"), "noto": ("Google Noto Emoji", "Apache 2.0"),
               "openmoji": ("OpenMoji", "CC BY-SA 4.0")}
CLIP_WORDS = {    # what the emoji sets call some everyday things
    "car": "automobile", "ute": "pickup-truck", "truck": "delivery-truck", "phone": "mobile-phone",
    "mobile phone": "mobile-phone", "smartphone": "mobile-phone", "iphone": "mobile-phone", "tv": "television",
    "couch": "couch-and-lamp", "sofa": "couch-and-lamp", "bike": "bicycle", "chips": "french-fries", "fries": "french-fries",
    "lollies": "candy", "lolly": "candy", "sweets": "candy", "coffee": "hot-beverage", "tea": "teacup-without-handle",
    "rubbish bin": "wastebasket", "bin": "wastebasket", "plane": "airplane", "aeroplane": "airplane", "jet": "airplane",
    "computer": "laptop", "money": "money-bag", "cash": "dollar-banknote", "moon": "crescent-moon", "rain": "cloud-with-rain",
    "snow": "snowflake", "beach": "beach-with-umbrella", "ocean": "water-wave", "sea": "water-wave", "wave": "water-wave",
    "cake": "shortcake", "burger": "hamburger", "ice cream": "soft-ice-cream", "book": "closed-book", "books": "books",
    "music": "musical-notes", "shoe": "running-shoe", "shoes": "running-shoe", "sneakers": "running-shoe",
    "hat": "billed-cap", "cap": "billed-cap", "clock": "mantelpiece-clock", "alarm clock": "alarm-clock",
    "house": "house", "home": "house", "school": "school", "hospital": "hospital", "church": "church", "tree": "deciduous-tree",
    "trees": "deciduous-tree", "palm tree": "palm-tree", "gum tree": "deciduous-tree", "flower": "blossom", "flowers": "bouquet",
    "dog": "dog", "puppy": "dog-face", "cat": "cat", "kitten": "cat-face", "mouse": "mouse", "computer mouse": "computer-mouse",
    "police": "police-officer", "police car": "police-car", "doctor": "health-worker", "teacher": "teacher", "kid": "child",
    "baby": "baby", "pizza": "pizza", "bread": "bread", "toast": "bread", "egg": "egg", "eggs": "egg", "milk": "glass-of-milk",
    "water": "droplet", "beer": "beer-mug", "wine": "wine-glass", "soda": "cup-with-straw", "coke": "cup-with-straw",
    "juice": "beverage-box", "fire": "fire", "campfire": "fire", "sun": "sun", "sunset": "sunset", "sunrise": "sunrise",
    "storm": "cloud-with-lightning-and-rain", "lightning": "high-voltage", "cloud": "cloud", "rainbow": "rainbow",
    "mountain": "mountain", "volcano": "volcano", "desert": "desert", "island": "desert-island", "camera": "camera",
    "game": "video-game", "controller": "video-game", "game console": "video-game", "headphones": "headphone",
    "microphone": "microphone", "guitar": "guitar", "piano": "musical-keyboard", "drum": "drum", "drums": "drum",
    "kangaroo": "kangaroo", "koala": "koala", "trampoline": "person-bouncing-ball", "fridge": "ice", "knife": "kitchen-knife",
    "gun": "water-pistol", "sword": "dagger", "bed": "bed", "toilet": "toilet", "shower": "shower", "bath": "bathtub",
    "key": "key", "keys": "key", "door": "door", "window": "window", "chair": "chair", "table": "chair", "lamp": "light-bulb",
    "light": "light-bulb", "lightbulb": "light-bulb", "candle": "candle", "train": "train", "tram": "tram", "bus": "bus",
    "boat": "sailboat", "ship": "ship", "rocket": "rocket", "letter": "envelope", "present": "wrapped-gift", "gift": "wrapped-gift",
    "balloon": "balloon", "skateboard": "skateboard", "football": "american-football", "soccer ball": "soccer-ball",
    "basketball": "basketball", "cricket": "cricket-game", "cricket bat": "cricket-game", "ghost": "ghost", "alien": "alien",
    "robot": "robot", "skeleton": "skull", "zombie": "zombie", "vampire": "vampire", "dragon": "dragon", "unicorn": "unicorn",
    "dinosaur": "t-rex", "pills": "pill", "medicine": "pill", "map": "world-map", "globe": "globe-showing-asia-australia",
}
SKIN = re.compile(r"-(light|medium-light|medium|medium-dark|dark)$")


def clipart_picture(word):
    """One clipart picture (SVG) for an everyday word, or None."""
    want = CLIP_WORDS.get(word, word).replace(" ", "-").lower()
    q = want.split("-")[0]                              # search by the first word, pick the exact name below
    data, _ = http_get("https://api.iconify.design/search?" + urllib.parse.urlencode(
        {"query": q, "limit": 96, "prefixes": ",".join(CLIP_SETS)}))
    icons = json.loads(data).get("icons", [])
    singular = re.sub(r"(ies)$", "y", re.sub(r"(?<=[^s])s$", "", want))
    best = None
    for full in icons:
        prefix, _, name = full.partition(":")
        if prefix not in CLIP_SETS:
            continue
        toks = name.split("-")
        if name in (want, singular):
            score = 0                                   # exactly the thing
        elif want in toks or singular in toks or name.endswith("-" + want):
            score = 1 + len(toks)                       # 'racing-car' for car: close enough, shorter is better
        else:
            continue
        score += CLIP_SETS.index(prefix) * 10 + (5 if SKIN.search(name) else 0)
        if best is None or score < best[0]:
            best = (score, prefix, name)
    if not best:
        return None
    _, prefix, name = best
    svg, _ = http_get(f"https://api.iconify.design/{prefix}/{name}.svg?height=512", limit=2_000_000)
    if b"<svg" not in svg[:400]:
        return None
    who, lic = CLIP_CREDIT[prefix]
    return {"bytes": svg, "ext": "svg", "title": name, "creator": who, "license": lic,
            "source": f"https://icon-sets.iconify.design/{prefix}/{name}/"}


def lib_store(key, pics, kind):
    """Save pictures for a key into the library. pics: list of picture dicts (may be empty = nothing found)."""
    entries = []
    for k, p in enumerate(pics):
        fname = f"{secrets.token_hex(6)}.{p.get('ext', 'jpg')}"
        (LIBRARY / fname).write_bytes(p["bytes"])
        entries.append({"file": fname, **{x: p.get(x, "") for x in ("title", "creator", "license", "source")}})
    with lib_lock:
        LIB[key] = {"kind": kind, "pics": entries, "t": now()}
    lib_save()
    return LIB[key]


def lib_lookup(kind, label, search):
    """Library entry for a mention, looking it up on the internet if it's new. None if nothing could be found."""
    key = f"{kind}:{label.lower()}"
    with lib_lock:
        hit = LIB.get(key)
    if hit and (hit["pics"] or (not search.startswith("?") and now() - hit.get("t", 0) < 7 * 86400)):
        return hit if hit["pics"] else None
    with net_lock:
        with lib_lock:
            hit = LIB.get(key)
        if hit and hit["pics"]:
            return hit
        pics, kind_found = [], kind
        try:
            asked = search.startswith("?")                 # 'show me ...': also try a Wikipedia search
            search = search.lstrip("?")
            if kind == "gif":
                pics = klipy_gifs(search)
            elif kind == "clip":
                p = clipart_picture(search.lower())
                pics = [p] if p else []
            elif kind == "thing":
                p = wiki_picture(search, label) or (asked and wiki_picture(search, label, search=True)) \
                    or commons_picture(search) or openverse_picture(search)
                pics = [p] if p else []
            else:
                search, _, hint = search.partition("|")
                place = None if hint else find_place(search)
                if place:
                    lead = None
                    if place["wiki"].startswith("en:"):
                        lead = wiki_picture(place["wiki"][3:], label, allow_people_names=True)
                    pics = ([lead] if lead else []) + commons_nearby(place["lat"], place["lon"], 3 if not lead else 2)
                    if place["kind"] in ("place", "boundary", "tourism", "historic", "leisure"):
                        sv = mapillary_view(place["lat"], place["lon"])
                        if sv:
                            pics.append(sv)
                    if not pics:
                        t = map_tile(place["lat"], place["lon"])
                        pics = [t] if t else []
                    kind_found = "place" if pics else kind
                else:
                    hint = "" if hint == "-" else hint
                    p = (wiki_picture(f"{search} ({hint})", label) if hint else None) or wiki_picture(search, label) \
                        or (asked and wiki_picture(f"{search} {hint}".strip(), label, search=True))
                    pics = [p] if p else []
        except TooMany:
            print(f"== pile: '{label}' skipped - picture sites asked to slow down")
            return None
        except Exception as e:
            print(f"!! picture lookup failed ({label}): {e}")
            return None                              # don't remember a failure caused by the internet
        entry = lib_store(key, pics, kind_found)
        print(f"== pile: '{label}' -> " + (f"{len(pics)} picture(s)" if pics else "nothing found"))
        return entry if pics else None


def pile_ready(s):
    if not hasattr(s, "pile_counts"):
        s.pile_counts, s.pile_files, s.pile_queue, s.pile_urgent = {}, {}, asyncio.Queue(), []
    t = getattr(s, "pile_task", None)
    if t is None or t.done():                           # (re)start the worker if it isn't running
        s.pile_task = asyncio.create_task(pile_worker(s))


async def on_mentions(s, text, big=False):
    pile_ready(s)
    for kind, label, search in mentions(text):
        if kind == "gif":                               # GIFs are a treat, not a flood
            if now() - getattr(s, "last_gif", 0) < GIF_COOLDOWN:
                continue
            s.last_gif = now()
        key = f"{kind}:{label.lower()}"
        s.pile_counts[key] = s.pile_counts.get(key, 0) + 1
        if s.pile_queue.qsize() > 12:                  # talking faster than pictures arrive: drop the oldest
            try:
                s.pile_queue.get_nowait()
            except Exception:
                pass
        await s.pile_queue.put((kind, label, search, key, big))


async def pile_worker(s):
    paused_said = 0
    while current is s:
        try:
            if s.pile_urgent:                              # 'show me' goes before everything else
                kind, label, search, key, big = s.pile_urgent.pop(0)
            else:
                try:
                    kind, label, search, key, big = await asyncio.wait_for(s.pile_queue.get(), 1)
                except asyncio.TimeoutError:
                    continue
            if wiki_paused() > 0 and now() - paused_said > 60:
                paused_said = now()
                await tell_streamer({"notice": f"Pictures slowed for {int(wiki_paused())}s - Wikipedia asked us to slow down."})
            await pile_one(s, kind, label, search, key, big)
        except Exception as e:
            print(f"!! picture pile error: {e!r}")
            await asyncio.sleep(1)


async def pile_one(s, kind, label, search, key, big):
    if True:
        entry = None
        if kind == "thing" and CFG.get("clipart", True):    # everyday things as clipart; a photo only if there's none
            entry = await run_in_threadpool(lib_lookup, "clip", label, search.lstrip("?"))
        if not entry:
            entry = await run_in_threadpool(lib_lookup, kind, label, search)
        if big and not entry:
            await tell_streamer({"notice": f"No picture found for: {label}"})
        if not entry or current is not s:
            return
        n = s.pile_counts.get(key, 1)
        pic = entry["pics"][(n - 1) % len(entry["pics"])]         # places: each mention shows another photo
        fkey = (key, pic["file"])
        if fkey not in s.pile_files:
            d = s.dir / "pics"
            d.mkdir(exist_ok=True)
            video, svg = pic["file"].endswith(".mp4"), pic["file"].endswith(".svg")
            name = f"{'g' if video else 'p'}{len(s.pile_files) + 1:05d}.{'mp4' if video else 'svg' if svg else 'jpg'}"
            try:
                shutil.copyfile(LIBRARY / pic["file"], d / name)
            except Exception:
                return
            s.pile_files[fkey] = name
            try:
                with open(s.dir / "pile.jsonl", "a", encoding="utf-8") as f:
                    f.write(json.dumps({"t": now(), "label": label, "file": name, **{x: pic.get(x, "") for x in
                                        ("title", "creator", "license", "source")}}, ensure_ascii=False) + "\n")
            except Exception:
                pass
        await tell_streamer({"pile": {"url": f"/pic/{s.id}/{s.pile_files[fkey]}", "label": label, "count": n,
                                      "kind": entry["kind"], "big": big, "video": s.pile_files[fkey].endswith(".mp4"),
                                      "clip": s.pile_files[fkey].endswith(".svg"),
                                      "credit": f"{pic.get('creator') or 'unknown'}, {pic.get('license') or 'see source'}"}})


async def library_filler():
    """When nobody is streaming, quietly fetch pictures for the word list, most common words first."""
    await asyncio.sleep(30)
    todo = [w for w in dict.fromkeys(v for v in WORDS.values())]
    clip_on = CFG.get("clipart", True)

    def ready(w):
        c = LIB.get(f"clip:{w}") if clip_on else None
        return (c is not None and (c.get("pics") or f"thing:{w}" in LIB)) or (not clip_on and f"thing:{w}" in LIB)
    done_before = sum(1 for w, _ in todo if ready(w))
    if done_before < len(todo):
        print(f"Picture library: {done_before} of {len(todo)} words ready - filling the rest while nobody is live.")
    reported = done_before
    for word, search in todo:
        if ready(word):
            continue
        while current is not None:                     # live: leave the internet to the run
            await asyncio.sleep(30)
        if clip_on and f"clip:{word}" not in LIB:
            await run_in_threadpool(lib_lookup, "clip", word, search)
            await asyncio.sleep(0.5)
        c = LIB.get(f"clip:{word}") if clip_on else None
        if not (c and c.get("pics")) and f"thing:{word}" not in LIB:   # no clipart: a photo instead
            while wiki_paused() > 0:
                await asyncio.sleep(5)
            await run_in_threadpool(lib_lookup, "thing", word, search)
            await asyncio.sleep(3.0)
        n = sum(1 for w, _ in todo if ready(w))
        if n - reported >= 200:
            reported = n
            clips = sum(1 for w, _ in todo if (LIB.get(f"clip:{w}") or {}).get("pics"))
            print(f"Picture library: {n} of {len(todo)} words ready ({clips} as clipart).")
    clips = sum(1 for w, _ in todo if (LIB.get(f"clip:{w}") or {}).get("pics"))
    print(f"Picture library complete: {clips} of {len(todo)} words have clipart, the rest use photos.")
    lib_save(force=True)


# ---------------------------------------------------------------- school sounds (the silence flashback)
# Real recordings from Freesound, only ever used if the page says Creative Commons 0 (free for any use).
SCHOOL_SOUNDS = [("bell", 217486), ("class", 258094), ("class", 417041), ("crowd", 432331), ("hall", 706989),
                 ("hall", 401992), ("play", 82368), ("play", 252684), ("play", 96348), ("chalk", 153143),
                 ("chalk", 233049), ("whistle", 90743), ("kids", 217491)]
SOUNDS = DATA / "school-sounds"
SOUNDS.mkdir(parents=True, exist_ok=True)


def sounds_index():
    try:
        return json.loads((SOUNDS / "index.json").read_text(encoding="utf-8"))
    except Exception:
        return {}


def fetch_school_sounds():
    idx, changed = sounds_index(), False
    for role, sid in SCHOOL_SOUNDS:
        key = str(sid)
        if key in idx and (idx[key].get("skip") or (SOUNDS / f"{sid}.mp3").exists()):
            continue
        try:
            page, _ = http_get(f"https://freesound.org/s/{sid}/", timeout=20, limit=3_000_000)
            html = page.decode("utf-8", "replace")
            if "/licenses/zero/" not in html and "Creative Commons 0" not in html:
                idx[key] = {"role": role, "skip": "not CC0"}
                changed = True
                print(f"== school sound {sid}: skipped (not Creative Commons 0)")
                continue
            m = re.search(r"https://cdn\.freesound\.org/previews/\d+/\d+_\d+-[lh]q\.mp3", html)
            if not m:
                continue
            audio = None
            for url in (re.sub(r"-[lh]q\.mp3$", "-hq.mp3", m.group(0)), m.group(0)):
                try:
                    audio, _ = http_get(url, timeout=60, limit=20_000_000)
                    if len(audio) > 5000:
                        break
                except Exception:
                    audio = None
            if not audio:
                continue
            (SOUNDS / f"{sid}.mp3").write_bytes(audio)
            title = re.search(r"<title>(.*?)</title>", html, re.S)
            idx[key] = {"role": role, "title": strip_html(title.group(1) if title else "")[:80],
                        "source": f"https://freesound.org/s/{sid}/", "license": "CC0"}
            changed = True
            print(f"== school sound {sid} ({role}): downloaded")
        except Exception as e:
            print(f"!! school sound {sid} couldn't be downloaded: {e}")
    if changed:
        (SOUNDS / "index.json").write_text(json.dumps(idx, indent=1), encoding="utf-8")


@app.get("/sounds")
async def sounds_list():
    idx = sounds_index()
    return [{"role": v["role"], "url": f"/sound/{k}.mp3"} for k, v in idx.items()
            if not v.get("skip") and (SOUNDS / f"{k}.mp3").exists()]


@app.get("/sound/{name}")
async def sound_file(name: str):
    if not re.match(r"^\d{2,9}\.mp3$", name) or not (SOUNDS / name).exists():
        return Response(status_code=404)
    return FileResponse(SOUNDS / name, media_type="audio/mpeg", headers={"Cache-Control": "public, max-age=86400"})


# ---------------------------------------------------------------- Topics mode: pictures and voice clips for topics
def topic_candidates(text):
    """Things a spoken topic could be pictured as, best first: names/places, everyday things, then a search."""
    found = mentions(text)
    names = [m for m in found if m[0] == "name"]
    things = [m for m in found if m[0] == "thing"]
    whole = re.sub(r"[^\w' -]", "", text).strip()
    out = names + things
    if whole:
        out.append(("thing", whole.lower(), "?" + whole))        # whole phrase: clipart, then a Wikipedia search
    seen, uniq = set(), []
    for c in out:
        if (c[0], c[1]) not in seen:
            seen.add((c[0], c[1]))
            uniq.append(c)
    return uniq[:8]


def session_pic(s, pic, label):
    """Copy a library picture into the run's folder; returns its URL."""
    files = getattr(s, "pile_files", None)
    if files is None:
        s.pile_counts, s.pile_files, s.pile_queue, s.pile_urgent = {}, {}, asyncio.Queue(), []
        files = s.pile_files
    fkey = ("topic", pic["file"])
    if fkey not in files:
        d = s.dir / "pics"
        d.mkdir(exist_ok=True)
        ext = "svg" if pic["file"].endswith(".svg") else "jpg"
        name = f"p{len(files) + 1:05d}.{ext}"
        shutil.copyfile(LIBRARY / pic["file"], d / name)
        files[fkey] = name
        try:
            with open(s.dir / "pile.jsonl", "a", encoding="utf-8") as f:
                f.write(json.dumps({"t": now(), "label": label, "file": name, **{x: pic.get(x, "") for x in
                                    ("title", "creator", "license", "source")}}, ensure_ascii=False) + "\n")
        except Exception:
            pass
    return f"/pic/{s.id}/{files[fkey]}"


def streamer_session(request):
    s = current
    tok = request.headers.get("x-session-token", "")
    return s if s and secrets.compare_digest(tok, s.token) else None


@app.post("/topicpic")
async def topicpic(request: Request):
    """A picture for a spoken topic. 'n' skips that many candidates (R = try another picture)."""
    s = streamer_session(request)
    if not s:
        return JSONResponse({"error": "not the live streamer"}, status_code=403)
    data = await request.json()
    text, n = str(data.get("text", ""))[:200], int(data.get("n") or 0)
    cands = topic_candidates(text)
    tried = 0
    for kind, label, search in cands:
        tries = [("clip", label, search.lstrip("?"))] if kind == "thing" else []
        tries.append((kind, label, search))
        entry = None
        for k, l, q in tries:
            entry = await run_in_threadpool(lib_lookup, k, l, q)
            if entry:
                break
        if not entry:
            continue
        for pic in entry["pics"][:3]:                 # places can offer a few different photos
            if tried < n:
                tried += 1
                continue
            url = await run_in_threadpool(session_pic, s, pic, label)
            return {"url": url, "label": label, "clip": pic["file"].endswith(".svg"),
                    "credit": f"{pic.get('creator') or 'unknown'}, {pic.get('license') or 'see source'}"}
    return {"none": True}


@app.post("/clip")
async def save_clip(request: Request):
    """A clip of the streamer's voice (a topic name, or the last words on a topic), kept with the run."""
    s = streamer_session(request)
    if not s:
        return JSONResponse({"error": "not the live streamer"}, status_code=403)
    body = await request.body()
    if not body or len(body) > 8_000_000 or body[:4] != b"RIFF":
        return JSONResponse({"error": "not a clip"}, status_code=400)
    d = s.dir / "clips"
    d.mkdir(exist_ok=True)
    name = f"{len(list(d.glob('*.wav'))) + 1:05d}.wav"
    (d / name).write_bytes(body)
    out = {"url": f"/clip/{s.id}/{name}"}
    if request.query_params.get("name") and captions_ok:      # name it: Whisper on just this clip, carefully
        jobs = STAGE / "jobs"
        jobs.mkdir(exist_ok=True)
        job = jobs / f"{s.id}_{name}"
        job.write_bytes(body)
        txt = job.with_suffix(".txt")
        for _ in range(60):                                   # up to ~12 seconds
            if txt.exists():
                text = txt.read_text(encoding="utf-8").strip()
                try:
                    txt.unlink()
                except Exception:
                    pass
                out["text"] = re.sub(r"[.!?,]+$", "", text).strip()
                print(f"== topic heard as: {out['text']!r}")
                break
            await asyncio.sleep(0.2)
    return out


@app.get("/clip/{sid}/{name}")
async def get_clip(sid: str, name: str):
    if not ID_RE.match(sid) or not re.match(r"^\d{5}\.wav$", name):
        return Response(status_code=404)
    if not ((current and current.id == sid) or sid in past_ids()):
        return Response(status_code=404)
    path = SESSIONS / sid / "clips" / name
    if not path.exists():
        return Response(status_code=404)
    return FileResponse(path, media_type="audio/wav", headers={"Cache-Control": "public, max-age=86400"})


@app.post("/topics")
async def save_topics(request: Request):
    """The streamer's topics and subtopics (names, pictures, clips, time spent), for the book and past page."""
    s = streamer_session(request)
    if not s:
        return JSONResponse({"error": "not the live streamer"}, status_code=403)
    body = await request.body()
    if len(body) < 2_000_000:
        try:
            json.loads(body)
            (s.dir / "topics.json").write_bytes(body)
        except Exception:
            return JSONResponse({"error": "bad"}, status_code=400)
    return {"ok": True}


@app.get("/topics/{sid}")
async def get_topics(sid: str):
    if not ID_RE.match(sid) or not ((current and current.id == sid) or sid in past_ids()):
        return Response(status_code=404)
    path = SESSIONS / sid / "topics.json"
    return FileResponse(path, media_type="application/json") if path.exists() else JSONResponse([])


@app.post("/mention")
async def mention(request: Request):
    """Captions made in the streamer's browser (when the stage isn't captioning) come here for pictures."""
    s = current
    tok = request.headers.get("x-session-token", "")
    if not s or not secrets.compare_digest(tok, s.token):
        return JSONResponse({"error": "not the live streamer"}, status_code=403)
    data = await request.json()
    await pictures_from_text(s, str(data.get("text", ""))[:600])
    return {"ok": True}


@app.get("/pic/{sid}/{name}")
async def pic(sid: str, name: str):
    if not ID_RE.match(sid) or not re.match(r"^((\d{4}|cover_\d{2}|p\d{5})\.jpg|p\d{5}\.svg|g\d{5}\.mp4)$", name):
        return Response(status_code=404)
    if not ((current and current.id == sid) or sid in past_ids()):
        return Response(status_code=404)
    path = SESSIONS / sid / "pics" / name
    if not path.exists():
        return Response(status_code=404)
    return FileResponse(path, media_type="video/mp4" if name.endswith(".mp4") else "image/svg+xml" if name.endswith(".svg") else "image/jpeg",
                        headers={"Cache-Control": "public, max-age=86400"})


def hour_text(s, hour):
    lo, hi = s.started + hour * HOUR, s.started + (hour + 1) * HOUR
    lines = []
    try:
        for l in (s.dir / "transcript.jsonl").read_text(encoding="utf-8").splitlines():
            e = json.loads(l)
            if e["type"] == "caption" and lo <= e["t"] < hi:
                lines.append(e["text"])
    except Exception:
        pass
    return " ".join(lines)


def export_hour(sid, started, hour):
    """Save one finished hour of a run as its own MP4 (hours/hour_01.mp4 ...), copied from the pieces, no re-encoding.
    Hour N holds the pieces that finished between N-1 and N hours after the start."""
    d = SESSIONS / sid
    lo, hi = started + (hour - 1) * HOUR, started + hour * HOUR
    segs = [p for p in sorted(d.glob("seg_*.ts")) if lo < p.stat().st_mtime <= hi]   # each piece in exactly one hour
    if not segs:
        return
    out_dir = d / "hours"
    out_dir.mkdir(exist_ok=True)
    out, tmp, lst = out_dir / f"hour_{hour:02d}.mp4", out_dir / f"hour_{hour:02d}.tmp.mp4", out_dir / f"hour_{hour:02d}.txt"
    if out.exists():
        return
    lst.write_text("".join(f"file '{p.as_posix()}'\n" for p in segs), encoding="utf-8")
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    with export_lock:
        r = subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0",
                            "-i", str(lst), "-c", "copy", "-bsf:a", "aac_adtstoasc", "-movflags", "+faststart", str(tmp)],
                           capture_output=True, creationflags=flags)
    try:
        lst.unlink()
    except Exception:
        pass
    if r.returncode == 0 and tmp.exists() and tmp.stat().st_size > sum(p.stat().st_size for p in segs) * 0.8:
        tmp.replace(out)
        print(f"== hour {hour} saved: {out} ({out.stat().st_size / 1e9:.2f} GB)")
    else:
        print(f"!! hour {hour} MP4 failed: {r.stderr.decode('utf-8', 'replace')[-200:]}")
        try:
            tmp.unlink()
        except Exception:
            pass


async def chapter_watcher():
    """When an hour of the run finishes: save it as an MP4, give it a title and a cover picture."""
    while True:
        await asyncio.sleep(20)
        s = current
        if not s:
            continue
        done = int((s.last_data - s.started) // HOUR)
        while getattr(s, "chapters_done", 0) < done and current is s:
            hour = getattr(s, "chapters_done", 0)
            s.chapters_done = hour + 1
            asyncio.create_task(run_in_threadpool(export_hour, s.id, s.started, hour + 1))
            text = await run_in_threadpool(hour_text, s, hour)
            title = ""
            if text.strip():
                title = await run_in_threadpool(ai_short,
                    "Give a short, evocative chapter title (2 to 4 words) for this hour of someone thinking out loud. "
                    f'Only the title.\nText: "{text[-2500:]}"', 12)
            title = title or "untitled"
            cover = None
            q = await run_in_threadpool(picture_query, text) if text.strip() else ""
            pic = await run_in_threadpool(find_picture, q) if q else None
            if pic and current is s:
                cover = save_picture(s, pic, f"cover_{hour + 1:02d}.jpg")
            chapter = {"hour": hour + 1, "title": title, "cover": cover}
            s.chapters = getattr(s, "chapters", []) + [chapter]
            try:
                (s.dir / "chapters.json").write_text(json.dumps(s.chapters), encoding="utf-8")
            except Exception:
                pass
            add_feed_event(s, "chapter", f"Hour {hour + 1}: {title}")
            await tell_streamer({"chapter": chapter})




@app.get("/health")
async def health():
    return {"ok": True}


@app.get("/status")
async def status():
    return status_dict()


# ---------- ingest (the streamer's browser)

@app.websocket("/ingest")
async def ingest(ws: WebSocket):
    global current
    await ws.accept()
    s = None
    try:
        hello = json.loads(await asyncio.wait_for(ws.receive_text(), timeout=20))
        name = re.sub(r"[^\w .'-]", "", str(hello.get("name", "")))[:32].strip()
        if not hello.get("agree") or not name:
            await ws.send_json({"ok": False, "error": "You need a name and to agree to the rules."})
            return await ws.close()
        async with lock:
            c = current
            if c and hello.get("resume") and secrets.compare_digest(str(hello["resume"]), c.token) \
                    and not c.ws_connected:
                s = c                                   # reconnecting within the grace period
                s.state = "live"
            elif c:
                await ws.send_json({"ok": False, "busy": True,
                                    "error": f"{c.name} is live right now. Only one person at a time."})
                return await ws.close()
            elif hello.get("resume"):
                await ws.send_json({"ok": False, "expired": True,
                                    "error": "Your run ended (offline for too long). You can start a new run."})
                return await ws.close()
            else:
                free_gb = shutil.disk_usage(DATA).free / 1e9
                if free_gb < CFG["min_free_gb"]:
                    await ws.send_json({"ok": False, "error": "The stage is out of storage space."})
                    return await ws.close()
                s = current = Session(name)
                reset_feed(s)
                publish_async(warm_up_ai)
            s.ws_connected = True
            s.ws = ws
            s.start_ffmpeg()
        await ws.send_json({"ok": True, "token": s.token, "session_id": s.id,
                            "started": s.started, "target": TARGET_SECONDS, "server_captions": captions_ok})
        broadcast({"id": 0, "t": now(), "type": "session", "text": json.dumps(status_dict())}, keep=False)
        print(f"== {s.name} is live ({s.id}).")

        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if msg.get("bytes"):
                await run_in_threadpool(s.write, msg["bytes"])
            elif msg.get("text"):
                if json.loads(msg["text"]).get("type") == "stop":
                    s.ws_connected = False
                    await run_in_threadpool(s.stop_ffmpeg)
                    await end_session(reason="streamer stopped")
                    s = None
                    break
    except (WebSocketDisconnect, asyncio.TimeoutError, json.JSONDecodeError):
        pass
    except Exception as e:
        print("!! ingest error:", e)
    finally:
        if s is not None and s.ws is ws:
            s.ws = None
        if s is not None and current is s:
            s.ws_connected = False
            await run_in_threadpool(s.stop_ffmpeg)
            s.state = "grace"
            s.grace_until = now() + GRACE_SECONDS
            broadcast({"id": 0, "t": now(), "type": "session", "text": json.dumps(status_dict())}, keep=False)
            print(f"== {s.name} dropped - waiting {GRACE_SECONDS}s for reconnect.")


# ---------- live + recorded video

def parse_playlist(text):
    header, entries, pending, target = [], [], [], 4
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("#EXT-X-TARGETDURATION"):
            target = line.split(":", 1)[1]
        elif line.startswith("#EXTINF") or line == "#EXT-X-DISCONTINUITY":
            pending.append(line)
        elif not line.startswith("#"):
            entries.append((pending, line))
            pending = []
    return target, entries


def live_playlist(s: Session, window=8):
    path = s.dir / "index.m3u8"
    if not path.exists():
        return None
    target, entries = parse_playlist(path.read_text(encoding="utf-8", errors="replace"))
    if not entries:
        return None
    start = max(0, len(entries) - window)
    disc_before = sum(1 for tags, _ in entries[:start] if "#EXT-X-DISCONTINUITY" in tags)
    out = ["#EXTM3U", "#EXT-X-VERSION:6", f"#EXT-X-TARGETDURATION:{target}",
           f"#EXT-X-MEDIA-SEQUENCE:{start}", f"#EXT-X-DISCONTINUITY-SEQUENCE:{disc_before}",
           "#EXT-X-INDEPENDENT-SEGMENTS"]
    for tags, uri in entries[start:]:
        out.extend(tags)
        out.append(uri)
    return "\n".join(out) + "\n"


NO_CACHE = {"Cache-Control": "no-cache"}


@app.get("/live/index.m3u8")
async def live_index():
    s = current
    text = live_playlist(s) if s else None
    if not text:
        return Response("offline", status_code=404, headers=NO_CACHE)
    return Response(text, media_type="application/vnd.apple.mpegurl", headers=NO_CACHE)


@app.get("/live/{name}")
async def live_segment(name: str):
    s = current
    if not s or not SEG_RE.match(name) or not (s.dir / name).exists():
        return Response(status_code=404)
    return FileResponse(s.dir / name, media_type="video/mp2t",
                        headers={"Cache-Control": "public, max-age=3600"})


def past_ids():
    return {m["id"] for m in load_past()}


@app.get("/vod/{sid}.mp4")
async def vod_mp4(sid: str, download: int = 0):
    if not ID_RE.match(sid) or sid not in past_ids():
        return Response(status_code=404)
    path = SESSIONS / sid / "run.mp4"
    if not path.exists():
        return Response(status_code=404)
    headers = {"Cache-Control": "public, max-age=86400"}
    if download:
        headers["Content-Disposition"] = f'attachment; filename="LiveChallenge-{sid}.mp4"'
    return FileResponse(path, media_type="video/mp4", headers=headers)


@app.get("/vod/{sid}/hour/{n}.mp4")
async def vod_hour(sid: str, n: int, download: int = 0):
    """One hour of a kept run as its own MP4."""
    if not ID_RE.match(sid) or sid not in past_ids() or not 1 <= n <= 48:
        return Response(status_code=404)
    path = SESSIONS / sid / "hours" / f"hour_{n:02d}.mp4"
    if not path.exists():
        return Response(status_code=404)
    headers = {"Cache-Control": "public, max-age=86400"}
    if download:
        headers["Content-Disposition"] = f'attachment; filename="LiveChallenge-{sid}-hour{n:02d}.mp4"'
    return FileResponse(path, media_type="video/mp4", headers=headers)


@app.get("/vod/{sid}/index.m3u8")
async def vod_index(sid: str):
    if not ID_RE.match(sid) or sid not in past_ids():
        return Response(status_code=404)
    path = SESSIONS / sid / "index.m3u8"
    if not path.exists():
        return Response(status_code=404)
    text = path.read_text(encoding="utf-8", errors="replace")
    if "#EXT-X-ENDLIST" not in text:
        text = text.rstrip() + "\n#EXT-X-ENDLIST\n"
    text = text.replace("#EXT-X-PLAYLIST-TYPE:EVENT", "#EXT-X-PLAYLIST-TYPE:VOD")
    return Response(text, media_type="application/vnd.apple.mpegurl",
                    headers={"Cache-Control": "public, max-age=3600"})


@app.get("/vod/{sid}/{name}")
async def vod_segment(sid: str, name: str):
    if not ID_RE.match(sid) or not SEG_RE.match(name) or sid not in past_ids():
        return Response(status_code=404)
    path = SESSIONS / sid / name
    if not path.exists():
        return Response(status_code=404)
    return FileResponse(path, media_type="video/mp2t", headers={"Cache-Control": "public, max-age=86400"})


@app.get("/past")
async def past():
    return load_past()


# ---------- live transcript feed

FEED_TYPES = {"caption", "question", "ghost", "marker", "status", "chapter", "image", "topic"}
feed_history = deque(maxlen=400)
feed_seq = 0
subscribers = set()


def reset_feed(s: Session):
    global feed_seq
    feed_history.clear()
    feed_seq = 0


def broadcast(event, keep=True):
    if keep:
        feed_history.append(event)
    for q in list(subscribers):
        try:
            q.put_nowait(event)
        except asyncio.QueueFull:
            pass


@app.post("/feed")
async def feed_post(request: Request):
    global feed_seq
    s = current
    tok = request.headers.get("x-session-token", "")
    if not s or not secrets.compare_digest(tok, s.token):
        return JSONResponse({"error": "not the live streamer"}, status_code=403)
    try:
        data = await request.json()
    except Exception:
        return JSONResponse({"error": "bad json"}, status_code=400)
    kind, text = str(data.get("type", "")), str(data.get("text", "")).strip()[:600]
    if kind not in FEED_TYPES or not text:
        return JSONResponse({"error": "bad event"}, status_code=400)
    if kind == "question":
        s.last_question, s.last_question_at = text, now()
    if kind == "topic":                                   # browser captions spotted "Topic, ..." on the streamer's side
        set_topic(s, "" if text == "(end of topic)" else text[:60], from_streamer=True)
        return {"ok": True}
    if kind == "caption":
        remember_line(s, text)
    add_feed_event(s, kind, text)
    return {"ok": True}


def add_feed_event(s, kind, text):
    global feed_seq
    feed_seq += 1
    event = {"id": feed_seq, "t": now(), "type": kind, "text": text}
    broadcast(event)
    try:
        with open(s.dir / "transcript.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps(event, ensure_ascii=False) + "\n")
    except Exception as e:
        print("!! transcript write failed:", e)


@app.post("/ask")
async def ask(request: Request):
    s = current
    tok = request.headers.get("x-session-token", "")
    if not s or not secrets.compare_digest(tok, s.token):
        return JSONResponse({"error": "not the live streamer"}, status_code=403)
    if not ai_ok:
        return {"fallback": True, "reason": "ai offline"}
    if strain["until"] > now():
        return {"fallback": True, "reason": "captions busy", "wait": int(strain["until"] - now())}
    if ai_busy.locked():
        return {"fallback": True, "reason": "busy"}
    try:
        data = await request.json()
    except Exception:
        data = {}
    async with ai_busy:
        try:
            def num(k):
                try:
                    return float(data.get(k) or 0)
                except (TypeError, ValueError):
                    return 0.0
            c = interview_context(s, num("silent_for"), int(num("long_silences")))
            spicy = data.get("style") == "spicy"
            move = choose_move(c, getattr(s, "last_move", ""), spicy)
            q = await run_in_threadpool(ask_ai, move, c, str(data.get("last_question", "")) or s.last_question,
                                        spicy, str(data.get("passed", ""))[:200])
            s.last_move = move
            print(f"== question ({move}): {q}")
        except Exception as e:
            print("!! AI question failed:", e)
            return {"fallback": True, "reason": "error"}
    return {"question": q, "move": move} if q else {"fallback": True, "reason": "empty"}


@app.post("/tts")
async def tts(request: Request):
    s = current
    tok = request.headers.get("x-session-token", "")
    if not s or not secrets.compare_digest(tok, s.token):
        return JSONResponse({"error": "not the live streamer"}, status_code=403)
    try:
        text = str((await request.json()).get("text", ""))
    except Exception:
        return JSONResponse({"error": "bad json"}, status_code=400)
    wav = await run_in_threadpool(synth_wav, text)
    if not wav:
        return JSONResponse({"error": "no voice available"}, status_code=503)
    return Response(wav, media_type="audio/wav")


def sse(event):
    data = f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
    return (f"id: {event['id']}\n" + data) if event.get("id") else data


def viewers_event():
    return {"id": 0, "t": now(), "type": "viewers", "text": str(len(subscribers))}


@app.get("/transcript")
async def live_transcript():
    """Everything said so far in the current run (for the watch page's pages)."""
    s = current
    if not s:
        return []
    try:
        lines = (s.dir / "transcript.jsonl").read_text(encoding="utf-8").splitlines()
    except Exception:
        return []
    out = []
    for l in lines:
        try:
            e = json.loads(l)
            if e.get("type") in ("caption", "question", "topic", "chapter", "marker"):
                out.append({"t": e["t"], "type": e["type"], "text": e["text"]})
        except Exception:
            pass
    return {"session_id": s.id, "started": s.started, "events": out}


@app.get("/feed/events")
async def feed_events(request: Request):
    try:
        last_id = int(request.headers.get("last-event-id") or 0)
    except ValueError:
        last_id = 0

    async def gen():
        q = asyncio.Queue(maxsize=200)
        subscribers.add(q)
        broadcast(viewers_event(), keep=False)
        try:
            yield "retry: 3000\n\n"
            yield sse({"id": 0, "t": now(), "type": "session", "text": json.dumps(status_dict())})
            backlog = [e for e in feed_history if e["id"] > last_id] if last_id else list(feed_history)[-60:]
            for e in backlog:
                yield sse(e)
            while True:
                try:
                    yield sse(await asyncio.wait_for(q.get(), timeout=15))
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            subscribers.discard(q)
            broadcast(viewers_event(), keep=False)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ---------- admin (needs the key in admin-key.txt)

def is_admin(request: Request):
    return secrets.compare_digest(request.headers.get("x-admin-key", ""), ADMIN_KEY)


@app.get("/admin/info")
async def admin_info(request: Request):
    if not is_admin(request):
        return JSONResponse({"error": "wrong key"}, status_code=403)
    du = shutil.disk_usage(DATA)
    return {"status": status_dict(), "past": load_past(),
            "free_gb": round(du.free / 1e9, 1), "github": bool(GITHUB_TOKEN)}


@app.post("/admin/kill")
async def admin_kill(request: Request):
    if not is_admin(request):
        return JSONResponse({"error": "wrong key"}, status_code=403)
    if not current:
        return {"ok": True, "note": "nobody is live"}
    await end_session(force_delete=True, reason="ended by admin")
    return {"ok": True}


@app.post("/admin/p2p")
async def admin_p2p(request: Request):
    if not is_admin(request):
        return JSONResponse({"error": "wrong key"}, status_code=403)
    try:
        on = bool((await request.json()).get("on"))
    except Exception:
        return JSONResponse({"error": "bad json"}, status_code=400)
    SETTINGS["p2p"] = on
    SETTINGS_FILE.write_text(json.dumps(SETTINGS), encoding="utf-8")
    broadcast({"id": 0, "t": now(), "type": "session", "text": json.dumps(status_dict())}, keep=False)
    print(f"== Viewer sharing (P2P) switched {'ON' if on else 'OFF'}.")
    return {"ok": True, "p2p": on}


@app.post("/admin/delete/{sid}")
async def admin_delete(sid: str, request: Request):
    if not is_admin(request):
        return JSONResponse({"error": "wrong key"}, status_code=403)
    if not ID_RE.match(sid):
        return JSONResponse({"error": "bad id"}, status_code=400)
    items = load_past()
    if sid not in {m["id"] for m in items}:
        return JSONResponse({"error": "not found"}, status_code=404)
    save_past([m for m in items if m["id"] != sid])
    await run_in_threadpool(remove_dir, SESSIONS / sid)

    def unpublish():
        publish_past()
        gh_delete(f"transcripts/{sid}.jsonl", f"LiveChallenge: remove {sid}")
    publish_async(unpublish)
    return {"ok": True}


# ---------------------------------------------------------------- tunnel + launcher

PUBLIC_URL = None
children = []


def publish_live_config(src):
    body = {"src": src, "updated": iso(now())}
    if gh_put("live-config.json", json.dumps(body, indent=2).encode(), "LiveChallenge: stage address"):
        print("   (site updated with the new stage address - give GitHub a minute)")


def on_tunnel_line(line):
    global PUBLIC_URL
    m = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", line)
    if m and not PUBLIC_URL:
        PUBLIC_URL = m.group(0)
        print("\n" + "=" * 70)
        print(f"  STAGE ONLINE: {PUBLIC_URL}")
        print(f"  Watch:   {CFG['site_url']}/live.html")
        print(f"  Go live: {CFG['site_url']}/golive.html")
        print(f"  Admin:   {CFG['site_url']}/admin.html   (key in admin-key.txt)")
        if not GITHUB_TOKEN:
            print(f"  No github-token.txt - the site won't find the stage by itself.")
            print(f"  Use this link instead: {CFG['site_url']}/live.html?src={PUBLIC_URL}")
        print("=" * 70 + "\n")
        publish_async(publish_live_config, PUBLIC_URL)


def start_tunnel():
    exe = STAGE / "cloudflared.exe"
    if not exe.exists():
        exe = shutil.which("cloudflared")
        if not exe:
            print("!! cloudflared.exe not found - the stage is only reachable on this laptop.")
            return
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    try:
        p = subprocess.Popen([str(exe), "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{PORT}"],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, creationflags=flags)
    except OSError as e:
        print("!! Could not start cloudflared:", e)
        return
    children.append(p)

    def pump():
        for raw in iter(p.stdout.readline, b""):
            line = raw.decode("utf-8", "replace").rstrip()
            on_tunnel_line(line)
            if " ERR " in line:
                print("[tunnel]", line)
    threading.Thread(target=pump, daemon=True).start()


def shutdown():
    if current:
        finalize_blocking(current)
    if PUBLIC_URL and GITHUB_TOKEN:
        gh_put("live-config.json", json.dumps({"src": None, "updated": iso(now())}).encode(),
               "LiveChallenge: stage offline")
    for p in children:
        try:
            p.terminate()
        except Exception:
            pass


def port_in_use(port):
    """True if something is actually answering on the port (another stage)."""
    import socket
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1):
            return True
    except OSError:
        return False


def main():
    import uvicorn
    if port_in_use(PORT):
        print("\nThe stage is ALREADY RUNNING in another window (check the taskbar for a minimised one).")
        print("Only one copy can run at a time - you can close this window.\n")
        while True:            # wait here instead of restarting over and over
            time.sleep(3600)
    print(f"LiveChallenge stage - recordings in {DATA}")
    print(f"Keep rule: {TARGET_SECONDS/3600:g} h   Reconnect grace: {GRACE_SECONDS}s   ffmpeg: {FFMPEG}")
    recover_unfinished()
    start_ollama_if_needed()
    start_transcriber()
    if "--no-tunnel" not in sys.argv:
        start_tunnel()
    try:
        uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning", ws_max_size=8 * 1024 * 1024)
    finally:
        shutdown()


if __name__ == "__main__":
    main()
