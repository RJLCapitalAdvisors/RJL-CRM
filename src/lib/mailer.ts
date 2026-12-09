// Outbound email via Resend's HTTP API. No SDK needed.
// Blasts go through a transactional provider rather than Outlook so bounces,
// unsubscribes, and sending reputation are handled properly.

export type OutboundEmail = {
  to: string;
  subject: string;
  html: string;
  from?: string;
  replyTo?: string;
  headers?: Record<string, string>;
};

export function mailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
}

export async function sendEmail(msg: OutboundEmail): Promise<{ id: string }> {
  const key = process.env.RESEND_API_KEY;
  const from = msg.from ?? process.env.MAIL_FROM;
  if (!key || !from) throw new Error("Email sending is not configured. Set RESEND_API_KEY and MAIL_FROM in .env.");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [msg.to],
      subject: msg.subject,
      html: msg.html,
      reply_to: msg.replyTo ?? process.env.MAIL_REPLY_TO ?? undefined,
      headers: msg.headers,
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Resend ${res.status}: ${text.slice(0, 300)}`);
  }
  const data = (await res.json()) as { id: string };
  return { id: data.id };
}

/** Up to 100 emails in one call (Resend batch). Returns the provider ids in the same order. */
export async function sendBatch(msgs: OutboundEmail[]): Promise<string[]> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!key || !from) throw new Error("Email sending is not configured. Set RESEND_API_KEY and MAIL_FROM in .env.");
  if (msgs.length > 100) throw new Error("A batch is at most 100 emails");
  const res = await fetch("https://api.resend.com/emails/batch", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(msgs.map((m) => ({ from: m.from ?? from, to: [m.to], subject: m.subject, html: m.html, reply_to: m.replyTo ?? process.env.MAIL_REPLY_TO ?? undefined, headers: m.headers }))),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Resend batch ${res.status}: ${text.slice(0, 300)}`);
  }
  const data = (await res.json()) as { data: { id: string }[] };
  return (data.data ?? []).map((d) => d.id);
}

/** Resend writes "2026-12-09 19:18:12.123456+00"; a date the same everywhere needs the T and the full offset. */
export function resendTime(s: string): Date {
  const d = new Date(s.trim().replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));
  if (Number.isNaN(d.getTime())) throw new Error("Resend gave a time that could not be read: " + s.slice(0, 40));
  return d;
}

/** What Resend has accepted from this account, newest first, 100 at a time; `after` is the last id of the page before. */
export async function listSent(after?: string): Promise<{ rows: { id: string; to: string[]; subject: string; createdAt: Date }[]; more: boolean }> {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("Email sending is not configured. Set RESEND_API_KEY in .env.");
  const res = await fetch("https://api.resend.com/emails?limit=100" + (after ? "&after=" + encodeURIComponent(after) : ""), { headers: { Authorization: "Bearer " + key } });
  if (!res.ok) throw new Error("Resend list " + res.status + ": " + (await res.text()).slice(0, 300));
  const data = (await res.json()) as { has_more?: boolean; data?: { id: string; to?: string[]; subject?: string; created_at: string }[] };
  return { rows: (data.data ?? []).map((e) => ({ id: e.id, to: e.to ?? [], subject: e.subject ?? "", createdAt: resendTime(e.created_at) })), more: Boolean(data.has_more) };
}
