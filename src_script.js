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
/* استخراج التاريخ "YYYY-MM-DD" من زمن كامل (SerpApi/Scrappa: "2026-10-25 22:20:00") —
   وإلا (زمن محلي "HH:MM") نعيد null لاشتقاق التاريخ من بطاقة الرحلة */
function dtDateIso(t) {
  const s = String(t || "");
  const d = new Date(s.replace(" ", "T"));
  if (s.length < 10 || isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/* فرق أيام تقويمي (بمقارنة التاريخين فقط لا المدة الزمنية) بين إقلاع ووصول رحلة —
   يكتشف وصول اليوم التالي حتى لو كانت مدة الطيران أقل من 24 ساعة (22:20 → 00:25) */
function dtDayDiff(da, aa) {
  const d = new Date(String(da || "").replace(" ", "T"));
  const a2 = new Date(String(aa || "").replace(" ", "T"));
  if (isNaN(d.getTime()) || isNaN(a2.getTime())) return 0;
  const du = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const au = Date.UTC(a2.getFullYear(), a2.getMonth(), a2.getDate());
  return Math.max(0, Math.round((au - du) / 86400000));
}
/* تاريخ "DD/MM/YYYY" (صيغة حقل date في بطاقات الرحلة) إلى كائن Date ظهراً — معطوب إن لم يُطابق */
function parseSlashDate(s) {
  const m = String(s || "").match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  return new Date(m ? `${m[3]}-${m[2]}-${m[1]}T12:00:00` : NaN);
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
      <div class="sp-bank-logo"><img src="data:image/png;base64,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" alt="Qi logo"></div>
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
        /* هامش متساوٍ من الجهات الأربع ≈ 22.5pt ≈ 30px ≈ 7.9mm (0.31") */
        const MARGIN_MM = 22.5 / 72 * 25.4; /* 22.5pt بالملم ≈ 7.94 */
        const PAGE_W = 210, PAGE_H = 297; /* A4 بالملم */
        const INNER_W = PAGE_W - 2 * MARGIN_MM; /* عرض المحتوى داخل الهوامش */
        const INNER_H = PAGE_H - 2 * MARGIN_MM; /* ارتفاع محتوى الصفحة الواحدة */
        const imgW = INNER_W; /* صورة الشهر تُكبَّر بعرض منطقة المحتوى فقط */
        const imgH = (canvas.height * imgW) / canvas.width;
        let k = 0;
        while (k * INNER_H < imgH - 1) {
          if (!firstPage) pdf.addPage();
          firstPage = false;
          /* كل صفحة تعرض شريحة ارتفاعها INNER_H من صورة الشهر داخل الهوامش */
          pdf.addImage(imgData, "JPEG", MARGIN_MM, MARGIN_MM - k * INNER_H, imgW, imgH);
          /* تغطية امتداد الصورة خارج منطقة المحتوى بمستطيلات بيضاء
             لضمان هامش متساوٍ على الجهات الأربع */
          pdf.setFillColor(255, 255, 255);
          pdf.rect(0, 0, PAGE_W, MARGIN_MM, "F");                  /* علوي */
          pdf.rect(0, PAGE_H - MARGIN_MM, PAGE_W, MARGIN_MM, "F"); /* سفلي */
          pdf.rect(0, 0, MARGIN_MM, PAGE_H, "F");                  /* أيسر */
          pdf.rect(PAGE_W - MARGIN_MM, 0, MARGIN_MM, PAGE_H, "F"); /* أيمن */
          k++;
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
  const qUp = ql.toUpperCase();
  // المدن العربية أولاً (من جدول الأسماء العربية)
  for (const [ar, iata] of Object.entries(CITY_ALIAS)) {
    if (ar.startsWith(q) && db.airports[iata]) {
      out.push({ iata, a: db.airports[iata], score: 900 + (1000 - ar.length) });
    }
  }
  // كل مطارات العالم
  for (const [iata, a] of Object.entries(db.airports)) {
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
    list.innerHTML = items.map((it, i) => `
      <div class="suggest-item ${i === active ? "active" : ""}" data-iata="${it.iata}">
        <span class="si-code">${it.iata}</span>
        <span class="si-name">${sugEsc(it.a[1])} — ${sugEsc(it.a[0])}${it.a[6] ? ` <small>(${sugEsc(it.a[6])})</small>` : ""}</span>
      </div>`).join("");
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
    input.value = `${it.a[1]} (${it.iata})`;
    close();
    refreshTripSummary();
    input.focus();
  };

  input.addEventListener("input", async () => {
    if (!input.value.trim()) { close(); return; }
    const db = await airDB();
    if (!db || !db.airports) return;
    open(collectSuggestions(input.value));
  });
  input.addEventListener("focus", async () => {
    if (!input.value.trim()) { close(); return; }
    const db = await airDB();
    if (!db || !db.airports) return;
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
    updateBkkHotelBtn();
    toast("🗑️ تم إلغاء تحديد الرحلة");
  });

  /* ═══ زر "تنزيل الحجز الفندقي PDF" — رحلة ذهاب وعودة إلى بانكوك ═══
     يُفتح نافذة أسماء النزلاء ثم يُنشئ قسيمة فندق بانكوك وينزّلها PDF */
  $("bkkHotelPdfBtn").addEventListener("click", () => openBkkHotelModal());
  $("bkkGuestAdd").addEventListener("click", () => bkkBuildGuestRows(bkkGuestCount() + 1));
  $("bkkGuestCancelBtn").addEventListener("click", () => { $("bkkHotelModal").hidden = true; });
  $("bkkGuestConfirmBtn").addEventListener("click", () => confirmBkkHotelAndPdf());
  $("bkkHotelModal").addEventListener("click", (e) => { if (e.target && e.target.id === "bkkHotelModal") $("bkkHotelModal").hidden = true; });
  updateBkkHotelBtn();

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

/* ═══ زر "تنزيل الحجز الفندقي PDF" — يظهر عند رحلة ذهاب وعودة إلى بانكوك أو دبي أو أنطاليا أو فرانكفورت ═══
   المطارات: بانكوك = Suvarnabhumi (BKK) / Don Mueang (DMK) · دبي = DXB / DWC
   · أنطاليا = Antalya (AYT) · فرانكفورت = Frankfurt (FRA) · باريس = Paris (CDG/ORY/PAR) — وفق رمز المطار أو اسم المدينة */
function bkkHotelTarget() {
  const f = lastFlight, r = lastReturn;
  if (!f || !r) return null;
  const isBkk = /^(BKK|DMK)$/i.test(String(f.toCode || "")) || /bangkok/i.test(String(f.toName || "")) || /bangkok/i.test(String(f.to || ""));
  const isDxb = /^(DXB|DWC)$/i.test(String(f.toCode || "")) || /dubai/i.test(String(f.toName || "")) || /dubai/i.test(String(f.to || ""));
  const isAyt = /^AYT$/i.test(String(f.toCode || "")) || /antalya/i.test(String(f.toName || "")) || /antalya/i.test(String(f.to || ""));
  const isFra = /^FRA$/i.test(String(f.toCode || "")) || /frankfurt/i.test(String(f.toName || "")) || /frankfurt/i.test(String(f.to || ""));
  const isPar = /^(CDG|ORY|PAR)$/i.test(String(f.toCode || "")) || /paris/i.test(String(f.toName || "")) || /paris/i.test(String(f.to || ""));
  if (!isBkk && !isDxb && !isAyt && !isFra && !isPar) return null;
  return { out: f, ret: r, key: isPar ? "paris" : (isFra ? "frankfurt" : (isAyt ? "antalya" : (isDxb ? "dubai" : "bangkok"))) };
}
/* الفندق المحلي المطابق لوجهة الرحلة الحالية (بانكوك → EPISODE 11 · دبي → DOUBLETREE · أنطاليا → FRANKFURT · فرانكفورت → WESTIN GRAND · باريس → ZENITUDE) */
function bkkDestinationHotel(t) {
  const k = t && t.key ? t.key : "bangkok";
  return LOCAL_HOTELS.find((x) => String(x.c || "").toLowerCase() === k) || LOCAL_HOTELS[0];
}
function updateBkkHotelBtn() {
  const b = document.getElementById("bkkHotelPdfBtn");
  if (b) b.hidden = !bkkHotelTarget();
}
/* تاريخا الإقامة: الوصول = تاريخ وصول الذهاب إلى الوجهة · المغادرة = تاريخ انطلاق العودة */
function bkkHotelDates() {
  const t = bkkHotelTarget();
  if (!t) return null;
  const checkIn = t.out.arrIso || t.out.depIso || "";
  const checkOut = t.ret.depIso || "";
  let nights = 1;
  if (checkIn && checkOut) nights = Math.max(1, isoDayDiff(checkIn, checkOut));
  return { checkIn, checkOut, nights };
}
function bkkGuestCount() { return document.querySelectorAll("#bkkGuestRows input").length; }
function bkkBuildGuestRows(count) {
  const box = document.getElementById("bkkGuestRows");
  if (!box) return;
  count = Math.max(1, Math.min(9, count || 1));
  const vals = [...box.querySelectorAll("input")].map((i) => i.value);
  box.innerHTML = "";
  const ord = ["الأول (القائد)", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع"];
  for (let i = 0; i < count; i++) {
    const row = document.createElement("div");
    row.className = "pn-row";
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "pn-name guest-input";
    inp.placeholder = "اسم النزيل " + (ord[i] || (i + 1)) + "…";
    if (vals[i]) inp.value = vals[i];
    row.appendChild(inp);
    box.appendChild(row);
  }
}
/* فتح نافذة أسماء النزلاء — بتاريخي الوصول/المغادرة المشتقين من رحلتي الذهاب والعودة
   واسم وعنوان فندق الوجهة (بانكوك أو دبي) */
function openBkkHotelModal() {
  const t = bkkHotelTarget();
  if (!t) { toast("⚠️ اختر رحلة ذهاب وعودة إلى بانكوك أو دبي أو أنطاليا أو فرانكفورت أو باريس أولاً"); return; }
  const h = bkkDestinationHotel(t);
  const hnm = document.getElementById("bkkHotelName"), had = document.getElementById("bkkHotelAddr");
  if (hnm) hnm.textContent = h.n;
  if (had) had.textContent = h.ad;
  const d = bkkHotelDates() || { checkIn: "", checkOut: "", nights: 1 };
  const ci = document.getElementById("bkkCheckin"), co = document.getElementById("bkkCheckout"), nn = document.getElementById("bkkNights");
  if (ci) ci.textContent = d.checkIn ? formatArabicDate(d.checkIn) : "—";
  if (co) co.textContent = d.checkOut ? formatArabicDate(d.checkOut) : "—";
  if (nn) nn.textContent = `${d.nights} ${d.nights === 1 ? "ليلة" : "ليالٍ"}`;
  bkkBuildGuestRows(Math.max(1, Math.min(9, readFlightForm().adults || 1)));
  const modal = document.getElementById("bkkHotelModal");
  if (modal) modal.hidden = false;
}
/* إنشاء قسيمة الحجز الفندقي (الفندق المحلي لوجهة الرحلة) وتنزيلها PDF مباشرة */
async function confirmBkkHotelAndPdf() {
  const t = bkkHotelTarget();
  if (!t) return;
  const names = [...document.querySelectorAll("#bkkGuestRows input")].map((i) => (i.value || "").trim()).filter(Boolean);
  if (!names.length) { toast("⚠️ اكتب اسم النزيل الأول (القائد) على الأقل"); return; }
  const d = bkkHotelDates() || { checkIn: "", checkOut: "", nights: 1 };
  const sel = {
    h: bkkDestinationHotel(t), /* فندق الوجهة المحلي: بانكوك أو دبي أو أنطاليا أو فرانكفورت أو باريس */
    res: tktDigits(6), bid: tktDigits(9), /* رقم الحجز (6) ورمزه (9) يولَّدان تلقائياً */
    checkIn: d.checkIn, checkOut: d.checkOut, nights: d.nights,
    rooms: 1, guests: names.length,
    guestName: names[0], guestNames: names,
  };
  const modal = document.getElementById("bkkHotelModal");
  if (modal) modal.hidden = true;
  toast("⏳ جاري إنشاء الحجز الفندقي وتنزيل PDF…");
  await buildAndDownloadBkkHotelPdf(sel);
}
/* التقاط ورقة .htl-sheet إلى PDF — مطابق تماماً لطريقة زر "تنزيل إثبات الحجز"
   في تبويب الفنادق، مع إظهار التبويب مؤقتاً وقت التعبئة والالتقاط كي لا تكون
   الأبعاد 0 (وإعادة كل شيء لحالته الأصلية بعد الانتهاء) */
async function buildAndDownloadBkkHotelPdf(sel) {
  const sheet = document.querySelector(".htl-sheet");
  if (!sheet) { toast("⚠️ تعذر تجهيز قسيمة الفندق"); return; }
  const tab = document.getElementById("tab-hotels");
  const vouch = document.getElementById("hotel-voucher");
  const tabWasHidden = tab && getComputedStyle(tab).display === "none";
  const prevTabDisplay = tab ? tab.style.display : null;
  const vouchWasHidden = vouch ? vouch.hidden : false;
  if (tabWasHidden) tab.style.display = "block";
  if (vouch) vouch.hidden = false;
  try {
    /* تعبئة ورقة الإثبات (تتم داخل تبويب الفنادق حيث fillHotelVoucher معرفة) */
    if (typeof window.fillHotelVoucherForSel === "function") window.fillHotelVoucherForSel(sel);
    else { toast("⚠️ تعذر تجهيز القسيمة"); return; }
    await new Promise((r) => setTimeout(r, 120)); /* فرصة لتطبيق العرض قبل الالتقاط */
    if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (e) {} }
    const mimg = document.getElementById("hv-map");
    if (mimg && mimg.src && !mimg.complete) {
      await new Promise((r) => { mimg.addEventListener("load", r, { once: true }); mimg.addEventListener("error", r, { once: true }); });
    }
    const canvas = await html2canvas(sheet, { scale: 2, backgroundColor: "#ffffff", useCORS: true, logging: false });
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF("p", "mm", "a4");
    const imgData = canvas.toDataURL("image/jpeg", 0.95);
    /* تُركَّب الصورة من حافة الصفحة (y=0) كما بطاقات إثبات الحجز المرجعية */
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
    toast("✅ تم إنشاء الحجز الفندقي وتنزيل PDF");
  } catch (err) {
    console.error(err);
    toast("⚠️ تعذر إنشاء PDF — حاول مجدداً");
  } finally {
    if (vouch && vouchWasHidden) vouch.hidden = true;
    if (tabWasHidden) { if (prevTabDisplay) tab.style.display = prevTabDisplay; else tab.style.removeProperty("display"); }
  }
}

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
  const s = String(iso || "");
  let d = new Date(s);
  if (!s || isNaN(d.getTime())) {
    const dm = s.match(/(\d{2})\/(\d{2})\/(\d{4})/);
    if (dm) return engDate(`${dm[3]}-${dm[2]}-${dm[1]}`);
    return "——";
  }
  /* تاريخ فقط دون وقت — نعمّده عند منتصف النهار كي لا ينزاح يوماً حسب توقيت المتصفح */
  if (s.length === 10) d = new Date(s + "T12:00:00");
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
  const l1 = a ? `${a[0]} (${c})` : `${name || c} (${c})`;
  const l2 = a ? `${a[1]}, ${a[2]}` : "—";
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
function tktLegHTML(l, conf, paxList, clsEng, airline, code, flightNo, dateStr, dayDiff) {
  const dep = (l.dep || "——").toUpperCase(), arr = (l.arr || "——").toUpperCase();
  const dDep = eng12(l.depTime), dArr = eng12(l.arrTime);
  const dur = engDurAny(l.duration);
  /* اسم المدينة قبل القوس: Baghdad (BGW) — لا رمز مكرر أبداً */
  const cityOf = (code, fallback) => {
    const db = flightDB && flightDB.airports;
    const a = db && code ? db[String(code).toUpperCase()] : null;
    if (a && String(a[1] || "").trim()) return String(a[1]).trim();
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
          <span class="row2"><span class="r2n">${dArr.hm}</span><span class="sub"><i>${dArr.ap}${dayDiff ? `<b class="tk-plus">+${dayDiff}</b>` : ""}</i><i>${escapeHtml(arr)}</i></span></span>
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
    /* تاريخ انطلاق أول رحلة في البطاقة — نقطة البداية لتراكم الأيام عند غياب التاريخ الكامل */
    const base = card.depIso ? new Date(card.depIso + "T12:00:00") : parseSlashDate(card.date);
    let offset = 0; /* إزاحة الأيام التراكمية من تاريخ انطلاق البطاقة */
    legs.forEach((l) => {
      const code = (String(l.flight || card.flightNo).match(/^([A-Z0-9]{2,3})\s/) || [0, card.code || "QR"])[1];
      /* تاريخ انطلاق هذه الرحلة بالضبط:
         1) من زمن الإقلاع الكامل (SerpApi/Scrappa يحوي التاريخ "2026-10-26 02:50");
         2) وإلا نشتقه من تاريخ البطاقة + إزاحة الأيام المتراكمة (رحلات محلية "HH:MM") */
      let dateStr = dtDateIso(l.depTime);
      if (!dateStr) {
        const d = new Date(base.getTime() + offset * 86400000);
        dateStr = toYmd(d);
      }
      /* وصول هذه الرحلة في اليوم التالي (أو بعده) — لمؤشر +N في التذكرة:
         من زمنين كاملين نقارن التقاويم، ومن زمنين محليين نثق بـ dayDiff الجاهز */
      const depIsoT = dtDateIso(l.depTime), arrIsoT = dtDateIso(l.arrTime);
      const dayDiff = (depIsoT && arrIsoT) ? dtDayDiff(l.depTime, l.arrTime) : Math.max(0, Number(l.dayDiff || 0));
      segs.push({ l, airline: l.airline || card.airline, code, flightNo: l.flight || card.flightNo, dateStr, dayDiff });
      offset += dayDiff;
    });
  };
  pushCard(f);   // الذهاب
  pushCard(lastReturn); // العودة
  if (!segs.length) {
    segs.push({ l: { dep: form.from && form.from.code, depName: form.fromRaw, arr: form.to && form.to.code, arrName: form.toRaw, depTime: form.depDate, arrTime: form.retDate, duration: "", flight: "——", airline: "Qatar Airways" }, airline: "Qatar Airways", code: "QR", flightNo: "——", dateStr: form.depDate || "" });
  }
  $("tktLegs").innerHTML = segs.map((sg) => tktLegHTML(sg.l, conf, paxList, clsEng, sg.airline, sg.code, sg.flightNo, sg.dateStr, sg.dayDiff)).join("");
  tkt.hidden = false;
  updateBkkHotelBtn();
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
  const plusDays = (!isNaN(arr.getTime())) ? dtDayDiff(depRaw, arrRaw) : 0;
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
    /* مقارنة التقاويم لا الفارق الزمني: رحلة 22:20 → 00:25 هي وصول اليوم التالي */
    const du = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    const au = Date.UTC(a2.getFullYear(), a2.getMonth(), a2.getDate());
    return Math.max(0, Math.round((au - du) / 86400000));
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
    if (!db || !db.airports || !db.routes) return null;
    const from = resolveAirport(f.fromRaw, db.airports);
    const to = resolveAirport(f.toRaw, db.airports);
    if (!from || !to || from.iata === to.iata) return null;
    const requested = new Date(f.depDate + "T00:00:00");

    // المصدر الأساسي: Google Flights (SerpApi) → Scrappa احتياطي — بيانات لحظية شاملة
    const gRes = await fetch(`/api/serp/flights?origin=${from.iata}&destination=${to.iata}&date=${f.depDate}${f.trip === "round" && f.retDate ? `&retDate=${f.retDate}` : ""}&trip=${f.trip}`, { cache: "no-store" });
    if (!gRes.ok) return null;
    const gj = await gRes.json();
    if (!gj.ok || !((gj.best && gj.best.length) || (gj.other && gj.other.length))) return [];
    const itins = (gj.best || []).concat(gj.other || []);
    const cards = itins
      .map((it) => googleToCard(it, f, from, to, db, requested, gj.source || "serpapi"))
      .filter(Boolean)
      .sort((a, b) => a._diff - b._diff)
      .slice(0, 8);
    if (!cards.length) return [];
    return cards.map(({ _diff, ...card }) => card);
  } catch (e) {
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
  if (!res.ok) return null;
  const j = await res.json();
  if (!j.ok || !(j.best && j.best.length)) return null;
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
  if (!res.ok) return null;
  const j = await res.json();
  if (!j.ok || !(j.best && j.best.length)) return null;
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
/* كرت توضيحي محلي واحد — يُبنى لأي اتجاه (ذهاب أو عودة) من المطارين الممرَّرين */
function buildLocalCard(db, f, depApt, arrApt, i, depISO, requested, retIso) {
  const key = `${depApt.iata}-${arrApt.iata}`;
  const carriers = (db.routes && db.routes[key] && db.routes[key].length)
    ? db.routes[key].slice(0, 6)
    : ["QR", "EK", "ET", "TK", "SV", "GF"]; // لا مسار مباشر مسجّل → شركات عامة للعرض
  const code = String(carriers[i % carriers.length]).toUpperCase();
  const airline = airlineName(code, db, null);
  const depTime = new Date(new Date(depISO + "T06:00:00").getTime() + (58 * i + 7) * 60000);
  const durMin = 145 + ((i * 43) % 160) + (i % 3 === 0 ? 95 : 0); // 145–400 دقيقة توضيحية
  const arrTime = new Date(depTime.getTime() + durMin * 60000);
  const plusDays = Math.max(0, Math.floor((arrTime - depTime) / 86400000));
  const arrIso = arrTime.toISOString().slice(0, 10);
  const flightNo = `${code} ${(78 + i * 17) % 990}`;
  const price = 165 + i * 34 + (durMin > 300 ? 60 : 0);
  const hh = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return {
    airline, code, flightNo,
    trip: f.trip, cls: f.cls,
    fromName: depApt.city, fromCode: depApt.iata,
    toName: arrApt.city, toCode: arrApt.iata,
    date: fmtDateSlash(depISO),
    depTime: hh(depTime),
    arrTime: hh(arrTime) + (plusDays ? ` (+${plusDays})` : ""),
    duration: `${Math.floor(durMin / 60)}س ${durMin % 60}د`,
    stops: "مباشر",
    price,
    realPrice: false, gate: "local",
    depIso: depISO, arrIso, retIso: retIso || "",
    legs: [{
      dep: depApt.iata, depName: depApt.name, depTime: hh(depTime),
      arr: arrApt.iata, arrName: arrApt.name, arrTime: hh(arrTime),
      flight: flightNo, airline, duration: durMin, dayDiff: plusDays,
    }],
    _diff: Math.abs(depTime - requested),
  };
}

/* رحلات توضيحية محلية لمسار البحث (ذهاب، أو الخطوة الأولى في ذهاب/عودة) */
async function localFallbackFlights(f) {
  const db = await loadFlightDB();
  if (!db || !db.airports) return null;
  const from = resolveAirport(f.fromRaw, db.airports);
  const to = resolveAirport(f.toRaw, db.airports);
  if (!from || !to || from.iata === to.iata) return null;
  const requested = new Date(f.depDate + "T00:00:00");
  const cards = [];
  for (let i = 0; i < 6; i++) {
    const c = buildLocalCard(db, f, from, to, i, f.depDate, requested, f.retDate);
    if (f.trip === "round") c._startingPrice = true; // في سياق ذهاب/عودة: سعر يبدأ منه
    cards.push(c);
  }
  return cards;
}

/* رحلات العودة التوضيحية — تُولَّد محلياً عند اختيار ذهاب توضيحي دون اتصال بالخادم */
async function localFallbackReturns(card) {
  const f = readFlightForm();
  if (!card || card.gate !== "local" || !f || !f.retDate) return null;
  const db = await loadFlightDB();
  if (!db || !db.airports) return null;
  const from = resolveAirport(f.fromRaw, db.airports);
  const to = resolveAirport(f.toRaw, db.airports);
  if (!from || !to || from.iata === to.iata) return null;
  const requested = new Date(f.retDate + "T00:00:00");
  const cards = [];
  for (let i = 0; i < 6; i++) {
    cards.push(buildLocalCard(db, f, to, from, i, f.retDate, requested, f.retDate));
  }
  cards.forEach((c) => { c._return = true; c._package = true; }); // الباقة كاملة (ذهاب وعودة)
  roundState.selected = card;
  roundState.returns = cards;
  return cards;
}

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
        return { flights: out, real: true, source: "رحلات الذهاب — اختر ذهاباً لعرض رحلات العودة", roundStep: 1 };
      }
    } catch (e) { /* لا شيء */ }
    const local = await localFallbackFlights(f);
    if (local && local.length) {
      roundState = { step: 1, outbounds: local, selected: null, returns: [] };
      return { flights: local, real: false, source: "رحلات توضيحية محلية (دون اتصال بخادم الرحلات) — أسعار للعرض فقط", roundStep: 1 };
    }
    return { flights: [], real: true, empty: true, roundStep: 1 };
  }

  // ===== الأسعار: وسيط Google Flights (SerpApi/Scrappa) عبر الخادم =====
  const realDeals = await serpFlightsSearch(f);
  if (realDeals && realDeals.length) {
    return { flights: realDeals, real: true, source: "أسعار من Google Flights (SerpApi/Scrappa)" };
  }
  const local = await localFallbackFlights(f);
  if (local && local.length) {
    return { flights: local, real: false, source: "رحلات توضيحية محلية (دون اتصال بخادم الرحلات) — أسعار للعرض فقط" };
  }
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
  if (card.gate === "local") {
    // رحلات توضيحية محلية بلا خادم: توليد رحلات العودة محلياً أيضاً
    roundLoading = true;
    rtHeading(null);
    $("flightsList").innerHTML = ""; // تظهر بطاقة مؤشر تحميل العودة وحدها (بلا blur)
    setEmpty(false);
    rtLoading(true, "تجهيز رحلات العودة التوضيحية…");
    const cards = await localFallbackReturns(card);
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
    return;
  }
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
  updateBkkHotelBtn();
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
  updateBkkHotelBtn();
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

/* تحميل قاعدة بيانات الطيران من ملفات /data (مع تخزين في flightDB) */
async function loadFlightDB() {
  if (flightDB) return flightDB;
  try {
    const [ap, al, rt] = await Promise.all([
      fetch("data/airports.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("data/airlines.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})),
      fetch("data/routes.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})),
    ]);
    if (!ap) return null;
    flightDB = { airports: ap || {}, airlines: al || {}, routes: rt || {} };
  } catch (e) {
    flightDB = null;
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
  const name = String(a[0] || "");
  const city = String(a[1] || "");
  const icao = String(a[6] || "");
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
  else if (String(a[2] || "").toLowerCase().includes(ql)) s = 300;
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
    return { iata: aliasCode, city: a[1], name: a[0], code: aliasCode };
  }
  const m = s.match(/\(([A-Za-z]{3})\)/);
  const code = (m ? m[1] : s).toUpperCase();
  if (m && airports[code]) {
    const a = airports[code];
    return { iata: code, city: a[1], name: a[0], code };
  }
  if (/^[A-Z]{3}$/.test(code) && airports[code]) {
    const a = airports[code];
    return { iata: code, city: a[1], name: a[0], code };
  }
  const ql = s.toLowerCase();
  let best = null;
  let exact = null, bestRc = -1;
  for (const [k, a] of Object.entries(airports)) {
    const name = String(a[0] || "").toLowerCase();
    const city = String(a[1] || "").toLowerCase();
    if (name === ql || city === ql) {
      // مطابقة تامة للمدينة/الاسم: نفضّل المطار الأكثر نشاطاً بالمسارات (مثلاً BKK على DMK)
      const rc = routeCountMap().get(k) || 0;
      if (rc > bestRc) { exact = { iata: k, city: a[1], name: a[0], code: k }; bestRc = rc; }
      continue;
    }
    if (!best && (name.startsWith(ql) || city.startsWith(ql))) best = { iata: k, city: a[1], name: a[0], code: k };
    if (!best && (name.includes(ql) || city.includes(ql))) best = { iata: k, city: a[1], name: a[0], code: k };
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
  const isOut = roundState.step === 1 && c && (c._departureToken || c.gate === "local");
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
    const isRoundPick = c._return || (roundState.step === 1 && (c._departureToken || c.gate === "local"));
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

/* ── فنادق محلية مخزَّنة تُحقن في نتائج البحث الحية لوجهات محددة ──
   تظهر بمظهر نتيجة عادية تماماً (اسم/عنوان/هاتف/خريطة مخزَّنة محلياً)
   دون أن يلاحظ المستخدم أنها محلية — تُدمج مع نتائج Geoapify مباشرة */
const LOCAL_HOTELS = [
  {
    n: "EPISODE 11 HOSTEL",
    nRaw: "EPISODE 11 HOSTEL",
    c: "Bangkok",
    cc: "Thailand",
    ar: "بانكوك",
    s: 3,
    p: 85000,
    r: 8.4,
    a: ["واي فاي مجاني", "خدمة الغرف", "تكييف", "إفطار"],
    ad: "141 Sukhumvit 11, Sukhumvit Road, 10110, Bangkok",
    ph: "66-91-1357911",
    map: "assets/img/thai_map.png", /* صورة خريطة الفندق المخزَّنة محلياً */
    lat: 13.7437,
    lon: 100.5616
  },
  {
    n: "DOUBLETREE BY HILTON DUBAI M SQUARE HOTEL & RESIDENCES",
    nRaw: "DOUBLETREE BY HILTON DUBAI M SQUARE HOTEL & RESIDENCES",
    c: "Dubai",
    cc: "United Arab Emirates",
    ar: "دبي",
    s: 5,
    p: 185000,
    r: 9.1,
    a: ["واي فاي مجاني", "خدمة الغرف", "تكييف", "إفطار", "مسبح"],
    ad: "M Square Building, Al Mankhool, Dubai",
    ph: "+97180002000011",
    map: "assets/img/dubai_map.png", /* صورة خريطة الفندق المخزَّنة محلياً */
    lat: 25.2273,
    lon: 55.2862
  },
  {
    n: "ZENITUDE HÔTEL - RÉSIDENCES ROISSY VILLAGE",
    nRaw: "ZENITUDE HÔTEL - RÉSIDENCES ROISSY VILLAGE",
    c: "Paris",
    cc: "France",
    ar: "باريس",
    s: 4,
    p: 135000,
    r: 8.6,
    a: ["واي فاي مجاني", "خدمة الغرف", "تكييف", "إفطار", "موقف سيارات"],
    ad: "4, avenue de Montmorency, 95700, Roissy-en-France",
    ph: "33-1-39337272",
    map: "assets/img/paris_map.png", /* صورة خريطة الفندق المخزَّنة محلياً */
    lat: 49.0043,
    lon: 2.5182
  },
  {
    n: "Frankfurt Hotel",
    nRaw: "Frankfurt Hotel",
    c: "Antalya",
    cc: "Turkey",
    ar: "أنطاليا",
    s: 4,
    p: 95000,
    r: 8.5,
    a: ["واي فاي مجاني", "خدمة الغرف", "تكييف", "إفطار", "موقف سيارات"],
    ad: "Kılınçarslan Mh., Hıdırlık Sokak 17, 07100, Antalya [Turkey, ANTALYA REGION]",
    ph: "90-242-2476224",
    map: "assets/img/antalya_map.png", /* صورة خريطة الفندق المخزَّنة محلياً */
    lat: 36.8841,
    lon: 30.7056
  },
  {
    n: "The Westin Grand Frankfurt",
    nRaw: "The Westin Grand Frankfurt",
    c: "Frankfurt",
    cc: "Germany",
    ar: "فرانكفورت",
    s: 5,
    p: 300000,
    r: 8.7,
    a: ["واي فاي مجاني", "خدمة الغرف", "تكييف", "مركز لياقة", "مطعم", "موقف سيارات"],
    ad: "Konrad-Adenauer-Str. 7, 60313, Frankfurt, HE [Germany, FRANKFURT]",
    ph: "49-69-29810",
    map: "assets/img/FRANK_MAP.png", /* صورة خريطة الفندق المخزَّنة محلياً */
    lat: 50.1143,
    lon: 8.6852
  }
];

/* حقن الفنادق المحلية المخزَّنة ضمن نتائج البحث إذا كانت الوجهة مطابقة
   (بانكوك أو دبي — عربية أو إنجليزية) — بموضع طبيعي (الثاني عادةً)
   وبلا تكرار إن كان موجوداً أصلاً في النتائج، ولا يُحقن إلا فندق الوجهة نفسها */
function injectLocalHotels(list, q, arName) {
  const ql = String(q || "").toLowerCase();
  const an = String(arName || "").toLowerCase();
  const isBangkok = ql.includes("bangkok") || ql.includes("بانكوك")
    || an === "بانكوك" || an.includes("bangkok");
  const isDubai = ql.includes("dubai") || ql.includes("دبي")
    || an === "دبي" || an.includes("dubai");
  const isParis = ql.includes("paris") || ql.includes("باريس")
    || an === "باريس" || an.includes("paris");
  const isAntalya = ql.includes("antalya") || ql.includes("أنطاليا")
    || an === "أنطاليا" || an.includes("antalya");
  const isFrankfurt = ql.includes("frankfurt") || ql.includes("فرانكفورت")
    || an === "فرانكفورت" || an.includes("frankfurt");
  if (!isBangkok && !isDubai && !isParis && !isAntalya && !isFrankfurt) return list;
  const dest = isFrankfurt ? { c: "Frankfurt", ar: "فرانكفورت" }
    : (isAntalya ? { c: "Antalya", ar: "أنطاليا" }
    : (isParis ? { c: "Paris", ar: "باريس" }
    : (isDubai ? { c: "Dubai", ar: "دبي" } : { c: "Bangkok", ar: "بانكوك" })));
  const out = Array.isArray(list) ? list.slice() : [];
  const destL = String(dest.c).toLowerCase();
  const fresh = LOCAL_HOTELS.filter((lh) => String(lh.c || "").toLowerCase() === destL);
  if (!fresh.length) return out;
  /* عند تطابق الاسم مع نتيجة حية (مثل فندق حقيقي موجود في Geoapify بنفس الاسم)
     تُستبدل النسخة الحية بنسختنا المحلية حتى لا يظهر الاسم مكرراً، وتأتي تفاصيل
     فندقنا المحفوظة (عنوان/هاتف/خريطة مخزَّنة محلياً) بدلاً من بيانات الخدمة */
  const localNames = new Set(fresh.map((lh) => String(lh.n).toLowerCase()));
  const cleaned = out.filter((h) => !localNames.has(String(h.n || "").toLowerCase()));
  const at = Math.min(1, cleaned.length);
  cleaned.splice(at, 0, ...fresh);
  return cleaned;
}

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
    const city = String(a[1] || "").trim(), country = String(a[2] || "").trim();
    if (!city) continue;
    const key = `${city}\u0001${country}`;
    let e = map.get(key);
    if (!e) { e = { city, country, iata, lat: Number(a[3]), lon: Number(a[4]), rc: 0, ar: "" }; map.set(key, e); }
    const r = rc.get(iata) || 0;
    if (r > e.rc) { e.rc = r; e.iata = iata; e.lat = Number(a[3]); e.lon = Number(a[4]); }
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
    if (h && h.map) return h.map; /* صورة خريطة مخصصة لفندق محلي مخزَّن */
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
    /* حقن الفندق المحلي المخزَّن (بانكوك) ضمن النتائج الحية — بمظهر نتيجة
       عادية تماماً، ويخضع لفلتر اسم الفندق إن وُجد */
    list = injectLocalHotels(list, q, arName);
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

  /* بوابة للحجز الفندقي من تبويب الطيران (زر "تنزيل الحجز الفندقي PDF" لرحلة
     بانكوك) — تعبئ ورقة الإثبات ببيانات جاهزة (فندق محلي + تواريخ الرحلة +
     أسماء نزلاء أدخلها المستخدم) ثم يلتقطها سكربت الطيران إلى PDF */
  window.fillHotelVoucherForSel = (sel) => {
    if (!sel || typeof sel !== "object") return;
    hotSel = sel;
    $("hotel-voucher").hidden = false;
    fillHotelVoucher();
  };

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
      if (url.indexOf("staticmap") < 0) {
        /* فندق محلي مخزَّن بصورة خريطة مخصصة — تُعرض مباشرة بلا مؤشر تحميل
           (بدون return مبكّر: يجب أن تستكمل الدالة تعبئة بقية حقول القسيمة) */
        if (h && h.map) {
          if (ldrEl) ldrEl.hidden = true;
          if (failEl) failEl.hidden = true;
          mimg.hidden = false;
          if (mimg.src !== url) mimg.src = url;
        } else {
          showFail(); /* بلا إحداثيات ولا صورة مخصصة: رسالة "تعذّر تحميل الخريطة" */
        }
      } else {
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

  (() => {
    const b = document.getElementById("voucherVerBadge");
    if (b) b.textContent = "نسخة القالب v4 — إصلاح الالتفاف مفعّل ✓";
    console.log("[kashfi] hotel voucher template v4 — wrapLines active");
  })();
});

/* شارة الإصدار — دليل مرئي أن النسخة الجديدة تعمل فعلاً: إن رأيت "مفعّل ✓"
   فالصفحة تعمل بآخر كود (إصلاح التفاف العنوان والتمدد)؛ إن اختفت العلامة
   فالصفحة تحمل نسخة قديمة من script.js ويجب تحديثها (Cmd+Shift+R) */
(() => {
  const b = document.getElementById("voucherVerBadge");
  if (b) b.textContent = "نسخة القالب v4 — إصلاح الالتفاف مفعّل ✓";
  if (window.console) console.log("[kashfi] hotel voucher template v4 — wrapLines active");
})();