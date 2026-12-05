/*
 * Court monitor for TV browsers (LG webOS and other old engines).
 *
 * Written in ES5 on purpose (no let/const, arrow functions, fetch, Promise or
 * Array.prototype.find) so it runs where the main app's modern JavaScript does not.
 * It signs in with the same account and API as the app, then polls one court:
 * the court's queue for what plays there, and the live match for its score.
 *
 * window.MonitorTv exposes the pure parts for tests; set window.MONITOR_TV_NO_START
 * before loading to keep it from starting.
 */
(function () {
  'use strict';

  var API = '/api/v1';
  // Live updates: the server holds each ask until this court changes (long polling),
  // so a point shows within a moment and a quiet court costs about three asks a minute.
  var PULSE_WAIT_S = 20;
  var PULSE_TIMEOUT_MS = 30000;
  // Polling, as a safety net: rare while live updates flow, quick while they do not.
  var QUEUE_EVERY_MS = 5000;
  var SCORE_EVERY_MS = 2500;
  var QUEUE_SAFETY_MS = 30000;
  var SCORE_SAFETY_MS = 15000;
  var MAX_BACKOFF_MS = 15000;
  var STALE_MS = 60000;

  // ---------------------------------------------------------------- helpers
  function first(list, test) {
    for (var i = 0; i < list.length; i += 1) if (test(list[i])) return list[i];
    return null;
  }

  function query(name) {
    var match = new RegExp('[?&]' + name + '=([^&#]*)').exec(window.location.search);
    return match ? decodeURIComponent(match[1].replace(/\+/g, ' ')) : null;
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.appendChild(document.createTextNode(String(text)));
    return node;
  }

  function pad(value) {
    return value < 10 ? '0' + value : String(value);
  }

  /** "12:05" or "1:02:05" from a duration in milliseconds. */
  function duration(ms) {
    var total = Math.max(0, Math.floor(ms / 1000));
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var seconds = total % 60;
    return (hours > 0 ? hours + ':' + pad(minutes) : String(minutes)) + ':' + pad(seconds);
  }

  /** "16.30" in the tournament's time zone where the engine knows it, else the TV's own. */
  function clockTime(iso, timeZone) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    try {
      return date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: timeZone });
    } catch (error) {
      return pad(date.getHours()) + '.' + pad(date.getMinutes());
    }
  }

  // ------------------------------------------------------------- the board
  /**
   * What the board shows, from the court's queue, the last match detail read, and
   * the match shown before. The match on court stays up with its result once it is
   * over, until the next one starts. Pure: no DOM, no network.
   */
  function boardModel(queue, detail, previousId) {
    var playing = first(queue, function (match) { return match.status === 'IN_PROGRESS'; });
    var shownId = playing ? playing.id : null;
    if (!shownId && previousId && detail && detail.id === previousId && detail.status === 'COMPLETED') shownId = previousId;
    var shown = null;
    if (shownId) {
      if (detail && detail.id === shownId) shown = detail;
      else shown = playing;
    }
    var next = first(queue, function (match) { return match.status !== 'IN_PROGRESS' && match.id !== shownId; });
    return { shownId: shownId, shown: shown, hasScore: !!(shown && shown.sets), next: next };
  }

  /** The game being played, or the last one when none is (between games, or finished). */
  function activeGame(sets) {
    if (!sets || sets.length === 0) return null;
    var live = first(sets, function (set) { return set.status === 'IN_PROGRESS'; });
    return live || sets[sets.length - 1];
  }

  /**
   * The side whose points box lights up: the side that won the last rally (in
   * badminton, the side now serving); between games the game's winner; once the
   * match is over, the match's winner. Null before the first rally.
   */
  function markedSide(match) {
    if (match.status === 'COMPLETED') {
      if (match.winnerTeamId && match.winnerTeamId === match.homeTeamId) return 'home';
      if (match.winnerTeamId && match.winnerTeamId === match.awayTeamId) return 'away';
      return null;
    }
    var active = activeGame(match.sets);
    if (!active) return null;
    if (active.status === 'COMPLETED') return active.winner === 'HOME' ? 'home' : active.winner === 'AWAY' ? 'away' : null;
    if (active.homeScore + active.awayScore === 0) return null;
    var service = active.serviceState;
    return service && service.side === 'HOME' ? 'home' : service && service.side === 'AWAY' ? 'away' : null;
  }

  /** The header's game label: "GIM 2", "GIM 2 SELESAI" between games, "SELESAI" at the end. */
  function gameLabel(match) {
    if (match.status === 'COMPLETED') return 'SELESAI';
    var active = activeGame(match.sets);
    if (!active) return '';
    return 'GIM ' + active.setNumber + (active.status === 'COMPLETED' ? ' SELESAI' : '');
  }

  function sideNames(match, side) {
    var players = match.context && match.context.players && match.context.players[side];
    if (players && players.length) return players;
    var team = match.context && (side === 'home' ? match.context.homeTeam : match.context.awayTeam);
    return [team ? team.displayName : 'Belum ditentukan'];
  }

  // ---------------------------------------------------------------- network
  var accessToken = null;
  var refreshing = null; // callbacks waiting for one refresh in flight
  var clockSkew = 0; // server time minus TV time, from the Date header

  function request(method, path, body, done, timeoutMs) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, API + path, true);
    xhr.setRequestHeader('Accept', 'application/json');
    if (body !== null) xhr.setRequestHeader('Content-Type', 'application/json');
    if (accessToken) xhr.setRequestHeader('Authorization', 'Bearer ' + accessToken);
    xhr.withCredentials = true;
    xhr.timeout = timeoutMs || 10000;
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      var server = Date.parse(xhr.getResponseHeader('Date') || '');
      if (!isNaN(server)) clockSkew = server - Date.now();
      var data = null;
      try { data = JSON.parse(xhr.responseText); } catch (error) { data = null; }
      done(xhr.status, data);
    };
    xhr.ontimeout = function () { /* readyState 4 with status 0 follows */ };
    xhr.send(body === null ? null : JSON.stringify(body));
  }

  /** Swaps the refresh cookie for an access token; concurrent callers share one call. */
  function refresh(done) {
    if (refreshing) { refreshing.push(done); return; }
    refreshing = [done];
    accessToken = null;
    request('POST', '/auth/refresh', {}, function (status, data) {
      var ok = status === 200 && data && data.data && data.data.accessToken;
      if (ok) accessToken = data.data.accessToken;
      var waiting = refreshing;
      refreshing = null;
      for (var i = 0; i < waiting.length; i += 1) waiting[i](!!ok);
    });
  }

  /** A signed-in GET: refreshes the token once on 401, then asks to sign in. */
  function get(path, done, timeoutMs) {
    request('GET', path, null, function (status, data) {
      if (status !== 401) { done(status, data); return; }
      refresh(function (ok) {
        if (!ok) { showLogin(null); return; }
        request('GET', path, null, done, timeoutMs);
      });
    }, timeoutMs);
  }

  // --------------------------------------------------------------- screens
  var root;

  function render(node) {
    while (root.firstChild) root.removeChild(root.firstChild);
    root.appendChild(node);
  }

  function showLogin(message) {
    stopPolling();
    var panel = el('div', 'panel');
    panel.appendChild(el('h1', null, 'Monitor lapangan'));
    panel.appendChild(el('p', null, 'Masuk dengan akun panitia atau wasit. Cukup sekali di TV ini.'));
    var form = el('form');
    form.appendChild(el('label', null, 'Email'));
    var email = el('input');
    email.type = 'email';
    email.name = 'email';
    form.appendChild(email);
    form.appendChild(el('label', null, 'Kata sandi'));
    var password = el('input');
    password.type = 'password';
    password.name = 'password';
    form.appendChild(password);
    var button = el('button', null, 'Masuk');
    button.type = 'submit';
    form.appendChild(button);
    var error = el('p', 'error', message || '');
    form.appendChild(error);
    form.onsubmit = function (event) {
      if (event && event.preventDefault) event.preventDefault();
      button.disabled = true;
      error.firstChild.nodeValue = 'Masuk…';
      request('POST', '/auth/login', { email: email.value, password: password.value }, function (status, data) {
        button.disabled = false;
        if (status === 200 && data && data.data && data.data.accessToken) {
          accessToken = data.data.accessToken;
          start();
          return;
        }
        error.firstChild.nodeValue = (data && data.error && data.error.message) || 'Gagal masuk. Periksa koneksi lalu coba lagi.';
      });
      return false;
    };
    panel.appendChild(form);
    render(el('div', 'screen').appendChild(panel).parentNode);
    email.focus();
  }

  /** Without a court in the address: the courts this account can follow. */
  function showCourts(tournamentId) {
    get('/scorer/courts', function (status, data) {
      if (status !== 200 || !data) { showMessage('Daftar lapangan tidak bisa dimuat. Mencoba lagi…'); setTimeout(function () { showCourts(tournamentId); }, 5000); return; }
      var panel = el('div', 'panel');
      panel.appendChild(el('h1', null, 'Pilih lapangan'));
      var any = false;
      for (var i = 0; i < data.data.length; i += 1) {
        var tournament = data.data[i];
        if (tournamentId && tournament.id !== tournamentId) continue;
        panel.appendChild(el('p', 'group', tournament.name));
        for (var j = 0; j < tournament.courts.length; j += 1) {
          var court = tournament.courts[j];
          var link = el('a', 'link', court.name);
          link.href = '/monitor/tv?tournamentId=' + encodeURIComponent(tournament.id) + '&courtId=' + encodeURIComponent(court.id);
          panel.appendChild(link);
          any = true;
        }
      }
      if (!any) panel.appendChild(el('p', null, 'Akun ini belum punya lapangan yang bisa dipantau.'));
      render(el('div', 'screen').appendChild(panel).parentNode);
      var firstLink = panel.getElementsByTagName('a')[0];
      if (firstLink) firstLink.focus();
    });
  }

  function showMessage(text) {
    var screen = el('div', 'screen');
    var board = el('div', 'board');
    board.appendChild(el('p', 'empty', text));
    screen.appendChild(board);
    render(screen);
  }

  // ----------------------------------------------------------- one court
  var state = { tournamentId: null, courtId: null, courtName: null, timeZone: 'Asia/Makassar', queue: null, detail: null, shownId: null, lastUpdate: null, failures: 0, cursor: null, live: false, pulseFailures: 0 };
  // One timer per job, so a job asked for early never runs twice in parallel.
  var jobs = { queue: null, score: null, pulse: null, tick: null };
  var busy = { queue: false, score: false };
  var again = { queue: false, score: false };
  // Bumped on every (re)start, so answers to an older run's requests are dropped.
  var generation = 0;

  function stopPolling() {
    generation += 1;
    for (var job in jobs) {
      if (jobs.hasOwnProperty(job) && jobs[job]) { clearTimeout(jobs[job]); jobs[job] = null; }
    }
    busy.queue = busy.score = again.queue = again.score = false;
  }

  function schedule(job, fn, ms) {
    if (jobs[job]) clearTimeout(jobs[job]);
    jobs[job] = setTimeout(function () { jobs[job] = null; fn(); }, ms);
  }

  function backoff(base) {
    return Math.min(MAX_BACKOFF_MS, base * Math.pow(2, Math.min(state.failures, 3)));
  }

  function queueEvery() { return state.live ? QUEUE_SAFETY_MS : backoff(QUEUE_EVERY_MS); }
  function scoreEvery() { return state.live ? SCORE_SAFETY_MS : SCORE_EVERY_MS; }

  /** Reads what plays on this court. Asked again while a read is out: once more after it. */
  function pollQueue() {
    if (busy.queue) { again.queue = true; return; }
    busy.queue = true;
    var run = generation;
    get('/scorer/tournaments/' + encodeURIComponent(state.tournamentId) + '/courts/' + encodeURIComponent(state.courtId) + '/queue', function (status, data) {
      if (run !== generation) return;
      busy.queue = false;
      if (status === 200 && data && data.data) {
        state.queue = data.data;
        state.failures = 0;
        var model = boardModel(state.queue, state.detail, state.shownId);
        if (model.shownId && model.shownId !== state.shownId) {
          state.shownId = model.shownId;
          pollScore();
        } else if (!model.shownId) {
          state.shownId = null;
        }
      } else {
        state.failures += 1;
      }
      draw();
      if (again.queue) { again.queue = false; pollQueue(); return; }
      schedule('queue', pollQueue, queueEvery());
    });
  }

  /** Reads the shown match in full (names, clubs, games). A finished one is read no more. */
  function pollScore() {
    var id = state.shownId;
    if (!id) return;
    if (busy.score) { again.score = true; return; }
    busy.score = true;
    var run = generation;
    get('/scorer/matches/' + encodeURIComponent(id), function (status, data) {
      if (run !== generation) return;
      busy.score = false;
      if (status === 200 && data && data.data && data.data.id === state.shownId) {
        var match = data.data;
        if (!state.detail || state.detail.id !== match.id || match.revision >= state.detail.revision) state.detail = match;
        state.lastUpdate = Date.now();
        draw();
      }
      if (again.score) { again.score = false; pollScore(); return; }
      if (state.shownId === id && !(state.detail && state.detail.id === id && state.detail.status === 'COMPLETED')) {
        schedule('score', pollScore, status === 200 ? scoreEvery() : backoff(SCORE_EVERY_MS));
      }
    });
  }

  /** Puts the score a change event carries straight on the board: no read needed. */
  function applyScore(match, revision, score) {
    match.revision = revision;
    match.status = score.status;
    match.homeSetsWon = score.homeSetsWon;
    match.awaySetsWon = score.awaySetsWon;
    match.winnerTeamId = score.winnerTeamId;
    var sets = [];
    for (var i = 0; i < score.sets.length; i += 1) {
      var set = score.sets[i];
      var winner = null;
      if (set.status === 'COMPLETED') winner = set.homeScore > set.awayScore ? 'HOME' : set.awayScore > set.homeScore ? 'AWAY' : null;
      sets.push({ setNumber: set.setNumber, homeScore: set.homeScore, awayScore: set.awayScore, status: set.status, winner: winner, serviceState: set.serviceState || null });
    }
    match.sets = sets;
    if (score.status === 'COMPLETED' && !match.completedAt) match.completedAt = new Date(Date.now() + clockSkew).toISOString();
  }

  function inQueue(matchId) {
    return !!(state.queue && first(state.queue, function (match) { return match.id === matchId; }));
  }

  /** Acts on the changes the server reported for this court. */
  function onEvents(events) {
    var redraw = false;
    var readQueue = false;
    var readScore = false;
    for (var i = 0; i < events.length; i += 1) {
      var event = events[i];
      if (event.type !== 'match.changed') { readQueue = true; continue; }
      var score = event.score;
      var shown = state.detail && state.detail.id === event.matchId && event.matchId === state.shownId ? state.detail : null;
      if (shown && score) {
        if (event.revision > shown.revision) {
          applyScore(shown, event.revision, score);
          state.lastUpdate = Date.now();
          redraw = true;
        }
        // Started, finished or moved: what plays on this court may change.
        if (score.status !== 'IN_PROGRESS' || score.courtId !== state.courtId) readQueue = true;
      } else if (event.matchId === state.shownId) {
        readScore = true;
      } else if ((score && score.courtId === state.courtId) || inQueue(event.matchId) || !score) {
        readQueue = true;
      }
    }
    if (redraw) draw();
    if (readScore) pollScore();
    if (readQueue) pollQueue();
  }

  /** The matches to hear about even once moved off this court: the one shown and the queue. */
  function followedIds() {
    var ids = [];
    if (state.shownId) ids.push(state.shownId);
    for (var i = 0; state.queue && i < state.queue.length && ids.length < 8; i += 1) {
      if (state.queue[i].id !== state.shownId) ids.push(state.queue[i].id);
    }
    return ids.join(',');
  }

  /** Long polling: each answer comes when this court changes, or after PULSE_WAIT_S. */
  function pulse() {
    var run = generation;
    var path = '/realtime/pulse?tournamentId=' + encodeURIComponent(state.tournamentId) + '&courtId=' + encodeURIComponent(state.courtId) + '&matchIds=' + encodeURIComponent(followedIds());
    if (state.cursor) path += '&after=' + state.cursor.seq + '&boot=' + encodeURIComponent(state.cursor.boot) + '&wait=' + PULSE_WAIT_S;
    get(path, function (status, data) {
      if (run !== generation) return;
      if (status === 200 && data && data.data) {
        var answer = data.data;
        var wasLive = state.live;
        state.cursor = { boot: answer.boot, seq: answer.seq };
        state.live = true;
        state.pulseFailures = 0;
        if (answer.reset) { pollQueue(); pollScore(); }
        else onEvents(answer.events || []);
        // Live again: the safety-net reads can slow down.
        if (!wasLive) { schedule('queue', pollQueue, queueEvery()); if (state.shownId) schedule('score', pollScore, scoreEvery()); }
        schedule('pulse', pulse, 0);
        return;
      }
      // No live updates for now: poll quickly until they come back.
      var wasLiveBefore = state.live;
      state.live = false;
      state.pulseFailures += 1;
      if (wasLiveBefore) { pollQueue(); pollScore(); }
      schedule('pulse', pulse, Math.min(30000, 2000 * Math.pow(2, Math.min(state.pulseFailures, 4))));
    }, PULSE_TIMEOUT_MS);
  }

  function draw() {
    if (state.queue === null) { showMessage('Menyambungkan ke lapangan…'); return; }
    var model = boardModel(state.queue, state.detail, state.shownId);
    var shown = model.shown;
    var screen = el('div', 'screen');

    // Header.
    var header = el('div', 'header');
    var courtName = state.courtName || (shown && shown.context.court && shown.context.court.name) || (model.next && model.next.context.court && model.next.context.court.name) || 'Lapangan';
    // The court, big; then only the match clock and the connection.
    header.appendChild(el('span', 'court', courtName));
    header.appendChild(el('span', 'info'));
    if (shown && shown.sets) header.appendChild(el('span', 'game', gameLabel(shown)));
    if (shown && shown.startedAt) {
      var end = shown.completedAt ? Date.parse(shown.completedAt) : Date.now() + clockSkew;
      header.appendChild(el('span', 'clock', duration(end - Date.parse(shown.startedAt))));
    }
    header.appendChild(el('span', state.failures > 0 ? 'conn bad' : 'conn', state.failures > 0 ? 'Gangguan koneksi, mencoba lagi…' : 'Tersambung'));
    screen.appendChild(header);

    // Board.
    var board = el('div', 'board');
    if (shown && model.hasScore) {
      // Broadcast style, as on PBSI/Sirnas boards: one line per pair in capitals (each
      // name cut when too long), the club under it, the earlier games' points small
      // beside the points box. Each side has its own colour (team 1 orange, team 2
      // green); the side that won the last rally has its names and points lit.
      var active = activeGame(shown.sets);
      var finished = shown.status === 'COMPLETED';
      var marked = markedSide(shown);
      var sides = ['home', 'away'];
      for (var s = 0; s < sides.length; s += 1) {
        var side = sides[s];
        var row = el('div', 'side ' + side + (marked === side ? ' on' : ''));
        var names = el('div', 'names');
        var list = sideNames(shown, side);
        var line = el('div', 'name');
        for (var n = 0; n < list.length; n += 1) {
          if (n > 0) line.appendChild(el('span', 'sep', ' / '));
          line.appendChild(el('span', 'player', list[n]));
        }
        names.appendChild(line);
        var clubs = shown.context.clubs && shown.context.clubs[side];
        if (clubs && clubs.length) names.appendChild(el('div', 'club', clubs.join(' / ')));
        row.appendChild(names);
        var games = el('div', 'games');
        for (var g = 0; g < shown.sets.length; g += 1) {
          if (shown.sets[g] === active) continue;
          games.appendChild(el('span', null, side === 'home' ? shown.sets[g].homeScore : shown.sets[g].awayScore));
        }
        row.appendChild(games);
        row.appendChild(el('div', 'points', active ? (side === 'home' ? active.homeScore : active.awayScore) : 0));
        board.appendChild(row);
      }
      if (!finished && state.lastUpdate && Date.now() - state.lastUpdate > STALE_MS) {
        board.appendChild(el('p', 'stale', 'Skor terakhir masuk ' + Math.round((Date.now() - state.lastUpdate) / 60000) + ' menit lalu · menunggu sinkron dari HP wasit'));
      }
    } else if (shown) {
      board.appendChild(el('p', 'empty', 'Memuat skor…'));
    } else {
      board.appendChild(el('p', 'empty', 'Belum ada pertandingan berlangsung di lapangan ini'));
    }
    screen.appendChild(board);

    // Footer.
    var footer = el('div', 'footer');
    var next = model.next;
    if (next) {
      footer.appendChild(el('span', next.calledAt ? 'called' : 'muted', (next.calledAt ? 'Dipanggil' : 'Berikutnya') + (next.matchNumber ? ' · #' + next.matchNumber : '') + ': '));
      footer.appendChild(el('span', 'team', next.context.homeTeam ? next.context.homeTeam.displayName : 'Belum ditentukan'));
      footer.appendChild(el('span', 'muted', ' vs '));
      footer.appendChild(el('span', 'team', next.context.awayTeam ? next.context.awayTeam.displayName : 'Belum ditentukan'));
      if (next.scheduledAt) footer.appendChild(el('span', 'muted', ' · ' + clockTime(next.scheduledAt, state.timeZone)));
    } else {
      footer.appendChild(el('span', 'muted', 'Tidak ada pertandingan berikutnya di lapangan ini.'));
    }
    screen.appendChild(footer);
    render(screen);
    fitNames(screen);
  }

  // Each row's fitted names, by what was fitted (the names, whether lit, the space beside
  // the points, the screen): the board is drawn every second, so measuring only when one
  // of those changes keeps that cheap.
  var fittedNames = {};
  var fittedCount = 0;
  // The names fill the top three quarters of the row (12vw), always on one line.
  var NAME_SLOT_VW = 12;
  var NAME_LINE = 1.05;
  // Too long for that line, they are narrowed (as broadcast boards do) down to this
  // share of their width; then made smaller, down to this size; then cut with "…".
  // Never on a second line.
  var NARROWEST = 0.6;
  var NAME_MIN_VW = 5.5;

  function setTransform(node, value) {
    node.style.webkitTransform = value;
    node.style.transform = value;
  }

  /**
   * Fills each row's name slot on one line: the names at the full height of the slot when
   * they fit, narrowed when they are too long, smaller only when narrowing is not enough
   * (down to NAME_MIN_VW), and cut with "…" last. Each row is fitted on its own, so a
   * short pair is never made small by a long one.
   */
  function fitNames(screen) {
    var lines = screen.getElementsByClassName('name');
    var vw = window.innerWidth / 100;
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i];
      var available = line.parentNode.clientWidth;
      var lit = line.parentNode.parentNode.className.indexOf(' on') >= 0;
      var key = window.innerWidth + 'x' + window.innerHeight + '|' + available + '|' + (lit ? '*' : '') + line.textContent;
      var fit = fittedNames[key];
      if (!fit) {
        // A day of matches makes a few hundred entries at most; start over past that.
        fittedCount += 1;
        if (fittedCount > 300) { fittedNames = {}; fittedCount = 1; }
        // Measured at full length: nothing cut, not narrowed.
        setTransform(line, 'none');
        line.style.width = 'auto';
        line.style.maxWidth = 'none';
        line.className += ' measure';
        var size = (NAME_SLOT_VW * vw) / NAME_LINE;
        // scrollWidth leaves out the end padding (a lit name's coloured margin): add it.
        var endPadding = (parseFloat(window.getComputedStyle(line).paddingRight) || 0) + 1;
        var natural;
        for (;;) {
          line.style.fontSize = size + 'px';
          natural = Math.ceil(line.scrollWidth + endPadding);
          // Narrowed as far as allowed, it fits: done. Otherwise a little smaller, and again.
          if (natural * NARROWEST <= available || size <= NAME_MIN_VW * vw) break;
          size = Math.max(NAME_MIN_VW * vw, Math.min(size - 0.1 * vw, size * (available / (natural * NARROWEST))));
        }
        line.className = line.className.replace(' measure', '');
        var scale = natural > available ? Math.max(NARROWEST, available / natural) : 1;
        // Laid out this wide, then narrowed by `scale`: never wider than the space there
        // is; what still does not fit at the smallest size is cut with "…".
        fit = { px: size, scale: scale, width: Math.min(natural, available / scale) };
        fittedNames[key] = fit;
      }
      var px = fit.px;
      var margin = Math.max(0, (NAME_SLOT_VW * vw - NAME_LINE * px) / 2) + 'px';
      line.style.fontSize = px + 'px';
      line.style.marginTop = margin;
      line.style.marginBottom = margin;
      line.style.maxWidth = 'none';
      line.style.width = fit.width + 'px';
      setTransform(line, fit.scale < 1 ? 'scaleX(' + fit.scale + ')' : 'none');
    }
  }

  /** The court's name and the tournament's time zone, for the header and the footer. */
  function loadCourtInfo() {
    var run = generation;
    get('/scorer/courts', function (status, data) {
      if (run !== generation || status !== 200 || !data) return;
      var tournament = first(data.data, function (item) { return item.id === state.tournamentId; });
      if (!tournament) return;
      state.timeZone = tournament.timezone || state.timeZone;
      var court = first(tournament.courts, function (item) { return item.id === state.courtId; });
      if (court) state.courtName = court.name;
      draw();
    });
  }

  function start() {
    stopPolling();
    state.tournamentId = query('tournamentId');
    state.courtId = query('courtId');
    if (!state.courtId || !state.tournamentId) { showCourts(state.tournamentId); return; }
    state.cursor = null;
    state.live = false;
    showMessage('Menyambungkan ke lapangan…');
    loadCourtInfo();
    pollQueue();
    pulse();
    // The match clock ticks every second.
    var tick = function () { if (state.shownId) draw(); schedule('tick', tick, 1000); };
    schedule('tick', tick, 1000);
  }

  window.MonitorTv = { boardModel: boardModel, activeGame: activeGame, sideNames: sideNames, markedSide: markedSide, gameLabel: gameLabel, applyScore: applyScore, duration: duration };

  if (window.MONITOR_TV_NO_START) return;
  root = document.getElementById('monitor-tv');
  // Signed in already (the refresh cookie)? Start; otherwise ask to sign in.
  refresh(function (ok) {
    if (ok) start();
    else showLogin(null);
  });
})();
