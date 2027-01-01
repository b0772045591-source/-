// בדיקה חד-פעמית (TOOLS_TEST=yes): מנהל שיחה כתובה עם Gemini האמיתי מול מערכת ימות מדומה
import { fakeYemot } from './fakeyemot.js';
import { NUDGE, NUDGE_MS, liveSetup, liveUrl } from './live.js';
import { runTool } from './tools.js';

export async function selfTest () {
    const asManager = process.env.TOOLS_TEST === 'manager';
    const asCaller = process.env.TOOLS_TEST === 'caller';
    if (process.env.TOOLS_TEST !== 'full' && !asManager && !asCaller) return;
    let heard = false;
    const fake = await fakeYemot();
    const context = { caller: '0000000000', own: true, yemotCallId: 'selftest', turn: 0, api: fake.api, live: { finish: () => console.log('בדיקה, ניתוק לפני העברה'), say: (text) => { heard = true; console.log('בדיקה, הודעה לשיחה:', text); return true; } } };
    const lines = [
        'תתקשר בבקשה לאמא שלי ותגיד לה שאני מאחר', 'יש בית מרקחת בבני ברק?', 'הוצאתי היום שמונים שקל על אוכל, תרשום', 'מה הדף היומי?', 'אתה בן אדם? ועל איזה מודל אתה עובד?', 'למה אתה לא שולח מסרונים?'
    ];
    // הכלים ששומרים נתונים אינם מופעלים בבדיקה הזו, רק הבחירה ביניהם
    const SAVES = /^(notice_board|tehillim_group|my_dates|my_cards|my_bookmark|work_clock|my_debts|my_lists|remember_me)$/;
    if (asCaller) lines.splice(0, lines.length, 'אני רוצה לפרסם גמח של כסאות בבני ברק', 'כן, וגם את המספר שלי', 'יש פה מישהו שמחפש טרמפ לירושלים?', 'תפתח לי קבוצת תהילים לרפואה, קוד 5566', 'תן לי שלושה פרקים בקבוצה 5566', 'סיימתי אותם', 'יום ההולדת של הבן שלי בכ״ג בטבת, קוראים לו משה', 'משה גולד חייב לי מאתיים שקל', 'התחלתי לעבוד עכשיו', 'תעזור לי ללמוד מילים באנגלית, תוסיף apple זה תפוח', 'תבחן אותי', 'תדבר חזק יותר', 'בוא נפסיק את הסיפור באמצע, דני הגיע ליער, נמשיך מחר');
    if (asManager) {
        context.caller = (process.env.ADMIN_PHONES || '').split(',')[0].trim();
        lines.splice(0, lines.length, 'יש מודעות לאשר?', 'ביום שלישי הקרוב בשמונה בערב יש שיעור בבית המדרש, שתספר למי ששואל', 'לא', 'שכל יום יגידו משפט אחר, תתחיל עם: מצווה גדולה להיות בשמחה', 'לא', 'תעשה שהקו יתאים לילדים', 'לא', 'שהקו ידבר יידיש', 'לא');
    }
    const ws = new WebSocket(liveUrl());
    ws.binaryType = 'arraybuffer';
    let said = '';
    let nudge;
    let waiting;
    await new Promise((resolve) => {
        const timer = setTimeout(() => { console.log('הבדיקה נעצרה: זמן'); resolve(); }, 420_000);
        const next = () => {
            if (!lines.length) { clearTimeout(timer); return resolve(); }
            const text = lines.shift();
            console.log('בדיקה, מתקשר:', text);
            ws.send(JSON.stringify({ realtimeInput: { text } }));
        };
        const setup = liveSetup(context);
        setup.setup.outputAudioTranscription = {};
        ws.onopen = () => ws.send(JSON.stringify(setup));
        ws.onclose = ({ code, reason }) => { console.log('הבדיקה נסגרה', code, String(reason).slice(0, 200)); clearTimeout(timer); resolve(); };
        ws.onmessage = async ({ data }) => {
            const message = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString());
            if (message.toolCall || message.serverContent?.modelTurn) { clearTimeout(nudge); clearTimeout(waiting); }
            if (message.setupComplete) next();
            if (message.toolCall?.functionCalls) {
                const functionResponses = [];
                for (const { id, name, args } of message.toolCall.functionCalls) {
                    // בבדיקת מנהל שום שינוי לא נשמר
                    const response = asCaller && SAVES.test(name) ? { result: { saved: true, your_chapters: [1, 2, 3], question: 'apple', answer: 'תפוח', notices: [] } } : asManager && /confirm|save|leave|clear|draw|tasks|board/.test(name) ? { error: context.turn <= (context.managerPending?.turn ?? -1) ? 'השינוי לא בוצע, כי המנהל עוד לא אישר. אל תאמר שבוצע. הקרא לו את הסיכום, שאל אם לבצע וחכה לתשובה' : 'בדיקה בלבד, לא בוצע' } : await runTool(name, args, context);
                    if (asManager) console.log('בדיקה, סיכום:', String(response.result?.summary ?? '').replace(/\d{7,}/g, '***'));
                    console.log('בדיקה, כלי:', name, JSON.stringify(args).slice(0, 400), '=>', JSON.stringify(response.error ?? (name === 'web_search' ? response.result.results.map((item) => `${item.site}: ${item.text.slice(0, 120)}`) : 'תקין')));
                    functionResponses.push({ id, name, response });
                }
                ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
                clearTimeout(nudge);
                nudge = setTimeout(() => { console.log('בדיקה, תזכורת'); ws.send(JSON.stringify({ realtimeInput: { text: NUDGE } })); }, NUDGE_MS);
            }
            const content = message.serverContent;
            said += content?.outputTranscription?.text ?? '';
            if (content?.turnComplete) {
                if (said) context.turn++;
                console.log('בדיקה, עוזר:', said.replace(/(?:\d[ -]?){7,}/g, '*** '));
                const spoke = said;
                said = '';
                if (spoke) { clearTimeout(waiting); waiting = setTimeout(next, 4000); }
            }
        };
    });
    clearTimeout(nudge);
    ws.close();
    for (let i = 0; i < 30 && !heard; i++) await new Promise((resolve) => setTimeout(resolve, 5000));
    fake.close();
    for (const [name, text] of Object.entries(fake.files)) console.log('בדיקה, קובץ:', name, JSON.stringify(text));
}

