"use client";

import { Children, useId, useState, type ReactNode } from "react";
import { Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyState } from "@/components/ui/states";

const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("id-ID").trim();

export function PublicMatchFilters({ children, entries, courts, compact }: {
  children: ReactNode;
  entries: { id: string; courtId: string | null; search: string }[];
  courts: { id: string; name: string }[];
  compact: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [court, setCourt] = useState("all");
  const cards = Children.toArray(children);
  const words = normalize(query).split(/\s+/).filter(Boolean);
  const visible = entries.flatMap((entry, index) => {
    const matchesCourt = court === "all" || (court === "unassigned" ? entry.courtId === null : entry.courtId === court);
    return matchesCourt && words.every((word) => normalize(entry.search).includes(word)) ? [cards[index]] : [];
  });
  if (compact) return <div className="space-y-3">{children}</div>;

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_220px]">
          <div>
            <label htmlFor={`${id}-search`} className="mb-2 block text-sm font-semibold text-slate-700">Cari pemain atau tim</label>
            <div className="relative">
              <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3 size-4 text-slate-400" />
              <Input id={`${id}-search`} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Ketik nama pemain atau tim…" className="pl-9" />
            </div>
          </div>
          <div>
            <label htmlFor={`${id}-court`} className="mb-2 block text-sm font-semibold text-slate-700">Lapangan</label>
            <Select value={court} onValueChange={setCourt}>
              <SelectTrigger id={`${id}-court`}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Semua lapangan</SelectItem>
                {courts.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
                <SelectItem value="unassigned">Belum ditentukan</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-xs text-slate-500">Menampilkan {visible.length} dari {entries.length} pertandingan</p>
          {query || court !== "all" ? <Button variant="ghost" size="sm" onClick={() => { setQuery(""); setCourt("all"); }}>Reset filter</Button> : null}
        </div>
        <p className="mt-2 text-xs text-slate-500">Pencarian beregu mencakup anggota skuad, bukan hanya pemain yang diturunkan.</p>
      </div>
      {visible.length ? <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">{visible}</div> : <EmptyState title="Tidak ada pertandingan yang cocok" description="Coba nama lain, pilih lapangan berbeda, atau reset filter." />}
    </div>
  );
}
