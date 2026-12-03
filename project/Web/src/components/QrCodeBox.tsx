import { useEffect, useState } from "react";
import QRCode from "qrcode";

interface QrCodeBoxProps {
  value: string;
  label?: string;
  size?: number;
}

export const QrCodeBox = ({ value, label, size = 160 }: QrCodeBoxProps) => {
  const [dataUrl, setDataUrl] = useState<string>("");

  useEffect(() => {
    let active = true;
    if (!value) {
      setDataUrl("");
      return;
    }

    QRCode.toDataURL(value, {
      width: size,
      margin: 2,
      color: {
        dark: "#0f172a",
        light: "#ffffff",
      },
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch((err) => {
        console.error("[QR] Generation error:", err);
        if (active) setDataUrl("");
      });

    return () => {
      active = false;
    };
  }, [value, size]);

  return (
    <div className="flex flex-col items-center justify-center rounded-2xl bg-white p-3 border border-border/60 shadow-soft">
      {dataUrl ? (
        <img
          src={dataUrl}
          alt={label ? `QR Code สำหรับ ${label}` : "QR Code"}
          width={size}
          height={size}
          className="rounded-lg"
        />
      ) : (
        <div
          style={{ width: size, height: size }}
          className="flex items-center justify-center text-xs text-muted-foreground bg-muted/40 rounded-lg"
        >
          กำลังสร้าง QR...
        </div>
      )}
      {label && (
        <span className="mt-1.5 text-[11px] font-medium text-slate-600 text-center">
          สแกนเพื่อดาวน์โหลด
        </span>
      )}
    </div>
  );
};
