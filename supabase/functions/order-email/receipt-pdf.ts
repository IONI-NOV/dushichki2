// PDF „Електронна бележка“ по Наредба Н-18 (чл. 52о) – A4, Open Sans (кирилица).
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "npm:pdf-lib@1.17.1";
import fontkit from "npm:@pdf-lib/fontkit@1.1.1";

// Шрифтът (Open Sans, SIL OFL 1.1, с кирилица) се тегли от сайта и се пази в паметта на функцията.
const FONT_BASE = "https://dushichki.com/fonts/";
const fontCache: Record<string, Uint8Array> = {};
async function font(name: string): Promise<Uint8Array> {
  if (!fontCache[name]) {
    const r = await fetch(FONT_BASE + name);
    if (!r.ok) throw new Error("font " + name + " " + r.status);
    fontCache[name] = new Uint8Array(await r.arrayBuffer());
  }
  return fontCache[name];
}

export type ReceiptData = {
  no: string;            // 10 цифри или „ТЕСТ – невалиден документ“
  dateBg: string;        // 24.12.2026
  time: string;          // 14:03:09
  seller: { name: string; eik: string; address: string; email: string };
  client: { name: string; address: string; email: string };
  lines: { name: string; cents: number }[];
  totalCents: number;
  orderNo: string;
  orderDateBg: string;
  paymentRef: string;
  napShop: string;
  qrPng: Uint8Array | null;
  test: boolean;
};

const eur = (c: number) => (c / 100).toFixed(2).replace(".", ",") + " €";

const INK = rgb(0.13, 0.13, 0.15), GREY = rgb(0.42, 0.42, 0.46), LIGHT = rgb(0.955, 0.957, 0.965);
const LINE = rgb(0.9, 0.9, 0.92), RED = rgb(0.86, 0.04, 0.12);

// Пренася текст по думи до зададена ширина.
function wrap(text: string, font: PDFFont, size: number, max: number): string[] {
  const out: string[] = [];
  for (const para of String(text).split("\n")) {
    let cur = "";
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const t = cur ? cur + " " + w : w;
      if (font.widthOfTextAtSize(t, size) <= max) cur = t;
      else { if (cur) out.push(cur); cur = w; }
    }
    out.push(cur);
  }
  return out;
}

