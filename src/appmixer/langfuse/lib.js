'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Langfuse public API: https://api.reference.langfuse.com
// OpenAPI: https://cloud.langfuse.com/generated/api/openapi.yml (API version 4).
// Basic auth with a project-scoped API key pair: username = public key, password = secret key.
// Traces and observations are written through the OpenTelemetry endpoint (the only real-time
// write path) and read through Observations API v2.

const DEFAULT_HOST = 'https://cloud.langfuse.com';
const DEFAULT_PREFIX = 'langfuse-objects-export';
const INVALID_HOST = 'Invalid Langfuse host. Enter the https address of your Langfuse instance, '
    + 'e.g. https://cloud.langfuse.com (EU), https://us.cloud.langfuse.com (US) or https://langfuse.example.com.';

// Every field group of GET /api/public/v2/observations, so Find and the trace trigger emit the
// same shape.
const OBSERVATION_FIELDS = 'core,basic,time,io,metadata,model,usage,prompt,metrics,trace_context';
const SCORE_FIELDS = 'details,subject,annotation';

const TRACE_ID_PATTERN = /^[0-9a-f]{32}$/;
const SPAN_ID_PATTERN = /^[0-9a-f]{16}$/;
const ENVIRONMENT_PATTERN = /^[a-z0-9_-]{1,40}$/;
// Langfuse drops attribute keys with these path segments (prototype pollution guard).
const RESERVED_KEY_SEGMENTS = ['__proto__', 'constructor', 'prototype'];

/**
 * The origin of the Langfuse instance the account belongs to. The host is typed by the user and the
 * secret key is sent to it, so it is parsed with the WHATWG URL parser: https only, no credentials,
 * and only the origin is used (a path is ignored). Every request goes through here: auth.js, the
 * components and MakeApiCall. An empty host means Langfuse Cloud EU.
 * @param {string} host the Host field of the connected account
 * @returns {string} e.g. https://cloud.langfuse.com
 */
const serviceOrigin = (host) => {

    if (host === undefined || host === null || host === '') {
        return DEFAULT_HOST;
    }
    if (typeof host !== 'string') {
        throw new Error(INVALID_HOST);
    }
    let url;
    try {
        url = new URL(host);
    } catch (err) {
        throw new Error(INVALID_HOST);
    }
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) {
        throw new Error(INVALID_HOST);
    }
    return url.origin;
};

/**
 * The API key pair as a Basic Authorization header.
 * @param {object} auth context.auth (components) or the auth context (auth.js)
 * @returns {object}
 */
