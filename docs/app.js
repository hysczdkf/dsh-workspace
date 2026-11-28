(function () {
  'use strict';

  var PAGE = 50;

  var state = {
    contests: [], schools: [], seasons: [], counts: null,
    rows: [],
    loaded: Object.create(null),
    allLoading: null, allDone: false,
    cat: 'contests',
    view: 'results',
    // 成绩
    season: null, contest: 'all', women: false, sort: 'rank', page: 1, prevSeason: null,
    // 搜索
    q: '', qSort: 'time', qPage: 1,
    // 排行榜
    sQ: '', sSort: 'medal',
    pQ: '', pSort: 'medal', pCurrent: [],
    agg: null,
    careerShards: Object.create(null), careerMap: new Map()
  };

  var SUBNAV = {
    contests: [['results', '成绩'], ['search', '搜索']],
    rank: [['schools', '学校'], ['people', '个人']]
  };

  function $(id) { return document.getElementById(id); }
  function on(id, evt, fn) { var el = $(id); if (el) el.addEventListener(evt, fn); }
  function onBody(id, evt, fn) { var el = $(id); if (el && el.tBodies && el.tBodies[0]) el.tBodies[0].addEventListener(evt, fn); }
  function setMeta(id, text) { var el = $(id); if (el) el.textContent = text; }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function membersCell(text) {
    var s = String(text == null ? '' : text).trim();
    return s ? esc(s) : '<span class="muted">—</span>';
  }

  function countCell(n) {
    return n ? String(n) : '<span class="muted">—</span>';
  }

  function getJson(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error(url + ': HTTP ' + r.status);
      return r.json();
    });
  }

  var DATA_V = '';
  function dataUrl(url) {
    if (!DATA_V) return url;
    return url + (url.indexOf('?') === -1 ? '?' : '&') + 'v=' + encodeURIComponent(DATA_V);
  }

  function seasonFile(key) { return 'data/rows-' + key + '.json'; }

  function hideModal() {
    var m = $('modal');
    if (m) m.hidden = true;
  }

  // ---------- 数据加载 ----------

  function loadSeason(key) {
    if (state.loaded[key]) return Promise.resolve();
    return getJson(dataUrl(seasonFile(key))).then(function (rows) {
      state.loaded[key] = true;
      for (var i = 0; i < rows.length; i++) state.rows.push(rows[i]);
      state.agg = null;
    });
  }

  function loadAllSeasons(progress) {
    var pending = state.seasons.filter(function (s) { return !state.loaded[s.key]; });
    var total = state.seasons.length;
    var done = total - pending.length;
    if (!pending.length) return Promise.resolve();

    var queue = pending.slice();
    var active = 0;
    if (progress) progress(done, total);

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
              if (progress) progress(done, total);
              pump();
            }).catch(reject);
          })(queue.shift());
        }
      }
      pump();
    });
  }

  // 排行榜和全局搜索都建立在「全部赛季的行」之上，这里统一入口，只加载一次
  function ensureAll(metaId, label) {
    if (state.allDone) return Promise.resolve();
    if (!state.allLoading) {
      state.allLoading = loadAllSeasons(function (done, total) {
        setMeta(metaId, label + '正在加载全部赛季 …（' + done + '/' + total + '）');
      }).then(function () { state.allDone = true; state.agg = null; });
    }
    return state.allLoading;
  }

  // ---------- 赛事辅助 ----------

  function contestTs(c) {
    var d = (c && c.date) || 0;
    return d > 1e11 ? Math.floor(d / 1000) : d;   // 上游混用秒/毫秒
  }

  function ordinal(n) {
    var s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  var ABBR = {
    wpu: '西安', cuhk: '香港', dlmu: '大连', neu: '沈阳',
    hdu: '杭州', nwpu: '西安', zstu: '杭州', final: '总决赛'
  };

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
    if (!ed && c.key) ed = c.key;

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

  function schoolName(row) { return state.schools[row[4]][0]; }

  // ---------- 排行榜聚合 ----------

  function splitMembers(text) {
    var s = String(text == null ? '' : text).trim();
    if (!s || s === '—') return [];
    return s.split(/[、,，;；\/]+/).map(function (x) { return x.trim(); }).filter(Boolean);
  }

  function bump(target, medal) {
    if (!medal) return;
    if (medal.type === 'gold') target.g++;
    else if (medal.type === 'silver') target.s++;
    else target.b++;
  }

  function computeRanks() {
    if (state.agg) return state.agg;
    var C = state.contests, S = state.schools;
    var schoolMap = Object.create(null), peopleMap = Object.create(null);
    var rows = state.rows;

    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], c = C[r[0]];
      if (!c) continue;
      var ts = contestTs(c);
      var sname = S[r[4]][0];
      var medal = medalInfo(c, r);

      var sc = schoolMap[sname];
      if (!sc) {
        sc = schoolMap[sname] = { name: sname, g: 0, s: 0, b: 0, appear: 0, teams: Object.create(null), teamCount: 0, best: null, last: 0 };
      }
      sc.appear++;
      var team = String(r[5]);
      if (!sc.teams[team]) { sc.teams[team] = 1; sc.teamCount++; }
      if (sc.best === null || r[1] < sc.best) sc.best = r[1];
      if (ts > sc.last) sc.last = ts;
      bump(sc, medal);

      var names = splitMembers(r[6]);
      for (var k = 0; k < names.length; k++) {
        var key = names[k] + '\u0000' + sname;
        var pe = peopleMap[key];
        if (!pe) {
          pe = peopleMap[key] = { name: names[k], school: sname, g: 0, s: 0, b: 0, appear: 0, best: null, last: 0 };
        }
        pe.appear++;
        if (pe.best === null || r[1] < pe.best) pe.best = r[1];
        if (ts > pe.last) pe.last = ts;
        bump(pe, medal);
      }
    }

    var schools = Object.keys(schoolMap).map(function (k) { return schoolMap[k]; });
    var people = Object.keys(peopleMap).map(function (k) { return peopleMap[k]; });
    state.agg = { schools: schools, people: people };
    return state.agg;
  }

  function cmpMedal(a, b) {
    return b.g - a.g || b.s - a.s || b.b - a.b || b.last - a.last;
  }

  // ---------- 渲染：成绩 ----------

  function seasonLabel() {
    if (state.season === 'all') return '全部赛季';
    var s = state.seasons.find(function (x) { return x.key === state.season; });
    return (s && s.label) || '';
  }

  function filteredRows() {
    var idx = [];
    for (var i = 0; i < state.rows.length; i++) {
      var r = state.rows[i], c = state.contests[r[0]];
      if (!c) continue;
      if (state.women && !c.women) continue;
      if (state.season !== 'all' && c.key !== state.season) continue;
      if (state.contest !== 'all' && String(r[0]) !== state.contest) continue;
      idx.push(i);
    }
    return idx;
  }

  function sortRowIdx(idx, sort) {
    var rows = state.rows;
    idx.sort(function (a, b) {
      if (sort === 'school') {
        return schoolName(rows[a]).localeCompare(schoolName(rows[b]), 'zh-CN');
      }
      if (sort === 'solved') {
        return rows[b][2] - rows[a][2] || rows[a][1] - rows[b][1];
      }
      return contestTs(state.contests[rows[b][0]]) - contestTs(state.contests[rows[a][0]]) ||
        rows[a][1] - rows[b][1];
    });
    return idx;
  }

  function rowHtml(i) {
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
  }

  function renderResults() {
    var idx = sortRowIdx(filteredRows(), state.sort);
    var total = idx.length;
    var pages = Math.max(1, Math.ceil(total / PAGE));
    if (state.page > pages) state.page = pages;

    // 女生赛只是一个筛选（6 场、几百行），不分页
    var showAll = state.women;
    var slice = showAll ? idx : idx.slice((state.page - 1) * PAGE, state.page * PAGE);

    var html = '';
    for (var i = 0; i < slice.length; i++) html += rowHtml(slice[i]);
    $('tbl-rows').tBodies[0].innerHTML = html ||
      '<tr><td colspan="9" class="empty">没有匹配的记录</td></tr>';

    var cname = state.contest === 'all' ? '' : ((state.contests[+state.contest] || {}).name || '');
    setMeta('rows-meta', (state.women ? '仅女生赛 · ' : '已载入 ' + seasonLabel()) +
      (cname ? ' · ' + cname : '') + ' · 共 ' + total.toLocaleString() + ' 条记录' +
      (showAll ? '' : '（第 ' + state.page + ' / ' + pages + ' 页）'));

    renderIntro();
    var pager = $('pager');
    if (showAll) pager.innerHTML = '';
    else renderPager(pager, state.page, pages, function (p) { state.page = p; renderResults(); });
  }

  function renderIntro() {
    var el = $('contest-intro');
    if (!el) return;
    if (state.women) {
      var wc = state.contests.filter(function (c) { return c.women; });
      el.innerHTML = '<b>CCPC 女生专场</b><span>' + wc.length + ' 场比赛 · ' +
        wc.reduce(function (n, c) { return n + c.teams; }, 0).toLocaleString() + ' 队次</span>';
      el.hidden = false;
      return;
    }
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

  function renderPager(el, page, pages, go) {
    if (!el) return;
    if (pages <= 1) { el.innerHTML = ''; return; }
    el.innerHTML =
      '<button data-p="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>上一页</button>' +
      '<span class="info">' + page + ' / ' + pages + '</span>' +
      '<button data-p="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + '>下一页</button>';
    Array.prototype.forEach.call(el.querySelectorAll('button'), function (b) {
      b.addEventListener('click', function () { go(parseInt(b.getAttribute('data-p'), 10)); });
    });
  }

  // ---------- 渲染：搜索 ----------

  function searchIdx() {
    var q = state.q.trim().toLowerCase();
    if (!q) return null;
    var terms = q.split(/\s+/);
    var idx = [];
    for (var i = 0; i < state.rows.length; i++) {
      var r = state.rows[i];
      var hay = (schoolName(r) + ' ' + r[5] + ' ' + r[6]).toLowerCase();
      var ok = true;
      for (var t = 0; t < terms.length; t++) {
        if (hay.indexOf(terms[t]) === -1) { ok = false; break; }
      }
      if (ok) idx.push(i);
    }
    return idx;
  }

  function renderSearch() {
    var idx = searchIdx();
    var tbody = $('tbl-search').tBodies[0];
    if (!idx) {
      tbody.innerHTML = '';
      setMeta('q-meta', '输入关键词后跨全部赛季检索（含女生赛），空格分隔多个关键词。');
      $('q-pager').innerHTML = '';
      return;
    }
    sortRowIdx(idx, state.qSort === 'time' ? 'time' : state.qSort);
    var total = idx.length;
    var pages = Math.max(1, Math.ceil(total / PAGE));
    if (state.qPage > pages) state.qPage = pages;
    var slice = idx.slice((state.qPage - 1) * PAGE, state.qPage * PAGE);
    var html = '';
    for (var i = 0; i < slice.length; i++) html += rowHtml(slice[i]);
    tbody.innerHTML = html || '<tr><td colspan="9" class="empty">没有匹配的记录</td></tr>';
    setMeta('q-meta', '搜索「' + state.q.trim() + '」· 全部赛季 · 共 ' + total.toLocaleString() + ' 条记录');
    renderPager($('q-pager'), state.qPage, pages, function (p) { state.qPage = p; renderSearch(); });
  }

  // ---------- 渲染：排行榜 ----------

  function medalCols(item) {
    return '<td data-label="金" class="num gold">' + countCell(item.g) + '</td>' +
      '<td data-label="银" class="num silver">' + countCell(item.s) + '</td>' +
      '<td data-label="铜" class="num bronze">' + countCell(item.b) + '</td>';
  }

  function sortRankList(list, sort, kind) {
    list.sort(function (a, b) {
      if (sort === 'medal') return cmpMedal(a, b);
      if (sort === 'last') return b.last - a.last || cmpMedal(a, b);
      if (sort === 'appear') return b.appear - a.appear || b.last - a.last;
      if (sort === 'teams') return b.teamCount - a.teamCount || b.last - a.last;
      if (sort === 'best') return (a.best == null ? 1e9 : a.best) - (b.best == null ? 1e9 : b.best) || b.last - a.last;
      return cmpMedal(a, b);
    });
    return list;
  }

  function renderSchools() {
    var agg = computeRanks();
    var q = state.sQ.trim().toLowerCase();
    var list = agg.schools.filter(function (s) { return !q || s.name.toLowerCase().indexOf(q) !== -1; });
    sortRankList(list, state.sSort, 'school');

    $('tbl-schools').tBodies[0].innerHTML = list.map(function (s) {
      return '<tr data-school="' + esc(s.name) + '">' +
        '<td data-label="学校" class="school">' + esc(s.name) + '</td>' +
        medalCols(s) +
        '<td data-label="出场" class="num">' + s.appear + '</td>' +
        '<td data-label="队伍" class="num">' + s.teamCount + '</td>' +
        '<td data-label="最佳" class="num">' + (s.best == null ? '—' : s.best) + '</td>' +
        '<td data-label="最近参赛">' + esc(fmtDate(s.last)) + '</td></tr>';
    }).join('') || '<tr><td colspan="8" class="empty">没有匹配的学校</td></tr>';

    setMeta('s-meta', '共 ' + agg.schools.length + ' 所学校 · 按' +
      ({ medal: '奖牌（金→银→铜）', last: '最近参赛', appear: '出场次数', teams: '队伍数', best: '最佳名次' }[state.sSort] || '奖牌') +
      '排序' + (q ? ' · 筛选「' + state.sQ.trim() + '」' : ''));
  }

  function renderPeople() {
    var agg = computeRanks();
    var q = state.pQ.trim().toLowerCase();
    var list = agg.people;
    if (q) {
      list = list.filter(function (p) {
        return p.name.toLowerCase().indexOf(q) !== -1 || p.school.toLowerCase().indexOf(q) !== -1;
      });
    } else {
      // 不分页，但 3 万多人一次画不完：默认只列当前排序的前 500 名，输入姓名/学校看全部
      list = list.slice();
    }
    sortRankList(list, state.pSort, 'people');
    var shown = q ? list.length : Math.min(list.length, 500);

    var html = '';
    state.pCurrent = list.slice(0, shown);
    for (var i = 0; i < shown; i++) html += personRowHtml(list[i], i);
    $('tbl-people').tBodies[0].innerHTML = html ||
      '<tr><td colspan="8" class="empty">没有匹配的选手</td></tr>';

    var sortName = ({ medal: '奖牌（金→银→铜）', last: '最近参赛', appear: '参赛次数', best: '最佳名次' }[state.pSort] || '奖牌');
    setMeta('p-meta', q
      ? '「' + state.pQ.trim() + '」共 ' + list.length + ' 人（同名不同校分开计）· 按' + sortName + '排序'
      : '共 ' + agg.people.length.toLocaleString() + ' 名选手（同名不同校分开计）· 按' + sortName +
        '排序 · 默认展示前 500 名，输入姓名或学校查看全部');
  }

  function personRowHtml(p, pos) {
    return '<tr data-p="' + pos + '">' +
      '<td data-label="姓名" class="school">' + esc(p.name) + '</td>' +
      '<td data-label="学校">' + esc(p.school) + '</td>' +
      medalCols(p) +
      '<td data-label="参赛" class="num">' + p.appear + '</td>' +
      '<td data-label="最佳" class="num">' + (p.best == null ? '—' : p.best) + '</td>' +
      '<td data-label="最近参赛">' + esc(fmtDate(p.last)) + '</td></tr>';
  }

  // ---------- 弹窗 ----------

  var CAREER_SHARDS = 16;

  function careerShardOf(school) {
    var h = 0;
    for (var i = 0; i < school.length; i++) h = (h * 31 + school.charCodeAt(i)) >>> 0;
    return h % CAREER_SHARDS;
  }

  function ensureCareerShard(idx) {
    if (state.careerShards[idx]) return Promise.resolve(state.careerShards[idx]);
    return getJson(dataUrl('data/careers-' + ('0' + idx).slice(-2) + '.json')).then(function (list) {
      state.careerShards[idx] = list;
      for (var i = 0; i < list.length; i++) {
        state.careerMap.set(list[i][0] + '\u0000' + list[i][1], list[i]);
      }
      return list;
    });
  }

  var CAREER_HEAD = '<tr><th>日期</th><th>赛事</th><th class="num">名次</th><th class="num">过题</th><th class="num">罚时</th></tr>';
  var PEOPLE_HEAD = '<tr><th>日期</th><th>赛事</th><th>队伍</th><th class="num">名次</th><th class="num">过题</th></tr>';
  var SCHOOL_HEAD = '<tr><th>日期</th><th>赛事</th><th>队名</th><th class="num">名次</th><th class="num">过题</th><th class="num">罚时</th></tr>';

  function showModal(title, sub, head, body) {
    $('modal-title').textContent = title;
    $('modal-sub').textContent = sub;
    $('modal-head').innerHTML = head;
    $('tbl-modal').tBodies[0].innerHTML = body;
    $('modal').hidden = false;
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
    var c = state.careerMap.get(school + '\u0000' + team);
    if (c) { renderCareer(c); return; }
    showModal(team, school + ' · 正在加载该队生涯数据 …', CAREER_HEAD,
      '<tr><td colspan="5" class="empty">加载中…</td></tr>');
    ensureCareerShard(careerShardOf(school)).then(function () {
      var found = state.careerMap.get(school + '\u0000' + team);
      if (!found) {
        showModal(team, school + ' · 没有找到这支队名的生涯记录', CAREER_HEAD, '');
        return;
      }
      renderCareer(found);
    }).catch(showError);
  }

  function openSchool(name) {
    showModal(name, '正在加载该校生涯数据 …', SCHOOL_HEAD,
      '<tr><td colspan="6" class="empty">正在加载该校历年战绩…</td></tr>');
    ensureCareerShard(careerShardOf(name)).then(function () {
      var shard = state.careerShards[careerShardOf(name)] || [];
      var teams = shard.filter(function (c) { return c[0] === name; });
      if (!teams.length) { showModal(name, '该学校暂无参赛记录', SCHOOL_HEAD, ''); return; }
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
        return '<tr><td data-label="日期">' + esc(fmtDate(contestTs(ct))) + '</td>' +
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

  function openPerson(p) {
    // 生涯明细按需从 rows 里现算，避免给 3 万选手常驻一份历史数组
    var hist = [];
    for (var i = 0; i < state.rows.length; i++) {
      var r = state.rows[i];
      if (state.schools[r[4]][0] !== p.school) continue;
      if (splitMembers(r[6]).indexOf(p.name) === -1) continue;
      hist.push([r[0], r[1], r[2], r[5], r[3]]);
    }
    var body = hist.sort(function (a, b) {
      return contestTs(state.contests[b[0]]) - contestTs(state.contests[a[0]]) || a[1] - b[1];
    }).map(function (h) {
      var ct = state.contests[h[0]];
      return '<tr><td>' + esc(fmtDate(contestTs(ct))) + '</td><td title="' + esc(ct.name) + '">' + esc(displayName(ct)) +
        (ct.women ? '<span class="tag tag-women">女生赛</span>' : '') + '</td>' +
        '<td>' + esc(h[3]) + '</td>' +
        '<td class="num">' + h[1] + '</td><td class="num">' + h[2] + '</td></tr>';
    }).join('');
    showModal(p.name, p.school + ' · 参赛 ' + p.appear + ' 次 · 最佳名次 ' + (p.best == null ? '—' : p.best) +
      ' · 奖牌 金' + p.g + ' 银' + p.s + ' 铜' + p.b, PEOPLE_HEAD, body);
  }

  function showError(err) {
    var el = $('loading');
    if (!el) return;
    el.style.display = 'block';
    el.textContent = '数据加载失败：' + err.message;
  }

  // ---------- 导航 ----------

  function renderSubnav() {
    var box = $('subnav');
    if (!box) return;
    box.innerHTML = SUBNAV[state.cat].map(function (v) {
      return '<button class="subtab' + (v[0] === state.view ? ' active' : '') +
        '" data-view="' + v[0] + '">' + v[1] + '</button>';
    }).join('');
    Array.prototype.forEach.call(box.querySelectorAll('button'), function (b) {
      b.addEventListener('click', function () { setView(b.getAttribute('data-view')); });
    });
  }

  function setCat(cat) {
    if (!SUBNAV[cat]) return;
    state.cat = cat;
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-cat') === cat);
    });
    renderSubnav();
    setView(SUBNAV[cat][0][0]);
  }

  function withAll(metaId, label, render) {
    if (state.allDone) { render(); return; }
    ensureAll(metaId, label).then(render).catch(showError);
  }

  function setView(view) {
    state.view = view;
    Array.prototype.forEach.call(document.querySelectorAll('.panel'), function (p) {
      p.classList.toggle('active', p.id === 'panel-' + view);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.subtab'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === view);
    });

    if (view === 'results') { renderResults(); return; }
    if (view === 'search') { withAll('q-meta', '全局搜索 ', renderSearch); return; }
    if (view === 'schools') { withAll('s-meta', '学校榜 ', renderSchools); return; }
    if (view === 'people') { withAll('p-meta', '个人榜 ', renderPeople); }
  }

  function fillSeasonFilter() {
    var sel = $('f-season');
    if (!sel) return;
    sel.innerHTML = '<option value="all">全部赛季</option>' +
      state.seasons.map(function (s) {
        return '<option value="' + esc(s.key) + '">' + esc(s.label) +
          '（' + s.contests + ' 场 · ' + s.rows + ' 队）</option>';
      }).join('');
  }

  function fillContestFilter(seasonKey, womenOnly) {
    var sel = $('f-contest');
    if (!sel) return;
    var list = state.contests.map(function (c, i) { return { c: c, i: i }; })
      .filter(function (o) {
        if (womenOnly && !o.c.women) return false;
        return seasonKey === 'all' || o.c.key === seasonKey;
      });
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

  // ---------- 事件 ----------

  function switchSeason(key) {
    state.season = key;
    state.contest = 'all';
    if ($('f-season')) $('f-season').value = key;
    fillContestFilter(key, state.women);
    state.page = 1;
    if (key === 'all') {
      setMeta('rows-meta', '正在加载全部赛季 …');
      ensureAll('rows-meta', '成绩 ').then(function () { renderResults(); }).catch(showError);
      return;
    }
    setMeta('rows-meta', '正在加载 …');
    loadSeason(key).then(function () { renderResults(); }).catch(showError);
  }

  function bind() {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.addEventListener('click', function () { setCat(b.getAttribute('data-cat')); });
    });

    on('f-season', 'change', function (e) { switchSeason(e.target.value); });
    on('f-contest', 'change', function (e) { state.contest = e.target.value; state.page = 1; renderResults(); });
    on('f-sort', 'change', function (e) { state.sort = e.target.value; state.page = 1; renderResults(); });
    on('f-women', 'change', function (e) {
      state.women = !!e.target.checked;
      state.contest = 'all';
      state.page = 1;
      if (state.women) {
        // 女生赛分散在多个年份，切到「全部赛季」，否则只会看到当前赛季那几场
        if (state.season !== 'all') { state.prevSeason = state.season; state.season = 'all'; }
        if ($('f-season')) $('f-season').value = 'all';
        fillContestFilter('all', true);
        setMeta('rows-meta', '正在加载全部赛季（女生赛分布在不同年份）…');
        ensureAll('rows-meta', '女生赛 ').then(function () { renderResults(); }).catch(showError);
        return;
      }
      if (state.prevSeason && state.prevSeason !== 'all') {
        state.season = state.prevSeason;
        if ($('f-season')) $('f-season').value = state.season;
      }
      state.prevSeason = null;
      fillContestFilter(state.season, false);
      renderResults();
    });

    var qt;
    on('q-q', 'input', function (e) {
      clearTimeout(qt);
      qt = setTimeout(function () {
        state.q = e.target.value;
        state.qPage = 1;
        if (!state.q.trim()) { renderSearch(); return; }
        setMeta('q-meta', '正在检索 …');
        ensureAll('q-meta', '搜索 ').then(function () { renderSearch(); }).catch(showError);
      }, 200);
    });
    on('q-sort', 'change', function (e) { state.qSort = e.target.value; state.qPage = 1; renderSearch(); });

    var st;
    on('s-q', 'input', function (e) {
      clearTimeout(st);
      st = setTimeout(function () { state.sQ = e.target.value; renderSchools(); }, 160);
    });
    on('s-sort', 'change', function (e) { state.sSort = e.target.value; renderSchools(); });

    var pt;
    on('p-q', 'input', function (e) {
      clearTimeout(pt);
      pt = setTimeout(function () { state.pQ = e.target.value; renderPeople(); }, 160);
    });
    on('p-sort', 'change', function (e) { state.pSort = e.target.value; renderPeople(); });

    function rowClick(handler) {
      return function (e) {
        var tr = e.target.closest('tr');
        if (tr) handler(tr);
      };
    }
    onBody('tbl-rows', 'click', rowClick(function (tr) {
      if (tr.dataset.i === undefined || tr.dataset.i === '') return;
      var r = state.rows[+tr.dataset.i];
      if (r) openCareer(schoolName(r), r[5]);
    }));
    onBody('tbl-search', 'click', rowClick(function (tr) {
      if (tr.dataset.i === undefined || tr.dataset.i === '') return;
      var r = state.rows[+tr.dataset.i];
      if (r) openCareer(schoolName(r), r[5]);
    }));
    onBody('tbl-schools', 'click', rowClick(function (tr) {
      if (tr.dataset.school) openSchool(tr.dataset.school);
    }));
    onBody('tbl-people', 'click', rowClick(function (tr) {
      var pos = tr.dataset.p;
      if (pos === undefined || pos === '') return;
      var list = state.pCurrent;
      if (list && list[+pos]) openPerson(list[+pos]);
    }));

    on('modal-close', 'click', function () { hideModal(); });
    on('modal', 'click', function (e) { if (e.target === $('modal')) hideModal(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hideModal(); });
  }

  function boot() {
    var counts = state.counts || { contests: state.contests.length, rows: 0, schools: state.schools.length, teams: 0 };
    $('st-contests').textContent = counts.contests.toLocaleString();
    $('st-rows').textContent = counts.rows.toLocaleString();
    $('st-schools').textContent = counts.schools.toLocaleString();
    $('st-teams').textContent = (counts.teams || 0).toLocaleString();

    fillSeasonFilter();
    renderSubnav();
    var best = -1, bestTs = -1;
    for (var i = 0; i < state.contests.length; i++) {
      var ts = contestTs(state.contests[i]);
      if (ts > bestTs) { bestTs = ts; best = i; }
    }
    state.season = best >= 0 ? state.contests[best].key : 'all';
    state.contest = best >= 0 ? String(best) : 'all';
    $('f-season').value = state.season;
    fillContestFilter(state.season, false);
    $('f-contest').value = state.contest;

    setMeta('rows-meta', '正在加载最近一场 …');
    ensureLoaded().then(function () { renderResults(); }).catch(showError);
  }

  function ensureLoaded() {
    if (state.season === 'all') return ensureAll('rows-meta', '成绩 ');
    return loadSeason(state.season);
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
