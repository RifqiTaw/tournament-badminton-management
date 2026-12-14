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
import {
  RelaySegmentsEditor,
  allOpenDoubles,
  parseCheckpoints,
  segmentsFor,
} from "@/components/admin/relay-segments-editor";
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
  const [segments, setSegments] = useState([...(category.relaySegments ?? [])]);
  const mutation = useAdminMutation();
  const locked = !["DRAFT", "REGISTRATION"].includes(category.status);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Checkpoint dan segmen estafet</CardTitle>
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
              const kinds = segmentsFor(configuration.checkpoints, segments);
              await adminApi.categories.update(api, category.id, {
                relayCheckpoints: configuration.checkpoints,
                relaySegments: allOpenDoubles(kinds) ? null : kinds,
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
          <RelaySegmentsEditor
            checkpoints={parseCheckpoints(text)}
            value={segments}
            onChange={setSegments}
            disabled={locked || mutation.pending}
          />
          <Button disabled={locked || mutation.pending}>
            Simpan checkpoint
          </Button>
          <Feedback error={mutation.error} success={mutation.success} />
        </form>
      </CardContent>
    </Card>
  );
}
