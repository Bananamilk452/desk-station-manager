"""Every allowlisted tool runs end to end through run_tool (argv builders match the scripts)."""
from __future__ import annotations

import pypdf
from docx import Document
from openpyxl import load_workbook
from pptx import Presentation


def test_word_tools(env, png):
    spec = {
        "header": "머리글", "footer": "바닥글", "footer_page_numbers": True,
        "styles": [{"name": "Note", "base": "Normal", "size_pt": 11, "bold": True, "color": "1F4E79"}],
        "blocks": [
            {"type": "heading", "text": "안녕하세요", "level": 1},
            {"type": "paragraph", "style": "Note", "runs": [{"text": "굵게 ", "bold": True}, {"text": "기울임", "italic": True}]},
            {"type": "paragraph", "text": "고객 {{name}} 님"},
            {"type": "bullet_list", "items": ["하나", "둘"]},
            {"type": "table", "header": ["항목", "값"], "rows": [["가", 1]]},
            {"type": "image", "path": png, "width_mm": 20},
            {"type": "toc"},
        ],
    }
    r = env.run_ok("docx_create", {"output": "a.docx", "spec": spec})
    assert r["json"] == {"ok": True, "output": "a.docx", "blocks": 7}
    a = env.promote("a.docx", "w/a.docx")

    body = env.run_ok("docx_read", {"input": a})["json"]
    assert "안녕하세요" in body["body"] and body["tables"][0][0] == ["항목", "값"]
    assert env.run_ok("docx_read", {"input": a, "mode": "structure"})["json"]["table_count"] == 1
    assert env.run_ok("docx_read", {"input": a, "mode": "revisions"})["json"]["has_tracked_changes"] is False
    imgs = env.run_ok("docx_read", {"input": a, "mode": "images", "outputDir": "imgs"})
    assert [o["name"] for o in imgs["outputs"]] and all(o["name"].startswith("imgs/") for o in imgs["outputs"])

    t = env.run_ok("docx_template", {"input": a, "output": "t.docx", "values": {"name": "홍길동"}, "strict": True})
    assert t["json"]["filled"] == {"name": 1}
    assert any("고객 홍길동 님" == p.text for p in Document(env.out("t.docx")).paragraphs)

    env.run_ok("docx_edit", {"input": a, "output": "e.docx", "op": "replace", "find": "안녕하세요", "replace": "반갑습니다"})
    assert Document(env.out("e.docx")).paragraphs[0].text == "반갑습니다"
    env.run_ok("docx_edit", {"input": a, "output": "e2.docx", "op": "set_cell", "table": 0, "row": 1, "col": 1, "text": "-5"})
    assert Document(env.out("e2.docx")).tables[0].cell(1, 1).text == "-5"
    env.run_ok("docx_edit", {"input": a, "output": "e3.docx", "op": "insert", "index": 0, "text": "--맨앞--"})
    assert Document(env.out("e3.docx")).paragraphs[0].text == "--맨앞--"
    for op in ({"op": "delete", "index": 1}, {"op": "style", "index": 0, "style": "Heading 2"},
               {"op": "normalize"}, {"op": "toc"}, {"op": "page_numbers"}):
        env.run_ok("docx_edit", {"input": a, "output": "e4.docx", **op})

    c = env.run_ok("docx_comments", {"input": a, "op": "add", "output": "c.docx", "target": "안녕하세요",
                                     "text": "출처 필요", "author": "검토자"})
    assert c["json"]["ok"] is True
    cr = env.promote("c.docx", "w/c.docx")
    comments = env.run_ok("docx_comments", {"input": cr, "op": "list"})["json"]["comments"]
    assert comments[0]["text"] == "출처 필요"
    env.run_ok("docx_comments", {"input": cr, "op": "delete", "output": "cd.docx", "id": str(comments[0]["id"])})
    miss = env.run("docx_comments", {"input": a, "op": "add", "output": "x.docx", "target": "없는문구", "text": "x"})
    assert miss["ok"] is False and miss["json"]["ok"] is False

    assert env.run_ok("docx_revisions", {"input": a, "op": "list"})["json"]["revisions"] == []
    env.run_ok("docx_revisions", {"input": a, "op": "accept_all", "output": "r.docx"})
    bad = env.run("docx_revisions", {"input": a, "op": "reject", "output": "r2.docx", "id": "99"})
    assert bad["ok"] is False


