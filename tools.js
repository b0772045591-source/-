// הכלים שהעוזר יכול להפעיל בזמן שיחה: שעה ותאריך, מזג אוויר, זמני היום, אוטובוסים והשארת הודעה
const TZ = 'Asia/Jerusalem';
const URLS = {
    geo: process.env.GEO_URL || 'https://geocoding-api.open-meteo.com/v1/search',
    weather: process.env.WEATHER_URL || 'https://api.open-meteo.com/v1/forecast',
    zmanim: process.env.ZMANIM_URL || 'https://www.hebcal.com/zmanim',
    bus: process.env.BUS_URL || 'https://open-bus-stride-api.hasadna.org.il'
};

async function getJson (url, headers = {}, timeout = 6000) {
    const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'phone-assistant/1.0', ...headers }, signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
    return res.json();
}

function gematria (number) {
    let rest = number % 1000;
    let out = '';
    for (const [value, letter] of [[400, 'ת'], [300, 'ש'], [200, 'ר'], [100, 'ק'], [90, 'צ'], [80, 'פ'], [70, 'ע'], [60, 'ס'], [50, 'נ'], [40, 'מ'], [30, 'ל'], [20, 'כ'], [10, 'י'], [9, 'ט'], [8, 'ח'], [7, 'ז'], [6, 'ו'], [5, 'ה'], [4, 'ד'], [3, 'ג'], [2, 'ב'], [1, 'א']]) {
        if (rest === 15) { out += 'טו'; break; }
        if (rest === 16) { out += 'טז'; break; }
        while (rest >= value) { out += letter; rest -= value; }
    }
    return out.length > 1 ? `${out.slice(0, -1)}"${out.slice(-1)}` : `${out}'`;
}

function hebrewDate (date) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('he-u-ca-hebrew', { timeZone: TZ, day: 'numeric', month: 'long', year: 'numeric' })
        .formatToParts(date).map((part) => [part.type, part.value]));
    return `${gematria(Number(parts.day))} ב${parts.month} ${gematria(Number(parts.year))}`;
}

export function now (date = new Date()) {
    const format = (options) => new Intl.DateTimeFormat('he-IL', { timeZone: TZ, ...options }).format(date);
    return {
        time: format({ hour: '2-digit', minute: '2-digit' }),
        weekday: format({ weekday: 'long' }),
        date: format({ day: 'numeric', month: 'long', year: 'numeric' }),
        hebrew_date: hebrewDate(date),
        hebrew_date_after_sunset: hebrewDate(new Date(date.getTime() + 86_400_000)),
        note: 'אחרי השקיעה מתחיל התאריך העברי של היום הבא. אם לא ברור אם כבר שקעה השמש, אמור את שניהם'
    };
}

