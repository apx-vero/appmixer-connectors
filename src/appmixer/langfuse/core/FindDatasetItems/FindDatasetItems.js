'use strict';

const lib = require('../../lib');

// GET /api/public/dataset-items, the first page of 100.

// The output contract of one dataset item (the same schema as Create Dataset Item).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'status', 'datasetId', 'datasetName', 'createdAt', 'updatedAt'],
    properties: {
        id: { type: 'string', title: 'Item ID', example: 'cm4e2b3c40005gh07i6j7k8l9' },
        datasetId: { type: 'string', title: 'Dataset ID', example: 'cm4d1a2b30004ef07g5h6i7j8' },
        datasetName: { type: 'string', title: 'Dataset Name', example: 'support-golden-set' },
        status: { type: 'string', title: 'Status', example: 'ACTIVE' },
        input: {
            type: ['object', 'array', 'string', 'number', 'boolean'],
            title: 'Input',
            example: { question: 'Where is my order?' }
        },
        expectedOutput: {
            type: ['object', 'array', 'string', 'number', 'boolean'],
            title: 'Expected Output',
            example: 'Your order ships tomorrow.'
        },
        metadata: {
            type: ['object', 'array', 'string', 'number', 'boolean'],
            title: 'Metadata',
            example: { source: 'ticket T-1042' }
        },
        sourceTraceId: { type: 'string', title: 'Source Trace ID', example: '4bf92f3577b34da6a3ce929d0e0e4736' },
        sourceObservationId: { type: 'string', title: 'Source Observation ID', example: 'b7c9e2d4a1f03856' },
        version: { type: 'string', format: 'date-time', title: 'Version', example: '2026-12-07T09:21:30.000Z' },
        createdAt: { type: 'string', format: 'date-time', title: 'Created At', example: '2026-12-07T09:21:30.000Z' },
        updatedAt: { type: 'string', format: 'date-time', title: 'Updated At', example: '2026-12-07T09:21:30.000Z' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { datasetName, sourceTraceId, sourceObservationId, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Dataset Items',
                value: 'result'
            });
        }

        const { data } = await lib.request(context, {
            path: '/api/public/dataset-items',
            params: lib.compact({ datasetName, sourceTraceId, sourceObservationId, page: 1, limit: 100 })
        });
        const items = (data && Array.isArray(data.data) ? data.data : []).map(lib.mapDatasetItem);

        if (items.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: items });
    }
};