def test_powerpoint_tools(env, png):
    spec = {"slide_size": "16:9", "slides": [
        {"layout": "title", "title": "발표", "subtitle": "{{who}}"},
        {"layout": "title_content", "title": "목차", "bullets": ["첫째", {"text": "둘째", "level": 1, "link": "https://example.com"}],
         "notes": "노트", "footer": "기밀", "slide_number": True},
        {"layout": "blank", "title": "차트", "images": [{"path": png, "left": 1, "top": 1, "width": 1}],
         "tables": [{"rows": [["a", "b"], ["1", "2"]]}],
         "shapes": [{"type": "oval", "text": "콜아웃", "fill": "4472C4", "text_color": "FFFFFF"}],
         "charts": [{"type": "bar", "categories": ["Q1", "Q2"], "series": {"북": [1, 2]}, "title": "매출"}]},
    ]}
    r = env.run_ok("pptx_create", {"output": "d.pptx", "spec": spec})
    assert r["json"]["slides"] == 3
    d = env.promote("d.pptx", "p/d.pptx")

    outline = env.run_ok("pptx_read", {"input": d})["json"]
    assert outline["slide_count"] == 3 and "발표" in outline["slides"][0]["texts"]
    assert env.run_ok("pptx_read", {"input": d, "mode": "notes"})["json"]["notes"][1] == "노트"
    assert env.run_ok("pptx_read", {"input": d, "mode": "images"})["outputs"]

    t = env.run_ok("pptx_from_template", {"input": d, "output": "t.pptx", "values": {"who": "개발팀"},
                                          "addSlides": {"slides": [{"layout": 1, "title": "추가", "bullets": ["x"]}]}})
    assert t["json"]["tokens_filled"] == 1
    assert len(Presentation(env.out("t.pptx")).slides) == 4

    e = env.run_ok("pptx_edit", {
        "input": d, "output": "e.pptx", "replaceText": [["발표", "프레젠테이션"], ["목차", "- 목차 -"]],
        "chartData": {"slide": 2, "chart": 0, "ops": [{"op": "set_title", "title": "새 제목"},
                                                       {"op": "add_series", "name": "남", "values": [3, 4]}]},
        "swapImage": {"slide": 2, "shapeName": "Picture 2", "image": png},
        "setBackground": {"slide": 0, "color": "FFEEDD"},
        "hyperlink": {"slide": 1, "text": "첫째", "url": "https://example.org"},
        "enableSlideNumber": 0, "setFooter": {"slide": 0, "text": "바닥"},
        "setNotes": {"slide": 0, "text": "새 노트"}, "appendNotes": {"slide": 1, "text": "추가 노트"},
        "duplicateSlide": 1, "moveSlide": {"from": 0, "to": 1}, "removeSlide": 3,
    })
    assert e["json"]["replacements"] >= 2, e

    rendered = env.run_ok("pptx_render", {"input": d, "dpi": 50})
    names = [o["name"] for o in rendered["outputs"]]
    assert len(names) == 3 and all(n.startswith("slides/slide") and n.endswith(".png") for n in names)


