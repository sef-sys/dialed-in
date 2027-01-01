/*
 * Dialed In — app code.
 * Persistence: IndexedDB (kv store for state, images store for photos),
 * with a localStorage fallback if IndexedDB is unavailable.
 */
(function () {
  'use strict';
  var L = DIL;

  /* ================= accent presets (curated, pre-paired contrast) ================= */

  var ACCENTS = {
    terracotta: { label: 'Terracotta', accent: '#C1602E', contrast: '#3A1A0C' },
    gold:       { label: 'Gold',       accent: '#D4A94F', contrast: '#3D2E0A' },
    emerald:    { label: 'Emerald',    accent: '#2E9C6C', contrast: '#0A3624' },
    teal:       { label: 'Deep teal',  accent: '#1F7A7A', contrast: '#072C2C' },
    wine:       { label: 'Wine',       accent: '#8C2F42', contrast: '#F5E6E9' }
  };

  var CHECK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var LOCK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="10.5" width="12" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>';

  /* ================= persistence ================= */

  var Store = (function () {
    var db = null;
    var LS_STATE = 'dialedin:state';
    var LS_IMG = 'dialedin:img:';

    function open() {
      return new Promise(function (resolve) {
        var req;
        try { req = indexedDB.open('dialed-in', 1); } catch (e) { return resolve(null); }
        req.onupgradeneeded = function (e) {
          var d = e.target.result;
          if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
          if (!d.objectStoreNames.contains('images')) d.createObjectStore('images');
        };
        req.onsuccess = function (e) { resolve(e.target.result); };
        req.onerror = function () { resolve(null); };
        req.onblocked = function () { resolve(null); };
      });
    }

    function tx(store, mode, fn) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(store, mode);
        var req = fn(t.objectStore(store));
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
      });
    }

    return {
      backend: 'localStorage',
      init: function () {
        var self = this;
        return open().then(function (d) {
          db = d;
          if (db) self.backend = 'IndexedDB';
          return !!db;
        });
      },
      loadState: function () {
        if (db) {
          return tx('kv', 'readonly', function (s) { return s.get('state'); })
            .catch(function () { return null; })
            .then(function (v) { return v || null; });
        }
        try { return Promise.resolve(JSON.parse(localStorage.getItem(LS_STATE) || 'null')); }
        catch (e) { return Promise.resolve(null); }
      },
      saveState: function (state) {
        var plain = JSON.parse(JSON.stringify(state));
        if (db) {
          return tx('kv', 'readwrite', function (s) { return s.put(plain, 'state'); })
            .catch(function () { try { localStorage.setItem(LS_STATE, JSON.stringify(plain)); } catch (e) {} });
        }
        try { localStorage.setItem(LS_STATE, JSON.stringify(plain)); } catch (e) {}
        return Promise.resolve();
      },
      getImage: function (id) {
        if (db) {
          return tx('images', 'readonly', function (s) { return s.get(id); })
            .catch(function () { return localStorage.getItem(LS_IMG + id); })
            .then(function (v) { return v || localStorage.getItem(LS_IMG + id); });
        }
        return Promise.resolve(localStorage.getItem(LS_IMG + id));
      },
      putImage: function (id, dataUrl) {
        if (db) {
          return tx('images', 'readwrite', function (s) { return s.put(dataUrl, id); }).catch(function () {});
        }
        try { localStorage.setItem(LS_IMG + id, dataUrl); }
        catch (e) { alert('Could not save the photo — storage is full.'); }
        return Promise.resolve();
      },
      delImage: function (id) {
        try { localStorage.removeItem(LS_IMG + id); } catch (e) {}
        if (db) return tx('images', 'readwrite', function (s) { return s.delete(id); }).catch(function () {});
        return Promise.resolve();
      }
    };
  })();

  /* ================= state ================= */

  function defaultState() {
    return {
      version: 1,
      settings: { accent: 'terracotta' },
      recurring: [],     // {id, text, createdDate, endDate|null}
      adhoc: [],         // {id, text, date}
      completions: {},   // {'YYYY-MM-DD': {todoId: true}}
      puzzles: [],       // active puzzles
      archive: []        // unlocked puzzles, newest first
    };
  }

  var state = null;
  var tab = 'today';
  var viewDate = L.todayStr();
  var addKind = 'adhoc';
  var detailPuzzleId = null;
  var selectedUnits = {};   // puzzleId -> unit index (dedicated checklist)
  var flashNudge = 0;       // active-puzzle count to show in the nudge banner
  var imageCache = new Map();

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function plural(n, one, many) { return n === 1 ? one : many; }

  function fmtNice(dateStr, withYear) {
    var d = L.parse(dateStr);
    var opts = { weekday: 'short', month: 'short', day: 'numeric' };
    if (withYear || d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString(undefined, opts);
  }
  function fmtShort(dateStr) {
    return L.parse(dateStr).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function applyAccent() {
    var a = ACCENTS[state.settings.accent] || ACCENTS.terracotta;
    document.documentElement.style.setProperty('--accent', a.accent);
    document.documentElement.style.setProperty('--accent-contrast', a.contrast);
  }

  /* ================= todos (general list) ================= */

  function generalItemsFor(date) {
    var items = [];
    state.recurring.forEach(function (r) {
      if (r.createdDate <= date && (!r.endDate || date < r.endDate)) {
        items.push({ id: r.id, text: r.text, kind: 'recurring' });
      }
    });
    state.adhoc.forEach(function (a) {
      if (a.date === date) items.push({ id: a.id, text: a.text, kind: 'adhoc' });
    });
    return items;
  }

  function isDone(id, date) {
    return !!(state.completions[date] && state.completions[date][id]);
  }

  function setDone(id, date, v) {
    var c = state.completions[date];
    if (v) {
      if (!c) c = state.completions[date] = {};
      c[id] = true;
    } else if (c) {
      delete c[id];
      if (!Object.keys(c).length) delete state.completions[date];
    }
  }

  // A day on the general list is complete when it has at least one item and
  // every item is done. (Days with no items can't count as complete.)
  function isGeneralDayComplete(date) {
    var items = generalItemsFor(date);
    if (!items.length) return false;
    return items.every(function (it) { return isDone(it.id, date); });
  }

  /* ================= puzzles ================= */

  function puzzleUnits(p) { return L.unitDates(p.duration, p.startDate); }

  function findPuzzle(id) {
    for (var i = 0; i < state.puzzles.length; i++) if (state.puzzles[i].id === id) return state.puzzles[i];
    return null;
  }
  function findArchived(id) {
    for (var i = 0; i < state.archive.length; i++) if (state.archive[i].id === id) return state.archive[i];
    return null;
  }

  function isUnitComplete(p, i) {
    var units = puzzleUnits(p);
    var u = units[i];
    if (p.source === 'dedicated') {
      if (!p.tasks.length) return false;
      var done = p.unitChecks[i] || {};
      return p.tasks.every(function (t) { return !!done[t.id]; });
    }
    // attached to the general list
    if (p.duration !== 'year') return isGeneralDayComplete(u.start);
    // weekly unit: every day that has items must be fully complete,
    // and the week must contain at least one item overall
    var any = false;
    for (var d = u.start; d <= u.end; d = L.addDays(d, 1)) {
      var items = generalItemsFor(d);
      if (items.length) {
        any = true;
        for (var k = 0; k < items.length; k++) {
          if (!isDone(items[k].id, d)) return false;
        }
      }
    }
    return any;
  }

  function completedCount(p) {
    var n = 0, N = puzzleUnits(p).length;
    for (var i = 0; i < N; i++) if (isUnitComplete(p, i)) n++;
    return n;
  }

  function missesSoFar(p) {
    var today = L.todayStr();
    var units = puzzleUnits(p);
    var n = 0;
    for (var i = 0; i < units.length; i++) {
      if (units[i].end < today && !isUnitComplete(p, i)) n++;
    }
    return n;
  }

  // Moves any puzzle that reached its requirement into the archive.
  function checkUnlocks() {
    var newly = [];
    var today = L.todayStr();
    state.puzzles = state.puzzles.filter(function (p) {
      var done = completedCount(p);
      if (done >= p.required) {
        var rec = JSON.parse(JSON.stringify(p));
        rec.status = 'unlocked';
        rec.completedUnits = done;
        rec.unlockedDate = today;
        rec.purchased = false;
        rec.purchasedDate = null;
        state.archive.unshift(rec);
        newly.push(rec);
        if (detailPuzzleId === p.id) detailPuzzleId = null;
        return false;
      }
      return true;
    });
    return newly;
  }

  // Every mutation funnels through here: unlock check -> persist -> re-render.
  function commit() {
    var newly = checkUnlocks();
    Store.saveState(state);
    render();
    if (newly.length) showCelebration(newly[0], true);
  }

  /* ================= images ================= */

  function imgTag(id, cls, alt) {
    if (!imageCache.has(id)) {
      imageCache.set(id, null);
      Store.getImage(id).then(function (v) {
        if (v) { imageCache.set(id, v); render(); }
      });
    }
    var src = imageCache.get(id);
    if (src) return '<img class="' + cls + '" src="' + src + '" alt="' + esc(alt || '') + '">';
    return '<div class="' + cls + '" style="background:var(--locked);min-height:60px"></div>';
  }

  function fileToDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  // Downscale to keep stored images small (max 1280px edge, JPEG).
  function processPhoto(dataUrl) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        var MAX = 1280;
        var scale = Math.min(1, MAX / Math.max(img.width, img.height));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * scale));
        c.height = Math.max(1, Math.round(img.height * scale));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = function () { resolve(dataUrl); };
      img.src = dataUrl;
    });
  }

  /* ================= rendering ================= */

  var $view = null;

  function render() {
    document.querySelectorAll('.tab').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === tab);
    });
    if (tab === 'today') renderToday();
    else if (tab === 'puzzles') renderPuzzles();
    else if (tab === 'archive') renderArchive();
    else renderSettings();
  }

  /* ---------- Today ---------- */

  function renderToday() {
    var d = viewDate;
    var isToday = d === L.todayStr();
    var items = generalItemsFor(d);
    var habits = items.filter(function (i) { return i.kind === 'recurring'; });
    var oneoffs = items.filter(function (i) { return i.kind === 'adhoc'; });
    var doneCount = items.filter(function (i) { return isDone(i.id, d); }).length;

    var attached = state.puzzles.filter(function (p) {
      return p.source === 'general' && puzzleUnits(p).some(function (u) { return d >= u.start && d <= u.end; });
    });

    var html = '';
    html += '<div class="date-nav">' +
      '<button class="arrow" data-action="date-prev" title="Previous day">&#8249;</button>' +
      '<div class="date-label">' + (isToday ? 'Today' : esc(fmtNice(d))) +
      '<span class="sub">' + (isToday ? esc(fmtNice(d)) : (d > L.todayStr() ? 'Upcoming' : 'Past day — edits allowed')) + '</span></div>' +
      '<button class="arrow" data-action="date-next" title="Next day">&#8250;</button>' +
      '</div>';
    if (!isToday) html += '<button class="today-link" data-action="date-today">Back to today</button>';

    if (attached.length) {
      html += '<div class="chips-line">' + attached.map(function (p) {
        return '<button class="chip clickable" data-action="open-puzzle" data-id="' + p.id + '">' +
          '<span class="dot"></span>Counts toward ' + esc(p.title || 'a puzzle') + '</button>';
      }).join('') + '</div>';
    }

    html += '<form class="add-form" data-form="add-todo">' +
      '<input class="text-input" name="text" placeholder="Add a task…" autocomplete="off" maxlength="200">' +
      '<button class="btn primary" type="submit">Add</button></form>';
    html += '<div class="seg">' +
      '<button type="button" data-action="add-kind" data-kind="adhoc" class="' + (addKind === 'adhoc' ? 'on' : '') + '">One-off</button>' +
      '<button type="button" data-action="add-kind" data-kind="recurring" class="' + (addKind === 'recurring' ? 'on' : '') + '">Daily habit</button>' +
      '</div>';

    if (!items.length) {
      html += '<div class="empty"><div class="big">&#9675;</div>Nothing on the list for this day.<br>Add a one-off task or a daily habit above.</div>';
    } else {
      if (habits.length) {
        html += '<div class="section-title">Daily habits</div><div class="todo-list">' + habits.map(function (i) { return todoRow(i, d); }).join('') + '</div>';
      }
      if (oneoffs.length) {
        html += '<div class="section-title">Tasks</div><div class="todo-list">' + oneoffs.map(function (i) { return todoRow(i, d); }).join('') + '</div>';
      }
      html += '<div class="view-sub" style="margin-top:14px">' + doneCount + ' of ' + items.length + ' done' +
        (doneCount === items.length ? ' — day complete' : '') + '</div>';
    }

    $view.innerHTML = html;
  }

  function todoRow(item, date) {
    var done = isDone(item.id, date);
    return '<div class="todo-row' + (done ? ' done' : '') + '">' +
      '<label><input type="checkbox" data-action="toggle-todo" data-id="' + item.id + '" data-date="' + date + '"' + (done ? ' checked' : '') + '>' +
      '<span class="cb">' + CHECK_SVG + '</span>' +
      '<span class="todo-text">' + esc(item.text) + '</span></label>' +
      (item.kind === 'recurring' ? '<span class="kind-chip">habit</span>' : '') +
      '<div class="row-actions">' +
      '<button class="icon-btn" data-action="edit-todo" data-id="' + item.id + '" data-kind="' + item.kind + '" title="Rename">&#9998;</button>' +
      '<button class="icon-btn" data-action="del-todo" data-id="' + item.id + '" data-kind="' + item.kind + '" title="Delete">&#10005;</button>' +
      '</div></div>';
  }

  /* ---------- Puzzles ---------- */

  function renderPuzzles() {
    var p = detailPuzzleId ? findPuzzle(detailPuzzleId) : null;
    if (p) return renderPuzzleDetail(p);
    detailPuzzleId = null;

    var html = '<div class="view-title">Puzzles</div>' +
      '<div class="view-sub">Earn your next purchase by showing up.</div>';

    if (flashNudge >= 3) {
      html += '<div class="nudge"><div>You&rsquo;re tracking ' + flashNudge +
        ' active puzzles — spreading todos across many lists makes it easier to fall behind.</div>' +
        '<button class="icon-btn" data-action="dismiss-nudge" title="Dismiss">&#10005;</button></div>';
    }

    html += '<button class="btn primary block" data-action="open-create" style="margin-bottom:16px">+ Start a new puzzle</button>';

    if (!state.puzzles.length) {
      html += '<div class="empty"><div class="big">&#9634;</div>No active puzzles.<br>Pick something you want to buy, set the period, and earn it.</div>';
    } else {
      html += state.puzzles.map(function (pz) {
        var N = pz.N, done = completedCount(pz), noun = L.unitNoun(pz.duration);
        var ended = puzzleUnits(pz)[N - 1].end < L.todayStr();
        return '<button class="puzzle-card" data-action="open-puzzle" data-id="' + pz.id + '">' +
          '<div class="p-thumb">' + imgTag(pz.imageId, 'p-thumb-img') + tileOverlay(pz, done, false) + '</div>' +
          '<div class="p-info">' +
          '<div class="p-title">' + esc(pz.title || 'Untitled reward') + '</div>' +
          '<div class="p-sub">Need <b>' + pz.required + ' of ' + N + ' ' + noun + 's</b> &middot; ' + done + ' complete</div>' +
          '<span class="status-chip' + (ended ? '' : ' accent') + '">' +
          (ended ? 'Period ended' : L.DURATION_LABELS[pz.duration] + ' &middot; ' + L.PRESET_LABELS[pz.preset]) +
          '</span></div></button>';
      }).join('');
    }

    $view.innerHTML = html;
  }

  // Locked tiles overlay the photo; each revealed check-in removes one tile.
  function tileOverlay(p, completedUnits, withIcons) {
    var rects = L.tileRects(p.N);
    var revealed = {};
    p.order.slice(0, completedUnits).forEach(function (idx) { revealed[idx] = true; });
    var html = '';
    rects.forEach(function (r, idx) {
      if (revealed[idx]) return;
      html += '<div class="tile locked' + (withIcons ? '' : ' no-icon') + '" style="left:' + r.x + '%;top:' + r.y + '%;width:' + r.w + '%;height:' + r.h + '%">' + LOCK_SVG + '</div>';
    });
    return html;
  }

  function defaultUnitIndex(p) {
    var units = puzzleUnits(p);
    var t = L.todayStr();
    for (var i = 0; i < units.length; i++) {
      if (t >= units[i].start && t <= units[i].end) return i;
    }
    return t < units[0].start ? 0 : units.length - 1;
  }

  function renderPuzzleDetail(p) {
    var units = puzzleUnits(p);
    var N = p.N;
    var done = completedCount(p);
    var noun = L.unitNoun(p.duration);
    var today = L.todayStr();
    var allowed = N - p.required;
    var missed = missesSoFar(p);
    var remaining = Math.max(0, p.required - done);
    var ended = units[N - 1].end < today;

    var html = '<div class="detail-head">' +
      '<button class="back-btn" data-action="back-puzzles" title="Back">&#8249;</button>' +
      '<div class="view-title">' + esc(p.title || 'Untitled reward') + '</div>' +
      '<button class="btn danger" data-action="del-puzzle" data-id="' + p.id + '">Delete</button>' +
      '</div>';

    html += '<div class="img-frame">' + imgTag(p.imageId, 'detail-img', p.title) + tileOverlay(p, done, true) + '</div>';

    if (ended) {
      html += '<div class="banner-note"><b>The ' + p.duration + ' has ended.</b> You can still check off ' + noun + 's you actually completed — honor system, no cutoff.</div>';
    }

    html += '<div class="card">' +
      '<div class="stat-big"><b>' + done + '</b> of ' + N + ' ' + noun + 's complete</div>' +
      '<div class="stat-sub">Need ' + p.required + ' of ' + N + ' ' + noun + 's to unlock' +
      (remaining > 0 ? ' — ' + remaining + ' to go' : '') + '</div>' +
      '<div class="progress-track"><div class="progress-fill" style="width:' + Math.min(100, (done / p.required) * 100) + '%"></div>' +
      '<div class="progress-goal" style="left:100%"></div></div>' +
      '<div class="stat-row">' +
      '<div class="stat-cell"><div class="n">' + missed + ' / ' + allowed + '</div><div class="l">misses used</div></div>' +
      '<div class="stat-cell"><div class="n">' + esc(fmtShort(p.startDate)) + ' &ndash; ' + esc(fmtShort(units[N - 1].end)) + '</div><div class="l">period</div></div>' +
      '<div class="stat-cell"><div class="n">' + L.PRESET_LABELS[p.preset] + '</div><div class="l">tolerance</div></div>' +
      '</div></div>';

    // unit tracker
    var sel = p.source === 'dedicated' ? (selectedUnits[p.id] != null ? selectedUnits[p.id] : defaultUnitIndex(p)) : -1;
    html += '<div class="section-title">' + (p.duration === 'year' ? 'Weekly check-ins' : 'Daily check-ins') + '</div>';
    html += '<div class="card"><div class="unit-grid">' + units.map(function (u, i) {
      var comp = isUnitComplete(p, i);
      var isCur = today >= u.start && today <= u.end;
      var cls = 'unit-chip';
      if (comp) cls += ' complete';
      else if (u.end < today) cls += ' miss';
      else if (u.start > today) cls += ' future';
      if (isCur) cls += ' today';
      if (i === sel) cls += ' selected';
      var label = p.duration === 'year' ? 'W' + (i + 1) : String(Number(u.start.slice(8, 10)));
      var title = p.duration === 'year' ? 'Week ' + (i + 1) + ': ' + fmtShort(u.start) + ' – ' + fmtShort(u.end) : fmtNice(u.start);
      return '<button class="' + cls + '" data-action="unit" data-pid="' + p.id + '" data-i="' + i + '" title="' + esc(title) + '">' +
        (comp ? CHECK_SVG : label) + '</button>';
    }).join('') + '</div>' +
      '<div class="unit-legend">' +
      '<span class="lg-complete"><i></i>complete</span>' +
      '<span class="lg-today"><i></i>current</span>' +
      '<span class="lg-miss"><i></i>missed so far</span>' +
      '</div></div>';

    if (p.source === 'dedicated') {
      var u = units[sel];
      var unitName = (p.duration === 'year' ? 'Week ' + (sel + 1) : fmtNice(u.start));
      var range = p.duration === 'year' ? fmtShort(u.start) + ' – ' + fmtShort(u.end) : '';
      var checks = p.unitChecks[sel] || {};
      html += '<div class="section-title">Check-in</div><div class="card">' +
        '<div class="checklist-head"><span class="t">' + esc(unitName) + '</span>' + (range ? '<span class="d">' + esc(range) + '</span>' : '') + '</div>';
      if (!p.tasks.length) {
        html += '<div class="stat-sub">No tasks yet — add at least one below. A ' + noun + ' only counts once every task on the list is done.</div>';
      } else {
        html += '<div class="todo-list" style="margin-top:8px">' + p.tasks.map(function (t) {
          var c = !!checks[t.id];
          return '<div class="todo-row' + (c ? ' done' : '') + '">' +
            '<label><input type="checkbox" data-action="toggle-ptask" data-pid="' + p.id + '" data-task="' + t.id + '" data-unit="' + sel + '"' + (c ? ' checked' : '') + '>' +
            '<span class="cb">' + CHECK_SVG + '</span>' +
            '<span class="todo-text">' + esc(t.text) + '</span></label></div>';
        }).join('') + '</div>';
      }
      html += '</div>';

      html += '<div class="section-title">This puzzle&rsquo;s task list</div><div class="card">' +
        '<div class="stat-sub" style="margin-bottom:4px">These apply to every ' + noun + ' of the puzzle.</div>' +
        p.tasks.map(function (t) {
          return '<div class="task-row"><span class="todo-text">' + esc(t.text) + '</span>' +
            '<div class="row-actions">' +
            '<button class="icon-btn" data-action="edit-ptask" data-pid="' + p.id + '" data-task="' + t.id + '" title="Rename">&#9998;</button>' +
            '<button class="icon-btn" data-action="del-ptask" data-pid="' + p.id + '" data-task="' + t.id + '" title="Delete">&#10005;</button>' +
            '</div></div>';
        }).join('') +
        '<form class="add-inline" data-form="add-ptask" data-pid="' + p.id + '">' +
        '<input class="text-input" name="text" placeholder="Add a task to this puzzle…" autocomplete="off" maxlength="200">' +
        '<button class="btn ghost" type="submit">Add</button></form></div>';
    } else {
      html += '<div class="section-title">Todo source</div><div class="card">' +
        '<div class="stat-sub">This puzzle is judged against your <b style="color:var(--text)">general todo list</b>. A ' + noun + ' counts once every item on the list for ' +
        (p.duration === 'year' ? 'each day of the week' : 'that day') + ' is done. ' +
        (p.duration === 'year' ? 'Days with no items don&rsquo;t block the week, but an empty week doesn&rsquo;t count.' : 'A day with no items doesn&rsquo;t count as complete.') +
        '</div>' +
        '<button class="btn ghost" data-action="goto-today" style="margin-top:12px">Open today&rsquo;s list</button></div>';
    }

    if (p.url) {
      html += '<div class="view-sub" style="margin-top:4px">Reward link saved — it unlocks with the puzzle.</div>';
    }

    $view.innerHTML = html;
  }

  /* ---------- Archive ---------- */

  function renderArchive() {
    var html = '<div class="view-title">Archive</div>' +
      '<div class="view-sub">Every puzzle you&rsquo;ve unlocked. Browsable, not editable.</div>';

    if (!state.archive.length) {
      html += '<div class="empty"><div class="big">&#9633;</div>Nothing here yet.<br>Unlocked puzzles land here permanently.</div>';
    } else {
      html += '<div class="archive-grid">' + state.archive.map(function (rec) {
        return '<div class="arch-card">' +
          '<button class="arch-img-btn" data-action="view-archived" data-id="' + rec.id + '" title="View">' +
          imgTag(rec.imageId, 'arch-img', rec.title) + '</button>' +
          '<div class="arch-body">' +
          '<div class="arch-title">' + esc(rec.title || 'Untitled reward') + '</div>' +
          '<div class="arch-meta">' +
          '<span class="badge">' + L.DURATION_LABELS[rec.duration] + '</span>' +
          '<span class="badge">' + L.PRESET_LABELS[rec.preset] + '</span>' +
          '<span class="badge">' + (rec.source === 'dedicated' ? 'Dedicated list' : 'General list') + '</span>' +
          (rec.purchased ? '<span class="badge accent">Purchased</span>' : '') +
          '</div>' +
          '<div class="arch-date">Unlocked ' + esc(fmtNice(rec.unlockedDate, true)) +
          (rec.purchased && rec.purchasedDate ? '<br>Purchased ' + esc(fmtNice(rec.purchasedDate, true)) : '') + '</div>' +
          '<div class="arch-actions">' +
          (rec.url ? '<a class="btn primary" href="' + esc(rec.url) + '" target="_blank" rel="noopener">Go buy it</a>' : '') +
          '<button class="btn ghost" data-action="toggle-purchased" data-id="' + rec.id + '">' +
          (rec.purchased ? 'Not purchased yet' : 'Mark as Purchased') + '</button>' +
          '</div></div></div>';
      }).join('') + '</div>';
    }

    $view.innerHTML = html;
  }

  /* ---------- Settings ---------- */

  function renderSettings() {
    var current = state.settings.accent;
    var html = '<div class="view-title">Settings</div>' +
      '<div class="view-sub">Make it yours.</div>';

    html += '<div class="section-title">Accent color</div><div class="card">' +
      '<div class="stat-sub">Used for revealed tiles, buttons, and celebrations. Curated presets only — every option is pre-vetted for contrast on the charcoal theme.</div>' +
      '<div class="swatches">' + Object.keys(ACCENTS).map(function (key) {
        var a = ACCENTS[key];
        return '<div class="swatch-wrap"><button class="swatch' + (key === current ? ' sel' : '') + '" data-action="accent" data-accent="' + key + '"' +
          ' style="background:' + a.accent + ';color:' + a.contrast + '" title="' + esc(a.label) + '">' + CHECK_SVG + '</button>' +
          '<span class="swatch-label">' + esc(a.label) + (key === 'terracotta' ? ' (default)' : '') + '</span></div>';
      }).join('') + '</div></div>';

    html += '<div class="section-title">About</div><div class="card">' +
      '<div class="stat-sub"><b style="color:var(--text)">Dialed In</b> is a trust-based accountability tool: complete your todos over a set period to earn a purchase you&rsquo;ve pre-committed to. ' +
      'Nothing is verified or locked — the value is the ritual.</div>' +
      '<div class="settings-note">Data is stored on this device via ' + Store.backend + ' and survives closing the app.</div>' +
      '</div>';

    $view.innerHTML = html;
  }

  /* ================= create-puzzle modal ================= */

  function openCreateModal() {
    var root = document.getElementById('modal-root');
    var today = L.todayStr();
    var monthN = L.daysInMonthOf(today);
    var m = { photo: null, duration: 'week', source: 'dedicated', preset: 'balanced' };

    var durationSubs = {
      week: '7 daily check-ins',
      month: 'Daily &middot; ' + monthN + ' days this month',
      year: '52 weekly check-ins'
    };

    root.innerHTML =
      '<div class="modal-backdrop" id="create-backdrop"><div class="modal">' +
      '<h2>Start a new puzzle</h2>' +

      '<div class="field"><span class="f-label">Photo of the reward (required)</span>' +
      '<label class="photo-drop" id="photo-drop">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="9" cy="10.5" r="1.7" fill="currentColor"/><path d="M4 18l5-5 3.5 3.5L16 13l4 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>' +
      '<span class="drop-hint">Tap to add a photo of what you&rsquo;re earning</span>' +
      '<img alt="Reward preview"><input type="file" id="pz-photo" accept="image/*"></label></div>' +

      '<div class="field"><span class="f-label">Name (optional)</span>' +
      '<input class="text-input" id="pz-title" placeholder="e.g. Noise-cancelling headphones" maxlength="80"></div>' +

      '<div class="field"><span class="f-label">Link to buy it (optional)</span>' +
      '<input class="text-input" id="pz-url" type="url" placeholder="https://…" maxlength="500"></div>' +

      '<div class="field"><span class="f-label">Duration</span><div class="radio-cards" id="rc-duration">' +
      ['week', 'month', 'year'].map(function (dur) {
        return '<button type="button" class="radio-card' + (m.duration === dur ? ' sel' : '') + '" data-val="' + dur + '">' +
          '<div class="rc-title">' + L.DURATION_LABELS[dur] + '</div><div class="rc-sub">' + durationSubs[dur] + '</div></button>';
      }).join('') + '</div></div>' +

      '<div class="field"><span class="f-label">Todo source</span><div class="radio-cards" id="rc-source">' +
      '<button type="button" class="radio-card sel" data-val="dedicated"><div class="rc-title">Dedicated list</div><div class="rc-sub">A separate task list just for this puzzle</div></button>' +
      '<button type="button" class="radio-card" data-val="general"><div class="rc-title">General list</div><div class="rc-sub">Judged against your everyday todo list</div></button>' +
      '</div></div>' +

      '<div class="field" id="tasks-field"><span class="f-label">Tasks for this puzzle (one per line)</span>' +
      '<textarea class="text-input" id="pz-tasks" placeholder="Workout 45 min&#10;No takeout&#10;Read 20 pages"></textarea>' +
      '<div class="f-hint">These must all be done each check-in for it to count. You can edit them later.</div></div>' +

      '<div class="field"><span class="f-label">Tolerance</span><div class="radio-cards" id="rc-preset"></div>' +
      '<div class="f-hint" id="tol-summary"></div></div>' +

      '<div class="form-err" id="create-err"></div>' +
      '<div class="modal-actions">' +
      '<button class="btn ghost" id="create-cancel">Cancel</button>' +
      '<button class="btn primary" id="create-submit">Start puzzle</button>' +
      '</div></div></div>';

    var q = function (sel) { return root.querySelector(sel); };

    function refreshTolerance() {
      var N = L.unitCount(m.duration, today);
      var noun = L.unitNoun(m.duration);
      q('#rc-preset').innerHTML = ['strict', 'balanced', 'flexible'].map(function (pr) {
        var req = L.requiredUnits(N, pr);
        var miss = N - req;
        return '<button type="button" class="radio-card' + (m.preset === pr ? ' sel' : '') + '" data-val="' + pr + '">' +
          '<div class="rc-title">' + L.PRESET_LABELS[pr] + '</div>' +
          '<div class="rc-sub">Need <b>' + req + ' of ' + N + '</b> ' + noun + 's</div></button>';
      }).join('');
      var req = L.requiredUnits(N, m.preset);
      q('#tol-summary').textContent = 'Need ' + req + ' of ' + N + ' ' + noun + 's — ' +
        (N - req) + ' ' + plural(N - req, 'miss', 'misses') + ' allowed.';
      q('#rc-preset').querySelectorAll('.radio-card').forEach(function (b) {
        b.addEventListener('click', function () { m.preset = b.getAttribute('data-val'); refreshTolerance(); });
      });
    }

    function wireGroup(id, onPick) {
      q(id).querySelectorAll('.radio-card').forEach(function (b) {
        b.addEventListener('click', function () {
          q(id).querySelectorAll('.radio-card').forEach(function (x) { x.classList.remove('sel'); });
          b.classList.add('sel');
          onPick(b.getAttribute('data-val'));
        });
      });
    }

    wireGroup('#rc-duration', function (v) { m.duration = v; refreshTolerance(); });
    wireGroup('#rc-source', function (v) {
      m.source = v;
      q('#tasks-field').style.display = v === 'dedicated' ? '' : 'none';
    });
    refreshTolerance();

    q('#pz-photo').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      fileToDataUrl(f).then(processPhoto).then(function (data) {
        m.photo = data;
        q('#photo-drop').classList.add('has');
        q('#photo-drop img').src = data;
      });
    });

    function closeModal() { root.innerHTML = ''; }
    q('#create-cancel').addEventListener('click', closeModal);
    q('#create-backdrop').addEventListener('click', function (e) {
      if (e.target === q('#create-backdrop')) closeModal();
    });

    q('#create-submit').addEventListener('click', function () {
      var err = q('#create-err');
      var taskLines = q('#pz-tasks').value.split('\n')
        .map(function (s) { return s.trim(); }).filter(Boolean);
      if (!m.photo) {
        err.textContent = 'Add a photo of the reward — it becomes the puzzle.';
        err.classList.add('show');
        return;
      }
      if (m.source === 'dedicated' && !taskLines.length) {
        err.textContent = 'Add at least one task (a check-in only counts when every task is done).';
        err.classList.add('show');
        return;
      }
      var id = uid();
      var N = L.unitCount(m.duration, today);
      var puzzle = {
        id: id,
        title: q('#pz-title').value.trim(),
        url: q('#pz-url').value.trim(),
        imageId: 'img_' + id,
        duration: m.duration,
        source: m.source,
        preset: m.preset,
        startDate: today,
        N: N,
        required: L.requiredUnits(N, m.preset),
        order: shuffle(Array.apply(null, { length: N }).map(function (_, i) { return i; })),
        tasks: m.source === 'dedicated' ? taskLines.map(function (t) { return { id: uid(), text: t }; }) : [],
        unitChecks: {},
        createdAt: Date.now()
      };
      imageCache.set(puzzle.imageId, m.photo);
      Store.putImage(puzzle.imageId, m.photo).then(function () {
        state.puzzles.push(puzzle);
        if (state.puzzles.length >= 3) flashNudge = state.puzzles.length;
        closeModal();
        tab = 'puzzles';
        detailPuzzleId = id;
        commit();
      });
    });
  }

  /* ================= celebration overlay ================= */

  function showCelebration(rec, fresh) {
    var root = document.getElementById('overlay-root');
    var noun = L.unitNoun(rec.duration);
    var src = imageCache.get(rec.imageId) || '';

    root.innerHTML =
      '<div class="cele-backdrop" id="cele-backdrop"><div class="cele-card">' +
      '<div class="cele-kicker">' + (fresh ? 'Puzzle complete' : 'From the archive') + '</div>' +
      '<div class="cele-title">' + (fresh ? 'Unlocked!' : esc(rec.title || 'Unlocked')) + '</div>' +
      '<div class="cele-sub">' + esc(rec.title || 'Your reward') + ' &middot; ' +
      L.DURATION_LABELS[rec.duration] + ', ' + L.PRESET_LABELS[rec.preset] + ' &middot; ' +
      rec.completedUnits + ' of ' + rec.N + ' ' + noun + 's completed</div>' +
      (src ? '<img class="cele-img" src="' + src + '" alt="' + esc(rec.title || 'Reward') + '">' : '') +
      '<div class="cele-actions">' +
      (rec.url ? '<a class="btn primary block" href="' + esc(rec.url) + '" target="_blank" rel="noopener">Go buy it</a>' : '') +
      '<button class="btn ghost block" data-action="toggle-purchased" data-id="' + rec.id + '" data-overlay="1">' +
      (rec.purchased ? 'Purchased &#10003; (tap to undo)' : 'Mark as Purchased') + '</button>' +
      '<button class="btn ghost block" data-action="close-overlay">Close</button>' +
      '</div></div></div>';

    if (!src) {
      Store.getImage(rec.imageId).then(function (v) {
        if (v) { imageCache.set(rec.imageId, v); showCelebration(rec, fresh); }
      });
    }

    document.getElementById('cele-backdrop').addEventListener('click', function (e) {
      if (e.target.id === 'cele-backdrop') closeOverlay();
    });

    if (fresh) runConfetti();
  }

  function closeOverlay() {
    document.getElementById('overlay-root').innerHTML = '';
    var c = document.getElementById('confetti-canvas');
    if (c) c.remove();
  }

  function runConfetti() {
    var canvas = document.createElement('canvas');
    canvas.id = 'confetti-canvas';
    document.body.appendChild(canvas);
    var ctx = canvas.getContext('2d');
    canvas.width = innerWidth;
    canvas.height = innerHeight;

    var accent = ACCENTS[state.settings.accent] || ACCENTS.terracotta;
    var colors = [accent.accent, '#D4A94F', '#F2F2F2', accent.accent, '#8E8E93'];
    var parts = [];
    for (var i = 0; i < 90; i++) {
      parts.push({
        x: Math.random() * canvas.width,
        y: -20 - Math.random() * canvas.height * 0.4,
        w: 6 + Math.random() * 6,
        h: 8 + Math.random() * 8,
        vy: 2.2 + Math.random() * 3.2,
        vx: -1.2 + Math.random() * 2.4,
        rot: Math.random() * Math.PI,
        vr: -0.12 + Math.random() * 0.24,
        color: colors[i % colors.length]
      });
    }
    var start = performance.now();
    function frame(now) {
      var t = now - start;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      var alpha = t > 2400 ? Math.max(0, 1 - (t - 2400) / 600) : 1;
      ctx.globalAlpha = alpha;
      parts.forEach(function (pt) {
        pt.y += pt.vy;
        pt.x += pt.vx + Math.sin((pt.y + pt.w) / 26);
        pt.rot += pt.vr;
        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.rotate(pt.rot);
        ctx.fillStyle = pt.color;
        ctx.fillRect(-pt.w / 2, -pt.h / 2, pt.w, pt.h);
        ctx.restore();
      });
      if (t < 3000) requestAnimationFrame(frame);
      else canvas.remove();
    }
    requestAnimationFrame(frame);
  }

  /* ================= event handling ================= */

  function onClick(e) {
    var el = e.target.closest('[data-action]');
    if (!el) return;
    var action = el.getAttribute('data-action');
    if (el.tagName === 'INPUT') return; // checkboxes handled on change

    switch (action) {
      case 'tab':
        tab = el.getAttribute('data-tab');
        if (tab !== 'puzzles') detailPuzzleId = null;
        render();
        break;
      case 'date-prev': viewDate = L.addDays(viewDate, -1); render(); break;
      case 'date-next': viewDate = L.addDays(viewDate, 1); render(); break;
      case 'date-today': viewDate = L.todayStr(); render(); break;
      case 'add-kind': addKind = el.getAttribute('data-kind'); render(); break;

      case 'edit-todo': (function () {
        var id = el.getAttribute('data-id'), kind = el.getAttribute('data-kind');
        var list = kind === 'recurring' ? state.recurring : state.adhoc;
        var item = list.filter(function (x) { return x.id === id; })[0];
        if (!item) return;
        var v = prompt('Rename task:', item.text);
        if (v != null && v.trim()) { item.text = v.trim(); commit(); }
      })(); break;

      case 'del-todo': (function () {
        var id = el.getAttribute('data-id'), kind = el.getAttribute('data-kind');
        if (kind === 'adhoc') {
          state.adhoc = state.adhoc.filter(function (x) { return x.id !== id; });
          setDone(id, viewDate, false);
        } else {
          var r = state.recurring.filter(function (x) { return x.id === id; })[0];
          if (!r) return;
          if (r.createdDate === viewDate) {
            state.recurring = state.recurring.filter(function (x) { return x.id !== id; });
          } else {
            // keep history on earlier days; the habit stops from this day on
            r.endDate = viewDate;
          }
          setDone(id, viewDate, false);
        }
        commit();
      })(); break;

      case 'open-create': openCreateModal(); break;
      case 'dismiss-nudge': flashNudge = 0; render(); break;

      case 'open-puzzle':
        detailPuzzleId = el.getAttribute('data-id');
        tab = 'puzzles';
        render();
        break;
      case 'back-puzzles': detailPuzzleId = null; render(); break;
      case 'goto-today': tab = 'today'; viewDate = L.todayStr(); render(); break;

      case 'del-puzzle': (function () {
        var id = el.getAttribute('data-id');
        var p = findPuzzle(id);
        if (!p) return;
        if (!confirm('Delete this puzzle and its progress? The photo is removed too. This cannot be undone.')) return;
        state.puzzles = state.puzzles.filter(function (x) { return x.id !== id; });
        Store.delImage(p.imageId);
        imageCache.delete(p.imageId);
        detailPuzzleId = null;
        commit();
      })(); break;

      case 'unit': (function () {
        var p = findPuzzle(el.getAttribute('data-pid'));
        if (!p) return;
        var i = Number(el.getAttribute('data-i'));
        if (p.source === 'dedicated') {
          selectedUnits[p.id] = i;
          render();
        } else {
          tab = 'today';
          viewDate = puzzleUnits(p)[i].start;
          render();
        }
      })(); break;

      case 'del-ptask': (function () {
        var p = findPuzzle(el.getAttribute('data-pid'));
        if (!p) return;
        var tid = el.getAttribute('data-task');
        p.tasks = p.tasks.filter(function (t) { return t.id !== tid; });
        Object.keys(p.unitChecks).forEach(function (k) { delete p.unitChecks[k][tid]; });
        commit();
      })(); break;

      case 'edit-ptask': (function () {
        var p = findPuzzle(el.getAttribute('data-pid'));
        if (!p) return;
        var t = p.tasks.filter(function (x) { return x.id === el.getAttribute('data-task'); })[0];
        if (!t) return;
        var v = prompt('Rename task:', t.text);
        if (v != null && v.trim()) { t.text = v.trim(); commit(); }
      })(); break;

      case 'toggle-purchased': (function () {
        var rec = findArchived(el.getAttribute('data-id'));
        if (!rec) return;
        rec.purchased = !rec.purchased;
        rec.purchasedDate = rec.purchased ? L.todayStr() : null;
        Store.saveState(state);
        render();
        if (el.getAttribute('data-overlay')) showCelebration(rec, false);
      })(); break;

      case 'view-archived': (function () {
        var rec = findArchived(el.getAttribute('data-id'));
        if (rec) showCelebration(rec, false);
      })(); break;

      case 'accent':
        state.settings.accent = el.getAttribute('data-accent');
        applyAccent();
        Store.saveState(state);
        render();
        break;

      case 'close-overlay': closeOverlay(); break;
    }
  }

  function onChange(e) {
    var el = e.target;
    var action = el.getAttribute && el.getAttribute('data-action');
    if (action === 'toggle-todo') {
      setDone(el.getAttribute('data-id'), el.getAttribute('data-date'), el.checked);
      commit();
    } else if (action === 'toggle-ptask') {
      var p = findPuzzle(el.getAttribute('data-pid'));
      if (!p) return;
      var i = el.getAttribute('data-unit');
      var checks = p.unitChecks[i] || (p.unitChecks[i] = {});
      if (el.checked) checks[el.getAttribute('data-task')] = true;
      else delete checks[el.getAttribute('data-task')];
      commit();
    }
  }

  function onSubmit(e) {
    var form = e.target.closest('[data-form]');
    if (!form) return;
    e.preventDefault();
    var kind = form.getAttribute('data-form');
    var input = form.querySelector('input[name="text"]');
    var text = (input.value || '').trim();
    if (!text) return;

    if (kind === 'add-todo') {
      if (addKind === 'recurring') {
        state.recurring.push({ id: uid(), text: text, createdDate: viewDate, endDate: null });
      } else {
        state.adhoc.push({ id: uid(), text: text, date: viewDate });
      }
      commit();
    } else if (kind === 'add-ptask') {
      var p = findPuzzle(form.getAttribute('data-pid'));
      if (!p) return;
      p.tasks.push({ id: uid(), text: text });
      commit();
    }
  }

  function onKeydown(e) {
    if (e.key === 'Escape') {
      document.getElementById('modal-root').innerHTML = '';
      closeOverlay();
    }
  }

  /* ================= boot ================= */

  function init() {
    $view = document.getElementById('view');
    Store.init().then(function () {
      return Store.loadState();
    }).then(function (loaded) {
      state = loaded || defaultState();
      applyAccent();
      document.addEventListener('click', onClick);
      document.addEventListener('change', onChange);
      document.addEventListener('submit', onSubmit);
      document.addEventListener('keydown', onKeydown);
      render();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
