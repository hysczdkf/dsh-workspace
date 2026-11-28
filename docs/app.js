(function () {
  'use strict';

  var PAGE = 50;

  var state = {
    contests: [], schools: [], seasons: [],
    rows: [],
    loaded: Object.create(null),
    careers: null,
    view: 'rows',          // 当前视图（与 hash 同步）
    season: null,          // season key, or 'all'
    contest: 'all',
    q: '',
    sort: 'rank', sortDir: 1,
    page: 1,
    sPage: 1, sQ: '', sSort: 'appear', sDir: 1,
    cPage: 1, cQ: '', cSort: 'appear',
    wPage: 1, wContest: 'all', wSort: 'rank',
    pQ: '', pResults: [],
    shards: Object.create(null),
    filtered: []
  };
  var careerMap = new Map();

  function $(id) { return document.getElementById(id); }

  // 版本错配保护：HTML 与 JS 不同步时（浏览器缓存旧 HTML），缺元素也不应整页崩掉
  function on(id, evt, fn) {
    var el = $(id);
    if (el) el.addEventListener(evt, fn);
  }

  function onBody(id, evt, fn) {
    var el = $(id);
    if (el && el.tBodies && el.tBodies[0]) el.tBodies[0].addEventListener(evt, fn);
  }

  var lastFocus = null;

  function hideModal() {
    var m = $('modal');
    if (m) m.hidden = true;
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) {} }
    lastFocus = null;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function membersCell(text) {
    var s = String(text == null ? '' : text).trim();
    return s ? esc(s) : '<span style="color:#8b93a3">—</span>';
  }

  function getJson(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error(url + ': HTTP ' + r.status);
      return r.json();
    });
  }

  // index.json 里的构建标记用于给数据文件加 ?v=，避免旧的 rows 配新的 index
  var DATA_V = '';
  function dataUrl(url) {
    if (!DATA_V) return url;
    return url + (url.indexOf('?') === -1 ? '?' : '&') + 'v=' + encodeURIComponent(DATA_V);
  }

  function seasonFile(key) { return 'data/rows-' + key + '.json'; }

  // ---------- URL 状态：视图/筛选/页码写进 hash，可分享、刷新可恢复 ----------
  var VIEWS = ['rows', 'women', 'schools', 'careers', 'people'];
  var SORT_KEYS = { rows: ['rank', 'solved', 'school', 'time'], schools: ['appear', 'teams', 'best'] };
  // 各列的「自然顺序」是否从大到小；school/best 是升序更好
  var SORT_NATURAL_DESC = { rank: 1, solved: 1, time: 1, appear: 1, teams: 1, school: 0, best: 0 };
  var applyingHash = false;
  var REDUCE = false;
  try { REDUCE = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  function readHash() {
    var raw = String(location.hash || '').replace(/^#/, '');
    var out = {};
    if (!raw) return out;
    raw.split('&').forEach(function (kv) {
      if (!kv) return;
      var i = kv.indexOf('=');
      var k = i < 0 ? kv : kv.slice(0, i);
      var v = i < 0 ? '' : kv.slice(i + 1);
      try { out[decodeURIComponent(k)] = decodeURIComponent(v); } catch (e) { out[k] = v; }
    });
    return out;
  }

  function encodeState() {
    var p = ['view=' + state.view];
    if (state.view === 'rows') {
      p.push('season=' + encodeURIComponent(state.season || 'all'));
      p.push('contest=' + encodeURIComponent(state.contest));
      if (state.q.trim()) p.push('q=' + encodeURIComponent(state.q.trim()));
      p.push('sort=' + state.sort);
      if (state.sortDir !== 1) p.push('dir=-1');
      if (state.page > 1) p.push('p=' + state.page);
    } else if (state.view === 'women') {
      p.push('wc=' + encodeURIComponent(state.wContest));
      p.push('ws=' + state.wSort);
      if (state.wPage > 1) p.push('wp=' + state.wPage);
    } else if (state.view === 'schools') {
      if (state.sQ.trim()) p.push('sq=' + encodeURIComponent(state.sQ.trim()));
      p.push('ss=' + state.sSort);
      if (state.sDir !== 1) p.push('sd=-1');
      if (state.sPage > 1) p.push('sp=' + state.sPage);
    } else if (state.view === 'careers') {
      if (state.cQ.trim()) p.push('cq=' + encodeURIComponent(state.cQ.trim()));
      p.push('cs=' + state.cSort);
      if (state.cPage > 1) p.push('cp=' + state.cPage);
    } else if (state.view === 'people') {
      if (state.pQ.trim()) p.push('pq=' + encodeURIComponent(state.pQ.trim()));
    }
    return p.join('&');
  }

  function syncHash() {
    if (applyingHash) return;
    var h = '#' + encodeState();
    if (location.hash === h) return;
    try {
      if (history.replaceState) history.replaceState(null, '', h);
      else location.hash = h;
    } catch (e) { location.hash = h; }
  }

  function scrollToTable(pagerEl) {
    var wrap = pagerEl && pagerEl.previousElementSibling;
    var top = 0;
    if (wrap && wrap.getBoundingClientRect) {
      top = Math.max(0, wrap.getBoundingClientRect().top + (window.pageYOffset || 0) - 64);
    }
    try { window.scrollTo({ top: top, behavior: REDUCE ? 'auto' : 'smooth' }); }
    catch (e) { window.scrollTo(0, top); }
  }

  function syncSortHeaders(table, sort, dir) {
    if (!table || !table.tHead) return;
    Array.prototype.forEach.call(table.tHead.querySelectorAll('th[data-sort]'), function (th) {
      var key = th.getAttribute('data-sort');
      if (key !== sort) { th.setAttribute('aria-sort', 'none'); return; }
      var desc = SORT_NATURAL_DESC[key] !== 0 ? dir > 0 : dir < 0;
      th.setAttribute('aria-sort', desc ? 'descending' : 'ascending');
    });
  }

  function note(text) { $('rows-meta').textContent = text; }

  // ---------- loading ----------

  function loadSeason(key) {
    if (state.loaded[key]) return Promise.resolve();
    return getJson(dataUrl(seasonFile(key))).then(function (rows) {
      state.loaded[key] = true;
      for (var i = 0; i < rows.length; i++) state.rows.push(rows[i]);
    });
  }

  function loadAllSeasons() {
    var pending = state.seasons.filter(function (s) { return !state.loaded[s.key]; });
    var total = state.seasons.length;
    var done = total - pending.length;
    if (!pending.length) return Promise.resolve();

    var queue = pending.slice();
    var active = 0;
    note('正在加载全部赛季 …（' + done + '/' + total + '）');

    return new Promise(function (resolve, reject) {
      var CONCURRENCY = 6;

      function pump() {
        if (!queue.length && active === 0) { resolve(); return; }
        while (active < CONCURRENCY && queue.length) {
          (function (season) {
            active++;
            loadSeason(season.key).then(function () {
              active--;
              done++;
              note('正在加载全部赛季 …（' + done + '/' + total + '）');
              pump();
            }).catch(reject);
          })(queue.shift());
        }
      }

      pump();
    });
  }

  function ensureLoaded() {
    if (state.season === 'all') return loadAllSeasons();
    return loadSeason(state.season);
  }

  // ---------- views ----------

  function latestContest() {
    var best = -1, bestTs = -1;
    for (var i = 0; i < state.contests.length; i++) {
      var ts = contestTs(state.contests[i]);
      if (ts > bestTs) { bestTs = ts; best = i; }
    }
    return best;
  }

  function boot() {
    var counts = state.counts || { contests: state.contests.length, rows: 0, schools: state.schools.length, teams: 0 };
    $('st-contests').textContent = counts.contests.toLocaleString();
    $('st-rows').textContent = counts.rows.toLocaleString();
    $('st-schools').textContent = counts.schools.toLocaleString();
    $('st-teams').textContent = counts.teams.toLocaleString();

    fillSeasonFilter();
    setTabClasses('rows');
    if (restoreFromHash()) return;

    // 首屏只显示最近一场：赛季定位到它所在的年份，赛事定位到它本身
    var latest = latestContest();
    state.season = latest >= 0 ? state.contests[latest].key : 'all';
    state.contest = latest >= 0 ? String(latest) : 'all';
    $('f-season').value = state.season;
    fillContestFilter(state.season);
    $('f-contest').value = state.contest;

    note('正在加载最近一场 …');
    ensureLoaded().then(function () {
      applyRows();
      renderSchools();
    }).catch(showError);
  }

  function showError(err) {
    $('loading').style.display = 'block';
    $('loading').textContent = '数据加载失败：' + err.message;
  }

  function fillSeasonFilter() {
    var sel = $('f-season');
    sel.innerHTML = '<option value="all">全部赛季</option>' +
      state.seasons.map(function (s) {
        return '<option value="' + esc(s.key) + '">' + esc(s.label) +
          '（' + s.contests + ' 场 · ' + s.rows + ' 队）</option>';
      }).join('');
  }

  function contestTs(c) {
    var d = c.date || 0;
    return d > 1e11 ? Math.floor(d / 1000) : d;   // 上游混用秒/毫秒
  }

  function ordinal(n) {
    var s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  // 少量老赛站上游只给了英文缩写（CCPC zstu onsite），这里补成城市
  var ABBR = {
    wpu: '西安', cuhk: '香港', dlmu: '大连', neu: '沈阳',
    hdu: '杭州', nwpu: '西安', zstu: '杭州', final: '总决赛'
  };

  // 把上游冗长的赛事名压成「ICPC 51st 沈阳」这类短名；全名保留在 title 和简介里
  function shortName(c) {
    var name = String(c.name || '');
    var group = c.group === 'ccpc' ? 'CCPC' : 'ICPC';
    var base = name.replace(/^[「『][^」』]*[」』]\s*/, '')
      .replace(/\s*[-—]\s*正式赛\s*$/, '')
      .replace(/[（(]\s*正式赛\s*[）)]\s*$/, '')
      .trim();

    var edMatch = base.match(/第\s*(\d+)\s*届/);
    var yearMatch = base.match(/(20\d{2})/);
    var ed = edMatch ? ordinal(parseInt(edMatch[1], 10)) : (yearMatch ? yearMatch[1] : '');
    if (!ed && c.key) ed = c.key;          // 名称里没有届次/年份时用赛季年份

    var ab = base.replace(/^(?:ICPC|CCPC)\s*/i, '').match(/^([A-Za-z]{2,8})\s+(?:onsite|现场赛)$/i);
    if (ab && ABBR[ab[1].toLowerCase()]) {
      return [group, ed, ABBR[ab[1].toLowerCase()]].filter(Boolean).join(' ');
    }

    var type = '';
    if (/女生专场|女子专场|女生赛/.test(base)) type = '女生专场';
    else if (/高职专场/.test(base)) type = '高职专场';
    else if (/总决赛/.test(base)) type = '总决赛';
    else if (/邀请赛/.test(base)) type = '邀请赛';

    if (type === '总决赛' || type === '女生专场' || type === '高职专场') {
      return [group, ed, type].filter(Boolean).join(' ');
    }

    // 括号里的站点取最靠右的那个；（ICPC）、（正式赛）这类跳过
    var site = '';
    var parens = [], mm, re = /[（(]([^）)]+)[）)]/g;
    while ((mm = re.exec(base))) parens.push(mm[1].trim());
    for (var i = parens.length - 1; i >= 0; i--) {
      var cand = parens[i].split(/暨/)[0].trim();
      if (!cand || /^[A-Za-z0-9\s.\-·]+$/.test(cand) || /正式赛|非正式/.test(cand)) continue;
      site = cand;
      break;
    }
    if (!site) {
      var seg = base.split(/(?:区域赛|邀请赛|现场赛|分站赛|选拔赛)/).pop() || '';
      var m = seg.match(/^([\u4e00-\u9fa5]{2,5})站/);
      if (m) site = m[1];
    }
    if (!site) {
      var m2 = base.match(/([\u4e00-\u9fa5]{2,5})赛区/);
      if (m2) site = m2[1];
    }
    if (!site) {
      var m3 = base.match(/(?:竞赛|大赛)([\u4e00-\u9fa5]{2,5})站/);
      if (m3) site = m3[1];
    }
    if (!site) return base || name;
    return [group, ed, type, site].filter(Boolean).join(' ');
  }

  function contestLabel(c) {
    return displayName(c) + '（' + c.teams + '队）';
  }

  // 同赛季短名 + 队数都一样时（如 2014 西安的 nwpu/wpu），补一个目录后缀区分
  var SHORT = Object.create(null);
  var SHORT_READY = false;

  function idHint(c) {
    var seg = String(c.id).split('/').pop();
    return seg.replace(/[-_]?(onsite\d*|online)$/i, '').replace(/[-_]+/g, ' ').trim() || seg;
  }

  function ensureShortNames() {
    if (SHORT_READY) return SHORT;
    SHORT_READY = true;
    var bySeason = Object.create(null);
    state.contests.forEach(function (c) {
      (bySeason[c.key] = bySeason[c.key] || []).push(c);
    });
    Object.keys(bySeason).forEach(function (k) {
      var groups = Object.create(null);
      bySeason[k].forEach(function (c) {
        var n = shortName(c);
        (groups[n] = groups[n] || []).push(c);
      });
      Object.keys(groups).forEach(function (n) {
        var list = groups[n];
        var teamSeen = Object.create(null);
        list.forEach(function (c) { teamSeen[c.teams] = (teamSeen[c.teams] || 0) + 1; });
        list.forEach(function (c) {
          SHORT[c.id] = teamSeen[c.teams] > 1 ? n + '（' + idHint(c) + '）' : n;
        });
      });
    });
    return SHORT;
  }

  function displayName(c) { return ensureShortNames()[c.id] || shortName(c); }

  function fmtDate(ts) {
    if (!ts) return '';
    var d = new Date(ts * 1000);
    var m = d.getUTCMonth() + 1, day = d.getUTCDate();
    return d.getUTCFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }

  // 奖牌优先取上游 config.medal（official 分组的累计名次）；
  // 早期赛站没有该字段，退化为按正式队 10% / 20% / 30% 估算（界面会标虚线）
  function medalInfo(c, row) {
    if (!c || row[7] !== 1) return null;
    var m = c.medal;
    if (m && m[0]) {
      if (row[1] <= m[0]) return { type: 'gold', est: false };
      if (m[1] && row[1] <= m[1]) return { type: 'silver', est: false };
      if (m[2] && row[1] <= m[2]) return { type: 'bronze', est: false };
      return null;
    }
    var n = c.official;
    if (!n || n < 20) return null;
    if (row[1] <= Math.ceil(n * 0.10)) return { type: 'gold', est: true };
    if (row[1] <= Math.ceil(n * 0.20)) return { type: 'silver', est: true };
    if (row[1] <= Math.ceil(n * 0.30)) return { type: 'bronze', est: true };
    return null;
  }

  function medalCell(c, row) {
    var info = medalInfo(c, row);
    if (!info) return '';
    var label = { gold: '金', silver: '银', bronze: '铜' }[info.type];
    var tip = info.est ? '估算：按正式队 10%/20%/30%' : '官方奖牌线';
    return '<span class="medal medal-' + info.type + (info.est ? ' medal-est' : '') +
      '" title="' + tip + '">' + label + '</span>';
  }

  function medalNote(c) {
    if (!c) return '';
    if (c.medal && c.medal[0]) {
      return '奖牌 金' + c.medal[0] + ' / 银' + (c.medal[1] || '—') + ' / 铜' + (c.medal[2] || '—');
    }
    return c.official >= 20 ? '奖牌按正式队 10%/20%/30% 估算' : '';
  }

  // 赛事下拉：先分 ICPC / CCPC，组内按比赛时间倒序（最近的在最上面）
  function fillContestFilter(seasonKey) {
    var sel = $('f-contest');
    var list = state.contests.map(function (c, i) { return { c: c, i: i }; })
      .filter(function (o) { return seasonKey === 'all' || o.c.key === seasonKey; });
    list.sort(function (a, b) { return contestTs(b.c) - contestTs(a.c); });

    var byGroup = { icpc: [], ccpc: [] };
    list.forEach(function (o) { (byGroup[o.c.group] || (byGroup[o.c.group] = [])).push(o); });

    var html = '<option value="all">全部赛事</option>';
    ['icpc', 'ccpc'].forEach(function (g) {
      if (!byGroup[g].length) return;
      html += '<optgroup label="' + (g === 'icpc' ? 'ICPC' : 'CCPC') + '">' +
        byGroup[g].map(function (o) {
          return '<option value="' + o.i + '" title="' + esc(o.c.name) + '">' +
            esc(contestLabel(o.c)) + '</option>';
        }).join('') + '</optgroup>';
    });
    sel.innerHTML = html;
  }

  function schoolName(row) { return state.schools[row[4]][0]; }

  function rowHaystack(row) {
    if (!row._h) row._h = (schoolName(row) + ' ' + row[5] + ' ' + row[6]).toLowerCase();
    return row._h;
  }

  function switchSeason(key) {
    state.season = key;
    state.contest = 'all';
    state.rows = [];
    state.loaded = Object.create(null);
    $('f-season').value = key;
    fillContestFilter(key);
    note('正在加载 …');
    return ensureLoaded().then(function () { applyRows(); });
  }

  // ---------- 视图切换 / 表头排序 / 从 hash 恢复 ----------

  function setTabClasses(view) {
    state.view = view;
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      var on = b.dataset.tab === view;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.setAttribute('tabindex', on ? '0' : '-1');
    });
    Array.prototype.forEach.call(document.querySelectorAll('.panel'), function (p) {
      p.classList.toggle('active', p.id === 'panel-' + view);
    });
  }

  function activateTab(view) {
    if (VIEWS.indexOf(view) < 0) view = 'rows';
    setTabClasses(view);
    if (view === 'careers') return ensureCareers().catch(showError);
    if (view === 'schools') { renderSchools(); return Promise.resolve(); }
    if (view === 'women') return ensureWomenLoaded().then(renderWomen).catch(showError);
    if (view === 'rows') syncHash();
    return Promise.resolve();
  }

  function sortRowsBy(key) {
    if (state.sort === key) state.sortDir = state.sortDir < 0 ? 1 : -1;
    else { state.sort = key; state.sortDir = 1; }
    var sel = $('f-sort');
    if (sel) sel.value = key;
    applyRows();
  }

  function sortSchoolsBy(key) {
    if (state.sSort === key) state.sDir = state.sDir < 0 ? 1 : -1;
    else { state.sSort = key; state.sDir = 1; }
    state.sPage = 1;
    renderSchools();
  }

  function restoreFromHash() {
    var h = readHash();
    if (!h.view || VIEWS.indexOf(h.view) < 0) return false;
    applyingHash = true;
    try {
      var view = h.view;
      if (view === 'rows') {
        var season = h.season || 'all';
        var okSeason = season === 'all' || state.seasons.some(function (s) { return s.key === season; });
        state.season = okSeason ? season : 'all';
        state.q = h.q || '';
        state.sort = SORT_KEYS.rows.indexOf(h.sort) >= 0 ? h.sort : 'rank';
        state.sortDir = h.dir === '-1' ? -1 : 1;
        state.page = Math.max(1, parseInt(h.p, 10) || 1);
        $('f-season').value = state.season;
        fillContestFilter(state.season);
        var ci = parseInt(h.contest, 10);
        state.contest = (h.contest !== undefined && h.contest !== 'all' && !isNaN(ci) &&
          state.contests[ci] && (state.season === 'all' || state.contests[ci].key === state.season))
          ? String(ci) : 'all';
        $('f-contest').value = state.contest;
        $('f-q').value = state.q;
        $('f-sort').value = state.sort;
        note('正在加载 …');
        setTabClasses('rows');
        ensureLoaded().then(function () { applyRows(false); }).catch(showError);
      } else if (view === 'women') {
        state.wContest = h.wc || 'all';
        state.wSort = ['rank', 'solved', 'school'].indexOf(h.ws) >= 0 ? h.ws : 'rank';
        state.wPage = Math.max(1, parseInt(h.wp, 10) || 1);
        setTabClasses('women');
        ensureWomenLoaded().then(function () {
          var ws = $('w-sort');
          if (ws) ws.value = state.wSort;
          renderWomen();
        }).catch(showError);
      } else if (view === 'schools') {
        state.sQ = h.sq || '';
        state.sSort = SORT_KEYS.schools.indexOf(h.ss) >= 0 ? h.ss : 'appear';
        state.sDir = h.sd === '-1' ? -1 : 1;
        state.sPage = Math.max(1, parseInt(h.sp, 10) || 1);
        var sq = $('s-q');
        if (sq) sq.value = state.sQ;
        setTabClasses('schools');
        renderSchools();
      } else if (view === 'careers') {
        state.cQ = h.cq || '';
        state.cSort = ['appear', 'best', 'solved'].indexOf(h.cs) >= 0 ? h.cs : 'appear';
        state.cPage = Math.max(1, parseInt(h.cp, 10) || 1);
        var cq = $('c-q');
        if (cq) cq.value = state.cQ;
        var cs = $('c-sort');
        if (cs) cs.value = state.cSort;
        setTabClasses('careers');
        ensureCareers().catch(showError);
      } else if (view === 'people') {
        state.pQ = h.pq || '';
        var pq = $('p-q');
        if (pq) pq.value = state.pQ;
        setTabClasses('people');
        if (state.pQ.trim()) renderPeople();
        syncHash();
      }
      return true;
    } finally {
      applyingHash = false;
    }
  }

  function applyRows(resetPage) {
    var q = state.q.trim().toLowerCase();
    var terms = q ? q.split(/\s+/) : [];
    var contest = state.contest;
    var idx = [];

    var global = terms.length > 0;      // 有搜索词就跨全部赛季（含女生赛）查
    for (var i = 0; i < state.rows.length; i++) {
      var row = state.rows[i];
      if (!global) {
        // 女生赛页会额外载入其他赛季的行，这里必须按当前赛季过滤
        if (state.season !== 'all' && state.contests[row[0]].key !== state.season) continue;
        if (contest !== 'all' && String(row[0]) !== contest) continue;
      }
      if (terms.length) {
        var hay = rowHaystack(row), ok = true;
        for (var t = 0; t < terms.length; t++) {
          if (hay.indexOf(terms[t]) === -1) { ok = false; break; }
        }
        if (!ok) continue;
      }
      idx.push(i);
    }

    var sort = state.sort;
    var sign = state.sortDir < 0 ? -1 : 1;
    idx.sort(function (a, b) {
      var r;
      if (sort === 'school') {
        r = schoolName(state.rows[a]).localeCompare(schoolName(state.rows[b]), 'zh-CN');
      } else if (sort === 'solved') {
        r = state.rows[b][2] - state.rows[a][2] || state.rows[a][1] - state.rows[b][1];
      } else {
        // rank / time：先按比赛时间倒序，同一场内按名次
        r = contestTs(state.contests[state.rows[b][0]]) - contestTs(state.contests[state.rows[a][0]]) ||
          state.rows[a][1] - state.rows[b][1];
      }
      return r * sign;
    });

    state.filtered = idx;
    if (resetPage !== false) state.page = 1;
    renderRows();
  }

  function renderIntro() {
    var el = $('contest-intro');
    if (!el) return;

    if (state.contest !== 'all') {
      var c = state.contests[+state.contest];
      if (!c) { el.hidden = true; return; }
      var stat = [fmtDate(contestTs(c)), c.teams + ' 支队伍', c.problems + ' 题',
        c.group === 'ccpc' ? 'CCPC' : 'ICPC'].concat(c.women ? ['女生专场'] : []);
      if (medalNote(c)) stat.push(medalNote(c));
      el.innerHTML = '<b>' + esc(c.name) + '</b><span>' + esc(stat.join(' · ')) + '</span>';
      el.hidden = false;
      return;
    }

    var list = state.contests.filter(function (x) {
      return state.season === 'all' || x.key === state.season;
    });
    if (!list.length) { el.hidden = true; return; }
    var dates = list.map(contestTs).filter(Boolean).sort(function (a, b) { return a - b; });
    var teams = 0;
    list.forEach(function (x) { teams += x.teams; });
    var span = dates.length > 1 ? fmtDate(dates[0]) + ' ~ ' + fmtDate(dates[dates.length - 1]) : fmtDate(dates[0]);
    el.innerHTML = '<b>' + esc(state.season === 'all' ? '全部赛季' : state.season + ' 赛季') + '</b>' +
      '<span>' + list.length + ' 场比赛 · ' + teams.toLocaleString() + ' 队次' +
      (span ? ' · ' + esc(span) : '') + '</span>';
    el.hidden = false;
  }

  function renderRows() {
    var total = state.filtered.length;
    var pages = Math.max(1, Math.ceil(total / PAGE));
    if (state.page > pages) state.page = pages;
    var start = (state.page - 1) * PAGE;
    var slice = state.filtered.slice(start, start + PAGE);

    var html = slice.map(function (i) {
      var r = state.rows[i], c = state.contests[r[0]];
      var cls = r[1] === 1 ? 'rank-1' : r[1] === 2 ? 'rank-2' : r[1] === 3 ? 'rank-3' : '';
      var tag = r[7] ? '' : '<span class="tag">非正式</span>';
      var wtag = c.women ? '<span class="tag tag-women">女生赛</span>' : '';
      return '<tr data-i="' + i + '">' +
        '<td data-label="名次" class="num ' + cls + '">' + r[1] + '</td>' +
        '<td data-label="奖牌">' + medalCell(c, r) + '</td>' +
        '<td data-label="日期">' + esc(fmtDate(contestTs(c))) + '</td>' +
        '<td data-label="赛事" title="' + esc(c.name) + '">' + esc(displayName(c)) + wtag + '</td>' +
        '<td data-label="学校" class="school">' + esc(schoolName(r)) + '</td>' +
        '<td data-label="队名">' + esc(r[5]) + tag + '</td>' +
        '<td data-label="队员" class="members">' + membersCell(r[6]) + '</td>' +
        '<td data-label="过题" class="num">' + r[2] + '</td>' +
        '<td data-label="罚时" class="num">' + r[3] + '</td>' +
        '</tr>';
    }).join('');

    $('tbl-rows').tBodies[0].innerHTML = html ||
      '<tr><td colspan="9" class="empty">没有匹配的记录</td></tr>';

    var label = state.season === 'all' ? '全部赛季' :
      (state.seasons.find(function (s) { return s.key === state.season; }) || {}).label || '';
    var cname = state.contest === 'all' ? '' : ((state.contests[+state.contest] || {}).name || '');
    if (state.q.trim()) {
      note('搜索「' + state.q.trim() + '」· 全部赛季（含女生赛）· 共 ' + total.toLocaleString() + ' 条记录');
    } else {
      note('已载入 ' + label + (cname ? ' · ' + cname : '') + ' · 共 ' + total.toLocaleString() + ' 条记录');
    }
    renderIntro();
    syncSortHeaders($('tbl-rows'), state.sort, state.sortDir);
    renderPager($('pager'), state.page, pages, function (p) { state.page = p; renderRows(); }, total);
    syncHash();
  }

  function renderPager(el, page, pages, go, total) {
    if (!el) return;
    if (pages <= 1) { el.innerHTML = ''; return; }
    var info = '第 ' + page + ' / ' + pages + ' 页' +
      (total != null ? ' · 共 ' + total.toLocaleString() + ' 条' : '');
    el.innerHTML =
      '<button type="button" data-p="1"' + (page <= 1 ? ' disabled' : '') + '>首页</button>' +
      '<button type="button" data-p="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>上一页</button>' +
      '<span class="info">' + info + '</span>' +
      '<button type="button" data-p="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + '>下一页</button>' +
      '<button type="button" data-p="' + pages + '"' + (page >= pages ? ' disabled' : '') + '>末页</button>';
    Array.prototype.forEach.call(el.querySelectorAll('button'), function (b) {
      b.addEventListener('click', function () {
        var p = parseInt(b.getAttribute('data-p'), 10);
        if (!p || p === page) return;
        go(p);
        scrollToTable(el);
      });
    });
  }

  function renderSchools() {
    var q = state.sQ.trim().toLowerCase();
    var list = state.schools.filter(function (s) { return !q || s[0].toLowerCase().indexOf(q) !== -1; });
    var key = state.sSort, sign = state.sDir < 0 ? -1 : 1;
    list = list.slice().sort(function (a, b) {
      var r;
      if (key === 'teams') r = b[2] - a[2] || b[1] - a[1];
      else if (key === 'best') {
        var av = a[3] == null ? 1e9 : a[3], bv = b[3] == null ? 1e9 : b[3];
        r = av - bv || b[1] - a[1];
      } else r = b[1] - a[1] || b[2] - a[2];
      return r * sign;
    });
    var pages = Math.max(1, Math.ceil(list.length / PAGE));
    if (state.sPage > pages) state.sPage = pages;
    var slice = list.slice((state.sPage - 1) * PAGE, state.sPage * PAGE);
    $('tbl-schools').tBodies[0].innerHTML = slice.map(function (s) {
      return '<tr tabindex="0" data-school="' + esc(s[0]) + '">' +
        '<td class="school" data-label="学校">' + esc(s[0]) + '</td>' +
        '<td class="num" data-label="出场次数">' + s[1] + '</td>' +
        '<td class="num" data-label="队伍数">' + s[2] + '</td>' +
        '<td class="num" data-label="最佳名次">' + (s[3] == null ? '—' : s[3]) + '</td></tr>';
    }).join('') || '<tr><td colspan="4" class="empty">没有匹配的学校</td></tr>';
    renderPager($('s-pager'), state.sPage, pages, function (p) { state.sPage = p; renderSchools(); }, list.length);
    syncSortHeaders($('tbl-schools'), state.sSort, state.sDir);
    syncHash();
  }

  // 队伍生涯按学校分片：点开某支队伍/某所学校只需加载一个分片（约 180KB），
  // 而不是整份 careers.json（约 2.9MB）。哈希算法与 build_dataset.stable_hash 一致。
  var CAREER_SHARDS = 16;
  var careerShards = Object.create(null);
  var careerList = null;

  function careerShardOf(school) {
    var h = 0;
    for (var i = 0; i < school.length; i++) h = (h * 31 + school.charCodeAt(i)) >>> 0;
    return h % CAREER_SHARDS;
  }

  function ensureCareerShard(idx) {
    if (careerShards[idx]) return Promise.resolve(careerShards[idx]);
    return getJson(dataUrl('data/careers-' + ('0' + idx).slice(-2) + '.json')).then(function (list) {
      careerShards[idx] = list;
      for (var i = 0; i < list.length; i++) {
        careerMap.set(list[i][0] + '\u0000' + list[i][1], list[i]);
      }
      return list;
    });
  }

  function careerOf(school, team) {
    return careerMap.get(school + '\u0000' + team) || null;
  }

  // 限制并发的批量加载（浏览器同源并发也有限制，15+ 个请求一次性发出容易失败）
  function loadPool(items, worker, limit) {
    return new Promise(function (resolve, reject) {
      if (!items.length) { resolve(); return; }
      var next = 0, active = 0, done = 0;
      function pump() {
        while (active < limit && next < items.length) {
          (function (item) {
            active++;
            Promise.resolve().then(function () { return worker(item); }).then(function () {
              active--;
              done++;
              if (done === items.length) { resolve(); return; }
              pump();
            }).catch(reject);
          })(items[next++]);
        }
      }
      pump();
    });
  }

  function ensureCareers() {
    if (careerList) return Promise.resolve();
    $('tbl-careers').tBodies[0].innerHTML =
      '<tr><td colspan="6" class="empty">正在加载队伍生涯数据…</td></tr>';
    var ids = [];
    for (var i = 0; i < CAREER_SHARDS; i++) ids.push(i);
    return loadPool(ids, ensureCareerShard, 6).then(function () {
      careerList = [];
      for (var i = 0; i < CAREER_SHARDS; i++) {
        var part = careerShards[i] || [];
        for (var j = 0; j < part.length; j++) careerList.push(part[j]);
      }
      $('st-teams').textContent = careerList.length.toLocaleString();
      renderCareers();
    });
  }

  function renderCareers() {
    if (!careerList) return;
    var q = state.cQ.trim().toLowerCase();
    var list = careerList.filter(function (c) {
      return !q || (c[0] + ' ' + c[1]).toLowerCase().indexOf(q) !== -1;
    });
    var sort = state.cSort;
    list = list.slice().sort(function (a, b) {
      if (sort === 'best') return a[3] - b[3] || b[2] - a[2];
      if (sort === 'solved') return b[4] - a[4] || b[2] - a[2];
      return b[2] - a[2] || a[3] - b[3];
    });
    var pages = Math.max(1, Math.ceil(list.length / PAGE));
    if (state.cPage > pages) state.cPage = pages;
    var slice = list.slice((state.cPage - 1) * PAGE, state.cPage * PAGE);
    $('tbl-careers').tBodies[0].innerHTML = slice.map(function (c) {
      var hist = c[5].slice(0, 4).map(function (h) {
        var ct = state.contests[h[0]];
        return esc(ct.season + ' ' + ct.name) + ' · #' + h[1] + ' · ' + h[2] + '题';
      }).join('<br>');
      return '<tr tabindex="0" data-school="' + esc(c[0]) + '" data-team="' + esc(c[1]) + '">' +
        '<td data-label="学校" class="school">' + esc(c[0]) + '</td>' +
        '<td data-label="队名">' + esc(c[1]) + '</td>' +
        '<td data-label="参赛次数" class="num">' + c[2] + '</td>' +
        '<td data-label="最佳名次" class="num">' + c[3] + '</td>' +
        '<td data-label="累计过题" class="num">' + c[4] + '</td>' +
        '<td data-label="战绩" class="members">' + hist + '</td></tr>';
    }).join('') || '<tr><td colspan="6" class="empty">没有匹配的队伍</td></tr>';
    renderPager($('c-pager'), state.cPage, pages, function (p) { state.cPage = p; renderCareers(); }, list.length);
    syncHash();
  }

  var CAREER_HEAD = '<tr><th>日期</th><th>赛事</th><th class="num">名次</th><th class="num">过题</th><th class="num">罚时</th></tr>';
  var PEOPLE_HEAD = '<tr><th>日期</th><th>赛事</th><th>队伍</th><th class="num">名次</th><th class="num">过题</th></tr>';
  var SCHOOL_HEAD = '<tr><th>日期</th><th>赛事</th><th>队名</th><th class="num">名次</th><th class="num">过题</th><th class="num">罚时</th></tr>';

  function showModal(title, sub, head, body) {
    var m = $('modal');
    if (m && m.hidden) lastFocus = document.activeElement;
    $('modal-title').textContent = title;
    $('modal-sub').textContent = sub;
    $('modal-head').innerHTML = head;
    $('tbl-modal').tBodies[0].innerHTML = body;
    if (m) m.hidden = false;
    var btn = $('modal-close');
    if (btn && btn.focus) { try { btn.focus(); } catch (e) {} }
  }

  function renderCareer(c) {
    var body = c[5].slice().sort(function (a, b) { return b[0] - a[0]; })
      .map(function (h) {
        var ct = state.contests[h[0]];
        return '<tr><td>' + esc(fmtDate(contestTs(ct))) + '</td><td title="' + esc(ct.name) + '">' + esc(displayName(ct)) +
          (ct.women ? '<span class="tag tag-women">女生赛</span>' : '') + '</td>' +
          '<td class="num">' + h[1] + '</td><td class="num">' + h[2] + '</td>' +
          '<td class="num">' + h[3] + '</td></tr>';
      }).join('');
    showModal(c[1], c[0] + ' · 参赛 ' + c[2] + ' 次 · 最佳名次 ' + c[3] + ' · 累计过题 ' + c[4],
      CAREER_HEAD, body);
  }

  function openCareer(school, team) {
    var c = careerOf(school, team);
    if (c) { renderCareer(c); return; }

    // 只取该队所在的那一个分片，不下载全部生涯数据
    showModal(team, school + ' · 正在加载该队生涯数据 …', CAREER_HEAD,
      '<tr><td colspan="5" class="empty">加载中…</td></tr>');
    ensureCareerShard(careerShardOf(school)).then(function () {
      var found = careerOf(school, team);
      if (!found) {
        showModal(team, school + ' · 没有找到这支队名的生涯记录', CAREER_HEAD, '');
        return;
      }
      renderCareer(found);
    }).catch(showError);
  }

  function openSchool(name) {
    var placeholder = '<tr><td colspan="6" class="empty">正在加载该校历年战绩…</td></tr>';
    showModal(name, '正在加载该校生涯数据 …', SCHOOL_HEAD, placeholder);

    ensureCareerShard(careerShardOf(name)).then(function () {
      var shard = careerShards[careerShardOf(name)] || [];
      var teams = shard.filter(function (c) { return c[0] === name; });
      if (!teams.length) {
        showModal(name, '该学校暂无参赛记录', SCHOOL_HEAD, '');
        return;
      }
      var entries = [], totalSolved = 0, best = null, first = null, last = null;
      teams.forEach(function (c) {
        c[5].forEach(function (h) {
          var date = contestTs(state.contests[h[0]]);
          entries.push({ team: c[1], cidx: h[0], date: date, rank: h[1], solved: h[2], penalty: h[3] });
          totalSolved += h[2];
          if (best === null || h[1] < best) best = h[1];
          if (date > 0) {
            if (first === null || date < first) first = date;
            if (last === null || date > last) last = date;
          }
        });
      });
      entries.sort(function (a, b) { return b.date - a.date || a.rank - b.rank; });

      var span = '';
      if (first && last && first !== last) {
        span = ' · ' + new Date(first * 1000).getFullYear() + '–' + new Date(last * 1000).getFullYear();
      } else if (first) {
        span = ' · ' + new Date(first * 1000).getFullYear();
      }
      var sub = '参赛 ' + entries.length + ' 次 · ' + teams.length + ' 支队伍 · 最佳名次 #' + best +
        ' · 累计过题 ' + totalSolved + span;

      var body = entries.map(function (e) {
        var ct = state.contests[e.cidx];
        var cls = e.rank === 1 ? ' rank-1' : e.rank === 2 ? ' rank-2' : e.rank === 3 ? ' rank-3' : '';
        return '<tr data-label="战绩"><td data-label="日期">' + esc(fmtDate(contestTs(ct))) + '</td>' +
          '<td data-label="赛事" title="' + esc(ct.name) + '">' + esc(displayName(ct)) +
          (ct.women ? '<span class="tag tag-women">女生赛</span>' : '') + '</td>' +
          '<td data-label="队名">' + esc(e.team) + '</td>' +
          '<td data-label="名次" class="num' + cls + '">' + e.rank + '</td>' +
          '<td data-label="过题" class="num">' + e.solved + '</td>' +
          '<td data-label="罚时" class="num">' + e.penalty + '</td></tr>';
      }).join('');

      showModal(name, sub, SCHOOL_HEAD, body);
    }).catch(showError);
  }

  // ---------- 选手检索 ----------

  function shardFor(name) { return name.charCodeAt(0) % 16; }

  function ensureShard(bucket) {
    if (state.shards[bucket]) return Promise.resolve(state.shards[bucket]);
    var file = 'data/people-' + ('0' + bucket).slice(-2) + '.json';
    return getJson(dataUrl(file)).then(function (data) {
      state.shards[bucket] = data;
      return data;
    });
  }

  function renderPeople() {
    var q = state.pQ.trim();
    var tbody = $('tbl-people').tBodies[0];
    if (!q) {
      tbody.innerHTML = '';
      $('p-meta').textContent = '输入姓名开始检索；同名选手按学校区分，同一人在不同年份会合并。';
      return;
    }
    $('p-meta').textContent = '正在加载 ' + q + ' 所在的分片…';

    ensureShard(shardFor(q)).then(function (shard) {
      var names = Object.keys(shard).filter(function (n) { return n.indexOf(q) === 0; })
        .sort(function (a, b) {
          if (a === q && b !== q) return -1;
          if (b === q && a !== q) return 1;
          return a.length - b.length || a.localeCompare(b, 'zh-CN');
        });

      var results = [];
      names.forEach(function (n) {
        shard[n].forEach(function (entry) {
          var si = entry[0], hist = entry[1];
          var best = null, solved = 0;
          hist.forEach(function (h) {
            if (best === null || h[1] < best) best = h[1];
            solved += h[2];
          });
          results.push({ name: n, school: state.schools[si][0], hist: hist, best: best, solved: solved });
        });
      });

      if (!results.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty">' +
          '没有找到以「' + esc(q) + '」开头的选手</td></tr>';
        $('p-meta').textContent = '未找到匹配选手。提示：从姓氏开始输入，如「张三」。';
        return;
      }

      results.sort(function (a, b) { return b.hist.length - a.hist.length || a.best - b.best; });
      var top = results.slice(0, 100);
      state.pResults = top;

      var nameCount = {};
      results.forEach(function (r) { nameCount[r.name] = (nameCount[r.name] || 0) + 1; });
      var conflicts = results.filter(function (r) { return nameCount[r.name] > 1; }).length;

      tbody.innerHTML = top.map(function (r, i) {
        var teams = [];
        r.hist.forEach(function (h) { if (teams.indexOf(h[3]) === -1) teams.push(h[3]); });
        return '<tr tabindex="0" data-p="' + i + '">' +
          '<td data-label="姓名" class="school">' + esc(r.name) + '</td>' +
          '<td data-label="学校">' + esc(r.school) + '</td>' +
          '<td data-label="参赛次数" class="num">' + r.hist.length + '</td>' +
          '<td data-label="最佳名次" class="num">' + (r.best == null ? '—' : r.best) + '</td>' +
          '<td data-label="累计过题" class="num">' + r.solved + '</td>' +
          '<td data-label="参赛队伍" class="members">' + esc(teams.slice(0, 4).join('、')) +
          (teams.length > 4 ? ' 等' : '') + '</td></tr>';
      }).join('');

      $('p-meta').textContent = '「' + q + '」共 ' + results.length + ' 条选手记录' +
        (conflicts ? '（其中 ' + conflicts + ' 条姓名重复，已按学校区分）' : '') +
        (results.length > 100 ? ' · 仅显示前 100 条' : '');
      syncHash();
    }).catch(showError);
  }

  function openPerson(r) {
    var body = r.hist.slice().sort(function (a, b) { return b[0] - a[0]; })
      .map(function (h) {
        var ct = state.contests[h[0]];
        return '<tr><td>' + esc(fmtDate(contestTs(ct))) + '</td><td title="' + esc(ct.name) + '">' + esc(displayName(ct)) +
          (ct.women ? '<span class="tag tag-women">女生赛</span>' : '') + '</td>' +
          '<td>' + esc(h[3]) + '</td>' +
          '<td class="num">' + h[1] + '</td><td class="num">' + h[2] + '</td></tr>';
      }).join('');
    showModal(r.name, r.school + ' · 参赛 ' + r.hist.length + ' 次 · 最佳名次 ' + r.best +
      ' · 累计过题 ' + r.solved, PEOPLE_HEAD, body);
  }

  // ---------- 女生赛 ----------

  function womenContests() {
    return state.contests.filter(function (c) { return c.women; });
  }

  function fillWomenFilter() {
    var sel = $('w-contest');
    var list = state.contests.map(function (c, i) { return { c: c, i: i }; })
      .filter(function (o) { return o.c.women; })
      .sort(function (a, b) { return contestTs(b.c) - contestTs(a.c); });
    sel.innerHTML = '<option value="all">全部女生赛</option>' + list.map(function (o) {
      return '<option value="' + o.i + '" title="' + esc(o.c.name) + '">' +
        esc(displayName(o.c)) + '（' + o.c.teams + '队）</option>';
    }).join('');
    sel.value = state.wContest;
  }

  function ensureWomenLoaded() {
    var need = {};
    womenContests().forEach(function (c) { if (!state.loaded[c.key]) need[c.key] = 1; });
    var keys = Object.keys(need);
    if (!keys.length) { fillWomenFilter(); return Promise.resolve(); }
    $('women-meta').textContent = '正在加载女生赛数据（' + keys.length + ' 个赛季）…';
    return Promise.all(keys.map(function (k) { return loadSeason(k); })).then(fillWomenFilter);
  }

  function renderWomen() {
    var idx = [];
    for (var i = 0; i < state.rows.length; i++) {
      var row = state.rows[i];
      var c = state.contests[row[0]];
      if (!c || !c.women) continue;
      if (state.wContest !== 'all' && String(row[0]) !== state.wContest) continue;
      idx.push(i);
    }

    if (state.wSort === 'solved') {
      idx.sort(function (a, b) { return state.rows[b][2] - state.rows[a][2] || state.rows[a][1] - state.rows[b][1]; });
    } else if (state.wSort === 'school') {
      idx.sort(function (a, b) { return schoolName(state.rows[a]).localeCompare(schoolName(state.rows[b]), 'zh-CN'); });
    } else {
      idx.sort(function (a, b) {
        return contestTs(state.contests[state.rows[b][0]]) - contestTs(state.contests[state.rows[a][0]]) ||
          state.rows[a][1] - state.rows[b][1];
      });
    }

    var total = idx.length;
    var pages = Math.max(1, Math.ceil(total / PAGE));
    if (state.wPage > pages) state.wPage = pages;
    var slice = idx.slice((state.wPage - 1) * PAGE, state.wPage * PAGE);

    $('tbl-women').tBodies[0].innerHTML = slice.map(function (i) {
      var r = state.rows[i], c = state.contests[r[0]];
      var cls = r[1] === 1 ? 'rank-1' : r[1] === 2 ? 'rank-2' : r[1] === 3 ? 'rank-3' : '';
      return '<tr tabindex="0" data-w="' + i + '">' +
        '<td data-label="名次" class="num ' + cls + '">' + r[1] + '</td>' +
        '<td data-label="奖牌">' + medalCell(c, r) + '</td>' +
        '<td data-label="日期">' + esc(fmtDate(contestTs(c))) + '</td>' +
        '<td data-label="赛事" title="' + esc(c.name) + '">' + esc(displayName(c)) + '</td>' +
        '<td data-label="学校" class="school">' + esc(schoolName(r)) + '</td>' +
        '<td data-label="队名">' + esc(r[5]) + (r[7] ? '' : '<span class="tag">非正式</span>') + '</td>' +
        '<td data-label="队员" class="members">' + membersCell(r[6]) + '</td>' +
        '<td data-label="过题" class="num">' + r[2] + '</td>' +
        '<td data-label="罚时" class="num">' + r[3] + '</td>' +
        '</tr>';
    }).join('') || '<tr><td colspan="9" class="empty">没有匹配的记录</td></tr>';

    $('women-meta').textContent = '共 ' + womenContests().length + ' 场女生赛 · 当前 ' +
      total.toLocaleString() + ' 条记录';
    renderPager($('w-pager'), state.wPage, pages, function (p) { state.wPage = p; renderWomen(); }, total);
    syncHash();
  }

  function bind() {
    var tabBtns = Array.prototype.slice.call(document.querySelectorAll('.tab'));
    tabBtns.forEach(function (btn, i) {
      btn.addEventListener('click', function () { activateTab(btn.dataset.tab); });
      btn.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        var next = tabBtns[(i + (e.key === 'ArrowRight' ? 1 : tabBtns.length - 1)) % tabBtns.length];
        if (!next) return;
        next.focus();
        activateTab(next.dataset.tab);
      });
    });

    on('f-season', 'change', function (e) {
      switchSeason(e.target.value).catch(showError);
    });

    on('f-contest', 'change', function (e) {
      state.contest = e.target.value;
      applyRows();
    });

    var qt;
    on('f-q', 'input', function (e) {
      clearTimeout(qt);
      qt = setTimeout(function () {
        state.q = e.target.value;
        if (state.q.trim() && state.seasons.some(function (s) { return !state.loaded[s.key]; })) {
          note('正在加载全部赛季，以便跨赛季搜索 …');
          loadAllSeasons().then(applyRows).catch(showError);
          return;
        }
        applyRows();
      }, 160);
    });
    on('f-sort', 'change', function (e) { state.sort = e.target.value; state.sortDir = 1; applyRows(); });

    on('w-contest', 'change', function (e) {
      state.wContest = e.target.value;
      state.wPage = 1;
      renderWomen();
    });
    on('w-sort', 'change', function (e) {
      state.wSort = e.target.value;
      renderWomen();
    });

    var pt;
    on('p-q', 'input', function (e) {
      clearTimeout(pt);
      pt = setTimeout(function () { state.pQ = e.target.value; renderPeople(); }, 220);
    });
    onBody('tbl-people', 'click', function (e) {
      var tr = e.target.closest('tr');
      if (!tr || tr.dataset.p === undefined || tr.dataset.p === '') return;
      var person = state.pResults && state.pResults[+tr.dataset.p];
      if (person) openPerson(person);
    });

    var st;
    on('s-q', 'input', function (e) {
      clearTimeout(st);
      st = setTimeout(function () { state.sQ = e.target.value; state.sPage = 1; renderSchools(); }, 160);
    });

    var ct;
    on('c-q', 'input', function (e) {
      clearTimeout(ct);
      ct = setTimeout(function () { state.cQ = e.target.value; state.cPage = 1; renderCareers(); }, 160);
    });
    on('c-sort', 'change', function (e) { state.cSort = e.target.value; renderCareers(); });

    onBody('tbl-rows', 'click', function (e) {
      var tr = e.target.closest('tr');
      if (!tr || !tr.dataset.i) return;
      var r = state.rows[+tr.dataset.i];
      openCareer(schoolName(r), r[5]);
    });
    onBody('tbl-careers', 'click', function (e) {
      var tr = e.target.closest('tr');
      if (!tr) return;
      openCareer(tr.dataset.school, tr.dataset.team);
    });
    onBody('tbl-schools', 'click', function (e) {
      var tr = e.target.closest('tr');
      if (!tr || !tr.dataset.school) return;
      openSchool(tr.dataset.school);
    });

    // 表头排序（点击或 Enter/空格），与排序下拉互相同步
    function bindSortHeaders(tableId, handler) {
      var table = $(tableId);
      if (!table || !table.tHead) return;
      Array.prototype.forEach.call(table.tHead.querySelectorAll('th[data-sort]'), function (th) {
        function fire(e) {
          if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          handler(th.getAttribute('data-sort'));
        }
        th.addEventListener('click', fire);
        th.addEventListener('keydown', fire);
      });
    }
    bindSortHeaders('tbl-rows', sortRowsBy);
    bindSortHeaders('tbl-schools', sortSchoolsBy);

    // 行可以用键盘打开（Enter / 空格），和鼠标点击等价
    function onRowKey(handler) {
      return function (e) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        var tr = e.target.closest ? e.target.closest('tr') : null;
        if (!tr) return;
        e.preventDefault();
        handler(tr);
      };
    }
    onBody('tbl-rows', 'keydown', onRowKey(function (tr) {
      if (tr.dataset.i === undefined || tr.dataset.i === '') return;
      var r = state.rows[+tr.dataset.i];
      if (r) openCareer(schoolName(r), r[5]);
    }));
    onBody('tbl-schools', 'keydown', onRowKey(function (tr) {
      if (tr.dataset.school) openSchool(tr.dataset.school);
    }));
    onBody('tbl-careers', 'keydown', onRowKey(function (tr) {
      if (tr.dataset.school) openCareer(tr.dataset.school, tr.dataset.team);
    }));
    onBody('tbl-people', 'keydown', onRowKey(function (tr) {
      if (tr.dataset.p === undefined || tr.dataset.p === '') return;
      var person = state.pResults && state.pResults[+tr.dataset.p];
      if (person) openPerson(person);
    }));

    window.addEventListener('hashchange', function () {
      if (applyingHash) return;
      restoreFromHash();
    });

    on('modal-close', 'click', function () { hideModal(); });
    on('modal', 'click', function (e) { if (e.target === $('modal')) hideModal(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hideModal(); });
  }

  getJson('data/index.json').then(function (idx) {
    state.contests = idx.contests;
    state.schools = idx.schools;
    state.seasons = idx.seasons;
    state.counts = idx.counts;
    DATA_V = idx.generated || '';
    $('loading').style.display = 'none';
    bind();
    boot();
  }).catch(showError);
})();
