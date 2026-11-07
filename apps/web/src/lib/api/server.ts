import "server-only";

import { headers } from "next/headers";

import { ApiClient } from "./client";
import { getServerApiBaseUrl } from "./config";
import {
  shouldForwardClientIp,
  withForwardedClientIp,
} from "./forward-client-ip";

export function createServerApiClient(): ApiClient {
  return new ApiClient({
    baseUrl: getServerApiBaseUrl(),
    ...(shouldForwardClientIp()
      ? {
          fetcher: withForwardedClientIp(fetch.bind(globalThis), async () =>
            (await headers()).get("x-forwarded-for"),
          ),
        }
      : {}),
  });
}
