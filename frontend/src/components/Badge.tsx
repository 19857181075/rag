import type { CSSProperties } from "react";
import type { DocumentStatus } from "../api/types";
import { STATUS_LABELS, ROUTE_LABELS } from "../lib/format";
import { Icon, type IconName } from "./Icons";
import { colorWithAlpha } from "./TagPill";

const STATUS_TONES: Record<DocumentStatus, string> = {
  queued: "#b08968",
  processing: "#2b6cb0",
  ready: "#3d6b5e",
  failed: "#b23a2b",
};

export function StatusBadge({ status }: { status: DocumentStatus }) {
  const tone = STATUS_TONES[status] ?? "#7a817e";
  const style = {
    "--badge-color": tone,
    "--badge-bg": colorWithAlpha(tone, 0.1),
    "--badge-border": colorWithAlpha(tone, 0.24),
  } as CSSProperties;
  return (
    <span className="badge" style={style}>
      <span className={`status-dot ${status === "processing" ? "is-pulsing" : ""}`} />
      {STATUS_LABELS[status] ?? status}
    </span>
  );
}

export function RouteBadge({ route }: { route: string }) {
  const tone =
    route === "exact" ? "#3d6b5e" : route === "fuzzy_bm25" ? "#b08968" : "#e8552d";
  const style = {
    "--badge-color": tone,
    "--badge-bg": colorWithAlpha(tone, 0.1),
    "--badge-border": colorWithAlpha(tone, 0.24),
  } as CSSProperties;
  return <span className="badge" style={style}>{ROUTE_LABELS[route] ?? route}</span>;
}

const KB_ICONS: Record<string, IconName> = {
  layers: "knowledge",
  knowledge: "knowledge",
  book: "book",
  sparkles: "sparkles",
  lab: "lab",
  database: "database",
  archive: "archive",
};

export function KBAvatar({
  color,
  icon,
  size = "md",
}: {
  color: string;
  icon: string;
  size?: "sm" | "md" | "lg";
}) {
  const style = {
    "--kb-color": color,
    "--kb-bg": colorWithAlpha(color, 0.12),
  } as CSSProperties;
  return (
    <span className={`kb-avatar kb-avatar-${size}`} style={style}>
      <Icon name={KB_ICONS[icon] ?? "knowledge"} size={size === "lg" ? 26 : size === "sm" ? 14 : 19} />
    </span>
  );
}
