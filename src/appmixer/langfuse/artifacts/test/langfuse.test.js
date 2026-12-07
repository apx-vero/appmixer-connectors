'use strict';

const assert = require('assert');

const lib = require('../../lib');
const auth = require('../../auth');
const CreateTrace = require('../../core/CreateTrace/CreateTrace');
const CreateObservation = require('../../core/CreateObservation/CreateObservation');
const FindObservations = require('../../core/FindObservations/FindObservations');
const CreateScore = require('../../core/CreateScore/CreateScore');
const GetPrompt = require('../../core/GetPrompt/GetPrompt');
const CreatePrompt = require('../../core/CreatePrompt/CreatePrompt');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const CreateComment = require('../../core/CreateComment/CreateComment');
const DeletePrompt = require('../../core/DeletePrompt/DeletePrompt');
const NewTrace = require('../../core/NewTrace/NewTrace');
const NewScore = require('../../core/NewScore/NewScore');

class CancelError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CancelError';
    }
}

const ORIGIN = 'https://cloud.langfuse.com';
const PROJECT = { data: [{ id: 'proj-1', name: 'Support Bot', organization: { id: 'org-1', name: 'Acme' } }] };

const httpError = (status, headers = {}, data) => {
    const err = new Error(`Request failed with status code ${status}`);
    err.response = { status, headers, data };
    return err;
};

// A response of an Error makes httpRequest reject with it.
const createContext = ({ content = {}, properties = {}, state, responses = [], authFields = {} } = {}) => {

    const context = {
        auth: { publicKey: 'pk-lf-1', secretKey: 'sk-lf-1', host: '', ...authFields },
        config: {},
        properties,
        componentId: 'component-1',
        flowDescriptor: { 'component-1': { label: 'Find' } },
        messages: { in: { content } },
        CancelError,
        requests: [],
        sent: [],
        cache: {},
        savedState: state,
        async httpRequest(options) {
            this.requests.push(options);
            const next = responses.length ? responses.shift() : { data: {} };
            if (next instanceof Error) {
                throw next;
            }
            return { status: 200, headers: {}, ...next };
        },
        async sendJson(data, port) {
            this.sent.push({ data, port });
        },
        async log() {},
        async lock() {
            return { unlock() {} };
        },
        async loadState() {
            return this.savedState;
        },
        async saveState(value) {
            this.savedState = value;
        },
        staticCache: {
            get: async key => context.cache[key],
            set: async (key, value) => {
                context.cache[key] = value;
            }
        }
    };
    return context;
};

const attr = (span, key) => {
    const found = span.attributes.find(item => item.key === key);
    return found && found.value;
};

