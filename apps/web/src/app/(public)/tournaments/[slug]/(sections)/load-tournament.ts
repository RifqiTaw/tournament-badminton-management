import { notFound } from "next/navigation";
import { cache } from "react";

import { ApiClientError } from "@/lib/api/client";
import { publicApi } from "@/lib/api/public";
import { createServerApiClient } from "@/lib/api/server";

/** The tournament, read once per request however many parts of the page ask for it. */
export const loadTournament = cache((slug: string) =>
  orNotFound(publicApi.tournament(createServerApiClient(), slug)),
);

/** Something the API does not know is a "page not found", not a fault. */
export async function orNotFound<T>(answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 404) notFound();
    throw error;
  }
}
