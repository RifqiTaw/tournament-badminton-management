export const apiEndpoints = {
  auth: {
    register: '/auth/register',
    login: '/auth/login',
    refresh: '/auth/refresh',
    logout: '/auth/logout',
    me: '/auth/me',
  },
  communities: {
    list: '/communities',
    create: '/communities',
    members: (communityId: string) => `/communities/${encodeURIComponent(communityId)}/members`,
    member: (communityId: string, membershipId: string) => `/communities/${encodeURIComponent(communityId)}/members/${encodeURIComponent(membershipId)}`,
    invitations: (communityId: string) => `/communities/${encodeURIComponent(communityId)}/invitations`,
    invitation: (communityId: string, invitationId: string) => `/communities/${encodeURIComponent(communityId)}/invitations/${encodeURIComponent(invitationId)}`,
  },
  invitations: {
    preview: (token: string) => `/invitations/${encodeURIComponent(token)}/preview`,
    accept: (token: string) => `/invitations/${encodeURIComponent(token)}/accept`,
  },
  public: {
    tournaments: '/public/tournaments',
    tournament: (slug: string) => `/public/tournaments/${encodeURIComponent(slug)}`,
    categories: (slug: string) => `/public/tournaments/${encodeURIComponent(slug)}/categories`,
    schedule: (slug: string) => `/public/tournaments/${encodeURIComponent(slug)}/schedule`,
    live: (slug: string) => `/public/tournaments/${encodeURIComponent(slug)}/live`,
    category: (id: string) => `/public/categories/${encodeURIComponent(id)}`,
    categoryTeams: (id: string) => `/public/categories/${encodeURIComponent(id)}/teams`,
    categoryStages: (id: string) => `/public/categories/${encodeURIComponent(id)}/stages`,
    categoryGroups: (id: string) => `/public/categories/${encodeURIComponent(id)}/groups`,
    categoryStandings: (id: string) => `/public/categories/${encodeURIComponent(id)}/standings`,
    categoryMatches: (id: string) => `/public/categories/${encodeURIComponent(id)}/matches`,
    categoryBracket: (id: string) => `/public/categories/${encodeURIComponent(id)}/bracket`,
    match: (id: string) => `/public/matches/${encodeURIComponent(id)}`,
  },
  scorer: {
    courts: '/scorer/courts',
  },
} as const;
