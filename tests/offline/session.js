'use strict';

/**
 * Session lifecycle against a stand-in for WhatsApp Web: no account, no network.
 * Run with: npx mocha tests/offline --timeout 30000
 * CHROME_PATH selects the browser; WWEBJS_LIB runs the same tests on another checkout.
 */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { expect } = require('chai');

const LIB = path.resolve(process.env.WWEBJS_LIB || path.join(__dirname, '../..'));
const PREFIX = 'https://wa.me/settings/linked_devices#';

// Runs in the page. Only what the client touches is real; every other module is a
// stand-in that accepts any property or call.
function fakeWhatsApp({ route, linked, painted }) {
    const anything = () => new Proxy(function () {}, {
        get: (target, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'prototype' ? target.prototype : anything()),
        apply: () => anything(),
        construct: () => ({}),
    });
    const emitter = (props = {}) => {
        const handlers = {};
        return Object.assign({
            on: (names, fn) => names.split(' ').forEach((n) => (handlers[n] ??= []).push(fn)),
            off: (n, fn) => { handlers[n] = (handlers[n] || []).filter((h) => h !== fn); },
            fire: (n, ...args) => (handlers[n] || []).forEach((h) => h(...args)),
        }, props);
    };
    const settled = linked ? 'CONNECTED' : 'UNPAIRED';
    const bus = emitter({ socketState: 'OPENING', refreshes: 0, triggerRefreshQR() { this.refreshes++; } });
    const socket = route === 'login' ? null : emitter({ state: 'OPENING', hasSynced: false });
    const msg = emitter();
    const cmd = emitter();
    const real = {
        WAWebBackendEventBus: { BackendEventBus: bus },
        WAWebSocketModel: socket && { Socket: socket },
        WAWebCmd: { Cmd: cmd },
        WAWebConnModel: { Conn: emitter({ ref: '2@ref', serialize: () => ({ platform: 'test' }) }) },
        WAWebUserPrefsMeUser: { getMaybeMePnUser: () => ({ _serialized: '1@c.us' }), getMaybeMeLidUser: () => null },
        WAWebCollections: { Msg: msg, Chat: emitter() },
        WAWebSetPushnameConnAction: { setPushname() {} },
        WAWebAltDeviceLinkingApi: { setPairingType() {}, async initializeAltDeviceLinking() {}, async startAltLinkingFlow() { return 'ABCD1234'; } },
        WABase64: { encodeB64: (v) => v },
        WAWebUserPrefsInfoStore: { waNoiseInfo: { get: async () => ({ staticKeyPair: { pubKey: 'static' } }) }, getADVSecretKey: async () => 'secret' },
        WAWebSignalStoreApi: { waSignalStore: { getRegistrationInfo: async () => ({ identityKeyPair: { pubKey: 'identity' } }) } },
        WAWebCompanionRegClientUtils: { DEVICE_PLATFORM: '9' },
        WAWebAdvSignatureApi: {},
    };
    window.Debug = { VERSION: '2.3000.1060421151' };
    window.require = (name) => (name in real ? real[name] : anything());
    window.fake = { bus, socket, msg, cmd };
    setTimeout(() => {
        bus.socketState = settled;
        if (socket) { socket.state = settled; socket.fire('change:state', socket, settled); }
        bus.fire('set_socket_state', settled);
        if (!linked && painted) {
            document.body.innerHTML = '<div data-ref="https://wa.me/settings/linked_devices#2@painted,a,b,c,9"><canvas></canvas></div>';
        }
        if (linked) setTimeout(() => { socket.hasSynced = true; socket.fire('change:hasSynced', socket, true); }, 100);
    }, 300);
}

