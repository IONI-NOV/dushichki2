// Webhook от Stripe (Developers → Webhooks → https://<project>.supabase.co/functions/v1/stripe-webhook).
// Събития: checkout.session.completed, checkout.session.async_payment_succeeded.
// Събитието се проверява, като се изтегли наново от Stripe по номера му с STRIPE_SECRET_KEY –
// така фалшива заявка не може да отбележи поръчка като платена.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const ok = (b: unknown = { received: true }, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return ok({ error: "method" }, 405);
  let evId = "";
  try { evId = String((await req.json()).id || ""); } catch { /* ignore */ }
  if (!/^evt_[A-Za-z0-9_]+$/.test(evId)) return ok({ error: "bad event" }, 400);

  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) return ok({ error: "not configured" }, 500);
  const r = await fetch("https://api.stripe.com/v1/events/" + evId, { headers: { Authorization: "Bearer " + key } });
  if (!r.ok) return ok({ error: "unknown event" }, 400);
  const ev = await r.json();
  if (!["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(ev.type)) return ok();

  const s = ev.data.object;
  const id = String(s.client_reference_id || "");
  if (s.payment_status !== "paid" || !/^[0-9a-f-]{36}$/i.test(id)) return ok();

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data } = await sb.from("orders")
    .update({ "Статус": "Платена", "Платено_на": new Date().toISOString(), stripe_payment: String(s.payment_intent || "") || null, stripe_test: s.livemode === false })
    .eq("id", id).eq("Статус", "Нова").eq("stripe_session", s.id)
    .select("id, Фактура");
  if (data && data.length) {
    // Поискана фактура – получава следващия пореден номер (таблица invoices).
    // Номер се дава само при истинско плащане – тестовите (sandbox) не влизат в номерацията.
    if (data[0]["Фактура"] && s.livemode === true) await sb.from("invoices").insert({ order_id: id });
    // Електронна бележка по Н-18 (чл. 52о) – пореден 10-цифрен номер само при истинско плащане.
    if (s.livemode === true) {
      const { error: re } = await sb.from("receipts").insert({
        order_id: id, order_no: String(id).slice(0, 8).toUpperCase(),
        amount_cents: Number(s.amount_total), payment_ref: String(s.payment_intent || s.id),
      });
      if (re) console.error("receipt", re.message);
    }
    try {
      await fetch(Deno.env.get("SUPABASE_URL") + "/functions/v1/order-email", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order_id: id }),
      });
    } catch (e) { console.error("email", e); }
  }
  return ok();
});
