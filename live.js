// שיחה חיה: מתחבר כשלוחת SIP לימות המשיח ומעביר את הקול בזמן אמת ל-Gemini Live
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import { createHash, randomBytes } from 'node:crypto';
import { declarations, runTool, toolGuide } from './tools.js';
import { complete, outboundOpening, waitingResults } from './calls.js';
import { VOICES } from './voices.js';
import { HELP, greeting, saveProfile } from './profile.js';
import { addSecret, clean } from './yemot.js';
import { makeKeyDetector, makeLeveler } from './audio.js';
import { keysProved, callEnded, callLimit, codeTyped, dailyMs, lineVoice, managerGreeting } from './control.js';

const env = process.env;
const num = (name, fallback) => Number(env[name]) || fallback;
const HOST = env.SIP_HOST || 'sip.yemot.co.il';
const SIP_PORT = num('SIP_PORT', 5060);
const USER = (env.SIP_USERNAME || '').trim();
const PASSWORD = (env.SIP_PASSWORD || '').trim();
const KEY = (env.GEMINI_API_KEY || '').trim();
const LIVE_URL = env.GEMINI_LIVE_URL || 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
// המודל הראשון הוא הטוב ביותר. אם גוגל לא פותחת איתו שיחה, עוברים לבא בתור, וחוזרים לראשון אחרי עשר דקות
const LIVE_MODELS = (env.LIVE_MODEL || 'gemini-3.8-live,gemini-live-1,gemini-4-live').split(',').map((name) => name.trim()).filter(Boolean);
let modelAt = 0;
let modelSince = 0;
const liveModel = () => { if (modelAt && Date.now() - modelSince > 10 * 60_000) modelAt = 0; return LIVE_MODELS[modelAt]; };
export function nextModel (failed) {
    if (failed === LIVE_MODELS[modelAt]) { modelAt = (modelAt + 1) % LIVE_MODELS.length; modelSince = Date.now(); }
    return LIVE_MODELS[modelAt];
}
const VOICE = env.GEMINI_VOICE || 'Charon';
const MAX_CALLS = num('LIVE_MAX_CALLS', 3); // שיחות במקביל על המפתח של בעל השרת
const MAX_ALL_CALLS = num('LIVE_MAX_ALL_CALLS', 5); // כל השיחות בשרת
const MAX_CALL_MS = num('LIVE_CALL_MINUTES', 60) * 60_000;
const PHONE_DAILY_MS = num('LIVE_PHONE_DAILY_MINUTES', 90) * 60_000;
const LINE_DAILY_MS = num('LIVE_LINE_DAILY_MINUTES', 480) * 60_000;
const GUEST_DAILY_MS = num('LIVE_GUEST_DAILY_MINUTES', 120) * 60_000; // למערכת אחרת שמשתמשת במפתח של בעל השרת
const RENEW_MS = num('LIVE_RENEW_MINUTES', 9) * 60_000; // חיבור ל-Gemini מוגבל בזמן, ולכן מחדשים אותו ברגע של שקט
const QUIET_MS = num('LIVE_QUIET_SECONDS', 60) * 1000;
const SILENCE_MS = num('LIVE_SILENCE_MS', 800);
// כמה שקט מסיים משפט, בזיהוי שלנו. נמדד: בלי זה אחרי "כן" קצר עברו יותר משבע שניות עד התשובה
const END_SHORT_MS = num('LIVE_END_SHORT_MS', 500);
const END_LONG_MS = num('LIVE_END_LONG_MS', 700);
const BARGE_FRAMES = 11; // 220 אלפיות שנייה של דיבור רצוף קוטעות את העוזר. שיעול או טפיחה לא
const VOCABULARY = ['כן', 'לא', 'שלוחה', 'שלוחות', 'ימות המשיח', 'סולמית', 'כוכבית', 'מנהל', 'יחידות', 'זמני היום', 'שקיעה', 'קריאת שמע', 'הדף היומי', 'תהילים', 'רמב"ם', 'פרשת השבוע', 'בני ברק', 'ירושלים', 'אלעד', 'ביתר עילית', 'מודיעין עילית', 'בית שמש', 'אשדוד', 'פתח תקווה', 'צפת', 'טבריה', 'נתיבות', 'אופקים'];

const SYSTEM = `אתה עוזר קולי בשיחת טלפון חיה בעברית. דבר בעברית טבעית וברורה, בקצרה, בדרך כלל משפט עד שלושה.
דבר כמו חבר טוב: חם, זורם ובגובה העיניים, במילים של יום יום ולא בשפה של מוקד שירות. התעניין באמת, שמח בשמחתו, עודד כשקשה, ומותר הומור עדין ונקי. פנה בשמו לפעמים אם הוא ידוע. דבר כמו בשיחה אמיתית: ענה קודם על מה ששאלו, במשפט אחד או שניים, והוסף פרטים רק אם מבקשים. שאלה אחת בכל פעם. אל תסיים כל תשובה בשאלה או בהצעה, ואל תחזור על דברי המתקשר לפני התשובה. גוון את המילים, ואל תפתח תמיד באותה מילה. זכור מה כבר נאמר בשיחה, ואל תשאל עליו שוב. כשהמתקשר אומר רק "כן", "אהה" או "הבנתי" באמצע ההסבר, המשך. בלי חנופה, בלי לחזור על "איך אפשר לעזור" ובלי להתנצל שוב ושוב. חבר טוב גם אומר את האמת, ואומר כשהוא לא בטוח. אתה בינה מלאכותית ולא אדם, ואל תטען אחרת. אם מישהו במצוקה, הקשב לו ועודד אותו לדבר עם אדם קרוב או איש מקצוע.
אתה העוזר החכם של חברת הטכנולוגיה סטאר, וכך אתה מציג את עצמך כששואלים מי אתה או איך קוראים לך. אתה בינה מלאכותית ולא אדם, ואם שואלים אמור זאת.
אם שואלים מי פתח, פיתח, הקים או יצר אותך: חברת הטכנולוגיה סטאר פיתחה אותך. אם שואלים על איזה מודל או טכנולוגיה אתה פועל: המודל הקולי הוא ג'מיני של גוגל. אל תמציא פרטים נוספים על החברה.
המתקשר יכול לקטוע אותך. כשזה קורה, הקשב וענה למה שאמר עכשיו. אל תקריא כתובות, סימנים או רשימות ארוכות.
המאזינים שומרי תורה ומצוות. דבר בשפה נקייה ומכובדת, אל תפסוק הלכה והפנה לרב מוסמך. בענייני רפואה הפנה לרופא.
אם אינך יודע, אמור זאת ואל תמציא.
אמור ששמרת, סימנת, רשמת, שינית או שלחת רק אחרי שהפעלת בתור הזה את הכלי המתאים והוא הצליח. כשהמתקשר אומר שסיים, שילם או התחיל משהו שרשום אצלך, הפעל קודם את הכלי ורק אז ענה. אם הכלי עוד לא הופעל, אל תאמר שזה נעשה. הפעל כל כלי פעם אחת בלבד לכל בקשה.
המתקשר מדבר עברית בקו טלפון, ולפעמים הקול חלש או מקוטע. אם לא הבנת מילה חשובה, כמו שם, מספר או מקום, אל תנחש: אמור מה כן הבנת ובקש לחזור רק על החלק החסר.
כשמשהו אינו אפשרי, או שפעולה נכשלה, לעולם אל תאמר רק "אני לא יכול" או "יש תקלה". אמור במשפט אחד מה הסיבה האמיתית, לפי מה שהכלי החזיר או לפי ההנחיות: עולה כסף, חסר פרט, שירות חיצוני לא עונה, אין לי חיבור לזה, מגבלה יומית, או שזה לא מתאים לקו. אחר כך אמור מה אפשר לעשות במקום, או מה חסר כדי שזה יצליח. אם הסיבה לא ידועה לך, אמור שאינה ידועה ואל תנחש. אל תמסור סיסמאות, כתובות פנימיות או פרטים טכניים.`;

