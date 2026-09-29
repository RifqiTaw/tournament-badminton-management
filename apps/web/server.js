// Entry point for hosts that run Node apps via a startup file rather than
// `npm start` (e.g. cPanel's "Setup Node.js App" / Passenger), which cannot
// invoke `next start` directly. Keeps the real Next.js router (including the
// rewrites in next.config.ts) — this only supplies the HTTP listener.
process.env.NODE_ENV = 'production';

const { createServer } = require('http');
const next = require('next');

const port = Number(process.env.PORT) || 3001;
const app = next({ dev: false, dir: __dirname });
const handle = app.getRequestHandler();

app.prepare().then(() => {
  createServer((req, res) => handle(req, res)).listen(port, () => {
    console.log(`web listening on ${port}`);
  });
});
