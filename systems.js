// שיחה חיה לכל מערכת בימות המשיח: המערכת שולחת טוקן מ-ext.ini, והשרת מגדיר את השאר לבד
import { createHash } from 'node:crypto';
import { Phone, clean, phoneBusy, secrets } from './live.js';
import { cleanInfo, validMail } from './tools.js';

const API = process.env.YEMOT_BASE_URL || 'https://www.call2all.co.il/ym/api';
const NOTE = 'live-line';
const SUB_EXT = '7390';
const MAX_SYSTEMS = Number(process.env.MAX_SYSTEMS) || 30;
const IDLE_MS = 60 * 60_000;
const systems = new Map();
const rejected = new Map();

// שגיאה שאפשר להקריא למתקשר
class SetupError extends Error {}

class YemotClient {
    constructor (raw) {
        this.raw = raw;
        this.expires = 0;
        if (raw.length > 5) secrets.add(raw);
        const colon = raw.indexOf(':');
        if (raw.length - colon > 6 && colon > 0) secrets.add(raw.slice(colon + 1));
    }

    async token () {
        const colon = this.raw.indexOf(':');
        if (colon < 0) return this.raw;
        if (Date.now() < this.expires) return this.session;
        const data = await this.post('Login', { username: this.raw.slice(0, colon).replace(/\D/g, ''), password: this.raw.slice(colon + 1) });
        if (!data.token) throw new SetupError('הטוקן שהוגדר בשלוחה אינו תקין');
        this.session = data.token;
        secrets.add(data.token);
        this.expires = Date.now() + 10 * 60_000;
        return this.session;
    }

    async post (command, params, token) {
        const res = await fetch(`${API}/${command}`, {
            method: 'POST',
            headers: token ? { authorization: token } : {},
            body: new URLSearchParams({ ...params, ...(token ? { token } : {}) }),
            signal: AbortSignal.timeout(8000)
        });
        return res.json();
    }

    async command (command, params = {}) {
        const data = await this.post(command, params, await this.token());
        if (data.responseStatus === 'OK') return data;
        if (!/does not exist/.test(data.message)) console.error(`[מערכת] ${command}:`, clean(`${data.responseStatus} ${data.message ?? ''}`));
        if (/FORBIDDEN|token|session/i.test(`${data.responseStatus} ${data.message}`)) throw new SetupError('הטוקן שהוגדר בשלוחה אינו תקין, או שאין לו הרשאה מתאימה');
        const error = new Error(`${command}: ${data.message ?? data.responseStatus}`);
        error.response = data;
        throw error;
    }
}

async function findAccount (client) {
    const list = async () => {
        const data = await client.command('GetSipAccountsInCustomer');
        return { accounts: data.accounts ?? [], limit: Number(data.accountLimit) || 6 };
    };
    let { accounts, limit } = await list();
    let mine = accounts.find((account) => account.extensionNote === NOTE);
    if (!mine) {
        if (accounts.length >= limit) throw new SetupError('אין במערכת מקום לחשבון נוסף במרכזיה העסקית');
        try {
            await client.command('CreateSipAccount', { extensionNote: NOTE });
        } catch (error) {
            if (error instanceof SetupError) throw error;
            throw new SetupError('לא ניתן לפתוח חשבון במרכזיה העסקית של המערכת');
        }
        ({ accounts } = await list());
        mine = accounts.find((account) => account.extensionNote === NOTE);
        if (!mine) throw new SetupError('לא ניתן לפתוח חשבון במרכזיה העסקית של המערכת');
    }
    if (mine.transport !== 'transport-udp') await client.command('SipToUdp', { accountNumber: String(mine.accountNumber) });
    return { username: String(mine.id), password: String(mine.password), number: String(mine.accountNumber) };
}

async function prepareFolder (system, folder) {
    if (system.folders.has(folder)) return;
    const path = `ivr2:${folder}/${SUB_EXT}`;
    const settings = { type: 'sip', title: 'חיבור לשיחה חיה', account_dial_number: system.account.number, sip_timeout: '20' };
    let current = '';
    try { current = String((await system.client.command('GetTextFile', { what: `${path}/ext.ini` })).contents ?? ''); } catch (error) {
        if (error instanceof SetupError) throw error;
    }
    if (current.trim() && !current.includes(settings.title)) throw new SetupError(`שלוחה ${SUB_EXT} כבר תפוסה בתוך השלוחה הזו`);
    await system.client.command('UpdateExtension', { path, ...settings });
    system.folders.add(folder);
}

