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
  var QUEUE_EVERY_MS = 5000;
  var SCORE_EVERY_MS = 2500;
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

  function statusLine(match) {
    var active = activeGame(match.sets);
    var games = 'gim ' + match.homeSetsWon + '–' + match.awaySetsWon;
    if (match.status === 'COMPLETED') return { text: 'Pertandingan selesai · ' + games, done: true };
    if (active && active.status === 'COMPLETED') return { text: 'Gim ' + active.setNumber + ' selesai · ' + games, done: true };
    if (active) return { text: 'Gim ' + active.setNumber + ' · ' + games, done: false };
    return { text: 'Menunggu gim dimulai', done: false };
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

  function request(method, path, body, done) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, API + path, true);
    xhr.setRequestHeader('Accept', 'application/json');
    if (body !== null) xhr.setRequestHeader('Content-Type', 'application/json');
    if (accessToken) xhr.setRequestHeader('Authorization', 'Bearer ' + accessToken);
    xhr.withCredentials = true;
    xhr.timeout = 10000;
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
  function get(path, done) {
    request('GET', path, null, function (status, data) {
      if (status !== 401) { done(status, data); return; }
      refresh(function (ok) {
        if (!ok) { showLogin(null); return; }
        request('GET', path, null, done);
      });
    });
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
  var state = { tournamentId: null, courtId: null, courtName: null, timeZone: 'Asia/Makassar', queue: null, detail: null, shownId: null, lastUpdate: null, failures: 0 };
  var timers = [];
  // Bumped on every (re)start, so answers to an older run's requests are dropped.
  var generation = 0;

  function stopPolling() {
    generation += 1;
    for (var i = 0; i < timers.length; i += 1) clearTimeout(timers[i]);
    timers = [];
  }

  function later(fn, ms) {
    timers.push(setTimeout(fn, ms));
  }

  function backoff(base) {
    return Math.min(MAX_BACKOFF_MS, base * Math.pow(2, Math.min(state.failures, 3)));
  }

  function pollQueue() {
    var run = generation;
    get('/scorer/tournaments/' + encodeURIComponent(state.tournamentId) + '/courts/' + encodeURIComponent(state.courtId) + '/queue', function (status, data) {
      if (run !== generation) return;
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
        draw();
      } else {
        state.failures += 1;
        draw();
      }
      later(pollQueue, backoff(QUEUE_EVERY_MS));
    });
  }

  var scoreTimer = null;
  function pollScore() {
    if (scoreTimer) { clearTimeout(scoreTimer); scoreTimer = null; }
    var id = state.shownId;
    var run = generation;
    if (!id) return;
    get('/scorer/matches/' + encodeURIComponent(id), function (status, data) {
      if (run !== generation) return;
      if (status === 200 && data && data.data && data.data.id === state.shownId) {
        var match = data.data;
        if (!state.detail || state.detail.id !== match.id || match.revision >= state.detail.revision) state.detail = match;
        state.lastUpdate = Date.now();
        draw();
      }
      // A finished match keeps its result up without more reads.
      if (state.shownId === id && !(state.detail && state.detail.id === id && state.detail.status === 'COMPLETED')) {
        scoreTimer = setTimeout(pollScore, status === 200 ? SCORE_EVERY_MS : backoff(SCORE_EVERY_MS));
        timers.push(scoreTimer);
      }
    });
  }

  function draw() {
    if (state.queue === null) { showMessage('Menyambungkan ke lapangan…'); return; }
    var model = boardModel(state.queue, state.detail, state.shownId);
    var shown = model.shown;
    var screen = el('div', 'screen');

    // Header.
    var header = el('div', 'header');
    var courtName = state.courtName || (shown && shown.context.court && shown.context.court.name) || (model.next && model.next.context.court && model.next.context.court.name) || 'Lapangan';
    header.appendChild(el('span', 'court', courtName));
    header.appendChild(el('span', 'info', shown ? shown.context.category.name + ' · ' + shown.roundLabel + (shown.matchNumber ? ' · #' + shown.matchNumber : '') : ''));
    if (shown && shown.startedAt) {
      var end = shown.completedAt ? Date.parse(shown.completedAt) : Date.now() + clockSkew;
      header.appendChild(el('span', 'clock', duration(end - Date.parse(shown.startedAt))));
    }
    header.appendChild(el('span', state.failures > 0 ? 'conn bad' : 'conn', state.failures > 0 ? 'Gangguan koneksi, mencoba lagi…' : 'Tersambung'));
    screen.appendChild(header);

    // Board.
    var board = el('div', 'board');
    if (shown && model.hasScore) {
      var active = activeGame(shown.sets);
      var finished = shown.status === 'COMPLETED';
      var sides = ['home', 'away'];
      for (var s = 0; s < sides.length; s += 1) {
        var side = sides[s];
        var teamId = side === 'home' ? shown.homeTeamId : shown.awayTeamId;
        var won = finished && shown.winnerTeamId && shown.winnerTeamId === teamId;
        var row = el('div', won ? 'side won' : 'side');
        var names = el('div', 'names');
        var list = sideNames(shown, side);
        var hasPlayers = !!(shown.context.players && shown.context.players[side] && shown.context.players[side].length);
        for (var n = 0; n < list.length; n += 1) {
          var line = el('div', 'name', list[n]);
          var service = active && active.serviceState;
          if (!finished && hasPlayers && service && service.side === side.toUpperCase() && service.playerIndex === n) line.appendChild(el('span', 'serve'));
          names.appendChild(line);
        }
        var clubs = shown.context.clubs && shown.context.clubs[side];
        if (clubs && clubs.length) names.appendChild(el('div', 'club', clubs.join(' · ')));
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
      var line2 = statusLine(shown);
      board.appendChild(el('p', line2.done ? 'status done' : 'status', line2.text));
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
      footer.appendChild(el('span', 'muted', ' · ' + next.context.category.name + (next.scheduledAt ? ' · ' + clockTime(next.scheduledAt, state.timeZone) : '')));
    } else {
      footer.appendChild(el('span', 'muted', 'Tidak ada pertandingan berikutnya di lapangan ini.'));
    }
    screen.appendChild(footer);
    render(screen);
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
    showMessage('Menyambungkan ke lapangan…');
    loadCourtInfo();
    pollQueue();
    // The match clock ticks every second.
    var run = generation;
    var tick = function () { if (run !== generation) return; if (state.shownId) draw(); timers.push(setTimeout(tick, 1000)); };
    timers.push(setTimeout(tick, 1000));
  }

  window.MonitorTv = { boardModel: boardModel, activeGame: activeGame, statusLine: statusLine, sideNames: sideNames, duration: duration };

  if (window.MONITOR_TV_NO_START) return;
  root = document.getElementById('monitor-tv');
  // Signed in already (the refresh cookie)? Start; otherwise ask to sign in.
  refresh(function (ok) {
    if (ok) start();
    else showLogin(null);
  });
})();
