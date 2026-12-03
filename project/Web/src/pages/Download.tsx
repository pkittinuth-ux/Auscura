import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import Layout from "@/components/Layout";
import { QrCodeBox } from "@/components/QrCodeBox";
import { Button } from "@/components/ui/button";
import {
  ArrowLeft,
  Check,
  Copy,
  Download as DownloadIcon,
  ExternalLink,
  FileAudio,
  FileText,
  Loader2,
  RotateCcw,
  Stethoscope,
} from "lucide-react";
import {
  fetchSessionBundle,
  loadDownloadBundle,
  loadLastResultRoute,
  loadResults,
  rebuildDownloadBundle,
  type DownloadBundle,
} from "@/lib/aiService";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"];

/** Turn the base the browser used to reach the AI service into an absolute URL. */
function resolveBase(base?: string): string {
  if (!base) return "";
  if (base.startsWith("/")) return `${window.location.origin}${base}`;
  return base.replace(/\/+$/, "");
}

function isLocalUrl(url: string): boolean {
  try {
    return LOCAL_HOSTS.includes(new URL(url).hostname);
  } catch {
    return true;
  }
}

function withDownloadFlag(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}download=1`;
}

interface FileItem {
  key: keyof DownloadBundle["files"];
  title: string;
  subtitle: string;
  Icon: typeof FileText;
  kind: "audio" | "pdf";
}

const FILE_ITEMS: FileItem[] = [
  {
    key: "report_pdf",
    title: "รายงานผลวิเคราะห์ (PDF)",
    subtitle: "รายงานผลคัดกรองเสียงปอดฉบับ Auscura พร้อมผลแต่ละตำแหน่ง",
    Icon: FileText,
    kind: "pdf",
  },
  {
    key: "analyzed_audio",
    title: "ไฟล์เสียงที่วิเคราะห์ (ผ่านการกรองแล้ว)",
    subtitle: "เสียงปอดของคุณหลังผ่าน Bandpass Filter 500–2000 Hz และ Normalize (ไม่ใช่ไฟล์ดิบ)",
    Icon: FileAudio,
    kind: "audio",
  },
  {
    key: "reference_normal",
    title: "ไฟล์เสียงอ้างอิง: เสียงปอดปกติ",
    subtitle: "Vesicular breath sound ผ่านการกรองแบบเดียวกัน ใช้ฟังเปรียบเทียบ",
    Icon: Stethoscope,
    kind: "audio",
  },
];

const CopyLinkButton = ({ url }: { url: string }) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt("คัดลอกลิงก์นี้", url);
    }
  };
  return (
    <Button variant="outline" size="sm" onClick={copy} className="h-9">
      {copied ? <Check className="w-4 h-4 mr-1.5 text-success" /> : <Copy className="w-4 h-4 mr-1.5" />}
      {copied ? "คัดลอกแล้ว" : "คัดลอกลิงก์"}
    </Button>
  );
};

const Download = () => {
  const { sessionId } = useParams();
  const [bundle, setBundle] = useState<DownloadBundle | null>(() => {
    const stored = loadDownloadBundle();
    if (!sessionId || stored?.session_id === sessionId) return stored;
    return null;
  });
  const [loading, setLoading] = useState(!bundle && !!sessionId);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (bundle || !sessionId) return;
    let active = true;
    setLoading(true);
    fetchSessionBundle(sessionId)
      .then((b) => active && setBundle(b))
      .catch((e: unknown) => active && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [bundle, sessionId]);

  const resultRoute = loadLastResultRoute();
  const [building, setBuilding] = useState(false);
  const canRebuild = !sessionId && loadResults().some((r) => r.prediction);

  const buildBundle = async () => {
    setBuilding(true);
    setError(null);
    try {
      setBundle(await rebuildDownloadBundle());
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBuilding(false);
    }
  };

  if (loading) {
    return (
      <Layout>
        <div className="max-w-3xl mx-auto py-24 flex flex-col items-center text-muted-foreground">
          <Loader2 className="w-10 h-10 animate-spin mb-4 text-primary" />
          กำลังโหลดข้อมูลไฟล์ดาวน์โหลด...
        </div>
      </Layout>
    );
  }

  if (!bundle) {
    return (
      <Layout>
        <div className="max-w-xl mx-auto py-16 text-center animate-fade-up">
          <h1 className="text-3xl font-bold mb-4">ยังไม่มีไฟล์สำหรับดาวน์โหลด</h1>
          <p className="text-muted-foreground mb-8">
            {canRebuild
              ? "กดปุ่มด้านล่างเพื่อสร้างรายงาน PDF และไฟล์เสียงที่ผ่านการกรองจากการตรวจครั้งล่าสุด"
              : "หน้าดาวน์โหลดจะพร้อมหลังจากวิเคราะห์ผลเสียงปอดเสร็จแล้ว กรุณาเริ่มตรวจใหม่อีกครั้ง"}
          </p>
          {error && <p className="text-destructive text-sm mb-6">{error}</p>}
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            {canRebuild && (
              <Button size="lg" onClick={buildBundle} disabled={building} className="gradient-hero h-12 px-8">
                {building ? (
                  <Loader2 className="mr-2 w-4 h-4 animate-spin" />
                ) : (
                  <DownloadIcon className="mr-2 w-4 h-4" />
                )}
                {building ? "กำลังสร้างไฟล์..." : "สร้างไฟล์ดาวน์โหลด"}
              </Button>
            )}
            {canRebuild && (
              <Button asChild size="lg" variant="outline" className="h-12 px-8">
                <Link to={`/result/${resultRoute}`}>
                  <ArrowLeft className="mr-2 w-4 h-4" /> กลับไปหน้าผลตรวจ
                </Link>
              </Button>
            )}
            {!canRebuild && (
              <Button asChild size="lg" className="gradient-hero h-12 px-8">
                <Link to="/">
                  <RotateCcw className="mr-2 w-4 h-4" /> เริ่มตรวจใหม่
                </Link>
              </Button>
            )}
          </div>
        </div>
      </Layout>
    );
  }

  // Links on this page use the same AI-service base the browser already talks to.
  // QR codes need an address a phone can reach: if that base is localhost, use the
  // LAN address the AI service reported (share_base_url) instead.
  const linkBase = resolveBase(bundle.api_base_url) || bundle.share_base_url;
  const qrBase = !isLocalUrl(linkBase) ? linkBase : bundle.share_base_url || linkBase;
  const qrIsLocalOnly = isLocalUrl(qrBase);

  return (
    <Layout>
      <div className="max-w-4xl mx-auto animate-fade-up">
        <div className="text-center mb-8">
          <div className="text-xs uppercase tracking-[0.3em] text-muted-foreground mb-2">ดาวน์โหลดผลตรวจ</div>
          <h1 className="text-4xl md:text-5xl font-bold">ไฟล์ผลวิเคราะห์ของคุณ</h1>
          <p className="text-muted-foreground mt-3">
            รหัสผลตรวจ <span className="font-semibold text-foreground">{bundle.session_id}</span>
            {bundle.created_at && <> · {bundle.created_at}</>}
          </p>
          <p className="text-sm text-muted-foreground mt-1">สแกน QR Code ด้วยมือถือเพื่อดาวน์โหลด หรือกดปุ่มดาวน์โหลดบนเครื่องนี้</p>
        </div>

        <div className="space-y-5">
          {FILE_ITEMS.map(({ key, title, subtitle, Icon, kind }) => {
            const path = bundle.files[key];
            if (!path) return null;
            const viewUrl = `${linkBase}${path}`;
            const downloadUrl = withDownloadFlag(viewUrl);
            const qrUrl = withDownloadFlag(`${qrBase}${path}`);
            const fileName = path.split("/").pop() ?? "";

            return (
              <div
                key={key}
                className="bg-card rounded-3xl border border-border/50 shadow-elegant p-6 flex flex-col md:flex-row gap-6 items-center"
              >
                <QrCodeBox value={qrUrl} label={title} size={150} />

                <div className="flex-1 w-full min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <Icon className="w-5 h-5 text-primary flex-shrink-0" />
                    <h2 className="text-lg font-bold text-foreground">{title}</h2>
                  </div>
                  <p className="text-sm text-muted-foreground mb-1">{subtitle}</p>
                  <p className="text-xs text-muted-foreground/80 mb-4 break-all">{fileName}</p>

                  {kind === "audio" && (
                    <audio
                      controls
                      src={viewUrl}
                      preload="none"
                      className="w-full h-10 rounded-lg mb-4"
                      style={{ accentColor: "hsl(var(--primary))" }}
                    />
                  )}

                  <div className="flex flex-wrap gap-2">
                    <Button asChild size="sm" className="gradient-hero h-9">
                      <a href={downloadUrl} download={fileName}>
                        <DownloadIcon className="w-4 h-4 mr-1.5" /> ดาวน์โหลด
                      </a>
                    </Button>
                    {kind === "pdf" && (
                      <Button asChild variant="outline" size="sm" className="h-9">
                        <a href={viewUrl} target="_blank" rel="noreferrer">
                          <ExternalLink className="w-4 h-4 mr-1.5" /> เปิดดู
                        </a>
                      </Button>
                    )}
                    <CopyLinkButton url={qrUrl} />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {qrIsLocalOnly && (
          <p className="mt-5 text-sm text-center text-warning">
            QR Code ชี้ไปที่ localhost ซึ่งมือถือเข้าไม่ได้ — ให้เปิดหน้าเว็บผ่าน IP ของเครื่องในวง Wi-Fi เดียวกัน หรือใช้ AI Service ที่อยู่บนคลาวด์
          </p>
        )}

        <p className="mt-5 text-xs text-center text-muted-foreground">
          ระบบนี้ใช้เพื่อการศึกษาและคัดกรองเบื้องต้นเท่านั้น ไม่ใช่การวินิจฉัยโรค โปรดปรึกษาแพทย์
        </p>

        <div className="mt-8 flex flex-col sm:flex-row gap-3 justify-center">
          <Button asChild size="lg" variant="outline" className="h-12 px-8">
            <Link to={`/result/${resultRoute}`}>
              <ArrowLeft className="mr-2 w-4 h-4" /> กลับไปหน้าผลตรวจ
            </Link>
          </Button>
          <Button asChild size="lg" variant="outline" className="h-12 px-8 border-2 border-primary text-primary hover:bg-primary hover:text-primary-foreground">
            <Link to="/">
              <RotateCcw className="mr-2 w-4 h-4" /> ทดสอบอีกครั้ง
            </Link>
          </Button>
        </div>
      </div>
    </Layout>
  );
};

export default Download;
