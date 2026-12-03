"""
Auscura PDF Report Generator
Generates an Auscura-formatted A4 screening report in PDF with Thai text shaping.
"""
from datetime import datetime
import os
from typing import Any, Dict, List, Optional, Tuple
from fpdf import FPDF

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
LOGO_PATH = os.path.join(SCRIPT_DIR, "assets", "auscura_logo.png")

FONTS_DIR = os.path.join(SCRIPT_DIR, "assets", "fonts")

# Kanit = the same font the Auscura web app uses (index.html / index.css).
# Body 400 → Regular, UI labels (font-semibold) → SemiBold, headings (h1–h4, 700) → Bold.
KANIT_REGULAR = os.path.join(FONTS_DIR, "Kanit-Regular.ttf")
KANIT_SEMIBOLD = os.path.join(FONTS_DIR, "Kanit-SemiBold.ttf")
KANIT_BOLD = os.path.join(FONTS_DIR, "Kanit-Bold.ttf")

# Fallbacks only used if the bundled Kanit files are missing.
FONT_CANDIDATES: List[Tuple[str, str]] = [
    (r"C:\Windows\Fonts\LeelawUI.ttf", r"C:\Windows\Fonts\LeelaUIb.ttf"),
    (r"C:\Windows\Fonts\tahoma.ttf", r"C:\Windows\Fonts\tahomabd.ttf"),
    ("/usr/share/fonts/truetype/noto/NotoSansThai-Regular.ttf", "/usr/share/fonts/truetype/noto/NotoSansThai-Bold.ttf"),
    ("/usr/share/fonts/truetype/tlwg/Garuda.ttf", "/usr/share/fonts/truetype/tlwg/Garuda-Bold.ttf"),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
]

STEP_TITLES = [
    "1. อก ขวา บน (RUL)",
    "2. อก ซ้าย บน (LUL)",
    "3. อก ขวา ล่าง (RLL)",
    "4. อก ซ้าย ล่าง (LLL)",
]

SEVERITY_COLORS: Dict[str, Tuple[int, int, int]] = {
    "Good": (22, 163, 74),
    "Warning": (217, 119, 6),
    "Bad": (220, 38, 38),
}


def _resolve_fonts() -> Tuple[Optional[str], Optional[str]]:
    for regular, bold in FONT_CANDIDATES:
        if os.path.exists(regular):
            return regular, bold if os.path.exists(bold) else regular
    return None, None


def _severity_label(severity: str) -> str:
    if severity == "Good":
        return "Good (ปกติ)"
    if severity == "Warning":
        return "Warning (ควรปรึกษาแพทย์)"
    if severity == "Bad":
        return "Bad (พบแพทย์ด่วน)"
    return severity or "-"


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _gender_label(gender: str) -> str:
    g = (gender or "").strip().lower()
    if g == "male":
        return "ชาย"
    if g == "female":
        return "หญิง"
    return gender or "-"


