const { expect } = require('chai');
const Chat = require('../../src/structures/Chat');
const Channel = require('../../src/structures/Channel');

// WhatsApp Web now takes one options object here. Like the real function, this
// stand-in reads the chat from it, so the old positional call fails the same way.
const PAGE_SIZE = 20;

function standInPage(total) {
    const older = Array.from({ length: total }, (_, i) => ({ t: i + 1, id: { fromMe: false } }));
    const loaded = older.splice(-1);
    const chat = { pendingInitialLoading: null, msgs: { getModelsArray: () => [...loaded] } };
    const calls = { count: 0 };
    const window = {
        Store: {
            ConversationMsgs: {
                loadEarlierMsgs: async (options) => {
                    calls.count++;
                    void options.chat.pendingInitialLoading;
                    return older.splice(-PAGE_SIZE);
                }
            }
        },
        WWebJS: { getChat: async () => chat, getMessageModel: (m) => m }
    };
    return { window, calls };
}

async function fetchTimes(Structure, total, limit) {
    const { window, calls } = standInPage(total);
    const previous = global.window;
    global.window = window;
    try {
        const self = Object.create(Structure.prototype);
        Object.defineProperty(self, 'client', { value: { pupPage: { evaluate: (fn, ...args) => fn(...args) } } });
        self.id = { _serialized: '1@test' };
        const messages = await self.fetchMessages({ limit });
        return { times: messages.map((m) => m.timestamp), calls: calls.count };
    } finally {
        global.window = previous;
    }
}

describe('Reading older messages', function () {
    for (const Structure of [Chat, Channel]) {
        it(`${Structure.name} loads older pages until the limit is met`, async function () {
            const { times, calls } = await fetchTimes(Structure, 60, 30);
            expect(times).to.have.length(30);
            expect(times[0]).to.equal(31);
            expect(times[29]).to.equal(60);
            expect(calls).to.equal(2);
        });

        it(`${Structure.name} stops when there is nothing older`, async function () {
            const { times } = await fetchTimes(Structure, 5, 50);
            expect(times).to.deep.equal([1, 2, 3, 4, 5]);
        });
    }
});