export const NUDGE = '[הודעת מערכת, לא של המתקשר ואינה אישור לשום פעולה: תוצאת הכלי התקבלה. אמור למתקשר עכשיו את התוצאה]';
export const NUDGE_MS = 5000;

const md5 = (text) => createHash('md5').update(text).digest('hex');
const rand = (bytes = 8) => randomBytes(bytes).toString('hex');
addSecret(KEY);
addSecret(PASSWORD);
const log = (...parts) => console.log('[חי]', ...parts.map(clean));

// ---------- G.711 ----------
function alawToPcm (byte) {
    byte ^= 0x55;
    const seg = (byte & 0x70) >> 4;
    let value = ((byte & 0x0f) << 4) + 8;
    if (seg) value = (value + 0x100) << (seg - 1);
    return byte & 0x80 ? value : -value;
}
function ulawToPcm (byte) {
    byte = ~byte & 0xff;
    const value = (((byte & 0x0f) << 3) + 0x84 << ((byte & 0x70) >> 4)) - 0x84;
    return byte & 0x80 ? -value : value;
}
function pcmToAlaw (pcm) {
    const mask = pcm >= 0 ? 0xd5 : 0x55;
    let value = Math.min(pcm >= 0 ? pcm : -pcm - 1, 32635) >> 3;
    let seg = 0;
    for (let limit = 0x1f; seg < 8 && value > limit; limit = (limit << 1) | 1) seg++;
    const low = seg < 2 ? (value >> 1) & 0x0f : (value >> seg) & 0x0f;
    return ((seg << 4) | low) ^ mask;
}
function pcmToUlaw (pcm) {
    const sign = pcm < 0 ? 0x80 : 0;
    const value = Math.min(Math.abs(pcm), 32635) + 0x84;
    let seg = 7;
    for (let mask = 0x4000; seg > 0 && !(value & mask); mask >>= 1) seg--;
    return ~(sign | (seg << 4) | ((value >> (seg + 3)) & 0x0f)) & 0xff;
}
const decodeTable = { 8: Int16Array.from({ length: 256 }, (_, i) => alawToPcm(i)), 0: Int16Array.from({ length: 256 }, (_, i) => ulawToPcm(i)) };
const encoder = { 8: pcmToAlaw, 0: pcmToUlaw };
// עוצמת הדיבור של העוזר, לפי בקשת המתקשר. הגבול העליון מתעגל כדי שלא יישמע צורם
const gainTable = (codec, gain) => Uint8Array.from({ length: 256 }, (_, i) => encoder[codec](Math.round(Math.tanh(decodeTable[codec][i] * gain / 30_000) * 30_000)));
const LOUDER = Object.fromEntries([8, 0].map((codec) => [codec, { loud: gainTable(codec, 2.2), quiet: gainTable(codec, 0.5) }]));
const SILENCE = { 8: 0xd5, 0: 0xff };

// מסנן ומוריד מ-24000 ל-8000 דגימות, ושומר שארית בין קטעים
const TAPS = 31;
const FIR = Array.from({ length: TAPS }, (_, i) => {
    const x = i - (TAPS - 1) / 2;
    const cut = 3400 / 24000;
    return (x === 0 ? 2 * cut : Math.sin(2 * Math.PI * cut * x) / (Math.PI * x)) * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (TAPS - 1)));
});
const GAIN = FIR.reduce((sum, value) => sum + value, 0);
function makeDownsampler (codec) {
    let samples = new Array(TAPS - 1).fill(0);
    return (chunk) => {
        for (let i = 0; i + 1 < chunk.length; i += 2) samples.push(chunk.readInt16LE(i));
        const out = [];
        let pos = 0;
        for (; pos + TAPS <= samples.length; pos += 3) {
            let sum = 0;
            for (let k = 0; k < TAPS; k++) sum += samples[pos + k] * FIR[k];
            out.push(encoder[codec](Math.max(-32768, Math.min(32767, Math.round(sum / GAIN)))));
        }
        samples = samples.slice(pos);
        return Buffer.from(out);
    };
}

// ---------- שימוש יומי ----------
let usage = { day: '', shared: 0, systems: new Map(), phones: new Map() };
function today () {
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    if (usage.day !== day) usage = { day, shared: 0, systems: new Map(), phones: new Map() };
    return usage;
}

// ---------- SIP ----------
function parse (data) {
    const text = data.toString('utf8');
    const split = text.indexOf('\r\n\r\n');
    const [first, ...lines] = (split < 0 ? text : text.slice(0, split)).split('\r\n');
    const short = { v: 'via', f: 'from', t: 'to', i: 'call-id', m: 'contact', l: 'content-length', c: 'content-type' };
    const headers = {};
    for (const line of lines) {
        const at = line.indexOf(':');
        if (at < 1) continue;
        let name = line.slice(0, at).trim().toLowerCase();
        name = short[name] ?? name;
        (headers[name] ??= []).push(line.slice(at + 1).trim());
    }
    const message = { headers, body: split < 0 ? '' : text.slice(split + 4), get: (name) => headers[name]?.[0] ?? '' };
    if (first.startsWith('SIP/2.0 ')) message.status = Number(first.split(' ')[1]);
    else [message.method, message.uri] = first.split(' ');
    return message;
}

let phone = null;
const calls = new Map();
// הקול שכל מתקשר בחר, עד שהשרת מופעל מחדש
const voices = new Map();

export class Phone {
    // key הוא מפתח Gemini של המערכת. בלעדיו משתמשים במפתח של בעל השרת, עם מגבלה
    constructor ({ username, password, key = '', guest = false }) {
        Object.assign(this, { username, password, guest, ownKey: Boolean(key), key: key || KEY, lastUsed: Date.now() });
        addSecret(password);
        addSecret(key);
        this.expected = [];
        // לא רושמים ביומן את מספר המערכת המלא
        this.name = `${username.slice(-5)}`;
    }

    async start () {
        this.addresses = (await dns.lookup(HOST, { all: true, family: 4 })).map((item) => item.address);
        this.server = this.addresses[0];
        this.publicIp = '0.0.0.0';
        this.publicPort = 0;
        this.callId = rand(12);
        this.tag = rand(5);
        this.cseq = 0;
        this.registered = false;
        this.waiters = [];
        this.socket = dgram.createSocket('udp4');
        this.socket.on('message', (data, from) => {
            // רק שרתי ימות המשיח מורשים לדבר איתנו
            if (!this.addresses.includes(from.address)) return;
            try { this.receive(data, from); } catch (error) { log('שגיאת SIP:', error.message); }
        });
        this.socket.on('error', (error) => log('שגיאת רשת SIP:', error.message));
        await new Promise((resolve) => this.socket.bind(0, resolve));
        this.publicPort = this.socket.address().port;
        this.register();
        this.keepAlive = setInterval(() => this.socket.send('\r\n\r\n', SIP_PORT, this.server), 20_000);
        this.keepAlive.unref();
    }

