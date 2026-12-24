// Плащане с карта през Stripe Checkout.
//   { action: "create", order_id, test?, embedded? } -> { client_secret, publishable_key, session_id } (форма в сайта) | { url } | { disabled: true }
//   { action: "confirm", order_id, session_id }  -> { paid, order }
// Цената се смята тук, на сървъра, по данните на поръчката – не се взима от браузъра.
// Secrets (Supabase → Edge Functions → Secrets): STRIPE_SECRET_KEY и STRIPE_PUBLISHABLE_KEY от Stripe (тестови или истински).
// С тестови ключове (sandbox) плащането работи с тестови карти, напр. 4242 4242 4242 4242; с истински ключове – с истински карти.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Същите цени като в lib/data.js (евроцента)
const PRICE: Record<string, number> = { "Худи": 4999, "Блуза": 4199, "Тениска": 3499 };
const TEXT_ADD = 100;
const SHIP: Record<string, number> = { "До офис": 269, "До адрес": 528 };
const ORIGINS = ["https://dushichki.com", "https://www.dushichki.com", "http://localhost:3000", "http://localhost:8000"];

type Order = Record<string, any>;

function priceOrder(o: Order) {
  const lines: { name: string; amount: number }[] = [];
  for (const it of (o.items || []) as Record<string, any>[]) {
    const base = PRICE[String(it["Дреха"])];
    if (!base) throw new Error("unknown product");
    const amount = base + (String(it["Текст"] || "").trim() ? TEXT_ADD : 0);
    const name = `${it["Дреха"]} – ${it["Модел"]} (${it["Цвят"]}, ${it["Размер"]})`.slice(0, 250);
    lines.push({ name, amount });
  }
  const ship = SHIP[String(o["Доставка"])];
  if (ship == null || !lines.length) throw new Error("bad order");
  lines.push({ name: `Доставка – ${o["Куриер"]}, ${String(o["Доставка"]).toLowerCase()}`, amount: ship });
  return { lines, total: lines.reduce((s, l) => s + l.amount, 0) };
}

