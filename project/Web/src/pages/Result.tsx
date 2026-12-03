import { useNavigate, useParams, Link } from "react-router-dom";
import Layout from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { Smile, Meh, Frown, AlertOctagon, RotateCcw, Home, Volume2, Activity, Download, QrCode } from "lucide-react";
import { loadDownloadBundle, loadResults, type StepResult } from "@/lib/aiService";

type ResultType = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "E + F" | "E + G" | "E + H" | "F + H" | "G + I" | "D + A" | "D + B" | "D + C" | "D + E" | "D + F" | "D + G" | "D + H" | "D + I" | "D + J" | "J + G" | "error";

const config: Record<ResultType, {
  label: string;
  Icon: typeof Smile;
  color: string;
  bg: string;
  message: string;
}> = {
  A: {
    label: "Good",
    Icon: Smile,
    color: "hsl(var(--success))",
    bg: "bg-success/10",
    message: "ภาพรวมเสียงปอดอยู่ในเกณฑ์ปกติ  (Vesicular)",
  },
  B: {
    label: "Good",
    Icon: Smile,
    color: "hsl(var(--success))",
    bg: "bg-success/10",
    message: "ไม่พบเสียงผิดปกติแบบเด่นชัด (Normal)",
  },
  C: {
    label: "Warning ควรปรึกษาแพทย์",
    Icon: Meh,
    color: "hsl(var(--warning))",
    bg: "bg-warning/10",
    message: "พบรูปแบบเสียงที่ต่างจากปกติ แนะนำติดตาม/ประเมินเพิ่มเติม (Bronchial)",
  },
  D: {
    label: "Bad พบแพทย์ด่วน",
    Icon: Frown,
    color: "hsl(var(--destructive))",
    bg: "bg-destructive/10",
    message: "พบเสียงแหลมคล้ายอุดกั้นทางเดินหายใจส่วนบน แนะนำให้พบแพทย์/ผู้เชี่ยวชาญโดยเร็ว (Stridor)",
  },
  E: {
    label: "Warning ควรปรึกษาแพทย์",
    Icon: Meh,
    color: "hsl(var(--warning))",
    bg: "bg-warning/10",
    message: "พบเสียงหวีดค่ะ อาจเกี่ยวกับหลอดลมตีบ แนะนำสังเกตอาการและประเมินเพิ่มเติม (Wheeze)",
  },
  F: {
    label: "Warning ควรปรึกษาแพทย์",
    Icon: Meh,
    color: "hsl(var(--warning))",
    bg: "bg-warning/10",
    message: "พบเสียงครืดคราดค่ะ อาจมีเสมหะ/การอุดกั้น แนะนำประเมินเพิ่มเติม (Rhonchi)",
  },
  G: {
    label: "Warning ควรปรึกษาแพทย์",
    Icon: Meh,
    color: "hsl(var(--warning))",
    bg: "bg-warning/10",
    message: "พบเสียงแตกละเอียดค่ะ แนะนำติดตาม/ตรวจเพิ่มเติมเพื่อความมั่นใจ (Fine Crackles)",
  },
  H: {
    label: "Bad พบแพทย์ด่วน",
    Icon: Frown,
    color: "hsl(var(--destructive))",
    bg: "bg-destructive/10",
    message: "พบเสียงแตกหยาบค่ะ ถ้ามีหอบ/ไข้/เหนื่อย แนะนำพบแพทย์ (Coarse Crackles)",
  },
  I: {
    label: "Bad พบแพทย์ด่วน",
    Icon: Frown,
    color: "hsl(var(--destructive))",
    bg: "bg-destructive/10",
    message: "พบเสียงเสียดสีค่ะ ถ้ามีเจ็บหน้าอก/หายใจลำบาก แนะนำพบแพทย์ (Pleural Rub)",
  },
  J: {
    label: "Warning ควรปรึกษาแพทย์",
    Icon: Meh,
    color: "hsl(var(--warning))",
    bg: "bg-warning/10",
    message: "พบเสียงสั้นคล้าย squeak ค่ะ แนะนำประเมินเพิ่มเติม (Squawks)",
  },
  "E + F": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "พบทั้งเสียงหวีดและเสียงครืดคราด แนะนำประเมินเพิ่มเติม" },
  "E + G": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "พบหลายกลไกพร้อมกัน แนะนำตรวจเพิ่มเติมเพื่อความปลอดภัย" },
  "E + H": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "พบเสียงหวีดร่วมเสียงแตกหยาบ แนะนำพบแพทย์ถ้ามีหอบ/ไข้/เหนื่อย" },
  "F + H": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "เหมือนมีเสมหะร่วมกับเสียงแตก แนะนำตรวจเพิ่ม" },
  "G + I": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "พบเสียงแตกและเสียงเสียดสีร่วมกัน แนะนำพบแพทย์เพื่อประเมินสาเหตุ" },
  "D + A": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "เสียงปอดของคุณผิดปกติ (Stridor + Normal) มีความเสี่ยงเป็น croup/สิ่งแปลกปลอม/บวมกล่องเสียง" },
  "D + B": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "เสียงปอดของคุณผิดปกติ (Stridor + Normal) มีความเสี่ยงเป็น croup/สิ่งแปลกปลอม/บวมกล่องเสียง" },
  "D + C": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "เสียงปอดของคุณผิดปกติ (Stridor + Atelectasis) มีความเสี่ยงเป็น croup/สิ่งแปลกปลอม/บวมกล่องเสียง + atelectasis" },
  "D + E": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "เสียงปอดของคุณผิดปกติ (Stridor + Wheezing) มีความเสี่ยงเป็น croup/สิ่งแปลกปลอม/บวมกล่องเสียง + Asthma/COPD" },
  "D + F": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "เสียงปอดของคุณผิดปกติ (Stridor + Rhonchi) มีความเสี่ยงเป็น croup/สิ่งแปลกปลอม/บวมกล่องเสียง + bronchitis/เสมหะ" },
  "D + G": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "เสียงปอดของคุณผิดปกติ (Stridor + Fine Crackles) มีความเสี่ยงเป็น croup/สิ่งแปลกปลอม/บวมกล่องเสียง + pulmonary edema/CHF" },
  "D + H": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "เสียงปอดของคุณผิดปกติ (Stridor + Coarse Crackles) มีความเสี่ยงเป็น croup/สิ่งแปลกปลอม/บวมกล่องเสียง + pneumonia" },
  "D + I": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "เสียงปอดของคุณผิดปกติ (Stridor + Pleural Friction Rub) มีความเสี่ยงเป็น croup/สิ่งแปลกปลอม/บวมกล่องเสียง + pleurisy" },
  "D + J": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "เสียงปอดของคุณผิดปกติ (Stridor + Squawks) มีความเสี่ยงเป็น croup/สิ่งแปลกปลอม/บวมกล่องเสียง + hypersensitivity pneumonitis" },
  "J + G": { label: "Bad พบแพทย์ด่วน", Icon: Frown, color: "hsl(var(--destructive))", bg: "bg-destructive/10", message: "พบเสียงสั้นร่วมกับเสียงแตก แนะนำประเมินเพิ่มเติม" },
  error: {
    label: "Error",
    Icon: AlertOctagon,
    color: "hsl(var(--destructive))",
    bg: "bg-destructive/10",
    message: "โปรดลองใหม่อีกครั้ง ระบบไม่สามารถวิเคราะห์เสียงได้",
  },
};

