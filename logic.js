/*
 * The Little Match Girl · 리딩나우 듣기 도장판 — core logic
 * Pure functions (no DOM) so the rules can be tested on their own.
 *
 * - 20 stamp board (1..20)
 * - one stamp per day, Korean time (Asia/Seoul = UTC+9, no DST)
 * - separate board per ?id= value (localStorage key includes the id)
 * - 0.5s heard-bucket tracker: a jump of 2s or more is never credited,
 *   95% of the audio must really have been played and the end reached.
 * - optional Google Sheet sync helpers: remember the child's name on this device,
 *   pending/unsent stamps, and server payload -> stamps conversion.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.LMGLogic = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var GOAL = 20;
  var BUCKET = 0.5;        // 0.5-second tracking buckets
  var MAX_STEP = 2.0;      // a timeupdate jump of 2s or more is never credited
  var PASS_RATIO = 0.95;   // 95% of the audio must really have been played
  var STORE_PREFIX = 'lmg_stampboard_v1::';
  var STUDENT_KEY = 'lmg_student_v1';
  var SYNC_PREFIX = 'lmg_sync_v1::';
  var KST_OFFSET_MS = 9 * 60 * 60 * 1000;

  // ---------------------------------------------------------------- dates (KST)
  function kstParts(ms) {
    var d = new Date(ms + KST_OFFSET_MS);
    return {
      y: d.getUTCFullYear(),
      m: d.getUTCMonth() + 1,
      d: d.getUTCDate(),
      h: d.getUTCHours(),
      min: d.getUTCMinutes(),
      wd: d.getUTCDay()
    };
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  // 'YYYY-MM-DD' in Korean time
  function dayKey(ms) {
    var p = kstParts(ms);
    return p.y + '-' + pad2(p.m) + '-' + pad2(p.d);
  }

  // 'YYYY-MM-DD' -> '12/27'
  function shortDate(key) {
    var parts = String(key).split('-');
    if (parts.length < 3) return '';
    return Number(parts[1]) + '/' + Number(parts[2]);
  }

  var WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

  // 2026-12-27 (KST) -> '12월 27일 (일)'
  function koreanDate(ms) {
    var p = kstParts(ms);
    return p.m + '월 ' + p.d + '일 (' + WEEKDAYS[p.wd] + ')';
  }

  // -> '오후 8:52'
  function koreanTime(ms) {
    var p = kstParts(ms);
    var ap = p.h < 12 ? '오전' : '오후';
    var h12 = p.h % 12;
    if (h12 === 0) h12 = 12;
    return ap + ' ' + h12 + ':' + pad2(p.min);
  }

  // ---------------------------------------------------------------- id / names
  function sanitizeId(raw) {
    if (raw === null || raw === undefined) return '';
    var s = String(raw).replace(/[\u0000-\u001f\u007f]/g, '');
    s = s.replace(/\s+/g, ' ').trim();
    if (s.length > 24) s = s.slice(0, 24);
    return s;
  }

  function boardTitle(id) {
    return id ? id + '의 듣기 도장판' : '나의 듣기 도장판';
  }

  function storageKey(id) {
    return STORE_PREFIX + encodeURIComponent(id || '');
  }

  // ---------------------------------------------------------------- stamp board store
  function normalizeStamps(arr) {
    var out = [];
    var seen = {};
    if (!Array.isArray(arr)) return out;
    for (var i = 0; i < arr.length; i++) {
      var s = arr[i];
      if (!s || typeof s.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s.date)) continue;
      if (seen[s.date]) continue;
      var at = (typeof s.at === 'string' && !isNaN(Date.parse(s.at))) ? s.at : (s.date + 'T00:00:00+09:00');
      seen[s.date] = true;
      out.push({ date: s.date, at: at });
    }
    out.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    if (out.length > GOAL) out = out.slice(0, GOAL);
    return out;
  }

  function loadBoard(storage, id) {
    if (!storage) return [];
    try {
      var raw = storage.getItem(storageKey(id));
      if (!raw) return [];
      return normalizeStamps(JSON.parse(raw));
    } catch (e) {
      return [];
    }
  }

  function saveBoard(storage, id, stamps) {
    if (!storage) return false;
    try {
      storage.setItem(storageKey(id), JSON.stringify(stamps));
      return true;
    } catch (e) {
      return false;
    }
  }

  function stampForDay(stamps, ms) {
    var k = dayKey(ms);
    for (var i = 0; i < stamps.length; i++) {
      if (stamps[i].date === k) return stamps[i];
    }
    return null;
  }

  function indexOfStampDate(stamps, dateKey) {
    for (var i = 0; i < stamps.length; i++) {
      if (stamps[i].date === dateKey) return i;
    }
    return -1;
  }

  // Adds today's (KST) stamp at most once. Returns
  // { added, reason: 'ok'|'already_today'|'full', stamp, stamps }
  function addStamp(storage, id, ms) {
    var stamps = loadBoard(storage, id);
    var existing = stampForDay(stamps, ms);
    if (existing) {
      return { added: false, reason: 'already_today', stamp: existing, stamps: stamps };
    }
    if (stamps.length >= GOAL) {
      return { added: false, reason: 'full', stamp: null, stamps: stamps };
    }
    var stamp = { date: dayKey(ms), at: new Date(ms).toISOString() };
    stamps.push(stamp);
    stamps.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    var saved = saveBoard(storage, id, stamps);
    return { added: true, reason: 'ok', stamp: stamp, stamps: stamps, saved: saved };
  }

  function resetBoard(storage, id) {
    if (!storage) return [];
    try {
      if (typeof storage.removeItem === 'function') storage.removeItem(storageKey(id));
      else storage.setItem(storageKey(id), '[]');
    } catch (e) {}
    return [];
  }

  // ---------------------------------------------------------------- Google Sheet sync helpers
  // The child's name is remembered on this device so the plain URL reopens her board.
  function sanitizeName(raw) {
    return sanitizeId(raw);
  }

  function loadStudentName(storage) {
    if (!storage) return '';
    try {
      var raw = storage.getItem(STUDENT_KEY);
      return raw ? sanitizeName(raw) : '';
    } catch (e) {
      return '';
    }
  }

  function saveStudentName(storage, name) {
    var n = sanitizeName(name);
    if (!storage) return n;
    try {
      if (n) storage.setItem(STUDENT_KEY, n);
      else if (typeof storage.removeItem === 'function') storage.removeItem(STUDENT_KEY);
    } catch (e) {}
    return n;
  }

  // Per-student sync bookkeeping:
  //   pending      dates stamped on this device that the server has not confirmed yet
  //   synced       true once this device has successfully matched with the server
  //   pendingReset true when a reset has to be sent to the server again
  function syncKey(id) {
    return SYNC_PREFIX + encodeURIComponent(id || '');
  }

  function normalizeMeta(o) {
    var meta = { pending: [], synced: false, pendingReset: false };
    if (!o || typeof o !== 'object') return meta;
    if (Array.isArray(o.pending)) {
      for (var i = 0; i < o.pending.length; i++) {
        var d = o.pending[i];
        if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && meta.pending.indexOf(d) === -1) {
          meta.pending.push(d);
        }
      }
    }
    meta.synced = !!o.synced;
    meta.pendingReset = !!o.pendingReset;
    return meta;
  }

  function loadSyncMeta(storage, id) {
    if (!storage) return normalizeMeta(null);
    try {
      var raw = storage.getItem(syncKey(id));
      if (!raw) return normalizeMeta(null);
      return normalizeMeta(JSON.parse(raw));
    } catch (e) {
      return normalizeMeta(null);
    }
  }

  function saveSyncMeta(storage, id, meta) {
    if (!storage) return false;
    try {
      storage.setItem(syncKey(id), JSON.stringify(normalizeMeta(meta)));
      return true;
    } catch (e) {
      return false;
    }
  }

  function addPending(storage, id, date) {
    var meta = loadSyncMeta(storage, id);
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && meta.pending.indexOf(date) === -1) {
      meta.pending.push(date);
      meta.pending.sort();
    }
    saveSyncMeta(storage, id, meta);
    return meta;
  }

  function removePending(storage, id, date) {
    var meta = loadSyncMeta(storage, id);
    meta.pending = meta.pending.filter(function (d) { return d !== date; });
    saveSyncMeta(storage, id, meta);
    return meta;
  }

  // Server payload ({ dates: [...], entries: [{date, at}] }) -> stamps array
  function serverStamps(data) {
    var arr = [];
    if (!data || typeof data !== 'object') return arr;
    if (Array.isArray(data.entries)) {
      for (var i = 0; i < data.entries.length; i++) {
        var e = data.entries[i];
        if (e && typeof e.date === 'string') {
          arr.push({ date: e.date, at: (typeof e.at === 'string' && e.at) ? e.at : (e.date + 'T00:00:00+09:00') });
        }
      }
    }
    if (Array.isArray(data.dates)) {
      for (var j = 0; j < data.dates.length; j++) {
        var d = data.dates[j];
        if (typeof d === 'string') arr.push({ date: d, at: d + 'T00:00:00+09:00' });
      }
    }
    return normalizeStamps(arr);
  }

  function mergeStamps(a, b) {
    return normalizeStamps((a || []).concat(b || []));
  }

  function buildApiUrl(apiUrl, action, boardId, student) {
    var base = String(apiUrl || '');
    if (!base) return '';
    var sep = base.indexOf('?') >= 0 ? '&' : '?';
    var q = 'action=' + encodeURIComponent(action) + '&board=' + encodeURIComponent(boardId || '');
    if (student) q += '&student=' + encodeURIComponent(student);
    return base + sep + q;
  }

  function stampPayload(boardId, student, dateKst) {
    return { action: 'stamp', board: boardId, student: student, date_kst: dateKst };
  }

  // ---------------------------------------------------------------- heard-bucket tracker
  function createTracker(duration) {
    var t = {
      duration: 0,
      bucketSeconds: BUCKET,
      maxStep: MAX_STEP,
      passRatio: PASS_RATIO,
      bucketCount: 0,
      cover: null,
      blen: null
    };

    t.setup = function (d) {
      var n = Number(d);
      t.duration = (isFinite(n) && n > 0) ? n : 0;
      t.bucketCount = Math.max(1, Math.ceil(t.duration / BUCKET));
      t.cover = new Float32Array(t.bucketCount);
      t.blen = new Float32Array(t.bucketCount);
      for (var i = 0; i < t.bucketCount; i++) {
        t.blen[i] = Math.max(0, Math.min(BUCKET, t.duration - i * BUCKET));
      }
    };

    t.credit = function (a, b) {
      if (!t.cover) return;
      a = Math.max(0, Math.min(t.duration, a));
      b = Math.max(0, Math.min(t.duration, b));
      if (b <= a) return;
      var i0 = Math.floor(a / BUCKET);
      var i1 = Math.min(t.bucketCount - 1, Math.floor((b - 1e-6) / BUCKET));
      for (var i = i0; i <= i1; i++) {
        var bs = i * BUCKET;
        var be = bs + BUCKET;
        var ov = Math.min(b, be) - Math.max(a, bs);
        if (ov > 0) {
          var v = t.cover[i] + ov;
          t.cover[i] = v > t.blen[i] ? t.blen[i] : v;
        }
      }
    };

    t.fillAll = function () {
      if (!t.cover) return;
      for (var i = 0; i < t.bucketCount; i++) t.cover[i] = t.blen[i];
    };

    t.clear = function () {
      if (!t.cover) return;
      for (var i = 0; i < t.bucketCount; i++) t.cover[i] = 0;
    };

    t.heardSeconds = function () {
      if (!t.cover) return 0;
      var s = 0;
      for (var i = 0; i < t.bucketCount; i++) s += t.cover[i];
      return s;
    };

    t.heardRatio = function () {
      return t.duration > 0 ? Math.min(1, t.heardSeconds() / t.duration) : 0;
    };

    t.setup(duration);
    return t;
  }

  // Seek clamp: you can move anywhere you have already heard (and anywhere once unlocked)
  function clampSeek(tracker, value, frontier, unlocked) {
    var dur = tracker.duration;
    var v = Number(value);
    if (!isFinite(v)) v = 0;
    v = Math.max(0, Math.min(dur, v));
    if (unlocked) return { value: v, blocked: false };
    if (v > frontier + 0.05) {
      return { value: Math.floor(frontier * 10) / 10, blocked: true };
    }
    return { value: v, blocked: false };
  }

  // One timeupdate tick.
  // st: { lastT, frontier, reachedEnd } (mutated)
  function applyTimeUpdate(tracker, st, currentTime, playing, unlocked) {
    var dur = tracker.duration;
    var t = Number(currentTime) || 0;
    if (unlocked) {
      st.lastT = t;
      return { blocked: false, seekTo: null, completed: false };
    }
    var blocked = false;
    if (playing) {
      var dt = t - st.lastT;
      if (dt > 0 && dt <= MAX_STEP) {
        tracker.credit(st.lastT, t);
        if (t > st.frontier) st.frontier = Math.min(t, dur);
        st.lastT = t;
      } else if (dt > MAX_STEP) {
        // abnormal jump (2s+): this stretch is NOT credited
        if (t > st.frontier + 0.05) {
          st.lastT = st.frontier;
          blocked = true;
        } else {
          st.lastT = t;
        }
      } else {
        // moved backwards (replay / loop) — start watching again from here
        st.lastT = t;
      }
    } else {
      st.lastT = t;
    }

    if (t >= dur - 0.15) st.reachedEnd = true;
    var completed = !!(st.reachedEnd && tracker.heardRatio() >= PASS_RATIO);
    return { blocked: blocked, seekTo: blocked ? st.frontier : null, completed: completed };
  }

  // The audio reached its end.
  function applyEnded(tracker, st, unlocked) {
    var dur = tracker.duration;
    if (unlocked) return { completed: false };
    var gap = dur - st.lastT;
    // only when playback really arrived at the end (last update was within 2s of it)
    if (gap >= 0 && gap <= MAX_STEP) {
      tracker.credit(st.lastT, dur);
      if (dur > st.frontier) st.frontier = dur;
      st.reachedEnd = true;
    } else if (st.frontier >= dur - 0.15) {
      st.reachedEnd = true;
    }
    st.lastT = dur;
    return { completed: !!(st.reachedEnd && tracker.heardRatio() >= PASS_RATIO) };
  }

  return {
    GOAL: GOAL,
    BUCKET: BUCKET,
    MAX_STEP: MAX_STEP,
    PASS_RATIO: PASS_RATIO,
    STORE_PREFIX: STORE_PREFIX,
    STUDENT_KEY: STUDENT_KEY,
    SYNC_PREFIX: SYNC_PREFIX,
    kstParts: kstParts,
    dayKey: dayKey,
    shortDate: shortDate,
    koreanDate: koreanDate,
    koreanTime: koreanTime,
    sanitizeId: sanitizeId,
    boardTitle: boardTitle,
    storageKey: storageKey,
    normalizeStamps: normalizeStamps,
    loadBoard: loadBoard,
    saveBoard: saveBoard,
    stampForDay: stampForDay,
    indexOfStampDate: indexOfStampDate,
    addStamp: addStamp,
    resetBoard: resetBoard,
    sanitizeName: sanitizeName,
    loadStudentName: loadStudentName,
    saveStudentName: saveStudentName,
    syncKey: syncKey,
    normalizeMeta: normalizeMeta,
    loadSyncMeta: loadSyncMeta,
    saveSyncMeta: saveSyncMeta,
    addPending: addPending,
    removePending: removePending,
    serverStamps: serverStamps,
    mergeStamps: mergeStamps,
    buildApiUrl: buildApiUrl,
    stampPayload: stampPayload,
    createTracker: createTracker,
    clampSeek: clampSeek,
    applyTimeUpdate: applyTimeUpdate,
    applyEnded: applyEnded
  };
});
