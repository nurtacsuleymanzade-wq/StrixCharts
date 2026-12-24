"""Public deployment mode (STRIX_PUBLIC=1): the same app, hardened for a server on the internet.

Only switched on by the environment variable; started locally with Start.bat / start.sh nothing changes.

- CORS: only the origins in STRIX_ALLOWED_ORIGINS (comma separated) may call the API from a browser.
- Browser WebSockets: refused unless the Origin header is one of those origins.
- Turned off (404): /api/local/* (reads folders on the server's disk, writes settings),
  PUT /api/drawings (one shared file per symbol: visitors could overwrite or wipe each other's drawings;
  reading stays on) and /api/test/*.
- Kept but bounded: the Telegram proxy /api/telegram. The browser cannot call api.telegram.org directly
  with JSON (Telegram answers the CORS preflight with 501), so alerts need it. Limits: token must look like
  a bot token, chat id like a number or @channel, message at most 4096 characters, at most 20 messages per
  minute per visitor and 120 per minute in total. Nothing is logged or stored.
- Bounded: request bodies over 256 KB are refused; client error reports are cut short and the log stops
  growing at 5 MB; at most 2000 finished jobs are remembered; ranges may not start before 2019-09-01 or
  end after today (UTC).
- Disk cap: STRIX_DATA_MAX_MB (default 3000). Every 10 minutes the oldest cached days are deleted until the
  data folder is under the cap; a day is downloaded again when someone asks for it.
- /api/health no longer tells the server's folder.
"""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import time
from datetime import date, datetime, timezone

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

PUBLIC = os.environ.get("STRIX_PUBLIC") == "1"
ALLOWED_ORIGINS = [o.strip().rstrip("/") for o in os.environ.get(
    "STRIX_ALLOWED_ORIGINS", "https://nurtacsuleymanzade-wq.github.io").split(",") if o.strip()]
DATA_MAX_BYTES = int(float(os.environ.get("STRIX_DATA_MAX_MB", "3000")) * 1_000_000)
MAX_BODY = 256_000
CLIENT_LOG_MAX = 5_000_000
FIRST_DAY = date(2019, 9, 1)


def install(app, jobs: dict) -> None:
    if not PUBLIC:
        return
    from fastapi.middleware.cors import CORSMiddleware
    from .config import DATA_DIR

    @app.middleware("http")
    async def guard(request: Request, call_next):
        path, method = request.url.path, request.method
        if path.startswith("/api/local") or path.startswith("/api/test/") or \
                (path == "/api/drawings" and method == "PUT"):
            return JSONResponse({"detail": "Not available on the public server"}, status_code=404)
        if path == "/api/telegram" and method == "POST" and not telegram_allowed(request):
            return JSONResponse({"detail": "Too many Telegram messages, wait a minute"}, status_code=429)
        if method in ("POST", "PUT", "PATCH"):
            length = request.headers.get("content-length")
            if length is None:
                return JSONResponse({"detail": "Length required"}, status_code=411)
            if length is not None and (not length.isdigit() or int(length) > MAX_BODY):
                return JSONResponse({"detail": "Request too large"}, status_code=413)
        response = await call_next(request)
        if len(jobs) > 2000:
            for k in [k for k, j in list(jobs.items()) if j.get("state") != "running"][:len(jobs) - 1000]:
                jobs.pop(k, None)
        return response

    # added last = runs first, so CORS headers are also on the refusals above
    app.add_middleware(CORSMiddleware, allow_origins=ALLOWED_ORIGINS, allow_methods=["GET", "POST"],
                       allow_headers=["Content-Type"], max_age=600)

    @app.on_event("startup")
    async def _start_cleanup():
        asyncio.create_task(_cleanup_loop(DATA_DIR))


import re
import threading
from collections import deque

_tg_lock = threading.Lock()
_tg_all: deque = deque()
_tg_by_ip: dict[str, deque] = {}


