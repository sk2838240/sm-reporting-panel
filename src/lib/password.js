// Single source of truth for the self-service password rules. Two flows change
// a password — the recovery page (email link) and the Account page — and a
// policy that lives in two files drifts: bump the minimum in one and users
// satisfy the weaker rule through the other. Supabase enforces its own
// project-level minimum server-side as well; this is the client-side rule.
export const MIN_PASSWORD_LENGTH = 6;

// Returns an error message when the pair is invalid, or null when it is
// acceptable. Shared by Account.jsx and ResetPassword.jsx so both validate
// identically.
export function validatePasswordChange(password, confirm) {
  if (!password || password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  if (password !== confirm) return 'Passwords do not match';
  return null;
}