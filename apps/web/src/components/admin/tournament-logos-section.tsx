"use client";

import { MAX_TOURNAMENT_LOGOS, type TournamentLogo } from "@tournament/contracts";
import { ArrowLeft, ArrowRight, ImagePlus, Trash2 } from "lucide-react";
import { useRef } from "react";

import { Feedback, errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { logoDataUrl } from "@/lib/logo-image";

/**
 * The logos shown on the court monitors while a court waits for its next match. Part of the
 * tournament details; unlike the fields above it, each change is saved at once.
 */
export function TournamentLogosSection({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const resource = useAdminResource(
    () => adminApi.logos.list(api, tournamentId),
    [api, tournamentId],
  );
  const mutation = useAdminMutation();
  const input = useRef<HTMLInputElement>(null);
  const logos = resource.data;

  async function change(operation: () => Promise<TournamentLogo[]>, done: string) {
    const result = await mutation.run(operation, done);
    if (result) resource.setData(result);
  }

  function upload(file: File) {
    return change(
      async () =>
        adminApi.logos.upload(api, tournamentId, {
          name: file.name.slice(0, 120),
          dataUrl: await logoDataUrl(file),
        }),
      "Logo ditambahkan.",
    );
  }

  function move(index: number, by: -1 | 1) {
    const ids = logos!.map((logo) => logo.id);
    [ids[index], ids[index + by]] = [ids[index + by]!, ids[index]!];
    return change(() => adminApi.logos.order(api, tournamentId, ids), "Urutan logo disimpan.");
  }

  return (
    <section aria-labelledby="logo-layar-tunggu" className="space-y-3 border-t border-slate-200 pt-6">
      <div className="space-y-1">
        <h3 id="logo-layar-tunggu" className="text-sm font-semibold text-slate-950">Logo layar tunggu TV</h3>
        <p className="text-sm text-slate-600">
          Tampil di monitor lapangan saat belum ada pertandingan. Paling banyak{" "}
          {MAX_TOURNAMENT_LOGOS} logo, PNG atau JPG. Latar putih gambar dihapus otomatis.
          Logo langsung tersimpan; tombol Simpan detail hanya untuk isian di atas.
        </p>
      </div>

      {logos ? (
        logos.length === 0 ? (
          <p className="text-sm text-slate-500">
            Belum ada logo. TV menampilkan nama turnamen dan lapangan saja.
          </p>
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {logos.map((logo, index) => (
              <li key={logo.id} className="min-w-0 rounded-xl border border-slate-200 bg-white p-2">
                <img src={logo.dataUrl} alt={logo.name} title={logo.name} className="h-24 w-full rounded-lg bg-[#e9eef5] object-contain p-2" />
                <div className="mt-2 flex justify-center gap-1">
                  <Button type="button" size="sm" variant="outline" className="px-2" aria-label={`Geser ${logo.name} ke kiri`} disabled={index === 0 || mutation.pending} onClick={() => void move(index, -1)}>
                    <ArrowLeft aria-hidden="true" className="size-4" />
                  </Button>
                  <Button type="button" size="sm" variant="outline" className="px-2" aria-label={`Geser ${logo.name} ke kanan`} disabled={index === logos.length - 1 || mutation.pending} onClick={() => void move(index, 1)}>
                    <ArrowRight aria-hidden="true" className="size-4" />
                  </Button>
                  <Button type="button" size="sm" variant="outline" className="px-2" aria-label={`Hapus ${logo.name}`} disabled={mutation.pending} onClick={() => void change(() => adminApi.logos.remove(api, tournamentId, logo.id), "Logo dihapus.")}>
                    <Trash2 aria-hidden="true" className="size-4 text-red-700" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )
      ) : resource.error ? (
        <p className="text-sm text-red-700">{errorMessage(resource.error)}</p>
      ) : (
        <p className="text-sm text-slate-500">Memuat…</p>
      )}

      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg"
        aria-label="Pilih gambar logo"
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          // The same file can be chosen again after a failure.
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!logos || logos.length >= MAX_TOURNAMENT_LOGOS || mutation.pending}
        onClick={() => input.current?.click()}
      >
        <ImagePlus aria-hidden="true" className="size-4" />
        {mutation.pending ? "Menyimpan…" : "Tambah logo"}
      </Button>
      <Feedback error={mutation.error} />
    </section>
  );
}
