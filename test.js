const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { test } = require('node:test');
const { io } = require('socket.io-client');

function nextEvent(emitter, name) {
    return once(emitter, name, { signal: AbortSignal.timeout(4000) });
}

async function startServer(t) {
    const server = spawn(process.execPath, ['server.js'], {
        cwd: __dirname,
        env: { ...process.env, PORT: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = once(server, 'exit');
    t.after(async () => {
        if (server.exitCode === null && server.signalCode === null) {
            server.kill();
            await exited;
        }
    });

    const lines = createInterface({ input: server.stdout });
    const origin = await new Promise((resolve, reject) => {
        let output = '';
        const timeout = setTimeout(() => {
            reject(new Error(`Timed out waiting for the server:\n${output}`));
        }, 4000);
        function onLine(line) {
            output += line + '\n';
            const match = /Server listening on port (\d+)/.exec(line);
            if (match) {
                lines.off('line', onLine);
                clearTimeout(timeout);
                resolve(`http://127.0.0.1:${match[1]}`);
            }
        }
        lines.on('line', onLine);
        server.stderr.on('data', (chunk) => { output += chunk; });
        server.once('error', (error) => {
            clearTimeout(timeout);
            reject(error);
        });
        server.once('exit', (code) => {
            clearTimeout(timeout);
            reject(new Error(`Server exited with code ${code}:\n${output}`));
        });
    });
    return { origin, lines };
}

async function waitForDisconnect(lines, socketId) {
    const signal = AbortSignal.timeout(4000);
    for (;;) {
        const [line] = await once(lines, 'line', { signal });
        if (line.startsWith(socketId + ' disconnected:')) {
            return;
        }
    }
}

async function connect(t, origin, transport = 'polling') {
    const socket = io(origin, {
        autoConnect: false,
        reconnection: false,
        transports: [transport],
    });
    t.after(() => socket.disconnect());
    const connected = nextEvent(socket, 'connect');
    socket.connect();
    await connected;
    return socket;
}

async function join(socket, room, username) {
    assert.equal(await socket.timeout(4000).emitWithAck('new user', username), true);
    const users = nextEvent(socket, 'get users');
    socket.emit('new room', room);
    return (await users)[0];
}

test('serves the app and keeps playback room state through a host handoff', async (t) => {
    const { origin, lines } = await startServer(t);
    const home = await fetch(origin);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Vynchronize/);
    const clientScript = await fetch(origin + '/socket.io/socket.io.js');
    assert.equal(clientScript.status, 200);
    assert.match(await clientScript.text(), /Socket\.IO v4\./);

    const host = await connect(t, origin, 'websocket');
    const guest = await connect(t, origin);
    const hostAssigned = nextEvent(host, 'setHost');
    assert.deepEqual(await join(host, 'runtime-test', 'Host'), ['Host']);
    await hostAssigned;
    assert.deepEqual(await join(guest, 'runtime-test', 'Guest'), ['Host', 'Guest']);

    const played = nextEvent(guest, 'justPlay');
    host.emit('play other', { room: 'runtime-test' });
    await played;

    host.on('get title', ({ videoId }, reply) => reply({ videoId, title: 'Queued video' }));
    const queueUpdated = nextEvent(guest, 'get vidlist');
    host.emit('enqueue video', { videoId: 'M7lc1UVf-VE', user: 'Host' });
    assert.deepEqual((await queueUpdated)[0].vidlist.yt, [
        { videoId: 'M7lc1UVf-VE', title: 'Queued video' },
    ]);
    assert.deepEqual(await guest.timeout(4000).emitWithAck('play next', {}), {
        videoId: 'M7lc1UVf-VE',
    });

    const changedVideo = nextEvent(guest, 'changeVideoClient');
    host.emit('change video', { room: 'runtime-test', videoId: 'aqz-KE-bpKQ', time: 0 });
    assert.deepEqual((await changedVideo)[0], { videoId: 'aqz-KE-bpKQ' });

    const autoHost = nextEvent(guest, 'autoHost');
    const usersUpdated = nextEvent(guest, 'get users');
    host.disconnect();
    assert.deepEqual((await autoHost)[0], { roomnum: 'runtime-test' });
    assert.deepEqual((await usersUpdated)[0], ['Guest']);
    const hostChanged = nextEvent(guest, 'setHost');
    guest.emit('change host', { room: 'runtime-test' });
    await hostChanged;
    assert.equal(await guest.timeout(4000).emitWithAck('get video'), 'aqz-KE-bpKQ');

    const guestDisconnected = waitForDisconnect(lines, guest.id);
    guest.disconnect();
    await guestDisconnected;
    const newcomer = await connect(t, origin);
    const newHost = nextEvent(newcomer, 'setHost');
    assert.deepEqual(await join(newcomer, 'runtime-test', 'Newcomer'), ['Newcomer']);
    await newHost;
});