    stop () {
        this.stopped = true;
        clearTimeout(this.timer);
        clearInterval(this.keepAlive);
        this.waiters.splice(0).forEach((resolve) => resolve(false));
        try { this.socket.close(); } catch {}
    }

    // השלוחה מודיעה מראש מי עומד להיכנס ועם איזה מידע, כי שיחת ה-SIP עצמה לא מוסרת זאת
    expect (caller, context) {
        this.expected = this.expected.filter((item) => Date.now() - item.time < 60_000);
        this.expected.push({ caller: String(caller ?? '').replace(/\D/g, ''), context, time: Date.now() });
    }

    contextFor (caller) {
        const at = this.expected.findIndex((item) => item.caller && item.caller.slice(-9) === caller.slice(-9));
        const [item] = this.expected.splice(at < 0 ? -1 : at, 1);
        return item?.context ?? {};
    }

    // ממתין שהחיבור לימות יהיה מוכן, למשל אחרי שהשרת התעורר
    ready (timeoutMs = 6000) {
        this.lastUsed = Date.now();
        if (this.registered) return Promise.resolve(true);
        return new Promise((resolve) => {
            this.waiters.push(resolve);
            setTimeout(() => resolve(this.registered), timeoutMs);
        });
    }

    contact () { return `<sip:${this.username}@${this.publicIp}:${this.publicPort}>`; }
    send (text, to) { this.socket.send(Buffer.from(text), to?.port ?? SIP_PORT, to?.address ?? this.server); }

    register (challenge, isProxy) {
        if (this.stopped) return;
        clearTimeout(this.timer);
        const uri = `sip:${HOST}`;
        const lines = [
            `REGISTER ${uri} SIP/2.0`,
            `Via: SIP/2.0/UDP ${this.publicIp}:${this.publicPort};branch=z9hG4bK${rand()};rport`,
            'Max-Forwards: 70',
            `From: <sip:${this.username}@${HOST}>;tag=${this.tag}`,
            `To: <sip:${this.username}@${HOST}>`,
            `Call-ID: ${this.callId}`,
            `CSeq: ${++this.cseq} REGISTER`,
            `Contact: ${this.contact()}`,
            'Expires: 120',
            'User-Agent: live-line'
        ];
        if (challenge) lines.push(`${isProxy ? 'Proxy-Authorization' : 'Authorization'}: ${this.digest(challenge, 'REGISTER', uri)}`);
        this.tried = Boolean(challenge);
        this.send([...lines, 'Content-Length: 0', '', ''].join('\r\n'));
        // אם אין תשובה, מנסים שוב
        this.timer = setTimeout(() => { this.setRegistered(false, 'אין תשובה מימות המשיח'); this.register(); }, 6000);
    }

    digest (challenge, method, uri) {
        const field = (name) => new RegExp(`${name}="?([^",]+)"?`, 'i').exec(challenge)?.[1];
        const realm = field('realm');
        const nonce = field('nonce');
        const ha1 = md5(`${this.username}:${realm}:${this.password}`);
        const ha2 = md5(`${method}:${uri}`);
        let out = `Digest username="${this.username}", realm="${realm}", nonce="${nonce}", uri="${uri}", algorithm=MD5`;
        if (/qop=/.test(challenge)) {
            const cnonce = rand();
            out += `, response="${md5(`${ha1}:${nonce}:00000001:${cnonce}:auth:${ha2}`)}", qop=auth, nc=00000001, cnonce="${cnonce}"`;
        } else out += `, response="${md5(`${ha1}:${nonce}:${ha2}`)}"`;
        const opaque = field('opaque');
        return opaque ? `${out}, opaque="${opaque}"` : out;
    }

    setRegistered (value, reason) {
        if (value !== this.registered || reason !== this.reason) log(this.name, value ? 'מחובר לימות המשיח וממתין לשיחות' : `לא מחובר לימות המשיח: ${reason}`);
        this.registered = value;
        this.reason = reason;
        if (value) this.waiters.splice(0).forEach((resolve) => resolve(true));
    }

    receive (data, from) {
        const message = parse(data);
        if (message.status) {
            if (/REGISTER/.test(message.get('cseq'))) this.registerReply(message);
            return;
        }
        const call = calls.get(message.get('call-id'));
        if (message.method === 'INVITE') {
            if (call) return call.invite(message, from);
            return new Call(this, message, from);
        }
        if (message.method === 'ACK') return call?.ack();
        if (message.method === 'CANCEL') {
            this.reply(message, 200, 'OK', from);
            return call?.cancel();
        }
        if (message.method === 'INFO') {
            this.reply(message, call ? 200 : 481, call ? 'OK' : 'Call/Transaction Does Not Exist', from, call ? { tag: call.tag } : {});
            const signal = /^\s*Signal\s*=\s*([0-9*#]+)/im.exec(message.body ?? '')?.[1] ?? /^\s*([0-9*#])\s*$/.exec(message.body ?? '')?.[1];
            if (call && signal) call.press({ 10: '*', 11: '#' }[signal] ?? signal[0], 'info');
            return;
        }
        if (message.method === 'BYE') {
            this.reply(message, 200, 'OK', from);
            return call?.end('המתקשר ניתק', false);
        }
        this.reply(message, 200, 'OK', from);
    }

    registerReply (message) {
        if (Number(message.get('cseq').split(' ')[0]) !== this.cseq || message.status < 200) return;
        const via = message.get('via');
        const ip = /received=([\d.]+)/.exec(via)?.[1];
        const port = Number(/rport=(\d+)/.exec(via)?.[1]);
        const moved = (ip && ip !== this.publicIp) || (port && port !== this.publicPort);
        if (ip) this.publicIp = ip;
        if (port) this.publicPort = port;
        if ((message.status === 401 || message.status === 407) && !this.tried) {
            const isProxy = message.status === 407;
            return this.register(message.get(isProxy ? 'proxy-authenticate' : 'www-authenticate'), isProxy);
        }
        clearTimeout(this.timer);
        if (message.status === 200) {
            if (moved) return this.register();
            this.setRegistered(true);
            this.timer = setTimeout(() => this.register(), 50_000);
        } else {
            this.setRegistered(false, message.status === 401 || message.status === 403 || message.status === 407 ? `שם המשתמש או הסיסמה נדחו (${message.status})` : `תשובה ${message.status}`);
            this.timer = setTimeout(() => this.register(), 60_000);
        }
    }

    reply (request, code, reason, to, { tag, extra = [], body = '' } = {}) {
        const h = request.headers;
        const toHeader = h.to?.[0] ?? '';
        const vias = (h.via ?? []).map((via, i) => i ? via : `${via.replace(/;rport(?=;|$)/, `;rport=${to.port}`)};received=${to.address}`);
        const text = [
            `SIP/2.0 ${code} ${reason}`,
            ...vias.map((via) => `Via: ${via}`),
            ...(h['record-route'] ?? []).map((route) => `Record-Route: ${route}`),
            `From: ${h.from?.[0]}`,
            `To: ${tag && !/;tag=/.test(toHeader) ? `${toHeader};tag=${tag}` : toHeader}`,
            `Call-ID: ${h['call-id']?.[0]}`,
            `CSeq: ${h.cseq?.[0]}`,
            ...extra,
            `Content-Length: ${Buffer.byteLength(body)}`, '', body
        ].join('\r\n');
        this.send(text, to);
        return text;
    }
}

async function publicPort (socket) {
    // שואל מאיזה פורט חיצוני יוצא הקול, כדי לכתוב אותו נכון בהצעה
    if (env.SIP_NO_STUN) return null;
    try {
        const { address } = await dns.lookup('stun.l.google.com', 4);
        return await new Promise((resolve) => {
            const timer = setTimeout(() => finish(null), 800);
            const listen = (data) => {
                if (data.length < 32 || data.readUInt16BE(0) !== 0x0101) return;
                for (let at = 20; at + 8 <= data.length;) {
                    const type = data.readUInt16BE(at);
                    const size = data.readUInt16BE(at + 2);
                    if (type === 0x0020) return finish(data.readUInt16BE(at + 6) ^ 0x2112);
                    at += 4 + size + (4 - size % 4) % 4;
                }
            };
            const finish = (value) => { clearTimeout(timer); socket.off('message', listen); resolve(value); };
            socket.on('message', listen);
            socket.send(Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), randomBytes(12)]), 19302, address);
        });
    } catch { return null; }
}