describe('Session lifecycle (offline)', function () {
    let server, site, Client, LocalAuth, client, dataPath, events;

    before(async function () {
        site = {};
        server = http.createServer((req, res) => {
            const url = new URL(req.url, 'http://x');
            res.setHeader('content-type', 'text/html');
            if (url.pathname === '/frame') return res.end('<p>frame</p>');
            const route = url.pathname.startsWith('/login') ? 'login' : 'main';
            const page = `(${fakeWhatsApp})(${JSON.stringify({ route, linked: site.linked, painted: site.painted })});`;
            // Like the real one: a logged-out visitor gets the main page, then is moved on
            const move = route === 'main' && !site.linked && site.redirect ? 'setTimeout(() => { location.href = "/login/"; }, 150);' : '';
            res.end(`<body><script>${page}${move}</script></body>`);
        });
        await new Promise((resolve) => server.listen(0, resolve));

        // Client reads the address when it is loaded
        const constants = require(path.join(LIB, 'src/util/Constants'));
        const address = constants.WhatsWebURL;
        delete require.cache[path.join(LIB, 'src/Client.js')];
        constants.WhatsWebURL = `http://127.0.0.1:${server.address().port}/`;
        Client = require(path.join(LIB, 'src/Client.js'));
        constants.WhatsWebURL = address;
        LocalAuth = require(path.join(LIB, 'src/authStrategies/LocalAuth'));
    });

    after(function () {
        server.close();
    });

    beforeEach(function () {
        Object.assign(site, { linked: false, painted: true, redirect: true });
        dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'wwebjs-offline-'));
        events = [];
        client = new Client({
            authStrategy: new LocalAuth({ dataPath }),
            webVersionCache: { type: 'none' },
            puppeteer: { headless: true, executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] },
        });
        for (const name of ['qr', 'authenticated', 'ready', 'disconnected', 'auth_failure']) {
            client.on(name, (value) => events.push([name, value]));
        }
    });

    afterEach(async function () {
        await client.pupBrowser?.close().catch(() => {});
        fs.rmSync(dataPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });

    const names = () => events.map(([name]) => name);
    const until = async (what, check, ms = 8000) => {
        const deadline = Date.now() + ms;
        while (!(await check())) {
            if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; events: ${names().join(', ') || 'none'}`);
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    };
    const received = (name, count = 1) => until(`${name} x${count}`, () => names().filter((n) => n === name).length >= count);
    const settle = (ms = 700) => new Promise((resolve) => setTimeout(resolve, ms));
    const receives = async (id) => {
        const got = new Promise((resolve) => client.once('message', (m) => resolve(m.id.id)));
        await client.pupPage.evaluate((id) => {
            window.WWebJS.getMessageModel = () => ({ id: { id, fromMe: false, remote: '1@c.us' }, from: '1@c.us', to: '2@c.us', type: 'chat', body: 'x' });
            window.fake.msg.fire('add', { isNewMsg: true, type: 'chat' });
        }, id);
        return Promise.race([got, settle(3000).then(() => 'nothing received')]);
    };

    it('shows the painted QR when it is moved to /login/ while starting', async function () {
        await client.initialize();
        await received('qr');
        expect(events[0]).to.deep.equal(['qr', PREFIX + '2@painted,a,b,c,9']);
        expect(client.pupPage.url()).to.contain('/login/');
        expect(await client.getState()).to.equal('UNPAIRED');
    });

    it('rebuilds the QR with its prefix when the page paints none', async function () {
        site.painted = false;
        await client.initialize();
        await received('qr');
        expect(events[0][1]).to.equal(PREFIX + '2@ref,static,identity,secret,9');
    });

    it('asks for a new QR when WhatsApp stops rotating it', async function () {
        await client.initialize();
        await received('qr');
        await client.pupPage.evaluate(() => window.fake.bus.fire('set_socket_state', 'UNPAIRED_IDLE'));
        await until('a refresh', () => client.pupPage.evaluate(() => window.fake.bus.refreshes === 1));
    });

    it('becomes ready once after the phone links', async function () {
        await client.initialize();
        await received('qr');
        site.linked = true;
        await client.pupPage.evaluate(() => { location.href = '/'; });
        await received('ready');
        await settle();
        expect(names()).to.deep.equal(['qr', 'authenticated', 'ready']);
        expect(await receives('first')).to.equal('first');
    });

    it('keeps receiving after WhatsApp reloads its page, without a second ready', async function () {
        site.linked = true;
        await client.initialize();
        await received('ready');
        await client.pupPage.reload();
        await until('Store on the new page', () => client.pupPage.evaluate(() => !!window._messageListenersRegistered).catch(() => false));
        expect(await receives('after reload')).to.equal('after reload');
        expect(names()).to.deep.equal(['authenticated', 'ready']);
    });

    it('becomes ready again when the same client is restarted', async function () {
        site.linked = true;
        await client.initialize();
        await received('ready');
        await client.destroy();
        await client.initialize();
        await received('ready', 2);
        expect(await receives('after restart')).to.equal('after restart');
    });

    it('does not start over when an iframe navigates', async function () {
        site.linked = true;
        await client.initialize();
        await received('ready');
        let injections = 0;
        const inject = client.inject.bind(client);
        client.inject = () => { injections++; return inject(); };
        await client.pupPage.evaluate(() => { const f = document.createElement('iframe'); f.src = '/frame'; document.body.append(f); });
        await settle();
        expect(injections).to.equal(0);
    });

    it('reports a logout once, then shows a new QR', async function () {
        site.linked = true;
        await client.initialize();
        await received('ready');
        site.linked = false;
        await client.pupPage.evaluate(() => { window.fake.cmd.fire('logout'); setTimeout(() => { location.href = '/login/?post_logout=1'; }, 200); });
        await received('qr');
        expect(events.filter(([name]) => name === 'disconnected')).to.deep.equal([['disconnected', 'LOGOUT']]);
    });

    it('keeps the profile when it starts on a session that already ended', async function () {
        await client.initialize();
        await received('qr');
        const marker = path.join(dataPath, 'session', 'marker');
        fs.writeFileSync(marker, '');
        await client.pupPage.evaluate(() => { location.href = '/login/?post_logout=1'; });
        await received('qr', 2);
        expect(names()).to.not.include('disconnected');
        expect(fs.existsSync(marker)).to.equal(true);
    });

    it('returns a pairing code on a client set up for QR', async function () {
        await client.initialize();
        await received('qr');
        const codes = [];
        client.on('code', (code) => codes.push(code));
        expect(await client.requestPairingCode('10000000000')).to.equal('ABCD1234');
        expect(codes).to.deep.equal(['ABCD1234']);
    });
});
