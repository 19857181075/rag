import type { CSSProperties } from "react";
import type { Tag } from "../api/types";
import { Icon } from "./Icons";

export function colorWithAlpha(hex: string, alpha: number): string {
  const clean = /^#[0-9a-f]{6}$/i.test(hex) ? hex.slice(1) : "3d6b5e";
  const value = Number.parseInt(clean, 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

interface TagPillProps {
  tag: Tag;
  active?: boolean;
  onClick?: () => void;
  onRemove?: () => void;
  showCount?: boolean;
  small?: boolean;
}

export function TagPill({
  tag,
  active = false,
  onClick,
  onRemove,
  showCount = false,
  small = false,
}: TagPillProps) {
  const style = {
    "--tag-color": tag.color,
    "--tag-bg": colorWithAlpha(tag.color, active ? 0.18 : 0.1),
    "--tag-border": colorWithAlpha(tag.color, active ? 0.55 : 0.22),
  } as CSSProperties;

  const content = (
    <>
      <span className="tag-dot" aria-hidden="true" />
      <span className="tag-name">{tag.name}</span>
      {showCount ? <span className="tag-count">{tag.usage_count}</span> : null}
      {onRemove ? <Icon name="close" size={12} /> : null}
    </>
  );

  if (onClick || onRemove) {
    return (
      <button
        type="button"
        style={style}
        className={`tag-pill tag-pill-button ${active ? "is-active" : ""} ${
          small ? "tag-pill-sm" : ""
        }`}
        onClick={(event) => {
          if (onRemove) {
            event.stopPropagation();
            onRemove();
          } else {
            onClick?.();
          }
        }}
        title={tag.description || tag.name}
      >
        {content}
      </button>
    );
  }
  return (
    <span
      style={style}
      className={`tag-pill ${small ? "tag-pill-sm" : ""}`}
      title={tag.description || tag.name}
    >
      {content}
    </span>
  );
}

interface TagSelectorProps {
  tags: Tag[];
  selected: string[];
  onChange: (ids: string[]) => void;
  emptyHint?: string;
  showCounts?: boolean;
}

export function TagSelector({
  tags,
  selected,
  onChange,
  emptyHint = "还没有标签，可在「标签体系」中创建",
  showCounts = true,
}: TagSelectorProps) {
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(tags.filter((tag) => next.has(tag.id)).map((tag) => tag.id));
  };

  if (!tags.length) {
    return <p className="field-hint">{emptyHint}</p>;
  }

  return (
    <div className="tag-selector">
      <div className="tag-selector-list">
        {tags.map((tag) => (
          <TagPill
            key={tag.id}
            tag={tag}
            active={selected.includes(tag.id)}
            onClick={() => toggle(tag.id)}
            showCount={showCounts}
            small
          />
        ))}
      </div>
      <div className="tag-selector-hint">
        <span>标签之间为「任一匹配」</span>
        {selected.length ? (
          <button type="button" className="text-button" onClick={() => onChange([])}>
            清空筛选
          </button>
        ) : null}
      </div>
    </div>
  );
}
