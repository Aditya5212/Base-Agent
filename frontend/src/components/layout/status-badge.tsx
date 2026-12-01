import React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  WifiOff,
  XCircle,
} from "lucide-react";

export type SemanticTone = "neutral" | "running" | "waiting" | "success" | "failed";

const TONE_CLASSES: Record<SemanticTone, string> = {
  neutral: "bg-slate-100 text-slate-700 border-slate-200",
  running: "bg-blue-50 text-blue-700 border-blue-200",
  waiting: "bg-amber-50 text-amber-800 border-amber-200",
  success: "bg-emerald-50 text-emerald-700 border-emerald-200",
  failed: "bg-red-50 text-red-700 border-red-200",
};

function renderToneIcon(tone: SemanticTone, iconName?: "clock" | "spinner" | "offline") {
  if (iconName === "offline") {
    return <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  }
  if (iconName === "spinner") {
    return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />;
  }
  if (iconName === "clock") {
    return <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  }
  switch (tone) {
    case "success":
      return <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "waiting":
      return <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "failed":
      return <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "running":
      return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />;
    default:
      return <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  }
}

export function StatusBadge({
  tone,
  label,
  icon,
  className = "",
}: {
  tone: SemanticTone;
  label: string;
  icon?: "clock" | "spinner" | "offline";
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE_CLASSES[tone]} ${className}`}
    >
      {renderToneIcon(tone, icon)}
      <span>{label}</span>
    </span>
  );
}
