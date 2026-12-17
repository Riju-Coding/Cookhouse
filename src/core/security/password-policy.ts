/**
 * Password policy for INhouseFM accounts (NIST 800-63B style: length over complexity,
 * plus a light character-mix rule and a block on obvious choices).
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

const COMMON_FRAGMENTS = ["password", "passw0rd", "cookhouse", "inhouse", "qwerty", "123456", "admin", "welcome", "letmein"];

/** Returns human-readable problems; an empty list means the password is acceptable. */
export function describePasswordProblems(password: string, context: { email?: string | null } = {}): string[] {
  const problems: string[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) problems.push(`Use at least ${PASSWORD_MIN_LENGTH} characters.`);
  if (password.length > PASSWORD_MAX_LENGTH) problems.push(`Use at most ${PASSWORD_MAX_LENGTH} characters.`);

  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (classes < 3) problems.push("Mix at least three of: lowercase, uppercase, numbers, symbols.");

  const lower = password.toLowerCase();
  const fragment = COMMON_FRAGMENTS.find((f) => lower.includes(f));
  if (fragment) problems.push(`Avoid common words such as "${fragment}".`);

  const localPart = context.email?.split("@")[0]?.toLowerCase() ?? "";
  const nameParts = localPart.split(/[^a-z0-9]+/).filter((p) => p.length >= 4);
  if (nameParts.some((p) => lower.includes(p))) problems.push("Do not include your email name in the password.");

  if (/(.)\1{3,}/.test(password)) problems.push("Avoid repeating the same character four or more times.");
  return problems;
}
