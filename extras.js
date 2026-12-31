// אפשרויות נוספות וחינמיות לשיחה: חישובים, מטבעות, לוח עברי, מקורות, דרכים, רשימות אישיות, טיימר ועוד
import { createHash, randomInt } from 'node:crypto';
import { YemotClient, clean } from './yemot.js';

const env = process.env;
const TZ = 'Asia/Jerusalem';
const LIVE_EXT = (env.LIVE_EXT || '').trim();
const own = env.YEMOT_TOKEN ? new YemotClient(env.YEMOT_TOKEN.trim()) : null;
const HEBCAL = env.HEBCAL_URL || 'https://www.hebcal.com';
const SEFARIA = env.SEFARIA_URL || 'https://www.sefaria.org';
const BOI = env.BOI_URL || 'https://boi.org.il/PublicApi/GetExchangeRates';
const OSRM = env.OSRM_URL || 'https://router.project-osrm.org';
const FLIGHTS = env.FLIGHTS_URL || 'https://data.gov.il/api/3/action/datastore_search';

// tools.js מעביר לכאן את החיפוש ואת הבקשות, כדי שלא תהיה תלות מעגלית
let kit = {};
export const useKit = (value) => { kit = value; };
const day = (date = new Date()) => date.toLocaleDateString('en-CA', { timeZone: TZ });
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') && !Number.isNaN(Date.parse(value));
const saved = new Map();
async function cached (key, minutes, load) {
    const item = saved.get(key);
    if (item && Date.now() - item.time < minutes * 60_000) return item.data;
    const data = await load();
    if (saved.size > 400) saved.clear();
    saved.set(key, { data, time: Date.now() });
    return data;
}

/* ---------- חישוב ---------- */
export function evaluate (text) {
    const source = String(text ?? '').replace(/[×xX]/g, '*').replace(/÷|:/g, '/').replace(/−/g, '-').replace(/,/g, '').replace(/\*\*/g, '^').replace(/\s+/g, '');
    if (!source || source.length > 200) throw new Error('התרגיל אינו תקין');
    let at = 0;
    const take = (char) => source[at] === char && Boolean(++at);
    const atom = () => {
        if (take('-')) return -power();
        if (take('+')) return power();
        if (source.startsWith('sqrt', at)) { at += 4; const value = atom(); if (value < 0) throw new Error('אין שורש למספר שלילי'); return Math.sqrt(value); }
        if (take('(')) { const value = sum(); if (!take(')')) throw new Error('חסר סוגר'); return value; }
        const number = /^\d+(\.\d+)?|^\.\d+/.exec(source.slice(at))?.[0];
        if (!number) throw new Error('התרגיל אינו תקין');
        at += number.length;
        return Number(number);
    };
    const percent = () => { let value = atom(); while (take('%')) value /= 100; return value; };
    const power = () => { const base = percent(); return take('^') ? base ** power() : base; };
    const product = () => {
        let value = power();
        for (;;) {
            if (take('*')) value *= power();
            else if (take('/')) { const by = power(); if (by === 0) throw new Error('אי אפשר לחלק באפס'); value /= by; } else return value;
        }
    };
    const sum = () => { let value = product(); for (;;) { if (take('+')) value += product(); else if (take('-')) value -= product(); else return value; } };
    const value = sum();
    if (at !== source.length || !Number.isFinite(value)) throw new Error('התרגיל אינו תקין');
    return Number(value.toPrecision(12));
}
const calculate = ({ expression }) => ({ expression, result: evaluate(expression) });

/* ---------- מטבעות ---------- */
async function currency ({ amount, from, to }) {
    const rates = await cached('boi', 30, async () => {
        const data = await kit.getJson(BOI, {}, 8000);
        return Object.fromEntries((data.exchangeRates ?? []).map((item) => [item.key, { rate: item.currentExchangeRate / (item.unit || 1), updated: String(item.lastUpdate ?? '').slice(0, 10) }]));
    });
    const code = (value, fallback) => String(value || fallback).trim().toUpperCase();
    const [a, b] = [code(from, 'USD'), code(to, 'ILS')];
    const rate = (name) => { if (name === 'ILS') return 1; if (!rates[name]) throw new Error(`אין שער למטבע ${name.slice(0, 5)}`); return rates[name].rate; };
    const sum = Number(amount) || 1;
    return { amount: sum, from: a, to: b, result: Number((sum * rate(a) / rate(b)).toFixed(4)), updated: (rates[a] ?? rates[b])?.updated, source: 'השער היציג של בנק ישראל', note: 'בבנק או בחלפן השער שונה, ויש עמלות' };
}

