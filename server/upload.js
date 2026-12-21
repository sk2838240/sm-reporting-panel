import supabase from './db-client.js';
import { withHandler, getProfile, audit } from './helpers.js';

// Uploads for two kinds share this handler:
//   logo       — client company logos, 'logos' bucket
//   screenshot — before/after page-work screenshots, 'report-images' bucket
// Each kind carries its own limits, allowed types, bucket and quota ledger.
// Separate buckets and quotas so screenshots (many per report, larger files)
// cannot starve the logo allowance or vice versa. Both buckets are public and
// must exist before uploads work — no migration creates them (see README).
const KINDS = {
  logo: {
    bucket: 'logos',
    maxBytes: 2 * 1024 * 1024, // 2MB, matching what the admin UI advertises
    // SVG is deliberately excluded: it can carry script and is served from a
    // public bucket. GIF is logos-only (legacy logo artwork).
    types: {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/webp': 'webp',
      'image/gif': 'gif',
    },
    maxFiles: 100,
    maxTotalBytes: 200 * 1024 * 1024, // 200MB
    label: 'logo',
    action: 'upload.logo',
    deleteAction: 'upload.logo_delete',
  },
  screenshot: {
    bucket: 'report-images',
    maxBytes: 5 * 1024 * 1024, // full-page screenshots are heavier than logos
    types: {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/webp': 'webp',
    },
    maxFiles: 120,
    maxTotalBytes: 250 * 1024 * 1024, // 250MB
    label: 'screenshot',
    action: 'upload.screenshot',
    deleteAction: 'upload.screenshot_delete',
  },
};