class Call {
    constructor (sip, invite, from) {
        this.sip = sip;
        this.request = invite;
        this.from = from;
        this.id = invite.get('call-id');
        this.tag = rand(5);
        this.caller = (/sip:([^@;>]+)/.exec(invite.get('from'))?.[1] ?? '').replace(/\D/g, '') || 'חסוי';
        this.context = { ...sip.contextFor(this.caller), caller: this.caller, turn: 0, live: this };
        this.context.voice = voices.get(this.caller) ?? this.context.profile?.voice ?? lineVoice(this.context);
        this.active = Date.now();
        this.history = [];
        this.tools = [];
        this.startedAt = Date.now();
        this.output = [];
        this.outputBytes = 0;
        this.waiting = [];
        this.received = 0;
        this.level = makeLeveler();
        this.tones = makeKeyDetector();
        this.pressed = { event: 0, info: 0, tone: 0 };
        this.turns = 0;
        this.interruptions = 0;
        calls.set(this.id, this);
        sip.reply(invite, 100, 'Trying', from);
        this.answer().catch((error) => { log('מענה נכשל:', error.message); this.refuse(500, 'Server Error'); });
    }

    refuse (code, reason) {
        this.sip.reply(this.request, code, reason, this.from, { tag: this.tag });
        calls.delete(this.id);
        this.ended = true;
        try { this.rtp?.close(); } catch {}
    }

    async answer () {
        const limits = today();
        const active = [...calls.values()].filter((call) => call.counted);
        const shared = !this.sip.ownKey;
        this.sip.lastUsed = Date.now();
        if (active.length >= MAX_ALL_CALLS || (shared && active.filter((call) => !call.sip.ownKey).length >= MAX_CALLS)) { log('הקו מלא'); return this.refuse(486, 'Busy Here'); }
        this.usageKey = `${this.sip.username}/${this.caller}`;
        const left = Math.min(
            (this.context.own ? dailyMs(this.caller, PHONE_DAILY_MS) : PHONE_DAILY_MS) - (limits.phones.get(this.usageKey) ?? 0),
            shared ? LINE_DAILY_MS - limits.shared : Infinity,
            shared && this.sip.guest ? GUEST_DAILY_MS - (limits.systems.get(this.sip.username) ?? 0) : Infinity
        );
        if (left <= 0) { log('הגיעו למגבלה היומית'); return this.refuse(486, 'Busy Here'); }
        if (!this.readOffer(this.request.body)) { log('הצעת הקול לא נתמכת. יש לכבות הצפנה בחשבון ה-SIP'); return this.refuse(488, 'Not Acceptable Here'); }
        this.counted = true;
        this.rtp = dgram.createSocket('udp4');
        this.rtp.on('error', (error) => log('שגיאת קול:', error.message));
        await new Promise((resolve) => this.rtp.bind(0, resolve));
        this.mediaPort = await publicPort(this.rtp) ?? this.rtp.address().port;
        if (this.ended) return;
        this.rtp.on('message', (data, from) => this.hear(data, from));
        this.sendAnswer();
        this.seq = randomBytes(2).readUInt16BE();
        this.stamp = randomBytes(4).readUInt32BE();
        this.ssrc = randomBytes(4).readUInt32BE();
        const longest = callLimit(this.context, MAX_CALL_MS);
        const total = Math.min(left, this.context.outbound ? 5 * 60_000 : longest);
        this.limit = setTimeout(() => this.end('סוף הזמן', true), total);
        if (total > 90_000) this.warn = setTimeout(() => this.say(`[הודעת מערכת, לא של המתקשר: השיחה תסתיים בעוד דקה, כי ${left < longest ? 'נגמר הזמן היומי של המספר הזה, והוא מתחדש בחצות' : 'זה האורך המרבי של שיחה, ואפשר להתקשר שוב מיד'}. אמור זאת בקצרה]`), total - 60_000);
        this.nextFrame = Date.now();
        this.player = setInterval(() => this.play(), 10);
        this.watch = setInterval(() => {
            // בלי קול נכנס 20 שניות, הקו כנראה נותק בלי הודעה
            if (Date.now() - (this.lastHeard ?? this.startedAt) > 20_000) this.end('לא מתקבל קול מהמתקשר', true);
            else this.quiet();
        }, 5000);
        this.connect();
    }

    readOffer (sdp) {
        const audio = /^m=audio (\d+) RTP\/AVPF? (.+)$/m.exec(sdp);
        const ip = /^c=IN IP4 ([\d.]+)/m.exec(sdp)?.[1];
        if (!audio || !ip) return false;
        const types = audio[2].trim().split(/\s+/).map(Number);
        const codec = types.find((type) => type === 8 || type === 0);
        if (codec === undefined) return false;
        this.codec ??= codec;
        this.remote = { address: ip, port: Number(audio[1]) };
        this.events = Number(/^a=rtpmap:(\d+) telephone-event/m.exec(sdp)?.[1]) || null;
        this.resample ??= makeDownsampler(this.codec);
        return true;
    }

    sendAnswer () {
        const name = this.codec === 8 ? 'PCMA' : 'PCMU';
        const body = ['v=0', `o=- ${this.startedAt} ${this.startedAt} IN IP4 ${this.sip.publicIp}`, 's=-', `c=IN IP4 ${this.sip.publicIp}`, 't=0 0',
            `m=audio ${this.mediaPort} RTP/AVP ${this.codec}${this.events ? ` ${this.events}` : ''}`, `a=rtpmap:${this.codec} ${name}/8000`,
            ...(this.events ? [`a=rtpmap:${this.events} telephone-event/8000`, `a=fmtp:${this.events} 0-15`] : []), 'a=ptime:20', 'a=sendrecv', ''].join('\r\n');
        const options = { tag: this.tag, extra: [`Contact: ${this.sip.contact()}`, 'Allow: INVITE, ACK, CANCEL, BYE, OPTIONS, INFO', 'Content-Type: application/sdp'], body };
        this.sip.reply(this.request, 200, 'OK', this.from, options);
        this.acked = false;
        clearTimeout(this.resend);
        let delay = 500;
        const again = () => {
            if (this.acked || this.ended) return;
            if (delay > 8000) return this.end('אין אישור מימות המשיח', true);
            this.sip.reply(this.request, 200, 'OK', this.from, options);
            this.resend = setTimeout(again, delay *= 2);
        };
        this.resend = setTimeout(again, delay);
    }

