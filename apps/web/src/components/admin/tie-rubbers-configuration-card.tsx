"use client";

import type { AdminCategoryDetail } from "@tournament/contracts";
import { useState } from "react";

import { Feedback } from "@/components/admin/feedback";
import {
  DEFAULT_TIE_RUBBERS,
  TieRubbersEditor,
} from "@/components/admin/tie-rubbers-editor";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useAdminMutation } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import type { ApiClient } from "@/lib/api/client";

export function TieRubbersConfigurationCard({
  api,
  category,
  onSaved,
}: {
  api: ApiClient;
  category: AdminCategoryDetail;
  onSaved: () => Promise<void>;
}) {
  const [rubbers, setRubbers] = useState([
    ...(category.tieRubbers ?? DEFAULT_TIE_RUBBERS),
  ]);
  const mutation = useAdminMutation();
  const locked = !["DRAFT", "REGISTRATION"].includes(category.status);
  return (
    <Card className="mb-5">
      <CardHeader>
        <CardTitle>Susunan partai</CardTitle>
        <CardDescription>
          Urutan partai setiap kali dua tim bertemu, di fase grup maupun gugur.
          Dikunci saat undian dibuat.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-3"
          onSubmit={async (event) => {
            event.preventDefault();
            await mutation.run(async () => {
              await adminApi.categories.update(api, category.id, {
                tieRubbers: rubbers,
              });
              await onSaved();
            }, "Susunan partai disimpan.");
          }}
        >
          {category.tieRubbers === null && !locked && (
            <p className="text-sm font-medium text-amber-800">
              Belum disimpan. Sesuaikan lalu tekan Simpan susunan partai.
            </p>
          )}
          <TieRubbersEditor
            value={rubbers}
            onChange={setRubbers}
            disabled={locked || mutation.pending}
          />
          <Button disabled={locked || mutation.pending}>
            Simpan susunan partai
          </Button>
          <Feedback error={mutation.error} success={mutation.success} />
        </form>
      </CardContent>
    </Card>
  );
}
