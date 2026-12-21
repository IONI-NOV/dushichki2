// Sends an e-mail to the customer when an order's status changes to Платена / Изпратена / Отказана.
// Called by a database trigger on public.orders (see migration order_status_email_trigger).
// Secrets: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM. ORDER_HOOK_SECRET.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const TEXT: Record<string, { subject: string; title: string; msg: (o: Record<string, unknown>) => string }> = {
  "Платена": {
    subject: "Получихме плащането за поръчка",
    title: "Получихме плащането ти 💛",
    msg: () =>
      "Благодарим ти! Плащането е получено и започваме изработката. Тя отнема до 7 календарни дни, след което пратката тръгва с куриер и ще ти пишем отново.",
  },
  "Изпратена": {
    subject: "Поръчката ти е изпратена",
    title: "Поръчката ти пътува към теб 📦",
    msg: (o) =>
      `Пратката е предадена на ${esc(o["Куриер"])} (${esc(o["Доставка"])}). Куриерът ще се свърже с теб или ще получиш SMS, когато пристигне.`,
  },
  "Отказана": {
    subject: "Поръчката ти е отказана",
    title: "Поръчката ти е отказана",
    msg: () =>
      "Поръчката ти беше отказана. Ако не очакваш това или имаш въпроси, просто отговори на този имейл и ще ти помогнем.",
  },
};

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const secret = Deno.env.get("ORDER_HOOK_SECRET");
  if (!secret || req.headers.get("x-hook-secret") !== secret) return json({ error: "unauthorized" }, 401);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  let id = "";
  try { id = String((await req.json()).order_id || ""); } catch { /* ignore */ }
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "bad id" }, 400);

  const { data: o, error } = await sb.from("orders").select("*").eq("id", id).maybeSingle();
  if (error) return json({ error: "db" }, 500);
  if (!o) return json({ ok: true, skipped: "no order" });

  const t = TEXT[String(o["Статус"])];
  if (!t) return json({ ok: true, skipped: "status" });
  // Платена с карта през Stripe – клиентът вече е получил потвърждението от order-email (с пълното обобщение).
  if (o["Статус"] === "Платена" && o.stripe_session) return json({ ok: true, skipped: "paid by card" });

  const num = String(o.id).slice(0, 8).toUpperCase();
  const total = (Number(o["Сума_евроцента"]) / 100).toFixed(2);
  const items = (o.items || []).map((it: Record<string, unknown>) =>
    `<li style="margin-bottom:6px"><b>${esc(it["Дреха"])}</b> – ${esc(it["Модел"])} · ${esc(it["Цвят"])} · ${esc(it["Размер"])}</li>`
  ).join("");

  const user = Deno.env.get("SMTP_USER")!;
  const from = Deno.env.get("SMTP_FROM") || user;
  const to = String(o["Имейл"] ?? "").trim().replace(/\s+/g, "");
  const html = `<div style="font-family:Arial,sans-serif;color:#2b2323;max-width:560px">
    <h2 style="color:#DC0A1E">${t.title}</h2>
    <p>Здравей, ${esc(o["Име"])}!</p>
    <p>${t.msg(o)}</p>
    <p>Поръчка <b>${num}</b></p>
    <ul style="padding-left:18px">${items}</ul>
    <p><b>Общо: €${total}</b></p>
    <p>Доставка: ${esc(o["Куриер"])} (${esc(o["Доставка"])}): ${esc(o["Адрес"])}</p>
    <p style="color:#888;font-size:13px">Въпроси? Пиши ни на ${esc(from)}</p></div>`;

  const port = Number(Deno.env.get("SMTP_PORT") || 465);
  const smtp = nodemailer.createTransport({
    host: Deno.env.get("SMTP_HOST") || "smtp.hostinger.com",
    port,
    secure: port === 465,
    auth: { user, pass: Deno.env.get("SMTP_PASS")! },
  });
  try {
    await smtp.sendMail({ from: { name: "Душички", address: from }, to, replyTo: from, subject: `${t.subject} (${num})`, html });
  } catch (e) {
    console.error("smtp", e);
    return json({ error: "smtp" }, 500);
  }
  return json({ ok: true });
});

