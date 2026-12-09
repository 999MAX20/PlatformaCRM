"""Find salary-basis wording in the verified text of a private draft."""
import re
from zipfile import BadZipFile, ZipFile

from lxml import etree

from apps.core.file_scanning import FileQuarantined, open_clean_attachment

from .payroll_contracts import FILE_TYPES


WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
MAX_DOCUMENT_XML = 2 * 1024 * 1024
BASIS_WORDING = {
    "gross": re.compile(r"\bgross\b|\bдо\s+(?:(?:вычета|удержания|уплаты)\s+)?(?:налогов|удержаний)\b"
                        r"|\bсалықтарды\s+ұстағанға\s+дейін\b", re.IGNORECASE),
    "net": re.compile(r"\bnet\b|\bна\s+руки\b|\bпосле\s+(?:(?:вычета|удержания|уплаты)\s+)?(?:налогов|удержаний)\b"
                      r"|\bсалықтарды\s+ұстағаннан\s+кейін\b|\bқолға\b", re.IGNORECASE),
}


def _word_body(source):
    try:
        with ZipFile(source) as archive:
            part = archive.getinfo("word/document.xml")
            if part.file_size > MAX_DOCUMENT_XML:
                return None
            with archive.open(part) as content:
                xml = content.read(MAX_DOCUMENT_XML + 1)
        if len(xml) > MAX_DOCUMENT_XML:
            return None
        root = etree.fromstring(xml, parser=etree.XMLParser(resolve_entities=False, no_network=True))
    except (BadZipFile, KeyError, OSError, RuntimeError, NotImplementedError, etree.XMLSyntaxError):
        return None
    if root.tag != WORD + "document" or root.getroottree().docinfo.doctype:
        return None
    return root.find(WORD + "body")


def review_contract_basis(draft):
    attachment = draft.attachment
    if attachment.scan_sha256 != draft.digest:
        raise FileQuarantined()
    with open_clean_attachment(attachment) as source:
        body = _word_body(source) if attachment.content_type == FILE_TYPES["docx"] else None
    matches = {}
    if body is not None:
        for position, paragraph in enumerate(body.iter(WORD + "p"), start=1):
            text = "".join(node.text or "" for node in paragraph.iter(WORD + "t"))
            for basis, wording in BASIS_WORDING.items():
                if basis not in matches and wording.search(text):
                    matches[basis] = position
            if len(matches) == len(BASIS_WORDING):
                break

    reason = {0: "basis_not_found", 1: "basis_unconfirmed", 2: "conflicting_basis"}[len(matches)]
    return {
        "contract": draft.pk,
        "revision": draft.revision,
        "state": "review_required",
        "reason": reason if body is not None else "text_unavailable",
        "signals": [{"basis": basis, "paragraph": position} for basis, position in matches.items()],
    }
