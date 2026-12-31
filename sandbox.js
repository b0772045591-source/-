// מריץ קוד שנכתב על ידי בינה מלאכותית בסביבה סגורה (QuickJS ב-WebAssembly).
// לקוד אין גישה לשרת, לקבצים, לסיסמאות או לרשת, מלבד הפעולות שמועברות אליו כאן
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { getQuickJS } from 'quickjs-emscripten';

const CPU_MS = 200; // לכל קטע רצוף
const TOTAL_CPU_MS = 4000; // לכל השיחה
const MAX_ACTIONS = 400;
const MAX_WALL_MS = 25 * 60_000;

const PRELUDE = `
const __do = async (name, ...args) => {
    const reply = JSON.parse(await __host(name, JSON.stringify(args)));
    if (reply.error) throw new Error(reply.error);
    return reply.value;
};
const call = {
    phone: __phone,
    say: (text) => __do('say', String(text)),
    ask: (text, options) => __do('ask', String(text), options || {}),
    listen: (text) => __do('listen', String(text)),
    goTo: (folder) => __do('goTo', String(folder)),
    hangup: () => __do('hangup')
};
const info = {
    now: () => __do('now'),
    time: () => __do('time'), weather: (city) => __do('weather', String(city)), zmanim: (city) => __do('zmanim', String(city)),
    shabbat: (city) => __do('shabbat', String(city)), bus: (stop) => __do('bus', String(stop)), currency: (code) => __do('currency', String(code)),
    source: (reference) => __do('source', String(reference))
};
const ai = (prompt) => __do('ai', String(prompt));
const search = (query) => __do('search', String(query));
const http = { get: (url) => __do('http', 'GET', String(url)), post: (url, body) => __do('http', 'POST', String(url), body === undefined ? null : body) };
const store = { get: (key) => __do('get', String(key)), set: (key, value) => __do('set', String(key), value === undefined ? null : value), add: (key, amount) => __do('add', String(key), Number(amount)), push: (key, item) => __do('push', String(key), item === undefined ? null : item) };
const console = { log() {}, error() {} };
`;

// host: פונקציה (name, args) שמחזירה הבטחה. actions שמסיימות את השיחה זורקות Finish
export class Finish extends Error { constructor (action) { super('finish'); this.action = action; } }

export async function run (code, { phone = '', host, cpuMs = TOTAL_CPU_MS }) {
    const quick = await getQuickJS();
    const runtime = quick.newRuntime();
    runtime.setMemoryLimit(24 * 1024 * 1024);
    runtime.setMaxStackSize(512 * 1024);
    let deadline = 0;
    let spent = 0;
    const slice = () => { deadline = Date.now() + Math.min(CPU_MS, cpuMs - spent); };
    const open = new Set();
    runtime.setInterruptHandler(() => Date.now() > deadline);
    const vm = runtime.newContext();
    let alive = true;
    let actions = 0;
    let wall;
    try {
        return await new Promise((resolve, reject) => {
            wall = setTimeout(() => reject(new Error('השלוחה פעלה יותר מדי זמן')), MAX_WALL_MS);
            const pump = () => {
                if (!alive) return;
                slice();
                const began = Date.now();
                const result = runtime.executePendingJobs();
                spent += Date.now() - began;
                if (result.error) { const text = vm.dump(result.error); result.error.dispose(); reject(new Error(String(text?.message ?? text))); }
            };
            const bind = (name, fn) => { const handle = vm.newFunction(name, fn); vm.setProp(vm.global, name, handle); handle.dispose(); };
            bind('__host', (nameHandle, argsHandle) => {
                const name = vm.getString(nameHandle);
                const args = JSON.parse(vm.getString(argsHandle));
                const deferred = vm.newPromise();
                open.add(deferred);
                const answer = (reply) => {
                    if (!alive) return;
                    const text = vm.newString(JSON.stringify(reply));
                    deferred.resolve(text);
                    text.dispose();
                    deferred.dispose();
                    open.delete(deferred);
                    pump();
                };
                if (++actions > MAX_ACTIONS) setImmediate(() => reject(new Error('יותר מדי פעולות, כנראה לולאה אינסופית')));
                else {
                    Promise.resolve().then(() => host(name, args)).then((value) => answer({ value: value ?? null }), (error) => {
                        if (error instanceof Finish) return resolve(error.action);
                        // ניתוק של המתקשר ושגיאות של ימות עוצרים הכול. שאר השגיאות חוזרות לקוד
                        if (error.fatal) return reject(error);
                        answer({ error: String(error.message).slice(0, 200) });
                    });
                }
                return deferred.handle;
            });
            bind('__done', (errorHandle) => {
                const text = vm.dump(errorHandle);
                setImmediate(() => { if (text) reject(new Error(String(text))); else resolve({ type: 'end' }); });
            });
            const phoneHandle = vm.newString(String(phone));
            vm.setProp(vm.global, '__phone', phoneHandle);
            phoneHandle.dispose();
            slice();
            const source = `${PRELUDE}\n${code}\n;if (typeof main !== 'function') throw new Error('חסרה הפונקציה main');\nmain(call).then(() => __done(null), (error) => __done(String((error && error.message) || error)));`;
            const result = vm.evalCode(source, 'app.js');
            if (result.error) { const data = vm.dump(result.error); result.error.dispose(); return reject(new Error(`${data?.name ?? ''} ${data?.message ?? data}`.trim())); }
            result.value.dispose();
            pump();
        });
    } finally {
        alive = false;
        clearTimeout(wall);
        for (const deferred of open) try { deferred.dispose(); } catch { /* כבר שוחרר */ }
        try { vm.dispose(); runtime.dispose(); } catch { /* נשאר עד לאיסוף */ }
    }
}

