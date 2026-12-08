/**
 * An email blast as a stack of modules, the way HubSpot's and Mailchimp's editors build one (Jonathan, Dec 8, 2026: "I want to be
 * able to edit the email template and make it nice. Right now it's in HTML format. I want it to work more like my HubSpot
 * emailer"). The design is data (a list of blocks and a few colours); `renderDesign` turns it into the table-based, inline-styled
 * HTML mail clients need, Outlook included. The design travels inside that HTML as a trailing comment, so a template, a blast's
 * own copy and a duplicate all carry it without a second column, and `readDesign` gets it back for the designer.
 * `stripDesign` takes the comment off where an email leaves the CRM.
 *
 * Pure: no database, no DOM. The designer (src/components/blast-designer.tsx) and the sender both use it.
 */

export type Align = "left" | "center" | "right";
export type Pad = { t: number; b: number; x: number };
type Base = { id: string; bg?: string; pad?: Pad };
export type TextBlock = Base & { type: "text"; html: string };
export type ImageBlock = Base & { type: "image"; src: string; alt: string; href?: string; width: number; align: Align };
export type ButtonBlock = Base & { type: "button"; label: string; href: string; color: string; textColor: string; radius: number; align: Align };
export type DividerBlock = Base & { type: "divider"; color: string; thickness: number };
export type SpacerBlock = Base & { type: "spacer"; height: number };
export type HtmlBlock = Base & { type: "html"; html: string };
export type Block = TextBlock | ImageBlock | ButtonBlock | DividerBlock | SpacerBlock | HtmlBlock;
export type BlockType = Block["type"];
export type Design = { v: 1; pageBg: string; contentBg: string; text: string; link: string; font: string; preheader: string; blocks: Block[] };

export const WIDTH = 600;
export const FONTS: { label: string; css: string }[] = [
  { label: "Helvetica / Arial", css: "Helvetica,Arial,sans-serif" },
  { label: "Georgia", css: "Georgia,'Times New Roman',serif" },
  { label: "Calibri", css: "Calibri,Arial,sans-serif" },
  { label: "Verdana", css: "Verdana,Geneva,sans-serif" },
];
/** The firm's colours, offered as swatches: the logo's light blue and cream, ink, and the neutrals an email uses. */
export const SWATCHES = ["#bcd4ea", "#fffbdf", "#1a2321", "#ffffff", "#f2f4f6", "#eef4fa", "#5b8bbf", "#6b716e", "#b91c1c"];

const DEFAULT_PAD: Record<BlockType, Pad> = { text: { t: 12, b: 4, x: 40 }, image: { t: 0, b: 0, x: 0 }, button: { t: 12, b: 20, x: 40 }, divider: { t: 10, b: 10, x: 40 }, spacer: { t: 0, b: 0, x: 0 }, html: { t: 0, b: 0, x: 0 } };
export const padOf = (b: Block): Pad => b.pad ?? DEFAULT_PAD[b.type];

let seq = 0;
export const newId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A fresh module of a kind, as it lands when dragged onto the email. */
export function newBlock(type: BlockType): Block {
  const id = newId();
  if (type === "text") return { id, type, html: "<p>Write here.</p>" };
  if (type === "image") return { id, type, src: "", alt: "", width: WIDTH, align: "center" };
  if (type === "button") return { id, type, label: "INQUIRE", href: "mailto:info@rjlcapadvisors.com", color: "#1a2321", textColor: "#ffffff", radius: 6, align: "center" };
  if (type === "divider") return { id, type, color: "#1a2321", thickness: 1 };
  if (type === "spacer") return { id, type, height: 24 };
  return { id, type: "html", html: "<!-- your own HTML -->" };
}

// ---------- the look of words inside a Text module: one table drives the designer's canvas and the email ----------

