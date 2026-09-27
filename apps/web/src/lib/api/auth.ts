import {
  authResultSchema,
  currentUserSchema,
  loginRequestSchema,
  registerRequestSchema,
  type AuthResult,
  type CurrentUser,
  type LoginRequest,
  type RegisterRequest,
} from '@tournament/contracts';
import { z } from 'zod';

import type { ApiClient } from './client';
import { apiEndpoints } from './endpoints';

const logoutResultSchema = z.object({ loggedOut: z.literal(true) });

export async function register(client: ApiClient, input: RegisterRequest): Promise<AuthResult> {
  const body = registerRequestSchema.parse(input);
  return (
    await client.request(apiEndpoints.auth.register, authResultSchema, {
      method: 'POST',
      body,
    })
  ).data;
}

export async function login(client: ApiClient, input: LoginRequest): Promise<AuthResult> {
  const body = loginRequestSchema.parse(input);
  return (
    await client.request(apiEndpoints.auth.login, authResultSchema, {
      method: 'POST',
      body,
    })
  ).data;
}

export async function refresh(client: ApiClient): Promise<AuthResult> {
  return (
    await client.request(apiEndpoints.auth.refresh, authResultSchema, {
      method: 'POST',
    })
  ).data;
}

export async function logout(client: ApiClient): Promise<void> {
  await client.request(apiEndpoints.auth.logout, logoutResultSchema, {
    method: 'POST',
  });
}

export async function getCurrentUser(client: ApiClient): Promise<CurrentUser> {
  return (
    await client.request(apiEndpoints.auth.me, currentUserSchema, {
      method: 'GET',
      auth: true,
    })
  ).data;
}