describe('langfuse', function() {

    describe('lib.serviceOrigin', function() {

        it('accepts the cloud regions and a self-hosted https address, and defaults to EU', function() {
            assert.strictEqual(lib.serviceOrigin(''), ORIGIN);
            assert.strictEqual(lib.serviceOrigin(undefined), ORIGIN);
            assert.strictEqual(lib.serviceOrigin('https://us.cloud.langfuse.com'), 'https://us.cloud.langfuse.com');
            assert.strictEqual(lib.serviceOrigin('https://langfuse.example.com/some/path'), 'https://langfuse.example.com');
        });

        it('refuses anything that is not a plain https origin', function() {
            for (const value of ['http://langfuse.example.com', 'langfuse.example.com', 'https://user:pass@evil.example',
                'javascript:alert(1)', 'ftp://x', 42]) {
                assert.throws(() => lib.serviceOrigin(value), /Invalid Langfuse host/);
            }
        });
    });

    describe('auth.js', function() {

        it('sends no request at all with an invalid host', async function() {
            const context = { publicKey: 'pk', secretKey: 'sk', host: 'evil.example/x?', requests: [] };
            context.httpRequest = async (options) => {
                context.requests.push(options);
                return { data: PROJECT };
            };
            await assert.rejects(auth.definition.validate(context), /Invalid Langfuse host/);
            await assert.rejects(auth.definition.requestProfileInfo(context), /Invalid Langfuse host/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('validates with Basic auth against the project endpoint and names the account', async function() {
            const requests = [];
            const context = {
                publicKey: 'pk', secretKey: 'sk', host: 'https://us.cloud.langfuse.com',
                httpRequest: async (options) => {
                    requests.push(options);
                    return { data: PROJECT };
                }
            };
            assert.strictEqual(await auth.definition.validate(context), true);
            const profile = await auth.definition.requestProfileInfo(context);
            assert.strictEqual(requests[0].url, 'https://us.cloud.langfuse.com/api/public/projects');
            assert.strictEqual(requests[0].headers.Authorization, 'Basic ' + Buffer.from('pk:sk').toString('base64'));
            assert.strictEqual(profile.name, 'Acme / Support Bot (us.cloud.langfuse.com)');
        });

        it('explains a 401', async function() {
            const context = { publicKey: 'pk', secretKey: 'sk', host: '', httpRequest: async () => {
                throw httpError(401);
            } };
            await assert.rejects(auth.definition.validate(context), /rejected the API key pair/);
        });
    });

    describe('components never send the key to a bad host', function() {

        it('Create Trace with an invalid host makes no request', async function() {
            const context = createContext({ content: { name: 'run' }, authFields: { host: 'https://evil.example@x' } });
            context.auth.host = 'http://langfuse.example.com';
            await assert.rejects(CreateTrace.receive(context), /Invalid Langfuse host/);
            assert.strictEqual(context.requests.length, 0);
        });
    });

    describe('lib.request', function() {

        it('turns a 400 into a CancelError with the Langfuse message', async function() {
            const context = createContext({ responses: [httpError(400, {}, { message: 'Invalid request data' })] });
            await assert.rejects(lib.request(context, { path: '/x' }),
                err => err instanceof CancelError && /400: Invalid request data/.test(err.message));
        });

        it('retries a 429 after Retry-After', async function() {
            const context = createContext({ responses: [httpError(429, { 'retry-after': '0' }), { data: [1] }] });
            const response = await lib.request(context, { path: '/x' });
            assert.deepStrictEqual(response.data, [1]);
            assert.strictEqual(context.requests.length, 2);
        });
    });

    describe('Create Trace', function() {

        it('exports one OTLP root span with the trace attributes and returns its IDs', async function() {
            const context = createContext({
                content: {
                    name: 'support-ticket', input: '{"q":"hi"}', output: 'hello', userId: 'u-1', sessionId: 's-1',
                    tags: 'a, b', metadata: '{"ticketId":"T-1","n":2}', environment: 'production',
                    startTime: '2026-12-07T10:00:00Z', endTime: '2026-12-07T10:00:02Z'
                },
                responses: [{ data: {} }, { data: PROJECT }]
            });
            await CreateTrace.receive(context);

            const [otel, projects] = context.requests;
            assert.strictEqual(otel.url, ORIGIN + '/api/public/otel/v1/traces');
            assert.strictEqual(otel.headers['x-langfuse-ingestion-version'], '4');
            assert.strictEqual(projects.url, ORIGIN + '/api/public/projects');
            const span = otel.data.resourceSpans[0].scopeSpans[0].spans[0];
            assert.match(span.traceId, /^[0-9a-f]{32}$/);
            assert.match(span.spanId, /^[0-9a-f]{16}$/);
            assert.strictEqual(span.parentSpanId, undefined);
            assert.strictEqual(span.startTimeUnixNano, '1796637600000000000');
            assert.strictEqual(span.endTimeUnixNano, '1796637602000000000');
            assert.deepStrictEqual(attr(span, 'langfuse.trace.name'), { stringValue: 'support-ticket' });
            assert.deepStrictEqual(attr(span, 'langfuse.trace.tags'), { arrayValue: { values: [{ stringValue: 'a' }, { stringValue: 'b' }] } });
            assert.deepStrictEqual(attr(span, 'langfuse.trace.metadata.n'), { stringValue: '2' });
            assert.deepStrictEqual(attr(span, 'langfuse.observation.input'), { stringValue: '{"q":"hi"}' });

            const { data, port } = context.sent[0];
            assert.strictEqual(port, 'out');
            assert.strictEqual(data.traceId, span.traceId);
            assert.strictEqual(data.observationId, span.spanId);
            assert.strictEqual(data.traceUrl, `${ORIGIN}/project/proj-1/traces/${span.traceId}`);
        });

        it('still answers when the project lookup for the link fails', async function() {
            const context = createContext({ content: { name: 'run' }, responses: [{ data: {} }, httpError(500)] });
            await CreateTrace.receive(context);
            assert.strictEqual(context.sent[0].data.traceUrl, undefined);
        });

        it('fails when Langfuse rejects the span', async function() {
            const context = createContext({
                content: { name: 'run' },
                responses: [{ data: { partialSuccess: { rejectedSpans: 1, errorMessage: 'bad span' } } }]
            });
            await assert.rejects(CreateTrace.receive(context), /rejected the observation: bad span/);
        });

        it('refuses an environment Langfuse would drop', async function() {
            const context = createContext({ content: { name: 'run', environment: 'Production' } });
            await assert.rejects(CreateTrace.receive(context), err => err instanceof CancelError);
            assert.strictEqual(context.requests.length, 0);
        });
    });

    describe('Create Observation', function() {

        it('nests a generation with model, usage and cost under a parent', async function() {
            const traceId = 'a'.repeat(32);
            const context = createContext({
                content: {
                    traceId, parentObservationId: 'b'.repeat(16), type: 'generation', name: 'llm', model: 'gpt-4o-mini',
                    inputTokens: 10, outputTokens: '5', totalCost: 0.001, promptName: 'support', promptVersion: 3
                },
                responses: [{ data: {} }, { data: PROJECT }]
            });
            await CreateObservation.receive(context);
            const span = context.requests[0].data.resourceSpans[0].scopeSpans[0].spans[0];
            assert.strictEqual(span.traceId, traceId);
            assert.strictEqual(span.parentSpanId, 'b'.repeat(16));
            assert.deepStrictEqual(attr(span, 'langfuse.observation.type'), { stringValue: 'generation' });
            assert.deepStrictEqual(attr(span, 'langfuse.observation.usage_details'), { stringValue: '{"input":10,"output":5,"total":15}' });
            assert.deepStrictEqual(attr(span, 'langfuse.observation.cost_details'), { stringValue: '{"total":0.001}' });
            assert.deepStrictEqual(attr(span, 'langfuse.observation.prompt.version'), { intValue: '3' });
            assert.strictEqual(context.sent[0].data.parentObservationId, 'b'.repeat(16));
        });

        it('leaves out model attributes of a span', async function() {
            const context = createContext({ content: { type: 'span', name: 'step', model: 'gpt-4o' }, responses: [{ data: {} }, { data: PROJECT }] });
            await CreateObservation.receive(context);
            const span = context.requests[0].data.resourceSpans[0].scopeSpans[0].spans[0];
            assert.strictEqual(attr(span, 'langfuse.observation.model.name'), undefined);
        });

        it('checks the IDs before any request', async function() {
            for (const content of [
                { name: 'x', traceId: 'not-hex' },
                { name: 'x', parentObservationId: 'b'.repeat(16) },
                { name: 'x', traceId: 'a'.repeat(32), parentObservationId: 'short' }
            ]) {
                const context = createContext({ content });
                await assert.rejects(CreateObservation.receive(context), err => err instanceof CancelError);
                assert.strictEqual(context.requests.length, 0);
            }
        });
    });

    describe('Find Observations', function() {

        it('follows the cursor across empty pages only and returns the first page with items', async function() {
            const item = { id: 'o1', traceId: 't1', projectId: 'p1', type: 'SPAN', startTime: '2026-12-07T10:00:00Z', name: null };
            const context = createContext({
                content: { traceId: 't1', outputType: 'array' },
                responses: [
                    { data: { data: [], meta: { cursor: 'c1' } } },
                    { data: { data: [item], meta: { cursor: 'c2' } } }
                ]
            });
            await FindObservations.receive(context);
            assert.strictEqual(context.requests.length, 2);
            assert.strictEqual(context.requests[0].params.limit, 100);
            assert.strictEqual(context.requests[0].params.fields, lib.OBSERVATION_FIELDS);
            assert.strictEqual(context.requests[1].params.cursor, 'c1');
            const { data } = context.sent[0];
            assert.strictEqual(data.count, 1);
            assert.strictEqual('name' in data.result[0], false);
            assert.strictEqual(data.result[0].traceUrl, `${ORIGIN}/project/p1/traces/t1`);
        });

        it('answers notFound after at most 3 empty pages', async function() {
            const empty = { data: { data: [], meta: { cursor: 'c' } } };
            const context = createContext({ content: {}, responses: [empty, empty, empty, empty] });
            await FindObservations.receive(context);
            assert.strictEqual(context.requests.length, 3);
            assert.strictEqual(context.sent[0].port, 'notFound');
        });
    });

    describe('Create Score', function() {

        it('sends a boolean as 1/0 with its own ID and emits true/false', async function() {
            const context = createContext({
                content: { name: 'thumbs', value: 'yes', dataType: 'BOOLEAN', traceId: 't1' },
                responses: [{ status: 202, data: { message: 'Accepted' } }]
            });
            await CreateScore.receive(context);
            const [score] = context.requests[0].data;
            assert.strictEqual(score.value, 1);
            assert.match(score.id, /^[0-9a-f-]{36}$/);
            assert.strictEqual(context.sent[0].data.value, true);
            assert.strictEqual(context.sent[0].data.id, score.id);
        });

        it('fails on a 207 with the reasons', async function() {
            const context = createContext({
                content: { name: 'q', value: '0.5', traceId: 't1' },
                responses: [{ status: 207, data: { accepted: 0, rejected: 1, errors: [{ message: 'config mismatch' }] } }]
            });
            await assert.rejects(CreateScore.receive(context), /rejected the score: config mismatch/);
        });

        it('needs a target and a numeric value for a numeric score', async function() {
            await assert.rejects(CreateScore.receive(createContext({ content: { name: 'q', value: 1 } })), /Set Trace ID/);
            await assert.rejects(CreateScore.receive(createContext({ content: { name: 'q', value: 'abc', traceId: 't' } })),
                /must be a number/);
        });
    });

    describe('prompts', function() {

        it('Get Prompt compiles a text prompt with the variables', async function() {
            const context = createContext({
                content: { name: 'support/answer', variables: '{"name":"Ann"}' },
                responses: [{ data: { name: 'support/answer', version: 2, type: 'text', prompt: 'Hi {{name}}, {{ other }}', labels: ['production'], tags: [], config: {} } }]
            });
            await GetPrompt.receive(context);
            assert.strictEqual(context.requests[0].url, ORIGIN + '/api/public/v2/prompts/support%2Fanswer');
            assert.strictEqual(context.sent[0].data.text, 'Hi Ann, {{ other }}');
            assert.strictEqual(context.sent[0].data.messages, undefined);
        });

        it('Get Prompt compiles a chat prompt and fills a placeholder with messages', async function() {
            const context = createContext({
                content: { name: 'chat', version: 3, variables: { q: 'Where?', history: '[{"role":"user","content":"earlier"}]' } },
                responses: [{ data: {
                    name: 'chat', version: 3, type: 'chat', labels: [], tags: [], config: null,
                    prompt: [{ role: 'system', content: 'Be brief.' }, { type: 'placeholder', name: 'history' }, { role: 'user', content: '{{q}}' }]
                } }]
            });
            await GetPrompt.receive(context);
            assert.deepStrictEqual(context.requests[0].params, { version: 3 });
            assert.deepStrictEqual(context.sent[0].data.messages, [
                { role: 'system', content: 'Be brief.' },
                { role: 'user', content: 'earlier' },
                { role: 'user', content: 'Where?' }
            ]);
        });

        it('Delete Prompt deletes the whole prompt only with All Versions on', async function() {
            const context = createContext({ content: { name: 'support', version: '', label: '' } });
            await assert.rejects(DeletePrompt.receive(context), /turn on All Versions/);
            assert.strictEqual(context.requests.length, 0);

            const all = createContext({ content: { name: 'support', allVersions: true } });
            await DeletePrompt.receive(all);
            assert.strictEqual(all.requests[0].method, 'DELETE');
            assert.strictEqual(all.requests[0].params, undefined);

            const one = createContext({ content: { name: 'support', version: '2' } });
            await DeletePrompt.receive(one);
            assert.deepStrictEqual(one.requests[0].params, { version: 2 });
        });

        it('Create Prompt refuses a chat prompt that is not a message list', async function() {
            const context = createContext({ content: { name: 'x', type: 'chat', prompt: '{"role":"user"}' } });
            await assert.rejects(CreatePrompt.receive(context), /JSON list of messages/);
            assert.strictEqual(context.requests.length, 0);
        });
    });

    describe('Create Comment', function() {

        it('sends the object type upper-case, with the project ID', async function() {
            const context = createContext({
                content: { objectType: 'trace', objectId: ' t1 ', content: 'Looks good' },
                responses: [{ data: PROJECT }, { data: { id: 'c1' } }]
            });
            await CreateComment.receive(context);
            assert.deepStrictEqual(context.requests[1].data, { projectId: 'proj-1', objectType: 'TRACE', objectId: 't1', content: 'Looks good' });
            assert.deepStrictEqual(context.sent[0].data, { id: 'c1' });
        });
    });

    describe('Make API Call', function() {

        it('pins the origin of the account', async function() {
            for (const url of ['https://evil.example/api', '//evil.example/api', 'https://pk:sk@cloud.langfuse.com/x']) {
                const context = createContext({ content: { url, method: 'GET' } });
                await assert.rejects(MakeApiCall.receive(context), err => err instanceof CancelError);
                assert.strictEqual(context.requests.length, 0);
            }
        });

        it('calls a relative path with the key-value inputs and Basic auth', async function() {
            const context = createContext({
                content: { url: '/api/public/projects', method: 'GET', parameters: '{"limit":"1"}', headers: '{"Authorization":"x","X-A":"1"}' },
                responses: [{ data: PROJECT }]
            });
            await MakeApiCall.receive(context);
            const [req] = context.requests;
            assert.strictEqual(req.url, ORIGIN + '/api/public/projects');
            assert.deepStrictEqual(req.params, { limit: '1' });
            assert.strictEqual(req.headers['X-A'], '1');
            assert.strictEqual(req.headers.Authorization, 'Basic ' + Buffer.from('pk-lf-1:sk-lf-1').toString('base64'));
            assert.strictEqual(context.sent[0].data.statusCode, 200);
        });
    });

    describe('New Trace', function() {

        const trace = (id, endTime) => ({ id, traceId: id + id, projectId: 'p1', type: 'SPAN', startTime: endTime, endTime });
        const page = (items, cursor) => ({ data: { data: items, meta: cursor ? { cursor } : {} } });

        it('records the window on the first tick, then fires only new traces, once', async function() {
            const now = new Date().toISOString();
            const context = createContext({ properties: { traceName: 'support' }, responses: [page([trace('a', now)])] });

            await NewTrace.tick(context);
            assert.strictEqual(context.sent.length, 0);
            const filter = JSON.parse(context.requests[0].params.filter);
            assert.deepStrictEqual(filter.map(item => item.column), ['isRootObservation', 'endTime', 'traceName']);

            context.requests.length = 0;
            responsesFor(context, [page([trace('a', now), trace('b', now)])]);
            await NewTrace.tick(context);
            assert.deepStrictEqual(context.sent.map(item => item.data.id), ['b']);

            responsesFor(context, [page([trace('a', now), trace('b', now)])]);
            await NewTrace.tick(context);
            assert.strictEqual(context.sent.length, 1);
        });

        it('an empty answer keeps the seen traces, so nothing fires again', async function() {
            const now = new Date().toISOString();
            const context = createContext({ responses: [page([trace('a', now)])] });
            await NewTrace.tick(context);
            responsesFor(context, [page([])]);
            await NewTrace.tick(context);
            responsesFor(context, [page([trace('a', now)])]);
            await NewTrace.tick(context);
            assert.strictEqual(context.sent.length, 0);
        });

        it('keeps the window start when the answer was truncated', async function() {
            const now = new Date().toISOString();
            const context = createContext({ responses: [page([])] });
            await NewTrace.tick(context);
            const since = context.savedState.since;
            const pages = [];
            for (let i = 0; i < 10; i++) {
                pages.push(page([trace('t' + i, now)], 'more'));
            }
            responsesFor(context, pages);
            await NewTrace.tick(context);
            assert.strictEqual(context.sent.length, 10);
            assert.strictEqual(context.savedState.since, since);
        });

        it('fires a trace once even when it has two root observations', async function() {
            const now = new Date().toISOString();
            const root = (id) => ({ id, traceId: 'f'.repeat(32), projectId: 'p1', type: 'SPAN', startTime: now, endTime: now });
            const context = createContext({ responses: [page([])] });
            await NewTrace.tick(context);
            responsesFor(context, [page([root('r1'), root('r2')])]);
            await NewTrace.tick(context);
            responsesFor(context, [page([root('r1'), root('r2'), root('r3')])]);
            await NewTrace.tick(context);
            assert.deepStrictEqual(context.sent.map(item => item.data.id), ['r1']);
        });

        it('moves a truncated window on after an hour', async function() {
            const now = new Date().toISOString();
            const since = Date.now() - 2 * 60 * 60 * 1000;
            const context = createContext({ state: { since, seen: {} } });
            const pages = [];
            for (let i = 0; i < 10; i++) {
                pages.push(page([trace('h' + i, now)], 'more'));
            }
            responsesFor(context, pages);
            await NewTrace.tick(context);
            assert.ok(context.savedState.since > since + 60 * 60 * 1000);
        });

        it('test() emits one trace without writing state', async function() {
            const context = createContext({ responses: [page([trace('a', new Date().toISOString())])] });
            await NewTrace.test(context);
            assert.strictEqual(context.sent.length, 1);
            assert.strictEqual(context.requests[0].params.limit, 1);
            assert.strictEqual(context.savedState, undefined);
        });
    });

    describe('New Score', function() {

        it('fires a score not seen before', async function() {
            const now = new Date().toISOString();
            const score = (id) => ({ id, name: 'q', value: 1, dataType: 'NUMERIC', source: 'API', timestamp: now, projectId: 'p' });
            const context = createContext({ properties: { source: 'API' }, responses: [{ data: { data: [score('s1')], meta: {} } }] });
            await NewScore.tick(context);
            assert.strictEqual(context.requests[0].params.source, 'API');
            responsesFor(context, [{ data: { data: [score('s1'), score('s2')], meta: {} } }]);
            await NewScore.tick(context);
            assert.deepStrictEqual(context.sent.map(item => item.data.id), ['s2']);
        });
    });
});

// Queue the next answers of a context's httpRequest.
function responsesFor(context, responses) {

    const queue = responses.slice();
    context.httpRequest = async function(options) {
        this.requests.push(options);
        const next = queue.length ? queue.shift() : { data: {} };
        if (next instanceof Error) {
            throw next;
        }
        return { status: 200, headers: {}, ...next };
    };
}
