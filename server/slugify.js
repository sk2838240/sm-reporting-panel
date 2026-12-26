// company_name -> URL slug: lowercase, accent-folded, runs of non-alphanumeric
// characters collapsed to single dashes. Mirrors the backfill in migration
// 0008 (which dashes accents instead of folding them — both yield valid,
// unique, immutable slugs). Extracted into its own module so it is
// unit-testable without importing the Supabase client (which throws at import
// time without environment variables).
export function slugify(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}