export async function buildReceiptPdf(d: ReceiptData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const R = await pdf.embedFont(await font("receipt-regular.ttf"), { subset: true });
  const B = await pdf.embedFont(await font("receipt-bold.ttf"), { subset: true });
  pdf.setTitle(`Електронна бележка ${d.no}`);
  pdf.setAuthor(d.seller.name);

  const W = 595.28, H = 841.89, M = 56;
  const page: PDFPage = pdf.addPage([W, H]);
  const text = (s: string, x: number, y: number, size: number, font = R, color = INK) => page.drawText(s, { x, y, size, font, color });
  const right = (s: string, xr: number, y: number, size: number, font = R, color = INK) => text(s, xr - font.widthOfTextAtSize(s, size), y, size, font, color);
  let y = H - M;

  if (d.test) {
    page.drawRectangle({ x: M, y: y - 22, width: W - 2 * M, height: 22, color: rgb(1, 0.95, 0.8) });
    text("ТЕСТОВО ПЛАЩАНЕ (sandbox) – това не е валиден документ и не се отчита пред НАП.", M + 10, y - 15, 9, R, rgb(0.48, 0.36, 0));
    y -= 36;
  }

  // Заглавие + QR
  text("ЕЛЕКТРОННА БЕЛЕЖКА", M, y - 22, 22, B);
  text(`№ ${d.no} – ${d.dateBg} г., ${d.time} ч.`, M, y - 44, 12, R, GREY);
  if (d.qrPng) {
    const img = await pdf.embedPng(d.qrPng);
    page.drawImage(img, { x: W - M - 110, y: y - 110, width: 110, height: 110 });
  }
  y -= 136;

  // Доставчик / Клиент
  const boxW = (W - 2 * M - 16) / 2;
  const boxLines = (title: string, rows: string[], x: number) => {
    const ls: { s: string; f: PDFFont }[] = [];
    rows.forEach((r, i) => wrap(r, R, 10, boxW - 24).forEach((s) => ls.push({ s, f: i === 0 ? B : R })));
    return { title, ls, x };
  };
  const seller = boxLines("ДОСТАВЧИК", [d.seller.name, `ЕИК: ${d.seller.eik}`, `Адрес: ${d.seller.address}`, `Имейл: ${d.seller.email}`], M);
  const client = boxLines("КЛИЕНТ", [d.client.name, ...(d.client.address ? [`Адрес: ${d.client.address}`] : []), `Имейл: ${d.client.email}`], M + boxW + 16);
  const boxH = 44 + Math.max(seller.ls.length, client.ls.length) * 15;
  for (const bx of [seller, client]) {
    page.drawRectangle({ x: bx.x, y: y - boxH, width: boxW, height: boxH, color: LIGHT });
    text(bx.title, bx.x + 12, y - 20, 9, B, GREY);
    page.drawLine({ start: { x: bx.x + 12, y: y - 27 }, end: { x: bx.x + boxW - 12, y: y - 27 }, thickness: 0.6, color: LINE });
    bx.ls.forEach((l, i) => text(l.s, bx.x + 12, y - 44 - i * 15, 10, l.f, i === 0 ? INK : GREY));
  }
  y -= boxH + 26;

  // Таблица
  const cols = { n: M + 8, p: M + 34, q: M + 258, u: M + 335, g: M + 395, t: W - M - 8 }; // q,u,t – дясно подравнени; g – центрирана
  page.drawRectangle({ x: M, y: y - 26, width: W - 2 * M, height: 26, color: LIGHT });
  text("№", cols.n, y - 17, 8.5, B, GREY);
  text("ПРОДУКТ", cols.p, y - 17, 8.5, B, GREY);
  right("КОЛ.", cols.q + 14, y - 17, 8.5, B, GREY);
  right("ЕД. ЦЕНА", cols.u, y - 17, 8.5, B, GREY);
  text("ДАН. ГРУПА", cols.g - B.widthOfTextAtSize("ДАН. ГРУПА", 8.5) / 2, y - 17, 8.5, B, GREY);
  right("ОБЩО", cols.t, y - 17, 8.5, B, GREY);
  y -= 26;
  d.lines.forEach((l, i) => {
    const nameLines = wrap(l.name, R, 10, cols.q - cols.p - 20);
    const rowH = 12 + nameLines.length * 14;
    text(String(i + 1), cols.n, y - 18, 10, R, GREY);
    nameLines.forEach((s, k) => text(s, cols.p, y - 18 - k * 14, 10));
    right("1", cols.q + 14, y - 18, 10);
    right(eur(l.cents), cols.u, y - 18, 10);
    text("А – 0%", cols.g - R.widthOfTextAtSize("А – 0%", 10) / 2, y - 18, 10);
    right(eur(l.cents), cols.t, y - 18, 10);
    y -= rowH;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: LINE });
  });

  // Общо
  y -= 22;
  const tx = M + 290;
  page.drawLine({ start: { x: tx, y: y - 8 }, end: { x: W - M, y: y - 8 }, thickness: 0.6, color: LINE });
  text("Общо", tx, y - 28, 13, B);
  right(eur(d.totalCents), W - M - 8, y - 28, 15, B, RED);
  y -= 46;
  for (const s of wrap("Не се начислява ДДС – основание: чл. 113, ал. 9 от ЗДДС (данъчна група „А“).", R, 8.5, W - 2 * M - 290))
    { text(s, tx, y, 8.5, R, GREY); y -= 12; }
  y -= 18;

  // Данни за поръчката и плащането
  const infoH = 172;
  page.drawRectangle({ x: M, y: y - infoH, width: W - 2 * M, height: infoH, color: LIGHT });
  const cell = (label: string, value: string, x: number, yy: number, maxW: number) => {
    text(label, x, yy, 8.5, R, GREY);
    wrap(value, B, 11, maxW).forEach((s, k) => text(s, x, yy - 16 - k * 14, 11, B));
  };
  const c1 = M + 16, c2 = M + (W - 2 * M) / 2 + 8, cw = (W - 2 * M) / 2 - 28;
  cell("НОМЕР НА ПОРЪЧКА", d.orderNo, c1, y - 22, cw);
  cell("ДАТА НА ПОРЪЧКА", `${d.orderDateBg} г.`, c2, y - 22, cw);
  cell("НАЧИН НА ПЛАЩАНЕ", "Банкова карта – доставчик на платежни услуги", c1, y - 66, cw);
  cell("ПЛАТЕЖЕН МЕТОД", "Stripe", c2, y - 66, cw);
  cell("НОМЕР НА ТРАНЗАКЦИЯ", d.paymentRef, c1, y - 128, cw);
  cell("УНИКАЛЕН НОМЕР НА Е-МАГАЗИНА (НАП)", d.napShop, c2, y - 128, cw);

  // Подвал
  const foot = "Документ по чл. 52о от Наредба № Н-18/2006 г. · dushichki.com";
  text(foot, (W - R.widthOfTextAtSize(foot, 8.5)) / 2, M - 10, 8.5, R, GREY);

  return await pdf.save();
}