type Styles = Record<string, string>;
/** What each tag looks like unless the person styled it otherwise. Font and colours come from the design. */
export function textStyles(d: Pick<Design, "font" | "text" | "link">): Record<string, Styles> {
  const f = { "font-family": d.font, color: d.text };
  return {
    p: { margin: "0 0 14px 0", "font-size": "15px", "line-height": "1.55", ...f },
    h1: { margin: "0 0 10px 0", "font-size": "24px", "line-height": "1.25", "font-weight": "bold", ...f },
    h2: { margin: "0 0 12px 0", "font-size": "21px", "line-height": "1.4", "font-weight": "normal", ...f },
    h3: { margin: "0 0 4px 0", "font-size": "11px", "line-height": "1.4", "font-weight": "bold", "letter-spacing": "2px", ...f },
    ul: { margin: "0 0 14px 22px", padding: "0", "list-style-type": "disc", ...f },
    ol: { margin: "0 0 14px 22px", padding: "0", "list-style-type": "decimal", ...f },
    li: { margin: "0 0 4px 0", "font-size": "15px", "line-height": "1.55", ...f },
    a: { color: d.link, "text-decoration": "underline" },
  };
}
const cssOf = (s: Styles) => Object.entries(s).map(([k, v]) => `${k}:${v}`).join(";");
/** The same look as a stylesheet, scoped to a class, for the designer's canvas (the stored words stay free of our styles). */
export const textCss = (d: Pick<Design, "font" | "text" | "link">, scope: string) => Object.entries(textStyles(d)).map(([tag, s]) => `${scope} ${tag}{${cssOf(s)}}`).join("\n");

const parseStyle = (s: string): [string, string][] => s.split(";").map((x) => x.trim()).filter(Boolean).map((x) => { const i = x.indexOf(":"); return [x.slice(0, i).trim().toLowerCase(), x.slice(i + 1).trim()] as [string, string]; }).filter(([k]) => k);
/** Put the look on every tag, inline, because mail clients read nothing else. What a tag already carries wins; running it twice changes nothing. */
export function inlineText(html: string, d: Pick<Design, "font" | "text" | "link">): string {
  const styles = textStyles(d);
  return html.replace(/<(p|h1|h2|h3|ul|ol|li|a)(\s[^>]*)?>/gi, (_m, tag: string, attrs: string = "") => {
    const base = styles[tag.toLowerCase()];
    const sm = attrs.match(/\sstyle="([^"]*)"/i);
    const own = sm ? parseStyle(sm[1]) : [];
    const has = new Set(own.map(([k]) => k));
    // a shorthand the person set covers its long forms: "margin" stands for margin-bottom and the rest
    const covered = (k: string) => has.has(k) || [...has].some((h) => h.startsWith(`${k}-`) || k.startsWith(`${h}-`));
    const merged = [...Object.entries(base).filter(([k]) => !covered(k)), ...own];
    const style = ` style="${merged.map(([k, v]) => `${k}:${v}`).join(";")}"`;
    return `<${tag.toLowerCase()}${sm ? attrs.replace(sm[0], style) : `${attrs}${style}`}>`;
  });
}

// ---------- the design to an email ----------

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const PREHEADER_STYLE = "display:none;font-size:1px;color:#f6f9fc;line-height:1px;max-height:0;overflow:hidden";