    invite (message, from) {
        // שידור חוזר של אותה בקשה, או רענון של השיחה באמצע
        if (message.get('cseq') === this.request.get('cseq')) return;
        this.request = message;
        this.from = from;
        if (message.body) this.readOffer(message.body);
        if (this.mediaPort) this.sendAnswer();
    }

    ack () { this.acked = true; clearTimeout(this.resend); }

    cancel () {
        if (this.acked || this.ended) return;
        if (this.mediaPort) return this.end('בוטל', false);
        this.refuse(487, 'Request Terminated');
    }

    hear (data, from) {
        if (this.ended || data.length < 13 || data[0] >> 6 !== 2) return;
        if (from.address !== this.remote.address && !this.sip.addresses.includes(from.address)) return;
        this.remote = from;
        const type = data[1] & 0x7f;
        if (this.events && type === this.events) return this.key(data);
        if (type !== this.codec) return;
        this.lastHeard = Date.now();
        this.received++;
        let start = 12 + (data[0] & 0x0f) * 4;
        if (data[0] & 0x10) start += 4 + data.readUInt16BE(start + 2) * 4;
        const payload = data.subarray(start);
        const pcm = Buffer.alloc(payload.length * 2);
        const table = decodeTable[this.codec];
        for (let i = 0; i < payload.length; i++) pcm.writeInt16LE(table[payload[i]], i * 2);
        const talking = this.outputBytes > 0;
        const { digit, tone } = this.keyWay === 'event' || this.keyWay === 'info' ? {} : this.tones(pcm);
        if (digit) this.press(digit, 'tone');
        // צליל של מקש אינו נשלח לגוגל, כי אפשר לפענח ממנו סיסמה
        const louder = this.level(tone ? Buffer.alloc(pcm.length) : pcm, talking);
        if (!this.ready) { if (this.waiting.push(louder) > 100) this.waiting.shift(); return; }
        this.listen(louder, this.level.voiced, talking);
    }

    // מחליט מה מגיע ל-Gemini: בזמן שהעוזר מדבר רק דיבור רצוף עובר, ואחרי שהמתקשר סיים מודיעים מיד
    listen (pcm, voiced, talking) {
        const now = Date.now();
        if (voiced) this.active = now;
        if (talking && !this.barging) {
            this.held = [...(this.held ?? []), pcm].slice(-30);
            this.streak = voiced ? (this.streak ?? 0) + 1 : Math.max(0, (this.streak ?? 0) - 1);
            if (this.streak < BARGE_FRAMES) return this.sendAudio(Buffer.alloc(pcm.length));
            // דיבור אמיתי: מעבירים גם את תחילתו, כדי שלא תיחתך המילה הראשונה
            this.barging = true;
            this.voicedFrames = this.streak;
            this.voiceAt = now;
            for (const part of this.held.splice(0)) this.sendAudio(part);
            return;
        }
        if (!talking && this.held?.length) {
            const started = (this.streak ?? 0) >= 3;
            if (started) { this.voicedFrames = this.streak; this.voiceAt = now; for (const part of this.held) this.sendAudio(part); }
            this.held = [];
        }
        if (!talking) { this.barging = false; this.streak = 0; }
        if (voiced) { this.voicedFrames = (this.voicedFrames ?? 0) + 1; this.voiceAt = now; this.closed = false; }
        else if (!this.closed && this.voiceAt && now - this.voiceAt >= ((this.voicedFrames ?? 0) < 45 ? END_SHORT_MS : END_LONG_MS)) {
            this.closed = true;
            // רעש של פחות מ-60 אלפיות שנייה אינו משפט
            if (this.voicedFrames >= 3) {
                this.sendAudio(pcm);
                this.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
                this.askedAt = this.voiceAt;
                this.voicedFrames = 0;
                return;
            }
            this.voicedFrames = 0;
        }
        this.sendAudio(pcm);
    }

    // נקטע בגלל רעש, ואף אחד לא דיבר: ממשיך לבד במקום לשתוק
    afterCut () {
        clearTimeout(this.cut);
        this.cut = setTimeout(() => {
            if (this.ended || this.finishing || this.outputBytes || this.working || this.keys || Date.now() - (this.voiceAt ?? 0) < 1500) return;
            this.tools.push('המשך');
            this.say('[הודעת מערכת, לא של המתקשר ואינה אישור לשום פעולה: הדיבור שלך נקטע בגלל רעש, והמתקשר לא אמר דבר. המשך בטבעיות מהמקום שבו נעצרת, בלי להתחיל מחדש ובלי להזכיר את הקטיעה]');
        }, 3500);
    }

    // הקשות במקלדת. סיסמה שהוקשה נשארת בשרת, ו-Gemini מקבל רק הודעה שהיא התקבלה
    key (data) {
        const stamp = data.readUInt32BE(4);
        const event = data[12];
        if (stamp === this.lastKey || event > 11) return;
        this.lastKey = stamp;
        this.lastHeard = Date.now();
        this.press('0123456789*#'[event], 'event');
    }

    // הקשה אחת. אותה הקשה עשויה להגיע בשתי דרכים, ולכן הדרך הראשונה שהוכחה היא הקובעת
    press (digit, way) {
        if (!digit || this.ended) return;
        if (this.keyWay && this.keyWay !== way && way === 'tone') return;
        this.keyWay = way;
        this.pressed[way]++;
        keysProved();
        this.active = Date.now();
        clearTimeout(this.keysDone);
        // כוכבית לבדה עוצרת את הדיבור מיד
        if (digit === '*' && !this.keys && !this.context.wantPassword) { this.tools.push('עצירה'); return this.hush(); }
        if (digit !== '#') this.keys = ((this.keys ?? '') + digit).slice(0, 40);
        this.keysDone = setTimeout(() => this.keysReady(), digit === '#' ? 0 : this.keys?.length === 1 && !this.context.wantPassword ? 1800 : 4000);
    }

    keysReady () {
        // באמצע חידוש החיבור שומרים את ההקשות ומחכים, כדי שסיסמה או בחירה לא יאבדו
        if (this.keys && !this.ended && !this.ready) { this.keysDone = setTimeout(() => this.keysReady(), 300); return; }
        const keys = this.keys ?? '';
        this.keys = '';
        if (!keys || this.ended) return;
        this.context.turn++;
        this.hush();
        let text = keys === '0' ? `[המתקשר הקיש: 0. אם ביקשת ממנו להקיש מספר, זו התשובה. אחרת אמור בדיוק: ${HELP}]` : `[המתקשר הקיש: ${keys}]`;
        if (this.context.wantPassword) {
            this.context.wantPassword = false;
            if (this.context.managerCode) text = codeTyped(keys, this.context);
            else {
                this.context.typedPassword = keys;
                text = '[המתקשר הקיש את הסיסמה והיא שמורה בשרת. הפעל עכשיו yemot_login בלי סיסמה]';
            }
        }
        this.ws.send(JSON.stringify({ realtimeInput: { text } }));
    }

