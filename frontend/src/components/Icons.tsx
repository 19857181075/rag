import type { SVGProps } from "react";

export type IconName =
  | "dashboard"
  | "chat"
  | "documents"
  | "knowledge"
  | "qa"
  | "tags"
  | "lab"
  | "settings"
  | "plus"
  | "search"
  | "upload"
  | "trash"
  | "edit"
  | "refresh"
  | "download"
  | "arrow-left"
  | "arrow-right"
  | "chevron-down"
  | "chevron-left"
  | "chevron-right"
  | "check"
  | "close"
  | "menu"
  | "sparkles"
  | "database"
  | "server"
  | "clock"
  | "file"
  | "alert"
  | "send"
  | "stop"
  | "copy"
  | "filter"
  | "eye"
  | "external"
  | "book"
  | "hash"
  | "more"
  | "layers"
  | "zap"
  | "archive"
  | "check-circle"
  | "info"
  | "play"
  | "wand"
  | "tag";

interface IconProps extends Omit<SVGProps<SVGSVGElement>, "name"> {
  name: IconName;
  size?: number;
}

export function Icon({ name, size = 18, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {renderPath(name)}
    </svg>
  );
}

function renderPath(name: IconName) {
  switch (name) {
    case "dashboard":
      return (
        <>
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
        </>
      );
    case "chat":
      return (
        <>
          <path d="M21 12a8.5 8.5 0 0 1-8.5 8.5H4l1.8-3.3A8.5 8.5 0 1 1 21 12Z" />
          <path d="M8.5 11h7M8.5 14.5h4" />
        </>
      );
    case "documents":
      return (
        <>
          <path d="M14 2.5H6.5A1.5 1.5 0 0 0 5 4v16a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 20V7.5L14 2.5Z" />
          <path d="M14 2.5v5h5M8.5 12h7M8.5 16h5" />
        </>
      );
    case "knowledge":
    case "layers":
      return (
        <>
          <path d="m12 3 9 4.5-9 4.5-9-4.5L12 3Z" />
          <path d="m3 12 9 4.5 9-4.5M3 16.5 12 21l9-4.5" />
        </>
      );
    case "qa":
      return (
        <>
          <path d="M4 4.5h11a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H8l-4 3v-12a2 2 0 0 1 2-2Z" />
          <path d="M8.5 9h5M8.5 12h3" />
          <path d="M17.5 8.5H19a1.5 1.5 0 0 1 1.5 1.5v9l-3-2H11" opacity=".45" />
        </>
      );
    case "tags":
    case "tag":
      return (
        <>
          <path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0l-7.2-7.2A2 2 0 0 1 2.8 12V4.8A2 2 0 0 1 4.8 2.8H12a2 2 0 0 1 1.4.6l7.2 7.2a2 2 0 0 1 0 2.8Z" />
          <circle cx="7.5" cy="7.5" r="1.2" />
        </>
      );
    case "lab":
      return (
        <>
          <path d="M9 3h6M10 3v6.2L4.8 18a2 2 0 0 0 1.7 3h11a2 2 0 0 0 1.7-3L14 9.2V3" />
          <path d="M7.2 14.5h9.6" />
        </>
      );
    case "settings":
      return (
        <>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.04 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.9 19.3a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.7 15a1.7 1.7 0 0 0-1.56-1.04H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.7 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.7h.04A1.7 1.7 0 0 0 10.08 3.14V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15.1 4.7a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.3 9v.04a1.7 1.7 0 0 0 1.56 1.04H21a2 2 0 1 1 0 4h-.09A1.7 1.7 0 0 0 19.4 15Z" />
        </>
      );
    case "plus":
      return <path d="M12 5v14M5 12h14" />;
    case "search":
      return (
        <>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.2-3.2" />
        </>
      );
    case "upload":
      return (
        <>
          <path d="M12 16V4M7.5 8.5 12 4l4.5 4.5" />
          <path d="M4 15.5v3A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5v-3" />
        </>
      );
    case "trash":
      return (
        <>
          <path d="M4 6.5h16M9.5 6.5V4.8a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.7" />
          <path d="M6.5 6.5 7.4 20a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4l.9-13.5M10 10.5v6.5M14 10.5v6.5" />
        </>
      );
    case "edit":
      return (
        <>
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z" />
        </>
      );
    case "refresh":
      return (
        <>
          <path d="M20 11a8 8 0 0 0-13.7-5.6L3 8.5M3 4v4.5h4.5" />
          <path d="M4 13a8 8 0 0 0 13.7 5.6L21 15.5M21 20v-4.5h-4.5" />
        </>
      );
    case "download":
      return (
        <>
          <path d="M12 4v12M7.5 11.5 12 16l4.5-4.5" />
          <path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16" />
        </>
      );
    case "arrow-left":
      return <path d="m15 5-7 7 7 7" />;
    case "arrow-right":
      return <path d="m9 5 7 7-7 7" />;
    case "chevron-down":
      return <path d="m6 9 6 6 6-6" />;
    case "chevron-left":
      return <path d="m15 6-6 6 6 6" />;
    case "chevron-right":
      return <path d="m9 6 6 6-6 6" />;
    case "check":
      return <path d="m5 12.5 4.5 4.5L19 7" />;
    case "close":
      return <path d="M6 6l12 12M18 6 6 18" />;
    case "menu":
      return <path d="M4 7h16M4 12h16M4 17h16" />;
    case "sparkles":
    case "wand":
      return (
        <>
          <path d="m12 3 1.4 4.1L17.5 8.5l-4.1 1.4L12 14l-1.4-4.1-4.1-1.4 4.1-1.4L12 3Z" />
          <path d="m18.5 14 .8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2ZM5 16l.6 1.7 1.7.6-1.7.6L5 20.5l-.6-1.6-1.7-.6 1.7-.6L5 16Z" />
        </>
      );
    case "database":
      return (
        <>
          <ellipse cx="12" cy="5.5" rx="8" ry="3" />
          <path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13" />
          <path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
        </>
      );
    case "server":
      return (
        <>
          <rect x="3" y="4" width="18" height="6.5" rx="2" />
          <rect x="3" y="13.5" width="18" height="6.5" rx="2" />
          <path d="M7 7.2h.01M7 16.8h.01" />
        </>
      );
    case "clock":
      return (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5V12l3 2" />
        </>
      );
    case "file":
      return (
        <>
          <path d="M13 2.5H6.5A1.5 1.5 0 0 0 5 4v16a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 20V8.5L13 2.5Z" />
          <path d="M13 2.5v6h6" />
        </>
      );
    case "alert":
      return (
        <>
          <path d="M12 3.5 21 20H3L12 3.5Z" />
          <path d="M12 9.5v4.5M12 17.2h.01" />
        </>
      );
    case "send":
      return (
        <>
          <path d="m21 3-7.5 18-3.2-7.3L3 10.5 21 3Z" />
          <path d="m10.3 13.7 4.4-4.4" />
        </>
      );
    case "stop":
      return <rect x="6" y="6" width="12" height="12" rx="2" />;
    case "copy":
      return (
        <>
          <rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2" />
          <path d="M15.5 8.5V5A1.5 1.5 0 0 0 14 3.5H5A1.5 1.5 0 0 0 3.5 5v9A1.5 1.5 0 0 0 5 15.5h3.5" />
        </>
      );
    case "filter":
      return <path d="M4 5h16l-6.2 7.5V20l-3.6-2v-5.5L4 5Z" />;
    case "eye":
      return (
        <>
          <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
          <circle cx="12" cy="12" r="3" />
        </>
      );
    case "external":
      return (
        <>
          <path d="M14 4h6v6M20 4l-9 9" />
          <path d="M19 14.5V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V6.5A1.5 1.5 0 0 1 5 5h4.5" />
        </>
      );
    case "book":
      return (
        <>
          <path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v18H6.5A2.5 2.5 0 0 0 4 22V4.5Z" />
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M8 6h8M8 9.5h5" />
        </>
      );
    case "hash":
      return <path d="M10 3 8 21M16 3l-2 18M4 8.5h16M3 15.5h16" />;
    case "more":
      return (
        <>
          <circle cx="5" cy="12" r="1" fill="currentColor" />
          <circle cx="12" cy="12" r="1" fill="currentColor" />
          <circle cx="19" cy="12" r="1" fill="currentColor" />
        </>
      );
    case "zap":
      return <path d="M13 2 5 13h6l-1 9 9-12h-6l0-8Z" />;
    case "archive":
      return (
        <>
          <rect x="3" y="4" width="18" height="5" rx="1.5" />
          <path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4" />
        </>
      );
    case "check-circle":
      return (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m8 12 2.7 2.7L16 9.4" />
        </>
      );
    case "info":
      return (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5M12 7.8h.01" />
        </>
      );
    case "play":
      return <path d="m8 5 11 7-11 7V5Z" />;
    default:
      return null;
  }
}
