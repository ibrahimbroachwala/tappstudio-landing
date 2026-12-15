#!/usr/bin/env node
// Writes the PPP data that doesn't depend on exchange rates straight into ppp/index.html, so
// search engines and AI crawlers that don't run JavaScript still see it: the tier table, the
// countries in each tier, the country counts and the build date. app.js redraws the same parts
// in the browser, so this only matters for crawlers and first paint.
//
//   node ppp/build/prerender.js
//
// build_data.py runs it after a full build. Run it by hand after editing countries.json.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PAGE = path.join(ROOT, 'index.html');
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'countries.json'), 'utf8'));
const names = new Intl.DisplayNames(['en'], { type: 'region' });

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const name = (c) => names.of(c.a2) || c.a2;
const niceDate = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB',
    { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const range = (t) => (t.max == null ? '≥ ' + t.min.toFixed(2) : t.min.toFixed(2) + ' to &lt; ' + t.max.toFixed(2));

const I = '                        ';
const tierRows = data.tiers.map((t) =>
    `${I}<tr><td><span class="ppp-tier t${t.id}">${t.id}</span> ${esc(t.name)}</td><td>${range(t)}</td>` +
    `<td>${t.mult.toFixed(2)}×</td><td>${t.count}</td></tr>`).join('\n');

const J = '                ';
const tierLists = data.tiers.map((t) => {
    const list = data.countries.filter((c) => c.tier === t.id).map(name)
        .sort((a, b) => a.localeCompare(b, 'en')).map(esc).join(', ');
    const pct = Math.round((1 - t.mult) * 100);
    const off = pct > 0 ? `, about ${pct}% below tier 1` : '';
    return `${J}<h4><span class="ppp-tier t${t.id}">${t.id}</span> ${esc(t.name)} (${t.mult.toFixed(2)}×${off}, ${t.count} countries)</h4>\n` +
        `${J}<p>${list}.</p>`;
}).join('\n');

const counts = {
    'data-ppp-count': data.countries.length,
    'data-ppp-apple': data.countries.filter((c) => c.apple).length,
    'data-ppp-play': data.countries.filter((c) => c.play).length,
    'data-ppp-built': niceDate(data.built),
};

let html = fs.readFileSync(PAGE, 'utf8');
const region = (key, body, indent) => {
    const re = new RegExp(`(<!-- ppp:${key}:start -->)[\\s\\S]*?(<!-- ppp:${key}:end -->)`);
    if (!re.test(html)) throw new Error(`Missing <!-- ppp:${key}:start/end --> markers in ppp/index.html`);
    html = html.replace(re, `$1\n${body}\n${indent}$2`);
};
region('tiers', tierRows, I);
region('countries', tierLists, J);
for (const [attr, value] of Object.entries(counts)) {
    html = html.replace(new RegExp(`(<span ${attr}>)[^<]*(</span>)`, 'g'), `$1${value}$2`);
}
fs.writeFileSync(PAGE, html);
console.log(`Prerendered ${data.tiers.length} tiers and ${data.countries.length} countries into ppp/index.html`);
