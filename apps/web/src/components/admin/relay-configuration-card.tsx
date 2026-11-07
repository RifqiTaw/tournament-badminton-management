"use client";
import { useState } from "react";
import {
  relayConfigurationSchema,
  type AdminCategoryDetail,
} from "@tournament/contracts";
import { adminApi } from "@/lib/api/admin";
import type { ApiClient } from "@/lib/api/client";
import { useAdminMutation } from "@/hooks/use-admin-resource";
import { Feedback } from "@/components/admin/feedback";
import { Field } from "@/components/admin/form-field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
export function RelayConfigurationCard({
  api,
  category,
  onSaved,
}: {
  api: ApiClient;
  category: AdminCategoryDetail;
  onSaved: () => Promise<void>;
}) {
  const [text, setText] = useState((category.relayCheckpoints ?? []).join(","));
  const mutation = useAdminMutation();
  const locked = !["DRAFT", "REGISTRATION"].includes(category.status);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Checkpoint estafet</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-3"
          onSubmit={async (event) => {
            event.preventDefault();
            await mutation.run(async () => {
              const configuration = relayConfigurationSchema.parse({
                checkpoints: text.split(",").map(Number),
              });
              await adminApi.categories.update(api, category.id, {
                relayCheckpoints: configuration.checkpoints,
              });
              await onSaved();
            }, "Checkpoint disimpan");
          }}
        >
          <Field
            label="Checkpoint estafet"
            hint="Target kumulatif berurutan, misalnya 20,40,60. Dikunci saat undian dibuat."
          >
            <Input
              disabled={locked || mutation.pending}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </Field>
          <Button disabled={locked || mutation.pending}>
            Simpan checkpoint
          </Button>
          <Feedback error={mutation.error} success={mutation.success} />
        </form>
      </CardContent>
    </Card>
  );
}