const authHeaders = (auth) => {

    const credentials = Buffer.from(`${auth.publicKey}:${auth.secretKey}`).toString('base64');
    return { 'Authorization': `Basic ${credentials}` };
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const headerValue = (headers, name) => {

    if (!headers) {
        return undefined;
    }
    const key = Object.keys(headers).find(item => item.toLowerCase() === name);
    return key ? headers[key] : undefined;
};

/**
 * The reason of an error answer: Langfuse sends { message } or { error }, sometimes with details.
 * @param {object} response axios-like error response
 * @returns {string}
 */
const errorDetail = (response) => {

    if (!response) {
        return '';
    }
    const body = response.data;
    if (body && typeof body === 'object' && !Buffer.isBuffer(body)) {
        const parts = [];
        for (const key of ['message', 'error']) {
            if (typeof body[key] === 'string' && body[key]) {
                parts.push(body[key]);
            }
        }
        if (body.details) {
            parts.push(typeof body.details === 'string' ? body.details : JSON.stringify(body.details));
        }
        return parts.length ? parts.join('; ') : JSON.stringify(body).slice(0, 500);
    }
    if (typeof body === 'string' && body.trim() && body.length < 500 && !/<html/i.test(body)) {
        return body.trim();
    }
    return '';
};

// Request errors a retry cannot fix: validation, credentials, permissions, unknown IDs.
const CANCEL_STATUSES = [400, 401, 403, 404, 405, 409, 413, 422];

/**
 * context.httpRequest on the account's Langfuse instance with the API key pair, a retry on
 * 429/503 that honours Retry-After (Langfuse Cloud limits requests per organization and minute),
 * and a CancelError with the Langfuse message for errors a retry cannot fix.
 * @param {object} context
 * @param {object} options { method, path (e.g. /api/public/projects) or url, params, data, headers }
 * @returns {Promise<object>} the httpRequest response ({ data, status, headers })
 */
const request = async (context, options, { maxRetries = 2 } = {}) => {

    const { method = 'GET', path, url, params, data, headers = {} } = options;
    const target = url || `${serviceOrigin(context.auth.host)}${path}`;
    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
        try {
            const requestOptions = {
                method,
                url: target,
                headers: { 'Accept': 'application/json', ...headers, ...authHeaders(context.auth) }
            };
            if (params && Object.keys(params).length) {
                requestOptions.params = params;
            }
            if (data !== undefined) {
                requestOptions.data = data;
            }
            return await context.httpRequest(requestOptions);
        } catch (err) {
            const status = err.response && err.response.status;
            if (status === 429 || status === 503) {
                const retryAfter = parseInt(headerValue(err.response.headers, 'retry-after'), 10);
                const waitMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : 2000 * Math.pow(2, attempt);
                // Short waits are retried here; a long one goes back to the engine, which retries later.
                if (attempt < maxRetries && waitMs <= 15000) {
                    await context.log({ step: 'rate-limited', status, attempt, waitMs });
                    await sleep(waitMs);
                    attempt += 1;
                    continue;
                }
                throw err;
            }
            if (CANCEL_STATUSES.includes(status)) {
                const detail = errorDetail(err.response);
                const cancel = new context.CancelError(`Langfuse returned ${status}${detail ? ': ' + detail : ''}`);
                // Make API Call passes the API's error answer through.
                cancel.response = err.response;
                throw cancel;
            }
            throw err;
        }
    }
};

// Inputs ----------------------------------------------------------------------------------------

/**
 * An ID that goes into a URL path: required, trimmed and encoded.
 * @returns {string} the encoded path segment
 */
const pathId = (context, value, label) => {

    if (value === undefined || value === null || String(value).trim() === '') {
        throw new context.CancelError(`${label} is required!`);
    }
    return encodeURIComponent(String(value).trim());
};

/**
 * A trace ID: 32 lowercase hex characters (W3C trace context), the IDs Langfuse SDKs and the
 * OpenTelemetry endpoint use.
 */
const checkTraceId = (context, value, label = 'Trace ID') => {

    const text = String(value).trim();
    if (!TRACE_ID_PATTERN.test(text)) {
        throw new context.CancelError(`${label} must be 32 lowercase hex characters, got "${value}".`);
    }
    return text;
};

/**
 * An observation (span) ID: 16 lowercase hex characters.
 */
const checkSpanId = (context, value, label = 'Observation ID') => {

    const text = String(value).trim();
    if (!SPAN_ID_PATTERN.test(text)) {
        throw new context.CancelError(`${label} must be 16 lowercase hex characters, got "${value}".`);
    }
    return text;
};

/**
 * Langfuse environments are lowercase alphanumeric with hyphens and underscores and must not
 * start with "langfuse"; anything else is dropped or rejected at ingestion.
 */
const checkEnvironment = (context, value) => {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const text = String(value).trim();
    if (!ENVIRONMENT_PATTERN.test(text) || text.startsWith('langfuse')) {
        throw new context.CancelError(
            `Environment must be lowercase letters, digits, "-" or "_" (at most 40) and must not start with "langfuse", got "${value}".`
        );
    }
    return text;
};

/**
 * Normalize multiselect input (array or string) to an array.
 * Strings are treated as single values or comma-separated lists.
 * @param {string|string[]} input
 * @param {object} context
 * @param {string} fieldName human readable name for the error message
 * @returns {string[]}
 */
const normalizeMultiselectInput = (input, context, fieldName) => {

    if (Array.isArray(input)) {
        return input;
    } else if (typeof input === 'string') {
        return input.split(',').map(item => item.trim()).filter(item => item.length > 0);
    } else {
        throw new context.CancelError(`${fieldName} must be a string or an array`);
    }
};

/**
 * A comma-separated text input (labels, tags) as the array the API wants; an array from a
 * variable is accepted as it is. Empty input: undefined.
 */
