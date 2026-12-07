'use strict';

const lib = require('../../lib');

// POST /api/public/dataset-items. Items are upserted on their ID: an existing Item ID updates the
// item. Input, expected output and metadata take any JSON; text that is not JSON stays text.
module.exports = {

    async receive(context) {

        const {
            datasetName, input, expectedOutput, metadata, sourceTraceId, sourceObservationId, status, itemId
        } = context.messages.in.content;

        if (!datasetName) {
            throw new context.CancelError('Dataset is required!');
        }
        if (sourceObservationId && !sourceTraceId) {
            throw new context.CancelError('Source Observation ID requires Source Trace ID.');
        }

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/api/public/dataset-items',
            data: lib.compact({
                datasetName: String(datasetName).trim(),
                input: lib.parseLooseJson(input),
                expectedOutput: lib.parseLooseJson(expectedOutput),
                metadata: lib.parseLooseJson(metadata),
                sourceTraceId,
                sourceObservationId,
                status: status || undefined,
                id: itemId ? String(itemId).trim() : undefined
            })
        });
        return context.sendJson(lib.mapDatasetItem(data), 'out');
    }
};
