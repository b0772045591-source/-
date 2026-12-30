// בדיקה חד-פעמית (TOOLS_TEST=yes): מנהל שיחה כתובה עם Gemini האמיתי מול מערכת ימות מדומה
import http from 'node:http';
import { NUDGE, NUDGE_MS, liveSetup, liveUrl } from './live.js';
import { runTool } from './tools.js';

export function fakeYemot () {
    const files = { 'ivr2:/ext.ini': 'type=menu\ntitle=ראשי', 'ivr2:/4/ext.ini': 'type=playfile\ntitle=שיעורים\npassword=9999' };
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (part) => { body += part; }).on('end', () => {
            const command = req.url.split('/').at(-1);
            const p = new URLSearchParams(body);
            const send = (data) => res.end(JSON.stringify(data));
            if (command === 'Login') return send(p.get('password') === '482915' ? { responseStatus: 'OK', token: 'fake-session' } : { responseStatus: 'ERROR', message: 'user name or password do not match' });
            if (req.headers.authorization !== 'fake-session') return send({ responseStatus: 'FORBIDDEN' });
            const what = p.get('what');
            if (command === 'GetTextFile') return send(what in files ? { responseStatus: 'OK', contents: files[what] } : { responseStatus: 'ERROR', message: 'file does not exist' });
            if (command === 'UploadTextFile') { files[what] = p.get('contents'); return send({ responseStatus: 'OK' }); }
            if (command === 'GetIVR2Dir') return send({ responseStatus: 'OK', dirs: [], files: Object.keys(files).filter((name) => name.startsWith(`${p.get('path')}/`) && name.endsWith('.tts')).map((name) => ({ name: name.split('/').at(-1) })) });
            if (command === 'UpdateExtension') {
                const file = `${p.get('path').replace(/\/$/, '')}/ext.ini`;
                const merged = Object.fromEntries((files[file] ?? '').split('\n').filter(Boolean).map((line) => line.split(/=(.*)/s).slice(0, 2)));
                for (const [name, value] of p) if (!['path', 'token'].includes(name)) merged[name] = value;
                files[file] = Object.entries(merged).map(([name, value]) => `${name}=${value}`).join('\n');
                return send({ responseStatus: 'OK' });
            }
            send({ responseStatus: 'ERROR', message: `unknown ${command}` });
        });
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ files, api: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

export async function selfTest () {
    const { probe } = await import('./search.js');
    await probe('שעות פתיחה דואר ישראל רבי עקיבא בני ברק');
    await probe('שער הדולר היציג היום בנק ישראל');
    const fake = await fakeYemot();
    const context = { caller: 'בדיקה', turn: 0, api: fake.api };
    const lines = [
        'תחפש באינטרנט מה הטלפון של מוקד מידע תחבורה ציבורית כל קו', 'מה שער הדולר היציג של בנק ישראל?', 'תחפש לי חדשות על מזג האוויר בארץ', 'תבדוק באינטרנט מתי הדואר בבני ברק ברחוב רבי עקיבא פתוח'
    ];
    const ws = new WebSocket(liveUrl());
    ws.binaryType = 'arraybuffer';
    let said = '';
    let nudge;
    let waiting;
    await new Promise((resolve) => {
        const timer = setTimeout(() => { console.log('הבדיקה נעצרה: זמן'); resolve(); }, 280_000);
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
                    const response = await runTool(name, args, context);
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
                console.log('בדיקה, עוזר:', said);
                const spoke = said;
                said = '';
                if (spoke) { clearTimeout(waiting); waiting = setTimeout(next, 4000); }
            }
        };
    });
    clearTimeout(nudge);
    ws.close();
    fake.close();
    for (const [name, text] of Object.entries(fake.files)) console.log('בדיקה, קובץ:', name, JSON.stringify(text));
}