/** One module as a table row of the email. The designer shows these very rows, so the canvas is the email. */
export function blockRow(b: Block, d: Design): string {
  const p = padOf(b);
  const bg = b.bg || "";
  const cell = (inner: string, align: Align = "left", extra = "") => `<tr><td align="${align}"${bg ? ` bgcolor="${bg}"` : ""} style="padding:${p.t}px ${p.x}px ${p.b}px ${p.x}px;${bg ? `background:${bg};` : ""}font-family:${d.font};color:${d.text};${extra}">${inner}</td></tr>`;
  if (b.type === "text") return cell(inlineText(b.html, d), "left", "font-size:15px;line-height:1.55;");
  if (b.type === "image") {
    if (!b.src) return cell(`<div style="padding:28px 0;border:1px dashed #9aa3a0;font-size:13px;color:#6b716e;text-align:center">Image: upload a picture or paste its address</div>`, "center");
    const w = Math.max(20, Math.min(WIDTH - 2 * p.x, Math.round(b.width)));
    const margin = b.align === "center" ? "margin:0 auto;" : b.align === "right" ? "margin:0 0 0 auto;" : "";
    const img = `<img src="${esc(b.src)}" alt="${esc(b.alt)}" width="${w}" style="display:block;width:100%;max-width:${w}px;height:auto;border:0;outline:none;text-decoration:none;${margin}">`;
    return cell(b.href ? `<a href="${esc(b.href)}" style="text-decoration:none">${img}</a>` : img, b.align, "font-size:0;line-height:0;");
  }
  if (b.type === "button") {
    const a = `<a href="${esc(b.href)}" style="display:inline-block;padding:12px 26px;font-family:${d.font};font-size:13px;line-height:1.2;letter-spacing:2px;font-weight:bold;color:${b.textColor};text-decoration:none">${esc(b.label)}</a>`;
    const m = b.align === "center" ? "margin:0 auto" : b.align === "right" ? "margin:0 0 0 auto" : "margin:0";
    return cell(`<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${b.align}" style="${m}"><tr><td bgcolor="${b.color}" style="background:${b.color};border-radius:${b.radius}px">${a}</td></tr></table>`, b.align);
  }
  if (b.type === "divider") return cell(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:${b.thickness}px solid ${b.color};font-size:0;line-height:0" height="0">&nbsp;</td></tr></table>`);
  if (b.type === "spacer") return `<tr><td height="${b.height}"${bg ? ` bgcolor="${bg}"` : ""} style="height:${b.height}px;font-size:0;line-height:0;${bg ? `background:${bg};` : ""}">&nbsp;</td></tr>`;
  return cell(b.html);
}

const MARK = "rjl-blast-design:";
const MARK_RE = /\s*<!--rjl-blast-design:([A-Za-z0-9+/=]+)-->\s*/;
const toB64 = (s: string) => { const bytes = new TextEncoder().encode(s); let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };
const fromB64 = (b: string) => new TextDecoder().decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));

/** The whole email: preview text, the page, the 600px column of modules, and the design itself as a trailing comment. */
export function renderDesign(d: Design): string {
  const rows = d.blocks.map((b) => blockRow(b, d)).join("\n");
  return [
    d.preheader.trim() ? `<div style="${PREHEADER_STYLE}">${esc(d.preheader.trim())}</div>` : "",
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${d.pageBg}" style="background:${d.pageBg};margin:0;padding:0"><tr><td align="center" style="padding:24px 8px">`,
    `<table role="presentation" width="${WIDTH}" cellpadding="0" cellspacing="0" border="0" bgcolor="${d.contentBg}" style="width:100%;max-width:${WIDTH}px;background:${d.contentBg};font-family:${d.font};color:${d.text}">`,
    rows,
    `</table></td></tr></table>`,
    `<!--${MARK}${toB64(JSON.stringify(d))}-->`,
  ].filter(Boolean).join("\n");
}

/** The design an email was made from, or null when it was written as HTML by hand. */
export function readDesign(html: string | null | undefined): Design | null {
  const m = (html ?? "").match(MARK_RE);
  if (!m) return null;
  try {
    const d = JSON.parse(fromB64(m[1])) as Design;
    return d && d.v === 1 && Array.isArray(d.blocks) ? d : null;
  } catch {
    return null;
  }
}
export const isDesigned = (html: string | null | undefined) => MARK_RE.test(html ?? "");
/** The email without the design comment: what a reader's mail client is sent. */
export const stripDesign = (html: string) => html.replace(MARK_RE, "\n").trim();

