// Parse only transport envelopes, never tags in normal text, model output, or tool results.
// Return counts and evidence to the caller. Nothing in this module writes or sends.
const reply = "mcp__plugin_telegram_telegram__reply";
const source = "plugin:telegram:telegram";
const id = v => typeof v === "string" && /^[1-9]\d*$/.test(v);
function delivery(text) {
  const one = /^sent \(id: ([1-9]\d*)\)$/.exec(text);
  if (one) return [one[1]];
  const many = /^sent ([2-9]\d*|1\d+) parts \(ids: ([1-9]\d*(?:, [1-9]\d*)+)\)$/.exec(text);
  if (!many) return null;
  const ids = many[2].split(", ");
  return ids.length === Number(many[1]) && new Set(ids).size === ids.length ? ids : null;
}
function envelope(s) {
  const m = /^<channel ([a-z_]+="[^"<>]*"(?:\s+[a-z_]+="[^"<>]*")*)>([\s\S]*)<\/channel>$/.exec(s.trim());
  if (!m || /<\/?channel\b/i.test(m[2])) return null;
  const a = Object.create(null);
  for (const [, k, v] of m[1].matchAll(/([a-z_]+)="([^"]*)"/g)) {
    if (k in a) return null;
    a[k] = v;
  }
  if (a.source !== source || !id(a.message_id) || !/^-?[1-9]\d*$/.test(a.chat_id)) return null;
  return { a, body: m[2].trim() };
}
export function classifyAlpha(raw, group) {
  if (!/^-[1-9]\d*$/.test(group ?? "")) throw new Error("Alpha group is not configured");
  const seen = new Set(), pending = new Map(), receipts = new Map(), events = [];
  const count = { groupIn: 0, groupOut: 0, outsideIn: 0, outsideOut: 0, unknown: 0, media: 0 };
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let j;
    try { j = JSON.parse(line); } catch { count.unknown++; continue; }
    if (!j || j.isSidechain || !j.message) continue;
    const parts = Array.isArray(j.message.content) ? j.message.content : [{type:"text",text:j.message.content}];
    if (j.type === "user" && j.origin?.kind === "channel") {
      const tag = parts.length === 1 && parts[0]?.type === "text" && typeof parts[0].text === "string"
        && j.isMeta === true && j.origin.server === source && envelope(parts[0].text);
      if (!tag) { count.unknown++; continue; }
      const {a,body} = tag;
      if (a.chat_id !== group) { count.outsideIn++; continue; }
      if (seen.has(a.message_id) || !Number.isFinite(Date.parse(j.timestamp))) { count.unknown++; continue; }
      seen.add(a.message_id);
      count.groupIn++;
      const media = !!(a.attachment_kind || a.image_path || a.attachment_file_id);
      if (media) count.media++;
      events.push({kind:"telegram_in", ts:j.timestamp, text:body, ids:[a.message_id],
        topic:a.message_thread_id ?? null, sender:a.user || a.user_id, media});
      continue;
    }
    for (const c of parts) {
      if (j.type === "assistant" && c?.type === "tool_use" && c.name === reply) {
        if (typeof c.id !== "string" || !c.id || pending.has(c.id)) { count.unknown++; continue; }
        const dest = String(c.input?.chat_id ?? "");
        if (!/^-?[1-9]\d*$/.test(dest)) { count.unknown++; continue; }
        if (dest !== group) { count.outsideOut++; continue; }
        pending.set(c.id, {ts:j.timestamp, input:c.input});
      }
      if (j.type === "user" && c?.type === "tool_result" && pending.has(c.tool_use_id)) {
        const t = Array.isArray(c.content) ? (c.content.length === 1 ? c.content[0]?.text : null) : c.content;
        const ids = !c.is_error && typeof t === "string" ? delivery(t) : null;
        receipts.set(c.tool_use_id, receipts.has(c.tool_use_id) ? null : ids);
      }
    }
  }
  for (const [key, {ts,input}] of pending) {
    const ids = receipts.get(key);
    if (!ids || !Number.isFinite(Date.parse(ts)) || ids.some(x => seen.has(x))) { count.unknown++; continue; }
    ids.forEach(x => seen.add(x));
    count.groupOut++;
    events.push({kind:"telegram_out", ts, text:typeof input.text === "string" ? input.text.trim() : "",
      ids, topic:input.message_thread_id ?? null, media:!!input.files?.length});
  }
  // A proved destination does not make mixed-context text publishable.
  const mixed = !!(count.outsideIn || count.outsideOut || count.unknown);
  return {count, mixed, events:events.sort((a,b)=>Date.parse(a.ts)-Date.parse(b.ts))};
}
