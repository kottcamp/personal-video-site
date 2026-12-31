// HTML for every page. Plain strings, no framework.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function fmtDuration(sec) {
  sec = Math.round(sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
}

const LOCK = '<svg class="lock" viewBox="0 0 24 24" aria-label="Locked" role="img"><path fill="currentColor" d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5Zm-3 8V7a3 3 0 0 1 6 0v3H9Z"/></svg>';

export function layout(env, title, body, { head = '', bare = false, crumbs = [] } = {}) {
  const site = esc(env.SITE_TITLE || 'Our Videos');
  const nav = bare ? '' : `<header class="top"><a class="brand" href="/">${site}</a>${
    crumbs.map(([href, label]) => `<span class="sep">/</span>${href ? `<a href="${esc(href)}">${esc(label)}</a>` : `<span>${esc(label)}</span>`}`).join('')
  }</header>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)}${title ? ' · ' : ''}${site}</title>
<link rel="stylesheet" href="/static/site.css?v=2">${head}</head>
<body class="${bare ? 'bare' : ''}">${nav}<main>${body}</main></body></html>`;
}

export function loginPage(env, { error = '', next = '/' } = {}) {
  return layout(env, 'Sign in', `
<form class="card narrow" method="post" action="/login">
  <h1>${esc(env.SITE_TITLE || 'Our Videos')}</h1>
  <p>Enter the password to see the videos.</p>
  ${error ? `<p class="error">${esc(error)}</p>` : ''}
  <input type="hidden" name="next" value="${esc(next)}">
  <input type="password" name="password" placeholder="Password" autocomplete="current-password" autofocus required>
  <button type="submit">Enter</button>
</form>`, { bare: true });
}

export function homePage(env, yearGroups) {
  if (!yearGroups.length) return layout(env, '', '<p class="empty">No videos yet.</p>');
  const cards = yearGroups.map(({ year, videos }) => {
    const cover = videos.find((v) => !v.lock) || videos[0];
    return `<a class="tile" href="/y/${esc(year)}">
  <div class="thumb"><img loading="lazy" src="/t/${esc(cover.id)}.jpg?v=${cover.thumb || 0}" alt=""></div>
  <div class="meta"><strong>${esc(year)}</strong><span>${videos.length} video${videos.length === 1 ? '' : 's'}</span></div>
</a>`;
  }).join('');
  return layout(env, '', `<h1>Years</h1><div class="grid">${cards}</div>`);
}

export function videoTile(v, href = `/v/${v.id}`) {
  return `<a class="tile" href="${esc(href)}">
  <div class="thumb"><img loading="lazy" src="/t/${esc(v.id)}.jpg?v=${v.thumb || 0}" alt="">
    <span class="dur">${fmtDuration(v.duration)}</span>${v.lock ? `<span class="badge">${LOCK}</span>` : ''}</div>
  <div class="meta"><strong>${esc(v.title)}</strong></div>
</a>`;
}

export function yearPage(env, year, videos) {
  return layout(env, year, `<h1>${esc(year)}</h1><div class="grid">${videos.map((v) => videoTile(v)).join('')}</div>`,
    { crumbs: [[null, year]] });
}

export function playerMarkup(v, mediaBase) {
  return `<div class="player-wrap" style="aspect-ratio:${v.width || 16}/${v.height || 9}">
<video id="player" controls playsinline preload="metadata"
  poster="${esc(mediaBase)}/thumb.jpg?v=${v.thumb || 0}" data-src="${esc(mediaBase)}/master.m3u8"></video></div>
<script src="/static/hls.min.js?v=2"></script><script src="/static/player.js?v=3"></script>`;
}

export function videoPage(env, v, mediaBase) {
  return layout(env, v.title, `
<h1>${esc(v.title)}</h1>
${playerMarkup(v, mediaBase)}
<p class="sub">${esc(v.year)} · ${fmtDuration(v.duration)}</p>`, { crumbs: [[`/y/${v.year}`, String(v.year)], [null, v.title]] });
}

export function unlockPage(env, v, { action, error = '', bare = false }) {
  const body = `<form class="card narrow" method="post" action="${esc(action)}">
  <h1>${LOCK} ${esc(v.title)}</h1>
  <p>This video has its own password.</p>
  ${error ? `<p class="error">${esc(error)}</p>` : ''}
  <input type="password" name="password" placeholder="Video password" autocomplete="off" autofocus required>
  <button type="submit">Play</button>
</form>`;
  return layout(env, v.title, body, { bare, crumbs: bare ? [] : [[`/y/${v.year}`, String(v.year)], [null, v.title]] });
}

export function embedPage(env, v, mediaBase) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(v.title)}</title><link rel="stylesheet" href="/static/site.css?v=2"></head>
<body class="embed">${playerMarkup(v, mediaBase)}</body></html>`;
}

export function messagePage(env, title, text, status = 200) {
  return new Response(layout(env, title, `<div class="card narrow"><h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="/">Back to videos</a></p></div>`), {
    status, headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}
