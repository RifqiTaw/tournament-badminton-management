import { invitationPreviewSchema, myCommunitySchema } from '@tournament/contracts';

import type { ApiClient } from './client';
import { apiEndpoints } from './endpoints';

/** Token-addressed, mirroring the API's own `invitationRoutes` split from `communityRoutes`. */
export const invitationsApi = {
  preview: async (api: ApiClient, token: string) => (await api.request(apiEndpoints.invitations.preview(token), invitationPreviewSchema)).data,
  accept: async (api: ApiClient, token: string) => (await api.request(apiEndpoints.invitations.accept(token), myCommunitySchema, { method: 'POST', auth: true })).data,
} as const;
