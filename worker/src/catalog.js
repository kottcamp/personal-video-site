// The catalog is one small JSON file in R2 listing every video and its settings.
// Video files live under v/<id>/ next to it.
export const CATALOG_KEY = 'catalog.json';

export async function loadCatalog(env) {
  const obj = await env.BUCKET.get(CATALOG_KEY);
  if (!obj) return { catalog: { videos: {} }, etag: null };
  return { catalog: await obj.json(), etag: obj.etag };
}

// Read-modify-write with an ETag check, retried if someone else wrote in between.
export async function updateCatalog(env, change) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { catalog, etag } = await loadCatalog(env);
    const result = await change(catalog);
    const opts = { httpMetadata: { contentType: 'application/json' } };
    if (etag) opts.onlyIf = { etagMatches: etag };
    const put = await env.BUCKET.put(CATALOG_KEY, JSON.stringify(catalog), opts);
    if (put) return result;
  }
  throw new Error('Catalog was busy; please try again.');
}

export function videoList(catalog) {
  return Object.values(catalog.videos || {});
}

export function sortVideos(list) {
  return list.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.title.localeCompare(b.title));
}

export function years(catalog) {
  const map = new Map();
  for (const v of videoList(catalog)) {
    const y = String(v.year);
    if (!map.has(y)) map.set(y, []);
    map.get(y).push(v);
  }
  return [...map.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([year, vids]) => ({ year, videos: sortVideos(vids) }));
}

export async function deletePrefix(env, prefix) {
  let cursor;
  do {
    const page = await env.BUCKET.list({ prefix, cursor, limit: 1000 });
    const keys = page.objects.map((o) => o.key);
    if (keys.length) await env.BUCKET.delete(keys);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