const places = new Map();
async function findPlace (city, english) {
    const name = String(city ?? '').trim().slice(0, 60);
    const latin = String(english ?? '').trim().slice(0, 60);
    if (!name) throw new Error('חסר שם עיר');
    if (places.has(name)) return places.get(name);
    let found;
    // שמות כמו "בני-ברק" נמצאים לפעמים רק עם רווח
    for (const variant of new Set([name, name.replace(/[-־]/g, ' '), name.replace(/ /g, '-'), latin, latin.replace(/[-']/g, ' ').trim()].filter(Boolean))) {
        const data = await getJson(`${URLS.geo}?${new URLSearchParams({ name: variant, count: '10', language: 'he' })}`);
        const results = data.results ?? [];
        found = results.find((item) => ['IL', 'PS'].includes(item.country_code)) ?? found ?? results[0];
        if (found && ['IL', 'PS'].includes(found.country_code)) break;
    }
    if (!found) throw new Error('העיר לא נמצאה');
    places.set(name, found);
    return found;
}

const SKY = { 0: 'בהיר', 1: 'בהיר ברובו', 2: 'מעונן חלקית', 3: 'מעונן', 45: 'ערפל', 48: 'ערפל', 51: 'טפטוף', 53: 'טפטוף', 55: 'טפטוף', 56: 'טפטוף קפוא', 57: 'טפטוף קפוא', 61: 'גשם קל', 63: 'גשם', 65: 'גשם חזק', 66: 'גשם קפוא', 67: 'גשם קפוא', 71: 'שלג קל', 73: 'שלג', 75: 'שלג כבד', 77: 'גרגירי שלג', 80: 'ממטרים', 81: 'ממטרים', 82: 'ממטרים חזקים', 85: 'ממטרי שלג', 86: 'ממטרי שלג', 95: 'סופת רעמים', 96: 'סופת רעמים וברד', 99: 'סופת רעמים וברד' };

async function weather ({ city, city_english: english }) {
    const place = await findPlace(city, english);
    const data = await getJson(`${URLS.weather}?${new URLSearchParams({
        latitude: place.latitude, longitude: place.longitude, timezone: TZ, forecast_days: '4',
        current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
    })}`);
    return {
        place: String(city), country: place.country_code === 'IL' || place.country_code === 'PS' ? 'ישראל' : place.country,
        now: { temperature: Math.round(data.current.temperature_2m), feels_like: Math.round(data.current.apparent_temperature), sky: SKY[data.current.weather_code] ?? '', wind_kmh: Math.round(data.current.wind_speed_10m) },
        days: data.daily.time.map((day, i) => ({
            day: new Intl.DateTimeFormat('he-IL', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`)),
            min: Math.round(data.daily.temperature_2m_min[i]), max: Math.round(data.daily.temperature_2m_max[i]),
            sky: SKY[data.daily.weather_code[i]] ?? '', rain_chance_percent: data.daily.precipitation_probability_max[i]
        }))
    };
}

async function zmanim ({ city, city_english: english, date }) {
    const place = await findPlace(city, english);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date ?? '') ? date : new Date().toLocaleDateString('en-CA', { timeZone: TZ });
    const data = await getJson(`${URLS.zmanim}?${new URLSearchParams({ cfg: 'json', latitude: place.latitude, longitude: place.longitude, tzid: place.timezone ?? TZ, date: day })}`);
    const names = { alotHaShachar: 'עלות השחר', misheyakir: 'משיכיר', sunrise: 'הנץ החמה', sofZmanShmaMGA: 'סוף זמן קריאת שמע מגן אברהם', sofZmanShma: 'סוף זמן קריאת שמע הגר"א', sofZmanTfillaMGA: 'סוף זמן תפילה מגן אברהם', sofZmanTfilla: 'סוף זמן תפילה הגר"א', chatzot: 'חצות היום', minchaGedola: 'מנחה גדולה', minchaKetana: 'מנחה קטנה', plagHaMincha: 'פלג המנחה', sunset: 'שקיעה', tzeit85deg: 'צאת הכוכבים 8.5 מעלות', tzeit72min: 'צאת הכוכבים רבנו תם 72 דקות' };
    const times = {};
    for (const [key, label] of Object.entries(names)) {
        if (data.times?.[key]) times[label] = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: data.location?.tzid ?? TZ }).format(new Date(data.times[key]));
    }
    return { place: String(city), date: day, times, source: 'אתר Hebcal', note: 'חישוב לפי מיקום. יש שיטות שונות, ולהכרעה הלכתית מפנים ללוח מקומי ולרב' };
}

// לוח הזמנים המתוכנן של משרד התחבורה, דרך "אוטובוס פתוח" של הסדנא לידע ציבורי
const stops = new Map();
async function bus ({ stop_code: stopCode, line }) {
    const code = String(stopCode ?? '').replace(/\D/g, '');
    if (!/^\d{1,6}$/.test(code)) throw new Error('צריך את מספר התחנה שכתוב על השלט');
    const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ });
    const key = `${today}/${code}`;
    if (!stops.has(key)) {
        const found = await getJson(`${URLS.bus}/gtfs_stops/list?${new URLSearchParams({ code, date_from: today, date_to: today, limit: '1' })}`, {}, 12_000);
        if (!found[0]) throw new Error('התחנה לא נמצאה');
        if (stops.size > 500) stops.clear();
        stops.set(key, found[0]);
    }
    const stop = stops.get(key);
    const wanted = String(line ?? '').trim();
    const from = Date.now();
    const rides = await getJson(`${URLS.bus}/gtfs_ride_stops/list?${new URLSearchParams({
        gtfs_stop_ids: stop.id, arrival_time_from: new Date(from).toISOString(), arrival_time_to: new Date(from + (wanted ? 120 : 45) * 60_000).toISOString(),
        ...(wanted ? { gtfs_route__route_short_name: wanted } : {}), order_by: 'arrival_time asc', limit: '40'
    })}`, {}, 12_000);
    const seen = new Set();
    const departures = [];
    for (const ride of rides) {
        const time = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(new Date(ride.arrival_time));
        const id = `${ride.gtfs_route__route_short_name}/${time}`;
        if (seen.has(id)) continue;
        seen.add(id);
        departures.push({
            line: ride.gtfs_route__route_short_name,
            destination: String(ride.gtfs_route__route_long_name ?? '').split('<->').at(-1).replace(/-[^-]*#?$/, '').trim(),
            time, minutes: Math.round((new Date(ride.arrival_time) - from) / 60_000)
        });
        if (departures.length === 8) break;
    }
    return { stop_name: stop.name, city: stop.city, departures, note: departures.length ? 'לפי לוח הזמנים המתוכנן, לא לפי מיקום האוטובוס בפועל. יש לומר זאת למתקשר' : 'לא נמצאו נסיעות מתוכננות בזמן הקרוב' };
}

const MAIL_URL = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
export const validMail = (url) => MAIL_URL.test(url ?? '') || Boolean(process.env.MAIL_TEST && url);

async function leaveMessage ({ name, phone, message }, context) {
    const body = String(message ?? '').trim().slice(0, 2000);
    if (!body) throw new Error('ההודעה ריקה');
    context.messages = (context.messages ?? 0) + 1;
    if (context.messages > 3) throw new Error('אפשר להשאיר עד שלוש הודעות בשיחה');
    const { time, date, hebrew_date: hebrew } = now();
    const lines = [`שם: ${String(name ?? '').slice(0, 80) || 'לא נמסר'}`, `טלפון שנמסר: ${String(phone ?? '').replace(/[^\d+]/g, '').slice(0, 20) || 'לא נמסר'}`, `התקשר ממספר: ${context.caller}`, `זמן: ${date}, ${hebrew}, ${time}`, '', body];
    const res = await fetch(context.mail, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ subject: 'הודעה חדשה מהקו הטלפוני', body: lines.join('\n') }), signal: AbortSignal.timeout(12_000)
    });
    const reply = await res.text();
    if (!res.ok || !/^ok/.test(reply.trim())) throw new Error('שליחת ההודעה נכשלה');
    return { sent: true };
}

const param = (description, type = 'STRING') => ({ type, description });
const ENGLISH = param('שם העיר באנגלית, באיות המקובל במפות, לדוגמה Betar Illit');
const fn = (name, description, properties = {}, required = []) => ({ name, description, ...(Object.keys(properties).length ? { parameters: { type: 'OBJECT', properties, required } } : {}) });

export function declarations (context) {
    const list = [
        fn('get_time', 'השעה עכשיו בישראל, היום בשבוע, התאריך הלועזי והתאריך העברי'),
        fn('get_weather', 'מזג האוויר עכשיו ותחזית לארבעה ימים בעיר מסוימת', { city: param('שם העיר בעברית'), city_english: ENGLISH }, ['city', 'city_english']),
        fn('get_zmanim', 'זמני היום לפי עיר: הנץ, סוף זמן קריאת שמע, חצות, מנחה, שקיעה, צאת הכוכבים', { city: param('שם העיר בעברית'), city_english: ENGLISH, date: param('תאריך לועזי בצורה YYYY-MM-DD, רק אם ביקשו יום אחר') }, ['city', 'city_english']),
        fn('get_bus_arrivals', 'שעות האוטובוסים הקרובים בתחנה לפי לוח הזמנים המתוכנן', { stop_code: param('מספר התחנה שכתוב על שלט התחנה, בדרך כלל חמש ספרות'), line: param('מספר הקו, אם ביקשו קו מסוים') }, ['stop_code'])
    ];
    if (context.mail) list.push(fn('leave_message', 'שולח למייל של בעל הקו הודעה שהמתקשר השאיר. להפעיל רק אחרי שהמתקשר אישר את הנוסח', { name: param('שם המתקשר'), phone: param('מספר לחזרה, אם מסר'), message: param('תוכן ההודעה, מלא ומדויק') }, ['message']));
    return list;
}

export function toolGuide (context) {
    const current = now();
    return `השיחה התחילה ב${current.weekday}, ${current.date}, ${current.hebrew_date}, בשעה ${current.time}.
יש לך כלים לשעה ותאריך, מזג אוויר, זמני היום ואוטובוסים. לשאלות כאלה תמיד הפעל את הכלי, ואל תענה מהזיכרון. אם חסרה עיר או מספר תחנה, שאל.
בזמן בדיקה אמור "רגע, אני בודק". אמור שעות ומספרים בצורה טבעית, ומתוך רשימה רק את מה ששאלו עליו. אם כלי נכשל, אמור שהמידע לא זמין כרגע.
בזמני היום ציין שהם לפי חישוב, ושלמעשה יש לבדוק בלוח מקומי.
${context.mail ? 'אם המתקשר רוצה להשאיר הודעה לבעל הקו: שאל לשמו ומה ההודעה, חזור עליה בקצרה, ורק אחרי אישור שלו הפעל את leave_message. אמור שההודעה תישלח במייל יחד עם המספר שממנו התקשר.' : 'אין אפשרות להשאיר כאן הודעה לבעל הקו.'}
מידע אחר מהאינטרנט, כמו חדשות או מחירים, אינו זמין לך.${context.info ? `\n\nמידע שבעל הקו ביקש למסור למתקשרים. ענה לפיו כשהוא רלוונטי, ואל תמציא פרטים שאינם בו:\n<info>\n${context.info}\n</info>` : ''}`;
}

const handlers = { get_time: () => now(), get_weather: weather, get_zmanim: zmanim, get_bus_arrivals: bus, leave_message: leaveMessage };

export async function runTool (name, args, context) {
    if (!Object.hasOwn(handlers, name) || (name === 'leave_message' && !context.mail)) return { error: 'הכלי אינו קיים' };
    try {
        return { result: await handlers[name](args ?? {}, context) };
    } catch (error) {
        console.error(`[כלי] ${name}:`, String(error.message).slice(0, 200));
        return { error: error.name === 'TimeoutError' || /fetch failed|\d{3}$/.test(error.message) ? 'המידע אינו זמין כרגע' : error.message };
    }
}

// הערות מתחילות בנקודה פסיק ואינן נמסרות לעוזר
export const cleanInfo = (raw) => String(raw ?? '').split(/\r?\n/).filter((line) => !line.trim().startsWith(';')).join('\n').trim().slice(0, 8000);