/* ---------- לוח עברי ---------- */
async function shabbatTimes ({ city, city_english: english, country }) {
    const place = await kit.findPlace(city, english, country);
    const minutes = /ירושלים/.test(city) ? 40 : 20;
    const data = await cached(`shabbat/${place.latitude}/${place.longitude}/${day()}`, 120, () => kit.getJson(`${HEBCAL}/shabbat?${new URLSearchParams({ cfg: 'json', latitude: place.latitude, longitude: place.longitude, tzid: place.timezone ?? TZ, b: minutes, M: 'on', lg: 'he', i: (place.country_code ?? 'IL') === 'IL' ? 'on' : 'off', leyning: 'off' })}`));
    const items = (data.items ?? []).filter((item) => ['candles', 'havdalah', 'parashat', 'holiday'].includes(item.category) && !(item.category === 'holiday' && item.subcat === 'modern'))
        .map((item) => ({ what: item.category === 'candles' ? 'הדלקת נרות' : item.category === 'havdalah' ? 'צאת השבת או החג' : item.hebrew ?? item.title, date: String(item.date).slice(0, 10), ...(String(item.date).includes('T') ? { time: String(item.date).slice(11, 16) } : {}) }));
    return { place: city, items, note: `הדלקת נרות לפי ${minutes} דקות לפני השקיעה. יש מנהגים ושיטות שונים, ולמעשה בודקים בלוח המקומי` };
}

async function jewishCalendar ({ from, days }) {
    const start = isDate(from) ? from : day();
    const length = Math.min(60, Math.max(1, Number(days) || 14));
    const end = new Date(Date.parse(start) + (length - 1) * 86_400_000).toISOString().slice(0, 10);
    const data = await cached(`cal/${start}/${length}`, 360, () => kit.getJson(`${HEBCAL}/hebcal?${new URLSearchParams({ v: '1', cfg: 'json', maj: 'on', min: 'on', mod: 'off', nx: 'on', mf: 'on', ss: 'on', s: 'on', i: 'on', lg: 'he', o: 'on', ...(length <= 8 ? { F: 'on' } : {}), start, end })}`));
    return { from: start, to: end, events: (data.items ?? []).slice(0, 60).map((item) => ({ date: String(item.date).slice(0, 10), event: item.hebrew ?? item.title, ...(item.category === 'dafyomi' ? { kind: 'הדף היומי' } : {}) })), source: 'Hebcal' };
}

const MONTHS = ['Nisan', 'Iyyar', 'Sivan', 'Tamuz', 'Av', 'Elul', 'Tishrei', 'Cheshvan', 'Kislev', 'Tevet', "Sh'vat", 'Adar', 'Adar1', 'Adar2'];
async function convertDate ({ date, hebrew_day: d, hebrew_month: m, hebrew_year: y }) {
    if (isDate(date)) {
        const [gy, gm, gd] = date.split('-');
        const data = await kit.getJson(`${HEBCAL}/converter?${new URLSearchParams({ cfg: 'json', gy, gm: Number(gm), gd: Number(gd), g2h: '1' })}`);
        return { date, weekday: weekday(date), hebrew: data.hebrew, events: (data.events ?? []).slice(0, 4), note: 'לתאריך שלפני השקיעה. אחרי השקיעה זה היום העברי הבא' };
    }
    if (!MONTHS.includes(m) || !(d >= 1 && d <= 30)) throw new Error('חסר תאריך לועזי, או יום וחודש עבריים');
    const year = Number(y) || Number(new Intl.DateTimeFormat('en-u-ca-hebrew', { timeZone: TZ, year: 'numeric' }).formatToParts(new Date()).find((part) => part.type === 'year')?.value);
    const find = async (hy) => {
        const data = await kit.getJson(`${HEBCAL}/converter?${new URLSearchParams({ cfg: 'json', hy, hm: m, hd: Number(d), h2g: '1' })}`);
        return { date: `${data.gy}-${String(data.gm).padStart(2, '0')}-${String(data.gd).padStart(2, '0')}`, hebrew: data.hebrew };
    };
    let found = await find(year);
    // בלי שנה, הכוונה בדרך כלל לפעם הבאה
    if (!y && found.date < day()) found = await find(year + 1);
    return { ...found, weekday: weekday(found.date), days_from_today: Math.round((Date.parse(found.date) - Date.parse(day())) / 86_400_000), note: 'היום העברי מתחיל בערב שלפני התאריך הלועזי' };
}
const weekday = (date) => new Intl.DateTimeFormat('he-IL', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));

