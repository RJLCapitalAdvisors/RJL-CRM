import { test } from "node:test";
import assert from "node:assert/strict";
import { absoluteUrls, blockRow, designFromHtml, duplicateBlock, inlineText, insertAt, isDesigned, moveBlock, newBlock, readDesign, removeBlock, renderDesign, starterDesign, stripDesign } from "../src/lib/blast-design";
import { renderForRecipient } from "../src/lib/campaign-render";

const reader = { contactId: "c1", openingLine: null, bodyOverride: null, contact: { firstName: "Dana", lastName: "Reader", email: "dana@example.com", company: { name: "Example Capital" } } };
const asBlast = (bodyHtml: string) => ({ mode: "BLAST", subject: "Hello {{contact.firstName|there}}", bodyHtml, fromName: "Jonathan", replyTo: null, deal: null });

test("a design goes into the email and comes back out of it unchanged", () => {
  const d = { ...starterDesign(), preheader: "Checks 7 to 30MM & up" };
  const html = renderDesign(d);
  assert.ok(isDesigned(html));
  assert.deepEqual(readDesign(html), d);
  // what the reader is sent carries no trace of the designer
  assert.ok(!/rjl-blast-design/.test(stripDesign(html)));
  assert.equal(readDesign(stripDesign(html)), null);
  assert.equal(readDesign("<p>written by hand</p>"), null);
});

