import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { getHealth } from "../api/client";
import type { HealthResponse } from "../api/types";
import { useApp } from "../state/AppContext";
import { KBAvatar } from "./Badge";
import { Icon, type IconName } from "./Icons";

const NAV_ITEMS: {
  group: string;
  items: { to: string; label: string; icon: IconName; end?: boolean }[];
}[] = [
  {
    group: "工作台",
    items: [
      { to: "/", label: "总览", icon: "dashboard", end: true },
      { to: "/chat", label: "知识问答", icon: "chat" },
      { to: "/retrieval", label: "检索实验室", icon: "lab" },
    ],
  },
  {
    group: "知识资产",
    items: [
      { to: "/documents", label: "文档库", icon: "documents" },
      { to: "/qa", label: "问答对", icon: "qa" },
      { to: "/tags", label: "标签体系", icon: "tags" },
      { to: "/knowledge-bases", label: "知识库", icon: "knowledge" },
    ],
  },
  {
    group: "系统",
    items: [{ to: "/settings", label: "运行状态", icon: "settings" }],
  },
];

function HealthPill({ health }: { health: HealthResponse | null }) {
  const navigate = useNavigate();
  const status = health?.status ?? (health === null ? "unknown" : "unknown");
  const label =
    health === null
      ? "连接中"
      : health.status === "ok"
        ? "服务正常"
        : "部分异常";
  return (
    <button
      type="button"
      className={`health-pill health-${status}`}
      onClick={() => navigate("/settings")}
      title={
        health
          ? health.components.map((item) => `${item.name}: ${item.status}`).join("\n")
          : "正在检查后端状态"
      }
    >
      <span className="health-dot" />
      {label}
    </button>
  );
}

export function Layout() {
  const { kbs, selectedKb, selectedKbId, selectKb } = useApp();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const location = useLocation();
  const sidebarRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setMobileOpen(false);
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [location.pathname]);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      getHealth()
        .then((data) => {
          if (!cancelled) setHealth(data);
        })
        .catch(() => {
          if (!cancelled) {
            setHealth({
              status: "degraded",
              app_name: "雨涛知识库",
              version: "1.0.0",
              environment: "unknown",
              components: [],
              timestamp: new Date().toISOString(),
            });
          }
        });
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <div className="app-shell">
      <aside
        ref={sidebarRef}
        className={`sidebar ${mobileOpen ? "is-open" : ""}`}
        aria-label="主导航"
      >
        <div className="brand">
          <span className="brand-mark">雨</span>
          <div className="brand-copy">
            <strong>雨涛知识库</strong>
            <span>标签知识库 · 本地 RAG</span>
          </div>
          <button
            type="button"
            className="sidebar-close icon-button"
            onClick={() => setMobileOpen(false)}
            aria-label="收起导航"
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="kb-switcher">
          <p className="kb-switcher-label">当前知识库</p>
          <div className="kb-switcher-row">
            <KBAvatar
              color={selectedKb?.color ?? "#3d6b5e"}
              icon={selectedKb?.icon ?? "layers"}
              size="sm"
            />
            <select
              value={selectedKbId ?? ""}
              onChange={(event) => selectKb(event.target.value)}
              aria-label="切换知识库"
              disabled={!kbs.length}
            >
              {!kbs.length ? <option value="">暂无知识库</option> : null}
              {kbs.map((kb) => (
                <option key={kb.id} value={kb.id}>
                  {kb.name}
                </option>
              ))}
            </select>
            <Icon name="chevron-down" size={14} className="select-chevron" />
          </div>
          <div className="kb-switcher-meta">
            {selectedKb ? (
              <>
                <span>{selectedKb.ready_document_count} 篇已索引</span>
                <span>·</span>
                <span>{selectedKb.qa_count} 组问答</span>
              </>
            ) : (
              <span>新建知识库后开始整理</span>
            )}
          </div>
        </div>

        <nav className="nav">
          {NAV_ITEMS.map((group) => (
            <div className="nav-group" key={group.group}>
              <p className="nav-group-label">{group.group}</p>
              {group.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) => `nav-link ${isActive ? "is-active" : ""}`}
                >
                  <Icon name={item.icon} size={18} />
                  <span>{item.label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <HealthPill health={health} />
          <span className="version-label">v{health?.version ?? "1.0.0"}</span>
        </div>
      </aside>

      {mobileOpen ? (
        <button
          type="button"
          className="sidebar-scrim"
          aria-label="关闭导航"
          onClick={() => setMobileOpen(false)}
        />
      ) : null}

      <div className="app-main">
        <header className="mobile-topbar">
          <button
            type="button"
            className="icon-button"
            onClick={() => setMobileOpen(true)}
            aria-label="打开导航"
          >
            <Icon name="menu" size={20} />
          </button>
          <span className="mobile-brand">雨涛知识库</span>
          <HealthPill health={health} />
        </header>
        <main className="page-shell">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
