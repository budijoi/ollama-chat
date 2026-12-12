"""Pembuat dokumen dari teks/Markdown tanpa dependensi eksternal.

Format yang didukung:
  - Word  : .docx  (OOXML, dibuat langsung sebagai zip)
  - Excel : .xlsx  (OOXML)
  - PDF   : .pdf   (Penulis PDF minimal, font Helvetica/Courier)
  - Teks  : .txt, .md, .csv, .json
  - Kode  : .html, .js, .css, .py, .ts, .java, .sql, .sh, dll. (ditulis mentah)

Isi dokumen boleh berupa Markdown sederhana (judul, daftar, tabel, blok kode).
"""

from __future__ import annotations

import csv
import io
import re
import zipfile
from xml.sax.saxutils import escape as xml_escape

MAX_DOC_CHARS = 2_000_000

MIME = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "txt": "text/plain; charset=utf-8",
    "md": "text/markdown; charset=utf-8",
    "csv": "text/csv; charset=utf-8",
    "json": "application/json; charset=utf-8",
    "html": "text/html; charset=utf-8",
    "js": "application/javascript; charset=utf-8",
    "mjs": "application/javascript; charset=utf-8",
    "cjs": "application/javascript; charset=utf-8",
    "css": "text/css; charset=utf-8",
    "xml": "application/xml; charset=utf-8",
    "svg": "image/svg+xml; charset=utf-8",
    "py": "text/x-python; charset=utf-8",
    "ts": "text/typescript; charset=utf-8",
    "sql": "application/sql; charset=utf-8",
    "sh": "application/x-sh; charset=utf-8",
}

KIND = {
    "pdf": "PDF",
    "docx": "Word",
    "xlsx": "Excel",
    "txt": "Teks",
    "md": "Markdown",
    "csv": "CSV",
    "json": "JSON",
    "html": "HTML",
    "js": "JavaScript",
    "mjs": "JavaScript",
    "cjs": "JavaScript",
    "css": "CSS",
    "xml": "XML",
    "svg": "SVG",
    "py": "Python",
    "ts": "TypeScript",
    "tsx": "TSX",
    "jsx": "JSX",
    "java": "Java",
    "c": "C",
    "h": "C/C++ Header",
    "cpp": "C++",
    "cc": "C++",
    "cxx": "C++",
    "hpp": "C++ Header",
    "cs": "C#",
    "go": "Go",
    "rs": "Rust",
    "rb": "Ruby",
    "php": "PHP",
    "swift": "Swift",
    "kt": "Kotlin",
    "kts": "Kotlin Script",
    "dart": "Dart",
    "vue": "Vue",
    "svelte": "Svelte",
    "sql": "SQL",
    "sh": "Shell",
    "bash": "Shell",
    "zsh": "Shell",
    "yaml": "YAML",
    "yml": "YAML",
    "toml": "TOML",
    "ini": "INI",
    "lua": "Lua",
    "pl": "Perl",
    "r": "R",
    "jl": "Julia",
    "hs": "Haskell",
    "ex": "Elixir",
    "exs": "Elixir",
    "erl": "Erlang",
    "clj": "Clojure",
    "scala": "Scala",
    "groovy": "Groovy",
    "ps1": "PowerShell",
    "tex": "TeX",
}

# Format kode/teks: isi ditulis mentah apa adanya (tanpa dibersihkan sebagai Markdown).
CODE_TEXT = {
    "html", "js", "mjs", "cjs", "css", "xml", "svg", "py", "ts", "tsx", "jsx",
    "java", "c", "h", "cpp", "cc", "cxx", "hpp", "cs", "go", "rs", "rb", "php",
    "swift", "kt", "kts", "dart", "vue", "svelte", "sql", "sh", "bash", "zsh",
    "yaml", "yml", "toml", "ini", "lua", "pl", "r", "jl", "hs", "ex", "exs",
    "erl", "clj", "scala", "groovy", "ps1", "tex",
}

# Ekstensi lama / alias dipetakan ke format yang benar-benar dibuat.
ALIASES = {
    "doc": "docx",
    "xls": "xlsx",
    "text": "txt",
    "markdown": "md",
    "htm": "html",
    "xhtml": "html",
    "javascript": "js",
    "typescript": "ts",
    "python": "py",
}

SUPPORTED = set(MIME) | CODE_TEXT


# --------------------------------------------------------------------------
# Parser Markdown sederhana
# --------------------------------------------------------------------------

