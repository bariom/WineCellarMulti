"""Extract untrusted PDF text in a bounded child process, without executing PDF actions."""

import json
import logging
import re
import subprocess
import sys
from io import BytesIO
from pathlib import Path
from threading import Event, Thread

import psutil

MAX_BYTES = 10_000_000
MAX_TEXT = 500_000
MAX_PAGES = 100


def _extract(
    content: bytes,
    max_pages: int = MAX_PAGES,
    include_alternative: bool = True,
    min_page_chars: int = 0,
    compact: bool = False,
) -> dict:
    from pypdf import PdfReader, filters

    logging.disable(logging.CRITICAL)
    filters.ZLIB_MAX_OUTPUT_LENGTH = 8_000_000
    filters.LZW_MAX_OUTPUT_LENGTH = 8_000_000
    if not content.startswith(b"%PDF-") or len(content) > MAX_BYTES:
        return {"status": "invalid_document", "text": ""}
    reader = PdfReader(BytesIO(content))
    if reader.is_encrypted:
        return {"status": "encrypted", "text": ""}
    if len(reader.pages) > max_pages:
        return {"status": "too_large", "text": ""}
    parts = []
    size = 0
    sparse_page = False
    for page in reader.pages:
        contents = page.get_contents()
        if contents is None:
            sparse_page = min_page_chars > 0 or sparse_page
            continue
        if contents and len(contents.get_data()) > 2_000_000:
            return {"status": "too_large", "text": ""}
        # Layout mode keeps multi-column tasting catalogues in reading order.
        text = page.extract_text(extraction_mode="layout") or ""
        if compact:
            # Column padding is most of a wine list's text: it must not reach MAX_TEXT.
            text = re.sub(r" {4,}", "   ", text)
        sparse_page = sparse_page or len(text.strip()) < min_page_chars
        size += len(text)
        if size > MAX_TEXT:
            return {"status": "too_large", "text": ""}
        parts.append(text)
    value = "\n".join(parts)
    # Short technical sheets can contain kerning that splits words in pypdf's
    # layout output. Preserve a second faithful extraction; do not fuzzy-match or
    # remove word boundaries in source verification. Both parsers run inside the
    # same bounded child process. Keep layout alone for long tasting catalogues.
    if include_alternative and len(reader.pages) <= 5:
        from pdfminer.high_level import extract_text

        try:
            alternative = extract_text(BytesIO(content), maxpages=5)
            if alternative.strip() and alternative.strip() != value.strip():
                if len(value) + len(alternative) + 1 <= MAX_TEXT:
                    value += "\n" + alternative
        except Exception:
            # A secondary parser failure must not discard the primary extraction.
            pass
    return {
        "status": "partial"
        if value.strip() and sparse_page
        else "readable"
        if value.strip()
        else "empty",
        "text": value,
    }


def extract_pdf_document(
    content: bytes,
    *,
    max_pages: int = MAX_PAGES,
    include_alternative: bool = True,
    min_page_chars: int = 0,
    compact: bool = False,
):
    from app.services.score_sources import DocumentText

    if len(content) > MAX_BYTES:
        return DocumentText(status="too_large")
    stopped = Event()
    try:
        with subprocess.Popen(
            [
                sys.executable,
                "-I",
                str(Path(__file__).resolve()),
                str(max_pages),
                "1" if include_alternative else "0",
                str(min_page_chars),
                "1" if compact else "0",
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
        ) as child:

            def bound_memory():
                try:
                    process = psutil.Process(child.pid)
                    while not stopped.wait(0.05):
                        if process.memory_info().rss > 384_000_000:
                            child.kill()
                            return
                except psutil.Error:
                    return

            monitor = Thread(target=bound_memory, daemon=True)
            monitor.start()
            try:
                output, _ = child.communicate(input=content, timeout=10)
            except subprocess.TimeoutExpired:
                child.kill()
                child.communicate()
                return DocumentText(status="timeout")
            finally:
                stopped.set()
                monitor.join(timeout=1)
            if child.returncode or len(output) > MAX_TEXT * 8:
                return DocumentText(status="invalid_document")
            payload = json.loads(output)
            text = payload.get("text", "")
            if not isinstance(text, str) or len(text) > MAX_TEXT:
                return DocumentText(status="invalid_document")
            return DocumentText(text=text, status=payload.get("status", "invalid_document"))
    except (OSError, ValueError):
        return DocumentText(status="invalid_document")


if __name__ == "__main__":
    try:
        result = _extract(
            sys.stdin.buffer.read(MAX_BYTES + 1),
            int(sys.argv[1]) if len(sys.argv) > 1 else MAX_PAGES,
            len(sys.argv) <= 2 or sys.argv[2] == "1",
            int(sys.argv[3]) if len(sys.argv) > 3 else 0,
            len(sys.argv) > 4 and sys.argv[4] == "1",
        )
    except Exception:
        result = {"status": "invalid_document", "text": ""}
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))
