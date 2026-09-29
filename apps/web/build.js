// `next build` inlines every `NEXT_PUBLIC_*` var into the client bundle at build time, but
// this workspace has no code of its own that loads the monorepo's shared root `.env` (unlike
// apps/api and packages/database, which load it explicitly — see their src/config.ts). Without
// this, a production build silently keeps this file's hardcoded dev fallbacks (see
// src/lib/api/config.ts), which point at localhost.
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

require('child_process').execSync('next build', { stdio: 'inherit' });
