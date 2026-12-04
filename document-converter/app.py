"""Private service endpoint: accepts bytes only, never fetches document URLs."""
import asyncio
import hmac
import os
import json
import subprocess
import urllib.parse
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from audio_processor import (
    ALLOWED_AUDIO_FORMATS,
    AudioProcessingError,
    AudioUnavailableError,
    MAX_AUDIO_INPUT,
    resolve_ffmpeg,
    transcode_to_mp3,
    transcribe_music_bytes,
)
from converter import Converter, ConversionError, ConverterBusy, MAX_INPUT

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
converter = None
busy = asyncio.Semaphore(1)


@app.get("/health")
def health():
    return {"status": "ok"}


def authorize(request):
    token = os.environ.get("DOCUMENT_CONVERTER_TOKEN", "")
    if not token or not hmac.compare_digest(request.headers.get("authorization", ""), "Bearer " + token):
        raise HTTPException(401, "Unauthorized")


@app.get("/v1/info")
def info(request: Request):
    authorize(request)
    try:
        version = subprocess.run([os.environ.get('LIBREOFFICE_BIN', 'soffice'), '--version'],
                                 capture_output=True, timeout=5, check=True).stdout.decode().strip()
    except (OSError, subprocess.SubprocessError):
        raise HTTPException(503, 'Document service unavailable') from None
    capabilities = ['generate_docx', 'generate_pdf', 'word_to_pdf']
    try:
        resolve_ffmpeg()
        capabilities.extend(['transcode_audio', 'transcribe_music'])
    except AudioUnavailableError:
        pass
    return {'status': 'ok', 'version': version[:160], 'capabilities': capabilities}


def _float_header(request: Request, name: str, default: float, low: float, high: float) -> float:
    raw = request.headers.get(name, "").strip()
    if not raw:
        return default
    try:
        val = float(raw)
    except ValueError:
        raise HTTPException(400, f"Invalid {name}") from None
    if not (low <= val <= high):
        raise HTTPException(400, f"{name} out of range")
    return val


@app.post("/v1/audio/transcode")
@app.post("/v1/audio/transcribe-music")
async def audio_endpoint(request: Request):
    authorize(request)
    transcribing = request.url.path == "/v1/audio/transcribe-music"
    extension = request.headers.get("x-audio-format", "").strip().lower().lstrip(".")
    if extension not in ALLOWED_AUDIO_FORMATS:
        raise HTTPException(400, "Unsupported audio format")
    declared = request.headers.get("content-length")
    if declared and (not declared.isdigit() or int(declared) > MAX_AUDIO_INPUT):
        raise HTTPException(413, "Audio too large")
    start_sec = _float_header(request, "x-start-sec", 0.0, 0.0, 1800.0) if transcribing else 0.0
    max_dur = _float_header(request, "x-max-duration-sec", 90.0 if transcribing else 300.0, 2.0, 600.0)
    instrument = request.headers.get("x-instrument", "violin").strip().lower()[:24] or "violin"
    raw_title = request.headers.get("x-audio-title", "")[:240]
    title = urllib.parse.unquote(raw_title)[:80] if raw_title else ""
    if busy.locked():
        raise HTTPException(429, "Converter busy", headers={"Retry-After": "3"})
    async with busy:
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > MAX_AUDIO_INPUT:
                raise HTTPException(413, "Audio too large")
        if not body:
            raise HTTPException(400, "Empty audio payload")
        try:
            if transcribing:
                task = asyncio.create_task(asyncio.to_thread(
                    transcribe_music_bytes, bytes(body), extension, instrument, start_sec, min(max_dur, 180.0), title,
                ))
            else:
                task = asyncio.create_task(asyncio.to_thread(
                    transcode_to_mp3, bytes(body), extension, max_dur,
                ))
            try:
                result = await asyncio.shield(task)
            except asyncio.CancelledError:
                await task
                raise
            headers = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
            if transcribing:
                return JSONResponse(result, headers=headers)
            mp3_bytes, duration_ms = result
            return Response(mp3_bytes, media_type="audio/mpeg", headers={
                **headers,
                "X-Audio-Duration-Ms": str(duration_ms),
            })
        except AudioProcessingError as exc:
            raise HTTPException(422, str(exc)) from None
        except AudioUnavailableError:
            raise HTTPException(503, "Audio processor unavailable") from None


@app.post("/v1/generate")
@app.post("/v1/convert")
async def convert(request: Request):
    authorize(request)
    generating = request.url.path == '/v1/generate'
    if busy.locked():
        raise HTTPException(429, "Converter busy", headers={"Retry-After": "3"})
    extension = request.headers.get("x-document-format", "")
    if not generating and extension not in ("doc", "docx"):
        raise HTTPException(400, "Unsupported document")
    limit = 1024 * 1024 if generating else MAX_INPUT
    declared = request.headers.get("content-length")
    if declared and (not declared.isdigit() or int(declared) > limit):
        raise HTTPException(413, "Document too large")
    # Keep the slot until the thread finishes, even if the caller disconnects.
    async with busy:
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > limit:
                raise HTTPException(413, "Document too large")
        global converter
        try:
            if converter is None:
                converter = Converter()
            if generating:
                from generator import generate
                try:
                    payload = json.loads(body)
                except (ValueError, UnicodeError):
                    raise HTTPException(400, 'Invalid document request') from None
                task = asyncio.create_task(asyncio.to_thread(generate, converter, payload))
            else:
                task = asyncio.create_task(asyncio.to_thread(converter.convert, bytes(body), extension))
            try:
                result = await asyncio.shield(task)
            except asyncio.CancelledError:
                await task
                raise
            output, media_type, cached = result if generating else (result[0], 'application/pdf', result[1])
            return Response(output, media_type=media_type, headers={
                "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
                "X-Conversion-Cache": "hit" if cached else "miss",
            })
        except ConverterBusy:
            raise HTTPException(429, "Converter busy", headers={"Retry-After": "3"}) from None
        except ConversionError:
            raise HTTPException(422, "Document could not be converted") from None
        except OSError:
            raise HTTPException(503, "Converter unavailable") from None
