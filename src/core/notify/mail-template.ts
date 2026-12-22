/**
 * Mail Center templates: a small, safe markup with {{placeholders}}, rendered into a branded
 * HTML email plus a plain-text copy.
 *
 * Markup (one idea per line, a blank line starts a new paragraph):
 *   **bold**                     bold text
 *   - item                       a bulleted list (every line of the paragraph starts with "- ")
 *   [text](https://...)          a link
 *   [[Button text|https://...]]  a button (alone on its line)
 *   {{first_name}}               a placeholder, filled per recipient
 *
 * Values are always HTML-escaped and links must be http(s) or mailto, so a name or a release
 * note can never inject markup or a script into the email.
 */

export interface MailVariable {
  key: string;
  label: string;
  group: "Recipient" | "Sender" | "Links" | "Testing" | "Report";
  example: string;
}

export const MAIL_VARIABLES: readonly MailVariable[] = [
  { key: "name", label: "Full name", group: "Recipient", example: "Ranjeet Kumar" },
  { key: "first_name", label: "First name", group: "Recipient", example: "Ranjeet" },
  { key: "email", label: "Email address", group: "Recipient", example: "ranjeet@cookhouse.in" },
  { key: "organisation", label: "Organisation", group: "Recipient", example: "Cookhouse" },
  { key: "role", label: "Role", group: "Recipient", example: "Stock Controller" },
  { key: "sender_name", label: "Your name", group: "Sender", example: "IT Team" },
  { key: "sender_email", label: "Your email", group: "Sender", example: "it-team@cookhouse.in" },
  { key: "sender_organisation", label: "Your organisation", group: "Sender", example: "INhouseFM" },
  { key: "app_name", label: "App name", group: "Links", example: "Cookhouse Admin" },
  { key: "live_link", label: "Live site", group: "Links", example: "https://cookhouse-ochre.vercel.app" },
  { key: "login_link", label: "Sign-in page", group: "Links", example: "https://cookhouse-ochre.vercel.app/login" },
  {
    key: "set_password_link",
    label: "Choose-password link (one-time, 72 h)",
    group: "Links",
    example: "https://cookhouse-ochre.vercel.app/reset-password?welcome=1&token=…",
  },
  { key: "date", label: "Today's date", group: "Links", example: "22 Dec 2026" },
  { key: "testing_link", label: "Testing site", group: "Testing", example: "https://cookhouse-xxxx.vercel.app" },
  { key: "devops_link", label: "DevOps page (sign off)", group: "Testing", example: "https://cookhouse-ochre.vercel.app/admin/inhouse-devops-pm" },
  { key: "release_number", label: "Release number", group: "Testing", example: "REL-0006" },
  { key: "release_title", label: "Release title", group: "Testing", example: "Mail Center" },
  { key: "release_notes", label: "What to check", group: "Testing", example: "- Send a test email\n- Approve an automation" },
  { key: "report_name", label: "Report name", group: "Report", example: "Daily Stock Card" },
  { key: "report_period", label: "Report period", group: "Report", example: "21 Dec 2026" },
  { key: "report_summary", label: "Report key figures", group: "Report", example: "- Items: 412\n- Closing value: ₹4,85,210" },
];

/** Placeholders filled from a report; only page emails that attach a report have them. */
export const REPORT_VARIABLE_KEYS = ["report_name", "report_period", "report_summary"] as const;

const KNOWN = new Set(MAIL_VARIABLES.map((v) => v.key));
const PLACEHOLDER_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;

/** Placeholders used in a text, in order of first use. */
export function placeholdersIn(...texts: string[]): string[] {
  const seen: string[] = [];
  for (const t of texts) {
    for (const m of t.matchAll(PLACEHOLDER_RE)) if (!seen.includes(m[1])) seen.push(m[1]);
  }
  return seen;
}

/** Placeholders a template uses that do not exist (typos such as {{frist_name}}). */
export function unknownPlaceholders(...texts: string[]): string[] {
  return placeholdersIn(...texts).filter((k) => !KNOWN.has(k));
}

export type MailValues = Partial<Record<string, string>>;

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function fill(text: string, values: MailValues): string {
  return text.replace(PLACEHOLDER_RE, (_, k: string) => values[k] ?? "");
}