/* ---------- גישה מבוקרת לאתרים ציבוריים ---------- */
const blocked = new net.BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(address, bits, 'ipv4');
export const isPublic = (address) => net.isIPv4(address) ? !blocked.check(address, 'ipv4') : /^2[0-9a-f]{3}:|^3[0-9a-f]{3}:/i.test(address) && !/^2002:|^2001:0?:/i.test(address);
const lookup = (host, options, done) => dns.lookup(host, { all: true }, (error, list) => {
    if (error) return done(error);
    if (!list.length || !list.every((item) => isPublic(item.address))) return done(new Error('הכתובת אינה ציבורית'));
    const best = list.find((item) => item.family === 4) ?? list[0];
    if (options.all) done(null, [best]); else done(null, best.address, best.family);
});

export function fetchPublic (method, address, body, hops = 0) {
    return new Promise((resolve, reject) => {
        let url;
        try { url = new URL(address); } catch { return reject(new Error('כתובת לא תקינה')); }
        const own = process.env.RENDER_EXTERNAL_HOSTNAME;
        if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.username || url.hostname === own || (net.isIP(url.hostname.replace(/[[\]]/g, '')) && !isPublic(url.hostname.replace(/[[\]]/g, '')))) return reject(new Error('מותרות רק כתובות https ציבוריות'));
        const data = body === null || body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
        const req = https.request(url, { method, lookup, timeout: 8000, headers: { 'user-agent': 'yemot-phone-app/1.0', accept: 'application/json, text/plain, */*', ...(data ? { 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json', 'content-length': Buffer.byteLength(data) } : {}) } }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && method === 'GET') {
                res.resume();
                if (hops >= 3) return reject(new Error('יותר מדי הפניות'));
                return resolve(fetchPublic(method, new URL(res.headers.location, url).href, null, hops + 1));
            }
            const chunks = [];
            let size = 0;
            res.on('data', (chunk) => { size += chunk.length; if (size > 300_000) req.destroy(new Error('התשובה גדולה מדי')); else chunks.push(chunk); });
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try { json = JSON.parse(text); } catch { /* לא JSON */ }
                resolve({ status: res.statusCode, text: json ? '' : text, json });
            });
            res.on('error', reject);
        });
        const timer = setTimeout(() => req.destroy(new Error('האתר לא ענה בזמן')), 9000);
        req.on('timeout', () => req.destroy(new Error('האתר לא ענה בזמן')));
        req.on('error', (error) => { clearTimeout(timer); reject(new Error(/[א-ת]/.test(error.message) ? error.message : 'האתר אינו זמין')); });
        req.on('close', () => clearTimeout(timer));
        if (data) req.write(data);
        req.end();
    });
}