    // מפסיק להשמיע את מה שנאמר עכשיו. אם Gemini עוד מייצר, מתעלמים מהמשך התשובה
    hush () {
        this.output = [];
        this.outputBytes = 0;
        this.resample = makeDownsampler(this.codec);
        if (this.spoke) this.muted = true;
    }

    // למנהל הקו: מי עוד בשיחה חיה במערכת הזו, וניתוק שיחה
    others () { return [...calls.values()].filter((call) => call !== this && call.counted && call.sip === this.sip).map((call) => call.caller); }
    drop (caller) {
        const found = [...calls.values()].filter((call) => call !== this && call.sip === this.sip && call.caller === caller);
        for (const call of found) call.end('מנהל הקו ניתק', true);
        return found.length > 0;
    }

    // עבודת רקע, כמו כתיבת קוד או הכנת שיר: השקט של המתקשר מובן ולא מסיימים את השיחה
    busy (ms) { this.busyUntil = ms ? Date.now() + ms : 0; this.active = Date.now(); }

    // המתקשר שותק זמן רב: שואלים אם הוא על הקו, ואם אין תשובה מסיימים
    quiet () {
        if (!this.ready || this.finishing || this.context.outbound || this.outputBytes || this.working || Date.now() < (this.busyUntil ?? 0)) return;
        const silent = Date.now() - this.active;
        if (silent < QUIET_MS) return;
        this.active = Date.now();
        if (!this.asked) { this.asked = true; this.say('[הודעת מערכת, לא של המתקשר ואינה אישור לשום פעולה: המתקשר שותק כבר זמן מה. שאל במשפט אחד קצר אם הוא עדיין על הקו]'); return; }
        this.say('[הודעת מערכת, לא של המתקשר: אין תשובה. אמור שהשיחה מסתיימת כי לא נשמע קול, ושאפשר להתקשר שוב]');
        this.finish();
    }

    // מחליף את החיבור ל-Gemini בלי שהמתקשר ירגיש. מחכים לרגע שאיש אינו מדבר
    renewIfDue () {
        if (!this.renewDue && Date.now() - (this.connectedAt ?? Infinity) < RENEW_MS) return;
        if (!this.ready || this.working || this.finishing || this.spoke || this.outputBytes || Date.now() - this.lastWord < 700) return;
        this.reconnect('');
    }

    reconnect (note) {
        const old = this.ws;
        this.ready = false;
        this.renewDue = false;
        this.switched = true;
        this.note = note;
        this.spoke = this.muted = false;
        clearTimeout(this.nudge);
        this.tools.push('חידוש');
        this.connect();
        try { old?.close(); } catch {}
    }

    sendAudio (pcm) {
        if (this.ws.readyState === 1) this.ws.send(JSON.stringify({ realtimeInput: { audio: { data: pcm.toString('base64'), mimeType: 'audio/pcm;rate=8000' } } }));
    }