def _clean_inline(text):
    text = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r"\1", text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"\1", text)
    text = re.sub(r"__([^_]+)__", r"\1", text)
    text = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"\1", text)
    text = re.sub(r"(?<!_)_([^_\n]+)_(?!_)", r"\1", text)
    text = re.sub(r"~~([^~]+)~~", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    return text.replace("\\", "").strip()


def _is_table_sep(line):
    return bool(re.match(r"^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$", line))


def _split_row(line):
    cells = line.strip().strip("|").split("|")
    return [c.strip() for c in cells]


def _starts_block(line):
    return bool(
        re.match(r"^(#{1,6})\s+", line)
        or re.match(r"^\s*>", line)
        or re.match(r"^\s*[-*+]\s+", line)
        or re.match(r"^\s*\d+[.)]\s+", line)
        or re.match(r"^\s*(`{3,}|~{3,})", line)
        or re.match(r"^\s*(-{3,}|\*{3,}|_{3,})\s*$", line)
        or line.strip().startswith("|")
    )


def md_blocks(text):
    """Ubah teks/Markdown menjadi daftar blok.

    Blok: ('heading', level, text), ('para', text), ('bullets', [..]),
    ('numbers', [..]), ('table', [[..]]), ('code', text), ('hr',).
    """
    lines = str(text).replace("\r\n", "\n").replace("\r", "\n").split("\n")
    blocks = []
    i = 0

    while i < len(lines):
        line = lines[i]
        if not line.strip():
            i += 1
            continue

        fence = re.match(r"^\s*(`{3,}|~{3,})\s*([\w.+-]*)\s*$", line)
        if fence:
            marker = fence.group(1)
            close = re.compile(r"^\s*" + re.escape(marker[0]) + r"{" + str(len(marker)) + r",}\s*$")
            i += 1
            code = []
            while i < len(lines) and not close.match(lines[i]):
                code.append(lines[i])
                i += 1
            i += 1
            blocks.append(("code", "\n".join(code)))
            continue

        heading = re.match(r"^(#{1,6})\s+(.*)$", line)
        if heading:
            blocks.append(("heading", len(heading.group(1)), _clean_inline(heading.group(2))))
            i += 1
            continue

        if re.match(r"^\s*(-{3,}|\*{3,}|_{3,})\s*$", line):
            blocks.append(("hr",))
            i += 1
            continue

        if re.match(r"^\s*>", line):
            quote = []
            while i < len(lines) and re.match(r"^\s*>", lines[i]):
                quote.append(re.sub(r"^\s*>\s?", "", lines[i]))
                i += 1
            blocks.append(("para", _clean_inline(" ".join(quote))))
            continue

        if line.strip().startswith("|") and i + 1 < len(lines) and _is_table_sep(lines[i + 1]):
            rows = [_split_row(line)]
            i += 2
            while i < len(lines) and lines[i].strip().startswith("|"):
                rows.append(_split_row(lines[i]))
                i += 1
            blocks.append(("table", rows))
            continue

        bullet = re.match(r"^\s*[-*+]\s+(.*)$", line)
        if bullet:
            items = []
            while i < len(lines):
                m = re.match(r"^\s*[-*+]\s+(.*)$", lines[i])
                if not m:
                    break
                items.append(_clean_inline(m.group(1)))
                i += 1
            blocks.append(("bullets", items))
            continue

        numbered = re.match(r"^\s*\d+[.)]\s+(.*)$", line)
        if numbered:
            items = []
            while i < len(lines):
                m = re.match(r"^\s*\d+[.)]\s+(.*)$", lines[i])
                if not m:
                    break
                items.append(_clean_inline(m.group(1)))
                i += 1
            blocks.append(("numbers", items))
            continue

        para = [line.strip()]
        i += 1
        while i < len(lines) and lines[i].strip() and not _starts_block(lines[i]):
            para.append(lines[i].strip())
            i += 1
        blocks.append(("para", _clean_inline(" ".join(para))))

    return blocks


def _plain_text(text):
    out = []
    for block in md_blocks(text):
        kind = block[0]
        if kind == "heading":
            out.append(block[2])
        elif kind == "para":
            out.append(block[1])
        elif kind in ("bullets", "numbers"):
            out.extend("- " + item for item in block[1])
        elif kind == "table":
            out.extend(" | ".join(row) for row in block[1])
        elif kind == "code":
            out.append(block[1])
    return "\n\n".join(part for part in out if part.strip())


# --------------------------------------------------------------------------
# Word (.docx)
# --------------------------------------------------------------------------

DOCX_CT = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"""

DOCX_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"""

DOCX_DOC_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>"""

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def _docx_run(text, bold=False, size=None):
    props = ""
    if bold or size:
        props = "<w:rPr>"
        props += '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>'
        if bold:
            props += "<w:b/>"
        if size:
            props += f'<w:sz w:val="{size}"/><w:szCs w:val="{size}"/>'
        props += "</w:rPr>"
    return f'<w:r>{props}<w:t xml:space="preserve">{xml_escape(text)}</w:t></w:r>'


def _docx_para(text, bold=False, size=22, style=None, indent=0):
    ppr = '<w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/>'
    if style:
        ppr += f'<w:pStyle w:val="{style}"/>'
    if indent:
        ppr += f'<w:ind w:left="{indent}"/>'
    ppr += "</w:pPr>"
    return f"<w:p>{ppr}{_docx_run(text, bold=bold, size=size)}</w:p>"


def _docx_table(rows):
    borders = "".join(
        f'<w:{side} w:val="single" w:sz="4" w:space="0" w:color="999999"/>'
        for side in ("top", "left", "bottom", "right", "insideH", "insideV")
    )
    parts = [f'<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>{borders}</w:tblBorders></w:tblPr>']
    for index, row in enumerate(rows):
        cells = []
        for cell in row:
            cells.append(
                "<w:tc><w:tcPr><w:tcW w:w=\"0\" w:type=\"auto\"/></w:tcPr>"
                + _docx_para(cell, bold=index == 0, size=20)
                + "</w:tc>"
            )
        parts.append("<w:tr>" + "".join(cells) + "</w:tr>")
    parts.append("</w:tbl>")
    parts.append('<w:p><w:pPr><w:spacing w:after="120"/></w:pPr></w:p>')
    return "".join(parts)


def build_docx(text):
    body = []
    for block in md_blocks(text):
        kind = block[0]
        if kind == "heading":
            level = min(block[1], 3)
            size = {1: 36, 2: 30, 3: 26}[level]
            body.append(_docx_para(block[2], bold=True, size=size))
        elif kind == "para":
            body.append(_docx_para(block[1]))
        elif kind == "bullets":
            for item in block[1]:
                body.append(_docx_para("•  " + item, indent=360))
        elif kind == "numbers":
            for n, item in enumerate(block[1], 1):
                body.append(_docx_para(f"{n}.  " + item, indent=360))
        elif kind == "table":
            body.append(_docx_table(block[1]))
        elif kind == "code":
            for line in block[1].split("\n"):
                body.append(_docx_para(line, size=19))
        elif kind == "hr":
            body.append(_docx_para("─" * 30, size=18))

    document = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<w:document xmlns:w="{W_NS}"><w:body>'
        + "".join(body)
        + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
        + '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"'
        + ' w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>'
        + "</w:body></w:document>"
    )

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", DOCX_CT)
        zf.writestr("_rels/.rels", DOCX_RELS)
        zf.writestr("word/document.xml", document)
        zf.writestr("word/_rels/document.xml.rels", DOCX_DOC_RELS)
    return buffer.getvalue()


# --------------------------------------------------------------------------
# Excel (.xlsx)
# --------------------------------------------------------------------------

XLSX_CT = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>"""

XLSX_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"""

XLSX_WB = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>"""

XLSX_WB_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"""

XLSX_STYLES = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="1"><fill><patternFill patternType="none"/></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>"""


def _col_name(n):
    name = ""
    while n > 0:
        n, rem = divmod(n - 1, 26)
        name = chr(65 + rem) + name
    return name


def _sheet_rows(text):
    for block in md_blocks(text):
        if block[0] == "table":
            return [[_clean_inline(cell) for cell in row] for row in block[1]]

    raw = str(text).strip()
    if not raw:
        return [[""]]
    try:
        dialect = csv.Sniffer().sniff(raw[:2048], delimiters=",;\t")
        rows = list(csv.reader(io.StringIO(text), dialect))
        if rows and max(len(row) for row in rows) > 1:
            return rows
    except csv.Error:
        pass
    return [[line] for line in str(text).splitlines() if line.strip()] or [[""]]


def _xlsx_cell(ref, value):
    value = str(value)
    stripped = value.strip()
    if re.fullmatch(r"-?\d+(\.\d+)?", stripped) and len(stripped) <= 15:
        return f'<c r="{ref}"><v>{stripped}</v></c>'
    return f'<c r="{ref}" t="inlineStr"><is><t xml:space="preserve">{xml_escape(value)}</t></is></c>'


def build_xlsx(text):
    rows = _sheet_rows(text)
    width = max((len(row) for row in rows), default=1) or 1
    row_xml = []
    for r, row in enumerate(rows, 1):
        cells = "".join(
            _xlsx_cell(f"{_col_name(c)}{r}", row[c - 1] if c - 1 < len(row) else "")
            for c in range(1, width + 1)
        )
        row_xml.append(f'<row r="{r}">{cells}</row>')

    cols = "".join(
        f'<col min="{c}" max="{c}" width="22" customWidth="1"/>'
        for c in range(1, width + 1)
    )
    sheet = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f"<cols>{cols}</cols><sheetData>{''.join(row_xml)}</sheetData></worksheet>"
    )

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", XLSX_CT)
        zf.writestr("_rels/.rels", XLSX_RELS)
        zf.writestr("xl/workbook.xml", XLSX_WB)
        zf.writestr("xl/_rels/workbook.xml.rels", XLSX_WB_RELS)
        zf.writestr("xl/styles.xml", XLSX_STYLES)
        zf.writestr("xl/worksheets/sheet1.xml", sheet)
    return buffer.getvalue()