const STEP_LABELS = ["อก ขวา บน", "อก ซ้าย บน", "อก ขวา ล่าง", "อก ซ้าย ล่าง"];
const SEV_COLOR: Record<string, string> = {
  Good: "text-success",
  Warning: "text-yellow-500",
  Bad: "text-destructive",
};
const SEV_BG: Record<string, string> = {
  Good: "bg-success/10 border-success/30",
  Warning: "bg-yellow-500/10 border-yellow-500/30",
  Bad: "bg-destructive/10 border-destructive/30",
};

// ── Audio Player Component ──────────────────────────────────────────────────
const AudioPlayer = ({ url, label }: { url: string; label: string }) => (
  <div className="mt-3 pt-3 border-t border-border/40">
    <div className="flex items-center gap-2 mb-2">
      <Volume2 className="w-3.5 h-3.5 text-muted-foreground" />
      <span className="text-xs text-muted-foreground font-medium">{label}</span>
    </div>
    <audio
      controls
      src={url}
      className="w-full h-9 rounded-lg"
      style={{ accentColor: "hsl(var(--primary))" }}
      preload="metadata"
    />
  </div>
);

const Result = () => {
  const { type = "A" } = useParams();
  const navigate = useNavigate();
  const r = config[type as ResultType] || config.A;
  const { Icon } = r;

  const results: StepResult[] = (() => { try { return loadResults(); } catch { return []; } })();
  const hasRealData = results.length > 0;

  // Full combined recording URL (saved before splitting in Analyzing.tsx)
  const combinedAudioUrl = typeof window !== "undefined"
    ? sessionStorage.getItem("lung_sound_combined") ?? null
    : null;

  // Fallback: if no combined URL, try first session entry
  const sessionRaw = typeof window !== "undefined" ? sessionStorage.getItem("auscura_session") : null;
  const sessionData: Record<number, { url: string; name: string }> = (() => {
    try { return sessionRaw ? JSON.parse(sessionRaw) : {}; } catch { return {}; }
  })();
  const fallbackAudioUrl = combinedAudioUrl ?? (Object.values(sessionData)[0]?.url ?? null);

  // Sort results worst → best for display
  const sortedResults = [...results].sort((a, b) => {
    const rank: Record<string, number> = { Good: 0, Warning: 1, Bad: 2 };
    const rankA = a.prediction ? (rank[a.prediction.severity] ?? 0) : -1;
    const rankB = b.prediction ? (rank[b.prediction.severity] ?? 0) : -1;
    return rankB - rankA;
  });

  const worstResult = sortedResults[0] ?? null;

  // Download bundle (filtered WAV + Auscura PDF + reference WAV) created after analysis.
  // The download button is always shown for a real result; if the bundle is missing,
  // the download page can build it again from this tab's recording.
  const canDownload = type !== "error";
  const downloadBundle = canDownload ? loadDownloadBundle() : null;

  // Determine if we have multiple distinct audio URLs (per-step mode)
  const audioEntries = Object.entries(sessionData) as [string, { url: string; name: string }][];
  const hasMultipleAudio = audioEntries.length > 1;

  return (
    <Layout>
      <div className="max-w-3xl mx-auto animate-fade-up">
        <div className="text-center mb-8">
          <div className="text-xs uppercase tracking-[0.3em] text-muted-foreground mb-2">ผลการวิเคราะห์</div>
          <h1 className="text-5xl font-bold">สรุปผลตรวจเสียงปอด</h1>
        </div>

        {/* Overall result card */}
        <div className="bg-card rounded-3xl p-12 shadow-elegant border border-border/50 text-center mb-8">
          <div
            className={`mx-auto w-40 h-40 rounded-full ${r.bg} flex items-center justify-center mb-8 animate-fade-up`}
            style={{ animationDelay: "0.1s" }}
          >
            <Icon className="w-24 h-24" style={{ color: r.color }} strokeWidth={1.5} />
          </div>

          <div
            className="inline-block px-6 py-2 rounded-full text-sm font-bold uppercase tracking-wider mb-6"
            style={{ backgroundColor: r.color, color: "white" }}
          >
            {r.label}
          </div>

          <p className="text-2xl text-foreground leading-relaxed max-w-xl mx-auto mb-4">
            {hasRealData
              ? sortedResults.find((s) => s.prediction)?.prediction?.result_message ?? r.message
              : r.message}
          </p>

          {canDownload && (
            <Button asChild size="lg" className="gradient-hero h-12 px-8 mt-4 shadow-soft">
              <Link to="/download">
                <Download className="mr-2 w-5 h-5" /> ดาวน์โหลดผลตรวจ (PDF / ไฟล์เสียง / QR Code)
              </Link>
            </Button>
          )}

          {type === "error" && (
            <Button
              size="lg"
              onClick={() => navigate("/")}
              className="gradient-hero h-12 px-8 mt-6"
            >
              <Home className="mr-2 w-4 h-4" /> กลับหน้าแรก
            </Button>
          )}
        </div>

        {/* Single full-recording audio player + overall findings summary */}
        {hasRealData && (
          <div className="mb-8 animate-fade-up" style={{ animationDelay: "0.2s" }}>

            {/* ── Full recording player ── */}
            {fallbackAudioUrl && (
              <div className="bg-card rounded-2xl border border-border/50 shadow-elegant p-5 mb-4">
                <div className="flex items-center gap-2 mb-3">
                  <Volume2 className="w-4 h-4 text-primary" />
                  <span className="text-sm font-semibold text-foreground">เสียงปอดทั้งหมด (~20 วินาที)</span>
                </div>
                <audio
                  controls
                  src={fallbackAudioUrl}
                  className="w-full h-10 rounded-lg"
                  style={{ accentColor: "hsl(var(--primary))" }}
                  preload="metadata"
                />
              </div>
            )}

            {/* ── Per-position summary table ── */}
            <div className="bg-card rounded-2xl border border-border/50 shadow-elegant overflow-hidden">
              <div className="px-5 py-3 border-b border-border/40">
                <h2 className="text-base font-bold text-foreground">สรุปผลแต่ละตำแหน่ง</h2>
              </div>
              <div className="divide-y divide-border/30">
                {[...results].sort((a, b) => a.step - b.step).map((res) => {
                  const posNumber = res.step + 1;
                  const stepLabel = STEP_LABELS[res.step] ?? `จุดที่ ${posNumber}`;
                  const sevBg  = res.prediction ? SEV_BG[res.prediction.severity]  : "border-border";
                  const sevCol = res.prediction ? SEV_COLOR[res.prediction.severity]: "text-muted-foreground";

                  return (
                    <div key={res.step} className="flex items-center gap-4 px-5 py-3.5">
                      {/* Position number */}
                      <div className={`w-7 h-7 rounded-full flex-shrink-0 flex items-center justify-center text-xs font-bold text-white
                        ${res.prediction?.severity === "Bad" ? "bg-destructive" :
                          res.prediction?.severity === "Warning" ? "bg-yellow-500" : "bg-success"}`}>
                        {posNumber}
                      </div>

                      {/* Position name */}
                      <div className="w-24 flex-shrink-0">
                        <div className="text-xs text-muted-foreground">{stepLabel}</div>
                      </div>

                      {/* Sound type */}
                      <div className="flex-1">
                        <span className="text-sm font-semibold text-foreground">
                          {res.prediction ? res.prediction.type : res.error ? "Error" : "—"}
                        </span>
                      </div>

                      {/* Severity badge */}
                      {res.prediction && (
                        <div className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${sevBg} ${sevCol}`}>
                          {res.prediction.label}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {canDownload && (
          <div
            className="mb-6 bg-card rounded-2xl border border-primary/30 shadow-elegant p-5 flex flex-col sm:flex-row items-center gap-4 animate-fade-up"
            style={{ animationDelay: "0.3s" }}
          >
            <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center flex-shrink-0">
              <QrCode className="w-6 h-6 text-primary" />
            </div>
            <div className="flex-1 text-center sm:text-left">
              <div className="font-bold text-foreground">ดาวน์โหลดผลตรวจ</div>
              <div className="text-sm text-muted-foreground">
                {downloadBundle
                  ? "รายงาน PDF · ไฟล์เสียงที่ผ่านการกรอง · เสียงปอดปกติสำหรับเปรียบเทียบ (มี QR Code)"
                  : "ยังไม่ได้สร้างไฟล์ดาวน์โหลด — กดเพื่อสร้างรายงาน PDF และไฟล์เสียงพร้อม QR Code"}
              </div>
            </div>
            <Button asChild size="lg" className="gradient-hero h-12 px-6">
              <Link to="/download">
                <Download className="mr-2 w-5 h-5" /> ไปหน้าดาวน์โหลด
              </Link>
            </Button>
          </div>
        )}

        <div className="mt-4 text-center">
          <Button
            asChild
            size="lg"
            variant="outline"
            className="h-14 px-10 text-base font-semibold border-2 border-primary text-primary hover:bg-primary hover:text-primary-foreground transition-smooth"
          >
            <Link to="/">
              <RotateCcw className="mr-2 w-5 h-5" /> ทดสอบอีกครั้ง
            </Link>
          </Button>
        </div>
      </div>
    </Layout>
  );
};

export default Result;