async function stripe(path: string, init: { method?: string; form?: Record<string, string> } = {}) {
  const key = Deno.env.get("STRIPE_SECRET_KEY")!;
  const r = await fetch("https://api.stripe.com/v1/" + path, {
    method: init.method || (init.form ? "POST" : "GET"),
    headers: { Authorization: "Bearer " + key, ...(init.form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
    body: init.form ? new URLSearchParams(init.form) : undefined,
  });
  const j = await r.json();
  if (!r.ok) { console.error("stripe", path, j?.error?.message); throw new Error("stripe"); }
  return j;
}

// Отбелязва поръчката като платена (само веднъж) и праща потвърдителното писмо.
async function markPaid(sb: ReturnType<typeof createClient>, orderId: string, session: Record<string, any>) {
  if (session.payment_status !== "paid" || session.client_reference_id !== orderId) return false;
  const { data } = await sb.from("orders")
    .update({ "Статус": "Платена", "Платено_на": new Date().toISOString(), stripe_payment: String(session.payment_intent || "") || null, stripe_test: session.livemode === false })
    .eq("id", orderId).eq("Статус", "Нова").eq("stripe_session", session.id)
    .select("id, Фактура");
  if (data && data.length) {
    // Поискана фактура – получава следващия пореден номер (таблица invoices).
    // Номер се дава само при истинско плащане – тестовите (sandbox) не влизат в номерацията.
    if (data[0]["Фактура"] && session.livemode === true) await sb.from("invoices").insert({ order_id: orderId });
    // Електронна бележка по Н-18 (чл. 52о) – пореден 10-цифрен номер само при истинско плащане.
    if (session.livemode === true) {
      const { error: re } = await sb.from("receipts").insert({
        order_id: orderId, order_no: String(orderId).slice(0, 8).toUpperCase(),
        amount_cents: Number(session.amount_total), payment_ref: String(session.payment_intent || session.id),
      });
      if (re) console.error("receipt", re.message);
    }
    try {
      await fetch(Deno.env.get("SUPABASE_URL") + "/functions/v1/order-email", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order_id: orderId }),
      });
    } catch (e) { console.error("email", e); }
  }
  return true;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  let body: Record<string, any> = {};
  try { body = await req.json(); } catch { /* ignore */ }
  const id = String(body.order_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "bad id" }, 400);

  const key = Deno.env.get("STRIPE_SECRET_KEY") || "";
  const testKey = key.split("_")[1] === "test"; // тестов ключ от sandbox
  if (!key) return json({ disabled: true });

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: o } = await sb.from("orders").select("*").eq("id", id).maybeSingle();
  if (!o) return json({ error: "Поръчката не е намерена." }, 404);
  const num = String(o.id).slice(0, 8).toUpperCase();

  try {
    if (body.action === "confirm") {
      const sid = String(body.session_id || "");
      if (!/^cs_[A-Za-z0-9_]+$/.test(sid) || sid !== o.stripe_session) return json({ paid: o["Статус"] === "Платена", order: num });
      const s = await stripe("checkout/sessions/" + sid);
      await markPaid(sb, id, s);
      const { data: again } = await sb.from("orders").select("Статус").eq("id", id).single();
      return json({ paid: again?.["Статус"] === "Платена", order: num });
    }

    if (body.action !== "create") return json({ error: "action" }, 400);
    if (o["Статус"] !== "Нова") return json({ error: "Тази поръчка вече е платена или приключена." }, 409);
    if (Date.now() - new Date(o["Дата"]).getTime() > 60 * 60 * 1000) return json({ error: "Поръчката е изтекла. Направи я отново." }, 409);

    // Стара отворена сесия за същата поръчка – затваря се, за да не може да се плати два пъти.
    if (o.stripe_session) {
      const old = await stripe("checkout/sessions/" + o.stripe_session);
      if (old.payment_status === "paid") return json({ error: "Тази поръчка вече е платена." }, 409);
      if (old.status === "open") await stripe("checkout/sessions/" + o.stripe_session + "/expire", { form: {} });
    }
    // Вградена форма в сайта, ако е зададен публичният ключ (STRIPE_PUBLISHABLE_KEY); иначе – страница на Stripe.
    const pk = Deno.env.get("STRIPE_PUBLISHABLE_KEY") || "";
    const embedded = body.embedded === true && pk.startsWith("pk_") && (pk.split("_")[1] === "test") === testKey;

    const { lines, total } = priceOrder(o);
    if (total !== Number(o["Сума_евроцента"])) await sb.from("orders").update({ "Сума_евроцента": total }).eq("id", id);

    const origin = ORIGINS.includes(req.headers.get("origin") || "") ? req.headers.get("origin")! : ORIGINS[0];
    const form: Record<string, string> = {
      mode: "payment",
      // само банкова карта (вкл. Apple Pay / Google Pay с карта) – алтернативният режим по Н-18 е за плащания с карта
      "allowed_payment_method_types[0]": "card",
      locale: "bg",
      client_reference_id: id,
      customer_email: String(o["Имейл"] || ""),
      "metadata[order_id]": id,
      "payment_intent_data[metadata][order_id]": id,
      "payment_intent_data[description]": `Поръчка ${num} – Душички`,
    };
    const back = `${origin}/?paid=${id}&session_id={CHECKOUT_SESSION_ID}`;
    if (embedded) {
      form.ui_mode = "embedded_page";
      form.return_url = back;
      form.redirect_on_completion = "if_required"; // карта – без пренасочване; банкови методи – връщат се на back
    } else {
      form.success_url = back;
      form.cancel_url = `${origin}/?canceled=1`;
    }
    lines.forEach((l, i) => {
      form[`line_items[${i}][quantity]`] = "1";
      form[`line_items[${i}][price_data][currency]`] = "eur";
      form[`line_items[${i}][price_data][unit_amount]`] = String(l.amount);
      form[`line_items[${i}][price_data][product_data][name]`] = l.name;
    });
    let s;
    try { s = await stripe("checkout/sessions", { form }); } catch (e) {
      if (!embedded) throw e;
      form.ui_mode = "embedded"; // по-стара версия на API-то
      s = await stripe("checkout/sessions", { form });
    }
    await sb.from("orders").update({ stripe_session: s.id }).eq("id", id).eq("Статус", "Нова");
    if (embedded) return json({ client_secret: s.client_secret, publishable_key: pk, session_id: s.id });
    return json({ url: s.url });
  } catch (e) {
    console.error(e);
    return json({ error: "Плащането не можа да започне. Опитай пак след малко." }, 502);
  }
});
