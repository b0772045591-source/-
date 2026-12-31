// רשימות משותפות, מעקב אישי והוצאות, לימוד יומי, מצב הים ורעידות אדמה
import { createHash } from 'node:crypto';
import { YemotClient, clean } from './yemot.js';

const env = process.env;
const LIVE_EXT = (env.LIVE_EXT || '').trim();
const own = env.YEMOT_TOKEN && LIVE_EXT ? new YemotClient(env.YEMOT_TOKEN.trim()) : null;
const TZ = 'Asia/Jerusalem';
let kit;
export const usePlusKit = (value) => { kit = value; };
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
export const fileOf = (kind, value) => `ivr2:/${LIVE_EXT}/${kind}_${createHash('sha256').update(`${env.LINE_SECRET ?? ''}:${kind}:${value}`).digest('hex').slice(0, 20)}.ini`;
export const text = (value, size) => clean(String(value ?? '')).replace(/[|=;\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, size);
export const visible = (context) => {
    if (!context.own || !own) throw new Error('שמירת נתונים פועלת רק בקו הראשי');
    if (!/^\d{8,}$/.test(context.caller)) throw new Error('המספר חסוי, ולכן אין לפי מה לשמור. צריך להתקשר ממספר גלוי');
};
// שינוי אחד בכל פעם לכל קובץ, כדי ששני מתקשרים לא ידרסו זה את זה
const locks = new Map();
export async function locked (what, task) {
    const run = (locks.get(what) ?? Promise.resolve()).catch(() => {}).then(task);
    locks.set(what, run);
    try { return await run; } finally { if (locks.get(what) === run) locks.delete(what); }
}
const lines = async (what) => String(await own.read(what) ?? '').split(/\r?\n/).filter((line) => line.trim() && !line.startsWith(';'));
const write = (what, list) => own.command('UploadTextFile', { what, contents: list.join('\n') || ';' });

/* ---------- רשימה משותפת לפי קוד ---------- */
const misses = new Map();
async function shared ({ action, code, name, items }, context) {
    visible(context);
    const key = String(code ?? '').replace(/\D/g, '');
    if (!/^\d{6,10}$/.test(key)) throw new Error('הקוד של רשימה משותפת הוא בין שש לעשר ספרות, כדי שיהיה קשה לנחש אותו');
    const id = `${today()}/${context.caller}`;
    if ((misses.get(id) ?? 0) >= 8) throw new Error('היו היום יותר מדי קודים שגויים מהמספר הזה. אפשר לנסות שוב מחר');
    const what = fileOf('share', key);
    return locked(what, async () => {
        const list = await lines(what);
        const given = (items ?? []).map((item) => text(item, 150)).filter(Boolean).slice(0, 30);
        if (action === 'create') {
            if (list.length) throw new Error('הקוד הזה כבר תפוס. צריך לבחור קוד אחר');
            const title = text(name, 40) || 'רשימה משותפת';
            await write(what, [`#${title}`, ...given]);
            return { created: true, name: title, next: 'אמור שכל מי שיודע את הקוד ומתקשר לקו יכול לשמוע ולשנות את הרשימה, ולכן נותנים אותו רק למי שסומכים עליו' };
        }
        if (!list.length) { if (misses.size > 2000) misses.clear(); misses.set(id, (misses.get(id) ?? 0) + 1); throw new Error('אין רשימה עם הקוד הזה. אולי הקוד שגוי, ואפשר גם ליצור רשימה חדשה'); }
        const [title, ...current] = list;
        let next = current;
        if (action === 'add') { if (!given.length) throw new Error('חסר מה להוסיף'); next = [...current, ...given]; if (next.length > 100) throw new Error('הרשימה מלאה. יש מקום למאה פריטים'); }
        else if (action === 'remove') { next = current.filter((item) => !given.some((gone) => item.includes(gone))); if (next.length === current.length) throw new Error('הפריט לא נמצא ברשימה'); }
        else if (action !== 'read') throw new Error('הפעולות: create, read, add, remove');
        if (next !== current) await write(what, [title, ...next]);
        return { name: title.slice(1), items: next };
    });
}

/* ---------- מעקב: הוצאות, הרגלים, נקודות ---------- */
async function tracker ({ action, name, amount, note, days }, context) {
    visible(context);
    const what = fileOf('track', context.caller);
    return locked(what, async () => {
        const list = (await lines(what)).map((line) => { const [date, title, value, info] = line.split('|'); return { date, title, value: Number(value), info }; });
        const title = text(name, 40);
        if (action === 'add') {
            const value = amount === undefined ? 1 : Number(amount);
            if (!title || !Number.isFinite(value)) throw new Error('חסר שם המעקב או המספר');
            const next = [...list, { date: today(), title, value, info: text(note, 60) }].slice(-600);
            await write(what, next.map((item) => `${item.date}|${item.title}|${item.value}|${item.info ?? ''}`));
            const same = next.filter((item) => item.title === title);
            const sum = (rows) => Number(rows.reduce((total, item) => total + item.value, 0).toFixed(2));
            return { saved: true, name: title, today: sum(same.filter((item) => item.date === today())), this_month: sum(same.filter((item) => item.date.slice(0, 7) === today().slice(0, 7))) };
        }
        if (action === 'undo') {
            const at = list.findLastIndex((item) => !title || item.title === title);
            if (at < 0) throw new Error('אין רישום לבטל');
            const [gone] = list.splice(at, 1);
            await write(what, list.map((item) => `${item.date}|${item.title}|${item.value}|${item.info ?? ''}`));
            return { removed: gone };
        }
        if (action !== 'report') throw new Error('הפעולות: add, report, undo');
        const from = new Date(Date.parse(today()) - (Math.min(400, Math.max(1, Number(days) || 30)) - 1) * 86_400_000).toISOString().slice(0, 10);
        const rows = list.filter((item) => item.date >= from && (!title || item.title === title));
        const totals = {};
        for (const item of rows) { totals[item.title] ??= { total: 0, times: 0, days: new Set() }; totals[item.title].total += item.value; totals[item.title].times++; totals[item.title].days.add(item.date); }
        return { from, totals: Object.entries(totals).map(([key, item]) => ({ name: key, total: Number(item.total.toFixed(2)), times: item.times, days: item.days.size })), last: rows.slice(-8), ...(rows.length ? {} : { note: 'אין רישומים בתקופה הזו' }) };
    });
}

/* ---------- לימוד יומי ---------- */
const STUDY = { 'Daf Yomi': 'הדף היומי', 'Yerushalmi Yomi': 'ירושלמי יומי', 'Daily Rambam': 'רמב"ם, פרק ליום', 'Daily Rambam (3 Chapters)': 'רמב"ם, שלושה פרקים ליום', 'Parashat Hashavua': 'פרשת השבוע', Haftarah: 'ההפטרה' };
async function learning () {
    const data = await kit.getJson('https://www.sefaria.org/api/calendars?diaspora=0&timezone=Asia/Jerusalem', {}, 8000);
    const items = (data.calendar_items ?? []).filter((item) => Object.hasOwn(STUDY, item.title?.en)).map((item) => ({ what: STUDY[item.title.en], today: item.displayValue?.he, reference: item.ref }));
    if (!items.length) throw new Error('לוח הלימוד היומי לא התקבל עכשיו מהאתר');
    return { items, note: 'להקראת המקור עצמו הפעל read_source עם reference', source: 'ספריא' };
}

/* ---------- ים ורעידות אדמה ---------- */
async function sea ({ city, city_english: english }) {
    const place = await kit.findPlace(city, english);
    const data = await kit.getJson(`https://marine-api.open-meteo.com/v1/marine?${new URLSearchParams({ latitude: place.latitude, longitude: place.longitude, timezone: TZ, current: 'wave_height,sea_surface_temperature', daily: 'wave_height_max', forecast_days: '3', cell_selection: 'sea' })}`, {}, 8000);
    if (!Number.isFinite(data.current?.wave_height)) throw new Error(`אין נתוני ים ליד ${city}. צריך עיר שנמצאת על החוף`);
    return { place: city, wave_height_meters: data.current.wave_height, water_temperature: data.current.sea_surface_temperature, next_days: data.daily.time.map((date, i) => ({ date, highest_wave: data.daily.wave_height_max[i] })), source: 'Open-Meteo', note: 'מידע כללי בלבד. מתרחצים רק בחוף מוכרז עם מציל, ולפי הדגל' };
}
async function quakes () {
    const start = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
    const data = await kit.getJson(`https://earthquake.usgs.gov/fdsnws/event/1/query?${new URLSearchParams({ format: 'geojson', starttime: start, latitude: '31.7', longitude: '35.2', maxradiuskm: '900', minmagnitude: '3', limit: '8', orderby: 'time' })}`, {}, 9000);
    return { last_two_weeks: (data.features ?? []).map((item) => ({ magnitude: item.properties.mag, where: item.properties.place, when: new Date(item.properties.time).toLocaleString('he-IL', { timeZone: TZ }) })), source: 'USGS', note: 'רעידות של 3 ומעלה עד 900 קילומטר מישראל. אין דרך לחזות רעידות' };
}

export const plusHandlers = { shared_list: shared, my_tracker: tracker, get_daily_learning: learning, get_sea: sea, get_earthquakes: quakes };
export function plusDeclarations (fn, param) {
    return [
        fn('shared_list', 'רשימה משותפת לכמה אנשים לפי קוד, למשל קניות של כל הבית', { action: param('create, read, add או remove'), code: param('קוד של 6 עד 10 ספרות'), name: param('שם הרשימה, ביצירה'), items: { type: 'ARRAY', description: 'הפריטים', items: { type: 'STRING' } } }, ['action', 'code']),
        fn('my_tracker', 'מעקב אישי עם סיכומים: הוצאות, תרומות, שעות עבודה, דפים שנלמדו, הליכה, נקודות לילדים', { action: param('add, report או undo'), name: param('שם המעקב, לדוגמה: הוצאות אוכל'), amount: param('המספר להוסיף', 'NUMBER'), note: param('הערה'), days: param('לכמה ימים אחורה הסיכום', 'NUMBER') }, ['action']),
        fn('get_daily_learning', 'הלימוד היומי: הדף היומי, ירושלמי, רמב"ם היומי, הפרשה וההפטרה'),
        fn('get_sea', 'גובה הגלים וטמפרטורת הים ליד עיר חוף', { city: param('העיר בעברית'), city_english: param('העיר באנגלית') }, ['city', 'city_english']),
        fn('get_earthquakes', 'רעידות אדמה אחרונות באזור')
    ];
}
export const plusGuide = () => 'יש גם רשימות משותפות לפי קוד, מעקב אישי עם סיכומים (הוצאות, שעות עבודה, לימוד, נקודות לילדים), לימוד יומי, מצב הים ורעידות אדמה.';