const toList = (value) => {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const items = Array.isArray(value)
        ? value.map(item => String(item).trim())
        : String(value).split(',').map(item => item.trim());
    const result = items.filter(item => item.length > 0);
    return result.length ? result : undefined;
};

/**
 * Parse a textarea JSON input. Empty input means "not set"; an object is passed through
 * (the designer may already have parsed a variable).
 */
const parseJsonInput = (context, value, label) => {

    if (value === null || value === undefined || value === '') {
        return undefined;
    }
    if (typeof value === 'object') {
        return value;
    }
    try {
        return JSON.parse(value);
    } catch (error) {
        throw new context.CancelError(`${label} must be valid JSON.`);
    }
};

/**
 * A JSON object input (Metadata, Config, Model Parameters).
 */
const parseJsonObject = (context, value, label) => {

    const parsed = parseJsonInput(context, value, label);
    if (parsed === undefined) {
        return undefined;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new context.CancelError(`${label} must be a JSON object, e.g. {"key": "value"}.`);
    }
    return parsed;
};

/**
 * A value Langfuse stores as JSON of any shape (dataset item input, expected output): JSON text is
 * parsed, any other text is kept as a string.
 */
const parseLooseJson = (value) => {

    if (value === null || value === undefined || value === '') {
        return undefined;
    }
    if (typeof value !== 'string') {
        return value;
    }
    const text = value.trim();
    if (/^[[{"]/.test(text) || /^(true|false|null|-?\d+(\.\d+)?([eE][+-]?\d+)?)$/.test(text)) {
        try {
            return JSON.parse(text);
        } catch (err) {
            // not JSON after all: keep the text
        }
    }
    return value;
};

/**
 * A date-time input as an ISO 8601 string, or undefined when empty.
 */
const toIso = (context, value, label) => {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const date = new Date(value);
    if (isNaN(date.getTime())) {
        throw new context.CancelError(`${label} is not a valid date: ${value}`);
    }
    return date.toISOString();
};

/**
 * A number input, or undefined when empty.
 */
const toNumber = (context, value, label, { integer = false, min } = {}) => {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const number = Number(value);
    if (!Number.isFinite(number) || (integer && !Number.isInteger(number)) || (min !== undefined && number < min)) {
        throw new context.CancelError(`${label} must be ${integer ? 'a whole number' : 'a number'}`
            + `${min !== undefined ? ` of at least ${min}` : ''}, got "${value}".`);
    }
    return number;
};

/**
 * Keep only the keys whose value is set, for request bodies and query strings.
 */
const compact = (body) => {

    const result = {};
    for (const [key, value] of Object.entries(body)) {
        if (value === undefined || value === null || value === '') {
            continue;
        }
        if (Array.isArray(value) && value.length === 0) {
            continue;
        }
        result[key] = value;
    }
    return result;
};

/**
 * Drop the keys Langfuse sends as null, so an output field is either present with a value of its
 * type or absent.
 */
const withoutNulls = (record) => {

    const result = {};
    for (const [key, value] of Object.entries(record || {})) {
        if (value !== null && value !== undefined) {
            result[key] = value;
        }
    }
    return result;
};

// Project ---------------------------------------------------------------------------------------

const getCacheKey = (parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/**
 * One GET cached per account, path and query (context.config.listCacheTTL, default 120 s). The
 * designer fires inspector source calls in bursts; the lock lets one of them fetch.
 */
const getCached = async (context, path, params, ttl) => {

    const origin = serviceOrigin(context.auth.host);
    const key = getCacheKey(['langfuse', origin, context.auth.publicKey, context.auth.secretKey, path, params || {}]);
    let lock;
    try {
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const { data } = await request(context, { path, params });
        await context.staticCache.set(key, data, ttl || context.config.listCacheTTL || (2 * 60 * 1000));
        return data;
    } finally {
        lock && await lock.unlock();
    }
};

/**
 * The project of the API key (GET /api/public/projects answers the one project of a
 * project-scoped key). Cached for 10 minutes: it changes only when the project is renamed.
 * @returns {Promise<{id: string, name: string, organization: object}>}
 */
const getProject = async (context) => {

    const data = await getCached(context, '/api/public/projects', undefined, 10 * 60 * 1000);
    const project = data && Array.isArray(data.data) ? data.data[0] : undefined;
    if (!project || !project.id) {
        throw new context.CancelError('Langfuse returned no project for this API key. Use a project-scoped API key.');
    }
    return project;
};

/**
 * The link to a trace in the Langfuse UI.
 */
const traceUrl = (context, projectId, traceId) => {

    if (!projectId || !traceId) {
        return undefined;
    }
    return `${serviceOrigin(context.auth.host)}/project/${encodeURIComponent(projectId)}/traces/${encodeURIComponent(traceId)}`;
};

/**
 * The link to a trace just written. The project ID comes from getProject() (cached); the trace is
 * already stored, so a failed lookup leaves the link out instead of failing the component.
 * @returns {Promise<string|undefined>}
 */
const traceLink = async (context, traceId) => {

    try {
        const project = await getProject(context);
        return traceUrl(context, project.id, traceId);
    } catch (err) {
        await context.log({ step: 'Trace URL not available', error: err.message });
        return undefined;
    }
};

// OpenTelemetry ingestion -----------------------------------------------------------------------

const OTEL_PATH = '/api/public/otel/v1/traces';

const newTraceId = () => crypto.randomBytes(16).toString('hex');

const newSpanId = () => crypto.randomBytes(8).toString('hex');

const toUnixNano = (ms) => (BigInt(Math.round(ms)) * BigInt(1000000)).toString();

/**
 * One OTLP/JSON attribute. Strings, booleans, numbers and arrays of strings; anything else is
 * sent as JSON text.
 */
const otelAttribute = (key, value) => {

    let otelValue;
    if (typeof value === 'boolean') {
        otelValue = { boolValue: value };
    } else if (typeof value === 'number') {
        otelValue = Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
    } else if (Array.isArray(value)) {
        otelValue = { arrayValue: { values: value.map(item => ({ stringValue: String(item) })) } };
    } else if (typeof value === 'string') {
        otelValue = { stringValue: value };
    } else {
        otelValue = { stringValue: JSON.stringify(value) };
    }
    return { key, value: otelValue };
};

/**
 * Input and output are sent as text: a string as it is, anything else as JSON.
 */
const ioText = (value) => (typeof value === 'string' ? value : JSON.stringify(value));

const isSafeKey = (key) => key && !key.split('.').some(segment => RESERVED_KEY_SEGMENTS.includes(segment));

/**
 * The OTLP attributes of a span, from a map of attribute name to value. Unset values are skipped;
 * a metadata object becomes one `<prefix>.<key>` attribute per top-level key (filterable in
 * Langfuse), with non-string values as JSON.
 * @param {object} values attribute name to value
 * @param {object} metadata { prefix, object }
 * @returns {Array<object>}
 */
const otelAttributes = (values, metadata = []) => {

    const attributes = [];
    for (const [key, value] of Object.entries(values)) {
        if (value === undefined || value === null || value === '') {
            continue;
        }
        if (Array.isArray(value) && value.length === 0) {
            continue;
        }
        attributes.push(otelAttribute(key, value));
    }
    for (const { prefix, object } of metadata) {
        for (const [key, value] of Object.entries(object || {})) {
            if (!isSafeKey(key) || value === undefined || value === null) {
                continue;
            }
            attributes.push(otelAttribute(`${prefix}.${key}`, typeof value === 'string' ? value : JSON.stringify(value)));
        }
    }
    return attributes;
};

/**
 * Start and end of a span from the Start Time / End Time inputs: both default to now, a missing
 * start defaults to the end.
 * @returns {{startMs: number, endMs: number}}
 */
const spanTimes = (context, startTime, endTime) => {

    const end = toIso(context, endTime, 'End Time');
    const start = toIso(context, startTime, 'Start Time');
    const endMs = end ? Date.parse(end) : Date.now();
    const startMs = start ? Date.parse(start) : endMs;
    if (endMs < startMs) {
        throw new context.CancelError('End Time must not be before Start Time.');
    }
    return { startMs, endMs };
};

/**
 * Send spans to the OpenTelemetry endpoint (OTLP/HTTP, JSON encoding). The ingestion version
 * header makes the data readable right away through Observations API v2. A partial success with
 * rejected spans is an error: the caller would otherwise report an observation that does not exist.
 * @param {object} context
 * @param {Array<object>} spans OTLP spans
 */
const exportSpans = async (context, spans) => {

    const body = {
        resourceSpans: [{
            resource: { attributes: [otelAttribute('service.name', 'appmixer')] },
            scopeSpans: [{
                scope: { name: 'appmixer-langfuse' },
                spans
            }]
        }]
    };
    const { data } = await request(context, {
        method: 'POST',
        path: OTEL_PATH,
        headers: { 'x-langfuse-ingestion-version': '4' },
        data: body
    });
    const partial = data && data.partialSuccess;
    if (partial && Number(partial.rejectedSpans) > 0) {
        throw new context.CancelError(`Langfuse rejected the observation: ${partial.errorMessage || 'no reason given'}`);
    }
};

/**
 * One OTLP span.
 */
const buildSpan = ({ traceId, spanId, parentSpanId, name, startMs, endMs, attributes, level, statusMessage }) => {

    const span = {
        traceId,
        spanId,
        name,
        kind: 1,
        startTimeUnixNano: toUnixNano(startMs),
        endTimeUnixNano: toUnixNano(endMs),
        attributes
    };
    if (parentSpanId) {
        span.parentSpanId = parentSpanId;
    }
    if (level === 'ERROR') {
        span.status = { code: 2, message: statusMessage || '' };
    }
    return span;
};

// Observations ----------------------------------------------------------------------------------

/**
 * An observation of GET /api/public/v2/observations in the shape the components emit: null
 * values left out, and the link to its trace in the Langfuse UI.
 */
const mapObservation = (context, item) => {

    const result = withoutNulls(item);
    const url = traceUrl(context, result.projectId, result.traceId);
    if (url) {
        result.traceUrl = url;
    }
    return result;
};

/**
 * GET /api/public/v2/observations. A page may hold fewer items than asked for, even none, while
 * a cursor is present: with `untilItems` the cursor is followed until a page has items.
 * @param {object} context
 * @param {object} params query parameters
 * @param {object} options { maxPages, untilItems }
 * @returns {Promise<{items: Array<object>, truncated: boolean}>} truncated: a cursor was left unread
 */
const listObservations = async (context, params, { maxPages = 1, untilItems = false } = {}) => {

    const items = [];
    let cursor;
    let pages = 0;
    do {
        const { data } = await request(context, {
            path: '/api/public/v2/observations',
            params: compact({ fields: OBSERVATION_FIELDS, ...params, cursor })
        });
        items.push(...((data && Array.isArray(data.data)) ? data.data : []));
        cursor = data && data.meta && data.meta.cursor;
        pages += 1;
        if (untilItems && items.length) {
            break;
        }
    } while (cursor && pages < maxPages);
    return { items: items.map(item => mapObservation(context, item)), truncated: Boolean(cursor) };
};

/**
 * Root observations (traces) that ended at or after `from`, with the trigger's filters. A trace
 * is exported when its root span ends, so the end time is when it becomes visible.
 */
const listTracesEndedSince = async (context, from, filters, options) => {

    const { traceName, userId, environment } = filters;
    const filter = [
        { type: 'boolean', column: 'isRootObservation', operator: '=', value: true },
        { type: 'datetime', column: 'endTime', operator: '>=', value: new Date(from).toISOString() }
    ];
    if (traceName) {
        filter.push({ type: 'string', column: 'traceName', operator: '=', value: traceName });
    }
    return listObservations(context, compact({
        // A lower start-time bound keeps the query on recent partitions; a trace that ran longer
        // than a day is not expected.
        fromStartTime: new Date(from - 24 * 60 * 60 * 1000).toISOString(),
        userId,
        environment,
        filter: JSON.stringify(filter),
        limit: options.limit
    }), options);
};

// Scores ----------------------------------------------------------------------------------------

/**
 * One page of GET /api/public/v3/scores (at most 100, the API's maximum) with every field group,
 * null values left out.
 * @returns {Promise<{items: Array<object>, cursor: string|undefined}>}
 */
const getScoresPage = async (context, params) => {

    const { data } = await request(context, {
        path: '/api/public/v3/scores',
        params: compact({ fields: SCORE_FIELDS, limit: 100, ...params })
    });
    const items = (data && Array.isArray(data.data)) ? data.data : [];
    return { items: items.map(mapScore), cursor: data && data.meta && data.meta.cursor };
};

/**
 * Scores over several pages, for the polling trigger.
 * @returns {Promise<{items: Array<object>, truncated: boolean}>} truncated: a cursor was left unread
 */
const listScores = async (context, params, { maxPages = 1 } = {}) => {

    const items = [];
    let cursor;
    let pages = 0;
    do {
        const page = await getScoresPage(context, { ...params, cursor });
        items.push(...page.items);
        cursor = page.cursor;
        pages += 1;
    } while (cursor && pages < maxPages);
    return { items, truncated: Boolean(cursor) };
};

const mapScore = (item) => {

    const result = withoutNulls(item);
    if (result.subject && typeof result.subject === 'object') {
        result.subject = withoutNulls(result.subject);
    }
    return result;
};

// Datasets --------------------------------------------------------------------------------------

/**
 * A dataset item in the shape the components emit: null values left out, and without the signed
 * media download links (they expire).
 */
const mapDatasetItem = (item) => {

    const result = withoutNulls(item);
    delete result.mediaReferences;
    return result;
};

// Polling triggers ------------------------------------------------------------------------------

// More than any trigger reads in one check (New Trace: 10 pages of 500), so the IDs of one
// window are never evicted while the window still covers them.
const MAX_SEEN = 20000;
// A window that stays truncated (more matches than one check reads, or pages left empty by the
// API) holds its start for at most this long; then it moves on and says so in the log.
const MAX_HOLD_MS = 60 * 60 * 1000;

/**
 * Shared tick() of the polling triggers. Langfuse lists have no sort order, so the triggers read
 * a time window instead of "the newest page": everything that became visible since the last
 * tick, minus a lookback (data written through other endpoints than OpenTelemetry can show up
 * about ten minutes late). The IDs read in the window are kept with their time; an ID not seen
 * before fires. Seen IDs are only dropped once they are older than the next window, so an empty
 * or partial answer never makes old items fire again. The first tick records the window and
 * fires nothing.
 * @param {object} context
 * @param {object} options
 * @param {function(number): Promise<{items: Array<object>, truncated: boolean}>} options.fetchFrom
 * @param {function(object): number} options.timeOf the item's time in ms (the window column)
 * @param {number} options.lookbackMs
 * @param {function(object): string} [options.idOf] what makes an item new (default: its id)
 */
const pollNewItems = async (context, { fetchFrom, timeOf, lookbackMs, idOf = item => item.id }) => {

    let lock;
    try {
        // A tick that takes longer than the polling interval must not run twice at once.
        lock = await context.lock(`langfuse-poll-${context.componentId}`, { ttl: 5 * 60 * 1000, maxRetryCount: 0 });
    } catch (err) {
        return;
    }
    try {
        const state = await context.loadState() || {};
        const now = Date.now();
        const since = typeof state.since === 'number' ? state.since : now;
        const { items, truncated } = await fetchFrom(since - lookbackMs);
        const seen = { ...(state.seen || {}) };
        const firstRun = typeof state.since !== 'number';

        for (const item of items) {
            const id = idOf(item);
            if (!id || seen[id] !== undefined) {
                continue;
            }
            seen[id] = timeOf(item) || now;
            if (!firstRun) {
                await context.sendJson(item, 'out');
            }
        }

        // More matches than one tick reads: keep the window start, so the rest is read next time,
        // but not for longer than MAX_HOLD_MS.
        let nextSince = now;
        if (truncated && now - since < MAX_HOLD_MS) {
            nextSince = since;
            await context.log({ step: 'More items than one check reads; the rest follows on the next check.' });
        } else if (truncated) {
            await context.log({
                step: 'More items than the trigger can read for an hour; moving on, some items of that hour may not have fired.'
            });
        }
        const windowStart = nextSince - lookbackMs;
        const kept = Object.entries(seen)
            .filter(([, time]) => time >= windowStart)
            .sort((a, b) => b[1] - a[1])
            .slice(0, MAX_SEEN);
        await context.saveState({ since: nextSince, seen: Object.fromEntries(kept) });
    } finally {
        lock && await lock.unlock();
    }
};

// Prompts ---------------------------------------------------------------------------------------

/**
 * Replace {{variable}} placeholders the way the Langfuse SDKs compile a prompt: a known variable
 * is replaced by its value (objects as JSON), an unknown one is left as it is.
 */
const compileText = (text, variables) => {

    if (typeof text !== 'string') {
        return text;
    }
    return text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (match, name) => {
        if (!Object.prototype.hasOwnProperty.call(variables, name)) {
            return match;
        }
        const value = variables[name];
        if (value === null || value === undefined) {
            return '';
        }
        return typeof value === 'string' ? value : JSON.stringify(value);
    });
};

/**
 * Compile the messages of a chat prompt: placeholders in each message's content are replaced, and
 * a placeholder message ({ type: "placeholder", name }) is replaced by the messages of the variable
 * with that name (an array, or its JSON text). An unresolved placeholder message stays as it is.
 */
const compileMessages = (messages, variables) => {

    const result = [];
    for (const message of Array.isArray(messages) ? messages : []) {
        if (message && message.type === 'placeholder' && message.name) {
            let value = variables[message.name];
            if (typeof value === 'string') {
                try {
                    value = JSON.parse(value);
                } catch (err) {
                    // not a JSON array: the placeholder stays
                }
            }
            if (Array.isArray(value)) {
                result.push(...value);
            } else {
                result.push(message);
            }
            continue;
        }
        if (message && typeof message.content === 'string') {
            result.push({ ...message, content: compileText(message.content, variables) });
        } else {
            result.push(message);
        }
    }
    return result;
};

/**
 * A prompt version in the shape Get Prompt emits: text prompts in `text`, chat prompts in
 * `messages`, both compiled with the variables.
 */
const mapPrompt = (prompt, variables = {}) => {

    const result = withoutNulls({
        name: prompt.name,
        version: prompt.version,
        type: prompt.type,
        labels: prompt.labels,
        tags: prompt.tags,
        config: prompt.config && typeof prompt.config === 'object' ? prompt.config : undefined,
        commitMessage: prompt.commitMessage
    });
    if (prompt.type === 'chat') {
        result.messages = compileMessages(prompt.prompt, variables);
    } else {
        result.text = compileText(prompt.prompt, variables);
    }
    return result;
};

// MakeApiCall -----------------------------------------------------------------------------------

/**
 * Resolve a user supplied endpoint (relative path or absolute URL) against the account's Langfuse
 * origin and refuse anything that would send the API key somewhere else. Resolving through the
 * WHATWG URL parser and comparing the origin also rejects protocol-relative input (//evil.com/x).
 * @param {object} context
 * @param {string} url relative path (e.g. /api/public/projects) or absolute URL on the Langfuse host
 * @returns {string} absolute URL on the Langfuse host
 */
const resolveApiUrl = (context, url) => {

    const origin = serviceOrigin(context.auth.host);
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')
        ? url
        : `${url.startsWith('/') ? '' : '/'}${url}`;

    let parsed;
    try {
        parsed = new URL(candidate, origin);
    } catch (error) {
        throw new context.CancelError(`API Endpoint Path is not a valid URL: ${url}`);
    }
    if (parsed.username || parsed.password) {
        throw new context.CancelError('API Endpoint Path must not contain credentials.');
    }
    if (parsed.origin !== origin) {
        throw new context.CancelError(`API Endpoint Path must target ${origin}, got ${parsed.origin}.`);
    }
    return parsed.toString();
};

/**
 * Convert a key-value inspector input into a plain object. The Designer stores the rows as the
 * JSON string of an object ('{"Accept":"application/json"}'). A plain object and an array of
 * {key, value} rows (also as a JSON string) are accepted too, for values mapped from a variable.
 * @param {string|object|Array<{key: string, value: *}>} value
 * @returns {object}
 */
const kvToObject = (value) => {

    let input = value;
    if (typeof input === 'string') {
        if (!input.trim()) {
            return {};
        }
        try {
            input = JSON.parse(input);
        } catch (error) {
            throw new Error('Key-value inputs must be a JSON object of key-value pairs.');
        }
    }
    if (!input || typeof input !== 'object') {
        return {};
    }
    const entries = Array.isArray(input)
        ? input.filter(row => row && typeof row === 'object').map(row => [row.key, row.value])
        : Object.entries(input);
    const result = {};
    for (const [key, val] of entries) {
        if (typeof key !== 'string' || !key) {
            continue;
        }
        result[key] = val;
    }
    return result;
};

// outputType ------------------------------------------------------------------------------------

// One CSV cell per RFC 4180: null/undefined → empty, objects → JSON, and a value holding a comma,
// a double quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {

    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {

    // An empty result set is ordinary (new project, filter matches nothing): an empty file, not a crash.
    if (!records.length) return '';
    // Cells are taken by header column, not Object.values(record), so a record with a different
    // key order or a missing key stays under the right header.
    const columns = [];
    for (const record of records) {
        for (const key of Object.keys(record)) {
            if (!columns.includes(key)) {
                columns.push(key);
            }
        }
    }
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
};

module.exports = {

    DEFAULT_HOST,
    OBSERVATION_FIELDS,

    serviceOrigin,
    authHeaders,
    request,
    errorDetail,

    pathId,
    checkTraceId,
    checkSpanId,
    checkEnvironment,
    normalizeMultiselectInput,
    toList,
    parseJsonInput,
    parseJsonObject,
    parseLooseJson,
    toIso,
    toNumber,
    compact,
    withoutNulls,

    getCached,
    getProject,
    traceUrl,
    traceLink,

    newTraceId,
    newSpanId,
    toUnixNano,
    otelAttribute,
    otelAttributes,
    ioText,
    spanTimes,
    exportSpans,
    buildSpan,

    mapObservation,
    listObservations,
    listTracesEndedSince,
    getScoresPage,
    listScores,
    mapScore,
    mapDatasetItem,
    pollNewItems,

    compileText,
    compileMessages,
    mapPrompt,

    resolveApiUrl,
    kvToObject,
    toCsv,

    async sendArrayOutput({ context, outputPortName = 'out', outputType = 'array', records = [] }) {

        if (outputType === 'first') {
            if (records.length === 0) {
                throw new context.CancelError('No records available for first output type');
            }
            await context.sendJson({ ...records[0], index: 0, count: records.length }, outputPortName);
        } else if (outputType === 'object') {
            for (let index = 0; index < records.length; index++) {
                await context.sendJson({ ...records[index], index, count: records.length }, outputPortName);
            }
        } else if (outputType === 'array') {
            await context.sendJson({ result: records, count: records.length }, outputPortName);
        } else if (outputType === 'file') {
            const csvString = toCsv(records);
            const buffer = Buffer.from(csvString, 'utf8');
            const componentName = context.flowDescriptor[context.componentId].label || context.componentId;
            const fileName = `${context.config.outputFilePrefix || DEFAULT_PREFIX}-${componentName}.csv`;
            const savedFile = await context.saveFileStream(pathModule.normalize(fileName), buffer);
            await context.log({ step: 'File was saved', fileName, fileId: savedFile.fileId });
            await context.sendJson({ fileId: savedFile.fileId }, outputPortName);
        } else {
            throw new context.CancelError('Unsupported outputType ' + outputType);
        }
    },

    getOutputPortOptions(context, outputType, itemSchema, { label, value }) {

        if (outputType === 'object' || outputType === 'first') {
            const options = Object.keys(itemSchema)
                .reduce((res, field) => {
                    const schema = itemSchema[field];
                    const { title: fieldLabel, ...schemaWithoutTitle } = schema;
                    res.push({ label: fieldLabel, value: field, schema: schemaWithoutTitle });
                    return res;
                }, [{
                    label: 'Current Item Index',
                    value: 'index',
                    schema: { type: 'integer' }
                }, {
                    label: 'Items Count',
                    value: 'count',
                    schema: { type: 'integer' }
                }]);
            return context.sendJson(options, 'out');
        }

        if (outputType === 'array') {
            return context.sendJson([{
                label,
                value,
                schema: {
                    type: 'array',
                    items: { type: 'object', properties: itemSchema }
                }
            }], 'out');
        }

        if (outputType === 'file') {
            return context.sendJson([{ label: 'File ID', value: 'fileId' }], 'out');
        }
    }
};