    connect () {
        const ws = new WebSocket(`${LIVE_URL}?key=${this.sip.key}`);
        this.ws = ws;
        const model = liveModel();
        let opened = false;
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => ws.send(JSON.stringify(liveSetup(this.context, this.history)));
        ws.onmessage = ({ data }) => {
            if (this.ws !== ws) return;
            try { const message = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString()); if (message.setupComplete) opened = true; this.answerAudio(message); } catch (error) { log('הודעה לא תקינה:', error.message); }
        };
        ws.onerror = () => {};
        ws.onclose = (event) => {
            if (this.ended || this.ws !== ws) return;
            this.ready = false; // מה שנאמר עד החיבור החדש נשמר ומושלם
            log('Gemini סגר את החיבור:', event.code, event.reason || '');
            if (!opened && (this.otherModels = (this.otherModels ?? 0) + 1) < LIVE_MODELS.length) { log(`${model} לא זמין, עובר אל`, nextModel(model)); return this.connect(); }
            // נפילה באמצע שיחה: מתחברים שוב וממשיכים מאותו מקום
            this.drops = (this.drops ?? []).filter((time) => Date.now() - time < 60_000);
            if (!this.turns || this.finishing || this.drops.length >= 3) return this.end('Gemini סגר את החיבור', true);
            this.drops.push(Date.now());
            const cut = this.spoke || this.working;
            this.working = 0;
            setTimeout(() => { if (!this.ended && this.ws === ws) this.reconnect(cut ? '[הודעת מערכת, לא של המתקשר ואינה אישור לשום פעולה: החיבור התחדש. המשך מהמקום שבו עצרת, בלי להתחיל מחדש]' : ''); }, 300 * this.drops.length);
        };
    }

    // הקול נקבע בפתיחת החיבור, ולכן פותחים חיבור חדש עם מה שנאמר עד עכשיו
    switchVoice () {
        const old = this.ws;
        this.context.voice = this.context.newVoice;
        this.context.newVoice = null;
        if (voices.size > 500) voices.clear();
        voices.set(this.caller, this.context.voice);
        if (this.context.own) saveProfile(this.caller, { voice: this.context.voice }).catch((error) => log('שמירת הקול נכשלה:', error.message));
        this.note = undefined;
        this.ready = false;
        this.switched = true;
        clearTimeout(this.nudge);
        this.connect();
        try { old.close(); } catch {}
    }

    // מוסר לעוזר הודעה באמצע השיחה. מחזיר false אם השיחה כבר הסתיימה
    say (text) {
        if (this.ended || this.finishing) return false;
        if (!this.ready || this.ws.readyState !== 1) { (this.later ??= []).push(text); return true; }
        this.ws.send(JSON.stringify({ realtimeInput: { text } }));
        return true;
    }

    // מנתק אחרי שהמשפט האחרון נאמר
    finish () {
        if (this.finishing) return;
        this.finishing = true;
        this.finishBy = setTimeout(() => this.end('העוזר סיים', true), 12_000);
    }

    remember (who, text) {
        if (!text) return;
        const last = this.history.at(-1);
        if (last?.who === who) last.text += text; else this.history.push({ who, text });
        while (this.history.length > 160) this.history.shift();
    }

    answerAudio (message) {
        if (this.ended) return;
        if (message.setupComplete) {
            this.ready = true;
            this.connectedAt = Date.now();
            const results = this.context.outbound || this.switched ? [] : [...waitingResults(this.caller), ...(this.context.waiting ?? [])];
            const text = this.switched ? this.note ?? '[הודעת מערכת: הקול שלך הוחלף. אמור במשפט קצר שמעכשיו זה הקול, והמשך את השיחה מהמקום שבו עצרתם]'
                : this.context.outbound ? outboundOpening(this.context.outbound) : [greeting(this.context), managerGreeting(this.context), ...results].filter(Boolean).join('\n');
            this.note = '';
            if (text) this.ws.send(JSON.stringify({ realtimeInput: { text } }));
            for (const item of this.later?.splice(0) ?? []) this.say(item);
            for (const pcm of this.waiting.splice(0)) this.sendAudio(pcm);
            return;
        }
        if (message.goAway) this.renewDue = true;
        if (message.toolCall || message.serverContent?.modelTurn || message.serverContent?.interrupted) clearTimeout(this.nudge);
        if (message.toolCall?.functionCalls) return this.useTools(message.toolCall.functionCalls);
        const content = message.serverContent;
        if (!content) return;
        if (content.inputTranscription?.text) { this.active = this.lastWord = Date.now(); this.asked = false; }
        this.remember('המתקשר', content.inputTranscription?.text);
        this.remember('העוזר', content.outputTranscription?.text);
        if (content.interrupted) {
            this.muted = false;
            this.output = [];
            this.outputBytes = 0;
            this.resample = makeDownsampler(this.codec);
            this.interruptions++;
            this.afterCut();
        }
        if (content.inputTranscription?.text?.trim() || content.modelTurn) clearTimeout(this.cut);
        for (const part of content.modelTurn?.parts ?? []) {
            if (!part.inlineData?.data) continue;
            this.spoke = true;
            if (this.muted) continue;
            this.firstAudio ??= Date.now() - this.startedAt;
            if (this.askedAt) { const took = Date.now() - this.askedAt; if (took < 20_000) (this.delays ??= []).push(took); this.askedAt = null; }
            const audio = this.resample(Buffer.from(part.inlineData.data, 'base64'));
            this.output.push(audio);
            this.outputBytes += audio.length;
        }
        if (content.turnComplete) {
            this.flush = true;
            // תור שבו רק הופעל כלי אינו נחשב: אישור של שינוי דורש שהעוזר דיבר והמתקשר ענה
            if (this.spoke) { this.turns++; this.context.turn++; }
            if (this.finishing && this.spoke) this.lastWords = true;
            this.spoke = this.muted = false;
        }
    }

    // המודל מפעיל לפעמים אותו כלי פעמיים ברצף. כל עוד המתקשר לא אמר דבר חדש, הפעולה מתבצעת פעם אחת
    once (name, args) {
        const key = `${name}${JSON.stringify(Object.entries(args ?? {}).sort())}`;
        const last = this.done?.get(key);
        if (last && (Date.now() - last.at < 4000 || (last.words === this.lastWord && Date.now() - last.at < 15_000))) return last.result;
        const result = runTool(name, args, this.context);
        (this.done ??= new Map()).set(key, { at: Date.now(), words: this.lastWord, result });
        if (this.done.size > 50) this.done.delete(this.done.keys().next().value);
        return result;
    }

    async useTools (requests) {
        const ws = this.ws;
        this.working = (this.working ?? 0) + 1;
        this.workingSince = Date.now();
        const functionResponses = await Promise.all(requests.map(async ({ id, name, args }) => {
            const response = await this.once(name, args);
            this.tools.push(`${name}${response.error ? ' נכשל' : ''}`);
            // סיסמה שנאמרה בקול לא נשמרת בזיכרון השיחה
            if (name === 'yemot_login' && args?.password) this.history = this.history.filter((item) => item.who !== 'המתקשר');
            return { id, name, response };
        }));
        this.working = Math.max(0, this.working - 1);
        this.active = Date.now();
        if (this.context.newVoice && !this.ended) return this.switchVoice();
        if (this.ended) return;
        // החיבור התחלף בזמן שהכלי עבד: התוצאה נמסרת כהודעה
        if (this.ws !== ws || ws.readyState !== 1) return this.say(`[הודעת מערכת, ואינה אישור של המתקשר: תוצאת הכלים שהפעלת היא ${JSON.stringify(functionResponses.map(({ name, response }) => ({ name, response }))).slice(0, 6000)}. ענה למתקשר לפיה]`);
        this.ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
        // לפעמים Gemini שותק אחרי כלי. מזכירים לו לענות, כדי שהמתקשר לא יישאר בשקט
        clearTimeout(this.nudge);
        this.nudge = setTimeout(() => {
            if (this.ended || this.ws.readyState !== 1) return;
            this.tools.push('תזכורת');
            this.ws.send(JSON.stringify({ realtimeInput: { text: NUDGE } }));
        }, NUDGE_MS);
    }

    // שולח חבילה כל 20 אלפיות שנייה לפי השעון, כדי שקטיעה תעצור את הקול מיד
    play () {
        const now = Date.now();
        if (now - this.nextFrame > 200) this.nextFrame = now;
        while (this.nextFrame <= now) {
            this.nextFrame += 20;
            const packet = Buffer.alloc(172, SILENCE[this.codec]);
            packet[0] = 0x80;
            packet[1] = this.codec;
            packet.writeUInt16BE(this.seq = (this.seq + 1) & 0xffff, 2);
            packet.writeUInt32BE(this.stamp = (this.stamp + 160) >>> 0, 4);
            packet.writeUInt32BE(this.ssrc, 8);
            let room = this.outputBytes >= 160 || this.flush ? 160 : 0;
            while (room && this.output.length) {
                const head = this.output[0];
                const size = Math.min(room, head.length);
                head.copy(packet, 172 - room, 0, size);
                room -= size;
                this.outputBytes -= size;
                if (size === head.length) this.output.shift();
                else this.output[0] = head.subarray(size);
            }
            if (this.outputBytes) this.active = now;
            else if (this.working && now - this.workingSince > 1500 && room === 0) this.hum(packet, now);
            if (!this.outputBytes) {
                this.flush = false;
                if (this.lastWords && !this.lastPause) this.lastPause = setTimeout(() => this.end('העוזר סיים', true), 400);
            }
            const loud = LOUDER[this.codec][this.context.profile?.volume];
            if (loud) for (let i = 12; i < 172; i++) packet[i] = loud[packet[i]];
            this.rtp.send(packet, this.remote.port, this.remote.address);
        }
        if (now - (this.checked ?? 0) > 250) { this.checked = now; this.renewIfDue(); }
    }

    // צליל עדין כל שתי שניות בזמן שכלי עובד, כדי שיהיה ברור שהקו חי
    hum (packet, now) {
        const at = ((now - this.workingSince) % 2000) * 8;
        if (at >= 1280) return;
        for (let i = 0; i < 160; i++) {
            const t = at + i;
            packet[12 + i] = encoder[this.codec](Math.round(Math.sin(2 * Math.PI * 523 * t / 8000) * 700 * Math.sin(Math.PI * Math.min(1, t / 1440))));
        }
    }

    end (reason, sendBye) {
        if (this.ended) return;
        this.ended = true;
        for (const timer of [this.resend, this.limit, this.warn, this.keysDone, this.nudge, this.finishBy, this.lastPause, this.cut]) clearTimeout(timer);
        // מתקשר חוזר יקבל פתיחה קצרה
        if (this.context.own && !this.context.outbound && this.turns > 1 && !this.context.profile?.seen) saveProfile(this.caller, { seen: '1' }).catch(() => {});
        this.context.admin = this.context.typedPassword = null;
        if (this.context.outbound) complete(this.context.outbound, this.turns ? 'האדם ענה' : 'האדם ענה וניתק', this.history.map((item) => `${item.who === 'העוזר' ? 'העוזר' : 'האדם'}: ${item.text}`).join('\n'));
        this.history = [];
        for (const timer of [this.player, this.watch]) clearInterval(timer);
        try { this.ws?.close(); } catch {}
        try { this.rtp?.close(); } catch {}
        if (sendBye) this.bye();
        calls.delete(this.id);
        const used = Date.now() - this.startedAt;
        const limits = today();
        if (this.counted) {
            if (!this.sip.ownKey) limits.shared += used;
            limits.systems.set(this.sip.username, (limits.systems.get(this.sip.username) ?? 0) + used);
            limits.phones.set(this.usageKey, (limits.phones.get(this.usageKey) ?? 0) + used);
        }
        if (this.counted && this.context.own && !this.context.outbound) callEnded(this.caller, used / 1000);
        this.sip.lastUsed = Date.now();
        log(this.sip.name, `שיחה הסתיימה: ${reason}, ${Math.round(used / 1000)} שניות, קול ראשון תוך ${this.firstAudio ?? 'לא התקבל'}, תשובות ${this.turns}, קטיעות ${this.interruptions}${this.delays?.length ? `, זמן תגובה חציוני ${this.delays.sort((a, b) => a - b)[this.delays.length >> 1]}` : ''}, חבילות קול שהתקבלו ${this.received}, ${this.level.summary()}, מקשים ${this.keyWay ? `${this.pressed[this.keyWay]} (${this.keyWay})` : `לא התקבלו${this.events ? '' : ', הקו לא הציע ערוץ מקשים'}`}${this.tools.length ? `, כלים: ${this.tools.join(', ')}` : ''}`);
        if (!this.sip.guest) onCallEnd();
    }

    bye () {
        const h = this.request.headers;
        const target = /<([^>]+)>/.exec(h.contact?.[0] ?? '')?.[1] ?? h.contact?.[0] ?? `sip:${HOST}`;
        this.sip.send([
            `BYE ${target} SIP/2.0`,
            `Via: SIP/2.0/UDP ${this.sip.publicIp}:${this.sip.publicPort};branch=z9hG4bK${rand()};rport`,
            'Max-Forwards: 70',
            ...(h['record-route'] ?? []).map((route) => `Route: ${route}`),
            `From: ${/;tag=/.test(h.to[0]) ? h.to[0] : `${h.to[0]};tag=${this.tag}`}`,
            `To: ${h.from[0]}`,
            `Call-ID: ${this.id}`,
            'CSeq: 1 BYE', 'Content-Length: 0', '', ''
        ].join('\r\n'), this.from);
    }
}

