import type { Principal } from '../application/context.js';
import type { CommunityRole } from '../application/tenant-access.js';

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      principal?: Principal;
      /** Set by tenant-access middleware once the request's community has been resolved. */
      communityId?: string;
      communityRole?: CommunityRole;
    }
  }
}

export {};
