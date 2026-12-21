import supabase from './db-client.js';
import { withHandler, getProfile, audit } from './helpers.js';

// Logo upload to the public 'logos' storage bucket.
const MAX_BYTES = 2 * 1024 * 1024; // 2MB, matching what the admin UI advertises

// Per-account quota. The 2MB cap bounds a single file, but nothing bounded the
// total: a super admin could script uploads and fill the bucket indefinitely,
// and the path carries a random UUID so no filename ever overwrites another.
const MAX_FILES_PER_USER = 100;
const MAX_TOTAL_BYTES_PER_USER = 200 * 1024 * 1024; // 200MB

// Only these image types are accepted. SVG is deliberately excluded: it can
// carry script and is served from a public bucket.
const ALLOWED_TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

// The stored key is `${Date.now()}-${uuid8}-${base}.${ext}`, so counting by
// scanning the prefix is not possible; instead uploads and deletes are recorded
// in audit_log, which is the only durable link from file to bucket state.
// Counts the WHOLE bucket, not one uploader: the quota exists to bound the
// shared `logos` bucket, and keying it on actor_id let each admin get a fresh
// allowance, so N admins still filled the bucket N times over. Capped at a
// generous headroom so the count cannot blow past PostgREST's row limit and
// silently under-count. Delete rows net out, so removing a logo frees its
// quota again instead of leaking it forever.
async function usageFor() {
  const { data } = await supabase.from('audit_log')
    .select('action, details').in('action', ['upload.logo', 'upload.logo_delete']).limit(5000);
  let files = 0;
  let bytes = 0;
  for (const row of data || []) {
    const d = row?.details;
    if (!d) continue;
    const n = Number(d.bytes) || 0;
    if (row.action === 'upload.logo') { files += 1; bytes += n; }
    else { files -= 1; bytes -= n; }
  }
  return { files: Math.max(files, 0), bytes: Math.max(bytes, 0) };
}

export default withHandler('upload', async (req, res) => {
  const ctx = await getProfile(req);
  if (!ctx) return res.status(401).json({ error: 'Unauthorized' });
  const { profile } = ctx;
  // getProfile returns a null profile for a valid token with no profiles row.
  // Dereferencing it first threw a TypeError, surfacing "Cannot read
  // properties of null (reading 'role')" as a 500.
  if (!profile) return res.status(403).json({ error: 'No account profile for this user' });
  if (profile.role === 'client') return res.status(403).json({ error: 'Clients cannot upload' });

  // DELETE removes a stored logo so replaced or abandoned objects stop counting
  // against the bucket quota. The key is derived from the public URL the client
  // already holds, and only keys matching the exact naming scheme uploads
  // produce are accepted — the endpoint cannot be pointed at arbitrary bucket
  // paths. The original byte size is read back from the upload's audit row so
  // the quota can net the object out.
  if (req.method === 'DELETE') {
    const { url } = req.body || {};
    if (!url || typeof url !== 'string') return res.status(400).json({ error: 'url required' });
    const marker = '/object/public/logos/';
    const idx = url.indexOf(marker);
    if (idx === -1) return res.status(400).json({ error: 'Not a logos-bucket URL' });
    let key;
    try { key = decodeURIComponent(url.slice(idx + marker.length)); } catch { return res.status(400).json({ error: 'Malformed URL' }); }
    if (!/^[A-Za-z0-9._-]+$/.test(key) || key.includes('..')) {
      return res.status(400).json({ error: 'Invalid storage key' });
    }
    // Gate the delete on evidence. usageFor() counts the bucket from the audit
    // ledger, and storage remove() succeeds idempotently for keys that do not
    // exist — so without this gate a repeat DELETE with a fabricated key would
    // still write an upload.logo_delete row and drive the shared quota counter
    // toward zero, neutralizing the cap the POST path enforces. Requiring
    // "an upload row exists AND no delete row yet" nets each real upload out
    // exactly once, and makes a double-delete (two admins, a retry, two tabs)
    // a no-op the second time.
    const { data: ledger, error: ledgerErr } = await supabase.from('audit_log')
      .select('action, details').eq('entity_id', key)
      .in('action', ['upload.logo', 'upload.logo_delete'])
      .order('created_at', { ascending: false });
    if (ledgerErr) throw ledgerErr;
    const actions = (ledger || []).map((r) => r.action);
    if (!actions.includes('upload.logo')) {
      return res.status(404).json({ error: 'No upload record for this logo' });
    }
    if (actions.includes('upload.logo_delete')) {
      return res.status(404).json({ error: 'This logo was already removed' });
    }
    const bytes = Number((ledger || []).find((r) => r.action === 'upload.logo')?.details?.bytes) || 0;
    const { error } = await supabase.storage.from('logos').remove([key]);
    if (error) throw error;
    await audit(profile, 'upload.logo_delete', 'storage', key, { bytes });
    return res.status(200).json({ ok: true });
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { fileName, fileBase64, contentType } = req.body || {};
  if (!fileName || !fileBase64) return res.status(400).json({ error: 'fileName and fileBase64 required' });

  const ext = ALLOWED_TYPES[contentType];
  if (!ext) {
    return res.status(400).json({ error: `Unsupported image type. Allowed: ${Object.keys(ALLOWED_TYPES).join(', ')}` });
  }

  // Check the encoded length before decoding so an oversized body is rejected
  // without allocating the buffer (base64 is ~4/3 of the raw size).
  const approxBytes = Math.floor(String(fileBase64).length * 0.75);
  if (approxBytes > MAX_BYTES) {
    return res.status(413).json({ error: 'File too large — maximum size is 2MB' });
  }

  const buffer = Buffer.from(fileBase64, 'base64');
  if (buffer.length > MAX_BYTES) {
    return res.status(413).json({ error: 'File too large — maximum size is 2MB' });
  }
  if (buffer.length === 0) return res.status(400).json({ error: 'Empty file' });

  // Quota check happens BEFORE the write, so a rejected upload leaves nothing
  // behind. Counting from audit_log rather than the bucket listing: it avoids a
  // full storage scan on every request. Logos removed through the client form
  // write an upload.logo_delete row, which nets the space back out.
  const used = await usageFor();
  if (used.files >= MAX_FILES_PER_USER) {
    return res.status(413).json({ error: `Logo storage limit reached (${MAX_FILES_PER_USER} files). Remove unused logos from client profiles to free space.` });
  }
  if (used.bytes + buffer.length > MAX_TOTAL_BYTES_PER_USER) {
    return res.status(413).json({ error: 'Logo storage quota reached. Remove unused logos from client profiles to free space.' });
  }

  // Extension comes from the validated MIME type, never from the supplied name.
  const base = fileName.replace(/\.[^.]*$/, '').replace(/[^a-zA-Z0-9.-]/g, '_').slice(0, 64) || 'logo';
  // crypto.randomUUID avoids colliding on same-millisecond uploads.
  const path = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${base}.${ext}`;

  const { error } = await supabase.storage.from('logos').upload(path, buffer, { contentType, upsert: false });
  if (error) throw error;
  const { data: urlData } = supabase.storage.from('logos').getPublicUrl(path);
  await audit(profile, 'upload.logo', 'storage', path, { fileName, bytes: buffer.length });
  return res.status(200).json({ url: urlData.publicUrl });
});
