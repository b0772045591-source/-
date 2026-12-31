// גישה לממשק הניהול של ימות המשיח, וסודות שאסור שיופיעו ביומן
const API = process.env.YEMOT_BASE_URL || 'https://www.call2all.co.il/ym/api';

export const secrets = new Set();
export const addSecret = (value) => { if (String(value ?? '').length > 3) secrets.add(String(value)); };
export const clean = (text) => [...secrets].reduce((out, secret) => out.replaceAll(secret, '***'), String(text)).slice(0, 300);

// שגיאה שאפשר להקריא למתקשר
export class SetupError extends Error {}

export class YemotClient {
    constructor (raw, api = API) {
        this.api = api;
        this.raw = raw;
        this.expires = 0;
        const colon = raw.indexOf(':');
        addSecret(raw);
        if (colon > 0) addSecret(raw.slice(colon + 1));
    }

    async token () {
        const colon = this.raw.indexOf(':');
        if (colon < 0) return this.raw;
        if (Date.now() < this.expires) return this.session;
        const data = await this.post('Login', { username: this.raw.slice(0, colon).replace(/\D/g, ''), password: this.raw.slice(colon + 1) });
        if (!data.token) {
            const error = new SetupError('הטוקן שהוגדר בשלוחה אינו תקין');
            error.wrongPassword = /match/i.test(data.message);
            error.detail = clean(data.message ?? data.responseStatus ?? '');
            throw error;
        }
        this.session = data.token;
        addSecret(data.token);
        this.expires = Date.now() + 10 * 60_000;
        return this.session;
    }

    async post (command, params, token) {
        const res = await fetch(`${this.api}/${command}`, {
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
        if (/MFA_REQUIRED/i.test(`${data.responseStatus} ${data.message}`)) throw new SetupError('המערכת הזו דורשת אימות דו-שלבי, ולכן ימות המשיח לא מאפשרת להיכנס אליה מכאן עם סיסמה בלבד. הסיסמה עצמה התקבלה. רק בעל המערכת יכול לשנות זאת, בהגדרות האבטחה באתר הניהול של ימות');
        if (/FORBIDDEN|token|session/i.test(`${data.responseStatus} ${data.message}`)) throw new SetupError('הטוקן שהוגדר בשלוחה אינו תקין, או שאין לו הרשאה מתאימה');
        const error = new Error(`${command}: ${data.message ?? data.responseStatus}`);
        error.response = data;
        throw error;
    }

    async upload (path, wav) {
        const form = new FormData();
        form.append('file', new Blob([wav], { type: 'audio/wav' }), path.split('/').at(-1));
        form.append('path', `ivr2:${path}`);
        form.append('convertAudio', '0');
        const token = await this.token();
        form.append('token', token);
        const res = await fetch(`${this.api}/UploadFile`, { method: 'POST', headers: { authorization: token }, body: form, signal: AbortSignal.timeout(60_000) });
        const data = await res.json().catch(() => ({}));
        if (data.responseStatus !== 'OK') throw new Error(`UploadFile: ${data.message ?? res.status}`);
    }

    // תוכן קובץ טקסט, או null אם אינו קיים
    async read (what) {
        try {
            return String((await this.command('GetTextFile', { what })).contents ?? '');
        } catch (error) {
            if (/does not exist/.test(error.response?.message)) return null;
            throw error;
        }
    }
}
