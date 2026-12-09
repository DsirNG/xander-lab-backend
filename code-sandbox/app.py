"""Private Python sandbox service: executes bounded scripts on owner-checked bytes only."""
from __future__ import annotations

import asyncio
import base64
import binascii
import hmac
import json
import os
import shutil
import time
from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

from sandbox_runner import (
    DEFAULT_TIMEOUT_SEC,
    MAX_CODE_CHARS,
    MAX_INPUT_FILE_BYTES,
    MAX_INPUT_FILES,
    SandboxInputFile,
    SandboxRunner,
    SandboxUnavailableError,
    SandboxValidationError,
)

MAX_REQUEST_BYTES = 36 * 1024 * 1024

# Capture service token at import/startup and scrub it from os.environ so child
# diagnostics or accidental env reads never observe the credential in memory maps.
_BOOT_TOKEN = os.environ.pop("CODE_SANDBOX_TOKEN", "")
_MAX_CONCURRENCY = max(1, min(4, int(os.environ.get("SANDBOX_MAX_CONCURRENCY", "2") or "2")))

runner: SandboxRunner | None = None
_slot_queue: asyncio.Queue[int] | None = None


def _ensure_slots() -> asyncio.Queue[int]:
    global _slot_queue
    if _slot_queue is None:
        queue: asyncio.Queue[int] = asyncio.Queue()
        for slot in range(1, _MAX_CONCURRENCY + 1):
            queue.put_nowait(slot)
        _slot_queue = queue
    return _slot_queue


def _resolve_token() -> str:
    # Support unittest patch.dict(os.environ, CODE_SANDBOX_TOKEN=...) while keeping production scrubbed.
    return os.environ.get("CODE_SANDBOX_TOKEN") or _BOOT_TOKEN


def authorize(request: Request) -> None:
    token = _resolve_token()
    header = request.headers.get("authorization", "")
    if not token or not hmac.compare_digest(header, f"Bearer {token}"):
        raise HTTPException(401, "Unauthorized")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global runner
    if runner is None:
        runner = SandboxRunner()
    _ensure_slots()
    yield


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


def _read_proc_cpu_times():
    try:
        with open("/proc/stat", "r", encoding="utf-8") as fh:
            parts = fh.readline().split()
        if parts and parts[0] == "cpu" and len(parts) >= 5:
            nums = [int(x) for x in parts[1:]]
            idle = nums[3] + (nums[4] if len(nums) > 4 else 0)
            return sum(nums), idle
    except OSError:
        pass
    return None


def _collect_host_metrics():
    cores = os.cpu_count() or 1
    load1m = None
    try:
        load1m = round(os.getloadavg()[0], 2)
    except (AttributeError, OSError):
        pass
    cpu_percent = None
    first = _read_proc_cpu_times()
    if first is not None:
        time.sleep(0.06)
        second = _read_proc_cpu_times()
        if second is not None and second[0] > first[0]:
            total_delta = second[0] - first[0]
            idle_delta = second[1] - first[1]
            cpu_percent = round(max(0.0, min(100.0, (1.0 - idle_delta / total_delta) * 100.0)), 1)
    if cpu_percent is None and load1m is not None:
        cpu_percent = round(max(0.0, min(100.0, (load1m / cores) * 100.0)), 1)

    mem_total_mb = mem_used_mb = mem_percent = None
    try:
        meminfo = {}
        with open("/proc/meminfo", "r", encoding="utf-8") as fh:
            for line in fh:
                key, _, rest = line.partition(":")
                if rest:
                    meminfo[key.strip()] = int(rest.strip().split()[0])
        total_kb = meminfo.get("MemTotal")
        avail_kb = meminfo.get("MemAvailable", meminfo.get("MemFree"))
        if total_kb and avail_kb is not None:
            used_kb = max(0, total_kb - avail_kb)
            mem_total_mb = round(total_kb / 1024)
            mem_used_mb = round(used_kb / 1024)
            mem_percent = round((used_kb / total_kb) * 100.0, 1)
    except (OSError, ValueError):
        pass

    disk_total_gb = disk_used_gb = disk_percent = None
    try:
        usage = shutil.disk_usage("/")
        if usage.total > 0:
            disk_total_gb = round(usage.total / (1024 ** 3), 1)
            disk_used_gb = round(usage.used / (1024 ** 3), 1)
            disk_percent = round((usage.used / usage.total) * 100.0, 1)
    except OSError:
        pass

    return {
        "cpuPercent": cpu_percent,
        "cpuCores": cores,
        "load1m": load1m,
        "memoryUsedMb": mem_used_mb,
        "memoryTotalMb": mem_total_mb,
        "memoryPercent": mem_percent,
        "diskUsedGb": disk_used_gb,
        "diskTotalGb": disk_total_gb,
        "diskPercent": disk_percent,
    }


