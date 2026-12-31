// Admin pages (behind Cloudflare Access): list, edit, thumbnail, embed code, delete.
import { loadCatalog, updateCatalog, videoList, deletePrefix } from './catalog.js';
import { hashPassword } from './crypto.js';
import { layout, esc, fmtDuration, playerMarkup } from './pages.js';

const page = (env, title, body, status = 200) => new Response(
  layout(env, title, body, { crumbs: [['/admin', 'Admin'], ...(title !== 'Admin' ? [[null, title]] : [])] }),
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY' } },
);

export async function handleAdmin(request, env, url, { who, mediaBase }) {
  const path = url.pathname.replace(/\/$/, '');
  const method = request.method;

  // Only accept changes sent from the admin pages themselves.
  if (method !== 'GET') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return new Response('Bad origin', { status: 403 });
  }

  let m;
  if (path === '/admin') return listPage(env, who);

  if (path === '/admin/catalog.json') {
    const { catalog } = await loadCatalog(env);
    return new Response(JSON.stringify(catalog, null, 2), {
      headers: { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="catalog.json"' },
    });
  }

  if ((m = path.match(/^\/admin\/t\/([a-z0-9-]+)\.jpg$/))) {
    const obj = await env.BUCKET.get(`v/${m[1]}/thumb.jpg`);
    if (!obj) return new Response('Not found', { status: 404 });
    return new Response(obj.body, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=31536000, immutable' } });
  }

  if ((m = path.match(/^\/admin\/v\/([a-z0-9-]+)(?:\/(thumb|delete))?$/))) {
    const id = m[1];
    const action = m[2];
    const { catalog } = await loadCatalog(env);
    const v = catalog.videos[id];
    if (!v) return page(env, 'Not found', '<p>That video is not in the catalog.</p>', 404);

    if (action === 'thumb' && method === 'POST') {
      const body = await request.arrayBuffer();
      if (body.byteLength < 100 || body.byteLength > 5_000_000) return new Response('Bad image', { status: 400 });
      await env.BUCKET.put(`v/${id}/thumb.jpg`, body, { httpMetadata: { contentType: 'image/jpeg' } });
      const thumb = await updateCatalog(env, (c) => { c.videos[id].thumb = (c.videos[id].thumb || 0) + 1; return c.videos[id].thumb; });
      return Response.json({ ok: true, thumb });
    }

    if (action === 'delete' && method === 'POST') {
      await updateCatalog(env, (c) => { delete c.videos[id]; });
      await deletePrefix(env, `v/${id}/`);
      return new Response(null, { status: 303, headers: { location: '/admin?deleted=' + encodeURIComponent(v.title) } });
    }

    if (!action && method === 'POST') {
      const form = await request.formData();
      const title = String(form.get('title') || '').trim();
      const year = Number(form.get('year'));
      if (!title || !(year >= 1900 && year <= 2100)) {
        return page(env, v.title, editBody(env, v, await mediaBase(env, v), 'Title and a 4-digit year are needed.', url), 400);
      }
      const lockAction = form.get('lock_action');
      const newPw = String(form.get('password') || '');
      let lock = v.lock || null;
      if (lockAction === 'set') {
        if (newPw.length < 4) return page(env, v.title, editBody(env, v, await mediaBase(env, v), 'Use a password of at least 4 characters.', url), 400);
        lock = await hashPassword(newPw);
      } else if (lockAction === 'clear') lock = null;
      await updateCatalog(env, (c) => {
        Object.assign(c.videos[id], {
          title, year, lock,
          date: String(form.get('date') || '').trim() || c.videos[id].date,
          embed: form.get('embed') === 'on',
        });
      });
      return new Response(null, { status: 303, headers: { location: `/admin/v/${id}?saved=1` } });
    }

    return page(env, v.title, editBody(env, v, await mediaBase(env, v), '', url));
  }

  return page(env, 'Not found', '<p>No such admin page.</p>', 404);
}

async function listPage(env, who) {
  const { catalog } = await loadCatalog(env);
  const vids = videoList(catalog).sort((a, b) => (b.year - a.year) || (b.date || '').localeCompare(a.date || ''));
  const total = vids.reduce((s, v) => s + (v.duration || 0), 0);
  const rows = vids.map((v) => `<tr data-q="${esc(`${v.title} ${v.year}`.toLowerCase())}">
  <td><img class="mini" loading="lazy" src="/admin/t/${esc(v.id)}.jpg?v=${v.thumb || 0}" alt=""></td>
  <td><a href="/admin/v/${esc(v.id)}">${esc(v.title)}</a></td><td>${esc(v.year)}</td>
  <td>${fmtDuration(v.duration)}</td><td>${v.lock ? 'Locked' : ''}</td><td>${v.embed ? 'Embed' : ''}</td></tr>`).join('');
  return page(env, 'Admin', `
<h1>Admin</h1>
<p class="sub">Signed in as ${esc(who)}. ${vids.length} videos, ${fmtDuration(total)} in total.
New videos are added with the upload helper on the Mac. <a href="/admin/catalog.json">Download catalog backup</a>.</p>
<input id="q" type="search" placeholder="Filter by title or year" autofocus>
<table class="admin"><thead><tr><th></th><th>Title</th><th>Year</th><th>Length</th><th></th><th></th></tr></thead><tbody>${rows}</tbody></table>
<script>
document.getElementById('q').addEventListener('input', (e) => {
  const q = e.target.value.toLowerCase();
  for (const tr of document.querySelectorAll('tbody tr')) tr.hidden = !tr.dataset.q.includes(q);
});
</script>`);
}

function editBody(env, v, base, error, url) {
  const origin = url.origin;
  const embedCode = `<iframe src="${origin}/e/${v.id}" width="640" height="${Math.round(640 * (v.height || 9) / (v.width || 16))}" frameborder="0" allow="fullscreen; picture-in-picture" allowfullscreen></iframe>`;
  return `
<h1>${esc(v.title)}</h1>
${url.searchParams.get('saved') ? '<p class="ok">Saved.</p>' : ''}
${error ? `<p class="error">${esc(error)}</p>` : ''}
<div class="two">
<section>
  ${playerMarkup(v, base)}
  <p class="row"><button type="button" id="grab">Use this frame as the thumbnail</button> <span id="grab-status" class="sub"></span></p>
  <p class="sub">Pause the video on the frame you want, then press the button.</p>
  <p><img id="current-thumb" class="thumb-preview" src="/admin/t/${esc(v.id)}.jpg?v=${v.thumb || 0}" alt="Current thumbnail"></p>
</section>
<section>
<form method="post" class="stack">
  <label>Title <input name="title" value="${esc(v.title)}" required></label>
  <label>Year <input name="year" type="number" min="1900" max="2100" value="${esc(v.year)}" required></label>
  <label>Date (for ordering within the year) <input name="date" type="date" value="${esc(v.date || '')}"></label>
  <fieldset><legend>Video password</legend>
    <p class="sub">${v.lock ? 'This video is locked.' : 'This video is not locked.'}</p>
    <label class="inline"><input type="radio" name="lock_action" value="keep" checked> Keep as it is</label>
    <label class="inline"><input type="radio" name="lock_action" value="set"> ${v.lock ? 'Change' : 'Set'} password:</label>
    <input name="password" type="text" autocomplete="off" placeholder="New video password">
    ${v.lock ? '<label class="inline"><input type="radio" name="lock_action" value="clear"> Remove the password</label>' : ''}
  </fieldset>
  <fieldset><legend>Embedding</legend>
    <label class="inline"><input type="checkbox" name="embed" id="embed" ${v.embed ? 'checked' : ''}> Allow this video to be embedded on other websites</label>
    <div id="embed-box" ${v.embed ? '' : 'hidden'}>
      <p class="sub" id="embed-note" ${v.embed ? 'hidden' : ''}>Press <strong>Save</strong> below to turn this on. The code works once it is saved.</p>
      <p class="sub">Anyone with this code can watch without the site password${v.lock ? ', but still needs this video\'s own password' : ''}.</p>
      <textarea id="embed-code" readonly rows="4" onclick="this.select()">${esc(embedCode)}</textarea>
      <p class="row"><button type="button" id="embed-copy">Copy embed code</button> <span id="embed-copied" class="sub"></span></p>
    </div>
  </fieldset>
  <button type="submit">Save</button>
</form>
<form method="post" action="/admin/v/${esc(v.id)}/delete" onsubmit="return confirm('Remove this video from the site? This cannot be undone.')">
  <button class="danger" type="submit">Remove video</button>
</form>
<p class="sub">${fmtDuration(v.duration)} · ${v.width}×${v.height} · id ${esc(v.id)}</p>
</section>
</div>
<script>
(() => {
  const $ = (id) => document.getElementById(id);
  const saved = $('embed').defaultChecked;
  const sync = () => { $('embed-box').hidden = !$('embed').checked; $('embed-note').hidden = saved; };
  $('embed').addEventListener('change', sync);
  window.addEventListener('pageshow', sync);
  $('embed-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('embed-code').value); } catch { $('embed-code').select(); document.execCommand('copy'); }
    $('embed-copied').textContent = 'Copied.';
  });
})();
document.getElementById('grab').addEventListener('click', async () => {
  const vid = document.getElementById('player'), status = document.getElementById('grab-status');
  if (!vid.videoWidth) { status.textContent = 'Play the video first.'; return; }
  const scale = Math.min(1, 1280 / vid.videoWidth);
  const c = document.createElement('canvas');
  c.width = Math.round(vid.videoWidth * scale); c.height = Math.round(vid.videoHeight * scale);
  c.getContext('2d').drawImage(vid, 0, 0, c.width, c.height);
  status.textContent = 'Saving…';
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
  const res = await fetch(location.pathname + '/thumb', { method: 'POST', body: blob, headers: { 'content-type': 'image/jpeg' } });
  if (!res.ok) { status.textContent = 'Could not save.'; return; }
  const { thumb } = await res.json();
  document.getElementById('current-thumb').src = '/admin/t/${esc(v.id)}.jpg?v=' + thumb;
  status.textContent = 'Thumbnail saved.';
});
</script>`;
}