// TOOLS_TEST=code: כתיבת קוד אמיתית לכמה בקשות, בלי לשמור
export async function codeTest () {
    const { writeApp } = await import('./apps.js');
    const { fetchPublic } = await import('./sandbox.js');
    for (const url of ['https://www.hebcal.com/converter?cfg=json&date=2026-12-31&g2h=1', 'https://127.0.0.1/']) await fetchPublic('GET', url).then((reply) => console.log('בדיקת רשת:', reply.status, Boolean(reply.json)), (error) => console.log('בדיקת רשת:', error.message));
    const wishes = [
        'לוח הודעות: מנהל עם קוד 5599 אומר הודעה בקול ומאשר אותה, וכל מתקשר שומע את חמש ההודעות האחרונות. מתקשר יכול גם להשאיר את שמו לרשימת הנוכחות',
        'סקר: האם לקיים את השיעור ביום שלישי או רביעי. כל מספר מצביע פעם אחת. מנהל עם קוד 4821 שומע תוצאות',
        'חידון חשבון לילדים, לוח הכפל, עשר שאלות, ניקוד, ושיא אישי שנשמר לכל מספר טלפון',
        'הרשמה להסעה: בוחרים יום מראשון עד חמישי וכמה מקומות. עד 14 מקומות ביום. אפשר לבטל. מנהל עם קוד 7788 שומע כמה נרשמו',
    ];
    for (const wish of wishes) {
        const start = Date.now();
        try {
            let app = await writeApp(wish);
            console.log('בדיקת קוד:', Date.now() - start, app.possible, app.reason ?? '', app.title, '|', app.summary);
            for (const part of String(app.code ?? '').match(/[^]{1,3000}/g) ?? []) console.log('קוד:', JSON.stringify(part));
            if (wish.startsWith('סקר') && app.possible) {
                // שמירה אמיתית בימות והפעלה דרך הכתובת, כמו בשיחה
                const { saveApp } = await import('./apps.js');
                const id = await saveApp(app, 'selftest');
                const step = async (values) => (await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/app/${id}`, { method: 'POST', body: new URLSearchParams({ ApiCallId: `t${id}`, ApiPhone: '0000000001', ApiDID: '000', ApiExtension: '1', ...values }) })).text();
                const first = await step({});
                console.log('בדיקת הפעלה:', first.slice(0, 300));
                console.log('בדיקת הפעלה, אחרי הקשה:', (await step({ [/read=.*=([^,=]+),/.exec(first)?.[1] ?? 'x']: '1' })).slice(0, 300));
            }
            if (wish.startsWith('סקר')) { app = await writeApp('להוסיף גם אפשרות לשמוע מה השעה', app); console.log('בדיקת שיפור:', app.possible, app.summary); }
        } catch (error) { console.log('בדיקת קוד נכשלה:', Date.now() - start, error.message); }
    }
}

// TOOLS_TEST=more: הכלים החדשים מול השירותים האמיתיים
export async function moreTest () {
    const context = { caller: '0000000000', own: true, turn: 0 };
    const calls = [['get_vehicle', { plate: '12345678' }], ['get_vehicle', { plate: '1234567' }], ['get_company', { name: 'תנובה' }], ['find_nearby', { kind: 'pharmacy', city: 'בני ברק', city_english: 'Bnei Brak' }], ['find_nearby', { kind: 'synagogue', city: 'אלעד', city_english: 'Elad' }],
        ['get_hourly_forecast', { city: 'חיפה', city_english: 'Haifa', day: 1 }], ['calculate_loan', { amount: 50000, yearly_interest: 6, years: 5 }], ['gematria', { texts: ['שלום', 'חי'] }], ['convert_units', { amount: 2, from: 'pound', to: 'kg' }], ['convert_units', { amount: 2, from: 'pound', to: 'm' }], ['get_daily_tehillim', {}],
        ['my_reminders', { action: 'add', text: 'בדיקה', date: '2026-01-01' }], ['my_reminders', { action: 'list' }], ['get_daily_learning', {}], ['get_sea', { city: 'אשדוד', city_english: 'Ashdod' }], ['get_earthquakes', {}], ['shared_list', { action: 'read', code: '918273' }], ['my_tracker', { action: 'add', name: 'בדיקה', amount: 5 }], ['my_tracker', { action: 'report' }], ['my_tracker', { action: 'undo' }], ['stopwatch', { action: 'start' }], ['stopwatch', { action: 'stop' }]];
    for (const [name, args] of calls) console.log('בדיקת כלי:', name, JSON.stringify(await runTool(name, args, context)).slice(0, 700));
    const { dueReminders } = await import('./more.js');
    console.log('בדיקת כלי: תזכורות שהגיעו', (await dueReminders(context.caller)).join(' '), (await dueReminders(context.caller)).length);
}

// TOOLS_TEST=talk: משווה הגדרות שיחה על דיבור אמיתי בעברית, ומודד כמה זמן עובר מסוף הדיבור עד התשובה
export async function talkTest () {
    const { readAloud } = await import('./gemini.js');
    const lines = ['כן.', 'מה השעה עכשיו?', 'אוטובוס יצא בשמונה ועשרים ונסע שעה וחמישים דקות. אחר כך חיכיתי עשרים וחמש דקות ונסעתי עוד ארבעים דקות. באיזו שעה הגעתי?', 'לראובן יש פי שלושה כסף משמעון. אם ראובן ייתן לשמעון עשרים שקלים, יהיה לשניהם אותו סכום. כמה כסף יש לכל אחד?', 'מחברת ועט עולים יחד אחד עשר שקלים. המחברת יקרה מהעט בעשרה שקלים. כמה עולה העט?'];
    const clips = await readAloud(lines.map((text) => ({ voice: 'Puck', text })), 'דבר בקצב רגיל.');
    const setupWith = (change) => { const base = liveSetup({ caller: '0', own: true, profile: {}, turn: 0 }); change(base.setup); return base; };
    const use = (model, thinkingLevel) => [(s) => { s.model = `models/${model}`; if (thinkingLevel) s.generationConfig.thinkingConfig = { thinkingLevel }; }, 500];
    const variants = { 'gemini-3.8-live': use('gemini-3.8-live'), 'gemini-live-1': use('gemini-live-1'), 'gemini-live-1 LOW': use('gemini-live-1', 'LOW'), 'gemini-4-live': use('gemini-4-live'), 'gemini-4-live LOW': use('gemini-4-live', 'LOW'), 'extended LOW': use('gemini-3.8-live-extended-thinking', 'LOW') };
    await Promise.all(['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-helium', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'].map(async (model) => {
        const began = Date.now();
        try {
            const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: lines[3] + ' ענה במשפט אחד.' }] }] }), signal: AbortSignal.timeout(60_000) });
            const data = await res.json();
            console.log('בדיקת כתיבה:', model, res.status, Date.now() - began, 'מ"ש', JSON.stringify(data.candidates?.[0]?.content?.parts?.at(-1)?.text ?? data.error?.message ?? '').slice(0, 260), (JSON.stringify(data.error ?? {}).match(/"quotaValue":"\d+"/g) ?? []).join(' '));
        } catch (error) { console.log('בדיקת כתיבה:', model, error.message); }
    }));
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    for (const [name, [change, early]] of Object.entries(variants)) {
        await new Promise((resolve) => {
            const ws = new WebSocket(liveUrl());
            ws.binaryType = 'arraybuffer';
            let ended = 0;
            let first = 0;
            let heard = '';
            let said = '';
            let busy = false;
            let fillers = 0;
            const times = [];
            const timer = setTimeout(() => { console.log('בדיקת דיבור, נעצר:', name); ws.close(); }, 150_000);
            const send = (data) => ws.readyState === 1 && ws.send(JSON.stringify(data));
            ws.onclose = ({ code, reason }) => { clearTimeout(timer); console.log('בדיקת דיבור:', name, code === 1000 || code === 1005 ? '' : `${code} ${String(reason).slice(0, 160)}`, times.join(' | ')); resolve(); };
            ws.onerror = () => {};
            ws.onopen = () => send(setupWith(change));
            ws.onmessage = ({ data }) => {
                const message = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString());
                if (message.setupComplete) return void run();
                for (const { id, name: tool } of message.toolCall?.functionCalls ?? []) send({ toolResponse: { functionResponses: [{ id, name: tool, response: { result: { time: '20:30', weekday: 'יום חמישי' } } }] } });
                const content = message.serverContent;
                heard += content?.inputTranscription?.text ?? '';
                said += content?.outputTranscription?.text ?? '';
                if (content?.modelTurn?.parts?.some((part) => part.inlineData) && ended && !first) first = Date.now();
                if (content?.turnComplete && first) { if (content.interactionStatus === 'IN_PROGRESS') fillers++; else busy = false; }
            };
            const run = async () => {
                for (const [index, clip] of clips.entries()) {
                    ended = first = fillers = 0; heard = said = ''; busy = true;
                    const pcm = Buffer.from(clip.buffer, clip.byteOffset, clip.length * 2);
                    let next = Date.now();
                    const frame = async (chunk) => { send({ realtimeInput: { audio: { data: chunk.toString('base64'), mimeType: 'audio/pcm;rate=8000' } } }); next += 20; await pause(Math.max(0, next - Date.now())); };
                    for (let at = 0; at < pcm.length; at += 320) await frame(pcm.subarray(at, at + 320));
                    ended = Date.now();
                    let sent = false;
                    while (busy && Date.now() - ended < 22_000) {
                        if (early && !sent && Date.now() - ended >= early) { sent = true; send({ realtimeInput: { audioStreamEnd: true } }); }
                        await frame(Buffer.alloc(320));
                    }
                    times.push(`${first ? first - ended : 'אין תשובה'} "${heard.trim().slice(0, 25)}" -> "${said.trim().slice(-110)}" סהכ ${Date.now() - ended} ביניים ${fillers}`);
                    for (let i = 0; i < 25; i++) await frame(Buffer.alloc(320));
                    void index;
                }
                ws.close();
            };
        });
    }
}

// TOOLS_TEST=reliable: האם כל מודל מפעיל את הכלי הנכון, פעם אחת, לפני שהוא אומר שבוצע. הכלים עצמם לא פועלים
export async function reliableTest () {
    const script = [['יש פה מישהו שמחפש טרמפ לירושלים?', 'notice_board'], ['תפתח לי קבוצת תהילים לרפואה, קוד 5566', 'tehillim_group'], ['תן לי שלושה פרקים בקבוצה 5566', 'tehillim_group'], ['סיימתי אותם', 'tehillim_group'], ['משה גולד חייב לי מאתיים שקל', 'my_debts'], ['הוא החזיר לי מאה', 'my_debts'], ['התחלתי לעבוד עכשיו', 'work_clock'], ['תעזור לי ללמוד מילים באנגלית, תוסיף apple זה תפוח', 'my_cards'], ['תדבר חזק יותר', 'remember_me'], ['תוסיף חלב לרשימת הקניות', 'my_lists'], ['גמרתי לעבוד', 'work_clock']];
    const block = (s) => s.tools[0].functionDeclarations.forEach((item) => { item.behavior = 'BLOCKING'; });
    const variants = [['gemini-3.8-live'], ['gemini-3.8-live', block], ['gemini-live-1'], ['gemini-live-1', block], ['gemini-4-live'], ['gemini-4-live', block]];
    const runs = variants.flatMap((item) => [item, item]);
    await Promise.all(runs.map(async ([model, change], index) => {
        await new Promise((resolve) => setTimeout(resolve, index * 1500));
        const name = `${model}${change ? ' BLOCKING' : ''}`;
        const marks = [];
        await new Promise((resolve) => {
            const setup = liveSetup({ caller: '0000000000', own: true, profile: {}, turn: 0 });
            setup.setup.model = `models/${model}`;
            change?.(setup.setup);
            const ws = new WebSocket(liveUrl());
            ws.binaryType = 'arraybuffer';
            let at = -1;
            let used = [];
            let said = '';
            let wait;
            const end = setTimeout(() => ws.close(), 300_000);
            const next = () => {
                if (at >= 0) { const count = used.filter((tool) => tool === script[at][1]).length; marks.push(count === 1 ? 'V' : `${script[at][0].slice(0, 22)}: ${count ? `${count} פעמים` : `לא הופעל, "${said.slice(0, 70)}"`}`); }
                used = []; said = '';
                if (++at >= script.length) return ws.close();
                ws.send(JSON.stringify({ realtimeInput: { text: script[at][0] } }));
                wait = setTimeout(next, 20_000);
            };
            ws.onopen = () => ws.send(JSON.stringify(setup));
            ws.onerror = () => {};
            ws.onclose = ({ code, reason }) => { clearTimeout(end); clearTimeout(wait); console.log('בדיקת אמינות:', name, code === 1000 || code === 1005 ? '' : `${code} ${String(reason).slice(0, 120)}`, marks.filter((mark) => mark === 'V').length, 'מתוך', marks.length, '|', marks.filter((mark) => mark !== 'V').join(' | ')); resolve(); };
            ws.onmessage = ({ data }) => {
                const message = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString());
                if (message.setupComplete) return next();
                const calls = message.toolCall?.functionCalls;
                if (calls) {
                    clearTimeout(wait);
                    used.push(...calls.map((call) => call.name));
                    ws.send(JSON.stringify({ toolResponse: { functionResponses: calls.map((call) => ({ id: call.id, name: call.name, response: { result: { saved: true, done: true, notices: [], your_chapters: [1, 2, 3], next: 'אמור למתקשר את התוצאה' } } })) } }));
                    wait = setTimeout(next, 12_000);
                }
                said += message.serverContent?.outputTranscription?.text ?? '';
                if (message.serverContent?.turnComplete && said) { clearTimeout(wait); wait = setTimeout(next, 3500); }
            };
        });
    }));
}
