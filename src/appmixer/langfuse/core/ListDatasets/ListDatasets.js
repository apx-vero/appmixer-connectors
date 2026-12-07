'use strict';

const lib = require('../../lib');

// GET /api/public/v2/datasets?limit=100 - private source of the dataset pickers: one request.
// Picker calls (isSource) are cached and answer an empty list instead of an error.
const PATH = '/api/public/v2/datasets';
const PARAMS = { page: 1, limit: 100 };

module.exports = {

    async receive(context) {

        const { isSource } = context.properties;
        try {
            const data = isSource
                ? await lib.getCached(context, PATH, PARAMS)
                : (await lib.request(context, { path: PATH, params: PARAMS })).data;
            const items = (data && Array.isArray(data.data) ? data.data : [])
                .filter(dataset => dataset && dataset.name)
                .map(dataset => ({ id: dataset.id, name: dataset.name }));
            return context.sendJson({ result: items, count: items.length }, 'out');
        } catch (err) {
            if (isSource) {
                await context.log({ step: 'ListDatasets picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items.map(item => ({ label: item.name, value: item.name }));
    }
};