def generate_auscura_pdf(
    output_path: str,
    session_id: str,
    patient: Dict[str, Any],
    overall: Dict[str, Any],
    steps: List[Dict[str, Any]],
    created_at: Optional[str] = None,
) -> str:
    """Render an Auscura-format A4 PDF report to `output_path` and return the path."""
    pdf = FPDF(orientation="P", unit="mm", format="A4")
    pdf.set_auto_page_break(auto=True, margin=16)
    pdf.add_page()

    if all(os.path.exists(p) for p in (KANIT_REGULAR, KANIT_SEMIBOLD, KANIT_BOLD)):
        pdf.add_font("AuscuraFont", "", KANIT_REGULAR)
        pdf.add_font("AuscuraFont", "B", KANIT_SEMIBOLD)
        pdf.add_font("AuscuraHeading", "", KANIT_BOLD)
        font_family = "AuscuraFont"
        heading_family = "AuscuraHeading"
        pdf.set_text_shaping(True)
    else:
        reg_font, bold_font = _resolve_fonts()
        if reg_font:
            pdf.add_font("AuscuraFont", "", reg_font)
            pdf.add_font("AuscuraFont", "B", bold_font or reg_font)
            font_family = "AuscuraFont"
            pdf.set_text_shaping(True)
        else:
            font_family = "Helvetica"
        heading_family = font_family

    def set_heading(size: float) -> None:
        if heading_family == font_family:
            pdf.set_font(font_family, "B", size)
        else:
            pdf.set_font(heading_family, "", size)

    # ── Top Header Banner ───────────────────────────────────────────────────
    pdf.set_fill_color(18, 122, 137)
    pdf.rect(0, 0, 210, 34, style="F")

    if os.path.exists(LOGO_PATH):
        pdf.image(LOGO_PATH, x=12, y=4, h=26)

    pdf.set_xy(54, 7)
    pdf.set_text_color(255, 255, 255)
    set_heading(18)
    pdf.cell(0, 9, "Auscura · รายงานผลคัดกรองเสียงปอดด้วย AI", new_x="LMARGIN", new_y="NEXT")

    pdf.set_x(54)
    pdf.set_font(font_family, "", 10)
    pdf.cell(0, 6, "AI-Powered Lung Sound Screening Report (Auscura Official Format)", new_x="LMARGIN", new_y="NEXT")

    # ── Metadata Box ────────────────────────────────────────────────────────
    timestamp_str = created_at or datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    age_str = f"{patient.get('age')} ปี" if str(patient.get("age", "")).strip() else "-"
    gender_str = _gender_label(str(patient.get("gender", "")))

    pdf.set_y(42)
    pdf.set_fill_color(244, 249, 250)
    pdf.set_draw_color(210, 228, 232)
    pdf.rect(12, 42, 186, 20, style="DF")

    pdf.set_text_color(30, 41, 59)
    pdf.set_font(font_family, "B", 10)
    pdf.set_xy(16, 45)
    pdf.cell(90, 6, f"รหัสผลตรวจ: {session_id}")
    pdf.cell(0, 6, f"วันที่ตรวจ: {timestamp_str}", new_x="LMARGIN", new_y="NEXT")

    pdf.set_x(16)
    pdf.set_font(font_family, "", 10)
    pdf.cell(90, 6, f"อายุผู้รับการตรวจ: {age_str}")
    pdf.cell(0, 6, f"เพศ: {gender_str}", new_x="LMARGIN", new_y="NEXT")

    # ── Overall Diagnosis Card ──────────────────────────────────────────────
    severity = str(overall.get("severity") or "Good")
    sev_rgb = SEVERITY_COLORS.get(severity, (18, 122, 137))
    overall_label = str(overall.get("label") or "-")
    overall_type = str(overall.get("type") or "-")
    overall_msg = str(overall.get("result_message") or "-")
    overall_desc = str(overall.get("description") or "")
    clinical_note = str(overall.get("clinical_note") or "")

    pdf.set_y(68)
    pdf.set_text_color(18, 122, 137)
    set_heading(12)
    pdf.cell(0, 8, "สรุปผลการวิเคราะห์ภาพรวม", new_x="LMARGIN", new_y="NEXT")

    # Keep the report on one A4 page even if a caller sends very long text.
    overall_msg = _clip(overall_msg, 300)
    overall_desc = _clip(overall_desc, 300)
    clinical_note = _clip(clinical_note, 300)

    card_top = pdf.get_y() + 1

    # Severity Badge
    pdf.set_xy(16, card_top + 4)
    pdf.set_fill_color(*sev_rgb)
    pdf.set_text_color(255, 255, 255)
    pdf.set_font(font_family, "B", 10)
    badge_text = f"  {_severity_label(severity)}   |   Code: {overall_label}  "
    pdf.cell(85, 7, badge_text, fill=True)

    pdf.set_xy(105, card_top + 4)
    pdf.set_text_color(30, 41, 59)
    pdf.set_font(font_family, "B", 11)
    pdf.cell(0, 7, f"ประเภทเสียง: {overall_type}", new_x="LMARGIN", new_y="NEXT")

    pdf.set_xy(16, card_top + 14)
    pdf.set_font(font_family, "B", 11)
    pdf.set_text_color(15, 23, 42)
    pdf.multi_cell(178, 6, f"คำแนะนำ: {overall_msg}", align="L")

    if overall_desc:
        pdf.set_x(16)
        pdf.set_font(font_family, "", 9.5)
        pdf.set_text_color(71, 85, 105)
        pdf.multi_cell(178, 5.5, f"ลักษณะเสียง: {overall_desc}", align="L")

    if clinical_note:
        pdf.set_x(16)
        pdf.set_font(font_family, "", 9.5)
        pdf.set_text_color(71, 85, 105)
        pdf.multi_cell(178, 5.5, f"หมายเหตุทางคลินิก: {clinical_note}", align="L")

    # Card border grows with its content (min 46 mm); drawn last so it wraps the text.
    card_height = max(46.0, pdf.get_y() - card_top + 4)
    pdf.set_draw_color(*sev_rgb)
    pdf.set_line_width(0.6)
    pdf.rect(12, card_top, 186, card_height, style="D")
    pdf.set_line_width(0.2)

    # ── Per-Position Table ──────────────────────────────────────────────────
    pdf.set_y(card_top + card_height + 7)
    pdf.set_text_color(18, 122, 137)
    set_heading(12)
    pdf.cell(0, 8, "รายละเอียดผลการตรวจแต่ละตำแหน่ง", new_x="LMARGIN", new_y="NEXT")

    col_widths = [48, 50, 34, 28, 26]
    headers = ["ตำแหน่งตรวจ", "ประเภทเสียงที่พบ", "รหัส / ระดับ", "ความถี่เด่น", "ความมั่นใจ"]

    pdf.set_fill_color(18, 122, 137)
    pdf.set_text_color(255, 255, 255)
    pdf.set_font(font_family, "B", 9.5)
    pdf.set_x(12)
    for width, title in zip(col_widths, headers):
        pdf.cell(width, 8, title, border=1, align="C", fill=True)
    pdf.ln()

    sorted_steps = sorted(steps, key=lambda item: item.get("step", 0))
    pdf.set_font(font_family, "", 9.5)

    for idx, item in enumerate(sorted_steps):
        step_idx = int(item.get("step", idx))
        pos_title = STEP_TITLES[step_idx] if 0 <= step_idx < len(STEP_TITLES) else f"ตำแหน่งที่ {step_idx + 1}"
        pred = item.get("prediction") or {}
        if pred:
            sound_type = str(pred.get("type") or "-")
            code_sev = f"{pred.get('label', '-')} ({pred.get('severity', '-')})"
            details = pred.get("details") or {}
            freq_str = str(details.get("dominant_freq_detected") or "-")
            conf_val = pred.get("confidence")
            conf_str = f"{float(conf_val) * 100:.1f}%" if conf_val is not None else "-"
            row_sev = str(pred.get("severity") or "Good")
        else:
            sound_type = "ไม่สามารถวิเคราะห์"
            code_sev = "-"
            freq_str = "-"
            conf_str = "-"
            row_sev = "Bad"

        fill_rgb = (248, 251, 252) if idx % 2 == 0 else (255, 255, 255)
        pdf.set_fill_color(*fill_rgb)
        pdf.set_draw_color(210, 224, 228)
        pdf.set_x(12)

        pdf.set_text_color(30, 41, 59)
        pdf.cell(col_widths[0], 8, pos_title, border=1, fill=True)
        pdf.cell(col_widths[1], 8, sound_type, border=1, fill=True)

        sev_color = SEVERITY_COLORS.get(row_sev, (30, 41, 59))
        pdf.set_text_color(*sev_color)
        pdf.set_font(font_family, "B", 9)
        pdf.cell(col_widths[2], 8, code_sev, border=1, align="C", fill=True)

        pdf.set_text_color(30, 41, 59)
        pdf.set_font(font_family, "", 9)
        pdf.cell(col_widths[3], 8, freq_str, border=1, align="C", fill=True)
        pdf.cell(col_widths[4], 8, conf_str, border=1, align="C", fill=True)
        pdf.ln()

    # ── Filtered Audio Info Box ─────────────────────────────────────────────
    pdf.ln(6)
    box_y = pdf.get_y()
    pdf.set_fill_color(240, 249, 250)
    pdf.set_draw_color(186, 230, 238)
    pdf.rect(12, box_y, 186, 22, style="DF")

    pdf.set_xy(16, box_y + 3)
    pdf.set_text_color(18, 122, 137)
    pdf.set_font(font_family, "B", 10)
    pdf.cell(0, 6, "ข้อมูลไฟล์เสียงที่ผ่านการประมวลผลแล้ว (Final Filtered Audio)", new_x="LMARGIN", new_y="NEXT")

    pdf.set_x(16)
    pdf.set_text_color(51, 65, 85)
    pdf.set_font(font_family, "", 9)
    pdf.multi_cell(
        178,
        5,
        "• ไฟล์เสียงวิเคราะห์และไฟล์ Reference เสียงปอดปกติ (Vesicular Breath) ผ่าน Bandpass Filter (500-2000 Hz) "
        "และ Normalization ที่ 16 kHz Mono PCM WAV เพื่อความคมชัดสำหรับการฟังเปรียบเทียบ",
        align="L",
    )

    # ── Disclaimer Footer ───────────────────────────────────────────────────
    pdf.set_y(270)
    pdf.set_draw_color(226, 232, 240)
    pdf.line(12, 268, 198, 268)
    pdf.set_text_color(185, 28, 28)
    pdf.set_font(font_family, "B", 8.5)
    pdf.cell(
        0,
        5,
        "คำเตือน: ระบบนี้พัฒนาขึ้นเพื่อการศึกษาและคัดกรองเบื้องต้นเท่านั้น ไม่ใช่การวินิจฉัยโรคจริง โปรดปรึกษาแพทย์เพื่อการวินิจฉัยที่ถูกต้อง",
        align="C",
        new_x="LMARGIN",
        new_y="NEXT",
    )
    pdf.set_text_color(100, 116, 139)
    pdf.set_font(font_family, "", 8)
    pdf.cell(0, 5, "© 2026 Auscura · AI-Powered Lung Screening System", align="C")

    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    pdf.output(output_path)
    return output_path
