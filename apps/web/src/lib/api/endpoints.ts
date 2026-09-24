export const apiEndpoints = {
  auth: {
    login: '/auth/login',
    refresh: '/auth/refresh',
    logout: '/auth/logout',
    me: '/auth/me',
  },
  public: {
    tournaments: '/public/tournaments',
    tournament: (slug: string) => `/public/tournaments/${encodeURIComponent(slug)}`,
    categories: (slug: string) => `/public/tournaments/${encodeURIComponent(slug)}/categories`,
    schedule: (slug: string) => `/public/tournaments/${encodeURIComponent(slug)}/schedule`,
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
    assignedMatches: '/scorer/matches/assigned',
  },
} as const;