function safeHref(raw: string): string | null {
  const url = raw.trim();
  return /^(https?:\/\/|mailto:)[^\s<>"']+$/i.test(url) ? url : null;
}

/** One line of inline markup → HTML. Placeholders are filled inside each piece, then escaped. */
function inlineHtml(line: string, values: MailValues): string {
  let out = "";
  const re = /\*\*(.+?)\*\*|\[([^\]\[]+?)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (const m of line.matchAll(re)) {
    out += textHtml(line.slice(last, m.index), values);
    if (m[1] !== undefined) {
      out += `<strong>${textHtml(m[1], values)}</strong>`;
    } else {
      const href = safeHref(fill(m[3], values));
      const label = textHtml(m[2], values);
      out += href ? `<a href="${escapeHtml(href)}" style="color:#4338ca">${label}</a>` : label;
    }
    last = m.index! + m[0].length;
  }
  return out + textHtml(line.slice(last), values);
}

function textHtml(text: string, values: MailValues): string {
  return escapeHtml(fill(text, values)).replace(/\r?\n/g, "<br>");
}

function inlineText(line: string, values: MailValues): string {
  return fill(
    line.replace(/\*\*(.+?)\*\*/g, "$1").replace(/\[([^\]\[]+?)\]\(([^)\s]+)\)/g, (_, t, u) => `${t} (${u})`),
    values
  );
}

const BUTTON_RE = /^\[\[([^|\]]+)\|([^\]]+)\]\]$/;

export interface RenderedMail {
  subject: string;
  html: string;
  text: string;
}

export interface RenderOptions {
  appName?: string;
  /** Footer line, e.g. "Sent by Ranjeet (Cookhouse) through Cookhouse Admin." */
  footer?: string;
}

/** Renders a template for one recipient. */
export function renderMail(subject: string, body: string, values: MailValues, opts: RenderOptions = {}): RenderedMail {
  const blocks = body.replace(/\r\n/g, "\n").trim().split(/\n\s*\n/);
  const htmlParts: string[] = [];
  const textParts: string[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trimEnd());
    const button = lines.length === 1 ? lines[0].trim().match(BUTTON_RE) : null;
    if (button) {
      const href = safeHref(fill(button[2], values));
      const label = textHtml(button[1].trim(), values);
      if (href) {
        htmlParts.push(
          `<p style="margin:0 0 18px"><a href="${escapeHtml(href)}" style="display:inline-block;background:#4338ca;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:6px;font-weight:bold">${label}</a></p>` +
            `<p style="margin:-8px 0 18px;font-size:12px;color:#64748b">Or open: <span style="word-break:break-all">${escapeHtml(href)}</span></p>`
        );
        textParts.push(`${fill(button[1].trim(), values)}: ${href}`);
      }
      continue;
    }
    // A filled placeholder can itself hold several "- " lines (release notes): expand first.
    const expanded = lines.flatMap((l) => (/^\s*\{\{\s*[a-z_]+\s*\}\}\s*$/.test(l) ? fill(l, values).split("\n") : [l]));
    const nonEmpty = expanded.filter((l) => l.trim() !== "");
    if (nonEmpty.length === 0) continue;
    if (nonEmpty.every((l) => /^\s*-\s+/.test(l))) {
      const items = nonEmpty.map((l) => l.replace(/^\s*-\s+/, ""));
      htmlParts.push(
        `<ul style="margin:0 0 14px;padding-left:20px">${items.map((i) => `<li style="margin:0 0 4px">${inlineHtml(i, values)}</li>`).join("")}</ul>`
      );
      textParts.push(items.map((i) => `- ${inlineText(i, values)}`).join("\n"));
      continue;
    }
    htmlParts.push(`<p style="margin:0 0 14px">${expanded.map((l) => inlineHtml(l, values)).join("<br>")}</p>`);
    textParts.push(expanded.map((l) => inlineText(l, values)).join("\n"));
  }

  const appName = opts.appName ?? values.app_name ?? "Cookhouse Admin";
  const footer = opts.footer ?? "";
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px 12px;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid #e2e8f0">
<tr><td style="background:#0f172a;color:#ffffff;padding:16px 28px;font-size:16px;font-weight:bold">${escapeHtml(appName)}</td></tr>
<tr><td style="padding:26px 28px 12px;font-size:14px;line-height:22px">${htmlParts.join("\n")}</td></tr>
</table>
${footer ? `<p style="font-size:11px;color:#94a3b8;margin:12px 0 0;max-width:560px">${escapeHtml(footer)}</p>` : ""}
</td></tr></table></body></html>`;
  const text = textParts.join("\n\n") + (footer ? `\n\n--\n${footer}` : "");
  const filledSubject = fill(subject, values).replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  return { subject: filledSubject, html, text };
}

/** Example values for previews and the variable picker. */
export function exampleValues(): MailValues {
  return Object.fromEntries(MAIL_VARIABLES.map((v) => [v.key, v.example]));
}