function dateMath ({ from, to, add_days: add }) {
    const start = isDate(from) ? from : day();
    if (isDate(to)) return { from: start, to, days: Math.round((Date.parse(to) - Date.parse(start)) / 86_400_000), weekday_to: weekday(to) };
    const days = Math.trunc(Number(add));
    if (!Number.isFinite(days) || Math.abs(days) > 40_000) throw new Error('חסר תאריך שני או מספר ימים');
    const result = new Date(Date.parse(start) + days * 86_400_000).toISOString().slice(0, 10);
    return { from: start, result, weekday: weekday(result) };
}

/* ---------- מקורות: רק תנ"ך, תלמוד, שולחן ערוך ורמב"ם ---------- */
const allowed = (categories) => categories[0] === 'Tanakh' ? !categories.some((item) => /Comment|Targum|Rishonim|Acharonim|Midrash/.test(item))
    : categories[0] === 'Talmud' ? ['Bavli', 'Yerushalmi'].includes(categories[1]) && !categories.some((item) => /Comment|Rishonim|Acharonim|Guides/.test(item))
        : categories[0] === 'Halakhah' && (['Mishneh Torah', 'Shulchan Arukh'].includes(categories[1])) && !categories.some((item) => /Comment/.test(item));
const plain = (html) => String(html).replace(/<sup[^>]*>.*?<\/sup>|<i class="footnote">.*?<\/i>/g, '').replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/[\u0591-\u05AF\u05BD\u05BF\u05C0\u05C3-\u05C5]/g, '').replace(/\{[פס]\}/g, '').replace(/־/g, ' ')
    // קריאה בקול: שם הוי"ה נאמר "השם"
    .replace(/(?<![א-ת])([ולבכשמה][\u05B0-\u05BC]*)?י[\u05B0-\u05BC]*ה[\u05B0-\u05BC]*ו[\u05B0-\u05BC]*ה[\u05B0-\u05BC]*(?![א-ת])/g, (_, prefix) => `${prefix ? prefix[0] === 'ו' ? 'ו' : prefix[0] : ''}השם`).replace(/\s+/g, ' ').trim();
