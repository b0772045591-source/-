// בדיקה חד-פעמית (TOOLS_TEST=yes): מנהל שיחה כתובה עם Gemini האמיתי מול מערכת ימות מדומה
import { fakeYemot } from './fakeyemot.js';
import { NUDGE, NUDGE_MS, liveSetup, liveUrl } from './live.js';
import { runTool } from './tools.js';

export async function selfTest () {
    const { compose } = await import('./media.js');
    const { toWav } = await import('./audio.js');
    for (const job of [{ kind: 'song', subject: 'יום הולדת שש ליוסי שאוהב לעזור לאמא', style: 'happy', first: 'Puck', length: 1 }, { kind: 'podcast', subject: 'איך דבורים מייצרות דבש', style: 'calm', first: 'Charon', other: 'Achird', length: 1 }]) {
        const start = Date.now();
        try {
            const { title, samples } = await compose(job);
            console.log(`בדיקה, ${job.kind}: ${title}, ${Math.round(samples.length / 8000)} שניות, הכנה ${Math.round((Date.now() - start) / 1000)}`);
            const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent', { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
                body: JSON.stringify({ contents: [{ parts: [{ inlineData: { mimeType: 'audio/wav', data: toWav(samples).toString('base64') } }, { text: 'תמלל במדויק. אחר כך תאר במשפט את המוזיקה ואת איכות הקול, ואם הדיבור מובן וקצבי' }] }] }) });
            console.log('בדיקה, תמלול:', ((await res.json()).candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? '').join('').slice(0, 1800));
        } catch (error) { console.log(`בדיקה, ${job.kind} נכשל:`, error.message); }
    }
    const fake = await fakeYemot();
    const context = { caller: process.env.CALL_PHONES?.split(',')[0] ?? 'בדיקה', own: true, turn: 0, api: fake.api };
    const lines = [
        'אילו קולות יש לך?', 'אני רוצה להכין משהו לקו שלי, מה אתה יכול להכין?',
        'מספר המערכת 0771234567 והסיסמה 482915', 'תיצור בשלוחה 8 שלוחת API שמקישים בה 1 לשעה, 2 למזג האוויר בירושלים, ו-3 לשאול את הבינה המלאכותית טיפ יומי לסדר בבית', 'כן, תשמור',
        'תתקשר בשמי, אני משה, למספר 0501234567 ותשאל אם השיעור הערב מתקיים', 'לא, עזוב, תבטל'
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
