# Mail system

Every email the platform sends goes through one function, `sendMail()` in
`src/core/notify/mail.service.ts`. Do not create nodemailer transports anywhere else.

## Where the SMTP server comes from

1. A server set up on **Admin → Mail Servers** (`/admin/mail-settings`). The default server
   sends everything unless a call names another one. Passwords are stored encrypted with
   `INHOUSE_ENCRYPTION_KEY` and are never returned by the API.
2. If no server is set up there, the `INHOUSE_SMTP_*` environment variables (fallback only).
3. Otherwise nothing is sent and the attempt is logged as `NOT_CONFIGURED`.

Managing servers needs the `platform.mail:manage` permission (super admin and Main Developer).

## Sending

```ts
import { sendMail } from "@/src/core/notify/mail.service";

const result = await sendMail({
  to: ["kitchen@client.in"],            // or "a@x.in, b@y.in"
  cc: "manager@client.in",
  subject: "Menu for week 52",
  html: "<p>The menu is attached.</p>",
  text: "The menu is attached.",
  attachments: [{ filename: "menu-week-52.xlsx", content: buffer,
                  contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }],
  purpose: "menu_delivery",             // shown in the delivery log
  tenantId: ctx.tenantId,
  requestedBy: ctx.userId,
});
// result.status: "SENT" | "FAILED" | "NOT_CONFIGURED"; result.error has the server's reply on failure.
```

- Delivery problems never throw: check `result.status`. Invalid input does throw a
  `ValidationError`: a bad address, a line break in the subject or a file name, more than
  50 recipients, more than 10 attachments, or more than 18 MB of attachments.
- Every attempt is written to `core_platform.mail_deliveries` and shown in the delivery log
  on the Mail Servers page (filter by purpose).
- Use a new `purpose` value for a new kind of email, and add a label for it in
  `PURPOSE_LABELS` in `components/admin/mail-settings.tsx`.

## Tests

`setMailTransportForTest((server, message) => ...)` captures mail instead of sending it.
See `tests/core/mail-system.test.ts`.