# --------------------------------------------------------------------------
# PDF
# --------------------------------------------------------------------------

PAGE_W = 595
PAGE_H = 842
MARGIN = 56
BODY_SIZE = 10.5


def _pdf_text(value):
    replacements = {
        "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"',
        "\u2013": "-", "\u2014": "-", "\u2022": "-", "\u2026": "...",
        "\u00a0": " ", "\u2011": "-", "\u2192": "->", "\u2190": "<-",
    }
    out = []
    for ch in str(value).replace("\t", "    "):
        code = ord(ch)
        ch = replacements.get(ch, ch)
        if ch in "()\\":
            out.append("\\" + ch)
        elif 32 <= ord(ch) <= 126:
            out.append(ch)
        elif 160 <= ord(ch) <= 255:
            out.append("\\" + format(ord(ch), "03o"))
        else:
            out.append("?")
    return "".join(out)


def _wrap(text, width):
    if not text:
        return [""]
    words = text.split()
    lines = []
    current = ""
    for word in words:
        if not current:
            current = word
        elif len(current) + 1 + len(word) <= width:
            current += " " + word
        else:
            lines.append(current)
            current = word
        while len(current) > width:
            lines.append(current[:width])
            current = current[width:]
    if current:
        lines.append(current)
    return lines or [""]


