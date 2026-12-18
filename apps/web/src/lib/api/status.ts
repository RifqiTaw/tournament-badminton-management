import { serverStatusSchema } from "@tournament/contracts";

import type { ApiClient } from "./client";

export const statusApi = {
  /** How the server and the app are doing; only for the accounts in STATUS_VIEWER_EMAILS. */
  get: async (api: ApiClient) =>
    (await api.request("/status", serverStatusSchema, { auth: true })).data,
};
