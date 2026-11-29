/*
 * Analytics dashboard: builds the "Copy AI prompt" text from what is on
 * screen. Totals only: no person ids, no key. Global AnalyticsPrompt.
 */
(function (root) {
    var GOALS = {
        report: 'Write my weekly report for this app: what changed, what is going well, what is getting worse, and the 3 things I should do next. Keep it short and lead with the most important change.',
        paywall: 'Diagnose why paywall-to-purchase conversion is where it is. Look at how many people reach the paywall, how often they see it, where they drop (closed, cancelled at the store sheet, failed), and platform or release differences. Suggest specific paywall, pricing and placement experiments, ranked by expected impact.',
        retention: 'Diagnose retention. Compare day 1, 7 and 30 across weekly groups, link changes to releases where the dates line up, and use the activation steps to say where new people fall off. Suggest what to change in the first session and first week.',
        onboarding: 'Find the biggest drop-off in the activation steps for new people and explain likely causes. Suggest concrete onboarding changes and what event I should add to measure each one.',
        releases: 'Review the recent releases: for each version since the start of this period, say whether active people, new people, errors, paywall views or purchases moved after it went live on each store. Flag any version that looks like it hurt something.',
        next: 'Based on these numbers, what should I build or fix next? Rank up to 5 ideas by impact on retention and revenue, and say which number each one should move.',
        free: ''
    };

    function n(v) {
        var x = Number(v);
        return isFinite(x) ? x : 0;
    }

    function f(v) {
        return Math.round(n(v)).toLocaleString('en-US');
    }

    function p(a, b) {
        return n(b) > 0 ? (100 * n(a) / n(b)).toFixed(1) + '%' : 'n/a';
    }

    function change(cur, prev) {
        cur = n(cur); prev = n(prev);
        if (prev === 0) return cur === 0 ? '0%' : 'new';
        var d = 100 * (cur - prev) / prev;
        return (d > 0 ? '+' : '') + d.toFixed(0) + '%';
    }

    function usd(v) { return '$' + n(v).toFixed(2); }
    function rcOn(seen) { return !!(seen && n(seen.events) > 0); }

    function clean(v) {
        return v === null || v === undefined || v === '' || v === '(null)' ? '' : String(v);
    }

    function table(head, rows) {
        if (!rows.length) return '(no data)\n';
        var out = '| ' + head.join(' | ') + ' |\n|' + head.map(function () { return '---'; }).join('|') + '|\n';
        rows.forEach(function (r) { out += '| ' + r.join(' | ') + ' |\n'; });
        return out;
    }

    function topMap(data) {
        var m = {};
        (data.top || []).forEach(function (r) { m[r.event] = r; });
        return m;
    }

    function eventRows(events, m, users, compare) {
        var seen = {};
        return (events || []).filter(function (e) { if (seen[e]) return false; seen[e] = 1; return true; }).map(function (ev) {
            var r = m[ev] || {};
            var row = [ev, f(r.n), f(r.users), p(r.users, users)];
            if (compare) row.push(f(r.n_prev), change(r.n, r.n_prev));
            return row;
        });
    }

    function scope(o) {
        var s = o.state;
        var lines = [
            '- Period: ' + o.rangeLabel,
            '- Platform: ' + (s.os || 'iOS and Android'),
            '- Times are UTC. "People" means unique PostHog persons. Counts are events.',
            '- Internal and test people left out: ' + (o.internalCount ? o.internalCount + ' IDs (me and testers)' : 'none marked')
        ];
        return lines.join('\n') + '\n';
    }

    function ask(o) {
        var goal = GOALS[o.goal] || '';
        var extra = String(o.extra || '').trim();
        var text = '\n## What I want\n\n' + (goal || extra || 'Tell me the most important things these numbers say and what I should do about them.') + '\n';
        if (goal && extra) text += '\nAlso: ' + extra + '\n';
        text += '\nRules: use only the numbers above and say which ones you used. Call out when a group is too small to conclude anything ' +
            '(under about 30 people). Point out missing or confusing tracking. Be direct and specific, no generic advice.\n';
        return text;
    }

    function buildAll(o) {
        var compare = o.state.compare;
        var head = ['App', 'Active people', 'New people', 'Events', 'Saw paywall', 'Purchases'];
        if (compare) head = ['App', 'Active people (change)', 'New people (change)', 'Events (change)', 'Saw paywall (change)', 'Purchases (change)'];
        head.push(compare ? 'Revenue USD (change)' : 'Revenue USD', 'Live, last 30 min', 'Latest versions');
        var rows = o.apps.map(function (app) {
            var d = (o.data.all || {})[app.id] || {};
            var s = d.summary || {};
            function c(k) {
                if (s[k] === undefined) return 'n/a';
                return f(s[k]) + (compare ? ' (' + change(s[k], s[k + '_prev']) + ')' : '');
            }
            var latest = {};
            (d.releases || []).forEach(function (r) {
                if (!clean(r.released)) return;
                if (!latest[r.os] || cmp(r.ver, latest[r.os].ver) > 0) latest[r.os] = r;
            });
            var vers = Object.keys(latest).map(function (os) { return os + ' ' + latest[os].ver + ' (' + latest[os].released + ')'; }).join(', ');
            var rev = !rcOn(d.rcSeen) && !n(s.revenue) ? 'no RevenueCat data yet' :
                usd(s.revenue) + (compare ? ' (' + change(s.revenue, s.revenue_prev) + ')' : '');
            return [app.name, c('users'), c('new_users'), c('events'), c('u_paywall'), c('c_purchaseDone'), rev,
                f(d.live && d.live.users_30m), vers || 'n/a'];
        });
        var text = 'You are a mobile app growth analyst. These are PostHog numbers for all the apps I make as an independent developer.\n\n';
        text += '## Apps\n\n' + o.apps.map(function (a) { return '- **' + a.name + '**: ' + a.about; }).join('\n') + '\n\n';
        text += '## Scope\n\n' + scope(o) + '\n';
        text += '## Numbers by app\n\n' + table(head, rows);
        text += '\n"Saw paywall" is people; "Purchases" is purchase events (the app\'s own). Revenue is from RevenueCat in USD, before store fees, refunds negative. Changes compare with the same-length period just before.\n';
        return text + ask(o);
    }

    function cmp(a, b) {
        var pa = String(a).split('.'), pb = String(b).split('.');
        for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
            var x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
            if (x !== y) return x - y;
        }
        return 0;
    }

    function build(o) {
        if (!o.app) return buildAll(o);
        var app = o.app, data = o.data || {}, compare = o.state.compare;
        var s = (data.summary || [])[0] || {};
        var st = (data.stickiness || [])[0] || {};
        var users = n(s.users);
        var m = topMap(data);
        var text = 'You are a mobile app growth analyst. These are PostHog numbers for **' + app.name +
            '**, an app I make as an independent developer. ' + app.about + '\n\n';
        text += '## Scope\n\n' + scope(o) + '\n';

        // Headline
        var kpi = [];
        function k(label, cur, prev) {
            if (cur === undefined) return;
            var r = [label, f(cur)];
            if (compare) r.push(prev === undefined ? 'n/a' : f(prev), prev === undefined ? 'n/a' : change(cur, prev));
            kpi.push(r);
        }
        k('Active people', s.users, s.users_prev);
        k('New people (first seen in period)', s.new_users, s.new_users_prev);
        k('Installs', s.c_install, s.c_install_prev);
        k('App opens / sessions', s.c_open, s.c_open_prev);
        k('Events', s.events, s.events_prev);
        k('People who saw the paywall', s.u_paywall, s.u_paywall_prev);
        k('Paywall views', s.c_paywall, s.c_paywall_prev);
        k('People who tapped buy', s.u_purchaseStart, s.u_purchaseStart_prev);
        k('Purchases', s.c_purchaseDone, s.c_purchaseDone_prev);
        k('Purchases cancelled at store sheet', s.c_purchaseCancel, s.c_purchaseCancel_prev);
        k('Failed purchases', s.c_purchaseFail, s.c_purchaseFail_prev);
        k('Restores', s.c_restore, s.c_restore_prev);
        k('Sign-ins / login attempts (people)', s.u_signup, s.u_signup_prev);
        k('People who hit an error', s.u_errors, s.u_errors_prev);
        k('People who got stuck (friction events)', s.u_friction, s.u_friction_prev);
        k('Rage taps', s.c_rage, s.c_rage_prev);
        var revOn = rcOn((data.rcSeen || [])[0]) || n(s.revenue) !== 0;
        if (revOn) {
            var kr = kpi.length;
            k('Revenue, USD (RevenueCat, before store fees)', s.revenue, s.revenue_prev);
            k('Paying people', s.payers, s.payers_prev);
            k('Sales (RevenueCat transactions)', s.sales, s.sales_prev);
            k('Refunds', s.refunds, s.refunds_prev);
            if (n(s.trials) || n(s.trials_prev)) k('Trials started', s.trials, s.trials_prev);
            if (kpi[kr]) { // show the revenue row as dollars, not a rounded count
                kpi[kr][1] = usd(s.revenue);
                if (compare) kpi[kr][2] = usd(s.revenue_prev);
            }
        }
        text += '## Headline numbers\n\n' + table(compare ? ['Metric', 'This period', 'Period before', 'Change'] : ['Metric', 'This period'], kpi);
        if (st.mau !== undefined) {
            text += '\nLast 30 days, independent of the period: average daily people ' + f(st.avg_dau) + ', weekly ' + f(st.wau) +
                ', monthly ' + f(st.mau) + ', stickiness (DAU/MAU) ' + p(st.avg_dau, st.mau) + '.\n';
        }
        if (revOn) {
            text += 'Revenue per active person (ARPU): ' + usd(users ? n(s.revenue) / users : 0) + '. Revenue per paying person: ' +
                usd(n(s.payers) ? n(s.revenue) / n(s.payers) : 0) + '.\n';
            if (data.revenue && data.revenue.length) {
                text += '\n## Revenue by product\n\n' + table(['Product', 'Store', 'Sales', 'Paying people', 'Revenue USD', 'Refunds'],
                    data.revenue.map(function (r) { return [clean(r.product) || 'unknown', clean(r.store) || '-', f(r.sales), f(r.payers), usd(r.revenue), f(r.refunds)]; })) + '\n';
            }
        } else {
            text += 'Revenue: no RevenueCat events in this PostHog project yet, so there is no revenue data.\n';
        }
        if (s.u_paywall !== undefined && s.u_purchaseDone !== undefined) {
            text += 'Paywall to purchase (people): ' + p(s.u_purchaseDone, s.u_paywall) + '. Paywall views per active person: ' +
                (users ? (n(s.c_paywall) / users).toFixed(2) : 'n/a') + '.\n';
        }

        // Trend
        if (data.series && data.series.length) {
            text += '\n## Trend (' + (o.state.range === 'today' ? 'by hour' : 'by day') + ')\n\n' +
                table(['When', 'Active people', 'New people', 'Events', 'Saw paywall', 'Purchases'].concat(revOn ? ['Revenue USD'] : []), data.series.map(function (r) {
                    return [String(r.bucket).slice(0, o.state.range === 'today' ? 16 : 10), f(r.users), f(r.new_users), f(r.events), f(r.paywall), f(r.purchases)]
                        .concat(revOn ? [usd(r.revenue)] : []);
                }));
        }

        // Activation
        var a = (data.activation || [])[0];
        if (a) {
            var rows = [['New people', f(a.cohort), '100%']];
            (app.events.onboarding || []).forEach(function (ev, i) { rows.push([ev, f(a['s' + i]), p(a['s' + i], a.cohort)]); });
            if (a.paywall !== undefined) rows.push(['saw the paywall', f(a.paywall), p(a.paywall, a.cohort)]);
            if (a.purchased !== undefined) rows.push(['purchased', f(a.purchased), p(a.purchased, a.cohort)]);
            text += '\n## Activation of new people in the period (did each step at least once, any order)\n\n' + table(['Step', 'People', '% of new'], rows);
        }

        // Retention
        if (data.retention && data.retention.length) {
            text += '\n## Retention by week of first visit (rolling: seen again N+ days later; n/a = too recent)\n\n' +
                table(['Week starting', 'New people', 'Day 1', 'Day 7', 'Day 30'], data.retention.map(function (r) {
                    return [String(r.cohort).slice(0, 10), f(r.size), n(r.e1) ? p(r.d1, r.e1) : 'n/a', n(r.e7) ? p(r.d7, r.e7) : 'n/a', n(r.e30) ? p(r.d30, r.e30) : 'n/a'];
                }));
        }

        // Releases
        if (o.releases && o.releases.length) {
            text += '\n## Releases (first day 3+ people used the version on that store)\n\n' +
                table(['Version', 'iOS live', 'Android live', 'iOS people yesterday', 'Android people yesterday'], o.releases.slice(0, 20).map(function (v) {
                    function d(r) { return !r ? '-' : (clean(r.released) ? String(r.released).slice(0, 10) : 'testing only'); }
                    return [v.ver, d(v.ios), d(v.android), v.ios ? f(v.ios.users_yesterday) : '-', v.android ? f(v.android.users_yesterday) : '-'];
                }));
        }

        // Game progress (Kadak outlets), all time.
        if (app.progress && data.progress && data.progress.length) {
            var prog = data.progress.filter(function (r) { return n(r.reached) >= 1; });
            var tot = prog.reduce(function (acc, r) { return acc + n(r.players); }, 0);
            text += '\n## Outlets reached (all time, each player\'s highest outlet; outlet 1 is the start)\n\n' +
                table(['Highest outlet', 'Players who stopped there', '% of players', 'Of them seen in last 7 days'], prog.map(function (r) {
                    return [String(r.reached), f(r.players), p(r.players, tot), f(r.active_7d)];
                }));
            if (data.progressTop && data.progressTop.length) {
                text += '\nFurthest players: ' + data.progressTop.slice(0, 10).map(function (r) {
                    return 'outlet ' + r.reached + ' after ' + r.days + ' days played (' + r.sessions + ' sessions)';
                }).join('; ') + '.\n';
            }
        }

        var evHead = compare ? ['Event', 'Count', 'People', '% of active', 'Count before', 'Change'] : ['Event', 'Count', 'People', '% of active'];
        if (data.top) {
            if ((app.events.core || []).length) text += '\n## Core features\n\n' + table(evHead, eventRows(app.events.core, m, users, compare));
            var health = [].concat(app.events.errors || [], app.events.friction || [], app.events.rage || []);
            if (health.length) text += '\n## Health (errors, friction, rage taps)\n\n' + table(evHead, eventRows(health, m, users, compare));
            if (data.issues && data.issues.length) {
                text += '\n## Top errors (PostHog error tracking)\n\n' + table(['Error', 'Message', 'People', 'Times', 'Last app version', 'Status'],
                    data.issues.slice(0, 10).map(function (r) {
                        return [clean(r.type) || clean(r.name) || 'Error', (clean(r.msg).split('\n')[0] || '').slice(0, 140), f(r.people), f(r.n), clean(r.last_ver) || '-', clean(r.status) || '-'];
                    }));
            }
            if (app.crashTracking === false) text += '\nCrash reporting is not connected to PostHog for this app, so crashes are missing and error numbers undercount.\n';
            if ((app.events.growth || []).length) text += '\n## Growth loops\n\n' + table(evHead, eventRows(app.events.growth, m, users, compare));
            if (app.events.ads) {
                var ads = app.events.ads;
                var adList = [].concat(ads.requested || [], ads.loaded || [], ads.watched || [], ads.failed || [], ads.closedEarly || []);
                text += '\n## Ads\n\n' + table(evHead, eventRows(adList, m, users, compare));
            }
        }

        // Audience
        if (data.audience && data.audience.length) {
            var by = { os: [], version: [], country: [] };
            data.audience.forEach(function (r) { if (by[r.dim]) by[r.dim].push(r); });
            function line(list, limit) {
                return list.slice(0, limit).map(function (r) {
                    return (clean(String(r.val).replace(/\(null\)/g, '').trim()) || 'unknown') + ' ' + p(r.users, users);
                }).join(', ');
            }
            text += '\n## Audience (share of active people)\n\n- Platform: ' + line(by.os, 4) + '\n- App version: ' + line(by.version, 8) +
                '\n- Country: ' + line(by.country, 10) + '\n';
        }

        // All events
        if (data.top && data.top.length) {
            text += '\n## Top events\n\n' + table(evHead, data.top.slice(0, 40).map(function (r) {
                var row = [r.event, f(r.n), f(r.users), p(r.users, users)];
                if (compare) row.push(f(r.n_prev), change(r.n, r.n_prev));
                return row;
            }));
        }

        // Glossary
        var g = app.glossary || {};
        var keys = Object.keys(g);
        if (keys.length) text += '\n## What some events mean\n\n' + keys.map(function (k) { return '- `' + k + '`: ' + g[k]; }).join('\n') + '\n';

        return text + ask(o);
    }

    var api = { build: build, GOALS: GOALS };
    root.AnalyticsPrompt = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
