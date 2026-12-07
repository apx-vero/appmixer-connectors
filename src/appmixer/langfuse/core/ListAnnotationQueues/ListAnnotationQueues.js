'use strict';

const lib = require('../../lib');

// GET /api/public/annotation-queues?limit=100 - private source of the queue picker: one request.
// Picker calls (isSource) are cached and answer an empty list instead of an error.
const PATH = '/api/public/annotation-queues';
const PARAMS = { page: 1, limit: 100 };

module.exports = {

    async receive(context) {

        const { isSource } = context.properties;
        try {
            const data = isSource
                ? await lib.getCached(context, PATH, PARAMS)
                : (await lib.request(context, { path: PATH, params: PARAMS })).data;
            const items = (data && Array.isArray(data.data) ? data.data : [])
                .filter(queue => queue && queue.id)
                .map(queue => ({ id: queue.id, name: queue.name }));
            return context.sendJson({ result: items, count: items.length }, 'out');
        } catch (err) {
            if (isSource) {
                await context.log({ step: 'ListAnnotationQueues picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items.map(item => ({ label: item.name || item.id, value: item.id }));
    }
};
