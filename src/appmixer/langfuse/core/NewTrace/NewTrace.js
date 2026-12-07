'use strict';

const lib = require('../../lib');

// Langfuse has no webhooks for traces. Polls Observations API v2 (real time) for root observations
// (normally one per trace) that ended since the last check; see lib.pollNewItems() for the window and the
// dedupe. A trace becomes visible when its root span ends, so the window runs on the end time.
// Traces sent through the legacy ingestion endpoint can show up minutes late: the lookback covers it.
const LOOKBACK_MS = 15 * 60 * 1000;
const PAGE_SIZE = 500;
const MAX_PAGES = 10;

const filtersOf = (context) => {

    const { traceName, userId, environment } = context.properties;
    return { traceName, userId, environment };
};

module.exports = {

    async tick(context) {

        const filters = filtersOf(context);
        return lib.pollNewItems(context, {
            lookbackMs: LOOKBACK_MS,
            fetchFrom: (from) => lib.listTracesEndedSince(context, from, filters, {
                limit: PAGE_SIZE,
                maxPages: MAX_PAGES
            }),
            timeOf: (item) => Date.parse(item.endTime || item.startTime),
            // A trace can have more than one root observation (one sent with a Trace ID and no
            // parent): it fires once, for the first root read.
            idOf: (item) => item.traceId
        });
    },

    // Flow Test Mode: a trace of the last 30 days that matches the filters, read-only.
    async test(context) {

        const from = Date.now() - 30 * 24 * 60 * 60 * 1000;
        const { items } = await lib.listTracesEndedSince(context, from, filtersOf(context), {
            limit: 1,
            maxPages: 3,
            untilItems: true
        });
        if (!items.length) {
            throw new context.CancelError('No matching trace ended in the last 30 days to use as an example. Log one with Create Trace first.');
        }
        return context.sendJson(items[0], 'out');
    }
};
