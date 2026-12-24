// Sends the "we received your order" e-mail from info@dushichki.com (via SMTP) and a copy to the owner.
// Secrets (Supabase → Edge Functions → Secrets): SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM (optional, defaults to SMTP_USER), OWNER_EMAIL (optional).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";
import QRCode from "npm:qrcode@1.5.4";

// ДАННИ НА ТЪРГОВЕЦА – попълни след регистрацията на фирмата (излизат в подвала на писмото).
const SELLER = { name: "„Душички“ ЕООД", eik: "209080474", address: "гр. София 1324, жк. Люлин, бл. 722, вх. Б, ет. 2, ап. 24", mol: "Йоан Павлов Иванов" };
const TRADER = `${SELLER.name}, ЕИК ${SELLER.eik}, ${SELLER.address}`;
// Уникален номер на електронния магазин от НАП (Приложение № 33, чл. 52р от Наредба Н-18)
const NAP_SHOP = "RF0009037";

// Дата и час по българско време: { d: "2027-01-05", t: "14:03:09", bg: "05.01.2027" }
function sofia(when: string | Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Sofia", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(when)).map((x) => [x.type, x.value]));
  return { d: `${p.year}-${p.month}-${p.day}`, t: `${p.hour}:${p.minute}:${p.second}`, bg: `${p.day}.${p.month}.${p.year}` };
}

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const RED = "#DC0A1E";
const row = (label: string, value: string) =>
  value ? `<tr><td style="padding:4px 0;color:#8a7f7f;font-size:14px;width:110px;vertical-align:top">${label}</td><td style="padding:4px 0;font-size:14px;color:#2b2323">${value}</td></tr>` : "";