// The stored key is `${Date.now()}-${uuid8}-${base}.${ext}`, so counting by
// scanning the prefix is not possible; instead uploads and deletes are recorded
// in audit_log, which is the only durable link from file to bucket state.
// Counts the WHOLE bucket, not one uploader: the quota exists to bound the
// shared bucket, and keying it on actor_id let each admin get a fresh
// allowance, so N admins still filled the bucket N times over. Capped at a
// generous headroom so the count cannot blow past PostgREST's row limit and
// silently under-count. Delete rows net out, so removing a file frees its
// quota again instead of leaking it forever.
async function usageFor(kind) {
  const { data } = await supabase.from('audit_log')
    .select('action, details').in('action', [kind.action, kind.deleteAction]).limit(5000);
  let files = 0;
  let bytes = 0;
  for (const row of data || []) {
    const d = row?.details;
    if (!d) continue;
    const n = Number(d.bytes) || 0;
    if (row.action === kind.action) { files += 1; bytes += n; }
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

  // DELETE removes a stored file (logo or screenshot) so replaced or abandoned
  // objects stop counting against the bucket quota. The kind and the key are
  // derived from the public URL the client already holds, and only keys
  // matching the exact naming scheme uploads produce are accepted — the
  // endpoint cannot be pointed at arbitrary bucket paths. The original byte
  // size is read back from the upload's audit row so the quota can net it out.
  if (req.method === 'DELETE') {
    const { url } = req.body || {};
    if (!url || typeof url !== 'string') return res.status(400).json({ error: 'url required' });
    const kind = Object.values(KINDS).find((k) => url.includes(`/object/public/${k.bucket}/`));
    if (!kind) return res.status(400).json({ error: 'Not an upload-bucket URL' });
    const marker = `/object/public/${kind.bucket}/`;
    const idx = url.indexOf(marker);
    let key;
    try { key = decodeURIComponent(url.slice(idx + marker.length)); } catch { return res.status(400).json({ error: 'Malformed URL' }); }
    if (!/^[A-Za-z0-9._-]+$/.test(key) || key.includes('..')) {
      return res.status(400).json({ error: 'Invalid storage key' });
    }
    // Gate the delete on evidence. usageFor() counts the bucket from the audit
    // ledger, and storage remove() succeeds idempotently for keys that do not
    // exist — so without this gate a repeat DELETE with a fabricated key would
    // still write a delete row and drive the shared quota counter toward zero,
    // neutralizing the cap the POST path enforces. Requiring "an upload row
    // exists AND no delete row yet" nets each real upload out exactly once,
    // and makes a double-delete (two admins, a retry, two tabs) a no-op the
    // second time.
    const { data: ledger, error: ledgerErr } = await supabase.from('audit_log')
      .select('action, details').eq('entity_id', key)
      .in('action', [kind.action, kind.deleteAction])
      .order('created_at', { ascending: false });
    if (ledgerErr) throw ledgerErr;
    const actions = (ledger || []).map((r) => r.action);
    if (!actions.includes(kind.action)) {
      return res.status(404).json({ error: `No upload record for this ${kind.label}` });
    }
    if (actions.includes(kind.deleteAction)) {
      return res.status(404).json({ error: `This ${kind.label} was already removed` });
    }
    const bytes = Number((ledger || []).find((r) => r.action === kind.action)?.details?.bytes) || 0;
    const { error } = await supabase.storage.from(kind.bucket).remove([key]);
    if (error) throw error;
    await audit(profile, kind.deleteAction, 'storage', key, { bytes });
    return res.status(200).json({ ok: true });
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { fileName, fileBase64, contentType, kind: kindKey } = req.body || {};
  if (!fileName || !fileBase64) return res.status(400).json({ error: 'fileName and fileBase64 required' });
  // Absent kind means logo — every caller predating screenshots omits it.
  const kind = KINDS[kindKey || 'logo'];
  if (!kind) return res.status(400).json({ error: `Unknown upload kind. Allowed: ${Object.keys(KINDS).join(', ')}` });

  const ext = kind.types[contentType];
  if (!ext) {
    return res.status(400).json({ error: `Unsupported image type. Allowed: ${Object.keys(kind.types).join(', ')}` });
  }

  // Check the encoded length before decoding so an oversized body is rejected
  // without allocating the buffer (base64 is ~4/3 of the raw size).
  const approxBytes = Math.floor(String(fileBase64).length * 0.75);
  if (approxBytes > kind.maxBytes) {
    return res.status(413).json({ error: `File too large — maximum size is ${kind.maxBytes / (1024 * 1024)}MB` });
  }

  const buffer = Buffer.from(fileBase64, 'base64');
  if (buffer.length > kind.maxBytes) {
    return res.status(413).json({ error: `File too large — maximum size is ${kind.maxBytes / (1024 * 1024)}MB` });
  }
  if (buffer.length === 0) return res.status(400).json({ error: 'Empty file' });

  // Quota check happens BEFORE the write, so a rejected upload leaves nothing
  // behind. Counting from audit_log rather than the bucket listing: it avoids a
  // full storage scan on every request. Files removed through the UI write a
  // delete row, which nets the space back out.
  const used = await usageFor(kind);
  if (used.files >= kind.maxFiles) {
    return res.status(413).json({ error: `${kind.label} storage limit reached (${kind.maxFiles} files). Remove unused ${kind.label}s to free space.` });
  }
  if (used.bytes + buffer.length > kind.maxTotalBytes) {
    return res.status(413).json({ error: `${kind.label} storage quota reached. Remove unused ${kind.label}s to free space.` });
  }

  // Extension comes from the validated MIME type, never from the supplied name.
  const base = fileName.replace(/\.[^.]*$/, '').replace(/[^a-zA-Z0-9.-]/g, '_').slice(0, 64) || kind.label;
  // crypto.randomUUID avoids colliding on same-millisecond uploads.
  const path = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${base}.${ext}`;

  const { error } = await supabase.storage.from(kind.bucket).upload(path, buffer, { contentType, upsert: false });
  if (error) throw error;
  const { data: urlData } = supabase.storage.from(kind.bucket).getPublicUrl(path);
  await audit(profile, kind.action, 'storage', path, { fileName, bytes: buffer.length });
  return res.status(200).json({ url: urlData.publicUrl });
});