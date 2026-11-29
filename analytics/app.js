/*
 * Analytics dashboard UI (/analytics/).
 * Reads PostHog with a personal API key that lives only in this browser
 * (localStorage `an.key`, or sessionStorage when "Remember" is off).
 * Globals used: ANALYTICS_APPS (apps.js), AnalyticsQueries (queries.js),
 * AnalyticsPrompt (prompt.js).
 */
(function () {
    'use strict';

    var CFG = window.ANALYTICS_APPS;
    var Q = window.AnalyticsQueries;
    var P = window.AnalyticsPrompt;
    var HOST = CFG.HOST;
    var APPS = CFG.APPS;
    var KEY_NAME = 'an.key';
    var SETTINGS_NAME = 'an.settings';
    var INTERNAL_NAME = 'an.internal';
    var RELEASE_MIN_USERS = 3;

    var TTL = { live: 55e3, main: 290e3, slow: 900e3 };

    function $(id) { return document.getElementById(id); }

    // ------------------------------------------------------------------
    // Key storage (this browser only)
    // ------------------------------------------------------------------
    var keyStore = {
        get: function () {
            try { return localStorage.getItem(KEY_NAME) || sessionStorage.getItem(KEY_NAME) || ''; } catch (e) { return ''; }
        },
        where: function () {
            try {
                if (localStorage.getItem(KEY_NAME)) return 'device';
                if (sessionStorage.getItem(KEY_NAME)) return 'tab';
            } catch (e) { }
            return '';
        },
        set: function (key, remember) {
            keyStore.forget();
            try { (remember ? localStorage : sessionStorage).setItem(KEY_NAME, key); } catch (e) { }
        },
        forget: function () {
            try { localStorage.removeItem(KEY_NAME); sessionStorage.removeItem(KEY_NAME); } catch (e) { }
        }
    };

    // ------------------------------------------------------------------
    // Internal people (me, testers): [{ id, note }], this browser only
    // ------------------------------------------------------------------
    var internal = {
        list: function () {
            try {
                var l = JSON.parse(localStorage.getItem(INTERNAL_NAME) || '[]');
                return Array.isArray(l) ? l.filter(function (x) { return x && typeof x.id === 'string' && x.id; }) : [];
            } catch (e) { return []; }
        },
        ids: function () { return internal.list().map(function (x) { return x.id; }); },
        has: function (id) { return internal.ids().indexOf(id) >= 0; },
        save: function (l) { try { localStorage.setItem(INTERNAL_NAME, JSON.stringify(l)); } catch (e) { } },
        add: function (id, note) {
            id = String(id || '').trim().slice(0, 200);
            if (!id || internal.has(id)) return false;
            var l = internal.list();
            l.push({ id: id, note: String(note || '').trim().slice(0, 60) });
            internal.save(l);
            return true;
        },
        remove: function (id) { internal.save(internal.list().filter(function (x) { return x.id !== id; })); }
    };

    // ------------------------------------------------------------------
    // Settings (filters), not secret
    // ------------------------------------------------------------------
    var state = { app: 'all', range: '7', os: '', compare: true };
    try {
        var saved = JSON.parse(localStorage.getItem(SETTINGS_NAME) || '{}');
        if (saved.app && (saved.app === 'all' || APPS.some(function (a) { return a.id === saved.app; }))) state.app = saved.app;
        if (['today', '7', '14', '30', '90'].indexOf(String(saved.range)) >= 0) state.range = String(saved.range);
        if (['', 'iOS', 'Android'].indexOf(saved.os) >= 0) state.os = saved.os;
        if (typeof saved.compare === 'boolean') state.compare = saved.compare;
    } catch (e) { }

    function saveSettings() {
        try { localStorage.setItem(SETTINGS_NAME, JSON.stringify(state)); } catch (e) { }
    }

    function filters() {
        return { range: state.range === 'today' ? 'today' : parseInt(state.range, 10), os: state.os, exclude: internal.ids() };
    }

    function appById(id) {
        for (var i = 0; i < APPS.length; i++) if (APPS[i].id === id) return APPS[i];
        return null;
    }

    // ------------------------------------------------------------------
    // PostHog query API: queue (3 at a time), in-memory cache, de-dupe
    // ------------------------------------------------------------------
    var cache = new Map();
    var inflight = new Map();
    var queue = [];
    var running = 0;
    var MAX_PARALLEL = 3;

    function ApiError(status, message, code) {
        this.status = status;
        this.code = code || '';
        // PostHog answers a bad or deleted key with 403 authentication_failed.
        this.badKey = status === 401 || code === 'authentication_failed';
        // PostHog stops queries that run too long ("hit the max execution time").
        this.timeout = status === 504 || status === 524 || /max execution time|timed? ?out|timeout/i.test(message || '');
        this.message = message || ('PostHog error ' + status);
    }

    function pump() {
        while (running < MAX_PARALLEL && queue.length) {
            var job = queue.shift();
            running++;
            job().then(done, done);
        }
        function done() { running--; pump(); }
    }

    function enqueue(fn) {
        return new Promise(function (resolve, reject) {
            queue.push(function () { return fn().then(resolve, reject); });
            pump();
        });
    }

    function toRows(json) {
        var cols = json.columns || [];
        return (json.results || []).map(function (r) {
            var o = {};
            for (var i = 0; i < cols.length; i++) o[cols[i]] = r[i];
            return o;
        });
    }

    function postQuery(project, sql, key) {
        return fetch(HOST + '/api/projects/' + project + '/query/', {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: { kind: 'HogQLQuery', query: sql } }),
            referrerPolicy: 'no-referrer',
            credentials: 'omit',
            cache: 'no-store'
        }).then(function (res) {
            if (res.ok) return res.json();
            return res.json().catch(function () { return {}; }).then(function (j) {
                throw new ApiError(res.status, j.detail || j.error || j.message, j.code);
            });
        }, function () {
            throw new ApiError(0, 'Could not reach PostHog (network or browser blocked the request).');
        });
    }

    function run(project, sql, ttl) {
        var k = project + '|' + sql;
        var hit = cache.get(k);
        if (hit && Date.now() - hit.t < ttl) return Promise.resolve(hit.rows);
        if (inflight.has(k)) return inflight.get(k);
        var key = keyStore.get();
        // A timeout is often PostHog being busy for a moment: try once more after a short wait.
        var p = enqueue(function () {
            return postQuery(project, sql, key).catch(function (err) {
                if (!err.timeout) throw err;
                return new Promise(function (r) { setTimeout(r, 2000); }).then(function () { return postQuery(project, sql, key); });
            });
        })
            .then(function (json) {
                var rows = toRows(json);
                cache.set(k, { t: Date.now(), rows: rows });
                inflight.delete(k);
                return rows;
            }, function (err) {
                inflight.delete(k);
                throw err;
            });
        inflight.set(k, p);
        return p;
    }

    // ------------------------------------------------------------------
    // Formatting
    // ------------------------------------------------------------------
    var nf = new Intl.NumberFormat('en-IN');
    var nf1 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });
    var regionNames = null;
    try { regionNames = new Intl.DisplayNames(['en'], { type: 'region' }); } catch (e) { }

    function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
    function fmt(v) { return nf.format(Math.round(num(v))); }
    function fmt1(v) { return nf1.format(num(v)); }
    var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
    var usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
    function money(v) { v = num(v); return Math.abs(v) >= 1000 ? usd0.format(v) : usd.format(v); }
    function pct(a, b) { return b > 0 ? (100 * a / b) : null; }
    function fmtPct(p, digits) {
        if (p === null || !isFinite(p)) return '–';
        return (p >= 10 || digits === 0 ? Math.round(p) : p.toFixed(digits === undefined ? 1 : digits)) + '%';
    }
    function esc(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function clean(v) {
        return v === null || v === undefined || v === '' || v === '(null)' || v === 'null' ? '' : String(v);
    }
    function country(cc) {
        cc = clean(cc);
        if (!cc) return 'Unknown';
        try { return (regionNames && regionNames.of(cc)) || cc; } catch (e) { return cc; }
    }
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    function dayLabel(iso, withYear) {
        if (!iso) return '';
        var p = String(iso).slice(0, 10).split('-');
        return parseInt(p[2], 10) + ' ' + MONTHS[parseInt(p[1], 10) - 1] + (withYear ? ' ' + p[0] : '');
    }
    function ago(ts) {
        var s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
        if (s < 60) return Math.round(s) + 's ago';
        if (s < 3600) return Math.round(s / 60) + 'm ago';
        if (s < 86400) return Math.round(s / 3600) + 'h ago';
        return Math.round(s / 86400) + 'd ago';
    }
    function semverCmp(a, b) {
        var pa = String(a).split(/[.+-]/), pb = String(b).split(/[.+-]/);
        for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
            var x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
            if (x !== y) return x - y;
        }
        return 0;
    }

    // Change from the previous period. `bad` flips the colours (more errors is worse).
    function delta(cur, prev, bad) {
        if (!state.compare) return '';
        cur = num(cur); prev = num(prev);
        if (prev === 0 && cur === 0) return '<span class="an-delta flat">±0</span>';
        if (prev === 0) return '<span class="an-delta ' + (bad ? 'down' : 'up') + '">new</span>';
        var d = 100 * (cur - prev) / prev;
        var cls = Math.abs(d) < 0.5 ? 'flat' : ((d > 0) !== !!bad ? 'up' : 'down');
        var arrow = Math.abs(d) < 0.5 ? '±' : (d > 0 ? '▲ ' : '▼ ');
        return '<span class="an-delta ' + cls + '" title="Before: ' + fmt(prev) + '">' + arrow +
            (Math.abs(d) < 0.5 ? '0' : fmtPct(Math.abs(d), 0)) + '</span>';
    }

    function deltaValue(cur, prev) {
        cur = num(cur); prev = num(prev);
        if (prev === 0) return cur === 0 ? 0 : null;
        return 100 * (cur - prev) / prev;
    }

    function rangeLabel() {
        if (state.range === 'today') return 'Today so far (UTC)' + (state.compare ? ', compared with yesterday at this time' : '');
        return 'Last ' + state.range + ' days (UTC, today included)' + (state.compare ? ', compared with the ' + state.range + ' days before' : '');
    }

    function tile(label, value, sub) {
        return '<div class="an-tile"><span class="an-tile-label">' + esc(label) + '</span><span class="an-tile-value">' +
            value + '</span>' + (sub ? '<span class="an-tile-sub">' + sub + '</span>' : '') + '</div>';
    }

    function barRow(name, value, share, note) {
        var w = share === null ? 0 : Math.max(0, Math.min(100, share));
        return '<div class="an-bar-row"><span class="name">' + name + '</span><span class="val">' + value +
            (note ? '<small>' + note + '</small>' : '') + '</span><div class="an-bar-track"><div class="an-bar-fill" style="width:' +
            w.toFixed(1) + '%"></div></div></div>';
    }

    function evName(app, ev) {
        var g = app.glossary && app.glossary[ev];
        return '<code>' + esc(ev) + '</code>' + (g ? '<span class="note">' + esc(g) + '</span>' : '');
    }

    function showSection(id, show) {
        var el = $(id);
        if (el) el.hidden = !show;
    }

    // ------------------------------------------------------------------
    // Data for the current view (also feeds the AI prompt)
    // ------------------------------------------------------------------
    var data = {};
    var gen = 0;

    function setError(msg) {
        $('an-error').textContent = msg || '';
    }

    function handleError(err, label) {
        if (!err) return;
        if (err.timeout) {
            return setError('PostHog took too long on ' + (label ? '"' + label + '"' : 'a query') +
                ' and stopped it, even after a retry. Try a shorter range or press refresh in a minute.');
        }
        if (err.badKey) {
            setError('PostHog rejected the key (401). Paste a new one.');
            showConnect('PostHog rejected the saved key. Paste a new one.');
            return;
        }
        if (err.status === 403) return setError('The key is missing "Query: Read" or access to this project (403).');
        if (err.status === 429) return setError('PostHog asked me to slow down (429). Numbers will refresh on the next cycle.');
        setError(err.message || 'Something went wrong talking to PostHog.');
    }

    function stamp() {
        var d = new Date();
        $('an-updated').textContent = 'Updated ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) +
            ' · live every minute, the rest every 5 minutes';
    }

    var pending = 0;
    function track(p, label) {
        pending++;
        $('an-refresh').classList.add('is-spinning');
        return p.then(function (v) { return v; }, function (e) { handleError(e, label); return null; }).then(function (v) {
            pending--;
            if (!pending) { $('an-refresh').classList.remove('is-spinning'); stamp(); }
            return v;
        });
    }

    var JOB_LABELS = {
        live: 'live now', recent: 'latest events', summary: 'headline numbers', stickiness: 'daily / monthly people',
        series: 'trend charts', releases: 'releases', top: 'events table', audience: 'audience', retention: 'retention',
        revenue: 'revenue by product', rcSeen: 'revenue', progress: 'outlets reached', progressTop: 'furthest players', issues: 'top errors',
        activation: 'activation'
    };

    // kind: 'live' | 'main' | 'all'
    function load(kind, force) {
        var my = gen;
        var f = filters();
        var mult = force ? 0 : 1;
        document.querySelectorAll('[data-range-label]').forEach(function (el) { el.textContent = rangeLabel(); });

        if (state.app === 'all') {
            APPS.forEach(function (app) {
                if (kind !== 'live') {
                    track(run(app.project, Q.summary(app, f), TTL.main * mult), app.name + ': headline numbers').then(function (rows) {
                        if (my !== gen || !rows) return;
                        (data.all[app.id] = data.all[app.id] || {}).summary = rows[0];
                        renderAll();
                    });
                    track(run(app.project, Q.releases(app, f, RELEASE_MIN_USERS), TTL.slow * mult), app.name + ': releases').then(function (rows) {
                        if (my !== gen || !rows) return;
                        (data.all[app.id] = data.all[app.id] || {}).releases = rows;
                        renderAll();
                    });
                    track(run(app.project, Q.revenueSeen(app, f), TTL.slow * mult), app.name + ': revenue').then(function (rows) {
                        if (my !== gen || !rows) return;
                        (data.all[app.id] = data.all[app.id] || {}).rcSeen = rows[0];
                        renderAll();
                    });
                }
                track(run(app.project, Q.live(app, f), TTL.live * mult), app.name + ': live').then(function (rows) {
                    if (my !== gen || !rows) return;
                    (data.all[app.id] = data.all[app.id] || {}).live = rows[0];
                    renderAll();
                });
            });
            return;
        }

        var app = appById(state.app);
        var jobs = [
            ['live', Q.live(app, f), TTL.live, renderLive],
            ['recent', Q.recent(app, f), TTL.live, renderLive]
        ];
        if (kind !== 'live') {
            jobs = jobs.concat([
                ['summary', Q.summary(app, f), TTL.main, renderSummaryParts],
                ['stickiness', Q.stickiness(app, f), TTL.slow, renderKpis],
                ['series', Q.series(app, f), TTL.main, renderCharts],
                ['releases', Q.releases(app, f, RELEASE_MIN_USERS), TTL.slow, function () { renderReleases(); renderCharts(); renderIssues(); }],
                ['top', Q.topEvents(app, f), TTL.main, renderEventParts],
                ['audience', Q.audience(app, f), TTL.main, renderAudience],
                ['retention', Q.retention(app, f), TTL.slow, renderRetention],
                ['revenue', Q.revenue(app, f), TTL.main, renderRevenue],
                ['rcSeen', Q.revenueSeen(app, f), TTL.slow, function () { renderKpis(); renderRevenue(); renderCharts(); }]
            ]);
            if (app.progress) {
                jobs.push(['progress', Q.progress(app, f), TTL.main, renderProgress]);
                jobs.push(['progressTop', Q.progressTop(app, f, 25), TTL.main, renderProgress]);
            }
            if (app.crashTracking !== false) jobs.push(['issues', Q.errorIssues(app, f, 15), TTL.main, renderIssues]);
            var act = Q.activation(app, f);
            if (act) jobs.push(['activation', act, TTL.main, renderActivation]);
        }
        jobs.forEach(function (j) {
            track(run(app.project, j[1], j[2] * mult), app.name + ': ' + (JOB_LABELS[j[0]] || j[0])).then(function (rows) {
                if (my !== gen || !rows) return;
                data[j[0]] = rows;
                j[3]();
            });
        });
    }

    // ------------------------------------------------------------------
    // Rendering: all apps
    // ------------------------------------------------------------------
    function latestVersions(rows) {
        var best = {};
        (rows || []).forEach(function (r) {
            if (!clean(r.released)) return;
            var os = r.os;
            if (!best[os] || semverCmp(r.ver, best[os].ver) > 0) best[os] = r;
        });
        return best;
    }

    function renderAll() {
        var tbody = $('an-all-table').querySelector('tbody');
        var html = APPS.map(function (app) {
            var d = data.all[app.id] || {};
            var s = d.summary;
            var l = d.live;
            var lv = latestVersions(d.releases);
            var ver = ['iOS', 'Android'].filter(function (os) { return lv[os]; }).map(function (os) {
                return os + ' ' + esc(lv[os].ver) + ' <span class="note">' + dayLabel(lv[os].released) + '</span>';
            }).join('<br>');
            function revCell() {
                if (!s) return '<td class="num">…</td>';
                if (!rcOn(d.rcSeen) && !num(s.revenue)) {
                    return '<td class="num"><span class="note" title="No RevenueCat events in this PostHog project in the last 180 days">' +
                        (d.rcSeen ? 'no RevenueCat data' : '…') + '</span></td>';
                }
                return '<td class="num">' + money(s.revenue) + ' ' + delta(s.revenue, s.revenue_prev) + '</td>';
            }
            function cell(key, keyPrev) {
                if (!s) return '<td class="num">…</td>';
                if (s[key] === undefined) return '<td class="num">–</td>';
                return '<td class="num">' + fmt(s[key]) + ' ' + delta(s[key], s[keyPrev]) + '</td>';
            }
            return '<tr class="is-click" data-app="' + app.id + '" tabindex="0"><td><span class="app-cell" style="--c:' + app.color +
                '"><span class="dot"></span>' + esc(app.name) + '</span></td>' +
                cell('users', 'users_prev') + cell('new_users', 'new_users_prev') + cell('events', 'events_prev') +
                cell('u_paywall', 'u_paywall_prev') + cell('c_purchaseDone', 'c_purchaseDone_prev') + revCell() +
                '<td class="num">' + (l ? fmt(l.users_30m) : '…') + '</td><td>' + (ver || (d.releases ? '–' : '…')) + '</td></tr>';
        }).join('');
        tbody.innerHTML = html;
    }

    // ------------------------------------------------------------------
    // Rendering: one app
    // ------------------------------------------------------------------
    function curApp() { return appById(state.app); }

    function renderLive() {
        var l = data.live && data.live[0];
        if (l) {
            $('an-live-tiles').innerHTML =
                tile('People in the last 30 min', fmt(l.users_30m)) +
                tile('People in the last 5 min', fmt(l.users_5m)) +
                tile('Events in the last 5 min', fmt(l.events_5m), fmt(l.events_30m) + ' in 30 min');
        }
        if (data.recent) {
            $('an-feed').innerHTML = data.recent.length ? data.recent.map(function (r) {
                var meta = [clean(r.os), clean(r.version) && 'v' + r.version, clean(r.country)].filter(Boolean).join(' · ');
                return '<li><span class="an-feed-ev">' + esc(r.event) + '</span><span class="an-feed-meta">' + esc(meta) +
                    (meta ? ' · ' : '') + ago(r.timestamp) + '</span></li>';
            }).join('') : '<li class="an-empty">No events in the last 24 hours.</li>';
        }
    }

    function renderSummaryParts() {
        renderKpis();
        renderMoney();
        renderRevenue();
        renderHealth();
    }

    function renderKpis() {
        var s = data.summary && data.summary[0];
        if (!s) return;
        var st = data.stickiness && data.stickiness[0];
        var app = curApp();
        var users = num(s.users);
        var out = [];
        out.push(tile('Active people', fmt(users), delta(s.users, s.users_prev)));
        out.push(tile('New people', fmt(s.new_users), delta(s.new_users, s.new_users_prev) +
            '<span>' + fmtPct(pct(num(s.new_users), users), 0) + ' of active</span>'));
        if (rcOn(data.rcSeen && data.rcSeen[0]) || num(s.revenue)) {
            out.push(tile('Revenue (USD)', money(s.revenue), delta(s.revenue, s.revenue_prev) + '<span>' + fmt(s.payers) +
                ' paying ' + (num(s.payers) === 1 ? 'person' : 'people') + '</span>'));
        }
        if (s.c_install !== undefined) out.push(tile('Installs', fmt(s.c_install), delta(s.c_install, s.c_install_prev)));
        if (s.c_open !== undefined) out.push(tile(app.id === 'kadak' ? 'Game sessions' : 'App opens', fmt(s.c_open),
            delta(s.c_open, s.c_open_prev) + '<span>' + fmt1(users ? num(s.c_open) / users : 0) + ' per person</span>'));
        out.push(tile('Events', fmt(s.events), delta(s.events, s.events_prev) + '<span>' + fmt1(users ? num(s.events) / users : 0) +
            ' per person</span>'));
        if (st) {
            out.push(tile('Avg daily people (30d)', fmt(st.avg_dau), '<span>' + fmt(st.wau) + ' weekly · ' + fmt(st.mau) + ' monthly</span>'));
            out.push(tile('Stickiness (DAU / MAU)', fmtPct(pct(num(st.avg_dau), num(st.mau))), '<span>20%+ is healthy for most apps</span>'));
        }
        if (s.u_paywall !== undefined && s.u_purchaseDone !== undefined) {
            out.push(tile('Paywall → purchase', fmtPct(pct(num(s.u_purchaseDone), num(s.u_paywall))),
                '<span>' + fmt(s.u_purchaseDone) + ' of ' + fmt(s.u_paywall) + ' people</span>'));
        }
        if (s.u_signup !== undefined) out.push(tile(app.id === 'nasab' || app.id === 'misbaha' ? 'Signed in' : 'Login attempts',
            fmt(s.u_signup), delta(s.u_signup, s.u_signup_prev) + '<span>people</span>'));
        $('an-kpi-tiles').innerHTML = out.join('');
    }

    function renderMoney() {
        var s = data.summary && data.summary[0];
        var app = curApp();
        var has = s && (s.c_paywall !== undefined || s.c_purchaseDone !== undefined);
        showSection('an-money', !!has);
        if (!has) return;
        var base = s.u_paywall !== undefined ? num(s.u_paywall) : num(s.users);
        var steps = [];
        if (s.u_paywall !== undefined) steps.push(['Saw the paywall', s.u_paywall]);
        if (s.u_purchaseStart !== undefined) steps.push([app.id === 'nasab' ? 'Tapped upgrade' : 'Tapped buy', s.u_purchaseStart]);
        if (s.u_purchaseDone !== undefined) steps.push(['Purchased', s.u_purchaseDone]);
        $('an-money-funnel').innerHTML = barRow('Active people', fmt(s.users), 100) + steps.map(function (st) {
            return barRow(esc(st[0]), fmt(st[1]), pct(num(st[1]), num(s.users)), fmtPct(pct(num(st[1]), base)) +
                (st[0] === 'Saw the paywall' ? ' of active' : ' of paywall'));
        }).join('');
        var t = [];
        if (s.c_paywall !== undefined) {
            t.push(tile('Paywall views', fmt(s.c_paywall), delta(s.c_paywall, s.c_paywall_prev)));
            t.push(tile('Paywall views per active person', fmt1(num(s.users) ? num(s.c_paywall) / num(s.users) : 0)));
        }
        if (s.c_purchaseDone !== undefined) t.push(tile('Purchases', fmt(s.c_purchaseDone), delta(s.c_purchaseDone, s.c_purchaseDone_prev)));
        if (s.c_paywallClose !== undefined && s.c_paywall !== undefined) {
            t.push(tile('Paywall closed', fmtPct(pct(num(s.c_paywallClose), num(s.c_paywall))), '<span>of views</span>'));
        }
        if (s.c_purchaseStart !== undefined) t.push(tile('Buy taps', fmt(s.c_purchaseStart), delta(s.c_purchaseStart, s.c_purchaseStart_prev)));
        if (s.c_purchaseCancel !== undefined) t.push(tile('Cancelled at store sheet', fmt(s.c_purchaseCancel),
            delta(s.c_purchaseCancel, s.c_purchaseCancel_prev, true)));
        if (s.c_purchaseFail !== undefined) t.push(tile('Failed purchases', fmt(s.c_purchaseFail), delta(s.c_purchaseFail, s.c_purchaseFail_prev, true)));
        if (s.c_restore !== undefined) t.push(tile('Restores', fmt(s.c_restore)));
        $('an-money-tiles').innerHTML = t.join('');
    }

    // RevenueCat counts as connected when it sent any rc_* event in the last 180 days.
    function rcOn(seen) { return !!(seen && num(seen.events) > 0); }

    function renderRevenue() {
        var s = data.summary && data.summary[0];
        var seen = data.rcSeen && data.rcSeen[0];
        var app = curApp();
        if (!s || !seen) return;
        var on = rcOn(seen) || num(s.revenue) !== 0;
        $('an-rev-off').hidden = on;
        $('an-rev-on').hidden = !on;
        if (!on) {
            $('an-rev-off-app').textContent = app.name;
            return;
        }
        var users = num(s.users), payers = num(s.payers), rev = num(s.revenue);
        var t = [
            tile('Revenue (USD)', money(rev), delta(s.revenue, s.revenue_prev)),
            tile('Paying people', fmt(payers), delta(s.payers, s.payers_prev) + '<span>' +
                fmtPct(pct(payers, users)) + ' of active</span>'),
            tile('Sales', fmt(s.sales), delta(s.sales, s.sales_prev)),
            tile('Revenue per active person', money(users ? rev / users : 0), '<span>ARPU in this period</span>'),
            tile('Revenue per paying person', money(payers ? rev / payers : 0), '<span>ARPPU</span>'),
            tile('Refunds', fmt(s.refunds), delta(s.refunds, s.refunds_prev, true))
        ];
        if (num(s.trials) || num(s.trials_prev)) t.push(tile('Trials started', fmt(s.trials), delta(s.trials, s.trials_prev)));
        $('an-rev-tiles').innerHTML = t.join('');
        var last = clean(seen.last_seen);
        $('an-rev-last').textContent = last ? 'Last RevenueCat event ' + ago(last) + '.' : '';
        var rows = data.revenue || [];
        $('an-rev-table').querySelector('tbody').innerHTML = rows.length ? rows.map(function (r) {
            return '<tr><td>' + esc(clean(r.product) || 'Unknown') + '</td><td>' + esc(storeName(r.store)) + '</td><td class="num">' +
                fmt(r.sales) + '</td><td class="num">' + fmt(r.payers) + '</td><td class="num">' + money(r.revenue) +
                '</td><td class="num">' + (num(r.refunds) ? fmt(r.refunds) : '–') + '</td></tr>';
        }).join('') : '<tr><td colspan="6" class="an-empty">No sales in this period.</td></tr>';
    }

    function storeName(st) {
        var m = { APP_STORE: 'App Store', PLAY_STORE: 'Google Play', STRIPE: 'Stripe', AMAZON: 'Amazon', PROMOTIONAL: 'Promo', MAC_APP_STORE: 'Mac App Store' };
        return m[st] || clean(st) || '–';
    }

    function renderProgress() {
        var app = curApp();
        showSection('an-progress', !!(app && app.progress));
        var rows = data.progress;
        if (!app || !app.progress || !rows) return;
        var by = {}, max = 0, total = 0, active = 0;
        rows.forEach(function (r) {
            var lvl = num(r.reached);
            if (lvl < 1) return;
            by[lvl] = r; max = Math.max(max, lvl); total += num(r.players); active += num(r.active_7d);
        });
        // "Reached outlet N" = players whose highest outlet is N or more.
        var atLeast = [], run = 0, runActive = 0;
        for (var lvl = max; lvl >= 1; lvl--) {
            run += num(by[lvl] && by[lvl].players);
            runActive += num(by[lvl] && by[lvl].active_7d);
            atLeast[lvl] = [run, runActive];
        }
        var median = 0, seen = 0;
        for (var m = 1; m <= max; m++) { seen += num(by[m] && by[m].players); if (seen >= total / 2) { median = m; break; } }
        var top = data.progressTop && data.progressTop[0];
        var past1 = atLeast[2] ? atLeast[2][0] : 0;
        $('an-progress-tiles').innerHTML =
            tile('Players with progress', fmt(total), '<span>' + fmt(active) + ' still playing</span>') +
            tile('Opened a 2nd outlet', fmtPct(pct(past1, total)), '<span>' + fmt(past1) + ' players</span>') +
            tile('Median outlet', total ? fmt(median) : '–', '<span>half the players are at or below it</span>') +
            tile('Highest outlet', max ? fmt(max) : '–', top ? '<span>' + esc(shortId(top.id)) + '</span>' : '');
        var html = '';
        for (var k = 1; k <= max; k++) {
            // Outlets where nobody stopped share one row with the next outlet someone did stop at.
            var end = k;
            while (end < max && !(by[end] && num(by[end].players))) end++;
            var here = by[end] ? num(by[end].players) : 0;
            var hereActive = by[end] ? num(by[end].active_7d) : 0;
            var label = end > k ? 'Outlets ' + k + '–' + end : 'Outlet ' + k;
            html += barRow(label, fmt(atLeast[k][0]), pct(atLeast[k][0], total),
                fmtPct(pct(atLeast[k][0], total)) + ' · ' + fmt(here) + ' stopped at ' + end +
                (hereActive ? ' (' + fmt(hereActive) + ' still playing)' : ''));
            k = end;
        }
        $('an-progress-funnel').innerHTML = html || '<p class="an-empty">No outlet data yet.</p>';
        var list = data.progressTop;
        if (!list) return;
        var internalIds = internal.ids();
        $('an-progress-table').querySelector('tbody').innerHTML = list.length ? list.map(function (r, i) {
            var dev = [clean(r.os), clean(r.version) && 'v' + r.version, clean(r.country)].filter(Boolean).join(' · ');
            var url = HOST + '/project/' + app.project + '/person/' + encodeURIComponent(r.id);
            return '<tr><td class="num">' + (i + 1) + '</td><td><a class="an-pid" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer" title="' +
                esc(r.id) + '">' + esc(shortId(r.id)) + '</a> <button type="button" class="an-link-btn" data-internal="' + esc(r.id) + '"' +
                (internalIds.indexOf(r.id) >= 0 ? ' disabled' : '') + ' title="Mark as internal and leave out of every number">Internal</button></td>' +
                '<td class="num"><strong>' + fmt(r.reached) + '</strong></td><td>' + (clean(r.last_step_at) && String(r.last_step_at).slice(0, 4) > '2000' ? dayLabel(r.last_step_at, true) : '–') +
                '</td><td class="num">' + fmt(r.days) + '</td><td class="num">' + fmt(r.sessions) + '</td><td>' + esc(dev || '–') +
                '</td><td>' + ago(r.last_seen) + '</td></tr>';
        }).join('') : '<tr><td colspan="8" class="an-empty">No players yet.</td></tr>';
    }

    function shortId(id) {
        id = String(id || '');
        return id.length > 13 ? id.slice(0, 8) + '…' + id.slice(-4) : id;
    }

    function renderActivation() {
        var a = data.activation && data.activation[0];
        var app = curApp();
        showSection('an-activation', !!a);
        if (!a) return;
        var cohort = num(a.cohort);
        var rows = [barRow('New people', fmt(cohort), 100)];
        (app.events.onboarding || []).forEach(function (ev, i) {
            var v = num(a['s' + i]);
            rows.push(barRow(evName(app, ev), fmt(v), pct(v, cohort), fmtPct(pct(v, cohort))));
        });
        if (a.paywall !== undefined) rows.push(barRow('Saw the paywall', fmt(a.paywall), pct(num(a.paywall), cohort), fmtPct(pct(num(a.paywall), cohort))));
        if (a.purchased !== undefined) rows.push(barRow('Purchased', fmt(a.purchased), pct(num(a.purchased), cohort), fmtPct(pct(num(a.purchased), cohort))));
        $('an-activation-funnel').innerHTML = cohort ? rows.join('') : '<p class="an-empty">No new people in this period.</p>';
    }

    function retentionTotals(rows) {
        var t = { e1: 0, d1: 0, e7: 0, d7: 0, e30: 0, d30: 0, size: 0 };
        (rows || []).forEach(function (r) { Object.keys(t).forEach(function (k) { t[k] += num(r[k]); }); });
        return t;
    }

    function renderRetention() {
        var rows = data.retention || [];
        var t = retentionTotals(rows);
        $('an-retention-tiles').innerHTML =
            tile('Day 1', fmtPct(pct(t.d1, t.e1)), '<span>of ' + fmt(t.e1) + ' new people</span>') +
            tile('Day 7', fmtPct(pct(t.d7, t.e7)), '<span>of ' + fmt(t.e7) + '</span>') +
            tile('Day 30', fmtPct(pct(t.d30, t.e30)), '<span>of ' + fmt(t.e30) + '</span>');
        var max = 0;
        rows.forEach(function (r) {
            [[r.d1, r.e1], [r.d7, r.e7], [r.d30, r.e30]].forEach(function (p) { var v = pct(num(p[0]), num(p[1])); if (v > max) max = v; });
        });
        function cell(d, e) {
            var v = pct(num(d), num(e));
            if (v === null) return '<td class="num cell"><span class="an-empty">–</span></td>';
            var o = max ? (0.08 + 0.5 * v / max) : 0;
            return '<td class="num cell" style="--o:' + o.toFixed(2) + '" title="' + fmt(d) + ' of ' + fmt(e) + '"><span>' + fmtPct(v) + '</span></td>';
        }
        $('an-retention-table').querySelector('tbody').innerHTML = rows.length ? rows.slice().reverse().map(function (r) {
            return '<tr><td>' + dayLabel(r.cohort, true) + '</td><td class="num">' + fmt(r.size) + '</td>' +
                cell(r.d1, r.e1) + cell(r.d7, r.e7) + cell(r.d30, r.e30) + '</tr>';
        }).join('') : '<tr><td colspan="5" class="an-empty">No new people in the last 9 weeks.</td></tr>';
    }

    var showAllReleases = false;

    function releaseList() {
        var map = {};
        (data.releases || []).forEach(function (r) {
            var v = clean(r.ver);
            if (!v) return;
            var m = map[v] = map[v] || { ver: v };
            m[r.os === 'iOS' ? 'ios' : 'android'] = r;
        });
        return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) {
            var c = semverCmp(b.ver, a.ver);
            if (c) return c;
            return 0;
        });
    }

    function renderReleases() {
        var list = releaseList();
        function cell(r, other) {
            if (!r) return '<td class="an-empty">–</td>';
            if (!clean(r.released)) return '<td><span class="an-empty">Testing only</span><span class="note">first seen ' + dayLabel(r.first_seen) + '</span></td>';
            var gap = '';
            if (other && clean(other.released)) {
                var days = Math.round((new Date(r.released) - new Date(other.released)) / 864e5);
                if (days > 0) gap = '<span class="an-tag" title="Days after the other store">+' + days + 'd</span>';
            }
            return '<td>' + dayLabel(r.released, true) + gap + '</td>';
        }
        var rows = showAllReleases ? list : list.slice(0, 12);
        $('an-releases-table').querySelector('tbody').innerHTML = rows.length ? rows.map(function (v) {
            return '<tr><td><code>' + esc(v.ver) + '</code></td>' + cell(v.ios, v.android) + cell(v.android, v.ios) +
                '<td class="num">' + (v.ios ? fmt(v.ios.users_yesterday) : '–') + '</td><td class="num">' +
                (v.android ? fmt(v.android.users_yesterday) : '–') + '</td></tr>';
        }).join('') : '<tr><td colspan="5" class="an-empty">No app versions recorded.</td></tr>';
        $('an-releases-more').hidden = list.length <= 12;
        $('an-releases-more').textContent = showAllReleases ? 'Show fewer' : 'Show all ' + list.length + ' versions';
    }

    // Release dates by day (YYYY-MM-DD → ["2.3.4 iOS", ...]), respecting the platform filter.
    function releasesByDay() {
        var out = {};
        (data.releases || []).forEach(function (r) {
            var d = clean(r.released);
            if (!d) return;
            d = d.slice(0, 10);
            (out[d] = out[d] || []).push(r.ver + ' ' + (r.os === 'iOS' ? 'iOS' : 'Android'));
        });
        return out;
    }

    function topMap() {
        var m = {};
        (data.top || []).forEach(function (r) { m[r.event] = r; });
        return m;
    }

    function eventTable(id, events) {
        var app = curApp();
        var m = topMap();
        var users = num(data.summary && data.summary[0] && data.summary[0].users);
        var seen = {};
        var list = (events || []).filter(function (e) { if (seen[e]) return false; seen[e] = 1; return true; });
        var head = '<thead><tr><th scope="col">Event</th><th scope="col" class="num">Count</th><th scope="col" class="num">People</th>' +
            '<th scope="col" class="num">% of active</th><th scope="col" class="num">Change</th></tr></thead>';
        var body = list.map(function (ev) {
            var r = m[ev] || { n: 0, users: 0, n_prev: 0 };
            return '<tr><td>' + evName(app, ev) + '</td><td class="num">' + fmt(r.n) + '</td><td class="num">' + fmt(r.users) +
                '</td><td class="num">' + fmtPct(pct(num(r.users), users)) + '</td><td class="num">' + (delta(r.n, r.n_prev, id === 'an-health-table') || '–') + '</td></tr>';
        }).join('');
        $(id).innerHTML = head + '<tbody>' + body + '</tbody>';
        return list.length;
    }

    function renderEventParts() {
        var app = curApp();
        showSection('an-core', eventTable('an-core-table', app.events.core) > 0);
        showSection('an-growth', eventTable('an-growth-table', app.events.growth) > 0);
        eventTable('an-health-table', [].concat(app.events.errors || [], app.events.friction || [], app.events.rage || []));
        renderAds();
        renderTopEvents();
    }

    function renderHealth() {
        var s = data.summary && data.summary[0];
        if (!s) return;
        var users = num(s.users);
        var t = [];
        var crashOn = curApp().crashTracking !== false;
        $('an-health-crash').hidden = crashOn;
        if (s.u_errors !== undefined) {
            t.push(tile(crashOn ? 'Error-free people' : 'Error-free people (no crash data)', fmtPct(users ? 100 - pct(num(s.u_errors), users) : null), '<span>' + fmt(s.u_errors) + ' hit an error</span>'));
            t.push(tile('Error events', fmt(s.c_errors), delta(s.c_errors, s.c_errors_prev, true)));
        }
        if (s.c_rage !== undefined) t.push(tile('Rage taps', fmt(s.c_rage), delta(s.c_rage, s.c_rage_prev, true) + '<span>' + fmt(s.u_rage) + ' people</span>'));
        if (s.u_friction !== undefined) t.push(tile('People who got stuck', fmt(s.u_friction), delta(s.u_friction, s.u_friction_prev, true) +
            '<span>' + fmtPct(pct(num(s.u_friction), users)) + ' of active</span>'));
        $('an-health-tiles').innerHTML = t.join('');
    }

    var ISSUE_STATUS = { active: 'Open', resolved: 'Resolved', suppressed: 'Ignored', pending_release: 'Fix pending release', archived: 'Archived' };

    function renderIssues() {
        var app = curApp();
        var rows = data.issues;
        showSection('an-issues', !!(app && rows && rows.length));
        if (!rows || !rows.length) return;
        // Newest released version on any platform (respects the platform filter).
        var newest = '';
        var latest = latestVersions(data.releases);
        Object.keys(latest).forEach(function (os) { if (!newest || semverCmp(latest[os].ver, newest) > 0) newest = latest[os].ver; });
        $('an-issues-table').querySelector('tbody').innerHTML = rows.map(function (r) {
            var url = HOST + '/project/' + app.project + '/error-tracking/' + encodeURIComponent(r.issue);
            var title = clean(r.type) || clean(r.name) || 'Error';
            var msg = clean(r.msg).split('\n')[0];
            var isNew = clean(r.created_at) && (Date.now() - new Date(r.created_at)) < (state.range === 'today' ? 1 : parseInt(state.range, 10)) * 864e5;
            var old = newest && clean(r.last_ver) && semverCmp(r.last_ver, newest) < 0;
            var st = ISSUE_STATUS[r.status] || clean(r.status) || '–';
            return '<tr><td><a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer"><strong>' + esc(title) + '</strong></a>' +
                (isNew ? ' <span class="an-tag">New</span>' : '') + '<span class="note an-issue-msg" title="' + esc(clean(r.msg)) + '">' + esc(msg) + '</span></td>' +
                '<td class="num">' + fmt(r.people) + '</td><td class="num">' + fmt(r.n) + '</td><td>' + ago(r.last_at) + '</td>' +
                '<td>' + (clean(r.last_ver) ? '<code>' + esc(r.last_ver) + '</code>' : '–') +
                (old ? '<span class="note">not on latest (' + esc(newest) + ')</span>' : '') + '</td>' +
                '<td>' + esc(st) + '</td></tr>';
        }).join('');
    }

    function sumEvents(m, list, field) {
        return (list || []).reduce(function (acc, ev) { return acc + num(m[ev] && m[ev][field || 'n']); }, 0);
    }

    function renderAds() {
        var app = curApp();
        var ads = app.events.ads;
        showSection('an-ads', !!ads);
        if (!ads) return;
        var m = topMap();
        var req = sumEvents(m, ads.requested), loaded = sumEvents(m, ads.loaded), watched = sumEvents(m, ads.watched);
        var failed = sumEvents(m, ads.failed), early = sumEvents(m, ads.closedEarly);
        var reqPrev = sumEvents(m, ads.requested, 'n_prev'), watchedPrev = sumEvents(m, ads.watched, 'n_prev');
        $('an-ads-funnel').innerHTML = barRow('Requested', fmt(req), 100) +
            barRow('Loaded', fmt(loaded), pct(loaded, req), fmtPct(pct(loaded, req))) +
            barRow('Watched', fmt(watched), pct(watched, req), fmtPct(pct(watched, req)));
        $('an-ads-tiles').innerHTML =
            tile('Fill rate', fmtPct(pct(loaded, req)), '<span>loaded ÷ requested</span>') +
            tile('Watched ads', fmt(watched), delta(watched, watchedPrev)) +
            tile('Load failures', fmt(failed), '<span>' + fmtPct(pct(failed, req + failed)) + ' of tries</span>') +
            tile('Requests', fmt(req), delta(req, reqPrev)) +
            (ads.closedEarly ? tile('Closed early', fmt(early)) : '');
    }

    function renderAudience() {
        var rows = data.audience || [];
        var users = num(data.summary && data.summary[0] && data.summary[0].users);
        var by = { os: [], version: [], country: [] };
        rows.forEach(function (r) { if (by[r.dim]) by[r.dim].push(r); });
        var denom = users || by.os.reduce(function (a, r) { return a + num(r.users); }, 0);
        function bars(list, limit, label) {
            if (!list.length) return '<p class="an-empty">No data.</p>';
            return list.slice(0, limit).map(function (r) {
                var p = pct(num(r.users), denom);
                return barRow(esc(label(r.val)), fmt(r.users), p, fmtPct(p));
            }).join('');
        }
        $('an-aud-os').innerHTML = bars(by.os, 4, function (v) { return clean(v) || 'Unknown'; });
        $('an-aud-version').innerHTML = bars(by.version, 8, function (v) {
            var s = String(v || '').replace(/\(null\)/g, '').trim();
            return s || 'Unknown';
        });
        $('an-aud-country').innerHTML = bars(by.country, 10, country);
    }

    function renderTopEvents() {
        var q = ($('an-events-search').value || '').toLowerCase();
        var rows = (data.top || []).filter(function (r) { return !q || String(r.event).toLowerCase().indexOf(q) >= 0; });
        var app = curApp();
        $('an-events-table').querySelector('tbody').innerHTML = rows.length ? rows.map(function (r) {
            var isNew = num(r.n_prev) === 0 && num(r.n) > 0;
            var gone = num(r.n) === 0 && num(r.n_prev) > 0;
            return '<tr><td>' + evName(app, r.event) + (isNew && state.compare ? '<span class="an-tag new">new</span>' : '') +
                (gone ? '<span class="an-tag">stopped</span>' : '') + '</td><td class="num">' + fmt(r.n) + '</td><td class="num">' +
                fmt(r.users) + '</td><td class="num">' + fmt1(num(r.users) ? num(r.n) / num(r.users) : 0) + '</td><td class="num">' +
                fmt(r.n_prev) + '</td><td class="num">' + (delta(r.n, r.n_prev) || '–') + '</td></tr>';
        }).join('') : '<tr><td colspan="6" class="an-empty">No events.</td></tr>';
    }

    // ------------------------------------------------------------------
    // Charts: one series each (no legend needed), crosshair + tooltip
    // ------------------------------------------------------------------
    function buckets() {
        var out = [];
        var now = new Date();
        if (state.range === 'today') {
            for (var h = 0; h <= now.getUTCHours(); h++) out.push({ key: 'h' + h, label: (h < 10 ? '0' : '') + h + ':00 UTC', day: now.toISOString().slice(0, 10) });
            return out;
        }
        var n = parseInt(state.range, 10);
        var base = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
        for (var i = n - 1; i >= 0; i--) {
            var iso = new Date(base - i * 864e5).toISOString().slice(0, 10);
            out.push({ key: iso, label: dayLabel(iso), day: iso });
        }
        return out;
    }

    function bucketKey(v) {
        if (state.range === 'today') return 'h' + new Date(String(v).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? '' : 'Z')).getUTCHours();
        return String(v).slice(0, 10);
    }

    function niceMax(v) {
        if (v <= 4) return 4;
        var p = Math.pow(10, Math.floor(Math.log10(v)));
        var m = [1, 2, 2.5, 5, 10].find(function (x) { return x * p >= v; });
        return m * p;
    }

    var chartStore = {};

    function renderCharts() {
        if (!data.series) return;
        var app = curApp();
        var bs = buckets();
        var byKey = {};
        data.series.forEach(function (r) { byKey[bucketKey(r.bucket)] = r; });
        var rel = state.range === 'today' ? {} : releasesByDay();
        var defs = [
            ['users', 'Active people', 'Active people'],
            ['new_users', 'New people', 'New people'],
            ['events', 'Events', 'Events']
        ];
        if (app.events.paywall && app.events.paywall.length) defs.push(['paywall', 'Saw the paywall', 'People who saw the paywall']);
        if (app.events.purchaseDone && app.events.purchaseDone.length) defs.push(['purchases', 'Purchases', 'Purchases']);
        var revOn = rcOn(data.rcSeen && data.rcSeen[0]) || data.series.some(function (r) { return num(r.revenue) !== 0; });
        if (revOn) defs.push(['revenue', 'Revenue (USD)', 'Revenue']);
        var html = defs.map(function (d) {
            var vals = bs.map(function (b) { return num(byKey[b.key] && byKey[b.key][d[0]]); });
            chartStore[d[0]] = { vals: vals, bs: bs, rel: rel, name: d[2] };
            var total = d[0] === 'revenue' ? money(vals.reduce(function (a, b) { return a + b; }, 0)) : d[0] === 'users' || d[0] === 'paywall' ? (state.range === 'today' ? '' : 'avg ' + fmt(vals.reduce(function (a, b) { return a + b; }, 0) / (vals.length || 1)) + '/day')
                : fmt(vals.reduce(function (a, b) { return a + b; }, 0));
            return '<div class="an-card an-chart" data-key="' + d[0] + '"><div class="an-chart-head"><h3>' + esc(d[1]) +
                '</h3><span class="an-chart-total">' + total + '</span></div>' + svgChart(vals, bs, rel, d[0]) + '</div>';
        }).join('');
        $('an-charts').innerHTML = html;
    }

    var W = 360, H = 150, PL = 34, PR = 8, PT = 8, PB = 20;

    function xAt(i, n) { return n <= 1 ? PL + (W - PL - PR) / 2 : PL + i * (W - PL - PR) / (n - 1); }

    function svgChart(vals, bs, rel, key) {
        var n = vals.length;
        var max = niceMax(Math.max.apply(null, vals.concat([0])));
        function y(v) { return PT + (H - PT - PB) * (1 - v / max); }
        var parts = ['<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(chartStore[key].name) + ' over time">'];
        [0, 0.5, 1].forEach(function (f) {
            var yy = y(max * f);
            parts.push('<line class="grid" x1="' + PL + '" x2="' + (W - PR) + '" y1="' + yy + '" y2="' + yy + '"/>');
            parts.push('<text class="axis" x="' + (PL - 6) + '" y="' + (yy + 3) + '" text-anchor="end">' + (key === 'revenue' ? '$' : '') +
                fmtShort(max * f) + '</text>');
        });
        bs.forEach(function (b, i) {
            if (rel[b.day] && state.range !== 'today') {
                var xx = xAt(i, n);
                parts.push('<line class="release" x1="' + xx + '" x2="' + xx + '" y1="' + PT + '" y2="' + (H - PB) + '"/>');
            }
        });
        var pts = vals.map(function (v, i) { return [xAt(i, n), y(v)]; });
        if (pts.length) {
            var line = 'M' + pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join('L');
            parts.push('<path class="area" d="' + line + 'L' + pts[pts.length - 1][0].toFixed(1) + ',' + (H - PB) + 'L' + pts[0][0].toFixed(1) + ',' + (H - PB) + 'Z"/>');
            parts.push('<path class="line" d="' + line + '"/>');
        }
        var labelIdx = n <= 1 ? [0] : [0, Math.floor((n - 1) / 2), n - 1];
        labelIdx.forEach(function (i, k) {
            if (!bs[i]) return;
            var anchor = k === 0 ? 'start' : (k === labelIdx.length - 1 ? 'end' : 'middle');
            parts.push('<text class="axis" x="' + xAt(i, n) + '" y="' + (H - 5) + '" text-anchor="' + anchor + '">' + esc(bs[i].label.replace(' UTC', '')) + '</text>');
        });
        parts.push('<line class="cross" x1="0" x2="0" y1="' + PT + '" y2="' + (H - PB) + '" visibility="hidden"/>');
        parts.push('<circle class="dot" r="4" cx="0" cy="0" visibility="hidden"/>');
        parts.push('<rect class="hit" x="' + PL + '" y="0" width="' + (W - PL - PR) + '" height="' + H + '" fill="transparent"/>');
        parts.push('</svg>');
        return parts.join('');
    }

    function fmtShort(v) {
        if (v >= 1e6) return (v / 1e6).toFixed(v % 1e6 ? 1 : 0) + 'M';
        if (v >= 1e3) return (v / 1e3).toFixed(v % 1e3 ? 1 : 0) + 'k';
        return String(Math.round(v));
    }

    function bindChartHover() {
        var tip = $('an-tip');
        var charts = $('an-charts');
        function hide() {
            tip.hidden = true;
            charts.querySelectorAll('.cross,.dot').forEach(function (el) { el.setAttribute('visibility', 'hidden'); });
        }
        charts.addEventListener('pointermove', function (e) {
            var card = e.target.closest('.an-chart');
            if (!card) return hide();
            var st = chartStore[card.dataset.key];
            var svg = card.querySelector('svg');
            if (!st || !svg) return;
            var r = svg.getBoundingClientRect();
            var x = (e.clientX - r.left) * W / r.width;
            var n = st.vals.length;
            var i = n <= 1 ? 0 : Math.round((x - PL) / ((W - PL - PR) / (n - 1)));
            i = Math.max(0, Math.min(n - 1, i));
            var max = niceMax(Math.max.apply(null, st.vals.concat([0])));
            var xx = xAt(i, n), yy = PT + (H - PT - PB) * (1 - st.vals[i] / max);
            var cross = svg.querySelector('.cross'), dot = svg.querySelector('.dot');
            cross.setAttribute('x1', xx); cross.setAttribute('x2', xx); cross.setAttribute('visibility', 'visible');
            dot.setAttribute('cx', xx); dot.setAttribute('cy', yy); dot.setAttribute('visibility', 'visible');
            var b = st.bs[i];
            var rel = st.rel[b.day];
            tip.innerHTML = '<span class="muted">' + esc(state.range === 'today' ? b.label : dayLabel(b.day, true)) + '</span><br><b>' +
                (card.dataset.key === 'revenue' ? money(st.vals[i]) : fmt(st.vals[i])) + '</b> ' + esc(st.name.toLowerCase()) + (rel ? '<br><span class="muted">Released: ' + esc(rel.join(', ')) + '</span>' : '');
            tip.hidden = false;
            var tx = Math.min(window.innerWidth - tip.offsetWidth - 8, e.clientX + 14);
            tip.style.left = tx + 'px';
            tip.style.top = Math.max(8, e.clientY - tip.offsetHeight - 12) + 'px';
        });
        charts.addEventListener('pointerleave', hide);
    }

    // ------------------------------------------------------------------
    // Views and controls
    // ------------------------------------------------------------------
    function resetData() {
        gen++;
        data = { all: {} };
        showAllReleases = false;
    }

    function clearAppView() {
        ['an-live-tiles', 'an-kpi-tiles', 'an-progress-tiles', 'an-progress-funnel', 'an-charts', 'an-money-funnel', 'an-money-tiles', 'an-activation-funnel',
            'an-retention-tiles', 'an-health-tiles', 'an-ads-funnel', 'an-ads-tiles', 'an-aud-os', 'an-aud-version', 'an-aud-country'
        ].forEach(function (id) { $(id).innerHTML = '<p class="an-loading">Loading…</p>'; });
        $('an-feed').innerHTML = '';
        ['an-retention-table', 'an-releases-table', 'an-events-table', 'an-issues-table'].forEach(function (id) {
            $(id).querySelector('tbody').innerHTML = '';
        });
        ['an-core-table', 'an-growth-table', 'an-health-table'].forEach(function (id) { $(id).innerHTML = ''; });
    }

    function applyView() {
        var all = state.app === 'all';
        $('an-all').hidden = !all;
        $('an-app').hidden = all;
        var app = curApp();
        document.body.style.setProperty('--app', app ? app.color : 'var(--accent)');
        document.querySelectorAll('#an-apps .an-app-btn').forEach(function (b) {
            b.setAttribute('aria-selected', b.dataset.app === state.app ? 'true' : 'false');
        });
        document.querySelectorAll('#an-range button').forEach(function (b) { b.setAttribute('aria-checked', b.dataset.v === state.range ? 'true' : 'false'); });
        document.querySelectorAll('#an-os button').forEach(function (b) { b.setAttribute('aria-checked', b.dataset.v === state.os ? 'true' : 'false'); });
        $('an-compare').checked = state.compare;
        document.title = (app ? app.name + ' analytics' : 'App analytics') + ': tappStudio';
        if (all) renderAll(); else clearAppView();
    }

    function renderInternalBar() {
        var n = internal.ids().length;
        $('an-internal-note-bar').textContent = n ? 'Leaving out ' + n + ' internal ' + (n === 1 ? 'ID' : 'IDs') : '';
    }

    function changed() {
        saveSettings();
        renderInternalBar();
        resetData();
        setError('');
        applyView();
        load('main');
    }

    function buildAppTabs() {
        var tabs = [{ id: 'all', name: 'All apps', color: 'var(--muted)' }].concat(APPS);
        $('an-apps').innerHTML = tabs.map(function (a) {
            return '<button type="button" role="tab" class="an-app-btn" data-app="' + a.id + '" style="--c:' + a.color +
                '"><span class="dot" aria-hidden="true"></span>' + esc(a.name) + '</button>';
        }).join('');
    }

    function bindControls() {
        $('an-apps').addEventListener('click', function (e) {
            var b = e.target.closest('.an-app-btn');
            if (!b || b.dataset.app === state.app) return;
            state.app = b.dataset.app;
            changed();
        });
        $('an-range').addEventListener('click', function (e) {
            var b = e.target.closest('button');
            if (!b || b.dataset.v === state.range) return;
            state.range = b.dataset.v;
            changed();
        });
        $('an-os').addEventListener('click', function (e) {
            var b = e.target.closest('button');
            if (!b || b.dataset.v === state.os) return;
            state.os = b.dataset.v;
            changed();
        });
        $('an-compare').addEventListener('change', function () {
            state.compare = this.checked;
            saveSettings();
            document.querySelectorAll('[data-range-label]').forEach(function (el) { el.textContent = rangeLabel(); });
            if (state.app === 'all') renderAll();
            else { renderSummaryParts(); if (data.top) renderEventParts(); }
        });
        $('an-refresh').addEventListener('click', function () { setError(''); load('main', true); });
        $('an-all-table').addEventListener('click', function (e) {
            var tr = e.target.closest('tr[data-app]');
            if (!tr) return;
            state.app = tr.dataset.app;
            changed();
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        $('an-all-table').addEventListener('keydown', function (e) {
            if (e.key !== 'Enter') return;
            var tr = e.target.closest('tr[data-app]');
            if (tr) { state.app = tr.dataset.app; changed(); }
        });
        $('an-events-search').addEventListener('input', renderTopEvents);
        $('an-releases-more').addEventListener('click', function () { showAllReleases = !showAllReleases; renderReleases(); });

        // Key settings
        $('an-settings').addEventListener('click', function () {
            var w = keyStore.where();
            $('an-settings-where').textContent = w === 'device'
                ? 'Your key is saved on this device (this browser\'s local storage). It is not in the website\'s code.'
                : 'Your key is kept for this tab only and is gone when you close it.';
            renderInternalList();
            $('an-find-results').innerHTML = '';
            $('an-settings-dialog').showModal();
        });
        $('an-settings-dialog').addEventListener('close', function () {
            if (internalDirty) { internalDirty = false; changed(); }
        });
        $('an-internal-form').addEventListener('submit', function (e) {
            e.preventDefault();
            if (internal.add($('an-internal-id').value, $('an-internal-note').value)) {
                internalDirty = true;
                $('an-internal-id').value = '';
                $('an-internal-note').value = '';
                renderInternalList();
            }
        });
        $('an-internal-list').addEventListener('click', function (e) {
            var b = e.target.closest('button[data-remove]');
            if (!b) return;
            internal.remove(b.dataset.remove);
            internalDirty = true;
            renderInternalList();
        });
        $('an-find-app').innerHTML = APPS.map(function (a) { return '<option value="' + a.id + '">' + esc(a.name) + '</option>'; }).join('');
        $('an-find-btn').addEventListener('click', findDevices);
        $('an-progress-table').addEventListener('click', function (e) {
            var b = e.target.closest('button[data-internal]');
            if (!b || b.disabled) return;
            if (internal.add(b.dataset.internal, curApp().name + ' player marked from Outlets reached')) changed();
        });
        $('an-find-results').addEventListener('click', function (e) {
            var b = e.target.closest('button[data-mark]');
            if (!b) return;
            if (internal.add(b.dataset.mark, b.dataset.note)) {
                internalDirty = true;
                renderInternalList();
                b.closest('.an-device').classList.add('is-internal');
                b.replaceWith(document.createTextNode('Internal'));
            }
        });
        $('an-settings-close').addEventListener('click', function () { $('an-settings-dialog').close(); });
        $('an-forget').addEventListener('click', function () {
            keyStore.forget();
            cache.clear();
            $('an-settings-dialog').close();
            showConnect('Key removed from this device.');
        });

        // AI prompt
        $('an-prompt-open').addEventListener('click', function () {
            refreshPrompt();
            $('an-prompt-status').textContent = '';
            $('an-prompt-dialog').showModal();
        });
        $('an-prompt-close').addEventListener('click', function () { $('an-prompt-dialog').close(); });
        $('an-prompt-goal').addEventListener('change', refreshPrompt);
        $('an-prompt-extra').addEventListener('input', refreshPrompt);
        $('an-prompt-copy').addEventListener('click', function () {
            var text = $('an-prompt-text').value;
            var ok = function () { $('an-prompt-status').textContent = 'Copied.'; };
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(ok, function () { $('an-prompt-text').select(); document.execCommand('copy'); ok(); });
            } else { $('an-prompt-text').select(); document.execCommand('copy'); ok(); }
        });
        $('an-prompt-download').addEventListener('click', function () {
            var blob = new Blob([$('an-prompt-text').value], { type: 'text/markdown' });
            var a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'analytics-' + state.app + '-' + state.range + '.md';
            a.click();
            setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
        });
        [$('an-prompt-dialog'), $('an-settings-dialog')].forEach(function (dlg) {
            dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
        });
    }

    var internalDirty = false;

    function renderInternalList() {
        var l = internal.list();
        $('an-internal-list').innerHTML = l.length ? l.map(function (x) {
            return '<li><span><code>' + esc(x.id) + '</code>' + (x.note ? '<span class="note">' + esc(x.note) + '</span>' : '') +
                '</span><button type="button" class="an-link-btn" data-remove="' + esc(x.id) + '">Remove</button></li>';
        }).join('') : '<li class="an-empty">No one marked internal yet.</li>';
    }

    function findDevices() {
        var app = appById($('an-find-app').value) || APPS[0];
        var box = $('an-find-results');
        box.innerHTML = '<p class="an-loading">Looking…</p>';
        // Searches without the internal filter so already-marked devices show too.
        run(app.project, Q.devices(app, {}), 0).then(function (rows) {
            if (!rows.length) { box.innerHTML = '<p class="an-empty">No devices in the last 2 hours.</p>'; return; }
            box.innerHTML = rows.map(function (r) {
                var meta = [clean(r.model), clean(r.os), clean(r.version) && 'v' + r.version, clean(r.country)].filter(Boolean).join(' · ');
                var marked = internal.has(r.distinct_id) || internal.has(r.person);
                var note = app.name + (clean(r.model) ? ' · ' + r.model : '');
                return '<div class="an-device' + (marked ? ' is-internal' : '') + '"><span><code>' + esc(r.distinct_id) + '</code><span class="meta">' +
                    esc(meta) + ' · last: ' + esc(r.last_event) + ' ' + ago(r.last_seen) + ' · ' + fmt(r.events) + ' events</span></span>' +
                    (marked ? 'Internal' : '<button type="button" class="an-link-btn" data-mark="' + esc(r.distinct_id) + '" data-note="' +
                        esc(note) + '">Mark internal</button>') + '</div>';
            }).join('');
        }, function (err) {
            box.innerHTML = '<p class="an-error">' + esc(err.message || 'Could not load devices.') + '</p>';
        });
    }

    function refreshPrompt() {
        $('an-prompt-text').value = P.build({
            state: state,
            rangeLabel: rangeLabel(),
            apps: APPS,
            app: curApp(),
            data: data,
            releases: releaseList(),
            goal: $('an-prompt-goal').value,
            extra: $('an-prompt-extra').value,
            internalCount: internal.ids().length
        });
    }

    // ------------------------------------------------------------------
    // Connect flow
    // ------------------------------------------------------------------
    function showConnect(msg) {
        stopTimers();
        $('an-connect').hidden = false;
        $('an-dash').hidden = true;
        $('an-connect-status').textContent = msg || '';
        $('an-connect-status').classList.toggle('is-error', /rejected/i.test(msg || ''));
    }

    function showDash() {
        $('an-connect').hidden = true;
        $('an-dash').hidden = false;
        $('an-key').value = '';
        changed();
        startTimers();
    }

    function bindConnect() {
        $('an-connect-form').addEventListener('submit', function (e) {
            e.preventDefault();
            var key = $('an-key').value.trim();
            var status = $('an-connect-status');
            status.classList.remove('is-error');
            if (!key) return;
            if (/^phc_/.test(key)) {
                status.textContent = 'That is a project key (phc_), used by the apps to send events. I need a personal API key (phx_).';
                status.classList.add('is-error');
                return;
            }
            status.textContent = 'Checking with PostHog…';
            $('an-connect-btn').disabled = true;
            postQuery(APPS[0].project, 'SELECT 1', key).then(function () {
                keyStore.set(key, $('an-remember').checked);
                status.textContent = '';
                showDash();
            }, function (err) {
                status.classList.add('is-error');
                status.textContent = err.badKey ? 'PostHog rejected this key. Check you copied all of it.'
                    : err.status === 403 ? 'The key works but lacks "Query: Read" or access to the TappStudio projects.'
                        : (err.message || 'Could not check the key.');
            }).then(function () { $('an-connect-btn').disabled = false; });
        });
    }

    // ------------------------------------------------------------------
    // Refresh timers (paused while the tab is hidden)
    // ------------------------------------------------------------------
    var timers = [];
    function startTimers() {
        stopTimers();
        timers.push(setInterval(function () { if (!document.hidden) load('live'); }, 60e3));
        timers.push(setInterval(function () { if (!document.hidden) load('main'); }, 300e3));
    }
    function stopTimers() { timers.forEach(clearInterval); timers = []; }
    document.addEventListener('visibilitychange', function () {
        if (!document.hidden && !$('an-dash').hidden) load('main');
    });

    // ------------------------------------------------------------------
    // Start
    // ------------------------------------------------------------------
    buildAppTabs();
    bindControls();
    bindConnect();
    bindChartHover();
    if (keyStore.get()) showDash(); else showConnect();
})();