def test_excel_tools(env):
    spec = {"defined_names": {"Vals": "'데이터'!$B$2:$B$3"}, "sheets": [{
        "name": "데이터",
        "rows": [["항목", "값"], ["가", 10], ["나", {"value": 20, "bold": True, "format": "0.00"}],
                 ["합계", {"formula": "SUM(B2:B3)"}]],
        "column_widths": {"A": 20}, "freeze_panes": "A2", "merges": ["D1:E1"],
        "conditional_formats": [{"range": "B2:B3", "type": "cell_is", "operator": "greaterThan", "formula": ["15"]}],
        "charts": [{"type": "bar", "data": "B1:B3", "categories": "A2:A3", "anchor": "G2"}],
        "validations": [{"range": "C2:C3", "type": "list", "formula1": "\"예,아니오\""}],
        "tables": [{"name": "T1", "range": "A1:B3"}],
        "cells": {"D1": {"value": "메모", "note": "노트"}},
    }]}
    env.run_ok("xlsx_create", {"output": "b.xlsx", "spec": spec})
    b = env.promote("b.xlsx", "x/b.xlsx")

    sheets = env.run_ok("xlsx_read", {"input": b})["json"]
    assert sheets["sheets"][0]["name"] == "데이터"
    rows = env.run_ok("xlsx_read", {"input": b, "mode": "json", "sheet": "데이터"})["json"]["rows"]
    assert rows[0] == ["항목", "값", None, "메모", None]
    assert env.run_ok("xlsx_read", {"input": b, "mode": "formulas"})["json"]["formulas"][0]["formula"] == "=SUM(B2:B3)"
    assert "항목" in env.run_ok("xlsx_read", {"input": b, "mode": "csv"})["stdout"]
    env.run_ok("xlsx_read", {"input": b, "mode": "notes"})
    env.run_ok("xlsx_read", {"input": b, "mode": "names", "dataOnly": True})

    env.run_ok("xlsx_to_csv", {"input": b, "output": "b.csv", "encoding": "utf-8-sig", "delimiter": ";"})
    csv_rel = env.promote("b.csv", "x/b.csv")
    env.run_ok("csv_to_xlsx", {"input": csv_rel, "output": "c.xlsx", "delimiter": ";", "encoding": "utf-8-sig",
                               "sheetName": "가져오기"})
    assert load_workbook(env.out("c.xlsx")).sheetnames == ["가져오기"]

    e = env.run_ok("xlsx_edit", {
        "input": b, "output": "e.xlsx", "sheet": "데이터",
        "copySheet": [{"from": "데이터", "to": "백업"}],
        "set": [{"cell": "B2", "value": "-15"}, {"cell": "C5", "value": "=B2*2"}],
        "append": [["다", 30]], "note": [{"cell": "A1", "text": "메모", "author": "나"}],
        "hyperlink": [{"cell": "A6", "url": "https://example.com", "text": "링크"}],
        "defineName": [{"name": "Two", "ref": "'데이터'!$B$2"}], "deleteName": ["Vals"],
        "protect": {"unlock": ["B2:B9"]}, "recalc": True,
    })
    assert e["json"]["ok"] is True
    ws = load_workbook(env.out("e.xlsx"))["데이터"]
    assert ws["B2"].value == -15 and ws["C5"].value == "=B2*2"

    rs = env.run_ok("xlsx_restructure", {"input": b, "output": "r.xlsx", "op": "insert_rows", "index": 2, "count": 1})
    assert rs["json"]["op"] == "insert"
    env.run_ok("xlsx_restructure", {"input": b, "output": "r2.xlsx", "op": "delete_cols", "index": "C"})

    rc = env.run_ok("xlsx_recalc", {"input": b, "output": "rc.xlsx"})
    assert rc["json"]["recalculated"] is True
    assert rc["json"]["formula_cells"] == rc["json"]["with_cached_values"] >= 1
    assert load_workbook(env.out("rc.xlsx"), data_only=True)["데이터"]["B4"].value == 30


