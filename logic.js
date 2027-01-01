/*
 * Dialed In — pure logic shared by the app and the test suite.
 * No DOM access here. All dates are local 'YYYY-MM-DD' strings.
 */
(function (g) {
  'use strict';

  var THRESHOLDS = { strict: 0.90, balanced: 0.80, flexible: 0.65 };
  var PRESET_LABELS = { strict: 'Strict', balanced: 'Balanced', flexible: 'Flexible' };
  var DURATION_LABELS = { week: 'Week', month: 'Month', year: 'Year' };

  /* ---------- local-date helpers ---------- */

  function pad(n) { return String(n).length < 2 ? '0' + n : String(n); }
  function toStr(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parse(s) {
    var p = s.split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  function todayStr() { return toStr(new Date()); }
  function addDays(s, n) {
    var d = parse(s);
    d.setDate(d.getDate() + n);
    return toStr(d);
  }
  // Actual number of days in the calendar month containing the given date (28-31).
  function daysInMonthOf(s) {
    var d = parse(s);
    return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  }

  /* ---------- check-in cadence ---------- */

  // Week: 7 daily units. Month: daily, actual days in the start date's calendar
  // month. Year: 52 weekly units.
  function unitCount(duration, startDate) {
    if (duration === 'week') return 7;
    if (duration === 'month') return daysInMonthOf(startDate);
    if (duration === 'year') return 52;
    throw new Error('unknown duration: ' + duration);
  }

  // Every unit as {start, end} (inclusive). Daily units have start === end.
  function unitDates(duration, startDate) {
    var N = unitCount(duration, startDate);
    var units = [];
    var i;
    if (duration === 'year') {
      for (i = 0; i < N; i++) {
        units.push({ start: addDays(startDate, i * 7), end: addDays(startDate, i * 7 + 6) });
      }
    } else {
      for (i = 0; i < N; i++) {
        var d = addDays(startDate, i);
        units.push({ start: d, end: d });
      }
    }
    return units;
  }

  function unitNoun(duration) { return duration === 'year' ? 'week' : 'day'; }

  /* ---------- tolerance formula ---------- */

  // Ceiling on required units so no preset is quietly more lenient than its label.
  function requiredUnits(N, preset) {
    return Math.ceil(N * THRESHOLDS[preset]);
  }
  function missesAllowed(N, preset) {
    return N - requiredUnits(N, preset);
  }

  /* ---------- grid geometry ---------- */

  // cols ~ sqrt(N), capped at 8. Rows fill to hold exactly N tiles; the last
  // row's remainder tiles stretch across the full width so every check-in unit
  // maps to exactly one tile and the tiles cover the whole image.
  function gridFor(N) {
    var cols = Math.min(Math.ceil(Math.sqrt(N)), 8);
    var rows = Math.ceil(N / cols);
    return { cols: cols, rows: rows };
  }

  // N rects in percent units: {x, y, w, h}, covering 100x100 with no gaps.
  function tileRects(N) {
    var grid = gridFor(N);
    var rects = [];
    var rowH = 100 / grid.rows;
    for (var r = 0; r < grid.rows; r++) {
      var isLast = r === grid.rows - 1;
      var inRow = isLast ? N - grid.cols * (grid.rows - 1) : grid.cols;
      var w = 100 / inRow;
      for (var c = 0; c < inRow; c++) {
        rects.push({ x: c * w, y: r * rowH, w: w, h: rowH });
      }
    }
    return rects;
  }

  var api = {
    THRESHOLDS: THRESHOLDS,
    PRESET_LABELS: PRESET_LABELS,
    DURATION_LABELS: DURATION_LABELS,
    toStr: toStr,
    parse: parse,
    todayStr: todayStr,
    addDays: addDays,
    daysInMonthOf: daysInMonthOf,
    unitCount: unitCount,
    unitDates: unitDates,
    unitNoun: unitNoun,
    requiredUnits: requiredUnits,
    missesAllowed: missesAllowed,
    gridFor: gridFor,
    tileRects: tileRects
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else g.DIL = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