// לחשבון SIP אחד יש חיבור אחד בלבד, גם אם הטוקן נכתב בכמה צורות
const phones = new Map();
async function open (token, key) {
    const client = new YemotClient(token);
    const account = await findAccount(client);
    const existing = phones.get(account.username);
    if (existing && !existing.stopped && existing.password === account.password && existing.ownKey === Boolean(key) && (!key || existing.key === key)) {
        return { client, account, phone: existing, folders: new Set() };
    }
    if (existing) {
        if (phoneBusy(existing)) throw new Error('החשבון באמצע שיחה עם הגדרות אחרות');
        existing.stop();
        for (const [id, item] of systems) if (item.system?.phone === existing) systems.delete(id);
    }
    const phone = new Phone({ username: account.username, password: account.password, key, guest: true });
    phones.set(account.username, phone);
    await phone.start();
    return { client, account, phone, folders: new Set() };
}

function sweep () {
    for (const [id, item] of systems) {
        const phone = item.system?.phone;
        if (phone && Date.now() - phone.lastUsed > IDLE_MS && !phoneBusy(phone)) {
            phone.stop();
            phones.delete(phone.username);
            systems.delete(id);
        }
    }
    for (const [id, item] of rejected) if (Date.now() > item.until) rejected.delete(id);
}
setInterval(sweep, 5 * 60_000).unref();

// מחזיר { folder } כשאפשר להעביר את השיחה, או { message } עם הסבר למתקשר
// טקסט חופשי שבעל המערכת כותב בקובץ info.ini בתוך השלוחה. נשמר בזיכרון 3 דקות
async function readInfo (system, folder) {
    system.info ??= new Map();
    const saved = system.info.get(folder);
    if (saved && Date.now() - saved.time < 180_000) return saved.text;
    let text = '';
    try { text = cleanInfo((await system.client.command('GetTextFile', { what: `ivr2:${folder}/info.ini` })).contents); } catch (error) {
        if (error instanceof SetupError) throw error;
    }
    system.info.set(folder, { text, time: Date.now() });
    return text;
}

export async function joinSystem ({ token, key, extension, mail, caller }) {
    token = String(token ?? '').trim();
    key = String(key ?? '').trim();
    const folder = `/${String(extension ?? '').replace(/^\/+|\/+$/g, '')}`;
    if (!token) return { message: 'חסר טוקן בהגדרות השלוחה' };
    if (token.length > 300 || key.length > 300 || !/^(\/\d+)+$/.test(folder)) return { message: 'הגדרות השלוחה אינן תקינות' };
    const id = createHash('sha256').update(`${token}\n${key}`).digest('hex');
    const blocked = rejected.get(id);
    // טוקן שנדחה לא נבדק שוב מיד, כדי לא לנעול את המערכת בגלל ניסיונות חוזרים
    if (blocked && Date.now() < blocked.until) return { message: blocked.message };
    try {
        let item = systems.get(id);
        if (!item) {
            sweep();
            if (systems.size >= MAX_SYSTEMS) return { message: 'השרת מלא כרגע. נסו שוב מאוחר יותר' };
            item = {};
            item.promise = open(token, key).then((system) => (item.system = system));
            systems.set(id, item);
            item.promise.catch(() => systems.delete(id));
        }
        const system = await item.promise;
        if (system.phone.stopped) { systems.delete(id); return { message: 'השיחה החיה עדיין מתחברת. נסו שוב' }; }
        const [, info] = await Promise.all([prepareFolder(system, folder), readInfo(system, folder)]);
        if (!await system.phone.ready()) return { message: 'השיחה החיה עדיין מתחברת. נסו שוב בעוד דקה' };
        mail = String(mail ?? '').trim();
        system.phone.expect(caller, { info, mail: validMail(mail) ? mail : '' });
        return { folder: `${folder}/${SUB_EXT}` };
    } catch (error) {
        console.error('[מערכת] הגדרה נכשלה:', clean(error.message));
        const message = error instanceof SetupError ? error.message : 'אירעה תקלה בהגדרת השיחה החיה. נסו שוב מאוחר יותר';
        if (error instanceof SetupError) rejected.set(id, { message, until: Date.now() + 60_000 });
        return { message };
    }
}
