// Unit tests for the client-URL slug generator (server/slugify.js).
import { describe, it, expect } from 'vitest';
import { slugify } from './slugify';

describe('slugify', () => {
  it('folds accents, lowercases and collapses separators', () => {
    expect(slugify('Café Müller & Co!')).toBe('cafe-muller-co');
    expect(slugify('Search Modifiers')).toBe('search-modifiers');
  });
  it('collapses dash runs and trims the edges', () => {
    expect(slugify('  Acme--Corp  ')).toBe('acme-corp');
    expect(slugify('---acme---')).toBe('acme');
  });
  it('returns empty when nothing alphanumeric remains (caller falls back)', () => {
    expect(slugify('???')).toBe('');
    expect(slugify('')).toBe('');
    expect(slugify(null)).toBe('');
    expect(slugify(undefined)).toBe('');
  });
  it('caps at 60 characters without leaving a trailing dash', () => {
    const s = slugify('a'.repeat(59) + '-' + 'b'.repeat(20));
    expect(s.length).toBeLessThanOrEqual(60);
    expect(s.endsWith('-')).toBe(false);
    expect(s).toBe('a'.repeat(59));
  });
  it('keeps digits (collision suffixes like acme-2 survive round-trips)', () => {
    expect(slugify('Acme 2')).toBe('acme-2');
  });
});