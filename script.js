/* =========================================================
   كشفي — مولّد كشف الحساب الشخصي
   جميع البيانات تُحفظ محلياً في localStorage (بدون أي خادم)
   ========================================================= */

"use strict";

/* ---------- الثوابت ---------- */
const STORAGE_KEY = "kashifi_data_v2";

/* العملة الوحيدة: الدينار العراقي (3 كسور عشرية) */
const FIXED_CURRENCY = "IQD";
const DEC3 = new Set([FIXED_CURRENCY]);

/* ---------- الحالة ---------- */
let state = {
  months: 3,
  minBalance: 3000000,
  endMode: "prev", // "prev": ينتهي آخر الشهر السابق (افتراضي) | "today": حتى تاريخ اليوم
  account: {
    bankName: "",
    accountHolder: "",
    mobileNumber: "",
    accountNumber: "",
    accountType: "حساب جاري",
    currency: "IQD",
    openingBalance: 0,
    dateFrom: "",
    dateTo: "",
    branch: "",
  },
  transactions: [], // { id, date, desc, type:'deposit'|'withdraw', amount, currency, ref }
};

/* ---------- عناصر DOM ---------- */
const $ = (id) => document.getElementById(id);
const accountFields = ["accountHolder"];

/* ---------- أدوات مساعدة ---------- */
function decimalsFor(cur) { return DEC3.has(cur) ? 3 : 2; }

function fmtNum(n, cur) {
  const dec = decimalsFor(cur);
  return Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function fmtSigned(t) {
  return `${fmtNum(t.amount, t.currency)}${t.type === "withdraw" ? "-" : "+"}`;
}

function fmtDateSlash(iso) { return iso ? iso.replaceAll("-", "/") : ""; }
/* عدد الأيام بين تاريخين ISO — لكشف وصول اليوم التالي */
function isoDayDiff(a, b) {
  const A = new Date((a || "") + "T00:00:00"), B = new Date((b || "") + "T00:00:00");
  if (isNaN(A.getTime()) || isNaN(B.getTime())) return 0;
  return Math.max(0, Math.round((B - A) / 86400000));
}

function generateAccountNumber() {
  let suffix = "";
  for (let i = 0; i < 7; i++) suffix += Math.floor(Math.random() * 10);
  return "153" + suffix;
}

/* +96478 + 8 أرقام عشوائية = 13 مرتبة */
function generateMobileNumber() {
  let suffix = "";
  for (let i = 0; i < 8; i++) suffix += Math.floor(Math.random() * 10);
  return "+96478" + suffix;
}

function toYmd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/* أشهر فترة الكشف (الأقدم أولاً):
   prev  → آخر N أشهر منتهية بآخر يوم في الشهر السابق (الافتراضي)
   today → آخر N أشهر حتى الشهر الحالي (حركاته حتى اليوم فقط) */
function getPeriodMonths(n) {
  const now = new Date();
  const months = [];
  const lastOffset = state.endMode === "today" ? 0 : 1;
  for (let i = n - 1 + lastOffset; i >= lastOffset; i--) {
    const first = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
    months.push({
      label: `${fmtDateSlash(toYmd(first))}-${fmtDateSlash(toYmd(last))}`,
      start: toYmd(first),
      end: toYmd(last),
      isCurrent: i === 0,
    });
  }
  return months;
}

/* نهاية الشهر: في وضع today يُقصّ الشهر الحالي عند اليوم، وغيره كامل منقضٍ */
function monthEndClamped(m) {
  if (state.endMode !== "today" || !m.isCurrent) return m.end;
  const today = toYmd(new Date());
  return today < m.end ? today : m.end;
}

/* فترة الكشف الكاملة: من أول شهر أول حتى اليوم */
function defaultPeriod() {
  const ms = getPeriodMonths(state.months || 3);
  const to = state.endMode === "today"
    ? monthEndClamped(ms[ms.length - 1])
    : ms[ms.length - 1].end;
  return { from: ms[0].start, to };
}

/* قواعد المبالغ (حسب متطلبات الكشف):
   - مبلغ الحركة: بين 500,000 و 3,000,000 IQD
   - الرصيد (الافتتاحي/الختامي) يبقى دائماً داخل النطاق [min, min+3M]
     مثال: min=3M → الأرصدة بين 3M و 6M لجميع الأشهر */
const TX_MIN = 500000;
const TX_MAX = 3000000;
const BALANCE_BAND = 3000000;

/* رصيد افتتاحي عشوائي داخل النطاق [min, min+3M] */
function randomOpeningAbove(min) {
  return Number((min + Math.random() * BALANCE_BAND).toFixed(3));
}
/* ضبط الافتتاحي داخل النطاق عند تغيّر الحد الأدنى */
function ensureOpeningInBand() {
  const min = state.minBalance || 0;
  const v = state.account.openingBalance || 0;
  if (!(v >= min && v <= min + BALANCE_BAND)) {
    state.account.openingBalance = randomOpeningAbove(min);
  }
}
function randomOpening() {
  return randomOpeningAbove(state.minBalance || 3000000);
}

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 2200);
}

function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- الحفظ (بدون استرجاع: كل رفرش = إعادة تعيين من جديد) ---------- */
function save() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }

/* ---------- إعادة التعيين الكامل: مسح الاسم + أرقام وحساب/جوال جديدة + حركات جديدة ----------
   تُستدعى عند بدء الصفحة (بدل استرجاع المحفوظات) وعند ضغط زر إعادة التعيين */
function resetAll(message) {
  state = {
    months: 3,
    minBalance: 3000000,
    endMode: "prev",
    account: {
      bankName: "",
      accountHolder: "", /* الاسم يُمسح — يعيد المستخدم كتابته */
      mobileNumber: generateMobileNumber(),
      accountNumber: generateAccountNumber(),
      accountType: "حساب جاري",
      currency: FIXED_CURRENCY,
      openingBalance: 0,
      dateFrom: "",
      dateTo: "",
      branch: "",
    },
    transactions: [],
  };
  state.account.openingBalance = randomOpeningAbove(state.minBalance);
  const p = defaultPeriod();
  state.account.dateFrom = p.from;
  state.account.dateTo = p.to;
  state.transactions = generateRandomTransactions();
  /* مسح أي بيانات محفوظة سابقاً — البدء دائماً من الصفر */
  localStorage.removeItem(STORAGE_KEY);
  /* مزامنة أزرار الخيارات مع الحالة الافتراضية */
  document.querySelectorAll("#monthsSeg .seg-btn").forEach((b) =>
    b.classList.toggle("active", parseInt(b.dataset.m, 10) === state.months));
  document.querySelectorAll("#minSeg .seg-btn").forEach((b) =>
    b.classList.toggle("active", parseInt(b.dataset.v, 10) === state.minBalance));
  document.querySelectorAll("#endSeg .seg-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.e === state.endMode));
  fillAccountForm();
  renderAll();
  if (message) toast(message);
}

/* ---------- مزامنة بيانات الحساب ---------- */
function fillAccountForm() {
  accountFields.forEach((f) => { $(f).value = state.account[f] ?? ""; });
}

function readAccountForm() {
  accountFields.forEach((f) => {
    state.account[f] = f === "openingBalance" ? parseFloat($(f).value) || 0 : $(f).value;
  });
}

/* ---------- الحركات مرتبة زمنياً + الرصيد التراكمي ---------- */
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

/* رقم عملية: 33 + 8 أرقام عشوائية (10 مراتب مثل الكشوف الفعلية) */
function randomTxRef() {
  let s = "";
  for (let i = 0; i < 8; i++) s += Math.floor(Math.random() * 10);
  return "33" + s;
}

/* تاريخ عشوائي (yyyy-mm-dd) داخل فترة معينة */
function randomDate(from, to) {
  const f = from ? new Date(from) : new Date();
  const t = to ? new Date(to) : new Date();
  if (isNaN(f) || isNaN(t) || t < f) return toYmd(new Date());
  return toYmd(new Date(f.getTime() + Math.random() * (t.getTime() - f.getTime())));
}

/* أسماء ظهرت في الكشوف المستخرجة */
const P2P_NAMES = [
  "MOHAMMED", "AHMED", "ALI", "HASAN HADI", "SADDAM HAMEED", "SADEEM BASIM",
  "OMAR AMMAR FARIS", "NOORULDEEN ALI", "AHMED RAAD", "HIBA ZUHAIR",
  "HAMZAH IMAD", "SHAHAD MAHER", "BAQIR HAYTHAM", "RANYA ADEL", "ABBAS ALI",
  "DINA QAHTAN", "WAAD BADRI", "KHALIDA ILYAS", "ILYAS KHALIL",
  "MUHAMMAD YUNUS SULAIMAN", "ABDULAZEEZ YASEEN", "AHMED ABDULWAHHAB",
  "SAMIR HUSSEIN", "ALI ELIAS ABBAS", "MOYID HAIDER", "DHIYA AL DIN",
  "MUHAMMAD QASIM", "ALI HAYTHAM MUHAMMAD", "ABDULQADER KHAMEES",
  "ASHRAF KIFAH", "MAYTHAM ALRUKABI KADHIM", "MOHAMMED HASAN", "LAYDH SALIM",
];

/* رسوم متكررة (الأكثر شيوعاً في الكشوف) */
const FEES = [
  "01003211",
  "Card to Card Transfer MobApp Fee",
  "MobApp Fee Card to Card Transfer",
  "Cash withdrawal (cash out agent) fee",
];
const FEE_AMOUNTS = [1000, 3860];

/* حوالات بطاقة: "150000 IQD to 5213 ******** 6122" */
const CARD_BINS = ["5213", "4177", "6330", "5557", "6104"];
const CARD_AMOUNTS = [1000, 15000, 35000, 50000, 75000, 150000, 175000, 200000, 296000, 500000, 1000000, 2000000];

function cardMask() {
  const last = String(1000 + Math.floor(Math.random() * 9000));
  const style = Math.floor(Math.random() * 3);
  if (style === 0) return `******** ${last}`;
  if (style === 1) return `********${last}`;
  return `**** ****${last}`;
}

/* حوالات بين أشخاص — مبالغ واقعية من الكشوف */
const P2P_AMOUNTS = [25000, 50000, 75000, 100000, 120000, 150000, 250000, 500000, 1000000];

/* تجار محليون (بأسلوب الكشوف الفعلية) */
const LOCAL_MERCHANTS = [
  "vape bar, Baghdad, IRQ",
  "Princess Shawarma, Baghdad, IRQ",
  "The Grinders 18 Cafe, Baghdad, IRQ",
  "Sois Belle Nail Spa and S, Baghdad, IRQ",
  "DR ALI HAROUNS CLINIC, Baghdad, IRQ",
  "Al Obaidi Roses Salon, Baghdad, IRQ",
  "LUXURY BEAUTY, Baghdad, IRQ",
  "VIP Cloud Alqadisiya, Baghdad, IRQ",
  "DONUT MOOD ALMNSUR, Baghdad, IRQ",
  "alsalim zain, Baghdad, IRQ",
  "Ali alhatim, Baghdad, IRQ",
  "OMAR ALRAWI, Baghdad, IRQ",
  "Taj Althaqafa, Nineveh, IRQ",
  "Aswar Almosul, Nineveh, IRQ",
  "ahbar alzahara, Thi Qar, IQ",
  "ALGZAR MASTER, Thi Qar, IQ",
  "ayeen al mosul, Nineveh, IQ",
];
const SLASH_MERCHANTS = [
  "ROODI SALON/BAGHDAD/ YARMUK",
  "VANILLA COSMETICS/ BAGHDAD/ MANSOUR",
  "VANILLA 12/BAGHDAD/ MANSOUR",
  "MODEX ALMASBAH/ BAGHDAD/KARRADA",
  "JEDAR CENTER/BAGHDAD/ ZAYOUNA",
  "USTA QAS/BAGHDAD/ YARMUK-K",
  "ESPRESSO LAB/BAGHDAD/ MANSOUR",
  "ALI BEAUTY SHOP/ BAGHDAD/ MANSOUR",
  "ZEINAT ALZUHOUR ZARA/ BAGHDAD/ KARRADA",
  "LC WAIKIKI MALL ALIRAQ/ BAGHDAD",
  "ZUHUR ALZAYTOON CO/ BAGHDAD/ JADRIYA",
  "CHILI HOUSE 4/BAGHDAD/ YARMUK",
  "GREEN APPLE 2//HARTHIYA/BAGHDAD",
  "talabat pro BGH/BAGHDAD/ KARRADA",
  "QIMAT ALTHAWQ COMPANY/ BAGHDAD",
  "LA SHAHEERA/BAGHDAD/ JADRIYA",
  "Family Mall/TBI>IRAQ",
  "NAJAF Mall/TBI>IRAQ",
];
const MERCHANT_AMOUNTS = [1000, 2500, 5000, 7500, 15000, 20500, 25000, 29000, 50000, 75000, 100000];

/* خدمات وجمعيات وجهات رسمية */
const SERVICES = [
  "Ministry_of_Oil_OPDC_Fuel",
  "Vehicle Registration and Licensing",
  "Mosul Post Office/Nineveh",
  "Ahl Al Khair Exchange Com, Baghdad, IRQ",
];
const SERVICE_AMOUNTS = [3860, 10000, 15000, 25000, 50000, 100000];

/* اسم الطرف الآخر (يختلف عن اسم صاحب الحساب) */
function otherName() {
  const holder = (state.account.accountHolder || "").trim().toUpperCase();
  const pool = holder ? P2P_NAMES.filter((n) => n !== holder) : P2P_NAMES;
  return pick(pool.length ? pool : P2P_NAMES);
}

/* اسم بديل ثابت (حسب النص) لتجنب تطابق الأسماء */
function deterministicName(seedStr, exclude) {
  const pool = P2P_NAMES.filter((n) => n !== exclude);
  let h = 0;
  for (let i = 0; i < seedStr.length; i++) h = (h * 31 + seedStr.charCodeAt(i)) >>> 0;
  return pool[h % (pool.length || 1)];
}

/* تخصيص الوصف: استبدال @@HOLDER@@ باسم صاحب الحساب الذي كتبه المستخدم */
function personalizeDesc(desc) {
  const holder = (state.account.accountHolder || "").trim().toUpperCase();
  let d = desc;
  if (d.includes("@@HOLDER@@")) {
    if (!holder) {
      /* بدون اسم بعد: صيغ عامة مقروءة */
      if (d.startsWith("@@HOLDER@@")) {
        return d.replace("@@HOLDER@@ send money to ", "Send money to ");
      }
      return "Receive money from " + d.replace(" send money to @@HOLDER@@", "");
    }
    d = d.replaceAll("@@HOLDER@@", holder);
  }
  /* تفادي تطابق الطرفين (مثال: كتب المستخدم اسماً موجوداً في القائمة) */
  const m1 = d.match(/^Receive money from (.+)$/);
  if (m1 && m1[1] === holder) d = `Receive money from ${deterministicName(d, holder)}`;
  const m2 = d.match(/^(.+?) send money to (.+)$/);
  if (m2 && m2[1] === m2[2]) d = `${deterministicName(d, holder)} send money to ${m2[2]}`;
  return d;
}

/* بناء حركة: المبلغ يُمرَّر محسوباً مسبقاً (500K-3M داخل نطاق الرصيد)، ونختار الوصف حسب الفئة */
function buildTransaction(type, amount) {
  if (type === "deposit") {
    /* إيداع: حوالة واردة من شخص (النمط الغالب) أو شحن بطاقة */
    const r = Math.random();
    if (r < 0.55) {
      return { type, amount, desc: `Receive money from ${otherName()}` };
    }
    if (r < 0.80) {
      return { type, amount, desc: `${otherName()} send money to @@HOLDER@@` };
    }
    return { type, amount, desc: `${amount} IQD to ${pick(CARD_BINS)} ${cardMask()}` };
  }

  /* سحب: فئة الوصف فقط — المبلغ محسوب مسبقاً ولا يُتجاوز به النطاق */
  const rr = Math.random();
  const category = rr < 0.15 ? "fee" : rr < 0.38 ? "card" : rr < 0.60 ? "p2p" : rr < 0.88 ? "merchant" : "service";
  if (category === "fee") {
    return { type, amount, desc: pick(FEES) };
  } else if (category === "card") {
    /* الوصف يعرض المبلغ الفعلي للحركة دائماً — أي رقم آخر في موضع المبلغ = تناقض */
    return { type, amount, desc: `${amount} IQD to ${pick(CARD_BINS)} ${cardMask()}` };
  } else if (category === "p2p") {
    /* المرسل هو صاحب الحساب (يُستبدل باسمه أثناء العرض) */
    return { type, amount, desc: `@@HOLDER@@ send money to ${otherName()}` };
  } else if (category === "merchant") {
    return { type, amount, desc: Math.random() < 0.5 ? pick(LOCAL_MERCHANTS) : pick(SLASH_MERCHANTS) };
  }
  return { type, amount, desc: pick(SERVICES) };
}

function generateRandomTransactions() {
  /* الافتتاحي داخل النطاق [min, min+3M] */
  ensureOpeningInBand();
  const min = state.minBalance || 0;
  let running = state.account.openingBalance;
  const txs = [];
  getPeriodMonths(state.months).forEach((m) => {
    const n = 14 + Math.floor(Math.random() * 7); // 14 إلى 20 حركة شهرياً — بحد أقصى صفحتان (10+10)
    /* تواريخ عشوائية مرتبة زمنياً حتى يتطابق الترتيب مع تتبع الرصيد */
    const dates = Array.from({ length: n }, () => randomDate(m.start, monthEndClamped(m))).sort();
    dates.forEach((date) => {
      /* مساحتا الحركة داخل النطاق: إيداع حتى min+3M وسحب حتى min */
      const roomUp = min + BALANCE_BAND - running;
      const roomDown = running - min;
      const canDep = roomUp >= TX_MIN;
      const canWdr = roomDown >= TX_MIN;
      /* الاتجاه مرجّح بمساحة الرصيد المتبقية (طبيعي ولا يخرج عن النطاق أبداً) */
      let isDeposit = canDep && (!canWdr || Math.random() < roomUp / (roomUp + roomDown));
      if (!canDep && !canWdr) isDeposit = true; /* لا يحدث عملياً: النطاق 3M أكبر من ضعف أدنى مبلغ */
      const cap = Math.min(TX_MAX, isDeposit ? roomUp : roomDown);
      /* مبلغ عشوائي 500K-3M مقرَّباً للألف وغير متجاوز للمساحة المتاحة */
      const amount = Math.max(TX_MIN, Math.min(cap, Math.round((TX_MIN + Math.random() * (cap - TX_MIN)) / 1000) * 1000));
      const t = buildTransaction(isDeposit ? "deposit" : "withdraw", amount);
      txs.push({
        id: uid(),
        date,
        desc: t.desc,
        type: t.type,
        amount: t.amount,
        currency: FIXED_CURRENCY,
        ref: randomTxRef(),
      });
      running += t.type === "deposit" ? t.amount : -t.amount;
    });
  });
  return txs;
}

/* ---------- ورقة الكشف: كل شهر يُقسَّم لعدة صفحات A4 حسب عدد الحركات ----------
   كل صفحة تكرر: شريط الاسم + حقول المعلومات + رأس جدول الحركات (كما في الكشوف الممتدة)،
   وآخر صفحة من الشهر تضيف الإجماليات والتذييل الأصفر والتنويه */
const ROWS_PER_PAGE = 10; /* عدد الحركات لكل صفحة — الشهر لا يتجاوز صفحتين */

function monthSectionHTML(m, txs, opening, closing, totalCredit, totalDebit, a) {
  const chunks = [];
  for (let i = 0; i < txs.length; i += ROWS_PER_PAGE) chunks.push(txs.slice(i, i + ROWS_PER_PAGE));
  if (!chunks.length) chunks.push([]);
  return chunks
    .map((chunk, ci) =>
      monthFullPageHTML(m, chunk, opening, closing, totalCredit, totalDebit, a, ci === 0, ci === chunks.length - 1)
    )
    .join("");
}

function monthFullPageHTML(m, txs, opening, closing, totalCredit, totalDebit, a, isFirst, isLast) {
  const rowsHTML = txs.length
    ? txs.map((t) => {
        const signed = fmtSigned(t);
        const debit = t.type === "withdraw" ? signed : "0";
        const credit = t.type === "deposit" ? signed : "0";
        return `
        <tr>
          <td>${escapeHtml(t.date || "")}</td>
          <td>${escapeHtml(t.ref || "")}</td>
          <td>${escapeHtml(personalizeDesc(t.desc))}</td>
          <td class="num">${debit}</td>
          <td class="num">${credit}</td>
          <td>${escapeHtml(t.currency || a.currency)}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="6" style="text-align:center;color:#888;padding:22px;">No transactions recorded</td></tr>`;

  return `
  <div class="sp-month${isFirst ? " first-of-month" : ""}">
    <div class="sp-band">Customer Name: <strong>${escapeHtml(a.accountHolder || "—")}</strong></div>
    <div class="sp-fields">
      <div class="sp-frow"><div class="sp-label">Mobile Number</div><div class="sp-value">${escapeHtml(a.mobileNumber || "—")}</div></div>
      <div class="sp-frow alt"><div class="sp-label">Account Number</div><div class="sp-value">${escapeHtml(a.accountNumber || "—")}</div></div>
      <div class="sp-frow"><div class="sp-label">Statement Period</div><div class="sp-value">${m.label}</div></div>
      <div class="sp-frow alt"><div class="sp-label">Opening Balance</div><div class="sp-value">${fmtNum(opening, a.currency)} ${escapeHtml(a.currency)}</div></div>
    </div>
    <table class="sp-table">
      <thead>
        <tr>
          <th class="c-date">Date</th>
          <th class="c-no">Transaction No.</th>
          <th class="c-desc">Transaction Description</th>
          <th class="c-debit">Debit Amount</th>
          <th class="c-credit">Credit Amount</th>
          <th class="c-cur">Currency</th>
        </tr>
      </thead>
      <tbody>${rowsHTML}</tbody>
    </table>
    ${isLast ? `
    <div class="sp-totals">
      <div class="sp-trow"><div class="sp-tlabel">Closing Balance</div><div class="sp-tval">${fmtNum(closing, a.currency)}</div></div>
      <div class="sp-trow alt"><div class="sp-tlabel">Total Credit</div><div class="sp-tval">+${fmtNum(totalCredit, a.currency)} ${escapeHtml(a.currency)}</div></div>
      <div class="sp-trow"><div class="sp-tlabel">Total Debit</div><div class="sp-tval">-${fmtNum(totalDebit, a.currency)} ${escapeHtml(a.currency)}</div></div>
    </div>
    <div class="sp-bank">
      <div class="sp-bank-col">
        <div class="sp-bank-num">422</div>
        <div>Website: qi.iq</div>
        <div>Email: qicard@qi.iq</div>
      </div>
      <div class="sp-bank-col">
        <div>Qi - International Smart Card Company</div>
        <div>Baghdad, Iraq - Karrada - Qtr 901 - St 9 - H 8</div>
        <div>PO Box 2244</div>
      </div>
      <div class="sp-bank-logo"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAUAAAAFACAYAAADNkKWqAAAAAXNSR0IArs4c6QAAAERlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAABQKADAAQAAAABAAABQAAAAABiXyf0AAA7uElEQVR4Ae2dB5hV1bn+zxHF3isKERTUWKNgFCuYRIMRjdHhatTEFo0NTfvH3JvEweQaE02ioOZKLERjyaC59q6MDaIOdjBeUEZB7Ar2fv6/9zADZ2bOObPP7nvt73ued2aXtdf6vnet/Z3Vd7FgYgwEZKBUKhQL0wrLFYaXViCqFYH+rwxW6jjW+aod0LXlgcJVynucfAj0f2EHdP5+xzVd1/H7hdbiB8WRhY84NjEGAjFQDPS0PZwLBkpTBi5XGDFnDYxdF/QDA8D6oD9YB6wNVgOrADm7ZUFfsBQIQ74gkk+AnN4H4B2wALwOXgUvdWAe/+eD12bfOuStIXvP/phjE2OgJgPmAGtSk78bpVJJtTM5to3ApmCzjmM5PDk61eKWBmmWT1FONUg5xrngOfBsB57n/8vFYlE1SRNjgKaLSS4ZwNmptjYIbAm2BVuBwWA9oFqciyLH9zKYBZ4Cj4EZoB2n+C7/TXLGgDnAnGQ4Dk/NVTm7HcD2YAuwAVgG5FnUtFbTWY7wYfAQeBqHKEdp4jgD5gAdzWAcnvrqVLPbDewENgdrApPeGVDfohziVHAfeAyH+Br/TRxjwBygIxk6d2r/5fsPn6sa3kiwB5DzU7+dSXAGXiGKR8Fd4F4GWGbYAEtwUtMQgznANOSCTx2o5a3Oo8PBKCCnp4GLPsAkOgY0yPIMuBvcCh6mdriQ/yYZZMAcYMYyDae3FirvCvYDqu19CZgkx4BGlu8B14MHcYZvJ6eKpdwoA+YAG2UsgfA4PU0q3gU0gW8ADWiYpI+BdlS6HVxTmL7B1OKw+ZqzaJJiBswBpjRzyqsrCqVhqCenp9reJilV1dSqzsBMLl8HrikWC48XCsVS9WB2NUkGzAEmyX6VtDtGb0dz6xCg/r28T1OpwlKmLn2Mtg+Av4ObaCK/kSntHVfWHGBKMhjHp/l53wP7g34pUcvUCJcBrUz5J7gMR6hRZZOEGTAHmGAG4PS0IcC3wNFgBLDaHiTkQFQr1CjyX9tbB902aGS7beyQUKabA0yAeBzfuiT7XXAU0IoMk/wyoOV4F4EWax7HXwjMAcbIOY5vEMmptqemro3kxsh9BpKag46TwKU4QjWVTWJgwBxgDCTj+DSCezw4FNhytBg4z3AS2sVmEpiII9QcQ5MIGTAHGCG5HY7vJJKQ49N+eSbGgFcG3iTgJHAejrCd/yYRMGAOMAJScXwDiXYsOBxouZqJMeCXAW3McDGQI3zJbyT2XHUGzAFW58XXVRyfNh9QU/c4YBsR+GLRHqrBgJzfBKCmsS23q0FSo5eXavQBC9+TgdLUwvI4Pzm+f4HTgDm/njTZlWAMaO/GM8E0ytqRpRlb9A0WnT0tBqwGGLAcUBj3IYpfg+0DRmWPGwONMHA/gX9DbfDORh6ysF0ZMAfYlQ/PZzg+7b2n2t6Bnh+ygMZAuAx8TnRXATnC/ws36nzEZg6wwXzG8a3KIz8CpwAdmxgDSTOg9cVnAw2UvJ+0MllK3xxgA7mF89MmBb8FWzfwmAU1BuJi4BES+i9rFnun2xygB65wfAMIdjrQCg4bOPLAmQVJjIHPSPmv4HQcobbyN6nDgDnAOuToFs7vMP6p1vclnZsYAxlhYDZ6/gIneE1G9E1ETXOANWjH8W3ILU07OKhGELtsDGSBgUtRUs1i+8xnldwyB1iFFJzfwVz+PVDT18QYyDoDqg3+DCeoHapNKhiw/qwKMnB8a4OLuHQlMOdXwY0dZpqBwWh/LWV7PLA16RVZaTXADjIoGCM51FIj25+vooDYoXMMTMeiE6kNatVS7iX3NcDSlMLSOL9fUBJuBub8cv9KOE/AUCy8gzI/FuS+ApRrAigAauaq1ref88XeDDQGejKgVSQ/ojaoPQhzKbl1gDi/PcjxC4H6R0yMgbwyMAPDf4ATnJZHAnLZBMb5nUxm3wjM+eWx1JvNlQyo2+c23okfVF7My3GuHCCZvArQLPlzwAp5yWSz0xjohYFVuD+Rd+PcuVP7L99LWKdu56YJTOZuTM5pUuiuTuWgGWMMhMvA7UR3NE3ieeFGm87YcuEAcX67Qf8kMCid2WBaGQOpYuAZtPk+TlCbKzgtzjeBcX6HkoPq7zPn53RRNuNCZODLxHUL787+IcaZyqicdoBk4KmwPgmoj8PEGDAGvDOwFkGv4h3iq4buzhd00gGW2grLkHHjycDfgT7e89xCGgPGQAUDy3LM8rnCGaVSs5O+wrk+QByfansa6R1TkZF2aAwYA8EYuGTetAEnDthp3ofBoknX0045QJyfvsb2d/CNdNFs2hgDTjCg3WQOZ3BkoRPWYIQzDhDnp2VtLWBHVzLH7DAGUsjAPeh0ME7wtRTq1rBKTjhAnJ9WdGjn220aZsAeMAaMgUYZ0E4yTS7MFcy8A8T5bUZm/C/QfxNjwBiIh4HHSOYAnOCceJKLJpVMO0Cc3+bQon6JIdHQY7EaA8ZAHQae4t7+OMHn6oRJ9a3MOkCcnxZx3wA2SjXDppwx4DYD2k1mv6w6wUw6QJyfZqpfD6zm5/bLZdZlg4GnUXM0TrA9G+ou0TJzDhDnpwEPLW2zPr8l+WhHxkDSDKhPcF+cYKY2UciUA8T5aarLTWDrpHPb0jcGjIEeDGh0WM3hzEyRyczyFpzf2pA7GZjz61Hu7IIxkAoGNAdX64dXTYU2HpTIhAOE0JWx5QqwgwebLIgxYAwkx8AeJD0pKxurpt4BlmYU+kKovtVry9uSK9SWsjHQCAPf7j987nktLU2p34gk7X2ARWp/2tXlxEbYt7DGgDGQCgbOoD/wv1KhSQ0lUu0AcX76Xu8ZNXS3y+lk4D3Uehe8DbRo/i3wDtA13dNuIh+BzzrAv8LSYBmg7ZdWAOryWAmoL2l1sFoHtNOP7ptkhwF9hP38tKqbWgeI8zsE0iYBvRwm6WLgfdR5GWgZ1PNgdsfxfP5rBHDB7NkT3hsy5KRP2W/jC879S3NpqTnfP6LvwIGXyiHKGWrHnw3AIKApUfrWy0CwHsjVB32wNwvyMUqOwQlq0ULqJJUOEOenDxfdDFQTMEmWAdXY5Oi07ElzvZ4Es8DLxaJqcwEdHBEFk9JSbNi5InGsDzYB24BtwZZgQ6BapUmyDLxB8nvhBB9NVo2eqafOAeL8NkLNu8HAnuralRgY+IA0/g00p+sB8Fh76xHtg0Zeyi95scR5JmR+2+gV+g29YRDKDgO7AM0gkIM0hwgJCcgzpPl1nKBaCamRVDlAnJ9qfLcAFViT+BiYR1JTwR3gwYnTJz537LBjab66I7NmjVp28OBb5ADVutgTaM7ausAkPgZua28fuf+gQa3qA06FpMYB0oxBl9JFsHJkKphxXwn13d0J1NUwjebsm1mq4QXLnhKzC8p9ifqhHQ00d02rjEyiZ+AcytqP01LWUuQASyfD/TnR85/rFF7B+tvANeABmiMapc290PJYExJGgCbwdaBzk2gYUDfKUZS9S6OJvrFYU+EAKYAjUVtrfG2KQ2P55yW0mrLqy9NKmpv59X01Lb++XpSPN0y5ZtifNPcF3wVqJi8FTMJlQD+838AJJv7h9cQdIM5vA8i4D2wULse5j021PdX0LsfpteH0gk1HyRmdLS0tfZqamnbG7O+Db4M1ckZB1OY+TQIjcYIaIc6nlKYUlsYBXg9MwmNgJlH9BOiHxSQEBuByEPg1eB6YhMfAFc3NyX5vONEaIDzaSo8QXtCOKKjlFc4H1/KrqlUXJiEzQHlV3+BB4Idgy5Cjz2t0J1BeL0jK+MQcIIVpd4y+Fdjs/WC5L8f3Z1ZeXDtkyFjNujeJmAHK7kokcTAYC8wRBuP7HR7fAyc4PVg0/p5OxAF2/JLej8ra2t7EHwNP8djZra3jWkaObE7NvCp/pmTzqQ5H+D20/xEYnE0rUqG1fsTlBGNvuSTlAC/G4CNTQX32lJiLyn8CFydRYLJHV/Qad/ygH0dKJwGtVTZpnIE/U56ZHxivxO4AKSzqQ7kSxJ52vNSGnpqWqE0EZ1FQ5oceu0UYmAHKtjZmUL+2aoXa3cbEOwOfEVTb6WslWGwSqxOigHwJy6YCG6FsLItvJ/ivKByJz5tqTO08hi7PJRyB5b8BmkZj4p2B2QTdmXKuHYVikdgmeS5a6lY4C6vM+XnPWq3RPWby5MK3zPl5Jy3ZkMUSeTWlvXWkVpT8BLDE0MQjA+pH/a3HsKEEi60GSO3vUDS+PBSt8xGJugn+k5fphXyY66aVlPvNsexMoDXHJr0z8DlBvkO5v6H3oMFDxFIDpBCo1ve74OrmIgbV+g5l9QYw55f1HCcPZxYK47SS5ARgtcHeM7QPQc7GZ6zVe9DgIWKpAWLMJFTVkiKT+gxcx+0f89LMqR/M7maRAd4DzRk8F+yRRf1j1nkC74HmWUYqkdcAyfS9sUDNX5PaDLzPrZ+OmVw40JxfbZKyfoe8fZq+wW9hh/q5Ps26PRHrfwy+Y7eI04h2KgoGrIIBGvXdImpDMhw/TaTCD3k57s+wDaZ6gwzwbuzDI+eBDRt8NE/BH5o3baeRA3aa9mFURkddA9QMeXN+tXPvWm59zZxfbYJcvUOea/s3NYXvdNXGEOzaof/wqVp3HZlE5gD5hdPoV+wzuyNjKtyINdJ1OsvYDuJF0LZVJjlkgLx/nhrOfpg+PofmezX5VHxJZLXkSAZBOra3vwYLv+PVyhyFW4Ct7IBRuMo2Js1Rrtc1tTx5+niCnAVsc5CeXF3K+3JUFO9LRA6wpI5ezeOJrIbZk6NMXNHo7mH88j+YCW1NyVgZoKajAcNLgH2sqSvzn3CqL8qF3k8euoMqTS3/gp2OwqHH3ZWTzJ09gsb6Nqo5v8xlXTwKUza0DlZO8Nl4UsxMKn3R9DdtbUNDX18deg2QXzHtinFBZqiNR9E7SEY1v9fiSc5SyTIDvEOD0P9q8NUs2xGB7ofwDmmFVGgSqgMk4zR7W3t7RdZpGZrl8UWkvlB9Beud+JK0lLLOAO/SOtigl/1rWbclRP1nEteOvEuh7RsYdjP1BBQ057ckxy9rbz9CNT9zfks4sSMPDFBm1Fo4EGi6jMkiBjbnH4Mh4UloNUB+sbTV1XSgWqAJG5ZOnjn5+DFbjFEHrokx4IsB3quVefBvYH9fEbj30FxMGsoPxOthmBZmDfAUFDLntyhXLp44feJx5vzCKKL5jqPc3Jte1FJSrRM3KRQGQMLxYRERSg2QX6mNUUh9f6uFpViG47mMmt8PzPllOAdTqDrv2EqopYERTTHLu7wKAdvx4zA/KBFh1QC15M2cHx8ip8/vWHN+QYulPd+dAV7297immuA93e/l8FzzJEOpBQauAfLLpF1cVftbNYcZUWmy1nQeUG6yVF61Y2MgRAZ43/Tya2BkWIjRZjEqDRKpFvhSEOXDqAGeiAJ5d34a/NEGpqENzwfJVHvWXQYoY2r+/QeY7a6VnizTNKFjPIWsEyhQDZBfI015eQysXicN12+1Y+CeFMxZrhtq9qWHAd69oWhzK1g7PVrFron6ALfl3VNt0JcErQHKA+fZ+S3Afs1ON+fnq/jZQ34ZoMyp1aE5cR/5jcOB59bHhu8HscO3A+QXSFXQw4MknvFntaXV8RTEqRm3w9TPKAOUvRtR/f9lVP2w1NbO0dp42Zf4doCkdgiQB86r/Ddb9GhagokxkBgDlMHzSPwviSmQfMIahD3Arxq+HCAed0US/IHfRB147p9sZvqbKPYnc4AbMyFWBoolkvsZuDfWZNOV2A9nzGjq60clX4MgOMAmEmvxk6ADz/wbG0bQ/NBonIkxkAoGeCe1GOE+kMdWmX4ERvFO3t5oZjRcA2S3Zz1zbKMJORJeX2872pyfI7npkBmUyecwR1vRfeaQWV5NUUUOn1RquELXsAMkEU3AjPxzdV4tjzncrylotqFpzKRbct4YoGxqF/Y/egvtXKi9qJxt1qhVPhxgeeQ39J1ZG1U8gfA3jGsdNz6BdC1JY8A7A9M3OJ3AeZyZsAJ2f887UYtCNlRlpJ9By3CeAPqfJ5mPsTvxC/tCnow2W7PJAO/p1mh+H8jbCq052KyJ0Qu95lyjNcD9iDhvzk8drD815+e1SFm4pBmgrD6JDs1J65FA+oNI85uNpOvZAZZaCn2I+LBGInck7NXMtfqHI7aYGXlhYPqw8zH17ryYW2EnzWDvgyGem8BUq7X2cBrIU/+fmr76BsHcCoLt0BjIBAO8s1uh6P0gT01hzdTQjtGevqznuQZIpAeBPDk/zC1o1Necn5gwyRwDlN2nUPoPmVM8mMJapHGg1yg8OUB+SbQb7be9RupIuLtaC+P+5ogtZkZ+GTgX07VjU57kwJLHlSGemsA4wFGwd0uOGPwAW3fjF1Q7bpgYA5lmgPd3Lwy4GagfPw+ijUp25/3tdc6upxogkTXlgbUKGyea86tgww4zzQBlWUvEJmfaiMaUl6P3tEFCrzVAfj3WIDINq2/QmA6ZDf0Smg+j0LySWQtMcWOgGwO8x5ty6SGQlwGR/8NWbZmvQZGa4qUGuDtP58X5iaizzPnVLC92I6MMUKY1KpqnbbOGYO8OvWWXFweoyc95kZkYenFejDU7c8fAOVisFk4eRK3bXn1XXQdItVmfuvxaHtjqsPFMfinfy5G9ZmqOGKBsv4q5coJ5kb3mzm1avp6xdR0gDw4H/etF4NC9R9nkNE8dxQ5lnZnSAANq4TzfQPgsBx3Sv3/LdvUM6M0B7l3vYcfunT1yZHOePzDjWHaaOdUYoBb4NtcnVLvn4DX5t7prg2s6wNKcgcvxcF6av4/Nnj3hnw4WADPJGKjGwCQuaueUPMieU6aMWLqWoTWnwdD/p41Ptfa35sO1Is3g9cP5ZfxbBvU2lY0BXwzwfutrcr/39XC2HvoQdTUdRp+y6CE1a4CE3APkwflpesC1PZixC8aA2wxchnl5mOuqQZCaO9jXc4B5af7+lV8HG/l1+2U367oxQJmX8/t7t8uunn69lmFVHSDVY216Wnf0pFaEGbv+GvpekTGdTV1jICwGNCJcd6VEWAklHM+O+LSqK2CqOkCU1d5/ayWsdBzJT2azU82NMjEGcsdAR7/YbTkwXCvZtDdiD6nlAGu2mXvEkN0Ln6D6pfZx8+xmoGkeCgOqBeqzDy6L/Nwu1Qzs4QCbm8vf/d25WmDHrj04Ln/7pDmWhWZOYAZaB00hjhmB40l/BLtW2yq/xzQY2sqqLmr3lzXSb1MgDY+kCUAN0MQYyDcDvPP/CQP/7TgLWgO9Fe+8JoIvlh41QO6orey681O/X542eF2c4XZgDFRh4BquuT4Y0g8bv9zd9moOsNctZLpHksHz2xj80AiwiTGQewaoFWnvvPscJ0K+bvvuNlZzgF/tHsjB8xYb/HAwV82kIAzkYSOQHpW7Lg6QvoBVYHCLICxm4Nl2dHwgA3qaisZAnAzcQWJvxZlgAmltPWvWqGUr0+3iALkxCKxfGcDB49up8r/joF1mkjHgmwHeCQ0S3O87gmw8OHDw4Fu6bO/X3QFuiR3LZMMW31re6PtJezA0Bkqlpj4zZmzRV2hpaeoTWsQWURAGbgjycAaeXREduwyELN1N6W27nbt2Oh+DtMONSUwM0K2iGQX6II+6VjYDG4K1wcqbb15Qc6TE/49LpYJq5a+DOUA7dzwNZlEzWch/k3gYuIdk3gUrx5NcIqlsQ6o3dabc3QFWXS7SGdiB/w8y+ttlHpADNqXOBJyeulK+AUaBYUBzS3vMOeVaPfmcm3OJ6yH+a8rS3R3NtHrP2L1gDLzA49PBiGDRpPppOcDFsrgJTEFbiauDF99x8+B2G/2NJmNLLYU+lKE9wT9IQS/RheDbQH0ujTo/Hil/xHsg//8D/A08StyXAmb0m0TBAD8wJeK9K4q4UxTnpm1tFy7u5ltcMClYm6Dk42D5FCkbpiofEtm2ZLL2/zMJkQHKzmii+wnYPcRoa0WlmqFGLM8mL9VkMwmRAfJSy2DvA4srRyFGn4ao1ALUihAN+nQxciPOXXV+svXfE6dPfF4HJuEwwMuyDVDHuRCH85PiGjAZBe4g7b+DIbpoEhoDTxHT3NBiS19E+tLlhp1qVXp5dVS7LFOPHXbspy4bGJdtpSmFpXE8PyO9e4Fqf0mIHOEh4H50OabaQvcklMp6mtSMNBjVlnU76uivVq9au2WpdIAaoXNZHnTZuLhsw9n0L4wo6QNSfwCrxpVunXTW5d6FjCJfhm5r1Alnt7wz4Pq70t0BluQVN/bOT+ZCqv/v0cxpnTKFcTBDUUn9b0nV+uoxcig3b0PHxYW7XmC7V5eBh7j7Rd0Q2b5Jt0nZ5y3qAyzNGtIXe7rMkM62fT20nzN79tj2HlftgmcGcCwjCXwz+LLnh+IPqMXut6LrdvEn7VSKGih81SmLuhqzIS0GVfo6BkEGz1qTYzUlXJWnhgwZ/4mrxkVtV4fzm0w6WSgjGsy7Dp1dn9QfYbYXtSbY5dkS/bBvFRHY2Qe4TucFXXRQaP6W5zg5aFq0JnXUpq4iFf1IZkUGoOg16O5yt05kecFiAc0H1JQ4V2V1DCt/86jTAWqmfvdVIS4Z/6RLxsRlCw5EG2NcCbJQ8+tOi2qCV2CDpj2YNM6Ayw5wBehQLXBxDVAO0FV5H8NmuWpcVHaV2sqbYlxI/FmeHrUD+v+xs8M7Kq4cjfcZ7HJ1IET9f2Wf11kDdHkA5GWM1UegTRphYGjpZILv08gjKQ17JB3eGiE2aYyBFwmuvkBXRa2bXNQA59Cn8aGruRiFXTQbtS3ar6KIO6E4z8Qm9QuaeGZg5BsEnec5ePYCdqkBahDEVXmOARBXq/Kh51mpufyjeAYRl0fJQk8gmQj1a39aMklnM9VisfUzNG/PpvaetF5PoZZqXlTgyyMinh7LXiAcoIlnBk4rfZOwLjR9u5t8KLVAzRM08c6Ay+/OolHgo/Ysb0qpYWFXZY6rhoVtl9b4EufPQXmSaNjxJxzfsqT/MxsQaSgXXH531mxpaemzVP/hJQ0Jr9wQLdkJrPlML2VH3YQ1HVHaHQ12SViLKJMfzYDI1lEm4FjcLu8Ks+ouG12+rEaBVwLaK99F0RQYbbNu4o2BownWOTPA2xPZCrUc6h6eLZUT1VazJ1ztP1+p39AbVlBhVw1QzQMX5V2MWuCiYWHb1DFKqv4/12V/bLXJ0d5yWSPBH3gLmrlQ8ntlB6gaoDZDcFEWzJ494T0XDYvApj2JMw+OYUPsdLmZH2bR0N6Arr4/qvQtdoCuNnsWDLnipE/DLBEOxzXKYdu6m5YnW7vb7v18WlFdSK5+lW8ZbFtRjs/V/j9l9NuFZpsDKCLqSUeT8Kv1wjh2b+eWlmZXWz3hZdUdhY+JTLVAF6Xs+/RneRet67DJ1V+vsLNsEyIsLw0KO+KUxje4qek0WxnSS+YUm8sDIK46QFlfbgKnYVvzXrLC920Ngpj0zsAWBOnTezBnQqjVs6kz1kRriMvv0HKqAbq05Kl7UXC1A7e7nUHPNwsaQQafV63XpHcGXB0FluV95QBdnQQtA13OPNkXlmhkNG+SR5v95LHLG4ks73ofoDpxTXpnoLwusvdgToVgMfyiD+M4ZVX4xnwSfpSpidH5UWDtaGFSh4Hm5mbXu0FqWe9yy6eWzX6uu/wOLaXC77K4nHmh5Nvuu7eqDGhOVN7EpsF4y3Gn59G67gC9ZXGOQ43Ise1muicGXNwZqNPwousOUNs7mdRjYMSUz7mdx77SPNpcryTUuufyO1SSA3R5qojLmVerwDZ0vVgsfy7U5cmutfiwSfK1mOl63eV36HM5QJeHubX9kUnvDLzWexDnQrDVk30r2kOuurpTlEz/wPUaoLa8MemdgfbegzgXYo5zFkVjkMtLZcsO0OWmgLb6MumdgWd6D+JciP9zzqJoDHK5EvGJaoAu9//YXC9vL8UMgjk93aEbDSrz5gC7kVLj1OWlsh/KAbq8XCwPG3zWKLcNXZ5N6BcbeiLbgZ8d1zrOvhXTSx7y/RT5B+cdoDY9dFVWKzSXR7pdtS8UuxgJ1kyAf4USWTYiubd5ZLNNku8lr16eXtAgoqsOUNO/3peHV+F39cMnq835/hE2458M9iA3eQjjQpASRtzqgiFR29BvaEnbhrnqANXls3gU2NUFz6sPHHip9QN6e1PuIdir3oJmOpT6/h7KtAXxKa+9Ql0dSNRE+HINUE1gV2fFy/lZPyAk9CY0gzUX8IbewjlwvwVbXe72CTOL1iYyV0eBNfZRrgGqMLhaIDSHaR1g4o2Biwjm8miwRn8v80aFhYIBtgwruLoW+L3p0/dlFLi1KE/o6lQYZd4GwMQTA8VHCHabp6DZDDS5WCw8l03VE9H6S4mkGk+iC28aesNHSxVGlJu/C+JJM5FUBiWSagYTxTlogOD3wMVaoL5tcbYtf2uoYLr87rzZTHlfqqPQv94QLdkKPNh2/vWeYfSPPUjoK70/kZmQf8G2f2dG23QounE61IhEi7LP0zQYicujf8pEV/sxypkXwZ/TiJPNApwRjfz+wRlrYjCkNGMLTR8bGENSSSXxsloDnQ7Q5VnxA5nRrvlMJh4ZoKb0AkFP9Rg87cE04fkUbHoz7YqmSr/Nn9YIsMv95/PFdx4coEay1pexJt4ZwGFcRuhLvD+R2pBn083j8sBOVMQPJGKXp5DNE3GdDrB8ogsOiqbCbOKgXVGbpAGRH4NpUScUYfw33Tp7QrMNfPhieHOecrXrSGW7Sw1QJy6vjdzaVxHI+UPUArVV2iFAfWhZE03pOWrvIWNdneQfdX58JeoEEoxf857LfdydNUANgrg8FWa7BMnOdNI4wTkYcCBoz5AhT6BrE7prdYtJgwzQZ66a3zYNPpal4G+hbLlPeJEDnLmlLrhcWLacO7dJTWETHwzgSJ7isdEgC9NIHkbP/dBZAzkmvhgoafWUy91G88eNK2he6JI2fqlU0g4Z39RFB0XNoKG8FDMctC02kygjA0nsb2C32BJtLKEbCX50HDW/KVNGLD1ixJTVSW8toE0DVgCqOWkSuXZYUqXiDXTRcaaEfB6BwvcA2eOi/IOBsYMxr1T5xSeXlwjpwy5DgTnAAMWZl7mdl2Mfovg9OC5AVGE/qv7rs269dcK4vfeOps+vhMMrjJiyBensDIaDzYGmiWikVOWrUsp7zXHhDfhSF8Kj4H7wMByquyntsiMKuur8xD192t0+iEVGnQRclolpL3XZ0a9UpKAcDOakoMDMRIe9o1rtQ9yDwangYfAxCCIv8/AVYJ+5Uwup7ZJBvxuDGJmBZw/t8a6h9J4ZUDyIik/OmNHct4fhdsE3A2TGBuA88EGQjPH57AKe+x1Y07cBdR4k3q3AX8HbIAp5lEh/UGpbX03n1Ag6rQFeisLglMT5OXrs0En44mouF4dw8XGQqgzpVDSE/+oHHEYT5OkQ4rIoKhig7GiU/UdgfxD1qhvNVvgHGE9ezuR/qIIt6xLhqeAooP0koxY1j0/HluujTshL/Ni/B+HuAot9g5fnMhRGo79bwffL0rlzGoyONRdQcFXUT7Orq8YlaReF6VFwGDqo7+gPYHYE+qj/thlsTwf2caQXhfOTA38AnALicH4kU9CPx3U4nklgPV1IWOQAXXV+ovbF1tbC61U5JgNuAS7LdVH1FVUlNKcXKUArg73An8AjYCFoVN7igangTDCire2YyFompVsGL0saZwE1j5KUZ0g8sR/pUkuhD+lPS5KAGNK+ovK17OLpSfxMbv68MoBjx69hj6q/+m8SAwMtLS19mpqaBpCUulg2ARsC1XRWAcsAySdgIVCzpB1o5cms4jhaJM3FLziOTCjz6kO8BOwbWSKNRfwOwY+njHZ5URuLwl9ouNiUJx8DqR2g8WdZl6d+DrdqpZSluwM8iKtXddxz9d8BEPBPV43Lhl2lLuVuic7dpiYsuRHJES98PyJuAbtEkoD/SD/j0bGU07/4j6LxJ+HjBJ46r/EnM/XEN+H19k6NK/sAdU0DBPo1dln4pa/1Arpsdppsk6Orhvh07Kj5pdH5iQTNz52AjsfFxYgyhLTSUguOyux3ifjZysi7O8B2br5UGcDB46+z1nE1B+0ykzwyoD4/gl4M0lbzq7SgDyfxOcFSaRDpDa9UwMHj56dPn9jFv3VxgFQNtWzH9Wkimr0/0sHMNZO8MjBq1ukE3c9r8ATDyQmOj6kmOIq04hr5TorSx4cNO0bdC4uliwPsuPrQ4rvuHoyxZrC7mVvPMpyJlvL9pF6YlN1TczhSJ0iLSH6gKWV2R6EOvq1rP3M1B/hwFCmnLM5vkOnrp0wnUydiBjr6/f5MMqpZZUk6+wR/GI3SpS2Jd/HqiGjSSDzWz9GgrbsW1RzgUwR6o3tAx87XwJ4sNIEcoz1xczTFa3DiWvhTQE5byw6jGBihRVRYzp9amXlqHpp2GQCR5lUcYHm3Ctf7AWX7odrSSAcm7jOA49Act4hqULHxF/rACLyo308O0HVhtdKiPQArDe3hAAnEiHhhamUgR4+/yn5urlf7Hc06X2aN5SkXOvnDHhjZE16G+GI0Ww/d373/T+r3cIAdNt2bLdt8aauCdKSvJ+2hTDFALUcrUTTJ3xXp7BMM1BxuYekbhASKIyOEqv/vwWq61nKAWg7zarUHHLu2Py+HlmaZuM3AAZinfl+XRM4rjHmCT7pESg1b2rledTPkqg6Q+YDaLWF6jchcurw6xnzPJYPMlq4MaIE/Vw7setWZs0BOcMyYAjWjcT+FjXOcYaS6IVPxae9Xu1XVAXYEvKvaAw5eO5JaoByhiYsMNJU06ruti6Z12CQn6HueYLHY/MW4ceM0L9JlJ3h3rfyv5wCn8JA+8OK6DMTAg103Msf27YTtKzhuv/oEfTvB5mY5waKc4LkO8vQuNt1fy66aDnD2rUOe4aF/13rQsesnUgtcyTGbzJxFDOyYEyICOsGCnOCP4cq1muBj4+p807pYr3DgFDRr/pR6YRy6dxT9BNoXzsQRBhZ94Lv0AOaoFpgX0YjnSZTlvzRosHwBr7x2hSn9iWNX3vtfwsV/1+KiZg2w44FbREqthx27/hNyP+rvWThGWdrNKa2ChgPSrmXI+vkdGCm/55oH7FCfoLrwbvPNLw5hFTAH5EWyvlLAd167+CCFdhB4Jy+Ft5udn3Hue44f/YJL8fyfu8WZtdMnZsxo6VuvbNdtAutBLP4r/46uF4lD957DFj66U3zbIZtyawpldxuM1wJ49Y/lUQLtLN3MLjGnLWoOn5xR8s7kXf5FPd17awLr2evqReDYvY2x53jHbMqzOctjvJqEeRU5ft+TpZuLGhgZl9WBEfWF3thbxnupAa5GJE+AL/UWmSP3tROOaoHtjtiTWzOoAWqH4zysa+8tj8MYGNGAaJZqgk/Nnj12+yFDJnxcj5xea4A4ggVEcGu9SBy7txb2/NIxm/Jqjr5v80Veja+wO/DASCF7NcHre3N+4qdXB9hB4mT+52U0WCYfRu1htw7b7V92GdDyJzlBk0VdAb6bw0UmS+MEs7JiRKO//+sl0z05wJenbzCNyJ71EqEjYTRydOacKSNc3yTSkeyqacbb3NFKAJNFDPitCZaflhPMyBSZttbW1nA3eaBG9FuQN/mRvTnZZaA0Y4u+FNin8lZoPdj7KWF8T5Hh2SJI8xQZz32VnmqAHa+AmsF1OxSz+6rU1PyXZLR2EjbJIAPFLWao+Tsrg6pHrXKg0WHGBegOS+2yuYWQ53nmincHOG7cU0RcdVPBqHMrwfjXIO0/lkpNeZ5KkSD9oSSteYAmPRkI1hxesmIkbRso3MFqlhd7mhvCFWpDh4M8iq0QCaH8JBEFhXU38EUeC61Hm11bMbJPZOUMQtcE8zwS61KwNzDmy5ERaxFHxgD5tjKYA0xqMxCsTzA9y+ZmtrUdE+3WZ3B4Tm0enb5zj40KR+anIo2YUvkXp0tmOMYFc4LpGBj5RaMFyXsf4JKYJ3GYt8EQWT9y4Igp/6kDk8wxcCUaazWESW0GAg+MdGyqek7tJCK9o8GPqyJNQZFrvzB+cG4J50cnc7F8jMajIifZEgiVgRLffybf7stcaUtG4UB9gqic1BSZv+Gdel3a271gNVwD7Phu8P90jygn55og/T9k8sCc2OuEmcWRrdoVZbwTxkRvRMDR4SL7CZa314+zJqj8nVjtu7+R0FWaM3A5nMATyfxApSLVO+dOHa6dRkwywkCpbegylByrBXp/fYL1CTYX4txP8J6WlhZfU9UarjJ2lnd41LZR53ee5/D/eGrDp8T2q5NDgsM2mTKr9d13AtXkTXpnINB+gvAt/xLH9vpNTM6+pndzeoZouAlcEcXVHL9YcZ63w7H0h9r8wAzlOi/Jfah7QYZUTlrVLAyMPDlv2pib/RLluwaoBPHwv+Lf6X4Td+C5D7HhO7xY/r874AAJWTKBMrsq+t4NhmZJ74R19bufYFntiGuCP+T9u9AvP0FqgErzEvC638QdeE79gJPI4K84YEsuTOBl0XSJI0Gey22jeZ3WgZHnMEQtUd8SyAFSmF4i5Ut9p+7Gg+tixtU4wYFumOO+FZRbbZV0BPjAfWtDszCQE2xuZmPa8PcTvKDjB823kYGawEqVF39D/j0KtHFAnuUhjB9NhljNIiOlgLJ7MKqqFbNcRlROg5ppGRh5ETK24317MwgpgWqAShgFXuBf3muBomIHcBUvlfqYTDLAAGVXKweOBh9lQN20qKiBkfGU8+P8KATnYc0TPC+o85P+gWuAiqSjFjidwzV1nnO5CfsPJnPeyzkPmTGf8nsIyl4ErCboPdeSHBhpR82hvGNveVe3esjANUBFiyKqBf61ehK5u6rteCaV2taPdleK3NEancGU3yuI3WqCjVEcqE8QzoPUBP8chvNrzNxeQvMr2g/MByaLGLiWfyv1QpvdThED5Nd3wYeLss/+emQg0IqR5sa30noGvVZJUbFZogqKneqRtLwEuwFDV1vCkB2lnQHy6xBgTrCxNzTODRQOD7MMhdIErlBImyTMrjjP++FoCLiGsrRO3onIiv3WHPaVU3E1hx9ubT0i0Ly/7taFMghSGSkv++Gc26hwJSmFwsOcHsTLNafrZTtLKwOUYxsYaTxzohwY+QJ1NM3slsbVqv1E2DXAQmHmltp8cmrtJHN556tYfRsvlS2/ykj2W03QV0ZFWRO8cdy4QjaWnPKi7wHUOWrSlYFXOI3uoy2+yqw9VI8B8sv6BLuWYS9nwfoEew6MvEeiWVpuWt4V9u9emMphGHWwn1TvpbN76WKA/DIn2PiLqgqQr8nSyn2erdxZ+o9cCb27LtJShgEbA31NzaQ6A+dxecVIM8EiD40B8sqcYPVyXO9qMCe4aFPVn5NA/9AysltEkXpVFP856Z3ZLU07XcLAPRweS3+TjZwv4SS1R5RnGxhpPHcCDYw0nlxjT0TtAFXDuQ9s15hauQo9F2tPwglenyurM2qsOUFfGZdaJxj+KHAFP7zU73P6M/BpxWU77MrAAE41V/B3tnyuKzFpPLPRYV+5otFh3xso+ErR40OR1gA7deDlvoBj3x2infHk4L9qyyfzkj2eA1szbaLVBH1l32c8NZby/RdfT0fwUKQ1wAp9mzl+vuLcDqszsBuX7+HlOqXtwqHLVA9iV9PAgNUEfeVCoK20fKXYy0Ox1AClAy/1AfxrAXE5XSWbZbkd5f8fL5p2LzZJKQNWE/SVManpE4zNAYomCssk/n1fxyaeGFhAqLPAuThC9aeapJABc4K+MiUVTjBuB7geVGmZ3CBflOX3oTZM/xVOMBtLgXKYT+YEfWV64k4w1uYoL/Ar0HQKkOEm3hkYRtCbecm0uubL3h+zkHExQNm2TVUbJzvx0eFYa4CL+NESl8J4jk9snC97AgbeBtp2bHzHD4qRkiIGrCboKzMSGx1OwAGW+wL14aApYFtfdNlDYuBFMAFcjCOUUzRJCQPmBH1lRCLN4UQcoOihkGiLqLvAyjo38c3ALJ48H1yOIwz8kRjfWtiDXRgwJ9iFDq8nsTvBxBygGKGQaFcUNYdNgjPwHFFMBHKELwePzmIIyoA5QV8MxuoEE3aAmhNYUufxQb6osoeqMTCfi9qU9lIc4cxqAexafAyYE/TFdWx9grGOAnenolgsaJvrscBe1O7k+D9fn0d/Ch7i5WsBo0pTBtr3bhvkE95WBPuDm8CEUkuTRiwbFn6EbHS4YdYKqVsx0rgJDTxBAdsRLAQm0TDwONH+AmzWQLbkMigcbQWawQxQKee1+HSCIpKIbD/BSja9HQfaWTpTBRg+jvbGiYUKwMC7PHsLOAL0z1QBiVBZuBgIjgV3gg9ALTnfnGAtaiK7HqkTTLQPsHuZhkINiNh28d2Jieb8DaJ9ANwA7qWplqvNKihrQ7B7DzAa7ARWB16EEfcx7NgzWZ31DQvp2qaqDbNWXjihPTND30UmXQ5wav/lC8PnXgc/ezbOkT0RgIF3eHY6uBu0gqcpbAv574zgeFbDmK3BSPA1oDmoKwE/cv7kyWNOHjPGnKAf8nw+E8nASKocoIihoG7AP72Im+rcJBEG9P3iR4FqiI+Af+MQ3+R/ZoRytBbKqs9zB7Az0CdJvwTCkvMLOMGiOcGw+PQST+hOMHUOUCxQeLX2VQv/19S5SeIMaGrNs+Bx8AR4BrASZeQbxWKrCmViUiqNYMRwipzdhkDrpL8CtgH6Ae0HopQLqAmOtZpglBT3iDvUeYKpdIAyGSf4bf5dDZbVuUmqGND0Ja06eQmo71BQrXEueAWof/GdwjS28Lqj8HGxuTzdiUuNCWvGizTIly2MKK3Ak1o+qR/E9YBqcoPAxh3/NaCzBkhiWtcF1ATHWk0Q9uMTOcETaZVoTXwgSa0DlFU4QQ2IaGDEJDsMyDl+AN4D6kd8F6iPUdD1j8DHQDXHT4GkBPoC/dgtD+TwVgFyeitX/NdHtpJwciRbV2xgpC49kdwMpSaYagco2nCCv+PfqZFQaJEaA+ExYH2C4XHpNabATjCNv6ZdjZ885pdcuLTrRTszBlLHwAmFppZz/c4TpDlnK0Yaz1Ktzgn0tbnU1wDFyVymx/QfPvcqDvfTuYkxkGIGbIpM/JnjuyaYCQcoPmkKax7XP8FInZsYAylmwEaH488cX04wMw5QfOIE1+HfDUBzu0yMgTQzYH2C8edOw04wUw5QfOIENeVBTlAz+U2MgTQzcAHL5vgQuK0YiTGTNLvA88fX0z8I0o05Oovncek74Olut+zUGEgbA8fzKezxNjASa7YwMd77wEjmHKCoxAm2808TpWcAE2MgzQwc32Sjw3Hnj5zgBFqLJ/SWcOaawJUGYaBWAvwv2Kryuh0bAylkwEaH488U9Qn+gApTzWl0mXaA4hMnOIh/1wLrExQhJmlmwAZG4s8drT7aDyd4V7WkM9kErjQEw7QGdV/wr8rrdmwMpJABmywdf6ZoWeVFVJQGVEs68w5QRuEENTCiPsG7dW5iDKSYgROsTzD23NmQFM/hSwc9/F3mm8CVVOLltXhe7f39K6/bsTGQQgasTzD+TDmUypKWHC6WHh5x8Z0MHmDcwnnTBnRuOZ5BC0zlHDFQrgna1+ZizfFxVJJWr0zRKQcowwbsNO/DQmHcsRyeUWmoHRsDKWRAfYIs5rdPbsaUN5o1cnRlWk41gSsN0zHeXvOA/gi0z5yJMZBWBoLuJ/hdDLsYLJdWA1OkVzu6bEdr8W3p5FwNUEZ1CkZSsAr/AV7vvGb/jYEUMsAPdcu5AZrDV2KTajbabNakPgMDub14VymnHaB4wAlez79RwFaNiBCTtDKwqDns8+PrlHPbT9B7zh5K67Dc+nXeAYoTCsd0/u0FbtW5iTGQUgaOV5+grR2OPHd2JIXBSiUXDlCG4gRfam8dpE0U/qxzE2MgpQyU1w4HaA5bTbD3jF2RILsrmNODINV5KBX52tgR3PsT0LxBE2MgjQzYsrloc+XvVIoOy00NcAmXxRKGX8K5msRPLrluR8ZAqhiwPsFos2ObGTOa++awBriEVTpC1+ZMNcFDl1y1I2MgVQxYTTCa7FhAtFvlsAa4hE1qgq8Xi4XvceVEsHDJHTsyBlLDQLkmaAMjoefHKsS4fq5rgJWUUhvcnvPzwFcrr9uxMZASBpjTOubkANvr22Tpnhk5Otc1wEo+qA0+wvk3gJrE2kjRxBhIEwOaLB1k2ZxNlu6Zm2uZA6wgBSf4DvgJl7S11rMVt+zQGEgDA+VvjAScInMUhtiKkUW5uZI5wCrFGid4E5d3AxPBF1WC2CVjICkGNFn63AB9gqoJmhNclHuLloMklZNZSJe+QdUGzwSbZkFf0zE3DLCfYPHkMWP8dddQrju3jcvzBgqHWA2wl/eF2uB1BNkVjAef9BLcbhsDcTHAfoKlIDVBWzFSKLxlo8ANFFd+NUcQXPsMDm/gMQtqDETJwAWFmcUfFbfw9+NMmc7r6LA+oD7MaoANFE1qg63sOP01HtFAyasNPGpBjYGoGDi+sHnpVL+RU6bzOjr8JpzNtxqgz5LDL+dGPPpf4DCwjM9o7DFjIAgD+uTjReAcHJm+juhbctgnqK9I7mw1QJ9FhgL3PKtItAnlnuAen9HYY8aAXwY0U2Ek5ZDJ0cGcnxQgjrz1CbZh8xfmAP0Wv/Jz5Y0VWltbR2pjBa0nfjpQdPawMdA7A5qwvz8/vvrY98O9B/ceImdOcIqYsSaw9/LRa0iaEVpfqDlWJ4MNe33AAhgD3hnQxPw/TZs25vKddprMh7+ikxw0h1+HvS1x+K+ZAwynHInHUmdUFKB1Of4hOBb067xu/40BHwy084zWqF/CC/u2j+d9PeK4E7ySGjQtNlpwvtixhzwxQCHqT0A5QfUVrufpIQtkDCxi4AX+/Q+Q43stCVIcdYKqqOwFp3eKU3OAMZQsCtIAkpETPBLIKZoYA7UYeI4bWoI5KSnHV6mYg07wIeokuxaLEz+VneYAK3M74mMKk2qB2n9Q/YSbRJycRZ8tBjSAphrfVTi+t9KkumNOsAl+r+nk10aBO5mI4T/EvwL+QFI7ADlBfo1McsyANtpoBVqNsSNl43yQKueHXi5NkWmdPn2iPpNrkgYG2tqOWYZf12+Ca8D7wCQfDCzAzMvB7s3NpcxUQtD3u+BDkEX5AKVV8egi1gTuQkdSJ+Uv1W1O6tqhYwzYOClNLN1IGZhJ7FcDmrkF+vqKi2cORJpqiJHjRFRGLwJZ20Xmt3D+6+6cmwMMsXCEERUFTJ/qHAUYpi+MACsCk+wyoG/N3AUu13+auO9n15RFmmfQCd7D/Ml9qs2fNAeY2tJYrhV+GfX2BweArwDLL0jIgHyGjm1gMriemsfz3WseGbChrooZcoIaVf86Pzzt1QyyF6oaKym7NmNGU9/NN2/Rx5rkDL8FbHPWlOUR6qg5q5Hcm8B1YyYXpk8eU/ycY2clA07wVcjfB+enH6OqYg6wKi3pvUihU5NY+xHuA7QGWc7Q8hESEhA5uBngNnBTe/sRjwwaNOmjBPRILEnK48Ekrj7BFRJTonrCr3BZU14eqH570VV7ceqxk/J789tGr9Bv6A3boeY3wdfB1mB5YBIdA+8R9WNA/Xq3zZ499okhQyZ8HF1y6Y8ZJ7gvWl4M1kqJtrPQ47v1an6depoD7GQi4/9LpWamU5ym2uCuQM5QTeYNgUkwBjRXbw6YBu4GD3T06em6SQcDOMGhHKomqL7qJOUOEj+2Vp9fd8XMAXZnxJFzCuRqmLIV2BnsArYBGwDLc0ioI3Jsc4FqeWo+PQhm8EK9y3+TOgxQ5tbk9hngaBD3/EaNrp9FjfzMRmrk9jLAmvtSHlFeHTs3A9sDTQhVc3kgyPs0m3fgQDW8J8BDQB3mz1LL43r25umhe+KCI9wbJZqByloccjuJ/JofqYfjSMzSyDwDpeKsWaOWpaAOBqPBL0ELeAK8BVyULzDqDfAouBL8HIwCg7Qih0FcqwyEWK7ntw1dAW6PBuI7ClF+toL9CxlaTRMixRZV2Ay0tV2opXkbgJ3A4eAMIMf4MJgL3gNpl3dR8AXwL3A1+A04FOwI+jVPKS0dNm8WX20G5swZsRy87wdUjl4DQeVFIrgIjGxqaelTO2Vvd+xXzxtPOQ5VKjY3F4qnnVbQChX18fQD6wP1J+q/ztcGawCFUZNaUyKWBfpYVNBCqqkmnwKNtH4ANAq7EOirXq8DTXd4qQPzO87fKI4rvEsjjLl51oyFkxRIuRtG5WU42B1o9sIgoHKjslJNPuSi8vg58Ai4FzxE9wQbRoSTr+YAYdQkOAMt/BrvstHlyzItR86vE3KGQqdDVEHXNB1d695JLkenjmwV+k86/utY1zqvvz99+r4f3jT0ho+a+aAN100yy0DZIcr5rQvWAauA5YBE+b4AaCLzazg8fvDCcXjE10X+P8OkdrFfeuubAAAAAElFTkSuQmCC" alt="Qi logo"></div>
    </div>
    <p class="sp-review">Please ensure you review the statement and inform us of any errors in the entries within a maximum of 14 days from the date of issue. Otherwise, the statement will be considered accurate.</p>
    ` : ""}
  </div>`;
}

function renderStatement() {
  const a = state.account;
  let opening = a.openingBalance || 0;
  /* الحساب زمني (افتتاحي كل شهر = ختامي الذي يسبقه) ثم يُعرض من الأحدث للأقدم */
  const sections = getPeriodMonths(state.months).map((m) => {
    const mt = state.transactions
      .filter((t) => (t.date || "") >= m.start && (t.date || "") <= m.end)
      .sort((x, y) => (y.date || "").localeCompare(x.date || "")); // الحركات: الأحدث أولاً
    const totalCredit = mt.filter((t) => t.type === "deposit").reduce((s, t) => s + t.amount, 0);
    const totalDebit = mt.filter((t) => t.type === "withdraw").reduce((s, t) => s + t.amount, 0);
    const closing = opening - totalDebit + totalCredit; // الختامي = الافتتاحي - سحب + إيداع
    const section = monthSectionHTML(m, mt, opening, closing, totalCredit, totalDebit, a);
    opening = closing; // افتتاحي الشهر التالي (الأحدث) = ختامي هذا الشهر
    return section;
  });
  $("stmtMonths").innerHTML = sections.reverse().join(""); // الأشهر: الأحدث أولاً
}

function renderAll() {
  renderStatement();
  save();
}

/* ---------- الأحداث ---------- */
document.addEventListener("DOMContentLoaded", () => {
  /* كل رفرش = إعادة تعيين من جديد: اسم فارغ + أرقام وحركات جديدة (بدون استرجاع المحفوظات) */
  resetAll();
  $("year").textContent = new Date().getFullYear();
  document.querySelectorAll("#monthsSeg .seg-btn").forEach((b) =>
    b.classList.toggle("active", parseInt(b.dataset.m, 10) === state.months));
  document.querySelectorAll("#minSeg .seg-btn").forEach((b) =>
    b.classList.toggle("active", parseInt(b.dataset.v, 10) === state.minBalance));
  document.querySelectorAll("#endSeg .seg-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.e === state.endMode));

  // توليد أرقام جديدة (حساب + جوال)
  $("regenBtn").addEventListener("click", () => {
    state.account.accountNumber = generateAccountNumber();
    state.account.mobileNumber = generateMobileNumber();
    renderAll();
    toast("🎲 تم توليد أرقام جديدة");
  });

  // مزامنة بيانات الحساب فور أي تعديل
  // تحديث الكشف فور كتابة الاسم
  $("accountHolder").addEventListener("input", () => {
    readAccountForm();
    renderAll();
  });

  // تغيير مدة الكشف: توليد حركات جديدة للفترة المختارة
  $("monthsSeg").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.months = parseInt(btn.dataset.m, 10);
    document.querySelectorAll("#monthsSeg .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    state.transactions = generateRandomTransactions();
    renderAll();
    toast(`📅 كشف ${state.months} أشهر — حركات جديدة`);
  });

  // تغيير أقل رصيد: رفع الافتتاحي إن لزم + توليد حركات متوافقة
  $("minSeg").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.minBalance = parseInt(btn.dataset.v, 10);
    document.querySelectorAll("#minSeg .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    ensureOpeningInBand();
    state.transactions = generateRandomTransactions();
    renderAll();
    toast(`🔒 أقل رصيد: ${state.minBalance.toLocaleString("en-US")} IQD`);
  });

  // نهاية الكشف: آخر الشهر السابق أو حتى اليوم
  $("endSeg").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.endMode = btn.dataset.e;
    document.querySelectorAll("#endSeg .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    state.transactions = generateRandomTransactions();
    renderAll();
    toast(state.endMode === "today" ? "📅 الكشف حتى تاريخ اليوم" : "📅 الكشف حتى آخر الشهر السابق");
  });

  // توليد حركات عشوائية جديدة
  $("regenTxBtn").addEventListener("click", () => {
    state.transactions = generateRandomTransactions();
    renderAll();
    toast("🧪 تم توليد حركات عشوائية جديدة");
  });

  // طباعة — اسم ملف PDF المقترح = "كشف + اسم صاحب الكشف" (يأتيه المتصفح من عنوان الصفحة)
  $("printBtn").addEventListener("click", () => {
    renderStatement();
    const holder = (state.account.accountHolder || "").trim();
    const oldTitle = document.title;
    document.title = holder ? `كشف ${holder}` : "كشف حساب شخصي";
    const restoreTitle = () => { document.title = oldTitle; };
    window.addEventListener("afterprint", restoreTitle, { once: true });
    window.print();
  });

  // تنزيل PDF مباشرة (بدون نافذة الطباعة): التقاط كل شهر ثم تقسيمه تلقائياً على صفحات A4
  $("pdfBtn").addEventListener("click", async () => {
    renderStatement();
    const holder = (state.account.accountHolder || "").trim();
    const filename = holder ? `كشف ${holder}.pdf` : "كشف حساب شخصي.pdf";
    toast("⏳ جاري تجهيز ملف PDF…");
    await new Promise((r) => setTimeout(r, 60)); /* فرصة للرسم قبل الالتقاط */
    try {
      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF("p", "mm", "a4");
      const months = document.querySelectorAll("#stmtMonths .sp-month");
      if (!months.length) { toast("⚠️ لا يوجد كشف للتنزيل"); return; }
      let firstPage = true;
      for (const el of months) {
        const canvas = await html2canvas(el, {
          scale: 2, backgroundColor: "#ffffff", useCORS: true, logging: false,
        });
        const imgData = canvas.toDataURL("image/jpeg", 0.94);
        const imgW = 210; /* A4 بالملم */
        const imgH = (canvas.height * imgW) / canvas.width;
        const pageH = 297;
        let y = 0;
        while (true) {
          if (!firstPage) pdf.addPage();
          firstPage = false;
          pdf.addImage(imgData, "JPEG", 0, -y, imgW, imgH); /* الصفحة تقصّ ما يجاورها تلقائياً */
          y += pageH;
          if (y >= imgH - 1) break;
        }
      }
      /* ميتاداتا مخصصة: المنشئ (Creator) والمنتج (Producer) = x-easypdf/fop
         كما في كشف حساب مرجعي حقيقي (دون sTitle/Subject لأن jsPDF لا يكتبها أصلاً) */
      const info = "/Creator (x-easypdf/fop)\n/Producer (x-easypdf/fop)";
      let out = pdf.output();
      out = out.replace(/\/Producer \(jsPDF [^)]*\)/, info);
      /* تحويل بايتات آمن — لا نمرر out عبر encodeURIComponent/unescape لأن البايتات
         ≥0x80 ستُتلف (تتحول لكل بايت بايتين) فيتلف الملف والصفحات تبيضّ. */
      const arr = new Uint8Array(out.length);
      for (let i = 0; i < out.length; i++) arr[i] = out.charCodeAt(i) & 0xff;
      const blob = new Blob([arr], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast("✅ تم تنزيل الكشف PDF");
    } catch (err) {
      console.error(err);
      toast("⚠️ تعذر إنشاء PDF — حاول مجدداً");
    }
  });

  // إعادة تعيين (بدون رفرش): مسح الاسم + أرقام وحركات جديدة
  $("resetBtn").addEventListener("click", () => {
    resetAll("♻️ تمت إعادة التعيين — أرقام وحركات جديدة");
  });

  // مسح الكل (باعتراض المستخدم) — نفس منطق إعادة التعيين
  $("clearBtn").addEventListener("click", () => {
    if (!confirm("سيتم مسح جميع الحركات وبيانات الحساب نهائياً. هل أنت متأكد؟")) return;
    resetAll("🗑️ تم مسح البيانات وتوليد كشف جديد");
  });

  /* ═══════════ التبويبات: كشف الحساب / حجز طيران ═══════════ */
  const switchTab = (name) => {
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    const panel = document.getElementById("tab-" + name);
    if (panel) panel.classList.add("active");
    document.querySelectorAll(".tab-link").forEach((l) => l.classList.toggle("active", l.dataset.tab === name));
    if (name === "flights") ensureFlightDates();
  };
  document.querySelectorAll(".tab-link").forEach((a) =>
    a.addEventListener("click", (e) => { e.preventDefault(); switchTab(a.dataset.tab); }));

  // نوع الرحلة: إظهار/إخفاء تاريخ العودة + تحديث الليالي
  $("tripTypeSeg").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    document.querySelectorAll("#tripTypeSeg .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    const round = btn.dataset.t === "round";
    $("returnField").style.display = round ? "" : "none";
    if (round && getDateField("depDate") && !getDateField("retDate")) autoReturnDate();
    updateNights();
  });

  // درجة السفر
  $("classSeg").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    document.querySelectorAll("#classSeg .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
  });

  ensureFlightDates();
  $("returnField").style.display = "none"; // الافتراضي: ذهاب فقط
  updateNights();
  $("nightsMinus").addEventListener("click", () => stepNights(-1));
  $("nightsPlus").addEventListener("click", () => stepNights(1));
  $("swapBtn").addEventListener("click", () => {
    const f = $("flightFrom"), t = $("flightTo");
    const v = f.value; f.value = t.value; t.value = v;
    refreshTripSummary();
  });
  $("flightFrom").addEventListener("input", refreshTripSummary);
  $("flightTo").addEventListener("input", refreshTripSummary);
  ["adults", "children", "infants"].forEach((id) => {
    $(id).addEventListener("change", () => {
      /* كل بالغ يحمل رضيعاً واحداً كحد أقصى (لأن الرضيع يجلس في حضنه) */
      const a = paxVal("adults"), i = paxVal("infants");
      if (i > a) {
        $("infants").value = a;
        toast(`⚠️ لا يمكن أن يزيد الرضع على البالغين — كل بالغ يحمل رضيعاً واحداً كحد أقصى (${a})`);
      }
      if (typeof buildPaxNameRows === "function") buildPaxNameRows();
      refreshTripSummary();
    });
    $(id).addEventListener("input", refreshTripSummary);
  });
  $("genTicketBtn").addEventListener("click", () => {
    genTicket();
    $("ticket-template").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("regenTicketBtn").addEventListener("click", () => genTicket());
  /* عنوان طباعة التذكرة = تكت + أسماء المسافرين الفعلية (first_family) مفصولة بـ"، "
     وإن لم يُدخل أي اسم: "تكت طيران" */
  const ticketPrintTitle = () => {
    const box = $("paxNamesList");
    const map = {};
    const order = [];
    if (box) {
      box.querySelectorAll("input").forEach((inp) => {
        const k = inp.dataset.paxKey, kind = inp.dataset.paxKind;
        if (!k || kind === "dob") return; /* تاريخ الميلاد ليس اسماً */
        if (!map[k]) { map[k] = { first: "", family: "" }; order.push(k); }
        const v = (inp.value || "").trim();
        if (kind === "first") map[k].first = v; else map[k].family = v;
      });
    }
    const names = order.map((k) => {
      const first = map[k].first, family = map[k].family;
      if (first && family) return `${first.toUpperCase()}_${family.toUpperCase()}`;
      const any = (first || family).trim();
      return any ? any.toUpperCase() : "";
    }).filter(Boolean);
    return "تكت " + (names.length ? names.join("، ") : "طيران");
  };
  $("printTicketBtn")?.addEventListener("click", () => {
    document.body.classList.add("printing-ticket");
    const oldTitle = document.title;
    document.title = ticketPrintTitle();
    const cleanup = () => {
      document.body.classList.remove("printing-ticket");
      document.title = oldTitle;
    };
    window.addEventListener("afterprint", cleanup, { once: true });
    setTimeout(cleanup, 4000); // احتياط: لو أُلغيت الطباعة أو لم يعمل afterprint
    try { window.print(); } catch (e) { cleanup(); toast("🖨️ اطبع من قائمة المتصفح"); }
  });

  /* ═══ ⬇️ PDF احترافي: التقاط التذكرة وتوليد PDF بميتاداتا مرجعية (بدون أي معلومة إنشاء) ═══ */
  $("pdfTicketBtn").addEventListener("click", async () => {
    const tpl = $("ticket-template");
    const sheet = tpl ? tpl.querySelector(".tkt-sheet") : null;
    if (!sheet) { toast("⚠️ أنشئ التذكرة أولاً ثم نزّل PDF"); return; }
    toast("⏳ جاري تجهيز PDF الاحترافي…");
    await new Promise((r) => setTimeout(r, 60));
    /* ⚠️ التذكرة داخل #tab-flights (.tab-panel display:none ما لم يكن نشطاً) —
       إظهار التبويب مؤقتاً وقت الالتقاط كي لا تصبح أبعاد الـ sheet 0×0 */
    const tab = sheet.closest(".tab-panel");
    const tabWasHidden = tab && getComputedStyle(tab).display === "none";
    const prevTabDisplay = tab ? tab.style.display : null;
    if (tabWasHidden) tab.style.display = "block";
    const prev = {
      border: sheet.style.border, borderRadius: sheet.style.borderRadius,
      boxShadow: sheet.style.boxShadow, padding: sheet.style.padding,
      width: sheet.style.width, minHeight: sheet.style.minHeight,
    };
    /* محاكاة مرئية الطباعة: بلا حدود/ظلال، بهوامش الورقة، بارتفاع A4 تام 842pt */
    sheet.style.border = "none"; sheet.style.borderRadius = "0"; sheet.style.boxShadow = "none";
    sheet.style.padding = "0 17.6pt 0 32.6pt"; sheet.style.width = "595pt"; sheet.style.minHeight = "0"; /* الهوامش العلوية/السفلية تُضاف لكل صفحة في الترحيل */
    try {
      await new Promise((r) => setTimeout(r, 120)); /* فرصة لتطبيق العرض قبل الالتقاط */
      const canvas = await html2canvas(sheet, { scale: 2, backgroundColor: "#ffffff", useCORS: true, logging: false });
      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF("p", "mm", "a4");
      const imgData = canvas.toDataURL("image/jpeg", 0.95);
      /* ترحيل نظيف بهوامش كاملة في كل صفحة: كل صفحة A4 تعرض مقدار 798.5pt من
         التذكرة داخل هوامش — علوي 15pt وسفلي 28.5pt (مستطيلات بيضاء تغطي
         أطراف الصورة الممتدة) وجانبين 32.6/17.6pt من padding الورقة. */
      const imgW = 210, imgH = (canvas.height * imgW) / canvas.width;
      const pageH = 297, mTop = 15 * (210 / 595), mBot = 28.5 * (210 / 595);
      const contentH = pageH - mTop - mBot; /* ≈ 281.65mm ≈ 798.5pt لكل صفحة */
      let k = 0;
      while (k * contentH < imgH - 1) {
        if (k > 0) pdf.addPage();
        pdf.addImage(imgData, "JPEG", 0, mTop - k * contentH, imgW, imgH);
        pdf.setFillColor(255, 255, 255);
        pdf.rect(0, 0, imgW, mTop, "F");            /* هامش علوي أبيض */
        pdf.rect(0, pageH - mBot, imgW, mBot, "F"); /* هامش سفلي أبيض */
        k++;
      }
      /* ميتاداتا احترافية بدل التلقائية (jsPDF لا يكتب /Creator أصلاً → الإخفاء تام) */
      const info = "/Title (Travelport Viewtrip - My Trip)"
        + "\n/Subject (Designed exclusively for users booking travel through a Travelport-powered agency, Travelport ViewTrip is the ultimate itinerary manager.)"
        + "\n/Keywords (ViewTrip, Travelport, itinerary management, itinerary, flights, hotels, travel agent, assistant, view trip, trips)"
        + "\n/Producer (Winnovative HTML to PDF Converter 12.15)";
      let out = pdf.output();
      out = out.replace(/\/Producer \(jsPDF [^)]*\)/, info);
      /* ⚠️ لا تمرر out عبر encodeURIComponent/unescape — سلسلة ثنائية والبايتات ≥0x80
         ستُتلف وتتحول لكل بايت بايتين (0xC3 0xBF…) فتصبح صورة الـ PDF تالفة والصفحة بيضاء.
         نحول البايتات مباشرة حرفاً حرفاً كما هي. */
      const arr = new Uint8Array(out.length);
      for (let i = 0; i < out.length; i++) arr[i] = out.charCodeAt(i) & 0xff;
      const blob = new Blob([arr], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = ticketPrintTitle().replace(/[\\/:*?"<>|]/g, "-") + ".pdf";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      toast("✅ تم تنزيل PDF بميتاداتا احترافية");
    } catch (err) {
      console.error(err);
      toast("⚠️ تعذر إنشاء PDF — حاول مجدداً");
    } finally {
      for (const k in prev) sheet.style[k] = prev[k];
      if (tabWasHidden) {
        if (prevTabDisplay) tab.style.display = prevTabDisplay;
        else tab.style.removeProperty("display");
      }
    }
  });

  /* ═══ حجز فندقي مع التذكرة (من زر "حجز فندقي مع التذكرة" في التذكرة) ═══ */
  let hwtFlightData = null; // { toCode, toName, depDate, retDate, nights }

  function openHotelWithTicketModal() {
    const f = lastFlight;
    if (!f) { toast("⚠️ أنشئ التذكرة أولاً باختيار رحلة"); return; }
    if (!f.toCode || !f.toName) { toast("⚠️ بيانات الوجهة غير مكتملة"); return; }
    const dep = getDateField("depDate");
    const ret = getDateField("retDate");
    if (!dep) { toast("⚠️ تاريخ المغادرة مطلوب"); return; }
    if (!ret) { toast("⚠️ تاريخ العودة مطلوب (اختر ذهاب وعودة)"); return; }

    // تخزين بيانات الرحلة للاستخدام عند إنشاء الحجز
    hwtFlightData = {
      toCode: f.toCode,
      toName: f.toName,
      depDate: dep,
      retDate: ret,
      nights: Math.max(1, Math.round((new Date(ret + "T12:00:00") - new Date(dep + "T12:00:00")) / 86400000))
    };

    // تعبئة المودال
    $("hwtHotelName").textContent = "جاري البحث عن فنادق...";
    $("hwtHotelAddr").textContent = "—";
    $("hwtCheckin").textContent = formatArabicDate(hwtFlightData.depDate);
    $("hwtCheckout").textContent = formatArabicDate(hwtFlightData.retDate);
    $("hwtNights").textContent = `${hwtFlightData.nights} ${hwtFlightData.nights === 1 ? "ليلة" : "ليالي"}`;

    // بناء صفوف النزلاء (نزلاء الرحلة)
    const paxInfo = collectPaxInfo();
    const guestRows = paxInfo.map((p, i) => `
      <div class="pn-row">
        <input type="text" class="pn-name guest-input" placeholder="${i === 0 ? "اسم النزيل الأول (القائد)..." : `اسم النزيل ${i + 1}...`}" value="${escapeHtml(p.name)}" data-pax-key="${p.key}" data-pax-kind="${p.kind}" autocomplete="off">
      </div>
    `).join("");
    $("hwtGuestRows").innerHTML = guestRows;

    // إظهار المودال
    $("hotelWithTicketModal").hidden = false;
  }

  function closeHotelWithTicketModal() {
    $("hotelWithTicketModal").hidden = true;
    hwtFlightData = null;
    $("hwtGuestRows").innerHTML = "";
  }

  function hwtBuildGuestRows(count) {
    const rows = [];
    for (let i = 0; i < count; i++) {
      rows.push(`<div class="pn-row"><input type="text" class="pn-name guest-input" placeholder="${i === 0 ? "اسم النزيل الأول (القائد)..." : `اسم النزيل ${i + 1}...`}" autocomplete="off"></div>`);
    }
    $("hwtGuestRows").innerHTML = rows.join("");
  }

  // مستمع زر "حجز فندقي مع التذكرة"
  $("hotelWithTicketBtn").addEventListener("click", openHotelWithTicketModal);

  // مستمع إلغاء
  $("hwtGuestCancelBtn").addEventListener("click", closeHotelWithTicketModal);

  // مستمع إغلاق بالخارج
  $("hotelWithTicketModal").addEventListener("click", (e) => {
    if (e.target && e.target.id === "hotelWithTicketModal") closeHotelWithTicketModal();
  });

  // مستمع إضافة نزيل
  let hwtGuestCount = 0;
  $("hwtGuestAdd").addEventListener("click", () => {
    hwtGuestCount++;
    hwtBuildGuestRows(hwtGuestCount + 1);
  });

  // مستمع تأكيد وإنشاء الحجز الفندقي PDF
  $("hwtGuestConfirmBtn").addEventListener("click", async () => {
    if (!hwtFlightData) { toast("⚠️ بيانات الرحلة غير متاحة"); return; }

    // جمع أسماء النزلاء
    const guestInputs = $("hwtGuestRows").querySelectorAll(".guest-input");
    const guestNames = Array.from(guestInputs).map(inp => (inp.value || "").trim()).filter(Boolean);
    if (!guestNames.length) { toast("⚠️ أدخل اسم النزيل الأول على الأقل"); return; }

    // البحث عن فنادق في الوجهة (استخدام نظام الحجز الفندقي الموجود)
    toast("⏳ جاري البحث عن فنادق في " + hwtFlightData.toName + "...");
    
    // استخدام نظام البحث الفندقي الموجود
    const city = hwtFlightData.toName;
    const checkIn = hwtFlightData.depDate;
    const checkOut = hwtFlightData.retDate;
    const nights = hwtFlightData.nights;
    
    // تعيين حقول البحث الفندقي
    $("hotelCity").value = city;
    setDateField("hotelIn", checkIn);
    setDateField("hotelOut", checkOut);
    $("hotelNightsInput").value = String(hwtFlightData.nights);
    updateNights(); // لتحديث الحقول

    // إغلاق المودال الحالي
    closeHotelWithTicketModal();

    // التبديل لتبويب الفنادق وتنفيذ البحث
    const switchTab = (name) => {
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      const panel = document.getElementById("tab-" + name);
      if (panel) panel.classList.add("active");
      document.querySelectorAll(".tab-link").forEach((l) => l.classList.toggle("active", l.dataset.tab === name));
    };
    switchTab("hotels");

    // تنفيذ البحث
    await new Promise(r => setTimeout(r, 200));
    if (typeof searchHotels === "function") {
      await searchHotels();
    }
    
    toast("✅ تم الانتقال لتبويب الفنادق — اختر فندقاً ثم اضغط \"إنشاء إثبات الحجز\"");
  });

  $("nightsInput").addEventListener("input", (e) => {
    const cleaned = e.target.value.replace(/\D/g, "");
    e.target.value = cleaned;
    if (cleaned === "") return;
    let n = parseInt(cleaned, 10);
    if (n < 1) n = 1;
    if (n > 30) n = 30;
    nights = n;
    autoReturnDate();
  });
  $("nightsInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("nightsInput").blur(); }
  });
  $("nightsInput").addEventListener("blur", () => {
    const v = parseInt($("nightsInput").value.replace(/\D/g, "") || String(Math.max(1, nights)), 10);
    nights = Math.max(1, Math.min(30, v));
    updateNights();
    autoReturnDate();
  });

  /* ---------- التقويم المنبثق ---------- */
  $("depDate").addEventListener("click", () => openCalendar("dep"));
  $("depDate").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); openCalendar("dep"); }
  });
  $("retDate").addEventListener("click", () => {
    if (!getDateField("depDate")) { toast("⚠️ اختر تاريخ المغادرة أولاً"); openCalendar("dep"); return; }
    openCalendar("ret");
  });
  $("retDate").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (!getDateField("depDate")) { toast("⚠️ اختر تاريخ المغادرة أولاً"); openCalendar("dep"); return; }
    openCalendar("ret");
  });
  /* حقلا الحجز الفندقي: الوصول (hIn) والمغادرة (hOut) */
  $("hotelIn").addEventListener("click", () => openCalendar("hIn"));
  $("hotelIn").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); openCalendar("hIn"); }
  });
  $("hotelOut").addEventListener("click", () => {
    if (!getDateField("hotelIn")) { toast("⚠️ اختر تاريخ الوصول أولاً"); openCalendar("hIn"); return; }
    openCalendar("hOut");
  });
  $("hotelOut").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (!getDateField("hotelIn")) { toast("⚠️ اختر تاريخ الوصول أولاً"); openCalendar("hIn"); return; }
    openCalendar("hOut");
  });
  $("calPrev").addEventListener("click", () => {
    cal.viewMonth--;
    if (cal.viewMonth < 0) { cal.viewMonth = 11; cal.viewYear--; }
    if (cal.target === "dob") {
      const now = new Date();
      const minY = now.getFullYear() - 3, minM = now.getMonth();
      if (cal.viewYear < minY || (cal.viewYear === minY && cal.viewMonth < minM)) { cal.viewYear = minY; cal.viewMonth = minM; }
    }
    renderCalendar();
  });
  $("calNext").addEventListener("click", () => {
    cal.viewMonth++;
    if (cal.viewMonth > 11) { cal.viewMonth = 0; cal.viewYear++; }
    if (cal.target === "dob") {
      const now = new Date();
      if (cal.viewYear > now.getFullYear() || (cal.viewYear === now.getFullYear() && cal.viewMonth > now.getMonth())) { cal.viewYear = now.getFullYear(); cal.viewMonth = now.getMonth(); }
    }
    renderCalendar();
  });
  $("calClose").addEventListener("click", closeCalendar);
  $("calPopup").addEventListener("click", (e) => { if (e.target === $("calPopup")) closeCalendar(); });
  // فتح تقويم تاريخ ميلاد الرضيع عند النقر على خانته (التقويم نفسه يقتصر على آخر 3 سنوات)
  $("paxNamesList").addEventListener("click", (e) => {
    const inp = e.target.closest && e.target.closest(".pn-dob");
    if (inp) openDobCalendar(inp.dataset.paxKey, inp);
  });
  // إغلاق التقويم عند النقر خارج النافذة (ما عدا حقلي التاريخ وخانات الميلاد)
  document.addEventListener("click", (e) => {
    const pop = $("calPopup");
    if (pop.hidden || !pop.classList.contains("open")) return;
    if (pop.contains(e.target)) return;
    if (e.target === $("depDate") || e.target === $("retDate")) return;
    if (e.target === $("hotelIn") || e.target === $("hotelOut")) return;
    if (e.target.closest && e.target.closest(".pn-dob")) return;
    closeCalendar();
  });
  $("calDays").addEventListener("click", (e) => {
    const el = e.target.closest(".cal-day");
    if (!el || !el.dataset.iso || el.classList.contains("disabled") || el.classList.contains("muted")) return;
    const iso = el.dataset.iso;
    if (cal.target === "dob") {
      const dobInp = [...document.querySelectorAll(".pn-dob")].find((i) => i.dataset.paxKey === cal.dobKey);
      if (dobInp) { dobInp.dataset.iso = iso; dobInp.value = formatArabicDate(iso); }
      closeCalendar();
      return;
    }
    if (cal.target === "hIn" || cal.target === "hOut") {
      if (cal.target === "hIn") {
        setDateField("hotelIn", iso);
        cal.dep = iso;
        if (cal.ret && cal.ret <= iso) { cal.ret = ""; setDateField("hotelOut", ""); }
        closeCalendar();
        autoHotelOut();
        toast(`🌙 ${hotelNightsVal} ${hotelNightsVal === 1 ? "ليلة" : "ليالي"} — تاريخ المغادرة تلقائياً: ${formatArabicDate(getDateField("hotelOut"))}`);
      } else {
        if (cal.dep && iso <= cal.dep) { toast("⚠️ تاريخ المغادرة يجب أن يكون بعد تاريخ الوصول"); return; }
        setDateField("hotelOut", iso);
        cal.ret = iso;
        closeCalendar();
        updateHotelNights();
        toast(`🌙 ${Math.max(1, isoDayDiff(cal.dep, iso))} ${Math.max(1, isoDayDiff(cal.dep, iso)) === 1 ? "ليلة" : "ليالي"} — تاريخ المغادرة: ${formatArabicDate(iso)}`);
      }
      return;
    }
    if (cal.target === "dep") {
      setDateField("depDate", iso);
      cal.dep = iso;
      if (cal.ret && cal.ret <= iso) { cal.ret = ""; setDateField("retDate", ""); }
      if (tripIsRound()) {
        closeCalendar();
        autoReturnDate();
        toast(`🌙 ${nights} ${nights === 1 ? "ليلة" : "ليالي"} — تاريخ العودة تلقائياً: ${formatArabicDate(getDateField("retDate"))}`);
        return;
      }
    } else {
      if (cal.dep && iso <= cal.dep) { toast("⚠️ تاريخ العودة يجب أن يكون بعد تاريخ المغادرة"); return; }
      setDateField("retDate", iso);
      cal.ret = iso;
    }
    updateNights();
    closeCalendar();
  });

  /* =========================================================
   اقتراح المطارات — بحث فوري في كل مطارات العالم
   (بالاسم، المدينة، رمز IATA أو رمز ICAO)
   ========================================================= */
const sugEsc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let airSuggestDB = null;
async function airDB() {
  if (!airSuggestDB) airSuggestDB = await loadFlightDB();
  return airSuggestDB;
}

function scoreAirport(iata, a, ql, qUp) {
  // التفويض للدالة العامة (تُعرَّف مع محرك البحث في نهاية الملف)
  return rankAirport(iata, a, ql, qUp);
}

function collectSuggestions(query) {
  const q = query.trim();
  const out = [];
  if (!q) return out;
  const db = airSuggestDB;
  const ql = q.toLowerCase();
  const qUp = q.toUpperCase();

  // Use EMBEDDED_AIRPORTS as fallback (6054 airports) when db.airports not available
  // EMBEDDED_AIRPORTS has format {IATA: {name, city, country}}
  // Original airports.json has format {IATA: [name, city, country, lat, lon, timezone, ICAO]}
  const airports = db?.airports || EMBEDDED_AIRPORTS;
  const isEmbedded = !db?.airports; // Flag to handle format difference

  // المدن العربية أولاً (من جدول الأسماء العربية)
  for (const [ar, iata] of Object.entries(CITY_ALIAS)) {
    if (ar.startsWith(q) && airports[iata]) {
      out.push({ iata, a: airports[iata], score: 900 + (1000 - ar.length) });
    }
  }
  // كل مطارات العالم
  for (const [iata, a] of Object.entries(airports)) {
    const s = scoreAirport(iata, a, ql, qUp);
    if (s > 0) out.push({ iata, a, score: s });
  }
  out.sort((x, y) => y.score - x.score);
  return out.slice(0, 9);
}

function attachAirportSuggest(input, list) {
  let active = -1;
  let items = [];

  const close = () => { list.hidden = true; list.innerHTML = ""; active = -1; items = []; };
  const render = () => {
    list.innerHTML = items.map((it, i) => {
      // Handle both formats: array [name, city, country, lat, lon, tz, icao] and object {name, city, country}
      const a = it.a;
      const name = a.name ?? a[0] ?? "";
      const city = a.city ?? a[1] ?? "";
      const icao = a.icao ?? a[6] ?? "";
      return `
      <div class="suggest-item ${i === active ? "active" : ""}" data-iata="${it.iata}">
        <span class="si-code">${it.iata}</span>
        <span class="si-name">${sugEsc(city)} — ${sugEsc(name)}${icao ? ` <small>(${sugEsc(icao)})</small>` : ""}</span>
      </div>`;
    }).join("");
    list.querySelectorAll(".suggest-item").forEach((el, i) =>
      el.addEventListener("mousedown", (e) => { e.preventDefault(); pick(i); }));
  };
  const open = (arr) => {
    items = arr;
    active = arr.length ? 0 : -1;
    render();
    list.hidden = false;
  };
  const pick = (i) => {
    const it = items[i];
    if (!it) return;
    // Handle both formats
    const city = it.a.city ?? it.a[1] ?? "";
    input.value = `${city} (${it.iata})`;
    close();
    refreshTripSummary();
    input.focus();
  };

  input.addEventListener("input", async () => {
    if (!input.value.trim()) { close(); return; }
    const db = await airDB();
    // لا نتحقق من db.airports هنا لأن collectSuggestions تستخدم fallbackAirports تلقائياً
    open(collectSuggestions(input.value));
  });
  input.addEventListener("focus", async () => {
    if (!input.value.trim()) { close(); return; }
    const db = await airDB();
    // لا نتحقق من db.airports هنا لأن collectSuggestions تستخدم fallbackAirports تلقائياً
    open(collectSuggestions(input.value));
  });
  input.addEventListener("keydown", (e) => {
    if (list.hidden) return;
    if (e.key === "ArrowDown") { e.preventDefault(); active = (active + 1) % items.length; render(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); active = (active - 1 + items.length) % items.length; render(); }
    else if (e.key === "Enter") { e.preventDefault(); if (active >= 0) pick(active); }
    else if (e.key === "Escape") { close(); }
  });
  document.addEventListener("click", (e) => {
    if (!list.contains(e.target) && e.target !== input) close();
  });
}

function initAirportSuggestions() {
  attachAirportSuggest($("flightFrom"), $("flightFromSuggest"));
  attachAirportSuggest($("flightTo"), $("flightToSuggest"));
}

  // تفعيل الاقتراح الفوري لمطارات العالم
  initAirportSuggestions();

  // بحث عن رحلات (عبر API أو تجريبية)
  $("searchFlightsBtn").addEventListener("click", async () => {
    const btn = $("searchFlightsBtn");
    if (btn.classList.contains("busy")) return;
    btn.classList.add("busy");
    btn.disabled = true;
    const ldr = $("srchLoading");
    const sec = $("flight-results");
    sec.hidden = false;               // كشف منطقة النتائج مبكراً ليستقر التمرير قبل الوصول
    // تفريغ أي نتائج وعناوين سابقة كلياً لتظهر بطاقة مؤشر التحميل وحدها مكانها (بلا blur)
    $("flightsList").innerHTML = "";
    const fb = $("flightsFilter"); if (fb) fb.hidden = true;
    setEmpty(false);
    rtHeading(null);
    const rh = $("realSearchHint"); if (rh) rh.hidden = true;
    if (ldr) ldr.hidden = false;      // بطاقة مؤشر التحميل داخل منطقة النتائج
    setTimeout(() => sec.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    let res;
    try {
      res = await searchFlights();
    } finally {
      if (ldr) ldr.hidden = true;
      btn.disabled = false;
      btn.classList.remove("busy");
    }
    if (!res) { sec.hidden = true; return; }
    renderFlights(res.flights);
    $("realSearchHint").hidden = true;
    if (res.roundStep === 1) {
      showRoundHeading(1);
    } else {
      rtHeading(null);
    }
    if (res.flights.length) toast(`🔎 ${res.flights.length} رحلات (${res.source}) — أسعار بالدولار`);
  });

  // تدفق ذهاب/عودة بخطوتين: اختيار رحلة الذهاب بالضغط على الكرت ثم جلب رحلات العودة
  document.addEventListener("click", async (e) => {
    const back = e.target.closest && e.target.closest("button[data-round-back]");
    if (back) {
      roundState.step = 1;
      renderFlights(roundState.outbounds);
      showRoundHeading(1);
      $("flight-results").scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const cardEl = e.target.closest && e.target.closest(".flight-card[data-outbound]");
    if (cardEl) {
      if (e.target.closest && e.target.closest("button")) return; // أزرار داخلية (حجز) لا تختار الذهاب
      await selectRoundOutbound(+cardEl.dataset.outbound);
      return;
    }
    const retEl = e.target.closest && e.target.closest(".flight-card[data-return]");
    if (retEl) {
      if (e.target.closest && e.target.closest("button")) return; // أزرار داخلية لا تختار العودة
      await selectRoundReturn(+retEl.dataset.return);
    }
  });

  // إلغاء الحجز المبدئي
  $("cancelBookingBtn").addEventListener("click", () => {
    localStorage.removeItem(FLIGHT_STORAGE_KEY);
    $("booking-summary").hidden = true;
    $("paxNamesBox").hidden = true;
    $("ticket-template").hidden = true;
    lastFlight = null;
    lastReturn = null;
    toast("🗑️ تم إلغاء تحديد الرحلة");
  });

});

/* =========================================================
   تبويب حجز الطيران المبدئي — بيانات وهمية للتجربة فقط
   الحجز مبدئي ولا يُصدر تذاكر فعلية
   ========================================================= */
const FLIGHT_STORAGE_KEY = "qayim_flight_v1";

const CLASS_MULT = { economy: 1, business: 2.6, first: 5.2 };
const CLASS_LABEL = { economy: "اقتصادية", business: "رجال الأعمال", first: "أولى" };
const TRIP_LABEL = { oneway: "ذهاب فقط", round: "ذهاب وعودة" };

/* ---------- التقويم المخصص: أسماء وحالة ---------- */
const ARABIC_MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const ARABIC_WEEKDAYS = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

const cal = { open: false, target: "dep", viewYear: 0, viewMonth: 0, dep: "", ret: "", dobKey: null };

function formatArabicDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return `${ARABIC_WEEKDAYS[d.getDay()]}، ${d.getDate()} ${ARABIC_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/* حفظ التاريخ في الحقل: value للعرض الأنيق و data-iso للقيمة القياسية */
function setDateField(id, iso) {
  $(id).dataset.iso = iso || "";
  $(id).value = formatArabicDate(iso);
}
function getDateField(id) {
  return $(id).dataset.iso || "";
}

function tripIsRound() {
  const btn = [...document.querySelectorAll("#tripTypeSeg .seg-btn")].find((b) => b.classList.contains("active"));
  return !!btn && btn.dataset.t === "round";
}

let nights = 7; // الليالي المفضّلة — المستخدم يضبطها والعودة تُشتق منها

/* شريط الملخص الحي أعلى بطاقة البحث */
function refreshTripSummary() {
  const sm = $("tripSummary");
  if (!sm) return;
  const f = ($("flightFrom").value || "").trim();
  const t = ($("flightTo").value || "").trim();
  if (!f && !t) { sm.hidden = true; return; }
  $("tsRoute").textContent = f && t ? `${f} ← ${t}` : (f || t);
  const meta = [];
  const n = Math.max(1, nights);
  if (tripIsRound()) meta.push(`${n} ${n === 1 ? "ليلة" : "ليالٍ"}`);
  const p = (+$("adults").value || 1) + (+$("children").value || 0) + (+$("infants").value || 0);
  meta.push(`${p} ${p === 1 ? "مسافر" : "مسافرين"}`);
  $("tsMeta").textContent = meta.join(" · ");
  sm.hidden = false;
}

/* ═══════════ التذكرة — إعادة بناء حرفية من الـ PDF المرجعي (Travelport · PT Sans · LTR)
   أحجامه pt من هندسة الـ PDF، ألوانه من تعبئاته (#006696 / #F7E4CB / #969696 / أسود)،
   ونصوصه الثابتة من طبقة النص نفسها. المتغير: الأسماء، الرحلة، والرقمان العشوائيان */
const TKT_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ENG_CLASS = { economy: "Economy", business: "Business", first: "First" };
let lastFlight = null;
let lastReturn = null; // رحلة العودة المختارة (ذهاب وعودة)
const TKT_DOW = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const TKT_MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

function tktCode(len = 6) {
  let s = "";
  for (let i = 0; i < len; i++) s += TKT_CHARS[Math.floor(Math.random() * TKT_CHARS.length)];
  return s;
}

/* رقم عشوائي خاناته أرقام فقط (بدون أي حرف) — أول خانة 1–9 فلا يبدأ بصفر:
   n=6 → رقم الحجز (Reservation No.) · n=9 → رمز الحجز (Booking ID) */
function tktDigits(n) {
  let s = String(1 + Math.floor(Math.random() * 9));
  for (let i = 1; i < n; i++) s += Math.floor(Math.random() * 10);
  return s;
}

function buildPaxNameRows() {
  const box = $("paxNamesList");
  if (!box) return;
  const form = readFlightForm();
  const old = new Map(); // key → { first, family, dob }
  box.querySelectorAll("input").forEach((inp) => {
    const k = inp.dataset.paxKey;
    if (k) {
      const cur = old.get(k) || {};
      const kind = inp.dataset.paxKind;
      if (kind === "dob") cur.dob = inp.dataset.iso || "";
      else cur[kind] = inp.value.trim();
      old.set(k, cur);
    }
  });
  const rows = [];
  let i = 1;
  const addRow = (type, key, withDob) => {
    const saved = old.get(key) || {};
    const dobIso = saved.dob || "";
    rows.push(`<div class="pn-row">
      <span class="pn-tag">${type} ${i}</span>
      <span class="pn-fld">
        <label class="pn-lbl">الاسم الأول</label>
        <input type="text" class="pn-input" data-pax-key="${key}" data-pax-kind="first" placeholder="مثال: YAQEEN" value="${escapeHtml(saved.first || "")}" autocomplete="off">
      </span>
      <span class="pn-fld">
        <label class="pn-lbl">اسم العائلة</label>
        <input type="text" class="pn-input" data-pax-key="${key}" data-pax-kind="family" placeholder="مثال: ALOBAIDI" value="${escapeHtml(saved.family || "")}" autocomplete="off">
      </span>
    </div>${withDob ? `
    <div class="pn-dob-row">
      <span class="pn-dob-lbl">📅 تاريخ الميلاد</span>
      <span class="pn-dob-hint">آخر 3 سنوات</span>
      <input type="text" class="pn-input pn-dob" data-pax-key="${key}" data-pax-kind="dob" data-iso="${dobIso}" value="${escapeHtml(dobIso ? formatArabicDate(dobIso) : "")}" placeholder="اضغط لاختيار التاريخ" autocomplete="off" readonly>
    </div>` : ""}`);
    i++;
  };
  for (let a = 0; a < form.adults; a++) addRow("بالغ", `a${a}`, false);
  for (let c = 0; c < form.children; c++) addRow("طفل", `c${c}`, false);
  const infCount = Math.min(form.infants, form.adults); /* كل بالغ يحمل رضيعاً واحداً */
  for (let inf = 0; inf < infCount; inf++) addRow("رضيع", `i${inf}`, true);
  box.innerHTML = rows.join("");
}

/* جمع الأسماء بالصيغة المرجعية: كل مسافر بسطر مستقل — ALOBAIDI, YAQEEN
   والطفل بوسم (Child)؛ الرضيع بلا وسم الآن (تنسيقه الخاص لاحقاً) */
function collectPaxNames() {
  const box = $("paxNamesList");
  const map = {};
  const order = [];
  if (box) {
    box.querySelectorAll("input").forEach((inp) => {
      const k = inp.dataset.paxKey, kind = inp.dataset.paxKind;
      if (!k || kind === "dob") return; /* تاريخ الميلاد ليس اسماً */
      if (!map[k]) { map[k] = { first: "", family: "" }; order.push(k); }
      const v = (inp.value || "").trim();
      if (kind === "first") map[k].first = v; else map[k].family = v;
    });
  }
  const names = order.map((k) => {
    const first = map[k].first, family = map[k].family;
    let nm = "";
    if (first && family) nm = `${family.toUpperCase()}, ${first.toUpperCase()}`;
    else nm = (first || family).trim().toUpperCase();
    if (!nm) return "";
    if (String(k).startsWith("c")) nm += " (Child)"; /* أطفال بوسم، كما فِي المرجع */
    else if (String(k).startsWith("i")) nm += " (Infant)"; /* رضع بوسم (Infant) */
    return nm;
  }).filter(Boolean);
  if (!names.length) {
    const form = readFlightForm();
    const n = Math.min(9, form.adults + form.children + form.infants);
    for (let k = 0; k < n; k++) names.push(`PASSENGER ${k + 1}`);
  }
  return names;
}

/* ===== جدول PASSENGERS عند وجود رضع (كما في التذاكر المرجعية) ===== */
function collectPaxInfo() {
  const box = $("paxNamesList");
  const map = {};
  const order = [];
  if (box) {
    box.querySelectorAll("input").forEach((inp) => {
      const k = inp.dataset.paxKey, kind = inp.dataset.paxKind;
      if (!k) return;
      if (!map[k]) { map[k] = { first: "", family: "", dob: "" }; order.push(k); }
      const v = (inp.value || "").trim();
      if (kind === "first") map[k].first = v;
      else if (kind === "family") map[k].family = v;
      else if (kind === "dob") map[k].dob = inp.dataset.iso || "";
    });
  }
  const K = (k) => String(k || "").slice(0, 1);
  return order.map((k) => {
    const p = map[k];
    const first = p.first, family = p.family;
    const name = (first && family)
      ? `${family.toUpperCase()}, ${first.toUpperCase()}`
      : (first || family).trim().toUpperCase();
    return { key: k, kind: K(k) === "c" ? "child" : K(k) === "i" ? "infant" : "adult", name, first, family, dob: p.dob };
  }).filter((p) => p.name);
}
/* تاريخ الميلاد بصيغة المرجع: 18oct25 (يوم + شهر إنكليزي صغير + سنتان) */
const TKT_MON3 = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function dobDdmmyy(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "";
  const mon = TKT_MON3[+m[2] - 1] || "";
  return `${m[3]}${mon}${m[1].slice(2)}`;
}
/* العائلة بحرف كبير وباقي صغير: AHMED → Ahmed (كما في المرجع Ahmed/kja) */
function capFirst(s) {
  s = String(s || "");
  return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : "";
}
/* بناء جدول العمودين (Name | Special Services):
   الرضيع تحته سطر مسنن باسمه وتاريخ ميلاده تحت البالغ الحامل (كل رضيع لبالغٍ مختلف)
   ويُعاد ذكر الرضيع أيضاً كصف في قائمة المسافرين بوسم (Infant) */
function paxTableHTML(pax) {
  const adults = pax.filter((p) => p.kind === "adult");
  const infants = pax.filter((p) => p.kind === "infant");
  const nInf = Math.min(infants.length, adults.length);
  const paxTag = (p) => p.kind === "child" ? " (Child)" : p.kind === "infant" ? " (Infant)" : "";
  const rows = [];
  pax.forEach((p) => {
    const ai = adults.indexOf(p);
    const carrier = (p.kind === "adult" && ai >= 0 && ai < nInf) ? infants[ai] : null;
    if (carrier) {
      /* أسماء المسافرين بخط عادي (Regular) — العناوين فقط Bold كما في المرجع */
      rows.push(`<tr><td class="pv-n">${escapeHtml(p.name)}</td><td class="pv-s"><img class="ic-inf" src="assets/tk/infant.png" alt="" draggable="false"></td></tr>
      <tr><td class="pv-sub" colspan="2"><img class="ic-inf" src="assets/tk/infant.png" alt="" draggable="false"> <span class="pv-sub-lbl">Infant</span><br><span class="pv-sub-txt">${escapeHtml(capFirst(carrier.family))}/${escapeHtml(String(carrier.first || "").toLowerCase())} ${escapeHtml(dobDdmmyy(carrier.dob) || "——")}</span></td></tr>`);
    } else {
      /* كما في المرجع: كل سطر اسم (عدا الحامل للرضيع) يليه صف ضيق فارغ */
      rows.push(`<tr><td class="pv-n">${escapeHtml(p.name)}${paxTag(p)}</td><td class="pv-s"></td></tr>
      <tr class="pv-gap"><td colspan="2"></td></tr>`);
    }
  });
  return `<table class="pv-table"><thead><tr><th>Name</th><th>Special Services</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

/* ===== أدوات تنسيق (بنفس اصطلاح الـ PDF) ===== */
function eng12(t) {
  const m = String(t || "").match(/(\d{1,2}):(\d{2})/);
  if (!m) return { hm: "—", ap: "" };
  let h = +m[1];
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return { hm: `${h}:${m[2]}`, ap };
}
function engDurMins(m) {
  m = Math.max(0, parseInt(m, 10) || 0);
  if (!m) return "";
  const h = Math.floor(m / 60), mm = m % 60;
  return `${h}H ${mm}M`;
}
function engDurAny(d) {
  if (!d) return "";
  if (/^\d+$/.test(String(d).trim())) return engDurMins(+d);
  const s = String(d).toUpperCase();
  const m = s.match(/(\d+)\s*(?:H|س)[^0-9]*(\d+)\s*(?:M|د)/);
  if (m) return `${m[1]}H ${m[2]}M`;
  const m2 = s.match(/(\d+)\s*(?:H|س)/);
  return m2 ? `${m2[1]}H 0M` : s;
}
function engDate(iso) {
  const d = new Date(iso);
  if (!iso || isNaN(d.getTime())) {
    const dm = String(iso || "").match(/(\d{2})\/(\d{2})\/(\d{4})/);
    if (dm) return engDate(`${dm[3]}-${dm[2]}-${dm[1]}`);
    return "——";
  }
  return `${TKT_DOW[d.getDay()]}, ${TKT_MON[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}
function engAirline(code, fb) {
  // الاسم الإنجليزي فقط للخطوط (لا عربي أبداً) — من قائمة airlines الإنجليزية، وإن بقي عربي نعرض الكود
  let n = (flightDB && flightDB.airlines && code && flightDB.airlines[String(code).toUpperCase()]) || fb || code;
  n = String(n || "").trim();
  if (/[\u0600-\u06FF]/.test(n)) n = String(code || "").toUpperCase();
  return n || String(code || "").toUpperCase() || "——";
}
function airportLines(code, name) {
  const db = flightDB && flightDB.airports;
  const a = db && code ? db[String(code).toUpperCase()] : null;
  const c = code ? String(code).toUpperCase() : "——";
  // Handle both formats
  const airportName = a ? (a.name ?? a[0] ?? "") : "";
  const city = a ? (a.city ?? a[1] ?? "") : "";
  const country = a ? (a.country ?? a[2] ?? "") : "";
  const l1 = airportName ? `${airportName} (${c})` : `${name || c} (${c})`;
  const l2 = a ? `${city}, ${country}` : "—";
  return `<div class="ap"><p>${escapeHtml(l1)}</p><p>${escapeHtml(l2)}</p></div>`;
}

/* أنواع الطائرات حسب الشركة لحقل FLIGHT INFO — حتمي لكل شركة+رحلة (كما في التذاكر المرجعية) */
const TKT_AIRCRAFT = {
  QR: ["Airbus A380-800", "Airbus A350-900", "Airbus A350-1000", "Boeing 777-300", "Boeing 787-9", "Airbus A320"],
  G9: ["Airbus A320", "Airbus A320neo", "Airbus A321neo"],
  EK: ["Airbus A380-800", "Boeing 777-300"],
  SV: ["Boeing 777-300", "Boeing 787-9", "Airbus A330-300", "Airbus A320"],
  FZ: ["Boeing 737-800", "Boeing 737 MAX 8"],
  PC: ["Airbus A320", "Airbus A321neo"],
  ME: ["Airbus A321neo", "Airbus A330-200"],
  RJ: ["Airbus A320", "Boeing 787-8"],
  MS: ["Boeing 737-800", "Boeing 777-300", "Airbus A320"],
  KU: ["Airbus A320", "Airbus A321"],
  GF: ["Airbus A320", "Airbus A321", "Boeing 787-9"],
  IY: ["Airbus A320", "Airbus A330-200"],
  WB: ["Boeing 737-800", "Boeing 787-8", "Airbus A330-300"],
  JZ: ["Boeing 737-800", "Boeing 737 MAX 8"]
};
function engAircraft(code, seed) {
  const key = String(code || "").toUpperCase();
  const pool = TKT_AIRCRAFT[key] || ["Airbus A320", "Airbus A321", "Boeing 737-800", "Airbus A350-900", "Boeing 777-300"];
  let h = 7;
  const src = key + "|" + String(seed || "");
  for (let i = 0; i < src.length; i++) h = (h * 31 + src.charCodeAt(i)) >>> 0;
  return pool[h % pool.length];
}
/* الصيغ القانونية للخطوط كما تُكتب في التذاكر (اسم الشركة + الصيغة بين القوسين)
   Q.C.S.C = Qatar Closed Shareholding Company · P.J.S.C = Public Joint Stock Company
   S.A.E = Société Anonyme Égyptienne · S.A.L = Société Anonyme Libanaise … إلخ
   الخطوط التي لا تثبّت صيغة قانونية في تذاكرها (Emirates, Saudia, flydubai…) تُعرض بالاسم فقط كما في المرجع */
const TKT_LEGAL = {
  QR: "Q.C.S.C",   // Qatar Airways — شركة مساهمة قطرية مقفلة
  G9: "P.J.S.C",   // Air Arabia — شركة مساهمة عامة (مدرجة في سوق دبي)
  EY: "P.J.S.C",   // Etihad Airways — شركة مساهمة عامة
  TK: "A.O.",      // Turkish Airlines — Türk Hava Yolları Anonim Ortaklığı
  PC: "A.Ş.",      // Pegasus Airlines — Anonim Şirket
  MS: "S.A.E",     // EgyptAir — شركة مساهمة مصرية
  ME: "S.A.L",     // Middle East Airlines — شركة مساهمة لبنانية
  AH: "S.P.A",     // Air Algérie — Société Par Actions
  AT: "S.A",       // Royal Air Maroc — Société Anonyme
  TU: "S.A",       // Tunisair — Société Anonyme
  ET: "S.C",       // Ethiopian Airlines — Share Company
  KU: "K.S.C",     // Kuwait Airways — شركة مساهمة كويتية
  GF: "B.S.C",     // Gulf Air — شركة مساهمة بحرينية
  WY: "S.A.O.C",   // Oman Air — شركة مساهمة عمانية
  RJ: "P.L.C",     // Royal Jordanian — Public Limited Company
  LH: "A.G",       // Lufthansa — Aktiengesellschaft
  LX: "A.G",       // SWISS International Air Lines — Aktiengesellschaft
  OS: "A.G",       // Austrian Airlines — Aktiengesellschaft
  LO: "S.A",       // LOT Polish Airlines — Spółka Akcyjna
  IB: "S.A",       // Iberia — Sociedad Anónima
  AF: "S.A",       // Air France — Société Anonyme
  KL: "N.V",       // KLM Royal Dutch Airlines — Naamloze Vennootschap
  BA: "P.L.C",     // British Airways — Public Limited Company
  EI: "Ltd",       // Aer Lingus — Limited Company
  FR: "D.A.C",     // Ryanair — Designated Activity Company
  UL: "Ltd",       // SriLankan Airlines — Limited
  AI: "Ltd",       // Air India — Limited
  QF: "Ltd",       // Qantas — Limited
  NZ: "Ltd",       // Air New Zealand — Limited
  CX: "Ltd",       // Cathay Pacific — Limited
  SQ: "Ltd"        // Singapore Airlines — Limited
};
function tktLegHTML(l, conf, paxList, clsEng, airline, code, flightNo, dateStr) {
  const dep = (l.dep || "——").toUpperCase(), arr = (l.arr || "——").toUpperCase();
  const dDep = eng12(l.depTime), dArr = eng12(l.arrTime);
  const dur = engDurAny(l.duration);
  /* اسم المدينة قبل القوس: Baghdad (BGW) — لا رمز مكرر أبداً */
  const cityOf = (code, fallback) => {
    const db = flightDB && flightDB.airports;
    const a = db && code ? db[String(code).toUpperCase()] : null;
    // Handle both formats
    const city = a ? (a.city ?? a[1] ?? "") : "";
    if (city && city.trim()) return city.trim();
    const fb = String(fallback || "").trim();
    return (fb && fb.toUpperCase() !== String(code).toUpperCase()) ? fb : code;
  };
  const depName = cityOf(dep, l.depName || dep);
  const arrName = cityOf(arr, l.arrName || arr);
  const route = `<span class="d">${engDate(dateStr)}</span> - ${escapeHtml(depName)} (${escapeHtml(dep)}) to ${escapeHtml(arrName)} (${escapeHtml(arr)}) - Confirmed <img class="ic-check" src="assets/tk/check.png" alt="✓" draggable="false">`;
  const engAir = engAirline(code, airline);
  /* الصيغة القانونية للشركة بين القوسين (مثل Q.C.S.C) لكل خط يعتمدها فعلياً في التذاكر */
  const legalS = TKT_LEGAL[String(code).toUpperCase()];
  const airSuf = legalS ? ` (${legalS})` : "";
  const logo = code && code !== "——" ? `<img class="al-tk${String(code).toUpperCase() === "QR" ? " al-tk-qr" : ""}" src="${logoUrl(code)}" alt="" draggable="false" onerror="this.remove()">` : "";
  const air = `${logo}<span class="tk-airn">${escapeHtml(engAir)}${airSuf}</span> (${escapeHtml(code)}) ${escapeHtml(l.flight || flightNo)}`;
  return `<div class="tk-leg">
  <div class="tk-route">${route}</div>
  <div class="tk-rule"></div>
  <div class="tk-body">
    <div class="tk-airrow">
      <div class="tk-air">${air}</div>
      <div class="tk-times">
        <img class="ic-arrow" src="assets/tk/arrow.png" alt="" draggable="false">
        <div class="tc tc-dep">
          <span class="sup">DEPART</span>
          <span class="row2"><span class="r2n">${dDep.hm}</span><span class="sub"><i>${dDep.ap}</i><i>${escapeHtml(dep)}</i></span></span>
        </div>
        <div class="tm">
          <span class="ns1">NON</span><span class="ns2">STOP</span>
          <img class="ic-mid" src="assets/tk/midicon.png" alt="" draggable="false">
          <i class="dur">${dur || "—"}</i>
        </div>
        <div class="tc tc-arr">
          <span class="sup">ARRIVE</span>
          <span class="row2"><span class="r2n">${dArr.hm}</span><span class="sub"><i>${dArr.ap}</i><i>${escapeHtml(arr)}</i></span></span>
        </div>
      </div>
    </div>
    <div class="tk-conf">Confirmation Number: <span class="tk-conf-code">${escapeHtml(conf)}</span></div>
    <div class="tk-sec">
      <span class="h">PASSENGERS</span>
      <div class="pv">${paxList}</div>
      <div class="sl">Class Of Service: ${escapeHtml(clsEng)}</div>
    </div>
    <div class="tk-sec">
      <span class="h">AIRPORT INFO</span>
      ${airportLines(dep, depName)}
      <div class="ap-sep"><span>to</span></div>
      ${airportLines(arr, arrName)}
    </div>
    <div class="tk-sec">
      <span class="h">FLIGHT INFO</span>
      <div class="af">${escapeHtml(engAircraft(code, l.flight || flightNo))}</div>
      <div class="af">Meal</div>
    </div>
  </div>
</div>`;
}

function genTicket() {
  const tkt = $("ticket-template");
  if (!tkt) return;
  const form = readFlightForm();
  const f = lastFlight;
  /* خاتم الوكالة في التذييل: الملكية الأردنية (R) — وباقي الخطوط (Q) */
  const rjFooter = !!(f && String(f.code || "").toUpperCase() === "RJ");
  const abEl = $("tk-ab");
  if (abEl) abEl.textContent = "Via Travel & Tourism " + (rjFooter ? "R" : "Q");
  /* سنة حقوق النشر تعكس السنة الحالية تلقائياً */
  const crEl = $("tk-cr");
  if (crEl) crEl.textContent = "©" + new Date().getFullYear() + " Travelport.";
  const conf = tktCode();
  const res = tktCode();
  $("tk-res").textContent = res;
  const paxInfo = collectPaxInfo();
  const hasInfant = paxInfo.some((p) => p.kind === "infant");
  const adultsN = paxInfo.filter((p) => p.kind === "adult").length;
  const infantsN = paxInfo.filter((p) => p.kind === "infant").length;
  let paxList;
  if (hasInfant) {
    if (infantsN > adultsN) toast(`⚠️ الرضع (${infantsN}) أكثر من البالغين (${adultsN}) — كل بالغ يحمل رضيعاً واحداً`);
    const missDob = paxInfo.filter((p) => p.kind === "infant" && !p.dob);
    if (missDob.length) toast(`⚠️ أضف تاريخ ميلاد ${missDob.length === 1 ? "الرضيع" : "الرضع"} ليظهر تحت البالغ الحامل`);
    paxList = paxTableHTML(paxInfo); /* جدول العمودين عند وجود رضيع، كما فِي المرجع */
  } else {
    paxList = escapeHtml(paxInfo.map((p) => p.name + (p.kind === "child" ? " (Child)" : "")).join("\n")); /* كل مسافر بسطر مستقل */
  }
  const clsEng = f ? (ENG_CLASS[f.cls] || f.cls) : "Economy";
  /* دمج مقاطع رحلة الذهاب ثم رحلة العودة معاً، مثل النموذج المرجعي (أربع كتل) */
  const segs = [];
  const pushCard = (card) => {
    if (!card) return;
    const legs = (card.legs && card.legs.length) ? card.legs
      : [{ dep: card.fromCode, depName: card.fromName, arr: card.toCode, arrName: card.toName, depTime: card.depTime, arrTime: card.arrTime, duration: card.duration, flight: card.flightNo, airline: card.airline }];
    legs.forEach((l) => {
      const code = (String(l.flight || card.flightNo).match(/^([A-Z0-9]{2,3})\s/) || [0, card.code || "QR"])[1];
      segs.push({ l, airline: l.airline || card.airline, code, flightNo: l.flight || card.flightNo, dateStr: String(card.date || "").slice(0, 10) });
    });
  };
  pushCard(f);   // الذهاب
  pushCard(lastReturn); // العودة
  if (!segs.length) {
    segs.push({ l: { dep: form.from && form.from.code, depName: form.fromRaw, arr: form.to && form.to.code, arrName: form.toRaw, depTime: form.depDate, arrTime: form.retDate, duration: "", flight: "——", airline: "Qatar Airways" }, airline: "Qatar Airways", code: "QR", flightNo: "——", dateStr: form.depDate || "" });
  }
  $("tktLegs").innerHTML = segs.map((sg) => tktLegHTML(sg.l, conf, paxList, clsEng, sg.airline, sg.code, sg.flightNo, sg.dateStr)).join("");
  tkt.hidden = false;
  toast(`✅ تم إنشاء التذكرة بنجاح — رقم الحجز: ${conf} · رمز الحجز: ${res}`);
}

/* الليالي محرك فعلي: تاريخ العودة = المغادرة + عدد الليالي (تلقائياً) */
function autoReturnDate() {
  const dep = getDateField("depDate");
  if (!dep) return;
  const depD = new Date(dep + "T12:00:00");
  depD.setDate(depD.getDate() + Math.max(1, Math.min(30, nights)));
  setDateField("retDate", toYmd(depD));
  updateNights();
}

function stepNights(delta) {
  const dep = getDateField("depDate");
  const ret = getDateField("retDate");
  if (!dep) { toast("⚠️ اختر تاريخ المغادرة أولاً"); return; }
  if (ret) {
    const n = Math.round((new Date(ret + "T12:00:00") - new Date(dep + "T12:00:00")) / 86400000);
    if (n >= 0) nights = n;
  }
  nights = Math.max(1, Math.min(30, nights + delta));
  autoReturnDate();
}

/* عدد الليالي = الفرق بالأيام بين المغادرة والعودة (مع مراقبة الحدود) */
function updateNights() {
  const dep = getDateField("depDate");
  const ret = getDateField("retDate");
  const line = $("nightsLine");
  const val = $("nightsInput");
  const unit = $("nightsUnit");
  const hint = $("nightsHint");
  const mn = $("nightsMinus");
  const pl = $("nightsPlus");
  if (!line || !val) return;
  if (!tripIsRound()) { line.hidden = true; return; }
  line.hidden = false;
  const setVal = (n) => {
    if (document.activeElement !== val) val.value = String(n); // لا نمحو ما يكتبه المستخدم أثناء الكتابة
    if (unit) unit.textContent = n === 1 ? "ليلة" : "ليالٍ";
    if (mn) mn.disabled = n <= 1;
    if (pl) pl.disabled = n >= 30;
  };
  if (dep && ret) {
    const n = Math.max(0, Math.round((new Date(ret + "T12:00:00") - new Date(dep + "T12:00:00")) / 86400000));
    nights = n;
    setVal(n);
    hint.textContent = `تاريخ العودة: ${formatArabicDate(ret)}`;
  } else if (dep) {
    setVal(Math.max(1, nights));
    hint.textContent = "حدّد عدد الليالي لتُشتق العودة تلقائياً";
  } else {
    setVal(Math.max(1, nights));
    hint.textContent = "اختر تاريخ المغادرة أولاً";
  }
  refreshTripSummary();
}

/* تواريخ افتراضية: المغادرة بعد 14 يوماً والعودة بعد 22 يوماً */
function ensureFlightDates() {
  const d14 = new Date(); d14.setDate(d14.getDate() + 14);
  const d22 = new Date(); d22.setDate(d22.getDate() + 22);
  if (!getDateField("depDate")) setDateField("depDate", toYmd(d14));
  if (!getDateField("retDate")) setDateField("retDate", toYmd(d22));
}

/* ---------- منطق التقويم ---------- */
function openCalendar(target) {
  cal.target = target;
  cal.dobKey = null;
  /* حقلا الحجز الفندقي — يقرآن من حقول الفندق ويعيدان تموضع التقويم عليهما */
  if (target === "hIn" || target === "hOut") {
    cal.dep = getDateField("hotelIn");
    cal.ret = getDateField("hotelOut");
    const cur = target === "hIn" ? cal.dep : cal.ret;
    const ref = cur ? new Date(cur) : (cal.dep ? new Date(cal.dep) : new Date());
    cal.viewYear = ref.getFullYear();
    cal.viewMonth = ref.getMonth();
    renderCalendar();
    const pop = $("calPopup");
    pop.hidden = false;
    pop.classList.add("open");
    positionCalendar(pop, $(target === "hIn" ? "hotelIn" : "hotelOut"));
    return;
  }
  cal.dep = getDateField("depDate");
  cal.ret = getDateField("retDate");
  const refIso = target === "dep" ? cal.dep : cal.ret;
  const ref = refIso ? new Date(refIso) : (cal.dep ? new Date(cal.dep) : new Date());
  cal.viewYear = ref.getFullYear();
  cal.viewMonth = ref.getMonth();
  renderCalendar();
  const pop = $("calPopup");
  pop.hidden = false;
  pop.classList.add("open");
  positionCalendar(pop, $(target === "dep" ? "depDate" : "retDate"));
}
function paxDobInput(paxKey) {
  return [...document.querySelectorAll(".pn-dob")].find((i) => i.dataset.paxKey === paxKey) || null;
}
function openDobCalendar(paxKey, inpEl) {
  cal.target = "dob";
  cal.dobKey = paxKey;
  cal.dep = getDateField("depDate");
  cal.ret = getDateField("retDate");
  const inp = inpEl || paxDobInput(paxKey);
  const cur = (inp && inp.dataset.iso) || "";
  const ref = cur ? new Date(cur) : new Date();
  cal.viewYear = ref.getFullYear();
  cal.viewMonth = ref.getMonth();
  renderCalendar();
  const pop = $("calPopup");
  pop.hidden = false;
  pop.classList.add("open");
  positionCalendar(pop, inp || $("depDate"));
}
/* تموضع التقويم: قائمة منسدلة أسفل حقل التاريخ مباشرة
   (وإن لم تتسع المساحة بالأسفل تُفتح للأعلى بدل التغطية على الشاشة) */
function positionCalendar(pop, anchor) {
  if (!anchor || typeof anchor.getBoundingClientRect !== "function") return;
  const rect = anchor.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
  const vh = window.innerHeight || document.documentElement.clientHeight || 768;
  const w = Math.min(348, Math.max(280, vw - 24));
  const hApprox = 360;
  pop.style.width = w + "px";
  const left = Math.max(8, Math.min(rect.left, Math.max(8, vw - w - 8)));
  const below = Math.round(rect.bottom + 8);
  const above = Math.round(rect.top - hApprox - 8);
  let top = below;
  if (vh - below < hApprox && rect.top > hApprox) top = Math.max(8, above);
  pop.style.left = left + "px";
  pop.style.top = top + "px";
  // موضع السهم أسفل مركز الحقل
  const caret = Math.max(16, Math.min(w - 16, Math.round(rect.left + rect.width / 2 - left)));
  pop.style.setProperty("--caret", caret + "px");
}

function closeCalendar() {
  const pop = $("calPopup");
  pop.classList.remove("open");
  pop.hidden = true;
}

function renderCalendar() {
  const y = cal.viewYear, m = cal.viewMonth;
  $("calTitle").textContent = `${ARABIC_MONTHS[m]} ${y}`;
  $("calLegend").textContent = cal.target === "ret"
    ? "اختر تاريخ العودة (بعد المغادرة)"
    : cal.target === "hIn"
      ? "اختر تاريخ الوصول"
      : cal.target === "hOut"
        ? "اختر تاريخ المغادرة (بعد الوصول)"
        : cal.target === "dob"
          ? "اختر تاريخ الميلاد (آخر 3 سنوات)"
          : "اختر تاريخ المغادرة";
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const offset = new Date(y, m, 1).getDay(); // الأحد = 0 (بداية الأسبوع)
  const now = new Date();
  const todayIso = toYmd(now);
  /* نطاق تاريخ الميلاد: من اليوم وحتى 3 سنوات مضت فقط */
  const dobMin = new Date(now.getFullYear() - 3, now.getMonth(), now.getDate());
  const dobMinIso = toYmd(dobMin);
  let html = "";
  // أيام الشهر السابق (تعبئة معطلة)
  for (let i = offset - 1; i >= 0; i--) {
    const d = new Date(y, m, -i);
    html += `<span class="cal-day muted" data-iso="">${d.getDate()}</span>`;
  }
  // أيام الشهر الحالي
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = toYmd(new Date(y, m, d));
    const past = iso < todayIso;
    let cls = "cal-day";
    const dis = cal.target === "dob" ? (iso > todayIso || iso < dobMinIso) : past;
    if (dis) cls += " disabled";
    if (!dis && iso === todayIso) cls += " today";
    if (cal.target !== "dob") {
      if (iso === cal.dep) cls += " dep";
      if (iso === cal.ret) cls += " ret";
      if (cal.dep && cal.ret && iso > cal.dep && iso < cal.ret) cls += " inrange";
    }
    html += `<span class="${cls}" data-iso="${iso}">${d}</span>`;
  }
  // أيام الشهر التالي (تعبئة معطلة)
  const endOffset = (offset + daysInMonth) % 7;
  const fill = endOffset === 0 ? 0 : 7 - endOffset;
  for (let i = 1; i <= fill; i++) {
    html += `<span class="cal-day muted" data-iso="">${i}</span>`;
  }
  $("calDays").innerHTML = html;
}

/* "بغداد (BGW)" ← { name: "بغداد", code: "BGW" } */
function parseCity(s) {
  const m = String(s || "").match(/\(([A-Za-z]{3})\)/);
  const name = (m ? String(s).replace(m[0], "") : String(s)).trim();
  return { name: name || "غير محدد", code: m ? m[1].toUpperCase() : "——" };
}

function paxVal(id) {
  const v = parseInt($(id).value || "0", 10);
  return Number.isNaN(v) ? 0 : Math.max(0, Math.min(9, v));
}

function readFlightForm() {
  const tripBtn = [...document.querySelectorAll("#tripTypeSeg .seg-btn")].find((b) => b.classList.contains("active"));
  const clsBtn = [...document.querySelectorAll("#classSeg .seg-btn")].find((b) => b.classList.contains("active"));
  return {
    trip: tripBtn ? tripBtn.dataset.t : "oneway",
    cls: clsBtn ? clsBtn.dataset.c : "economy",
    fromRaw: $("flightFrom").value.trim(),
    toRaw: $("flightTo").value.trim(),
    from: parseCity($("flightFrom").value),
    to: parseCity($("flightTo").value),
    depDate: getDateField("depDate"),
    retDate: getDateField("retDate"),
    adults: Math.max(1, paxVal("adults")),
    children: paxVal("children"),
    infants: paxVal("infants"),
  };
}

function addMinutes(h, m, mins) {
  const t = (h * 60 + m + mins) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/* =========================================================
   الأسعار من Google Flights (SerpApi) ثم Scrappa عبر وسيط الخادم
   تُطبع النتائج مباشرة في شكل بطاقات مع وسم المصدر (serpapi / scrappa).
   تعيد [] عندما تغطية فارغة للمسار، و null عند خطأ تقني.
   ========================================================= */


/* تحويل نتيجة Google Flights (SerpApi) إلى بطاقة عرض */
function googleToCard(it, f, from, to, db, requested, sourceLabel) {
  const segs = it.flights || [];
  if (!segs.length) return null;
  const first = segs[0];
  const last = segs[segs.length - 1];
  const m = String(first.airline_logo || "").match(/\/70px\/([A-Z0-9]+)\.png/i);
  const code = (m && m[1]) || String(first.flight_number || "").split(" ")[0] || "GF";
  const depRaw = (first.departure_airport && first.departure_airport.time) || "";
  const arrRaw = (last.arrival_airport && last.arrival_airport.time) || "";
  if (!depRaw || !arrRaw) return null;
  const dep = new Date(depRaw.replace(" ", "T"));
  const arr = new Date(arrRaw.replace(" ", "T"));
  if (isNaN(dep.getTime())) return null;
  const segCount = segs.length;
  const plusDays = (!isNaN(arr.getTime())) ? Math.max(0, Math.round((arr - dep) / 86400000)) : 0;
  const durMin = Math.max(0, parseInt(it.total_duration, 10) || 0);
  const aptName = (id) => {
    if (!id) return "؟";
    const a0 = db && db.airports;
    let a = null;
    if (a0) {
      const key = String(id).toUpperCase();
      if (Array.isArray(a0)) a = a0.find((x) => String(x.iata || x.code || "").toUpperCase() === key);
      else a = a0[key];
    }
    return a ? (Array.isArray(a) ? (String(a[1] || "").trim() || String(a[0] || "").trim() || id) : (String(a.city || "").trim() || String(a.name || "").trim() || id)) : id;
  };
  const legDay = (da, aa) => {
    const d = new Date((da || "").replace(" ", "T"));
    const a2 = new Date((aa || "").replace(" ", "T"));
    if (isNaN(d.getTime()) || isNaN(a2.getTime())) return 0;
    return Math.max(0, Math.round((a2 - d) / 86400000));
  };
  const legs = segs.map((l) => {
    const depA = l.departure_airport || {};
    const arrA = l.arrival_airport || {};
    return {
      dep: depA.id || "",
      depName: aptName(depA.id),
      depTime: depA.time || "",
      arr: arrA.id || "",
      arrName: aptName(arrA.id),
      arrTime: arrA.time || "",
      flight: String(l.flight_number || ""),
      airline: l.airline || "",
      duration: l.duration || "",
      dayDiff: legDay(depA.time, arrA.time),
    };
  });
  return {
    airline: airlineName(code, db, first.airline),
    code,
    flightNo: String(first.flight_number || ""),
    trip: f.trip, cls: f.cls,
    fromName: from.city, fromCode: from.iata,
    toName: to.city, toCode: to.iata,
    date: fmtDateSlash(depRaw.slice(0, 10)),
    depTime: depRaw.slice(11, 16),
    arrTime: arrRaw.slice(11, 16) + (plusDays ? ` (+${plusDays})` : ""),
    duration: `${Math.floor(durMin / 60)}س ${durMin % 60}د`,
    stops: segCount <= 1 ? "مباشر" : `${segCount - 1} توقف`,
    price: Math.max(1, Math.round(it.price || 0)),
    realPrice: true, gate: sourceLabel === "scrappa" ? "scrappa" : "serpapi",
    depIso: depRaw.slice(0, 10),
    arrIso: arrRaw.slice(0, 10), // تاريخ الوصول الفعلي — لكشف وصول اليوم التالي
    retIso: f.retDate,
    legs,
    _diff: Math.abs(dep - requested),
  };
}

async function serpFlightsSearch(f) {
  try {
    const db = await loadFlightDB();
    if (!db || !db.airports) return null;
    const from = resolveAirport(f.fromRaw, db.airports);
    const to = resolveAirport(f.toRaw, db.airports);
    if (!from || !to || from.iata === to.iata) return null;
    const requested = new Date(f.depDate + "T00:00:00");

    // المصدر الأساسي: Google Flights (SerpApi) → Scrappa احتياطي — بيانات لحظية شاملة
    const gRes = await fetch(`/api/serp/flights?origin=${from.iata}&destination=${to.iata}&date=${f.depDate}${f.trip === "round" && f.retDate ? `&retDate=${f.retDate}` : ""}&trip=${f.trip}`, { cache: "no-store" });
    if (!gRes.ok) {
      console.error("[serpFlightsSearch] API error:", gRes.status, gRes.statusText);
      return null;
    }
    const gj = await gRes.json().catch(() => {
      console.error("[serpFlightsSearch] Invalid JSON response");
      return null;
    });
    if (!gj || !gj.ok || !((gj.best && gj.best.length) || (gj.other && gj.other.length))) return [];
    const itins = (gj.best || []).concat(gj.other || []);
    const cards = itins
      .map((it) => googleToCard(it, f, from, to, db, requested, gj.source || "serpapi"))
      .filter(Boolean)
      .sort((a, b) => a._diff - b._diff)
      .slice(0, 8);
    if (!cards.length) return [];
    return cards.map(({ _diff, ...card }) => card);
  } catch (e) {
    console.error("[serpFlightsSearch] Error:", e);
    return null;
  }
}

async function scrappaRoundStep1(f) {
  const db = await loadFlightDB();
  if (!db || !db.airports) return null;
  const from = resolveAirport(f.fromRaw, db.airports);
  const to = resolveAirport(f.toRaw, db.airports);
  if (!from || !to || from.iata === to.iata) return null;
  const res = await fetch(`/api/round?origin=${from.iata}&destination=${to.iata}&outbound=${f.depDate}&return=${f.retDate}`, { cache: "no-store" });
  if (!res.ok) {
    console.error("[scrappaRoundStep1] API error:", res.status, res.statusText);
    return null;
  }
  const j = await res.json().catch(() => {
    console.error("[scrappaRoundStep1] Invalid JSON response");
    return null;
  });
  if (!j || !j.ok || !(j.best && j.best.length)) return null;
  const requested = new Date(f.depDate + "T00:00:00");
  const cards = j.best
    .map((it) => {
      const c = googleToCard(it, f, from, to, db, requested, j.source || "scrappa");
      if (c) {
        c.trip = "one"; // رحلات الذهاب تُعرض على أنها ذهاب فقط
        c._departureToken = it.departure_token || null;
        c._startingPrice = true;
      }
      return c;
    })
    .filter(Boolean)
    .slice(0, 8);
  roundState = { step: 1, outbounds: cards, selected: null, returns: [] };
  return cards;
}

async function scrappaRoundReturns(card) {
  const f = readFlightForm();
  if (!card || !card._departureToken) return null;
  const db = await loadFlightDB();
  if (!db || !db.airports) return null;
  const from = resolveAirport(f.fromRaw, db.airports);
  const to = resolveAirport(f.toRaw, db.airports);
  if (!from || !to) return null;
  const match = `${card.flightNo}|${card.depIso}T${card.depTime}`;
  const res = await fetch(`/api/round?origin=${from.iata}&destination=${to.iata}&outbound=${f.depDate}&return=${f.retDate}&departure_token=${encodeURIComponent(card._departureToken)}&match=${encodeURIComponent(match)}`, { cache: "no-store" });
  if (!res.ok) {
    console.error("[scrappaRoundReturns] API error:", res.status, res.statusText);
    return null;
  }
  const j = await res.json().catch(() => {
    console.error("[scrappaRoundReturns] Invalid JSON response");
    return null;
  });
  if (!j || !j.ok || !(j.best && j.best.length)) return null;
  const requested = new Date(f.retDate + "T00:00:00");
  const cards = j.best
    .map((it) => googleToCard(it, f, from, to, db, requested, j.source || "scrappa"))
    .filter(Boolean)
    .slice(0, 8);
  cards.forEach((c) => { c._return = true; c._package = true; });
  roundState.selected = card;
  roundState.returns = cards;
  return cards;
}

/* =========================================================
   البديل المحلي: يولّد رحلات توضيحية من قاعدة /data المدمجة
   عند تعذّر الوصول لخادم الرحلات (فتح الملف مباشرة، توقف الخادم،
   أو انقطاع المفاتيح/النتائج الخارجية) — أسعار رمزية للعرض التجريبي فقط.
   ========================================================= */
async function searchFlights() {
  const f = readFlightForm();
  if (!f.fromRaw || !f.toRaw) { toast("⚠️ أدخل مدينتي المغادرة والوصول"); return null; }
  if (f.from.code !== "——" && f.from.code === f.to.code) { toast("⚠️ مدينة المغادرة والوصول متطابقتان"); return null; }
  const today = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate());
  if (!f.depDate) { toast("⚠️ اختر تاريخ المغادرة"); return null; }
  if (new Date(f.depDate) < today) { toast("⚠️ تاريخ المغادرة يجب أن يكون اليوم أو بعده"); return null; }
  if (f.trip === "round" && f.retDate && new Date(f.retDate) < new Date(f.depDate)) {
    toast("⚠️ تاريخ العودة يجب أن يكون بعد تاريخ المغادرة"); return null;
  }

  // ===== ذهاب وعودة: تدفق بخطوتين (SerpApi/Scrappa) — ذهاب أولاً ثم العودة عند الاختيار =====
  roundState = { step: 0, outbounds: [], selected: null, returns: [] };
  lastReturn = null;
  if (f.trip === "round" && f.retDate) {
    try {
      const out = await scrappaRoundStep1(f);
      if (out && out.length) {
        return { flights: out, real: true, source: "رحلات ذهاب حقيقية — اختر ذهاباً لعرض رحلات العودة", roundStep: 1 };
      }
    } catch (e) { 
      console.error("[searchFlights] scrappaRoundStep1 error:", e);
    }
    // No local fallback - only real flights
    toast("⚠️ لم تُعثر على رحلات ذهاب حقيقية لهذا المسار والتاريخ");
    return { flights: [], real: true, empty: true, roundStep: 1 };
  }

  // ===== الأسعار: وسيط Google Flights (SerpApi/Scrappa) عبر الخادم =====
  const realDeals = await serpFlightsSearch(f);
  if (realDeals && realDeals.length) {
    return { flights: realDeals, real: true, source: "أسعار حقيقية من Google Flights (SerpApi/Scrappa)" };
  }
  // No local fallback - only real flights
  toast("⚠️ لم تُعثر على رحلات حقيقية لهذا المسار والتاريخ. جرب تاريخاً أو مساراً مختلفاً.");
  return { flights: [], real: true, empty: true };
}

/* =========================================================
   شعارات شركات الطيران — تُجلَب من CDN مفرّغ ومرن من Kiwi.com
   حسب رمز الشركة IATA، مع بديل ملوّن بالأحرف عند غياب اللوكو
   ========================================================= */
/* لوكو الخطوط الجوية القطرية (QR) من مجلد المشروع — والباقي من CDN الشعارات */
const logoUrl = (code) => {
  const c = String(code || "").toUpperCase();
  if (c === "QR") return "QR_LOGO/new_qr.png"; // لوكو القطرية المفرّغ عالي الوضوح من مجلد المشروع
  return `https://images.kiwi.com/airlines/64/${c}.png`;
};

function logoFallback(name) {
  const parts = String(name || "").trim().split(/\s+/).filter((w) => /[A-Za-z\u0600-\u06FF]/.test(w));
  let ini = "";
  for (const p of parts) { ini += p[0]; if (ini.length >= 2) break; }
  return (ini || "✈").toUpperCase();
}

function logoColor(name) {
  let h = 0;
  for (const ch of String(name || "")) h = (h * 31 + (ch.codePointAt(0) || 0)) % 360;
  return `hsl(${h},55%,38%)`;
}

/* ---------- فلترة النتائج حسب شركة الطيران ---------- */
let resultCache = [];
let activeFilter = -1;
let filterUniq = [];
let roundState = { step: 0, outbounds: [], selected: null, returns: [] };
let roundLoading = false;

function setEmpty(show) {
  const el = $("flightsEmpty");
  if (el) el.hidden = !show;
}

function renderFlights(flights) {
  const sl = $("srchLoading"); if (sl) sl.hidden = true;  // المؤشر يختفي فور ظهور النتائج
  rtLoading(false);
  setEmpty(flights.length === 0);
  resultCache = flights;
  // فهرس ثابت لكل كرت — لا يتغير مع الفلترة (اختيار الذهاب والحجز يستخدمانه)
  flights.forEach((c, idx) => { if (c && typeof c === "object") c._idx = idx; });
  activeFilter = -1;
  buildFilterBar();
  renderCards(flights);
}

/* عناوين وأدوات تدفق ذهاب/عودة */
function rtHeading(html) {
  const el = $("rtHeading");
  if (!el) return;
  if (!html) { el.hidden = true; el.innerHTML = ""; return; }
  el.innerHTML = html;
  el.hidden = false;
}
function rtLoading(show, msg) {
  const el = $("rtLoading");
  if (!el) return;
  if (show) {
    if (msg) { const b = el.querySelector("b"); if (b) b.textContent = msg; }
    el.hidden = false;
  } else el.hidden = true;
}
function showRoundHeading(step, card) {
  if (step === 1) {
    rtHeading(`<div class="rt-head-inner">
      <h2>🛫 اختر رحلة الذهاب</h2>
      <p>اضغط على كرت أي رحلة ذهاب لعرض رحلات العودة المناسبة له مع سعر الباقة الكامل</p>
    </div>`);
  } else {
    rtHeading(`<div class="rt-head-inner">
      <h2>🔁 اختر رحلة العودة الآن</h2>
      <p>ذهابك المختار: <b>${escapeHtml(card.airline)} ${escapeHtml(card.flightNo)}</b> · ${card.date} · ${card.depTime} <span>←</span> ${card.arrTime} · ${card.stops} · يبدأ من ${fmtNum(card.price, "USD")} USD</p>
      <button type="button" class="btn btn-ghost" data-round-back>↩ تغيير رحلة الذهاب</button>
    </div>`);
  }
}
async function selectRoundOutbound(i) {
  const card = roundState.outbounds[i];
  if (!card || roundLoading) return;
  lastReturn = null; // اختيار ذهاب جديد يُلغي أي عودة سابقة — يجب إعادة اختيارها
  if (!card._departureToken) { toast("ℹ️ هذه الرحلة لا تدعم جلب رحلات العودة — اختر أخرى"); return; }
  roundLoading = true;
  rtHeading(null);
  // إخفاء نتائج الذهاب كلياً لتظهر بطاقة مؤشر تحميل العودة وحدها (بلا blur)
  $("flightsList").innerHTML = "";
  setEmpty(false);
  rtLoading(true, "جلب رحلات العودة لرحلتك المختارة…");
  const cards = await scrappaRoundReturns(card);
  roundLoading = false;
  rtLoading(false);
  if (!cards || !cards.length) {
    toast("ℹ️ لا توجد رحلات عودة لهذا الذهاب — اختر رحلة أخرى");
    renderFlights(roundState.outbounds);
    showRoundHeading(1);
    return;
  }
  roundState.step = 2;
  renderFlights(cards);
  showRoundHeading(2, card);
  $("flight-results").scrollIntoView({ behavior: "smooth", block: "start" });
}

/* اختيار رحلة العودة بالضغط على كرتها — كمثل النقر على كرت الذهاب تماماً */
async function selectRoundReturn(i) {
  const card = roundState.returns[i];
  const out = roundState.selected;
  if (!card || !out || roundLoading) return;
  lastFlight = out;      // رحلة الذهاب المختارة
  lastReturn = card;     // رحلة العودة المختارة
  roundState.step = 1;   // نعود لعرض رحلات الذهاب في وضع الاختيار الصحيح
  roundState.returnCard = card;
  renderFlights(roundState.outbounds);
  showRoundHeading(1);
  $("flight-results").scrollIntoView({ behavior: "smooth", block: "start" });
  confirmRoundBooking(out, card);
}

/* ملخص حجز موحّد: الذهاب والعودة معاً، والتذكرة تبني المقاطع من الاثنتين */
function confirmRoundBooking(out, ret) {
  const form = readFlightForm();
  const childPrice = Math.round(ret.price * 0.75);
  const infantPrice = Math.round(ret.price * 0.10);
  const total = form.adults * ret.price + form.children * childPrice + form.infants * infantPrice;
  const ref = "QB-" + uid().toUpperCase();
  const order = {
    ref,
    flightNo: `${out.flightNo} → ${ret.flightNo}`,
    airline: `${out.airline} → ${ret.airline}`,
    route: `${out.fromName} ← ${out.toName} → ${ret.fromName} ← ${ret.toName}`,
    date: `${out.date} → ${ret.date}`,
    time: `${out.depTime} — ${out.arrTime} / ${ret.depTime} — ${ret.arrTime}`,
    cls: CLASS_LABEL[out.cls], trip: TRIP_LABEL[out.trip],
    pax: `${form.adults} بالغ / ${form.children} طفل / ${form.infants} رضيع`,
    total, createdAt: toYmd(new Date()),
  };
  try { localStorage.setItem(FLIGHT_STORAGE_KEY, JSON.stringify(order)); } catch (e) {}
  $("bs-ref").textContent = ref;
  $("bs-route").textContent = `${out.airline} — ${out.fromName} ← ${out.toName}  →  ${ret.airline} — ${ret.fromName} ← ${ret.toName}`;
  $("bs-date").textContent = `ذهاب ${out.date} · عودة ${ret.date} (${TRIP_LABEL[out.trip]})`;
  $("bs-class").textContent = CLASS_LABEL[out.cls];
  $("bs-pax").textContent = order.pax;
  $("bs-time").textContent = `${out.depTime} — ${out.arrTime} · عودة ${ret.depTime} — ${ret.arrTime}`;
  $("bs-flight").textContent = `${out.flightNo} → ${ret.flightNo}`;
  $("bs-total").textContent = `${fmtNum(total, "USD")} USD`;
  $("booking-summary").hidden = false;
  buildPaxNameRows();
  $("paxNamesBox").hidden = false;
  $("ticket-template").hidden = false;
  $("paxNamesBox").scrollIntoView({ behavior: "smooth", block: "center" }); // تمرير تلقائي إلى حقول أسماء المسافرين
  toast(`👥 رحلتك محددة ✓ — أدخل أسماء المسافرين الآن ثم اضغط «إنشاء التذكرة» لإتمام الحجز`);
}

/* حجز مبدئي لرحلة ذهاب فقط — مثل ملخص العودة مع بطاقة واحدة */
function confirmBooking(card) {
  const form = readFlightForm();
  const childPrice = Math.round(card.price * 0.75);
  const infantPrice = Math.round(card.price * 0.10);
  const total = form.adults * card.price + form.children * childPrice + form.infants * infantPrice;
  const ref = "QB-" + uid().toUpperCase();
  const order = {
    ref,
    flightNo: card.flightNo,
    airline: card.airline,
    route: `${card.fromName} ← ${card.toName}`,
    date: card.date,
    time: `${card.depTime} — ${card.arrTime}`,
    cls: CLASS_LABEL[card.cls], trip: TRIP_LABEL[card.trip],
    pax: `${form.adults} بالغ / ${form.children} طفل / ${form.infants} رضيع`,
    total, createdAt: toYmd(new Date()),
  };
  try { localStorage.setItem(FLIGHT_STORAGE_KEY, JSON.stringify(order)); } catch (e) {}
  lastFlight = card;
  lastReturn = null;
  $("bs-ref").textContent = ref;
  $("bs-route").textContent = `${card.airline} — ${card.fromName} ← ${card.toName}`;
  $("bs-date").textContent = `${card.date} (${TRIP_LABEL[card.trip] || "ذهاب فقط"})`;
  $("bs-class").textContent = CLASS_LABEL[card.cls];
  $("bs-pax").textContent = order.pax;
  $("bs-time").textContent = `${card.depTime} — ${card.arrTime}`;
  $("bs-flight").textContent = card.flightNo;
  $("bs-total").textContent = `${fmtNum(total, "USD")} USD`;
  $("booking-summary").hidden = false;
  buildPaxNameRows();
  $("paxNamesBox").hidden = false;
  $("ticket-template").hidden = false;
  $("paxNamesBox").scrollIntoView({ behavior: "smooth", block: "center" }); // تمرير تلقائي إلى حقول أسماء المسافرين
  toast(`👥 رحلتك محددة ✓ — أدخل أسماء المسافرين الآن ثم اضغط «إنشاء التذكرة» لإتمام الحجز`);
}

/* =========================================================
   قاعدة بيانات الطيران المدمجة (OpenFlights → ملفات /data)
   ---------------------------------------------------------
   airports.json : { IATA → [الاسم، المدينة، الدولة، خط عرض، خط طول، فرق التوقيت، ICAO] }
   airlines.json : { IATA → اسم شركة الطيران }
   routes.json   : { "من-إلى" → [رموز الشركات] }
   تُحمَّل مرة واحدة وتُخزَّن في المتغير العام flightDB
   (تستخدمه التذكرة مباشرة: أسماء الشركات والمطارات).
   ========================================================= */
let flightDB = null;

/* الأسماء العربية للمدن الشهيرة → رمز IATA (للبحث الفوري ولحل المدخلات) */
const CITY_ALIAS = {
  // العراق
  "بغداد": "BGW", "أربيل": "EBL", "البصرة": "BSR", "النجف": "NJF",
  "السليمانية": "ISU", "الموصل": "OSM", "كركوك": "KIK",
  // الخليج
  "دبي": "DXB", "أبو ظبي": "AUH", "أبوظبي": "AUH", "الشارقة": "SHJ",
  "الكويت": "KWI", "المنامة": "BAH", "منامة": "BAH", "الدوحة": "DOH",
  "مسقط": "MCT", "صلالة": "SLL",
  // الجزيرة والعالم العربي
  "الرياض": "RUH", "جدة": "JED", "الدمام": "DMM", "المدينة المنورة": "MED", "مكة المكرمة": "JED",
  "عمّان": "AMM", "عمان": "AMM", "بيروت": "BEY", "دمشق": "DAM", "حلب": "ALP",
  "صنعاء": "SAH", "عدن": "ADE", "طهران": "IKA",
  "القاهرة": "CAI", "الإسكندرية": "HBE", "الغردقة": "HRG", "شرم الشيخ": "SSH",
  "طرابلس": "TIP", "بنغازي": "BEN", "تونس": "TUN", "الجزائر": "ALG", "وهران": "ORN",
  "الدار البيضاء": "CMN", "الرباط": "RBA", "مراكش": "RAK", "الخرطوم": "KRT",
  "جوبا": "JUB", "أديس أبابا": "ADD", "نيروبي": "NBO", "لاغوس": "LOS",
  "أبوجا": "ABV", "أكرا": "ACC", "داكار": "DSS", "أبيدجان": "ABJ",
  "جوهانسبرغ": "JNB", "كيب تاون": "CPT",
  // تركيا وأوروبا
  "إسطنبول": "IST", "أنقرة": "ESB", "إزمير": "ADB", "أنطاليا": "AYT",
  "لندن": "LHR", "باريس": "CDG", "أمستردام": "AMS", "فرانكفورت": "FRA",
  "ميونخ": "MUC", "فيينا": "VIE", "روما": "FCO", "ميلانو": "MXP",
  "مدريد": "MAD", "برشلونة": "BCN", "لشبونة": "LIS", "أثينا": "ATH",
  "زيوريخ": "ZRH", "بروكسل": "BRU", "ستوكهولم": "ARN", "أوسلو": "OSL",
  "كوبنهاغن": "CPH", "هلسنكي": "HEL", "وارسو": "WAW", "موسكو": "SVO",
  "كييف": "KBP", "تبليسي": "TBS", "يريفان": "EVN", "باكو": "GYD",
  // أمريكا وآسيا
  "نيويورك": "JFK", "لوس أنجلوس": "LAX", "واشنطن": "IAD", "شيكاغو": "ORD",
  "دالاس": "DFW", "هيوستن": "IAH", "سان فرانسيسكو": "SFO", "تورونتو": "YYZ",
  "مونتريال": "YUL", "فانكوفر": "YVR", "تل أبيب": "TLV",
  "بانكوك": "BKK", "كوالالمبور": "KUL", "سنغافورة": "SIN", "طوكيو": "NRT",
  "أوساكا": "KIX", "سيول": "ICN", "بكين": "PEK", "شنغهاي": "PVG",
  "غوانزو": "CAN", "هونغ كونغ": "HKG", "تايبيه": "TPE", "مانيلا": "MNL",
  "جاكرتا": "CGK", "دلهي": "DEL", "مومباي": "BOM", "كراتشي": "KHI",
  "لاهور": "LHE", "إسلام آباد": "ISB", "كابل": "KBL", "كابول": "KBL",
  "عشق أباد": "ASB", "طشقند": "TAS", "ألماتي": "ALA",
};

const EMBEDDED_AIRPORTS = {"GKA":{"name":"Goroka Airport","city":"Goroka","country":"Papua New Guinea"},"MAG":{"name":"Madang Airport","city":"Madang","country":"Papua New Guinea"},"HGU":{"name":"Mount Hagen Kagamuga Airport","city":"Mount Hagen","country":"Papua New Guinea"},"LAE":{"name":"Nadzab Airport","city":"Nadzab","country":"Papua New Guinea"},"POM":{"name":"Port Moresby Jacksons International Airport","city":"Port Moresby","country":"Papua New Guinea"},"WWK":{"name":"Wewak International Airport","city":"Wewak","country":"Papua New Guinea"},"UAK":{"name":"Narsarsuaq Airport","city":"Narssarssuaq","country":"Greenland"},"GOH":{"name":"Godthaab / Nuuk Airport","city":"Godthaab","country":"Greenland"},"SFJ":{"name":"Kangerlussuaq Airport","city":"Sondrestrom","country":"Greenland"},"THU":{"name":"Thule Air Base","city":"Thule","country":"Greenland"},"AEY":{"name":"Akureyri Airport","city":"Akureyri","country":"Iceland"},"EGS":{"name":"Egilsstaðir Airport","city":"Egilsstadir","country":"Iceland"},"HFN":{"name":"Hornafjörður Airport","city":"Hofn","country":"Iceland"},"HZK":{"name":"Húsavík Airport","city":"Husavik","country":"Iceland"},"IFJ":{"name":"Ísafjörður Airport","city":"Isafjordur","country":"Iceland"},"KEF":{"name":"Keflavik International Airport","city":"Keflavik","country":"Iceland"},"PFJ":{"name":"Patreksfjörður Airport","city":"Patreksfjordur","country":"Iceland"},"RKV":{"name":"Reykjavik Airport","city":"Reykjavik","country":"Iceland"},"SIJ":{"name":"Siglufjörður Airport","city":"Siglufjordur","country":"Iceland"},"VEY":{"name":"Vestmannaeyjar Airport","city":"Vestmannaeyjar","country":"Iceland"},"YAM":{"name":"Sault Ste Marie Airport","city":"Sault Sainte Marie","country":"Canada"},"YAY":{"name":"St. Anthony Airport","city":"St. Anthony","country":"Canada"},"YAZ":{"name":"Tofino / Long Beach Airport","city":"Tofino","country":"Canada"},"YBB":{"name":"Kugaaruk Airport","city":"Pelly Bay","country":"Canada"},"YBC":{"name":"Baie Comeau Airport","city":"Baie Comeau","country":"Canada"},"YBG":{"name":"CFB Bagotville","city":"Bagotville","country":"Canada"},"YBK":{"name":"Baker Lake Airport","city":"Baker Lake","country":"Canada"},"YBL":{"name":"Campbell River Airport","city":"Campbell River","country":"Canada"},"YBR":{"name":"Brandon Municipal Airport","city":"Brandon","country":"Canada"},"YCB":{"name":"Cambridge Bay Airport","city":"Cambridge Bay","country":"Canada"},"YCD":{"name":"Nanaimo Airport","city":"Nanaimo","country":"Canada"},"YCG":{"name":"Castlegar/West Kootenay Regional Airport","city":"Castlegar","country":"Canada"},"YCH":{"name":"Miramichi Airport","city":"Chatham","country":"Canada"},"YCL":{"name":"Charlo Airport","city":"Charlo","country":"Canada"},"YCO":{"name":"Kugluktuk Airport","city":"Coppermine","country":"Canada"},"YCT":{"name":"Coronation Airport","city":"Coronation","country":"Canada"},"YCW":{"name":"Chilliwack Airport","city":"Chilliwack","country":"Canada"},"YCY":{"name":"Clyde River Airport","city":"Clyde River","country":"Canada"},"YZS":{"name":"Coral Harbour Airport","city":"Coral Harbour","country":"Canada"},"YDA":{"name":"Dawson City Airport","city":"Dawson","country":"Canada"},"YDB":{"name":"Burwash Airport","city":"Burwash","country":"Canada"},"YDF":{"name":"Deer Lake Airport","city":"Deer Lake","country":"Canada"},"YDL":{"name":"Dease Lake Airport","city":"Dease Lake","country":"Canada"},"YDN":{"name":"Dauphin Barker Airport","city":"Dauphin","country":"Canada"},"YDQ":{"name":"Dawson Creek Airport","city":"Dawson Creek","country":"Canada"},"YEG":{"name":"Edmonton International Airport","city":"Edmonton","country":"Canada"},"YEK":{"name":"Arviat Airport","city":"Eskimo Point","country":"Canada"},"YEN":{"name":"Estevan Airport","city":"Estevan","country":"Canada"},"YET":{"name":"Edson Airport","city":"Edson","country":"Canada"},"YEU":{"name":"Eureka Airport","city":"Eureka","country":"Canada"},"YEV":{"name":"Inuvik Mike Zubko Airport","city":"Inuvik","country":"Canada"},"YFB":{"name":"Iqaluit Airport","city":"Iqaluit","country":"Canada"},"YFC":{"name":"Fredericton Airport","city":"Fredericton","country":"Canada"},"YFE":{"name":"Forestville Airport","city":"Forestville","country":"Canada"},"YFO":{"name":"Flin Flon Airport","city":"Flin Flon","country":"Canada"},"YFR":{"name":"Fort Resolution Airport","city":"Fort Resolution","country":"Canada"},"YFS":{"name":"Fort Simpson Airport","city":"Fort Simpson","country":"Canada"},"YGK":{"name":"Kingston Norman Rogers Airport","city":"Kingston","country":"Canada"},"YGL":{"name":"La Grande Rivière Airport","city":"La Grande Riviere","country":"Canada"},"YGP":{"name":"Gaspé (Michel-Pouliot) Airport","city":"Gaspe","country":"Canada"},"YGQ":{"name":"Geraldton Greenstone Regional Airport","city":"Geraldton","country":"Canada"},"YGR":{"name":"Îles-de-la-Madeleine Airport","city":"Iles De La Madeleine","country":"Canada"},"YHB":{"name":"Hudson Bay Airport","city":"Hudson Bay","country":"Canada"},"YHD":{"name":"Dryden Regional Airport","city":"Dryden","country":"Canada"},"YHI":{"name":"Ulukhaktok Holman Airport","city":"Holman Island","country":"Canada"},"YHK":{"name":"Gjoa Haven Airport","city":"Gjoa Haven","country":"Canada"},"YHM":{"name":"John C. Munro Hamilton International Airport","city":"Hamilton","country":"Canada"},"YHU":{"name":"Montréal / Saint-Hubert Airport","city":"Montreal","country":"Canada"},"YHY":{"name":"Hay River / Merlyn Carter Airport","city":"Hay River","country":"Canada"},"YHZ":{"name":"Halifax / Stanfield International Airport","city":"Halifax","country":"Canada"},"YIB":{"name":"Atikokan Municipal Airport","city":"Atikokan","country":"Canada"},"YIO":{"name":"Pond Inlet Airport","city":"Pond Inlet","country":"Canada"},"YJN":{"name":"St Jean Airport","city":"St. Jean","country":"Canada"},"YJT":{"name":"Stephenville Airport","city":"Stephenville","country":"Canada"},"YKA":{"name":"Kamloops Airport","city":"Kamloops","country":"Canada"},"YKF":{"name":"Waterloo Airport","city":"Waterloo","country":"Canada"},"YKL":{"name":"Schefferville Airport","city":"Schefferville","country":"Canada"},"YKY":{"name":"Kindersley Airport","city":"Kindersley","country":"Canada"},"YKZ":{"name":"Buttonville Municipal Airport","city":"Toronto","country":"Canada"},"YLD":{"name":"Chapleau Airport","city":"Chapleau","country":"Canada"},"YLJ":{"name":"Meadow Lake Airport","city":"Meadow Lake","country":"Canada"},"YLL":{"name":"Lloydminster Airport","city":"Lloydminster","country":"Canada"},"YLT":{"name":"Alert Airport","city":"Alert","country":"Canada"},"YLW":{"name":"Kelowna International Airport","city":"Kelowna","country":"Canada"},"YMA":{"name":"Mayo Airport","city":"Mayo","country":"Canada"},"YMJ":{"name":"Moose Jaw Air Vice Marshal C. M. McEwen Airport","city":"Moose Jaw","country":"Canada"},"YMM":{"name":"Fort McMurray Airport","city":"Fort Mcmurray","country":"Canada"},"YMO":{"name":"Moosonee Airport","city":"Moosonee","country":"Canada"},"YMW":{"name":"Maniwaki Airport","city":"Maniwaki","country":"Canada"},"YMX":{"name":"Montreal International (Mirabel) Airport","city":"Montreal","country":"Canada"},"YNA":{"name":"Natashquan Airport","city":"Natashquan","country":"Canada"},"YND":{"name":"Ottawa / Gatineau Airport","city":"Gatineau","country":"Canada"},"YNM":{"name":"Matagami Airport","city":"Matagami","country":"Canada"},"YOC":{"name":"Old Crow Airport","city":"Old Crow","country":"Canada"},"YOD":{"name":"CFB Cold Lake","city":"Cold Lake","country":"Canada"},"YOJ":{"name":"High Level Airport","city":"High Level","country":"Canada"},"YOW":{"name":"Ottawa Macdonald-Cartier International Airport","city":"Ottawa","country":"Canada"},"YPA":{"name":"Prince Albert Glass Field","city":"Prince Albert","country":"Canada"},"YPE":{"name":"Peace River Airport","city":"Peace River","country":"Canada"},"YPG":{"name":"Southport Airport","city":"Portage-la-prairie","country":"Canada"},"YPL":{"name":"Pickle Lake Airport","city":"Pickle Lake","country":"Canada"},"YPN":{"name":"Port Menier Airport","city":"Port Menier","country":"Canada"},"YPQ":{"name":"Peterborough Airport","city":"Peterborough","country":"Canada"},"YPR":{"name":"Prince Rupert Airport","city":"Prince Pupert","country":"Canada"},"YPY":{"name":"Fort Chipewyan Airport","city":"Fort Chipewyan","country":"Canada"},"YQA":{"name":"Muskoka Airport","city":"Muskoka","country":"Canada"},"YQB":{"name":"Quebec Jean Lesage International Airport","city":"Quebec","country":"Canada"},"YQF":{"name":"Red Deer Regional Airport","city":"Red Deer Industrial","country":"Canada"},"YQG":{"name":"Windsor Airport","city":"Windsor","country":"Canada"},"YQH":{"name":"Watson Lake Airport","city":"Watson Lake","country":"Canada"},"YQK":{"name":"Kenora Airport","city":"Kenora","country":"Canada"},"YQL":{"name":"Lethbridge County Airport","city":"Lethbridge","country":"Canada"},"YQM":{"name":"Greater Moncton International Airport","city":"Moncton","country":"Canada"},"YQQ":{"name":"Comox Airport","city":"Comox","country":"Canada"},"YQR":{"name":"Regina International Airport","city":"Regina","country":"Canada"},"YQT":{"name":"Thunder Bay Airport","city":"Thunder Bay","country":"Canada"},"YQU":{"name":"Grande Prairie Airport","city":"Grande Prairie","country":"Canada"},"YQV":{"name":"Yorkton Municipal Airport","city":"Yorkton","country":"Canada"},"YQW":{"name":"North Battleford Airport","city":"North Battleford","country":"Canada"},"YQX":{"name":"Gander International Airport","city":"Gander","country":"Canada"},"YQY":{"name":"Sydney / J.A. Douglas McCurdy Airport","city":"Sydney","country":"Canada"},"YQZ":{"name":"Quesnel Airport","city":"Quesnel","country":"Canada"},"YRB":{"name":"Resolute Bay Airport","city":"Resolute","country":"Canada"},"YRI":{"name":"Rivière-du-Loup Airport","city":"Riviere Du Loup","country":"Canada"},"YRJ":{"name":"Roberval Airport","city":"Roberval","country":"Canada"},"YRM":{"name":"Rocky Mountain House Airport","city":"Rocky Mountain House","country":"Canada"},"YRT":{"name":"Rankin Inlet Airport","city":"Rankin Inlet","country":"Canada"},"YSB":{"name":"Sudbury Airport","city":"Sudbury","country":"Canada"},"YSC":{"name":"Sherbrooke Airport","city":"Sherbrooke","country":"Canada"},"YSJ":{"name":"Saint John Airport","city":"St. John","country":"Canada"},"YSM":{"name":"Fort Smith Airport","city":"Fort Smith","country":"Canada"},"YSR":{"name":"Nanisivik Airport","city":"Nanisivik","country":"Canada"},"YSU":{"name":"Summerside Airport","city":"Summerside","country":"Canada"},"YSY":{"name":"Sachs Harbour (David Nasogaluak Jr. Saaryuaq) Airport","city":"Sachs Harbour","country":"Canada"},"YTE":{"name":"Cape Dorset Airport","city":"Cape Dorset","country":"Canada"},"YTH":{"name":"Thompson Airport","city":"Thompson","country":"Canada"},"YTR":{"name":"CFB Trenton","city":"Trenton","country":"Canada"},"YTS":{"name":"Timmins/Victor M. Power","city":"Timmins","country":"Canada"},"YTZ":{"name":"Billy Bishop Toronto City Centre Airport","city":"Toronto","country":"Canada"},"YUB":{"name":"Tuktoyaktuk Airport","city":"Tuktoyaktuk","country":"Canada"},"YUL":{"name":"Montreal / Pierre Elliott Trudeau International Airport","city":"Montreal","country":"Canada"},"YUT":{"name":"Repulse Bay Airport","city":"Repulse Bay","country":"Canada"},"YUX":{"name":"Hall Beach Airport","city":"Hall Beach","country":"Canada"},"YUY":{"name":"Rouyn Noranda Airport","city":"Rouyn","country":"Canada"},"YVC":{"name":"La Ronge Airport","city":"La Ronge","country":"Canada"},"YVG":{"name":"Vermilion Airport","city":"Vermillion","country":"Canada"},"YVM":{"name":"Qikiqtarjuaq Airport","city":"Broughton Island","country":"Canada"},"YVO":{"name":"Val-d'Or Airport","city":"Val D'or","country":"Canada"},"YVP":{"name":"Kuujjuaq Airport","city":"Quujjuaq","country":"Canada"},"YVQ":{"name":"Norman Wells Airport","city":"Norman Wells","country":"Canada"},"YVR":{"name":"Vancouver International Airport","city":"Vancouver","country":"Canada"},"YVT":{"name":"Buffalo Narrows Airport","city":"Buffalo Narrows","country":"Canada"},"YVV":{"name":"Wiarton Airport","city":"Wiarton","country":"Canada"},"YWA":{"name":"Petawawa Airport","city":"Petawawa","country":"Canada"},"YWG":{"name":"Winnipeg / James Armstrong Richardson International Airport","city":"Winnipeg","country":"Canada"},"YWK":{"name":"Wabush Airport","city":"Wabush","country":"Canada"},"YWL":{"name":"Williams Lake Airport","city":"Williams Lake","country":"Canada"},"YWY":{"name":"Wrigley Airport","city":"Wrigley","country":"Canada"},"YXC":{"name":"Cranbrook/Canadian Rockies International Airport","city":"Cranbrook","country":"Canada"},"YXD":{"name":"Edmonton City Centre (Blatchford Field) Airport","city":"Edmonton","country":"Canada"},"YXE":{"name":"Saskatoon John G. Diefenbaker International Airport","city":"Saskatoon","country":"Canada"},"YXH":{"name":"Medicine Hat Airport","city":"Medicine Hat","country":"Canada"},"YXJ":{"name":"Fort St John Airport","city":"Fort Saint John","country":"Canada"},"YXL":{"name":"Sioux Lookout Airport","city":"Sioux Lookout","country":"Canada"},"YXP":{"name":"Pangnirtung Airport","city":"Pangnirtung","country":"Canada"},"YXR":{"name":"Earlton (Timiskaming Regional) Airport","city":"Earlton","country":"Canada"},"YXS":{"name":"Prince George Airport","city":"Prince George","country":"Canada"},"YXT":{"name":"Northwest Regional Airport Terrace-Kitimat","city":"Terrace","country":"Canada"},"YXU":{"name":"London Airport","city":"London","country":"Canada"},"YXX":{"name":"Abbotsford Airport","city":"Abbotsford","country":"Canada"},"YXY":{"name":"Whitehorse / Erik Nielsen International Airport","city":"Whitehorse","country":"Canada"},"YYB":{"name":"North Bay Jack Garland Airport","city":"North Bay","country":"Canada"},"YYC":{"name":"Calgary International Airport","city":"Calgary","country":"Canada"},"YYD":{"name":"Smithers Airport","city":"Smithers","country":"Canada"},"YYE":{"name":"Fort Nelson Airport","city":"Fort Nelson","country":"Canada"},"YYF":{"name":"Penticton Airport","city":"Penticton","country":"Canada"},"YYG":{"name":"Charlottetown Airport","city":"Charlottetown","country":"Canada"},"YYH":{"name":"Taloyoak Airport","city":"Spence Bay","country":"Canada"},"YYJ":{"name":"Victoria International Airport","city":"Victoria","country":"Canada"},"YYL":{"name":"Lynn Lake Airport","city":"Lynn Lake","country":"Canada"},"YYN":{"name":"Swift Current Airport","city":"Swift Current","country":"Canada"},"YYQ":{"name":"Churchill Airport","city":"Churchill","country":"Canada"},"YYR":{"name":"Goose Bay Airport","city":"Goose Bay","country":"Canada"},"YYT":{"name":"St. John's International Airport","city":"St. John's","country":"Canada"},"YYU":{"name":"Kapuskasing Airport","city":"Kapuskasing","country":"Canada"},"YYW":{"name":"Armstrong Airport","city":"Armstrong","country":"Canada"},"YYY":{"name":"Mont Joli Airport","city":"Mont Joli","country":"Canada"},"YYZ":{"name":"Lester B. Pearson International Airport","city":"Toronto","country":"Canada"},"YZD":{"name":"Downsview Airport","city":"Toronto","country":"Canada"},"YZE":{"name":"Gore Bay Manitoulin Airport","city":"Gore Bay","country":"Canada"},"YZF":{"name":"Yellowknife Airport","city":"Yellowknife","country":"Canada"},"YZH":{"name":"Slave Lake Airport","city":"Slave Lake","country":"Canada"},"YZP":{"name":"Sandspit Airport","city":"Sandspit","country":"Canada"},"YZR":{"name":"Chris Hadfield Airport","city":"Sarnia","country":"Canada"},"YZT":{"name":"Port Hardy Airport","city":"Port Hardy","country":"Canada"},"YZU":{"name":"Whitecourt Airport","city":"Whitecourt","country":"Canada"},"YZV":{"name":"Sept-Îles Airport","city":"Sept-iles","country":"Canada"},"YZW":{"name":"Teslin Airport","city":"Teslin","country":"Canada"},"YZX":{"name":"CFB Greenwood","city":"Greenwood","country":"Canada"},"ZFA":{"name":"Faro Airport","city":"Faro","country":"Canada"},"ZFM":{"name":"Fort Mcpherson Airport","city":"Fort Mcpherson","country":"Canada"},"QLD":{"name":"Blida Airport","city":"Blida","country":"Algeria"},"BUJ":{"name":"Bou Saada Airport","city":"Bou Saada","country":"Algeria"},"BJA":{"name":"Soummam Airport","city":"Bejaja","country":"Algeria"},"ALG":{"name":"Houari Boumediene Airport","city":"Algier","country":"Algeria"},"DJG":{"name":"Djanet Inedbirene Airport","city":"Djanet","country":"Algeria"},"VVZ":{"name":"Illizi Takhamalt Airport","city":"Illizi","country":"Algeria"},"TMR":{"name":"Aguenar – Hadj Bey Akhamok Airport","city":"Tamanrasset","country":"Algeria"},"GJL":{"name":"Jijel Ferhat Abbas Airport","city":"Jijel","country":"Algeria"},"MZW":{"name":"Mecheria Airport","city":"Mecheria","country":"Algeria"},"AAE":{"name":"Rabah Bitat Airport","city":"Annaba","country":"Algeria"},"CZL":{"name":"Mohamed Boudiaf International Airport","city":"Constantine","country":"Algeria"},"TEE":{"name":"Cheikh Larbi Tébessi Airport","city":"Tebessa","country":"Algeria"},"HRM":{"name":"Hassi R'Mel Airport","city":"Tilrempt","country":"Algeria"},"TID":{"name":"Bou Chekif Airport","city":"Tiaret","country":"Algeria"},"TIN":{"name":"Tindouf Airport","city":"Tindouf","country":"Algeria"},"CFK":{"name":"Ech Cheliff Airport","city":"Ech-cheliff","country":"Algeria"},"TAF":{"name":"Tafaraoui Airport","city":"Oran","country":"Algeria"},"TLM":{"name":"Zenata – Messali El Hadj Airport","city":"Tlemcen","country":"Algeria"},"ORN":{"name":"Es Senia Airport","city":"Oran","country":"Algeria"},"BFW":{"name":"Sidi Bel Abbes Airport","city":"Sidi Bel Abbes","country":"Algeria"},"MUW":{"name":"Ghriss Airport","city":"Ghriss","country":"Algeria"},"AZR":{"name":"Touat Cheikh Sidi Mohamed Belkebir Airport","city":"Adrar","country":"Algeria"},"BSK":{"name":"Biskra Airport","city":"Biskra","country":"Algeria"},"ELG":{"name":"El Golea Airport","city":"El Golea","country":"Algeria"},"GHA":{"name":"Noumérat - Moufdi Zakaria Airport","city":"Ghardaia","country":"Algeria"},"HME":{"name":"Oued Irara Airport","city":"Hassi Messaoud","country":"Algeria"},"INZ":{"name":"In Salah Airport","city":"In Salah","country":"Algeria"},"TGR":{"name":"Touggourt Sidi Madhi Airport","city":"Touggourt","country":"Algeria"},"LOO":{"name":"Laghouat Airport","city":"Laghouat","country":"Algeria"},"TMX":{"name":"Timimoun Airport","city":"Timimoun","country":"Algeria"},"OGX":{"name":"Ain el Beida Airport","city":"Ouargla","country":"Algeria"},"IAM":{"name":"In Aménas Airport","city":"Zarzaitine","country":"Algeria"},"COO":{"name":"Cadjehoun Airport","city":"Cotonou","country":"Benin"},"OUA":{"name":"Ouagadougou Airport","city":"Ouagadougou","country":"Burkina Faso"},"BOY":{"name":"Bobo Dioulasso Airport","city":"Bobo-dioulasso","country":"Burkina Faso"},"ACC":{"name":"Kotoka International Airport","city":"Accra","country":"Ghana"},"TML":{"name":"Tamale Airport","city":"Tamale","country":"Ghana"},"NYI":{"name":"Sunyani Airport","city":"Sunyani","country":"Ghana"},"TKD":{"name":"Takoradi Airport","city":"Takoradi","country":"Ghana"},"ABJ":{"name":"Port Bouet Airport","city":"Abidjan","country":"Cote d'Ivoire"},"BYK":{"name":"Bouaké Airport","city":"Bouake","country":"Cote d'Ivoire"},"DJO":{"name":"Daloa Airport","city":"Daloa","country":"Cote d'Ivoire"},"HGO":{"name":"Korhogo Airport","city":"Korhogo","country":"Cote d'Ivoire"},"MJC":{"name":"Man Airport","city":"Man","country":"Cote d'Ivoire"},"SPY":{"name":"San Pedro Airport","city":"San Pedro","country":"Cote d'Ivoire"},"ASK":{"name":"Yamoussoukro Airport","city":"Yamoussoukro","country":"Cote d'Ivoire"},"ABV":{"name":"Nnamdi Azikiwe International Airport","city":"Abuja","country":"Nigeria"},"AKR":{"name":"Akure Airport","city":"Akure","country":"Nigeria"},"BNI":{"name":"Benin Airport","city":"Benin","country":"Nigeria"},"CBQ":{"name":"Margaret Ekpo International Airport","city":"Calabar","country":"Nigeria"},"ENU":{"name":"Akanu Ibiam International Airport","city":"Enugu","country":"Nigeria"},"IBA":{"name":"Ibadan Airport","city":"Ibadan","country":"Nigeria"},"ILR":{"name":"Ilorin International Airport","city":"Ilorin","country":"Nigeria"},"JOS":{"name":"Yakubu Gowon Airport","city":"Jos","country":"Nigeria"},"KAD":{"name":"Kaduna Airport","city":"Kaduna","country":"Nigeria"},"KAN":{"name":"Mallam Aminu International Airport","city":"Kano","country":"Nigeria"},"MIU":{"name":"Maiduguri International Airport","city":"Maiduguri","country":"Nigeria"},"MDI":{"name":"Makurdi Airport","city":"Makurdi","country":"Nigeria"},"LOS":{"name":"Murtala Muhammed International Airport","city":"Lagos","country":"Nigeria"},"MXJ":{"name":"Minna Airport","city":"Minna","country":"Nigeria"},"PHC":{"name":"Port Harcourt International Airport","city":"Port Hartcourt","country":"Nigeria"},"SKO":{"name":"Sadiq Abubakar III International Airport","city":"Sokoto","country":"Nigeria"},"YOL":{"name":"Yola Airport","city":"Yola","country":"Nigeria"},"ZAR":{"name":"Zaria Airport","city":"Zaria","country":"Nigeria"},"MFQ":{"name":"Maradi Airport","city":"Maradi","country":"Niger"},"NIM":{"name":"Diori Hamani International Airport","city":"Niamey","country":"Niger"},"THZ":{"name":"Tahoua Airport","city":"Tahoua","country":"Niger"},"AJY":{"name":"Mano Dayak International Airport","city":"Agadez","country":"Niger"},"ZND":{"name":"Zinder Airport","city":"Zinder","country":"Niger"},"MIR":{"name":"Monastir Habib Bourguiba International Airport","city":"Monastir","country":"Tunisia"},"TUN":{"name":"Tunis Carthage International Airport","city":"Tunis","country":"Tunisia"},"GAF":{"name":"Gafsa Ksar International Airport","city":"Gafsa","country":"Tunisia"},"GAE":{"name":"Gabès Matmata International Airport","city":"Gabes","country":"Tunisia"},"DJE":{"name":"Djerba Zarzis International Airport","city":"Djerba","country":"Tunisia"},"EBM":{"name":"El Borma Airport","city":"El Borma","country":"Tunisia"},"SFA":{"name":"Sfax Thyna International Airport","city":"Sfax","country":"Tunisia"},"TOE":{"name":"Tozeur Nefta International Airport","city":"Tozeur","country":"Tunisia"},"LRL":{"name":"Niamtougou International Airport","city":"Niatougou","country":"Togo"},"LFW":{"name":"Lomé-Tokoin Airport","city":"Lome","country":"Togo"},"ANR":{"name":"Antwerp International Airport (Deurne)","city":"Antwerp","country":"Belgium"},"BRU":{"name":"Brussels Airport","city":"Brussels","country":"Belgium"},"CRL":{"name":"Brussels South Charleroi Airport","city":"Charleroi","country":"Belgium"},"KJK":{"name":"Wevelgem Airport","city":"Kortrijk-vevelgem","country":"Belgium"},"LGG":{"name":"Liège Airport","city":"Liege","country":"Belgium"},"OST":{"name":"Ostend-Bruges International Airport","city":"Ostend","country":"Belgium"},"OBL":{"name":"Zoersel (Oostmalle) Airfield","city":"Zoersel","country":"Belgium"},"AOC":{"name":"Altenburg-Nobitz Airport","city":"Altenburg","country":"Germany"},"IES":{"name":"Riesa-Göhlis Airport","city":"Riesa","country":"Germany"},"REB":{"name":"Rechlin-Lärz Airport","city":"Rechlin-laerz","country":"Germany"},"QXH":{"name":"Schönhagen Airport","city":"Schoenhagen","country":"Germany"},"BBH":{"name":"Barth Airport","city":"Barth","country":"Germany"},"ZMG":{"name":"Magdeburg \"\"City\"\" Airport","city":"Magdeburg","country":"Germany"},"CBU":{"name":"Cottbus-Drewitz Airport","city":"Cottbus","country":"Germany"},"SXF":{"name":"Berlin-Schönefeld Airport","city":"Berlin","country":"Germany"},"DRS":{"name":"Dresden Airport","city":"Dresden","country":"Germany"},"ERF":{"name":"Erfurt Airport","city":"Erfurt","country":"Germany"},"FRA":{"name":"Frankfurt am Main Airport","city":"Frankfurt","country":"Germany"},"FMO":{"name":"Münster Osnabrück Airport","city":"Munster","country":"Germany"},"HAM":{"name":"Hamburg Airport","city":"Hamburg","country":"Germany"},"THF":{"name":"Berlin-Tempelhof International Airport","city":"Berlin","country":"Germany"},"CGN":{"name":"Cologne Bonn Airport","city":"Cologne","country":"Germany"},"DUS":{"name":"Düsseldorf Airport","city":"Duesseldorf","country":"Germany"},"MUC":{"name":"Munich Airport","city":"Munich","country":"Germany"},"NUE":{"name":"Nuremberg Airport","city":"Nuernberg","country":"Germany"},"LEJ":{"name":"Leipzig/Halle Airport","city":"Leipzig","country":"Germany"},"SCN":{"name":"Saarbrücken Airport","city":"Saarbruecken","country":"Germany"},"STR":{"name":"Stuttgart Airport","city":"Stuttgart","country":"Germany"},"TXL":{"name":"Berlin-Tegel Airport","city":"Berlin","country":"Germany"},"HAJ":{"name":"Hannover Airport","city":"Hannover","country":"Germany"},"BRE":{"name":"Bremen Airport","city":"Bremen","country":"Germany"},"QEF":{"name":"Frankfurt-Egelsbach Airport","city":"Egelsbach","country":"Germany"},"HHN":{"name":"Frankfurt-Hahn Airport","city":"Hahn","country":"Germany"},"MHG":{"name":"Mannheim-City Airport","city":"Mannheim","country":"Germany"},"EIB":{"name":"Eisenach-Kindel Airport","city":"Eisenach","country":"Germany"},"SGE":{"name":"Siegerland Airport","city":"Siegerland","country":"Germany"},"XFW":{"name":"Hamburg-Finkenwerder Airport","city":"Hamburg","country":"Germany"},"KEL":{"name":"Kiel-Holtenau Airport","city":"Kiel","country":"Germany"},"LBC":{"name":"Lübeck Blankensee Airport","city":"Luebeck","country":"Germany"},"ESS":{"name":"Essen Mulheim Airport","city":"Essen","country":"Germany"},"BFE":{"name":"Bielefeld Airport","city":"Bielefeld","country":"Germany"},"MGL":{"name":"Mönchengladbach Airport","city":"Moenchengladbach","country":"Germany"},"PAD":{"name":"Paderborn Lippstadt Airport","city":"Paderborn","country":"Germany"},"DTM":{"name":"Dortmund Airport","city":"Dortmund","country":"Germany"},"AGB":{"name":"Augsburg Airport","city":"Augsburg","country":"Germany"},"OBF":{"name":"Oberpfaffenhofen Airport","city":"Oberpfaffenhofen","country":"Germany"},"RBM":{"name":"Straubing Airport","city":"Straubing","country":"Germany"},"FDH":{"name":"Friedrichshafen Airport","city":"Friedrichshafen","country":"Germany"},"SZW":{"name":"Schwerin Parchim Airport","city":"Parchim","country":"Germany"},"BYU":{"name":"Bayreuth Airport","city":"Bayreuth","country":"Germany"},"URD":{"name":"Burg Feuerstein Airport","city":"Burg Feuerstein","country":"Germany"},"HOQ":{"name":"Hof-Plauen Airport","city":"Hof","country":"Germany"},"ZQW":{"name":"Zweibrücken Airport","city":"Zweibruecken","country":"Germany"},"ZQL":{"name":"Donaueschingen-Villingen Airport","city":"Donaueschingen","country":"Germany"},"BWE":{"name":"Braunschweig-Wolfsburg Airport","city":"Braunschweig","country":"Germany"},"KSF":{"name":"Kassel-Calden Airport","city":"Kassel","country":"Germany"},"BRV":{"name":"Bremerhaven Airport","city":"Bremerhaven","country":"Germany"},"EME":{"name":"Emden Airport","city":"Emden","country":"Germany"},"WVN":{"name":"Wilhelmshaven-Mariensiel Airport","city":"Wilhelmshaven","country":"Germany"},"BMK":{"name":"Borkum Airport","city":"Borkum","country":"Germany"},"NRD":{"name":"Norderney Airport","city":"Norderney","country":"Germany"},"FLF":{"name":"Flensburg-Schäferhaus Airport","city":"Flensburg","country":"Germany"},"GWT":{"name":"Westerland Sylt Airport","city":"Westerland","country":"Germany"},"KDL":{"name":"Kärdla Airport","city":"Kardla","country":"Estonia"},"URE":{"name":"Kuressaare Airport","city":"Kuressaare","country":"Estonia"},"EPU":{"name":"Pärnu Airport","city":"Parnu","country":"Estonia"},"TLL":{"name":"Lennart Meri Tallinn Airport","city":"Tallinn-ulemiste International","country":"Estonia"},"TAY":{"name":"Tartu Airport","city":"Tartu","country":"Estonia"},"ENF":{"name":"Enontekio Airport","city":"Enontekio","country":"Finland"},"KEV":{"name":"Halli Airport","city":"Halli","country":"Finland"},"HEM":{"name":"Helsinki Malmi Airport","city":"Helsinki","country":"Finland"},"HEL":{"name":"Helsinki Vantaa Airport","city":"Helsinki","country":"Finland"},"HYV":{"name":"Hyvinkää Airfield","city":"Hyvinkaa","country":"Finland"},"KTQ":{"name":"Kitee Airport","city":"Kitee","country":"Finland"},"IVL":{"name":"Ivalo Airport","city":"Ivalo","country":"Finland"},"JOE":{"name":"Joensuu Airport","city":"Joensuu","country":"Finland"},"JYV":{"name":"Jyvaskyla Airport","city":"Jyvaskyla","country":"Finland"},"KAU":{"name":"Kauhava Airport","city":"Kauhava","country":"Finland"},"KEM":{"name":"Kemi-Tornio Airport","city":"Kemi","country":"Finland"},"KAJ":{"name":"Kajaani Airport","city":"Kajaani","country":"Finland"},"KHJ":{"name":"Kauhajoki Airport","city":"Kauhajoki","country":"Finland"},"KOK":{"name":"Kokkola-Pietarsaari Airport","city":"Kruunupyy","country":"Finland"},"KAO":{"name":"Kuusamo Airport","city":"Kuusamo","country":"Finland"},"KTT":{"name":"Kittilä Airport","city":"Kittila","country":"Finland"},"KUO":{"name":"Kuopio Airport","city":"Kuopio","country":"Finland"},"QLF":{"name":"Lahti Vesivehmaa Airport","city":"Vesivehmaa","country":"Finland"},"LPP":{"name":"Lappeenranta Airport","city":"Lappeenranta","country":"Finland"},"MHQ":{"name":"Mariehamn Airport","city":"Mariehamn","country":"Finland"},"MIK":{"name":"Mikkeli Airport","city":"Mikkeli","country":"Finland"},"OUL":{"name":"Oulu Airport","city":"Oulu","country":"Finland"},"POR":{"name":"Pori Airport","city":"Pori","country":"Finland"},"RVN":{"name":"Rovaniemi Airport","city":"Rovaniemi","country":"Finland"},"SVL":{"name":"Savonlinna Airport","city":"Savonlinna","country":"Finland"},"SOT":{"name":"Sodankyla Airport","city":"Sodankyla","country":"Finland"},"TMP":{"name":"Tampere-Pirkkala Airport","city":"Tampere","country":"Finland"},"TKU":{"name":"Turku Airport","city":"Turku","country":"Finland"},"UTI":{"name":"Utti Air Base","city":"Utti","country":"Finland"},"VAA":{"name":"Vaasa Airport","city":"Vaasa","country":"Finland"},"VRK":{"name":"Varkaus Airport","city":"Varkaus","country":"Finland"},"YLI":{"name":"Ylivieska Airfield","city":"Ylivieska-raudaskyla","country":"Finland"},"BFS":{"name":"Belfast International Airport","city":"Belfast","country":"United Kingdom"},"ENK":{"name":"St Angelo Airport","city":"Enniskillen","country":"United Kingdom"},"BHD":{"name":"George Best Belfast City Airport","city":"Belfast","country":"United Kingdom"},"LDY":{"name":"City of Derry Airport","city":"Londonderry","country":"United Kingdom"},"BHX":{"name":"Birmingham International Airport","city":"Birmingham","country":"United Kingdom"},"CVT":{"name":"Coventry Airport","city":"Coventry","country":"United Kingdom"},"GLO":{"name":"Gloucestershire Airport","city":"Golouchestershire","country":"United Kingdom"},"GBA":{"name":"Cotswold Airport","city":"Pailton","country":"United Kingdom"},"MAN":{"name":"Manchester Airport","city":"Manchester","country":"United Kingdom"},"NQY":{"name":"Newquay Cornwall Airport","city":"Newquai","country":"United Kingdom"},"LYE":{"name":"RAF Lyneham","city":"Lyneham","country":"United Kingdom"},"YEO":{"name":"RNAS Yeovilton","city":"Yeovilton","country":"United Kingdom"},"HAW":{"name":"Haverfordwest Airport","city":"Haverfordwest","country":"United Kingdom"},"CWL":{"name":"Cardiff International Airport","city":"Cardiff","country":"United Kingdom"},"SWS":{"name":"Swansea Airport","city":"Swansea","country":"United Kingdom"},"BRS":{"name":"Bristol Airport","city":"Bristol","country":"United Kingdom"},"LPL":{"name":"Liverpool John Lennon Airport","city":"Liverpool","country":"United Kingdom"},"LTN":{"name":"London Luton Airport","city":"London","country":"United Kingdom"},"PLH":{"name":"Plymouth City Airport","city":"Plymouth","country":"United Kingdom"},"BOH":{"name":"Bournemouth Airport","city":"Bournemouth","country":"United Kingdom"},"SOU":{"name":"Southampton Airport","city":"Southampton","country":"United Kingdom"},"QLA":{"name":"Lasham Airport","city":"Lasham","country":"United Kingdom"},"ACI":{"name":"Alderney Airport","city":"Alderney","country":"Guernsey"},"GCI":{"name":"Guernsey Airport","city":"Guernsey","country":"Guernsey"},"JER":{"name":"Jersey Airport","city":"Jersey","country":"Jersey"},"ESH":{"name":"Shoreham Airport","city":"Shoreham By Sea","country":"United Kingdom"},"BQH":{"name":"London Biggin Hill Airport","city":"Biggin Hill","country":"United Kingdom"},"LGW":{"name":"London Gatwick Airport","city":"London","country":"United Kingdom"},"LCY":{"name":"London City Airport","city":"London","country":"United Kingdom"},"FAB":{"name":"Farnborough Airport","city":"Farnborough","country":"United Kingdom"},"BBS":{"name":"Blackbushe Airport","city":"Blackbushe","country":"United Kingdom"},"LHR":{"name":"London Heathrow Airport","city":"London","country":"United Kingdom"},"SEN":{"name":"Southend Airport","city":"Southend","country":"United Kingdom"},"LYX":{"name":"Lydd Airport","city":"Lydd","country":"United Kingdom"},"MSE":{"name":"Kent International Airport","city":"Manston","country":"United Kingdom"},"CAX":{"name":"Carlisle Airport","city":"Carlisle","country":"United Kingdom"},"BLK":{"name":"Blackpool International Airport","city":"Blackpool","country":"United Kingdom"},"HUY":{"name":"Humberside Airport","city":"Humberside","country":"United Kingdom"},"BWF":{"name":"Barrow Walney Island Airport","city":"Barrow Island","country":"United Kingdom"},"LBA":{"name":"Leeds Bradford Airport","city":"Leeds","country":"United Kingdom"},"WRT":{"name":"Warton Airport","city":"Warton","country":"United Kingdom"},"CEG":{"name":"Hawarden Airport","city":"Hawarden","country":"United Kingdom"},"IOM":{"name":"Isle of Man Airport","city":"Isle Of Man","country":"Isle of Man"},"NCL":{"name":"Newcastle Airport","city":"Newcastle","country":"United Kingdom"},"MME":{"name":"Durham Tees Valley Airport","city":"Teesside","country":"United Kingdom"},"EMA":{"name":"East Midlands Airport","city":"East Midlands","country":"United Kingdom"},"KOI":{"name":"Kirkwall Airport","city":"Kirkwall","country":"United Kingdom"},"LSI":{"name":"Sumburgh Airport","city":"Sumburgh","country":"United Kingdom"},"WIC":{"name":"Wick Airport","city":"Wick","country":"United Kingdom"},"ABZ":{"name":"Aberdeen Dyce Airport","city":"Aberdeen","country":"United Kingdom"},"INV":{"name":"Inverness Airport","city":"Inverness","country":"United Kingdom"},"GLA":{"name":"Glasgow International Airport","city":"Glasgow","country":"United Kingdom"},"EDI":{"name":"Edinburgh Airport","city":"Edinburgh","country":"United Kingdom"},"ILY":{"name":"Islay Airport","city":"Islay","country":"United Kingdom"},"PIK":{"name":"Glasgow Prestwick Airport","city":"Prestwick","country":"United Kingdom"},"BEB":{"name":"Benbecula Airport","city":"Benbecula","country":"United Kingdom"},"SCS":{"name":"Scatsta Airport","city":"Scatsta","country":"United Kingdom"},"DND":{"name":"Dundee Airport","city":"Dundee","country":"United Kingdom"},"SYY":{"name":"Stornoway Airport","city":"Stornoway","country":"United Kingdom"},"TRE":{"name":"Tiree Airport","city":"Tiree","country":"United Kingdom"},"ADX":{"name":"RAF Leuchars","city":"Leuchars","country":"United Kingdom"},"LMO":{"name":"RAF Lossiemouth","city":"Lossiemouth","country":"United Kingdom"},"CBG":{"name":"Cambridge Airport","city":"Cambridge","country":"United Kingdom"},"NWI":{"name":"Norwich International Airport","city":"Norwich","country":"United Kingdom"},"STN":{"name":"London Stansted Airport","city":"London","country":"United Kingdom"},"EXT":{"name":"Exeter International Airport","city":"Exeter","country":"United Kingdom"},"FZO":{"name":"Bristol Filton Airport","city":"Bristol","country":"United Kingdom"},"OXF":{"name":"Oxford (Kidlington) Airport","city":"Oxford","country":"United Kingdom"},"BEX":{"name":"RAF Benson","city":"Benson","country":"United Kingdom"},"LKZ":{"name":"RAF Lakenheath","city":"Lakenheath","country":"United Kingdom"},"MHZ":{"name":"RAF Mildenhall","city":"Mildenhall","country":"United Kingdom"},"QUY":{"name":"RAF Wyton","city":"Wyton","country":"United Kingdom"},"FFD":{"name":"RAF Fairford","city":"Fairford","country":"United Kingdom"},"BZZ":{"name":"RAF Brize Norton","city":"Brize Norton","country":"United Kingdom"},"ODH":{"name":"RAF Odiham","city":"Odiham","country":"United Kingdom"},"NHT":{"name":"RAF Northolt","city":"Northolt","country":"United Kingdom"},"QCY":{"name":"RAF Coningsby","city":"Coningsby","country":"United Kingdom"},"BEQ":{"name":"RAF Honington","city":"Honington","country":"United Kingdom"},"SQZ":{"name":"RAF Scampton","city":"Scampton","country":"United Kingdom"},"HRT":{"name":"RAF Linton-On-Ouse","city":"Linton-on-ouse","country":"United Kingdom"},"WTN":{"name":"RAF Waddington","city":"Waddington","country":"United Kingdom"},"KNF":{"name":"RAF Marham","city":"Marham","country":"United Kingdom"},"MPN":{"name":"Mount Pleasant Airport","city":"Mount Pleasant","country":"Falkland Islands"},"AMS":{"name":"Amsterdam Airport Schiphol","city":"Amsterdam","country":"Netherlands"},"MST":{"name":"Maastricht Aachen Airport","city":"Maastricht","country":"Netherlands"},"EIN":{"name":"Eindhoven Airport","city":"Eindhoven","country":"Netherlands"},"GRQ":{"name":"Eelde Airport","city":"Groningen","country":"Netherlands"},"GLZ":{"name":"Gilze Rijen Air Base","city":"Gilze-rijen","country":"Netherlands"},"DHR":{"name":"De Kooy Airport","city":"De Kooy","country":"Netherlands"},"LEY":{"name":"Lelystad Airport","city":"Lelystad","country":"Netherlands"},"LWR":{"name":"Leeuwarden Air Base","city":"Leeuwarden","country":"Netherlands"},"RTM":{"name":"Rotterdam The Hague Airport","city":"Rotterdam","country":"Netherlands"},"UTC":{"name":"Soesterberg Air Base","city":"Soesterberg","country":"Netherlands"},"ENS":{"name":"Twente Airport","city":"Enschede","country":"Netherlands"},"LID":{"name":"Valkenburg Naval Air Base","city":"Valkenburg","country":"Netherlands"},"WOE":{"name":"Woensdrecht Air Base","city":"Woensdrecht","country":"Netherlands"},"ORK":{"name":"Cork Airport","city":"Cork","country":"Ireland"},"GWY":{"name":"Galway Airport","city":"Galway","country":"Ireland"},"DUB":{"name":"Dublin Airport","city":"Dublin","country":"Ireland"},"NOC":{"name":"Ireland West Knock Airport","city":"Connaught","country":"Ireland"},"KIR":{"name":"Kerry Airport","city":"Kerry","country":"Ireland"},"SNN":{"name":"Shannon Airport","city":"Shannon","country":"Ireland"},"SXL":{"name":"Sligo Airport","city":"Sligo","country":"Ireland"},"WAT":{"name":"Waterford Airport","city":"Waterford","country":"Ireland"},"AAR":{"name":"Aarhus Airport","city":"Aarhus","country":"Denmark"},"BLL":{"name":"Billund Airport","city":"Billund","country":"Denmark"},"CPH":{"name":"Copenhagen Kastrup Airport","city":"Copenhagen","country":"Denmark"},"EBJ":{"name":"Esbjerg Airport","city":"Esbjerg","country":"Denmark"},"KRP":{"name":"Karup Airport","city":"Karup","country":"Denmark"},"BYR":{"name":"Læsø Airport","city":"Laeso","country":"Denmark"},"MRW":{"name":"Lolland Falster Maribo Airport","city":"Maribo","country":"Denmark"},"ODE":{"name":"Odense Airport","city":"Odense","country":"Denmark"},"RKE":{"name":"Copenhagen Roskilde Airport","city":"Copenhagen","country":"Denmark"},"RNN":{"name":"Bornholm Airport","city":"Ronne","country":"Denmark"},"SGD":{"name":"Sønderborg Airport","city":"Soenderborg","country":"Denmark"},"SKS":{"name":"Skrydstrup Air Base","city":"Skrydstrup","country":"Denmark"},"SQW":{"name":"Skive Airport","city":"Skive","country":"Denmark"},"TED":{"name":"Thisted Airport","city":"Thisted","country":"Denmark"},"FAE":{"name":"Vagar Airport","city":"Vagar","country":"Faroe Islands"},"STA":{"name":"Stauning Airport","city":"Stauning","country":"Denmark"},"AAL":{"name":"Aalborg Airport","city":"Aalborg","country":"Denmark"},"LUX":{"name":"Luxembourg-Findel International Airport","city":"Luxemburg","country":"Luxembourg"},"AES":{"name":"Ålesund Airport","city":"Alesund","country":"Norway"},"ANX":{"name":"Andøya Airport","city":"Andoya","country":"Norway"},"ALF":{"name":"Alta Airport","city":"Alta","country":"Norway"},"BNN":{"name":"Brønnøysund Airport","city":"Bronnoysund","country":"Norway"},"BOO":{"name":"Bodø Airport","city":"Bodo","country":"Norway"},"BGO":{"name":"Bergen Airport Flesland","city":"Bergen","country":"Norway"},"BJF":{"name":"Båtsfjord Airport","city":"Batsfjord","country":"Norway"},"KRS":{"name":"Kristiansand Airport","city":"Kristiansand","country":"Norway"},"DLD":{"name":"Geilo Airport Dagali","city":"Geilo","country":"Norway"},"BDU":{"name":"Bardufoss Airport","city":"Bardufoss","country":"Norway"},"VDB":{"name":"Leirin Airport","city":"Fagernes","country":"Norway"},"FRO":{"name":"Florø Airport","city":"Floro","country":"Norway"},"OSL":{"name":"Oslo Lufthavn","city":"Oslo","country":"Norway"},"HAU":{"name":"Haugesund Airport","city":"Haugesund","country":"Norway"},"HAA":{"name":"Hasvik Airport","city":"Hasvik","country":"Norway"},"KSU":{"name":"Kristiansund Airport (Kvernberget)","city":"Kristiansund","country":"Norway"},"KKN":{"name":"Kirkenes Airport (Høybuktmoen)","city":"Kirkenes","country":"Norway"},"FAN":{"name":"Lista Airport","city":"Farsund","country":"Norway"},"MOL":{"name":"Molde Airport","city":"Molde","country":"Norway"},"MJF":{"name":"Mosjøen Airport (Kjærstad)","city":"Mosjoen","country":"Norway"},"LKL":{"name":"Banak Airport","city":"Lakselv","country":"Norway"},"NTB":{"name":"Notodden Airport","city":"Notodden","country":"Norway"},"OLA":{"name":"Ørland Airport","city":"Orland","country":"Norway"},"RRS":{"name":"Røros Airport","city":"Roros","country":"Norway"},"SKE":{"name":"Skien Airport","city":"Skien","country":"Norway"},"SRP":{"name":"Stord Airport","city":"Stord","country":"Norway"},"SSJ":{"name":"Sandnessjøen Airport (Stokka)","city":"Sandnessjoen","country":"Norway"},"TRD":{"name":"Trondheim Airport Værnes","city":"Trondheim","country":"Norway"},"SVG":{"name":"Stavanger Airport Sola","city":"Stavanger","country":"Norway"},"GDN":{"name":"Gdańsk Lech Wałęsa Airport","city":"Gdansk","country":"Poland"},"KRK":{"name":"Kraków John Paul II International Airport","city":"Krakow","country":"Poland"},"KTW":{"name":"Katowice International Airport","city":"Katowice","country":"Poland"},"POZ":{"name":"Poznań-Ławica Airport","city":"Poznan","country":"Poland"},"RZE":{"name":"Rzeszów-Jasionka Airport","city":"Rzeszow","country":"Poland"},"SZZ":{"name":"Szczecin-Goleniów \"\"Solidarność\"\" Airport","city":"Szczecin","country":"Poland"},"OSP":{"name":"Redzikowo Air Base","city":"Slupsk","country":"Poland"},"WAW":{"name":"Warsaw Chopin Airport","city":"Warsaw","country":"Poland"},"WRO":{"name":"Copernicus Wrocław Airport","city":"Wroclaw","country":"Poland"},"IEG":{"name":"Zielona Góra-Babimost Airport","city":"Zielona Gora","country":"Poland"},"RNB":{"name":"Ronneby Airport","city":"Ronneby","country":"Sweden"},"GOT":{"name":"Gothenburg-Landvetter Airport","city":"Gothenborg","country":"Sweden"},"JKG":{"name":"Jönköping Airport","city":"Joenkoeping","country":"Sweden"},"LDK":{"name":"Lidköping-Hovby Airport","city":"Lidkoping","country":"Sweden"},"GSE":{"name":"Gothenburg City Airport","city":"Gothenborg","country":"Sweden"},"KVB":{"name":"Skövde Airport","city":"Skovde","country":"Sweden"},"THN":{"name":"Trollhättan-Vänersborg Airport","city":"Trollhattan","country":"Sweden"},"KSK":{"name":"Karlskoga Airport","city":"Karlskoga","country":"Sweden"},"MXX":{"name":"Mora Airport","city":"Mora","country":"Sweden"},"NYO":{"name":"Stockholm Skavsta Airport","city":"Stockholm","country":"Sweden"},"KID":{"name":"Kristianstad Airport","city":"Kristianstad","country":"Sweden"},"OSK":{"name":"Oskarshamn Airport","city":"Oskarshamn","country":"Sweden"},"KLR":{"name":"Kalmar Airport","city":"Kalkmar","country":"Sweden"},"MMX":{"name":"Malmö Sturup Airport","city":"Malmoe","country":"Sweden"},"HAD":{"name":"Halmstad Airport","city":"Halmstad","country":"Sweden"},"VXO":{"name":"Växjö Kronoberg Airport","city":"Vaxjo","country":"Sweden"},"EVG":{"name":"Sveg Airport","city":"Sveg","country":"Sweden"},"GEV":{"name":"Gällivare Airport","city":"Gallivare","country":"Sweden"},"HUV":{"name":"Hudiksvall Airport","city":"Hudiksvall","country":"Sweden"},"KRF":{"name":"Kramfors Sollefteå Airport","city":"Kramfors","country":"Sweden"},"LYC":{"name":"Lycksele Airport","city":"Lycksele","country":"Sweden"},"SDL":{"name":"Sundsvall-Härnösand Airport","city":"Sundsvall","country":"Sweden"},"OER":{"name":"Örnsköldsvik Airport","city":"Ornskoldsvik","country":"Sweden"},"KRN":{"name":"Kiruna Airport","city":"Kiruna","country":"Sweden"},"SFT":{"name":"Skellefteå Airport","city":"Skelleftea","country":"Sweden"},"UME":{"name":"Umeå Airport","city":"Umea","country":"Sweden"},"VHM":{"name":"Vilhelmina Airport","city":"Vilhelmina","country":"Sweden"},"AJR":{"name":"Arvidsjaur Airport","city":"Arvidsjaur","country":"Sweden"},"ORB":{"name":"Örebro Airport","city":"Orebro","country":"Sweden"},"VST":{"name":"Stockholm Västerås Airport","city":"Vasteras","country":"Sweden"},"LLA":{"name":"Luleå Airport","city":"Lulea","country":"Sweden"},"ARN":{"name":"Stockholm-Arlanda Airport","city":"Stockholm","country":"Sweden"},"BMA":{"name":"Stockholm-Bromma Airport","city":"Stockholm","country":"Sweden"},"BLE":{"name":"Borlange Airport","city":"Borlange","country":"Sweden"},"HLF":{"name":"Hultsfred Airport","city":"Hultsfred","country":"Sweden"},"GVX":{"name":"Gävle Sandviken Airport","city":"Gavle","country":"Sweden"},"LPI":{"name":"Linköping City Airport","city":"Linkoeping","country":"Sweden"},"NRK":{"name":"Norrköping Airport","city":"Norrkoeping","country":"Sweden"},"EKT":{"name":"Eskilstuna Airport","city":"Eskilstuna","country":"Sweden"},"VBY":{"name":"Visby Airport","city":"Visby","country":"Sweden"},"SPM":{"name":"Spangdahlem Air Base","city":"Spangdahlem","country":"Germany"},"RMS":{"name":"Ramstein Air Base","city":"Ramstein","country":"Germany"},"GHF":{"name":"[Duplicate] Giebelstadt Army Air Field","city":"Giebelstadt","country":"Germany"},"ZCN":{"name":"Celle Airport","city":"Celle","country":"Germany"},"FRZ":{"name":"Fritzlar Airport","city":"Fritzlar","country":"Germany"},"ZNF":{"name":"Hanau Army Air Field","city":"Hanau","country":"Germany"},"KZG":{"name":"Flugplatz Kitzingen","city":"Kitzingen","country":"Germany"},"FCN":{"name":"Nordholz Naval Airbase","city":"Nordholz","country":"Germany"},"GKE":{"name":"Geilenkirchen Air Base","city":"Geilenkirchen","country":"Germany"},"RLG":{"name":"Rostock-Laage Airport","city":"Laage","country":"Germany"},"WBG":{"name":"Schleswig Air Base","city":"Schleswig","country":"Germany"},"WIE":{"name":"Wiesbaden Army Airfield","city":"Wiesbaden","country":"Germany"},"FEL":{"name":"Fürstenfeldbruck Air Base","city":"Fuerstenfeldbruck","country":"Germany"},"IGS":{"name":"Ingolstadt Manching Airport","city":"Ingolstadt","country":"Germany"},"GUT":{"name":"Gütersloh Air Base","city":"Guetersloh","country":"Germany"},"ALJ":{"name":"Alexander Bay Airport","city":"Alexander Bay","country":"South Africa"},"AGZ":{"name":"Aggeneys Airport","city":"Aggeneys","country":"South Africa"},"BIY":{"name":"Bisho Airport","city":"Bisho","country":"South Africa"},"BFN":{"name":"Bram Fischer International Airport","city":"Bloemfontein","country":"South Africa"},"CPT":{"name":"Cape Town International Airport","city":"Cape Town","country":"South Africa"},"DUR":{"name":"King Shaka International Airport","city":"Durban","country":"South Africa"},"ELS":{"name":"Ben Schoeman Airport","city":"East London","country":"South Africa"},"FCB":{"name":"Ficksburg Sentraoes Airport","city":"Ficksburg","country":"South Africa"},"GCJ":{"name":"Grand Central Airport","city":"Johannesburg","country":"South Africa"},"GRJ":{"name":"George Airport","city":"George","country":"South Africa"},"HRS":{"name":"Harrismith Airport","city":"Harrismith","country":"South Africa"},"HDS":{"name":"Hoedspruit Air Force Base Airport","city":"Hoedspruit","country":"South Africa"},"JNB":{"name":"OR Tambo International Airport","city":"Johannesburg","country":"South Africa"},"KXE":{"name":"P C Pelser Airport","city":"Klerksdorp","country":"South Africa"},"KIM":{"name":"Kimberley Airport","city":"Kimberley","country":"South Africa"},"KMH":{"name":"Johan Pienaar Airport","city":"Kuruman","country":"South Africa"},"KLZ":{"name":"Kleinsee Airport","city":"Kleinsee","country":"South Africa"},"HLA":{"name":"Lanseria Airport","city":"Johannesburg","country":"South Africa"},"SDB":{"name":"Langebaanweg Airport","city":"Langebaanweg","country":"South Africa"},"LAY":{"name":"Ladysmith Airport","city":"Ladysmith","country":"South Africa"},"MGH":{"name":"Margate Airport","city":"Margate","country":"South Africa"},"LLE":{"name":"Riverside Airport","city":"Malalane","country":"South Africa"},"MZQ":{"name":"Mkuze Airport","city":"Mkuze","country":"South Africa"},"NCS":{"name":"Newcastle Airport","city":"Newcastle","country":"South Africa"},"OVG":{"name":"Overberg Airport","city":"Overberg","country":"South Africa"},"OUH":{"name":"Oudtshoorn Airport","city":"Oudtshoorn","country":"South Africa"},"PLZ":{"name":"Port Elizabeth Airport","city":"Port Elizabeth","country":"South Africa"},"PBZ":{"name":"Plettenberg Bay Airport","city":"Plettenberg Bay","country":"South Africa"},"PHW":{"name":"Hendrik Van Eck Airport","city":"Phalaborwa","country":"South Africa"},"JOH":{"name":"Port St Johns Airport","city":"Port Saint Johns","country":"South Africa"},"PZB":{"name":"Pietermaritzburg Airport","city":"Pietermaritzburg","country":"South Africa"},"NTY":{"name":"Pilanesberg International Airport","city":"Pilanesberg","country":"South Africa"},"PTG":{"name":"Polokwane International Airport","city":"Potgietersrus","country":"South Africa"},"PCF":{"name":"Potchefstroom Airport","city":"Potchefstroom","country":"South Africa"},"UTW":{"name":"Queenstown Airport","city":"Queenstown","country":"South Africa"},"RCB":{"name":"Richards Bay Airport","city":"Richard's Bay","country":"South Africa"},"ROD":{"name":"Robertson Airport","city":"Robertson","country":"South Africa"},"SBU":{"name":"Springbok Airport","city":"Springbok","country":"South Africa"},"ZEC":{"name":"Secunda Airport","city":"Secunda","country":"South Africa"},"SIS":{"name":"Sishen Airport","city":"Sishen","country":"South Africa"},"SZK":{"name":"Skukuza Airport","city":"Skukuza","country":"South Africa"},"LTA":{"name":"Tzaneen Airport","city":"Tzaneen","country":"South Africa"},"ULD":{"name":"Prince Mangosuthu Buthelezi Airport","city":"Ulundi","country":"South Africa"},"UTN":{"name":"Pierre Van Ryneveld Airport","city":"Upington","country":"South Africa"},"UTT":{"name":"K. D. Matanzima Airport","city":"Umtata","country":"South Africa"},"VRU":{"name":"Vryburg Airport","city":"Vryburg","country":"South Africa"},"VIR":{"name":"Virginia Airport","city":"Durban","country":"South Africa"},"VRE":{"name":"Vredendal Airport","city":"Vredendal","country":"South Africa"},"PRY":{"name":"Wonderboom Airport","city":"Pretoria","country":"South Africa"},"WKF":{"name":"Waterkloof Air Force Base","city":"Waterkloof","country":"South Africa"},"FRW":{"name":"Francistown Airport","city":"Francistown","country":"Botswana"},"JWA":{"name":"Jwaneng Airport","city":"Jwaneng","country":"Botswana"},"BBK":{"name":"Kasane Airport","city":"Kasane","country":"Botswana"},"MUB":{"name":"Maun Airport","city":"Maun","country":"Botswana"},"GBE":{"name":"Sir Seretse Khama International Airport","city":"Gaberone","country":"Botswana"},"PKW":{"name":"Selebi Phikwe Airport","city":"Selebi-phikwe","country":"Botswana"},"BZV":{"name":"Maya-Maya Airport","city":"Brazzaville","country":"Congo (Brazzaville)"},"FTX":{"name":"Owando Airport","city":"Owando","country":"Congo (Kinshasa)"},"OUE":{"name":"Ouesso Airport","city":"Ouesso","country":"Congo (Kinshasa)"},"PNR":{"name":"Pointe Noire Airport","city":"Pointe-noire","country":"Congo (Brazzaville)"},"MTS":{"name":"Matsapha Airport","city":"Manzini","country":"Swaziland"},"BGF":{"name":"Bangui M'Poko International Airport","city":"Bangui","country":"Central African Republic"},"BBT":{"name":"Berbérati Airport","city":"Berberati","country":"Central African Republic"},"BSG":{"name":"Bata Airport","city":"Bata","country":"Equatorial Guinea"},"SSG":{"name":"Malabo Airport","city":"Malabo","country":"Equatorial Guinea"},"ASI":{"name":"RAF Ascension Island","city":"Wide Awake","country":"Saint Helena"},"MRU":{"name":"Sir Seewoosagur Ramgoolam International Airport","city":"Plaisance","country":"Mauritius"},"RRG":{"name":"Sir Charles Gaetan Duval Airport","city":"Rodriguez Island","country":"Mauritius"},"NKW":{"name":"Diego Garcia Naval Support Facility","city":"Diego Garcia Island","country":"British Indian Ocean Territory"},"TKC":{"name":"Tiko Airport","city":"Tiko","country":"Cameroon"},"DLA":{"name":"Douala International Airport","city":"Douala","country":"Cameroon"},"MVR":{"name":"Salak Airport","city":"Maroua","country":"Cameroon"},"FOM":{"name":"Foumban Nkounja Airport","city":"Foumban","country":"Cameroon"},"NGE":{"name":"N'Gaoundéré Airport","city":"N'gaoundere","country":"Cameroon"},"GOU":{"name":"Garoua International Airport","city":"Garoua","country":"Cameroon"},"BFX":{"name":"Bafoussam Airport","city":"Bafoussam","country":"Cameroon"},"BPC":{"name":"Bamenda Airport","city":"Bamenda","country":"Cameroon"},"YAO":{"name":"Yaoundé Airport","city":"Yaounde","country":"Cameroon"},"CGJ":{"name":"Kasompe Airport","city":"Kasompe","country":"Zambia"},"LVI":{"name":"Livingstone Airport","city":"Livingstone","country":"Zambia"},"LUN":{"name":"Kenneth Kaunda International Airport Lusaka","city":"Lusaka","country":"Zambia"},"MFU":{"name":"Mfuwe Airport","city":"Mfuwe","country":"Zambia"},"MNR":{"name":"Mongu Airport","city":"Mongu","country":"Zambia"},"NLA":{"name":"Simon Mwansa Kapwepwe International Airport","city":"Ndola","country":"Zambia"},"KIW":{"name":"Southdowns Airport","city":"Southdowns","country":"Zambia"},"HAH":{"name":"Prince Said Ibrahim International Airport","city":"Moroni","country":"Comoros"},"NWA":{"name":"Mohéli Bandar Es Eslam Airport","city":"Moheli","country":"Comoros"},"AJN":{"name":"Ouani Airport","city":"Anjouan","country":"Comoros"},"DZA":{"name":"Dzaoudzi Pamandzi International Airport","city":"Dzaoudzi","country":"Mayotte"},"RUN":{"name":"Roland Garros Airport","city":"St.-denis","country":"Reunion"},"ZSE":{"name":"Pierrefonds Airport","city":"St.-pierre","country":"Reunion"},"TNR":{"name":"Ivato Airport","city":"Antananarivo","country":"Madagascar"},"ZVA":{"name":"Miandrivazo Airport","city":"Miandrivazo","country":"Madagascar"},"SMS":{"name":"Sainte Marie Airport","city":"Sainte Marie","country":"Madagascar"},"TMM":{"name":"Toamasina Airport","city":"Toamasina","country":"Madagascar"},"MOQ":{"name":"Morondava Airport","city":"Morondava","country":"Madagascar"},"DIE":{"name":"Arrachart Airport","city":"Antsiranana","country":"Madagascar"},"WMR":{"name":"Mananara Nord Airport","city":"Mananara","country":"Madagascar"},"ZWA":{"name":"Andapa Airport","city":"Andapa","country":"Madagascar"},"AMB":{"name":"Ambilobe Airport","city":"Ambilobe","country":"Madagascar"},"ANM":{"name":"Antsirabato Airport","city":"Antalaha","country":"Madagascar"},"HVA":{"name":"Analalava Airport","city":"Analalava","country":"Madagascar"},"MJN":{"name":"Amborovy Airport","city":"Mahajanga","country":"Madagascar"},"NOS":{"name":"Fascene Airport","city":"Nosy-be","country":"Madagascar"},"BPY":{"name":"Besalampy Airport","city":"Besalampy","country":"Madagascar"},"WMN":{"name":"Maroantsetra Airport","city":"Maroantsetra","country":"Madagascar"},"SVB":{"name":"Sambava Airport","city":"Sambava","country":"Madagascar"},"VOH":{"name":"Vohimarina Airport","city":"Vohemar","country":"Madagascar"},"WAI":{"name":"Ambalabe Airport","city":"Antsohihy","country":"Madagascar"},"IVA":{"name":"Ampampamena Airport","city":"Ampampamena","country":"Madagascar"},"FTU":{"name":"Tôlanaro Airport","city":"Tolagnaro","country":"Madagascar"},"WFI":{"name":"Fianarantsoa Airport","city":"Fianarantsoa","country":"Madagascar"},"RVA":{"name":"Farafangana Airport","city":"Farafangana","country":"Madagascar"},"WVK":{"name":"Manakara Airport","city":"Manakara","country":"Madagascar"},"MNJ":{"name":"Mananjary Airport","city":"Mananjary","country":"Madagascar"},"MXM":{"name":"Morombe Airport","city":"Morombe","country":"Madagascar"},"TLE":{"name":"Toliara Airport","city":"Toliara","country":"Madagascar"},"SSY":{"name":"Mbanza Congo Airport","city":"M'banza-congo","country":"Angola"},"BUG":{"name":"Benguela Airport","city":"Benguela","country":"Angola"},"CAB":{"name":"Cabinda Airport","city":"Cabinda","country":"Angola"},"NOV":{"name":"Nova Lisboa Airport","city":"Huambo","country":"Angola"},"SVP":{"name":"Kuito Airport","city":"Kuito","country":"Angola"},"LAD":{"name":"Quatro de Fevereiro Airport","city":"Luanda","country":"Angola"},"MEG":{"name":"Malanje Airport","city":"Malanje","country":"Angola"},"SPP":{"name":"Menongue Airport","city":"Menongue","country":"Angola"},"GXG":{"name":"Negage Airport","city":"Negage","country":"Angola"},"PBN":{"name":"Porto Amboim Airport","city":"Porto Amboim","country":"Angola"},"VHC":{"name":"Saurimo Airport","city":"Saurimo","country":"Angola"},"SZA":{"name":"Soyo Airport","city":"Soyo","country":"Angola"},"SDD":{"name":"Lubango Airport","city":"Lubango","country":"Angola"},"LUO":{"name":"Luena Airport","city":"Luena","country":"Angola"},"UGO":{"name":"Uige Airport","city":"Uige","country":"Angola"},"XGN":{"name":"Xangongo Airport","city":"Xangongo","country":"Angola"},"OYE":{"name":"Oyem Airport","city":"Oyem","country":"Gabon"},"OKN":{"name":"Okondja Airport","city":"Okondja","country":"Gabon"},"LBQ":{"name":"Lambarene Airport","city":"Lambarene","country":"Gabon"},"BMM":{"name":"Bitam Airport","city":"Bitam","country":"Gabon"},"POG":{"name":"Port Gentil Airport","city":"Port Gentil","country":"Gabon"},"OMB":{"name":"Omboue Hopital Airport","city":"Omboue Hospial","country":"Gabon"},"MKU":{"name":"Makokou Airport","city":"Makokou","country":"Gabon"},"LBV":{"name":"Libreville Leon M'ba International Airport","city":"Libreville","country":"Gabon"},"MVB":{"name":"M'Vengue El Hadj Omar Bongo Ondimba International Airport","city":"Franceville","country":"Gabon"},"PCP":{"name":"Principe Airport","city":"Principe","country":"Sao Tome and Principe"},"TMS":{"name":"São Tomé International Airport","city":"Sao Tome","country":"Sao Tome and Principe"},"BEW":{"name":"Beira Airport","city":"Beira","country":"Mozambique"},"INH":{"name":"Inhambane Airport","city":"Inhambane","country":"Mozambique"},"VXC":{"name":"Lichinga Airport","city":"Lichinga","country":"Mozambique"},"LFB":{"name":"Lumbo Airport","city":"Lumbo","country":"Mozambique"},"MPM":{"name":"Maputo Airport","city":"Maputo","country":"Mozambique"},"MUD":{"name":"Mueda Airport","city":"Mueda","country":"Mozambique"},"MZB":{"name":"Mocímboa da Praia Airport","city":"Mocimboa Da Praia","country":"Mozambique"},"MNC":{"name":"Nacala Airport","city":"Nacala","country":"Mozambique"},"APL":{"name":"Nampula Airport","city":"Nampula","country":"Mozambique"},"POL":{"name":"Pemba Airport","city":"Pemba","country":"Mozambique"},"UEL":{"name":"Quelimane Airport","city":"Quelimane","country":"Mozambique"},"TET":{"name":"Chingozi Airport","city":"Tete","country":"Mozambique"},"VNX":{"name":"Vilankulo Airport","city":"Vilankulu","country":"Mozambique"},"DES":{"name":"Desroches Airport","city":"Desroches","country":"Seychelles"},"SEZ":{"name":"Seychelles International Airport","city":"Mahe","country":"Seychelles"},"PRI":{"name":"Praslin Airport","city":"Praslin","country":"Seychelles"},"AEH":{"name":"Abeche Airport","city":"Abeche","country":"Chad"},"MQQ":{"name":"Moundou Airport","city":"Moundou","country":"Chad"},"NDJ":{"name":"N'Djamena International Airport","city":"N'djamena","country":"Chad"},"FYT":{"name":"Faya Largeau Airport","city":"Faya-largeau","country":"Chad"},"BUQ":{"name":"Joshua Mqabuko Nkomo International Airport","city":"Bulawayo","country":"Zimbabwe"},"BFO":{"name":"Buffalo Range Airport","city":"Chiredzi","country":"Zimbabwe"},"VFA":{"name":"Victoria Falls International Airport","city":"Victoria Falls","country":"Zimbabwe"},"HRE":{"name":"Robert Gabriel Mugabe International Airport","city":"Harare","country":"Zimbabwe"},"KAB":{"name":"Kariba International Airport","city":"Kariba","country":"Zimbabwe"},"UTA":{"name":"Mutare Airport","city":"Mutare","country":"Zimbabwe"},"MVZ":{"name":"Masvingo International Airport","city":"Masvingo","country":"Zimbabwe"},"GWE":{"name":"Thornhill Air Base","city":"Gwert","country":"Zimbabwe"},"HWN":{"name":"Hwange National Park Airport","city":"Hwange National Park","country":"Zimbabwe"},"BLZ":{"name":"Chileka International Airport","city":"Blantyre","country":"Malawi"},"KGJ":{"name":"Karonga Airport","city":"Karonga","country":"Malawi"},"KBQ":{"name":"Kasungu Airport","city":"Kasungu","country":"Malawi"},"LLW":{"name":"Lilongwe International Airport","city":"Lilongwe","country":"Malawi"},"ZZU":{"name":"Mzuzu Airport","city":"Mzuzu","country":"Malawi"},"MSU":{"name":"Moshoeshoe I International Airport","city":"Maseru","country":"Lesotho"},"FIH":{"name":"Ndjili International Airport","city":"Kinshasa","country":"Congo (Kinshasa)"},"NLO":{"name":"Ndolo Airport","city":"Kinshasa","country":"Congo (Kinshasa)"},"MNB":{"name":"Muanda Airport","city":"Muanda","country":"Congo (Kinshasa)"},"FDU":{"name":"Bandundu Airport","city":"Bandoundu","country":"Congo (Kinshasa)"},"KKW":{"name":"Kikwit Airport","city":"Kikwit","country":"Congo (Kinshasa)"},"MDK":{"name":"Mbandaka Airport","city":"Mbandaka","country":"Congo (Kinshasa)"},"BDT":{"name":"Gbadolite Airport","city":"Gbadolite","country":"Congo (Kinshasa)"},"GMA":{"name":"Gemena Airport","city":"Gemena","country":"Congo (Kinshasa)"},"KLI":{"name":"Kotakoli Airport","city":"Kotakoli","country":"Congo (Kinshasa)"},"LIQ":{"name":"Lisala Airport","city":"Lisala","country":"Congo (Kinshasa)"},"FKI":{"name":"Bangoka International Airport","city":"Kisangani","country":"Congo (Kinshasa)"},"IRP":{"name":"Matari Airport","city":"Isiro","country":"Congo (Kinshasa)"},"BUX":{"name":"Bunia Airport","city":"Bunia","country":"Congo (Kinshasa)"},"BZU":{"name":"Buta Zega Airport","city":"Buta Zega","country":"Congo (Kinshasa)"},"BKY":{"name":"Bukavu Kavumu Airport","city":"Bukavu/kavumu","country":"Congo (Kinshasa)"},"GOM":{"name":"Goma International Airport","city":"Goma","country":"Congo (Kinshasa)"},"KND":{"name":"Kindu Airport","city":"Kindu","country":"Congo (Kinshasa)"},"FBM":{"name":"Lubumbashi International Airport","city":"Lubumashi","country":"Congo (Kinshasa)"},"KWZ":{"name":"Kolwezi Airport","city":"Kolwezi","country":"Congo (Kinshasa)"},"FMI":{"name":"Kalemie Airport","city":"Kalemie","country":"Congo (Kinshasa)"},"KMN":{"name":"Kamina Base Airport","city":"Kamina Base","country":"Congo (Kinshasa)"},"KGA":{"name":"Kananga Airport","city":"Kananga","country":"Congo (Kinshasa)"},"MJM":{"name":"Mbuji Mayi Airport","city":"Mbuji-mayi","country":"Congo (Kinshasa)"},"BKO":{"name":"Modibo Keita International Airport","city":"Bamako","country":"Mali"},"GAQ":{"name":"Gao Airport","city":"Gao","country":"Mali"},"KYS":{"name":"Kayes Dag Dag Airport","city":"Kayes","country":"Mali"},"MZI":{"name":"Mopti Airport","city":"Mopti","country":"Mali"},"TOM":{"name":"Timbuktu Airport","city":"Tombouctou","country":"Mali"},"BJL":{"name":"Banjul International Airport","city":"Banjul","country":"Gambia"},"FUE":{"name":"Fuerteventura Airport","city":"Fuerteventura","country":"Spain"},"VDE":{"name":"Hierro Airport","city":"Hierro","country":"Spain"},"SPC":{"name":"La Palma Airport","city":"Santa Cruz De La Palma","country":"Spain"},"LPA":{"name":"Gran Canaria Airport","city":"Gran Canaria","country":"Spain"},"ACE":{"name":"Lanzarote Airport","city":"Arrecife","country":"Spain"},"TFS":{"name":"Tenerife South Airport","city":"Tenerife","country":"Spain"},"TFN":{"name":"Tenerife Norte Airport","city":"Tenerife","country":"Spain"},"MLN":{"name":"Melilla Airport","city":"Melilla","country":"Spain"},"FNA":{"name":"Lungi International Airport","city":"Freetown","country":"Sierra Leone"},"MLW":{"name":"Spriggs Payne Airport","city":"Monrovia","country":"Liberia"},"ROB":{"name":"Roberts International Airport","city":"Monrovia","country":"Liberia"},"AGA":{"name":"Al Massira Airport","city":"Agadir","country":"Morocco"},"TTA":{"name":"Tan Tan Airport","city":"Tan Tan","country":"Morocco"},"FEZ":{"name":"Saïss Airport","city":"Fes","country":"Morocco"},"ERH":{"name":"Moulay Ali Cherif Airport","city":"Er-rachidia","country":"Morocco"},"MEK":{"name":"Bassatine Airport","city":"Meknes","country":"Morocco"},"OUD":{"name":"Angads Airport","city":"Oujda","country":"Morocco"},"GMD":{"name":"Ben Slimane Airport","city":"Ben Slimane","country":"Morocco"},"RBA":{"name":"Rabat-Salé Airport","city":"Rabat","country":"Morocco"},"CMN":{"name":"Mohammed V International Airport","city":"Casablanca","country":"Morocco"},"RAK":{"name":"Menara Airport","city":"Marrakech","country":"Morocco"},"NNA":{"name":"Kenitra Airport","city":"Kentira","country":"Morocco"},"OZZ":{"name":"Ouarzazate Airport","city":"Ouarzazate","country":"Morocco"},"AHU":{"name":"Cherif Al Idrissi Airport","city":"Al Hociema","country":"Morocco"},"TTU":{"name":"Saniat R'mel Airport","city":"Tetouan","country":"Morocco"},"TNG":{"name":"Ibn Batouta Airport","city":"Tanger","country":"Morocco"},"ZIG":{"name":"Ziguinchor Airport","city":"Ziguinchor","country":"Senegal"},"CSK":{"name":"Cap Skirring Airport","city":"Cap Skiring","country":"Senegal"},"KLC":{"name":"Kaolack Airport","city":"Kaolack","country":"Senegal"},"DKR":{"name":"Léopold Sédar Senghor International Airport","city":"Dakar","country":"Senegal"},"XLS":{"name":"Saint Louis Airport","city":"St. Louis","country":"Senegal"},"BXE":{"name":"Bakel Airport","city":"Bakel","country":"Senegal"},"KGG":{"name":"Kédougou Airport","city":"Kedougou","country":"Senegal"},"TUD":{"name":"Tambacounda Airport","city":"Tambacounda","country":"Senegal"},"AEO":{"name":"Aioun el Atrouss Airport","city":"Aioun El Atrouss","country":"Mauritania"},"TIY":{"name":"Tidjikja Airport","city":"Tidjikja","country":"Mauritania"},"KFA":{"name":"Kiffa Airport","city":"Kiffa","country":"Mauritania"},"EMN":{"name":"Néma Airport","city":"Nema","country":"Mauritania"},"KED":{"name":"Kaédi Airport","city":"Kaedi","country":"Mauritania"},"NKC":{"name":"Nouakchott–Oumtounsy International Airport","city":"Nouakschott","country":"Mauritania"},"SEY":{"name":"Sélibaby Airport","city":"Selibabi","country":"Mauritania"},"ATR":{"name":"Atar International Airport","city":"Atar","country":"Mauritania"},"NDB":{"name":"Nouadhibou International Airport","city":"Nouadhibou","country":"Mauritania"},"FIG":{"name":"Fria Airport","city":"Fira","country":"Guinea"},"FAA":{"name":"Faranah Airport","city":"Faranah","country":"Guinea"},"LEK":{"name":"Tata Airport","city":"Labe","country":"Guinea"},"SID":{"name":"Amílcar Cabral International Airport","city":"Amilcar Cabral","country":"Cape Verde"},"BVC":{"name":"Rabil Airport","city":"Boa Vista","country":"Cape Verde"},"MMO":{"name":"Maio Airport","city":"Maio","country":"Cape Verde"},"SNE":{"name":"Preguiça Airport","city":"Sao Nocolau Island","country":"Cape Verde"},"VXE":{"name":"São Pedro Airport","city":"Sao Vicente Island","country":"Cape Verde"},"ADD":{"name":"Addis Ababa Bole International Airport","city":"Addis Ababa","country":"Ethiopia"},"AMH":{"name":"Arba Minch Airport","city":"Arba Minch","country":"Ethiopia"},"AXU":{"name":"Axum Airport","city":"Axum","country":"Ethiopia"},"BJR":{"name":"Bahir Dar Airport","city":"Bahar Dar","country":"Ethiopia"},"DIR":{"name":"Aba Tenna Dejazmach Yilma International Airport","city":"Dire Dawa","country":"Ethiopia"},"GMB":{"name":"Gambella Airport","city":"Gambella","country":"Ethiopia"},"GDQ":{"name":"Gonder Airport","city":"Gondar","country":"Ethiopia"},"JIM":{"name":"Jimma Airport","city":"Jimma","country":"Ethiopia"},"LLI":{"name":"Lalibella Airport","city":"Lalibella","country":"Ethiopia"},"MQX":{"name":"Mekele Airport","city":"Makale","country":"Ethiopia"},"ASO":{"name":"Asosa Airport","city":"Asosa","country":"Ethiopia"},"BJM":{"name":"Bujumbura International Airport","city":"Bujumbura","country":"Burundi"},"HGA":{"name":"Egal International Airport","city":"Hargeisa","country":"Somalia"},"BBO":{"name":"Berbera Airport","city":"Berbera","country":"Somalia"},"KMU":{"name":"Kisimayu Airport","city":"Kismayu","country":"Somalia"},"ALY":{"name":"El Nouzha Airport","city":"Alexandria","country":"Egypt"},"ABS":{"name":"Abu Simbel Airport","city":"Abu Simbel","country":"Egypt"},"CAI":{"name":"Cairo International Airport","city":"Cairo","country":"Egypt"},"CWE":{"name":"Cairo West Airport","city":"Cairo","country":"Egypt"},"HRG":{"name":"Hurghada International Airport","city":"Hurghada","country":"Egypt"},"EGH":{"name":"El Gora Airport","city":"El Gorah","country":"Egypt"},"LXR":{"name":"Luxor International Airport","city":"Luxor","country":"Egypt"},"MUH":{"name":"Mersa Matruh Airport","city":"Mersa-matruh","country":"Egypt"},"PSD":{"name":"Port Said Airport","city":"Port Said","country":"Egypt"},"SKV":{"name":"St Catherine International Airport","city":"St. Catherine","country":"Egypt"},"ASW":{"name":"Aswan International Airport","city":"Aswan","country":"Egypt"},"ELT":{"name":"El Tor Airport","city":"El-tor","country":"Egypt"},"EDL":{"name":"Eldoret International Airport","city":"Eldoret","country":"Kenya"},"GGM":{"name":"Kakamega Airport","city":"Kakamega","country":"Kenya"},"KIS":{"name":"Kisumu Airport","city":"Kisumu","country":"Kenya"},"KTL":{"name":"Kitale Airport","city":"Kitale","country":"Kenya"},"LOK":{"name":"Lodwar Airport","city":"Lodwar","country":"Kenya"},"LAU":{"name":"Manda Airstrip","city":"Lamu","country":"Kenya"},"MBA":{"name":"Mombasa Moi International Airport","city":"Mombasa","country":"Kenya"},"WIL":{"name":"Nairobi Wilson Airport","city":"Nairobi","country":"Kenya"},"WJR":{"name":"Wajir Airport","city":"Wajir","country":"Kenya"},"GHT":{"name":"Ghat Airport","city":"Ghat","country":"Libya"},"AKF":{"name":"Kufra Airport","city":"Kufra","country":"Libya"},"BEN":{"name":"Benina International Airport","city":"Benghazi","country":"Libya"},"SEB":{"name":"Sabha Airport","city":"Sebha","country":"Libya"},"TIP":{"name":"Tripoli International Airport","city":"Tripoli","country":"Libya"},"LMQ":{"name":"Marsa Brega Airport","city":"Marsa Brega","country":"Libya"},"HUQ":{"name":"Hon Airport","city":"Hon","country":"Libya"},"LTD":{"name":"Ghadames East Airport","city":"Ghadames","country":"Libya"},"GYI":{"name":"Gisenyi Airport","city":"Gisenyi","country":"Rwanda"},"KGL":{"name":"Kigali International Airport","city":"Kigali","country":"Rwanda"},"KME":{"name":"Kamembe Airport","city":"Kamembe","country":"Rwanda"},"DOG":{"name":"Dongola Airport","city":"Dongola","country":"Sudan"},"RSS":{"name":"Damazin Airport","city":"Damazin","country":"Sudan"},"ELF":{"name":"El Fasher Airport","city":"El Fasher","country":"Sudan"},"KSL":{"name":"Kassala Airport","city":"Kassala","country":"Sudan"},"KDX":{"name":"Kadugli Airport","city":"Kadugli","country":"Sudan"},"EBD":{"name":"El Obeid Airport","city":"El Obeid","country":"Sudan"},"JUB":{"name":"Juba International Airport","city":"Juba","country":"South Sudan"},"MAK":{"name":"Malakal Airport","city":"Malakal","country":"Sudan"},"KRT":{"name":"Khartoum International Airport","city":"Khartoum","country":"Sudan"},"ARK":{"name":"Arusha Airport","city":"Arusha","country":"Tanzania"},"DAR":{"name":"Julius Nyerere International Airport","city":"Dar Es Salaam","country":"Tanzania"},"DOD":{"name":"Dodoma Airport","city":"Dodoma","country":"Tanzania"},"IRI":{"name":"Iringa Airport","city":"Iringa","country":"Tanzania"},"JRO":{"name":"Kilimanjaro International Airport","city":"Kilimanjaro","country":"Tanzania"},"LKY":{"name":"Lake Manyara Airport","city":"Lake Manyara","country":"Tanzania"},"MYW":{"name":"Mtwara Airport","city":"Mtwara","country":"Tanzania"},"MWZ":{"name":"Mwanza Airport","city":"Mwanza","country":"Tanzania"},"PMA":{"name":"Pemba Airport","city":"Pemba","country":"Tanzania"},"TGT":{"name":"Tanga Airport","city":"Tanga","country":"Tanzania"},"ZNZ":{"name":"Abeid Amani Karume International Airport","city":"Zanzibar","country":"Tanzania"},"EBB":{"name":"Entebbe International Airport","city":"Entebbe","country":"Uganda"},"SRT":{"name":"Soroti Airport","city":"Soroti","country":"Uganda"},"TIA":{"name":"Tirana International Airport Mother Teresa","city":"Tirana","country":"Albania"},"BOJ":{"name":"Burgas Airport","city":"Bourgas","country":"Bulgaria"},"GOZ":{"name":"Gorna Oryahovitsa Airport","city":"Gorna Orechovica","country":"Bulgaria"},"PDV":{"name":"Plovdiv International Airport","city":"Plovdiv","country":"Bulgaria"},"SOF":{"name":"Sofia Airport","city":"Sofia","country":"Bulgaria"},"SZR":{"name":"Stara Zagora Airport","city":"Stara Zagora","country":"Bulgaria"},"VAR":{"name":"Varna Airport","city":"Varna","country":"Bulgaria"},"LCA":{"name":"Larnaca International Airport","city":"Larnaca","country":"Cyprus"},"PFO":{"name":"Paphos International Airport","city":"Paphos","country":"Cyprus"},"AKT":{"name":"RAF Akrotiri","city":"Akrotiri","country":"Cyprus"},"DBV":{"name":"Dubrovnik Airport","city":"Dubrovnik","country":"Croatia"},"OSI":{"name":"Osijek Airport","city":"Osijek","country":"Croatia"},"PUY":{"name":"Pula Airport","city":"Pula","country":"Croatia"},"RJK":{"name":"Rijeka Airport","city":"Rijeka","country":"Croatia"},"SPU":{"name":"Split Airport","city":"Split","country":"Croatia"},"ZAG":{"name":"Zagreb Airport","city":"Zagreb","country":"Croatia"},"ZAD":{"name":"Zadar Airport","city":"Zadar","country":"Croatia"},"ABC":{"name":"Albacete-Los Llanos Airport","city":"Albacete","country":"Spain"},"ALC":{"name":"Alicante International Airport","city":"Alicante","country":"Spain"},"LEI":{"name":"Almería International Airport","city":"Almeria","country":"Spain"},"OVD":{"name":"Asturias Airport","city":"Aviles","country":"Spain"},"ODB":{"name":"Córdoba Airport","city":"Cordoba","country":"Spain"},"BIO":{"name":"Bilbao Airport","city":"Bilbao","country":"Spain"},"BCN":{"name":"Barcelona International Airport","city":"Barcelona","country":"Spain"},"BJZ":{"name":"Badajoz Airport","city":"Badajoz","country":"Spain"},"LCG":{"name":"A Coruña Airport","city":"La Coruna","country":"Spain"},"GRO":{"name":"Girona Airport","city":"Gerona","country":"Spain"},"GRX":{"name":"Federico Garcia Lorca Airport","city":"Granada","country":"Spain"},"IBZ":{"name":"Ibiza Airport","city":"Ibiza","country":"Spain"},"XRY":{"name":"Jerez Airport","city":"Jerez","country":"Spain"},"MJV":{"name":"San Javier Airport","city":"Murcia","country":"Spain"},"MAD":{"name":"Adolfo Suárez Madrid–Barajas Airport","city":"Madrid","country":"Spain"},"AGP":{"name":"Málaga Airport","city":"Malaga","country":"Spain"},"MAH":{"name":"Menorca Airport","city":"Menorca","country":"Spain"},"OZP":{"name":"Moron Air Base","city":"Sevilla","country":"Spain"},"PNA":{"name":"Pamplona Airport","city":"Pamplona","country":"Spain"},"REU":{"name":"Reus Air Base","city":"Reus","country":"Spain"},"ROZ":{"name":"Rota Naval Station Airport","city":"Rota","country":"Spain"},"SLM":{"name":"Salamanca Airport","city":"Salamanca","country":"Spain"},"EAS":{"name":"San Sebastian Airport","city":"San Sebastian","country":"Spain"},"SCQ":{"name":"Santiago de Compostela Airport","city":"Santiago","country":"Spain"},"LEU":{"name":"Pirineus - la Seu d'Urgel Airport","city":"Seo De Urgel","country":"Spain"},"TOJ":{"name":"Torrejón Airport","city":"Madrid","country":"Spain"},"VLC":{"name":"Valencia Airport","city":"Valencia","country":"Spain"},"VLL":{"name":"Valladolid Airport","city":"Valladolid","country":"Spain"},"VIT":{"name":"Vitoria/Foronda Airport","city":"Vitoria","country":"Spain"},"VGO":{"name":"Vigo Airport","city":"Vigo","country":"Spain"},"SDR":{"name":"Santander Airport","city":"Santander","country":"Spain"},"ZAZ":{"name":"Zaragoza Air Base","city":"Zaragoza","country":"Spain"},"SVQ":{"name":"Sevilla Airport","city":"Sevilla","country":"Spain"},"CQF":{"name":"Calais-Dunkerque Airport","city":"Calais","country":"France"},"BYF":{"name":"Albert-Bray Airport","city":"Albert","country":"France"},"LTQ":{"name":"Le Touquet-Côte d'Opale Airport","city":"Le Tourquet","country":"France"},"XVS":{"name":"Valenciennes-Denain Airport","city":"Valenciennes","country":"France"},"AGF":{"name":"Agen-La Garenne Airport","city":"Agen","country":"France"},"BOD":{"name":"Bordeaux-Mérignac Airport","city":"Bordeaux","country":"France"},"EGC":{"name":"Bergerac-Roumanière Airport","city":"Bergerac","country":"France"},"CNG":{"name":"Cognac-Châteaubernard (BA 709) Air Base","city":"Cognac","country":"France"},"PIS":{"name":"Poitiers-Biard Airport","city":"Poitiers","country":"France"},"MCU":{"name":"Montluçon-Guéret Airport","city":"Montlucon-gueret","country":"France"},"LIG":{"name":"Limoges Airport","city":"Limoges","country":"France"},"NIT":{"name":"Niort-Souché Airport","city":"Niort","country":"France"},"TLS":{"name":"Toulouse-Blagnac Airport","city":"Toulouse","country":"France"},"PUF":{"name":"Pau Pyrénées Airport","city":"Pau","country":"France"},"LDE":{"name":"Tarbes-Lourdes-Pyrénées Airport","city":"Tarbes","country":"France"},"ANG":{"name":"Angoulême-Brie-Champniers Airport","city":"Angouleme","country":"France"},"BVE":{"name":"Brive Souillac Airport","city":"Brive","country":"France"},"PGX":{"name":"Périgueux-Bassillac Airport","city":"Perigueux","country":"France"},"BIQ":{"name":"Biarritz-Anglet-Bayonne Airport","city":"Biarritz-bayonne","country":"France"},"ZAO":{"name":"Cahors-Lalbenque Airport","city":"Cahors","country":"France"},"LBI":{"name":"Albi-Le Séquestre Airport","city":"Albi","country":"France"},"DCM":{"name":"Castres-Mazamet Airport","city":"Castres","country":"France"},"RDZ":{"name":"Rodez-Marcillac Airport","city":"Rodez","country":"France"},"RYN":{"name":"Royan-Médis Airport","city":"Royan","country":"France"},"XMW":{"name":"Montauban Airport","city":"Montauban","country":"France"},"RCO":{"name":"Rochefort-Saint-Agnant (BA 721) Airport","city":"Rochefort","country":"France"},"CMR":{"name":"Colmar-Houssen Airport","city":"Colmar","country":"France"},"DLE":{"name":"Dole-Tavaux Airport","city":"Dole","country":"France"},"OBS":{"name":"Aubenas-Ardèche Méridional Airport","city":"Aubenas-vals-lanas","country":"France"},"LPY":{"name":"Le Puy-Loudes Airport","city":"Le Puy","country":"France"},"ETZ":{"name":"Metz-Nancy-Lorraine Airport","city":"Metz","country":"France"},"BIA":{"name":"Bastia-Poretta Airport","city":"Bastia","country":"France"},"CLY":{"name":"Calvi-Sainte-Catherine Airport","city":"Calvi","country":"France"},"FSC":{"name":"Figari Sud-Corse Airport","city":"Figari","country":"France"},"AJA":{"name":"Ajaccio-Napoléon Bonaparte Airport","city":"Ajaccio","country":"France"},"PRP":{"name":"Propriano Airport","city":"Propriano","country":"France"},"SOZ":{"name":"Solenzara (BA 126) Air Base","city":"Solenzara","country":"France"},"AUF":{"name":"Auxerre-Branches Airport","city":"Auxerre","country":"France"},"CMF":{"name":"Chambéry-Savoie Airport","city":"Chambery","country":"France"},"CFE":{"name":"Clermont-Ferrand Auvergne Airport","city":"Clermont-Ferrand","country":"France"},"BOU":{"name":"Bourges Airport","city":"Bourges","country":"France"},"QNJ":{"name":"Annemasse Airport","city":"Annemasse","country":"France"},"LYS":{"name":"Lyon Saint-Exupéry Airport","city":"Lyon","country":"France"},"SYT":{"name":"Saint-Yan Airport","city":"St.-yan","country":"France"},"RNE":{"name":"Roanne-Renaison Airport","city":"Roanne","country":"France"},"NCY":{"name":"Annecy-Haute-Savoie-Mont Blanc Airport","city":"Annecy","country":"France"},"GNB":{"name":"Grenoble-Isère Airport","city":"Grenoble","country":"France"},"VAF":{"name":"Valence-Chabeuil Airport","city":"Valence","country":"France"},"VHY":{"name":"Vichy-Charmeil Airport","city":"Vichy","country":"France"},"AUR":{"name":"Aurillac Airport","city":"Aurillac","country":"France"},"CHR":{"name":"Châteauroux-Déols \"\"Marcel Dassault\"\" Airport","city":"Chateauroux","country":"France"},"LYN":{"name":"Lyon-Bron Airport","city":"Lyon","country":"France"},"CEQ":{"name":"Cannes-Mandelieu Airport","city":"Cannes","country":"France"},"EBU":{"name":"Saint-Étienne-Bouthéon Airport","city":"St-Etienne","country":"France"},"CCF":{"name":"Carcassonne Airport","city":"Carcassonne","country":"France"},"MRS":{"name":"Marseille Provence Airport","city":"Marseille","country":"France"},"NCE":{"name":"Nice-Côte d'Azur Airport","city":"Nice","country":"France"},"XOG":{"name":"Orange-Caritat (BA 115) Air Base","city":"Orange","country":"France"},"PGF":{"name":"Perpignan-Rivesaltes (Llabanère) Airport","city":"Perpignan","country":"France"},"CTT":{"name":"Le Castellet Airport","city":"Le Castellet","country":"France"},"MPL":{"name":"Montpellier-Méditerranée Airport","city":"Montpellier","country":"France"},"BZR":{"name":"Béziers-Vias Airport","city":"Beziers","country":"France"},"AVN":{"name":"Avignon-Caumont Airport","city":"Avignon","country":"France"},"MEN":{"name":"Mende-Brenoux Airfield","city":"Mende","country":"France"},"BVA":{"name":"Paris Beauvais Tillé Airport","city":"Beauvais","country":"France"},"EVX":{"name":"Évreux-Fauville (BA 105) Air Base","city":"Evreux","country":"France"},"LEH":{"name":"Le Havre Octeville Airport","city":"Le Havre","country":"France"},"XAB":{"name":"Abbeville","city":"Abbeville","country":"France"},"ORE":{"name":"Orléans-Bricy (BA 123) Air Base","city":"Orleans","country":"France"},"XCR":{"name":"Châlons-Vatry Airport","city":"Chalons","country":"France"},"URO":{"name":"Rouen Airport","city":"Rouen","country":"France"},"TUF":{"name":"Tours-Val-de-Loire Airport","city":"Tours","country":"France"},"CET":{"name":"Cholet Le Pontreau Airport","city":"Cholet","country":"France"},"LVA":{"name":"Laval-Entrammes Airport","city":"Laval","country":"France"},"LBG":{"name":"Paris-Le Bourget Airport","city":"Paris","country":"France"},"CSF":{"name":"Creil Air Base","city":"Creil","country":"France"},"CDG":{"name":"Charles de Gaulle International Airport","city":"Paris","country":"France"},"TNF":{"name":"Toussus-le-Noble Airport","city":"Toussous-le-noble","country":"France"},"ORY":{"name":"Paris-Orly Airport","city":"Paris","country":"France"},"POX":{"name":"Pontoise - Cormeilles-en-Vexin Airport","city":"Pontoise","country":"France"},"VIY":{"name":"Villacoublay-Vélizy (BA 107) Air Base","city":"Villacoublay","country":"France"},"NVS":{"name":"Nevers-Fourchambault Airport","city":"Nevers","country":"France"},"XME":{"name":"Maubeuge-Élesmes Airport","city":"Maubeuge","country":"France"},"LIL":{"name":"Lille-Lesquin Airport","city":"Lille","country":"France"},"HZB":{"name":"Merville-Calonne Airport","city":"Merville","country":"France"},"XCZ":{"name":"Charleville-Mézières Airport","city":"Charleville","country":"France"},"BES":{"name":"Brest Bretagne Airport","city":"Brest","country":"France"},"CER":{"name":"Cherbourg-Maupertus Airport","city":"Cherbourg","country":"France"},"DNR":{"name":"Dinard-Pleurtuit-Saint-Malo Airport","city":"Dinard","country":"France"},"LBY":{"name":"La Baule-Escoublac Airport","city":"La Baule","country":"France"},"GFR":{"name":"Granville Airport","city":"Granville","country":"France"},"DOL":{"name":"Deauville-Saint-Gatien Airport","city":"Deauville","country":"France"},"LRT":{"name":"Lorient South Brittany (Bretagne Sud) Airport","city":"Lorient","country":"France"},"EDM":{"name":"La Roche-sur-Yon Airport","city":"La Roche-sur-yon","country":"France"},"LDV":{"name":"Landivisiau Air Base","city":"Landivisiau","country":"France"},"CFR":{"name":"Caen-Carpiquet Airport","city":"Caen","country":"France"},"LME":{"name":"Le Mans-Arnage Airport","city":"Le Mans","country":"France"},"RNS":{"name":"Rennes-Saint-Jacques Airport","city":"Rennes","country":"France"},"LAI":{"name":"Lannion-Côte de Granit Airport","city":"Lannion","country":"France"},"UIP":{"name":"Quimper-Cornouaille Airport","city":"Quimper","country":"France"},"NTE":{"name":"Nantes Atlantique Airport","city":"Nantes","country":"France"},"SBK":{"name":"Saint-Brieuc-Armor Airport","city":"St.-brieuc Armor","country":"France"},"MXN":{"name":"Morlaix-Ploujean Airport","city":"Morlaix","country":"France"},"VNE":{"name":"Vannes-Meucon Airport","city":"Vannes","country":"France"},"SNR":{"name":"Saint-Nazaire-Montoir Airport","city":"St.-nazaire","country":"France"},"BSL":{"name":"EuroAirport Basel-Mulhouse-Freiburg Airport","city":"Mulhouse","country":"France"},"DIJ":{"name":"Dijon-Bourgogne Airport","city":"Dijon","country":"France"},"MZM":{"name":"Metz-Frescaty (BA 128) Air Base","city":"Metz","country":"France"},"EPL":{"name":"Épinal-Mirecourt Airport","city":"Epinal","country":"France"},"ENC":{"name":"Nancy-Essey Airport","city":"Nancy","country":"France"},"RHE":{"name":"Reims-Champagne (BA 112) Air Base","city":"Reims","country":"France"},"SXB":{"name":"Strasbourg Airport","city":"Strasbourg","country":"France"},"TLN":{"name":"Toulon-Hyères Airport","city":"Hyeres","country":"France"},"FNI":{"name":"Nîmes-Arles-Camargue Airport","city":"Nimes","country":"France"},"MQC":{"name":"Miquelon Airport","city":"Miquelon","country":"Saint Pierre and Miquelon"},"FSP":{"name":"St Pierre Airport","city":"St.-pierre","country":"Saint Pierre and Miquelon"},"PYR":{"name":"Andravida Air Base","city":"Andravida","country":"Greece"},"AGQ":{"name":"Agrinion Air Base","city":"Agrinion","country":"Greece"},"AXD":{"name":"Dimokritos Airport","city":"Alexandroupolis","country":"Greece"},"VOL":{"name":"Nea Anchialos Airport","city":"Nea Anghialos","country":"Greece"},"JKH":{"name":"Chios Island National Airport","city":"Chios","country":"Greece"},"IOA":{"name":"Ioannina Airport","city":"Ioannina","country":"Greece"},"HER":{"name":"Heraklion International Nikos Kazantzakis Airport","city":"Heraklion","country":"Greece"},"KSO":{"name":"Kastoria National Airport","city":"Kastoria","country":"Greece"},"KIT":{"name":"Kithira Airport","city":"Kithira","country":"Greece"},"EFL":{"name":"Kefallinia Airport","city":"Keffallinia","country":"Greece"},"KLX":{"name":"Kalamata Airport","city":"Kalamata","country":"Greece"},"KGS":{"name":"Kos Airport","city":"Kos","country":"Greece"},"AOK":{"name":"Karpathos Airport","city":"Karpathos","country":"Greece"},"CFU":{"name":"Ioannis Kapodistrias International Airport","city":"Kerkyra/corfu","country":"Greece"},"KSJ":{"name":"Kasos Airport","city":"Kasos","country":"Greece"},"KVA":{"name":"Alexander the Great International Airport","city":"Kavala","country":"Greece"},"KZI":{"name":"Filippos Airport","city":"Kozani","country":"Greece"},"LRS":{"name":"Leros Airport","city":"Leros","country":"Greece"},"LXS":{"name":"Limnos Airport","city":"Limnos","country":"Greece"},"LRA":{"name":"Larisa Airport","city":"Larissa","country":"Greece"},"JMK":{"name":"Mikonos Airport","city":"Mykonos","country":"Greece"},"MJT":{"name":"Mytilene International Airport","city":"Mytilini","country":"Greece"},"PVK":{"name":"Aktion National Airport","city":"Preveza","country":"Greece"},"RHO":{"name":"Diagoras Airport","city":"Rhodos","country":"Greece"},"GPA":{"name":"Araxos Airport","city":"Patras","country":"Greece"},"CHQ":{"name":"Chania International Airport","city":"Chania","country":"Greece"},"JSI":{"name":"Skiathos Island National Airport","city":"Skiathos","country":"Greece"},"SMI":{"name":"Samos Airport","city":"Samos","country":"Greece"},"SPJ":{"name":"Sparti Airport","city":"Sparti","country":"Greece"},"JTR":{"name":"Santorini Airport","city":"Thira","country":"Greece"},"JSH":{"name":"Sitia Airport","city":"Sitia","country":"Greece"},"SKU":{"name":"Skiros Airport","city":"Skiros","country":"Greece"},"SKG":{"name":"Thessaloniki Macedonia International Airport","city":"Thessaloniki","country":"Greece"},"ZTH":{"name":"Zakynthos International Airport \"\"Dionysios Solomos\"\"","city":"Zakynthos","country":"Greece"},"BUD":{"name":"Budapest Liszt Ferenc International Airport","city":"Budapest","country":"Hungary"},"DEB":{"name":"Debrecen International Airport","city":"Debrecen","country":"Hungary"},"CRV":{"name":"Crotone Airport","city":"Crotone","country":"Italy"},"BRI":{"name":"Bari Karol Wojtyła Airport","city":"Bari","country":"Italy"},"FOG":{"name":"Foggia \"\"Gino Lisa\"\" Airport","city":"Foggia","country":"Italy"},"TAR":{"name":"Taranto-Grottaglie \"\"Marcello Arlotta\"\" Airport","city":"Grottaglie","country":"Italy"},"LCC":{"name":"Lecce Galatina Air Base","city":"Lecce","country":"Italy"},"PSR":{"name":"Pescara International Airport","city":"Pescara","country":"Italy"},"BDS":{"name":"Brindisi – Salento Airport","city":"Brindisi","country":"Italy"},"SUF":{"name":"Lamezia Terme Airport","city":"Lamezia","country":"Italy"},"CTA":{"name":"Catania-Fontanarossa Airport","city":"Catania","country":"Italy"},"LMP":{"name":"Lampedusa Airport","city":"Lampedusa","country":"Italy"},"PNL":{"name":"Pantelleria Airport","city":"Pantelleria","country":"Italy"},"PMO":{"name":"Falcone–Borsellino Airport","city":"Palermo","country":"Italy"},"REG":{"name":"Reggio Calabria Airport","city":"Reggio Calabria","country":"Italy"},"TPS":{"name":"Vincenzo Florio Airport Trapani-Birgi","city":"Trapani","country":"Italy"},"NSY":{"name":"Sigonella Navy Air Base","city":"Sigonella","country":"Italy"},"AHO":{"name":"Alghero-Fertilia Airport","city":"Alghero","country":"Italy"},"DCI":{"name":"Decimomannu Air Base","city":"Decimomannu","country":"Italy"},"CAG":{"name":"Cagliari Elmas Airport","city":"Cagliari","country":"Italy"},"OLB":{"name":"Olbia Costa Smeralda Airport","city":"Olbia","country":"Italy"},"TTB":{"name":"Tortolì Airport","city":"Tortoli","country":"Italy"},"MXP":{"name":"Malpensa International Airport","city":"Milano","country":"Italy"},"BGY":{"name":"Il Caravaggio International Airport","city":"Bergamo","country":"Italy"},"TRN":{"name":"Turin Airport","city":"Torino","country":"Italy"},"ALL":{"name":"Villanova D'Albenga International Airport","city":"Albenga","country":"Italy"},"GOA":{"name":"Genoa Cristoforo Colombo Airport","city":"Genoa","country":"Italy"},"LIN":{"name":"Milano Linate Airport","city":"Milan","country":"Italy"},"PMF":{"name":"Parma Airport","city":"Parma","country":"Italy"},"CUF":{"name":"Cuneo International Airport","city":"Cuneo","country":"Italy"},"AVB":{"name":"Aviano Air Base","city":"Aviano","country":"Italy"},"BZO":{"name":"Bolzano Airport","city":"Bolzano","country":"Italy"},"BLQ":{"name":"Bologna Guglielmo Marconi Airport","city":"Bologna","country":"Italy"},"TSF":{"name":"Treviso-Sant'Angelo Airport","city":"Treviso","country":"Italy"},"FRL":{"name":"Forlì Airport","city":"Forli","country":"Italy"},"VBS":{"name":"Brescia Airport","city":"Brescia","country":"Italy"},"TRS":{"name":"Trieste–Friuli Venezia Giulia Airport","city":"Ronchi De Legionari","country":"Italy"},"RMI":{"name":"Federico Fellini International Airport","city":"Rimini","country":"Italy"},"VIC":{"name":"Vicenza Airport","city":"Vicenza","country":"Italy"},"QPA":{"name":"Padova Airport","city":"Padova","country":"Italy"},"VRN":{"name":"Verona Villafranca Airport","city":"Villafranca","country":"Italy"},"VCE":{"name":"Venice Marco Polo Airport","city":"Venice","country":"Italy"},"SAY":{"name":"Siena-Ampugnano Airport","city":"Siena","country":"Italy"},"CIA":{"name":"Ciampino–G. B. Pastine International Airport","city":"Rome","country":"Italy"},"FCO":{"name":"Leonardo da Vinci–Fiumicino Airport","city":"Rome","country":"Italy"},"EBA":{"name":"Marina Di Campo Airport","city":"Marina Di Campo","country":"Italy"},"QLT":{"name":"Latina Air Base","city":"Latina","country":"Italy"},"NAP":{"name":"Naples International Airport","city":"Naples","country":"Italy"},"PSA":{"name":"Pisa International Airport","city":"Pisa","country":"Italy"},"FLR":{"name":"Peretola Airport","city":"Florence","country":"Italy"},"GRS":{"name":"Grosseto Air Base","city":"Grosseto","country":"Italy"},"PEG":{"name":"Perugia San Francesco d'Assisi – Umbria International Airport","city":"Perugia","country":"Italy"},"LJU":{"name":"Ljubljana Jože Pučnik Airport","city":"Ljubljana","country":"Slovenia"},"MBX":{"name":"Maribor Airport","city":"Maribor","country":"Slovenia"},"POW":{"name":"Portoroz Airport","city":"Portoroz","country":"Slovenia"},"UHE":{"name":"Kunovice Airport","city":"Kunovice","country":"Czech Republic"},"KLV":{"name":"Karlovy Vary International Airport","city":"Karlovy Vary","country":"Czech Republic"},"OSR":{"name":"Ostrava Leos Janáček Airport","city":"Ostrava","country":"Czech Republic"},"PED":{"name":"Pardubice Airport","city":"Pardubice","country":"Czech Republic"},"PRV":{"name":"Přerov Air Base","city":"Prerov","country":"Czech Republic"},"PRG":{"name":"Václav Havel Airport Prague","city":"Prague","country":"Czech Republic"},"BRQ":{"name":"Brno-Tuřany Airport","city":"Brno","country":"Czech Republic"},"VOD":{"name":"Vodochody Airport","city":"Vodochody","country":"Czech Republic"},"TLV":{"name":"Ben Gurion International Airport","city":"Tel-aviv","country":"Israel"},"BEV":{"name":"Beersheba (Teyman) Airport","city":"Beer-sheba","country":"Israel"},"ETH":{"name":"Eilat Airport","city":"Elat","country":"Israel"},"EIY":{"name":"Ein Yahav Airfield","city":"Eyn-yahav","country":"Israel"},"HFA":{"name":"Haifa International Airport","city":"Haifa","country":"Israel"},"RPN":{"name":"Ben Ya'akov Airport","city":"Rosh Pina","country":"Israel"},"MTZ":{"name":"Bar Yehuda Airfield","city":"Metzada","country":"Israel"},"VTM":{"name":"Nevatim Air Base","city":"Nevatim","country":"Israel"},"VDA":{"name":"Ovda International Airport","city":"Ovda","country":"Israel"},"MIP":{"name":"Ramon Air Base","city":"Ramon","country":"Israel"},"SDV":{"name":"Sde Dov Airport","city":"Tel-aviv","country":"Israel"},"MLA":{"name":"Malta International Airport","city":"Malta","country":"Malta"},"GRZ":{"name":"Graz Airport","city":"Graz","country":"Austria"},"INN":{"name":"Innsbruck Airport","city":"Innsbruck","country":"Austria"},"LNZ":{"name":"Linz Hörsching Airport","city":"Linz","country":"Austria"},"SZG":{"name":"Salzburg Airport","city":"Salzburg","country":"Austria"},"VIE":{"name":"Vienna International Airport","city":"Vienna","country":"Austria"},"AVR":{"name":"Alverca Air Base","city":"Alverca","country":"Portugal"},"SMA":{"name":"Santa Maria Airport","city":"Santa Maria (island)","country":"Portugal"},"BGC":{"name":"Bragança Airport","city":"Braganca","country":"Portugal"},"BYJ":{"name":"Beja Airport / Airbase","city":"Beja (madeira)","country":"Portugal"},"BGZ":{"name":"Braga Municipal Aerodrome","city":"Braga","country":"Portugal"},"CAT":{"name":"Cascais Airport","city":"Cascais","country":"Portugal"},"FLW":{"name":"Flores Airport","city":"Flores","country":"Portugal"},"FAO":{"name":"Faro Airport","city":"Faro","country":"Portugal"},"GRW":{"name":"Graciosa Airport","city":"Graciosa Island","country":"Portugal"},"HOR":{"name":"Horta Airport","city":"Horta","country":"Portugal"},"TER":{"name":"Lajes Airport","city":"Lajes (terceira Island)","country":"Portugal"},"QLR":{"name":"Monte Real Air Base","city":"Monte Real","country":"Portugal"},"PDL":{"name":"João Paulo II Airport","city":"Ponta Delgada","country":"Portugal"},"PIX":{"name":"Pico Airport","city":"Pico","country":"Portugal"},"PRM":{"name":"Portimão Airport","city":"Portimao","country":"Portugal"},"OPO":{"name":"Francisco de Sá Carneiro Airport","city":"Porto","country":"Portugal"},"PXO":{"name":"Porto Santo Airport","city":"Porto Santo","country":"Portugal"},"LIS":{"name":"Humberto Delgado Airport (Lisbon Portela Airport)","city":"Lisbon","country":"Portugal"},"SJZ":{"name":"São Jorge Airport","city":"Sao Jorge Island","country":"Portugal"},"VRL":{"name":"Vila Real Airport","city":"Vila Real","country":"Portugal"},"VSE":{"name":"Aerodromo Goncalves Lobato (Viseu Airport)","city":"Viseu","country":"Portugal"},"OMO":{"name":"Mostar International Airport","city":"Mostar","country":"Bosnia and Herzegovina"},"SJJ":{"name":"Sarajevo International Airport","city":"Sarajevo","country":"Bosnia and Herzegovina"},"ARW":{"name":"Arad International Airport","city":"Arad","country":"Romania"},"BCM":{"name":"Bacău Airport","city":"Bacau","country":"Romania"},"BAY":{"name":"Tautii Magheraus Airport","city":"Baia Mare","country":"Romania"},"BBU":{"name":"Băneasa International Airport","city":"Bucharest","country":"Romania"},"CND":{"name":"Mihail Kogălniceanu International Airport","city":"Constanta","country":"Romania"},"CLJ":{"name":"Cluj-Napoca International Airport","city":"Cluj-napoca","country":"Romania"},"CSB":{"name":"Caransebeş Airport","city":"Caransebes","country":"Romania"},"CRA":{"name":"Craiova Airport","city":"Craiova","country":"Romania"},"IAS":{"name":"Iaşi Airport","city":"Iasi","country":"Romania"},"OMR":{"name":"Oradea International Airport","city":"Oradea","country":"Romania"},"OTP":{"name":"Henri Coandă International Airport","city":"Bucharest","country":"Romania"},"SBZ":{"name":"Sibiu International Airport","city":"Sibiu","country":"Romania"},"SUJ":{"name":"Satu Mare Airport","city":"Satu Mare","country":"Romania"},"SCV":{"name":"Suceava Stefan cel Mare Airport","city":"Suceava","country":"Romania"},"TCE":{"name":"Tulcea Airport","city":"Tulcea","country":"Romania"},"TGM":{"name":"Transilvania Târgu Mureş International Airport","city":"Tirgu Mures","country":"Romania"},"TSR":{"name":"Timişoara Traian Vuia Airport","city":"Timisoara","country":"Romania"},"GVA":{"name":"Geneva Cointrin International Airport","city":"Geneva","country":"Switzerland"},"SIR":{"name":"Sion Airport","city":"Sion","country":"Switzerland"},"EML":{"name":"Emmen Air Base","city":"Emmen","country":"Switzerland"},"LUG":{"name":"Lugano Airport","city":"Lugano","country":"Switzerland"},"BRN":{"name":"Bern Belp Airport","city":"Bern","country":"Switzerland"},"ZHI":{"name":"Grenchen Airport","city":"Grenchen","country":"Switzerland"},"ZRH":{"name":"Zürich Airport","city":"Zurich","country":"Switzerland"},"ACH":{"name":"St Gallen Altenrhein Airport","city":"Altenrhein","country":"Switzerland"},"SMV":{"name":"Samedan Airport","city":"Samedan","country":"Switzerland"},"ESB":{"name":"Esenboğa International Airport","city":"Ankara","country":"Turkey"},"ANK":{"name":"Etimesgut Air Base","city":"Ankara","country":"Turkey"},"ADA":{"name":"Adana Airport","city":"Adana","country":"Turkey"},"UAB":{"name":"İncirlik Air Base","city":"Adana","country":"Turkey"},"AFY":{"name":"Afyon Airport","city":"Afyon","country":"Turkey"},"AYT":{"name":"Antalya International Airport","city":"Antalya","country":"Turkey"},"GZT":{"name":"Gaziantep International Airport","city":"Gaziantep","country":"Turkey"},"KYA":{"name":"Konya Airport","city":"Konya","country":"Turkey"},"MZH":{"name":"Amasya Merzifon Airport","city":"Merzifon","country":"Turkey"},"VAS":{"name":"Sivas Nuri Demirağ Airport","city":"Sivas","country":"Turkey"},"MLX":{"name":"Malatya Erhaç Airport","city":"Malatya","country":"Turkey"},"ASR":{"name":"Kayseri Erkilet Airport","city":"Kayseri","country":"Turkey"},"TJK":{"name":"Tokat Airport","city":"Tokat","country":"Turkey"},"DNZ":{"name":"Çardak Airport","city":"Denizli","country":"Turkey"},"ISL":{"name":"Atatürk International Airport","city":"Istanbul","country":"Turkey"},"BZI":{"name":"Balıkesir Merkez Airport","city":"Balikesir","country":"Turkey"},"BDM":{"name":"Bandırma Airport","city":"Bandirma","country":"Turkey"},"ESK":{"name":"Eskişehir Air Base","city":"Eskisehir","country":"Turkey"},"ADB":{"name":"Adnan Menderes International Airport","city":"Izmir","country":"Turkey"},"IGL":{"name":"Çiğli Airport","city":"Izmir","country":"Turkey"},"KCO":{"name":"Cengiz Topel Airport","city":"Topel","country":"Turkey"},"DLM":{"name":"Dalaman International Airport","city":"Dalaman","country":"Turkey"},"BXN":{"name":"Imsık Airport","city":"Bodrum","country":"Turkey"},"EZS":{"name":"Elazığ Airport","city":"Elazig","country":"Turkey"},"DIY":{"name":"Diyarbakir Airport","city":"Diyabakir","country":"Turkey"},"ERC":{"name":"Erzincan Airport","city":"Erzincan","country":"Turkey"},"ERZ":{"name":"Erzurum International Airport","city":"Erzurum","country":"Turkey"},"TZX":{"name":"Trabzon International Airport","city":"Trabzon","country":"Turkey"},"VAN":{"name":"Van Ferit Melen Airport","city":"Van","country":"Turkey"},"BAL":{"name":"Batman Airport","city":"Batman","country":"Turkey"},"SXZ":{"name":"Siirt Airport","city":"Siirt","country":"Turkey"},"BZY":{"name":"Bălți International Airport","city":"Saltsy","country":"Moldova"},"KIV":{"name":"Chişinău International Airport","city":"Chisinau","country":"Moldova"},"OHD":{"name":"Ohrid St. Paul the Apostle Airport","city":"Ohrid","country":"Macedonia"},"SKP":{"name":"Skopje Alexander the Great Airport","city":"Skopje","country":"Macedonia"},"GIB":{"name":"Gibraltar Airport","city":"Gibraltar","country":"Gibraltar"},"BEG":{"name":"Belgrade Nikola Tesla Airport","city":"Belgrade","country":"Serbia"},"INI":{"name":"Nis Airport","city":"Nis","country":"Serbia"},"TGD":{"name":"Podgorica Airport","city":"Podgorica","country":"Montenegro"},"PRN":{"name":"Priština International Airport","city":"Pristina","country":"Serbia"},"TIV":{"name":"Tivat Airport","city":"Tivat","country":"Montenegro"},"BTS":{"name":"M. R. Štefánik Airport","city":"Bratislava","country":"Slovakia"},"KSC":{"name":"Košice Airport","city":"Kosice","country":"Slovakia"},"PZY":{"name":"Piešťany Airport","city":"Piestany","country":"Slovakia"},"SLD":{"name":"Sliač Airport","city":"Sliac","country":"Slovakia"},"TAT":{"name":"Poprad-Tatry Airport","city":"Poprad","country":"Slovakia"},"NCA":{"name":"North Caicos Airport","city":"North Caicos","country":"Turks and Caicos Islands"},"PLS":{"name":"Providenciales Airport","city":"Providenciales","country":"Turks and Caicos Islands"},"XSC":{"name":"South Caicos Airport","city":"South Caicos","country":"Turks and Caicos Islands"},"BRX":{"name":"Maria Montez International Airport","city":"Barahona","country":"Dominican Republic"},"CBJ":{"name":"Cabo Rojo Airport","city":"Cabo Rojo","country":"Dominican Republic"},"LRM":{"name":"Casa De Campo International Airport","city":"La Romana","country":"Dominican Republic"},"PUJ":{"name":"Punta Cana International Airport","city":"Punta Cana","country":"Dominican Republic"},"POP":{"name":"Gregorio Luperon International Airport","city":"Puerto Plata","country":"Dominican Republic"},"SDQ":{"name":"Las Américas International Airport","city":"Santo Domingo","country":"Dominican Republic"},"STI":{"name":"Cibao International Airport","city":"Santiago","country":"Dominican Republic"},"CBV":{"name":"Coban Airport","city":"Coban","country":"Guatemala"},"GUA":{"name":"La Aurora Airport","city":"Guatemala City","country":"Guatemala"},"RER":{"name":"Retalhuleu Airport","city":"Retalhuleu","country":"Guatemala"},"GSJ":{"name":"San José Airport","city":"San Jose","country":"Guatemala"},"LCE":{"name":"Goloson International Airport","city":"La Ceiba","country":"Honduras"},"SAP":{"name":"Ramón Villeda Morales International Airport","city":"San Pedro Sula","country":"Honduras"},"GJA":{"name":"La Laguna Airport","city":"Guanaja","country":"Honduras"},"RTB":{"name":"Juan Manuel Galvez International Airport","city":"Roatan","country":"Honduras"},"TEA":{"name":"Tela Airport","city":"Tela","country":"Honduras"},"TGU":{"name":"Toncontín International Airport","city":"Tegucigalpa","country":"Honduras"},"TJI":{"name":"Trujillo Airport","city":"Trujillo","country":"Honduras"},"OCJ":{"name":"Boscobel Aerodrome","city":"Ocho Rios","country":"Jamaica"},"KIN":{"name":"Norman Manley International Airport","city":"Kingston","country":"Jamaica"},"MBJ":{"name":"Sangster International Airport","city":"Montego Bay","country":"Jamaica"},"POT":{"name":"Ken Jones Airport","city":"Port Antonio","country":"Jamaica"},"KTP":{"name":"Tinson Pen Airport","city":"Kingston","country":"Jamaica"},"ACA":{"name":"General Juan N Alvarez International Airport","city":"Acapulco","country":"Mexico"},"NTR":{"name":"Del Norte International Airport","city":"Monterrey","country":"Mexico"},"AGU":{"name":"Jesús Terán Paredo International Airport","city":"Aguascalientes","country":"Mexico"},"HUX":{"name":"Bahías de Huatulco International Airport","city":"Huatulco","country":"Mexico"},"CVJ":{"name":"General Mariano Matamoros Airport","city":"Cuernavaca","country":"Mexico"},"ACN":{"name":"Ciudad Acuña New International Airport","city":"Ciudad Acuna","country":"Mexico"},"CME":{"name":"Ciudad del Carmen International Airport","city":"Ciudad Del Carmen","country":"Mexico"},"NCG":{"name":"Nuevo Casas Grandes Airport","city":"Nuevo Casas Grandes","country":"Mexico"},"CUL":{"name":"Bachigualato Federal International Airport","city":"Culiacan","country":"Mexico"},"CTM":{"name":"Chetumal International Airport","city":"Chetumal","country":"Mexico"},"CEN":{"name":"Ciudad Obregón International Airport","city":"Ciudad Obregon","country":"Mexico"},"CPE":{"name":"Ingeniero Alberto Acuña Ongay International Airport","city":"Campeche","country":"Mexico"},"CJS":{"name":"Abraham González International Airport","city":"Ciudad Juarez","country":"Mexico"},"CUU":{"name":"General Roberto Fierro Villalobos International Airport","city":"Chihuahua","country":"Mexico"},"CVM":{"name":"General Pedro Jose Mendez International Airport","city":"Ciudad Victoria","country":"Mexico"},"CZM":{"name":"Cozumel International Airport","city":"Cozumel","country":"Mexico"},"DGO":{"name":"General Guadalupe Victoria International Airport","city":"Durango","country":"Mexico"},"TPQ":{"name":"Amado Nervo National Airport","city":"Tepic","country":"Mexico"},"ESE":{"name":"Ensenada International Airport","city":"Ensenada","country":"Mexico"},"GDL":{"name":"Don Miguel Hidalgo Y Costilla International Airport","city":"Guadalajara","country":"Mexico"},"GYM":{"name":"General José María Yáñez International Airport","city":"Guaymas","country":"Mexico"},"TCN":{"name":"Tehuacan Airport","city":"Tehuacan","country":"Mexico"},"HMO":{"name":"General Ignacio P. Garcia International Airport","city":"Hermosillo","country":"Mexico"},"CLQ":{"name":"Licenciado Miguel de la Madrid Airport","city":"Colima","country":"Mexico"},"ISJ":{"name":"Isla Mujeres Airport","city":"Isla Mujeres","country":"Mexico"},"SLW":{"name":"Plan De Guadalupe International Airport","city":"Saltillo","country":"Mexico"},"IZT":{"name":"Ixtepec Airport","city":"Iztepec","country":"Mexico"},"LZC":{"name":"Lázaro Cárdenas Airport","city":"Lazard Cardenas","country":"Mexico"},"LMM":{"name":"Valle del Fuerte International Airport","city":"Los Mochis","country":"Mexico"},"BJX":{"name":"Del Bajío International Airport","city":"Del Bajio","country":"Mexico"},"LAP":{"name":"Manuel Márquez de León International Airport","city":"La Paz","country":"Mexico"},"LTO":{"name":"Loreto International Airport","city":"Loreto","country":"Mexico"},"MAM":{"name":"General Servando Canales International Airport","city":"Matamoros","country":"Mexico"},"MID":{"name":"Licenciado Manuel Crescencio Rejon Int Airport","city":"Merida","country":"Mexico"},"MXL":{"name":"General Rodolfo Sánchez Taboada International Airport","city":"Mexicali","country":"Mexico"},"MLM":{"name":"General Francisco J. Mujica International Airport","city":"Morelia","country":"Mexico"},"MTT":{"name":"Minatitlán/Coatzacoalcos National Airport","city":"Minatitlan","country":"Mexico"},"LOV":{"name":"Monclova International Airport","city":"Monclova","country":"Mexico"},"MEX":{"name":"Licenciado Benito Juarez International Airport","city":"Mexico City","country":"Mexico"},"MTY":{"name":"General Mariano Escobedo International Airport","city":"Monterrey","country":"Mexico"},"MZT":{"name":"General Rafael Buelna International Airport","city":"Mazatlan","country":"Mexico"},"NOG":{"name":"Nogales International Airport","city":"Nogales","country":"Mexico"},"NLD":{"name":"Quetzalcóatl International Airport","city":"Nuevo Laredo","country":"Mexico"},"OAX":{"name":"Xoxocotlán International Airport","city":"Oaxaca","country":"Mexico"},"PAZ":{"name":"El Tajín National Airport","city":"Poza Rico","country":"Mexico"},"PBC":{"name":"Hermanos Serdán International Airport","city":"Puebla","country":"Mexico"},"PPE":{"name":"Mar de Cortés International Airport","city":"Punta Penasco","country":"Mexico"},"PDS":{"name":"Piedras Negras International Airport","city":"Piedras Negras","country":"Mexico"},"UPN":{"name":"Licenciado y General Ignacio Lopez Rayon Airport","city":"Uruapan","country":"Mexico"},"PVR":{"name":"Licenciado Gustavo Díaz Ordaz International Airport","city":"Puerto Vallarta","country":"Mexico"},"PXM":{"name":"Puerto Escondido International Airport","city":"Puerto Escondido","country":"Mexico"},"QRO":{"name":"Querétaro Intercontinental Airport","city":"Queretaro","country":"Mexico"},"REX":{"name":"General Lucio Blanco International Airport","city":"Reynosa","country":"Mexico"},"SJD":{"name":"Los Cabos International Airport","city":"San Jose Del Cabo","country":"Mexico"},"SFH":{"name":"San Felipe International Airport","city":"San Filipe","country":"Mexico"},"SLP":{"name":"Ponciano Arriaga International Airport","city":"San Luis Potosi","country":"Mexico"},"TRC":{"name":"Francisco Sarabia International Airport","city":"Torreon","country":"Mexico"},"TGZ":{"name":"Angel Albino Corzo International Airport","city":"Tuxtla Gutierrez","country":"Mexico"},"TIJ":{"name":"General Abelardo L. Rodríguez International Airport","city":"Tijuana","country":"Mexico"},"TAM":{"name":"General Francisco Javier Mina International Airport","city":"Tampico","country":"Mexico"},"TSL":{"name":"Tamuin Airport","city":"Tamuin","country":"Mexico"},"TLC":{"name":"Licenciado Adolfo Lopez Mateos International Airport","city":"Toluca","country":"Mexico"},"TAP":{"name":"Tapachula International Airport","city":"Tapachula","country":"Mexico"},"CUN":{"name":"Cancún International Airport","city":"Cancun","country":"Mexico"},"VSA":{"name":"Carlos Rovirosa Pérez International Airport","city":"Villahermosa","country":"Mexico"},"VER":{"name":"General Heriberto Jara International Airport","city":"Vera Cruz","country":"Mexico"},"ZCL":{"name":"General Leobardo C. Ruiz International Airport","city":"Zacatecas","country":"Mexico"},"ZIH":{"name":"Ixtapa Zihuatanejo International Airport","city":"Zihuatanejo","country":"Mexico"},"ZMM":{"name":"Zamora Airport","city":"Zamora","country":"Mexico"},"ZLO":{"name":"Playa De Oro International Airport","city":"Manzanillo","country":"Mexico"},"BEF":{"name":"Bluefields Airport","city":"Bluefields","country":"Nicaragua"},"MGA":{"name":"Augusto C. Sandino (Managua) International Airport","city":"Managua","country":"Nicaragua"},"PUZ":{"name":"Puerto Cabezas Airport","city":"Puerto Cabezas","country":"Nicaragua"},"BOC":{"name":"Bocas Del Toro International Airport","city":"Bocas Del Toro","country":"Panama"},"CHX":{"name":"Cap Manuel Niño International Airport","city":"Changuinola","country":"Panama"},"DAV":{"name":"Enrique Malek International Airport","city":"David","country":"Panama"},"BLB":{"name":"Panama Pacific International Airport","city":"Howard","country":"Panama"},"PAC":{"name":"Marcos A. Gelabert International Airport","city":"Panama","country":"Panama"},"SYP":{"name":"Ruben Cantu Airport","city":"Santiago","country":"Panama"},"PTY":{"name":"Tocumen International Airport","city":"Panama City","country":"Panama"},"BAI":{"name":"Buenos Aires Airport","city":"Buenos Aires","country":"Costa Rica"},"OTR":{"name":"Coto 47 Airport","city":"Coto 47","country":"Costa Rica"},"JAP":{"name":"Chacarita Airport","city":"Chacarita","country":"Costa Rica"},"GLF":{"name":"Golfito Airport","city":"Golfito","country":"Costa Rica"},"GPL":{"name":"Guapiles Airport","city":"Guapiles","country":"Costa Rica"},"LIR":{"name":"Daniel Oduber Quiros International Airport","city":"Liberia","country":"Costa Rica"},"LSL":{"name":"Los Chiles Airport","city":"Los Chiles","country":"Costa Rica"},"LIO":{"name":"Limon International Airport","city":"Limon","country":"Costa Rica"},"NOB":{"name":"Nosara Airport","city":"Nosara Beach","country":"Costa Rica"},"SJO":{"name":"Juan Santamaria International Airport","city":"San Jose","country":"Costa Rica"},"PMZ":{"name":"Palmar Sur Airport","city":"Palmar Sur","country":"Costa Rica"},"XQP":{"name":"Quepos Managua Airport","city":"Quepos","country":"Costa Rica"},"TOO":{"name":"San Vito De Java Airport","city":"San Vito De Jaba","country":"Costa Rica"},"SAL":{"name":"Monseñor Óscar Arnulfo Romero International Airport","city":"San Salvador","country":"El Salvador"},"CYA":{"name":"Les Cayes Airport","city":"Cayes","country":"Haiti"},"CAP":{"name":"Cap Haitien International Airport","city":"Cap Haitien","country":"Haiti"},"JAK":{"name":"Jacmel Airport","city":"Jacmel","country":"Haiti"},"PAP":{"name":"Toussaint Louverture International Airport","city":"Port-au-prince","country":"Haiti"},"BCA":{"name":"Gustavo Rizo Airport","city":"Baracoa Playa","country":"Cuba"},"BYM":{"name":"Carlos Manuel de Cespedes Airport","city":"Bayamo","country":"Cuba"},"AVI":{"name":"Maximo Gomez Airport","city":"Ciego De Avila","country":"Cuba"},"CCC":{"name":"Jardines Del Rey Airport","city":"Cunagua","country":"Cuba"},"CFG":{"name":"Jaime Gonzalez Airport","city":"Cienfuegos","country":"Cuba"},"CYO":{"name":"Vilo Acuña International Airport","city":"Cayo Largo del Sur","country":"Cuba"},"CMW":{"name":"Ignacio Agramonte International Airport","city":"Camaguey","country":"Cuba"},"SCU":{"name":"Antonio Maceo International Airport","city":"Santiago De Cuba","country":"Cuba"},"NBW":{"name":"Leeward Point Field","city":"Guantanamo","country":"Cuba"},"GAO":{"name":"Mariana Grajales Airport","city":"Guantanamo","country":"Cuba"},"HAV":{"name":"José Martí International Airport","city":"Havana","country":"Cuba"},"HOG":{"name":"Frank Pais International Airport","city":"Holguin","country":"Cuba"},"LCL":{"name":"La Coloma Airport","city":"La Coloma","country":"Cuba"},"MOA":{"name":"Orestes Acosta Airport","city":"Moa","country":"Cuba"},"MZO":{"name":"Sierra Maestra Airport","city":"Manzanillo","country":"Cuba"},"GER":{"name":"Rafael Cabrera Airport","city":"Nueva Gerona","country":"Cuba"},"UPB":{"name":"Playa Baracoa Airport","city":"Baracoa Playa","country":"Cuba"},"QPD":{"name":"Pinar Del Rio Airport","city":"Pinar Del Rio Norte","country":"Cuba"},"SNU":{"name":"Abel Santamaria Airport","city":"Santa Clara","country":"Cuba"},"SZJ":{"name":"Siguanea Airport","city":"Siguanea","country":"Cuba"},"USS":{"name":"Sancti Spiritus Airport","city":"Sancti Spiritus","country":"Cuba"},"VRA":{"name":"Juan Gualberto Gomez International Airport","city":"Varadero","country":"Cuba"},"VTU":{"name":"Hermanos Ameijeiras Airport","city":"Las Tunas","country":"Cuba"},"CYB":{"name":"Gerrard Smith International Airport","city":"Cayman Brac","country":"Cayman Islands"},"GCM":{"name":"Owen Roberts International Airport","city":"Georgetown","country":"Cayman Islands"},"MAY":{"name":"Clarence A. Bain Airport","city":"Clarence Bain","country":"Bahamas"},"ASD":{"name":"Andros Town Airport","city":"Andros Town","country":"Bahamas"},"MHH":{"name":"Leonard M Thompson International Airport","city":"Marsh Harbor","country":"Bahamas"},"SAQ":{"name":"San Andros Airport","city":"San Andros","country":"Bahamas"},"AXP":{"name":"Spring Point Airport","city":"Spring Point","country":"Bahamas"},"TCB":{"name":"Treasure Cay Airport","city":"Treasure Cay","country":"Bahamas"},"CCZ":{"name":"Chub Cay Airport","city":"Chub Cay","country":"Bahamas"},"GHC":{"name":"Great Harbour Cay Airport","city":"Bullocks Harbour","country":"Bahamas"},"BIM":{"name":"South Bimini Airport","city":"Alice Town","country":"Bahamas"},"GGT":{"name":"Exuma International Airport","city":"Great Exuma","country":"Bahamas"},"ELH":{"name":"North Eleuthera Airport","city":"North Eleuthera","country":"Bahamas"},"GHB":{"name":"Governor's Harbour Airport","city":"Governor's Harbor","country":"Bahamas"},"NMC":{"name":"Normans Cay Airport","city":"Norman's Cay","country":"Bahamas"},"RSD":{"name":"Rock Sound Airport","city":"Rock Sound","country":"Bahamas"},"TYM":{"name":"Staniel Cay Airport","city":"Staniel Cay","country":"Bahamas"},"FPO":{"name":"Grand Bahama International Airport","city":"Freeport","country":"Bahamas"},"IGA":{"name":"Inagua Airport","city":"Matthew Town","country":"Bahamas"},"LGI":{"name":"Deadman's Cay Airport","city":"Dead Man's Cay","country":"Bahamas"},"SML":{"name":"Stella Maris Airport","city":"Stella Maris","country":"Bahamas"},"MYG":{"name":"Mayaguana Airport","city":"Mayaguana","country":"Bahamas"},"NAS":{"name":"Lynden Pindling International Airport","city":"Nassau","country":"Bahamas"},"DCT":{"name":"Duncan Town Airport","city":"Duncan Town","country":"Bahamas"},"RCY":{"name":"Rum Cay Airport","city":"Port Nelson","country":"Bahamas"},"ZSA":{"name":"San Salvador Airport","city":"Cockburn Town","country":"Bahamas"},"BZE":{"name":"Philip S. W. Goldson International Airport","city":"Belize City","country":"Belize"},"AIT":{"name":"Aitutaki Airport","city":"Aitutaki","country":"Cook Islands"},"RAR":{"name":"Rarotonga International Airport","city":"Avarua","country":"Cook Islands"},"NAN":{"name":"Nadi International Airport","city":"Nandi","country":"Fiji"},"SUV":{"name":"Nausori International Airport","city":"Nausori","country":"Fiji"},"TBU":{"name":"Fua'amotu International Airport","city":"Tongatapu","country":"Tonga"},"VAV":{"name":"Vava'u International Airport","city":"Vava'u","country":"Tonga"},"TRW":{"name":"Bonriki International Airport","city":"Tarawa","country":"Kiribati"},"TBF":{"name":"Tabiteuea North Airport","city":"Tabiteuea North","country":"Kiribati"},"WLS":{"name":"Hihifo Airport","city":"Wallis","country":"Wallis and Futuna"},"APW":{"name":"Faleolo International Airport","city":"Faleolo","country":"Samoa"},"PPG":{"name":"Pago Pago International Airport","city":"Pago Pago","country":"American Samoa"},"RUR":{"name":"Rurutu Airport","city":"Rurutu","country":"French Polynesia"},"TUB":{"name":"Tubuai Airport","city":"Tubuai","country":"French Polynesia"},"AAA":{"name":"Anaa Airport","city":"Anaa","country":"French Polynesia"},"FGU":{"name":"Fangatau Airport","city":"Fangatau","country":"French Polynesia"},"TIH":{"name":"Tikehau Airport","city":"Tikehau","country":"French Polynesia"},"REA":{"name":"Reao Airport","city":"Reao","country":"French Polynesia"},"FAV":{"name":"Fakarava Airport","city":"Fakarava","country":"French Polynesia"},"XMH":{"name":"Manihi Airport","city":"Manihi","country":"French Polynesia"},"GMR":{"name":"Totegegie Airport","city":"Totegegie","country":"French Polynesia"},"KKR":{"name":"Kaukura Airport","city":"Kaukura Atoll","country":"French Polynesia"},"MKP":{"name":"Makemo Airport","city":"Makemo","country":"French Polynesia"},"PKP":{"name":"Puka Puka Airport","city":"Puka Puka","country":"French Polynesia"},"TKP":{"name":"Takapoto Airport","city":"Takapoto","country":"French Polynesia"},"AXR":{"name":"Arutua Airport","city":"Arutua","country":"French Polynesia"},"MVT":{"name":"Mataiva Airport","city":"Mataiva","country":"French Polynesia"},"TKX":{"name":"Takaroa Airport","city":"Takaroa","country":"French Polynesia"},"NHV":{"name":"Nuku Hiva Airport","city":"Nuku Hiva","country":"French Polynesia"},"BOB":{"name":"Bora Bora Airport","city":"Bora Bora","country":"French Polynesia"},"RGI":{"name":"Rangiroa Airport","city":"Rangiroa","country":"French Polynesia"},"HUH":{"name":"Huahine-Fare Airport","city":"Huahine Island","country":"French Polynesia"},"MOZ":{"name":"Moorea Airport","city":"Moorea","country":"French Polynesia"},"HOI":{"name":"Hao Airport","city":"Hao Island","country":"French Polynesia"},"MAU":{"name":"Maupiti Airport","city":"Maupiti","country":"French Polynesia"},"RFP":{"name":"Raiatea Airport","city":"Raiatea Island","country":"French Polynesia"},"VLI":{"name":"Bauerfield International Airport","city":"Port-vila","country":"Vanuatu"},"KNQ":{"name":"Koné Airport","city":"Kone","country":"New Caledonia"},"KOC":{"name":"Koumac Airport","city":"Koumac","country":"New Caledonia"},"LIF":{"name":"Lifou Airport","city":"Lifou","country":"New Caledonia"},"GEA":{"name":"Nouméa Magenta Airport","city":"Noumea","country":"New Caledonia"},"MEE":{"name":"Maré Airport","city":"Mare","country":"New Caledonia"},"TOU":{"name":"Touho Airport","city":"Touho","country":"New Caledonia"},"UVE":{"name":"Ouvéa Airport","city":"Ouvea","country":"New Caledonia"},"NOU":{"name":"La Tontouta International Airport","city":"Noumea","country":"New Caledonia"},"AKL":{"name":"Auckland International Airport","city":"Auckland","country":"New Zealand"},"TUO":{"name":"Taupo Airport","city":"Taupo","country":"New Zealand"},"AMZ":{"name":"Ardmore Airport","city":"Ardmore","country":"New Zealand"},"CHC":{"name":"Christchurch International Airport","city":"Christchurch","country":"New Zealand"},"CHT":{"name":"Chatham Islands-Tuuta Airport","city":"Chatham Island","country":"New Zealand"},"DUD":{"name":"Dunedin Airport","city":"Dunedin","country":"New Zealand"},"GIS":{"name":"Gisborne Airport","city":"Gisborne","country":"New Zealand"},"GTN":{"name":"Glentanner Airport","city":"Glentanner","country":"New Zealand"},"HKK":{"name":"Hokitika Airfield","city":"Hokitika","country":"New Zealand"},"HLZ":{"name":"Hamilton International Airport","city":"Hamilton","country":"New Zealand"},"KKE":{"name":"Kerikeri Airport","city":"Kerikeri","country":"New Zealand"},"KAT":{"name":"Kaitaia Airport","city":"Kaitaia","country":"New Zealand"},"ALR":{"name":"Alexandra Airport","city":"Alexandra","country":"New Zealand"},"MON":{"name":"Mount Cook Airport","city":"Mount Cook","country":"New Zealand"},"TEU":{"name":"Manapouri Airport","city":"Manapouri","country":"New Zealand"},"MRO":{"name":"Hood Airport","city":"Masterton","country":"New Zealand"},"NPL":{"name":"New Plymouth Airport","city":"New Plymouth","country":"New Zealand"},"NSN":{"name":"Nelson Airport","city":"Nelson","country":"New Zealand"},"IVC":{"name":"Invercargill Airport","city":"Invercargill","country":"New Zealand"},"OHA":{"name":"RNZAF Base Ohakea","city":"Ohakea","country":"New Zealand"},"OAM":{"name":"Oamaru Airport","city":"Oamaru","country":"New Zealand"},"PMR":{"name":"Palmerston North Airport","city":"Palmerston North","country":"New Zealand"},"PPQ":{"name":"Paraparaumu Airport","city":"Paraparaumu","country":"New Zealand"},"ZQN":{"name":"Queenstown International Airport","city":"Queenstown International","country":"New Zealand"},"ROT":{"name":"Rotorua Regional Airport","city":"Rotorua","country":"New Zealand"},"TRG":{"name":"Tauranga Airport","city":"Tauranga","country":"New Zealand"},"TIU":{"name":"Timaru Airport","city":"Timaru","country":"New Zealand"},"TWZ":{"name":"Pukaki Airport","city":"Pukaki","country":"New Zealand"},"BHE":{"name":"Woodbourne Airport","city":"Woodbourne","country":"New Zealand"},"WKA":{"name":"Wanaka Airport","city":"Wanaka","country":"New Zealand"},"WHK":{"name":"Whakatane Airport","city":"Whakatane","country":"New Zealand"},"WLG":{"name":"Wellington International Airport","city":"Wellington","country":"New Zealand"},"WIR":{"name":"Wairoa Airport","city":"Wairoa","country":"New Zealand"},"WRE":{"name":"Whangarei Airport","city":"Whangarei","country":"New Zealand"},"WSZ":{"name":"Westport Airport","city":"Westport","country":"New Zealand"},"WAG":{"name":"Wanganui Airport","city":"Wanganui","country":"New Zealand"},"HEA":{"name":"Herat Airport","city":"Herat","country":"Afghanistan"},"JAA":{"name":"Jalalabad Airport","city":"Jalalabad","country":"Afghanistan"},"KBL":{"name":"Hamid Karzai International Airport","city":"Kabul","country":"Afghanistan"},"KDH":{"name":"Kandahar Airport","city":"Kandahar","country":"Afghanistan"},"MMZ":{"name":"Maimana Airport","city":"Maimama","country":"Afghanistan"},"MZR":{"name":"Mazar I Sharif Airport","city":"Mazar-i-sharif","country":"Afghanistan"},"OAH":{"name":"Shindand Airport","city":"Shindand","country":"Afghanistan"},"UND":{"name":"Konduz Airport","city":"Kunduz","country":"Afghanistan"},"BAH":{"name":"Bahrain International Airport","city":"Bahrain","country":"Bahrain"},"AHB":{"name":"Abha Regional Airport","city":"Abha","country":"Saudi Arabia"},"HOF":{"name":"Al Ahsa Airport","city":"Al-ahsa","country":"Saudi Arabia"},"ABT":{"name":"Al Baha Airport","city":"El-baha","country":"Saudi Arabia"},"BHH":{"name":"Bisha Airport","city":"Bisha","country":"Saudi Arabia"},"DMM":{"name":"King Fahd International Airport","city":"Dammam","country":"Saudi Arabia"},"DHA":{"name":"King Abdulaziz Air Base","city":"Dhahran","country":"Saudi Arabia"},"GIZ":{"name":"Jizan Regional Airport","city":"Gizan","country":"Saudi Arabia"},"ELQ":{"name":"Gassim Airport","city":"Gassim","country":"Saudi Arabia"},"URY":{"name":"Gurayat Domestic Airport","city":"Guriat","country":"Saudi Arabia"},"HAS":{"name":"Ha'il Airport","city":"Hail","country":"Saudi Arabia"},"QJB":{"name":"Jubail Airport","city":"Jubail","country":"Saudi Arabia"},"JED":{"name":"King Abdulaziz International Airport","city":"Jeddah","country":"Saudi Arabia"},"KMC":{"name":"King Khaled Military City Airport","city":"King Khalid Mil.city","country":"Saudi Arabia"},"MED":{"name":"Prince Mohammad Bin Abdulaziz Airport","city":"Madinah","country":"Saudi Arabia"},"EAM":{"name":"Nejran Airport","city":"Nejran","country":"Saudi Arabia"},"AQI":{"name":"Al Qaisumah/Hafr Al Batin Airport","city":"Hafr Al-batin","country":"Saudi Arabia"},"RAH":{"name":"Rafha Domestic Airport","city":"Rafha","country":"Saudi Arabia"},"RUH":{"name":"King Khaled International Airport","city":"Riyadh","country":"Saudi Arabia"},"RAE":{"name":"Arar Domestic Airport","city":"Arar","country":"Saudi Arabia"},"SHW":{"name":"Sharurah Airport","city":"Sharurah","country":"Saudi Arabia"},"SLF":{"name":"Sulayel Airport","city":"Sulayel","country":"Saudi Arabia"},"TUU":{"name":"Tabuk Airport","city":"Tabuk","country":"Saudi Arabia"},"TIF":{"name":"Ta’if Regional Airport","city":"Taif","country":"Saudi Arabia"},"TUI":{"name":"Turaif Domestic Airport","city":"Turaif","country":"Saudi Arabia"},"EJH":{"name":"Al Wajh Domestic Airport","city":"Wejh","country":"Saudi Arabia"},"YNB":{"name":"Prince Abdulmohsin Bin Abdulaziz Airport","city":"Yenbo","country":"Saudi Arabia"},"ABD":{"name":"Abadan Airport","city":"Abadan","country":"Iran"},"DEF":{"name":"Dezful Airport","city":"Dezful","country":"Iran"},"AKW":{"name":"Aghajari Airport","city":"Aghajari","country":"Iran"},"GCH":{"name":"Gachsaran Airport","city":"Gachsaran","country":"Iran"},"OMI":{"name":"Omidiyeh Airport","city":"Omidyeh","country":"Iran"},"MRX":{"name":"Mahshahr Airport","city":"Bandar Mahshahr","country":"Iran"},"AWZ":{"name":"Ahwaz Airport","city":"Ahwaz","country":"Iran"},"AEU":{"name":"Abu Musa Island Airport","city":"Abumusa I.","country":"Iran"},"BUZ":{"name":"Bushehr Airport","city":"Bushehr","country":"Iran"},"KIH":{"name":"Kish International Airport","city":"Kish Island","country":"Iran"},"BDH":{"name":"Bandar Lengeh Airport","city":"Bandar Lengeh","country":"Iran"},"KHK":{"name":"Khark Island Airport","city":"Khark Island","country":"Iran"},"SXI":{"name":"Sirri Island Airport","city":"Siri Island","country":"Iran"},"LVP":{"name":"Lavan Island Airport","city":"Lavan Island","country":"Iran"},"KSH":{"name":"Shahid Ashrafi Esfahani Airport","city":"Bakhtaran","country":"Iran"},"SDG":{"name":"Sanandaj Airport","city":"Sanandaj","country":"Iran"},"IFH":{"name":"Hesa Airport","city":"Daran","country":"Iran"},"KKS":{"name":"Kashan Airport","city":"Kashan","country":"Iran"},"IFN":{"name":"Esfahan Shahid Beheshti International Airport","city":"Esfahan","country":"Iran"},"RAS":{"name":"Sardar-e-Jangal Airport","city":"Rasht","country":"Iran"},"AJK":{"name":"Arak Airport","city":"Arak","country":"Iran"},"THR":{"name":"Mehrabad International Airport","city":"Teheran","country":"Iran"},"GZW":{"name":"Qazvin Airport","city":"Ghazvin","country":"Iran"},"BND":{"name":"Bandar Abbas International Airport","city":"Bandar Abbas","country":"Iran"},"JYR":{"name":"Jiroft Airport","city":"Jiroft","country":"Iran"},"KER":{"name":"Kerman Airport","city":"Kerman","country":"Iran"},"HDR":{"name":"Havadarya Airport","city":"Bandar Abbas","country":"Iran"},"SYJ":{"name":"Sirjan Airport","city":"Sirjan","country":"Iran"},"XBJ":{"name":"Birjand Airport","city":"Birjand","country":"Iran"},"CKT":{"name":"Sarakhs Airport","city":"Sarakhs","country":"Iran"},"RUD":{"name":"Shahroud Airport","city":"Emam Shahr","country":"Iran"},"TCX":{"name":"Tabas Airport","city":"Tabas","country":"Iran"},"KLM":{"name":"Kalaleh Airport","city":"Kalaleh","country":"Iran"},"RZR":{"name":"Ramsar Airport","city":"Ramsar","country":"Iran"},"FAZ":{"name":"Fasa Airport","city":"Fasa","country":"Iran"},"JAR":{"name":"Jahrom Airport","city":"Jahrom","country":"Iran"},"LFM":{"name":"Lamerd Airport","city":"Lamerd","country":"Iran"},"SYZ":{"name":"Shiraz Shahid Dastghaib International Airport","city":"Shiraz","country":"Iran"},"KHY":{"name":"Khoy Airport","city":"Khoy","country":"Iran"},"TBZ":{"name":"Tabriz International Airport","city":"Tabriz","country":"Iran"},"JWN":{"name":"Zanjan Airport","city":"Zanjan","country":"Iran"},"AZD":{"name":"Shahid Sadooghi Airport","city":"Yazd","country":"Iran"},"ACZ":{"name":"Zabol Airport","city":"Zabol","country":"Iran"},"ZBR":{"name":"Konarak Airport","city":"Chah Bahar","country":"Iran"},"ZAH":{"name":"Zahedan International Airport","city":"Zahedan","country":"Iran"},"IHR":{"name":"Iran Shahr Airport","city":"Iran Shahr","country":"Iran"},"AMM":{"name":"Queen Alia International Airport","city":"Amman","country":"Jordan"},"ADJ":{"name":"Amman-Marka International Airport","city":"Amman","country":"Jordan"},"AQJ":{"name":"Aqaba King Hussein International Airport","city":"Aqaba","country":"Jordan"},"OMF":{"name":"King Hussein Air College","city":"Mafraq","country":"Jordan"},"KWI":{"name":"Kuwait International Airport","city":"Kuwait","country":"Kuwait"},"BEY":{"name":"Beirut Rafic Hariri International Airport","city":"Beirut","country":"Lebanon"},"KYE":{"name":"Rene Mouawad Air Base","city":"Kleiat","country":"Lebanon"},"AUH":{"name":"Abu Dhabi International Airport","city":"Abu Dhabi","country":"United Arab Emirates"},"AZI":{"name":"Bateen Airport","city":"Abu Dhabi","country":"United Arab Emirates"},"DHF":{"name":"Al Dhafra Air Base","city":"Abu Dhabi","country":"United Arab Emirates"},"DXB":{"name":"Dubai International Airport","city":"Dubai","country":"United Arab Emirates"},"FJR":{"name":"Fujairah International Airport","city":"Fujeirah","country":"United Arab Emirates"},"RKT":{"name":"Ras Al Khaimah International Airport","city":"Ras Al Khaimah","country":"United Arab Emirates"},"SHJ":{"name":"Sharjah International Airport","city":"Sharjah","country":"United Arab Emirates"},"KHS":{"name":"Khasab Air Base","city":"Khasab","country":"Oman"},"MSH":{"name":"Masirah Air Base","city":"Masirah","country":"Oman"},"MCT":{"name":"Muscat International Airport","city":"Muscat","country":"Oman"},"SLL":{"name":"Salalah Airport","city":"Salalah","country":"Oman"},"TTH":{"name":"Thumrait Air Base","city":"Thumrait","country":"Oman"},"BHW":{"name":"Bhagatanwala Airport","city":"Bhagtanwala","country":"Pakistan"},"LYP":{"name":"Faisalabad International Airport","city":"Faisalabad","country":"Pakistan"},"GWD":{"name":"Gwadar International Airport","city":"Gwadar","country":"Pakistan"},"GIL":{"name":"Gilgit Airport","city":"Gilgit","country":"Pakistan"},"JAG":{"name":"Shahbaz Air Base","city":"Jacobsbad","country":"Pakistan"},"KHI":{"name":"Jinnah International Airport","city":"Karachi","country":"Pakistan"},"LHE":{"name":"Alama Iqbal International Airport","city":"Lahore","country":"Pakistan"},"XJM":{"name":"Mangla Airport","city":"Mangla","country":"Pakistan"},"MFG":{"name":"Muzaffarabad Airport","city":"Muzaffarabad","country":"Pakistan"},"MWD":{"name":"Mianwali Air Base","city":"Mianwali","country":"Pakistan"},"MJD":{"name":"Moenjodaro Airport","city":"Moenjodaro","country":"Pakistan"},"MUX":{"name":"Multan International Airport","city":"Multan","country":"Pakistan"},"WNS":{"name":"Shaheed Benazirabad Airport","city":"Nawabshah","country":"Pakistan"},"PJG":{"name":"Panjgur Airport","city":"Panjgur","country":"Pakistan"},"PSI":{"name":"Pasni Airport","city":"Pasni","country":"Pakistan"},"PEW":{"name":"Peshawar International Airport","city":"Peshawar","country":"Pakistan"},"UET":{"name":"Quetta International Airport","city":"Quetta","country":"Pakistan"},"RYK":{"name":"Shaikh Zaid Airport","city":"Rahim Yar Khan","country":"Pakistan"},"RAZ":{"name":"Rawalakot Airport","city":"Rawala Kot","country":"Pakistan"},"SKZ":{"name":"Sukkur Airport","city":"Sukkur","country":"Pakistan"},"SDT":{"name":"Saidu Sharif Airport","city":"Saidu Sharif","country":"Pakistan"},"SUL":{"name":"Sui Airport","city":"Sui","country":"Pakistan"},"BDN":{"name":"Talhar Airport","city":"Talhar","country":"Pakistan"},"WAF":{"name":"Wana Airport","city":"Wana","country":"Pakistan"},"PZH":{"name":"Zhob Airport","city":"Zhob","country":"Pakistan"},"BSR":{"name":"Basrah International Airport","city":"Basrah","country":"Iraq"},"ALP":{"name":"Aleppo International Airport","city":"Aleppo","country":"Syria"},"DAM":{"name":"Damascus International Airport","city":"Damascus","country":"Syria"},"DEZ":{"name":"Deir ez-Zor Air Base","city":"Deire Zor","country":"Syria"},"LTK":{"name":"Bassel Al-Assad International Airport","city":"Latakia","country":"Syria"},"PMS":{"name":"Palmyra Airport","city":"Palmyra","country":"Syria"},"DIA":{"name":"Doha International Airport","city":"Doha","country":"Qatar"},"CIS":{"name":"Canton Island Airport","city":"Canton Island","country":"Kiribati"},"ROP":{"name":"Rota International Airport","city":"Rota","country":"Northern Mariana Islands"},"SPN":{"name":"Saipan International Airport","city":"Saipan","country":"Northern Mariana Islands"},"UAM":{"name":"Andersen Air Force Base","city":"Andersen","country":"Guam"},"GUM":{"name":"Antonio B. Won Pat International Airport","city":"Agana","country":"Guam"},"TIQ":{"name":"Tinian International Airport","city":"West Tinian","country":"Northern Mariana Islands"},"MAJ":{"name":"Marshall Islands International Airport","city":"Majuro","country":"Marshall Islands"},"KWA":{"name":"Bucholz Army Air Field","city":"Kwajalein","country":"Marshall Islands"},"CXI":{"name":"Cassidy International Airport","city":"Kiritimati","country":"Kiribati"},"MDY":{"name":"Henderson Field","city":"Midway","country":"Midway Islands"},"TKK":{"name":"Chuuk International Airport","city":"Chuuk","country":"Micronesia"},"PNI":{"name":"Pohnpei International Airport","city":"Pohnpei","country":"Micronesia"},"ROR":{"name":"Babelthuap Airport","city":"Babelthuap","country":"Palau"},"KSA":{"name":"Kosrae International Airport","city":"Kosrae","country":"Micronesia"},"YAP":{"name":"Yap International Airport","city":"Yap","country":"Micronesia"},"KNH":{"name":"Kinmen Airport","city":"Kinmen","country":"Taiwan"},"TTT":{"name":"Taitung Airport","city":"Fengnin","country":"Taiwan"},"GNI":{"name":"Lyudao Airport","city":"Green Island","country":"Taiwan"},"KHH":{"name":"Kaohsiung International Airport","city":"Kaohsiung","country":"Taiwan"},"CYI":{"name":"Chiayi Airport","city":"Chiayi","country":"Taiwan"},"KYD":{"name":"Lanyu Airport","city":"Lanyu","country":"Taiwan"},"RMQ":{"name":"Taichung Ching Chuang Kang Airport","city":"Taichung","country":"Taiwan"},"TNN":{"name":"Tainan Airport","city":"Tainan","country":"Taiwan"},"HSZ":{"name":"Hsinchu Air Base","city":"Hsinchu","country":"Taiwan"},"MZG":{"name":"Makung Airport","city":"Makung","country":"Taiwan"},"PIF":{"name":"Pingtung North Airport","city":"Pingtung","country":"Taiwan"},"TSA":{"name":"Taipei Songshan Airport","city":"Taipei","country":"Taiwan"},"TPE":{"name":"Taiwan Taoyuan International Airport","city":"Taipei","country":"Taiwan"},"WOT":{"name":"Wang-an Airport","city":"Wang An","country":"Taiwan"},"HUN":{"name":"Hualien Airport","city":"Hualien","country":"Taiwan"},"NRT":{"name":"Narita International Airport","city":"Tokyo","country":"Japan"},"MMJ":{"name":"Matsumoto Airport","city":"Matsumoto","country":"Japan"},"IBR":{"name":"Hyakuri Airport","city":"Ibaraki","country":"Japan"},"MUS":{"name":"Minami Torishima Airport","city":"Minami Tori Shima","country":"Japan"},"IWO":{"name":"Iwo Jima Airport","city":"Iwojima","country":"Japan"},"SHM":{"name":"Nanki Shirahama Airport","city":"Nanki-shirahama","country":"Japan"},"OBO":{"name":"Tokachi-Obihiro Airport","city":"Obihiro","country":"Japan"},"CTS":{"name":"New Chitose Airport","city":"Sapporo","country":"Japan"},"HKD":{"name":"Hakodate Airport","city":"Hakodate","country":"Japan"},"MMB":{"name":"Memanbetsu Airport","city":"Memanbetsu","country":"Japan"},"SHB":{"name":"Nakashibetsu Airport","city":"Nakashibetsu","country":"Japan"},"WKJ":{"name":"Wakkanai Airport","city":"Wakkanai","country":"Japan"},"IKI":{"name":"Iki Airport","city":"Iki","country":"Japan"},"UBJ":{"name":"Yamaguchi Ube Airport","city":"Yamaguchi","country":"Japan"},"TSJ":{"name":"Tsushima Airport","city":"Tsushima","country":"Japan"},"MBE":{"name":"Monbetsu Airport","city":"Monbetsu","country":"Japan"},"AKJ":{"name":"Asahikawa Airport","city":"Asahikawa","country":"Japan"},"OIR":{"name":"Okushiri Airport","city":"Okushiri","country":"Japan"},"RIS":{"name":"Rishiri Airport","city":"Rishiri Island","country":"Japan"},"KUM":{"name":"Yakushima Airport","city":"Yakushima","country":"Japan"},"FUJ":{"name":"Fukue Airport","city":"Fukue","country":"Japan"},"FUK":{"name":"Fukuoka Airport","city":"Fukuoka","country":"Japan"},"TNE":{"name":"New Tanegashima Airport","city":"Tanegashima","country":"Japan"},"KOJ":{"name":"Kagoshima Airport","city":"Kagoshima","country":"Japan"},"KMI":{"name":"Miyazaki Airport","city":"Miyazaki","country":"Japan"},"OIT":{"name":"Oita Airport","city":"Oita","country":"Japan"},"KKJ":{"name":"Kitakyūshū Airport","city":"Kitakyushu","country":"Japan"},"KMJ":{"name":"Kumamoto Airport","city":"Kumamoto","country":"Japan"},"NGS":{"name":"Nagasaki Airport","city":"Nagasaki","country":"Japan"},"ASJ":{"name":"Amami Airport","city":"Amami","country":"Japan"},"OKE":{"name":"Okierabu Airport","city":"Okierabu","country":"Japan"},"TKN":{"name":"Tokunoshima Airport","city":"Tokunoshima","country":"Japan"},"FKJ":{"name":"Fukui Airport","city":"Fukui","country":"Japan"},"QGU":{"name":"Gifu Airport","city":"Gifu","country":"Japan"},"KMQ":{"name":"Komatsu Airport","city":"Kanazawa","country":"Japan"},"OKI":{"name":"Oki Airport","city":"Oki Island","country":"Japan"},"TOY":{"name":"Toyama Airport","city":"Toyama","country":"Japan"},"HIJ":{"name":"Hiroshima Airport","city":"Hiroshima","country":"Japan"},"OKJ":{"name":"Okayama Airport","city":"Okayama","country":"Japan"},"IZO":{"name":"Izumo Airport","city":"Izumo","country":"Japan"},"YGJ":{"name":"Miho Yonago Airport","city":"Miho","country":"Japan"},"KCZ":{"name":"Kōchi Ryōma Airport","city":"Kochi","country":"Japan"},"MYJ":{"name":"Matsuyama Airport","city":"Matsuyama","country":"Japan"},"ITM":{"name":"Osaka International Airport","city":"Osaka","country":"Japan"},"TTJ":{"name":"Tottori Airport","city":"Tottori","country":"Japan"},"TKS":{"name":"Tokushima Airport/JMSDF Air Base","city":"Tokushima","country":"Japan"},"TAK":{"name":"Takamatsu Airport","city":"Takamatsu","country":"Japan"},"AOJ":{"name":"Aomori Airport","city":"Aomori","country":"Japan"},"GAJ":{"name":"Yamagata Airport","city":"Yamagata","country":"Japan"},"SDS":{"name":"Sado Airport","city":"Sado","country":"Japan"},"HHE":{"name":"Hachinohe Airport","city":"Hachinoe","country":"Japan"},"HNA":{"name":"Hanamaki Airport","city":"Hanamaki","country":"Japan"},"AXT":{"name":"Akita Airport","city":"Akita","country":"Japan"},"MSJ":{"name":"Misawa Air Base","city":"Misawa","country":"Japan"},"SDJ":{"name":"Sendai Airport","city":"Sendai","country":"Japan"},"NJA":{"name":"Atsugi Naval Air Facility","city":"Atsugi","country":"Japan"},"HAC":{"name":"Hachijojima Airport","city":"Hachijojima","country":"Japan"},"OIM":{"name":"Oshima Airport","city":"Oshima","country":"Japan"},"HND":{"name":"Tokyo Haneda International Airport","city":"Tokyo","country":"Japan"},"OKO":{"name":"Yokota Air Base","city":"Yokota","country":"Japan"},"KWJ":{"name":"Gwangju Airport","city":"Kwangju","country":"South Korea"},"CHN":{"name":"Jeon Ju Airport (G-703)","city":"Jhunju","country":"South Korea"},"RSU":{"name":"Yeosu Airport","city":"Yeosu","country":"South Korea"},"KAG":{"name":"Gangneung Airport (K-18)","city":"Kangnung","country":"South Korea"},"CJU":{"name":"Jeju International Airport","city":"Cheju","country":"South Korea"},"CHF":{"name":"Jinhae Airbase/Airport (G-813/K-10)","city":"Chinhae","country":"South Korea"},"PUS":{"name":"Gimhae International Airport","city":"Busan","country":"South Korea"},"USN":{"name":"Ulsan Airport","city":"Ulsan","country":"South Korea"},"SSN":{"name":"Seoul Air Base (K-16)","city":"Seoul East","country":"South Korea"},"OSN":{"name":"Osan Air Base","city":"Osan","country":"South Korea"},"GMP":{"name":"Gimpo International Airport","city":"Seoul","country":"South Korea"},"SWU":{"name":"Suwon Airport","city":"Suwon","country":"South Korea"},"KPO":{"name":"Pohang Airport (G-815/K-3)","city":"Pohang","country":"South Korea"},"TAE":{"name":"Daegu Airport","city":"Taegu","country":"South Korea"},"YEC":{"name":"Yecheon Airbase","city":"Yechon","country":"South Korea"},"OKA":{"name":"Naha Airport","city":"Okinawa","country":"Japan"},"DNA":{"name":"Kadena Air Base","city":"Kadena","country":"Japan"},"ISG":{"name":"New Ishigaki Airport","city":"Ishigaki","country":"Japan"},"UEO":{"name":"Kumejima Airport","city":"Kumejima","country":"Japan"},"MMD":{"name":"Minami-Daito Airport","city":"Minami Daito","country":"Japan"},"MMY":{"name":"Miyako Airport","city":"Miyako","country":"Japan"},"KTD":{"name":"Kitadaito Airport","city":"Kitadaito","country":"Japan"},"SHI":{"name":"Shimojishima Airport","city":"Shimojishima","country":"Japan"},"TRA":{"name":"Tarama Airport","city":"Tarama","country":"Japan"},"RNJ":{"name":"Yoron Airport","city":"Yoron","country":"Japan"},"OGN":{"name":"Yonaguni Airport","city":"Yonaguni Jima","country":"Japan"},"MNL":{"name":"Ninoy Aquino International Airport","city":"Manila","country":"Philippines"},"CBO":{"name":"Awang Airport","city":"Cotabato","country":"Philippines"},"PAG":{"name":"Pagadian Airport","city":"Pagadian","country":"Philippines"},"GES":{"name":"General Santos International Airport","city":"Romblon","country":"Philippines"},"ZAM":{"name":"Zamboanga International Airport","city":"Zamboanga","country":"Philippines"},"BAG":{"name":"Loakan Airport","city":"Baguio","country":"Philippines"},"DTE":{"name":"Daet Airport","city":"Daet","country":"Philippines"},"SJI":{"name":"San Jose Airport","city":"San Jose","country":"Philippines"},"MBO":{"name":"Mamburao Airport","city":"Mamburao","country":"Philippines"},"BQA":{"name":"Dr.Juan C. Angara Airport","city":"Baler","country":"Philippines"},"TAC":{"name":"Daniel Z. Romualdez Airport","city":"Tacloban","country":"Philippines"},"BCD":{"name":"Bacolod-Silay Airport","city":"Bacolod","country":"Philippines"},"DGT":{"name":"Sibulan Airport","city":"Dumaguete","country":"Philippines"},"MPH":{"name":"Godofredo P. Ramos Airport","city":"Caticlan","country":"Philippines"},"ILO":{"name":"Iloilo International Airport","city":"Iloilo","country":"Philippines"},"KLO":{"name":"Kalibo International Airport","city":"Kalibo","country":"Philippines"},"PPS":{"name":"Puerto Princesa Airport","city":"Puerto Princesa","country":"Philippines"},"EUQ":{"name":"Evelio Javier Airport","city":"San Jose","country":"Philippines"},"COC":{"name":"Comodoro Pierrestegui Airport","city":"Concordia","country":"Argentina"},"GHU":{"name":"Gualeguaychu Airport","city":"Gualeguaychu","country":"Argentina"},"JNI":{"name":"Junin Airport","city":"Junin","country":"Argentina"},"PRA":{"name":"General Urquiza Airport","city":"Parana","country":"Argentina"},"ROS":{"name":"Islas Malvinas Airport","city":"Rosario","country":"Argentina"},"SFN":{"name":"Sauce Viejo Airport","city":"Santa Fe","country":"Argentina"},"AEP":{"name":"Jorge Newbery Airpark","city":"Buenos Aires","country":"Argentina"},"COR":{"name":"Ingeniero Ambrosio Taravella Airport","city":"Cordoba","country":"Argentina"},"FDO":{"name":"San Fernando Airport","city":"San Fernando","country":"Argentina"},"LPG":{"name":"La Plata Airport","city":"La Plata","country":"Argentina"},"EPA":{"name":"El Palomar Airport","city":"El Palomar","country":"Argentina"},"HOS":{"name":"Chos Malal Airport","city":"Chosmadal","country":"Argentina"},"GNR":{"name":"Dr. Arturo H. Illia Airport","city":"Fuerte Gral Roca","country":"Argentina"},"MDZ":{"name":"El Plumerillo Airport","city":"Mendoza","country":"Argentina"},"LGS":{"name":"Comodoro D.R. Salomón Airport","city":"Malargue","country":"Argentina"},"AFA":{"name":"Suboficial Ay Santiago Germano Airport","city":"San Rafael","country":"Argentina"},"CTC":{"name":"Catamarca Airport","city":"Catamarca","country":"Argentina"},"SDE":{"name":"Vicecomodoro Angel D. La Paz Aragonés Airport","city":"Santiago Del Estero","country":"Argentina"},"IRJ":{"name":"Capitan V A Almonacid Airport","city":"La Rioja","country":"Argentina"},"TUC":{"name":"Teniente Benjamin Matienzo Airport","city":"Tucuman","country":"Argentina"},"UAQ":{"name":"Domingo Faustino Sarmiento Airport","city":"San Juan","country":"Argentina"},"RCU":{"name":"Area De Material Airport","city":"Rio Cuarto","country":"Argentina"},"VDR":{"name":"Villa Dolores Airport","city":"Villa Dolores","country":"Argentina"},"VME":{"name":"Villa Reynolds Airport","city":"Villa Reynolds","country":"Argentina"},"LUQ":{"name":"Brigadier Mayor D Cesar Raul Ojeda Airport","city":"San Luis","country":"Argentina"},"CNQ":{"name":"Corrientes Airport","city":"Corrientes","country":"Argentina"},"RES":{"name":"Resistencia International Airport","city":"Resistencia","country":"Argentina"},"FMA":{"name":"Formosa Airport","city":"Formosa","country":"Argentina"},"IGR":{"name":"Cataratas Del Iguazú International Airport","city":"Iguazu Falls","country":"Argentina"},"AOL":{"name":"Paso De Los Libres Airport","city":"Paso De Los Libres","country":"Argentina"},"MCS":{"name":"Monte Caseros Airport","city":"Monte Caseros","country":"Argentina"},"PSS":{"name":"Libertador Gral D Jose De San Martin Airport","city":"Posadas","country":"Argentina"},"PRQ":{"name":"Termal Airport","city":"Presidencia R.s.pena","country":"Argentina"},"SLA":{"name":"Martin Miguel De Guemes International Airport","city":"Salta","country":"Argentina"},"JUJ":{"name":"Gobernador Horacio Guzman International Airport","city":"Jujuy","country":"Argentina"},"ORA":{"name":"Orán Airport","city":"Oran","country":"Argentina"},"ELO":{"name":"El Dorado Airport","city":"El Dorado","country":"Argentina"},"OYA":{"name":"Goya Airport","city":"Goya","country":"Argentina"},"RCQ":{"name":"Reconquista Airport","city":"Reconquista","country":"Argentina"},"UZU":{"name":"Curuzu Cuatia Airport","city":"Curuzu Cuatia","country":"Argentina"},"EHL":{"name":"El Bolson Airport","city":"El Bolson","country":"Argentina"},"CRD":{"name":"General E. Mosconi Airport","city":"Comodoro Rivadavia","country":"Argentina"},"EQS":{"name":"Brigadier Antonio Parodi Airport","city":"Esquel","country":"Argentina"},"REL":{"name":"Almirante Marco Andres Zar Airport","city":"Trelew","country":"Argentina"},"VDM":{"name":"Gobernador Castello Airport","city":"Viedma","country":"Argentina"},"PMY":{"name":"El Tehuelche Airport","city":"Puerto Madryn","country":"Argentina"},"PUD":{"name":"Puerto Deseado Airport","city":"Puerto Deseado","country":"Argentina"},"RGA":{"name":"Hermes Quijada International Airport","city":"Rio Grande","country":"Argentina"},"RGL":{"name":"Piloto Civil N. Fernández Airport","city":"Rio Gallegos","country":"Argentina"},"USH":{"name":"Malvinas Argentinas Airport","city":"Ushuaia","country":"Argentina"},"ULA":{"name":"Capitan D Daniel Vazquez Airport","city":"San Julian","country":"Argentina"},"PMQ":{"name":"Perito Moreno Airport","city":"Perito Moreno","country":"Argentina"},"RZA":{"name":"Santa Cruz Airport","city":"Santa Cruz","country":"Argentina"},"BHI":{"name":"Comandante Espora Airport","city":"Bahia Blanca","country":"Argentina"},"CSZ":{"name":"Brigadier D.H.E. Ruiz Airport","city":"Colonel Suarez","country":"Argentina"},"OVR":{"name":"Olavarria Airport","city":"Olavarria","country":"Argentina"},"GPO":{"name":"General Pico Airport","city":"General Pico","country":"Argentina"},"OYO":{"name":"Tres Arroyos Airport","city":"Tres Arroyos","country":"Argentina"},"MDQ":{"name":"Ástor Piazzola International Airport","city":"Mar Del Plata","country":"Argentina"},"NQN":{"name":"Presidente Peron Airport","city":"Neuquen","country":"Argentina"},"PEH":{"name":"Comodoro Pedro Zanni Airport","city":"Pehuajo","country":"Argentina"},"RSA":{"name":"Santa Rosa Airport","city":"Santa Rosa","country":"Argentina"},"BRC":{"name":"San Carlos De Bariloche Airport","city":"San Carlos De Bariloche","country":"Argentina"},"TDL":{"name":"Héroes De Malvinas Airport","city":"Tandil","country":"Argentina"},"VLG":{"name":"Villa Gesell Airport","city":"Villa Gesell","country":"Argentina"},"CUT":{"name":"Cutral-Co Airport","city":"Cutralco","country":"Argentina"},"CPC":{"name":"Aviador C. Campos Airport","city":"San Martin Des Andes","country":"Argentina"},"CDJ":{"name":"Conceição do Araguaia Airport","city":"Conceicao Do Araguaia","country":"Brazil"},"AQA":{"name":"Araraquara Airport","city":"Araracuara","country":"Brazil"},"AJU":{"name":"Santa Maria Airport","city":"Aracaju","country":"Brazil"},"AFL":{"name":"Piloto Osvaldo Marques Dias Airport","city":"Alta Floresta","country":"Brazil"},"ARU":{"name":"Araçatuba Airport","city":"Aracatuba","country":"Brazil"},"BEL":{"name":"Val de Cans/Júlio Cezar Ribeiro International Airport","city":"Belem","country":"Brazil"},"BGX":{"name":"Comandante Gustavo Kraemer Airport","city":"Bage","country":"Brazil"},"PLU":{"name":"Pampulha - Carlos Drummond de Andrade Airport","city":"Belo Horizonte","country":"Brazil"},"BFH":{"name":"Bacacheri Airport","city":"Curitiba","country":"Brazil"},"BSB":{"name":"Presidente Juscelino Kubistschek International Airport","city":"Brasilia","country":"Brazil"},"BAU":{"name":"Bauru Airport","city":"Bauru","country":"Brazil"},"BVB":{"name":"Atlas Brasil Cantanhede Airport","city":"Boa Vista","country":"Brazil"},"BPG":{"name":"Barra do Garças Airport","city":"Barra Do Garcas","country":"Brazil"},"CAC":{"name":"Cascavel Airport","city":"Cascavel","country":"Brazil"},"CNF":{"name":"Tancredo Neves International Airport","city":"Belo Horizonte","country":"Brazil"},"CGR":{"name":"Campo Grande Airport","city":"Campo Grande","country":"Brazil"},"XAP":{"name":"Serafin Enoss Bertaso Airport","city":"Chapeco","country":"Brazil"},"CLN":{"name":"Brig. Lysias Augusto Rodrigues Airport","city":"Carolina","country":"Brazil"},"CCM":{"name":"Diomício Freitas Airport","city":"Criciuma","country":"Brazil"},"CAW":{"name":"Bartolomeu Lisandro Airport","city":"Campos","country":"Brazil"},"CMG":{"name":"Corumbá International Airport","city":"Corumba","country":"Brazil"},"CWB":{"name":"Afonso Pena Airport","city":"Curitiba","country":"Brazil"},"CRQ":{"name":"Caravelas Airport","city":"Caravelas","country":"Brazil"},"CXJ":{"name":"Hugo Cantergiani Regional Airport","city":"Caxias Do Sul","country":"Brazil"},"CGB":{"name":"Marechal Rondon Airport","city":"Cuiaba","country":"Brazil"},"CZS":{"name":"Cruzeiro do Sul Airport","city":"Cruzeiro do Sul","country":"Brazil"},"PPB":{"name":"Presidente Prudente Airport","city":"President Prudente","country":"Brazil"},"MAO":{"name":"Eduardo Gomes International Airport","city":"Manaus","country":"Brazil"},"JCR":{"name":"Jacareacanga Airport","city":"Jacare-acanga","country":"Brazil"},"IGU":{"name":"Cataratas International Airport","city":"Foz Do Iguacu","country":"Brazil"},"FLN":{"name":"Hercílio Luz International Airport","city":"Florianopolis","country":"Brazil"},"FEN":{"name":"Fernando de Noronha Airport","city":"Fernando Do Noronha","country":"Brazil"},"FOR":{"name":"Pinto Martins International Airport","city":"Fortaleza","country":"Brazil"},"GIG":{"name":"Rio Galeão – Tom Jobim International Airport","city":"Rio De Janeiro","country":"Brazil"},"GJM":{"name":"Guajará-Mirim Airport","city":"Guajara-mirim","country":"Brazil"},"GYN":{"name":"Santa Genoveva Airport","city":"Goiania","country":"Brazil"},"GRU":{"name":"Guarulhos - Governador André Franco Montoro International Airport","city":"Sao Paulo","country":"Brazil"},"GUJ":{"name":"Guaratinguetá Airport","city":"Guaratingueta","country":"Brazil"},"ATM":{"name":"Altamira Airport","city":"Altamira","country":"Brazil"},"ITA":{"name":"Itacoatiara Airport","city":"Itaituba","country":"Brazil"},"ITB":{"name":"Itaituba Airport","city":"Itaituba","country":"Brazil"},"IOS":{"name":"Bahia - Jorge Amado Airport","city":"Ilheus","country":"Brazil"},"IPN":{"name":"Usiminas Airport","city":"Ipatinga","country":"Brazil"},"ITR":{"name":"Francisco Vilela do Amaral Airport","city":"Itumbiara","country":"Brazil"},"IMP":{"name":"Prefeito Renato Moreira Airport","city":"Imperatriz","country":"Brazil"},"JDF":{"name":"Francisco de Assis Airport","city":"Juiz De Fora","country":"Brazil"},"JPA":{"name":"Presidente Castro Pinto International Airport","city":"Joao Pessoa","country":"Brazil"},"JOI":{"name":"Lauro Carneiro de Loyola Airport","city":"Joinville","country":"Brazil"},"CPV":{"name":"Presidente João Suassuna Airport","city":"Campina Grande","country":"Brazil"},"VCP":{"name":"Viracopos International Airport","city":"Campinas","country":"Brazil"},"LAJ":{"name":"Lages Airport","city":"Lajes","country":"Brazil"},"LIP":{"name":"Lins Airport","city":"Lins","country":"Brazil"},"LDB":{"name":"Governador José Richa Airport","city":"Londrina","country":"Brazil"},"LAZ":{"name":"Bom Jesus da Lapa Airport","city":"Bom Jesus Da Lapa","country":"Brazil"},"MAB":{"name":"João Correa da Rocha Airport","city":"Maraba","country":"Brazil"},"MEU":{"name":"Monte Dourado Airport","city":"Almeirim","country":"Brazil"},"MGF":{"name":"Regional de Maringá - Sílvio Nane Junior Airport","city":"Maringa","country":"Brazil"},"MOC":{"name":"Mário Ribeiro Airport","city":"Montes Claros","country":"Brazil"},"PLL":{"name":"Ponta Pelada Airport","city":"Manaus","country":"Brazil"},"MCZ":{"name":"Zumbi dos Palmares Airport","city":"Maceio","country":"Brazil"},"MCP":{"name":"Alberto Alcolumbre Airport","city":"Macapa","country":"Brazil"},"MVF":{"name":"Dix-Sept Rosado Airport","city":"Mocord","country":"Brazil"},"MNX":{"name":"Manicoré Airport","city":"Manicore","country":"Brazil"},"NVT":{"name":"Ministro Victor Konder International Airport","city":"Navegantes","country":"Brazil"},"GEL":{"name":"Santo Ângelo Airport","city":"Santo Angelo","country":"Brazil"},"NAT":{"name":"Governador Aluízio Alves International Airport","city":"Natal","country":"Brazil"},"OYK":{"name":"Oiapoque Airport","city":"Oioiapoque","country":"Brazil"},"POA":{"name":"Salgado Filho Airport","city":"Porto Alegre","country":"Brazil"},"PHB":{"name":"Prefeito Doutor João Silva Filho Airport","city":"Parnaiba","country":"Brazil"},"POO":{"name":"Poços de Caldas - Embaixador Walther Moreira Salles Airport","city":"Pocos De Caldas","country":"Brazil"},"PFB":{"name":"Lauro Kurtz Airport","city":"Passo Fundo","country":"Brazil"},"PET":{"name":"João Simões Lopes Neto International Airport","city":"Pelotas","country":"Brazil"},"PNZ":{"name":"Senador Nilo Coelho Airport","city":"Petrolina","country":"Brazil"},"PNB":{"name":"Porto Nacional Airport","city":"Porto Nacional","country":"Brazil"},"PMG":{"name":"Ponta Porã Airport","city":"Ponta Pora","country":"Brazil"},"PVH":{"name":"Governador Jorge Teixeira de Oliveira Airport","city":"Porto Velho","country":"Brazil"},"RBR":{"name":"Plácido de Castro Airport","city":"Rio Branco","country":"Brazil"},"REC":{"name":"Guararapes - Gilberto Freyre International Airport","city":"Recife","country":"Brazil"},"SDU":{"name":"Santos Dumont Airport","city":"Rio De Janeiro","country":"Brazil"},"RAO":{"name":"Leite Lopes Airport","city":"Ribeirao Preto","country":"Brazil"},"SNZ":{"name":"Santa Cruz Air Force Base","city":"Rio De Janeiro","country":"Brazil"},"SJK":{"name":"Professor Urbano Ernesto Stumpf Airport","city":"Sao Jose Dos Campos","country":"Brazil"},"SLZ":{"name":"Marechal Cunha Machado International Airport","city":"Sao Luis","country":"Brazil"},"CGH":{"name":"Congonhas Airport","city":"Sao Paulo","country":"Brazil"},"SJP":{"name":"Prof. Eribelto Manoel Reino State Airport","city":"Sao Jose Do Rio Preto","country":"Brazil"},"SSZ":{"name":"Base Aérea de Santos Airport","city":"Santos","country":"Brazil"},"SSA":{"name":"Deputado Luiz Eduardo Magalhães International Airport","city":"Salvador","country":"Brazil"},"TMT":{"name":"Trombetas Airport","city":"Oriximina","country":"Brazil"},"THE":{"name":"Senador Petrônio Portela Airport","city":"Teresina","country":"Brazil"},"TFF":{"name":"Tefé Airport","city":"Tefe","country":"Brazil"},"TRQ":{"name":"Tarauacá Airport","city":"Tarauaca","country":"Brazil"},"TEC":{"name":"Telêmaco Borba Airport","city":"Telemaco Borba","country":"Brazil"},"TBT":{"name":"Tabatinga Airport","city":"Tabatinga","country":"Brazil"},"TUR":{"name":"Tucuruí Airport","city":"Tucurui","country":"Brazil"},"SJL":{"name":"São Gabriel da Cachoeira Airport","city":"Sao Gabriel","country":"Brazil"},"PAV":{"name":"Paulo Afonso Airport","city":"Paulo Alfonso","country":"Brazil"},"URG":{"name":"Rubem Berta Airport","city":"Uruguaiana","country":"Brazil"},"UDI":{"name":"Ten. Cel. Aviador César Bombonato Airport","city":"Uberlandia","country":"Brazil"},"UBA":{"name":"Mário de Almeida Franco Airport","city":"Uberaba","country":"Brazil"},"VAG":{"name":"Major Brigadeiro Trompowsky Airport","city":"Varginha","country":"Brazil"},"BVH":{"name":"Brigadeiro Camarão Airport","city":"Vilhena","country":"Brazil"},"VIX":{"name":"Eurico de Aguiar Salles Airport","city":"Vitoria","country":"Brazil"},"QPS":{"name":"Campo Fontenelle Airport","city":"Piracununga","country":"Brazil"},"ARI":{"name":"Chacalluta Airport","city":"Arica","country":"Chile"},"BBA":{"name":"Balmaceda Airport","city":"Balmaceda","country":"Chile"},"CCH":{"name":"Chile Chico Airport","city":"Chile Chico","country":"Chile"},"CJC":{"name":"El Loa Airport","city":"Calama","country":"Chile"},"YAI":{"name":"Gral. Bernardo O´Higgins Airport","city":"Chillan","country":"Chile"},"PUQ":{"name":"Pdte. Carlos Ibañez del Campo Airport","city":"Punta Arenas","country":"Chile"},"GXQ":{"name":"Teniente Vidal Airport","city":"Coyhaique","country":"Chile"},"IQQ":{"name":"Diego Aracena Airport","city":"Iquique","country":"Chile"},"SCL":{"name":"Comodoro Arturo Merino Benítez International Airport","city":"Santiago","country":"Chile"},"ANF":{"name":"Andrés Sabella Gálvez International Airport","city":"Antofagasta","country":"Chile"},"WPR":{"name":"Capitan Fuentes Martinez Airport Airport","city":"Porvenir","country":"Chile"},"FFU":{"name":"Futaleufú Airport","city":"Futaleufu","country":"Chile"},"LSQ":{"name":"María Dolores Airport","city":"Los Angeles","country":"Chile"},"WPU":{"name":"Guardiamarina Zañartu Airport","city":"Puerto Williams","country":"Chile"},"CCP":{"name":"Carriel Sur Airport","city":"Concepcion","country":"Chile"},"IPC":{"name":"Mataveri Airport","city":"Easter Island","country":"Chile"},"ZOS":{"name":"Cañal Bajo Carlos - Hott Siebert Airport","city":"Osorno","country":"Chile"},"VLR":{"name":"Vallenar Airport","city":"Vallenar","country":"Chile"},"QRC":{"name":"De La Independencia Airport","city":"Rancagua","country":"Chile"},"TNM":{"name":"Teniente Rodolfo Marsh Martin Base","city":"Isla Rey Jorge","country":"Antarctica"},"LSC":{"name":"La Florida Airport","city":"La Serena","country":"Chile"},"PZS":{"name":"Maquehue Airport","city":"Temuco","country":"Chile"},"PMC":{"name":"El Tepual Airport","city":"Puerto Montt","country":"Chile"},"WCH":{"name":"Chaitén Airport","city":"Chaiten","country":"Chile"},"ZAL":{"name":"Pichoy Airport","city":"Valdivia","country":"Chile"},"ATF":{"name":"Chachoán Airport","city":"Ambato","country":"Ecuador"},"OCC":{"name":"Francisco De Orellana Airport","city":"Coca","country":"Ecuador"},"CUE":{"name":"Mariscal Lamar Airport","city":"Cuenca","country":"Ecuador"},"GPS":{"name":"Seymour Airport","city":"Galapagos","country":"Ecuador"},"GYE":{"name":"José Joaquín de Olmedo International Airport","city":"Guayaquil","country":"Ecuador"},"LTX":{"name":"Cotopaxi International Airport","city":"Latacunga","country":"Ecuador"},"MRR":{"name":"Jose Maria Velasco Ibarra Airport","city":"Macara","country":"Ecuador"},"XMS":{"name":"Coronel E Carvajal Airport","city":"Macas","country":"Ecuador"},"MCH":{"name":"General Manuel Serrano Airport","city":"Machala","country":"Ecuador"},"MEC":{"name":"Eloy Alfaro International Airport","city":"Manta","country":"Ecuador"},"PVO":{"name":"Reales Tamarindos Airport","city":"Portoviejo","country":"Ecuador"},"UIO":{"name":"Mariscal Sucre International Airport","city":"Quito","country":"Ecuador"},"ETR":{"name":"Santa Rosa International Airport","city":"Santa Rosa","country":"Ecuador"},"SNC":{"name":"General Ulpiano Paez Airport","city":"Salinas","country":"Ecuador"},"TPC":{"name":"Tarapoa Airport","city":"Tarapoa","country":"Ecuador"},"TUA":{"name":"Teniente Coronel Luis a Mantilla Airport","city":"Tulcan","country":"Ecuador"},"ASU":{"name":"Silvio Pettirossi International Airport","city":"Asuncion","country":"Paraguay"},"AYO":{"name":"Juan De Ayolas Airport","city":"Ayolas","country":"Paraguay"},"CIO":{"name":"Teniente Col Carmelo Peralta Airport","city":"Conception","country":"Paraguay"},"ESG":{"name":"Dr. Luis Maria Argaña International Airport","city":"Mariscal Estigarribia","country":"Paraguay"},"PIL":{"name":"Carlos Miguel Gimenez Airport","city":"Pilar","country":"Paraguay"},"AXM":{"name":"El Eden Airport","city":"Armenia","country":"Colombia"},"PUU":{"name":"Tres De Mayo Airport","city":"Puerto Asis","country":"Colombia"},"ELB":{"name":"Las Flores Airport","city":"El Banco","country":"Colombia"},"BGA":{"name":"Palonegro Airport","city":"Bucaramanga","country":"Colombia"},"BOG":{"name":"El Dorado International Airport","city":"Bogota","country":"Colombia"},"BAQ":{"name":"Ernesto Cortissoz International Airport","city":"Barranquilla","country":"Colombia"},"BSC":{"name":"José Celestino Mutis Airport","city":"Bahia Solano","country":"Colombia"},"BUN":{"name":"Gerardo Tobar López Airport","city":"Buenaventura","country":"Colombia"},"CUC":{"name":"Camilo Daza International Airport","city":"Cucuta","country":"Colombia"},"CTG":{"name":"Rafael Nuñez International Airport","city":"Cartagena","country":"Colombia"},"CLO":{"name":"Alfonso Bonilla Aragon International Airport","city":"Cali","country":"Colombia"},"TCO":{"name":"La Florida Airport","city":"Tumaco","country":"Colombia"},"CZU":{"name":"Las Brujas Airport","city":"Corozal","country":"Colombia"},"EJA":{"name":"Yariguíes Airport","city":"Barrancabermeja","country":"Colombia"},"FLA":{"name":"Gustavo Artunduaga Paredes Airport","city":"Florencia","country":"Colombia"},"GIR":{"name":"Santiago Vila Airport","city":"Girardot","country":"Colombia"},"GPI":{"name":"Juan Casiano Airport","city":"Guapi","country":"Colombia"},"IBE":{"name":"Perales Airport","city":"Ibague","country":"Colombia"},"IPI":{"name":"San Luis Airport","city":"Ipiales","country":"Colombia"},"APO":{"name":"Antonio Roldan Betancourt Airport","city":"Carepa","country":"Colombia"},"MCJ":{"name":"Jorge Isaac Airport","city":"La Mina","country":"Colombia"},"LET":{"name":"Alfredo Vásquez Cobo International Airport","city":"Leticia","country":"Colombia"},"EOH":{"name":"Enrique Olaya Herrera Airport","city":"Medellin","country":"Colombia"},"MGN":{"name":"Baracoa Airport","city":"Magangue","country":"Colombia"},"MTR":{"name":"Los Garzones Airport","city":"Monteria","country":"Colombia"},"MVP":{"name":"Fabio Alberto Leon Bentley Airport","city":"Mitu","country":"Colombia"},"MZL":{"name":"La Nubia Airport","city":"Manizales","country":"Colombia"},"NVA":{"name":"Benito Salas Airport","city":"Neiva","country":"Colombia"},"OCV":{"name":"Aguas Claras Airport","city":"Ocana","country":"Colombia"},"OTU":{"name":"Otu Airport","city":"Otu","country":"Colombia"},"PCR":{"name":"German Olano Airport","city":"Puerto Carreno","country":"Colombia"},"PEI":{"name":"Matecaña International Airport","city":"Pereira","country":"Colombia"},"PTX":{"name":"Pitalito Airport","city":"Pitalito","country":"Colombia"},"PPN":{"name":"Guillermo León Valencia Airport","city":"Popayan","country":"Colombia"},"PSO":{"name":"Antonio Narino Airport","city":"Pasto","country":"Colombia"},"PVA":{"name":"El Embrujo Airport","city":"Providencia","country":"Colombia"},"MQU":{"name":"Mariquita Airport","city":"Mariquita","country":"Colombia"},"MDE":{"name":"Jose Maria Córdova International Airport","city":"Rio Negro","country":"Colombia"},"RCH":{"name":"Almirante Padilla Airport","city":"Rio Hacha","country":"Colombia"},"SJE":{"name":"Jorge E. Gonzalez Torres Airport","city":"San Jose Del Guaviare","country":"Colombia"},"SMR":{"name":"Simón Bolívar International Airport","city":"Santa Marta","country":"Colombia"},"ADZ":{"name":"Gustavo Rojas Pinilla International Airport","city":"San Andres Island","country":"Colombia"},"SVI":{"name":"Eduardo Falla Solano Airport","city":"San Vincente De Caguan","country":"Colombia"},"TME":{"name":"Gustavo Vargas Airport","city":"Tame","country":"Colombia"},"AUC":{"name":"Santiago Perez Airport","city":"Arauca","country":"Colombia"},"UIB":{"name":"El Caraño Airport","city":"Quibdo","country":"Colombia"},"ULQ":{"name":"Heriberto Gíl Martínez Airport","city":"Tulua","country":"Colombia"},"VUP":{"name":"Alfonso López Pumarejo Airport","city":"Valledupar","country":"Colombia"},"VVC":{"name":"Vanguardia Airport","city":"Villavicencio","country":"Colombia"},"BJO":{"name":"Bermejo Airport","city":"Bermejo","country":"Bolivia"},"CBB":{"name":"Jorge Wilsterman International Airport","city":"Cochabamba","country":"Bolivia"},"CCA":{"name":"Chimore Airport","city":"Chapacura","country":"Bolivia"},"CIJ":{"name":"Capitán Aníbal Arab Airport","city":"Cobija","country":"Bolivia"},"LPB":{"name":"El Alto International Airport","city":"La Paz","country":"Bolivia"},"ORU":{"name":"Juan Mendoza Airport","city":"Oruro","country":"Bolivia"},"POI":{"name":"Capitan Nicolas Rojas Airport","city":"Potosi","country":"Bolivia"},"PSZ":{"name":"Capitán Av. Salvador Ogaya G. airport","city":"Puerto Suarez","country":"Bolivia"},"SBL":{"name":"Santa Ana Del Yacuma Airport","city":"Santa Ana","country":"Bolivia"},"SRE":{"name":"Juana Azurduy De Padilla Airport","city":"Sucre","country":"Bolivia"},"TJA":{"name":"Capitan Oriel Lea Plaza Airport","city":"Tarija","country":"Bolivia"},"TDD":{"name":"Teniente Av. Jorge Henrich Arauz Airport","city":"Trinidad","country":"Bolivia"},"VLM":{"name":"Teniente Coronel Rafael Pabón Airport","city":"Villa Montes","country":"Bolivia"},"VVI":{"name":"Viru Viru International Airport","city":"Santa Cruz","country":"Bolivia"},"BYC":{"name":"Yacuiba Airport","city":"Yacuiba","country":"Bolivia"},"PBM":{"name":"Johan Adolf Pengel International Airport","city":"Zandery","country":"Suriname"},"CAY":{"name":"Cayenne-Rochambeau Airport","city":"Cayenne","country":"French Guiana"},"OYP":{"name":"Saint-Georges-de-l'Oyapock Airport","city":"St.-georges Oyapock","country":"French Guiana"},"AOP":{"name":"Alferez FAP Alfredo Vladimir Sara Bauer Airport","city":"Andoas","country":"Peru"},"IBP":{"name":"Iberia Airport","city":"Iberia","country":"Peru"},"PCL":{"name":"Cap FAP David Abenzur Rengifo International Airport","city":"Pucallpa","country":"Peru"},"CHM":{"name":"Teniente FAP Jaime A De Montreuil Morales Airport","city":"Chimbote","country":"Peru"},"CIX":{"name":"Capitan FAP Jose A Quinones Gonzales International Airport","city":"Chiclayo","country":"Peru"},"AYP":{"name":"Coronel FAP Alfredo Mendivil Duarte Airport","city":"Ayacucho","country":"Peru"},"ANS":{"name":"Andahuaylas Airport","city":"Andahuaylas","country":"Peru"},"ATA":{"name":"Comandante FAP German Arias Graziani Airport","city":"Anta","country":"Peru"},"LIM":{"name":"Jorge Chávez International Airport","city":"Lima","country":"Peru"},"JJI":{"name":"Juanjui Airport","city":"Juanjui","country":"Peru"},"JAU":{"name":"Francisco Carle Airport","city":"Jauja","country":"Peru"},"JUL":{"name":"Inca Manco Capac International Airport","city":"Juliaca","country":"Peru"},"ILQ":{"name":"Ilo Airport","city":"Ilo","country":"Peru"},"TBP":{"name":"Capitan FAP Pedro Canga Rodriguez Airport","city":"Tumbes","country":"Peru"},"YMS":{"name":"Moises Benzaquen Rengifo Airport","city":"Yurimaguas","country":"Peru"},"CHH":{"name":"Chachapoyas Airport","city":"Chachapoyas","country":"Peru"},"IQT":{"name":"Coronel FAP Francisco Secada Vignetta International Airport","city":"Iquitos","country":"Peru"},"AQP":{"name":"Rodríguez Ballón International Airport","city":"Arequipa","country":"Peru"},"TRU":{"name":"Capitan FAP Carlos Martinez De Pinillos International Airport","city":"Trujillo","country":"Peru"},"PIO":{"name":"Capitán FAP Renán Elías Olivera International Airport","city":"Pisco","country":"Peru"},"TPP":{"name":"Cadete FAP Guillermo Del Castillo Paredes Airport","city":"Tarapoto","country":"Peru"},"TCQ":{"name":"Coronel FAP Carlos Ciriani Santa Rosa International Airport","city":"Tacna","country":"Peru"},"PEM":{"name":"Padre Aldamiz International Airport","city":"Puerto Maldonado","country":"Peru"},"PIU":{"name":"Capitán FAP Guillermo Concha Iberico International Airport","city":"Piura","country":"Peru"},"TYL":{"name":"Capitan Montes Airport","city":"Talara","country":"Peru"},"CUZ":{"name":"Alejandro Velasco Astete International Airport","city":"Cuzco","country":"Peru"},"DZO":{"name":"Santa Bernardina International Airport","city":"Durazno","country":"Uruguay"},"MVD":{"name":"Carrasco International /General C L Berisso Airport","city":"Montevideo","country":"Uruguay"},"STY":{"name":"Nueva Hesperides International Airport","city":"Salto","country":"Uruguay"},"AGV":{"name":"Oswaldo Guevara Mujica Airport","city":"Acarigua","country":"Venezuela"},"AAO":{"name":"Anaco Airport","city":"Anaco","country":"Venezuela"},"BLA":{"name":"General José Antonio Anzoategui International Airport","city":"Barcelona","country":"Venezuela"},"BNS":{"name":"Barinas Airport","city":"Barinas","country":"Venezuela"},"BRM":{"name":"Barquisimeto International Airport","city":"Barquisimeto","country":"Venezuela"},"CBL":{"name":"Aeropuerto \"\"General Tomas de Heres\"\". Ciudad Bolivar","city":"Ciudad Bolivar","country":"Venezuela"},"CXA":{"name":"Caicara del Orinoco Airport","city":"Caicara De Orinoco","country":"Venezuela"},"CLZ":{"name":"Calabozo Airport","city":"Calabozo","country":"Venezuela"},"CAJ":{"name":"Canaima Airport","city":"Canaima","country":"Venezuela"},"VCR":{"name":"Carora Airport","city":"Carora","country":"Venezuela"},"CUP":{"name":"General Francisco Bermúdez Airport","city":"Carupano","country":"Venezuela"},"CZE":{"name":"José Leonardo Chirinos Airport","city":"Coro","country":"Venezuela"},"CUM":{"name":"Cumaná (Antonio José de Sucre) Airport","city":"Cumana","country":"Venezuela"},"EOR":{"name":"El Dorado Airport","city":"El Dorado","country":"Venezuela"},"EOZ":{"name":"Elorza Airport","city":"Elorza","country":"Venezuela"},"GDO":{"name":"Guasdalito Airport","city":"Guasdualito","country":"Venezuela"},"GUI":{"name":"Guiria Airport","city":"Guiria","country":"Venezuela"},"GUQ":{"name":"Guanare Airport","city":"Guanare","country":"Venezuela"},"HGE":{"name":"Higuerote Airport","city":"Higuerote","country":"Venezuela"},"ICC":{"name":"Andrés Miguel Salazar Marcano Airport","city":"Isla De Coche","country":"Venezuela"},"LSP":{"name":"Josefa Camejo International Airport","city":"Paraguana","country":"Venezuela"},"LFR":{"name":"La Fria Airport","city":"La Fria","country":"Venezuela"},"MAR":{"name":"La Chinita International Airport","city":"Maracaibo","country":"Venezuela"},"MRD":{"name":"Alberto Carnevalli Airport","city":"Merida","country":"Venezuela"},"PMV":{"name":"Del Caribe Santiago Mariño International Airport","city":"Porlamar","country":"Venezuela"},"CCS":{"name":"Simón Bolívar International Airport","city":"Caracas","country":"Venezuela"},"MUN":{"name":"Maturín Airport","city":"Maturin","country":"Venezuela"},"PYH":{"name":"Cacique Aramare Airport","city":"Puerto Ayacucho","country":"Venezuela"},"PBL":{"name":"General Bartolome Salom International Airport","city":"Puerto Cabello","country":"Venezuela"},"SCI":{"name":"Paramillo Airport","city":"San Cristobal","country":"Venezuela"},"PZO":{"name":"General Manuel Carlos Piar International Airport","city":"Guayana","country":"Venezuela"},"PTM":{"name":"Palmarito Airport","city":"Palmarito","country":"Venezuela"},"SVZ":{"name":"San Antonio Del Tachira Airport","city":"San Antonio","country":"Venezuela"},"SBB":{"name":"Santa Bárbara de Barinas Airport","city":"Santa Barbara","country":"Venezuela"},"SNV":{"name":"Santa Elena de Uairen Airport","city":"Santa Ana De Uairen","country":"Venezuela"},"STD":{"name":"Mayor Buenaventura Vivas International Airport","city":"Santo Domingo","country":"Venezuela"},"SNF":{"name":"Sub Teniente Nestor Arias Airport","city":"San Felipe","country":"Venezuela"},"SFD":{"name":"San Fernando De Apure Airport","city":"San Fernando De Apure","country":"Venezuela"},"SOM":{"name":"San Tomé Airport","city":"San Tome","country":"Venezuela"},"STB":{"name":"Santa Bárbara del Zulia Airport","city":"Santa Barbara","country":"Venezuela"},"TUV":{"name":"Tucupita Airport","city":"Tucupita","country":"Venezuela"},"TMO":{"name":"Tumeremo Airport","city":"Tumeremo","country":"Venezuela"},"VLN":{"name":"Arturo Michelena International Airport","city":"Valencia","country":"Venezuela"},"VLV":{"name":"Dr. Antonio Nicolás Briceño Airport","city":"Valera","country":"Venezuela"},"VDP":{"name":"Valle de La Pascua Airport","city":"Valle De La Pascua","country":"Venezuela"},"LTM":{"name":"Lethem Airport","city":"Lethem","country":"Guyana"},"ANU":{"name":"V.C. Bird International Airport","city":"Antigua","country":"Antigua and Barbuda"},"BGI":{"name":"Sir Grantley Adams International Airport","city":"Bridgetown","country":"Barbados"},"DCF":{"name":"Canefield Airport","city":"Canefield","country":"Dominica"},"DOM":{"name":"Douglas-Charles Airport","city":"Dominica","country":"Dominica"},"FDF":{"name":"Martinique Aimé Césaire International Airport","city":"Fort-de-france","country":"Martinique"},"SFG":{"name":"L'Espérance Airport","city":"St. Martin","country":"Guadeloupe"},"PTP":{"name":"Pointe-à-Pitre Le Raizet","city":"Pointe-a-pitre","country":"Guadeloupe"},"GND":{"name":"Point Salines International Airport","city":"Point Salines","country":"Grenada"},"STT":{"name":"Cyril E. King Airport","city":"St. Thomas","country":"Virgin Islands"},"STX":{"name":"Henry E Rohlsen Airport","city":"St. Croix Island","country":"Virgin Islands"},"BQN":{"name":"Rafael Hernandez Airport","city":"Aguadilla","country":"Puerto Rico"},"FAJ":{"name":"Diego Jimenez Torres Airport","city":"Fajardo","country":"Puerto Rico"},"SIG":{"name":"Fernando Luis Ribas Dominicci Airport","city":"San Juan","country":"Puerto Rico"},"MAZ":{"name":"Eugenio Maria De Hostos Airport","city":"Mayaguez","country":"Puerto Rico"},"PSE":{"name":"Mercedita Airport","city":"Ponce","country":"Puerto Rico"},"SJU":{"name":"Luis Munoz Marin International Airport","city":"San Juan","country":"Puerto Rico"},"SKB":{"name":"Robert L. Bradshaw International Airport","city":"Basse Terre","country":"Saint Kitts and Nevis"},"SLU":{"name":"George F. L. Charles Airport","city":"Castries","country":"Saint Lucia"},"UVF":{"name":"Hewanorra International Airport","city":"Hewandorra","country":"Saint Lucia"},"AUA":{"name":"Queen Beatrix International Airport","city":"Oranjestad","country":"Aruba"},"BON":{"name":"Flamingo International Airport","city":"Kralendijk","country":"Netherlands Antilles"},"CUR":{"name":"Hato International Airport","city":"Willemstad","country":"Netherlands Antilles"},"EUX":{"name":"F. D. Roosevelt Airport","city":"Oranjestad","country":"Netherlands Antilles"},"SXM":{"name":"Princess Juliana International Airport","city":"Philipsburg","country":"Netherlands Antilles"},"AXA":{"name":"Clayton J Lloyd International Airport","city":"The Valley","country":"Anguilla"},"TAB":{"name":"Tobago-Crown Point Airport","city":"Scarborough","country":"Trinidad and Tobago"},"POS":{"name":"Piarco International Airport","city":"Port-of-spain","country":"Trinidad and Tobago"},"EIS":{"name":"Terrance B. Lettsome International Airport","city":"Tortola","country":"British Virgin Islands"},"CIW":{"name":"Canouan Airport","city":"Canouan Island","country":"Saint Vincent and the Grenadines"},"MQS":{"name":"Mustique Airport","city":"Mustique","country":"Saint Vincent and the Grenadines"},"SVD":{"name":"Argyle International Airport","city":"Kingstown","country":"Saint Vincent and the Grenadines"},"ALA":{"name":"Almaty Airport","city":"Alma-ata","country":"Kazakhstan"},"BXH":{"name":"Balkhash Airport","city":"Balkhash","country":"Kazakhstan"},"TSE":{"name":"Astana International Airport","city":"Tselinograd","country":"Kazakhstan"},"DMB":{"name":"Taraz Airport","city":"Dzhambul","country":"Kazakhstan"},"FRU":{"name":"Manas International Airport","city":"Bishkek","country":"Kyrgyzstan"},"OSS":{"name":"Osh Airport","city":"Osh","country":"Kyrgyzstan"},"CIT":{"name":"Shymkent Airport","city":"Chimkent","country":"Kazakhstan"},"URA":{"name":"Uralsk Airport","city":"Uralsk","country":"Kazakhstan"},"PWQ":{"name":"Pavlodar Airport","city":"Pavlodar","country":"Kazakhstan"},"PLX":{"name":"Semipalatinsk Airport","city":"Semiplatinsk","country":"Kazakhstan"},"AKX":{"name":"Aktobe Airport","city":"Aktyubinsk","country":"Kazakhstan"},"GYD":{"name":"Heydar Aliyev International Airport","city":"Baku","country":"Azerbaijan"},"YKS":{"name":"Yakutsk Airport","city":"Yakutsk","country":"Russia"},"MJZ":{"name":"Mirny Airport","city":"Mirnyj","country":"Russia"},"BQS":{"name":"Ignatyevo Airport","city":"Blagoveschensk","country":"Russia"},"KHV":{"name":"Khabarovsk-Novy Airport","city":"Khabarovsk","country":"Russia"},"PVS":{"name":"Provideniya Bay Airport","city":"Provideniya Bay","country":"Russia"},"GDX":{"name":"Sokol Airport","city":"Magadan","country":"Russia"},"PWE":{"name":"Pevek Airport","city":"Pevek","country":"Russia"},"PKC":{"name":"Yelizovo Airport","city":"Petropavlovsk","country":"Russia"},"UUS":{"name":"Yuzhno-Sakhalinsk Airport","city":"Yuzhno-sakhalinsk","country":"Russia"},"VVO":{"name":"Vladivostok International Airport","city":"Vladivostok","country":"Russia"},"HTA":{"name":"Chita-Kadala Airport","city":"Chita","country":"Russia"},"BTK":{"name":"Bratsk Airport","city":"Bratsk","country":"Russia"},"IKT":{"name":"Irkutsk Airport","city":"Irkutsk","country":"Russia"},"UUD":{"name":"Ulan-Ude Airport (Mukhino)","city":"Ulan-ude","country":"Russia"},"KBP":{"name":"Boryspil International Airport","city":"Kiev","country":"Ukraine"},"DOK":{"name":"Donetsk International Airport","city":"Donetsk","country":"Ukraine"},"DNK":{"name":"Dnipropetrovsk International Airport","city":"Dnepropetrovsk","country":"Ukraine"},"SIP":{"name":"Simferopol International Airport","city":"Simferopol","country":"Ukraine"},"IEV":{"name":"Kiev Zhuliany International Airport","city":"Kiev","country":"Ukraine"},"LWO":{"name":"Lviv International Airport","city":"Lvov","country":"Ukraine"},"ODS":{"name":"Odessa International Airport","city":"Odessa","country":"Ukraine"},"LED":{"name":"Pulkovo Airport","city":"St. Petersburg","country":"Russia"},"MMK":{"name":"Murmansk Airport","city":"Murmansk","country":"Russia"},"GME":{"name":"Gomel Airport","city":"Gomel","country":"Belarus"},"VTB":{"name":"Vitebsk Vostochny Airport","city":"Vitebsk","country":"Belarus"},"KGD":{"name":"Khrabrovo Airport","city":"Kaliningrad","country":"Russia"},"MHP":{"name":"Minsk 1 Airport","city":"Minsk","country":"Belarus"},"MSQ":{"name":"Minsk National Airport","city":"Minsk 2","country":"Belarus"},"ABA":{"name":"Abakan Airport","city":"Abakan","country":"Russia"},"BAX":{"name":"Barnaul Airport","city":"Barnaul","country":"Russia"},"KEJ":{"name":"Kemerovo Airport","city":"Kemorovo","country":"Russia"},"OMS":{"name":"Omsk Central Airport","city":"Omsk","country":"Russia"},"KRR":{"name":"Krasnodar Pashkovsky International Airport","city":"Krasnodar","country":"Russia"},"MCX":{"name":"Uytash Airport","city":"Makhachkala","country":"Russia"},"MRV":{"name":"Mineralnyye Vody Airport","city":"Mineralnye Vody","country":"Russia"},"STW":{"name":"Stavropol Shpakovskoye Airport","city":"Stavropol","country":"Russia"},"ROV":{"name":"Platov International Airport","city":"Rostov","country":"Russia"},"AER":{"name":"Sochi International Airport","city":"Sochi","country":"Russia"},"ASF":{"name":"Astrakhan Airport","city":"Astrakhan","country":"Russia"},"VOG":{"name":"Volgograd International Airport","city":"Volgograd","country":"Russia"},"CEK":{"name":"Chelyabinsk Balandino Airport","city":"Chelyabinsk","country":"Russia"},"MQF":{"name":"Magnitogorsk International Airport","city":"Magnetiogorsk","country":"Russia"},"NJC":{"name":"Nizhnevartovsk Airport","city":"Nizhnevartovsk","country":"Russia"},"PEE":{"name":"Bolshoye Savino Airport","city":"Perm","country":"Russia"},"SGC":{"name":"Surgut Airport","city":"Surgut","country":"Russia"},"SVX":{"name":"Koltsovo Airport","city":"Yekaterinburg","country":"Russia"},"ASB":{"name":"Ashgabat International Airport","city":"Ashkhabad","country":"Turkmenistan"},"KRW":{"name":"Turkmenbashi Airport","city":"Krasnovodsk","country":"Turkmenistan"},"CRZ":{"name":"Turkmenabat Airport","city":"Chardzhou","country":"Turkmenistan"},"DYU":{"name":"Dushanbe Airport","city":"Dushanbe","country":"Tajikistan"},"BHK":{"name":"Bukhara Airport","city":"Bukhara","country":"Uzbekistan"},"SKD":{"name":"Samarkand Airport","city":"Samarkand","country":"Uzbekistan"},"TAS":{"name":"Tashkent International Airport","city":"Tashkent","country":"Uzbekistan"},"BZK":{"name":"Bryansk Airport","city":"Bryansk","country":"Russia"},"SVO":{"name":"Sheremetyevo International Airport","city":"Moscow","country":"Russia"},"KLD":{"name":"Migalovo Air Base","city":"Tver","country":"Russia"},"VOZ":{"name":"Voronezh International Airport","city":"Voronezh","country":"Russia"},"VKO":{"name":"Vnukovo International Airport","city":"Moscow","country":"Russia"},"SCW":{"name":"Syktyvkar Airport","city":"Syktyvkar","country":"Russia"},"KZN":{"name":"Kazan International Airport","city":"Kazan","country":"Russia"},"REN":{"name":"Orenburg Central Airport","city":"Orenburg","country":"Russia"},"UFA":{"name":"Ufa International Airport","city":"Ufa","country":"Russia"},"KUF":{"name":"Kurumoch International Airport","city":"Samara","country":"Russia"},"AMD":{"name":"Sardar Vallabhbhai Patel International Airport","city":"Ahmedabad","country":"India"},"AKD":{"name":"Akola Airport","city":"Akola","country":"India"},"IXU":{"name":"Aurangabad Airport","city":"Aurangabad","country":"India"},"BOM":{"name":"Chhatrapati Shivaji International Airport","city":"Mumbai","country":"India"},"PAB":{"name":"Bilaspur Airport","city":"Bilaspur","country":"India"},"BHJ":{"name":"Bhuj Airport","city":"Bhuj","country":"India"},"IXG":{"name":"Belgaum Airport","city":"Belgaum","country":"India"},"BDQ":{"name":"Vadodara Airport","city":"Baroda","country":"India"},"BHO":{"name":"Raja Bhoj International Airport","city":"Bhopal","country":"India"},"BHU":{"name":"Bhavnagar Airport","city":"Bhaunagar","country":"India"},"NMB":{"name":"Daman Airport","city":"Daman","country":"India"},"GUX":{"name":"Guna Airport","city":"Guna","country":"India"},"GOI":{"name":"Dabolim Airport","city":"Goa","country":"India"},"IDR":{"name":"Devi Ahilyabai Holkar Airport","city":"Indore","country":"India"},"JLR":{"name":"Jabalpur Airport","city":"Jabalpur","country":"India"},"JGA":{"name":"Jamnagar Airport","city":"Jamnagar","country":"India"},"IXY":{"name":"Kandla Airport","city":"Kandla","country":"India"},"HJR":{"name":"Khajuraho Airport","city":"Khajuraho","country":"India"},"KLH":{"name":"Kolhapur Airport","city":"Kolhapur","country":"India"},"IXK":{"name":"Keshod Airport","city":"Keshod","country":"India"},"NAG":{"name":"Dr. Babasaheb Ambedkar International Airport","city":"Nagpur","country":"India"},"ISK":{"name":"Nashik Airport","city":"Nasik Road","country":"India"},"PNQ":{"name":"Pune Airport","city":"Pune","country":"India"},"PBD":{"name":"Porbandar Airport","city":"Porbandar","country":"India"},"RAJ":{"name":"Rajkot Airport","city":"Rajkot","country":"India"},"RPR":{"name":"Raipur Airport","city":"Raipur","country":"India"},"SSE":{"name":"Solapur Airport","city":"Sholapur","country":"India"},"STV":{"name":"Surat Airport","city":"Surat","country":"India"},"UDR":{"name":"Maharana Pratap Airport","city":"Udaipur","country":"India"},"CMB":{"name":"Bandaranaike International Colombo Airport","city":"Colombo","country":"Sri Lanka"},"ACJ":{"name":"Anuradhapura Air Force Base","city":"Anuradhapura","country":"Sri Lanka"},"BTC":{"name":"Batticaloa Airport","city":"Batticaloa","country":"Sri Lanka"},"RML":{"name":"Colombo Ratmalana Airport","city":"Colombo","country":"Sri Lanka"},"ADP":{"name":"Ampara Airport","city":"Galoya","country":"Sri Lanka"},"JAF":{"name":"Kankesanturai Airport","city":"Jaffna","country":"Sri Lanka"},"TRR":{"name":"China Bay Airport","city":"Trinciomalee","country":"Sri Lanka"},"KZC":{"name":"Kampong Chhnang Airport","city":"Kompong Chnang","country":"Cambodia"},"PNH":{"name":"Phnom Penh International Airport","city":"Phnom-penh","country":"Cambodia"},"REP":{"name":"Siem Reap International Airport","city":"Siem-reap","country":"Cambodia"},"TNX":{"name":"Stung Treng Airport","city":"Stung Treng","country":"Cambodia"},"IXV":{"name":"Along Airport","city":"Along","country":"India"},"IXA":{"name":"Agartala Airport","city":"Agartala","country":"India"},"AJL":{"name":"Lengpui Airport","city":"Aizwal","country":"India"},"IXB":{"name":"Bagdogra Airport","city":"Baghdogra","country":"India"},"BBI":{"name":"Biju Patnaik Airport","city":"Bhubaneswar","country":"India"},"CCU":{"name":"Netaji Subhash Chandra Bose International Airport","city":"Kolkata","country":"India"},"COH":{"name":"Cooch Behar Airport","city":"Cooch-behar","country":"India"},"DBD":{"name":"Dhanbad Airport","city":"Dhanbad","country":"India"},"GAY":{"name":"Gaya Airport","city":"Gaya","country":"India"},"IMF":{"name":"Imphal Airport","city":"Imphal","country":"India"},"IXW":{"name":"Sonari Airport","city":"Jamshedpur","country":"India"},"JRH":{"name":"Jorhat Airport","city":"Jorhat","country":"India"},"IXH":{"name":"Kailashahar Airport","city":"Kailashahar","country":"India"},"IXS":{"name":"Silchar Airport","city":"Silchar","country":"India"},"IXI":{"name":"North Lakhimpur Airport","city":"Lilabari","country":"India"},"DIB":{"name":"Dibrugarh Airport","city":"Mohanbari","country":"India"},"MZU":{"name":"Muzaffarpur Airport","city":"Mazuffarpur","country":"India"},"PAT":{"name":"Lok Nayak Jayaprakash Airport","city":"Patina","country":"India"},"IXR":{"name":"Birsa Munda Airport","city":"Ranchi","country":"India"},"RRK":{"name":"Rourkela Airport","city":"Rourkela","country":"India"},"VTZ":{"name":"Vishakhapatnam Airport","city":"Vishakhapatnam","country":"India"},"ZER":{"name":"Ziro Airport","city":"Zero","country":"India"},"CXB":{"name":"Cox's Bazar Airport","city":"Cox's Bazar","country":"Bangladesh"},"CGP":{"name":"Shah Amanat International Airport","city":"Chittagong","country":"Bangladesh"},"IRD":{"name":"Ishurdi Airport","city":"Ishurdi","country":"Bangladesh"},"JSR":{"name":"Jessore Airport","city":"Jessore","country":"Bangladesh"},"RJH":{"name":"Shah Mokhdum Airport","city":"Rajshahi","country":"Bangladesh"},"SPD":{"name":"Saidpur Airport","city":"Saidpur","country":"Bangladesh"},"ZYL":{"name":"Osmany International Airport","city":"Sylhet Osmani","country":"Bangladesh"},"DAC":{"name":"Hazrat Shahjalal International Airport","city":"Dhaka","country":"Bangladesh"},"HKG":{"name":"Hong Kong International Airport","city":"Hong Kong","country":"Hong Kong"},"AGR":{"name":"Agra Airport","city":"Agra","country":"India"},"IXD":{"name":"Allahabad Airport","city":"Allahabad","country":"India"},"ATQ":{"name":"Sri Guru Ram Dass Jee International Airport","city":"Amritsar","country":"India"},"BKB":{"name":"Nal Airport","city":"Bikaner","country":"India"},"VNS":{"name":"Lal Bahadur Shastri Airport","city":"Varanasi","country":"India"},"KUU":{"name":"Kullu Manali Airport","city":"Kulu","country":"India"},"BUP":{"name":"Bhatinda Air Force Station","city":"Bhatinda","country":"India"},"BEK":{"name":"Bareilly Air Force Station","city":"Bareilly","country":"India"},"IXC":{"name":"Chandigarh Airport","city":"Chandigarh","country":"India"},"KNU":{"name":"Kanpur Airport","city":"Kanpur","country":"India"},"DED":{"name":"Dehradun Airport","city":"Dehra Dun","country":"India"},"DEL":{"name":"Indira Gandhi International Airport","city":"Delhi","country":"India"},"GWL":{"name":"Gwalior Airport","city":"Gwalior","country":"India"},"HSS":{"name":"Hissar Airport","city":"Hissar","country":"India"},"JDH":{"name":"Jodhpur Airport","city":"Jodhpur","country":"India"},"JAI":{"name":"Jaipur International Airport","city":"Jaipur","country":"India"},"JSA":{"name":"Jaisalmer Airport","city":"Jaisalmer","country":"India"},"IXJ":{"name":"Jammu Airport","city":"Jammu","country":"India"},"KTU":{"name":"Kota Airport","city":"Kota","country":"India"},"LUH":{"name":"Ludhiana Airport","city":"Ludhiaha","country":"India"},"IXL":{"name":"Leh Kushok Bakula Rimpochee Airport","city":"Leh","country":"India"},"LKO":{"name":"Chaudhary Charan Singh International Airport","city":"Lucknow","country":"India"},"IXP":{"name":"Pathankot Airport","city":"Pathankot","country":"India"},"PGH":{"name":"Pantnagar Airport","city":"Nainital","country":"India"},"SXR":{"name":"Sheikh ul Alam Airport","city":"Srinagar","country":"India"},"TNI":{"name":"Satna Airport","city":"Satna","country":"India"},"LPQ":{"name":"Luang Phabang International Airport","city":"Luang Prabang","country":"Laos"},"PKZ":{"name":"Pakse International Airport","city":"Pakse","country":"Laos"},"ZVK":{"name":"Savannakhet Airport","city":"Savannakhet","country":"Laos"},"NEU":{"name":"Sam Neua Airport","city":"Sam Neua","country":"Laos"},"VTE":{"name":"Wattay International Airport","city":"Vientiane","country":"Laos"},"MFM":{"name":"Macau International Airport","city":"Macau","country":"Macau"},"BWA":{"name":"Gautam Buddha Airport","city":"Bhairawa","country":"Nepal"},"JKR":{"name":"Janakpur Airport","city":"Janakpur","country":"Nepal"},"KTM":{"name":"Tribhuvan International Airport","city":"Kathmandu","country":"Nepal"},"PKR":{"name":"Pokhara Airport","city":"Pokhara","country":"Nepal"},"SIF":{"name":"Simara Airport","city":"Simara","country":"Nepal"},"BIR":{"name":"Biratnagar Airport","city":"Biratnagar","country":"Nepal"},"AGX":{"name":"Agatti Airport","city":"Agatti Island","country":"India"},"BLR":{"name":"Kempegowda International Airport","city":"Bangalore","country":"India"},"BEP":{"name":"Bellary Airport","city":"Bellary","country":"India"},"VGA":{"name":"Vijayawada Airport","city":"Vijayawada","country":"India"},"CJB":{"name":"Coimbatore International Airport","city":"Coimbatore","country":"India"},"COK":{"name":"Cochin International Airport","city":"Kochi","country":"India"},"CCJ":{"name":"Calicut International Airport","city":"Calicut","country":"India"},"CDP":{"name":"Kadapa Airport","city":"Cuddapah","country":"India"},"CBD":{"name":"Car Nicobar Air Force Station","city":"Carnicobar","country":"India"},"BPM":{"name":"Begumpet Airport","city":"Hyderabad","country":"India"},"IXM":{"name":"Madurai Airport","city":"Madurai","country":"India"},"IXE":{"name":"Mangalore International Airport","city":"Mangalore","country":"India"},"MAA":{"name":"Chennai International Airport","city":"Madras","country":"India"},"IXZ":{"name":"Vir Savarkar International Airport","city":"Port Blair","country":"India"},"PNY":{"name":"Pondicherry Airport","city":"Pendicherry","country":"India"},"RJA":{"name":"Rajahmundry Airport","city":"Rajahmundry","country":"India"},"SXV":{"name":"Salem Airport","city":"Salem","country":"India"},"TJV":{"name":"Tanjore Air Force Base","city":"Tanjore","country":"India"},"TIR":{"name":"Tirupati Airport","city":"Tirupeti","country":"India"},"TRZ":{"name":"Tiruchirapally Civil Airport Airport","city":"Tiruchirappalli","country":"India"},"TRV":{"name":"Trivandrum International Airport","city":"Trivandrum","country":"India"},"PBH":{"name":"Paro Airport","city":"Thimphu","country":"Bhutan"},"MLE":{"name":"Malé International Airport","city":"Male","country":"Maldives"},"DMK":{"name":"Don Mueang International Airport","city":"Bangkok","country":"Thailand"},"KDT":{"name":"Kamphaeng Saen Airport","city":"Nakhon Pathom","country":"Thailand"},"UTP":{"name":"U-Tapao International Airport","city":"Pattaya","country":"Thailand"},"LPT":{"name":"Lampang Airport","city":"Lampang","country":"Thailand"},"PRH":{"name":"Phrae Airport","city":"Phrae","country":"Thailand"},"HHQ":{"name":"Hua Hin Airport","city":"Prachuap Khiri Khan","country":"Thailand"},"TKH":{"name":"Takhli Airport","city":"Nakhon Sawan","country":"Thailand"},"PHS":{"name":"Phitsanulok Airport","city":"Phitsanulok","country":"Thailand"},"NAW":{"name":"Narathiwat Airport","city":"Narathiwat","country":"Thailand"},"KBV":{"name":"Krabi Airport","city":"Krabi","country":"Thailand"},"SGZ":{"name":"Songkhla Airport","city":"Songkhla","country":"Thailand"},"PAN":{"name":"Pattani Airport","city":"Pattani","country":"Thailand"},"USM":{"name":"Samui Airport","city":"Ko Samui","country":"Thailand"},"HKT":{"name":"Phuket International Airport","city":"Phuket","country":"Thailand"},"UNN":{"name":"Ranong Airport","city":"Ranong","country":"Thailand"},"HDY":{"name":"Hat Yai International Airport","city":"Hat Yai","country":"Thailand"},"TST":{"name":"Trang Airport","city":"Trang","country":"Thailand"},"UTH":{"name":"Udon Thani Airport","city":"Udon Thani","country":"Thailand"},"SNO":{"name":"Sakon Nakhon Airport","city":"Sakon Nakhon","country":"Thailand"},"PXR":{"name":"Surin Airport","city":"Surin","country":"Thailand"},"LOE":{"name":"Loei Airport","city":"Loei","country":"Thailand"},"DAD":{"name":"Da Nang International Airport","city":"Danang","country":"Vietnam"},"HAN":{"name":"Noi Bai International Airport","city":"Hanoi","country":"Vietnam"},"NHA":{"name":"Nha Trang Air Base","city":"Nhatrang","country":"Vietnam"},"HUI":{"name":"Phu Bai Airport","city":"Hue","country":"Vietnam"},"PQC":{"name":"Phu Quoc International Airport","city":"Phuquoc","country":"Vietnam"},"SGN":{"name":"Tan Son Nhat International Airport","city":"Ho Chi Minh City","country":"Vietnam"},"VBA":{"name":"Ann Airport","city":"Ann","country":"Burma"},"NYU":{"name":"Bagan Airport","city":"Bagan","country":"Burma"},"HEH":{"name":"Heho Airport","city":"Heho","country":"Burma"},"HOX":{"name":"Hommalinn Airport","city":"Hommalin","country":"Burma"},"KET":{"name":"Kengtung Airport","city":"Kengtung","country":"Burma"},"KYP":{"name":"Kyaukpyu Airport","city":"Kyaukpyu","country":"Burma"},"LSH":{"name":"Lashio Airport","city":"Lashio","country":"Burma"},"MDL":{"name":"Mandalay International Airport","city":"Mandalay","country":"Burma"},"MGZ":{"name":"Myeik Airport","city":"Myeik","country":"Burma"},"MYT":{"name":"Myitkyina Airport","city":"Myitkyina","country":"Burma"},"MOE":{"name":"Momeik Airport","city":"Momeik","country":"Burma"},"MOG":{"name":"Mong Hsat Airport","city":"Mong Hsat","country":"Burma"},"NMS":{"name":"Namsang Airport","city":"Namsang","country":"Burma"},"PAA":{"name":"Hpa-N Airport","city":"Hpa-an","country":"Burma"},"PBU":{"name":"Putao Airport","city":"Putao","country":"Burma"},"PRU":{"name":"Pyay Airport","city":"Pyay","country":"Burma"},"AKY":{"name":"Sittwe Airport","city":"Sittwe","country":"Burma"},"SNW":{"name":"Thandwe Airport","city":"Thandwe","country":"Burma"},"THL":{"name":"Tachileik Airport","city":"Tachilek","country":"Burma"},"RGN":{"name":"Yangon International Airport","city":"Yangon","country":"Burma"},"UPG":{"name":"Hasanuddin International Airport","city":"Ujung Pandang","country":"Indonesia"},"BIK":{"name":"Frans Kaisiepo Airport","city":"Biak","country":"Indonesia"},"NBX":{"name":"Nabire Airport","city":"Nabire","country":"Indonesia"},"TIM":{"name":"Moses Kilangin Airport","city":"Timika","country":"Indonesia"},"DJJ":{"name":"Sentani International Airport","city":"Jayapura","country":"Indonesia"},"WMX":{"name":"Wamena Airport","city":"Wamena","country":"Indonesia"},"MKQ":{"name":"Mopah Airport","city":"Merauke","country":"Indonesia"},"GTO":{"name":"Jalaluddin Airport","city":"Gorontalo","country":"Indonesia"},"PLW":{"name":"Mutiara Airport","city":"Palu","country":"Indonesia"},"MDC":{"name":"Sam Ratulangi Airport","city":"Manado","country":"Indonesia"},"PSJ":{"name":"Kasiguncu Airport","city":"Poso","country":"Indonesia"},"OTI":{"name":"Pitu Airport","city":"Morotai Island","country":"Indonesia"},"TTE":{"name":"Sultan Khairun Babullah Airport","city":"Ternate","country":"Indonesia"},"LUW":{"name":"Syukuran Aminuddin Amir Airport","city":"Luwuk","country":"Indonesia"},"FKQ":{"name":"Fakfak Airport","city":"Fak Fak","country":"Indonesia"},"KNG":{"name":"Kaimana Airport","city":"Kaimana","country":"Indonesia"},"BXB":{"name":"Babo Airport","city":"Babo","country":"Indonesia"},"MKW":{"name":"Rendani Airport","city":"Manokwari","country":"Indonesia"},"SOQ":{"name":"Dominique Edward Osok Airport","city":"Sorong","country":"Indonesia"},"BTU":{"name":"Bintulu Airport","city":"Bintulu","country":"Malaysia"},"KCH":{"name":"Kuching International Airport","city":"Kuching","country":"Malaysia"},"LMN":{"name":"Limbang Airport","city":"Limbang","country":"Malaysia"},"MUR":{"name":"Marudi Airport","city":"Marudi","country":"Malaysia"},"MYY":{"name":"Miri Airport","city":"Miri","country":"Malaysia"},"SBW":{"name":"Sibu Airport","city":"Sibu","country":"Malaysia"},"LDU":{"name":"Lahad Datu Airport","city":"Lahad Datu","country":"Malaysia"},"BKI":{"name":"Kota Kinabalu International Airport","city":"Kota Kinabalu","country":"Malaysia"},"LBU":{"name":"Labuan Airport","city":"Labuan","country":"Malaysia"},"TWU":{"name":"Tawau Airport","city":"Tawau","country":"Malaysia"},"BWN":{"name":"Brunei International Airport","city":"Bandar Seri Begawan","country":"Brunei"},"PKU":{"name":"Sultan Syarif Kasim Ii (Simpang Tiga) Airport","city":"Pekanbaru","country":"Indonesia"},"DUM":{"name":"Pinang Kampai Airport","city":"Dumai","country":"Indonesia"},"CGK":{"name":"Soekarno-Hatta International Airport","city":"Jakarta","country":"Indonesia"},"GNS":{"name":"Binaka Airport","city":"Gunung Sitoli","country":"Indonesia"},"AEG":{"name":"Aek Godang Airport","city":"Padang Sidempuan","country":"Indonesia"},"PDG":{"name":"Minangkabau International Airport","city":"Padang","country":"Indonesia"},"MES":{"name":"Soewondo Air Force Base","city":"Medan","country":"Indonesia"},"FLZ":{"name":"Dr Ferdinand Lumban Tobing Airport","city":"Sibolga","country":"Indonesia"},"NPO":{"name":"Nanga Pinoh Airport","city":"Nangapinoh","country":"Indonesia"},"KTG":{"name":"Ketapang(Rahadi Usman) Airport","city":"Ketapang","country":"Indonesia"},"PNK":{"name":"Supadio Airport","city":"Pontianak","country":"Indonesia"},"DJB":{"name":"Sultan Thaha Airport","city":"Jambi","country":"Indonesia"},"BKS":{"name":"Fatmawati Soekarno Airport","city":"Bengkulu","country":"Indonesia"},"PLM":{"name":"Sultan Mahmud Badaruddin II Airport","city":"Palembang","country":"Indonesia"},"RGT":{"name":"Japura Airport","city":"Rengat","country":"Indonesia"},"LSX":{"name":"Lhok Sukon Airport","city":"Lhok Sukon","country":"Indonesia"},"BTJ":{"name":"Sultan Iskandar Muda International Airport","city":"Banda Aceh","country":"Indonesia"},"AOR":{"name":"Sultan Abdul Halim Airport","city":"Alor Setar","country":"Malaysia"},"BWH":{"name":"Butterworth Airport","city":"Butterworth","country":"Malaysia"},"KBR":{"name":"Sultan Ismail Petra Airport","city":"Kota Bahru","country":"Malaysia"},"KUA":{"name":"Kuantan Airport","city":"Kuantan","country":"Malaysia"},"KTE":{"name":"Kerteh Airport","city":"Kerteh","country":"Malaysia"},"IPH":{"name":"Sultan Azlan Shah Airport","city":"Ipoh","country":"Malaysia"},"JHB":{"name":"Senai International Airport","city":"Johor Bahru","country":"Malaysia"},"KUL":{"name":"Kuala Lumpur International Airport","city":"Kuala Lumpur","country":"Malaysia"},"LGK":{"name":"Langkawi International Airport","city":"Langkawi","country":"Malaysia"},"MKZ":{"name":"Malacca Airport","city":"Malacca","country":"Malaysia"},"TGG":{"name":"Sultan Mahmud Airport","city":"Kuala Terengganu","country":"Malaysia"},"PEN":{"name":"Penang International Airport","city":"Penang","country":"Malaysia"},"UAI":{"name":"Suai Airport","city":"Suai","country":"East Timor"},"DIL":{"name":"Presidente Nicolau Lobato International Airport","city":"Dili","country":"East Timor"},"BCH":{"name":"Cakung Airport","city":"Baucau","country":"East Timor"},"QPG":{"name":"Paya Lebar Air Base","city":"Paya Lebar","country":"Singapore"},"TGA":{"name":"Tengah Air Base","city":"Tengah","country":"Singapore"},"XSP":{"name":"Seletar Airport","city":"Singapore","country":"Singapore"},"SIN":{"name":"Singapore Changi Airport","city":"Singapore","country":"Singapore"},"ACF":{"name":"Brisbane Archerfield Airport","city":"Brisbane","country":"Australia"},"ABM":{"name":"Northern Peninsula Airport","city":"Amberley","country":"Australia"},"ASP":{"name":"Alice Springs Airport","city":"Alice Springs","country":"Australia"},"BNE":{"name":"Brisbane International Airport","city":"Brisbane","country":"Australia"},"OOL":{"name":"Gold Coast Airport","city":"Coolangatta","country":"Australia"},"CNS":{"name":"Cairns International Airport","city":"Cairns","country":"Australia"},"CTL":{"name":"Charleville Airport","city":"Charlieville","country":"Australia"},"ISA":{"name":"Mount Isa Airport","city":"Mount Isa","country":"Australia"},"MCY":{"name":"Sunshine Coast Airport","city":"Maroochydore","country":"Australia"},"MKY":{"name":"Mackay Airport","city":"Mackay","country":"Australia"},"PPP":{"name":"Proserpine Whitsunday Coast Airport","city":"Prosserpine","country":"Australia"},"ROK":{"name":"Rockhampton Airport","city":"Rockhampton","country":"Australia"},"TSV":{"name":"Townsville Airport","city":"Townsville","country":"Australia"},"WEI":{"name":"Weipa Airport","city":"Weipa","country":"Australia"},"AVV":{"name":"Avalon Airport","city":"Avalon","country":"Australia"},"ABX":{"name":"Albury Airport","city":"Albury","country":"Australia"},"MEB":{"name":"Melbourne Essendon Airport","city":"Melbourne","country":"Australia"},"HBA":{"name":"Hobart International Airport","city":"Hobart","country":"Australia"},"LST":{"name":"Launceston Airport","city":"Launceston","country":"Australia"},"MBW":{"name":"Melbourne Moorabbin Airport","city":"Melbourne","country":"Australia"},"MEL":{"name":"Melbourne International Airport","city":"Melbourne","country":"Australia"},"ADL":{"name":"Adelaide International Airport","city":"Adelaide","country":"Australia"},"JAD":{"name":"Perth Jandakot Airport","city":"Perth","country":"Australia"},"KTA":{"name":"Karratha Airport","city":"Karratha","country":"Australia"},"KGI":{"name":"Kalgoorlie Boulder Airport","city":"Kalgoorlie","country":"Australia"},"KNX":{"name":"Kununurra Airport","city":"Kununurra","country":"Australia"},"LEA":{"name":"Learmonth Airport","city":"Learmonth","country":"Australia"},"PHE":{"name":"Port Hedland International Airport","city":"Port Hedland","country":"Australia"},"PER":{"name":"Perth International Airport","city":"Perth","country":"Australia"},"UMR":{"name":"Woomera Airfield","city":"Woomera","country":"Australia"},"XCH":{"name":"Christmas Island Airport","city":"Christmas Island","country":"Christmas Island"},"BWU":{"name":"Sydney Bankstown Airport","city":"Sydney","country":"Australia"},"CBR":{"name":"Canberra International Airport","city":"Canberra","country":"Australia"},"CFS":{"name":"Coffs Harbour Airport","city":"Coff's Harbour","country":"Australia"},"CDU":{"name":"Camden Airport","city":"Camden","country":"Australia"},"DBO":{"name":"Dubbo City Regional Airport","city":"Dubbo","country":"Australia"},"NLK":{"name":"Norfolk Island International Airport","city":"Norfolk Island","country":"Norfolk Island"},"XRH":{"name":"RAAF Base Richmond","city":"Richmond","country":"Australia"},"SYD":{"name":"Sydney Kingsford Smith International Airport","city":"Sydney","country":"Australia"},"TMW":{"name":"Tamworth Airport","city":"Tamworth","country":"Australia"},"WGA":{"name":"Wagga Wagga City Airport","city":"Wagga Wagga","country":"Australia"},"PEK":{"name":"Beijing Capital International Airport","city":"Beijing","country":"China"},"HLD":{"name":"Dongshan Airport","city":"Hailar","country":"China"},"TSN":{"name":"Tianjin Binhai International Airport","city":"Tianjin","country":"China"},"TYN":{"name":"Taiyuan Wusu Airport","city":"Taiyuan","country":"China"},"CAN":{"name":"Guangzhou Baiyun International Airport","city":"Guangzhou","country":"China"},"CSX":{"name":"Changsha Huanghua International Airport","city":"Changcha","country":"China"},"KWL":{"name":"Guilin Liangjiang International Airport","city":"Guilin","country":"China"},"NNG":{"name":"Nanning Wuxu Airport","city":"Nanning","country":"China"},"SZX":{"name":"Shenzhen Bao'an International Airport","city":"Shenzhen","country":"China"},"CGO":{"name":"Zhengzhou Xinzheng International Airport","city":"Zhengzhou","country":"China"},"WUH":{"name":"Wuhan Tianhe International Airport","city":"Wuhan","country":"China"},"FNJ":{"name":"Pyongyang Sunan International Airport","city":"Pyongyang","country":"North Korea"},"LHW":{"name":"Lanzhou Zhongchuan Airport","city":"Lanzhou","country":"China"},"XIY":{"name":"Xi'an Xianyang International Airport","city":"Xi'an","country":"China"},"ULN":{"name":"Chinggis Khaan International Airport","city":"Ulan Bator","country":"Mongolia"},"JHG":{"name":"Xishuangbanna Gasa Airport","city":"Jinghonggasa","country":"China"},"KMG":{"name":"Kunming Changshui International Airport","city":"Kunming","country":"China"},"XMN":{"name":"Xiamen Gaoqi International Airport","city":"Xiamen","country":"China"},"KHN":{"name":"Nanchang Changbei International Airport","city":"Nanchang","country":"China"},"FOC":{"name":"Fuzhou Changle International Airport","city":"Fuzhou","country":"China"},"HGH":{"name":"Hangzhou Xiaoshan International Airport","city":"Hangzhou","country":"China"},"NGB":{"name":"Ningbo Lishe International Airport","city":"Ninbo","country":"China"},"NKG":{"name":"Nanjing Lukou Airport","city":"Nanjing","country":"China"},"HFE":{"name":"Hefei Luogang International Airport","city":"Hefei","country":"China"},"TAO":{"name":"Liuting Airport","city":"Qingdao","country":"China"},"SHA":{"name":"Shanghai Hongqiao International Airport","city":"Shanghai","country":"China"},"YNT":{"name":"Yantai Laishan Airport","city":"Yantai","country":"China"},"CKG":{"name":"Chongqing Jiangbei International Airport","city":"Chongqing","country":"China"},"KWE":{"name":"Longdongbao Airport","city":"Guiyang","country":"China"},"CTU":{"name":"Chengdu Shuangliu International Airport","city":"Chengdu","country":"China"},"XIC":{"name":"Xichang Qingshan Airport","city":"Xichang","country":"China"},"KHG":{"name":"Kashgar Airport","city":"Kashi","country":"China"},"HTN":{"name":"Hotan Airport","city":"Hotan","country":"China"},"URC":{"name":"Ürümqi Diwopu International Airport","city":"Urumqi","country":"China"},"HRB":{"name":"Taiping Airport","city":"Harbin","country":"China"},"MDG":{"name":"Mudanjiang Hailang International Airport","city":"Mudanjiang","country":"China"},"DLC":{"name":"Zhoushuizi Airport","city":"Dalian","country":"China"},"PVG":{"name":"Shanghai Pudong International Airport","city":"Shanghai","country":"China"},"TOD":{"name":"Pulau Tioman Airport","city":"Tioman","country":"Malaysia"},"SZB":{"name":"Sultan Abdul Aziz Shah International Airport","city":"Kuala Lumpur","country":"Malaysia"},"NTQ":{"name":"Noto Airport","city":"Wajima","country":"Japan"},"HBE":{"name":"Borg El Arab International Airport","city":"Alexandria","country":"Egypt"},"BTI":{"name":"Barter Island LRRS Airport","city":"Barter Island","country":"United States"},"LUR":{"name":"Cape Lisburne LRRS Airport","city":"Cape Lisburne","country":"United States"},"PIZ":{"name":"Point Lay LRRS Airport","city":"Point Lay","country":"United States"},"ITO":{"name":"Hilo International Airport","city":"Hilo","country":"United States"},"ORL":{"name":"Orlando Executive Airport","city":"Orlando","country":"United States"},"BTT":{"name":"Bettles Airport","city":"Bettles","country":"United States"},"UTO":{"name":"Indian Mountain LRRS Airport","city":"Indian Mountains","country":"United States"},"FYU":{"name":"Fort Yukon Airport","city":"Fort Yukon","country":"United States"},"SVW":{"name":"Sparrevohn LRRS Airport","city":"Sparrevohn","country":"United States"},"FRN":{"name":"Bryant Army Heliport","city":"Fort Richardson","country":"United States"},"TLJ":{"name":"Tatalina LRRS Airport","city":"Tatalina","country":"United States"},"CZF":{"name":"Cape Romanzof LRRS Airport","city":"Cape Romanzof","country":"United States"},"BED":{"name":"Laurence G Hanscom Field","city":"Bedford","country":"United States"},"SNP":{"name":"St Paul Island Airport","city":"St. Paul Island","country":"United States"},"EHM":{"name":"Cape Newenham LRRS Airport","city":"Cape Newenham","country":"United States"},"STG":{"name":"St George Airport","city":"Point Barrow","country":"United States"},"ILI":{"name":"Iliamna Airport","city":"Iliamna","country":"United States"},"PTU":{"name":"Platinum Airport","city":"Port Moller","country":"United States"},"BMX":{"name":"Big Mountain Airport","city":"Big Mountain","country":"United States"},"OSC":{"name":"Oscoda Wurtsmith Airport","city":"Oscoda","country":"United States"},"OAR":{"name":"Marina Municipal Airport","city":"Fort Ord","country":"United States"},"MHR":{"name":"Sacramento Mather Airport","city":"Sacramento","country":"United States"},"BYS":{"name":"Bicycle Lake Army Air Field","city":"Fort Irwin","country":"United States"},"FSM":{"name":"Fort Smith Regional Airport","city":"Fort Smith","country":"United States"},"MRI":{"name":"Merrill Field","city":"Anchorage","country":"United States"},"GNT":{"name":"Grants-Milan Municipal Airport","city":"Grants","country":"United States"},"PNC":{"name":"Ponca City Regional Airport","city":"Ponca City","country":"United States"},"SVN":{"name":"Hunter Army Air Field","city":"Hunter Aaf","country":"United States"},"GFK":{"name":"Grand Forks International Airport","city":"Grand Forks","country":"United States"},"NSE":{"name":"Whiting Field Naval Air Station - North","city":"Milton","country":"United States"},"HNM":{"name":"Hana Airport","city":"Hana","country":"United States"},"PRC":{"name":"Ernest A. Love Field","city":"Prescott","country":"United States"},"TTN":{"name":"Trenton Mercer Airport","city":"Trenton","country":"United States"},"BOS":{"name":"General Edward Lawrence Logan International Airport","city":"Boston","country":"United States"},"SUU":{"name":"Travis Air Force Base","city":"Fairfield","country":"United States"},"RME":{"name":"Griffiss International Airport","city":"Rome","country":"United States"},"ENV":{"name":"Wendover Airport","city":"Wendover","country":"United States"},"BFM":{"name":"Mobile Downtown Airport","city":"Mobile","country":"United States"},"OAK":{"name":"Metropolitan Oakland International Airport","city":"Oakland","country":"United States"},"OMA":{"name":"Eppley Airfield","city":"Omaha","country":"United States"},"OGG":{"name":"Kahului Airport","city":"Kahului","country":"United States"},"ICT":{"name":"Wichita Eisenhower National Airport","city":"Wichita","country":"United States"},"MCI":{"name":"Kansas City International Airport","city":"Kansas City","country":"United States"},"MSN":{"name":"Dane County Regional Truax Field","city":"Madison","country":"United States"},"DLG":{"name":"Dillingham Airport","city":"Dillingham","country":"United States"},"HRO":{"name":"Boone County Airport","city":"Harrison","country":"United States"},"PHX":{"name":"Phoenix Sky Harbor International Airport","city":"Phoenix","country":"United States"},"BGR":{"name":"Bangor International Airport","city":"Bangor","country":"United States"},"FXE":{"name":"Fort Lauderdale Executive Airport","city":"Fort Lauderdale","country":"United States"},"GGG":{"name":"East Texas Regional Airport","city":"Longview","country":"United States"},"AND":{"name":"Anderson Regional Airport","city":"Andersen","country":"United States"},"GEG":{"name":"Spokane International Airport","city":"Spokane","country":"United States"},"HWO":{"name":"North Perry Airport","city":"Hollywood","country":"United States"},"SFO":{"name":"San Francisco International Airport","city":"San Francisco","country":"United States"},"CTB":{"name":"Cut Bank International Airport","city":"Cutbank","country":"United States"},"ARA":{"name":"Acadiana Regional Airport","city":"Louisiana","country":"United States"},"GNV":{"name":"Gainesville Regional Airport","city":"Gainesville","country":"United States"},"MEM":{"name":"Memphis International Airport","city":"Memphis","country":"United States"},"DUG":{"name":"Bisbee Douglas International Airport","city":"Douglas","country":"United States"},"BIG":{"name":"Allen Army Airfield","city":"Delta Junction","country":"United States"},"CNW":{"name":"TSTC Waco Airport","city":"Waco","country":"United States"},"ANN":{"name":"Annette Island Airport","city":"Annette Island","country":"United States"},"CAR":{"name":"Caribou Municipal Airport","city":"Caribou","country":"United States"},"LRF":{"name":"Little Rock Air Force Base","city":"Jacksonville","country":"United States"},"HUA":{"name":"Redstone Army Air Field","city":"Redstone","country":"United States"},"POB":{"name":"Pope Field","city":"Fort Bragg","country":"United States"},"DHT":{"name":"Dalhart Municipal Airport","city":"Dalhart","country":"United States"},"DLF":{"name":"DLF Airport","city":"Del Rio","country":"United States"},"LAX":{"name":"Los Angeles International Airport","city":"Los Angeles","country":"United States"},"ANB":{"name":"Anniston Regional Airport","city":"Anniston","country":"United States"},"CLE":{"name":"Cleveland Hopkins International Airport","city":"Cleveland","country":"United States"},"DOV":{"name":"Dover Air Force Base","city":"Dover","country":"United States"},"CVG":{"name":"Cincinnati Northern Kentucky International Airport","city":"Cincinnati","country":"United States"},"FME":{"name":"Tipton Airport","city":"Fort Meade","country":"United States"},"HON":{"name":"Huron Regional Airport","city":"Huron","country":"United States"},"JNU":{"name":"Juneau International Airport","city":"Juneau","country":"United States"},"LFT":{"name":"Lafayette Regional Airport","city":"Lafayette","country":"United States"},"EWR":{"name":"Newark Liberty International Airport","city":"Newark","country":"United States"},"BOI":{"name":"Boise Air Terminal/Gowen Field","city":"Boise","country":"United States"},"INS":{"name":"Creech Air Force Base","city":"Indian Springs","country":"United States"},"GCK":{"name":"Garden City Regional Airport","city":"Garden City","country":"United States"},"MOT":{"name":"Minot International Airport","city":"Minot","country":"United States"},"HHI":{"name":"Wheeler Army Airfield","city":"Wahiawa","country":"United States"},"MXF":{"name":"Maxwell Air Force Base","city":"Montgomery","country":"United States"},"DAL":{"name":"Dallas Love Field","city":"Dallas","country":"United States"},"FCS":{"name":"Butts AAF (Fort Carson) Air Field","city":"Fort Carson","country":"United States"},"HLN":{"name":"Helena Regional Airport","city":"Helena","country":"United States"},"NKX":{"name":"Miramar Marine Corps Air Station - Mitscher Field","city":"Miramar","country":"United States"},"LUF":{"name":"Luke Air Force Base","city":"Phoenix","country":"United States"},"HHR":{"name":"Jack Northrop Field Hawthorne Municipal Airport","city":"Hawthorne","country":"United States"},"HUL":{"name":"Houlton International Airport","city":"Houlton","country":"United States"},"END":{"name":"Vance Air Force Base","city":"Enid","country":"United States"},"NTD":{"name":"Point Mugu Naval Air Station (Naval Base Ventura Co)","city":"Point Mugu","country":"United States"},"EDW":{"name":"Edwards Air Force Base","city":"Edwards Afb","country":"United States"},"LCH":{"name":"Lake Charles Regional Airport","city":"Lake Charles","country":"United States"},"KOA":{"name":"Ellison Onizuka Kona International At Keahole Airport","city":"Kona","country":"United States"},"MYR":{"name":"Myrtle Beach International Airport","city":"Myrtle Beach","country":"United States"},"NLC":{"name":"Lemoore Naval Air Station (Reeves Field) Airport","city":"Lemoore","country":"United States"},"ACK":{"name":"Nantucket Memorial Airport","city":"Nantucket","country":"United States"},"FAF":{"name":"Felker Army Air Field","city":"Fort Eustis","country":"United States"},"HOP":{"name":"Campbell AAF (Fort Campbell) Air Field","city":"Hopkinsville","country":"United States"},"DCA":{"name":"Ronald Reagan Washington National Airport","city":"Washington","country":"United States"},"NHK":{"name":"Patuxent River Naval Air Station (Trapnell Field)","city":"Patuxent River","country":"United States"},"PSX":{"name":"Palacios Municipal Airport","city":"Palacios","country":"United States"},"BYH":{"name":"Arkansas International Airport","city":"Blytheville","country":"United States"},"ACY":{"name":"Atlantic City International Airport","city":"Atlantic City","country":"United States"},"TIK":{"name":"Tinker Air Force Base","city":"Oklahoma City","country":"United States"},"ECG":{"name":"Elizabeth City Regional Airport & Coast Guard Air Station","city":"Elizabeth City","country":"United States"},"PUB":{"name":"Pueblo Memorial Airport","city":"Pueblo","country":"United States"},"PQI":{"name":"Northern Maine Regional Airport at Presque Isle","city":"Presque Isle","country":"United States"},"GRF":{"name":"Gray Army Air Field","city":"Fort Lewis","country":"United States"},"ADQ":{"name":"Kodiak Airport","city":"Kodiak","country":"United States"},"UPP":{"name":"Upolu Airport","city":"Opolu","country":"United States"},"FLL":{"name":"Fort Lauderdale Hollywood International Airport","city":"Fort Lauderdale","country":"United States"},"INL":{"name":"Falls International Airport","city":"International Falls","country":"United States"},"SLC":{"name":"Salt Lake City International Airport","city":"Salt Lake City","country":"United States"},"CDS":{"name":"Childress Municipal Airport","city":"Childress","country":"United States"},"BIX":{"name":"Keesler Air Force Base","city":"Biloxi","country":"United States"},"LSF":{"name":"Lawson Army Air Field (Fort Benning)","city":"Fort Benning","country":"United States"},"NQI":{"name":"Kingsville Naval Air Station","city":"Kingsville","country":"United States"},"FRI":{"name":"Marshall Army Air Field","city":"Fort Riley","country":"United States"},"MDT":{"name":"Harrisburg International Airport","city":"Harrisburg","country":"United States"},"LNK":{"name":"Lincoln Airport","city":"Lincoln","country":"United States"},"LAN":{"name":"Capital City Airport","city":"Lansing","country":"United States"},"MUE":{"name":"Waimea Kohala Airport","city":"Kamuela","country":"United States"},"MSS":{"name":"Massena International Richards Field","city":"Massena","country":"United States"},"HKY":{"name":"Hickory Regional Airport","city":"Hickory","country":"United States"},"SPG":{"name":"Albert Whitted Airport","city":"St. Petersburg","country":"United States"},"FMY":{"name":"Page Field","city":"Fort Myers","country":"United States"},"IAH":{"name":"George Bush Intercontinental Houston Airport","city":"Houston","country":"United States"},"ADW":{"name":"Joint Base Andrews","city":"Camp Springs","country":"United States"},"INT":{"name":"Smith Reynolds Airport","city":"Winston-salem","country":"United States"},"VCV":{"name":"Southern California Logistics Airport","city":"Victorville","country":"United States"},"CEW":{"name":"Bob Sikes Airport","city":"Crestview","country":"United States"},"PHN":{"name":"St Clair County International Airport","city":"Port Huron","country":"United States"},"BFL":{"name":"Meadows Field","city":"Bakersfield","country":"United States"},"ELP":{"name":"El Paso International Airport","city":"El Paso","country":"United States"},"HRL":{"name":"Valley International Airport","city":"Harlingen","country":"United States"},"CAE":{"name":"Columbia Metropolitan Airport","city":"Columbia","country":"United States"},"DMA":{"name":"Davis Monthan Air Force Base","city":"Tucson","country":"United States"},"NPA":{"name":"Pensacola Naval Air Station/Forrest Sherman Field","city":"Pensacola","country":"United States"},"PNS":{"name":"Pensacola Regional Airport","city":"Pensacola","country":"United States"},"RDR":{"name":"Grand Forks Air Force Base","city":"Red River","country":"United States"},"HOU":{"name":"William P Hobby Airport","city":"Houston","country":"United States"},"BFK":{"name":"Buckley Air Force Base","city":"Buckley","country":"United States"},"ORT":{"name":"Northway Airport","city":"Northway","country":"United States"},"PAQ":{"name":"Warren \"\"Bud\"\" Woods Palmer Municipal Airport","city":"Palmer","country":"United States"},"PIT":{"name":"Pittsburgh International Airport","city":"Pittsburgh","country":"United States"},"BRW":{"name":"Wiley Post Will Rogers Memorial Airport","city":"Barrow","country":"United States"},"EFD":{"name":"Ellington Airport","city":"Houston","country":"United States"},"NUW":{"name":"Whidbey Island Naval Air Station (Ault Field)","city":"Whidbey Island","country":"United States"},"ALI":{"name":"Alice International Airport","city":"Alice","country":"United States"},"VAD":{"name":"Moody Air Force Base","city":"Valdosta","country":"United States"},"MIA":{"name":"Miami International Airport","city":"Miami","country":"United States"},"SEA":{"name":"Seattle Tacoma International Airport","city":"Seattle","country":"United States"},"CHA":{"name":"Lovell Field","city":"Chattanooga","country":"United States"},"BDR":{"name":"Igor I Sikorsky Memorial Airport","city":"Stratford","country":"United States"},"JAN":{"name":"Jackson-Medgar Wiley Evers International Airport","city":"Jackson","country":"United States"},"GLS":{"name":"Scholes International At Galveston Airport","city":"Galveston","country":"United States"},"LGB":{"name":"Long Beach /Daugherty Field/ Airport","city":"Long Beach","country":"United States"},"HDH":{"name":"Dillingham Airfield","city":"Dillingham","country":"United States"},"IPT":{"name":"Williamsport Regional Airport","city":"Williamsport","country":"United States"},"IND":{"name":"Indianapolis International Airport","city":"Indianapolis","country":"United States"},"SZL":{"name":"Whiteman Air Force Base","city":"Knobnoster","country":"United States"},"AKC":{"name":"Akron Fulton International Airport","city":"Akron","country":"United States"},"GWO":{"name":"Greenwood–Leflore Airport","city":"Greenwood","country":"United States"},"HPN":{"name":"Westchester County Airport","city":"White Plains","country":"United States"},"FOK":{"name":"Francis S Gabreski Airport","city":"West Hampton Beach","country":"United States"},"JBR":{"name":"Jonesboro Municipal Airport","city":"Jonesboro","country":"United States"},"XSD":{"name":"Tonopah Test Range Airport","city":"Tonopah","country":"United States"},"LNA":{"name":"Palm Beach County Park Airport","city":"West Palm Beach","country":"United States"},"NZY":{"name":"North Island Naval Air Station-Halsey Field","city":"San Diego","country":"United States"},"BIF":{"name":"Biggs Army Air Field (Fort Bliss)","city":"El Paso","country":"United States"},"YUM":{"name":"Yuma MCAS/Yuma International Airport","city":"Yuma","country":"United States"},"CNM":{"name":"Cavern City Air Terminal","city":"Carlsbad","country":"United States"},"DLH":{"name":"Duluth International Airport","city":"Duluth","country":"United States"},"BET":{"name":"Bethel Airport","city":"Bethel","country":"United States"},"LOU":{"name":"Bowman Field","city":"Louisville","country":"United States"},"FHU":{"name":"Sierra Vista Municipal Libby Army Air Field","city":"Fort Huachuca","country":"United States"},"LIH":{"name":"Lihue Airport","city":"Lihue","country":"United States"},"HVR":{"name":"Havre City County Airport","city":"Havre","country":"United States"},"MWH":{"name":"Grant County International Airport","city":"Grant County Airport","country":"United States"},"MPV":{"name":"Edward F Knapp State Airport","city":"Montpelier","country":"United States"},"RIC":{"name":"Richmond International Airport","city":"Richmond","country":"United States"},"SHV":{"name":"Shreveport Regional Airport","city":"Shreveport","country":"United States"},"CDV":{"name":"Merle K (Mudhole) Smith Airport","city":"Cordova","country":"United States"},"ORF":{"name":"Norfolk International Airport","city":"Norfolk","country":"United States"},"BPT":{"name":"Southeast Texas Regional Airport","city":"Beaumont","country":"United States"},"SAV":{"name":"Savannah Hilton Head International Airport","city":"Savannah","country":"United States"},"HIF":{"name":"Hill Air Force Base","city":"Ogden","country":"United States"},"OME":{"name":"Nome Airport","city":"Nome","country":"United States"},"PIE":{"name":"St Petersburg Clearwater International Airport","city":"St. Petersburg","country":"United States"},"MNM":{"name":"Menominee Regional Airport","city":"Macon","country":"United States"},"CXO":{"name":"Conroe-North Houston Regional Airport","city":"Conroe","country":"United States"},"SCC":{"name":"Deadhorse Airport","city":"Deadhorse","country":"United States"},"SAT":{"name":"San Antonio International Airport","city":"San Antonio","country":"United States"},"ROC":{"name":"Greater Rochester International Airport","city":"Rochester","country":"United States"},"COF":{"name":"Patrick Air Force Base","city":"Coco Beach","country":"United States"},"TEB":{"name":"Teterboro Airport","city":"Teterboro","country":"United States"},"RCA":{"name":"Ellsworth Air Force Base","city":"Rapid City","country":"United States"},"RDU":{"name":"Raleigh Durham International Airport","city":"Raleigh-durham","country":"United States"},"DAY":{"name":"James M Cox Dayton International Airport","city":"Dayton","country":"United States"},"ENA":{"name":"Kenai Municipal Airport","city":"Kenai","country":"United States"},"MLC":{"name":"Mc Alester Regional Airport","city":"Mcalester","country":"United States"},"IAG":{"name":"Niagara Falls International Airport","city":"Niagara Falls","country":"United States"},"CFD":{"name":"Coulter Field","city":"Bryan","country":"United States"},"LIY":{"name":"Wright AAF (Fort Stewart)/Midcoast Regional Airport","city":"Wright","country":"United States"},"PHF":{"name":"Newport News Williamsburg International Airport","city":"Newport News","country":"United States"},"ESF":{"name":"Esler Regional Airport","city":"Alexandria","country":"United States"},"LTS":{"name":"Altus Air Force Base","city":"Altus","country":"United States"},"TUS":{"name":"Tucson International Airport","city":"Tucson","country":"United States"},"MIB":{"name":"Minot Air Force Base","city":"Minot","country":"United States"},"BAB":{"name":"Beale Air Force Base","city":"Marysville","country":"United States"},"IKK":{"name":"Greater Kankakee Airport","city":"Kankakee","country":"United States"},"GSB":{"name":"Seymour Johnson Air Force Base","city":"Goldsboro","country":"United States"},"PVD":{"name":"Theodore Francis Green State Airport","city":"Providence","country":"United States"},"SBY":{"name":"Salisbury Ocean City Wicomico Regional Airport","city":"Salisbury","country":"United States"},"BUR":{"name":"Bob Hope Airport","city":"Burbank","country":"United States"},"DTW":{"name":"Detroit Metropolitan Wayne County Airport","city":"Detroit","country":"United States"},"TPA":{"name":"Tampa International Airport","city":"Tampa","country":"United States"},"PMB":{"name":"Pembina Municipal Airport","city":"Pembina","country":"United States"},"POE":{"name":"Polk Army Air Field","city":"Fort Polk","country":"United States"},"EIL":{"name":"Eielson Air Force Base","city":"Fairbanks","country":"United States"},"HIB":{"name":"Range Regional Airport","city":"Hibbing","country":"United States"},"LFK":{"name":"Angelina County Airport","city":"Lufkin","country":"United States"},"MAF":{"name":"Midland International Airport","city":"Midland","country":"United States"},"GRB":{"name":"Austin Straubel International Airport","city":"Green Bay","country":"United States"},"ADM":{"name":"Ardmore Municipal Airport","city":"Ardmore","country":"United States"},"WRI":{"name":"Mc Guire Air Force Base","city":"Wrightstown","country":"United States"},"AGS":{"name":"Augusta Regional At Bush Field","city":"Bush Field","country":"United States"},"ISN":{"name":"Sloulin Field International Airport","city":"Williston","country":"United States"},"LIT":{"name":"Bill & Hillary Clinton National Airport/Adams Field","city":"Little Rock","country":"United States"},"SWF":{"name":"Stewart International Airport","city":"Newburgh","country":"United States"},"BDE":{"name":"Baudette International Airport","city":"Baudette","country":"United States"},"SAC":{"name":"Sacramento Executive Airport","city":"Sacramento","country":"United States"},"HOM":{"name":"Homer Airport","city":"Homer","country":"United States"},"TBN":{"name":"Waynesville-St. Robert Regional Forney field","city":"Fort Leonardwood","country":"United States"},"MGE":{"name":"Dobbins Air Reserve Base","city":"Marietta","country":"United States"},"SKA":{"name":"Fairchild Air Force Base","city":"Spokane","country":"United States"},"HTL":{"name":"Roscommon County - Blodgett Memorial Airport","city":"Houghton Lake","country":"United States"},"PAM":{"name":"Tyndall Air Force Base","city":"Panama City","country":"United States"},"DFW":{"name":"Dallas Fort Worth International Airport","city":"Dallas-Fort Worth","country":"United States"},"MLB":{"name":"Melbourne International Airport","city":"Melbourne","country":"United States"},"TCM":{"name":"McChord Air Force Base","city":"Tacoma","country":"United States"},"AUS":{"name":"Austin Bergstrom International Airport","city":"Austin","country":"United States"},"LCK":{"name":"Rickenbacker International Airport","city":"Columbus","country":"United States"},"MQT":{"name":"Sawyer International Airport","city":"Gwinn","country":"United States"},"TYS":{"name":"McGhee Tyson Airport","city":"Knoxville","country":"United States"},"HLR":{"name":"Hood Army Air Field","city":"Fort Hood","country":"United States"},"STL":{"name":"St Louis Lambert International Airport","city":"St. Louis","country":"United States"},"MIV":{"name":"Millville Municipal Airport","city":"Millville","country":"United States"},"SPS":{"name":"Sheppard Air Force Base-Wichita Falls Municipal Airport","city":"Wichita Falls","country":"United States"},"LUK":{"name":"Cincinnati Municipal Airport Lunken Field","city":"Cincinnati","country":"United States"},"ATL":{"name":"Hartsfield Jackson Atlanta International Airport","city":"Atlanta","country":"United States"},"MER":{"name":"Castle Airport","city":"Merced","country":"United States"},"MCC":{"name":"Mc Clellan Airfield","city":"Sacramento","country":"United States"},"GRR":{"name":"Gerald R. Ford International Airport","city":"Grand Rapids","country":"United States"},"INK":{"name":"Winkler County Airport","city":"Wink","country":"United States"},"FAT":{"name":"Fresno Yosemite International Airport","city":"Fresno","country":"United States"},"VRB":{"name":"Vero Beach Regional Airport","city":"Vero Beach","country":"United States"},"IPL":{"name":"Imperial County Airport","city":"Imperial","country":"United States"},"BNA":{"name":"Nashville International Airport","city":"Nashville","country":"United States"},"LRD":{"name":"Laredo International Airport","city":"Laredo","country":"United States"},"EDF":{"name":"Elmendorf Air Force Base","city":"Anchorage","country":"United States"},"OTZ":{"name":"Ralph Wien Memorial Airport","city":"Kotzebue","country":"United States"},"AOO":{"name":"Altoona Blair County Airport","city":"Altoona","country":"United States"},"DYS":{"name":"Dyess Air Force Base","city":"Abilene","country":"United States"},"ELD":{"name":"South Arkansas Regional At Goodwin Field","city":"El Dorado","country":"United States"},"LGA":{"name":"La Guardia Airport","city":"New York","country":"United States"},"TLH":{"name":"Tallahassee Regional Airport","city":"Tallahassee","country":"United States"},"DPA":{"name":"Dupage Airport","city":"West Chicago","country":"United States"},"ACT":{"name":"Waco Regional Airport","city":"Waco","country":"United States"},"AUG":{"name":"Augusta State Airport","city":"Augusta","country":"United States"},"NIP":{"name":"Jacksonville Naval Air Station (Towers Field)","city":"Jacksonville","country":"United States"},"MKL":{"name":"McKellar-Sipes Regional Airport","city":"Jackson","country":"United States"},"MKK":{"name":"Molokai Airport","city":"Molokai","country":"United States"},"FTK":{"name":"Godman Army Air Field","city":"Fort Knox","country":"United States"},"SJT":{"name":"San Angelo Regional Mathis Field","city":"San Angelo","country":"United States"},"CXL":{"name":"Calexico International Airport","city":"Calexico","country":"United States"},"CIC":{"name":"Chico Municipal Airport","city":"Chico","country":"United States"},"BTV":{"name":"Burlington International Airport","city":"Burlington","country":"United States"},"JAX":{"name":"Jacksonville International Airport","city":"Jacksonville","country":"United States"},"DRO":{"name":"Durango La Plata County Airport","city":"Durango","country":"United States"},"IAD":{"name":"Washington Dulles International Airport","city":"Washington","country":"United States"},"CLL":{"name":"Easterwood Field","city":"College Station","country":"United States"},"SFF":{"name":"Felts Field","city":"Spokane","country":"United States"},"MKE":{"name":"General Mitchell International Airport","city":"Milwaukee","country":"United States"},"ABI":{"name":"Abilene Regional Airport","city":"Abilene","country":"United States"},"COU":{"name":"Columbia Regional Airport","city":"Columbia","country":"United States"},"PDX":{"name":"Portland International Airport","city":"Portland","country":"United States"},"TNT":{"name":"Dade Collier Training and Transition Airport","city":"Miami","country":"United States"},"PBI":{"name":"Palm Beach International Airport","city":"West Palm Beach","country":"United States"},"FTW":{"name":"Fort Worth Meacham International Airport","city":"Fort Worth","country":"United States"},"OGS":{"name":"Ogdensburg International Airport","city":"Ogdensburg","country":"United States"},"FMH":{"name":"Cape Cod Coast Guard Air Station","city":"Falmouth","country":"United States"},"BFI":{"name":"Boeing Field King County International Airport","city":"Seattle","country":"United States"},"SKF":{"name":"Lackland Air Force Base","city":"San Antonio","country":"United States"},"HNL":{"name":"Daniel K Inouye International Airport","city":"Honolulu","country":"United States"},"DSM":{"name":"Des Moines International Airport","city":"Des Moines","country":"United States"},"EWN":{"name":"Coastal Carolina Regional Airport","city":"New Bern","country":"United States"},"SAN":{"name":"San Diego International Airport","city":"San Diego","country":"United States"},"MLU":{"name":"Monroe Regional Airport","city":"Monroe","country":"United States"},"SSC":{"name":"Shaw Air Force Base","city":"Sumter","country":"United States"},"ONT":{"name":"Ontario International Airport","city":"Ontario","country":"United States"},"GVT":{"name":"Majors Airport","city":"Greenvile","country":"United States"},"ROW":{"name":"Roswell International Air Center Airport","city":"Roswell","country":"United States"},"DET":{"name":"Coleman A. Young Municipal Airport","city":"Detroit","country":"United States"},"BRO":{"name":"Brownsville South Padre Island International Airport","city":"Brownsville","country":"United States"},"DHN":{"name":"Dothan Regional Airport","city":"Dothan","country":"United States"},"WWD":{"name":"Cape May County Airport","city":"Wildwood","country":"United States"},"NFL":{"name":"Fallon Naval Air Station","city":"Fallon","country":"United States"},"MTC":{"name":"Selfridge Air National Guard Base Airport","city":"Mount Clemens","country":"United States"},"FMN":{"name":"Four Corners Regional Airport","city":"Farmington","country":"United States"},"CRP":{"name":"Corpus Christi International Airport","city":"Corpus Christi","country":"United States"},"SYR":{"name":"Syracuse Hancock International Airport","city":"Syracuse","country":"United States"},"NQX":{"name":"Naval Air Station Key West/Boca Chica Field","city":"Key West","country":"United States"},"MDW":{"name":"Chicago Midway International Airport","city":"Chicago","country":"United States"},"SJC":{"name":"Norman Y. Mineta San Jose International Airport","city":"San Jose","country":"United States"},"HOB":{"name":"Lea County Regional Airport","city":"Hobbs","country":"United States"},"PNE":{"name":"Northeast Philadelphia Airport","city":"Philadelphia","country":"United States"},"DEN":{"name":"Denver International Airport","city":"Denver","country":"United States"},"PHL":{"name":"Philadelphia International Airport","city":"Philadelphia","country":"United States"},"SUX":{"name":"Sioux Gateway Col. Bud Day Field","city":"Sioux City","country":"United States"},"MCN":{"name":"Middle Georgia Regional Airport","city":"Macon","country":"United States"},"TCS":{"name":"Truth Or Consequences Municipal Airport","city":"Truth Or Consequences","country":"United States"},"PMD":{"name":"Palmdale Regional/USAF Plant 42 Airport","city":"Palmdale","country":"United States"},"RND":{"name":"Randolph Air Force Base","city":"San Antonio","country":"United States"},"NJK":{"name":"El Centro NAF Airport (Vraciu Field)","city":"El Centro","country":"United States"},"CMH":{"name":"John Glenn Columbus International Airport","city":"Columbus","country":"United States"},"FYV":{"name":"Drake Field","city":"Fayetteville","country":"United States"},"FSI":{"name":"Henry Post Army Air Field (Fort Sill)","city":"Fort Sill","country":"United States"},"FFO":{"name":"Wright-Patterson Air Force Base","city":"Dayton","country":"United States"},"GAL":{"name":"Edward G. Pitka Sr Airport","city":"Galena","country":"United States"},"MWL":{"name":"Mineral Wells Airport","city":"Mineral Wells","country":"United States"},"IAB":{"name":"Mc Connell Air Force Base","city":"Wichita","country":"United States"},"NBG":{"name":"New Orleans NAS JRB/Alvin Callender Field","city":"New Orleans","country":"United States"},"BFT":{"name":"Beaufort County Airport","city":"Beaufort","country":"United States"},"TXK":{"name":"Texarkana Regional Webb Field","city":"Texarkana","country":"United States"},"PBG":{"name":"Plattsburgh International Airport","city":"Plattsburgh","country":"United States"},"APG":{"name":"Phillips Army Air Field","city":"Aberdeen","country":"United States"},"TCC":{"name":"Tucumcari Municipal Airport","city":"Tucumcari","country":"United States"},"ANC":{"name":"Ted Stevens Anchorage International Airport","city":"Anchorage","country":"United States"},"GRK":{"name":"Robert Gray  Army Air Field Airport","city":"Killeen","country":"United States"},"BLI":{"name":"Bellingham International Airport","city":"Bellingham","country":"United States"},"NQA":{"name":"Millington-Memphis Airport","city":"Millington","country":"United States"},"EKN":{"name":"Elkins-Randolph Co-Jennings Randolph Field","city":"Elkins","country":"United States"},"HFD":{"name":"Hartford Brainard Airport","city":"Hartford","country":"United States"},"SFZ":{"name":"North Central State Airport","city":"Smithfield","country":"United States"},"MOB":{"name":"Mobile Regional Airport","city":"Mobile","country":"United States"},"NUQ":{"name":"Moffett Federal Airfield","city":"Mountain View","country":"United States"},"SAF":{"name":"Santa Fe Municipal Airport","city":"Santa Fe","country":"United States"},"BKH":{"name":"Barking Sands Airport","city":"Barking Sands","country":"United States"},"DRI":{"name":"Beauregard Regional Airport","city":"Deridder","country":"United States"},"BSF":{"name":"Bradshaw Army Airfield","city":"Bradshaw Field","country":"United States"},"OLS":{"name":"Nogales International Airport","city":"Nogales","country":"United States"},"MCF":{"name":"Mac Dill Air Force Base","city":"Tampa","country":"United States"},"BLV":{"name":"Scott AFB/Midamerica Airport","city":"Belleville","country":"United States"},"OPF":{"name":"Opa-locka Executive Airport","city":"Miami","country":"United States"},"DRT":{"name":"Del Rio International Airport","city":"Del Rio","country":"United States"},"RSW":{"name":"Southwest Florida International Airport","city":"Fort Myers","country":"United States"},"AKN":{"name":"King Salmon Airport","city":"King Salmon","country":"United States"},"MUI":{"name":"Muir Army Air Field (Fort Indiantown Gap) Airport","city":"Muir","country":"United States"},"JHM":{"name":"Kapalua Airport","city":"Lahania-kapalua","country":"United States"},"JFK":{"name":"John F Kennedy International Airport","city":"New York","country":"United States"},"HST":{"name":"Homestead ARB Airport","city":"Homestead","country":"United States"},"RAL":{"name":"Riverside Municipal Airport","city":"Riverside","country":"United States"},"FLV":{"name":"Sherman Army Air Field","city":"Fort Leavenworth","country":"United States"},"WAL":{"name":"Wallops Flight Facility Airport","city":"Wallops Island","country":"United States"},"HMN":{"name":"Holloman Air Force Base","city":"Alamogordo","country":"United States"},"NXX":{"name":"Willow Grove Naval Air Station/Joint Reserve Base","city":"Willow Grove","country":"United States"},"CYS":{"name":"Cheyenne Regional Jerry Olson Field","city":"Cheyenne","country":"United States"},"SCK":{"name":"Stockton Metropolitan Airport","city":"Stockton","country":"United States"},"CHS":{"name":"Charleston Air Force Base-International Airport","city":"Charleston","country":"United States"},"RNO":{"name":"Reno Tahoe International Airport","city":"Reno","country":"United States"},"KTN":{"name":"Ketchikan International Airport","city":"Ketchikan","country":"United States"},"YIP":{"name":"Willow Run Airport","city":"Detroit","country":"United States"},"VBG":{"name":"Vandenberg Air Force Base","city":"Lompoc","country":"United States"},"BHM":{"name":"Birmingham-Shuttlesworth International Airport","city":"Birmingham","country":"United States"},"NEL":{"name":"Lakehurst Maxfield Field Airport","city":"Lakehurst","country":"United States"},"SYA":{"name":"Eareckson Air Station","city":"Shemya","country":"United States"},"LSV":{"name":"Nellis Air Force Base","city":"Las Vegas","country":"United States"},"RIV":{"name":"March ARB Airport","city":"Riverside","country":"United States"},"MOD":{"name":"Modesto City Co-Harry Sham Field","city":"Modesto","country":"United States"},"SMF":{"name":"Sacramento International Airport","city":"Sacramento","country":"United States"},"UGN":{"name":"Waukegan National Airport","city":"Chicago","country":"United States"},"COS":{"name":"City of Colorado Springs Municipal Airport","city":"Colorado Springs","country":"United States"},"BUF":{"name":"Buffalo Niagara International Airport","city":"Buffalo","country":"United States"},"SKY":{"name":"Griffing Sandusky Airport","city":"Sandusky","country":"United States"},"PAE":{"name":"Snohomish County (Paine Field) Airport","city":"Everett","country":"United States"},"MUO":{"name":"Mountain Home Air Force Base","city":"Mountain Home","country":"United States"},"CDC":{"name":"Cedar City Regional Airport","city":"Cedar City","country":"United States"},"BDL":{"name":"Bradley International Airport","city":"Windsor Locks","country":"United States"},"MFE":{"name":"Mc Allen Miller International Airport","city":"Mcallen","country":"United States"},"NGU":{"name":"Norfolk Naval Station (Chambers Field)","city":"Norfolk","country":"United States"},"CEF":{"name":"Westover ARB/Metropolitan Airport","city":"Chicopee Falls","country":"United States"},"LBB":{"name":"Lubbock Preston Smith International Airport","city":"Lubbock","country":"United States"},"ORD":{"name":"Chicago O'Hare International Airport","city":"Chicago","country":"United States"},"BCT":{"name":"Boca Raton Airport","city":"Boca Raton","country":"United States"},"FAI":{"name":"Fairbanks International Airport","city":"Fairbanks","country":"United States"},"CVS":{"name":"Cannon Air Force Base","city":"Clovis","country":"United States"},"NGF":{"name":"Kaneohe Bay MCAS (Marion E. Carl Field) Airport","city":"Kaneohe Bay","country":"United States"},"OFF":{"name":"Offutt Air Force Base","city":"Omaha","country":"United States"},"GKN":{"name":"Gulkana Airport","city":"Gulkana","country":"United States"},"ART":{"name":"Watertown International Airport","city":"Watertown","country":"United States"},"PSP":{"name":"Palm Springs International Airport","city":"Palm Springs","country":"United States"},"AMA":{"name":"Rick Husband Amarillo International Airport","city":"Amarillo","country":"United States"},"FOD":{"name":"Fort Dodge Regional Airport","city":"Fort Dodge","country":"United States"},"BAD":{"name":"Barksdale Air Force Base","city":"Shreveport","country":"United States"},"FOE":{"name":"Topeka Regional Airport - Forbes Field","city":"Topeka","country":"United States"},"COT":{"name":"Cotulla-La Salle County Airport","city":"Cotulla","country":"United States"},"ILM":{"name":"Wilmington International Airport","city":"Wilmington","country":"United States"},"BTR":{"name":"Baton Rouge Metropolitan Airport","city":"Baton Rouge","country":"United States"},"TYR":{"name":"Tyler Pounds Regional Airport","city":"Tyler","country":"United States"},"BWI":{"name":"Baltimore/Washington International Thurgood Marshall Airport","city":"Baltimore","country":"United States"},"HBR":{"name":"Hobart Regional Airport","city":"Hobart","country":"United States"},"LNY":{"name":"Lanai Airport","city":"Lanai","country":"United States"},"AEX":{"name":"Alexandria International Airport","city":"Alexandria","country":"United States"},"WSD":{"name":"Condron Army Air Field","city":"White Sands","country":"United States"},"CDB":{"name":"Cold Bay Airport","city":"Cold Bay","country":"United States"},"TUL":{"name":"Tulsa International Airport","city":"Tulsa","country":"United States"},"SIT":{"name":"Sitka Rocky Gutierrez Airport","city":"Sitka","country":"United States"},"ISP":{"name":"Long Island Mac Arthur Airport","city":"Islip","country":"United States"},"MSP":{"name":"Minneapolis-St Paul International/Wold-Chamberlain Airport","city":"Minneapolis","country":"United States"},"ILG":{"name":"New Castle Airport","city":"Wilmington","country":"United States"},"DUT":{"name":"Unalaska Airport","city":"Unalaska","country":"United States"},"MSY":{"name":"Louis Armstrong New Orleans International Airport","city":"New Orleans","country":"United States"},"PWM":{"name":"Portland International Jetport Airport","city":"Portland","country":"United States"},"OKC":{"name":"Will Rogers World Airport","city":"Oklahoma City","country":"United States"},"ALB":{"name":"Albany International Airport","city":"Albany","country":"United States"},"VDZ":{"name":"Valdez Pioneer Field","city":"Valdez","country":"United States"},"LFI":{"name":"Langley Air Force Base","city":"Hampton","country":"United States"},"SNA":{"name":"John Wayne Airport-Orange County Airport","city":"Santa Ana","country":"United States"},"CBM":{"name":"Columbus Air Force Base","city":"Colombus","country":"United States"},"TMB":{"name":"Kendall-Tamiami Executive Airport","city":"Kendall-tamiami","country":"United States"},"NTU":{"name":"Oceana Naval Air Station","city":"Oceana","country":"United States"},"GUS":{"name":"Grissom Air Reserve Base","city":"Peru","country":"United States"},"CPR":{"name":"Casper-Natrona County International Airport","city":"Casper","country":"United States"},"VPS":{"name":"Destin-Ft Walton Beach Airport","city":"Valparaiso","country":"United States"},"SEM":{"name":"Craig Field","city":"Selma","country":"United States"},"EYW":{"name":"Key West International Airport","city":"Key West","country":"United States"},"CLT":{"name":"Charlotte Douglas International Airport","city":"Charlotte","country":"United States"},"LAS":{"name":"McCarran International Airport","city":"Las Vegas","country":"United States"},"MCO":{"name":"Orlando International Airport","city":"Orlando","country":"United States"},"FLO":{"name":"Florence Regional Airport","city":"Florence","country":"United States"},"GTF":{"name":"Great Falls International Airport","city":"Great Falls","country":"United States"},"YNG":{"name":"Youngstown Warren Regional Airport","city":"Youngstown","country":"United States"},"FBK":{"name":"Ladd AAF Airfield","city":"Fort Wainwright","country":"United States"},"WRB":{"name":"Robins Air Force Base","city":"Macon","country":"United States"},"BKK":{"name":"Suvarnabhumi Airport","city":"Bangkok","country":"Thailand"},"NAH":{"name":"Naha Airport","city":"Naha","country":"Indonesia"},"MXB":{"name":"Andi Jemma Airport","city":"Masamba","country":"Indonesia"},"SQR":{"name":"Soroako Airport","city":"Soroako","country":"Indonesia"},"TTR":{"name":"Pongtiku Airport","city":"Makale","country":"Indonesia"},"KDI":{"name":"Wolter Monginsidi Airport","city":"Kendari","country":"Indonesia"},"SBG":{"name":"Maimun Saleh Airport","city":"Sabang","country":"Indonesia"},"TSY":{"name":"Cibeureum Airport","city":"Tasikmalaya","country":"Indonesia"},"MLG":{"name":"Abdul Rachman Saleh Airport","city":"Malang","country":"Indonesia"},"BDO":{"name":"Husein Sastranegara International Airport","city":"Bandung","country":"Indonesia"},"CBN":{"name":"Penggung Airport","city":"Cirebon","country":"Indonesia"},"JOG":{"name":"Adi Sutjipto International Airport","city":"Yogyakarta","country":"Indonesia"},"CXP":{"name":"Tunggul Wulung Airport","city":"Cilacap","country":"Indonesia"},"PCB":{"name":"Pondok Cabe Air Base","city":"Jakarta","country":"Indonesia"},"SRG":{"name":"Achmad Yani Airport","city":"Semarang","country":"Indonesia"},"BTH":{"name":"Hang Nadim International Airport","city":"Batam","country":"Indonesia"},"TJQ":{"name":"Buluh Tumbang (H A S Hanandjoeddin) Airport","city":"Tanjung Pandan","country":"Indonesia"},"PGK":{"name":"Pangkal Pinang (Depati Amir) Airport","city":"Pangkal Pinang","country":"Indonesia"},"TNJ":{"name":"Raja Haji Fisabilillah International Airport","city":"Tanjung Pinang","country":"Indonesia"},"SIQ":{"name":"Dabo Airport","city":"Singkep","country":"Indonesia"},"BDJ":{"name":"Syamsudin Noor Airport","city":"Banjarmasin","country":"Indonesia"},"BTW":{"name":"Batu Licin Airport","city":"Batu Licin","country":"Indonesia"},"PKN":{"name":"Iskandar Airport","city":"Pangkalan Bun","country":"Indonesia"},"PKY":{"name":"Tjilik Riwut Airport","city":"Palangkaraya","country":"Indonesia"},"MOF":{"name":"Maumere(Wai Oti) Airport","city":"Maumere","country":"Indonesia"},"ENE":{"name":"Ende (H Hasan Aroeboesman) Airport","city":"Ende","country":"Indonesia"},"RTG":{"name":"Frans Sales Lega Airport","city":"Ruteng","country":"Indonesia"},"KOE":{"name":"El Tari Airport","city":"Kupang","country":"Indonesia"},"LBJ":{"name":"Komodo Airport","city":"Labuhan Bajo","country":"Indonesia"},"BPN":{"name":"Sultan Aji Muhamad Sulaiman Airport","city":"Balikpapan","country":"Indonesia"},"TRK":{"name":"Juwata Airport","city":"Taraken","country":"Indonesia"},"SRI":{"name":"Temindung Airport","city":"Samarinda","country":"Indonesia"},"TSX":{"name":"Tanjung Santan Airport","city":"Tanjung Santan","country":"Indonesia"},"AMI":{"name":"Selaparang Airport","city":"Mataram","country":"Indonesia"},"BMU":{"name":"Muhammad Salahuddin Airport","city":"Bima","country":"Indonesia"},"WGP":{"name":"Umbu Mehang Kunda Airport","city":"Waingapu","country":"Indonesia"},"SUB":{"name":"Juanda International Airport","city":"Surabaya","country":"Indonesia"},"SOC":{"name":"Adi Sumarmo Wiryokusumo Airport","city":"Solo City","country":"Indonesia"},"ICN":{"name":"Incheon International Airport","city":"Seoul","country":"South Korea"},"CNX":{"name":"Chiang Mai International Airport","city":"Chiang Mai","country":"Thailand"},"CEI":{"name":"Chiang Rai International Airport","city":"Chiang Rai","country":"Thailand"},"NST":{"name":"Nakhon Si Thammarat Airport","city":"Nakhon Si Thammarat","country":"Thailand"},"NAK":{"name":"Nakhon Ratchasima Airport","city":"Nakhon Ratchasima","country":"Thailand"},"KOP":{"name":"Nakhon Phanom Airport","city":"Nakhon Phanom","country":"Thailand"},"UBP":{"name":"Ubon Ratchathani Airport","city":"Ubon Ratchathani","country":"Thailand"},"KKC":{"name":"Khon Kaen Airport","city":"Khon Kaen","country":"Thailand"},"THS":{"name":"Sukhothai Airport","city":"Sukhothai","country":"Thailand"},"DPS":{"name":"Ngurah Rai (Bali) International Airport","city":"Denpasar","country":"Indonesia"},"ATH":{"name":"Eleftherios Venizelos International Airport","city":"Athens","country":"Greece"},"NGO":{"name":"Chubu Centrair International Airport","city":"Nagoya","country":"Japan"},"UKB":{"name":"Kobe Airport","city":"Kobe","country":"Japan"},"PUW":{"name":"Pullman Moscow Regional Airport","city":"Pullman","country":"United States"},"LWS":{"name":"Lewiston Nez Perce County Airport","city":"Lewiston","country":"United States"},"ELM":{"name":"Elmira Corning Regional Airport","city":"Elmira","country":"United States"},"ITH":{"name":"Ithaca Tompkins Regional Airport","city":"Ithaca","country":"United States"},"MRY":{"name":"Monterey Peninsula Airport","city":"Monterey","country":"United States"},"SBA":{"name":"Santa Barbara Municipal Airport","city":"Santa Barbara","country":"United States"},"DAB":{"name":"Daytona Beach International Airport","city":"Daytona Beach","country":"United States"},"LPX":{"name":"Liepāja International Airport","city":"Liepaja","country":"Latvia"},"RIX":{"name":"Riga International Airport","city":"Riga","country":"Latvia"},"SQQ":{"name":"Šiauliai International Airport","city":"Siauliai","country":"Lithuania"},"HLJ":{"name":"Barysiai Airport","city":"Barysiai","country":"Lithuania"},"KUN":{"name":"Kaunas International Airport","city":"Kaunas","country":"Lithuania"},"PLQ":{"name":"Palanga International Airport","city":"Palanga","country":"Lithuania"},"VNO":{"name":"Vilnius International Airport","city":"Vilnius","country":"Lithuania"},"PNV":{"name":"Panevėžys Air Base","city":"Panevezys","country":"Lithuania"},"EVN":{"name":"Zvartnots International Airport","city":"Yerevan","country":"Armenia"},"LWN":{"name":"Gyumri Shirak Airport","city":"Gyumri","country":"Armenia"},"ASA":{"name":"Assab International Airport","city":"Assab","country":"Eritrea"},"ASM":{"name":"Asmara International Airport","city":"Asmara","country":"Eritrea"},"MSW":{"name":"Massawa International Airport","city":"Massawa","country":"Eritrea"},"GZA":{"name":"Yasser Arafat International Airport","city":"Gaza","country":"Palestine"},"BUS":{"name":"Batumi International Airport","city":"Batumi","country":"Georgia"},"KUT":{"name":"Kopitnari Airport","city":"Kutaisi","country":"Georgia"},"TBS":{"name":"Tbilisi International Airport","city":"Tbilisi","country":"Georgia"},"RIY":{"name":"Mukalla International Airport","city":"Mukalla","country":"Yemen"},"TAI":{"name":"Ta'izz International Airport","city":"Taiz","country":"Yemen"},"HOD":{"name":"Hodeidah International Airport","city":"Hodeidah","country":"Yemen"},"ADE":{"name":"Aden International Airport","city":"Aden","country":"Yemen"},"AXK":{"name":"Ataq Airport","city":"Ataq","country":"Yemen"},"AAY":{"name":"Al Ghaidah International Airport","city":"Al Ghaidah Intl","country":"Yemen"},"SAH":{"name":"Sana'a International Airport","city":"Sanaa","country":"Yemen"},"BHN":{"name":"Beihan Airport","city":"Beihan","country":"Yemen"},"SCT":{"name":"Socotra International Airport","city":"Socotra","country":"Yemen"},"FMM":{"name":"Memmingen Allgau Airport","city":"Memmingen","country":"Germany"},"NAV":{"name":"Nevşehir Kapadokya Airport","city":"Nevsehir","country":"Turkey"},"EZE":{"name":"Ministro Pistarini International Airport","city":"Buenos Aires","country":"Argentina"},"EBL":{"name":"Erbil International Airport","city":"Erbil","country":"Iraq"},"EMD":{"name":"Emerald Airport","city":"Emerald","country":"Australia"},"HEW":{"name":"Athen Helenikon Airport","city":"Athens","country":"Greece"},"KIX":{"name":"Kansai International Airport","city":"Osaka","country":"Japan"},"JRB":{"name":"Downtown-Manhattan/Wall St Heliport","city":"New York","country":"United States"},"TAG":{"name":"Tagbilaran Airport","city":"Tagbilaran","country":"Philippines"},"JAV":{"name":"Ilulissat Airport","city":"Ilulissat","country":"Greenland"},"JCH":{"name":"Qasigiannguit Heliport","city":"Qasigiannguit","country":"Greenland"},"JEG":{"name":"Aasiaat Airport","city":"Aasiaat","country":"Greenland"},"PMI":{"name":"Palma De Mallorca Airport","city":"Palma de Mallorca","country":"Spain"},"DRW":{"name":"Darwin International Airport","city":"Darwin","country":"Australia"},"URT":{"name":"Surat Thani Airport","city":"Surat Thani","country":"Thailand"},"TKA":{"name":"Talkeetna Airport","city":"Talkeetna","country":"United States"},"GZM":{"name":"Xewkija Heliport","city":"Gozo","country":"Malta"},"HVN":{"name":"Tweed New Haven Airport","city":"New Haven","country":"United States"},"AVL":{"name":"Asheville Regional Airport","city":"Asheville","country":"United States"},"GSO":{"name":"Piedmont Triad International Airport","city":"Greensboro","country":"United States"},"FSD":{"name":"Joe Foss Field Airport","city":"Sioux Falls","country":"United States"},"AYQ":{"name":"Ayers Rock Connellan Airport","city":"Uluru","country":"Australia"},"MHT":{"name":"Manchester-Boston Regional Airport","city":"Manchester NH","country":"United States"},"APF":{"name":"Naples Municipal Airport","city":"Naples","country":"United States"},"RDN":{"name":"LTS Pulau Redang Airport","city":"Redang","country":"Malaysia"},"SDF":{"name":"Louisville International Standiford Field","city":"Louisville","country":"United States"},"CHO":{"name":"Charlottesville Albemarle Airport","city":"Charlottesville VA","country":"United States"},"ROA":{"name":"Roanoke–Blacksburg Regional Airport","city":"Roanoke VA","country":"United States"},"LEX":{"name":"Blue Grass Airport","city":"Lexington KY","country":"United States"},"EVV":{"name":"Evansville Regional Airport","city":"Evansville","country":"United States"},"ABQ":{"name":"Albuquerque International Sunport","city":"Albuquerque","country":"United States"},"BZN":{"name":"Gallatin Field","city":"Bozeman","country":"United States"},"BIL":{"name":"Billings Logan International Airport","city":"Billings","country":"United States"},"BTM":{"name":"Bert Mooney Airport","city":"Butte","country":"United States"},"TVC":{"name":"Cherry Capital Airport","city":"Traverse City","country":"United States"},"FRS":{"name":"Mundo Maya International Airport","city":"Flores","country":"Guatemala"},"BHB":{"name":"Hancock County-Bar Harbor Airport","city":"Bar Harbor","country":"United States"},"RKD":{"name":"Knox County Regional Airport","city":"Rockland","country":"United States"},"JAC":{"name":"Jackson Hole Airport","city":"Jacksn Hole","country":"United States"},"RFD":{"name":"Chicago Rockford International Airport","city":"Rockford","country":"United States"},"DME":{"name":"Domodedovo International Airport","city":"Moscow","country":"Russia"},"SYX":{"name":"Sanya Phoenix International Airport","city":"Sanya","country":"China"},"MFN":{"name":"Milford Sound Airport","city":"Milford Sound","country":"New Zealand"},"LJG":{"name":"Lijiang Airport","city":"Lijiang","country":"China"},"GSP":{"name":"Greenville Spartanburg International Airport","city":"Greenville","country":"United States"},"BMI":{"name":"Central Illinois Regional Airport at Bloomington-Normal","city":"Bloomington","country":"United States"},"GPT":{"name":"Gulfport Biloxi International Airport","city":"Gulfport","country":"United States"},"AZO":{"name":"Kalamazoo Battle Creek International Airport","city":"Kalamazoo","country":"United States"},"TOL":{"name":"Toledo Express Airport","city":"Toledo","country":"United States"},"FWA":{"name":"Fort Wayne International Airport","city":"Fort Wayne","country":"United States"},"DEC":{"name":"Decatur Airport","city":"Decatur","country":"United States"},"CID":{"name":"The Eastern Iowa Airport","city":"Cedar Rapids","country":"United States"},"LSE":{"name":"La Crosse Municipal Airport","city":"La Crosse","country":"United States"},"CWA":{"name":"Central Wisconsin Airport","city":"Wassau","country":"United States"},"PIA":{"name":"General Wayne A. Downing Peoria International Airport","city":"Peoria","country":"United States"},"ATW":{"name":"Appleton International Airport","city":"Appleton","country":"United States"},"RST":{"name":"Rochester International Airport","city":"Rochester","country":"United States"},"CMI":{"name":"University of Illinois Willard Airport","city":"Champaign","country":"United States"},"MHK":{"name":"Manhattan Regional Airport","city":"Manhattan","country":"United States"},"KGC":{"name":"Kingscote Airport","city":"Kingscote","country":"Australia"},"HVB":{"name":"Hervey Bay Airport","city":"Hervey Bay","country":"Australia"},"DLU":{"name":"Dali Airport","city":"Dali","country":"China"},"MZV":{"name":"Mulu Airport","city":"Mulu","country":"Malaysia"},"SSH":{"name":"Sharm El Sheikh International Airport","city":"Sharm El Sheikh","country":"Egypt"},"FKL":{"name":"Venango Regional Airport","city":"Franklin","country":"United States"},"NBO":{"name":"Jomo Kenyatta International Airport","city":"Nairobi","country":"Kenya"},"SEU":{"name":"Seronera Airport","city":"Seronera","country":"Tanzania"},"FTE":{"name":"El Calafate Airport","city":"El Calafate","country":"Argentina"},"ARM":{"name":"Armidale Airport","city":"Armidale","country":"Australia"},"GJT":{"name":"Grand Junction Regional Airport","city":"Grand Junction","country":"United States"},"SGU":{"name":"St George Municipal Airport","city":"Saint George","country":"United States"},"DWH":{"name":"David Wayne Hooks Memorial Airport","city":"Houston","country":"United States"},"SRQ":{"name":"Sarasota Bradenton International Airport","city":"Sarasota","country":"United States"},"BDA":{"name":"L.F. Wade International International Airport","city":"Bermuda","country":"Bermuda"},"VNY":{"name":"Van Nuys Airport","city":"Van Nuys","country":"United States"},"MLI":{"name":"Quad City International Airport","city":"Moline","country":"United States"},"PFN":{"name":"Panama City-Bay Co International Airport","city":"Panama City","country":"United States"},"HIR":{"name":"Honiara International Airport","city":"Honiara","country":"Solomon Islands"},"PPT":{"name":"Faa'a International Airport","city":"Papeete","country":"French Polynesia"},"INU":{"name":"Nauru International Airport","city":"Nauru","country":"Nauru"},"FUN":{"name":"Funafuti International Airport","city":"Funafuti","country":"Tuvalu"},"OVB":{"name":"Tolmachevo Airport","city":"Novosibirsk","country":"Russia"},"XKH":{"name":"Xieng Khouang Airport","city":"Phon Savan","country":"Laos"},"BIS":{"name":"Bismarck Municipal Airport","city":"Bismarck","country":"United States"},"TEX":{"name":"Telluride Regional Airport","city":"Telluride","country":"United States"},"HGN":{"name":"Mae Hong Son Airport","city":"Mae Hong Son","country":"Thailand"},"RAP":{"name":"Rapid City Regional Airport","city":"Rapid City","country":"United States"},"CLD":{"name":"Mc Clellan-Palomar Airport","city":"Carlsbad","country":"United States"},"FNT":{"name":"Bishop International Airport","city":"Flint","country":"United States"},"DVO":{"name":"Francisco Bangoy International Airport","city":"Davao","country":"Philippines"},"FNC":{"name":"Madeira Airport","city":"Funchal","country":"Portugal"},"STM":{"name":"Maestro Wilson Fonseca Airport","city":"Santarem","country":"Brazil"},"KOS":{"name":"Sihanoukville International Airport","city":"Sihanoukville","country":"Cambodia"},"YOA":{"name":"Ekati Airport","city":"Ekati","country":"Canada"},"NPE":{"name":"Hawke's Bay Airport","city":"NAPIER","country":"New Zealand"},"LEV":{"name":"Levuka Airfield","city":"Levuka","country":"Fiji"},"LXA":{"name":"Lhasa Gonggar Airport","city":"Lhasa","country":"China"},"RDD":{"name":"Redding Municipal Airport","city":"Redding","country":"United States"},"EUG":{"name":"Mahlon Sweet Field","city":"Eugene","country":"United States"},"IDA":{"name":"Idaho Falls Regional Airport","city":"Idaho Falls","country":"United States"},"MFR":{"name":"Rogue Valley International Medford Airport","city":"Medford","country":"United States"},"KBZ":{"name":"Kaikoura Airport","city":"Kaikoura","country":"New Zealand"},"RDM":{"name":"Roberts Field","city":"Redmond-Bend","country":"United States"},"PCN":{"name":"Picton Aerodrome","city":"Picton","country":"New Zealand"},"WDH":{"name":"Hosea Kutako International Airport","city":"Windhoek","country":"Namibia"},"YWH":{"name":"Victoria Harbour Seaplane Base","city":"Victoria","country":"Canada"},"TNA":{"name":"Yaoqiang Airport","city":"Jinan","country":"China"},"CZX":{"name":"Changzhou Benniu Airport","city":"Changzhou","country":"China"},"YBP":{"name":"Yibin Caiba Airport","city":"Yibin","country":"China"},"TJM":{"name":"Roshchino International Airport","city":"Tyumen","country":"Russia"},"CAK":{"name":"Akron Canton Regional Airport","city":"Akron","country":"United States"},"HSV":{"name":"Huntsville International Carl T Jones Field","city":"Huntsville","country":"United States"},"PKB":{"name":"Mid Ohio Valley Regional Airport","city":"PARKERSBURG","country":"United States"},"MGM":{"name":"Montgomery Regional (Dannelly Field) Airport","city":"MONTGOMERY","country":"United States"},"TRI":{"name":"Tri-Cities Regional TN/VA Airport","city":"BRISTOL","country":"United States"},"PAH":{"name":"Barkley Regional Airport","city":"PADUCAH","country":"United States"},"JIB":{"name":"Djibouti-Ambouli Airport","city":"Djibouti","country":"Djibouti"},"HAK":{"name":"Haikou Meilan International Airport","city":"Haikou","country":"China"},"MFA":{"name":"Mafia Island Airport","city":"Mafia Island","country":"Tanzania"},"PGA":{"name":"Page Municipal Airport","city":"Page","country":"United States"},"UII":{"name":"Utila Airport","city":"Utila","country":"Honduras"},"FCA":{"name":"Glacier Park International Airport","city":"Kalispell","country":"United States"},"MBS":{"name":"MBS International Airport","city":"Saginaw","country":"United States"},"BGM":{"name":"Greater Binghamton/Edwin A Link field","city":"Binghamton","country":"United States"},"BGW":{"name":"Baghdad International Airport","city":"Baghdad","country":"Iraq"},"NNT":{"name":"Nan Airport","city":"Nan","country":"Thailand"},"ROI":{"name":"Roi Et Airport","city":"Roi Et","country":"Thailand"},"BFV":{"name":"Buri Ram Airport","city":"Buri Ram","country":"Thailand"},"TDX":{"name":"Trat Airport","city":"Trat","country":"Thailand"},"BLH":{"name":"Blythe Airport","city":"Blythe","country":"United States"},"IQA":{"name":"Al Asad Air Base","city":"Al Asad","country":"Iraq"},"TQD":{"name":"Al Taqaddum Air Base","city":"Al Taqaddum","country":"Iraq"},"XQC":{"name":"Joint Base Balad","city":"Al Bakr","country":"Iraq"},"CRK":{"name":"Diosdado Macapagal International Airport","city":"Angeles City","country":"Philippines"},"SDK":{"name":"Sandakan Airport","city":"Sandakan","country":"Malaysia"},"LXG":{"name":"Luang Namtha Airport","city":"Luang Namtha","country":"Laos"},"ODY":{"name":"Oudomsay Airport","city":"Muang Xay","country":"Laos"},"SHE":{"name":"Taoxian Airport","city":"Shenyang","country":"China"},"DOY":{"name":"Dongying Shengli Airport","city":"Dongying","country":"China"},"MNI":{"name":"John A. Osborne Airport","city":"Geralds","country":"Montserrat"},"PSG":{"name":"Petersburg James A Johnson Airport","city":"Petersburg","country":"United States"},"LYA":{"name":"Luoyang Airport","city":"Luoyang","country":"China"},"XUZ":{"name":"Xuzhou Guanyin Airport","city":"Xuzhou","country":"China"},"MWQ":{"name":"Magway Airport","city":"Magwe","country":"Burma"},"KHM":{"name":"Kanti Airport","city":"Khamti","country":"Burma"},"DLI":{"name":"Lien Khuong Airport","city":"Dalat","country":"Vietnam"},"VDH":{"name":"Dong Hoi Airport","city":"Dong Hoi","country":"Vietnam"},"VKG":{"name":"Rach Gia Airport","city":"Rach Gia","country":"Vietnam"},"CAH":{"name":"Cà Mau Airport","city":"Ca Mau","country":"Vietnam"},"VCL":{"name":"Chu Lai International Airport","city":"Chu Lai","country":"Vietnam"},"TBB":{"name":"Dong Tac Airport","city":"Tuy Hoa","country":"Vietnam"},"PYY":{"name":"Mae Hong Son Airport","city":"Pai","country":"Thailand"},"BWK":{"name":"Bol Airport","city":"Brac","country":"Croatia"},"NSI":{"name":"Yaoundé Nsimalen International Airport","city":"Yaounde","country":"Cameroon"},"CKY":{"name":"Conakry International Airport","city":"Conakry","country":"Guinea"},"AAH":{"name":"Aachen-Merzbrück Airport","city":"Aachen","country":"Germany"},"FKB":{"name":"Karlsruhe Baden-Baden Airport","city":"Karlsruhe/Baden-Baden","country":"Germany"},"SFB":{"name":"Orlando Sanford International Airport","city":"Sanford","country":"United States"},"JST":{"name":"John Murtha Johnstown Cambria County Airport","city":"Johnstown","country":"United States"},"LUA":{"name":"Lukla Airport","city":"Lukla","country":"Nepal"},"BHP":{"name":"Bhojpur Airport","city":"Bhojpur","country":"Nepal"},"LDN":{"name":"Lamidanda Airport","city":"Lamidanda","country":"Nepal"},"JMO":{"name":"Jomsom Airport","city":"Jomsom","country":"Nepal"},"NGX":{"name":"Manang Airport","city":"Manang","country":"Nepal"},"PPL":{"name":"Phaplu Airport","city":"Phaplu","country":"Nepal"},"RUM":{"name":"Rumjatar Airport","city":"Rumjatar","country":"Nepal"},"DNP":{"name":"Tulsipur Airport","city":"Dang","country":"Nepal"},"RUK":{"name":"Rukum Chaurjahari Airport","city":"Rukumkot","country":"Nepal"},"JUM":{"name":"Jumla Airport","city":"Jumla","country":"Nepal"},"TPJ":{"name":"Taplejung Airport","city":"Taplejung","country":"Nepal"},"TMI":{"name":"Tumling Tar Airport","city":"Tumling Tar","country":"Nepal"},"SKH":{"name":"Surkhet Airport","city":"Surkhet","country":"Nepal"},"IMK":{"name":"Simikot Airport","city":"Simikot","country":"Nepal"},"DOP":{"name":"Dolpa Airport","city":"Dolpa","country":"Nepal"},"BJH":{"name":"Bajhang Airport","city":"Bajhang","country":"Nepal"},"DHI":{"name":"Dhangarhi Airport","city":"Dhangarhi","country":"Nepal"},"MWX":{"name":"Muan International Airport","city":"Muan","country":"South Korea"},"JTY":{"name":"Astypalaia Airport","city":"Astypalaia","country":"Greece"},"JIK":{"name":"Ikaria Airport","city":"Ikaria","country":"Greece"},"JKL":{"name":"Kalymnos Airport","city":"Kalymnos","country":"Greece"},"MLO":{"name":"Milos Airport","city":"Milos","country":"Greece"},"JNX":{"name":"Naxos Airport","city":"Cyclades Islands","country":"Greece"},"PAS":{"name":"Paros National Airport","city":"Paros","country":"Greece"},"KZS":{"name":"Kastelorizo Airport","city":"Kastelorizo","country":"Greece"},"RMF":{"name":"Marsa Alam International Airport","city":"Marsa Alam","country":"Egypt"},"NRN":{"name":"Weeze Airport","city":"Weeze","country":"Germany"},"USU":{"name":"Francisco B. Reyes Airport","city":"Busuanga","country":"Philippines"},"BXU":{"name":"Bancasi Airport","city":"Butuan","country":"Philippines"},"DPL":{"name":"Dipolog Airport","city":"Dipolog","country":"Philippines"},"LAO":{"name":"Laoag International Airport","city":"Laoag","country":"Philippines"},"LGP":{"name":"Legazpi City International Airport","city":"Legazpi","country":"Philippines"},"OZC":{"name":"Labo Airport","city":"Ozamis","country":"Philippines"},"CEB":{"name":"Mactan Cebu International Airport","city":"Cebu","country":"Philippines"},"NOD":{"name":"Norden-Norddeich Airport","city":"Norden","country":"Germany"},"JUI":{"name":"Juist Airport","city":"Juist","country":"Germany"},"BPS":{"name":"Porto Seguro Airport","city":"Porto Seguro","country":"Brazil"},"QIG":{"name":"Iguatu Airport","city":"Iguatu","country":"Brazil"},"PMW":{"name":"Brigadeiro Lysias Rodrigues Airport","city":"Palmas","country":"Brazil"},"CLV":{"name":"Nelson Ribeiro Guimarães Airport","city":"Caldas Novas","country":"Brazil"},"MSO":{"name":"Missoula International Airport","city":"Missoula","country":"United States"},"BKQ":{"name":"Blackall Airport","city":"Blackall","country":"Australia"},"BDB":{"name":"Bundaberg Airport","city":"Bundaberg","country":"Australia"},"GCN":{"name":"Grand Canyon National Park Airport","city":"Grand Canyon","country":"United States"},"SGR":{"name":"Sugar Land Regional Airport","city":"Sugar Land","country":"United States"},"APA":{"name":"Centennial Airport","city":"Denver","country":"United States"},"CVN":{"name":"Clovis Municipal Airport","city":"Clovis","country":"United States"},"FST":{"name":"Fort Stockton Pecos County Airport","city":"Fort Stockton","country":"United States"},"LVS":{"name":"Las Vegas Municipal Airport","city":"Las Vegas","country":"United States"},"IWS":{"name":"West Houston Airport","city":"Houston","country":"United States"},"LRU":{"name":"Las Cruces International Airport","city":"Las Cruces","country":"United States"},"BKD":{"name":"Stephens County Airport","city":"Breckenridge","country":"United States"},"TPL":{"name":"Draughon Miller Central Texas Regional Airport","city":"Temple","country":"United States"},"OZA":{"name":"Ozona Municipal Airport","city":"Ozona","country":"United States"},"KDM":{"name":"Kaadedhdhoo Airport","city":"Kaadedhdhoo","country":"Maldives"},"LAK":{"name":"Aklavik/Freddie Carmichael Airport","city":"Aklavik","country":"Canada"},"YWJ":{"name":"Déline Airport","city":"Deline","country":"Canada"},"ZFN":{"name":"Tulita Airport","city":"Tulita","country":"Canada"},"YGH":{"name":"Fort Good Hope Airport","city":"Fort Good Hope","country":"Canada"},"TAH":{"name":"Tanna Airport","city":"Tanna","country":"Vanuatu"},"YPC":{"name":"Paulatuk (Nora Aliqatchialuk Ruben) Airport","city":"Paulatuk","country":"Canada"},"SRZ":{"name":"El Trompillo Airport","city":"Santa Cruz","country":"Bolivia"},"SAB":{"name":"Juancho E. Yrausquin Airport","city":"Saba","country":"Netherlands Antilles"},"EGE":{"name":"Eagle County Regional Airport","city":"Vail","country":"United States"},"SKN":{"name":"Stokmarknes Skagen Airport","city":"Stokmarknes","country":"Norway"},"CGF":{"name":"Cuyahoga County Airport","city":"Richmond Heights","country":"United States"},"MFD":{"name":"Mansfield Lahm Regional Airport","city":"Mansfield","country":"United States"},"CSG":{"name":"Columbus Metropolitan Airport","city":"Columbus","country":"United States"},"LAW":{"name":"Lawton Fort Sill Regional Airport","city":"Lawton","country":"United States"},"FNL":{"name":"Northern Colorado Regional Airport","city":"Fort Collins","country":"United States"},"FLG":{"name":"Flagstaff Pulliam Airport","city":"Flagstaff","country":"United States"},"TVL":{"name":"Lake Tahoe Airport","city":"South Lake Tahoe","country":"United States"},"TWF":{"name":"Joslin Field Magic Valley Regional Airport","city":"Twin Falls","country":"United States"},"MVY":{"name":"Martha's Vineyard Airport","city":"Vineyard Haven MA","country":"United States"},"CON":{"name":"Concord Municipal Airport","city":"Concord NH","country":"United States"},"GON":{"name":"Groton New London Airport","city":"Groton CT","country":"United States"},"STC":{"name":"St Cloud Regional Airport","city":"Saint Cloud","country":"United States"},"BPE":{"name":"Qinhuangdao Beidaihe Airport","city":"Bagan","country":"Burma"},"GTR":{"name":"Golden Triangle Regional Airport","city":"Columbus Mississippi","country":"United States"},"GOJ":{"name":"Nizhny Novgorod Strigino International Airport","city":"Nizhniy Novgorod","country":"Russia"},"HQM":{"name":"Bowerman Airport","city":"Hoquiam","country":"United States"},"ERI":{"name":"Erie International Tom Ridge Field","city":"Erie","country":"United States"},"HYA":{"name":"Barnstable Municipal Boardman Polando Field","city":"Barnstable","country":"United States"},"SPR":{"name":"San Pedro Airport","city":"San Pedro","country":"Belize"},"SDX":{"name":"Sedona Airport","city":"Sedona","country":"United States"},"MGW":{"name":"Morgantown Municipal Walter L. Bill Hart Field","city":"Morgantown","country":"United States"},"CRW":{"name":"Yeager Airport","city":"Charleston","country":"United States"},"AVP":{"name":"Wilkes Barre Scranton International Airport","city":"Scranton","country":"United States"},"BJI":{"name":"Bemidji Regional Airport","city":"Bemidji","country":"United States"},"THG":{"name":"Thangool Airport","city":"Biloela","country":"Australia"},"FGI":{"name":"Fagali'i Airport","city":"Apia","country":"Samoa"},"BNK":{"name":"Ballina Byron Gateway Airport","city":"Ballina Byron Bay","country":"Australia"},"FAR":{"name":"Hector International Airport","city":"Fargo","country":"United States"},"MKC":{"name":"Charles B. Wheeler Downtown Airport","city":"Kansas City","country":"United States"},"RBE":{"name":"Ratanakiri Airport","city":"Ratanakiri","country":"Cambodia"},"GCC":{"name":"Gillette Campbell County Airport","city":"Gillette","country":"United States"},"TOF":{"name":"Bogashevo Airport","city":"Tomsk","country":"Russia"},"NZJ":{"name":"El Toro Marine Corps Air Station","city":"Santa Ana","country":"United States"},"PHY":{"name":"Phetchabun Airport","city":"Phetchabun","country":"Thailand"},"CJM":{"name":"Chumphon Airport","city":"Chumphon","country":"Thailand"},"JZH":{"name":"Jiuzhai Huanglong Airport","city":"Jiuzhaigou","country":"China"},"SWA":{"name":"Jieyang Chaoshan International Airport","city":"Shantou","country":"China"},"GEO":{"name":"Cheddi Jagan International Airport","city":"Georgetown","country":"Guyana"},"AGT":{"name":"Guarani International Airport","city":"Ciudad del Este","country":"Paraguay"},"OGL":{"name":"Eugene F. Correira International Airport","city":"Georgetown","country":"Guyana"},"KAI":{"name":"Kaieteur International Airport","city":"Kaieteur","country":"Guyana"},"DNH":{"name":"Dunhuang Airport","city":"Dunhuang","country":"China"},"AOI":{"name":"Ancona Falconara Airport","city":"Ancona","country":"Italy"},"TCP":{"name":"Taba International Airport","city":"Taba","country":"Egypt"},"LYB":{"name":"Edward Bodden Airfield","city":"Little Cayman","country":"Cayman Islands"},"BJV":{"name":"Milas Bodrum International Airport","city":"Bodrum","country":"Turkey"},"TBJ":{"name":"Tabarka 7 Novembre Airport","city":"Tabarka","country":"Tunisia"},"SAW":{"name":"Sabiha Gökçen International Airport","city":"Istanbul","country":"Turkey"},"SCE":{"name":"University Park Airport","city":"State College Pennsylvania","country":"United States"},"BME":{"name":"Broome International Airport","city":"Broome","country":"Australia"},"NTL":{"name":"Newcastle Airport","city":"Newcastle","country":"Australia"},"KLU":{"name":"Klagenfurt Airport","city":"Klagenfurt","country":"Austria"},"HFT":{"name":"Hammerfest Airport","city":"Hammerfest","country":"Norway"},"HVG":{"name":"Valan Airport","city":"Honningsvag","country":"Norway"},"MEH":{"name":"Mehamn Airport","city":"Mehamn","country":"Norway"},"VDS":{"name":"Vadsø Airport","city":"Vadsø","country":"Norway"},"IKA":{"name":"Imam Khomeini International Airport","city":"Tehran","country":"Iran"},"MHD":{"name":"Mashhad International Airport","city":"Mashhad","country":"Iran"},"UIK":{"name":"Ust-Ilimsk Airport","city":"Ust Ilimsk","country":"Russia"},"MEI":{"name":"Key Field","city":"Meridian","country":"United States"},"SPI":{"name":"Abraham Lincoln Capital Airport","city":"Springfield","country":"United States"},"CEZ":{"name":"Cortez Municipal Airport","city":"Cortez","country":"United States"},"HDN":{"name":"Yampa Valley Airport","city":"Hayden","country":"United States"},"GUP":{"name":"Gallup Municipal Airport","city":"Gallup","country":"United States"},"LBL":{"name":"Liberal Mid-America Regional Airport","city":"Liberal","country":"United States"},"LAA":{"name":"Lamar Municipal Airport","city":"Lamar","country":"United States"},"GLD":{"name":"Renner Field-Goodland Municipal Airport","city":"Goodland","country":"United States"},"COD":{"name":"Yellowstone Regional Airport","city":"Cody","country":"United States"},"ISC":{"name":"St. Mary's Airport","city":"ST MARY\\'S","country":"United Kingdom"},"SGF":{"name":"Springfield Branson National Airport","city":"Springfield","country":"United States"},"NVK":{"name":"Narvik Framnes Airport","city":"Narvik","country":"Norway"},"BVG":{"name":"Berlevåg Airport","city":"Berlevag","country":"Norway"},"NSK":{"name":"Norilsk-Alykel Airport","city":"Norilsk","country":"Russia"},"AAQ":{"name":"Anapa Vityazevo Airport","city":"Anapa","country":"Russia"},"JLN":{"name":"Joplin Regional Airport","city":"Joplin","country":"United States"},"ABE":{"name":"Lehigh Valley International Airport","city":"Allentown","country":"United States"},"XNA":{"name":"Northwest Arkansas Regional Airport","city":"Bentonville","country":"United States"},"GUW":{"name":"Atyrau Airport","city":"Atyrau","country":"Kazakhstan"},"KZO":{"name":"Kzyl-Orda Southwest Airport","city":"Kzyl-Orda","country":"Kazakhstan"},"SBN":{"name":"South Bend Regional Airport","city":"South Bend","country":"United States"},"BKA":{"name":"Bykovo Airport","city":"Moscow","country":"Russia"},"ARH":{"name":"Talagi Airport","city":"Arkhangelsk","country":"Russia"},"RTW":{"name":"Saratov Central Airport","city":"Saratov","country":"Russia"},"NUX":{"name":"Novy Urengoy Airport","city":"Novy Urengoy","country":"Russia"},"NOJ":{"name":"Noyabrsk Airport","city":"Noyabrsk","country":"Russia"},"SCO":{"name":"Aktau Airport","city":"Aktau","country":"Kazakhstan"},"UCT":{"name":"Ukhta Airport","city":"Ukhta","country":"Russia"},"USK":{"name":"Usinsk Airport","city":"Usinsk","country":"Russia"},"PEX":{"name":"Pechora Airport","city":"Pechora","country":"Russia"},"NNM":{"name":"Naryan Mar Airport","city":"Naryan-Mar","country":"Russia"},"PKV":{"name":"Pskov Airport","city":"Pskov","country":"Russia"},"KGP":{"name":"Kogalym International Airport","city":"Kogalym","country":"Russia"},"KJA":{"name":"Yemelyanovo Airport","city":"Krasnoyarsk","country":"Russia"},"KGF":{"name":"Sary-Arka Airport","city":"Karaganda","country":"Kazakhstan"},"URJ":{"name":"Uray Airport","city":"Uraj","country":"Russia"},"IWA":{"name":"Ivanovo South Airport","city":"Ivanovo","country":"Russia"},"CGQ":{"name":"Longjia Airport","city":"Changchun","country":"China"},"KIJ":{"name":"Niigata Airport","city":"Niigata","country":"Japan"},"JON":{"name":"Johnston Atoll Airport","city":"Johnston Island","country":"Johnston Atoll"},"SMD":{"name":"Smith Field","city":"Fort Wayne IN","country":"United States"},"ACV":{"name":"California Redwood Coast-Humboldt County Airport","city":"Arcata CA","country":"United States"},"OAJ":{"name":"Albert J Ellis Airport","city":"Jacksonville NC","country":"United States"},"TCL":{"name":"Tuscaloosa Regional Airport","city":"Tuscaloosa AL","country":"United States"},"DBQ":{"name":"Dubuque Regional Airport","city":"Dubuque IA","country":"United States"},"HHP":{"name":"Shun Tak Heliport","city":"Hong Kong","country":"Hong Kong"},"ATD":{"name":"Uru Harbour Airport","city":"Atoifi","country":"Solomon Islands"},"AKS":{"name":"Gwaunaru'u Airport","city":"Auki","country":"Solomon Islands"},"BAS":{"name":"Ballalae Airport","city":"Ballalae","country":"Solomon Islands"},"FRE":{"name":"Fera/Maringe Airport","city":"Fera Island","country":"Solomon Islands"},"MBU":{"name":"Babanakira Airport","city":"Mbambanakira","country":"Solomon Islands"},"IRA":{"name":"Ngorangora Airport","city":"Kirakira","country":"Solomon Islands"},"SCZ":{"name":"Santa Cruz/Graciosa Bay/Luova Airport","city":"Santa Cruz/Graciosa Bay/Luova","country":"Solomon Islands"},"MUA":{"name":"Munda Airport","city":"Munda","country":"Solomon Islands"},"GZO":{"name":"Nusatupe Airport","city":"Gizo","country":"Solomon Islands"},"MNY":{"name":"Mono Airport","city":"Stirling Island","country":"Solomon Islands"},"RNL":{"name":"Rennell/Tingoa Airport","city":"Rennell Island","country":"Solomon Islands"},"RUS":{"name":"Marau Airport","city":"Marau","country":"Solomon Islands"},"VAO":{"name":"Suavanao Airport","city":"Suavanao","country":"Solomon Islands"},"KGE":{"name":"Kaghau Airport","city":"Kagau Island","country":"Solomon Islands"},"RBV":{"name":"Ramata Airport","city":"Ramata","country":"Solomon Islands"},"BUA":{"name":"Buka Airport","city":"Buka Island","country":"Papua New Guinea"},"CMU":{"name":"Chimbu Airport","city":"Kundiawa","country":"Papua New Guinea"},"DAU":{"name":"Daru Airport","city":"Daru","country":"Papua New Guinea"},"GUR":{"name":"Gurney Airport","city":"Gurney","country":"Papua New Guinea"},"PNP":{"name":"Girua Airport","city":"Girua","country":"Papua New Guinea"},"HKN":{"name":"Kimbe Airport","city":"Hoskins","country":"Papua New Guinea"},"UNG":{"name":"Kiunga Airport","city":"Kiunga","country":"Papua New Guinea"},"KRI":{"name":"Kikori Airport","city":"Kikori","country":"Papua New Guinea"},"KMA":{"name":"Kerema Airport","city":"Kerema","country":"Papua New Guinea"},"KVG":{"name":"Kavieng Airport","city":"Kavieng","country":"Papua New Guinea"},"MDU":{"name":"Mendi Airport","city":"Mendi","country":"Papua New Guinea"},"MAS":{"name":"Momote Airport","city":"Momote","country":"Papua New Guinea"},"MXH":{"name":"Moro Airport","city":"Moro","country":"Papua New Guinea"},"MIS":{"name":"Misima Island Airport","city":"Misima Island","country":"Papua New Guinea"},"TIZ":{"name":"Tari Airport","city":"Tari","country":"Papua New Guinea"},"TBG":{"name":"Tabubil Airport","city":"Tabubil","country":"Papua New Guinea"},"RAB":{"name":"Tokua Airport","city":"Tokua","country":"Papua New Guinea"},"VAI":{"name":"Vanimo Airport","city":"Vanimo","country":"Papua New Guinea"},"WBM":{"name":"Wapenamanda Airport","city":"Wapenamanda","country":"Papua New Guinea"},"LLU":{"name":"Alluitsup Paa Heliport","city":"Alluitsup Paa","country":"Greenland"},"CNP":{"name":"Neerlerit Inaat Airport","city":"Neerlerit Inaat","country":"Greenland"},"JFR":{"name":"Paamiut Heliport","city":"Paamiut","country":"Greenland"},"JGO":{"name":"Qeqertarsuaq Heliport","city":"Qeqertarsuaq Airport","country":"Greenland"},"JJU":{"name":"Qaqortoq Heliport","city":"Qaqortoq","country":"Greenland"},"JSU":{"name":"Maniitsoq Airport","city":"Maniitsoq","country":"Greenland"},"JNN":{"name":"Nanortalik Heliport","city":"Nanortalik","country":"Greenland"},"JNS":{"name":"Narsaq Heliport","city":"Narsaq","country":"Greenland"},"NAQ":{"name":"Qaanaaq Airport","city":"Qaanaaq","country":"Greenland"},"JHS":{"name":"Sisimiut Airport","city":"Sisimiut","country":"Greenland"},"JUV":{"name":"Upernavik Airport","city":"Upernavik","country":"Greenland"},"JQA":{"name":"Qaarsut Airport","city":"Uummannaq","country":"Greenland"},"GRY":{"name":"Grímsey Airport","city":"Grímsey","country":"Iceland"},"THO":{"name":"Thorshofn Airport","city":"Thorshofn","country":"Iceland"},"VPN":{"name":"Vopnafjörður Airport","city":"Vopnafjörður","country":"Iceland"},"YWS":{"name":"Whistler/Green Lake Water Aerodrome","city":"Whistler","country":"Canada"},"YAA":{"name":"Anahim Lake Airport","city":"Anahim Lake","country":"Canada"},"YWM":{"name":"Williams Harbour Airport","city":"Williams Harbour","country":"Canada"},"YFX":{"name":"St. Lewis (Fox Harbour) Airport","city":"St. Lewis","country":"Canada"},"YHA":{"name":"Port Hope Simpson Airport","city":"Port Hope Simpson","country":"Canada"},"YRG":{"name":"Rigolet Airport","city":"Rigolet","country":"Canada"},"YCK":{"name":"Colville Lake Airport","city":"Colville Lake","country":"Canada"},"YLE":{"name":"Whatì Airport","city":"Whatì","country":"Canada"},"SUR":{"name":"Summer Beaver Airport","city":"Summer Beaver","country":"Canada"},"YAX":{"name":"Wapekeka Airport","city":"Angling Lake","country":"Canada"},"WNN":{"name":"Wunnumin Lake Airport","city":"Wunnumin Lake","country":"Canada"},"YNO":{"name":"North Spirit Lake Airport","city":"North Spirit Lake","country":"Canada"},"XBE":{"name":"Bearskin Lake Airport","city":"Bearskin Lake","country":"Canada"},"KIF":{"name":"Kingfisher Lake Airport","city":"Kingfisher Lake","country":"Canada"},"YOG":{"name":"Ogoki Post Airport","city":"Ogoki Post","country":"Canada"},"YHP":{"name":"Poplar Hill Airport","city":"Poplar Hill","country":"Canada"},"YKU":{"name":"Chisasibi Airport","city":"Chisasibi","country":"Canada"},"ZTB":{"name":"Tête-à-la-Baleine Airport","city":"Tête-à-la-Baleine","country":"Canada"},"ZLT":{"name":"La Tabatière Airport","city":"La Tabatière","country":"Canada"},"YAC":{"name":"Cat Lake Airport","city":"Cat Lake","country":"Canada"},"YAG":{"name":"Fort Frances Municipal Airport","city":"Fort Frances","country":"Canada"},"XKS":{"name":"Kasabonika Airport","city":"Kasabonika","country":"Canada"},"YKG":{"name":"Kangirsuk Airport","city":"Kangirsuk","country":"Canada"},"YAT":{"name":"Attawapiskat Airport","city":"Attawapiskat","country":"Canada"},"YBE":{"name":"Uranium City Airport","city":"Uranium City","country":"Canada"},"YBX":{"name":"Lourdes de Blanc Sablon Airport","city":"Lourdes-De-Blanc-Sablon","country":"Canada"},"YRF":{"name":"Cartwright Airport","city":"Cartwright","country":"Canada"},"YCS":{"name":"Chesterfield Inlet Airport","city":"Chesterfield Inlet","country":"Canada"},"YDP":{"name":"Nain Airport","city":"Nain","country":"Canada"},"YER":{"name":"Fort Severn Airport","city":"Fort Severn","country":"Canada"},"YFA":{"name":"Fort Albany Airport","city":"Fort Albany","country":"Canada"},"YFH":{"name":"Fort Hope Airport","city":"Fort Hope","country":"Canada"},"YMN":{"name":"Makkovik Airport","city":"Makkovik","country":"Canada"},"YGB":{"name":"Texada Gillies Bay Airport","city":"Texada","country":"Canada"},"YGO":{"name":"Gods Lake Narrows Airport","city":"Gods Lake Narrows","country":"Canada"},"YGT":{"name":"Igloolik Airport","city":"Igloolik","country":"Canada"},"YGW":{"name":"Kuujjuarapik Airport","city":"Kuujjuarapik","country":"Canada"},"YGX":{"name":"Gillam Airport","city":"Gillam","country":"Canada"},"YGZ":{"name":"Grise Fiord Airport","city":"Grise Fiord","country":"Canada"},"YQC":{"name":"Quaqtaq Airport","city":"Quaqtaq","country":"Canada"},"CXH":{"name":"Vancouver Harbour Water Aerodrome","city":"Vancouver","country":"Canada"},"YNS":{"name":"Nemiscau Airport","city":"Nemiscau","country":"Canada"},"YHO":{"name":"Hopedale Airport","city":"Hopedale","country":"Canada"},"YHR":{"name":"Chevery Airport","city":"Chevery","country":"Canada"},"YIK":{"name":"Ivujivik Airport","city":"Ivujivik","country":"Canada"},"YIV":{"name":"Island Lake Airport","city":"Island Lake","country":"Canada"},"AKV":{"name":"Akulivik Airport","city":"Akulivik","country":"Canada"},"YKQ":{"name":"Waskaganish Airport","city":"Waskaganish","country":"Canada"},"YPJ":{"name":"Aupaluk Airport","city":"Aupaluk","country":"Canada"},"YLC":{"name":"Kimmirut Airport","city":"Kimmirut","country":"Canada"},"YLH":{"name":"Lansdowne House Airport","city":"Lansdowne House","country":"Canada"},"XGR":{"name":"Kangiqsualujjuaq (Georges River) Airport","city":"Kangiqsualujjuaq","country":"Canada"},"YMH":{"name":"Mary's Harbour Airport","city":"Mary's Harbour","country":"Canada"},"YMT":{"name":"Chapais Airport","city":"Chibougamau","country":"Canada"},"YUD":{"name":"Umiujaq Airport","city":"Umiujaq","country":"Canada"},"YNC":{"name":"Wemindji Airport","city":"Wemindji","country":"Canada"},"YNE":{"name":"Norway House Airport","city":"Norway House","country":"Canada"},"YNL":{"name":"Points North Landing Airport","city":"Points North Landing","country":"Canada"},"YOH":{"name":"Oxford House Airport","city":"Oxford House","country":"Canada"},"YPH":{"name":"Inukjuak Airport","city":"Inukjuak","country":"Canada"},"YPM":{"name":"Pikangikum Airport","city":"Pikangikum","country":"Canada"},"YPO":{"name":"Peawanuck Airport","city":"Peawanuck","country":"Canada"},"YPW":{"name":"Powell River Airport","city":"Powell River","country":"Canada"},"YQD":{"name":"The Pas Airport","city":"The Pas","country":"Canada"},"YQN":{"name":"Nakina Airport","city":"Nakina","country":"Canada"},"YRA":{"name":"Rae Lakes Airport","city":"Gamètì","country":"Canada"},"YRL":{"name":"Red Lake Airport","city":"Red Lake","country":"Canada"},"YSF":{"name":"Stony Rapids Airport","city":"Stony Rapids","country":"Canada"},"YSK":{"name":"Sanikiluaq Airport","city":"Sanikiluaq","country":"Canada"},"YST":{"name":"St. Theresa Point Airport","city":"St. Theresa Point","country":"Canada"},"YTL":{"name":"Big Trout Lake Airport","city":"Big Trout Lake","country":"Canada"},"YVZ":{"name":"Deer Lake Airport","city":"Deer Lake","country":"Canada"},"YWP":{"name":"Webequie Airport","city":"Webequie","country":"Canada"},"YXN":{"name":"Whale Cove Airport","city":"Whale Cove","country":"Canada"},"YZG":{"name":"Salluit Airport","city":"Salluit","country":"Canada"},"ZAC":{"name":"York Landing Airport","city":"York Landing","country":"Canada"},"ILF":{"name":"Ilford Airport","city":"Ilford","country":"Canada"},"ZBF":{"name":"Bathurst Airport","city":"Bathurst","country":"Canada"},"ZEM":{"name":"Eastmain River Airport","city":"Eastmain River","country":"Canada"},"ZFD":{"name":"Fond-Du-Lac Airport","city":"Fond-Du-Lac","country":"Canada"},"ZGI":{"name":"Gods River Airport","city":"Gods River","country":"Canada"},"ZJN":{"name":"Swan River Airport","city":"Swan River","country":"Canada"},"ZKE":{"name":"Kashechewan Airport","city":"Kashechewan","country":"Canada"},"MSA":{"name":"Muskrat Dam Airport","city":"Muskrat Dam","country":"Canada"},"ZMT":{"name":"Masset Airport","city":"Masset","country":"Canada"},"ZPB":{"name":"Sachigo Lake Airport","city":"Sachigo Lake","country":"Canada"},"ZRJ":{"name":"Round Lake (Weagamow Lake) Airport","city":"Round Lake","country":"Canada"},"ZSJ":{"name":"Sandy Lake Airport","city":"Sandy Lake","country":"Canada"},"ZTM":{"name":"Shamattawa Airport","city":"Shamattawa","country":"Canada"},"ZUM":{"name":"Churchill Falls Airport","city":"Churchill Falls","country":"Canada"},"ZWL":{"name":"Wollaston Lake Airport","city":"Wollaston Lake","country":"Canada"},"BLJ":{"name":"Batna Airport","city":"Batna","country":"Algeria"},"CBH":{"name":"Béchar Boudghene Ben Ali Lotfi Airport","city":"Béchar","country":"Algeria"},"BMW":{"name":"Bordj Badji Mokhtar Airport","city":"Bordj Badji Mokhtar","country":"Algeria"},"ELU":{"name":"Guemar Airport","city":"Guemar","country":"Algeria"},"KMS":{"name":"Kumasi Airport","city":"Kumasi","country":"Ghana"},"HDF":{"name":"Heringsdorf Airport","city":"Heringsdorf","country":"Germany"},"HEI":{"name":"Heide-Büsum Airport","city":"Büsum","country":"Germany"},"HGL":{"name":"Helgoland-Düne Airport","city":"Helgoland","country":"Germany"},"SJY":{"name":"Seinäjoki Airport","city":"Seinäjoki / Ilmajoki","country":"Finland"},"NQT":{"name":"Nottingham Airport","city":"Nottingham","country":"United Kingdom"},"CAL":{"name":"Campbeltown Airport","city":"Campbeltown","country":"United Kingdom"},"EOI":{"name":"Eday Airport","city":"Eday","country":"United Kingdom"},"FIE":{"name":"Fair Isle Airport","city":"Fair Isle","country":"United Kingdom"},"NRL":{"name":"North Ronaldsay Airport","city":"North Ronaldsay","country":"United Kingdom"},"PPW":{"name":"Papa Westray Airport","city":"Papa Westray","country":"United Kingdom"},"SOY":{"name":"Stronsay Airport","city":"Stronsay","country":"United Kingdom"},"NDY":{"name":"Sanday Airport","city":"Sanday","country":"United Kingdom"},"LWK":{"name":"Lerwick / Tingwall Airport","city":"Lerwick","country":"United Kingdom"},"WRY":{"name":"Westray Airport","city":"Westray","country":"United Kingdom"},"LEQ":{"name":"Land's End Airport","city":"Land's End","country":"United Kingdom"},"PZE":{"name":"Penzance Heliport","city":"Penzance","country":"United Kingdom"},"VLY":{"name":"Anglesey Airport","city":"Angelsey","country":"United Kingdom"},"BRR":{"name":"Barra Airport","city":"Barra","country":"United Kingdom"},"CFN":{"name":"Donegal Airport","city":"Dongloe","country":"Ireland"},"CNL":{"name":"Sindal Airport","city":"Sindal","country":"Denmark"},"LKN":{"name":"Leknes Airport","city":"Leknes","country":"Norway"},"OSY":{"name":"Namsos Høknesøra Airport","city":"Namsos","country":"Norway"},"RET":{"name":"Røst Airport","city":"Røst","country":"Norway"},"SDN":{"name":"Sandane Airport (Anda)","city":"Sandane","country":"Norway"},"SOG":{"name":"Sogndal Airport","city":"Sogndal","country":"Norway"},"SVJ":{"name":"Svolvær Helle Airport","city":"Svolvær","country":"Norway"},"SOJ":{"name":"Sørkjosen Airport","city":"Sorkjosen","country":"Norway"},"VRY":{"name":"Værøy Heliport","city":"Værøy","country":"Norway"},"BZG":{"name":"Bydgoszcz Ignacy Jan Paderewski Airport","city":"Bydgoszcz","country":"Poland"},"LCJ":{"name":"Łódź Władysław Reymont Airport","city":"Lodz","country":"Poland"},"OSD":{"name":"Åre Östersund Airport","city":"Östersund","country":"Sweden"},"HFS":{"name":"Hagfors Airport","city":"Hagfors","country":"Sweden"},"KSD":{"name":"Karlstad Airport","city":"Karlstad","country":"Sweden"},"TYF":{"name":"Torsby Airport","city":"Torsby","country":"Sweden"},"AGH":{"name":"Ängelholm-Helsingborg Airport","city":"Ängelholm","country":"Sweden"},"SQO":{"name":"Storuman Airport","city":"Mohed","country":"Sweden"},"HMV":{"name":"Hemavan Airport","city":"Hemavan","country":"Sweden"},"VNT":{"name":"Ventspils International Airport","city":"Ventspils","country":"Latvia"},"QRA":{"name":"Rand Airport","city":"Johannesburg","country":"South Africa"},"MQP":{"name":"Kruger Mpumalanga International Airport","city":"Mpumalanga","country":"South Africa"},"AAM":{"name":"Malamala Airport","city":"Malamala","country":"South Africa"},"MBD":{"name":"Mmabatho International Airport","city":"Mafeking","country":"South Africa"},"GNZ":{"name":"Ghanzi Airport","city":"Ghanzi","country":"Botswana"},"ORP":{"name":"Orapa Airport","city":"Orapa","country":"Botswana"},"SWX":{"name":"Shakawe Airport","city":"Shakawe","country":"Botswana"},"TLD":{"name":"Limpopo Valley Airport","city":"Tuli Lodge","country":"Botswana"},"DIS":{"name":"Ngot Nzoungou Airport","city":"Loubomo","country":"Congo (Brazzaville)"},"CIP":{"name":"Chipata Airport","city":"Chipata","country":"Zambia"},"YVA":{"name":"Iconi Airport","city":"Moroni","country":"Comoros"},"WAQ":{"name":"Antsalova Airport","city":"Antsalova","country":"Madagascar"},"JVA":{"name":"Ankavandra Airport","city":"Ankavandra","country":"Madagascar"},"BMD":{"name":"Belo sur Tsiribihina Airport","city":"Belo sur Tsiribihina","country":"Madagascar"},"MXT":{"name":"Maintirano Airport","city":"Maintirano","country":"Madagascar"},"TVA":{"name":"Morafenobe Airport","city":"Morafenobe","country":"Madagascar"},"WTA":{"name":"Tambohorano Airport","city":"Tambohorano","country":"Madagascar"},"WTS":{"name":"Tsiroanomandidy Airport","city":"Tsiroanomandidy","country":"Madagascar"},"WAM":{"name":"Ambatondrazaka Airport","city":"Ambatondrazaka","country":"Madagascar"},"WPB":{"name":"Port Bergé Airport","city":"Port Bergé","country":"Madagascar"},"DWB":{"name":"Soalala Airport","city":"Soalala","country":"Madagascar"},"WMP":{"name":"Mampikony Airport","city":"Mampikony","country":"Madagascar"},"WMA":{"name":"Mandritsara Airport","city":"Mandritsara","country":"Madagascar"},"MJA":{"name":"Manja Airport","city":"Manja","country":"Madagascar"},"CBT":{"name":"Catumbela Airport","city":"Catumbela","country":"Angola"},"DUE":{"name":"Dundo Airport","city":"Dundo","country":"Angola"},"VPE":{"name":"Ngjiva Pereira Airport","city":"Ondjiva","country":"Angola"},"MSZ":{"name":"Namibe Airport","city":"Mocamedes","country":"Angola"},"KOU":{"name":"Koulamoutou Mabimbi Airport","city":"Koulamoutou","country":"Gabon"},"MJL":{"name":"Mouilla Ville Airport","city":"Mouila","country":"Gabon"},"TCH":{"name":"Tchibanga Airport","city":"Tchibanga","country":"Gabon"},"VPY":{"name":"Chimoio Airport","city":"Chimoio","country":"Mozambique"},"SRH":{"name":"Sarh Airport","city":"Sarh","country":"Chad"},"CMK":{"name":"Club Makokola Airport","city":"Club Makokola","country":"Malawi"},"LUD":{"name":"Luderitz Airport","city":"Luderitz","country":"Namibia"},"OND":{"name":"Ondangwa Airport","city":"Ondangwa","country":"Namibia"},"OMD":{"name":"Oranjemund Airport","city":"Oranjemund","country":"Namibia"},"SWP":{"name":"Swakopmund Airport","city":"Swakopmund","country":"Namibia"},"ERS":{"name":"Eros Airport","city":"Windhoek","country":"Namibia"},"BOA":{"name":"Boma Airport","city":"Boma","country":"Congo (Kinshasa)"},"MAT":{"name":"Tshimpi Airport","city":"Matadi","country":"Congo (Kinshasa)"},"INO":{"name":"Inongo Airport","city":"Inongo","country":"Congo (Kinshasa)"},"NIO":{"name":"Nioki Airport","city":"Nioki","country":"Congo (Kinshasa)"},"KRZ":{"name":"Basango Mboliasa Airport","city":"Kiri","country":"Congo (Kinshasa)"},"BSU":{"name":"Basankusu Airport","city":"Basankusu","country":"Congo (Kinshasa)"},"TSH":{"name":"Tshikapa Airport","city":"Tshikapa","country":"Congo (Kinshasa)"},"LJA":{"name":"Lodja Airport","city":"Lodja","country":"Congo (Kinshasa)"},"PFR":{"name":"Ilebo Airport","city":"Ilebo","country":"Congo (Kinshasa)"},"OUK":{"name":"Outer Skerries Airport","city":"Outer Skerries","country":"United Kingdom"},"GMZ":{"name":"La Gomera Airport","city":"La Gomera","country":"Spain"},"BTE":{"name":"Sherbro International Airport","city":"Bonthe","country":"Sierra Leone"},"KBS":{"name":"Bo Airport","city":"Bo","country":"Sierra Leone"},"KEN":{"name":"Kenema Airport","city":"Kenema","country":"Sierra Leone"},"OXB":{"name":"Osvaldo Vieira International Airport","city":"Bissau","country":"Guinea-Bissau"},"SMW":{"name":"Smara Airport","city":"Smara","country":"Western Sahara"},"VIL":{"name":"Dakhla Airport","city":"Dakhla","country":"Western Sahara"},"ESU":{"name":"Mogador Airport","city":"Essadouira","country":"Morocco"},"EUN":{"name":"Hassan I Airport","city":"El Aaiún","country":"Western Sahara"},"NDR":{"name":"Nador International Airport","city":"El Aroui","country":"Morocco"},"BCO":{"name":"Baco Airport","city":"Baco","country":"Ethiopia"},"BEI":{"name":"Beica Airport","city":"Beica","country":"Ethiopia"},"DSE":{"name":"Combolcha Airport","city":"Dessie","country":"Ethiopia"},"DEM":{"name":"Dembidollo Airport","city":"Dembidollo","country":"Ethiopia"},"GDE":{"name":"Gode Airport","city":"Gode","country":"Ethiopia"},"GOR":{"name":"Gore Airport","city":"Gore","country":"Ethiopia"},"ABK":{"name":"Kabri Dehar Airport","city":"Kabri Dehar","country":"Ethiopia"},"MTF":{"name":"Mizan Teferi Airport","city":"Mizan Teferi","country":"Ethiopia"},"TIE":{"name":"Tippi Airport","city":"Tippi","country":"Ethiopia"},"ALU":{"name":"Alula Airport","city":"Alula","country":"Somalia"},"BSA":{"name":"Bosaso Airport","city":"Bosaso","country":"Somalia"},"MGQ":{"name":"Aden Adde International Airport","city":"Mogadishu","country":"Somalia"},"GLK":{"name":"Galcaio Airport","city":"Galcaio","country":"Somalia"},"BUO":{"name":"Burao Airport","city":"Burao","country":"Somalia"},"AAC":{"name":"El Arish International Airport","city":"El Arish","country":"Egypt"},"ATZ":{"name":"Assiut International Airport","city":"Asyut","country":"Egypt"},"ASV":{"name":"Amboseli Airport","city":"Amboseli National Park","country":"Kenya"},"LKG":{"name":"Lokichoggio Airport","city":"Lokichoggio","country":"Kenya"},"MYD":{"name":"Malindi Airport","city":"Malindi","country":"Kenya"},"NYK":{"name":"Nanyuki Airport","city":"Nanyuki","country":"Kenya"},"SRX":{"name":"Gardabya Airport","city":"Sirt","country":"Libya"},"TOB":{"name":"Gamal Abdel Nasser Airport","city":"Tobruk","country":"Libya"},"MJI":{"name":"Mitiga Airport","city":"Tripoli","country":"Libya"},"LAQ":{"name":"La Abraq Airport","city":"Al Bayda'","country":"Libya"},"ATB":{"name":"Atbara Airport","city":"Atbara","country":"Sudan"},"UYL":{"name":"Nyala Airport","city":"Nyala","country":"Sudan"},"PZU":{"name":"Port Sudan New International Airport","city":"Port Sudan","country":"Sudan"},"BKZ":{"name":"Bukoba Airport","city":"Bukoba","country":"Tanzania"},"TKQ":{"name":"Kigoma Airport","city":"Kigoma","country":"Tanzania"},"LDI":{"name":"Lindi Airport","city":"Lindi","country":"Tanzania"},"MUZ":{"name":"Musoma Airport","city":"Musoma","country":"Tanzania"},"SHY":{"name":"Shinyanga Airport","city":"Shinyanga","country":"Tanzania"},"TBO":{"name":"Tabora Airport","city":"Tabora","country":"Tanzania"},"RUA":{"name":"Arua Airport","city":"Arua","country":"Uganda"},"ULU":{"name":"Gulu Airport","city":"Gulu","country":"Uganda"},"DIU":{"name":"Diu Airport","city":"Diu","country":"India"},"ABR":{"name":"Aberdeen Regional Airport","city":"Aberdeen","country":"United States"},"ABY":{"name":"Southwest Georgia Regional Airport","city":"Albany","country":"United States"},"AHN":{"name":"Athens Ben Epps Airport","city":"Athens","country":"United States"},"ALM":{"name":"Alamogordo White Sands Regional Airport","city":"Alamogordo","country":"United States"},"ALO":{"name":"Waterloo Regional Airport","city":"Waterloo","country":"United States"},"ALW":{"name":"Walla Walla Regional Airport","city":"Walla Walla","country":"United States"},"APN":{"name":"Alpena County Regional Airport","city":"Alpena","country":"United States"},"ATY":{"name":"Watertown Regional Airport","city":"Watertown","country":"United States"},"BFD":{"name":"Bradford Regional Airport","city":"Bradford","country":"United States"},"BFF":{"name":"Western Neb. Rgnl/William B. Heilig Airport","city":"Scottsbluff","country":"United States"},"BKW":{"name":"Raleigh County Memorial Airport","city":"Beckley","country":"United States"},"BQK":{"name":"Brunswick Golden Isles Airport","city":"Brunswick","country":"United States"},"BRL":{"name":"Southeast Iowa Regional Airport","city":"Burlington","country":"United States"},"CEC":{"name":"Jack Mc Namara Field Airport","city":"Crescent City","country":"United States"},"CGI":{"name":"Cape Girardeau Regional Airport","city":"Cape Girardeau","country":"United States"},"CIU":{"name":"Chippewa County International Airport","city":"Sault Ste Marie","country":"United States"},"CKB":{"name":"North Central West Virginia Airport","city":"Clarksburg","country":"United States"},"CLM":{"name":"William R Fairchild International Airport","city":"Port Angeles","country":"United States"},"CMX":{"name":"Houghton County Memorial Airport","city":"Hancock","country":"United States"},"DDC":{"name":"Dodge City Regional Airport","city":"Dodge City","country":"United States"},"DUJ":{"name":"DuBois Regional Airport","city":"Du Bois","country":"United States"},"EAU":{"name":"Chippewa Valley Regional Airport","city":"Eau Claire","country":"United States"},"EKO":{"name":"Elko Regional Airport","city":"Elko","country":"United States"},"EWB":{"name":"New Bedford Regional Airport","city":"New Bedford","country":"United States"},"FAY":{"name":"Fayetteville Regional Grannis Field","city":"Fayetteville","country":"United States"},"GGW":{"name":"Wokal Field Glasgow International Airport","city":"Glasgow","country":"United States"},"GRI":{"name":"Central Nebraska Regional Airport","city":"Grand Island","country":"United States"},"HOT":{"name":"Memorial Field","city":"Hot Springs","country":"United States"},"HTS":{"name":"Tri-State/Milton J. Ferguson Field","city":"Huntington","country":"United States"},"KIO":{"name":"Kili Airport","city":"Kili Island","country":"Marshall Islands"},"IRK":{"name":"Kirksville Regional Airport","city":"Kirksville","country":"United States"},"JMS":{"name":"Jamestown Regional Airport","city":"Jamestown","country":"United States"},"LAR":{"name":"Laramie Regional Airport","city":"Laramie","country":"United States"},"LBE":{"name":"Arnold Palmer Regional Airport","city":"Latrobe","country":"United States"},"LBF":{"name":"North Platte Regional Airport Lee Bird Field","city":"North Platte","country":"United States"},"LEB":{"name":"Lebanon Municipal Airport","city":"Lebanon","country":"United States"},"LMT":{"name":"Crater Lake-Klamath Regional Airport","city":"Klamath Falls","country":"United States"},"LNS":{"name":"Lancaster Airport","city":"Lancaster","country":"United States"},"LWT":{"name":"Lewistown Municipal Airport","city":"Lewistown","country":"United States"},"LYH":{"name":"Lynchburg Regional Preston Glenn Field","city":"Lynchburg","country":"United States"},"MKG":{"name":"Muskegon County Airport","city":"Muskegon","country":"United States"},"MLS":{"name":"Frank Wiley Field","city":"Miles City","country":"United States"},"MSL":{"name":"Northwest Alabama Regional Airport","city":"Muscle Shoals","country":"United States"},"OTH":{"name":"Southwest Oregon Regional Airport","city":"North Bend","country":"United States"},"OWB":{"name":"Owensboro Daviess County Airport","city":"Owensboro","country":"United States"},"PIB":{"name":"Hattiesburg Laurel Regional Airport","city":"Hattiesburg/Laurel","country":"United States"},"PIH":{"name":"Pocatello Regional Airport","city":"Pocatello","country":"United States"},"PIR":{"name":"Pierre Regional Airport","city":"Pierre","country":"United States"},"PLN":{"name":"Pellston Regional Airport of Emmet County Airport","city":"Pellston","country":"United States"},"PSM":{"name":"Portsmouth International at Pease Airport","city":"Portsmouth","country":"United States"},"RDG":{"name":"Reading Regional Carl A Spaatz Field","city":"Reading","country":"United States"},"RHI":{"name":"Rhinelander Oneida County Airport","city":"Rhinelander","country":"United States"},"RKS":{"name":"Southwest Wyoming Regional Airport","city":"Rock Springs","country":"United States"},"RUT":{"name":"Rutland - Southern Vermont Regional Airport","city":"Rutland","country":"United States"},"SBP":{"name":"San Luis County Regional Airport","city":"San Luis Obispo","country":"United States"},"SHR":{"name":"Sheridan County Airport","city":"Sheridan","country":"United States"},"SLK":{"name":"Adirondack Regional Airport","city":"Saranac Lake","country":"United States"},"SLN":{"name":"Salina Municipal Airport","city":"Salina","country":"United States"},"SMX":{"name":"Santa Maria Pub/Capt G Allan Hancock Field","city":"Santa Maria","country":"United States"},"TUP":{"name":"Tupelo Regional Airport","city":"Tupelo","country":"United States"},"UIN":{"name":"Quincy Regional Baldwin Field","city":"Quincy","country":"United States"},"VCT":{"name":"Victoria Regional Airport","city":"Victoria","country":"United States"},"VLD":{"name":"Valdosta Regional Airport","city":"Valdosta","country":"United States"},"WRL":{"name":"Worland Municipal Airport","city":"Worland","country":"United States"},"YKM":{"name":"Yakima Air Terminal McAllister Field","city":"Yakima","country":"United States"},"ECN":{"name":"Ercan International Airport","city":"Nicosia","country":"Cyprus"},"RJL":{"name":"Logroño-Agoncillo Airport","city":"Logroño-Agoncillo","country":"Spain"},"IDY":{"name":"Île d'Yeu Airport","city":"Île d'Yeu","country":"France"},"ANE":{"name":"Angers-Loire Airport","city":"Angers/Marcé","country":"France"},"LTT":{"name":"La Môle Airport","city":"La Môle","country":"France"},"JSY":{"name":"Syros Airport","city":"Syros Island","country":"Greece"},"PEV":{"name":"Pécs-Pogány Airport","city":"Pécs-Pogány","country":"Hungary"},"SOB":{"name":"Sármellék International Airport","city":"Sármellék","country":"Hungary"},"AOT":{"name":"Aosta Airport","city":"Aosta","country":"Italy"},"QSR":{"name":"Salerno Costa d'Amalfi Airport","city":"Salerno","country":"Italy"},"CVU":{"name":"Corvo Airport","city":"Corvo","country":"Portugal"},"BNX":{"name":"Banja Luka International Airport","city":"Banja Luka","country":"Bosnia and Herzegovina"},"USQ":{"name":"Uşak Airport","city":"Usak","country":"Turkey"},"KSY":{"name":"Kars Airport","city":"Kars","country":"Turkey"},"SFQ":{"name":"Şanlıurfa Airport","city":"Sanliurfa","country":"Turkey"},"KCM":{"name":"Kahramanmaraş Airport","city":"Kahramanmaras","country":"Turkey"},"AJI":{"name":"Ağrı Airport","city":"Agri","country":"Turkey"},"ADF":{"name":"Adıyaman Airport","city":"Adiyaman","country":"Turkey"},"ISE":{"name":"Süleyman Demirel International Airport","city":"Isparta","country":"Turkey"},"EDO":{"name":"Balıkesir Körfez Airport","city":"Balikesir Korfez","country":"Turkey"},"SZF":{"name":"Samsun Çarşamba Airport","city":"Samsun","country":"Turkey"},"ILZ":{"name":"Žilina Airport","city":"Žilina","country":"Slovakia"},"GDT":{"name":"JAGS McCartney International Airport","city":"Cockburn Town","country":"Turks and Caicos Islands"},"MDS":{"name":"Middle Caicos Airport","city":"Middle Caicos","country":"Turks and Caicos Islands"},"SLX":{"name":"Salt Cay Airport","city":"Salt Cay","country":"Turks and Caicos Islands"},"AZS":{"name":"Samaná El Catey International Airport","city":"Samana","country":"Dominican Republic"},"JBQ":{"name":"La Isabela International Airport","city":"La Isabela","country":"Dominican Republic"},"PBR":{"name":"Puerto Barrios Airport","city":"Puerto Barrios","country":"Guatemala"},"AAZ":{"name":"Quezaltenango Airport","city":"Quezaltenango","country":"Guatemala"},"UTK":{"name":"Utirik Airport","city":"Utirik Island","country":"Marshall Islands"},"AHS":{"name":"Ahuas Airport","city":"Ahuas","country":"Honduras"},"PEU":{"name":"Puerto Lempira Airport","city":"Puerto Lempira","country":"Honduras"},"MIJ":{"name":"Mili Island Airport","city":"Mili Island","country":"Marshall Islands"},"CYW":{"name":"Captain Rogelio Castillo National Airport","city":"Celaya","country":"Mexico"},"CUA":{"name":"Ciudad Constitución Airport","city":"Ciudad Constitución","country":"Mexico"},"GUB":{"name":"Guerrero Negro Airport","city":"Guerrero Negro","country":"Mexico"},"JAL":{"name":"El Lencero Airport","city":"Jalapa","country":"Mexico"},"CTD":{"name":"Alonso Valderrama Airport","city":"Chitré","country":"Panama"},"ONX":{"name":"Enrique Adolfo Jimenez Airport","city":"Colón","country":"Panama"},"JQE":{"name":"Jaqué Airport","city":"Jaqué","country":"Panama"},"PLP":{"name":"Captain Ramon Xatruch Airport","city":"La Palma","country":"Panama"},"TTQ":{"name":"Aerotortuguero Airport","city":"Roxana","country":"Costa Rica"},"BCL":{"name":"Barra del Colorado Airport","city":"Pococi","country":"Costa Rica"},"PBP":{"name":"Islita Airport","city":"Nandayure","country":"Costa Rica"},"PJM":{"name":"Puerto Jimenez Airport","city":"Puerto Jimenez","country":"Costa Rica"},"SYQ":{"name":"Tobias Bolanos International Airport","city":"San Jose","country":"Costa Rica"},"JEE":{"name":"Jérémie Airport","city":"Jeremie","country":"Haiti"},"PAX":{"name":"Port-de-Paix Airport","city":"Port-de-Paix","country":"Haiti"},"TND":{"name":"Alberto Delgado Airport","city":"Trinidad","country":"Cuba"},"COX":{"name":"Congo Town Airport","city":"Andros","country":"Bahamas"},"ATC":{"name":"Arthur's Town Airport","city":"Arthur's Town","country":"Bahamas"},"TBI":{"name":"New Bight Airport","city":"Cat Island","country":"Bahamas"},"CRI":{"name":"Colonel Hill Airport","city":"Colonel Hill","country":"Bahamas"},"PID":{"name":"Nassau Paradise Island Airport","city":"Nassau","country":"Bahamas"},"AIU":{"name":"Enua Airport","city":"Atiu Island","country":"Cook Islands"},"MGS":{"name":"Mangaia Island Airport","city":"Mangaia Island","country":"Cook Islands"},"MHX":{"name":"Manihiki Island Airport","city":"Manihiki Island","country":"Cook Islands"},"MUK":{"name":"Mauke Airport","city":"Mauke Island","country":"Cook Islands"},"MOI":{"name":"Mitiaro Island Airport","city":"Mitiaro Island","country":"Cook Islands"},"PYE":{"name":"Tongareva Airport","city":"Penrhyn Island","country":"Cook Islands"},"ICI":{"name":"Cicia Airport","city":"Cicia","country":"Fiji"},"PTF":{"name":"Malolo Lailai Island Airport","city":"Malolo Lailai Island","country":"Fiji"},"KDV":{"name":"Vunisea Airport","city":"Vunisea","country":"Fiji"},"MNF":{"name":"Mana Island Airport","city":"Mana Island","country":"Fiji"},"MFJ":{"name":"Moala Airport","city":"Moala","country":"Fiji"},"NGI":{"name":"Ngau Airport","city":"Ngau","country":"Fiji"},"LKB":{"name":"Lakeba Island Airport","city":"Lakeba Island","country":"Fiji"},"LBS":{"name":"Labasa Airport","city":"Lambasa","country":"Fiji"},"TVU":{"name":"Matei Airport","city":"Matei","country":"Fiji"},"KXF":{"name":"Koro Island Airport","city":"Koro Island","country":"Fiji"},"RTA":{"name":"Rotuma Airport","city":"Rotuma","country":"Fiji"},"SVU":{"name":"Savusavu Airport","city":"Savusavu","country":"Fiji"},"EUA":{"name":"Kaufana Airport","city":"Eua Island","country":"Tonga"},"HPA":{"name":"Lifuka Island Airport","city":"Lifuka","country":"Tonga"},"NTT":{"name":"Kuini Lavenia Airport","city":"Niuatoputapu","country":"Tonga"},"VBV":{"name":"Vanua Balavu Airport","city":"Vanua Balavu","country":"Fiji"},"IUE":{"name":"Niue International Airport","city":"Alofi","country":"Niue"},"FUT":{"name":"Pointe Vele Airport","city":"Futuna Island","country":"Wallis and Futuna"},"MXS":{"name":"Maota Airport","city":"Savaii Island","country":"Samoa"},"APK":{"name":"Apataki Airport","city":"Apataki","country":"French Polynesia"},"AHE":{"name":"Ahe Airport","city":"Ahe","country":"French Polynesia"},"AUQ":{"name":"Hiva Oa-Atuona Airport","city":"Hiva-oa","country":"French Polynesia"},"UAP":{"name":"Ua Pou Airport","city":"Ua Pou","country":"French Polynesia"},"UAH":{"name":"Ua Huka Airport","city":"Ua Huka","country":"French Polynesia"},"MTV":{"name":"Mota Lava Airport","city":"Ablow","country":"Vanuatu"},"SLH":{"name":"Sola Airport","city":"Sola","country":"Vanuatu"},"TOH":{"name":"Torres Airstrip","city":"Loh/Linua","country":"Vanuatu"},"EAE":{"name":"Siwo Airport","city":"Sangafa","country":"Vanuatu"},"CCV":{"name":"Craig Cove Airport","city":"Craig Cove","country":"Vanuatu"},"LOD":{"name":"Longana Airport","city":"Longana","country":"Vanuatu"},"SSR":{"name":"Sara Airport","city":"Pentecost Island","country":"Vanuatu"},"PBJ":{"name":"Tavie Airport","city":"Paama Island","country":"Vanuatu"},"LPM":{"name":"Lamap Airport","city":"Lamap","country":"Vanuatu"},"LNB":{"name":"Lamen Bay Airport","city":"Lamen Bay","country":"Vanuatu"},"MWF":{"name":"Maewo-Naone Airport","city":"Maewo Island","country":"Vanuatu"},"LNE":{"name":"Lonorore Airport","city":"Lonorore","country":"Vanuatu"},"NUS":{"name":"Norsup Airport","city":"Norsup","country":"Vanuatu"},"ZGU":{"name":"Gaua Island Airport","city":"Gaua Island","country":"Vanuatu"},"RCL":{"name":"Redcliffe Airport","city":"Redcliffe","country":"Vanuatu"},"SON":{"name":"Santo Pekoa International Airport","city":"Santo","country":"Vanuatu"},"TGH":{"name":"Tongoa Airport","city":"Tongoa Island","country":"Vanuatu"},"ULB":{"name":"Uléi Airport","city":"Ambryn Island","country":"Vanuatu"},"VLS":{"name":"Valesdir Airport","city":"Valesdir","country":"Vanuatu"},"SWJ":{"name":"Southwest Bay Airport","city":"Malekula Island","country":"Vanuatu"},"OLJ":{"name":"North West Santo Airport","city":"Olpoi","country":"Vanuatu"},"AUY":{"name":"Aneityum Airport","city":"Anelghowhat","country":"Vanuatu"},"AWD":{"name":"Aniwa Airport","city":"Aniwa","country":"Vanuatu"},"DLY":{"name":"Dillon's Bay Airport","city":"Dillon's Bay","country":"Vanuatu"},"FTA":{"name":"Futuna Airport","city":"Futuna Island","country":"Vanuatu"},"IPA":{"name":"Ipota Airport","city":"Ipota","country":"Vanuatu"},"TGJ":{"name":"Tiga Airport","city":"Tiga","country":"New Caledonia"},"BMY":{"name":"Île Art - Waala Airport","city":"Waala","country":"New Caledonia"},"ILP":{"name":"Île des Pins Airport","city":"Île des Pins","country":"New Caledonia"},"FBD":{"name":"Fayzabad Airport","city":"Faizabad","country":"Afghanistan"},"AJF":{"name":"Al-Jawf Domestic Airport","city":"Al-Jawf","country":"Saudi Arabia"},"WAE":{"name":"Wadi Al Dawasir Airport","city":"Wadi-al-dawasir","country":"Saudi Arabia"},"KHD":{"name":"Khoram Abad Airport","city":"Khorram Abad","country":"Iran"},"BXR":{"name":"Bam Airport","city":"Bam","country":"Iran"},"RJN":{"name":"Rafsanjan Airport","city":"Rafsanjan","country":"Iran"},"BJB":{"name":"Bojnord Airport","city":"Bojnourd","country":"Iran"},"AFZ":{"name":"Sabzevar National Airport","city":"Sabzevar","country":"Iran"},"NSH":{"name":"Noshahr Airport","city":"Noshahr","country":"Iran"},"SRY":{"name":"Dasht-e Naz Airport","city":"Dasht-e-naz","country":"Iran"},"LRR":{"name":"Lar Airport","city":"Lar","country":"Iran"},"ADU":{"name":"Ardabil Airport","city":"Ardabil","country":"Iran"},"OMH":{"name":"Urmia Airport","city":"Uromiyeh","country":"Iran"},"AAN":{"name":"Al Ain International Airport","city":"Al Ain","country":"United Arab Emirates"},"BNP":{"name":"Bannu Airport","city":"Bannu","country":"Pakistan"},"BHV":{"name":"Bahawalpur Airport","city":"Bahawalpur","country":"Pakistan"},"CJL":{"name":"Chitral Airport","city":"Chitral","country":"Pakistan"},"DBA":{"name":"Dalbandin Airport","city":"Dalbandin","country":"Pakistan"},"DEA":{"name":"Dera Ghazi Khan Airport","city":"Dera Ghazi Khan","country":"Pakistan"},"DSK":{"name":"Dera Ismael Khan Airport","city":"Dera Ismael Khan","country":"Pakistan"},"JIW":{"name":"Jiwani Airport","city":"Jiwani","country":"Pakistan"},"HDD":{"name":"Hyderabad Airport","city":"Hyderabad","country":"Pakistan"},"KDD":{"name":"Khuzdar Airport","city":"Khuzdar","country":"Pakistan"},"ORW":{"name":"Ormara Airport","city":"Ormara Raik","country":"Pakistan"},"PAJ":{"name":"Parachinar Airport","city":"Parachinar","country":"Pakistan"},"KDU":{"name":"Skardu Airport","city":"Skardu","country":"Pakistan"},"SYW":{"name":"Sehwan Sharif Airport","city":"Sehwan Sharif","country":"Pakistan"},"TUK":{"name":"Turbat International Airport","city":"Turbat","country":"Pakistan"},"ISU":{"name":"Sulaymaniyah International Airport","city":"Sulaymaniyah","country":"Iraq"},"KAC":{"name":"Kamishly Airport","city":"Kamishly","country":"Syria"},"GXF":{"name":"Sayun International Airport","city":"Sayun Intl","country":"Yemen"},"ADK":{"name":"Adak Airport","city":"Adak Island","country":"United States"},"GST":{"name":"Gustavus Airport","city":"Gustavus","country":"United States"},"SGY":{"name":"Skagway Airport","city":"Skagway","country":"United States"},"HCR":{"name":"Holy Cross Airport","city":"Holy Cross","country":"United States"},"HNS":{"name":"Haines Airport","city":"Haines","country":"United States"},"KLG":{"name":"Kalskag Airport","city":"Kalskag","country":"United States"},"MCG":{"name":"McGrath Airport","city":"Mcgrath","country":"United States"},"MOU":{"name":"Mountain Village Airport","city":"Mountain Village","country":"United States"},"ANI":{"name":"Aniak Airport","city":"Aniak","country":"United States"},"VAK":{"name":"Chevak Airport","city":"Chevak","country":"United States"},"WRG":{"name":"Wrangell Airport","city":"Wrangell","country":"United States"},"OPU":{"name":"Balimo Airport","city":"Balimo","country":"Papua New Guinea"},"VMU":{"name":"Baimuru Airport","city":"Baimuru","country":"Papua New Guinea"},"LUP":{"name":"Kalaupapa Airport","city":"Molokai","country":"United States"},"ENT":{"name":"Eniwetok Airport","city":"Eniwetok Atoll","country":"Marshall Islands"},"LZN":{"name":"Matsu Nangan Airport","city":"Matsu Islands","country":"Taiwan"},"HCN":{"name":"Hengchun Airport","city":"Hengchun","country":"Taiwan"},"MFK":{"name":"Matsu Beigan Airport","city":"Matsu Islands","country":"Taiwan"},"KUH":{"name":"Kushiro Airport","city":"Kushiro","country":"Japan"},"OKD":{"name":"Okadama Airport","city":"Sapporo","country":"Japan"},"HSG":{"name":"Saga Airport","city":"Saga","country":"Japan"},"NKM":{"name":"Nagoya Airport","city":"Nagoya","country":"Japan"},"IWJ":{"name":"Iwami Airport","city":"Iwami","country":"Japan"},"FKS":{"name":"Fukushima Airport","city":"Fukushima","country":"Japan"},"ONJ":{"name":"Odate Noshiro Airport","city":"Odate Noshiro","country":"Japan"},"SYO":{"name":"Shonai Airport","city":"Shonai","country":"Japan"},"MYE":{"name":"Miyakejima Airport","city":"Miyakejima","country":"Japan"},"KUV":{"name":"Kunsan Air Base","city":"Kunsan","country":"South Korea"},"MPK":{"name":"Mokpo Heliport","city":"Mokpo","country":"South Korea"},"WJU":{"name":"Wonju/Hoengseong Air Base (K-38/K-46)","city":"Wonju","country":"South Korea"},"YNY":{"name":"Yangyang International Airport","city":"Sokcho / Gangneung","country":"South Korea"},"HIN":{"name":"Sacheon Air Base/Airport","city":"Sacheon","country":"South Korea"},"CJJ":{"name":"Cheongju International Airport/Cheongju Air Base (K-59/G-513)","city":"Chongju","country":"South Korea"},"SFS":{"name":"Subic Bay International Airport","city":"Olongapo City","country":"Philippines"},"CYU":{"name":"Cuyo Airport","city":"Cuyo","country":"Philippines"},"CGM":{"name":"Camiguin Airport","city":"Camiguin","country":"Philippines"},"JOL":{"name":"Jolo Airport","city":"Jolo","country":"Philippines"},"TWT":{"name":"Sanga Sanga Airport","city":"Sanga Sanga","country":"Philippines"},"SUG":{"name":"Surigao Airport","city":"Sangley Point","country":"Philippines"},"TDG":{"name":"Tandag Airport","city":"Tandag","country":"Philippines"},"WNP":{"name":"Naga Airport","city":"Naga","country":"Philippines"},"BSO":{"name":"Basco Airport","city":"Basco","country":"Philippines"},"SFE":{"name":"San Fernando Airport","city":"San Fernando","country":"Philippines"},"TUG":{"name":"Tuguegarao Airport","city":"Tuguegarao","country":"Philippines"},"VRC":{"name":"Virac Airport","city":"Virac","country":"Philippines"},"CYP":{"name":"Calbayog Airport","city":"Calbayog City","country":"Philippines"},"CRM":{"name":"Catarman National Airport","city":"Catarman","country":"Philippines"},"MBT":{"name":"Moises R. Espinosa Airport","city":"Masbate","country":"Philippines"},"RXS":{"name":"Roxas Airport","city":"Roxas City","country":"Philippines"},"TTG":{"name":"General Enrique Mosconi Airport","city":"Tartagal","country":"Argentina"},"LHS":{"name":"Las Heras Airport","city":"Las Heras","country":"Argentina"},"OES":{"name":"Antoine de Saint Exupéry Airport","city":"San Antonio Oeste","country":"Argentina"},"ING":{"name":"Lago Argentino Airport","city":"El Calafate","country":"Argentina"},"GGS":{"name":"Gobernador Gregores Airport","city":"Gobernador Gregores","country":"Argentina"},"SST":{"name":"Santa Teresita Airport","city":"Santa Teresita","country":"Argentina"},"NEC":{"name":"Necochea Airport","city":"Necochea","country":"Argentina"},"JDO":{"name":"Orlando Bezerra de Menezes Airport","city":"Juazeiro Do Norte","country":"Brazil"},"LEC":{"name":"Coronel Horácio de Mattos Airport","city":"Lençóis","country":"Brazil"},"MEA":{"name":"Macaé Airport","city":"Macaé","country":"Brazil"},"MII":{"name":"Frank Miloye Milenkowichi–Marília State Airport","city":"Marília","country":"Brazil"},"VDC":{"name":"Vitória da Conquista Airport","city":"Vitória Da Conquista","country":"Brazil"},"RIA":{"name":"Santa Maria Airport","city":"Santa Maria","country":"Brazil"},"TOW":{"name":"Toledo Airport","city":"Toledo","country":"Brazil"},"ESR":{"name":"Ricardo García Posada Airport","city":"El Salvador","country":"Chile"},"ZPC":{"name":"Pucón Airport","city":"Pucon","country":"Chile"},"SOD":{"name":"Sorocaba Airport","city":"Sorocaba","country":"Brazil"},"SCY":{"name":"San Cristóbal Airport","city":"San Cristóbal","country":"Ecuador"},"LOH":{"name":"Camilo Ponce Enriquez Airport","city":"La Toma (Catamayo)","country":"Ecuador"},"ESM":{"name":"General Rivadeneira Airport","city":"Esmeraldas","country":"Ecuador"},"PSY":{"name":"Port Stanley Airport","city":"Stanley","country":"Falkland Islands"},"CRC":{"name":"Santa Ana Airport","city":"Cartago","country":"Colombia"},"LQM":{"name":"Caucaya Airport","city":"Puerto Leguízamo","country":"Colombia"},"LPD":{"name":"La Pedrera Airport","city":"La Pedrera","country":"Colombia"},"NQU":{"name":"Reyes Murillo Airport","city":"Nuquí","country":"Colombia"},"PDA":{"name":"Obando Airport","city":"Puerto Inírida","country":"Colombia"},"EYP":{"name":"El Yopal Airport","city":"Yopal","country":"Colombia"},"GYA":{"name":"Capitán de Av. Emilio Beltrán Airport","city":"Guayaramerín","country":"Bolivia"},"PUR":{"name":"Puerto Rico Airport","city":"Puerto Rico/Manuripi","country":"Bolivia"},"RIB":{"name":"Capitán Av. Selin Zeitun Lopez Airport","city":"Riberalta","country":"Bolivia"},"REY":{"name":"Reyes Airport","city":"Reyes","country":"Bolivia"},"SRJ":{"name":"Capitán Av. German Quiroga G. Airport","city":"San Borja","country":"Bolivia"},"ORG":{"name":"Zorg en Hoop Airport","city":"Paramaribo","country":"Suriname"},"MVS":{"name":"Mucuri Airport","city":"Mucuri","country":"Brazil"},"CJA":{"name":"Mayor General FAP Armando Revoredo Iglesias Airport","city":"Cajamarca","country":"Peru"},"HUU":{"name":"Alferez Fap David Figueroa Fernandini Airport","city":"Huánuco","country":"Peru"},"NZC":{"name":"Maria Reiche Neuman Airport","city":"Nazca","country":"Peru"},"SRA":{"name":"Santa Rosa Airport","city":"Santa Rosa","country":"Brazil"},"MYC":{"name":"Escuela Mariscal Sucre Airport","city":"Maracay","country":"Venezuela"},"VIG":{"name":"Juan Pablo Pérez Alfonso Airport","city":"El Vigía","country":"Venezuela"},"JPR":{"name":"Ji-Paraná Airport","city":"Ji-Paraná","country":"Brazil"},"BBQ":{"name":"Codrington Airport","city":"Codrington","country":"Antigua and Barbuda"},"DSD":{"name":"La Désirade Airport","city":"Grande Anse","country":"Guadeloupe"},"BBR":{"name":"Baillif Airport","city":"Basse Terre","country":"Guadeloupe"},"SFC":{"name":"St-François Airport","city":"St-François","country":"Guadeloupe"},"GBJ":{"name":"Les Bases Airport","city":"Grand Bourg","country":"Guadeloupe"},"NEV":{"name":"Vance W. Amory International Airport","city":"Charlestown","country":"Saint Kitts and Nevis"},"VIJ":{"name":"Virgin Gorda Airport","city":"Spanish Town","country":"British Virgin Islands"},"BQU":{"name":"J F Mitchell Airport","city":"Bequia","country":"Saint Vincent and the Grenadines"},"UNI":{"name":"Union Island International Airport","city":"Union Island","country":"Saint Vincent and the Grenadines"},"KOV":{"name":"Kokshetau Airport","city":"Kokshetau","country":"Kazakhstan"},"PPK":{"name":"Petropavlosk South Airport","city":"Petropavlosk","country":"Kazakhstan"},"DZN":{"name":"Zhezkazgan Airport","city":"Zhezkazgan","country":"Kazakhstan"},"UKK":{"name":"Ust-Kamennogorsk Airport","city":"Ust Kamenogorsk","country":"Kazakhstan"},"KSN":{"name":"Kostanay West Airport","city":"Kostanay","country":"Kazakhstan"},"KVD":{"name":"Ganja Airport","city":"Ganja","country":"Azerbaijan"},"NAJ":{"name":"Nakhchivan Airport","city":"Nakhchivan","country":"Azerbaijan"},"NER":{"name":"Chulman Airport","city":"Neryungri","country":"Russia"},"PYJ":{"name":"Polyarny Airport","city":"Yakutia","country":"Russia"},"CKH":{"name":"Chokurdakh Airport","city":"Chokurdah","country":"Russia"},"CYX":{"name":"Cherskiy Airport","city":"Cherskiy","country":"Russia"},"IKS":{"name":"Tiksi Airport","city":"Tiksi","country":"Russia"},"KXK":{"name":"Komsomolsk-on-Amur Airport","city":"Komsomolsk-on-Amur","country":"Russia"},"DYR":{"name":"Ugolny Airport","city":"Anadyr","country":"Russia"},"OHO":{"name":"Okhotsk Airport","city":"Okhotsk","country":"Russia"},"UJE":{"name":"Ujae Atoll Airport","city":"Ujae Atoll","country":"Marshall Islands"},"MPW":{"name":"Mariupol International Airport","city":"Mariupol International","country":"Ukraine"},"VSG":{"name":"Luhansk International Airport","city":"Lugansk","country":"Ukraine"},"OZH":{"name":"Zaporizhzhia International Airport","city":"Zaporozhye","country":"Ukraine"},"KWG":{"name":"Kryvyi Rih International Airport","city":"Krivoy Rog","country":"Ukraine"},"HRK":{"name":"Kharkiv International Airport","city":"Kharkov","country":"Ukraine"},"IFO":{"name":"Ivano-Frankivsk International Airport","city":"Ivano-Frankivsk","country":"Ukraine"},"CWC":{"name":"Chernivtsi International Airport","city":"Chernovtsk","country":"Ukraine"},"RWN":{"name":"Rivne International Airport","city":"Rivne","country":"Ukraine"},"UDJ":{"name":"Uzhhorod International Airport","city":"Uzhgorod","country":"Ukraine"},"CSH":{"name":"Solovki Airport","city":"Solovetsky Islands","country":"Russia"},"CEE":{"name":"Cherepovets Airport","city":"Cherepovets","country":"Russia"},"AMV":{"name":"Amderma Airport","city":"Amderma","country":"Russia"},"KSZ":{"name":"Kotlas Airport","city":"Kotlas","country":"Russia"},"PES":{"name":"Petrozavodsk Airport","city":"Petrozavodsk","country":"Russia"},"GNA":{"name":"Hrodna Airport","city":"Hrodna","country":"Belarus"},"MVQ":{"name":"Mogilev Airport","city":"Mogilev","country":"Belarus"},"EIE":{"name":"Yeniseysk Airport","city":"Yeniseysk","country":"Russia"},"KYZ":{"name":"Kyzyl Airport","city":"Kyzyl","country":"Russia"},"NOZ":{"name":"Spichenkovo Airport","city":"Novokuznetsk","country":"Russia"},"HTG":{"name":"Khatanga Airport","city":"Khatanga","country":"Russia"},"IAA":{"name":"Igarka Airport","city":"Igarka","country":"Russia"},"NAL":{"name":"Nalchik Airport","city":"Nalchik","country":"Russia"},"OGZ":{"name":"Beslan Airport","city":"Beslan","country":"Russia"},"ESL":{"name":"Elista Airport","city":"Elista","country":"Russia"},"WKK":{"name":"Aleknagik / New Airport","city":"Aleknagik","country":"United States"},"BLF":{"name":"Mercer County Airport","city":"Bluefield","country":"United States"},"GLH":{"name":"Mid Delta Regional Airport","city":"Greenville","country":"United States"},"PSC":{"name":"Tri Cities Airport","city":"Pasco","country":"United States"},"KQA":{"name":"Akutan Seaplane Base","city":"Akutan","country":"United States"},"LPS":{"name":"Lopez Island Airport","city":"Lopez","country":"United States"},"SLY":{"name":"Salekhard Airport","city":"Salekhard","country":"Russia"},"HMA":{"name":"Khanty Mansiysk Airport","city":"Khanty-Mansiysk","country":"Russia"},"NYA":{"name":"Nyagan Airport","city":"Nyagan","country":"Russia"},"OVS":{"name":"Sovetskiy Airport","city":"Sovetskiy","country":"Russia"},"IJK":{"name":"Izhevsk Airport","city":"Izhevsk","country":"Russia"},"KVX":{"name":"Pobedilovo Airport","city":"Kirov","country":"Russia"},"NYM":{"name":"Nadym Airport","city":"Nadym","country":"Russia"},"RAT":{"name":"Raduzhny Airport","city":"Raduzhnyi","country":"Russia"},"NFG":{"name":"Nefteyugansk Airport","city":"Nefteyugansk","country":"Russia"},"KRO":{"name":"Kurgan Airport","city":"Kurgan","country":"Russia"},"LBD":{"name":"Khudzhand Airport","city":"Khudzhand","country":"Tajikistan"},"AZN":{"name":"Andizhan Airport","city":"Andizhan","country":"Uzbekistan"},"FEG":{"name":"Fergana International Airport","city":"Fergana","country":"Uzbekistan"},"NMA":{"name":"Namangan Airport","city":"Namangan","country":"Uzbekistan"},"NCU":{"name":"Nukus Airport","city":"Nukus","country":"Uzbekistan"},"UGC":{"name":"Urgench Airport","city":"Urgench","country":"Uzbekistan"},"KSQ":{"name":"Karshi Khanabad Airport","city":"Khanabad","country":"Uzbekistan"},"TMJ":{"name":"Termez Airport","city":"Termez","country":"Uzbekistan"},"RYB":{"name":"Staroselye Airport","city":"Rybinsk","country":"Russia"},"EGO":{"name":"Belgorod International Airport","city":"Belgorod","country":"Russia"},"URS":{"name":"Kursk East Airport","city":"Kursk","country":"Russia"},"LPK":{"name":"Lipetsk Airport","city":"Lipetsk","country":"Russia"},"VKT":{"name":"Vorkuta Airport","city":"Vorkuta","country":"Russia"},"UUA":{"name":"Bugulma Airport","city":"Bugulma","country":"Russia"},"JOK":{"name":"Yoshkar-Ola Airport","city":"Yoshkar-Ola","country":"Russia"},"CSY":{"name":"Cheboksary Airport","city":"Cheboksary","country":"Russia"},"ULY":{"name":"Ulyanovsk East Airport","city":"Ulyanovsk","country":"Russia"},"OSW":{"name":"Orsk Airport","city":"Orsk","country":"Russia"},"PEZ":{"name":"Penza Airport","city":"Penza","country":"Russia"},"SKX":{"name":"Saransk Airport","city":"Saransk","country":"Russia"},"BWO":{"name":"Balakovo Airport","city":"Balakovo","country":"Russia"},"HBX":{"name":"Hubli Airport","city":"Hubli","country":"India"},"KCT":{"name":"Koggala Airport","city":"Koggala","country":"Sri Lanka"},"WRZ":{"name":"Weerawila Airport","city":"Wirawila","country":"Sri Lanka"},"BBM":{"name":"Battambang Airport","city":"Battambang","country":"Cambodia"},"SHL":{"name":"Shillong Airport","city":"Shillong","country":"India"},"GAU":{"name":"Lokpriya Gopinath Bordoloi International Airport","city":"Guwahati","country":"India"},"DMU":{"name":"Dimapur Airport","city":"Dimapur","country":"India"},"TEZ":{"name":"Tezpur Airport","city":"Tezpur","country":"India"},"BZL":{"name":"Barisal Airport","city":"Barisal","country":"Bangladesh"},"HOE":{"name":"Ban Huoeisay Airport","city":"Huay Xai","country":"Laos"},"BHR":{"name":"Bharatpur Airport","city":"Bharatpur","country":"Nepal"},"BDP":{"name":"Bhadrapur Airport","city":"Chandragarhi","country":"Nepal"},"MEY":{"name":"Meghauli Airport","city":"Meghauli","country":"Nepal"},"KEP":{"name":"Nepalgunj Airport","city":"Nepalgunj","country":"Nepal"},"GAN":{"name":"Gan International Airport","city":"Gan Island","country":"Maldives"},"HAQ":{"name":"Hanimaadhoo Airport","city":"Haa Dhaalu Atoll","country":"Maldives"},"KDO":{"name":"Kadhdhoo Airport","city":"Laamu Atoll","country":"Maldives"},"MAQ":{"name":"Mae Sot Airport","city":"Tak","country":"Thailand"},"BMV":{"name":"Buon Ma Thuot Airport","city":"Buonmethuot","country":"Vietnam"},"HPH":{"name":"Cat Bi International Airport","city":"Haiphong","country":"Vietnam"},"CXR":{"name":"Cam Ranh Airport","city":"Nha Trang","country":"Vietnam"},"VCS":{"name":"Co Ong Airport","city":"Conson","country":"Vietnam"},"VCA":{"name":"Can Tho International Airport","city":"Can Tho","country":"Vietnam"},"DIN":{"name":"Dien Bien Phu Airport","city":"Dienbienphu","country":"Vietnam"},"UIH":{"name":"Phu Cat Airport","city":"Phucat","country":"Vietnam"},"PXU":{"name":"Pleiku Airport","city":"Pleiku","country":"Vietnam"},"VII":{"name":"Vinh Airport","city":"Vinh","country":"Vietnam"},"BMO":{"name":"Banmaw Airport","city":"Banmaw","country":"Burma"},"TVY":{"name":"Dawei Airport","city":"Dawei","country":"Burma"},"KAW":{"name":"Kawthoung Airport","city":"Kawthoung","country":"Burma"},"LIW":{"name":"Loikaw Airport","city":"Loikaw","country":"Burma"},"MNU":{"name":"Mawlamyine Airport","city":"Mawlamyine","country":"Burma"},"BSX":{"name":"Pathein Airport","city":"Pathein","country":"Burma"},"PKK":{"name":"Pakhokku Airport","city":"Pakhokku","country":"Burma"},"SWQ":{"name":"Sumbawa Besar Airport","city":"Sumbawa Island","country":"Indonesia"},"TMC":{"name":"Tambolaka Airport","city":"Waikabubak-Sumba Island","country":"Indonesia"},"BUI":{"name":"Bokondini Airport","city":"Bokondini-Papua Island","country":"Indonesia"},"SEH":{"name":"Senggeh Airport","city":"Senggeh-Papua Island","country":"Indonesia"},"TJS":{"name":"Tanjung Harapan Airport","city":"Tanjung Selor-Borneo Island","country":"Indonesia"},"DTD":{"name":"Datadawai Airport","city":"Datadawai-Borneo Island","country":"Indonesia"},"BEJ":{"name":"Kalimarau Airport","city":"Tanjung Redep-Borneo Island","country":"Indonesia"},"TJG":{"name":"Warukin Airport","city":"Tanjung-Borneo Island","country":"Indonesia"},"SMQ":{"name":"Sampit(Hasan) Airport","city":"Sampit-Borneo Island","country":"Indonesia"},"LUV":{"name":"Dumatumbun Airport","city":"Langgur-Kei Islands","country":"Indonesia"},"ARD":{"name":"Mali Airport","city":"Alor Island","country":"Indonesia"},"BLG":{"name":"Belaga Airport","city":"Belaga","country":"Malaysia"},"LGL":{"name":"Long Lellang Airport","city":"Long Datih","country":"Malaysia"},"ODN":{"name":"Long Seridan Airport","city":"Long Seridan","country":"Malaysia"},"MKM":{"name":"Mukah Airport","city":"Mukah","country":"Malaysia"},"BKM":{"name":"Bakalalan Airport","city":"Bakalalan","country":"Malaysia"},"LWY":{"name":"Lawas Airport","city":"Lawas","country":"Malaysia"},"BBN":{"name":"Bario Airport","city":"Bario","country":"Malaysia"},"TMG":{"name":"Tomanggong Airport","city":"Tomanggong","country":"Malaysia"},"KUD":{"name":"Kudat Airport","city":"Kudat","country":"Malaysia"},"TKG":{"name":"Radin Inten II (Branti) Airport","city":"Bandar Lampung-Sumatra Island","country":"Indonesia"},"HLP":{"name":"Halim Perdanakusuma International Airport","city":"Jakarta","country":"Indonesia"},"NTX":{"name":"Ranai Airport","city":"Ranai-Natuna Besar Island","country":"Indonesia"},"PSU":{"name":"Pangsuma Airport","city":"Putussibau-Borneo Island","country":"Indonesia"},"SQG":{"name":"Sintang(Susilo) Airport","city":"Sintang-Borneo Island","country":"Indonesia"},"PDO":{"name":"Pendopo Airport","city":"Talang Gudang-Sumatra Island","country":"Indonesia"},"LSW":{"name":"Malikus Saleh Airport","city":"Lhok Seumawe-Sumatra Island","country":"Indonesia"},"PKG":{"name":"Pulau Pangkor Airport","city":"Pangkor Island","country":"Malaysia"},"LBW":{"name":"Long Bawan Airport","city":"Long Bawan-Borneo Island","country":"Indonesia"},"NNX":{"name":"Nunukan Airport","city":"Nunukan-Nunukan Island","country":"Indonesia"},"LPU":{"name":"Long Apung Airport","city":"Long Apung-Borneo Island","country":"Indonesia"},"ALH":{"name":"Albany Airport","city":"Albany","country":"Australia"},"GYL":{"name":"Argyle Airport","city":"Argyle","country":"Australia"},"AUU":{"name":"Aurukun Airport","city":"Aurukun","country":"Australia"},"BCI":{"name":"Barcaldine Airport","city":"Barcaldine","country":"Australia"},"BDD":{"name":"Badu Island Airport","city":"Badu Island","country":"Australia"},"BVI":{"name":"Birdsville Airport","city":"Birdsville","country":"Australia"},"BHQ":{"name":"Broken Hill Airport","city":"Broken Hill","country":"Australia"},"HTI":{"name":"Hamilton Island Airport","city":"Hamilton Island","country":"Australia"},"BEU":{"name":"Bedourie Airport","city":"Bedourie","country":"Australia"},"BRK":{"name":"Bourke Airport","city":"Bourke","country":"Australia"},"BUC":{"name":"Burketown Airport","city":"Burketown","country":"Australia"},"GIC":{"name":"Boigu Airport","city":"Boigu","country":"Australia"},"OKY":{"name":"Oakey Airport","city":"Oakey","country":"Australia"},"BQL":{"name":"Boulia Airport","city":"Boulia","country":"Australia"},"BHS":{"name":"Bathurst Airport","city":"Bathurst","country":"Australia"},"BLT":{"name":"Blackwater Airport","city":"Blackwater","country":"Australia"},"CVQ":{"name":"Carnarvon Airport","city":"Carnarvon","country":"Australia"},"CAZ":{"name":"Cobar Airport","city":"Cobar","country":"Australia"},"CPD":{"name":"Coober Pedy Airport","city":"Coober Pedy","country":"Australia"},"CNC":{"name":"Coconut Island Airport","city":"Coconut Island","country":"Australia"},"CNJ":{"name":"Cloncurry Airport","city":"Cloncurry","country":"Australia"},"CED":{"name":"Ceduna Airport","city":"Ceduna","country":"Australia"},"CTN":{"name":"Cooktown Airport","city":"Cooktown","country":"Australia"},"CMA":{"name":"Cunnamulla Airport","city":"Cunnamulla","country":"Australia"},"CNB":{"name":"Coonamble Airport","city":"Coonamble","country":"Australia"},"CUQ":{"name":"Coen Airport","city":"Coen","country":"Australia"},"OOM":{"name":"Cooma Snowy Mountains Airport","city":"Cooma","country":"Australia"},"DMD":{"name":"Doomadgee Airport","city":"Doomadgee","country":"Australia"},"NLF":{"name":"Darnley Island Airport","city":"Darnley Island","country":"Australia"},"DPO":{"name":"Devonport Airport","city":"Devonport","country":"Australia"},"ELC":{"name":"Elcho Island Airport","city":"Elcho Island","country":"Australia"},"EPR":{"name":"Esperance Airport","city":"Esperance","country":"Australia"},"FLS":{"name":"Flinders Island Airport","city":"Flinders Island","country":"Australia"},"GET":{"name":"Geraldton Airport","city":"Geraldton","country":"Australia"},"GLT":{"name":"Gladstone Airport","city":"Gladstone","country":"Australia"},"GTE":{"name":"Groote Eylandt Airport","city":"Groote Eylandt","country":"Australia"},"GFF":{"name":"Griffith Airport","city":"Griffith","country":"Australia"},"HID":{"name":"Horn Island Airport","city":"Horn Island","country":"Australia"},"HOK":{"name":"Hooker Creek Airport","city":"Hooker Creek","country":"Australia"},"MHU":{"name":"Mount Hotham Airport","city":"Mount Hotham","country":"Australia"},"HGD":{"name":"Hughenden Airport","city":"Hughenden","country":"Australia"},"JCK":{"name":"Julia Creek Airport","city":"Julia Creek","country":"Australia"},"KAX":{"name":"Kalbarri Airport","city":"Kalbarri","country":"Australia"},"KNS":{"name":"King Island Airport","city":"King Island","country":"Australia"},"KFG":{"name":"Kalkgurung Airport","city":"Kalkgurung","country":"Australia"},"KRB":{"name":"Karumba Airport","city":"Karumba","country":"Australia"},"KWM":{"name":"Kowanyama Airport","city":"Kowanyama","country":"Australia"},"KUG":{"name":"Kubin Airport","city":"Kubin","country":"Australia"},"LNO":{"name":"Leonora Airport","city":"Leonora","country":"Australia"},"LEL":{"name":"Lake Evella Airport","city":"Lake Evella","country":"Australia"},"LDH":{"name":"Lord Howe Island Airport","city":"Lord Howe Island","country":"Australia"},"IRG":{"name":"Lockhart River Airport","city":"Lockhart River","country":"Australia"},"LSY":{"name":"Lismore Airport","city":"Lismore","country":"Australia"},"LHG":{"name":"Lightning Ridge Airport","city":"Lightning Ridge","country":"Australia"},"LRE":{"name":"Longreach Airport","city":"Longreach","country":"Australia"},"LER":{"name":"Leinster Airport","city":"Leinster","country":"Australia"},"LVO":{"name":"Laverton Airport","city":"Laverton","country":"Australia"},"UBB":{"name":"Mabuiag Island Airport","city":"Mabuiag Island","country":"Australia"},"MKR":{"name":"Meekatharra Airport","city":"Meekatharra","country":"Australia"},"MIM":{"name":"Merimbula Airport","city":"Merimbula","country":"Australia"},"MGT":{"name":"Milingimbi Airport","city":"Milingimbi","country":"Australia"},"MNG":{"name":"Maningrida Airport","city":"Maningrida","country":"Australia"},"MCV":{"name":"McArthur River Mine Airport","city":"McArthur River Mine","country":"Australia"},"MQL":{"name":"Mildura Airport","city":"Mildura","country":"Australia"},"MMG":{"name":"Mount Magnet Airport","city":"Mount Magnet","country":"Australia"},"MRZ":{"name":"Moree Airport","city":"Moree","country":"Australia"},"MOV":{"name":"Moranbah Airport","city":"Moranbah","country":"Australia"},"MYA":{"name":"Moruya Airport","city":"Moruya","country":"Australia"},"MGB":{"name":"Mount Gambier Airport","city":"Mount Gambier","country":"Australia"},"ONG":{"name":"Mornington Island Airport","city":"Mornington Island","country":"Australia"},"MYI":{"name":"Murray Island Airport","city":"Murray Island","country":"Australia"},"MBH":{"name":"Maryborough Airport","city":"Maryborough","country":"Australia"},"NRA":{"name":"Narrandera Airport","city":"Narrandera","country":"Australia"},"NAA":{"name":"Narrabri Airport","city":"Narrabri","country":"Australia"},"NTN":{"name":"Normanton Airport","city":"Normanton","country":"Australia"},"ZNE":{"name":"Newman Airport","city":"Newman","country":"Australia"},"OLP":{"name":"Olympic Dam Airport","city":"Olympic Dam","country":"Australia"},"PUG":{"name":"Port Augusta Airport","city":"Argyle","country":"Australia"},"PMK":{"name":"Palm Island Airport","city":"Palm Island","country":"Australia"},"PBO":{"name":"Paraburdoo Airport","city":"Paraburdoo","country":"Australia"},"CCK":{"name":"Cocos (Keeling) Islands Airport","city":"Cocos Keeling Island","country":"Cocos (Keeling) Islands"},"GOV":{"name":"Gove Airport","city":"Gove","country":"Australia"},"PKE":{"name":"Parkes Airport","city":"Parkes","country":"Australia"},"PLO":{"name":"Port Lincoln Airport","city":"Port Lincoln","country":"Australia"},"EDR":{"name":"Pormpuraaw Airport","city":"Pormpuraaw","country":"Australia"},"PQQ":{"name":"Port Macquarie Airport","city":"Port Macquarie","country":"Australia"},"PTJ":{"name":"Portland Airport","city":"Portland","country":"Australia"},"ULP":{"name":"Quilpie Airport","city":"Quilpie","country":"Australia"},"RAM":{"name":"Ramingining Airport","city":"Ramingining","country":"Australia"},"RMA":{"name":"Roma Airport","city":"Roma","country":"Australia"},"SGO":{"name":"St George Airport","city":"St George","country":"Australia"},"MJK":{"name":"Shark Bay Airport","city":"Shark Bay","country":"Australia"},"SBR":{"name":"Saibai Island Airport","city":"Saibai Island","country":"Australia"},"SRN":{"name":"Strahan Airport","city":"Strahan","country":"Australia"},"XTG":{"name":"Thargomindah Airport","city":"Thargomindah","country":"Australia"},"TCA":{"name":"Tennant Creek Airport","city":"Tennant Creek","country":"Australia"},"VCD":{"name":"Victoria River Downs Airport","city":"Victoria River Downs","country":"Australia"},"SYU":{"name":"Warraber Island Airport","city":"Sue Islet","country":"Australia"},"WNR":{"name":"Windorah Airport","city":"Windorah","country":"Australia"},"WYA":{"name":"Whyalla Airport","city":"Whyalla","country":"Australia"},"WUN":{"name":"Wiluna Airport","city":"Wiluna","country":"Australia"},"WOL":{"name":"Wollongong Airport","city":"Wollongong","country":"Australia"},"WIN":{"name":"Winton Airport","city":"Winton","country":"Australia"},"BWT":{"name":"Wynyard Airport","city":"Burnie","country":"Australia"},"OKR":{"name":"Yorke Island Airport","city":"Yorke Island","country":"Australia"},"XMY":{"name":"Yam Island Airport","city":"Yam Island","country":"Australia"},"NAY":{"name":"Beijing Nanyuan Airport","city":"Beijing","country":"China"},"CIF":{"name":"Chifeng Airport","city":"Chifeng","country":"China"},"CIH":{"name":"Changzhi Airport","city":"Changzhi","country":"China"},"DAT":{"name":"Datong Airport","city":"Datong","country":"China"},"HET":{"name":"Baita International Airport","city":"Hohhot","country":"China"},"BAV":{"name":"Baotou Airport","city":"Baotou","country":"China"},"SJW":{"name":"Shijiazhuang Daguocun International Airport","city":"Shijiazhuang","country":"China"},"TGO":{"name":"Tongliao Airport","city":"Tongliao","country":"China"},"HLH":{"name":"Ulanhot Airport","city":"Ulanhot","country":"China"},"XIL":{"name":"Xilinhot Airport","city":"Xilinhot","country":"China"},"BHY":{"name":"Beihai Airport","city":"Beihai","country":"China"},"CGD":{"name":"Changde Airport","city":"Changde","country":"China"},"DYG":{"name":"Dayong Airport","city":"Dayong","country":"China"},"MXZ":{"name":"Meixian Airport","city":"Meixian","country":"China"},"ZUH":{"name":"Zhuhai Jinwan Airport","city":"Zhuhai","country":"China"},"LZH":{"name":"Liuzhou Bailian Airport","city":"Liuzhou","country":"China"},"ZHA":{"name":"Zhanjiang Airport","city":"Zhanjiang","country":"China"},"ENH":{"name":"Enshi Airport","city":"Enshi","country":"China"},"NNY":{"name":"Nanyang Jiangying Airport","city":"Nanyang","country":"China"},"XFN":{"name":"Xiangyang Liuji Airport","city":"Xiangfan","country":"China"},"YIH":{"name":"Yichang Sanxia Airport","city":"Yichang","country":"China"},"AKA":{"name":"Ankang Wulipu Airport","city":"Ankang","country":"China"},"GOQ":{"name":"Golmud Airport","city":"Golmud","country":"China"},"HZG":{"name":"Hanzhong Chenggu Airport","city":"Hanzhong","country":"China"},"IQN":{"name":"Qingyang Airport","city":"Qingyang","country":"China"},"XNN":{"name":"Xining Caojiabu Airport","city":"Xining","country":"China"},"ENY":{"name":"Yan'an Ershilipu Airport","city":"Yan'an","country":"China"},"UYN":{"name":"Yulin Yuyang Airport","city":"Yulin","country":"China"},"AVK":{"name":"Arvaikheer Airport","city":"Arvaikheer","country":"Mongolia"},"LTI":{"name":"Altai Airport","city":"Altai","country":"Mongolia"},"BYN":{"name":"Bayankhongor Airport","city":"Bayankhongor","country":"Mongolia"},"DLZ":{"name":"Dalanzadgad Airport","city":"Dalanzadgad","country":"Mongolia"},"HVD":{"name":"Khovd Airport","city":"Khovd","country":"Mongolia"},"MXV":{"name":"Mörön Airport","city":"Muren","country":"Mongolia"},"DIG":{"name":"Diqing Airport","city":"Shangri-La","country":"China"},"LUM":{"name":"Mangshi Airport","city":"Luxi","country":"China"},"SYM":{"name":"Pu'er Simao Airport","city":"Simao","country":"China"},"ZAT":{"name":"Zhaotong Airport","city":"Zhaotong","country":"China"},"KOW":{"name":"Ganzhou Airport","city":"Ganzhou","country":"China"},"JDZ":{"name":"Jingdezhen Airport","city":"Jingdezhen","country":"China"},"JIU":{"name":"Jiujiang Lushan Airport","city":"Jiujiang","country":"China"},"JUZ":{"name":"Quzhou Airport","city":"Quzhou","country":"China"},"LYG":{"name":"Lianyungang Airport","city":"Lianyungang","country":"China"},"HYN":{"name":"Huangyan Luqiao Airport","city":"Huangyan","country":"China"},"LYI":{"name":"Shubuling Airport","city":"Linyi","country":"China"},"JJN":{"name":"Quanzhou Jinjiang International Airport","city":"Quanzhou","country":"China"},"TXN":{"name":"Tunxi International Airport","city":"Huangshan","country":"China"},"WEF":{"name":"Weifang Airport","city":"Weifang","country":"China"},"WEH":{"name":"Weihai Airport","city":"Weihai","country":"China"},"WUX":{"name":"Sunan Shuofang International Airport","city":"Wuxi","country":"China"},"WUS":{"name":"Nanping Wuyishan Airport","city":"Wuyishan","country":"China"},"WNZ":{"name":"Wenzhou Longwan International Airport","city":"Wenzhou","country":"China"},"YNZ":{"name":"Yancheng Airport","city":"Yancheng","country":"China"},"YIW":{"name":"Yiwu Airport","city":"Yiwu","country":"China"},"HSN":{"name":"Zhoushan Airport","city":"Zhoushan","country":"China"},"BPX":{"name":"Qamdo Bangda Airport","city":"Bangda","country":"China"},"DAX":{"name":"Dachuan Airport","city":"Dazhou","country":"China"},"GYS":{"name":"Guangyuan Airport","city":"Guangyuan","country":"China"},"LZO":{"name":"Luzhou Airport","city":"Luzhou","country":"China"},"MIG":{"name":"Mianyang Airport","city":"Mianyang","country":"China"},"NAO":{"name":"Nanchong Airport","city":"Nanchong","country":"China"},"LZY":{"name":"Nyingchi Airport","city":"Nyingchi","country":"China"},"WXN":{"name":"Wanxian Airport","city":"Wanxian","country":"China"},"AKU":{"name":"Aksu Airport","city":"Aksu","country":"China"},"IQM":{"name":"Qiemo Yudu Airport","city":"Qiemo","country":"China"},"KCA":{"name":"Kuqa Airport","city":"Kuqa","country":"China"},"KRL":{"name":"Korla Airport","city":"Korla","country":"China"},"KRY":{"name":"Karamay Airport","city":"Karamay","country":"China"},"YIN":{"name":"Yining Airport","city":"Yining","country":"China"},"HEK":{"name":"Heihe Airport","city":"Heihe","country":"China"},"JMU":{"name":"Jiamusi Airport","city":"Jiamusi","country":"China"},"JNZ":{"name":"Jinzhou Airport","city":"Jinzhou","country":"China"},"NDG":{"name":"Qiqihar Sanjiazi Airport","city":"Qiqihar","country":"China"},"YNJ":{"name":"Yanji Chaoyangchuan Airport","city":"Yanji","country":"China"},"WKL":{"name":"Waikoloa Heliport","city":"Waikoloa Village","country":"United States"},"WME":{"name":"Mount Keith Airport","city":"Mount Keith","country":"Australia"},"LRV":{"name":"Los Roques Airport","city":"Los Roques","country":"Venezuela"},"IOR":{"name":"Inishmore Aerodrome","city":"Inis Mor","country":"Ireland"},"NNR":{"name":"Connemara Regional Airport","city":"Indreabhan","country":"Ireland"},"GTI":{"name":"Rügen Airport","city":"Ruegen","country":"Germany"},"EZV":{"name":"Berezovo Airport","city":"Berezovo","country":"Russia"},"ORH":{"name":"Worcester Regional Airport","city":"Worcester","country":"United States"},"AQG":{"name":"Anqing Tianzhushan Airport","city":"Anqing","country":"China"},"SHP":{"name":"Shanhaiguan Airport","city":"Qinhuangdao","country":"China"},"YCU":{"name":"Yuncheng Guangong Airport","city":"Yuncheng","country":"China"},"JGN":{"name":"Jiayuguan Airport","city":"Jiayuguan","country":"China"},"DDG":{"name":"Dandong Airport","city":"Dandong","country":"China"},"DSN":{"name":"Ordos Ejin Horo Airport","city":"Dongsheng","country":"China"},"PZI":{"name":"Bao'anying Airport","city":"Panzhihua","country":"China"},"PWT":{"name":"Bremerton National Airport","city":"Bremerton","country":"United States"},"SPW":{"name":"Spencer Municipal Airport","city":"Spencer","country":"United States"},"JEF":{"name":"Jefferson City Memorial Airport","city":"Jefferson City","country":"United States"},"UNT":{"name":"Unst Airport","city":"Unst","country":"United Kingdom"},"PVC":{"name":"Provincetown Municipal Airport","city":"Provincetown","country":"United States"},"SBH":{"name":"Gustaf III Airport","city":"Gustavia","country":"France"},"KMW":{"name":"Kostroma Sokerkino Airport","city":"Kostroma","country":"Russia"},"SUI":{"name":"Sukhumi Dranda Airport","city":"Sukhumi","country":"Georgia"},"TBW":{"name":"Donskoye Airport","city":"Tambow","country":"Russia"},"OBN":{"name":"Oban Airport","city":"North Connel","country":"United Kingdom"},"ERM":{"name":"Erechim Airport","city":"Erechim","country":"Brazil"},"CVF":{"name":"Courchevel Airport","city":"Courcheval","country":"France"},"FUL":{"name":"Fullerton Municipal Airport","city":"Fullerton","country":"United States"},"USA":{"name":"Concord-Padgett Regional Airport","city":"Concord","country":"United States"},"NVI":{"name":"Navoi Airport","city":"Navoi","country":"Uzbekistan"},"QSF":{"name":"Ain Arnat Airport","city":"Setif","country":"Algeria"},"LRH":{"name":"La Rochelle-Île de Ré Airport","city":"La Rochelle","country":"France"},"SUN":{"name":"Friedman Memorial Airport","city":"Hailey","country":"United States"},"MCW":{"name":"Mason City Municipal Airport","city":"Mason City","country":"United States"},"AZA":{"name":"Phoenix-Mesa-Gateway Airport","city":"Mesa","country":"United States"},"XAU":{"name":"Saúl Airport","city":"Saul","country":"French Guiana"},"AKP":{"name":"Anaktuvuk Pass Airport","city":"Anaktuvuk Pass","country":"United States"},"ANV":{"name":"Anvik Airport","city":"Anvik","country":"United States"},"ATK":{"name":"Atqasuk Edward Burnell Sr Memorial Airport","city":"Atqasuk","country":"United States"},"GAM":{"name":"Gambell Airport","city":"Gambell","country":"United States"},"HPB":{"name":"Hooper Bay Airport","city":"Hooper Bay","country":"United States"},"KAL":{"name":"Kaltag Airport","city":"Kaltag","country":"United States"},"KSM":{"name":"St Mary's Airport","city":"St Mary's","country":"United States"},"KVL":{"name":"Kivalina Airport","city":"Kivalina","country":"United States"},"MYU":{"name":"Mekoryuk Airport","city":"Mekoryuk","country":"United States"},"RBY":{"name":"Ruby Airport","city":"Ruby","country":"United States"},"SHH":{"name":"Shishmaref Airport","city":"Shishmaref","country":"United States"},"SVA":{"name":"Savoonga Airport","city":"Savoonga","country":"United States"},"WTK":{"name":"Noatak Airport","city":"Noatak","country":"United States"},"OMC":{"name":"Ormoc Airport","city":"Ormoc City","country":"Philippines"},"YPX":{"name":"Puvirnituq Airport","city":"Puvirnituq","country":"Canada"},"YTQ":{"name":"Tasiujaq Airport","city":"Tasiujaq","country":"Canada"},"ARC":{"name":"Arctic Village Airport","city":"Arctic Village","country":"United States"},"QOW":{"name":"Sam Mbakwe International Airport","city":"Imo","country":"Nigeria"},"FON":{"name":"Arenal Airport","city":"La Fortuna/San Carlos","country":"Costa Rica"},"TMU":{"name":"Tambor Airport","city":"Nicoya","country":"Costa Rica"},"CYZ":{"name":"Cauayan Airport","city":"Cauayan","country":"Philippines"},"KVK":{"name":"Kirovsk-Apatity Airport","city":"Apatity","country":"Russia"},"GVR":{"name":"Coronel Altino Machado de Oliveira Airport","city":"Governador Valadares","country":"Brazil"},"KPC":{"name":"Port Clarence Coast Guard Station","city":"Port Clarence","country":"United States"},"PJA":{"name":"Pajala Airport","city":"Pajala","country":"Sweden"},"QBC":{"name":"Bella Coola Airport","city":"Bella Coola","country":"Canada"},"HGR":{"name":"Hagerstown Regional Richard A Henson Field","city":"Hagerstown","country":"United States"},"ACR":{"name":"Araracuara Airport","city":"Araracuara","country":"Colombia"},"GOP":{"name":"Gorakhpur Airport","city":"Gorakhpur","country":"India"},"SDP":{"name":"Sand Point Airport","city":"Sand Point","country":"United States"},"HMI":{"name":"Hami Airport","city":"Hami","country":"China"},"WUZ":{"name":"Wuzhou Changzhoudao Airport","city":"Wuzhou","country":"China"},"TBH":{"name":"Tugdan Airport","city":"Romblon","country":"Philippines"},"ACP":{"name":"Sahand Airport","city":"Maragheh","country":"Iran"},"GBT":{"name":"Gorgan Airport","city":"Gorgan","country":"Iran"},"IIL":{"name":"Ilam Airport","city":"Ilam","country":"Iran"},"PFQ":{"name":"Parsabade Moghan Airport","city":"Parsabad","country":"Iran"},"TCG":{"name":"Tacheng Airport","city":"Tacheng","country":"China"},"MQM":{"name":"Mardin Airport","city":"Mardin","country":"Turkey"},"AFS":{"name":"Sugraly Airport","city":"Zarafshan","country":"Uzbekistan"},"DRG":{"name":"Deering Airport","city":"Deering","country":"United States"},"LEN":{"name":"Leon Airport","city":"Leon","country":"Spain"},"RGS":{"name":"Burgos Airport","city":"Burgos","country":"Spain"},"EGM":{"name":"Sege Airport","city":"Sege","country":"Solomon Islands"},"CQD":{"name":"Shahrekord Airport","city":"Shahre Kord","country":"Iran"},"DHM":{"name":"Kangra Airport","city":"Kangra","country":"India"},"NDC":{"name":"Nanded Airport","city":"Nanded","country":"India"},"SLV":{"name":"Shimla Airport","city":"Shimla","country":"India"},"IGG":{"name":"Igiugig Airport","city":"Igiugig","country":"United States"},"KNW":{"name":"New Stuyahok Airport","city":"New Stuyahok","country":"United States"},"KVC":{"name":"King Cove Airport","city":"King Cove","country":"United States"},"PTH":{"name":"Port Heiden Airport","city":"Port Heiden","country":"United States"},"TOG":{"name":"Togiak Airport","city":"Togiak Village","country":"United States"},"EGN":{"name":"Geneina Airport","city":"Geneina","country":"Sudan"},"LKH":{"name":"Long Akah Airport","city":"Long Akah","country":"Malaysia"},"WLH":{"name":"Walaha Airport","city":"Walaha","country":"Vanuatu"},"CHG":{"name":"Chaoyang Airport","city":"Chaoyang","country":"China"},"UAS":{"name":"Buffalo Spring","city":"Samburu South","country":"Kenya"},"BHG":{"name":"Brus Laguna Airport","city":"Brus Laguna","country":"Honduras"},"YVB":{"name":"Bonaventure Airport","city":"Bonaventure","country":"Canada"},"SKT":{"name":"Sialkot Airport","city":"Sialkot","country":"Pakistan"},"PDP":{"name":"Capitan Corbeta CA Curbelo International Airport","city":"Punta del Este","country":"Uruguay"},"WVB":{"name":"Walvis Bay Airport","city":"Walvis Bay","country":"Namibia"},"MPA":{"name":"Katima Mulilo Airport","city":"Mpacha","country":"Namibia"},"AOE":{"name":"Anadolu Airport","city":"Eskissehir","country":"Turkey"},"CKZ":{"name":"Çanakkale Airport","city":"Canakkale","country":"Turkey"},"MSR":{"name":"Muş Airport","city":"Mus","country":"Turkey"},"NOP":{"name":"Sinop Airport","city":"Sinop","country":"Turkey"},"TEQ":{"name":"Tekirdağ Çorlu Airport","city":"Çorlu","country":"Turkey"},"YEI":{"name":"Bursa Yenişehir Airport","city":"Yenisehir","country":"Turkey"},"LSS":{"name":"Terre-de-Haut Airport","city":"Les Saintes","country":"Guadeloupe"},"KMV":{"name":"Kalay Airport","city":"Kalemyo","country":"Myanmar"},"VQS":{"name":"Vieques Airport","city":"Vieques Island","country":"Puerto Rico"},"YIF":{"name":"St Augustin Airport","city":"St-Augustin","country":"Canada"},"HDM":{"name":"Hamadan Airport","city":"Hamadan","country":"Iran"},"MRQ":{"name":"Marinduque Airport","city":"Gasan","country":"Philippines"},"GFN":{"name":"Grafton Airport","city":"Grafton","country":"Australia"},"OAG":{"name":"Orange Airport","city":"Orange","country":"Australia"},"TRO":{"name":"Taree Airport","city":"Taree","country":"Australia"},"COQ":{"name":"Choibalsan Airport","city":"Choibalsan","country":"Mongolia"},"HOH":{"name":"Hohenems-Dornbirn Airport","city":"Hohenems","country":"Austria"},"ESC":{"name":"Delta County Airport","city":"Escanaba","country":"United States"},"YAK":{"name":"Yakutat Airport","city":"Yakutat","country":"United States"},"GUL":{"name":"Goulburn Airport","city":"Goulburn","country":"Australia"},"CES":{"name":"Cessnock Airport","city":"Cessnock","country":"Australia"},"NSO":{"name":"Scone Airport","city":"Scone","country":"Australia"},"DGE":{"name":"Mudgee Airport","city":"Mudgee","country":"Australia"},"MTL":{"name":"Maitland Airport","city":"Maitland","country":"Australia"},"CPX":{"name":"Benjamin Rivera Noriega Airport","city":"Culebra Island","country":"Puerto Rico"},"MWA":{"name":"Williamson County Regional Airport","city":"Marion","country":"United States"},"OCN":{"name":"Oceanside Municipal Airport","city":"Fraser Island","country":"Australia"},"KIK":{"name":"Kirkuk Air Base","city":"Kirkuk","country":"Iraq"},"XJD":{"name":"Al Udeid Air Base","city":"Doha","country":"Qatar"},"GBZ":{"name":"Great Barrier Aerodrome","city":"Claris","country":"New Zealand"},"IMT":{"name":"Ford Airport","city":"Iron Mountain","country":"United States"},"AET":{"name":"Allakaket Airport","city":"Allakaket","country":"United States"},"MGC":{"name":"Michigan City Municipal Airport","city":"Michigan City","country":"United States"},"SWD":{"name":"Seward Airport","city":"Seward","country":"United States"},"GRM":{"name":"Grand Marais Cook County Airport","city":"Grand Marais","country":"United States"},"AUW":{"name":"Wausau Downtown Airport","city":"Wausau","country":"United States"},"MYP":{"name":"Mary Airport","city":"Mary","country":"Turkmenistan"},"MVA":{"name":"Reykjahlíð Airport","city":"Myvatn","country":"Iceland"},"QSA":{"name":"Sabadell Airport","city":"Sabadell","country":"Spain"},"WSY":{"name":"Whitsunday Island Airport","city":"Airlie Beach","country":"Australia"},"MIE":{"name":"Delaware County Johnson Field","city":"Muncie","country":"United States"},"LAF":{"name":"Purdue University Airport","city":"Lafayette","country":"United States"},"VGT":{"name":"North Las Vegas Airport","city":"Las Vegas","country":"United States"},"ENW":{"name":"Kenosha Regional Airport","city":"Kenosha","country":"United States"},"MTJ":{"name":"Montrose Regional Airport","city":"Montrose CO","country":"United States"},"RIW":{"name":"Riverton Regional Airport","city":"Riverton WY","country":"United States"},"PDT":{"name":"Eastern Oregon Regional At Pendleton Airport","city":"Pendleton","country":"United States"},"LYM":{"name":"Lympne Airport","city":"Lympne","country":"United Kingdom"},"PKH":{"name":"Porto Cheli Airport","city":"Porto Heli","country":"Greece"},"KTR":{"name":"Tindal Airport","city":"Katherine","country":"Australia"},"NOA":{"name":"Nowra Airport","city":"Nowra","country":"Australia"},"UCK":{"name":"Lutsk Airport","city":"Lutsk","country":"Ukraine"},"CEJ":{"name":"Chernihiv Shestovitsa Airport","city":"Chernigov","country":"Ukraine"},"BQT":{"name":"Brest Airport","city":"Brest","country":"Belarus"},"OSH":{"name":"Wittman Regional Airport","city":"Oshkosh","country":"United States"},"AGE":{"name":"Wangerooge Airport","city":"Wangerooge","country":"Germany"},"BXG":{"name":"Bendigo Airport","city":"Bendigo","country":"Australia"},"EAT":{"name":"Pangborn Memorial Airport","city":"Wenatchee","country":"United States"},"ARE":{"name":"Antonio Nery Juarbe Pol Airport","city":"Arecibo","country":"Puerto Rico"},"RIN":{"name":"Ringi Cove Airport","city":"Ringi Cove","country":"Solomon Islands"},"KCK":{"name":"Kirensk Airport","city":"Kirensk","country":"Russia"},"UKX":{"name":"Ust-Kut Airport","city":"Ust-Kut","country":"Russia"},"RMT":{"name":"Rimatara Airport","city":"Rimatara","country":"French Polynesia"},"QLS":{"name":"Lausanne-Blécherette Airport","city":"Lausanne","country":"Switzerland"},"ZJI":{"name":"Locarno Airport","city":"Locarno","country":"Switzerland"},"QNC":{"name":"Neuchatel Airport","city":"Neuchatel","country":"Switzerland"},"TGK":{"name":"Taganrog Yuzhny Airport","city":"Taganrog","country":"Russia"},"GDZ":{"name":"Gelendzhik Airport","city":"Gelendzhik","country":"Russia"},"ZIA":{"name":"Zhukovsky International Airport","city":"Ramenskoe","country":"Russia"},"IAR":{"name":"Tunoshna Airport","city":"Yaroslavl","country":"Russia"},"OHE":{"name":"Gu-Lian Airport","city":"Mohe County","country":"China"},"JNG":{"name":"Jining Qufu Airport","city":"Jining","country":"China"},"DRK":{"name":"Drake Bay Airport","city":"Puntarenas","country":"Costa Rica"},"AAT":{"name":"Altay Air Base","city":"Altay","country":"China"},"TZL":{"name":"Tuzla International Airport","city":"Null","country":"Bosnia and Herzegovina"},"FWH":{"name":"NAS Fort Worth JRB/Carswell Field","city":"Dallas","country":"United States"},"NYT":{"name":"Naypyidaw Airport","city":"Naypyidaw","country":"Burma"},"VBP":{"name":"Bokpyinn Airport","city":"Bokepyin","country":"Burma"},"NZH":{"name":"Manzhouli Xijiao Airport","city":"Manzhouli","country":"China"},"WUA":{"name":"Wuhai Airport","city":"Wuhai","country":"China"},"GYY":{"name":"Gary Chicago International Airport","city":"Gary","country":"United States"},"BRD":{"name":"Brainerd Lakes Regional Airport","city":"Brainerd","country":"United States"},"LWB":{"name":"Greenbrier Valley Airport","city":"Lewisburg","country":"United States"},"PGV":{"name":"Pitt Greenville Airport","city":"Greenville","country":"United States"},"CYF":{"name":"Chefornak Airport","city":"Chefornak","country":"United States"},"OXR":{"name":"Oxnard Airport","city":"Oxnard","country":"United States"},"BKG":{"name":"Branson Airport","city":"Branson","country":"United States"},"TEN":{"name":"Tongren Fenghuang Airport","city":"Tongren","country":"China"},"JGS":{"name":"Jinggangshan Airport","city":"Jian","country":"China"},"NIU":{"name":"Naiu Airport","city":"Niau","country":"French Polynesia"},"SCH":{"name":"Schenectady County Airport","city":"Scotia NY","country":"United States"},"NBC":{"name":"Begishevo Airport","city":"Nizhnekamsk","country":"Russia"},"QRW":{"name":"Warri Airport","city":"Osubi","country":"Nigeria"},"IAO":{"name":"Siargao Airport","city":"Siargao","country":"Philippines"},"LGO":{"name":"Langeoog Airport","city":"Langeoog","country":"Germany"},"NLP":{"name":"Nelspruit Airport","city":"Nelspruit","country":"South Africa"},"CKC":{"name":"Cherkasy International Airport","city":"Cherkassy","country":"Ukraine"},"UST":{"name":"Northeast Florida Regional Airport","city":"St. Augustine Airport","country":"United States"},"NLV":{"name":"Mykolaiv International Airport","city":"Nikolayev","country":"Ukraine"},"RHP":{"name":"Ramechhap Airport","city":"Ramechhap","country":"Nepal"},"STS":{"name":"Charles M. Schulz Sonoma County Airport","city":"Santa Rosa","country":"United States"},"ISM":{"name":"Kissimmee Gateway Airport","city":"Kissimmee","country":"United States"},"LCQ":{"name":"Lake City Gateway Airport","city":"Lake City","country":"United States"},"LGU":{"name":"Logan-Cache Airport","city":"Logan","country":"United States"},"BMC":{"name":"Brigham City Regional Airport","city":"Brigham City","country":"United States"},"ASE":{"name":"Aspen-Pitkin Co/Sardy Field","city":"Aspen","country":"United States"},"ULV":{"name":"Ulyanovsk Baratayevka Airport","city":"Ulyanovsk","country":"Russia"},"ERV":{"name":"Kerrville Municipal Louis Schreiner Field","city":"Kerrville","country":"United States"},"GED":{"name":"Sussex County Airport","city":"Georgetown","country":"United States"},"ZSW":{"name":"Prince Rupert/Seal Cove Seaplane Base","city":"Prince Rupert","country":"Canada"},"GBD":{"name":"Great Bend Municipal Airport","city":"Great Bend","country":"United States"},"HYS":{"name":"Hays Regional Airport","city":"Hays","country":"United States"},"SUS":{"name":"Spirit of St Louis Airport","city":"Null","country":"United States"},"LYU":{"name":"Ely Municipal Airport","city":"Ely","country":"United States"},"GPZ":{"name":"Grand Rapids Itasca Co-Gordon Newstrom field","city":"Grand Rapids MN","country":"United States"},"TVF":{"name":"Thief River Falls Regional Airport","city":"Thief River Falls","country":"United States"},"EGV":{"name":"Eagle River Union Airport","city":"Eagle River","country":"United States"},"ARV":{"name":"Lakeland-Noble F. Lee Memorial field","city":"Minocqua - Woodruff","country":"United States"},"YBV":{"name":"Berens River Airport","city":"Berens River","country":"Canada"},"AVX":{"name":"Catalina Airport","city":"Catalina Island","country":"United States"},"MHV":{"name":"Mojave Airport","city":"Mojave","country":"United States"},"ZIN":{"name":"Interlaken Air Base","city":"Interlaken","country":"Switzerland"},"INQ":{"name":"Inisheer Aerodrome","city":"Inisheer","country":"Ireland"},"SWT":{"name":"Strezhevoy Airport","city":"Strezhevoy","country":"Russia"},"HUT":{"name":"Hutchinson Municipal Airport","city":"Hutchinson","country":"United States"},"OAI":{"name":"Bagram Air Base","city":"Kabul","country":"Afghanistan"},"AKH":{"name":"Prince Sultan Air Base","city":"Al Kharj","country":"Saudi Arabia"},"STJ":{"name":"Rosecrans Memorial Airport","city":"Rosecrans","country":"United States"},"VOK":{"name":"Volk Field","city":"Camp Douglas","country":"United States"},"GUC":{"name":"Gunnison Crested Butte Regional Airport","city":"Gunnison","country":"United States"},"SIA":{"name":"Xi'an Xiguan Airport","city":"Xi\\'AN","country":"China"},"TOA":{"name":"Zamperini Field","city":"Torrance","country":"United States"},"MBL":{"name":"Manistee Co Blacker Airport","city":"Manistee","country":"United States"},"PGD":{"name":"Charlotte County Airport","city":"Punta Gorda","country":"United States"},"WFK":{"name":"Northern Aroostook Regional Airport","city":"Frenchville","country":"United States"},"JHW":{"name":"Chautauqua County-Jamestown Airport","city":"Jamestown","country":"United States"},"YTM":{"name":"La Macaza / Mont-Tremblant International Inc Airport","city":"Mont-Tremblant","country":"Canada"},"SME":{"name":"Lake Cumberland Regional Airport","city":"Somerset","country":"United States"},"SHD":{"name":"Shenandoah Valley Regional Airport","city":"Weyers Cave","country":"United States"},"DVL":{"name":"Devils Lake Regional Airport","city":"Devils Lake","country":"United States"},"DIK":{"name":"Dickinson Theodore Roosevelt Regional Airport","city":"Dickinson","country":"United States"},"SDY":{"name":"Sidney - Richland Regional Airport","city":"Sidney","country":"United States"},"CDR":{"name":"Chadron Municipal Airport","city":"Chadron","country":"United States"},"AIA":{"name":"Alliance Municipal Airport","city":"Alliance","country":"United States"},"MCK":{"name":"Mc Cook Ben Nelson Regional Airport","city":"McCook","country":"United States"},"MTH":{"name":"The Florida Keys Marathon Airport","city":"Marathon","country":"United States"},"GDV":{"name":"Dawson Community Airport","city":"Glendive","country":"United States"},"OLF":{"name":"L M Clayton Airport","city":"Wolf Point","country":"United States"},"WYS":{"name":"Yellowstone Airport","city":"West Yellowstone","country":"United States"},"ALS":{"name":"San Luis Valley Regional Bergman Field","city":"Alamosa","country":"United States"},"CNY":{"name":"Canyonlands Field","city":"Moab","country":"United States"},"ELY":{"name":"Ely Airport Yelland Field","city":"Ely","country":"United States"},"VEL":{"name":"Vernal Regional Airport","city":"Vernal","country":"United States"},"RUI":{"name":"Sierra Blanca Regional Airport","city":"Ruidoso","country":"United States"},"SOW":{"name":"Show Low Regional Airport","city":"Show Low","country":"United States"},"MYL":{"name":"McCall Municipal Airport","city":"McCall","country":"United States"},"SMN":{"name":"Lemhi County Airport","city":"Salmon","country":"United States"},"MMH":{"name":"Mammoth Yosemite Airport","city":"Mammoth Lakes","country":"United States"},"FRD":{"name":"Friday Harbor Airport","city":"Friday Harbor","country":"United States"},"ESD":{"name":"Orcas Island Airport","city":"Eastsound","country":"United States"},"AST":{"name":"Astoria Regional Airport","city":"Astoria","country":"United States"},"ONP":{"name":"Newport Municipal Airport","city":"Newport","country":"United States"},"EMK":{"name":"Emmonak Airport","city":"Emmonak","country":"United States"},"UNK":{"name":"Unalakleet Airport","city":"Unalakleet","country":"United States"},"UUK":{"name":"Ugnu-Kuparuk Airport","city":"Kuparuk","country":"United States"},"SHX":{"name":"Shageluk Airport","city":"Shageluk","country":"United States"},"CHU":{"name":"Chuathbaluk Airport","city":"Chuathbaluk","country":"United States"},"NUI":{"name":"Nuiqsut Airport","city":"Nuiqsut","country":"United States"},"EEK":{"name":"Eek Airport","city":"Eek","country":"United States"},"KUK":{"name":"Kasigluk Airport","city":"Kasigluk","country":"United States"},"KWT":{"name":"Kwethluk Airport","city":"Kwethluk","country":"United States"},"KWK":{"name":"Kwigillingok Airport","city":"Kwigillingok","country":"United States"},"MLL":{"name":"Marshall Don Hunter Sr Airport","city":"Marshall","country":"United States"},"RSH":{"name":"Russian Mission Airport","city":"Russian Mission","country":"United States"},"KGK":{"name":"Koliganek Airport","city":"Koliganek","country":"United States"},"KMO":{"name":"Manokotak Airport","city":"Manokotak","country":"United States"},"CIK":{"name":"Chalkyitsik Airport","city":"Chalkyitsik","country":"United States"},"EAA":{"name":"Eagle Airport","city":"Eagle","country":"United States"},"HUS":{"name":"Hughes Airport","city":"Hughes","country":"United States"},"HSL":{"name":"Huslia Airport","city":"Huslia","country":"United States"},"NUL":{"name":"Nulato Airport","city":"Nulato","country":"United States"},"VEE":{"name":"Venetie Airport","city":"Venetie","country":"United States"},"WBQ":{"name":"Beaver Airport","city":"Beaver","country":"United States"},"CEM":{"name":"Central Airport","city":"Central","country":"United States"},"SHG":{"name":"Shungnak Airport","city":"Shungnak","country":"United States"},"IYK":{"name":"Inyokern Airport","city":"Inyokern","country":"United States"},"VIS":{"name":"Visalia Municipal Airport","city":"Visalia","country":"United States"},"MCE":{"name":"Merced Regional Macready Field","city":"Merced","country":"United States"},"CYR":{"name":"Laguna de Los Patos International Airport","city":"Colonia","country":"Uruguay"},"CPQ":{"name":"Amarais Airport","city":"Campinas","country":"Brazil"},"GYR":{"name":"Phoenix Goodyear Airport","city":"Goodyear","country":"United States"},"TWB":{"name":"Toowoomba Airport","city":"Toowoomba","country":"Australia"},"BBL":{"name":"Ballera Airport","city":"Ballera","country":"Australia"},"AYK":{"name":"Arkalyk North Airport","city":"Arkalyk","country":"Kazakhstan"},"AGN":{"name":"Angoon Seaplane Base","city":"Angoon","country":"United States"},"ELV":{"name":"Elfin Cove Seaplane Base","city":"Elfin Cove","country":"United States"},"FNR":{"name":"Funter Bay Seaplane Base","city":"Funter Bay","country":"United States"},"HNH":{"name":"Hoonah Airport","city":"Hoonah","country":"United States"},"MTM":{"name":"Metlakatla Seaplane Base","city":"Metakatla","country":"United States"},"HYG":{"name":"Hydaburg Seaplane Base","city":"Hydaburg","country":"United States"},"EGX":{"name":"Egegik Airport","city":"Egegik","country":"United States"},"KPV":{"name":"Perryville Airport","city":"Perryville","country":"United States"},"PIP":{"name":"Pilot Point Airport","city":"Pilot Point","country":"United States"},"WSN":{"name":"South Naknek Nr 2 Airport","city":"South Naknek","country":"United States"},"AKK":{"name":"Akhiok Airport","city":"Akhiok","country":"United States"},"KYK":{"name":"Karluk Airport","city":"Karluk","country":"United States"},"KLN":{"name":"Larsen Bay Airport","city":"Larsen Bay","country":"United States"},"ABL":{"name":"Ambler Airport","city":"Ambler","country":"United States"},"BKC":{"name":"Buckland Airport","city":"Buckland","country":"United States"},"IAN":{"name":"Bob Baker Memorial Airport","city":"Kiana","country":"United States"},"OBU":{"name":"Kobuk Airport","city":"Kobuk","country":"United States"},"ORV":{"name":"Robert (Bob) Curtis Memorial Airport","city":"Noorvik","country":"United States"},"WLK":{"name":"Selawik Airport","city":"Selawik","country":"United States"},"KTS":{"name":"Brevig Mission Airport","city":"Brevig Mission","country":"United States"},"ELI":{"name":"Elim Airport","city":"Elim","country":"United States"},"GLV":{"name":"Golovin Airport","city":"Golovin","country":"United States"},"TLA":{"name":"Teller Airport","city":"Teller","country":"United States"},"WAA":{"name":"Wales Airport","city":"Wales","country":"United States"},"WMO":{"name":"White Mountain Airport","city":"White Mountain","country":"United States"},"KKA":{"name":"Koyuk Alfred Adams Airport","city":"Koyuk","country":"United States"},"SMK":{"name":"St Michael Airport","city":"St. Michael","country":"United States"},"SKK":{"name":"Shaktoolik Airport","city":"Shaktoolik","country":"United States"},"TNC":{"name":"Tin City Long Range Radar Station Airport","city":"Tin City","country":"United States"},"AKB":{"name":"Atka Airport","city":"Atka","country":"United States"},"IKO":{"name":"Nikolski Air Station","city":"Nikolski","country":"United States"},"CYT":{"name":"Yakataga Airport","city":"Yakataga","country":"United States"},"AUK":{"name":"Alakanuk Airport","city":"Alakanuk","country":"United States"},"KPN":{"name":"Kipnuk Airport","city":"Kipnuk","country":"United States"},"KFP":{"name":"False Pass Airport","city":"False Pass","country":"United States"},"NLG":{"name":"Nelson Lagoon Airport","city":"Nelson Lagoon","country":"United States"},"PML":{"name":"Port Moller Airport","city":"Cold Bay","country":"United States"},"KLW":{"name":"Klawock Airport","city":"Klawock","country":"United States"},"KWN":{"name":"Quinhagak Airport","city":"Quinhagak","country":"United States"},"KOT":{"name":"Kotlik Airport","city":"Kotlik","country":"United States"},"KYU":{"name":"Koyukuk Airport","city":"Koyukuk","country":"United States"},"SCM":{"name":"Scammon Bay Airport","city":"Scammon Bay","country":"United States"},"NNL":{"name":"Nondalton Airport","city":"Nondalton","country":"United States"},"KKH":{"name":"Kongiganak Airport","city":"Kongiganak","country":"United States"},"NIB":{"name":"Nikolai Airport","city":"Nikolai","country":"United States"},"AKI":{"name":"Akiak Airport","city":"Akiak","country":"United States"},"AIN":{"name":"Wainwright Airport","city":"Wainwright","country":"United States"},"APZ":{"name":"Zapala Airport","city":"ZAPALA","country":"Argentina"},"RDS":{"name":"Rincon De Los Sauces Airport","city":"Rincon de los Sauces","country":"Argentina"},"PNT":{"name":"Tte. Julio Gallardo Airport","city":"Puerto Natales","country":"Chile"},"SGV":{"name":"Sierra Grande Airport","city":"Sierra Grande","country":"Argentina"},"IGB":{"name":"Cabo F.A.A. H. R. Bordón Airport","city":"Ingeniero Jacobacci","country":"Argentina"},"NCN":{"name":"Chenega Bay Airport","city":"Chenega","country":"United States"},"TKJ":{"name":"Tok Junction Airport","city":"Tok","country":"United States"},"IRC":{"name":"Circle City /New/ Airport","city":"Circle","country":"United States"},"SLQ":{"name":"Sleetmute Airport","city":"Sleetmute","country":"United States"},"LMA":{"name":"Minchumina Airport","city":"Lake Minchumina","country":"United States"},"MLY":{"name":"Manley Hot Springs Airport","city":"Manley Hot Springs","country":"United States"},"YNP":{"name":"Natuashish Airport","city":"Natuashish","country":"Canada"},"YSO":{"name":"Postville Airport","city":"Postville","country":"Canada"},"YWB":{"name":"Kangiqsujuaq (Wakeham Bay) Airport","city":"Kangiqsujuaq","country":"Canada"},"YTF":{"name":"Alma Airport","city":"Alma","country":"Canada"},"YGV":{"name":"Havre St Pierre Airport","city":"Havre-Saint-Pierre","country":"Canada"},"YXK":{"name":"Rimouski Airport","city":"Rimouski","country":"Canada"},"XTL":{"name":"Tadoule Lake Airport","city":"Tadoule Lake","country":"Canada"},"XLB":{"name":"Lac Brochet Airport","city":"Lac Brochet","country":"Canada"},"XSI":{"name":"South Indian Lake Airport","city":"South Indian Lake","country":"Canada"},"YBT":{"name":"Brochet Airport","city":"Brochet","country":"Canada"},"ZGR":{"name":"Little Grand Rapids Airport","city":"Little Grand Rapids","country":"Canada"},"YCR":{"name":"Cross Lake (Charlie Sinclair Memorial) Airport","city":"Cross Lake","country":"Canada"},"YRS":{"name":"Red Sucker Lake Airport","city":"Red Sucker Lake","country":"Canada"},"YOP":{"name":"Rainbow Lake Airport","city":"Rainbow Lake","country":"Canada"},"YBY":{"name":"Bonnyville Airport","city":"Bonnyville","country":"Canada"},"ZNA":{"name":"Nanaimo Harbour Water Airport","city":"Nanaimo","country":"Canada"},"YGG":{"name":"Ganges Seaplane Base","city":"Ganges","country":"Canada"},"YDT":{"name":"Boundary Bay Airport","city":"Boundary Bay","country":"Canada"},"YLY":{"name":"Langley Airport","city":"Langley Township","country":"Canada"},"YFJ":{"name":"Wekweètì Airport","city":"Wekweeti","country":"Canada"},"RNI":{"name":"Corn Island","city":"Corn Island","country":"Nicaragua"},"BZA":{"name":"San Pedro Airport","city":"Bonanza","country":"Nicaragua"},"RFS":{"name":"Rosita Airport","city":"Rosita","country":"Nicaragua"},"SIU":{"name":"Siuna","city":"Siuna","country":"Nicaragua"},"WSP":{"name":"Waspam Airport","city":"Waspam","country":"Nicaragua"},"NCR":{"name":"San Carlos","city":"San Carlos","country":"Nicaragua"},"PLD":{"name":"Playa Samara/Carrillo Airport","city":"Carrillo","country":"Costa Rica"},"COZ":{"name":"Constanza - Expedición 14 de Junio National Airport","city":"Constanza","country":"Dominican Republic"},"NEG":{"name":"Negril Airport","city":"Negril","country":"Jamaica"},"NRR":{"name":"José Aponte de la Torre Airport","city":"Ceiba","country":"Puerto Rico"},"SPB":{"name":"Charlotte Amalie Harbor Seaplane Base","city":"Charlotte Amalie","country":"Virgin Islands"},"ARR":{"name":"D. Casimiro Szlapelis Airport","city":"Alto Rio Senguer","country":"Argentina"},"JSM":{"name":"Jose De San Martin Airport","city":"Jose de San Martin","country":"Argentina"},"UYU":{"name":"Uyuni Airport","city":"Uyuni","country":"Bolivia"},"RBQ":{"name":"Rurenabaque Airport","city":"Rerrenabaque","country":"Bolivia"},"ABF":{"name":"Abaiang Airport","city":"Abaiang Atoll","country":"Kiribati"},"ABN":{"name":"Albina Airport","city":"Albina","country":"Suriname"},"DRJ":{"name":"Drietabbetje Airport","city":"Drietabbetje","country":"Suriname"},"MOJ":{"name":"Moengo Airstrip","city":"Moengo","country":"Suriname"},"ICK":{"name":"Nieuw Nickerie Airport","city":"Nieuw Nickerie","country":"Suriname"},"OEM":{"name":"Vincent Fayks Airport","city":"Paloemeu","country":"Suriname"},"SMZ":{"name":"Stoelmanseiland Airport","city":"Stoelmans Eiland","country":"Suriname"},"TOT":{"name":"Totness Airport","city":"Totness","country":"Suriname"},"AGI":{"name":"Wageningen Airstrip","city":"Wageningen","country":"Suriname"},"ORJ":{"name":"Orinduik Airport","city":"Orinduik","country":"Guyana"},"NAI":{"name":"Annai Airport","city":"Annai","country":"Guyana"},"IMB":{"name":"Imbaimadai Airport","city":"Imbaimadai","country":"Guyana"},"KAR":{"name":"Kamarang Airport","city":"Kamarang","country":"Guyana"},"USI":{"name":"Mabaruma Airport","city":"Mabaruma","country":"Guyana"},"MHA":{"name":"Mahdia Airport","city":"Mahdia","country":"Guyana"},"PJC":{"name":"Dr Augusto Roberto Fuster International Airport","city":"Pedro Juan Caballero","country":"Paraguay"},"ACD":{"name":"Alcides Fernández Airport","city":"Acandi","country":"Colombia"},"RVE":{"name":"Los Colonizadores Airport","city":"Saravena","country":"Colombia"},"BQJ":{"name":"Batagay Airport","city":"Batagay","country":"Russia"},"VGZ":{"name":"Villa Garzón Airport","city":"Villa Garzon","country":"Colombia"},"EBG":{"name":"El Bagre Airport","city":"El Bagre","country":"Colombia"},"CAQ":{"name":"Juan H White Airport","city":"Caucasia","country":"Colombia"},"COG":{"name":"Mandinga Airport","city":"Condoto","country":"Colombia"},"TLU":{"name":"Golfo de Morrosquillo Airport","city":"Tolu","country":"Colombia"},"CFB":{"name":"Cabo Frio Airport","city":"Cabo Frio","country":"Brazil"},"OPS":{"name":"Presidente João Batista Figueiredo Airport","city":"Sinop","country":"Brazil"},"GRP":{"name":"Gurupi Airport","city":"Gurupi","country":"Brazil"},"CMP":{"name":"Santana do Araguaia Airport","city":"Santana do Araguaia","country":"Brazil"},"BVS":{"name":"Breves Airport","city":"Breves","country":"Brazil"},"SFK":{"name":"Soure Airport","city":"Soure","country":"Brazil"},"PIN":{"name":"Parintins Airport","city":"Parintins","country":"Brazil"},"BRA":{"name":"Barreiras Airport","city":"Barreiras","country":"Brazil"},"STZ":{"name":"Santa Terezinha Airport","city":"Santa Terezinha","country":"Brazil"},"MQH":{"name":"Minaçu Airport","city":"Minacu","country":"Brazil"},"AUX":{"name":"Araguaína Airport","city":"Araguaina","country":"Brazil"},"NVP":{"name":"Novo Aripuanã Airport","city":"Novo Aripuana","country":"Brazil"},"FRC":{"name":"Tenente Lund Pressoto Airport","city":"Franca","country":"Brazil"},"DOU":{"name":"Dourados Airport","city":"Dourados","country":"Brazil"},"LBR":{"name":"Lábrea Airport","city":"Labrea","country":"Brazil"},"ROO":{"name":"Maestro Marinho Franco Airport","city":"Rondonopolis","country":"Brazil"},"GPB":{"name":"Tancredo Thomas de Faria Airport","city":"Guarapuava","country":"Brazil"},"JCB":{"name":"Santa Terezinha Airport","city":"Joacaba","country":"Brazil"},"RVD":{"name":"General Leite de Castro Airport","city":"Rio Verde","country":"Brazil"},"AAX":{"name":"Romeu Zema Airport","city":"Araxa","country":"Brazil"},"MBZ":{"name":"Maués Airport","city":"Maues","country":"Brazil"},"RBB":{"name":"Borba Airport","city":"Borba","country":"Brazil"},"CIZ":{"name":"Coari Airport","city":"Coari","country":"Brazil"},"BAZ":{"name":"Barcelos Airport","city":"Barcelos","country":"Brazil"},"DMT":{"name":"Diamantino Airport","city":"Diamantino","country":"Brazil"},"GNM":{"name":"Guanambi Airport","city":"Guanambi","country":"Brazil"},"QDJ":{"name":"Tsletsi Airport","city":"Djelfa","country":"Algeria"},"NZA":{"name":"Nzagi Airport","city":"Nzagi","country":"Angola"},"LBZ":{"name":"Lucapa Airport","city":"Lucapa","country":"Angola"},"KNP":{"name":"Capanda Airport","city":"Kapanda","country":"Angola"},"AMC":{"name":"Am Timan Airport","city":"Am Timan","country":"Chad"},"GSQ":{"name":"Shark El Oweinat International Airport","city":"Sharq Al-Owainat","country":"Egypt"},"MRB":{"name":"Eastern WV Regional Airport/Shepherd Field","city":"Martinsburg","country":"United States"},"AWA":{"name":"Awassa Airport","city":"Awasa","country":"Ethiopia"},"JIJ":{"name":"Wilwal International Airport","city":"Jijiga","country":"Ethiopia"},"MKS":{"name":"Mekane Selam Airport","city":"Mekane Selam","country":"Ethiopia"},"DBM":{"name":"Debra Marcos Airport","city":"Debre Marqos","country":"Ethiopia"},"DBT":{"name":"Debre Tabor Airport","city":"Debre Tabor","country":"Ethiopia"},"QHR":{"name":"Harar Meda Airport","city":"Debre Zeyit","country":"Ethiopia"},"GOB":{"name":"Robe Airport","city":"Goba","country":"Ethiopia"},"MYB":{"name":"Mayumba Airport","city":"Mayumba","country":"Gabon"},"MRE":{"name":"Mara Serena Lodge Airstrip","city":"Masai Mara","country":"Kenya"},"JJM":{"name":"Mulika Lodge Airport","city":"Meru National Park","country":"Kenya"},"RBX":{"name":"Rumbek Airport","city":"Rumbek","country":"Sudan"},"CPA":{"name":"Cape Palmas Airport","city":"Greenville","country":"Liberia"},"IHC":{"name":"Inhaca Airport","city":"Inhaca","country":"Mozambique"},"MAX":{"name":"Ouro Sogui Airport","city":"Matam","country":"Senegal"},"BDI":{"name":"Bird Island Airport","city":"Bird Island","country":"Seychelles"},"WHF":{"name":"Wadi Halfa Airport","city":"Wadi Halfa","country":"Sudan"},"NBE":{"name":"Enfidha - Hammamet International Airport","city":"Enfidha","country":"Tunisia"},"HTY":{"name":"Hatay Airport","city":"Hatay","country":"Turkey"},"RVV":{"name":"Raivavae Airport","city":"Raivavae","country":"French Polynesia"},"FUO":{"name":"Foshan Shadi Airport","city":"Foshan","country":"China"},"HUZ":{"name":"Huizhou Airport","city":"Huizhou","country":"China"},"ILD":{"name":"Lleida-Alguaire Airport","city":"Lleida","country":"Spain"},"BIU":{"name":"Bildudalur Airport","city":"Bildudalur","country":"Iceland"},"GJR":{"name":"Gjögur Airport","city":"Gjogur","country":"Iceland"},"SAK":{"name":"Sauðárkrókur Airport","city":"Saudarkrokur","country":"Iceland"},"IIA":{"name":"Inishmaan Aerodrome","city":"Inishmaan","country":"Ireland"},"ULG":{"name":"Ulgii Mongolei Airport","city":"Olgii","country":"Mongolia"},"KQT":{"name":"Qurghonteppa International Airport","city":"Kurgan Tyube","country":"Tajikistan"},"VGD":{"name":"Vologda Airport","city":"Vologda","country":"Russia"},"ONK":{"name":"Olenyok Airport","city":"Olenyok","country":"Russia"},"SYS":{"name":"Saskylakh Airport","city":"Saskylakh","country":"Russia"},"LDG":{"name":"Leshukonskoye Airport","city":"Arkhangelsk","country":"Russia"},"HSK":{"name":"Huesca/Pirineos Airport","city":"Huesca","country":"Spain"},"CQM":{"name":"Ciudad Real Central Airport","city":"Ciudad Real","country":"Spain"},"NJF":{"name":"Al Najaf International Airport","city":"Najaf","country":"Iraq"},"CSA":{"name":"Colonsay Airstrip","city":"Colonsay","country":"United Kingdom"},"RKH":{"name":"Rock Hill - York County Airport","city":"Rock Hill","country":"United States"},"AGC":{"name":"Allegheny County Airport","city":"Pittsburgh","country":"United States"},"VQQ":{"name":"Cecil Airport","city":"Jacksonville","country":"United States"},"FTY":{"name":"Fulton County Airport Brown Field","city":"Atlanta","country":"United States"},"TII":{"name":"Tarin Kowt Airport","city":"Tarin Kowt","country":"Afghanistan"},"ZAJ":{"name":"Zaranj Airport","city":"Zaranj","country":"Afghanistan"},"CCN":{"name":"Chakcharan Airport","city":"Chaghcharan","country":"Afghanistan"},"FUG":{"name":"Fuyang Xiguan Airport","city":"Fuyang","country":"China"},"LCX":{"name":"Longyan Guanzhishan Airport","city":"Longyan","country":"China"},"BSD":{"name":"Baoshan Yunduan Airport","city":"Baoshan","country":"China"},"ACX":{"name":"Xingyi Airport","city":"Xingyi","country":"China"},"HZH":{"name":"Liping Airport","city":"Liping","country":"China"},"OSU":{"name":"The Ohio State University Airport - Don Scott Field","city":"Columbus","country":"United States"},"ADS":{"name":"Addison Airport","city":"Addison","country":"United States"},"DSI":{"name":"Destin Executive Airport","city":"Destin","country":"United States"},"KHE":{"name":"Kherson International Airport","city":"Kherson","country":"Ukraine"},"SZS":{"name":"Ryan's Creek Aerodrome","city":"Stewart Island","country":"New Zealand"},"HJJ":{"name":"Zhijiang Airport","city":"Zhijiang","country":"China"},"YQI":{"name":"Yarmouth Airport","city":"Yarmouth","country":"Canada"},"ISO":{"name":"Kinston Regional Jetport At Stallings Field","city":"Kinston","country":"United States"},"FFA":{"name":"First Flight Airport","city":"Kill Devil Hills","country":"United States"},"LNJ":{"name":"Lintsang Airfield","city":"Lincang","country":"China"},"CKS":{"name":"Carajás Airport","city":"Parauapebas","country":"Brazil"},"MWK":{"name":"Tarempa Airport","city":"Anambas Islands","country":"Indonesia"},"PGU":{"name":"Persian Gulf International Airport","city":"Khalije Fars","country":"Iran"},"YES":{"name":"Yasouj Airport","city":"Yasuj","country":"Iran"},"OSM":{"name":"Mosul International Airport","city":"Mosul","country":"Iraq"},"TJH":{"name":"Tajima Airport","city":"Toyooka","country":"Japan"},"AXJ":{"name":"Amakusa Airport","city":"Amakusa","country":"Japan"},"KKX":{"name":"Kikai Airport","city":"Kikai","country":"Japan"},"AGJ":{"name":"Aguni Airport","city":"Aguni","country":"Japan"},"ULZ":{"name":"Donoi Airport","city":"Uliastai","country":"Mongolia"},"UGA":{"name":"Bulgan Airport","city":"Bulgan","country":"Mongolia"},"ULO":{"name":"Ulaangom Airport","city":"Ulaangom","country":"Mongolia"},"LBX":{"name":"Lubang Airport","city":"Lubang","country":"Philippines"},"TJU":{"name":"Kulob Airport","city":"Kulyab","country":"Tajikistan"},"CMJ":{"name":"Chi Mei Airport","city":"Cimei","country":"Taiwan"},"TAZ":{"name":"Daşoguz Airport","city":"Dasoguz","country":"Turkmenistan"},"BWB":{"name":"Barrow Island Airport","city":"Barrow Island","country":"Australia"},"DRB":{"name":"Derby Airport","city":"Derby","country":"Australia"},"WGE":{"name":"Walgett Airport","city":"Walgett","country":"Australia"},"BRT":{"name":"Bathurst Island Airport","city":"Bathurst Island","country":"Australia"},"DKI":{"name":"Dunk Island Airport","city":"Dunk Island","country":"Australia"},"LZR":{"name":"Lizard Island Airport","city":"Lizard Island","country":"Australia"},"HLT":{"name":"Hamilton Airport","city":"Hamilton","country":"Australia"},"HCQ":{"name":"Halls Creek Airport","city":"Halls Creek","country":"Australia"},"FIZ":{"name":"Fitzroy Crossing Airport","city":"Fitzroy Crossing","country":"Australia"},"RVT":{"name":"Ravensthorpe Airport","city":"Ravensthorpe","country":"Australia"},"PVU":{"name":"Provo Municipal Airport","city":"Provo","country":"United States"},"SBS":{"name":"Steamboat Springs Bob Adams Field","city":"Steamboat Springs","country":"United States"},"DTA":{"name":"Delta Municipal Airport","city":"Delta","country":"United States"},"PUC":{"name":"Carbon County Regional/Buck Davis Field","city":"Price","country":"United States"},"LAM":{"name":"Los Alamos Airport","city":"Los Alamos","country":"United States"},"HII":{"name":"Lake Havasu City Airport","city":"Lake Havasu City","country":"United States"},"INW":{"name":"Winslow Lindbergh Regional Airport","city":"Winslow","country":"United States"},"DGL":{"name":"Douglas Municipal Airport","city":"Douglas","country":"United States"},"MZK":{"name":"Marakei Airport","city":"Marakei","country":"Kiribati"},"AEA":{"name":"Abemama Atoll Airport","city":"Abemama","country":"Kiribati"},"AAK":{"name":"Buariki Airport","city":"Buariki","country":"Kiribati"},"KUC":{"name":"Kuria Airport","city":"Kuria","country":"Kiribati"},"AIS":{"name":"Arorae Island Airport","city":"Arorae","country":"Kiribati"},"TMN":{"name":"Tamana Island Airport","city":"Tamana","country":"Kiribati"},"BEZ":{"name":"Beru Airport","city":"Beru Island","country":"Kiribati"},"NIG":{"name":"Nikunau Airport","city":"Nikunau","country":"Kiribati"},"BBG":{"name":"Butaritari Atoll Airport","city":"Butaritari","country":"Kiribati"},"MTK":{"name":"Makin Island Airport","city":"Makin","country":"Kiribati"},"MNK":{"name":"Maiana Airport","city":"Maiana","country":"Kiribati"},"NON":{"name":"Nonouti Airport","city":"Nonouti","country":"Kiribati"},"TSU":{"name":"Tabiteuea South Airport","city":"Tabiteuea","country":"Kiribati"},"WTZ":{"name":"Whitianga Airport","city":"Whitianga","country":"New Zealand"},"KTF":{"name":"Takaka Airport","city":"Takaka","country":"New Zealand"},"AFT":{"name":"Afutara Aerodrome","city":"Afutara","country":"Solomon Islands"},"RNA":{"name":"Ulawa Airport","city":"Ulawa","country":"Solomon Islands"},"CHY":{"name":"Choiseul Bay Airport","city":"Choiseul Bay","country":"Solomon Islands"},"NNB":{"name":"Santa Ana Airport","city":"Santa Ana","country":"Solomon Islands"},"XYA":{"name":"Yandina Airport","city":"Yandina","country":"Solomon Islands"},"BPF":{"name":"Batuna Aerodrome","city":"Batuna","country":"Solomon Islands"},"BOW":{"name":"Bartow Municipal Airport","city":"Bartow","country":"United States"},"FTI":{"name":"Fitiuta Airport","city":"Fiti\\'uta","country":"American Samoa"},"LVK":{"name":"Livermore Municipal Airport","city":"Livermore","country":"United States"},"RMY":{"name":"Mariposa Yosemite Airport","city":"Mariposa","country":"United States"},"GFY":{"name":"Grootfontein Airport","city":"Grootfontein","country":"Namibia"},"NDU":{"name":"Rundu Airport","city":"Rundu","country":"Namibia"},"TRM":{"name":"Jacqueline Cochran Regional Airport","city":"Palm Springs","country":"United States"},"SMO":{"name":"Santa Monica Municipal Airport","city":"Santa Monica","country":"United States"},"UDD":{"name":"Bermuda Dunes Airport","city":"Palm Springs","country":"United States"},"SCF":{"name":"Scottsdale Airport","city":"Scottsdale","country":"United States"},"OLM":{"name":"Olympia Regional Airport","city":"Olympia","country":"United States"},"RIL":{"name":"Garfield County Regional Airport","city":"Rifle","country":"United States"},"SAA":{"name":"Shively Field","city":"SARATOGA","country":"United States"},"PDK":{"name":"DeKalb Peachtree Airport","city":"Atlanta","country":"United States"},"BMG":{"name":"Monroe County Airport","city":"Bloomington","country":"United States"},"SUA":{"name":"Witham Field","city":"Stuart","country":"United States"},"MMU":{"name":"Morristown Municipal Airport","city":"Morristown","country":"United States"},"APC":{"name":"Napa County Airport","city":"Napa","country":"United States"},"SDM":{"name":"Brown Field Municipal Airport","city":"San Diego","country":"United States"},"VNC":{"name":"Venice Municipal Airport","city":"Venice","country":"United States"},"PHK":{"name":"Palm Beach County Glades Airport","city":"Pahokee","country":"United States"},"ECP":{"name":"Northwest Florida Beaches International Airport","city":"Panama City","country":"United States"},"SBD":{"name":"San Bernardino International Airport","city":"San Bernardino","country":"United States"},"VAL":{"name":"Valença Airport","city":"Valenca","country":"Brazil"},"CAU":{"name":"Caruaru Airport","city":"Caruaru","country":"Brazil"},"AWK":{"name":"Wake Island Airfield","city":"Wake island","country":"Wake Island"},"QNV":{"name":"Aeroclube Airport","city":"Nova Iguacu","country":"Brazil"},"SQL":{"name":"San Carlos Airport","city":"San Carlos","country":"United States"},"RWI":{"name":"Rocky Mount Wilson Regional Airport","city":"Rocky Mount","country":"United States"},"SXQ":{"name":"Soldotna Airport","city":"Soldotna","country":"United States"},"SEE":{"name":"Gillespie Field","city":"El Cajon","country":"United States"},"PHA":{"name":"Phan Rang Airport","city":"Phan Rang","country":"Vietnam"},"SQH":{"name":"Na-San Airport","city":"Son-La","country":"Vietnam"},"TKF":{"name":"Truckee Tahoe Airport","city":"Truckee","country":"United States"},"FRJ":{"name":"Fréjus Airport","city":"Frejus","country":"France"},"GEX":{"name":"Geelong Airport","city":"Geelong","country":"Australia"},"LVM":{"name":"Mission Field","city":"Livingston-Montana","country":"United States"},"GMV":{"name":"Monument Valley Airport","city":"Monument Valley","country":"United States"},"JRA":{"name":"West 30th St. Heliport","city":"New York","country":"United States"},"LAL":{"name":"Lakeland Linder International Airport","city":"Lakeland","country":"United States"},"SYH":{"name":"Syangboche Airport","city":"Syangboche","country":"Nepal"},"RBK":{"name":"French Valley Airport","city":"Murrieta-Temecula","country":"United States"},"FNU":{"name":"Oristano-Fenosu Airport","city":"Oristano","country":"Italy"},"MYQ":{"name":"Mysore Airport","city":"Mysore","country":"India"},"MGY":{"name":"Dayton-Wright Brothers Airport","city":"Dayton","country":"United States"},"FDY":{"name":"Findlay Airport","city":"Findley","country":"United States"},"PEA":{"name":"Penneshaw Airport","city":"Penneshaw","country":"Australia"},"EMP":{"name":"Emporia Municipal Airport","city":"Kempten","country":"Germany"},"HYC":{"name":"Wycombe Air Park","city":"Wycombe","country":"United Kingdom"},"BBP":{"name":"Bembridge Airport","city":"Bembridge","country":"United Kingdom"},"SPF":{"name":"Black Hills Airport-Clyde Ice Field","city":"Spearfish-South Dakota","country":"United States"},"QYD":{"name":"Oksywie Military Air Base","city":"Gdynia","country":"Poland"},"OLV":{"name":"Olive Branch Airport","city":"Olive Branch","country":"United States"},"KNA":{"name":"Viña del mar Airport","city":"Vina del Mar","country":"Chile"},"ONQ":{"name":"Zonguldak Airport","city":"Zonguldak","country":"Turkey"},"BJC":{"name":"Rocky Mountain Metropolitan Airport","city":"Broomfield-CO","country":"United States"},"SLE":{"name":"Salem Municipal Airport/McNary Field","city":"Salem","country":"United States"},"UTM":{"name":"Tunica Municipal Airport","city":"Tunica","country":"United States"},"ZKB":{"name":"Kasaba Bay Airport","city":"Kasaba Bay","country":"Zambia"},"LND":{"name":"Hunt Field","city":"Lindau","country":"Germany"},"MWC":{"name":"Lawrence J Timmerman Airport","city":"Milwaukee","country":"United States"},"JVL":{"name":"Southern Wisconsin Regional Airport","city":"Janesville","country":"United States"},"LZU":{"name":"Gwinnett County Briscoe Field","city":"Lawrenceville","country":"United States"},"BWG":{"name":"Bowling Green Warren County Regional Airport","city":"Bowling Green","country":"United States"},"RVS":{"name":"Richard Lloyd Jones Jr Airport","city":"Tulsa","country":"United States"},"NHD":{"name":"Al Minhad Air Base","city":"Minhad AB","country":"United Arab Emirates"},"KGO":{"name":"Kirovograd Airport","city":"Kirovograd","country":"Ukraine"},"DBB":{"name":"El Alamein International Airport","city":"Dabaa City","country":"Egypt"},"BCE":{"name":"Bryce Canyon Airport","city":"Bryce Canyon","country":"United States"},"CKL":{"name":"Chkalovskiy Air Base","city":"Shchyolkovo","country":"Russia"},"TCZ":{"name":"Tengchong Tuofeng Airport","city":"Tengchong","country":"China"},"UKS":{"name":"Belbek Airport","city":"Sevastopol","country":"Ukraine"},"OAZ":{"name":"Camp Bastion Airport","city":"Camp Bastion","country":"Afghanistan"},"JCI":{"name":"New Century Aircenter Airport","city":"Olathe","country":"United States"},"ESN":{"name":"Easton Newnam Field","city":"Easton","country":"United States"},"HMR":{"name":"Stafsberg Airport","city":"Hamar","country":"Norway"},"MYV":{"name":"Yuba County Airport","city":"Yuba City","country":"United States"},"DUC":{"name":"Halliburton Field","city":"Duncan","country":"United States"},"UVA":{"name":"Garner Field","city":"Uvalde","country":"United States"},"LOT":{"name":"Lewis University Airport","city":"Lockport","country":"United States"},"CCR":{"name":"Buchanan Field","city":"Concord","country":"United States"},"OCA":{"name":"Ocean Reef Club Airport","city":"Ocean Reef Club Airport","country":"United States"},"YUS":{"name":"Yushu Batang Airport","city":"Yushu","country":"China"},"HIA":{"name":"Lianshui Airport","city":"Huai An","country":"China"},"YOO":{"name":"Toronto/Oshawa Executive Airport","city":"Oshawa","country":"Canada"},"LHA":{"name":"Lahr Airport","city":"Lahr","country":"Germany"},"NYW":{"name":"Monywar Airport","city":"Monywa","country":"Burma"},"ATO":{"name":"Ohio University Snyder Field","city":"Athens","country":"United States"},"SGH":{"name":"Springfield-Beckley Municipal Airport","city":"Springfield","country":"United States"},"HEX":{"name":"Herrera Airport","city":"Santo Domingo","country":"Dominican Republic"},"CDA":{"name":"Cooinda Airport","city":"Cooinda","country":"Australia"},"JAB":{"name":"Jabiru Airport","city":"Jabiru","country":"Australia"},"HGS":{"name":"Hastings Airport","city":"Freetown","country":"Sierra Leone"},"TOP":{"name":"Philip Billard Municipal Airport","city":"Topeka","country":"United States"},"MQY":{"name":"Smyrna Airport","city":"Smyrna","country":"United States"},"UOS":{"name":"Franklin County Airport","city":"Sewanee","country":"United States"},"NGQ":{"name":"Ngari Gunsa Airport","city":"Shiquanhe","country":"China"},"CSO":{"name":"Cochstedt Airport","city":"Cochstedt","country":"Germany"},"PWK":{"name":"Chicago Executive Airport","city":"Chicago-Wheeling","country":"United States"},"KLS":{"name":"Southwest Washington Regional Airport","city":"Kelso","country":"United States"},"ZTA":{"name":"Tureia Airport","city":"Tureia","country":"French Polynesia"},"PUE":{"name":"Puerto Obaldia Airport","city":"Puerto Obaldia","country":"Panama"},"KHC":{"name":"Kerch Airport","city":"Kerch","country":"Ukraine"},"UKA":{"name":"Ukunda Airstrip","city":"Ukunda","country":"Kenya"},"ILN":{"name":"Wilmington Airpark","city":"Wilmington","country":"United States"},"AVW":{"name":"Marana Regional Airport","city":"Tucson","country":"United States"},"CGZ":{"name":"Casa Grande Municipal Airport","city":"Casa Grande","country":"United States"},"BXK":{"name":"Buckeye Municipal Airport","city":"Buckeye","country":"United States"},"MMI":{"name":"McMinn County Airport","city":"Athens","country":"United States"},"STK":{"name":"Sterling Municipal Airport","city":"Sterling","country":"United States"},"RWL":{"name":"Rawlins Municipal Airport/Harvey Field","city":"Rawlins","country":"United States"},"CDW":{"name":"Essex County Airport","city":"Caldwell","country":"United States"},"AIZ":{"name":"Lee C Fine Memorial Airport","city":"Kaiser Lake Ozark","country":"United States"},"TVI":{"name":"Thomasville Regional Airport","city":"Thomasville","country":"United States"},"HSH":{"name":"Henderson Executive Airport","city":"Henderson","country":"United States"},"GML":{"name":"Gostomel Airport","city":"Kiev","country":"Ukraine"},"TMA":{"name":"Henry Tift Myers Airport","city":"Tifton","country":"United States"},"RDO":{"name":"Radom Airport","city":"RADOM","country":"Poland"},"DVT":{"name":"Phoenix Deer Valley Airport","city":"Phoenix ","country":"United States"},"YRV":{"name":"Revelstoke Airport","city":"Revelstoke","country":"Canada"},"FRG":{"name":"Republic Airport","city":"Farmingdale","country":"United States"},"ZHY":{"name":"Zhongwei Shapotou Airport","city":"Zhongwei","country":"China"},"MCL":{"name":"McKinley National Park Airport","city":"McKinley Park","country":"United States"},"PPC":{"name":"Prospect Creek Airport","city":"Prospect Creek","country":"United States"},"KHW":{"name":"Khwai River Lodge Airport","city":"Khwai River","country":"Botswana"},"TXG":{"name":"Taichung Airport","city":"Taichung","country":"Taiwan"},"HLG":{"name":"Wheeling Ohio County Airport","city":"Wheeling","country":"United States"},"XYE":{"name":"Ye Airport","city":"Ye","country":"Burma"},"DWC":{"name":"Al Maktoum International Airport","city":"Dubai","country":"United Arab Emirates"},"RKP":{"name":"Aransas County Airport","city":"Rockport","country":"United States"},"MVV":{"name":"Megève Airport","city":"Verdun","country":"France"},"MFX":{"name":"Méribel Altiport","city":"Ajaccio","country":"France"},"AEB":{"name":"Baise Youjiang Airport","city":"Baise","country":"China"},"OKF":{"name":"Okaukuejo Airport","city":"Okaukuejo","country":"Namibia"},"OKU":{"name":"Mokuti Lodge Airport","city":"Mokuti Lodge","country":"Namibia"},"KOQ":{"name":"Köthen Airport","city":"Koethen","country":"Germany"},"PSH":{"name":"St. Peter-Ording Airport","city":"Sankt Peter-Ording","country":"Germany"},"TTD":{"name":"Portland Troutdale Airport","city":"Troutdale","country":"United States"},"HIO":{"name":"Portland Hillsboro Airport","city":"Hillsboro","country":"United States"},"KHT":{"name":"Khost Airport","city":"Khost","country":"Afghanistan"},"NMT":{"name":"Namtu Airport","city":"Naypyidaw","country":"Burma"},"BNO":{"name":"Burns Municipal Airport","city":"Burns","country":"United States"},"PRZ":{"name":"Prineville Airport","city":"Prineville","country":"United States"},"RBL":{"name":"Red Bluff Municipal Airport","city":"Red Bluff","country":"United States"},"NOT":{"name":"Marin County Airport - Gnoss Field","city":"Novato","country":"United States"},"LKV":{"name":"Lake County Airport","city":"Lakeview","country":"United States"},"OTK":{"name":"Tillamook Airport","city":"Tillamook","country":"United States"},"ONO":{"name":"Ontario Municipal Airport","city":"Ontario","country":"United States"},"DLS":{"name":"Columbia Gorge Regional the Dalles Municipal Airport","city":"The Dalles","country":"United States"},"GAI":{"name":"Montgomery County Airpark","city":"Gaithersburg","country":"United States"},"OAS":{"name":"Sharana Airstrip","city":"Sharona","country":"Afghanistan"},"YTA":{"name":"Pembroke Airport","city":"Pembroke","country":"Canada"},"TSB":{"name":"Tsumeb Airport","city":"Tsumeb","country":"Namibia"},"YSD":{"name":"Suffield Heliport","city":"Suffield","country":"Canada"},"BNU":{"name":"Blumenau Airport","city":"BLUMENAU","country":"Brazil"},"YCC":{"name":"Cornwall Regional Airport","city":"Cornwall","country":"Canada"},"IZA":{"name":"Zona da Mata Regional Airport","city":"Juiz de Fora","country":"Brazil"},"MVL":{"name":"Morrisville Stowe State Airport","city":"Morrisville","country":"United States"},"RBD":{"name":"Dallas Executive Airport","city":"Dallas","country":"United States"},"BXY":{"name":"Krainiy Airport","city":"Baikonur","country":"Kazakhstan"},"WST":{"name":"Westerly State Airport","city":"Washington County","country":"United States"},"BID":{"name":"Block Island State Airport","city":"Block Island","country":"United States"},"NME":{"name":"Nightmute Airport","city":"Nightmute","country":"United States"},"OOK":{"name":"Toksook Bay Airport","city":"Toksook Bay","country":"United States"},"OBY":{"name":"Ittoqqortoormiit Heliport","city":"Ittoqqortoormiit","country":"Greenland"},"VIN":{"name":"Vinnytsia/Gavyryshivka Airport","city":"Vinnitsa","country":"Ukraine"},"BGE":{"name":"Decatur County Industrial Air Park","city":"Bainbridge","country":"United States"},"ZGS":{"name":"La Romaine Airport","city":"La Romaine","country":"Canada"},"ZKG":{"name":"Kegaska Airport","city":"Kegaska","country":"Canada"},"YBI":{"name":"Black Tickle Airport","city":"Black Tickle","country":"Canada"},"WHP":{"name":"Whiteman Airport","city":"Los Angeles","country":"United States"},"MAE":{"name":"Madera Municipal Airport","city":"Madera","country":"United States"},"YZZ":{"name":"Trail Airport","city":"Trail","country":"Canada"},"YAB":{"name":"Old Arctic Bay Airport","city":"Arctic Bay","country":"Canada"},"GSI":{"name":"Grand-Santi Airport","city":"Grand-Santi","country":"French Guiana"},"MPY":{"name":"Maripasoula Airport","city":"Maripasoula","country":"French Guiana"},"LDX":{"name":"Saint-Laurent-du-Maroni Airport","city":"Saint-Laurent-du-Maroni","country":"French Guiana"},"KJI":{"name":"Kanas Airport","city":"Burqin","country":"China"},"CPB":{"name":"Capurganá Airport","city":"Capurgana","country":"Colombia"},"HMB":{"name":"Sohag International Airport","city":"Sohag","country":"Egypt"},"RVY":{"name":"Presidente General Don Oscar D. Gestido International Airport","city":"Rivera","country":"Uruguay"},"POJ":{"name":"Patos de Minas Airport","city":"Patos de Minas","country":"Brazil"},"JTC":{"name":"Bauru - Arealva Airport","city":"Bauru","country":"Brazil"},"OIA":{"name":"Ourilândia do Norte Airport","city":"Ourilandia do Norte","country":"Brazil"},"RDC":{"name":"Redenção Airport","city":"Redencao","country":"Brazil"},"SXX":{"name":"São Félix do Xingu Airport","city":"Sao Felix do Xingu","country":"Brazil"},"BYO":{"name":"Bonito Airport","city":"Bointo","country":"Brazil"},"SXO":{"name":"São Félix do Araguaia Airport","city":"Sao Felix do Araguaia","country":"Brazil"},"CFC":{"name":"Caçador Airport","city":"Cacador","country":"Brazil"},"CAF":{"name":"Carauari Airport","city":"Carauari","country":"Brazil"},"ERN":{"name":"Eirunepé Airport","city":"Eirunepe","country":"Brazil"},"CCI":{"name":"Concórdia Airport","city":"Concordia","country":"Brazil"},"FBE":{"name":"Francisco Beltrão Airport","city":"Francisco Beltrao","country":"Brazil"},"CFO":{"name":"Confresa Airport","city":"Confresa","country":"Brazil"},"AAF":{"name":"Apalachicola Regional Airport","city":"Apalachicola","country":"United States"},"UMU":{"name":"Umuarama Airport","city":"Umuarama","country":"Brazil"},"DTI":{"name":"Diamantina Airport","city":"Diamantina","country":"Brazil"},"FBA":{"name":"Fonte Boa Airport","city":"Fonte Boa","country":"Brazil"},"OLC":{"name":"Senadora Eunice Micheles Airport","city":"Sao Paulo de Olivenca","country":"Brazil"},"HUW":{"name":"Humaitá Airport","city":"Humaita","country":"Brazil"},"IRZ":{"name":"Tapuruquara Airport","city":"Santa Isabel do Rio Negro","country":"Brazil"},"ORX":{"name":"Oriximiná Airport","city":"Oriximina","country":"Brazil"},"UNA":{"name":"Hotel Transamérica Airport","city":"Una","country":"Brazil"},"TEF":{"name":"Telfer Airport","city":"Telfer","country":"Australia"},"GZP":{"name":"Gazipaşa Airport","city":"Alanya","country":"Turkey"},"OAA":{"name":"Shank Air Base","city":"Shank","country":"Afghanistan"},"FPR":{"name":"St Lucie County International Airport","city":"Fort Pierce","country":"United States"},"PYM":{"name":"Plymouth Municipal Airport","city":"Plymouth","country":"United States"},"NCO":{"name":"Quonset State Airport","city":"North Kingstown","country":"United States"},"OWD":{"name":"Norwood Memorial Airport","city":"Norwood","country":"United States"},"BAF":{"name":"Westfield-Barnes Regional Airport","city":"Westfield","country":"United States"},"MGJ":{"name":"Orange County Airport","city":"Montgomery","country":"United States"},"HAR":{"name":"Capital City Airport","city":"Harrisburg","country":"United States"},"DXR":{"name":"Danbury Municipal Airport","city":"Danbury","country":"United States"},"ASH":{"name":"Boire Field","city":"Nashua","country":"United States"},"LWM":{"name":"Lawrence Municipal Airport","city":"Lawrence","country":"United States"},"OXC":{"name":"Waterbury Oxford Airport","city":"Oxford","country":"United States"},"RMG":{"name":"Richard B Russell Airport","city":"Rome","country":"United States"},"GAD":{"name":"Northeast Alabama Regional Airport","city":"Gadsden","country":"United States"},"WDR":{"name":"Barrow County Airport","city":"Winder","country":"United States"},"DNN":{"name":"Dalton Municipal Airport","city":"Dalton","country":"United States"},"LGC":{"name":"LaGrange Callaway Airport","city":"LaGrange","country":"United States"},"PIM":{"name":"Harris County Airport","city":"Pine Mountain","country":"United States"},"GVL":{"name":"Lee Gilmer Memorial Airport","city":"Gainesville","country":"United States"},"PHD":{"name":"Harry Clever Field","city":"New Philadelpha","country":"United States"},"HHH":{"name":"Hilton Head Airport","city":"Hilton Head Island","country":"United States"},"DNL":{"name":"Daniel Field","city":"Augusta","country":"United States"},"MRN":{"name":"Foothills Regional Airport","city":"Morganton","country":"United States"},"PVL":{"name":"Pike County-Hatcher Field","city":"Pikeville","country":"United States"},"TOC":{"name":"Toccoa Airport - R.G. Letourneau Field","city":"Toccoa","country":"United States"},"PLV":{"name":"Suprunovka Airport","city":"Poltava","country":"Ukraine"},"WUU":{"name":"Wau Airport","city":"Wau","country":"Sudan"},"HUE":{"name":"Humera Airport","city":"Humera","country":"Ethiopia"},"OYL":{"name":"Moyale Airport","city":"Moyale","country":"Kenya"},"OZG":{"name":"Zagora Airport","city":"Zagora","country":"Morocco"},"WYE":{"name":"Yengema Airport","city":"Yengema","country":"Sierra Leone"},"GBK":{"name":"Gbangbatok Airport","city":"Gbangbatok","country":"Sierra Leone"},"THX":{"name":"Turukhansk Airport","city":"Turukhansk","country":"Russia"},"TGP":{"name":"Podkamennaya Tunguska Airport","city":"Bor","country":"Russia"},"AFW":{"name":"Fort Worth Alliance Airport","city":"Fort Worth","country":"United States"},"RMK":{"name":"Renmark Airport","city":"Renmark","country":"Australia"},"LGH":{"name":"Leigh Creek Airport","city":"Leigh Creek","country":"Australia"},"RTS":{"name":"Rottnest Island Airport","city":"Rottnest Island","country":"Australia"},"FOS":{"name":"Forrest Airport","city":"Forrest","country":"Australia"},"KEW":{"name":"Keewaywin Airport","city":"Keewaywin","country":"Canada"},"YSP":{"name":"Marathon Airport","city":"Marathon","country":"Canada"},"YHF":{"name":"Hearst René Fontaine Municipal Airport","city":"Hearst","country":"Canada"},"YHN":{"name":"Hornepayne Municipal Airport","city":"Hornepayne","country":"Canada"},"YKX":{"name":"Kirkland Lake Airport","city":"Kirkland Lake","country":"Canada"},"YMG":{"name":"Manitouwadge Airport","city":"Manitouwadge","country":"Canada"},"YXZ":{"name":"Wawa Airport","city":"Wawa","country":"Canada"},"YEM":{"name":"Manitoulin East Municipal Airport","city":"Manitowaning","country":"Canada"},"LWC":{"name":"Lawrence Municipal Airport","city":"Lawrence","country":"United States"},"PPM":{"name":"Pompano Beach Airpark","city":"Pompano Beach","country":"United States"},"XMC":{"name":"Mallacoota Airport","city":"Mallacoota","country":"Australia"},"ULH":{"name":"Majeed Bin Abdulaziz Airport","city":"Al-Ula","country":"Saudi Arabia"},"YUE":{"name":"Yuendumu Airport","city":"Yuendumu ","country":"Australia"},"LOP":{"name":"Lombok International Airport","city":"Praya","country":"Indonesia"},"ZMH":{"name":"South Cariboo Region / 108 Mile Airport","city":"108 Mile Ranch","country":"Canada"},"HDG":{"name":"Handan Airport","city":"Handan","country":"China"},"LOZ":{"name":"London-Corbin Airport/Magee Field","city":"London","country":"United States"},"FBG":{"name":"Simmons Army Air Field","city":"Fredericksburg","country":"United States"},"WMI":{"name":"Modlin Airport","city":"Warsaw","country":"Poland"},"JXA":{"name":"Jixi Xingkaihu Airport","city":"Jixi","country":"China"},"JDG":{"name":"Jeongseok Airport","city":"Seogwipo","country":"South Korea"},"YGM":{"name":"Gimli Industrial Park Airport","city":"Gimli","country":"Canada"},"EYK":{"name":"Beloyarskiy Airport","city":"Beloyarsky","country":"Russia"},"RAC":{"name":"John H Batten Airport","city":"Racine","country":"United States"},"RZP":{"name":"Cesar Lim Rodriguez Airport","city":"Taytay","country":"Philippines"},"RKZ":{"name":"Shigatse Air Base","city":"Shigatse","country":"China"},"TIW":{"name":"Tacoma Narrows Airport","city":"Tacoma","country":"United States"},"GUF":{"name":"Jack Edwards Airport","city":"Gulf Shores","country":"United States"},"IBB":{"name":"General Villamil Airport","city":"Isabela","country":"Ecuador"},"HMJ":{"name":"Khmelnytskyi Airport","city":"Khmeinitskiy","country":"Ukraine"},"HIW":{"name":"Hiroshimanishi Airport","city":"Hiroshima","country":"Japan"},"KYI":{"name":"Yalata Mission Airport","city":"Yalata","country":"Australia"},"HZL":{"name":"Hazleton Municipal Airport","city":"Hazleton","country":"United States"},"CBE":{"name":"Greater Cumberland Regional Airport","city":"Cumberland","country":"United States"},"WYN":{"name":"Wyndham Airport","city":"Wyndham","country":"Australia"},"YBO":{"name":"Bob Quinn Lake Airport","city":"Bob Quinn Lake","country":"Canada"},"KLF":{"name":"Grabtsevo Airport","city":"Kaluga","country":"Russia"},"LNR":{"name":"Tri-County Regional Airport","city":"Lone Rock","country":"United States"},"JOT":{"name":"Joliet Regional Airport","city":"Joliet","country":"United States"},"VYS":{"name":"Illinois Valley Regional Airport-Walter A Duncan Field","city":"Peru","country":"United States"},"JXN":{"name":"Jackson County Reynolds Field","city":"Jackson","country":"United States"},"BBX":{"name":"Wings Field","city":"Philadelphia","country":"United States"},"OBE":{"name":"Okeechobee County Airport","city":"Okeechobee","country":"United States"},"SEF":{"name":"Sebring Regional Airport","city":"Sebring","country":"United States"},"AVO":{"name":"Avon Park Executive Airport","city":"Avon Park","country":"United States"},"GIF":{"name":"Winter Haven Regional Airport - Gilbert Field","city":"Winter Haven","country":"United States"},"ZPH":{"name":"Zephyrhills Municipal Airport","city":"Zephyrhills","country":"United States"},"OCF":{"name":"Ocala International Airport - Jim Taylor Field","city":"Ocala","country":"United States"},"AIK":{"name":"Aiken Regional Airport","city":"Aiken","country":"United States"},"CDN":{"name":"Woodward Field","city":"Camden","country":"United States"},"LBT":{"name":"Lumberton Regional Airport","city":"Lumberton","country":"United States"},"SOP":{"name":"Moore County Airport","city":"Pinehurst-Southern Pines","country":"United States"},"SVH":{"name":"Statesville Regional Airport","city":"Statesville","country":"United States"},"LHV":{"name":"William T. Piper Memorial Airport","city":"Lock Haven","country":"United States"},"BKL":{"name":"Burke Lakefront Airport","city":"Cleveland","country":"United States"},"DKK":{"name":"Chautauqua County-Dunkirk Airport","city":"Dunkirk","country":"United States"},"LLY":{"name":"South Jersey Regional Airport","city":"Mount Holly","country":"United States"},"LDJ":{"name":"Linden Airport","city":"Linden","country":"United States"},"ANQ":{"name":"Tri State Steuben County Airport","city":"Angola","country":"United States"},"CLW":{"name":"Clearwater Air Park","city":"Clearwater","country":"United States"},"CGX":{"name":"Chicago Meigs Airport","city":"Chicago","country":"United States"},"CRE":{"name":"Grand Strand Airport","city":"North Myrtle Beach","country":"United States"},"BXO":{"name":"Buochs Airport","city":"Buochs","country":"Switzerland"},"WBW":{"name":"Wilkes Barre Wyoming Valley Airport","city":"Wilkes-Barre","country":"United States"},"LNN":{"name":"Willoughby Lost Nation Municipal Airport","city":"Willoughby","country":"United States"},"UMD":{"name":"Uummannaq Heliport","city":"Uummannaq","country":"Greenland"},"RLK":{"name":"Bayannur Tianjitai Airport","city":"Bayannur","country":"China"},"FFT":{"name":"Capital City Airport","city":"Frankfort","country":"United States"},"LEW":{"name":"Auburn Lewiston Municipal Airport","city":"Lewiston","country":"United States"},"MRK":{"name":"Marco Island Executive Airport","city":"Marco Island Airport","country":"United States"},"DRE":{"name":"Drummond Island Airport","city":"Drummond Island","country":"United States"},"GDW":{"name":"Gladwin Zettel Memorial Airport","city":"Gladwin","country":"United States"},"MFI":{"name":"Marshfield Municipal Airport","city":"Marshfield","country":"United States"},"ISW":{"name":"Alexander Field South Wood County Airport","city":"Wisconsin Rapids","country":"United States"},"CWI":{"name":"Clinton Municipal Airport","city":"Clinton","country":"United States"},"BVY":{"name":"Beverly Municipal Airport","city":"Beverly","country":"United States"},"OSF":{"name":"Ostafyevo International Airport","city":"Moscow","country":"Russia"},"YRQ":{"name":"Trois-Rivières Airport","city":"Trois Rivieres","country":"Canada"},"POF":{"name":"Poplar Bluff Municipal Airport","city":"Poplar Bluff","country":"United States"},"EOK":{"name":"Keokuk Municipal Airport","city":"Keokuk","country":"United States"},"PSL":{"name":"Perth/Scone Airport","city":"Perth","country":"United Kingdom"},"STP":{"name":"St Paul Downtown Holman Field","city":"St. Paul","country":"United States"},"SOO":{"name":"Söderhamn Airport","city":"Soderhamn","country":"Sweden"},"VNA":{"name":"Saravane Airport","city":"Saravane","country":"Laos"},"DKS":{"name":"Dikson Airport","city":"Dikson","country":"Russia"},"BYT":{"name":"Bantry Aerodrome","city":"Bantry","country":"Ireland"},"ADY":{"name":"Alldays Airport","city":"Alldays","country":"South Africa"},"HAO":{"name":"Butler Co Regional Airport - Hogan Field","city":"Hamilton","country":"United States"},"GAS":{"name":"Garissa Airport","city":"Garissa","country":"Kenya"},"HOA":{"name":"Hola Airport","city":"Hola","country":"Kenya"},"KEY":{"name":"Kericho Airport","city":"Kericho","country":"Kenya"},"ILU":{"name":"Kilaguni Airport","city":"Kilaguni","country":"Kenya"},"ATJ":{"name":"Antsirabe Airport","city":"Antsirabe","country":"Madagascar"},"OVA":{"name":"Bekily Airport","city":"Bekily","country":"Madagascar"},"UTS":{"name":"Ust-Tsylma Airport","city":"Ust-Tsylma","country":"Russia"},"RGK":{"name":"Gorno-Altaysk Airport","city":"Gorno-Altaysk","country":"Russia"},"FLD":{"name":"Fond du Lac County Airport","city":"Fond du Lac","country":"United States"},"STE":{"name":"Stevens Point Municipal Airport","city":"Stevens Point","country":"United States"},"MQJ":{"name":"Moma Airport","city":"Honuu","country":"Russia"},"PEF":{"name":"Peenemünde Airport","city":"Peenemunde","country":"Germany"},"CJN":{"name":"Nusawiru Airport","city":"Nusawiru","country":"Indonesia"},"GQQ":{"name":"Galion Municipal Airport","city":"Galion","country":"United States"},"TPN":{"name":"Tiputini Airport","city":"Tiputini","country":"Ecuador"},"PTZ":{"name":"Rio Amazonas Airport","city":"Pastaza","country":"Ecuador"},"CKV":{"name":"Clarksville–Montgomery County Regional Airport","city":"Clarksville","country":"United States"},"LPC":{"name":"Lompoc Airport","city":"Lompoc","country":"United States"},"CTH":{"name":"Chester County G O Carlson Airport","city":"Coatesville","country":"United States"},"BST":{"name":"Bost Airport","city":"Lashkar Gah","country":"Afghanistan"},"LLK":{"name":"Lankaran International Airport","city":"Lankaran","country":"Azerbaijan"},"GBB":{"name":"Gabala International Airport","city":"Qabala","country":"Azerbaijan"},"ZTU":{"name":"Zaqatala International Airport","city":"Zaqatala","country":"Azerbaijan"},"LKP":{"name":"Lake Placid Airport","city":"Lake Placid","country":"United States"},"KDY":{"name":"Typliy Klyuch Airport","city":"Khandyga","country":"Russia"},"GYG":{"name":"Magan Airport","city":"Yakutsk","country":"Russia"},"JIQ":{"name":"Qianjiang Wulingshan Airport","city":"Qianjiang","country":"China"},"AOH":{"name":"Lima Allen County Airport","city":"Lima","country":"United States"},"DSO":{"name":"Sondok Airport","city":"Hamhung","country":"North Korea"},"SSI":{"name":"Malcolm McKinnon Airport","city":"Brunswick","country":"United States"},"BFP":{"name":"Beaver County Airport","city":"Beaver Falls","country":"United States"},"GGE":{"name":"Georgetown County Airport","city":"Georgetown","country":"United States"},"HDI":{"name":"Hardwick Field","city":"Cleveland","country":"United States"},"RNT":{"name":"Renton Municipal Airport","city":"Renton","country":"United States"},"POC":{"name":"Brackett Field","city":"La Verne","country":"United States"},"CTY":{"name":"Cross City Airport","city":"Cross City","country":"United States"},"CEU":{"name":"Oconee County Regional Airport","city":"Clemson","country":"United States"},"BEC":{"name":"Beech Factory Airport","city":"Wichita","country":"United States"},"QFO":{"name":"Duxford Aerodrome","city":"Duxford","country":"United Kingdom"},"SNY":{"name":"Sidney Municipal-Lloyd W Carr Field","city":"Sidney","country":"United States"},"GKL":{"name":"Great Keppel Is Airport","city":"Great Keppel Island","country":"Australia"},"RPB":{"name":"Roper Bar Airport","city":"Roper Bar","country":"Australia"},"IFL":{"name":"Innisfail Airport","city":"Innisfail","country":"Australia"},"JRF":{"name":"Kalaeloa Airport","city":"Kapolei","country":"United States"},"BIN":{"name":"Bamiyan Airport","city":"Bamyan","country":"Afghanistan"},"NBS":{"name":"Changbaishan Airport","city":"Baishan","country":"China"},"RGO":{"name":"Orang Airport","city":"Chongjin","country":"North Korea"},"MOO":{"name":"Moomba Airport","city":"Moomba","country":"Australia"},"LUZ":{"name":"Lublin Airport","city":"Lublin","country":"Poland"},"ECA":{"name":"Iosco County Airport","city":"East Tawas","country":"United States"},"VAM":{"name":"Villa Airport","city":"Maamigili","country":"Maldives"},"LLF":{"name":"Lingling Airport","city":"Yongzhou","country":"China"},"LSZ":{"name":"Lošinj Island Airport","city":"Mali Losinj","country":"Croatia"},"ONS":{"name":"Onslow Airport","city":"Onslow","country":"Australia"},"TDR":{"name":"Theodore Airport","city":"Theodore","country":"Australia"},"WBU":{"name":"Boulder Municipal Airport","city":"Boulder","country":"United States"},"BBJ":{"name":"Bitburg Airport","city":"Birburg","country":"Germany"},"PAO":{"name":"Palo Alto Airport of Santa Clara County","city":"Palo Alto","country":"United States"},"USR":{"name":"Ust-Nera Airport","city":"Ust-Nera","country":"Russia"},"MSC":{"name":"Falcon Field","city":"Mesa","country":"United States"},"YTY":{"name":"Yangzhou Taizhou Airport","city":"Yangzhou","country":"China"},"PTK":{"name":"Oakland County International Airport","city":"Pontiac","country":"United States"},"KSI":{"name":"Kissidougou Airport","city":"Kissidougou","country":"Guinea"},"EEN":{"name":"Dillant Hopkins Airport","city":"Keene","country":"United States"},"THQ":{"name":"Tianshui Maijishan Airport","city":"Tianshui","country":"China"},"VRO":{"name":"Kawama Airport","city":"Kawama","country":"Cuba"},"GKK":{"name":"Kooddoo Airport","city":"Kooddoo","country":"Maldives"},"RCS":{"name":"Rochester Airport","city":"Rochester","country":"United Kingdom"},"RHD":{"name":"Termas de Río Hondo international Airport","city":"Rio Hondo","country":"Argentina"},"KMP":{"name":"Keetmanshoop Airport","city":"Keetmanshoop","country":"Namibia"},"KGT":{"name":"Kangding Airport","city":"Kangding","country":"China"},"VUS":{"name":"Velikiy Ustyug Airport","city":"Veliky Ustyug","country":"Russia"},"IOW":{"name":"Iowa City Municipal Airport","city":"Iowa City","country":"United States"},"TLQ":{"name":"Turpan Jiaohe Airport","city":"Turpan","country":"China"},"ANP":{"name":"Lee Airport","city":"Annapolis","country":"United States"},"FXO":{"name":"Cuamba Airport","city":"Cuamba","country":"Mozambique"},"ODO":{"name":"Bodaybo Airport","city":"Bodaibo","country":"Russia"},"ZTR":{"name":"Zhytomyr Airport","city":"Zhytomyr","country":"Ukraine"},"HRI":{"name":"Mattala Rajapaksa International Airport","city":"Mattala","country":"Sri Lanka"},"PEQ":{"name":"Pecos Municipal Airport","city":"Pecos","country":"United States"},"HBG":{"name":"Hattiesburg Bobby L Chain Municipal Airport","city":"Hattiesburg","country":"United States"},"QCJ":{"name":"Botucatu - Tancredo de Almeida Neves Airport","city":"Botucatu","country":"Brazil"},"QSC":{"name":"Mário Pereira Lopes–São Carlos Airport","city":"Sao Carlos","country":"Brazil"},"YKN":{"name":"Chan Gurney Municipal Airport","city":"Yankton","country":"United States"},"XSB":{"name":"Sir Bani Yas Airport","city":"Sir Bani Yas Island","country":"United Arab Emirates"},"ZBM":{"name":"Bromont (Roland Desourdy) Airport","city":"Bromont","country":"Canada"},"KTI":{"name":"Kratie Airport","city":"Kratie","country":"Cambodia"},"GYU":{"name":"Guyuan Liupanshan Airport","city":"Guyuan","country":"China"},"CNI":{"name":"Changhai Airport","city":"Changhai","country":"China"},"KRH":{"name":"Redhill Aerodrome","city":"Redhill","country":"United Kingdom"},"JGD":{"name":"Jiagedaqi Airport","city":"Jiagedaqi District","country":"China"},"CCL":{"name":"Chinchilla Airport","city":"Chinchilla","country":"Australia"},"HWD":{"name":"Hayward Executive Airport","city":"Hayward","country":"United States"},"MZP":{"name":"Motueka Airport","city":"Motueka","country":"New Zealand"},"JHQ":{"name":"Shute Harbour Airport","city":"Shute Harbour","country":"Australia"},"ARB":{"name":"Ann Arbor Municipal Airport","city":"Ann Arbor","country":"United States"},"SHT":{"name":"Shepparton Airport","city":"Shepparton","country":"Australia"},"TEM":{"name":"Temora Airport","city":"Temora","country":"Australia"},"GAH":{"name":"Gayndah Airport","city":"Gayndah","country":"Australia"},"WIO":{"name":"Wilcannia Airport","city":"Wilcannia","country":"Australia"},"BFJ":{"name":"Bijie Feixiong Airport","city":"Bijie","country":"China"},"ULK":{"name":"Lensk Airport","city":"Lensk","country":"Russia"},"KVR":{"name":"Kavalerovo Airport","city":"Kavalerovo","country":"Russia"},"IGD":{"name":"Iğdır Airport","city":"Igdir","country":"Turkey"},"GNY":{"name":"Şanlıurfa GAP Airport","city":"Sanliurfa","country":"Turkey"},"KZR":{"name":"Zafer Airport","city":"Kutahya","country":"Turkey"},"VLU":{"name":"Velikiye Luki Airport","city":"Velikiye Luki","country":"Russia"},"BEO":{"name":"Lake Macquarie Airport","city":"Lake Macquarie","country":"Australia"},"BMP":{"name":"Brampton Island Airport","city":"Brampton Island","country":"Australia"},"NGZ":{"name":"Alameda Naval Air Station","city":"Alameda","country":"United States"},"YCN":{"name":"Cochrane Airport","city":"Cochrane","country":"Canada"},"BJP":{"name":"Estadual Arthur Siqueira Airport","city":"Braganca Paulista","country":"Brazil"},"BQB":{"name":"Busselton Regional Airport","city":"Brusselton","country":"Australia"},"SEK":{"name":"Srednekolymsk Airport","city":"Srednekolymsk","country":"Russia"},"IVR":{"name":"Inverell Airport","city":"Inverell","country":"Australia"},"GLI":{"name":"Glen Innes Airport","city":"Glen Innes","country":"Australia"},"IMM":{"name":"Immokalee Regional Airport","city":"Immokalee ","country":"United States"},"TQQ":{"name":"Maranggo Airport","city":"Sulawesi Tenggara","country":"Indonesia"},"YIC":{"name":"Yichun Mingyueshan Airport","city":"Yichun","country":"China"},"PTB":{"name":"Dinwiddie County Airport","city":"Petersburg","country":"United States"},"SBM":{"name":"Sheboygan County Memorial Airport","city":"Sheboygan","country":"United States"},"KFE":{"name":"Fortescue - Dave Forrest Aerodrome","city":"Cloudbreak","country":"Australia"},"BJU":{"name":"Bajura Airport","city":"Bajura","country":"Nepal"},"MZJ":{"name":"Pinal Airpark","city":"Marana","country":"United States"},"SAD":{"name":"Safford Regional Airport","city":"Safford","country":"United States"},"SLJ":{"name":"Solomon Airport","city":"Solomon","country":"Australia"},"KJP":{"name":"Kerama Airport","city":"Kerama","country":"Japan"},"EKB":{"name":"Ekibastuz Airport","city":"Ekibastuz","country":"Kazakhstan"},"SIK":{"name":"Sikeston Memorial Municipal Airport","city":"Sikeston","country":"United States"},"TTI":{"name":"Tetiaroa Airport","city":"Tetiaroa","country":"French Polynesia"},"GFL":{"name":"Floyd Bennett Memorial Airport","city":"Queensbury","country":"United States"},"MTN":{"name":"Martin State Airport","city":"Baltimore","country":"United States"},"FRY":{"name":"Eastern Slopes Regional Airport","city":"Fryeburg","country":"United States"},"NEW":{"name":"Lakefront Airport","city":"New Orleans","country":"United States"},"COE":{"name":"Coeur D'Alene - Pappy Boyington Field","city":"Coeur d'Alene","country":"United States"},"BMT":{"name":"Beaumont Municipal Airport","city":"Beaumont","country":"United States"},"DNV":{"name":"Vermilion Regional Airport","city":"Danville","country":"United States"},"COJ":{"name":"Coonabarabran Airport","city":"Coonabarabran","country":"Australia"},"TIX":{"name":"Space Coast Regional Airport","city":"Titusville","country":"United States"},"BZH":{"name":"Bumi Airport","city":"Bumi Hills","country":"Zimbabwe"},"UAR":{"name":"Bouarfa Airport","city":"Bouarfa","country":"Morocco"},"NYE":{"name":"Nyeri Airport","city":"NYERI","country":"Kenya"},"AAP":{"name":"Andrau Airpark","city":"Houston","country":"United States"},"FCM":{"name":"Flying Cloud Airport","city":"Eden Prairie","country":"United States"},"LIX":{"name":"Likoma Island Airport","city":"Likoma Island","country":"Malawi"},"OJC":{"name":"Johnson County Executive Airport","city":"Olathe","country":"United States"},"GIU":{"name":"Sigiriya Air Force Base","city":"Sigiriya","country":"Sri Lanka"},"EUM":{"name":"Neumünster Airport","city":"Neumuenster","country":"Germany"},"TKT":{"name":"Tak Airport","city":"Tak","country":"Thailand"},"YLK":{"name":"Barrie-Orillia (Lake Simcoe Regional Airport)","city":"Barrie-Orillia","country":"Canada"},"YCM":{"name":"Niagara District Airport","city":"Saint Catherines","country":"Canada"},"YPD":{"name":"Parry Sound Area Municipal Airport","city":"Parry Sound","country":"Canada"},"MNZ":{"name":"Manassas Regional Airport/Harry P. Davis Field","city":"Manassas","country":"United States"},"LJN":{"name":"Texas Gulf Coast Regional Airport","city":"Angleton","country":"United States"},"BGG":{"name":"Bingöl Çeltiksuyu Airport","city":"Bingol","country":"Turkey"},"KFS":{"name":"Kastamonu Airport","city":"Kastamonu","country":"Turkey"},"LLV":{"name":"Lüliang Airport","city":"Lvliang","country":"China"},"DCY":{"name":"Daocheng Yading Airport","city":"Daocheng","country":"China"},"GXH":{"name":"Gannan Xiahe Airport","city":"Xiahe city","country":"China"},"CIY":{"name":"Comiso Airport","city":"Comiso","country":"Italy"},"KVM":{"name":"Markovo Airport","city":"Markovo","country":"Russia"},"ZKP":{"name":"Zyryanka Airport","city":"Zyryanka","country":"Russia"},"UMS":{"name":"Ust-Maya Airport","city":"Ust-Maya","country":"Russia"},"ADH":{"name":"Aldan Airport","city":"Aldan","country":"Russia"},"OLZ":{"name":"Olyokminsk Airport","city":"Olekminsk","country":"Russia"},"NLT":{"name":"Xinyuan Nalati Airport","city":"Xinyuan","country":"China"},"PTA":{"name":"Port Alsworth Airport","city":"Port alsworth","country":"United States"},"BOR":{"name":"Fontaine Airport","city":"Belfort","country":"France"},"OBC":{"name":"Obock Airport","city":"Obock","country":"Djibouti"},"TDJ":{"name":"Tadjoura Airport","city":"Tadjoura","country":"Djibouti"},"AQB":{"name":"Santa Cruz del Quiche Airport","city":"Santa Cruz des Quiche","country":"Guatemala"},"NOR":{"name":"Norðfjörður Airport","city":"Nordfjordur","country":"Iceland"},"BTZ":{"name":"Bursa Airport","city":"Bursa","country":"Turkey"},"WAR":{"name":"Waris Airport","city":"Waris-Papua Island","country":"Indonesia"},"EWK":{"name":"Newton City-County Airport","city":"Newton","country":"United States"},"BSJ":{"name":"Bairnsdale Airport","city":"Bairnsdale","country":"Australia"},"TZR":{"name":"Taszár Air Base","city":"Columbus","country":"United States"},"FBR":{"name":"Fort Bridger Airport","city":"Fort Bridger","country":"United States"},"CLS":{"name":"Chehalis Centralia Airport","city":"Chehalis","country":"United States"},"EVW":{"name":"Evanston-Uinta County Airport-Burns Field","city":"Evanston","country":"United States"},"EUF":{"name":"Weedon Field","city":"Eufala","country":"United States"},"MEO":{"name":"Dare County Regional Airport","city":"Manteo","country":"United States"},"AUO":{"name":"Auburn University Regional Airport","city":"Auburn","country":"United States"},"DBN":{"name":"W H 'Bud' Barron Airport","city":"Dublin","country":"United States"},"PUK":{"name":"Pukarua Airport","city":"Pukarua","country":"French Polynesia"},"CVO":{"name":"Corvallis Municipal Airport","city":"Corvallis","country":"United States"},"PXH":{"name":"Prominent Hill Airport","city":"Prominent Hill","country":"Australia"},"CWT":{"name":"Cowra Airport","city":"Chatsworth","country":"Australia"},"OGD":{"name":"Ogden Hinckley Airport","city":"Ogden","country":"United States"},"AKO":{"name":"Colorado Plains Regional Airport","city":"Akron","country":"United States"},"SHN":{"name":"Sanderson Field","city":"Shelton","country":"United States"},"WNA":{"name":"Napakiak Airport","city":"Napakiak","country":"United States"},"PKA":{"name":"Napaskiak Airport","city":"Napaskiak","country":"United States"},"YBW":{"name":"Bedwell Harbour Seaplane Base","city":"Bedwell Harbour","country":"Canada"},"WSO":{"name":"Washabo Airport","city":"Washabo","country":"Suriname"},"WKR":{"name":"Abaco I Walker C Airport","city":"Walker's Cay","country":"Bahamas"},"GFO":{"name":"Bartica A Airport","city":"Bartica","country":"Guyana"},"DYL":{"name":"Doylestown Airport","city":"Doylestown","country":"United States"},"TGI":{"name":"Tingo Maria Airport","city":"Tingo Maria","country":"Peru"},"TJL":{"name":"Plínio Alarcom Airport","city":"Tres Lagoas","country":"Brazil"},"YZY":{"name":"Zhangye Ganzhou Airport","city":"Zhangye","country":"China"},"OAL":{"name":"Cacoal Airport","city":"Cacoal","country":"Brazil"},"OCW":{"name":"Warren Field","city":"Washington","country":"United States"},"MHC":{"name":"Mocopulli Airport","city":"Castro","country":"Chile"},"SWO":{"name":"Stillwater Regional Airport","city":"Stillwater","country":"United States"},"OKM":{"name":"Okmulgee Regional Airport","city":"Okmulgee","country":"United States"},"CUH":{"name":"Cushing Municipal Airport","city":"Cushing","country":"United States"},"CSM":{"name":"Clinton Sherman Airport","city":"Clinton","country":"United States"},"WLD":{"name":"Strother Field","city":"Winfield","country":"United States"},"PWA":{"name":"Wiley Post Airport","city":"Oklahoma City","country":"United States"},"DTN":{"name":"Shreveport Downtown Airport","city":"Shreveport","country":"United States"},"SEP":{"name":"Stephenville Clark Regional Airport","city":"Stephenville","country":"United States"},"ADT":{"name":"Ada Regional Airport","city":"Ada","country":"United States"},"IRB":{"name":"Iraan Municipal Airport","city":"Iraan","country":"United States"},"YEL":{"name":"Elliot Lake Municipal Airport","city":"ELLIOT LAKE","country":"Canada"},"IKB":{"name":"Wilkes County Airport","city":"North Wilkesboro","country":"United States"},"DAN":{"name":"Danville Regional Airport","city":"Danville","country":"United States"},"ERG":{"name":"Yerbogachen Airport","city":"Yerbogachen","country":"Russia"},"HCW":{"name":"Cheraw Municipal Airport/Lynch Bellinger Field","city":"Cheraw","country":"United States"},"BEM":{"name":"Beni Mellal Airport","city":"Beni Mellal","country":"Morocco"},"NKT":{"name":"Şırnak Şerafettin Elçi Airport","city":"Cizre","country":"Turkey"},"SUY":{"name":"Suntar Airport","city":"Suntar","country":"Russia"},"OUZ":{"name":"Tazadit Airport","city":"Zouerat","country":"Mauritania"},"ABB":{"name":"Asaba International Airport","city":"Asaba","country":"Nigeria"},"QUO":{"name":"Akwa Ibom International Airport","city":"Uyo","country":"Nigeria"},"KAA":{"name":"Kasama Airport","city":"Kasama","country":"Zambia"},"SGX":{"name":"Songea Airport","city":"Songea","country":"Tanzania"},"JUH":{"name":"Jiuhuashan Airport","city":"Chizhou","country":"China"},"AOG":{"name":"Anshan Air Base","city":"Anshan","country":"China"},"DQA":{"name":"Saertu Airport","city":"Daqing","country":"China"},"ZYI":{"name":"Zunyi Xinzhou Airport","city":"Zunyi","country":"China"},"LDS":{"name":"Lindu Airport","city":"Yinchun","country":"China"},"AVA":{"name":"Anshun Huangguoshu Airport","city":"Anshun","country":"China"},"KSS":{"name":"Sikasso Airport","city":"Sikasso","country":"Mali"},"WTB":{"name":"Toowoomba Wellcamp Airport","city":"Toowoomba","country":"Australia"},"TNH":{"name":"Tonghua Sanyuanpu Airport","city":"Tonghua","country":"China"},"SZV":{"name":"Suzhou Guangfu Airport","city":"Suzhou","country":"China"},"LII":{"name":"Mulia Airport","city":"Mulia","country":"Indonesia"},"NTI":{"name":"Stenkol Airport","city":"Bintuni","country":"Indonesia"},"WSR":{"name":"Wasior Airport","city":"Wasior","country":"Indonesia"},"DTB":{"name":"Silangit Airport","city":"Siborong-Borong","country":"Indonesia"},"MEQ":{"name":"Seunagan Airport","city":"Nagan Raya","country":"Indonesia"},"BUW":{"name":"Betoambari Airport","city":"Bau-Bau","country":"Indonesia"},"KAZ":{"name":"Kao Airport","city":"Kao","country":"Indonesia"},"MNA":{"name":"Melangguane Airport","city":"Melonguane","country":"Indonesia"},"SGQ":{"name":"Sanggata/Sangkimah Airport","city":"Sanggata","country":"Indonesia"},"BUU":{"name":"Muara Bungo Airport","city":"Muara Bungo","country":"Indonesia"},"ILA":{"name":"Illaga Airport","city":"Illaga","country":"Indonesia"},"OKL":{"name":"Oksibil Airport","city":"Oksibil","country":"Indonesia"},"KOX":{"name":"Kokonau Airport","city":"Kokonau","country":"Indonesia"},"CMQ":{"name":"Clermont Airport","city":"Clermont","country":"Australia"},"WMB":{"name":"Warrnambool Airport","city":"Warrnambool","country":"Australia"},"RCM":{"name":"Richmond Airport","city":"Richmond","country":"Australia"},"DCN":{"name":"RAAF Base Curtin","city":"Derby","country":"Australia"},"KNO":{"name":"Kualanamu International Airport","city":"Medan","country":"Indonesia"},"AMN":{"name":"Gratiot Community Airport","city":"Kamloops","country":"Canada"},"HMY":{"name":"Seosan Air Base","city":"Seosan","country":"South Korea"},"EMT":{"name":"San Gabriel Valley Airport","city":"El Monte","country":"United States"},"FAH":{"name":"Farah Airport","city":"Farah","country":"Afghanistan"},"IXT":{"name":"Pasighat Airport","city":"Pasighat","country":"India"},"KRQ":{"name":"Kramatorsk Airport","city":"Kramatorsk","country":"Ukraine"},"QKX":{"name":"Kautokeino Air Base","city":"Kautokeino","country":"Norway"},"SSF":{"name":"Stinson Municipal Airport","city":"Stinson","country":"United States"},"JAS":{"name":"Jasper County Airport-Bell Field","city":"Jasper","country":"United States"},"MRF":{"name":"Marfa Municipal Airport","city":"Marfa","country":"United States"},"ALE":{"name":"Alpine Casparis Municipal Airport","city":"Alpine","country":"United States"},"BQE":{"name":"Bubaque Airport","city":"Bubaque","country":"Guinea-Bissau"},"CZA":{"name":"Chichen Itza International Airport","city":"Chichen Itza","country":"Mexico"},"BUY":{"name":"Bunbury Airport","city":"Bunbury","country":"Australia"},"CCB":{"name":"Cable Airport","city":"Upland","country":"United States"},"EKI":{"name":"Elkhart Municipal Airport","city":"Elkhart","country":"United States"},"CUB":{"name":"Jim Hamilton L.B. Owens Airport","city":"Columbia","country":"United States"},"GDC":{"name":"Donaldson Field Airport","city":"Greenville","country":"United States"},"HVS":{"name":"Hartsville Regional Airport","city":"Hartsville","country":"United States"},"SZT":{"name":"San Cristobal de las Casas Airport","city":"San Cristobal de las Casas","country":"Mexico"},"DU9":{"name":"Dunnville Airport","city":"Dunnville","country":"Canada"},"RIH":{"name":"Scarlett Martinez International Airport","city":"Rio Hato","country":"Panama"},"LEE":{"name":"Leesburg International Airport","city":"Leesburg","country":"United States"},"PPY":{"name":"Pouso Alegre Airport","city":"Pouso Alegre","country":"Brazil"},"DIQ":{"name":"Brigadeiro Cabral Airport","city":"Divinopolis","country":"Brazil"},"EIK":{"name":"Yeysk Airport","city":"Eysk","country":"Russia"},"ERD":{"name":"Berdyansk Airport","city":"Berdyansk","country":"Ukraine"},"BWX":{"name":"Blimbingsari Airport","city":"Banyuwangi","country":"Indonesia"},"ERL":{"name":"Erenhot Saiwusu International Airport","city":"Erenhot","country":"China"},"CNO":{"name":"Chino Airport","city":"Chino","country":"United States"},"HTR":{"name":"Hateruma Airport","city":"Taketomi","country":"Japan"},"BWW":{"name":"Las Brujas Airport","city":"Cayo Santa Maria","country":"Cuba"},"PRB":{"name":"Paso Robles Municipal Airport","city":"Paso Robles","country":"United States"},"PKX":{"name":"Beijing Daxing International Airport","city":"Beijing","country":"China"},"HAF":{"name":"Half Moon Bay Airport","city":"Half Moon Bay","country":"United States"},"HCJ":{"name":"Hechi Jinchengjiang Airport","city":"Hechi","country":"China"},"WJF":{"name":"General WM J Fox Airfield","city":"Lancaster","country":"United States"},"CJF":{"name":"Coondewanna Airport","city":"Coondewanna","country":"Australia"},"GUZ":{"name":"Guarapari Airport","city":"Guarapari","country":"Brazil"},"UBT":{"name":"Ubatuba Airport","city":"Ubatuba","country":"Brazil"},"BOX":{"name":"Borroloola Airport","city":"Borroloola","country":"Australia"},"QUG":{"name":"Chichester/Goodwood Airport","city":"Goodwood","country":"United Kingdom"},"TNW":{"name":"Jumandy Airport","city":"Tena","country":"Ecuador"},"FYJ":{"name":"Dongji Aiport","city":"Fuyuan","country":"China"},"PZL":{"name":"Zulu Inyala Airport","city":"Phinda","country":"South Africa"},"LPF":{"name":"Liupanshui Yuezhao Airport","city":"Liupanshui","country":"China"},"KJH":{"name":"Kaili Airport","city":"Kaili","country":"China"},"HPG":{"name":"Shennongjia Hongping Airport","city":"Shennongjia","country":"China"},"ZQZ":{"name":"Zhangjiakou Ningyuan Airport","city":"Zhangjiakou","country":"China"},"YIE":{"name":"Arxan Yi'ershi Airport","city":"Arxan","country":"China"},"HNY":{"name":"Hengyang Nanyue Airport","city":"Hengyang","country":"China"},"AHJ":{"name":"Hongyuan Airport","city":"Ngawa","country":"China"},"WOS":{"name":"Wonsan Kalma International Airport","city":"Wonsan","country":"North Korea"},"IGT":{"name":"Magas Airport","city":"Magas","country":"Russia"},"ASN":{"name":"Talladega Municipal Airport","city":"Talladega","country":"United States"},"GMU":{"name":"Greenville Downtown Airport","city":"Greenville","country":"United States"},"NGD":{"name":"Captain Auguste George Airport","city":"Anegada","country":"British Virgin Islands"},"TOI":{"name":"Troy Municipal Airport at N Kenneth Campbell Field","city":"Troy","country":"United States"},"ETS":{"name":"Enterprise Municipal Airport","city":"Enterprise","country":"United States"},"EFG":{"name":"Efogi Airport","city":"Efogi","country":"Papua New Guinea"},"KGW":{"name":"Kagi Airport","city":"Kagi","country":"Papua New Guinea"},"NDN":{"name":"Nadunumu Airport","city":"Nadunumu","country":"Papua New Guinea"},"BNM":{"name":"Bodinumu Airport","city":"Bodinumu","country":"Papua New Guinea"},"ALX":{"name":"Thomas C Russell Field","city":"Alexander City","country":"United States"},"PKT":{"name":"Port Keats Airport","city":"Wadeye","country":"Australia"},"GPN":{"name":"Garden Point Airport","city":"Pirlangimpi","country":"Australia"},"DOH":{"name":"Hamad International Airport","city":"Doha","country":"Qatar"},"HZP":{"name":"Fort Mackay / Horizon Airport","city":"Wood Buffalo","country":"Canada"},"HDE":{"name":"Brewster Field","city":"Holdredge","country":"United States"},"PTT":{"name":"Pratt Regional Airport","city":"Pratt","country":"United States"},"LXN":{"name":"Jim Kelly Field","city":"Lexington","country":"United States"},"CBF":{"name":"Council Bluffs Municipal Airport","city":"Council Bluffs","country":"United States"},"OKK":{"name":"Kokomo Municipal Airport","city":"Kokomo","country":"United States"},"GBG":{"name":"Galesburg Municipal Airport","city":"Galesburg","country":"United States"},"GUY":{"name":"Guymon Municipal Airport","city":"Guymon","country":"United States"},"IDP":{"name":"Independence Municipal Airport","city":"Independence","country":"United States"},"BBC":{"name":"Bay City Municipal Airport","city":"Bay City","country":"United States"},"PRX":{"name":"Cox Field","city":"Paris","country":"United States"},"CFV":{"name":"Coffeyville Municipal Airport","city":"Coffeyville","country":"United States"},"GXY":{"name":"Greeley–Weld County Airport","city":"Greeley","country":"United States"},"OEL":{"name":"Oryol Yuzhny Airport","city":"Oakley","country":"United States"},"FET":{"name":"Fremont Municipal Airport","city":"Fremont","country":"United States"},"LGD":{"name":"La Grande/Union County Airport","city":"La Grande","country":"United States"},"SZY":{"name":"Olsztyn-Mazury Airport","city":"Szczytno-Szymany","country":"Poland"},"MPO":{"name":"Pocono Mountains Municipal Airport","city":"Mount Pocono","country":"United States"},"UKT":{"name":"Quakertown Airport","city":"Quakertown","country":"United States"},"YBA":{"name":"Banff Airport","city":"Banff","country":"Canada"},"BNG":{"name":"Banning Municipal Airport","city":"Banning","country":"United States"},"OFK":{"name":"Karl Stefan Memorial Airport","city":"Norfolk  Nebraska","country":"United States"},"TFL":{"name":"Juscelino Kubitscheck Airport","city":"Teofilo Otoni","country":"Brazil"},"TPF":{"name":"Peter O Knight Airport","city":"Tampa","country":"United States"},"BZC":{"name":"Umberto Modiano Airport","city":"Buzios","country":"Brazil"},"ITP":{"name":"Itaperuna Airport","city":"Itaperuna","country":"Brazil"},"REZ":{"name":"Resende Airport","city":"Resende","country":"Brazil"},"KBN":{"name":"Tunta Airport","city":"Kabinda","country":"Congo (Kinshasa)"},"IKL":{"name":"Ikela Airport","city":"Ikela","country":"Congo (Kinshasa)"},"AIR":{"name":"Aripuanã Airport","city":"Aripuana","country":"Brazil"},"JRN":{"name":"Juruena Airport","city":"Juruena","country":"Brazil"},"JIA":{"name":"Juína Airport","city":"Juina","country":"Brazil"},"VLP":{"name":"Vila Rica Airport","city":"Vila Rica","country":"Brazil"},"JUA":{"name":"Inácio Luís do Nascimento Airport","city":"Juara","country":"Brazil"},"CCX":{"name":"Cáceres Airport","city":"Caceres","country":"Brazil"},"TGQ":{"name":"Tangará da Serra Airport","city":"Tangara da Serra","country":"Brazil"},"CQA":{"name":"Canarana Airport","city":"Canarana","country":"Brazil"},"MTG":{"name":"Vila Bela da Santíssima Trindade Airport","city":"Vila Bela da Santissima Trindade ","country":"Brazil"},"BMB":{"name":"Bumbar Airport","city":"Bumba","country":"Congo (Kinshasa)"},"APQ":{"name":"Arapiraca Airport","city":"Arapiraca","country":"Brazil"},"FLB":{"name":"Cangapara Airport","city":"Floriano","country":"Brazil"},"PCS":{"name":"Picos Airport","city":"Picos","country":"Brazil"},"BNC":{"name":"Beni Airport","city":"Beni","country":"Congo (Kinshasa)"},"BNB":{"name":"Boende Airport","city":"Boende","country":"Congo (Kinshasa)"},"MTP":{"name":"Montauk Airport","city":"Montauk","country":"United States"},"VPZ":{"name":"Porter County Municipal Airport","city":"Valparaiso IN","country":"United States"},"DRV":{"name":"Dharavandhoo Airport","city":"DHARAVANDHOO","country":"Maldives"},"SXK":{"name":"Saumlaki/Olilit Airport","city":"Saumlaki","country":"Indonesia"},"MLZ":{"name":"Cerro Largo International Airport","city":"Melo","country":"Uruguay"},"PDU":{"name":"Tydeo Larre Borges Airport","city":"Paysandu","country":"Uruguay"},"ATI":{"name":"Artigas International Airport","city":"Artigas ","country":"Uruguay"},"HSM":{"name":"Horsham Airport","city":"Horsham","country":"Australia"},"SWH":{"name":"Swan Hill Airport","city":"Swan Hill","country":"Australia"},"TTL":{"name":"Turtle Island Seaplane Base","city":"Turtle Island","country":"Fiji"},"KWB":{"name":"Dewadaru - Kemujan Island","city":"Karimunjawa","country":"Indonesia"},"KOO":{"name":"Kongolo Airport","city":"Kongolo","country":"Congo (Kinshasa)"},"AOU":{"name":"Attopeu Airport","city":"Attopeu","country":"Laos"},"SQX":{"name":"São Miguel do Oeste Airport","city":"Sao Miguel do Oeste","country":"Brazil"},"LDM":{"name":"Mason County Airport","city":"Ludington","country":"United States"},"RHV":{"name":"Reid-Hillview Airport of Santa Clara County","city":"San Jose","country":"United States"},"OHS":{"name":"Sohar Airport","city":"Sohar","country":"Oman"},"KCF":{"name":"Kadanwari Airport","city":"Kadanwari","country":"Pakistan"},"RZS":{"name":"Sawan Airport","city":"Sindh","country":"Pakistan"},"TMF":{"name":"Thimarafushi Airport","city":"Thimarafushi","country":"Maldives"},"IFU":{"name":"Ifuru Airport","city":"Ifuru","country":"Maldives"},"KZF":{"name":"Kaintiba Airport","city":"Kieta","country":"Papua New Guinea"},"OGU":{"name":"Ordu Giresun Airport","city":"Ordu-Giresun","country":"Turkey"},"YKO":{"name":"Hakkari Yüksekova Airport","city":"Hakkari","country":"Turkey"},"BUT":{"name":"Bathpalathang Airport","city":"Jakar","country":"Bhutan"},"TLI":{"name":"Sultan Bantilan Airport","city":"Toli-Toli","country":"Indonesia"},"TQL":{"name":"Tarko-Sale Airport","city":"Tarko-Sale","country":"Russia"},"JIC":{"name":"Jinchuan Airport","city":"Jinchuan","country":"China"},"BPL":{"name":"Alashankou Bole (Bortala) airport","city":"Bole","country":"China"},"FYN":{"name":"Fuyun Koktokay Airport","city":"Fuyun","country":"China"},"ACS":{"name":"Achinsk Airport","city":"Achinsk","country":"Russia"},"LFQ":{"name":"Linfen Qiaoli Airport","city":"LINFEN","country":"China"},"YJP":{"name":"Hinton/Jasper-Hinton Airport","city":"Hinton","country":"Canada"},"WVI":{"name":"Watsonville Municipal Airport","city":"Watsonville","country":"United States"},"GLU":{"name":"Gelephu Airport","city":"Gelephu","country":"Bhutan"},"HLI":{"name":"Hollister Municipal Airport","city":"Hollister","country":"United States"},"DLK":{"name":"Dulkaninna Airport","city":"Dulkaninna","country":"Australia"},"YBS":{"name":"Opapimiskan Lake Airport","city":"Musselwhite Mine","country":"Canada"},"RIZ":{"name":"Rizhao Shanzihe Airport","city":"Rizhao","country":"China"},"SQJ":{"name":"Shaxian Airport","city":"Sanming","country":"China"},"XTO":{"name":"Taroom Airport","city":"Taroom","country":"Australia"},"YSE":{"name":"Squamish Airport","city":"Squamish","country":"Canada"},"YAH":{"name":"La Grande-4 Airport","city":"La Grande-4","country":"Canada"},"YAL":{"name":"Alert Bay Airport","city":"Alert Bay","country":"Canada"},"YCE":{"name":"Centralia / James T. Field Memorial Aerodrome","city":"Centralia","country":"Canada"},"YCQ":{"name":"Chetwynd Airport","city":"Chetwynd","country":"Canada"},"XRR":{"name":"Ross River Airport","city":"Ross River","country":"Canada"},"YDO":{"name":"Dolbeau St Felicien Airport","city":"Dolbeau-St-Félicien","country":"Canada"},"YEY":{"name":"Amos/Magny Airport","city":"Amos","country":"Canada"},"YHE":{"name":"Hope Airport","city":"Hope","country":"Canada"},"YHT":{"name":"Haines Junction Airport","city":"Haines Junction","country":"Canada"},"YDG":{"name":"Digby / Annapolis Regional Airport","city":"Digby","country":"Canada"},"YJF":{"name":"Fort Liard Airport","city":"Fort Liard","country":"Canada"},"YKJ":{"name":"Key Lake Airport","city":"Key Lake","country":"Canada"},"YLR":{"name":"Leaf Rapids Airport","city":"Leaf Rapids","country":"Canada"},"YME":{"name":"Matane Airport","city":"Matane","country":"Canada"},"YML":{"name":"Charlevoix Airport","city":"Charlevoix","country":"Canada"},"YOS":{"name":"Owen Sound / Billy Bishop Regional Airport","city":"Owen Sound","country":"Canada"},"YPS":{"name":"Port Hawkesbury Airport","city":"Port Hawkesbury","country":"Canada"},"YQS":{"name":"St Thomas Municipal Airport","city":"St Thomas","country":"Canada"},"YRO":{"name":"Ottawa / Rockcliffe Airport","city":"Ottawa","country":"Canada"},"YSH":{"name":"Smiths Falls-Montague (Russ Beach) Airport","city":"Smiths Falls","country":"Canada"},"YSL":{"name":"St Leonard Airport","city":"St Leonard","country":"Canada"},"YVE":{"name":"Vernon Airport","city":"Vernon","country":"Canada"},"YXQ":{"name":"Beaver Creek Airport","city":"Beaver Creek","country":"Canada"},"YSN":{"name":"Shuswap Regional Airport","city":"Salmon Arm","country":"Canada"},"KES":{"name":"Kelsey Airport","city":"Kelsey","country":"Canada"},"XPK":{"name":"Pukatawagan Airport","city":"Pukatawagan","country":"Canada"},"ZGF":{"name":"Grand Forks Airport","city":"Grand Forks","country":"Canada"},"ZJG":{"name":"Jenpeg Airport","city":"Jenpeg","country":"Canada"},"YTD":{"name":"Thicket Portage Airport","city":"Thicket Portage","country":"Canada"},"PIW":{"name":"Pikwitonei Airport","city":"Pikwitonei","country":"Canada"},"XPP":{"name":"Poplar River Airport","city":"Poplar River","country":"Canada"},"WPC":{"name":"Pincher Creek Airport","city":"Pincher Creek","country":"Canada"},"ZST":{"name":"Stewart Airport","city":"Stewart","country":"Canada"},"ZUC":{"name":"Ignace Municipal Airport","city":"Ignace","country":"Canada"},"FNB":{"name":"Neubrandenburg Airport","city":"Neubrandenburg","country":"Germany"},"FSS":{"name":"RAF Kinloss","city":"Kinloss","country":"United Kingdom"},"BXP":{"name":"Biała Podlaska Airfield","city":"Biała Podlaska","country":"Poland"},"DGP":{"name":"Daugavpils Intrenational Airport","city":"Daugavpils","country":"Latvia"},"LMR":{"name":"Lime Acres Finsch Mine Airport","city":"Lime Acres","country":"South Africa"},"SXN":{"name":"Sua Pan Airport","city":"Sowa","country":"Botswana"},"NDD":{"name":"Sumbe Airport","city":"Sumbe","country":"Angola"},"MAI":{"name":"Mangochi Airport","city":"Mangochi","country":"Malawi"},"ADI":{"name":"Arandis Airport","city":"Arandis","country":"Namibia"},"MWE":{"name":"Merowe New Airport","city":"Merowe","country":"Sudan"},"ALN":{"name":"St Louis Regional Airport","city":"Alton/St Louis","country":"United States"},"AXN":{"name":"Chandler Field","city":"Alexandria","country":"United States"},"CLU":{"name":"Columbus Municipal Airport","city":"Columbus","country":"United States"},"BBD":{"name":"Curtis Field","city":"Brady","country":"United States"},"BIH":{"name":"Eastern Sierra Regional Airport","city":"Bishop","country":"United States"},"BKE":{"name":"Baker City Municipal Airport","city":"Baker City","country":"United States"},"BPI":{"name":"Miley Memorial Field","city":"Big Piney","country":"United States"},"WMH":{"name":"Ozark Regional Airport","city":"Mountain Home","country":"United States"},"BTL":{"name":"W K Kellogg Airport","city":"Battle Creek","country":"United States"},"BYI":{"name":"Burley Municipal Airport","city":"Burley","country":"United States"},"CCY":{"name":"Northeast Iowa Regional Airport","city":"Charles City","country":"United States"},"CNU":{"name":"Chanute Martin Johnson Airport","city":"Chanute","country":"United States"},"CRG":{"name":"Jacksonville Executive at Craig Airport","city":"Jacksonville","country":"United States"},"CSV":{"name":"Crossville Memorial Whitson Field","city":"Crossville","country":"United States"},"DAA":{"name":"Davison Army Air Field","city":"Fort Belvoir","country":"United States"},"DAG":{"name":"Barstow Daggett Airport","city":"Daggett","country":"United States"},"DMN":{"name":"Deming Municipal Airport","city":"Deming","country":"United States"},"DRA":{"name":"Desert Rock Airport","city":"Mercury","country":"United States"},"EED":{"name":"Needles Airport","city":"Needles","country":"United States"},"EGI":{"name":"Duke Field","city":"Crestview","country":"United States"},"EKA":{"name":"Murray Field","city":"Eureka","country":"United States"},"HYR":{"name":"Sawyer County Airport","city":"Hayward","country":"United States"},"JCT":{"name":"Kimble County Airport","city":"Junction","country":"United States"},"LOL":{"name":"Derby Field","city":"Lovelock","country":"United States"},"MBG":{"name":"Mobridge Municipal Airport","city":"Mobridge","country":"United States"},"MCB":{"name":"Mc Comb/Pike County Airport/John E Lewis Field","city":"Mc Comb","country":"United States"},"MDH":{"name":"Southern Illinois Airport","city":"Carbondale/Murphysboro","country":"United States"},"MMT":{"name":"Mc Entire Joint National Guard Base","city":"Eastover","country":"United States"},"NHZ":{"name":"Brunswick Executive Airport","city":"Brunswick","country":"United States"},"NRB":{"name":"Naval Station Mayport (Admiral David L. Mcdonald Field)","city":"Mayport","country":"United States"},"OGB":{"name":"Orangeburg Municipal Airport","city":"Orangeburg","country":"United States"},"OTM":{"name":"Ottumwa Regional Airport","city":"Ottumwa","country":"United States"},"OZR":{"name":"Cairns AAF (Fort Rucker) Air Field","city":"Fort Rucker/Ozark","country":"United States"},"PWY":{"name":"Ralph Wenz Field","city":"Pinedale","country":"United States"},"POU":{"name":"Dutchess County Airport","city":"Poughkeepsie","country":"United States"},"RSL":{"name":"Russell Municipal Airport","city":"Russell","country":"United States"},"RWF":{"name":"Redwood Falls Municipal Airport","city":"Redwood Falls","country":"United States"},"SNS":{"name":"Salinas Municipal Airport","city":"Salinas","country":"United States"},"TPH":{"name":"Tonopah Airport","city":"Tonopah","country":"United States"},"UKI":{"name":"Ukiah Municipal Airport","city":"Ukiah","country":"United States"},"UOX":{"name":"University Oxford Airport","city":"Oxford","country":"United States"},"HTV":{"name":"Huntsville Regional Airport","city":"Huntsville","country":"United States"},"VTN":{"name":"Miller Field","city":"Valentine","country":"United States"},"WMC":{"name":"Winnemucca Municipal Airport","city":"Winnemucca","country":"United States"},"WWR":{"name":"West Woodward Airport","city":"Woodward","country":"United States"},"ZZV":{"name":"Zanesville Municipal Airport","city":"Zanesville","country":"United States"},"ECV":{"name":"Cuatro Vientos Airport","city":"Madrid","country":"Spain"},"CDT":{"name":"Castellón-Costa Azahar Airport","city":"Castellón de la Plana","country":"Spain"},"TEV":{"name":"Teruel Airport","city":"Teruel","country":"Spain"},"QLP":{"name":"Sarzana-Luni Air Base","city":"Sarzana (SP)","country":"Italy"},"BJY":{"name":"Batajnica Air Base","city":"Batajnica","country":"Serbia"},"RUV":{"name":"Rubelsanto Airport","city":"Rubelsanto","country":"Guatemala"},"XPL":{"name":"Coronel Enrique Soto Cano Air Base","city":"Comayagua","country":"Honduras"},"UPL":{"name":"Upala Airport","city":"Upala","country":"Costa Rica"},"QSN":{"name":"San Nicolas De Bari Airport","city":"San Nicolás","country":"Cuba"},"SNJ":{"name":"San Julian Air Base","city":"Pinar Del Rio","country":"Cuba"},"DWD":{"name":"King Salman Abdulaziz Airport","city":"","country":"Saudi Arabia"},"KMX":{"name":"King Khaled Air Base","city":"","country":"Saudi Arabia"},"XXN":{"name":"Riyadh Air Base","city":"Riyadh","country":"Saudi Arabia"},"KNR":{"name":"Jam Airport","city":"Kangan","country":"Iran"},"PYK":{"name":"Payam International Airport","city":"Karaj","country":"Iran"},"XIJ":{"name":"Ahmed Al Jaber Air Base","city":"Ahmed Al Jaber AB","country":"Kuwait"},"ATG":{"name":"Minhas Air Base","city":"Kamra","country":"Pakistan"},"SGI":{"name":"Mushaf Air Base","city":"Sargodha","country":"Pakistan"},"RQW":{"name":"Qayyarah West Airport","city":"Qayyarah","country":"Iraq"},"ENN":{"name":"Nenana Municipal Airport","city":"Nenana","country":"United States"},"WWA":{"name":"Wasilla Airport","city":"Wasilla","country":"United States"},"IWK":{"name":"Iwakuni Marine Corps Air Station","city":"Iwakuni","country":"Japan"},"IEJ":{"name":"Ie Jima Airport","city":"Ie","country":"Japan"},"AAV":{"name":"Allah Valley Airport","city":"Surallah","country":"Philippines"},"BPH":{"name":"Bislig Airport","city":"","country":"Philippines"},"MXI":{"name":"Mati National Airport","city":"","country":"Philippines"},"BAT":{"name":"Chafei Amsei Airport","city":"Barretos","country":"Brazil"},"QHP":{"name":"Base de Aviação de Taubaté Airport","city":"Taubaté","country":"Brazil"},"TOQ":{"name":"Barriles Airport","city":"Tocopilla","country":"Chile"},"CNR":{"name":"Chañaral Airport","city":"Chañaral","country":"Chile"},"TLX":{"name":"Panguilemo Airport","city":"Talca","country":"Chile"},"ZIC":{"name":"Victoria Airport","city":"Victoria","country":"Chile"},"TTC":{"name":"Las Breas Airport","city":"Taltal","country":"Chile"},"API":{"name":"Gomez Nino Apiay Air Base","city":"Apiay","country":"Colombia"},"CVE":{"name":"Coveñas Airport","city":"Coveñas","country":"Colombia"},"PAL":{"name":"German Olano Air Base","city":"La Dorada","country":"Colombia"},"PZA":{"name":"Paz De Ariporo Airport","city":"Paz De Ariporo","country":"Colombia"},"TQS":{"name":"Tres Esquinas Air Base","city":"Tres Esquinas","country":"Colombia"},"RIJ":{"name":"Juan Simons Vela Airport","city":"Rioja","country":"Peru"},"JAE":{"name":"Shumba Airport","city":"Jaén","country":"Peru"},"IKU":{"name":"Issyk-Kul International Airport","city":"Tamchy","country":"Kyrgyzstan"},"VYI":{"name":"Vilyuisk Airport","city":"Vilyuisk","country":"Russia"},"BGN":{"name":"Belaya Gora Airport","city":"","country":"Russia"},"GVN":{"name":"Maygatka Airport.","city":"Sovetskaya Gavan","country":"Russia"},"NLI":{"name":"Nikolayevsk-na-Amure Airport","city":"Nikolayevsk-na-Amure Airport","country":"Russia"},"VLK":{"name":"Volgodonsk Airport","city":"","country":"Russia"},"INA":{"name":"Inta Airport","city":"Inta","country":"Russia"},"ZIX":{"name":"Zhigansk Airport","city":"Zhigansk","country":"Russia"},"RTC":{"name":"Ratnagiri Airport","city":"","country":"India"},"HIM":{"name":"Hingurakgoda Air Force Base","city":"Polonnaruwa Town","country":"Sri Lanka"},"RDP":{"name":"Kazi Nazrul Islam Airport","city":"Durgapur","country":"India"},"PUT":{"name":"Sri Sathya Sai Airport","city":"Puttaparthi","country":"India"},"LNX":{"name":"Smolensk North Airport","city":"Smolensk","country":"Russia"},"ABH":{"name":"Alpha Airport","city":"Alpha","country":"Australia"},"ARY":{"name":"Ararat Airport","city":"","country":"Australia"},"BLN":{"name":"Benalla Airport","city":"","country":"Australia"},"BZD":{"name":"Balranald Airport","city":"","country":"Australia"},"BWQ":{"name":"Brewarrina Airport","city":"","country":"Australia"},"CVC":{"name":"Cleve Airport","city":"","country":"Australia"},"CWW":{"name":"Corowa Airport","city":"","country":"Australia"},"CYG":{"name":"Corryong Airport","city":"","country":"Australia"},"CMD":{"name":"Cootamundra Airport","city":"","country":"Australia"},"DRN":{"name":"Dirranbandi Airport","city":"","country":"Australia"},"DNQ":{"name":"Deniliquin Airport","city":"Deniliquin","country":"Australia"},"DYA":{"name":"Dysart Airport","city":"","country":"Australia"},"ECH":{"name":"Echuca Airport","city":"","country":"Australia"},"FRB":{"name":"Forbes Airport","city":"Forbes","country":"Australia"},"GUH":{"name":"Gunnedah Airport","city":"","country":"Australia"},"HXX":{"name":"Hay Airport","city":"","country":"Australia"},"HTU":{"name":"Hopetoun Airport","city":"","country":"Australia"},"KRA":{"name":"Kerang Airport","city":"","country":"Australia"},"KPS":{"name":"Kempsey Airport","city":"","country":"Australia"},"KGY":{"name":"Kingaroy Airport","city":"","country":"Australia"},"TGN":{"name":"Latrobe Valley Airport","city":"Morwell","country":"Australia"},"MRG":{"name":"Mareeba Airport","city":"","country":"Australia"},"RPM":{"name":"Ngukurr Airport","city":"","country":"Australia"},"QRM":{"name":"Narromine Airport","city":"","country":"Australia"},"PPI":{"name":"Port Pirie Airport","city":"","country":"Australia"},"SIO":{"name":"Smithton Airport","city":"","country":"Australia"},"SNB":{"name":"Snake Bay Airport","city":"","country":"Australia"},"SWC":{"name":"Stawell Airport","city":"","country":"Australia"},"TYB":{"name":"Tibooburra Airport","city":"","country":"Australia"},"TUM":{"name":"Tumut Airport","city":"","country":"Australia"},"WGT":{"name":"Wangaratta Airport","city":"","country":"Australia"},"WKB":{"name":"Warracknabeal Airport","city":"","country":"Australia"},"QRR":{"name":"Warren Airport","city":"","country":"Australia"},"SXE":{"name":"West Sale Airport","city":"Sale","country":"Australia"},"WWY":{"name":"West Wyalong Airport","city":"West Wyalong","country":"Australia"},"NGA":{"name":"Young Airport","city":"","country":"Australia"},"LHK":{"name":"Guangzhou MR Air Base","city":"Guanghua","country":"China"},"WDS":{"name":"Shiyan Wudangshan Airport","city":"Shiyan","country":"China"},"HTT":{"name":"Huatugou Airport","city":"Mengnai","country":"China"},"UUN":{"name":"Baruun Urt Airport","city":"","country":"Mongolia"},"BFU":{"name":"Bengbu Airport","city":"Bengbu","country":"China"},"RUG":{"name":"Rugao Air Base","city":"Rugao","country":"China"},"WHU":{"name":"Wuhu Air Base","city":"Wuhu","country":"China"},"SXJ":{"name":"Shanshan Airport","city":"Shanshan","country":"China"},"YKH":{"name":"Yingkou Lanqi Airport","city":"Yingkou","country":"China"},"BQG":{"name":"Bogorodskoye Airport","city":"Bogorodskoe","country":"Russia"},"HYD":{"name":"Rajiv Gandhi International Airport","city":"Hyderabad","country":"India"},"PKO":{"name":"Parakou Airport","city":"Parakou","country":"Benin"},"KDC":{"name":"Kandi Airport","city":"Kandi","country":"Benin"},"HMG":{"name":"Hermannsburg Airport","city":"Hermannsburg","country":"Australia"},"BIB":{"name":"Baidoa Airport","city":"Baidoa","country":"Somalia"},"KCS":{"name":"Kings Creek Airport","city":"Petermann","country":"Australia"},"BMR":{"name":"Baltrum Airport","city":"Baltrum","country":"Germany"},"MVW":{"name":"Skagit Regional Airport","city":"Skagit","country":"United States"},"GOO":{"name":"Goondiwindi Airport","city":"Goondiwindi","country":"Australia"},"APT":{"name":"Marion County Brown Field","city":"Jasper","country":"United States"},"DCU":{"name":"Pryor Field Regional Airport","city":"Decatur","country":"United States"},"GLW":{"name":"Glasgow Municipal Airport","city":"Glasgow","country":"United States"},"DKV":{"name":"Docker River Airport","city":"Docker River","country":"Australia"},"RNZ":{"name":"Jasper County Airport","city":"Rensselaer","country":"United States"},"SBT":{"name":"Sabetta International Airport","city":"Sabetta","country":"Russia"},"AXF":{"name":"Alxa Left Banner Bayanhot Airport","city":"Alxa Left Banner","country":"China"},"NIS":{"name":"Simberi Airport","city":"Simberi Island","country":"Papua New Guinea"},"BUL":{"name":"Bulolo Airport","city":"Bulolo","country":"Papua New Guinea"},"TBR":{"name":"Statesboro Bulloch County Airport","city":"Statesboro","country":"United States"},"AMT":{"name":"Amata Airport","city":"Amata","country":"Australia"},"EDD":{"name":"Erldunda Airport","city":"Erldunda","country":"Australia"},"FIK":{"name":"Finke Airport","city":"Finke","country":"Australia"},"JJG":{"name":"Humberto Ghizzo Bortoluzzi Regional Airport","city":"Jaguaruna","country":"Brazil"},"WKI":{"name":"Hwange (Town) Airport","city":"Hwange","country":"Zimbabwe"},"KLJ":{"name":"Klaipėda Airport","city":"Klaipeda","country":"Lithuania"},"ETB":{"name":"West Bend Municipal Airport","city":"WEST BEND","country":"United States"},"GLR":{"name":"Gaylord Regional Airport","city":"GAYLORD","country":"United States"},"AID":{"name":"Anderson Municipal Darlington Field","city":"ANDERSON","country":"United States"},"QND":{"name":"Cenej Airport","city":"Novi Sad","country":"Serbia"},"GUU":{"name":"Grundarfjörður Airport","city":"Grundarfjordur","country":"Iceland"},"PCD":{"name":"Prairie Du Chien Municipal Airport","city":"Prairie du Chien","country":"United States"},"OTJ":{"name":"Otjiwarongo Airport","city":"Otjiwarongo","country":"Namibia"},"TSM":{"name":"Taos Regional Airport","city":"Taos","country":"United States"},"RTN":{"name":"Raton Municipal-Crews Field","city":"Raton","country":"United States"},"PPA":{"name":"Perry Lefors Field","city":"Pampa","country":"United States"},"FLP":{"name":"Marion County Regional Airport","city":"Flippin","country":"United States"},"BGD":{"name":"Hutchinson County Airport","city":"Borger","country":"United States"},"HLE":{"name":"St. Helena Airport","city":"Longwood","country":"United Kingdom"},"BNJ":{"name":"Bonn-Hangelar Airport","city":"Sankt-Augustin","country":"Germany"},"NGK":{"name":"Nogliki Airport","city":"Nogliki","country":"Russia"},"SQA":{"name":"Santa Ynez Airport","city":"Santa Ynez","country":"United States"},"HXD":{"name":"Delingha Airport","city":"Haixi","country":"China"},"BAR":{"name":"Qionghai Bo'ao Airport","city":"Qionghai","country":"China"},"ZBO":{"name":"Bowen Airport","city":"Bowen","country":"Australia"},"UCB":{"name":"Ulanqab Jining Airport","city":"Wulanchabu","country":"China"},"KEO":{"name":"Odienne Airport","city":"Odienne","country":"Cote d'Ivoire"},"GII":{"name":"Siguiri Airport","city":"Siguiri","country":"Guinea"},"NZE":{"name":"Nzérékoré Airport","city":"Nzerekore","country":"Guinea"},"OCM":{"name":"Boolgeeda","city":"Brockman","country":"Australia"},"WGN":{"name":"Shaoyang Wugang Airport","city":"Shaoyang","country":"China"},"TXF":{"name":"9 de Maio - Teixeira de Freitas Airport","city":"Teixeira de Freitas","country":"Brazil"},"SPA":{"name":"Spartanburg Downtown Memorial Airport","city":"Spartangurg","country":"United States"},"BJW":{"name":"Bajawa Soa Airport","city":"Bajawa","country":"Indonesia"},"NBN":{"name":"Annobón Airport","city":"San Antonio de Pale","country":"Equatorial Guinea"},"OLL":{"name":"Oyo Ollombo Airport","city":"Oyo","country":"Congo (Brazzaville)"},"PPF":{"name":"Tri-City Airport","city":"Parsons","country":"United States"},"PCQ":{"name":"Boun Neau Airport","city":"Phongsaly","country":"Laos"},"AYS":{"name":"Waycross Ware County Airport","city":"Waycross","country":"United States"},"DSS":{"name":"Blaise Diagne International Airport","city":"Diass","country":"Senegal"},"PMH":{"name":"Greater Portsmouth Regional Airport","city":"Portsmouth","country":"United States"},"NAC":{"name":"Naracoorte Airport","city":"Naracoorte","country":"Australia"},"PGZ":{"name":"Ponta Grossa Airport - Comandante Antonio Amilton Beraldo","city":"Ponta Grossa","country":"Brazil"},"PQM":{"name":"Palenque International Airport","city":"Palenque","country":"Mexico"},"CUD":{"name":"Caloundra Airport","city":"Caloundra","country":"Australia"},"CLP":{"name":"Clarks Point Airport","city":"Clarks Point","country":"United States"},"JOJ":{"name":"Doris Lake","city":"Doris Lake","country":"Canada"},"ECI":{"name":"Costa Esmeralda Airport","city":"Tola","country":"Nicaragua"},"QGQ":{"name":"Attu Heliport","city":"Attu","country":"Greenland"},"QPW":{"name":"Kangaatsiaq Heliport","city":"Kangaatsiaq","country":"Greenland"},"QJE":{"name":"Kitsissuarsuit Heliport","city":"Kitsissuarsuit","country":"Greenland"},"XIQ":{"name":"Ilimanaq Heliport","city":"Ilimanaq","country":"Greenland"},"QQT":{"name":"Qeqertaq Heliport","city":"Qeqertaq","country":"Greenland"},"QJI":{"name":"Ikamiut Heliport","city":"Ikamiut","country":"Greenland"},"QFG":{"name":"Eqalugaarsuit Heliport","city":"Eqalugaarsuit","country":"Greenland"},"QRY":{"name":"Ikerassaarsuk Heliport","city":"Ikerasaarsuk","country":"Greenland"},"NPR":{"name":"Novo Progresso Airport","city":"Novo Progresso","country":"Brazil"},"SMT":{"name":"Adolino Bedin Regional Airport","city":"Sorriso","country":"Brazil"},"ENO":{"name":"Encarnación Airport","city":"Encarnacion","country":"Paraguay"},"UZR":{"name":"Urzhar Airport","city":"Urzhar","country":"Kazakhstan"},"NYR":{"name":"Nyurba Airport","city":"Nyurba","country":"Russia"},"SUK":{"name":"Sakkyryr Airport","city":"Batagay-Alyta","country":"Russia"},"UKG":{"name":"Ust-Kuyga Airport","city":"Ust-Kuyga","country":"Russia"},"VHV":{"name":"Verkhnevilyuisk Airport","city":"Verkhnevilyuysk","country":"Russia"},"DEE":{"name":"Mendeleyevo Airport","city":"Yuzhno-Kurilsk","country":"Russia"},"EKS":{"name":"Shakhtyorsk Airport","city":"Shakhtyorsk","country":"Russia"},"TLK":{"name":"Talakan Airport","city":"Talakan","country":"Russia"},"RDB":{"name":"Red Dog Airport","city":"Red Dog","country":"United States"},"ION":{"name":"Impfondo Airport","city":"Impfondo","country":"Congo (Brazzaville)"},"EBH":{"name":"El Bayadh Airport","city":"El Bayadh","country":"Algeria"},"ZIS":{"name":"Alzintan Airport","city":"Zintan","country":"Libya"},"MYZ":{"name":"Monkey Bay Airport","city":"Monkey Bay","country":"Malawi"},"BCU":{"name":"Sir Abubakar Tafawa Balewa International Airport","city":"Bauchi","country":"Nigeria"},"GMO":{"name":"Gombe Lawanti International Airport","city":"Gombe","country":"Nigeria"},"KDA":{"name":"Kolda North Airport","city":"Kolda","country":"Senegal"},"SHO":{"name":"King Mswati III International Airport","city":"Manzini","country":"Swaziland"},"KIY":{"name":"Kilwa Masoko Airport","city":"Kilwa Masoko","country":"Tanzania"},"QSI":{"name":"Moshi Airport","city":"Moshi","country":"Tanzania"},"MNS":{"name":"Mansa Airport","city":"Mansa","country":"Zambia"},"GZI":{"name":"Ghazni Airport","city":"Ghazni","country":"Afghanistan"},"DBC":{"name":"Baicheng Chang'an Airport","city":"Baicheng","country":"China"},"LNL":{"name":"Longnan Chengzhou Airport","city":"Longnan","country":"China"},"SQD":{"name":"Shangrao Sanqingshan Airport","city":"Shangrao","country":"China"},"YSQ":{"name":"Songyuan Chaganhu Airport","city":"Songyuan","country":"China"},"JSJ":{"name":"Jiansanjiang Airport","city":"Jiansanjiang","country":"China"},"WMT":{"name":"Zunyi Maotai Airport","city":"Zunyi","country":"China"},"LLB":{"name":"Libo Airport","city":"Libo","country":"China"},"CDE":{"name":"Chengde Puning Airport","city":"Chengde","country":"China"},"DTU":{"name":"Wudalianchi Dedu Airport","city":"Wudalianchi","country":"China"},"EJN":{"name":"Ejin Banner-Taolai Airport","city":"Ejin Banner","country":"China"},"RHT":{"name":"Alxa Right Banner Badanjilin Airport","city":"Alxa Right Banner","country":"China"},"HUO":{"name":"Holingol Huolinhe Airport","city":"Holingol","country":"China"},"GMQ":{"name":"Golog Maqin Airport","city":"Golog","country":"China"},"QSZ":{"name":"Yeerqiang Airport","city":"Yarkant","country":"China"},"TEI":{"name":"Tezu Airport","city":"Tezu","country":"India"},"CWJ":{"name":"Cangyuan Washan Airport","city":"Cangyuan","country":"China"},"JMJ":{"name":"Lancang Jingmai Airport","city":"Lancang Lahu","country":"China"},"NLH":{"name":"Ninglang Luguhu Airport","city":"Ninglang","country":"China"},"PBQ":{"name":"Pimenta Bueno Airport","city":"Pimenta Bueno","country":"Brazil"},"WUT":{"name":"Xinzhou Wutaishan Airport","city":"Xinzhou","country":"China"},"NZL":{"name":"Chengjisihan Airport","city":"Zhalantun","country":"China"},"AIP":{"name":"Adampur Airport","city":"Adampur","country":"India"},"VDY":{"name":"Vijayanagar Aerodrome (JSW)","city":"Toranagallu","country":"India"},"SAG":{"name":"Shirdi Airport","city":"Shirdi","country":"India"},"PYB":{"name":"Jeypore Airport","city":"Jeypore","country":"India"},"SUP":{"name":"Trunojoyo Airport","city":"Sumenep","country":"Indonesia"},"RKO":{"name":"Rokot Airport","city":"Sipora","country":"Indonesia"},"PPR":{"name":"Pasir Pangaraan Airport","city":"Pasir Pangaraian","country":"Indonesia"},"TJB":{"name":"Sei Bati Airport","city":"Tanjung Balai Karimun","country":"Indonesia"},"KRC":{"name":"Departi Parbo Airport","city":"Kerinci Regency","country":"Indonesia"},"NRE":{"name":"Namrole Airport","city":"Buru Island","country":"Indonesia"},"NAM":{"name":"Namlea Airport","city":"Namlea","country":"Indonesia"},"DOB":{"name":"Rar Gwamar Airport","city":"Dobo","country":"Indonesia"},"SQN":{"name":"Emalamo Sanana Airport","city":"Sanana","country":"Indonesia"},"AYW":{"name":"Ayawasi Airport","city":"Ayawasi","country":"Indonesia"},"BYQ":{"name":"Bunyu Airport","city":"Bunyu","country":"Indonesia"},"UOL":{"name":"Buol Airport","city":"Buol","country":"Indonesia"},"RAQ":{"name":"Sugimanuru Airport","city":"Raha","country":"Indonesia"},"JSK":{"name":"Jask Airport","city":"Jask","country":"Iran"},"ZBY":{"name":"Sayaboury Airport","city":"Sainyabuli","country":"Laos"},"BGL":{"name":"Baglung Airport","city":"Baglung","country":"Nepal"},"RJB":{"name":"Rajbiraj Airport","city":"Rajbiraj","country":"Nepal"},"DQM":{"name":"Duqm International Airport","city":"Duqm","country":"Oman"},"CKI":{"name":"Croker Island Airport","city":"Croker Island","country":"Australia"},"BYP":{"name":"Barimunya Airport","city":"Barimunya","country":"Australia"},"LUC":{"name":"Laucala Island Airport","city":"Laucala","country":"Fiji"},"YAS":{"name":"Yasawa Island Airport","city":"Yasawa Island","country":"Fiji"},"WIK":{"name":"Waiheke Reeve Airport","city":"Waiheke Island","country":"New Zealand"},"DEX":{"name":"Nop Goliat Airport","city":"Dekai","country":"Indonesia"},"NAU":{"name":"Napuka Island Airport","city":"Napuka","country":"French Polynesia"},"FAC":{"name":"Faaite Airport","city":"Faaite","country":"French Polynesia"},"NUK":{"name":"Nukutavake Airport","city":"Nukutavake","country":"French Polynesia"},"VHZ":{"name":"Vahitahi Airport","city":"Vahitahi","country":"French Polynesia"},"HHZ":{"name":"Hikueru Atoll Airport","city":"Hikueru","country":"French Polynesia"},"RRR":{"name":"Raroia Airport","city":"Raroia","country":"French Polynesia"},"KHZ":{"name":"Kauehi Airport","city":"Kauehi","country":"French Polynesia"},"TKV":{"name":"Tatakoto Airport","city":"Tatakoto","country":"French Polynesia"},"TDS":{"name":"Sasereme Airport","city":"Sasereme","country":"Papua New Guinea"},"TMH":{"name":"Tanah Merah Airport","city":"Boven Digoel","country":"Indonesia"},"NKB":{"name":"Noonkanbah Airport","city":"Noonkanbah","country":"Australia"},"AEI":{"name":"Algeciras Heliport","city":"Algeciras","country":"Spain"},"KSE":{"name":"Kasese Airport","city":"Kasese","country":"Uganda"},"NCJ":{"name":"Sunchales Aeroclub Airport","city":"Sunchales","country":"Argentina"},"IST":{"name":"Istanbul Airport","city":"Istanbul","country":"Turkey"},"SOV":{"name":"Seldovia Airport","city":"Seldovia","country":"United States"},"YSG":{"name":"Lutselk'e Airport","city":"Lutselk'e","country":"Canada"},"DWA":{"name":"Dwangwa Airport","city":"Dwangwa","country":"Malawi"},"KQH":{"name":"Kishangarh Airport","city":"Ajmer","country":"India"},"CNN":{"name":"Kannur International Airport","city":"Kannur","country":"India"},"ZCO":{"name":"La Araucanía Airport","city":"Temuco","country":"Chile"},"ASS":{"name":"Arathusa Safari Lodge Airport","city":"Arathusa","country":"South Africa"},"VDI":{"name":"Vidalia Regional Airport","city":"Vidalia","country":"United States"},"ISB":{"name":"New Islamabad International Airport","city":"Islamabad","country":"Pakistan"},"MHE":{"name":"Mitchell Municipal Airport","city":"Mitchell","country":"United States"},"GIT":{"name":"Mchauru Airport","city":"Geita","country":"Tanzania"},"GID":{"name":"Gitega Airport","city":"Gitega","country":"Burundi"},"RMU":{"name":"Región de Murcia International Airport","city":"Murcia","country":"Spain"},"CQS":{"name":"Costa Marques Airport","city":"COSTA MARQUES","country":"Brazil"},"ZXT":{"name":"Zabrat Airport","city":"Baku","country":"Azerbaijan"},"JAM":{"name":"Bezmer Air Base","city":"Yambol","country":"Bulgaria"},"YUA":{"name":"Yuanmou Air Base","city":"Yuanmou","country":"China"},"XEN":{"name":"Xingcheng Air Base","city":"","country":"China"},"GEC":{"name":"Lefkoniko Airport","city":"Geçitkale","country":"Cyprus"},"MBI":{"name":"Songwe Airport","city":"Mbeya","country":"Tanzania"},"UGU":{"name":"Bilogai-Sugapa Airport","city":"Sugapa-Papua Island","country":"Indonesia"},"ETM":{"name":"Ramon Airport","city":"Eilat","country":"Israel"},"MNH":{"name":"Rustaq Airport","city":"Al Masna'ah","country":"Oman"},"CGY":{"name":"Laguindingan Airport","city":"Cagayan de Oro City","country":"Philippines"},"CPO":{"name":"Desierto de Atacama Airport","city":"Copiapo","country":"Chile"}};


/* تحميل قاعدة بيانات الطيران من ملفات /data (مع تخزين في flightDB) */
async function loadFlightDB() {
  if (flightDB) return flightDB;
  try {
    const [ap, al, rt] = await Promise.allSettled([
      fetch("data/airports.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("data/airlines.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      fetch("data/routes.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    ]);
    const airports = ap.status === "fulfilled" ? (ap.value || {}) : {};
    const airlines = al.status === "fulfilled" ? (al.value || {}) : {};
    const routes = rt.status === "fulfilled" ? (rt.value || {}) : {};
    // Use EMBEDDED_AIRPORTS as fallback when fetch fails (e.g., file:// protocol)
    if (!airports || Object.keys(airports).length === 0) {
      flightDB = { airports: EMBEDDED_AIRPORTS, airlines, routes };
    } else {
      flightDB = { airports, airlines, routes };
    }
  } catch (e) {
    // Final fallback to embedded airports
    flightDB = { airports: EMBEDDED_AIRPORTS, airlines: {}, routes: {} };
  }
  return flightDB;
}

/* اسم شركة الطيران الإنجليزي من قاعدة البيانات (أو السقوط على البديل/الكود) */
function airlineName(code, db, fb) {
  const key = String(code || "").toUpperCase();
  const a = (db && db.airlines) ? db.airlines[key] : null;
  return a || String(fb || code || "").trim() || key;
}

/* عدّاد المسارات لكل مطار (يُبنى مرة واحدة من routes.json) —
   يُستخدم لكسر التعادل بين مطارات متعددة في المدينة نفسها لصالح الأكثر نشاطاً */
let flightRouteCount = null;
function routeCountMap() {
  if (flightRouteCount) return flightRouteCount;
  flightRouteCount = new Map();
  const rt = flightDB ? flightDB.routes : null;
  if (rt) {
    for (const k of Object.keys(rt)) {
      const dash = k.indexOf("-");
      if (dash > 0) {
        const o = k.slice(0, dash);
        flightRouteCount.set(o, (flightRouteCount.get(o) || 0) + 1);
      }
    }
  }
  return flightRouteCount;
}

/* ترتيب اقتراحات المطارات: الرمز أولاً ثم المدينة ثم الاسم ثم الدولة */
function rankAirport(iata, a, ql, qUp) {
  if (!a || !ql) return 0;
  // Handle both formats: array [name, city, country, lat, lon, tz, icao] and object {name, city, country}
  const name = String(a.name ?? a[0] ?? "");
  const city = String(a.city ?? a[1] ?? "");
  const icao = String(a.icao ?? a[6] ?? "");
  const country = String(a.country ?? a[2] ?? "");
  const nl = name.toLowerCase(), cl = city.toLowerCase();
  let s;
  if (iata === qUp) s = 1000;                          // رمز IATA مطابق
  else if (icao && icao === qUp) s = 990;              // رمز ICAO مطابق
  else if (cl === ql) s = 950;                         // المدينة مطابقة تماماً
  else if (cl.startsWith(ql) && cl.length - ql.length <= 3) s = 900 - cl.length;
  else if (cl.startsWith(ql)) s = 820 - cl.length;
  else if (nl.startsWith(ql)) s = 700 - Math.min(30, nl.length);
  else if (cl.includes(ql)) s = 500 - Math.min(40, cl.length);
  else if (nl.includes(ql)) s = 420;
  else if (country.toLowerCase().includes(ql)) s = 300;
  else return 0;
  if (s < 1000) s += Math.min(40, routeCountMap().get(iata) || 0);
  return s;
}

/* تحويل مدخل المستخدم إلى مطار:
   "بغداد (BGW)" / "BGW" / "Dubai" / اسم عربي في CITY_ALIAS … → { iata, city, name, code } */
function resolveAirport(raw, airports) {
  const s = String(raw || "").trim();
  if (!s || !airports) return null;
  const aliasCode = CITY_ALIAS[s];
  if (aliasCode && airports[aliasCode]) {
    const a = airports[aliasCode];
    // Handle both formats
    const city = a.city ?? a[1] ?? "";
    const name = a.name ?? a[0] ?? "";
    return { iata: aliasCode, city, name, code: aliasCode };
  }
  const m = s.match(/\(([A-Za-z]{3})\)/);
  const code = (m ? m[1] : s).toUpperCase();
  if (m && airports[code]) {
    const a = airports[code];
    const city = a.city ?? a[1] ?? "";
    const name = a.name ?? a[0] ?? "";
    return { iata: code, city, name, code };
  }
  if (/^[A-Z]{3}$/.test(code) && airports[code]) {
    const a = airports[code];
    const city = a.city ?? a[1] ?? "";
    const name = a.name ?? a[0] ?? "";
    return { iata: code, city, name, code };
  }
  const ql = s.toLowerCase();
  let best = null;
  let exact = null, bestRc = -1;
  for (const [k, a] of Object.entries(airports)) {
    // Handle both formats
    const name = String(a.name ?? a[0] ?? "").toLowerCase();
    const city = String(a.city ?? a[1] ?? "").toLowerCase();
    if (name === ql || city === ql) {
      // مطابقة تامة للمدينة/الاسم: نفضّل المطار الأكثر نشاطاً بالمسارات (مثلاً BKK على DMK)
      const rc = routeCountMap().get(k) || 0;
      if (rc > bestRc) { 
        const city2 = a.city ?? a[1] ?? "";
        const name2 = a.name ?? a[0] ?? "";
        exact = { iata: k, city: city2, name: name2, code: k }; 
        bestRc = rc; 
      }
      continue;
    }
    if (!best && (name.startsWith(ql) || city.startsWith(ql))) {
      const city2 = a.city ?? a[1] ?? "";
      const name2 = a.name ?? a[0] ?? "";
      best = { iata: k, city: city2, name: name2, code: k };
    }
    if (!best && (name.includes(ql) || city.includes(ql))) {
      const city2 = a.city ?? a[1] ?? "";
      const name2 = a.name ?? a[0] ?? "";
      best = { iata: k, city: city2, name: name2, code: k };
    }
  }
  return exact || best;
}

/* =========================================================
   بطاقات نتائج الرحلات + فلتر شركات الطيران
   ========================================================= */
function timeHM(t) {
  const s = String(t || "");
  const m = s.match(/(\d{1,2}):(\d{2})/);
  return m ? `${String(+m[1]).padStart(2, "0")}:${m[2]}` : "——";
}

/* أيقونة الشركة في الكرت مع بديل ملوّن بالأحرف عند فشل التحميل */
function airlineLogo(code, name) {
  return `<span class="alogo-wrap"><img class="alogo" src="${logoUrl(code)}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'"><span class="alogo-fallback" style="display:none;background:${logoColor(name)}">${escapeHtml(logoFallback(name))}</span></span>`;
}
function chipLogo(code, name) {
  return `<span class="chip-logo-wrap"><img class="chip-logo" src="${logoUrl(code)}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'"><span class="chip-logo-fb" style="display:none;background:${logoColor(name)}">${escapeHtml(logoFallback(name))}</span></span>`;
}

/* مخطط الرحلة داخل الكرت (يظهر للرحلات المتعددة المحطات فقط) */
function itinHTML(c) {
  const legs = c.legs || [];
  if (legs.length < 2) return "";
  let out = '<div class="fc-itin">';
  legs.forEach((l, i) => {
    const isLast = i === legs.length - 1;
    const air = String(l.airline || c.airline || "").trim();
    const flight = String(l.flight || c.flightNo || "").trim();
    out += `<div class="itn-leg">
      <div class="itn-cell">
        <span class="itn-tag">${i === 0 ? "انطلاق" : "توقف"}</span>
        <span class="itn-time">${timeHM(l.depTime)}</span>
        ${l.depTime ? `<span class="itn-date">${escapeHtml(fmtDateSlash(l.depTime.slice(0, 10)))}</span>` : ""}
        <span class="itn-apt">${escapeHtml(l.depName || l.dep)} <small>${escapeHtml(l.dep)}</small></span>
      </div>
      <div class="itn-route">
        <span class="itn-air">${escapeHtml(air)} · ${escapeHtml(flight)}</span>
        <span class="itn-line">——— ✈ ———</span>
        ${l.duration ? `<span class="itn-dur">${escapeHtml(String(l.duration))}</span>` : ""}
      </div>
      <div class="itn-cell ${isLast ? "itn-arr" : ""}">
        <span class="itn-tag">${isLast ? "وصول" : "محطة"}</span>
        <span class="itn-time">${timeHM(l.arrTime)}${l.dayDiff ? `<i class="itn-plus">+${l.dayDiff}</i>` : ""}</span>
        ${l.arrTime ? `<span class="itn-date${l.dayDiff ? " itn-date-warn" : ""}">${escapeHtml(fmtDateSlash(l.arrTime.slice(0, 10)))}</span>` : ""}
        <span class="itn-apt">${escapeHtml(l.arrName || l.arr)} <small>${escapeHtml(l.arr)}</small></span>
      </div>
    </div>`;
    if (!isLast) out += `<div class="itn-stop">🕐 توقف رقم ${i + 1} — ${escapeHtml(l.arrName || l.arr)}</div>`;
  });
  return out + "</div>";
}

/* بناء كرت الرحلة الواحد — مع خصائص اختيار الذهاب/العودة أو زر الحجز المبدئي */
function cardHTML(c) {
  const isOut = roundState.step === 1 && c && c._departureToken;
  const isRet = !!(c && c._return);
  const data = isOut ? `data-outbound="${c._idx}"` : (isRet ? `data-return="${c._idx}"` : "");
  const gateLbl = c.gate === "scrappa" ? "Scrappa" : "Google Flights";
  const dur = String(c.duration || "").trim() || "—";
  const cls = CLASS_LABEL[c.cls] || c.cls || "اقتصادية";
  /* تواريخ الانطلاق والوصول — يُحمرّ تاريخ الوصول إن كان في اليوم التالي أو بعده */
  const depDate = c.depIso ? fmtDateSlash(c.depIso) : (c.date || "");
  const arrDate = c.arrIso ? fmtDateSlash(c.arrIso) : depDate;
  const dayN = isoDayDiff(c.depIso, c.arrIso);
  const arrWarn = dayN > 0;
  let priceNote;
  if (c._package) priceNote = "الباقة كاملة (ذهاب وعودة) لكل بالغ";
  else if (c._startingPrice) priceNote = "سعر يبدأ منه — لكل بالغ (ذهاب)";
  else priceNote = "لكل بالغ";
  const priceCaption = c._package ? "سعر الباقة لكل بالغ" : "السعر لكل بالغ";
  const btn = (isOut || isRet)
    ? ""
    : `<button type="button" class="btn btn-primary" data-book="${c._idx}">🎟️ اختر الرحلة</button>`;
  /* الكرت نفسه قابل للنقر (مؤشر يد + تأثير) سواء لاختيار ذهاب/عودة أو لاختيار رحلة الذهاب المفرد */
  const selectable = (isOut || isRet || btn) ? " rt-selectable" : "";
  return `<div class="flight-card${selectable}" ${data}>
  <div class="fc-head">
    <span class="fc-airline">${airlineLogo(c.code, c.airline)} ${escapeHtml(c.airline)}</span>
    <span class="fc-num">${escapeHtml(c.flightNo)}</span>
  </div>
  <div class="fc-route">
    <div class="fc-leg"><small>${escapeHtml(c.fromCode)}</small><b>${timeHM(c.depTime)}</b><i class="fc-date">${escapeHtml(depDate)}</i></div>
    <span class="fc-arrow">←</span>
    <div class="fc-leg"><small>${escapeHtml(c.toCode)}</small><b>${escapeHtml(c.arrTime)}</b><i class="fc-date${arrWarn ? " fc-date-warn" : ""}">${escapeHtml(arrDate)}</i>${arrWarn ? `<i class="itn-plus">+${dayN}يوم</i>` : ""}</div>
  </div>
  <div class="fc-meta">
    <span>📅 ${escapeHtml(c.date)}</span>
    <span>⏱ ${escapeHtml(dur)}</span>
    <span>🛬 ${escapeHtml(c.stops || "مباشر")}</span>
    <span>💺 ${escapeHtml(cls)}</span>
    ${c.realPrice ? `<span class="rb">✓ ${escapeHtml(gateLbl)}</span>` : ""}
  </div>
  ${itinHTML(c)}
  <div class="fc-price-row">
    <div class="fc-price">
      <span>${priceCaption}</span>
      <b>${fmtNum(c.price, "USD")} USD</b>
      <small>${priceNote}</small>
    </div>
    ${btn}
  </div>
</div>`;
}

/* فلتر النتائج حسب شركة الطيران — يُبنى من النتائج المعروضة */
function buildFilterBar() {
  const bar = $("flightsFilter");
  if (!bar) return;
  const counts = new Map();
  resultCache.forEach((c) => {
    const k = c && c.code ? String(c.code).toUpperCase() : "";
    if (k) counts.set(k, (counts.get(k) || 0) + 1);
  });
  filterUniq = [...counts.keys()];
  bar.innerHTML = "";
  if (filterUniq.length <= 1) { bar.hidden = true; activeFilter = -1; return; }
  bar.hidden = false;
  const all = resultCache.length;
  let html = `<button type="button" class="filter-chip active" data-f="-1">الكل <b>${all}</b></button>`;
  html += filterUniq.map((code, i) => {
    const c = resultCache.find((x) => x && x.code && String(x.code).toUpperCase() === code);
    const nm = c ? c.airline : code;
    return `<button type="button" class="filter-chip" data-f="${i}">${chipLogo(code, nm)}${escapeHtml(nm)} <b>${counts.get(code)}</b></button>`;
  }).join("");
  bar.innerHTML = html;
  bar.querySelectorAll(".filter-chip").forEach((ch) => ch.addEventListener("click", () => {
    activeFilter = parseInt(ch.dataset.f, 10);
    bar.querySelectorAll(".filter-chip").forEach((o) => o.classList.toggle("active", o === ch));
    renderCards(resultCache);
  }));
}

/* رسم بطاقات النتائج (مع احترام فلتر الشركة وفهرس _idx الثابت للاختيار) */
function renderCards(flights) {
  const list = $("flightsList");
  if (!list) return;
  const source = Array.isArray(flights) ? flights : resultCache;
  const shown = (activeFilter < 0)
    ? source
    : source.filter((c) => c && c.code && String(c.code).toUpperCase() === filterUniq[activeFilter]);
  setEmpty(shown.length === 0);
  list.innerHTML = shown.map(cardHTML).join("");
  shown.forEach((c) => {
    const b = list.querySelector(`button[data-book="${c._idx}"]`);
    if (b) b.addEventListener("click", () => confirmBooking(c));
    /* كروت الذهاب فقط: الضغط على أي موضع من الكرت (عدا الأزرار الداخلية) يختار
       الرحلة مباشرة — تماماً كسلوك كروت ذهاب/عودة */
    const isRoundPick = c._return || (roundState.step === 1 && c._departureToken);
    if (!isRoundPick) {
      const cardEl = b ? b.closest(".flight-card") : null;
      if (cardEl) cardEl.addEventListener("click", (ev) => {
        if (ev.target.closest && ev.target.closest("button")) return; // أزرار داخلية لا تختار
        confirmBooking(c);
      });
    }
  });
}

/* ════════════════════════════════════════════════════════════
   تبويب الحجز الفندقي — مبدئي للتجربة
   قاعدة فنادق حقيقية بأسعار ليلية تقديرية بالدينار العراقي
   ════════════════════════════════════════════════════════════ */
const hotEsc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const HOTEL_DB = [
  { n: "Crystal Grand Ishtar", c: "Baghdad", cc: "Iraq", ar: "بغداد", s: 5, p: 480000, r: 8.9, a: ["إفطار", "سبا", "مسبح", "خدمة الغرف"], ad: "Al Rashid Street, Baghdad", ph: "+964 1 719 1234" },
  { n: "Babylon Rotana", c: "Baghdad", cc: "Iraq", ar: "بغداد", s: 5, p: 520000, r: 9.1, a: ["إفطار", "واي فاي مجاني", "صالة رياضية", "مسبح"], ad: "Al Sinaa Street, Baghdad", ph: "+964 1 718 8000" },
  { n: "Coral Palace International", c: "Baghdad", cc: "Iraq", ar: "بغداد", s: 5, p: 420000, r: 8.6, a: ["إفطار", "مسبح", "موقف سيارات"], ad: "Zayouna, Baghdad", ph: "+964 1 718 3030" },
  { n: "Royal Tulip Al Rasheed", c: "Baghdad", cc: "Iraq", ar: "بغداد", s: 5, p: 450000, r: 8.8, a: ["إفطار", "سبا", "خدمة الغرف"], ad: "International Zone, Baghdad", ph: "+964 1 718 1166" },
  { n: "Divan Erbil", c: "Erbil", cc: "Iraq", ar: "أربيل", s: 5, p: 350000, r: 9.0, a: ["إفطار", "مسبح", "واي فاي مجاني", "صالة رياضية"], ad: "Gulan Street, Erbil", ph: "+964 66 220 2222" },
  { n: "Erbil Rotana", c: "Erbil", cc: "Iraq", ar: "أربيل", s: 5, p: 330000, r: 8.7, a: ["إفطار", "مسبح", "سبا"], ad: "60 Meter Road, Erbil", ph: "+964 66 222 4000" },
  { n: "Ramada by Wyndham Erbil", c: "Erbil", cc: "Iraq", ar: "أربيل", s: 4, p: 220000, r: 8.3, a: ["إفطار", "واي فاي مجاني", "موقف سيارات"], ad: "Kirkuk Road, Erbil", ph: "+964 66 252 8900" },
  { n: "Grand Erbil Hotel", c: "Erbil", cc: "Iraq", ar: "أربيل", s: 4, p: 190000, r: 8.1, a: ["إفطار", "مسبح"], ad: "60 Meter Road, Erbil", ph: "+964 66 223 9000" },
  { n: "Burj Al Arab Jumeirah", c: "Dubai", cc: "UAE", ar: "دبي", s: 7, p: 3800000, r: 9.8, a: ["شاطئ خاص", "سبا", "خدمة الغرف 24/7", "طائرة هيليكوبتر"], ad: "Jumeirah Beach Road, Dubai", ph: "+971 4 301 7777" },
  { n: "Atlantis The Palm", c: "Dubai", cc: "UAE", ar: "دبي", s: 5, p: 2100000, r: 9.5, a: ["أكواريوم", "مسبح", "شاطئ خاص", "سبا"], ad: "Palm Jumeirah, Dubai", ph: "+971 4 426 2000" },
  { n: "Jumeirah Beach Hotel", c: "Dubai", cc: "UAE", ar: "دبي", s: 5, p: 950000, r: 9.0, a: ["شاطئ", "مسبح", "سبا", "إفطار"], ad: "Jumeirah Beach Road, Dubai", ph: "+971 4 348 0000" },
  { n: "Taj Jumeirah Lakes Towers", c: "Dubai", cc: "UAE", ar: "دبي", s: 5, p: 420000, r: 8.8, a: ["مسبح على السطح", "صالة رياضية", "إفطار"], ad: "JLT, Dubai", ph: "+971 4 492 2300" },
  { n: "Rove Downtown", c: "Dubai", cc: "UAE", ar: "دبي", s: 4, p: 280000, r: 8.9, a: ["مسبح", "صالة ألعاب", "إفطار"], ad: "Sheikh Mohammed bin Rashid Blvd, Dubai", ph: "+971 4 561 7100" },
  { n: "Banana Island Resort Doha", c: "Doha", cc: "Qatar", ar: "الدوحة", s: 5, p: 1300000, r: 9.2, a: ["شاطئ خاص", "سبا", "مطاعم"], ad: "Banana Island, Doha", ph: "+974 4040 6666" },
  { n: "Marriott Marquis City Center Doha", c: "Doha", cc: "Qatar", ar: "الدوحة", s: 5, p: 460000, r: 8.9, a: ["مسبح", "صالة رياضية", "إفطار"], ad: "West Bay, Doha", ph: "+974 4419 5000" },
  { n: "City Centre Rotana Doha", c: "Doha", cc: "Qatar", ar: "الدوحة", s: 4, p: 380000, r: 8.5, a: ["إفطار", "تسوق متصل", "مسبح"], ad: "Conference Centre Street, Doha", ph: "+974 4470 6666" },
  { n: "Four Seasons Hotel Riyadh", c: "Riyadh", cc: "Saudi Arabia", ar: "الرياض", s: 5, p: 780000, r: 9.0, a: ["سبا", "مسبح", "صالة رياضية", "إفطار"], ad: "King Fahd Road, Riyadh", ph: "+966 11 219 8888" },
  { n: "The Ritz-Carlton Riyadh", c: "Riyadh", cc: "Saudi Arabia", ar: "الرياض", s: 5, p: 920000, r: 9.3, a: ["سبا", "حدائق", "مسبح", "إفطار"], ad: "Al Maather Road, Riyadh", ph: "+966 11 802 8888" },
  { n: "Sheraton Riyadh Hotel", c: "Riyadh", cc: "Saudi Arabia", ar: "الرياض", s: 4, p: 320000, r: 8.4, a: ["مسبح", "واي فاي مجاني", "إفطار"], ad: "King Fahd Road, Riyadh", ph: "+966 11 454 3300" },
  { n: "Jeddah Hilton", c: "Jeddah", cc: "Saudi Arabia", ar: "جدة", s: 5, p: 260000, r: 8.6, a: ["شاطئ", "مسبح", "سبا"], ad: "North Corniche, Jeddah", ph: "+966 12 636 0000" },
  { n: "Ciragan Palace Kempinski", c: "Istanbul", cc: "Turkey", ar: "اسطنبول", s: 5, p: 1600000, r: 9.6, a: ["إطلالة البوسفور", "سبا", "مطاعم فاخرة"], ad: "Ciragan Caddesi, Besiktas, Istanbul", ph: "+90 212 326 4646" },
  { n: "Raffles Istanbul", c: "Istanbul", cc: "Turkey", ar: "اسطنبول", s: 5, p: 680000, r: 9.1, a: ["سبا", "مسبح", "صالة رياضية"], ad: "Zorlu Center, Suleyman Seba Cad, Istanbul", ph: "+90 212 924 0200" },
  { n: "Titanic City Taksim", c: "Istanbul", cc: "Turkey", ar: "اسطنبول", s: 4, p: 210000, r: 8.5, a: ["مسبح", "إفطار", "واي فاي مجاني"], ad: "Lampli Hamam Sokak, Taksim, Istanbul", ph: "+90 212 358 0303" },
  { n: "Four Seasons Hotel Amman", c: "Amman", cc: "Jordan", ar: "عمّان", s: 5, p: 350000, r: 8.8, a: ["سبا", "مسبح", "إفطار"], ad: "Al-Kindi Street, Amman", ph: "+962 6 510 8500" },
  { n: "Amman Rotana", c: "Amman", cc: "Jordan", ar: "عمّان", s: 5, p: 300000, r: 8.6, a: ["مسبح", "صالة رياضية", "إفطار"], ad: "Black Iris Street, Amman", ph: "+962 6 520 3333" },
  { n: "Le Gray Beirut", c: "Beirut", cc: "Lebanon", ar: "بيروت", s: 5, p: 420000, r: 8.9, a: ["سبا", "إفطار", "إطلالة البحر"], ad: "Martyr's Square, Beirut", ph: "+961 1 970 555" },
  { n: "Phoenicia Beirut", c: "Beirut", cc: "Lebanon", ar: "بيروت", s: 5, p: 380000, r: 8.7, a: ["شاطئ", "مسبح", "سبا"], ad: "Mina El Hosn, Beirut", ph: "+961 1 369 000" },
  { n: "Marriott Cairo Zamalek", c: "Cairo", cc: "Egypt", ar: "القاهرة", s: 5, p: 180000, r: 8.5, a: ["حدائق", "مسبح", "إفطار"], ad: "15 Saray El Gezira St, Zamalek, Cairo", ph: "+20 2 2728 3000" },
  { n: "Nile Ritz-Carlton", c: "Cairo", cc: "Egypt", ar: "القاهرة", s: 5, p: 260000, r: 8.9, a: ["إطلالة النيل", "سبا", "مسبح"], ad: "1113 Corniche El Nil, Cairo", ph: "+20 2 2577 8888" },
  { n: "The Ritz London", c: "London", cc: "United Kingdom", ar: "لندن", s: 5, p: 1500000, r: 9.4, a: ["شاي بعد الظهيرة", "سبا", "فخامة كلاسيكية"], ad: "150 Piccadilly, London", ph: "+44 20 7493 8181" },
  { n: "Mandarin Oriental Hyde Park", c: "London", cc: "United Kingdom", ar: "لندن", s: 5, p: 1900000, r: 9.3, a: ["سبا", "إطلالة الحديقة", "مطاعم"], ad: "66 Knightsbridge, London", ph: "+44 20 7823 8888" },
  { n: "Premier Inn London", c: "London", cc: "United Kingdom", ar: "لندن", s: 3, p: 95000, r: 8.0, a: ["واي فاي مجاني", "إفطار", "موقع مركزي"], ad: "County Hall, South Bank, London", ph: "+44 333 234 2345" },
  { n: "Hotel Ritz Paris", c: "Paris", cc: "France", ar: "باريس", s: 5, p: 2100000, r: 9.5, a: ["سبا", "مطعم نجمات", "فخامة تاريخية"], ad: "15 Place Vendôme, Paris", ph: "+33 1 43 16 30 30" },
  { n: "Hotel Lotti Paris", c: "Paris", cc: "France", ar: "باريس", s: 4, p: 480000, r: 8.6, a: ["إفطار", "واي فاي مجاني"], ad: "7 Rue de Castiglione, Paris", ph: "+33 1 42 61 42 61" },
  { n: "Hotel Sacher Wien", c: "Vienna", cc: "Austria", ar: "فيينا", s: 5, p: 620000, r: 9.2, a: ["كعكة زاخر الشهيرة", "فخامة تاريخية"], ad: "Philharmonikerstrasse 4, Vienna", ph: "+43 1 512 5570" },
  { n: "Vienna Marriott Hotel", c: "Vienna", cc: "Austria", ar: "فيينا", s: 5, p: 340000, r: 8.7, a: ["مسبح", "صالة رياضية", "إفطار"], ad: "Ringstrasse 1, Vienna", ph: "+43 1 515 18 0" }
];

const HOTEL_CITIES = [
  { ar: "بغداد", en: "Baghdad", code: "BGW", cc: "Iraq" }, { ar: "أربيل", en: "Erbil", code: "EBL", cc: "Iraq" },
  { ar: "دبي", en: "Dubai", code: "DXB", cc: "UAE" }, { ar: "الدوحة", en: "Doha", code: "DOH", cc: "Qatar" },
  { ar: "الرياض", en: "Riyadh", code: "RUH", cc: "Saudi Arabia" }, { ar: "جدة", en: "Jeddah", code: "JED", cc: "Saudi Arabia" },
  { ar: "اسطنبول", en: "Istanbul", code: "IST", cc: "Turkey" }, { ar: "عمّان", en: "Amman", code: "AMM", cc: "Jordan" },
  { ar: "بيروت", en: "Beirut", code: "BEY", cc: "Lebanon" }, { ar: "القاهرة", en: "Cairo", code: "CAI", cc: "Egypt" },
  { ar: "لندن", en: "London", code: "LON", cc: "United Kingdom" }, { ar: "باريس", en: "Paris", code: "CDG", cc: "France" },
  { ar: "فيينا", en: "Vienna", code: "VIE", cc: "Austria" }
];

function hFmt(n) { return Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 0 }) + " د.ع"; }

function hotelCityParse(s) {
  const q = String(s || "").trim();
  if (!q) return null;
  const ql = q.toLowerCase();
  const codeM = q.match(/\(([A-Za-z]{3})\)/);
  const code = codeM ? codeM[1].toUpperCase() : null;
  let best = null, bestScore = 0;
  for (const c of HOTEL_CITIES) {
    let sc = 0;
    if (code && c.code === code) sc = 1000;
    else if (ql.includes(c.en.toLowerCase()) || c.en.toLowerCase().includes(ql) || q.includes(c.ar) || c.ar.includes(q)) sc = Math.max(2, 30 - q.length);
    if (sc > bestScore) { bestScore = sc; best = c; }
  }
  return bestScore > 0 ? best : null;
}

let WORLD_CITIES = null; // فهرس كل مدن العالم: { city, country, iata, lat, lon, ar }
/* بناء فهرس المدن من قاعدة OpenFlights (نفسها في تبويب الطيران):
   مدينة+دولة فريدة، وإحداثيات المطار الأكثر نشاطاً، وأسماء عربية من CITY_ALIAS */
async function worldCityIndex() {
  if (WORLD_CITIES) return WORLD_CITIES;
  const db = await loadFlightDB();
  if (!db || !db.airports) return [];
  const rc = routeCountMap();
  const map = new Map();
  for (const [iata, a] of Object.entries(db.airports)) {
    // Handle both formats
    const city = String(a.city ?? a[1] ?? "").trim();
    const country = String(a.country ?? a[2] ?? "").trim();
    const lat = a.lat ?? a[3];
    const lon = a.lon ?? a[4];
    if (!city) continue;
    const key = `${city}\u0001${country}`;
    let e = map.get(key);
    if (!e) { e = { city, country, iata, lat: Number(lat), lon: Number(lon), rc: 0, ar: "" }; map.set(key, e); }
    const r = rc.get(iata) || 0;
    if (r > e.rc) { e.rc = r; e.iata = iata; e.lat = Number(lat); e.lon = Number(lon); }
  }
  for (const [ar, iata] of Object.entries(CITY_ALIAS)) {
    for (const e of map.values()) {
      if (e.iata === iata) { e.ar = ar; break; }
    }
  }
  WORLD_CITIES = [...map.values()].filter((e) => Number.isFinite(e.lat) && Number.isFinite(e.lon));
  return WORLD_CITIES;
}

function attachHotelCitySuggest(input, list) {
  let active = -1, items = [];
  const close = () => { list.hidden = true; list.innerHTML = ""; active = -1; items = []; };
  const render = () => {
    const html = items.map((it, i) => `
      <div class="suggest-item ${i === active ? "active" : ""}" data-city="${it.iata}">
        <span class="si-code">${it.iata}</span>
        <span class="si-name">${it.ar ? `${hotEsc(it.ar)} — ` : ""}${hotEsc(it.city)} <small>· ${hotEsc(it.country)}</small></span>
      </div>`).join("");
    list.innerHTML = html;
    list.querySelectorAll(".suggest-item").forEach((el, i) =>
      el.addEventListener("mousedown", (e) => { e.preventDefault(); pick(i); }));
    return html;
  };
  const pick = (i) => {
    const it = items[i]; if (!it) return;
    input.value = it.ar || it.city;
    input.dataset.last = input.value;
    input.dataset.arselection = it.ar || "";
    input.dataset.geoq = `${it.city}, ${it.country}`;
    input.dataset.geocountry = it.country;
    input.dataset.gcoord = `${it.lon},${it.lat}`;
    close();
  };
  input.addEventListener("input", async () => {
    const q = input.value.trim();
    if (!q) { close(); return; }
    // أي تعديل يدوي يلغي الوجهة المختارة سابقاً
    if (input.dataset.last !== input.value) {
      delete input.dataset.last; delete input.dataset.arselection;
      delete input.dataset.geoq; delete input.dataset.geocountry; delete input.dataset.gcoord;
    }
    const ql = q.toLowerCase(), qUp = ql.toUpperCase();
    const cites = await worldCityIndex();
    const out = [];
    for (const c of cites) {
      let sc = 0;
      if (c.iata === qUp) sc = 1000;
      else if (c.ar && c.ar.startsWith(q)) sc = 920;
      else if (c.city.toLowerCase() === ql) sc = 880;
      else if (c.city.toLowerCase().startsWith(ql)) sc = 800 - Math.min(30, c.city.length);
      else if (c.ar && c.ar.includes(q)) sc = 520;
      else if (c.city.toLowerCase().includes(ql)) sc = 470 - Math.min(40, c.city.length);
      else if (c.country.toLowerCase().includes(ql)) sc = 300;
      else continue;
      out.push({ c, sc });
    }
    out.sort((a, b) => b.sc - a.sc);
    items = out.slice(0, 9).map((o) => o.c);
    active = items.length ? 0 : -1;
    if (items.length) render();
    list.hidden = false;
  });
  input.addEventListener("keydown", (e) => {
    if (list.hidden) return;
    if (e.key === "ArrowDown") { e.preventDefault(); active = (active + 1) % items.length; render(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); active = (active - 1 + items.length) % items.length; render(); }
    else if (e.key === "Enter") { e.preventDefault(); if (active >= 0) pick(active); }
    else if (e.key === "Escape") { close(); }
  });
  document.addEventListener("click", (e) => { if (!list.contains(e.target) && e.target !== input) close(); });
}

/* اقتراح اسم الفندق — من قاعدة الفنادق المحلية المدمجة (بحث فوري أثناء الكتابة) */
function attachHotelNameSuggest(input, list) {
  let active = -1, items = [];
  const close = () => { list.hidden = true; list.innerHTML = ""; active = -1; items = []; };
  const render = () => {
    list.innerHTML = items.map((h, i) => `
      <div class="suggest-item ${i === active ? "active" : ""}" data-hotel="${i}">
        <span class="si-code">🏨</span>
        <span class="si-name">${hotEsc(h.n)} <small>· ${hotEsc(h.c)}, ${hotEsc(h.cc)}</small></span>
      </div>`).join("");
    list.querySelectorAll(".suggest-item").forEach((el, i) =>
      el.addEventListener("mousedown", (e) => { e.preventDefault(); pick(i); }));
  };
  const pick = (i) => {
    const h = items[i]; if (!h) return;
    input.value = h.n;
    input.dataset.last = h.n;
    close();
  };
  input.addEventListener("input", () => {
    const q = input.value.trim().toLowerCase();
    if (input.dataset.last !== input.value) delete input.dataset.last;
    if (!q) { close(); return; }
    items = HOTEL_DB.filter((h) => (h.n || "").toLowerCase().includes(q)).slice(0, 8);
    active = items.length ? 0 : -1;
    if (items.length) render();
    list.hidden = false;
  });
  input.addEventListener("keydown", (e) => {
    if (list.hidden) return;
    if (e.key === "ArrowDown") { e.preventDefault(); active = (active + 1) % items.length; render(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); active = (active - 1 + items.length) % items.length; render(); }
    else if (e.key === "Enter") { e.preventDefault(); if (active >= 0) pick(active); }
    else if (e.key === "Escape") { close(); }
  });
  document.addEventListener("click", (e) => { if (!list.contains(e.target) && e.target !== input) close(); });
}

let hotelNightsVal = 2; // الليالي المفضّلة للحجز الفندقي — المغادرة تُشتق منها تلقائياً

function autoHotelOut() {
  const inIso = getDateField("hotelIn");
  if (!inIso) return;
  const d = new Date(inIso + "T12:00:00");
  d.setDate(d.getDate() + Math.max(1, Math.min(30, hotelNightsVal)));
  setDateField("hotelOut", toYmd(d));
  cal.ret = getDateField("hotelOut");
  updateHotelNights();
}

function stepHotelNights(delta) {
  const inIso = getDateField("hotelIn");
  if (!inIso) { toast("⚠️ اختر تاريخ الوصول أولاً"); openCalendar("hIn"); return; }
  const outIso = getDateField("hotelOut");
  if (outIso) {
    const n = Math.round((new Date(outIso + "T12:00:00") - new Date(inIso + "T12:00:00")) / 86400000);
    if (n >= 0) hotelNightsVal = n;
  }
  hotelNightsVal = Math.max(1, Math.min(30, hotelNightsVal + delta));
  autoHotelOut();
}

/* عدد ليالي الفندق = الفرق بالأيام بين الوصول والمغادرة (مع مراقبة الحدود)
   تماماً كمؤشر الليالي في تبويب حجز الطيران */
function updateHotelNights() {
  const inIso = getDateField("hotelIn");
  const outIso = getDateField("hotelOut");
  const line = $("hotelNightsLine");
  const val = $("hotelNightsInput");
  const unit = $("hotelNightsUnit");
  const hint = $("hotelNightsHint");
  const mn = $("hotelNightsMinus");
  const pl = $("hotelNightsPlus");
  if (!line || !val) return;
  line.hidden = false;
  const setVal = (n) => {
    if (document.activeElement !== val) val.value = String(n); // لا نمحو ما يكتبه المستخدم أثناء الكتابة
    if (unit) unit.textContent = n === 1 ? "ليلة" : "ليالٍ";
    if (mn) mn.disabled = n <= 1;
    if (pl) pl.disabled = n >= 30;
  };
  if (inIso && outIso) {
    const n = Math.max(1, isoDayDiff(inIso, outIso));
    hotelNightsVal = n;
    setVal(n);
    hint.textContent = `تاريخ المغادرة: ${formatArabicDate(outIso)}`;
  } else if (inIso) {
    setVal(Math.max(1, hotelNightsVal));
    hint.textContent = "حدّد عدد الليالي لتُشتق المغادرة تلقائياً";
  } else {
    setVal(Math.max(1, hotelNightsVal));
    hint.textContent = "اختر تاريخ الوصول أولاً";
  }
}

let hotSel = null; // { h, ref, in, out, nights, rooms, guests, guestName }
let hotResults = []; // قائمة الفنادق المعروضة حالياً (حيّة أو محلية)

function hotelNights() {
  const a = getDateField("hotelIn"), b = getDateField("hotelOut");
  if (!a || !b) return 0;
  return Math.max(0, isoDayDiff(a, b));
}

/* ---------- Geoapify Places — قاعدة فنادق حية (اسم/عنوان كامل/هاتف) ----------
   للحصول على قاعدة أكبر: geocode المدينة → جلب accommodation.hotel في دائرة 5كم
   والنتائج تُخزَّن محلياً 30 يوماً. التعريف (النجوم/السعر/التقييم/المرافق) تقديري
   للتجربة لأن Geoapify لا يوفّر أسعاراً — الاسم والعنوان والهاتف حقيقية. */
const GEO_KEY = "cee249e0b0cb4959967b9cb15107d5a3";
/* إصدار 3: أسماء وعناوين الفنادق لاتينية (إنجليزية) حصراً — lang=en + نسخ صوتي
   محلي؛ أي كاش سابق يعرض أسماء محلية (عربية) أو بلا إحداثيات يُتجاهل تلقائياً */
const GEO_STORE = "kashfi_geo_hotels_v3";
const GEO_TTL = 30 * 24 * 3600 * 1000;

/* خريطة Geoapify الثابتة الخاصة بالفندق (حسب إحداثياته) — بدل صورة ثابتة واحدة
   لجميع الفنادق. الفنادق الثابتة بلا إحداثيات تعود للصورة الاحتياطية. */
function hotelMapUrl(h) {
  if (!h || !Number.isFinite(h.lat) || !Number.isFinite(h.lon)) return "assets/img/htl_map.png";
  return "https://maps.geoapify.com/v1/staticmap"
    + "?style=osm-bright-smooth&width=600&height=400"
    + `&center=lonlat:${h.lon},${h.lat}&zoom=16`
    + `&marker=lonlat:${h.lon},${h.lat};type:awesome;color:%23bb3f73;size:medium;icon:hotel`
    + `&apiKey=${GEO_KEY}`;
}

/* إحداثيات مدينة فندقٍ بلا إحداثيات — بالبحث في فهرس مدن المطارات
   (باسم المدينة العربي أو الإنجليزي) */
function lookupCityCoords(h) {
  if (!h) return null;
  if (!WORLD_CITIES || !WORLD_CITIES.length) return null;
  const names = [h.ar, h.c, (h.ad || "").split(",")[0]].filter(Boolean)
    .map((v) => String(v).trim().toLowerCase());
  for (const nm of names) {
    const hit = WORLD_CITIES.find((w) =>
      (w.ar && String(w.ar).toLowerCase() === nm) || (w.city && String(w.city).toLowerCase() === nm));
    if (hit) return { lat: hit.lat, lon: hit.lon };
  }
  return null;
}

/* ضمان إحداثيات لكل فندق يصل إلى بطاقة الحجز — حتى لا تُستخدم صورة خريطة ثابتة:
   إحداثيات الفندق نفسه ← وسط المدينة الجغرافي ← فهرس المدن، مع إزاحة صغيرة متدرجة
   بين فنادق المدينة الواحدة حتى تختلف خرائطها قليلاً وتظهر علاماتها متباعدة */
function attachHotelCoords(h, i, center) {
  if (h && Number.isFinite(h.lat) && Number.isFinite(h.lon)) return h;
  const base = (center && Number.isFinite(center.lat) && Number.isFinite(center.lon))
    ? center : lookupCityCoords(h);
  if (!base) return h; /* لا إحداثيات البتة — حالة نادرة جداً (ستُستخدم الصورة الاحتياطية) */
  const off = (i % 6) * 0.0012; /* ~130م تقريباً بين فنادق المدينة نفسها */
  return Object.assign({}, h, { lat: base.lat + off, lon: base.lon + off });
}

/* نسخ صوتي عربي ← لاتيني لضمان عرض أسماء/عناوين الفنادق بالإنجليزية حصراً حتى
   حين لا يوفّر Geoapify اسماً إنجليزياً (فهو يُرجع الاسم المحلي) */
const AR_LAT = {
  "ء": "", "أ": "a", "إ": "i", "آ": "a", "ا": "a", "ب": "b", "ت": "t", "ث": "th",
  "ج": "j", "ح": "h", "خ": "kh", "د": "d", "ذ": "th", "ر": "r", "ز": "z", "س": "s",
  "ش": "sh", "ص": "s", "ض": "d", "ط": "t", "ظ": "z", "ع": "a", "غ": "gh", "ف": "f",
  "ق": "q", "ك": "k", "ل": "l", "م": "m", "ن": "n", "ه": "h", "و": "w", "ي": "y",
  "ى": "y", "ة": "a", "ئ": "i", "ؤ": "u", "پ": "p", "چ": "ch", "ژ": "zh", "ک": "k",
  "گ": "g", "ی": "y", "ڤ": "v", "ھ": "h", "ہ": "h", "ە": "a", "ې": "e"
};
function latinizeHotelText(t) {
  if (!t) return t;
  let s = String(t).normalize("NFKC");
  s = s.replace(/[٠-٩۰-۹]/gu, (d) => String("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹".indexOf(d) % 10));
  s = s.replace(/[\u064B-\u0652\u0670\u0640]/gu, ""); /* التشكيل وألف المدّ */
  s = s.replace(/فندق/gu, "Hotel"); /* "فندق" → Hotel */
  s = s.replace(/[ء-ي\u0679\u067E\u0686\u0698\u06A9\u06AF\u06CC\u06C1\u06D5]/gu, (ch) => AR_LAT[ch] || "");
  s = s.replace(/[\u06D4\u060C\u061B]/gu, " "); /* نقطة/فاصلة/فاصلة منقوطة عربية */
  s = s.replace(/[\u200C\u200D]/gu, ""); /* رموز التحكم */
  return s.replace(/\s+/gu, " ").trim();
}
/* تكبير أول حرف من كل كلمة — ليظهر الاسم/العنوان المنسوخ بمظهر إنجليزي لائق */
function capLaz(t) {
  if (!t) return t;
  return String(t).split(" ").map((w) => w ? w.charAt(0).toUpperCase() + w.slice(1) : w).join(" ");
}

function geoCache() {
  try { return JSON.parse(localStorage.getItem(GEO_STORE) || "{}"); } catch { return {}; }
}
function geoCacheSave(c) {
  try { localStorage.setItem(GEO_STORE, JSON.stringify(c)); } catch { /* سعة ممتلئة */ }
}

const CITY_BASE_PRICE = {
  Iraq: [150000, 450000], UAE: [350000, 1400000], Qatar: [280000, 900000],
  "Saudi Arabia": [200000, 700000], Turkey: [120000, 550000], Jordan: [130000, 400000],
  Lebanon: [150000, 450000], Egypt: [75000, 220000], "United Kingdom": [400000, 1500000],
  France: [350000, 1200000], Austria: [380000, 850000], Germany: [300000, 900000],
  "United States": [350000, 1500000], Italy: [300000, 1100000], Spain: [250000, 900000]
};
const GEO_AMEN = ["إفطار", "واي فاي مجاني", "خدمة الغرف", "تكييف"];

async function geoGeocode(q) {
  const url = `https://api.geoapify.com/v1/geocode/search?text=${encodeURIComponent(q)}&format=json&limit=1&lang=en&apiKey=${GEO_KEY}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error("geocode HTTP " + resp.status);
  const j = await resp.json();
  const f = j.results && j.results[0];
  if (!f) throw new Error("no geocode result");
  return { lat: f.lat, lon: f.lon, city: f.city || q, country: f.country || "" };
}

function estHotelMeta(country) {
  const [lo, hi] = CITY_BASE_PRICE[country] || [150000, 700000];
  const p = Math.round((lo + Math.random() * (hi - lo)) / 1000) * 1000;
  const s = 3 + Math.floor(Math.random() * 3);          // 3-5 نجوم
  const r = Math.round((7.6 + Math.random() * 2) * 10) / 10; // 7.6-9.6
  return { p, s, r };
}

function geoAddr(pr) {
  if (pr.address_line1) return pr.address_line2 ? `${pr.address_line1}, ${pr.address_line2}` : pr.address_line1;
  return pr.formatted || "";
}

async function geoCityHotels(cityAr, query, coords, countryHint) {
  const cache = geoCache();
  const cached = cache[cityAr];
  /* لا نُعيد كاشاً قديماً إلا إذا كانت كل فنادقه تحمل إحداثيات (الخريطة الثابتة الخاصة به) */
  if (cached && Date.now() - cached.at < GEO_TTL && Array.isArray(cached.hotels)
      && cached.hotels.every((h) => Number.isFinite(h.lat) && Number.isFinite(h.lon))) {
    return cached.hotels;
  }
  /* إذا وُجدت إحداثيات من فهرس المطارات المدمج نستخدمها مباشرة
     (أدق وأوفر لرصيد Geoapify) وإلا نجري ترميزاً جغرافياً */
  const geo = coords
    ? { lat: coords.lat, lon: coords.lon, city: cityAr || query, country: countryHint || "" }
    : await geoGeocode(query);
  const url = `https://api.geoapify.com/v2/places?categories=accommodation.hotel`
    + `&filter=circle:${geo.lon},${geo.lat},5000&limit=20&lang=en&apiKey=${GEO_KEY}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error("places HTTP " + resp.status);
  const j = await resp.json();
  const hotels = (j.features || []).map((f) => {
    const pr = f.properties || {};
    const m = estHotelMeta(geo.country);
    const gc = (f.geometry && Array.isArray(f.geometry.coordinates)) ? f.geometry.coordinates : [];
    const rawName = pr.name || "Hotel";
    return {
      n: capLaz(latinizeHotelText(rawName)), /* اسم لاتيني (إنجليزي) حصراً */
      nRaw: rawName, /* الاسم الأصلي — للبحث المطابق بأي لغة */
      c: capLaz(latinizeHotelText(geo.city || cityAr)),
      cc: geo.country || "",
      ar: cityAr,
      s: m.s, p: m.p, r: m.r,
      a: GEO_AMEN.slice(0, 2 + Math.floor(Math.random() * 3)),
      ad: capLaz(latinizeHotelText(geoAddr(pr))), /* عنوان لاتيني (إنجليزي) حصراً */
      ph: (pr.contact && pr.contact.phone) || "",
      lat: Number(gc[1]), /* إحداثيات الفندق — للخريطة الثابتة الخاصة به */
      lon: Number(gc[0]),
    };
  }).filter((h) => h.n && h.n !== "Hotel" && h.ad);
  cache[cityAr] = { at: Date.now(), hotels };
  geoCacheSave(cache);
  return hotels;
}

document.addEventListener("DOMContentLoaded", () => {
  attachHotelCitySuggest($("hotelCity"), $("hotelCitySuggest"));
  attachHotelNameSuggest($("hotelName"), $("hotelNameSuggest"));
  worldCityIndex().catch(() => {}); // تحميل مسبق لفهرس المدن (اقتراح فوري)

  /* مؤشر عدد الليالي — محدد أنيق يتوسط تاريخي الوصول والمغادرة
     (مطابق تماماً لمؤشر الليالي في تبويب حجز الطيران) */
  $("hotelNightsMinus").addEventListener("click", () => stepHotelNights(-1));
  $("hotelNightsPlus").addEventListener("click", () => stepHotelNights(1));
  $("hotelNightsInput").addEventListener("input", (e) => {
    const cleaned = e.target.value.replace(/\D/g, "");
    e.target.value = cleaned;
    let n = parseInt(cleaned || Math.max(1, hotelNightsVal), 10);
    if (n < 1) n = 1;
    if (n > 30) n = 30;
    hotelNightsVal = n;
    autoHotelOut();
  });
  $("hotelNightsInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("hotelNightsInput").blur(); }
  });
  $("hotelNightsInput").addEventListener("blur", () => {
    const v = parseInt($("hotelNightsInput").value.replace(/\D/g, "") || String(Math.max(1, hotelNightsVal)), 10);
    hotelNightsVal = Math.max(1, Math.min(30, v));
    autoHotelOut();
  });
  updateHotelNights();

  $("searchHotelsBtn").addEventListener("click", async () => {
    const btn = $("searchHotelsBtn");
    if (btn.classList.contains("busy")) return;
    const q = ($("hotelCity").value || "").trim();
    if (!q) { toast("⚠️ اكتب مدينة الوجهة"); return; }
    const nameQ = ($("hotelName").value || "").trim().toLowerCase();
    const inp = $("hotelCity");
    const city = hotelCityParse(q);
    /* تحديد الوجهة للترميز الجغرافي (وسط المدينة)، مع إحداثيات المطار كاحتياطي */
    let arName = inp.dataset.arselection || q;
    let geoQuery = "", fallbackCoords = null, fallbackCountry = "";
    if (inp.dataset.last === inp.value && inp.dataset.geoq && inp.dataset.gcoord) {
      geoQuery = inp.dataset.geoq;
      fallbackCountry = inp.dataset.geocountry || "";
      const [lon, lat] = inp.dataset.gcoord.split(",").map(Number);
      fallbackCoords = { lon, lat };
    } else {
      const db = await loadFlightDB();
      const ap = (db && db.airports) ? db.airports : null;
      const aliasA = CITY_ALIAS[q] ? (ap ? ap[CITY_ALIAS[q]] : null) : null;
      if (aliasA) {
        geoQuery = `${aliasA[1]}, ${aliasA[2]}`;
        fallbackCountry = aliasA[2] || "";
        fallbackCoords = { lon: Number(aliasA[4]), lat: Number(aliasA[3]) };
      } else if (city) {
        geoQuery = `${city.en}, ${city.cc || ""}`;
      } else {
        geoQuery = q;
      }
    }
    btn.classList.add("busy"); btn.disabled = true;
    const sec = $("hotel-results");
    sec.hidden = false;
    setTimeout(() => sec.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    $("hotelsList").innerHTML = "";
    $("hotelsEmpty").hidden = true;
    const srcEl = $("hotelsSource"); if (srcEl) srcEl.hidden = true;
    const ldr = $("hotelLoading"); if (ldr) ldr.hidden = false;
    const nights = Math.max(1, hotelNights() || 1);
    const rooms = Math.max(1, parseInt($("hRooms").value || "1", 10));
    let list = [], source = "local";
    try {
      list = await geoCityHotels(arName, geoQuery, null, ""); // ترميز جغرافي → وسط المدينة
      if (!list.length) throw new Error("geo empty");
      source = "geoapify";
    } catch {
      try {
        if (fallbackCoords) {
          list = await geoCityHotels(arName, geoQuery, fallbackCoords, fallbackCountry);
          if (list.length) source = "geoapify";
        }
      } catch { list = []; }
      if (!list.length) list = city ? HOTEL_DB.filter((h) => h.ar === arName) : [];
    }
    /* البحث باسم الفندق — يُصفّي القائمة الحية/المحلية، وإن لم يجد نرجع لقاعدة
       الفنادق المحلية المدمجة (اسم مطابق داخل نفس الوجهة) */
    if (nameQ) {
      const m = (v) => String(v || "").toLowerCase().includes(nameQ);
      let flt = list.filter((h) => m(h.n) || m(h.nRaw) || m(h.ad) || m(h.c));
      if (!flt.length) {
        flt = HOTEL_DB.filter((h) => m(h.n) && (h.ar === arName || h.c.toLowerCase() === q.toLowerCase()));
        if (flt.length) source = "local";
      }
      list = flt;
    }
    if (ldr) ldr.hidden = true;
    /* ضمان إحداثيات كل فندق قبل التقديم والاختيار — حتى فنادق القاعدة المحلية
       تُرسم على خريطة مدينتها بدل صورة ثابتة واحدة */
    list = (list || []).map((h, i) => attachHotelCoords(h, i, fallbackCoords || (city && Number.isFinite(city.lat) ? city : null)));
    hotResults = list;
    if (srcEl) {
      srcEl.textContent = source === "geoapify"
        ? "🌐 نتائج حية من Geoapify — الاسم والعنوان الكامل ورقم الهاتف حقيقية، والنجوم والسعر التقديري للغاية التجريبية."
        : (list.length ? "📚 قاعدة محلية مدمجة (تعذّر الاتصال بالخدمة الحية)." : "");
      srcEl.hidden = !list.length;
    }
    $("hotelsEmpty").hidden = list.length > 0;
    if (!list.length) {
      if (nameQ) {
        $("hotelsEmptyTitle").textContent = "لا توجد فنادق بهذا الاسم في الوجهة";
        $("hotelsEmptyMsg").textContent = `لم نعثر على فندق باسمه "${$("hotelName").value.trim()}" داخل "${arName || q}". جرّب تهجئة مختلفة، أو اترك حقل اسم الفندق فارغاً لعرض كل فنادق الوجهة.`;
      } else {
        $("hotelsEmptyTitle").textContent = "لا توجد فنادق لهذه الوجهة";
        $("hotelsEmptyMsg").textContent = "لم تُرجع Geoapify فنادق في هذه المدينة بالذات. جرّب كتابة الاسم بالإنجليزية أو اختر اقتراحاً من القائمة — فأغلب الوجهات السياحية الكبرى (بانكوك، كوالالمبور، أنطاليا…) متوفرة عادةً.";
      }
    }
    $("hotelsList").innerHTML = list.map((h, i) => `
      <div class="hotel-card">
        <div class="hc-head">
          <div>
            <div class="hc-name">${hotEsc(h.n)} <span class="hc-stars">${"★".repeat(h.s)}</span></div>
            <div class="hc-meta">📍 ${hotEsc(h.c)}, ${hotEsc(h.cc)} — ${h.ad}</div>
            ${h.ph ? `<div class="hc-meta">📞 ${hotEsc(h.ph)}</div>` : ""}
          </div>
          <span class="hc-rating">⚡ تقييم ${h.r}</span>
        </div>
        <div class="hc-amen">${h.a.map((x) => `<span>${hotEsc(x)}</span>`).join("")}</div>
        <div class="hc-foot">
          <div class="hc-price">${hFmt(h.p)} <small>لليلة الواحدة · إجمالي ${nights} ${nights === 1 ? "ليلة" : "ليالٍ"} ≈ ${hFmt(h.p * nights)}</small></div>
          <button type="button" class="btn btn-primary" data-hotel="${i}">اختيار هذا الفندق</button>
        </div>
      </div>`).join("");
    btn.classList.remove("busy"); btn.disabled = false;
  });

  $("hotelsList").addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("button[data-hotel]");
    if (!b) return;
    const h = hotResults[+b.dataset.hotel];
    if (!h) return;
    const inIso = getDateField("hotelIn");
    if (!inIso) { toast("⚠️ اختر تاريخ الوصول أولاً"); return; }
    if (!getDateField("hotelOut")) autoHotelOut();
    const nights = Math.max(1, hotelNights() || 1);
    const rooms = Math.max(1, parseInt($("hRooms").value || "1", 10));
    const guests = Math.max(1, parseInt($("hGuests").value || "1", 10));
    hotSel = { h, res: tktDigits(6), bid: tktDigits(9), checkIn: inIso, checkOut: getDateField("hotelOut"), nights, rooms, guests };
    const bsum = $("hotel-booking");
    bsum.hidden = false;
    $("hs-ref").textContent = hotSel.res;
    $("hs-hotel").textContent = `${h.n} (${"★".repeat(h.s)})`;
    $("hs-city").textContent = `${h.c}, ${h.cc}`;
    $("hs-in").textContent = formatArabicDate(hotSel.checkIn);
    $("hs-out").textContent = formatArabicDate(hotSel.checkOut);
    $("hs-nights").textContent = `${hotSel.nights} ${hotSel.nights === 1 ? "ليلة" : "ليالٍ"}`;
    $("hs-rooms").textContent = `${hotSel.rooms} غرفة / ${hotSel.guests} نزلاء`;
    $("hs-total").textContent = hFmt(h.p * hotSel.nights * hotSel.rooms);
    $("hotelGuestBox").hidden = false;
    syncGuestInputs(); /* خانات أسماء النزلاء وفق العدد المختار */
    setTimeout(() => bsum.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
  });

  $("genHotelVoucherBtn").addEventListener("click", () => {
    if (!hotSel) return;
    const name = ($("hotelGuest").value || "").trim();
    if (!name) { toast("⚠️ اكتب اسم القائد (أول النزلاء)"); return; }
    /* خانة مستقلة لكل نزيل حسب العدد المختار — الاسم لا يُقسَّم إطلاقاً */
    const inputs = [document.getElementById("hotelGuest")];
    for (let i = 2; i <= hotSel.guests; i++) {
      const el = document.getElementById("hotelGuest" + i);
      if (el) inputs.push(el);
    }
    const gNames = inputs.map((el) => (el ? (el.value || "").trim() : ""));
    const emptyIdx = gNames.findIndex((v) => !v);
    if (hotSel.guests > 1 && emptyIdx >= 0) {
      toast(`⚠️ اكتب أسماء جميع النزلاء — الخانة الفارغة: ${GT_ORD[emptyIdx] || (emptyIdx + 1)}`);
      return;
    }
    hotSel.guestName = gNames[0];
    hotSel.guestNames = gNames;
    /* مهم: إظهار القسم قبل التعبئة — fitCell/wrapLines يقيسان بعرض الخلايا
       الفعلي (getBoundingClientRect) وإلا كان العرض 0 فيُتخطّيان ولا يُطبَّق
       إصلاح الالتفاف على العنوان فيتكرر قصّ آخر كلمة في الـ PDF */
    $("hotel-voucher").hidden = false;
    fillHotelVoucher();
    setTimeout(() => $("hotel-voucher").scrollIntoView({ behavior: "smooth", block: "start" }), 80);
  });

  $("regenHotelBtn").addEventListener("click", () => {
    if (!hotSel) return;
    hotSel.res = tktDigits(6); /* رقم الحجز: 6 خانات أرقام فقط */
    hotSel.bid = tktDigits(9); /* رمز الحجز: 9 خانات أرقام فقط */
    $("hs-ref").textContent = hotSel.res;
    $("hv-ref").textContent = hotSel.res;
    $("hv-bid").textContent = hotSel.bid;
    toast("🎲 تم توليد رقم حجز (6 أرقام) ورمز حجز (9 أرقام) جديدين");
  });

  $("cancelHotelBtn").addEventListener("click", () => {
    hotSel = null;
    $("hotel-booking").hidden = true;
    $("hotel-voucher").hidden = true;
    $("hotelGuestBox").hidden = true;
  });

  /* تعبئة ورقة إثبات الحجز (LTR · تصميم بطاقات وكالة السفر المرجعية) */
  const hotelRoomTypeName = (g) =>
    g >= 4 ? "FAMILY ROOM" : g === 3 ? "STANDARD TRIPLE ROOM" : g === 2 ? "STANDARD DOUBLE ROOM" : "STANDARD SINGLE ROOM";
  /* تصغير خط القيمة الطويلة تلقائياً كي تبقى ضمن عدد الأسطر المسموح داخل
     خلية بارتفاع ثابت (لأن html2canvas يمدّد الصف حسب المحتوى ولا يقصّه
     أفقياً الكلمة الأخيرة إذا التصقت بحافة الخلية مع overflow:hidden)
     — نُثبّت عرض الكتابة على 96% من الخلية ونقيس ضمن 88% منه، فيبقى
     هامش أمان دائماً في نهاية السطر الأخير فلا يُقصّ أي حرف
     — تُستدعى بعد تعبئة القسيمة وقبل توليد الـ PDF */
  function fitCell(id, maxLines) {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.display = "block"; el.style.width = ""; el.style.fontSize = ""; el.style.lineHeight = "";
    const avail = el.getBoundingClientRect().width || 0;
    if (!avail) return;
    el.style.width = Math.floor(avail * 0.96) + "px"; // عرض الناتج النهائي (مع هامش أمان)
    let size = parseFloat(getComputedStyle(el).fontSize) || 14.67;
    while (size > 6) {
      const lh = size * 1.2;
      el.style.width = Math.floor(avail * 0.88) + "px"; // قياس أضيق: يقيس html2canvas تقريباً هكذا
      el.style.fontSize = size + "px";
      el.style.lineHeight = "1.2";
      const lines = Math.max(1, Math.ceil(el.offsetHeight / lh));
      if (lines <= maxLines) break;
      size -= 0.25;
    }
    el.style.width = Math.floor(avail * 0.96) + "px"; // عرض الناتج: أوسع من القياس بهامش أمان
  }

  /* لفّ النص يدوياً إلى أسطر كاملة الكلمات، وإخراج كل سطر كعنصر <div> مستقل
     ضمن حد أمان 90% من عرض الخلية. السبب: html2canvas 1.4.1 يعيد لفّ النص
     بمقاييس قياسٍ أضيق من المتصفح ثم يقصّ ذيل الكلمة عند حدود العنصر، فتختفي
     آخر كلمة/حروف من كل سطر. بإخراج الأسطر مسبقاً كعناصر قصيرة منفصلة لا
     يعيد html2canvas اللفّ، فيرسم كل سطر كاملاً بلا أي قصّ.
     قياس الأسطر يتم عبر span كاشف حقيقي (محرك التخطيط نفسه) وليس canvas،
     لأن قياس canvas غير موثوق مع خطوط غير معتمدة منخفضة المستوى */
  function wrapLines(id, maxLines) {
    const el = document.getElementById(id);
    if (!el) return;
    const full = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (!full) return;
    el.style.display = "block"; /* أولا: حتى يقيس getBoundingClientRect عرض الخلية وليس عرض النص السطري */
    el.style.whiteSpace = "normal";
    el.style.width = "";
    el.style.fontSize = "";
    el.style.lineHeight = "";
    const avail = el.getBoundingClientRect().width || 0;
    if (!avail) return;
    const probe = document.createElement("span");
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style.whiteSpace = "nowrap";
    document.body.appendChild(probe);
    const gcs = getComputedStyle(el);
    probe.style.fontFamily = gcs.fontFamily;
    probe.style.fontWeight = gcs.fontWeight;
    probe.style.fontStyle = gcs.fontStyle;
    probe.style.fontSize = gcs.fontSize;
    const measure = (t) => { probe.textContent = t; return probe.getBoundingClientRect().width; };
    let size = parseFloat(gcs.fontSize) || 14.67;
    const words = full.split(" ");
      const maxW = avail * 0.9; /* حد أمان: لا سطر يتجاوز 90% من عرض الخلية */
    const wrap = () => {
      probe.style.fontSize = size + "px";
      const out = []; let cur = "";
      for (const w of words) {
        const t = cur === "" ? w : cur + " " + w;
        if (measure(t) <= maxW) cur = t;
        else { if (cur) out.push(cur); cur = w; }
      }
      if (cur) out.push(cur);
      return out;
    };
    let lines;
    while (size > 6) {
      lines = wrap();
          if (lines.length <= maxLines) break;
          size -= 0.25;
    }
    probe.remove();
    el.style.fontSize = size + "px";
    el.style.lineHeight = Math.round(size * 1.35 * 10) / 10 + "px"; /* بكسل صريح: html2canvas يتجاهل المضاعف مع العربية */
    el.textContent = "";
    lines.forEach((t) => {
      const ln = document.createElement("div");
      ln.style.fontSize = size + "px";
      ln.style.lineHeight = Math.round(size * 1.35 * 10) / 10 + "px";
      ln.textContent = t;
      el.appendChild(ln);
    });
    el.setAttribute("data-lines", String(lines.length));
  }

  /* خانات أسماء النزلاء حسب العدد المختار — خانة مستقلة لكل نزيل (لا تقسيم):
     أول الخانات (hotelGuest) ثابتة في HTML، والبقية تُضاف/تُحذف هنا تلقائياً. */
  const GT_ORD = ["الأول (القائد)", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع"];
  function syncGuestInputs() {
    const box = document.getElementById("hotelGuestRows");
    if (!box) return;
    const count = Math.max(1, Math.min(9, parseInt(($("hGuests").value || "1"), 10) || 1));
    /* نحتفظ بما كتبه المستخدم قبل إعادة البناء حتى لا تُفقد القيم عند زيادة/نقص العدد */
    const values = [...box.querySelectorAll("input")].map((el) => el.value);
    box.innerHTML = "";
    for (let i = 1; i <= count; i++) {
      const row = document.createElement("div");
      row.className = "pn-row";
      const inp = document.createElement("input");
      inp.type = "text";
      inp.id = i === 1 ? "hotelGuest" : "hotelGuest" + i; /* أول خانة بمعرّفها الأصلي (القائد) */
      inp.className = "pn-name guest-input";
      inp.placeholder = "اسم النزيل " + GT_ORD[i - 1] + "…";
      inp.autocomplete = "off";
      if (values[i - 1]) inp.value = values[i - 1];
      row.appendChild(inp);
      /* زر حذف هذا النزيل — متاح ما دام هناك أكثر من نزيل */
      if (count > 1) {
        const del = document.createElement("button");
        del.type = "button";
        del.className = "pn-del";
        del.setAttribute("aria-label", "حذف النزيل " + GT_ORD[i - 1]);
        del.title = "حذف النزيل " + GT_ORD[i - 1];
        del.textContent = "✕";
        del.addEventListener("click", () => {
          const remaining = [...box.querySelectorAll("input")].map((el) => el.value);
          remaining.splice(i - 1, 1); /* يحذف هذا النزيل بالذات ويرقّم الباقي من جديد */
          const hg = $("hGuests");
          if (hg) hg.value = String(Math.max(1, count - 1));
          syncGuestInputs();
          const inputs = [...box.querySelectorAll("input")];
          remaining.forEach((v, j) => { if (inputs[j]) inputs[j].value = v; });
        });
        row.appendChild(del);
      }
      box.appendChild(row);
    }
    if (hotSel) {
      hotSel.guests = count;
      const bsum = $("hotel-booking");
      if (bsum && !bsum.hidden && hotSel.rooms) $("hs-rooms").textContent = `${hotSel.rooms} غرفة / ${hotSel.guests} نزلاء`;
    }
  }
  $("hGuests").addEventListener("input", syncGuestInputs);
  /* زر ＋ إضافة نزيل — يزيد العدد حتى 9 ويركّز على الخانة الجديدة */
  $("guestAddBtn").addEventListener("click", () => {
    const hg = $("hGuests");
    const count = Math.max(1, Math.min(9, parseInt((hg ? hg.value : "1") || "1", 10) || 1));
    if (count >= 9) { toast("⚠️ الحد الأقصى 9 نزلاء"); return; }
    if (hg) hg.value = String(count + 1);
    syncGuestInputs();
    const el = document.getElementById("hotelGuest" + (count + 1));
    if (el) { el.focus(); el.scrollIntoView({ behavior: "smooth", block: "center" }); }
  });
  syncGuestInputs();

  function fillHotelVoucher() {
    const s = hotSel, h = s.h;
    /* أسماء النزلاء كما كتبها المستخدم بالضبط — من خانة مستقلة لكل نزيل،
       بلا تقسيم ولا عكس ولا تغيير حالة: القائد هو اسم الخانة الأولى كاملاً */
    const guestNames = Array.isArray(s.guestNames) ? s.guestNames.filter(Boolean) : [];
    const d = new Date();
    const ddmmyyyy = `${String(d.getDate()).padStart(2, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}-${d.getFullYear()}`;
    $("hv-hotel").textContent = h.n.toUpperCase();
    $("hv-addr").textContent = h.ad;
    $("hv-phone").textContent = h.ph || "—";
    /* خريطة Geoapify الثابتة حسب إحداثيات الفندق — تُخفى صورة الخريطة فوراً ويظهر
    مؤشر تحميل حتى تكتمل الخريطة الفعلية (لا ومضة للصورة الثابتة) */
    const mimg = $("hv-map");
    if (mimg) {
      const ldrEl = $("hv-map-loader"), failEl = $("hv-map-fail");
      const showFail = () => { if (ldrEl) ldrEl.hidden = true; if (failEl) failEl.hidden = false; mimg.hidden = true; };
      const url = hotelMapUrl(h);
      if (url.indexOf("staticmap") < 0) { showFail(); return; } /* بلا إحداثيات: رسالة، لا صورة ثابتة */
      mimg.hidden = true;
      if (ldrEl) ldrEl.hidden = false;
      if (failEl) failEl.hidden = true;
      mimg.onload = () => {
        if (ldrEl) ldrEl.hidden = true;
        if (failEl) failEl.hidden = true;
        mimg.hidden = false;
      };
      mimg.onerror = showFail;
      mimg.src = url;
    }
    $("hv-guest").textContent = guestNames.length ? guestNames[0] : "—";
    /* كل ضيف في سطر مستقل بنفس الترتيب الذي كتبه المستخدم — القائد أولاً */
    const escHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    $("hv-guest2").innerHTML = (guestNames.length ? guestNames : ["—"]).map((g) => `<div>${escHtml(g)}</div>`).join("");
    $("hv-ref").textContent = s.res; /* رقم الحجز: 6 خانات أرقام فقط */
    $("hv-bid").textContent = s.bid; /* رمز الحجز: 9 خانات أرقام فقط */
    $("hv-rdate").textContent = ddmmyyyy;
    $("hv-in").textContent = s.checkIn || "—";
    $("hv-out").textContent = s.checkOut || "—";
    $("hv-nights").textContent = String(s.nights);
    $("hv-rooms").textContent = String(s.rooms);
    $("hv-rtype").textContent = hotelRoomTypeName(s.guests);
    $("hv-meal").textContent = "No meals included";
    $("hv-pax").textContent = String(s.guests);
    /* اسم الفندق: حتى سطرين بحجم مناسب. العنوان: نلّفه يدوياً (wrapLines) حتى
       4 أسطر بلا قصّ، ثم نمدّد ارتفاع خلية القيمة فعلياً إذا تجاوز المحتوى
       ارتفاعها الحالي (المقارنة بوحدات CSS px متطابقة — وليس بوحدة الصفحة) */
    fitCell("hv-hotel", 2);
    wrapLines("hv-addr", 4);
    const addrEl = $("hv-addr");
    const tdAddr = addrEl.closest(".htl-t1v td");
    if (tdAddr) {
      const curH = parseFloat(getComputedStyle(tdAddr).height) || 56.7;
      const needH = Math.ceil(addrEl.getBoundingClientRect().height) + 12; /* هوامش تنفّس */
      if (needH > curH) tdAddr.style.height = needH + "px";
    }
  }

  $("pdfHotelBtn").addEventListener("click", async () => {
    if (!hotSel) return;
    try {
      toast("⏳ جاري تجهيز إثبات الحجز PDF…");
      await new Promise((r) => setTimeout(r, 120)); /* فرصة لتطبيق العرض قبل الالتقاط */
      /* تثبيت الدقة بين التوليدات: بانتظار اكتمال تحميل خطوط الويب (Cairo/Harir)
         حتى لا يلتقط html2canvas بنسخة احتياطية بمقاييس مختلفة (سبب تذبذب ±3/+8) */
      if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (e) {} }
      /* انتظار اكتمال تحميل خريطة Geoapify الخاصة بالفندق حتى لا تُلتقط فارغة/ناقصة */
      const mimg = $("hv-map");
      if (mimg && mimg.src && mimg.src.indexOf("staticmap") >= 0 && !mimg.complete) {
        await new Promise((r) => { mimg.addEventListener("load", r, { once: true }); mimg.addEventListener("error", r, { once: true }); });
      }
      const sheet = document.querySelector(".htl-sheet");
      const canvas = await html2canvas(sheet, { scale: 2, backgroundColor: "#ffffff", useCORS: true, logging: false });
      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF("p", "mm", "a4");
      const imgData = canvas.toDataURL("image/jpeg", 0.95);
      /* تُركَّب الصورة من حافة الصفحة (y=0) تماماً كالبطاقات المرجعية،
         دون أي هوامش علوية/سفلية مضافة — الصفائح المتعددة تُقصّ مباشرة */
      const imgW = 210, imgH = (canvas.height * imgW) / canvas.width;
      const pageH = 297;
      let k = 0;
      while (k * pageH < imgH - 1) {
        if (k > 0) pdf.addPage();
        pdf.addImage(imgData, "JPEG", 0, -k * pageH, imgW, imgH);
        k++;
      }
      const info = "/Title (Hotel Booking Confirmation)"
        + "\n/Creator (Apache FOP Version 2.3)"
        + "\n/Producer (Apache FOP Version 2.3)";
      let out = pdf.output();
      out = out.replace(/\/Producer \(jsPDF [^)]*\)/, info);
      const arr = new Uint8Array(out.length);
      for (let i = 0; i < out.length; i++) arr[i] = out.charCodeAt(i) & 0xff;
      const blob = new Blob([arr], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Hotel ${hotSel.h.n.replace(/[\\/:*?"<>|]/g, "-")} ${hotSel.res}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast("✅ تم تنزيل إثبات الحجز PDF");
    } catch (err) {
      console.error(err);
      toast("⚠️ تعذر إنشاء PDF — حاول مجدداً");
    }
  });

  /* شارة الإصدار — دليل بصري أن النسخة المحدّثة (بإصلاح الالتفاف) قيد التشغيل:
     لا تظهر "مفعّل" إلا إذا حُمّل هذا الملف فعلاً (وليس نسخة كاش قديمة) */
  (() => {
    const b = document.getElementById("voucherVerBadge");
    if (b) b.textContent = "نسخة القالب v4 — إصلاح الالتفاف مفعّل ✓";
    console.log("[kashfi] hotel voucher template v4 — wrapLines active");
  })();
})

/* ═══════════════════════════════════════════════════════════════
   تبويب الفاتورة (نموذج فيا / FORM.jpg)
   ═══════════════════════════════════════════════════════════════ */
/* دوال مساعدة للفاتورة */
function genInvNo() {
  return String(Math.floor(Math.random() * 1000000)).padStart(6, "0");
}
function fmtInvDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return d + "/" + m + "/" + y;
}
function ensureInvoiceDefaults() {
  const no = $("invNo"), dt = $("invDate");
  if (!no || !dt) return;
  if (!no.value) no.value = genInvNo();
  if (!getDateField("invDate")) setDateField("invDate", toYmd(new Date()));
}

function invFmt(n) {
  return Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function readInvItems() {
  return [...document.querySelectorAll("#invItems [data-inv-item]")].map((row) => ({
    desc: (row.querySelector(".inv-desc").value || "").trim(),
    qty: Math.max(1, Number(row.querySelector(".inv-qty").value) || 1),
    price: Math.max(0, Number(row.querySelector(".inv-price").value) || 0),
  }));
}
function addInvItemRow(desc = "", qty = 1, price = "") {
  const row = document.createElement("div");
  row.className = "inv-item-row";
  row.dataset.invItem = "";
  row.innerHTML = `
    <input type="text" class="inv-desc" placeholder="البيان — مثال: خدمة حجز فندقي" autocomplete="off" value="${escapeHtml(desc)}">
    <input type="number" class="inv-qty" min="1" value="${qty}" aria-label="الكمية" title="الكمية">
    <input type="number" class="inv-price" min="0" step="0.01" placeholder="سعر الوحدة" aria-label="سعر الوحدة" title="سعر الوحدة" value="${price}">
    <button type="button" class="inv-remove" aria-label="حذف البند" title="حذف">✖</button>`;
  $("invItems").appendChild(row);
}

/* توليد سعر عشوائي بين 100.00 و 900.00 بمضاعفات 10 (المرتبة الثالثة صفر) */
function randomInvPrice() {
  const price = Math.floor(Math.random() * 81) * 10 + 100;
  return price.toFixed(2);
}

/* إضافة بنود الفاتورة الافتراضية */
function initDefaultInvoiceItems() {
  const itemsContainer = $("invItems");
  if (!itemsContainer) return;

  const hasRealItems = [...itemsContainer.querySelectorAll("[data-inv-item]")].some((row) => {
    const desc = (row.querySelector(".inv-desc")?.value || "").trim();
    const price = Number(row.querySelector(".inv-price")?.value) || 0;
    return desc !== "" || price > 0;
  });

  if (hasRealItems) return;

  itemsContainer.innerHTML = "";
  addInvItemRow("خدمة حجز تذاكر سفر", 1, randomInvPrice());
  addInvItemRow("خدمة حجز فندقي", 1, randomInvPrice());
}

$("invAddItem").addEventListener("click", () => addInvItemRow());
$("invItems").addEventListener("click", (e) => {
  const btn = e.target.closest(".inv-remove");
  if (!btn) return;
  const rows = document.querySelectorAll("#invItems [data-inv-item]");
  if (rows.length <= 1) {
    const row = rows[0];
    row.querySelector(".inv-desc").value = "";
    row.querySelector(".inv-qty").value = "1";
    row.querySelector(".inv-price").value = "";
    return;
  }
  btn.closest("[data-inv-item]").remove();
});
$("regenInvNoBtn").addEventListener("click", () => {
  $("invNo").value = genInvNo();
  toast("🎲 تم توليد رقم فاتورة جديد");
});

$("genInvoiceBtn").addEventListener("click", () => {
  ensureInvoiceDefaults();
  setSignatureImage();
  setLogoImage();
  const buyer = ($("invBuyer").value || "").trim();
  const items = readInvItems().filter((it) => it.desc && it.price > 0);
  if (!items.length) { toast("⚠️ أضف بنداً واحداً على الأقل (بيان وسعر)"); return; }
  const sub = items.reduce((s, it) => s + it.qty * it.price, 0);
  const disc = Math.max(0, Number($("invDiscount").value) || 0);
  const total = Math.max(0, sub - disc);
  $("pv-invNo").textContent = $("invNo").value;
  $("pv-invDate").textContent = fmtInvDate(getDateField("invDate") || toYmd(new Date()));
  $("pv-buyer").textContent = buyer;
  const buyerRow = $("pv-buyer-row");
  if (buyerRow) {
    buyerRow.style.display = buyer ? "" : "none";
  }
  $("pv-items").innerHTML = items.map((it, i) => `
    <tr>
      <td class="c-n">${i + 1}</td>
      <td class="c-desc">${escapeHtml(it.desc)}</td>
      <td class="c-qty">${it.qty}</td>
      <td class="c-price">${invFmt(it.price)}</td>
      <td class="c-amt">${invFmt(it.qty * it.price)}</td>
    </tr>`).join("");
  $("pv-sub").textContent = invFmt(sub);
  $("pv-disc").textContent = invFmt(disc);
  $("pv-total").textContent = invFmt(total);
  $("invoice-preview").hidden = false;
  $("invoice-preview").scrollIntoView({ behavior: "smooth", block: "start" });
  toast("✅ تم إنشاء الفاتورة");
});

$("printInvoiceBtn").addEventListener("click", () => {
  if ($("invoice-preview").hidden) { toast("⚠️ أنشئ الفاتورة أولاً"); return; }
  setSignatureImage();
  setLogoImage();
  document.body.classList.add("printing-invoice");
  window.print();
  window.addEventListener("afterprint", () => {
    document.body.classList.remove("printing-invoice");
  }, { once: true });
});

/* تعيين صورة التوقيع من Base64 المضمن - لا تعيد التعيين إذا كانت data URL بالفعل */
function setSignatureImage() {
  const sigImg = $("#signatureImg");
  if (sigImg && !sigImg.src.startsWith("data:")) {
    // The constant is no longer in HTML; image src is already set in HTML
    console.log("Signature image already set in HTML");
  }
}

/* تعيين صورة الشعار من Base64 المضمن - لا تعيد التعيين إذا كانت data URL بالفعل */
function setLogoImage() {
  const logoImg = $("#logoImg");
  if (logoImg && !logoImg.src.startsWith("data:")) {
    // The constant is no longer in HTML; image src is already set in HTML
    console.log("Logo image already set in HTML");
  }
}

/* دالة مساعدة لالتقاط نسخة مضغوطة للطباعة/PDF */
async function captureInvoiceForPrint() {
  const sheet = $("invSheet");
  const clone = sheet.cloneNode(true);
  clone.style.position = "absolute";
  clone.style.left = "-9999px";
  clone.style.top = "0";
  clone.style.minHeight = "auto";
  clone.style.padding = "36pt 34pt 40pt";
  document.body.appendChild(clone);

  // تطبيق التنسيقات للطباعة/PDF
  clone.querySelectorAll(".inv-top").forEach(el => el.style.marginBottom = "16pt");
  clone.querySelectorAll(".inv-meta-row").forEach(el => { el.style.padding = "6pt 8pt"; el.style.fontSize = "8.5pt"; });
  clone.querySelectorAll(".inv-table th, .inv-table td").forEach(el => { el.style.padding = "6pt 4pt"; el.style.fontSize = "9pt"; });
  clone.querySelectorAll(".inv-sum-row").forEach(el => { el.style.padding = "5pt 8pt"; el.style.fontSize = "9.5pt"; });
  
  clone.querySelectorAll(".inv-thanks").forEach(el => { el.style.marginTop = "12pt"; el.style.paddingTop = "8pt"; });

  // تحويل جميع الصور في النسخة إلى Data URLs لتجنب CORS tainting
  const images = clone.querySelectorAll("img");
  await Promise.all(Array.from(images).map(async (img) => {
    const src = img.src || img.getAttribute("src");
    if (!src) return;
    
    // إذا كانت الصورة بالفعل data URL، نتجاهلها
    if (src.startsWith("data:")) return;
    
    // للصور المحلية (blob:, file:, أو المسارات النسبية) نحولها لـ data URL
    if (src.startsWith("blob:") || src.startsWith("file:") || src.startsWith("/") || src.startsWith("./") || src.startsWith("../")) {
      try {
        const dataUrl = await loadImageAsDataURL(src);
        img.src = dataUrl;
        img.removeAttribute("crossorigin");
      } catch (e) {
        console.warn("Failed to convert image to data URL:", src, e);
      }
    } else if (!img.complete) {
      // انتظار تحميل الصور العادية
      await new Promise(resolve => {
        img.onload = resolve;
        img.onerror = resolve;
      });
    }
  }));
  
  // انتظار تحميل الخطوط قبل الالتقاط (مهم للنصوص العربية)
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }
  // انتظار إضافي لضمان تطبيق الخطوط
  await new Promise((r) => setTimeout(r, 200));
  const canvas = await html2canvas(clone, { scale: 2, backgroundColor: "#ffffff", useCORS: true, logging: false });
  document.body.removeChild(clone);
  return canvas;
}

/* ===== دالة حفظ PDF مع البيانات الوصفية (البيانات الوصفية) ===== */
function saveInvoiceWithMetadata(pdf, filename) {
  const company = "VIA TRAVEL & TOURISM";
  pdf.setProperties({
    title: `${company} - Invoice`,
    author: company,
    subject: "Official Travel Invoice",
    creator: company,
    keywords: "VIA, Travel, Tourism, Invoice",
  });

  const out = pdf.output();
  const extra = `/Company (${company})\n/Copyright (${company})\n`;
  const at = out.indexOf("/CreationDate (");
  const xref = out.lastIndexOf("\nxref\n") + 1;
  const table = out.slice(xref)
    .replace(/(\d{10}) 00000 n/g, (m, n) =>
      Number(n) > at
        ? String(Number(n) + extra.length).padStart(10, "0") + " 00000 n"
        : m)
    .replace(/startxref\n\d+/, `startxref\n${xref + extra.length}`);
  const fixed = out.slice(0, at) + extra + out.slice(at, xref) + table;

  const bytes = Uint8Array.from(fixed, (c) => c.charCodeAt(0) & 0xff);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ===== زر تنزيل PDF ===== */
$("pdfInvoiceBtn").addEventListener("click", async () => {
  if ($("invoice-preview").hidden) { toast("⚠️ أنشئ الفاتورة أولاً"); return; }
  
  try {
    toast("⏳ جارٍ تجهيز PDF…");
    
    // إضافة كلاس للطباعة
    document.body.classList.add("printing-invoice");
    
    // انتظار تطبيق التنسيقات
    await new Promise((r) => setTimeout(r, 100));
    
    // التقاط صورة الفاتورة
    const canvas = await captureInvoiceForPrint();
    
    // إنشاء PDF باستخدام jsPDF
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF("p", "mm", "a4");
    
    // تحويل الكانفاس إلى صورة
    const imgData = canvas.toDataURL("image/jpeg", 0.95);
    
    // أبعاد A4 بالملم
    const pageW = 210;
    const pageH = 297;
    
    // حساب النسبة لتوسيط الصورة في صفحة A4 واحدة
    const imgW = canvas.width;
    const imgH = canvas.height;
    const ratio = Math.min(pageW / imgW, pageH / imgH);
    const scaledW = imgW * ratio;
    const scaledH = imgH * ratio;
    
    // توسيط أفقياً
    const x = (pageW - scaledW) / 2;
    const y = (pageH - scaledH) / 2;
    
    // إضافة الصورة للـ PDF
    pdf.addImage(imgData, "JPEG", x, y, scaledW, scaledH);
    
        // حفظ الـ PDF مع البيانات الوصفية
    const invoiceNo = ($("pv-invNo").textContent || "").trim();
    const filename = invoiceNo ? `فاتورة_${invoiceNo}.pdf` : "فاتورة.pdf";
    saveInvoiceWithMetadata(pdf, filename);
    
    toast("✅ تم تنزيل الفاتورة PDF");
  } catch (err) {
    console.error("PDF Error:", err);
    toast("⚠️ تعذر إنشاء PDF — حاول مجدداً");
  } finally {
    document.body.classList.remove("printing-invoice");
  }
});

/* ===== معالجة رفع صور الهوية (وجه + ظهر) في الفاتورة ===== */
function handleIdImageUpload(inputId, previewImgId, slotId, hintId, sheetImgId, phId) {
  const input = $(inputId);
  if (!input) return;
  const previewImg = $(previewImgId);
  const hint = $(hintId);
  const slot = $(slotId);
  const sheetImg = $(sheetImgId);
  const ph = $(phId);
  const label = document.querySelector(`label[for="${inputId}"]`);

  function setImage(file) {
    if (!file || !file.type.startsWith("image/")) {
      toast("⚠️ الرجاء اختيار ملف صورة");
      return;
    }
    const reader = new FileReader();
    reader.onload = (evt) => {
      for (const img of [previewImg, sheetImg]) {
        if (img) { img.src = evt.target.result; img.hidden = false; }
      }
      if (hint) hint.textContent = "تم رفع الصورة ✓";
      if (ph) ph.style.display = "none";
      slot?.classList.add("has-image");
      toast("✅ تم رفع الصورة");
    };
    reader.readAsDataURL(file);
  }

  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) setImage(file);
    input.value = "";
  });

  slot?.addEventListener("click", () => input.click());

  [label, slot].forEach((el) => {
    if (!el) return;
    ["dragenter", "dragover"].forEach((type) =>
      el.addEventListener(type, (e) => {
        e.preventDefault();
        el.classList.add("drag-over");
      })
    );
    el.addEventListener("dragleave", (e) => {
      if (!el.contains(e.relatedTarget)) el.classList.remove("drag-over");
    });
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      el.classList.remove("drag-over");
      setImage(e.dataTransfer.files?.[0]);
    });
  });
}

window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

handleIdImageUpload(
  "invIdFront", "invIdFrontPrev", "slotIdFront", "invIdFrontHint",
  "sheetIdFront", "phIdFront"
);
handleIdImageUpload(
  "invIdBack", "invIdBackPrev", "slotIdBack", "invIdBackHint",
  "sheetIdBack", "phIdBack"
);

initDefaultInvoiceItems();
setSignatureImage();
setLogoImage();

/* شارة الإصدار — دليل مرئي أن النسخة الجديدة تعمل فعلاً: إن رأيت "مفعّل ✓"
   فالصفحة تعمل بآخر كود (إصلاح التفاف العنوان والتمدد)؛ إن اختفت العلامة
   فالصفحة تحمل نسخة قديمة من script.js ويجب تحديثها (Cmd+Shift+R) */
(() => {
  const b = document.getElementById("voucherVerBadge");
  if (b) b.textContent = "نسخة القالب v4 — إصلاح الالتفاف مفعّل ✓";
  if (window.console) console.log("[kashfi] hotel voucher template v4 — wrapLines active");
})();