def _pdf_layout(blocks):
    """Kembalikan daftar baris: (font, size, indent, text, gap_before)."""
    lines = []
    for block in blocks:
        kind = block[0]
        if kind == "heading":
            size = {1: 17, 2: 14, 3: 12}.get(min(block[1], 3), 12)
            font = "F2"
            for i, line in enumerate(_wrap(block[2], int((PAGE_W - 2 * MARGIN) / (size * 0.52)))):
                lines.append((font, size, 0, line, 10 if i == 0 else 2))
        elif kind == "para":
            for i, line in enumerate(_wrap(block[1], int((PAGE_W - 2 * MARGIN) / (BODY_SIZE * 0.5)))):
                lines.append(("F1", BODY_SIZE, 0, line, 0 if i else 3))
        elif kind == "bullets":
            for item in block[1]:
                wrapped = _wrap(item, int((PAGE_W - 2 * MARGIN - 18) / (BODY_SIZE * 0.5)))
                for i, line in enumerate(wrapped):
                    lines.append(("F1", BODY_SIZE, 18 if i == 0 else 28, ("- " if i == 0 else "") + line, 0))
        elif kind == "numbers":
            for n, item in enumerate(block[1], 1):
                wrapped = _wrap(item, int((PAGE_W - 2 * MARGIN - 22) / (BODY_SIZE * 0.5)))
                for i, line in enumerate(wrapped):
                    prefix = f"{n}. " if i == 0 else ""
                    lines.append(("F1", BODY_SIZE, 18 if i == 0 else 28, prefix + line, 0))
        elif kind == "table":
            for r, row in enumerate(block[1]):
                text = "  |  ".join(cell for cell in row)
                for line in _wrap(text, int((PAGE_W - 2 * MARGIN) / (9 * 0.5))):
                    lines.append(("F2" if r == 0 else "F1", 9, 0, line, 6 if r == 0 else 1))
        elif kind == "code":
            for line in block[1].split("\n"):
                lines.append(("F3", 8.5, 10, line, 0))
        elif kind == "hr":
            lines.append(("HR", 0, 0, "", 6))
    return lines