/** Addresses that start at the site ("/email/logo.png", "/api/email-image/x") made whole, for an email that leaves the CRM. */
export function absoluteUrls(html: string, base: string): string {
  const b = base.replace(/\/$/, "");
  return html.replace(/\b(src|href)="\/(?!\/)/g, (_m, attr: string) => `${attr}="${b}/`);
}

// ---------- starting points ----------

export const FOOTER_HTML =
  `<p style="font-size:12px;line-height:1.6;color:#6b716e;text-align:center;margin:0"><a href="mailto:info@rjlcapadvisors.com" style="color:#6b716e">info@rjlcapadvisors.com</a> &middot; D: 516.604.3636 | C: 516.220.0477<br>RJL Capital Advisors, 9 Park Place, Third Floor, Great Neck, NY 11021<br><a href="{{unsubscribeUrl}}" style="color:#6b716e">Unsubscribe</a></p>`;
export const BANNER_SRC = "/email/logo-header.png";
const base = (): Omit<Design, "blocks" | "preheader"> => ({ v: 1, pageBg: "#f2f4f6", contentBg: "#fffbdf", text: "#1a2321", link: "#1a2321", font: FONTS[0].css });

/**
 * The sign-off: three lines of one paragraph, with the sender's own name written in (Jonathan, Dec 8, 2026: "default to my name";
 * the field showed as {{sender.name}} in the designer and typing over it broke the lines apart). The field only when no name is known.
 */
export const signOffHtml = (name?: string | null) =>
  "<p>Best,<br>" + (name?.trim() ? name.trim().replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") : "{{sender.name}}") + "<br>RJL Capital Advisors</p>";

/** A new blast template: the firm's banner, a spotlight heading, the words, a button, the sign-off (in the name of whoever makes it) and the footer. */
export function starterDesign(name?: string | null): Design {
  return {
    ...base(),
    preheader: "",
    blocks: [
      { id: newId(), type: "image", src: BANNER_SRC, alt: "RJL Capital Advisors", width: WIDTH, align: "center", bg: "#bcd4ea" },
      { id: newId(), type: "text", html: `<h1 style="text-align:center">CAPITAL SPOTLIGHT</h1><h2 style="text-align:center">The headline goes here</h2>`, pad: { t: 28, b: 4, x: 40 } },
      { id: newId(), type: "divider", color: "#1a2321", thickness: 1, pad: { t: 6, b: 18, x: 40 } },
      { id: newId(), type: "text", html: "<p>Hi {{contact.firstName|there}},</p><p>Write the email here. Click any part of it to change it, drag a module in from the left, or drag a part up or down.</p>" },
      { id: newId(), type: "button", label: "INQUIRE", href: "mailto:info@rjlcapadvisors.com?subject=Inquiry", color: "#1a2321", textColor: "#ffffff", radius: 6, align: "left" },
      { id: newId(), type: "text", html: signOffHtml(name), pad: { t: 4, b: 16, x: 40 } },
      { id: newId(), type: "text", html: FOOTER_HTML, bg: "#f2f4f6", pad: { t: 18, b: 18, x: 40 } },
    ],
  };
}

const plain = (html: string) =>
  html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h[1-6]|tr|td)>/gi, "\n\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/[ \t]+/g, " ");

/**
 * An email written before the designer (or by hand) opened in it: its words become one Text module, paragraph by paragraph, with
 * the firm's footer under them. Links and merge fields in the words are kept as text; the old layout is not, which is the point.
 */
export function designFromHtml(html: string): Design {
  const pre = html.match(/<div style="display:none[^"]*">([\s\S]*?)<\/div>/i);
  const body = pre ? html.replace(pre[0], "") : html;
  const paras = plain(body).split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p && !/^unsubscribe$/i.test(p));
  const words = paras.map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`).join("") || "<p>Write here.</p>";
  return { ...base(), preheader: pre ? plain(pre[1]).trim() : "", blocks: [{ id: newId(), type: "text", html: words, pad: { t: 28, b: 12, x: 40 } }, { id: newId(), type: "text", html: FOOTER_HTML, bg: "#f2f4f6", pad: { t: 18, b: 18, x: 40 } }] };
}

// ---------- changes the designer makes, as pure steps (so they can be tested) ----------

export const insertAt = (d: Design, block: Block, index: number): Design => ({ ...d, blocks: [...d.blocks.slice(0, index), block, ...d.blocks.slice(index)] });
export const removeBlock = (d: Design, id: string): Design => ({ ...d, blocks: d.blocks.filter((b) => b.id !== id) });
export const patchBlock = (d: Design, id: string, patch: Partial<Block>): Design => ({ ...d, blocks: d.blocks.map((b) => (b.id === id ? ({ ...b, ...patch } as Block) : b)) });
/** Move a module so it sits before the module now at `index` (index = count puts it last). */
export function moveBlock(d: Design, id: string, index: number): Design {
  const from = d.blocks.findIndex((b) => b.id === id);
  if (from < 0) return d;
  const rest = d.blocks.filter((b) => b.id !== id);
  const at = Math.max(0, Math.min(rest.length, index > from ? index - 1 : index));
  return { ...d, blocks: [...rest.slice(0, at), d.blocks[from], ...rest.slice(at)] };
}
export function duplicateBlock(d: Design, id: string): Design {
  const i = d.blocks.findIndex((b) => b.id === id);
  return i < 0 ? d : insertAt(d, { ...d.blocks[i], id: newId() }, i + 1);
}