@app.get("/health")
def health(request: Request):
    token = _resolve_token()
    if token and hmac.compare_digest(request.headers.get("authorization", ""), f"Bearer {token}"):
        return {"status": "ok", "hostMetrics": _collect_host_metrics()}
    return {"status": "ok"}


@app.get("/v1/sandbox/info")
@app.get("/v1/info")
def info(request: Request):
    authorize(request)
    global runner
    if runner is None:
        runner = SandboxRunner()
    return JSONResponse(
        runner.runtime_info(),
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@app.post("/v1/sandbox/execute")
@app.post("/v1/execute")
async def execute(request: Request):
    authorize(request)
    declared = request.headers.get("content-length")
    if declared and (not declared.isdigit() or int(declared) > MAX_REQUEST_BYTES):
        raise HTTPException(413, "Payload too large")

    slots = _ensure_slots()
    try:
        slot_id = slots.get_nowait()
    except asyncio.QueueEmpty:
        raise HTTPException(429, "Sandbox busy", headers={"Retry-After": "3"}) from None

    try:
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > MAX_REQUEST_BYTES:
                raise HTTPException(413, "Payload too large")
        if not body:
            raise HTTPException(400, "Empty request payload")
        try:
            payload = json.loads(body)
        except (ValueError, UnicodeError):
            raise HTTPException(400, "Invalid JSON payload") from None
        if not isinstance(payload, dict):
            raise HTTPException(400, "Invalid request object")

        code = payload.get("code")
        if not isinstance(code, str) or not code.strip():
            raise HTTPException(400, "Missing code")
        if len(code) > MAX_CODE_CHARS:
            raise HTTPException(413, "Code too large")

        raw_timeout = payload.get("timeoutSec", DEFAULT_TIMEOUT_SEC)
        if not isinstance(raw_timeout, (int, float)) or isinstance(raw_timeout, bool):
            raise HTTPException(400, "Invalid timeoutSec")

        raw_inputs = payload.get("inputs", [])
        if not isinstance(raw_inputs, list) or len(raw_inputs) > MAX_INPUT_FILES:
            raise HTTPException(400, "Invalid inputs list")

        parsed_inputs: list[SandboxInputFile] = []
        for entry in raw_inputs:
            if not isinstance(entry, dict):
                raise HTTPException(400, "Invalid input entry")
            name = entry.get("name")
            b64 = entry.get("contentBase64")
            if not isinstance(name, str) or not name.strip() or not isinstance(b64, str):
                raise HTTPException(400, "Invalid input file fields")
            try:
                raw_bytes = base64.b64decode(b64, validate=True)
            except binascii.Error:
                raise HTTPException(400, "Invalid base64 input file") from None
            if len(raw_bytes) > MAX_INPUT_FILE_BYTES:
                raise HTTPException(413, "Input file too large")
            parsed_inputs.append(SandboxInputFile(name=name, data=raw_bytes))

        global runner
        if runner is None:
            runner = SandboxRunner()

        task = asyncio.create_task(
            asyncio.to_thread(runner.execute, code, parsed_inputs, float(raw_timeout), slot_id)
        )
        try:
            result = await asyncio.shield(task)
        except asyncio.CancelledError:
            await task
            raise

        return JSONResponse(
            result,
            headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
        )
    except SandboxValidationError as exc:
        raise HTTPException(422, str(exc)) from None
    except SandboxUnavailableError:
        raise HTTPException(503, "Sandbox isolation unavailable") from None
    finally:
        slots.put_nowait(slot_id)