def test_pdf_tools(env, png):
    env.run_ok("pdf_create", {"output": "k.pdf", "spec": {"elements": [
        {"type": "heading", "text": "제목"}, {"type": "paragraph", "text": "본문"},
        {"type": "image", "path": png, "width": 100}, {"type": "pagebreak"},
        {"type": "paragraph", "text": "둘째 쪽"}]}})
    k = env.promote("k.pdf", "pdf/k.pdf")
    assert env.run_ok("pdf_read", {"input": k})["json"]["page_count"] == 2
    meta = env.run_ok("pdf_read", {"input": k, "mode": "meta"})["json"]
    assert meta["encrypted"] is False and meta["likely_scanned_pages"] == []
    env.run_ok("pdf_read", {"input": k, "mode": "tables", "csvDir": "tables"})

    imgs = env.run_ok("pdf_page_image", {"input": k, "pages": "1-2", "dpi": 50})
    assert [o["name"] for o in imgs["outputs"]] == ["pages/page001.png", "pages/page002.png"]

    m = env.run_ok("pdf_merge", {"inputs": [k, k], "output": "m.pdf", "bookmarks": True})
    assert m["json"]["page_count"] == 4
    m_rel = env.promote("m.pdf", "pdf/m.pdf")
    s = env.run_ok("pdf_split", {"input": m_rel, "output": "s.pdf", "pages": "1,3-", "rotate": 90, "compress": True})
    assert s["json"]["page_count"] == 3
    env.run_ok("pdf_watermark", {"input": k, "stamp": k, "output": "w.pdf", "under": True})
    env.run_ok("pdf_stamp", {"input": k, "output": "st.pdf", "image": png, "x": 10, "y": 10, "width": 50,
                             "pages": "1", "opacity": 0.5})

    form = {"title": "신청서", "fields": [
        {"name": "surname", "type": "text", "label": "성명", "label_box": [72, 700, 150, 714],
         "entry_box": [160, 696, 400, 716]},
        {"name": "agree", "type": "checkbox", "label": "동의", "entry_box": [160, 658, 176, 674]},
        {"name": "color", "type": "radio", "options": ["red", "blue"], "entry_box": [160, 616, 400, 636], "value": "red"},
        {"name": "size", "type": "dropdown", "options": ["S", "L"], "entry_box": [160, 576, 300, 596]},
    ]}
    env.run_ok("pdf_make_form", {"output": "f.pdf", "spec": form})
    f = env.promote("f.pdf", "pdf/f.pdf")
    fields = env.run_ok("pdf_read", {"input": f, "mode": "fields"})["json"]["fields"]
    assert set(fields) == {"surname", "agree", "color", "size"}
    ff = env.run_ok("pdf_fill_form", {"input": f, "output": "ff.pdf", "fields": {"surname": "Kim", "agree": True}})
    assert ff["json"]["filled"] == ["agree", "surname"]
    env.run_ok("pdf_fill_form", {"input": f, "output": "ff2.pdf", "fields": {"surname": "Lee"}, "flatten": True})

    sm = env.run_ok("pdf_meta", {"input": k, "mode": "set", "output": "mt.pdf", "title": "제목", "author": "작성자"})
    assert sm["json"]["set"] == {"Title": "제목", "Author": "작성자"}
    assert pypdf.PdfReader(str(env.out("mt.pdf"))).metadata.title == "제목"
    env.run_ok("pdf_meta", {"input": k, "mode": "clear", "output": "cl.pdf"})
    (env.files / "pdf" / "data.csv").write_text("a,b\n1,2\n")
    env.run_ok("pdf_meta", {"input": k, "mode": "attach", "output": "at.pdf", "attachment": "pdf/data.csv"})
    at = env.promote("at.pdf", "pdf/at.pdf")
    assert env.run_ok("pdf_meta", {"input": at, "mode": "list_attachments"})["json"]["attachments"] == ["data.csv"]
    ex = env.run_ok("pdf_meta", {"input": at, "mode": "extract_attachments", "outputDir": "att"})
    assert [o["name"] for o in ex["outputs"]] == ["att/data.csv"]

    enc = env.run_ok("pdf_secure", {"input": k, "output": "enc.pdf", "mode": "encrypt", "userPassword": "-비밀 123"})
    assert "비밀" not in enc["stdout"] + enc["stderr"]
    e_rel = env.promote("enc.pdf", "pdf/enc.pdf")
    assert pypdf.PdfReader(str(env.files / e_rel)).is_encrypted
    assert env.run_ok("pdf_read", {"input": e_rel, "mode": "meta"})["json"]["encrypted"] is True
    env.run_ok("pdf_secure", {"input": e_rel, "output": "dec.pdf", "mode": "decrypt", "password": "-비밀 123"})
    assert not pypdf.PdfReader(str(env.out("dec.pdf"))).is_encrypted
    wrong = env.run("pdf_secure", {"input": e_rel, "output": "dec2.pdf", "mode": "decrypt", "password": "x"})
    assert wrong["ok"] is False and wrong["error"]["code"] == "TOOL_FAILED"


def test_office_convert_formats(env):
    env.run_ok("xlsx_create", {"output": "s.xlsx", "spec": {"sheets": [{"name": "S", "rows": [["표", 1]]}]}})
    s = env.promote("s.xlsx", "c/s.xlsx")
    env.run_ok("office_convert", {"input": s, "output": "s.pdf", "format": "pdf"})
    env.run_ok("office_convert", {"input": s, "output": "s2.xlsx", "format": "xlsx"})
    env.run_ok("docx_create", {"output": "w.docx", "spec": {"blocks": [{"type": "paragraph", "text": "변환"}]}})
    w = env.promote("w.docx", "c/w.docx")
    env.run_ok("office_convert", {"input": w, "output": "w2.docx", "format": "docx"})
    assert Document(env.out("w2.docx")).paragraphs[0].text == "변환"
    bad = env.reject("office_convert", {"input": w, "output": "w.pptx", "format": "pptx"})
    assert bad.code == "INVALID_ARGS"