const layout = (title: string, intro: string, content: string, footer: string) => `<!DOCTYPE html>
<html lang="bg"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f6f3ef;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f6f3ef;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background:#ffffff;border-radius:12px;">
<tr><td align="center" style="padding:28px 32px 4px 32px;"><a href="https://dushichki.com" style="font-size:26px;font-weight:bold;color:#2b2323;text-decoration:none;">Душички</a></td></tr>
<tr><td style="padding:16px 32px 0 32px;color:#2b2323;">
<h1 style="margin:0 0 12px 0;font-size:22px;text-align:center;color:${RED};">${title}</h1>
<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;text-align:center;">${intro}</p>
</td></tr>
<tr><td style="padding:0 32px 8px 32px;">${content}</td></tr>
<tr><td style="padding:16px 32px 28px 32px;border-top:1px solid #eeeae5;color:#9a9090;font-size:12px;line-height:1.6;text-align:center;">${footer}</td></tr>
</table></td></tr></table></body></html>`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  let id = "";
  try { id = String((await req.json()).order_id || ""); } catch { /* ignore */ }
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "bad id" }, 400);

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // Кога се праща писмо:
  //  - платена поръчка (Stripe) – веднъж, без срок;
  //  - поръчка без плащане (Stripe изключен) – веднъж и само до 15 мин. след поръчката.
  // Поръчка, тръгнала към Stripe (има stripe_session), но още неплатена, не получава писмо.
  const { data: cur, error: e1 } = await sb.from("orders")
    .select("Статус, Дата, stripe_session, Писмо_изпратено").eq("id", id).maybeSingle();
  if (e1) return json({ error: "db" }, 500);
  if (!cur || cur["Писмо_изпратено"]) return json({ ok: true, skipped: true });
  const paid = cur["Статус"] === "Платена";
  const fresh = Date.now() - new Date(cur["Дата"]).getTime() < 15 * 60 * 1000;
  if (!paid && !(fresh && !cur.stripe_session && cur["Статус"] === "Нова")) return json({ ok: true, skipped: true });

  const { data: rows, error } = await sb.from("orders")
    .update({ "Писмо_изпратено": true })
    .eq("id", id).eq("Писмо_изпратено", false)
    .select("*");
  if (error) return json({ error: "db" }, 500);
  if (!rows || !rows.length) return json({ ok: true, skipped: true });
  const o = rows[0];

  const num = String(o.id).slice(0, 8).toUpperCase();
  const total = (Number(o["Сума_евроцента"]) / 100).toFixed(2);
  const date = new Date(o["Дата"]).toLocaleDateString("bg-BG", { timeZone: "Europe/Sofia" });

  const items = (o.items || []).map((it: Record<string, unknown>) => {
    const extra = [
      it["Текст"] ? `Текст: ${esc(it["Текст"])}` : "",
      it["Ореол"] ? `Ореол/крила: ${esc(it["Ореол"])}${it["За_кого"] ? ` за ${esc(it["За_кого"])}` : ""}` : "",
      it["История"] ? `История: ${esc(it["История"])}` : "",
      it["Бележки"] ? `Бележки: ${esc(it["Бележки"])}` : "",
    ].filter(Boolean).join("<br>");
    return `<tr><td style="padding:12px 0;border-bottom:1px solid #f0ebe6;vertical-align:top;">
      <div style="font-size:15px;font-weight:bold;color:#2b2323;">${esc(it["Дреха"])}${it["Модел"] ? ` – ${esc(it["Модел"])}` : ""}</div>
      <div style="font-size:13px;color:#8a7f7f;margin-top:2px;">Цвят: ${esc(it["Цвят"])} · Размер: ${esc(it["Размер"])}</div>
      ${extra ? `<div style="font-size:13px;color:#5a5050;margin-top:6px;line-height:1.5;">${extra}</div>` : ""}
    </td><td style="padding:12px 0 12px 12px;border-bottom:1px solid #f0ebe6;text-align:right;vertical-align:top;font-size:15px;white-space:nowrap;">${it["Цена_евро"] != null ? `€${esc(it["Цена_евро"])}` : ""}</td></tr>`;
  }).join("");

  const summary = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#faf7f4;border-radius:8px;margin-bottom:16px;">
      <tr><td style="padding:14px 16px;font-size:14px;color:#2b2323;">Номер на поръчка: <b style="font-size:16px;">${num}</b><br><span style="color:#8a7f7f;">Дата: ${esc(date)}</span></td></tr>
    </table>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">${items}
      <tr><td style="padding:14px 0;font-size:16px;font-weight:bold;">Общо за артикулите</td>
          <td style="padding:14px 0;text-align:right;font-size:16px;font-weight:bold;color:${RED};">€${total}</td></tr>
    </table>
    <h3 style="margin:16px 0 6px 0;font-size:15px;color:#2b2323;">Доставка</h3>
    <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-bottom:8px;">
      ${row("Получател", `${esc(o["Име"])} ${esc(o["Фамилия"])}`)}
      ${row("Телефон", esc(o["Телефон"]))}
      ${row("Куриер", `${esc(o["Куриер"])} (${esc(o["Доставка"])})`)}
      ${row("Адрес", esc(o["Адрес"]))}
    </table>
    ${o["Снимка"] ? `<p style="font-size:14px;">Снимка: <a href="${esc(o["Снимка"])}" style="color:${RED};">отвори</a></p>` : ""}`;

  const user = Deno.env.get("SMTP_USER")!;
  const from = Deno.env.get("SMTP_FROM") || user; // e.g. info@dushichki.com when SMTP_USER is a Brevo login
  const to = String(o["Имейл"] ?? "").trim().replace(/\s+/g, "");
  const port = Number(Deno.env.get("SMTP_PORT") || 465);
  const smtp = nodemailer.createTransport({
    host: Deno.env.get("SMTP_HOST") || "smtp.hostinger.com",
    port,
    secure: port === 465,
    auth: { user, pass: Deno.env.get("SMTP_PASS")! },
  });

  // Законова бележка за клиента (персонализирани стоки, гаранция, Общи условия)
  const legalNote = `<p style="margin:0 0 8px 0;">Това писмо е потвърждение за поръчката и съдържа нейното обобщение. Продуктите се изработват по твоя снимка и избор, затова <b>нямаш право да се откажеш от договора</b> (чл. 57 от Закона за защита на потребителите). Законовата 2-годишна гаранция при дефект или несъответствие остава.</p>
    <p style="margin:0 0 8px 0;"><a href="https://dushichki.com" style="color:#9a9090;">Общи условия и Политика за поверителност</a> – в подвала на сайта (dushichki.com).</p>
    ${TRADER ? `<p style="margin:0 0 8px 0;">${esc(TRADER)}</p>` : ""}`;

  // Фактура (ако е поискана и поръчката е платена) – пореден номер от таблица invoices.
  let invoiceHtml = "";
  const inv = o["Фактура"] as Record<string, string> | null;
  if (paid && inv) {
    // Тестово плащане (sandbox) – образец без номер; не е истинска фактура и не влиза в номерацията.
    const { data: invRow } = o.stripe_test ? { data: { id: 0, created_at: o["Платено_на"] } } : await sb.from("invoices").select("id, created_at").eq("order_id", id).maybeSingle();
    if (invRow) {
      const no = o.stripe_test ? "ТЕСТ (образец, невалидна)" : String(invRow.id).padStart(10, "0");
      const d = new Date(o["Платено_на"] || invRow.created_at).toLocaleDateString("bg-BG", { timeZone: "Europe/Sofia" });
      const eur2 = (c: number) => "€" + (c / 100).toFixed(2);
      // Цени по сървърния ценоразпис (както в функцията checkout), не от браузъра.
      const PRICE: Record<string, number> = { "Худи": 4999, "Блуза": 4199, "Тениска": 3499 };
      const priceOf = (it: Record<string, unknown>) => (PRICE[String(it["Дреха"])] || 0) + (String(it["Текст"] || "").trim() ? 100 : 0);
      const ship = ({ "До офис": 269, "До адрес": 528 } as Record<string, number>)[String(o["Доставка"])] ?? 0;
      const lines = (o.items || []).map((it: Record<string, unknown>) =>
        `<tr><td style="padding:4px 0;border-bottom:1px solid #eee">${esc(it["Дреха"])} – ${esc(it["Модел"])} (${esc(it["Цвят"])}, ${esc(it["Размер"])})${it["Текст"] ? ", с текст" : ""}</td><td style="padding:4px 6px;text-align:center;border-bottom:1px solid #eee">1</td><td style="padding:4px 0;text-align:right;border-bottom:1px solid #eee">${eur2(priceOf(it))}</td></tr>`).join("")
        + (ship ? `<tr><td style="padding:4px 0;border-bottom:1px solid #eee">Доставка – ${esc(o["Куриер"])}, ${esc(String(o["Доставка"]).toLowerCase())}</td><td style="padding:4px 6px;text-align:center;border-bottom:1px solid #eee">1</td><td style="padding:4px 0;text-align:right;border-bottom:1px solid #eee">${eur2(ship)}</td></tr>` : "");
      invoiceHtml = `
    <div style="border:1px solid #ddd;border-radius:8px;padding:16px;margin:16px 0;font-size:13px;color:#2b2323">
      <div style="font-size:18px;font-weight:bold;text-align:center">ФАКТУРА № ${no}</div>
      <div style="text-align:center;color:#8a7f7f;margin-bottom:12px">Оригинал · Дата на издаване и на данъчното събитие: ${esc(d)}</div>
      <table role="presentation" width="100%" style="font-size:13px;margin-bottom:10px"><tr>
        <td style="vertical-align:top;width:50%;padding-right:8px"><b>Доставчик</b><br>${esc(SELLER.name)}<br>ЕИК ${esc(SELLER.eik)}<br>${esc(SELLER.address)}<br>МОЛ: ${esc(SELLER.mol)}</td>
        <td style="vertical-align:top;width:50%"><b>Получател</b><br>${esc(inv.name)}<br>ЕИК/ЕГН ${esc(inv.eik)}<br>${esc(inv.address)}${inv.mol ? `<br>МОЛ: ${esc(inv.mol)}` : ""}</td>
      </tr></table>
      <table role="presentation" width="100%" style="font-size:13px;border-collapse:collapse">
        <tr><th style="text-align:left;border-bottom:1px solid #ccc">Описание</th><th style="border-bottom:1px solid #ccc">К-во</th><th style="text-align:right;border-bottom:1px solid #ccc">Стойност</th></tr>
        ${lines}
        <tr><td colspan="2" style="padding:6px 0;font-weight:bold">Сума за плащане</td><td style="padding:6px 0;text-align:right;font-weight:bold">€${total}</td></tr>
      </table>
      <p style="margin:8px 0 0 0">Не се начислява ДДС – основание: чл. 113, ал. 9 от ЗДДС.<br>Начин на плащане: с банкова карта (Stripe), платено на ${esc(d)}${o.stripe_payment ? ` · Трансакция: ${esc(o.stripe_payment)}` : ""}<br>Поръчка № ${num}</p>
    </div>`;
    }
  }

  // ЕЛЕКТРОННА БЕЛЕЖКА по Наредба Н-18 (алтернативен режим, чл. 52о) – само за платени поръчки.
  // Истинско плащане: пореден 10-цифрен номер от таблица receipts. Тестово (sandbox): „ТЕСТ“, без номер, не се отчита.
  let receiptHtml = "";
  let qrPng: Buffer | null = null; // nodemailer иска Buffer
  if (paid) {
    let rc: { id: number; issued_at: string; payment_ref: string; amount_cents: number } | null = null;
    if (o.stripe_test) rc = { id: 0, issued_at: o["Платено_на"] || new Date().toISOString(), payment_ref: String(o.stripe_payment || o.stripe_session || ""), amount_cents: Number(o["Сума_евроцента"]) };
    else {
      const { data } = await sb.from("receipts").select("id, issued_at, payment_ref, amount_cents").eq("order_id", id).maybeSingle();
      rc = data;
      if (!rc) console.error("receipt missing for paid live order", id);
    }
    if (rc) {
      const no = o.stripe_test ? "ТЕСТ – невалиден документ" : String(rc.id).padStart(10, "0");
      const when = sofia(rc.issued_at);
      const amount = (rc.amount_cents / 100).toFixed(2);
      // QR (Приложение 18а): номер на е-магазина*номер на поръчката*номер на трансакцията*дата*час*сума
      const qrText = [NAP_SHOP, num, rc.payment_ref, when.d, when.t, amount].join("*");
      try { qrPng = (await QRCode.toBuffer(qrText, { width: 240, margin: 1, errorCorrectionLevel: "M" })) as Buffer; } catch (e) { console.error("qr", e); }
      const e2 = (c: number) => (c / 100).toFixed(2).replace(".", ",") + " €";
      const PRICE: Record<string, number> = { "Худи": 4999, "Блуза": 4199, "Тениска": 3499 };
      const priceOf = (it: Record<string, unknown>) => (PRICE[String(it["Дреха"])] || 0) + (String(it["Текст"] || "").trim() ? 100 : 0);
      const ship = ({ "До офис": 269, "До адрес": 528 } as Record<string, number>)[String(o["Доставка"])] ?? 0;
      const lines: [string, number][] = (o.items || []).map((it: Record<string, unknown>) =>
        [`${it["Дреха"]} – ${it["Модел"]} (${it["Цвят"]}, ${it["Размер"]})${String(it["Текст"] || "").trim() ? ", с текст" : ""}`, priceOf(it)] as [string, number]);
      if (ship) lines.push([`Доставка – ${o["Куриер"]}, ${String(o["Доставка"]).toLowerCase()}`, ship]);
      const th = "padding:8px 6px;font-size:11px;color:#6b6b6b;text-transform:uppercase;text-align:left;background:#f4f4f6";
      const td = "padding:8px 6px;font-size:13px;border-bottom:1px solid #eee;vertical-align:top";
      const rowsHtml = lines.map(([n, c], i) => `<tr><td style="${td};color:#999">${i + 1}</td><td style="${td}">${esc(n)}</td><td style="${td};text-align:center">1</td><td style="${td};text-align:right;white-space:nowrap">${e2(c)}</td><td style="${td};text-align:center">А</td><td style="${td};text-align:right;white-space:nowrap">${e2(c)}</td></tr>`).join("");
      const box = "background:#f4f4f6;border-radius:6px;padding:12px;font-size:12px;line-height:1.6;color:#444;vertical-align:top";
      const lbl = "font-size:10px;color:#888;text-transform:uppercase";
      receiptHtml = `
    <div style="border:1px solid #e3e3e3;border-radius:10px;padding:20px;margin:20px 0;color:#222;font-family:Arial,Helvetica,sans-serif">
      ${o.stripe_test ? `<div style="background:#fff3cd;color:#7a5b00;border-radius:6px;padding:8px;font-size:12px;text-align:center;margin-bottom:12px">ТЕСТОВО ПЛАЩАНЕ (sandbox) – това не е валиден документ и не се отчита пред НАП.</div>` : ""}
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
        <td style="vertical-align:top"><div style="font-size:20px;font-weight:bold;letter-spacing:.5px">ЕЛЕКТРОННА БЕЛЕЖКА</div>
          <div style="font-size:14px;color:#555;margin-top:4px">№ ${esc(no)} – ${when.bg} г., ${when.t} ч.</div></td>
        <td style="width:120px;text-align:right;vertical-align:top">${qrPng ? `<img src="cid:qr-receipt" width="110" height="110" alt="QR код" style="display:block;margin-left:auto">` : ""}</td>
      </tr></table>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:14px 0"><tr>
        <td style="${box};width:50%"><div style="${lbl}">Доставчик</div><b>${esc(SELLER.name)}</b><br>ЕИК: ${esc(SELLER.eik)}<br>Адрес: ${esc(SELLER.address)}<br>Имейл: ${esc(from)}</td>
        <td style="width:10px"></td>
        <td style="${box};width:50%"><div style="${lbl}">Клиент</div><b>${esc(o["Име"])} ${esc(o["Фамилия"])}</b><br>${o["Адрес"] ? `Адрес: ${esc(o["Адрес"])}<br>` : ""}Имейл: ${esc(to)}</td>
      </tr></table>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">
        <tr><th style="${th}">№</th><th style="${th}">Продукт</th><th style="${th};text-align:center">Кол.</th><th style="${th};text-align:right">Ед. цена</th><th style="${th};text-align:center">Дан. група</th><th style="${th};text-align:right">Общо</th></tr>
        ${rowsHtml}
        <tr><td colspan="5" style="padding:10px 6px 2px;font-size:15px;font-weight:bold">Общо</td><td style="padding:10px 6px 2px;text-align:right;font-size:15px;font-weight:bold;color:${RED};white-space:nowrap">${e2(rc.amount_cents)}</td></tr>
        <tr><td colspan="6" style="padding:2px 6px 8px;font-size:11px;color:#777">Не се начислява ДДС – основание: чл. 113, ал. 9 от ЗДДС (данъчна група „А“).</td></tr>
      </table>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f4f6;border-radius:6px;margin-top:8px"><tr>
        <td style="padding:12px;font-size:13px;vertical-align:top;width:50%"><div style="${lbl}">Номер на поръчка</div><b>${esc(num)}</b><div style="${lbl};margin-top:8px">Начин на плащане</div><b>Банкова карта – доставчик на платежни услуги</b><div style="${lbl};margin-top:8px">Номер на трансакция</div><b style="word-break:break-all">${esc(rc.payment_ref)}</b></td>
        <td style="padding:12px;font-size:13px;vertical-align:top;width:50%"><div style="${lbl}">Дата на поръчка</div><b>${sofia(o["Дата"]).bg} г.</b><div style="${lbl};margin-top:8px">Платежен метод</div><b>Stripe</b><div style="${lbl};margin-top:8px">Уникален номер на е-магазина (НАП)</div><b>${NAP_SHOP}</b></td>
      </tr></table>
      <div style="font-size:10px;color:#999;text-align:center;margin-top:10px">Документ по чл. 52о от Наредба № Н-18/2006 г. · dushichki.com</div>
    </div>`;
    }
  }

  const customerHtml = layout(
    paid ? "Благодарим ти! Поръчката ти е платена ❤️" : "Благодарим ти! Получихме поръчката ти ❤️",
    `Здравей, ${esc(o["Име"])}! ${paid ? "Получихме плащането ти с карта." : "Ще се свържем с теб за плащането и потвърждение."} Изработката отнема до 7 календарни дни, след което пратката тръгва с куриер.`,
    receiptHtml + summary + invoiceHtml,
    `${legalNote}<p style="margin:0;">Въпроси? Просто отговори на този имейл или пиши на <a href="mailto:${esc(from)}" style="color:#9a9090;">${esc(from)}</a></p>`,
  );
  const ownerHtml = layout(
    `Нова поръчка ${num}`,
    `От ${esc(o["Име"])} ${esc(o["Фамилия"])} · ${esc(to)}`,
    receiptHtml + summary + invoiceHtml,
    "Автоматично писмо от dushichki.com",
  );

  try {
    await smtp.sendMail({
      from: { name: "Душички", address: from }, to, replyTo: from,
      subject: (o.stripe_test ? "[ТЕСТ] " : "") + (paid ? `Поръчка №${num} е платена` : `Получихме поръчката ти №${num}`),
attachments: qrPng ? [{ filename: "qr.png", content: qrPng, cid: "qr-receipt", contentType: "image/png" }] : undefined,
      html: customerHtml,
    });
    await smtp.sendMail({
      from: { name: "Душички", address: from }, to: Deno.env.get("OWNER_EMAIL") || from, replyTo: to,
      subject: `${o.stripe_test ? "[ТЕСТ] " : ""}${paid ? "Платена" : "Нова"} поръчка ${num} – ${o["Име"]}`,
attachments: qrPng ? [{ filename: "qr.png", content: qrPng, cid: "qr-receipt", contentType: "image/png" }] : undefined,
      html: ownerHtml,
    });
  } catch (e) {
    await sb.from("orders").update({ "Писмо_изпратено": false }).eq("id", id); // allow a retry
    console.error("smtp", e);
    return json({ error: "smtp" }, 500);
  }
  return json({ ok: true });
});

