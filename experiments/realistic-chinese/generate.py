"""Generate entirely synthetic Chinese depot acceptance records."""
import argparse
from pathlib import Path
from zipfile import ZipFile

from PIL import Image, ImageDraw, ImageFont
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas

PROSE = [
    "东湾虚构仓库冷链交接验收",
    "验收编号：CW-261217-A；值守点：北侧配电间。",
    "黄灯闪烁时只记录温度，不重置控制器。",
    "关键证据：青槐回传已经完成，备用传感器未启用。",
    "夜班复核应翻回本次扫描原件第 1 页。",
]
ROWS = [
    ("批次号", "仓位", "样本数", "超限数", "温差"),
    ("AC41", "南一", "120", "3", "2.05"),
    ("AC42", "南二", "120", "0", "2.50"),
    ("AC43", "北一", "105", "5", "2.05"),
    ("AC44", "北二", "150", "2", "0.25"),
    ("AC45", "东一", "110", "3", "0.52"),
    ("AC46", "东二", "101", "0", "2.25"),
]
TABLE_TITLE = "批次对照明细"
FORMULA = ["夜班温差计算记录", "平均温差 = (2.05 + 2.50 + 0.25) / 3",
           "判定式：R = (8 / 120) * 100%", "按区间上限判断，不得按整数四舍五入。"]

def build(out, fontpath, index):
    out.mkdir(parents=True, exist_ok=True)
    font = ImageFont.truetype(str(fontpath), 41, index=index)
    header = ImageFont.truetype(str(fontpath), 49, index=index)
    images = []
    for page, lines in enumerate((PROSE, [TABLE_TITLE], FORMULA), 1):
        im = Image.new("RGB", (1420, 970), "white")
        draw = ImageDraw.Draw(im)
        for i, line in enumerate(lines):
            draw.text((72, 78 + i * 115), line, font=header if not i else font, fill="#20262d")
        if page == 2:
            xs = [72, 330, 555, 790, 1020, 1340]
            for row, values in enumerate(ROWS):
                y = 185 + 92 * row
                if row == 0:
                    draw.rectangle((xs[0], y, xs[-1], y+92), fill="#dce7ef")
                for col, value in enumerate(values):
                    draw.text((xs[col]+20, y+15), value, font=font, fill="#20262d")
                draw.line((xs[0], y, xs[-1], y), fill="#35404a", width=2)
            y_end = 185 + 92 * len(ROWS)
            draw.line((xs[0], y_end, xs[-1], y_end), fill="#35404a", width=2)
            for x in xs:
                draw.line((x, 185, x, y_end), fill="#35404a", width=2)
        im.save(out / f"page-{page}.png")
        images.append(im)
    images[0].save(out / "scan.pdf", save_all=True, append_images=images[1:], resolution=180)
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    doc = canvas.Canvas(str(out / "native.pdf"), pagesize=(600, 840), invariant=True)
    for lines in [PROSE, [TABLE_TITLE] + ["    ".join(r) for r in ROWS], FORMULA]:
        doc.setFont("STSong-Light", 15)
        for i, line in enumerate(lines):
            doc.drawString(55, 780 - 46 * i, line)
        doc.showPage()
    doc.save()
    (out / "memo.html").write_text('<meta charset="utf-8"><h1>设备交接备忘</h1><p>银竹备件交接只需要双人签注。</p>', encoding="utf-8")
    with ZipFile(out / "schedule.docx", "w") as f:
        f.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        f.writestr("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        f.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>蓝杉巡检安排：周四验收。</w:t></w:r></w:p></w:body></w:document>')

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("out", type=Path)
    p.add_argument("--font", type=Path, default=Path("/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc"))
    p.add_argument("--font-index", type=int, default=2)
    a = p.parse_args()
    build(a.out, a.font, a.font_index)