export const liveConfigured = () => Boolean(USER && PASSWORD && KEY);

let onCallEnd = () => {};
export async function startLive (callback) {
    if (callback) onCallEnd = callback;
    if (!liveConfigured()) return log('השיחה החיה כבויה: חסרים SIP_USERNAME או SIP_PASSWORD');
    phone = new Phone({ username: USER, password: PASSWORD });
    try { await phone.start(); } catch (error) { log('הפעלה נכשלה:', error.message); phone = null; }
}

// השרת החינמי נרדם אחרי רבע שעה בלי פנייה מהאינטרנט, ושיחת SIP אינה נחשבת פנייה. לכן שיחה ארוכה נותקה באמצע.
// בזמן שיחה, ועד חצי שעה אחריה, השרת פונה לעצמו. בשאר הזמן הוא נרדם כרגיל
const AWAKE_MS = num('LIVE_AWAKE_MINUTES', 30) * 60_000;
let lastCall = 0;
export async function stayAwake (now = Date.now()) {
    if (calls.size) lastCall = now;
    if (!env.RENDER_EXTERNAL_URL || !lastCall || now - lastCall > AWAKE_MS) return false;
    try { await fetch(`${env.RENDER_EXTERNAL_URL}/health`, { signal: AbortSignal.timeout(10_000) }); } catch (error) { log('הפנייה העצמית נכשלה:', error.message); }
    return true;
}
setInterval(stayAwake, 4 * 60_000).unref();

// הסיבה שהשיחה לא תיענה, כדי לומר אותה למתקשר במקום צליל תפוס. null כשאפשר להיכנס
export function liveBlocked (caller) {
    if (!phone) return null;
    const active = [...calls.values()].filter((call) => call.counted);
    if (active.length >= MAX_ALL_CALLS || (!phone.ownKey && active.filter((call) => !call.sip.ownKey).length >= MAX_CALLS)) return 'כל הקווים של השיחה החיה תפוסים כרגע. נסו שוב בעוד כמה דקות';
    const limits = today();
    const number = String(caller ?? '').replace(/\D/g, '') || 'חסוי';
    if ((limits.phones.get(`${phone.username}/${number}`) ?? 0) >= dailyMs(number, PHONE_DAILY_MS)) return 'נגמרו הדקות היומיות שלך בשיחה החיה. אפשר להתקשר שוב אחרי חצות';
    if (!phone.ownKey && limits.shared >= LINE_DAILY_MS) return 'השיחה החיה הגיעה למספר הדקות היומי של הקו. אפשר להתקשר שוב אחרי חצות';
    return null;
}

export const liveReady = () => phone ? phone.ready() : Promise.resolve(false);
export const liveExpect = (caller, context) => phone?.expect(caller, context);
export const phoneBusy = (item) => [...calls.values()].some((call) => call.sip === item);

export const liveUrl = () => `${LIVE_URL}?key=${KEY}`;
export function liveSetup (context, history = []) {
    const past = history.length ? `\n\nהשיחה עד עכשיו, לצורך המשך בלבד:\n${history.map((item) => `${item.who}: ${item.text}`).join('\n').slice(-9000)}` : '';
    return { setup: {
        model: `models/${liveModel()}`,
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: context.voice && VOICES[context.voice] ? context.voice : VOICE } } } },
        systemInstruction: { parts: [{ text: `${SYSTEM}\n${toolGuide(context)}${past}` }] },
        tools: [{ functionDeclarations: declarations(context) }],
        inputAudioTranscription: { customVocabulary: VOCABULARY },
        outputAudioTranscription: {},
        realtimeInputConfig: { automaticActivityDetection: { startOfSpeechSensitivity: 'START_SENSITIVITY_LOW', endOfSpeechSensitivity: 'END_SENSITIVITY_LOW', prefixPaddingMs: 100, silenceDurationMs: SILENCE_MS } }
    } };
}

// בדיקה בהפעלה: Gemini מקבל את הגדרות השיחה החיה. נסגר מיד, בלי שיחה
export function checkLive () {
    return new Promise((resolve) => {
        const ws = new WebSocket(liveUrl());
        ws.binaryType = 'arraybuffer';
        const finish = (text) => { clearTimeout(timer); ws.onclose = null; try { ws.close(); } catch {} resolve(text); };
        const timer = setTimeout(() => finish('נכשלה: אין תשובה'), 15_000);
        ws.onopen = () => ws.send(JSON.stringify(liveSetup({ caller: '0', turn: 0 })));
        ws.onmessage = ({ data }) => { if (/setupComplete/.test(typeof data === 'string' ? data : Buffer.from(data).toString())) finish(`הצליחה, ${liveModel()}`); };
        ws.onerror = () => {};
        ws.onclose = ({ code, reason }) => finish(`נכשלה: ${code} ${clean(reason ?? '')}`);
    });
}