def _pdf_pages(blocks):
    pages = []
    ops = []
    y = PAGE_H - MARGIN

    def flush():
        nonlocal ops, y
        if ops:
            pages.append("\n".join(ops))
        ops = []
        y = PAGE_H - MARGIN

    for font, size, indent, text, gap in _pdf_layout(blocks):
        if gap:
            y -= gap
        if font == "HR":
            if y - 12 < MARGIN:
                flush()
            ops.append(f"0.6 w 0.55 0.58 0.65 RG {MARGIN} {y:.1f} m {PAGE_W - MARGIN} {y:.1f} l S")
            y -= 14
            continue
        height = size * 1.42
        if y - height < MARGIN:
            flush()
        y -= height
        x = MARGIN + indent
        ops.append(
            f"BT /{font} {size} Tf 1 0 0 1 {x:.1f} {y:.1f} Tm ({_pdf_text(text)}) Tj ET"
        )
        y -= 1.5

    flush()
    return pages or [""]


def build_pdf(text):
    pages = [page.encode("latin-1", errors="replace") for page in _pdf_pages(md_blocks(text))]
    objects = {}

    def reserve():
        number = len(objects) + 1
        objects[number] = b""
        return number

    catalog = reserve()
    pages_id = reserve()
    font_regular = reserve()
    font_bold = reserve()
    font_mono = reserve()

    page_ids = []
    for content in pages:
        content_id = reserve()
        objects[content_id] = (
            b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream"
        )
        page_id = reserve()
        objects[page_id] = (
            f"<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 {PAGE_W} {PAGE_H}] "
            f"/Resources << /Font << /F1 {font_regular} 0 R /F2 {font_bold} 0 R "
            f"/F3 {font_mono} 0 R >> >> /Contents {content_id} 0 R >>"
        ).encode()
        page_ids.append(page_id)

    objects[catalog] = f"<< /Type /Catalog /Pages {pages_id} 0 R >>".encode()
    objects[pages_id] = (
        f"<< /Type /Pages /Kids [{' '.join(f'{pid} 0 R' for pid in page_ids)}] "
        f"/Count {len(page_ids)} >>"
    ).encode()
    objects[font_regular] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
    objects[font_bold] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"
    objects[font_mono] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>"

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0] * (len(objects) + 1)
    for number in range(1, len(objects) + 1):
        offsets[number] = len(out)
        out += f"{number} 0 obj\n".encode() + objects[number] + b"\nendobj\n"

    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode()
    out += b"0000000000 65535 f \n"
    for number in range(1, len(objects) + 1):
        out += f"{offsets[number]:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root {catalog} 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


# --------------------------------------------------------------------------
# API
# --------------------------------------------------------------------------

def sanitize_filename(name):
    base = str(name or "").replace("\\", "/").split("/")[-1].strip().strip("\"'")
    base = re.sub(r"[^\w.\-() +]+", "_", base, flags=re.UNICODE).strip("._ ")
    base = re.sub(r"\s+", " ", base)
    if not base:
        base = "dokumen"
    if "." not in base:
        base += ".txt"
    stem, ext = base.rsplit(".", 1)
    ext = ext.lower()
    if ext in ALIASES:
        stem, ext = stem or "dokumen", ALIASES[ext]
    if ext not in SUPPORTED:
        stem = base.rsplit(".", 1)[0] if "." in base else base
        stem, ext = stem or "dokumen", "txt"
    return f"{stem[:100].rstrip('. ') or 'dokumen'}.{ext}"


def export_document(filename, content):
    """Bangun file dari `content`. Mengembalikan (bytes, mime, nama_final, kind)."""
    text = str(content or "")
    if len(text) > MAX_DOC_CHARS:
        text = text[:MAX_DOC_CHARS]
    name = sanitize_filename(filename)
    ext = name.rsplit(".", 1)[-1]

    if ext == "docx":
        data = build_docx(text)
    elif ext == "xlsx":
        data = build_xlsx(text)
    elif ext == "pdf":
        data = build_pdf(text)
    elif ext == "csv":
        table = None
        for block in md_blocks(text):
            if block[0] == "table":
                table = block[1]
                break
        buffer = io.StringIO()
        writer = csv.writer(buffer)
        if table:
            for row in table:
                writer.writerow(row)
        else:
            for line in text.splitlines():
                writer.writerow([line])
        data = buffer.getvalue().encode("utf-8")
    elif ext in CODE_TEXT:
        # Kode (HTML/JS/CSS/Python/...) ditulis mentah, tanpa perlakuan Markdown.
        data = text.encode("utf-8")
    elif ext == "json":
        data = text.encode("utf-8")
    elif ext == "md":
        data = text.encode("utf-8")
    else:
        data = _plain_text(text).encode("utf-8") if ext == "txt" else text.encode("utf-8")

    return data, MIME.get(ext, "text/plain; charset=utf-8"), name, KIND.get(ext, ext.upper())
