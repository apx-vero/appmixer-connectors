'use strict';

const lib = require('../../lib');

// Langfuse has no webhooks for scores. Polls GET /api/public/v3/scores for scores with a timestamp
// since the last check; see lib.pollNewItems() for the window and the dedupe. Scores are stored in
// the background and can become readable about ten minutes after their timestamp: the lookback
// covers it.
const LOOKBACK_MS = 15 * 60 * 1000;
const MAX_PAGES = 20;

const filtersOf = (context) => {

    const { name, source } = context.properties;
    return lib.compact({ name, source: source || undefined });
};

module.exports = {

    async tick(context) {

        const filters = filtersOf(context);
        return lib.pollNewItems(context, {
            lookbackMs: LOOKBACK_MS,
            fetchFrom: (from) => lib.listScores(context, { ...filters, fromTimestamp: new Date(from).toISOString() }, {
                maxPages: MAX_PAGES
            }),
            timeOf: (item) => Date.parse(item.timestamp)
        });
    },

    // Flow Test Mode: a score of the last 30 days that matches the filters, read-only.
    async test(context) {

        const { items } = await lib.getScoresPage(context, {
            ...filtersOf(context),
            fromTimestamp: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
            limit: 1
        });
        if (!items.length) {
            throw new context.CancelError('No matching score in the last 30 days to use as an example. Add one with Create Score first.');
        }
        return context.sendJson(items[0], 'out');
    }
};