test("the email is tables with every style inline, the way mail clients need it", () => {
  const html = stripDesign(renderDesign(starterDesign()));
  assert.ok(!/<style/i.test(html) && !/class=/.test(html));
  assert.match(html, /<table role="presentation" width="600"/);
  assert.match(html, /<h1 style="[^"]*font-size:24px[^"]*text-align:center/); // the look, then what the person set
  assert.match(html, /<p style="margin:0 0 14px 0;font-size:15px/);
  assert.match(html, /<img src="\/email\/logo-header\.png" alt="RJL Capital Advisors" width="600"/);
  assert.match(html, /\{\{unsubscribeUrl\}\}/); // the footer's unsubscribe link, filled in per person
});

test("the look is put on once: styling the same words twice changes nothing, and what the person set wins", () => {
  const d = starterDesign();
  const once = inlineText('<p>One</p><p style="font-size:12px;color:#6b716e">Small</p><ul><li>a</li></ul><a href="https://example.com">x</a>', d);
  assert.equal(inlineText(once, d), once);
  assert.match(once, /<p style="margin:0 0 14px 0;line-height:1\.55;font-family:[^"]*;font-size:12px;color:#6b716e">Small/);
  assert.match(once, /<ul style="[^"]*list-style-type:disc/);
});

test("preview text and words with odd characters survive the trip", () => {
  const d = { ...starterDesign(), preheader: `"Eager" <to> deploy & more — 7–30MM` };
  const back = readDesign(renderDesign(d));
  assert.equal(back?.preheader, d.preheader);
  assert.match(renderDesign(d), /<div style="display:none[^"]*">&quot;Eager&quot; &lt;to&gt; deploy &amp; more/);
});

test("a designed blast goes out as designed: merged per person, no Outlook restyling, whole picture addresses", () => {
  const before = process.env.APP_URL;
  process.env.APP_URL = "https://crm.example.com/";
  try {
    const { subject, html } = renderForRecipient(asBlast(renderDesign(starterDesign())), reader);
    assert.equal(subject, "Hello Dana");
    assert.ok(!/rjl-blast-design/.test(html));
    assert.ok(!/Calibri/.test(html)); // the deal-email font is not laid over a designed email
    assert.match(html, /Hi Dana,/);
    assert.match(html, /src="https:\/\/crm\.example\.com\/email\/logo-header\.png"/);
    assert.match(html, /href="https:\/\/crm\.example\.com\/unsubscribe\//);
    // inside the CRM the preview keeps site-relative pictures, so they load from wherever the CRM is open
    assert.match(renderForRecipient(asBlast(renderDesign(starterDesign())), reader, { keepRelative: true }).html, /src="\/email\/logo-header\.png"/);
  } finally {
    process.env.APP_URL = before;
  }
});

test("an email written by hand still goes out the old way, with the unsubscribe line added when it has none", () => {
  const { html } = renderForRecipient(asBlast("<p>Hi {{contact.firstName|there}}</p>"), reader);
  assert.match(html, /Calibri/);
  assert.match(html, /unsubscribe here/);
});

test("whole addresses: only the ones that start at the site are touched", () => {
  assert.equal(absoluteUrls('<img src="/api/email-image/abc"><a href="/x">a</a><a href="https://other.example.com/y">b</a><a href="mailto:a@example.com">c</a><img src="//cdn.example.com/z.png">', "https://crm.example.com"), '<img src="https://crm.example.com/api/email-image/abc"><a href="https://crm.example.com/x">a</a><a href="https://other.example.com/y">b</a><a href="mailto:a@example.com">c</a><img src="//cdn.example.com/z.png">');
});

test("an older email opened in the designer keeps its words and its preview text, not its layout", () => {
  const old = `<div style="display:none;font-size:1px">Top tier developer</div><table><tr><td><h1>Forward Sale</h1><p>First paragraph.</p><p>Second, with {{sender.name}}.</p><a href="{{unsubscribeUrl}}">Unsubscribe</a></td></tr></table>`;
  const d = designFromHtml(old);
  assert.equal(d.preheader, "Top tier developer");
  assert.equal(d.blocks[0].type, "text");
  const words = (d.blocks[0] as { html: string }).html;
  assert.match(words, /<p>Forward Sale<\/p><p>First paragraph\.<\/p><p>Second, with \{\{sender\.name\}\}\.<\/p>/);
  assert.ok(!/table/.test(words) && !/>Unsubscribe</.test(words)); // the old footer link is replaced by the footer module
  assert.match(renderDesign(d), /\{\{unsubscribeUrl\}\}/);
});

test("modules move, copy and go: dragging a part puts it before the part it was dropped on", () => {
  const d0 = { ...starterDesign(), blocks: [] };
  const a = newBlock("text"), b = newBlock("divider"), c = newBlock("button");
  const d = insertAt(insertAt(insertAt(d0, a, 0), b, 1), c, 2);
  const ids = (x: typeof d) => x.blocks.map((k) => k.id);
  assert.deepEqual(ids(moveBlock(d, c.id, 0)), [c.id, a.id, b.id]); // to the top
  assert.deepEqual(ids(moveBlock(d, a.id, 3)), [b.id, c.id, a.id]); // to the end
  assert.deepEqual(ids(moveBlock(d, a.id, 2)), [b.id, a.id, c.id]); // one down
  assert.deepEqual(ids(moveBlock(d, b.id, 1)), ids(d)); // dropped where it already is
  assert.deepEqual(ids(removeBlock(d, b.id)), [a.id, c.id]);
  const dup = duplicateBlock(d, b.id);
  assert.equal(dup.blocks.length, 4);
  assert.equal(dup.blocks[2].type, "divider");
  assert.notEqual(dup.blocks[2].id, b.id);
});

test("each module is one row of the email", () => {
  const d = starterDesign();
  const btn = blockRow({ ...newBlock("button"), label: "A & B", href: "mailto:x@example.com?subject=Hi" } as never, d);
  assert.match(btn, /<td bgcolor="#1a2321"[^>]*><a href="mailto:x@example\.com\?subject=Hi"[^>]*>A &amp; B<\/a>/);
  assert.match(blockRow({ id: "s", type: "spacer", height: 30 }, d), /<td height="30"/);
  assert.match(blockRow({ id: "v", type: "divider", color: "#1a2321", thickness: 2 }, d), /border-top:2px solid #1a2321/);
  // a picture wider than the room it has is held to the room
  assert.match(blockRow({ id: "i", type: "image", src: "/x.png", alt: "", width: 900, align: "center", pad: { t: 0, b: 0, x: 40 } }, d), /width="520"/);
});

test("the sign-off is one paragraph of three lines, in the sender's name when it is known", async () => {
  const { signOffHtml, starterDesign } = await import("../src/lib/blast-design");
  assert.equal(signOffHtml("Pat Example"), "<p>Best,<br>Pat Example<br>RJL Capital Advisors</p>");
  assert.equal(signOffHtml(null), "<p>Best,<br>{{sender.name}}<br>RJL Capital Advisors</p>");
  assert.ok(starterDesign("Pat Example").blocks.some((b) => b.type === "text" && b.html === signOffHtml("Pat Example")));
});