def telegram_allowed(request: Request) -> bool:
    ip = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (request.client.host if request.client else "?")
    now = time.monotonic()
    with _tg_lock:
        q = _tg_by_ip.setdefault(ip, deque())
        for d in (q, _tg_all):
            while d and now - d[0] > 60:
                d.popleft()
        if len(q) >= 20 or len(_tg_all) >= 120:
            return False
        q.append(now)
        _tg_all.append(now)
        if len(_tg_by_ip) > 5000:
            for k in [k for k, v in _tg_by_ip.items() if not v]:
                _tg_by_ip.pop(k, None)
    return True


def check_telegram(req) -> None:
    """Public mode: refuse anything that is not a normal bot token / chat id / short message."""
    if not PUBLIC:
        return
    token = re.sub(r"\s+", "", req.token or "")
    if token.lower().startswith("bot"):
        token = token[3:]
    chat = re.sub(r"\s+", "", req.chat_id or "")
    if not re.fullmatch(r"\d{5,15}:[A-Za-z0-9_-]{30,60}", token):
        raise HTTPException(400, "Bot Token eksik veya hatalı olabilir")
    if not re.fullmatch(r"(-?\d{1,20}|@[A-Za-z0-9_]{4,64})", chat):
        raise HTTPException(400, "Chat ID hatalı")
    if len(req.text or "") > 4096:
        raise HTTPException(400, "Mesaj çok uzun (en fazla 4096 karakter)")


def check_dates(start: date, end: date) -> None:
    if not PUBLIC:
        return
    if start < FIRST_DAY:
        raise HTTPException(400, "Binance USDT-M futures archives start in September 2019")
    if end > datetime.now(timezone.utc).date():
        raise HTTPException(400, "The end date is in the future")


def check_ws_origin(origin: str | None) -> bool:
    return not PUBLIC or (origin or "").rstrip("/") in ALLOWED_ORIGINS


def trim_client_error(e) -> None:
    if PUBLIC:
        e.what, e.message, e.stack, e.view = e.what[:200], e.message[:1000], e.stack[:4000], e.view[:2000]


def client_log_full(path) -> bool:
    try:
        return PUBLIC and path.exists() and path.stat().st_size > CLIENT_LOG_MAX
    except OSError:
        return False


def health_extra(root) -> dict:
    return {} if PUBLIC else {"root": str(root)}


def _folder_size(p) -> int:
    total = 0
    for root, _dirs, files in os.walk(p):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def enforce_disk_cap(data_dir) -> tuple[int, int]:
    """Delete oldest cached days (by day name, then last use) until data_dir is under the cap."""
    size = _folder_size(data_dir)
    removed = 0
    days_dir = data_dir / "days"
    if size <= DATA_MAX_BYTES or not days_dir.exists():
        return size, removed
    days = []
    for sym in days_dir.iterdir():
        if sym.is_dir():
            for d in sym.iterdir():
                if d.is_dir():
                    try:
                        days.append((d.name, d.stat().st_mtime, d))
                    except OSError:
                        pass
    for _name, _mt, d in sorted(days):
        if size <= DATA_MAX_BYTES * 0.9:
            break
        # a day still being built lives in data/tmp, not here; skip very recent writes (in use right now)
        try:
            if time.time() - d.stat().st_mtime < 600:
                continue
        except OSError:
            continue
        n = _folder_size(d)
        shutil.rmtree(d, ignore_errors=True)
        size -= n
        removed += 1
    return size, removed


async def _cleanup_loop(data_dir) -> None:
    while True:
        try:
            size, removed = await asyncio.to_thread(enforce_disk_cap, data_dir)
            if removed:
                print(f"[public] disk cap: removed {removed} cached day(s), data now {size / 1e6:.0f} MB", flush=True)
        except Exception as e:  # never take the server down
            print(f"[public] disk cap check failed: {e}", flush=True)
        await asyncio.sleep(600)
