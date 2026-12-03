/**
 * info-hint.tsx
 * Accessible contextual info icon popover explaining technical fields and RAG controls.
 *
 * Supports mouse hover, keyboard focus, click toggle, outside-click dismissal, and Escape
 * without altering the accessible name of adjacent form `<label>` elements.
 */

"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { Info } from "lucide-react";

// ---- Types ---------------------------------------------------------------

export interface InfoHintProps {
  label: string;
  description: string;
  side?: "top" | "bottom";
  align?: "left" | "center" | "right";
}

// ---- Public API ----------------------------------------------------------

/**
 * Renders a compact info icon button that reveals an explanatory popover on hover, focus, or click.
 */
export function InfoHint({
  label,
  description,
  side = "bottom",
  align = "left",
}: InfoHintProps) {
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const tooltipId = useId();

  const isOpen = pinnedOpen || hovered;

  useEffect(() => {
    if (!pinnedOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setPinnedOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPinnedOpen(false);
        setHovered(false);
      }
    };

    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [pinnedOpen]);

  const verticalClass = side === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5";
  const alignClass =
    align === "right"
      ? "right-0"
      : align === "center"
        ? "left-1/2 -translate-x-1/2"
        : "left-0";

  return (
    <span
      ref={containerRef}
      className="relative inline-flex items-center align-middle"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        aria-label={label}
        aria-expanded={isOpen}
        aria-describedby={isOpen ? tooltipId : undefined}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setPinnedOpen((prev) => !prev);
        }}
        className="inline-flex h-4 w-4 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-indigo-600 focus-visible:text-indigo-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
      >
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
      </button>

      {isOpen && (
        <span
          id={tooltipId}
          role="tooltip"
          className={`absolute z-40 w-64 rounded-md border border-slate-200 bg-slate-900 px-3 py-2 text-left text-[11px] font-normal leading-relaxed text-slate-50 shadow-lg ${verticalClass} ${alignClass}`}
        >
          {description}
        </span>
      )}
    </span>
  );
}