async function readSource ({ reference, part }) {
    const name = String(reference ?? '').trim().slice(0, 100);
    if (!/^[\w ,.':()-]+$/.test(name)) throw new Error('חסר מראה מקום מדויק');
    const data = await cached(`src/${name}`, 720, () => kit.getJson(`${SEFARIA}/api/texts/${encodeURIComponent(name.replace(/ /g, '_'))}?context=0&commentary=0&pad=0`, {}, 9000));
    if (data.error || !data.he) throw new Error('לא מצאתי מקור מדויק לכך');
    if (!allowed(data.categories ?? [])) throw new Error('המקור אינו זמין בקו הזה');
    const text = [data.he].flat(5).map(plain).filter(Boolean).join(' ');
    if (!text) throw new Error('לא מצאתי מקור מדויק לכך');
    const size = 1500;
    const pieces = [];
    for (let at = 0; at < text.length;) {
        let end = Math.min(text.length, at + size);
        if (end < text.length) end = Math.max(text.lastIndexOf(' ', end), at + 200);
        pieces.push(text.slice(at, end).trim());
        at = end;
    }
    const index = Math.min(pieces.length, Math.max(1, Math.trunc(Number(part)) || 1));
    return { source: data.heRef, text: pieces[index - 1], part: index, parts: pieces.length, note: `הקרא את הטקסט בדיוק כפי שהוא, מילה במילה, בלי פירוש ובלי פסיקה.${index < pieces.length ? ' בסוף שאל אם להמשיך לחלק הבא' : ''}` };
}

/* ---------- דרכים, עולם, טיסות ---------- */
async function route ({ from, to, from_english: a, to_english: b }) {
    const [start, end] = await Promise.all([kit.findPlace(from, a), kit.findPlace(to, b)]);
    const data = await cached(`way/${from}/${to}`, 720, () => kit.getJson(`${OSRM}/route/v1/driving/${start.longitude},${start.latitude};${end.longitude},${end.latitude}?overview=false`, {}, 9000));
    const way = data.routes?.[0];
    if (!way) throw new Error('לא נמצא מסלול');
    return { from, to, kilometers: Math.round(way.distance / 1000), minutes_without_traffic: Math.round(way.duration / 60), note: 'נסיעה ברכב בין מרכזי הערים, בלי עומסי תנועה', source: 'OpenStreetMap' };
}

async function worldTime ({ city, city_english: english, country }) {
    const place = await kit.findPlace(city, english, country);
    const zone = place.timezone ?? TZ;
    const show = (timeZone) => new Intl.DateTimeFormat('he-IL', { timeZone, weekday: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date());
    return { city, time: show(zone), israel: show(TZ) };
}

const FLIGHT_RESOURCE = 'e83f763b-b7d7-479e-b172-ae981ddc6de5';
async function flight ({ number }) {
    const wanted = String(number ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const parts = /^([A-Z0-9]{2})(\d{1,4})$/.exec(wanted);
    if (!parts) throw new Error('חסר מספר טיסה, לדוגמה LY 315');
    const data = await cached(`fly/${wanted}`, 3, () => kit.getJson(`${FLIGHTS}?${new URLSearchParams({ resource_id: FLIGHT_RESOURCE, limit: '100', q: parts[2] })}`, {}, 9000));
    const list = (data.result?.records ?? []).filter((item) => String(item.CHOPER).trim() === parts[1] && Number(item.CHFLTN) === Number(parts[2]))
        .map((item) => ({ direction: item.CHAORD === 'A' ? 'נוחתת בנתב"ג' : 'ממריאה מנתב"ג', city: item.CHLOC1TH || item.CHLOC1T, planned: item.CHSTOL, updated: item.CHPTOL, terminal: item.CHTERM, status: item.CHRMINH || item.CHRMINE }));
    if (!list.length) throw new Error('הטיסה לא נמצאה בלוח של נתב"ג בימים הקרובים');
    return { flight: wanted, list: list.slice(0, 4), source: 'רשות שדות התעופה' };
}

/* ---------- הגרלה וטיימר ---------- */
function randomPick ({ options, min, max, count }) {
    const list = (options ?? []).map((item) => String(item).slice(0, 80)).filter(Boolean).slice(0, 100);
    const size = Math.max(1, Math.min(20, Math.trunc(Number(count)) || 1));
    if (list.length) {
        const pool = [...list];
        const picked = [];
        while (picked.length < size && pool.length) picked.push(pool.splice(randomInt(pool.length), 1)[0]);
        return { picked };
    }
    const low = Math.trunc(Number(min ?? 1));
    const high = Math.trunc(Number(max));
    if (!(high >= low) || high - low > 1e9) throw new Error('חסר טווח מספרים או רשימה לבחירה');
    return { picked: Array.from({ length: size }, () => randomInt(low, high + 1)) };
}

function setTimer ({ minutes, seconds, label }, context) {
    const time = Math.round((Number(minutes) || 0) * 60 + (Number(seconds) || 0));
    if (!(time >= 5 && time <= 12 * 60)) throw new Error('הטיימר פועל רק בזמן השיחה, בין חמש שניות לשתים עשרה דקות');
    context.timers = (context.timers ?? 0) + 1;
    if (context.timers > 10) throw new Error('יש כבר יותר מדי טיימרים');
    const name = clean(String(label ?? '')).slice(0, 80);
    const { live } = context;
    live?.busy?.((time + 5) * 1000);
    setTimeout(() => live?.say(`[הודעת מערכת: הטיימר הסתיים${name ? `: ${name}` : ''}. אמור זאת עכשיו למתקשר]`), time * 1000).unref();
    return { set: true, seconds: time, next: 'אמור שהטיימר הופעל, ושהוא פועל כל עוד השיחה פתוחה' };
}

/* ---------- רשימות אישיות ---------- */
const locks = new Map();
const fileOf = (caller) => `ivr2:/${LIVE_EXT}/list_${createHash('sha256').update(`${env.LINE_SECRET ?? ''}:${caller}`).digest('hex').slice(0, 20)}.ini`;
async function lists ({ action, list, items }, context) {
    if (!context.own || !own) throw new Error('רשימות אישיות פועלות רק בקו הראשי');
    if (!/^\d{8,}$/.test(context.caller)) throw new Error('כדי לשמור רשימה צריך להתקשר ממספר שאינו חסוי');
    const what = fileOf(context.caller);
    const before = locks.get(what) ?? Promise.resolve();
    const task = before.catch(() => {}).then(async () => {
        const data = new Map();
        for (const line of ((await own.read(what)) ?? '').split(/\r?\n/)) {
            const at = line.indexOf('=');
            if (at > 0) data.set(line.slice(0, at), line.slice(at + 1).split('|').filter(Boolean));
        }
        const text = (value, size) => clean(String(value ?? '')).replace(/[=|;\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, size);
        const name = text(list, 40) || 'כללי';
        const given = (items ?? []).map((item) => text(item, 200)).filter(Boolean).slice(0, 30);
        if (action === 'names') return { lists: [...data.keys()] };
        const current = data.get(name) ?? [];
        if (action === 'read' || !action) return { list: name, items: current, ...(current.length ? {} : { other_lists: [...data.keys()] }) };
        if (action === 'add') {
            if (!given.length) throw new Error('חסר מה להוסיף');
            if (current.length + given.length > 80 || (!data.has(name) && data.size >= 15)) throw new Error('הרשימה מלאה');
            data.set(name, [...current, ...given]);
        } else if (action === 'remove') {
            const left = current.filter((item) => !given.some((gone) => item === gone || item.includes(gone)));
            if (left.length === current.length) return { changed: false, items: current, note: 'הפריט לא נמצא' };
            if (left.length) data.set(name, left); else data.delete(name);
        } else if (action === 'clear') data.delete(name);
        else throw new Error('הפעולות: add, read, remove, clear, names');
        await own.command('UploadTextFile', { what, contents: [...data].map(([key, values]) => `${key}=${values.join('|')}`).join('\n') || ';' });
        return { saved: true, list: name, items: data.get(name) ?? [] };
    });
    locks.set(what, task);
    try { return await task; } finally { if (locks.get(what) === task) locks.delete(what); }
}

async function systemStatus (args, context) {
    if (!context.admin) throw new Error('צריך קודם כניסה למערכת עם yemot_login');
    const [info, dir] = await Promise.all([context.admin.command('GetSession'), context.admin.command('GetIVR2Dir', { path: 'ivr2:/' })]);
    return { units: info.units, name: info.name, units_expire: info.unitsExpireDate, extensions: (dir.dirs ?? []).slice(0, 60).map((item) => ({ number: item.name, title: item.extTitle, type: item.extType })) };
}

export const extraHandlers = { calculate, convert_currency: currency, get_shabbat_times: shabbatTimes, get_jewish_calendar: jewishCalendar, convert_date: convertDate, date_math: dateMath, read_source: readSource, get_route: route, get_world_time: worldTime, get_flight: flight, random_pick: randomPick, set_timer: setTimer, my_lists: lists, yemot_status: systemStatus };
export function extraDeclarations (fn, param) {
    const number = (text) => param(text, 'NUMBER');
    const texts = (description) => ({ type: 'ARRAY', description, items: { type: 'STRING' } });
    const city = { city: param('שם העיר בעברית'), city_english: param('שם העיר באנגלית'), country: param('קוד מדינה בשתי אותיות, רק מחוץ לישראל') };
    return [
        fn('calculate', 'חישוב מדויק. חובה בכל תרגיל שאינו פשוט', { expression: param('תרגיל בסימנים + - * / ^ % sqrt וסוגריים, לדוגמה (250*18%)+40') }, ['expression']),
        fn('convert_currency', 'המרת מטבע ושער יציג', { amount: number('הסכום'), from: param('קוד מטבע, לדוגמה USD'), to: param('קוד מטבע, ברירת מחדל ILS') }),
        fn('get_shabbat_times', 'כניסת ויציאת השבת או החג הקרובים ופרשת השבוע, לפי עיר', city, ['city', 'city_english']),
        fn('get_jewish_calendar', 'חגים, צומות, ראשי חודשים, פרשות וספירת העומר. עד שמונה ימים כולל גם הדף היומי', { from: param('תאריך התחלה YYYY-MM-DD, ברירת מחדל היום'), days: number('כמה ימים, עד 60') }),
        fn('convert_date', 'המרה בין תאריך לועזי לעברי, ומציאת התאריך הבא של יום הולדת או יום זיכרון עברי', { date: param('תאריך לועזי YYYY-MM-DD'), hebrew_day: number('יום בחודש העברי'), hebrew_month: param(`אחד מ: ${MONTHS.join(', ')}`), hebrew_year: number('שנה עברית במספרים, רק אם נאמרה') }),
        fn('date_math', 'כמה ימים בין תאריכים, או איזה תאריך יהיה בעוד מספר ימים', { from: param('YYYY-MM-DD, ברירת מחדל היום'), to: param('YYYY-MM-DD'), add_days: number('מספר ימים להוסיף, או שלילי') }),
        fn('read_source', 'הקראת פרק או מקור מדויק מהתנ"ך כולל תהילים, תלמוד בבלי וירושלמי, רמב"ם ושולחן ערוך. חובה להפעיל ולא לצטט מהזיכרון', { reference: param('מראה המקום באנגלית לפי ספריא, לדוגמה: Psalms 20; Genesis 1:1-5; Berakhot 2a; Mishneh Torah, Prayer and the Priestly Blessing 1; Shulchan Arukh, Orach Chayim 1'), part: number('מספר החלק להמשך קריאה') }, ['reference']),
        fn('get_route', 'מרחק וזמן נסיעה ברכב בין שתי ערים', { from: param('עיר המוצא'), to: param('עיר היעד'), from_english: param('עיר המוצא באנגלית'), to_english: param('עיר היעד באנגלית') }, ['from', 'to']),
        fn('get_world_time', 'השעה עכשיו בעיר אחרת בעולם', city, ['city', 'city_english']),
        fn('get_flight', 'מצב טיסה בנתב"ג לפי מספר טיסה', { number: param('קוד החברה והמספר, לדוגמה LY315') }, ['number']),
        fn('random_pick', 'הגרלה הוגנת: בחירה מרשימה או מספר אקראי', { options: texts('האפשרויות'), min: number('מספר נמוך'), max: number('מספר גבוה'), count: number('כמה לבחור') }),
        fn('set_timer', 'טיימר בזמן השיחה, עד 12 דקות', { minutes: number('דקות'), seconds: number('שניות'), label: param('למה הטיימר') }),
        fn('my_lists', 'רשימות אישיות שנשמרות למתקשר בין שיחות: קניות, משימות, הערות, אנשי קשר', { action: param('add, read, remove, clear או names'), list: param('שם הרשימה'), items: texts('הפריטים') }, ['action']),
        fn('yemot_status', 'יתרת היחידות ורשימת השלוחות הראשיות במערכת, אחרי כניסה עם yemot_login')
    ];
}
export const extraGuide = () => `יש לך כלים גם לחישובים, מטבעות, זמני שבת, לוח עברי, המרת תאריכים, הקראת מקורות, מרחקים, שעה בעולם, טיסות, הגרלות, טיימר ורשימות אישיות.
לפני מחיקת רשימה בקש אישור. בקשה לקרוא תהילים או מקור: תמיד read_source. אל תשמור ברשימות סיסמאות או פרטי תשלום.
בלי כלי אתה יכול: לתרגם ולהיות מתורגמן בין שתי שפות, ללמד אנגלית בשיחה עם תיקונים, לתרגל לוח כפל, חשבון וכתיב, להכתיב הכתבה, לבחון על חומר שהמתקשר מוסר, להסביר נושאי לימוד כלליים, לספר סיפור או סיפור שהמאזין בוחר בו מה יקרה, לשחק עשרים שאלות, חידות, חידון נקודות, ארץ עיר וניחוש מספר, לנסח מכתב, ברכה, מודעה או נאום ולהקריא אותם לאט להכתבה, לתת רעיונות למתנות, לארוחות ולארגון אירוע, מתכונים שלב אחר שלב עם טיימר, תכנון תקציב וסדר יום, תרגול ריאיון עבודה או שיחה קשה, ותרגילי נשימה ורוגע פשוטים.
במשחק או בתרגול: שאלה אחת בכל פעם, חכה לתשובה, אמור אם נכון ושמור ניקוד.
כששואלים מה אתה יכול לעשות, תן ארבע או חמש דוגמאות מגוונות בלבד והצע לשמוע עוד.`;
