import {
  communityInvitationSchema,
  communityMemberSchema,
  communitySchema,
  myCommunitySchema,
  type CreateCommunityRequest,
  type CreateInvitationRequest,
  type UpdateMemberRoleRequest,
} from '@tournament/contracts';
import { z } from 'zod';

import type { ApiClient } from './client';
import { apiEndpoints } from './endpoints';

const removedSchema = z.object({ removed: z.literal(true) });
const revokedSchema = z.object({ revoked: z.literal(true) });
const invitationWithTokenSchema = communityInvitationSchema.extend({ token: z.string().min(1) });

export const communitiesApi = {
  list: (api: ApiClient) => api.collection(apiEndpoints.communities.list, myCommunitySchema, { auth: true }),
  create: async (api: ApiClient, body: CreateCommunityRequest) => (await api.request(apiEndpoints.communities.create, communitySchema, { method: 'POST', body, auth: true })).data,
  members: {
    list: (api: ApiClient, communityId: string) => api.collection(apiEndpoints.communities.members(communityId), communityMemberSchema, { auth: true }),
    updateRole: async (api: ApiClient, communityId: string, membershipId: string, body: UpdateMemberRoleRequest) => (await api.request(apiEndpoints.communities.member(communityId, membershipId), communityMemberSchema, { method: 'PATCH', body, auth: true })).data,
    remove: (api: ApiClient, communityId: string, membershipId: string) => api.request(apiEndpoints.communities.member(communityId, membershipId), removedSchema, { method: 'DELETE', auth: true }),
  },
  invitations: {
    list: (api: ApiClient, communityId: string) => api.collection(apiEndpoints.communities.invitations(communityId), communityInvitationSchema, { auth: true }),
    create: async (api: ApiClient, communityId: string, body: CreateInvitationRequest) => (await api.request(apiEndpoints.communities.invitations(communityId), invitationWithTokenSchema, { method: 'POST', body, auth: true })).data,
    revoke: (api: ApiClient, communityId: string, invitationId: string) => api.request(apiEndpoints.communities.invitation(communityId, invitationId), revokedSchema, { method: 'DELETE', auth: true }),
  },
} as const;
