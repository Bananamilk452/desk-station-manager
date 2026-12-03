"""R18: Korean text renders and round-trips (reportlab + LibreOffice)."""
from __future__ import annotations

import pypdf

KOREAN = "한글 문서 생성 테스트: 가나다라마바사 아자차카타파하"


def _fonts(pdf_path) -> set[str]:
    names = set()
    for page in pypdf.PdfReader(str(pdf_path)).pages:
        fonts = page.get("/Resources", {}).get("/Font", {})
        for ref in fonts.values():
            names.add(str(ref.get_object().get("/BaseFont")))
    return names


def test_pdf_create_korean_round_trip(env):
    spec = {"title": "보고서", "elements": [
        {"type": "heading", "text": "제목: 분기 보고", "level": 1},
        {"type": "paragraph", "text": KOREAN},
        {"type": "paragraph", "text": "<b>굵은 글씨</b>와 일반 글씨"},
        {"type": "table", "rows": [["항목", "값"], ["매출", "1,000원"]]},
    ]}
    env.run_ok("pdf_create", {"output": "ko.pdf", "spec": spec})
    fonts = _fonts(env.out("ko.pdf"))
    assert any("Pretendard" in f for f in fonts), fonts
    assert not any("Helvetica" in f for f in fonts), fonts

    rel = env.promote("ko.pdf", "ko.pdf")
    text = env.run_ok("pdf_read", {"input": rel, "mode": "text"})["json"]["pages"][0]
    for needle in (KOREAN, "제목: 분기 보고", "굵은 글씨", "항목", "매출", "1,000원"):
        assert needle in text, (needle, text)


def test_pdf_stamp_korean(env):
    env.run_ok("pdf_create", {"output": "base.pdf", "spec": {"elements": [{"type": "paragraph", "text": "x"}]}})
    rel = env.promote("base.pdf", "base.pdf")
    env.run_ok("pdf_stamp", {"input": rel, "output": "st.pdf", "text": "초안 검토용", "x": 100, "y": 500})
    rel2 = env.promote("st.pdf", "st.pdf")
    text = env.run_ok("pdf_read", {"input": rel2})["json"]["pages"][0]
    assert "초안 검토용" in text


def test_libreoffice_docx_to_pdf_korean(env):
    env.run_ok("docx_create", {"output": "ko.docx", "spec": {"blocks": [
        {"type": "heading", "text": "회의록", "level": 1},
        {"type": "paragraph", "text": KOREAN},
    ]}})
    rel = env.promote("ko.docx", "ko.docx")
    env.run_ok("office_convert", {"input": rel, "output": "ko-lo.pdf", "format": "pdf"})
    fonts = _fonts(env.out("ko-lo.pdf"))
    assert any(("CJK" in f) or ("Pretendard" in f) for f in fonts), fonts
    rel2 = env.promote("ko-lo.pdf", "ko-lo.pdf")
    text = env.run_ok("pdf_read", {"input": rel2})["json"]["pages"][0]
    assert "회의록" in text and KOREAN in text, text


def test_libreoffice_pptx_render_korean(env):
    env.run_ok("pptx_create", {"output": "ko.pptx", "spec": {"slides": [
        {"layout": "title", "title": "발표 제목", "subtitle": "부제목"},
    ]}})
    rel = env.promote("ko.pptx", "ko.pptx")
    env.run_ok("office_convert", {"input": rel, "output": "ko-pptx.pdf", "format": "pdf"})
    rel2 = env.promote("ko-pptx.pdf", "ko-pptx.pdf")
    text = env.run_ok("pdf_read", {"input": rel2})["json"]["pages"][0]
    assert "발표 제목" in text and "부제목" in text, text
