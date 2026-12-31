// מערכת ימות מדומה לבדיקות
import http from 'node:http';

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
            if (command === 'GetIVR2Dir') return send({ responseStatus: 'OK', dirs: [], files: Object.keys(files).filter((name) => name.startsWith(`${p.get('path')}/`) && /\.(tts|wav)$/.test(name)).map((name) => ({ name: name.split('/').at(-1) })), ini: Object.keys(files).filter((name) => name.startsWith(`${p.get('path')}/backup-`)).map((name) => ({ name: name.split('/').at(-1) })) });
            if (command === 'CallExtensionBridging') { files.called = `${p.get('phones')} ${p.get('ivrPath')}`; return send({ responseStatus: 'OK', callsCount: 1, bilingPerCall: 0.1 }); }
            if (command === 'UploadFile') { const name = /name="path"\r\n\r\nivr2:([^\r]+)/.exec(body)?.[1]; files[`ivr2:${name}`] = `[קול ${body.length}]`; return send({ responseStatus: 'OK' }); }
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
