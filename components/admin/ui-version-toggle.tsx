"use client";

import React from "react";
import { Sparkles, History } from "lucide-react";
import { cn } from "@/lib/utils";
import type { UiMode } from "@/components/admin/nav-registry";

interface UiVersionToggleProps {
  mode: UiMode;
  onChange: (nextMode: UiMode) => void;
  variant?: "dark" | "light";
}

export function UiVersionToggle({ mode, onChange, variant = "light" }: UiVersionToggleProps) {
  const isDark = variant === "dark";

  return (
    <div
      role="group"
      aria-label="Interface Version Toggle"
      className={cn(
        "inline-flex items-center rounded-full p-0.5 border text-xs font-medium transition-colors",
        isDark
          ? "bg-slate-900/90 border-slate-700 text-slate-300"
          : "bg-slate-100 border-slate-200 text-slate-600"
      )}
    >
      <button
        type="button"
        onClick={() => onChange("new")}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full px-3 py-1 transition-all",
          mode === "new"
            ? "bg-indigo-600 text-white shadow-sm"
            : isDark
              ? "hover:text-white"
              : "hover:text-slate-900"
        )}
      >
        <Sparkles className="h-3.5 w-3.5" />
        <span>INhouseFM OS</span>
      </button>
      <button
        type="button"
        onClick={() => onChange("classic")}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full px-3 py-1 transition-all",
          mode === "classic"
            ? isDark
              ? "bg-slate-700 text-white shadow-sm"
              : "bg-white text-slate-900 shadow-sm border border-slate-200"
            : isDark
              ? "hover:text-white"
              : "hover:text-slate-900"
        )}
      >
        <History className="h-3.5 w-3.5" />
        <span>Classic UI</span>
      </button>
    </div>
  );
}
