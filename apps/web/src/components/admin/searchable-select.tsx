"use client";

import { ChevronDown, Search } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { selectClassName } from "@/components/admin/form-field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface SearchableOption {
  readonly value: string;
  readonly label: string;
}

/**
 * A select whose list can be narrowed by typing — for lists too long to scroll through
 * (a category's teams). Same look and keys as the player picker: click to open, type to
 * filter, arrows to move, Enter to choose, Escape or a click outside to close.
 */
export function SearchableSelect({
  options,
  value,
  onChange,
  label,
  placeholder,
  searchPlaceholder = "Ketik untuk mencari",
  disabled = false,
}: {
  options: readonly SearchableOption[];
  value: string | null;
  onChange: (value: string) => void;
  /** Accessible name of the field. */
  label: string;
  placeholder: string;
  searchPlaceholder?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visible = options.filter((option) => words.every((word) => option.label.toLowerCase().includes(word)));
  const selected = options.find((option) => option.value === value) ?? null;

  // A click anywhere outside closes the list, like a native select.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  function close() {
    setOpen(false);
    setQuery("");
    setHighlighted(0);
  }

  function choose(option: SearchableOption) {
    onChange(option.value);
    close();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      const option = visible[highlighted];
      if (option) choose(option);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlighted((index) => Math.min(index + 1, Math.max(visible.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlighted((index) => Math.max(index - 1, 0));
    }
  }

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        className={cn(selectClassName, "flex items-center justify-between gap-2 text-left", selected ? "text-slate-900" : "text-slate-500")}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span className="truncate">{selected?.label ?? placeholder}</span>
        <ChevronDown className={cn("size-4 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="absolute inset-x-0 top-full z-20 mt-1 space-y-2 rounded-lg border border-slate-200 bg-white p-2 shadow-lg">
          <div className="relative">
            <Search className="absolute left-3 top-3 size-4 text-slate-400" />
            <Input
              ref={searchRef}
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-label={`Cari ${label.toLowerCase()}`}
              className="pl-9"
              placeholder={searchPlaceholder}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setHighlighted(0);
              }}
              onKeyDown={onKeyDown}
            />
          </div>
          {visible.length === 0 ? (
            <p className="px-1 text-sm text-slate-500">Tidak ditemukan.</p>
          ) : (
            <ul id={listId} role="listbox" aria-label={`Pilihan ${label.toLowerCase()}`} className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-md border border-slate-100">
              {visible.map((option, index) => (
                <li key={option.value} role="option" aria-selected={option.value === value}>
                  <button
                    type="button"
                    className={cn(
                      "flex w-full items-center px-3 py-2 text-left text-sm hover:bg-brand-50 focus:outline-none",
                      index === highlighted && "bg-brand-50",
                      option.value === value && "font-semibold text-brand-900",
                    )}
                    onMouseEnter={() => setHighlighted(index)}
                    onClick={() => choose(option)}
                  >
                    {option.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
