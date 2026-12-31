// סורק את עץ השלוחות ומוצא מה עלול לצרוך יחידות. קריאה בלבד
import { PAID, TYPES } from './extensions.js';
import { YemotClient, clean } from './yemot.js';
import { parse } from './admin.js';

export async function scanCosts (source, max = 250) {
    const client = typeof source === 'string' ? new YemotClient(source) : source;
    const queue = [''];
    const found = [];
    let seen = 0;
    const work = async () => {
        while (queue.length && seen < max) {
            const folder = queue.shift();
            seen++;
            try {
                const [data, text] = await Promise.all([client.command('GetIVR2Dir', { path: `ivr2:${folder || '/'}` }), client.read(`ivr2:${folder}/ext.ini`)]);
                for (const dir of data.dirs ?? []) if (/^\w+$/.test(dir.name) && folder.split('/').length < 7) queue.push(`${folder}/${dir.name}`);
                const settings = parse(text);
                const signs = Object.entries(settings).filter(([name, value]) => (/stt|tzintuk|sms|voice_recog|speech|routing_to|record_type|dial/i.test(`${name}`) || /\bstt\b|voice$/i.test(value)) && !/^(title|sip_dial_end_go_to|account_dial_number)$/.test(name)).map(([name, value]) => `${name}=${/token|password|key/i.test(name) ? '***' : value.replace(/\d{7,}/g, '***').slice(0, 60)}`);
                const item = { folder, type: TYPES[settings.type] ?? settings.type, title: settings.title };
                if (PAID[settings.type] || signs.length) found.push({ ...item, kind: 'paid', text: `${folder || '/'}: ${settings.type} (${TYPES[settings.type] ?? '?'}) ${settings.title ?? ''} ${signs.join(' | ')}` });
                else if (settings.type === 'api') found.push({ ...item, kind: 'api', text: `${folder}: api, שרת ${/^https?:\/\/([^/]+)/.exec(settings.api_link ?? '')?.[1] ?? 'לא ידוע'} ${settings.title ?? ''}` });
            } catch (error) { found.push({ folder, kind: 'error', text: `${folder}: הקריאה נכשלה ${clean(error.message).slice(0, 60)}` }); }
        }
    };
    while (queue.length && seen < max) await Promise.all([work(), work(), work(), work()]);
    return { seen, found };
}
