import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight } from 'lucide-react';

export interface MenuActionItem {
  id: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  checked?: boolean;
  danger?: boolean;
  badge?: string;
  onSelect: () => void;
}

export interface MenuSeparatorItem {
  type: 'separator';
  id: string;
}

export interface MenuSectionLabelItem {
  type: 'label';
  id: string;
  label: string;
}

export type AppMenuEntry = MenuActionItem | MenuSeparatorItem | MenuSectionLabelItem;

export interface AppMenuGroup {
  id: string;
  label: string;
  items: AppMenuEntry[];
}

interface AppMenuBarProps {
  menus: AppMenuGroup[];
  rightSlot?: React.ReactNode;
}

export const AppMenuBar: React.FC<AppMenuBarProps> = ({ menus, rightSlot }) => {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenuId) return;
    const onPointerDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenuId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpenMenuId(null);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const idx = menus.findIndex((m) => m.id === openMenuId);
        if (idx >= 0) {
          e.preventDefault();
          const delta = e.key === 'ArrowRight' ? 1 : -1;
          const next = menus[(idx + delta + menus.length) % menus.length];
          setOpenMenuId(next.id);
        }
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenuId, menus]);

  return (
    <div className="app-menubar" ref={barRef} role="menubar" aria-label="Menú principal">
      <div className="app-menubar-left">
        {menus.map((menu) => {
          const isOpen = openMenuId === menu.id;
          return (
            <div key={menu.id} className="app-menu-wrap">
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={isOpen}
                className={`app-menu-trigger ${isOpen ? 'open' : ''}`}
                onClick={() => setOpenMenuId((cur) => (cur === menu.id ? null : menu.id))}
                onMouseEnter={() => {
                  if (openMenuId && openMenuId !== menu.id) {
                    setOpenMenuId(menu.id);
                  }
                }}
              >
                {menu.label}
              </button>

              {isOpen && (
                <div className="app-menu-dropdown" role="menu">
                  {menu.items.map((entry) => {
                    if ('type' in entry && entry.type === 'separator') {
                      return <div key={entry.id} className="app-menu-sep" role="separator" />;
                    }
                    if ('type' in entry && entry.type === 'label') {
                      return (
                        <div key={entry.id} className="app-menu-section-label">
                          {entry.label}
                        </div>
                      );
                    }
                    const item = entry as MenuActionItem;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="menuitem"
                        disabled={item.disabled}
                        className={`app-menu-item ${item.danger ? 'danger' : ''}`}
                        onClick={() => {
                          if (item.disabled) return;
                          setOpenMenuId(null);
                          item.onSelect();
                        }}
                      >
                        <span className="app-menu-check">
                          {item.checked ? <Check size={11} /> : null}
                        </span>
                        <span className="app-menu-label">{item.label}</span>
                        {item.badge && <span className="app-menu-badge">{item.badge}</span>}
                        {item.shortcut && <kbd className="app-menu-kbd">{item.shortcut}</kbd>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {rightSlot && (
        <div className="app-menubar-right">
          {rightSlot}
          <ChevronRight size={10} style={{ opacity: 0.28, display: 'none' }} />
        </div>
      )}
    </div>
  );
};
