/**
 * `/monitor/tv`: the court monitor for TV browsers (LG webOS and other old engines),
 * where the main app's modern CSS and JavaScript do not run.
 *
 * A plain HTML page with no React and no Tailwind: its own CSS and ES5 script live in
 * `public/monitor-tv/`. It signs in with the same account and API as the app and polls
 * one court. The page itself is never cached (a TV keeps pages a long time), and the
 * assets carry a per-start version so a deploy reaches every TV on its next reload.
 */
export const dynamic = "force-dynamic";

const VERSION = String(Date.now());

const PAGE = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Monitor lapangan (TV)</title>
<link rel="stylesheet" href="/monitor-tv/style.css?v=${VERSION}">
</head>
<body>
<div id="monitor-tv"><div class="screen"><div class="board"><p class="empty">Memuat monitor&hellip;</p></div></div></div>
<noscript><p class="empty">Monitor ini membutuhkan JavaScript.</p></noscript>
<script src="/monitor-tv/app.js?v=${VERSION}"></script>
</body>
</html>
`;

export function GET() {
  return new Response(PAGE, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
