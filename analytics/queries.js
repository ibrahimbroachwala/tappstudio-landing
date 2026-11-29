/*
 * Analytics dashboard: HogQL query builders. Pure functions, no DOM, no
 * network. Each returns a SQL string for PostHog's /api/projects/:id/query/.
 * Every events query is bounded by timestamp and counts people with
 * uniq(person_id). Filters: { range: 'today' | 7 | 14 | 30 | 90, os: '' | 'iOS' | 'Android' }.
 */
(function (root) {
    // Event lists that summary() counts (events and unique people, now and before).
    var METRIC_KEYS = ['install', 'open', 'signup', 'paywall', 'paywallClose', 'purchaseStart', 'purchaseDone',
        'purchaseCancel', 'purchaseFail', 'restore', 'errors', 'friction', 'rage'];

    // Internal events that only add noise to the top events table and the live feed.
    var NOISE = ['$set', '$identify', '$groupidentify', '$feature_flag_called', 'Application Backgrounded',
        '$create_alias'];

    function q(s) {
        return "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
    }

    function list(events) {
        return '(' + events.map(q).join(', ') + ')';
    }

    // People marked internal (distinct ids or person ids). Also drops every
    // other distinct id PostHog merged into the same person.
    function internalFilter(f) {
        var ids = (f && f.exclude || []).filter(Boolean);
        if (!ids.length) return '';
        var l = list(ids);
        return ' AND NOT (distinct_id IN ' + l + ' OR toString(person_id) IN ' + l +
            ' OR person_id IN (SELECT person_id FROM person_distinct_ids WHERE distinct_id IN ' + l + '))';
    }

    // Platform filter plus internal people: appended to every events WHERE.
    function osFilter(f) {
        // RevenueCat's server-side rc_* events carry `platform` instead of `$os`.
        var os = f && (f.os === 'iOS' || f.os === 'Android') ?
            ' AND ifNull(properties.$os, properties.platform) = ' + q(f.os) : '';
        return os + internalFilter(f);
    }

    // Current window [curStart, now) and the same-length window just before it
    // [prevStart, prevEnd). Day ranges are calendar days in UTC, today included.
    function windows(f) {
        if (f.range === 'today') {
            return {
                curStart: 'toStartOfDay(now())',
                prevStart: '(toStartOfDay(now()) - INTERVAL 1 DAY)',
                prevEnd: '(now() - INTERVAL 1 DAY)',
                bucket: 'toStartOfHour(timestamp)',
                days: 1
            };
        }
        var n = Math.max(1, parseInt(f.range, 10) || 7);
        return {
            curStart: '(toStartOfDay(now()) - INTERVAL ' + (n - 1) + ' DAY)',
            prevStart: '(toStartOfDay(now()) - INTERVAL ' + (2 * n - 1) + ' DAY)',
            prevEnd: '(now() - INTERVAL ' + n + ' DAY)',
            bucket: 'toDate(timestamp)',
            days: n
        };
    }

    var RC = "startsWith(event, 'rc_')";
    var REV = 'toFloat(properties.revenue)';

    // Revenue in the period split by product and store (RevenueCat events only).
    function revenue(app, f) {
        var w = windows(f);
        return 'SELECT properties.product_id AS product, properties.store AS store,\n' +
            '  countIf(' + REV + ' > 0) AS sales, uniqIf(person_id, ' + REV + ' > 0) AS payers,\n' +
            '  round(sum(' + REV + '), 2) AS revenue, countIf(' + REV + ' < 0) AS refunds\n' +
            'FROM events\nWHERE ' + RC + ' AND timestamp >= ' + w.curStart + osFilter(f) +
            '\nGROUP BY product, store\nHAVING sales > 0 OR refunds > 0\nORDER BY revenue DESC\nLIMIT 20';
    }

    // When RevenueCat last sent anything, so the page can say whether the integration is on.
    function revenueSeen(app, f) {
        return 'SELECT max(timestamp) AS last_seen, count() AS events\nFROM events\nWHERE ' + RC +
            ' AND timestamp >= now() - INTERVAL 180 DAY' + internalFilter(f || {});
    }

    // Game progress (Kadak outlets): each player's highest level ever, all time, not the selected period.
    function progressBase(app, f, extra) {
        var p = app.progress;
        return 'SELECT person_id, distinct_id, timestamp, event, toIntOrNull(toString(properties.' + p.prop + ')) + ' +
            (p.offset || 0) + ' AS lvl' + (extra || '') + '\nFROM events\nWHERE event IN ' + list(p.events) +
            ' AND timestamp >= now() - INTERVAL 365 DAY' + osFilter(f);
    }

    // Players by the highest level they reached, with how many of them played in the last 7 days.
    function progress(app, f) {
        if (!app.progress) return null;
        return 'SELECT reached, count() AS players, countIf(last_seen >= now() - INTERVAL 7 DAY) AS active_7d\nFROM (\n' +
            'SELECT person_id, max(lvl) AS reached, max(timestamp) AS last_seen FROM (' + progressBase(app, f) + ')\n' +
            'GROUP BY person_id)\nWHERE reached IS NOT NULL\nGROUP BY reached\nORDER BY reached';
    }

    // The players furthest along.
    function progressTop(app, f, limit) {
        if (!app.progress) return null;
        return 'SELECT person_id, argMax(distinct_id, timestamp) AS id, max(lvl) AS reached,\n' +
            '  maxIf(timestamp, event = ' + q(app.progress.stepEvent) + ') AS last_step_at, min(timestamp) AS first_seen,\n' +
            '  max(timestamp) AS last_seen, uniq(toDate(timestamp)) AS days, countIf(event = \'session_start\') AS sessions,\n' +
            '  argMax(os, timestamp) AS os, argMax(ver, timestamp) AS version, argMax(cc, timestamp) AS country\nFROM (' +
            progressBase(app, f, ', properties.$os AS os, properties.$app_version AS ver, properties.$geoip_country_code AS cc') +
            ')\nGROUP BY person_id\nHAVING reached IS NOT NULL\nORDER BY reached DESC, last_seen DESC\nLIMIT ' + (limit || 25);
    }

    // PostHog error tracking: the issues hit by the most people in the period,
    // joined to the issue list for its status (active, resolved...) and first-seen date.
    function errorIssues(app, f, limit) {
        var w = windows(f);
        return 'SELECT e.issue AS issue, i.name AS name, i.status AS status, i.created_at AS created_at, e.type AS type,\n' +
            '  e.msg AS msg, e.n AS n, e.people AS people, e.last_at AS last_at, e.last_ver AS last_ver\nFROM (\n' +
            '  SELECT properties.$exception_issue_id AS issue, count() AS n, uniq(person_id) AS people, max(timestamp) AS last_at,\n' +
            '    argMax(properties.$app_version, timestamp) AS last_ver,\n' +
            '    argMax(JSONExtractString(toString(properties.$exception_types), 1), timestamp) AS type,\n' +
            '    substring(argMax(JSONExtractString(toString(properties.$exception_values), 1), timestamp), 1, 240) AS msg\n' +
            "  FROM events\n  WHERE event = '$exception' AND timestamp >= " + w.curStart + osFilter(f) + '\n' +
            '  GROUP BY issue\n) AS e\nLEFT JOIN (SELECT toString(id) AS sid, name, status, created_at FROM system.error_tracking_issues) AS i\n' +
            '  ON e.issue = i.sid\nORDER BY e.people DESC, e.n DESC\nLIMIT ' + (limit || 15);
    }

    function has(events) {
        return Array.isArray(events) && events.length > 0;
    }

    // Headline numbers for the period and the one before it, one scan.
    function summary(app, f) {
        var w = windows(f);
        var cur = 'timestamp >= ' + w.curStart;
        var prev = 'timestamp < ' + w.prevEnd;
        var cols = [
            'uniqIf(person_id, ' + cur + ') AS users',
            'uniqIf(person_id, ' + prev + ') AS users_prev',
            'uniqIf(person_id, ' + cur + ' AND person.created_at >= ' + w.curStart + ') AS new_users',
            'uniqIf(person_id, ' + prev + ' AND person.created_at >= ' + w.prevStart + ' AND person.created_at < ' +
            w.prevEnd + ') AS new_users_prev',
            'countIf(' + cur + ') AS events',
            'countIf(' + prev + ') AS events_prev'
        ];
        // RevenueCat sends its own rc_* events with `revenue` in USD (negative for refunds).
        ['cur', 'prev'].forEach(function (k) {
            var t = (k === 'cur' ? cur : prev) + ' AND ' + RC;
            var s = k === 'cur' ? '' : '_prev';
            // sum(if()) short-circuits: only rc_* rows have their JSON parsed (sumIf would parse every row).
            cols.push('round(sum(if(' + t + ', ' + REV + ', 0)), 2) AS revenue' + s);
            cols.push('countIf(' + t + ' AND ' + REV + ' > 0) AS sales' + s);
            cols.push('uniqIf(person_id, ' + t + ' AND ' + REV + ' > 0) AS payers' + s);
            cols.push('countIf(' + t + ' AND (' + REV + ' < 0 OR (event = \'rc_cancellation_event\' AND ' +
                'properties.cancel_reason = \'CUSTOMER_SUPPORT\'))) AS refunds' + s);
            cols.push('countIf(' + t + ' AND event = \'rc_initial_purchase_event\' AND ' +
                'properties.period_type = \'TRIAL\') AS trials' + s);
        });
        METRIC_KEYS.forEach(function (key) {
            var evs = app.events[key];
            if (!has(evs)) return;
            var inList = 'event IN ' + list(evs);
            cols.push('countIf(' + cur + ' AND ' + inList + ') AS c_' + key);
            cols.push('countIf(' + prev + ' AND ' + inList + ') AS c_' + key + '_prev');
            cols.push('uniqIf(person_id, ' + cur + ' AND ' + inList + ') AS u_' + key);
            cols.push('uniqIf(person_id, ' + prev + ' AND ' + inList + ') AS u_' + key + '_prev');
        });
        return 'SELECT ' + cols.join(',\n  ') +
            '\nFROM events\nWHERE timestamp >= ' + w.prevStart +
            ' AND (timestamp >= ' + w.curStart + ' OR timestamp < ' + w.prevEnd + ')' + osFilter(f);
    }

    // Per day (per hour for Today): active people, new people, events, paywall views, purchases.
    function series(app, f) {
        var w = windows(f);
        var cols = [
            w.bucket + ' AS bucket',
            'uniq(person_id) AS users',
            'uniqIf(person_id, person.created_at >= toStartOfDay(timestamp)) AS new_users',
            'count() AS events'
        ];
        cols.push(has(app.events.paywall) ? 'uniqIf(person_id, event IN ' + list(app.events.paywall) + ') AS paywall' : '0 AS paywall');
        cols.push(has(app.events.purchaseDone) ? 'countIf(event IN ' + list(app.events.purchaseDone) + ') AS purchases' : '0 AS purchases');
        cols.push('round(sum(if(' + RC + ', ' + REV + ', 0)), 2) AS revenue');
        return 'SELECT ' + cols.join(', ') + '\nFROM events\nWHERE timestamp >= ' + w.curStart + osFilter(f) +
            '\nGROUP BY bucket\nORDER BY bucket';
    }

    // Every event in the period with people, plus the count in the period before.
    function topEvents(app, f) {
        var w = windows(f);
        return 'SELECT event,\n  countIf(timestamp >= ' + w.curStart + ') AS n,\n  uniqIf(person_id, timestamp >= ' + w.curStart +
            ') AS users,\n  countIf(timestamp < ' + w.prevEnd + ') AS n_prev,\n  uniqIf(person_id, timestamp < ' + w.prevEnd +
            ') AS users_prev\nFROM events\nWHERE timestamp >= ' + w.prevStart + ' AND (timestamp >= ' + w.curStart +
            ' OR timestamp < ' + w.prevEnd + ') AND event NOT IN ' + list(NOISE) + osFilter(f) +
            '\nGROUP BY event\nORDER BY n DESC\nLIMIT 250';
    }

    // Of the people first seen in this period, how many did each activation step.
    function activation(app, f) {
        var steps = app.events.onboarding || [];
        if (!steps.length) return null;
        var w = windows(f);
        var cols = ['uniq(person_id) AS cohort'];
        steps.forEach(function (ev, i) {
            cols.push('uniqIf(person_id, event = ' + q(ev) + ') AS s' + i);
        });
        if (has(app.events.paywall)) cols.push('uniqIf(person_id, event IN ' + list(app.events.paywall) + ') AS paywall');
        if (has(app.events.purchaseDone)) cols.push('uniqIf(person_id, event IN ' + list(app.events.purchaseDone) + ') AS purchased');
        return 'SELECT ' + cols.join(', ') + '\nFROM events\nWHERE timestamp >= ' + w.curStart +
            ' AND person.created_at >= ' + w.curStart + osFilter(f);
    }

    // Weekly cohorts of new people (last 8 full weeks + this one). Rolling
    // retention: share seen again N or more days after they were first seen,
    // counted only for people old enough to have had the chance.
    function retention(app, f) {
        var start = '(toStartOfWeek(now(), 1) - INTERVAL 8 WEEK)';
        return 'SELECT cohort,\n  count() AS size,\n' +
            '  countIf(first_seen <= now() - INTERVAL 1 DAY) AS e1, countIf(span >= 1 AND first_seen <= now() - INTERVAL 1 DAY) AS d1,\n' +
            '  countIf(first_seen <= now() - INTERVAL 7 DAY) AS e7, countIf(span >= 7 AND first_seen <= now() - INTERVAL 7 DAY) AS d7,\n' +
            '  countIf(first_seen <= now() - INTERVAL 30 DAY) AS e30, countIf(span >= 30 AND first_seen <= now() - INTERVAL 30 DAY) AS d30\n' +
            'FROM (\n  SELECT person_id, min(person.created_at) AS first_seen,\n    toStartOfWeek(min(person.created_at), 1) AS cohort,\n' +
            '    max(floor(dateDiff(\'second\', person.created_at, timestamp) / 86400)) AS span\n' +
            '  FROM events\n  WHERE timestamp >= ' + start + ' AND person.created_at >= ' + start + osFilter(f) +
            '\n  GROUP BY person_id\n)\nGROUP BY cohort\nORDER BY cohort';
    }

    // OS, app version and country of people active in the period, one scan.
    function audience(app, f) {
        var w = windows(f);
        return 'SELECT dim, val, uniq(pid) AS users FROM (\n  SELECT person_id AS pid, arrayJoin([\n' +
            "    ['os', toString(properties.$os)],\n" +
            "    ['version', concat(toString(properties.$os), ' ', toString(properties.$app_version))],\n" +
            "    ['country', toString(properties.$geoip_country_code)]\n  ]) AS kv, kv[1] AS dim, kv[2] AS val\n" +
            '  FROM events\n  WHERE timestamp >= ' + w.curStart + osFilter(f) + '\n)\nGROUP BY dim, val\nORDER BY users DESC\nLIMIT 120';
    }

    // Fixed windows, independent of the range filter: average daily people
    // over the last 30 full days, people in the last 7 and 30 days.
    function stickiness(app, f) {
        var o = osFilter(f);
        return 'SELECT\n  (SELECT avg(u) FROM (SELECT toDate(timestamp) AS d, uniq(person_id) AS u FROM events ' +
            'WHERE timestamp >= toStartOfDay(now()) - INTERVAL 30 DAY AND timestamp < toStartOfDay(now())' + o +
            ' GROUP BY d)) AS avg_dau,\n  (SELECT uniq(person_id) FROM events WHERE timestamp >= now() - INTERVAL 7 DAY' + o +
            ') AS wau,\n  (SELECT uniq(person_id) FROM events WHERE timestamp >= now() - INTERVAL 30 DAY' + o + ') AS mau';
    }

    function live(app, f) {
        return 'SELECT uniqIf(person_id, timestamp >= now() - INTERVAL 30 MINUTE) AS users_30m,\n' +
            '  uniqIf(person_id, timestamp >= now() - INTERVAL 5 MINUTE) AS users_5m,\n' +
            '  countIf(timestamp >= now() - INTERVAL 5 MINUTE) AS events_5m,\n  count() AS events_30m\n' +
            'FROM events\nWHERE timestamp >= now() - INTERVAL 30 MINUTE' + osFilter(f);
    }

    // Latest events, with no person or device identifiers.
    function recent(app, f) {
        return 'SELECT event, timestamp, toString(properties.$os) AS os, toString(properties.$app_version) AS version,\n' +
            '  toString(properties.$geoip_country_code) AS country\nFROM events\n' +
            'WHERE timestamp >= now() - INTERVAL 1 DAY AND event NOT IN ' + list(NOISE) + osFilter(f) +
            '\nORDER BY timestamp DESC\nLIMIT 15';
    }

    // Most recent devices (for "Find my id" when marking myself internal).
    // Shown only in this private page, never sent anywhere but PostHog.
    function devices(app, f) {
        return 'SELECT distinct_id, toString(person_id) AS person, max(timestamp) AS last_seen, argMax(event, timestamp) AS last_event,\n' +
            '  argMax(toString(properties.$os), timestamp) AS os, argMax(toString(properties.$app_version), timestamp) AS version,\n' +
            '  argMax(toString(properties.$geoip_country_code), timestamp) AS country, argMax(toString(properties.$device_model), timestamp) AS model,\n' +
            '  count() AS events\nFROM events\nWHERE timestamp >= now() - INTERVAL 2 HOUR AND event NOT IN ' + list(NOISE) + internalFilter(f) +
            '\nGROUP BY distinct_id, person\nORDER BY last_seen DESC\nLIMIT 8';
    }

    // Release history from real traffic: the first day each app version was
    // used by at least `minUsers` people on each store (skips my own testing).
    function releases(app, f, minUsers) {
        var min = Math.max(1, parseInt(minUsers, 10) || 3);
        var os = f && (f.os === 'iOS' || f.os === 'Android') ? list([f.os]) : "('iOS', 'Android')";
        return 'SELECT ver, os, minIf(d, u >= ' + min + ') AS released, min(d) AS first_seen, max(d) AS last_seen,\n' +
            '  max(u) AS peak_daily_users, sumIf(u, d = today() - 1) AS users_yesterday\n' +
            'FROM (\n  SELECT toString(properties.$app_version) AS ver, toString(properties.$os) AS os, toDate(timestamp) AS d,\n' +
            '    uniq(person_id) AS u\n  FROM events\n  WHERE timestamp >= now() - INTERVAL 365 DAY AND properties.$os IN ' + os +
            ' AND properties.$app_version IS NOT NULL' + internalFilter(f) + '\n  GROUP BY ver, os, d\n)\nGROUP BY ver, os\nORDER BY first_seen DESC, ver DESC\nLIMIT 200';
    }

    var api = {
        METRIC_KEYS: METRIC_KEYS,
        NOISE: NOISE,
        windows: windows,
        summary: summary,
        revenue: revenue,
        progress: progress,
        progressTop: progressTop,
        errorIssues: errorIssues,
        revenueSeen: revenueSeen,
        series: series,
        topEvents: topEvents,
        activation: activation,
        retention: retention,
        audience: audience,
        stickiness: stickiness,
        live: live,
        recent: recent,
        releases: releases,
        devices: devices,
        internalFilter: internalFilter
    };
    root.AnalyticsQueries = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
