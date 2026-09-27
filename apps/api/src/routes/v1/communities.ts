import {
  createCommunityRequestSchema,
  createInvitationRequestSchema,
  entityIdSchema,
  updateMemberRoleRequestSchema,
} from '@tournament/contracts';
import { Router } from 'express';
import { z } from 'zod';

import type { CommunityService } from '../../application/community-service.js';
import type { ApplicationContext } from '../../application/context.js';
import { COMMUNITY_ADMIN_ROLES, requireCommunityRole } from '../../application/tenant-access.js';
import { collection, success } from '../../http/responses.js';
import { validate } from '../../middleware/validation.js';

const communityParams = z.object({ communityId: entityIdSchema });
const memberParams = z.object({ communityId: entityIdSchema, membershipId: entityIdSchema });
const invitationParams = z.object({ communityId: entityIdSchema, invitationId: entityIdSchema });

export function communityRoutes(context: ApplicationContext, communities: CommunityService) {
  const router = Router();

  router.post('/', validate('body', createCommunityRequestSchema), async (request, response) => {
    success(response, await communities.create(request.body, request.principal!), 201);
  });

  router.get('/', async (request, response) => {
    collection(response, await communities.listMine(request.principal!.id));
  });

  router.get(
    '/:communityId/members',
    validate('params', communityParams),
    requireCommunityRole(context, ['OWNER', 'ADMIN', 'MEMBER'], 'communityId'),
    async (request, response) => {
      collection(response, await communities.listMembers(String(request.params.communityId)));
    },
  );

  router.patch(
    '/:communityId/members/:membershipId',
    validate('params', memberParams),
    validate('body', updateMemberRoleRequestSchema),
    requireCommunityRole(context, COMMUNITY_ADMIN_ROLES, 'communityId'),
    async (request, response) => {
      success(response, await communities.updateMemberRole(
        String(request.params.communityId),
        String(request.params.membershipId),
        request.body,
        request.communityRole!,
      ));
    },
  );

  router.delete(
    '/:communityId/members/:membershipId',
    validate('params', memberParams),
    requireCommunityRole(context, COMMUNITY_ADMIN_ROLES, 'communityId'),
    async (request, response) => {
      await communities.removeMember(String(request.params.communityId), String(request.params.membershipId), request.communityRole!);
      success(response, { removed: true });
    },
  );

  router.post(
    '/:communityId/invitations',
    validate('params', communityParams),
    validate('body', createInvitationRequestSchema),
    requireCommunityRole(context, COMMUNITY_ADMIN_ROLES, 'communityId'),
    async (request, response) => {
      success(response, await communities.createInvitation(String(request.params.communityId), request.body, request.principal!), 201);
    },
  );

  router.get(
    '/:communityId/invitations',
    validate('params', communityParams),
    requireCommunityRole(context, COMMUNITY_ADMIN_ROLES, 'communityId'),
    async (request, response) => {
      collection(response, await communities.listInvitations(String(request.params.communityId)));
    },
  );

  router.delete(
    '/:communityId/invitations/:invitationId',
    validate('params', invitationParams),
    requireCommunityRole(context, COMMUNITY_ADMIN_ROLES, 'communityId'),
    async (request, response) => {
      await communities.revokeInvitation(String(request.params.communityId), String(request.params.invitationId));
      success(response, { revoked: true });
    },
  );

  return router;
}
