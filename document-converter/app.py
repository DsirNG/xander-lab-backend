"""Private service endpoint: accepts bytes only, never fetches document URLs."""
import asyncio
import hmac
import os
import json
import subprocess
from fastapi import FastAPI, HTTPException, Request, Response
from converter import Converter, ConversionError, ConverterBusy, MAX_INPUT
from generator import generate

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
    return {'status': 'ok', 'version': version[:160], 'capabilities': ['generate_docx', 'generate_pdf', 'word_to_pdf']}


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
