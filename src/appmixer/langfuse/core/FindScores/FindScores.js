'use strict';

const lib = require('../../lib');

// GET /api/public/v3/scores, one page of 100 (the API's maximum), with the details, subject and
// annotation field groups.

// The output contract of one score (the same schema as the trigger New Score).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'projectId', 'name', 'value', 'dataType', 'source', 'timestamp', 'createdAt', 'updatedAt'],
    properties: {
        id: { type: 'string', title: 'Score ID', example: '1f0d7c2e-6b5a-4f3e-9d8c-7b6a5f4e3d2c' },
        name: { type: 'string', title: 'Name', example: 'helpfulness' },
        value: { type: ['number', 'boolean', 'string'], title: 'Value', example: 0.9 },
        dataType: { type: 'string', title: 'Data Type', example: 'NUMERIC' },
        source: { type: 'string', title: 'Source', example: 'API' },
        subject: {
            type: 'object',
            title: 'Subject',
            required: ['kind', 'id'],
            properties: {
                kind: { type: 'string', title: 'Subject.Kind', example: 'trace' },
                id: { type: 'string', title: 'Subject.ID', example: '4bf92f3577b34da6a3ce929d0e0e4736' },
                traceId: { type: 'string', title: 'Subject.Trace ID', example: '4bf92f3577b34da6a3ce929d0e0e4736' }
            }
        },
        comment: { type: 'string', title: 'Comment', example: 'Resolved the question in one answer.' },
        configId: { type: 'string', title: 'Config ID', example: 'cm4q1r2s30002ab07t4u5v6w7' },
        metadata: { type: 'object', title: 'Metadata', example: { reviewer: 'qa-bot' } },
        authorUserId: { type: 'string', title: 'Author User ID', example: 'cm1u2v3w40000xy07z8a9b0c1' },
        queueId: { type: 'string', title: 'Queue ID', example: 'cm4x5y6z70003cd07e8f9g0h1' },
        environment: { type: 'string', title: 'Environment', example: 'production' },
        projectId: { type: 'string', title: 'Project ID', example: 'cmb2x8k1q0001ad07lq3r9z1u' },
        timestamp: { type: 'string', format: 'date-time', title: 'Timestamp', example: '2026-12-07T09:16:10.000Z' },
        createdAt: { type: 'string', format: 'date-time', title: 'Created At', example: '2026-12-07T09:16:10.412Z' },
        updatedAt: { type: 'string', format: 'date-time', title: 'Updated At', example: '2026-12-07T09:16:10.412Z' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            name, traceId, observationId, sessionId, source, dataType, configId, fromTimestamp, toTimestamp, outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Scores',
                value: 'result'
            });
        }

        if (observationId && !traceId) {
            throw new context.CancelError('Observation ID requires Trace ID.');
        }
        if (sessionId && traceId) {
            throw new context.CancelError('Use Trace ID or Session ID, not both.');
        }

        const { items } = await lib.getScoresPage(context, lib.compact({
            name,
            traceId: traceId ? String(traceId).trim() : undefined,
            observationId: observationId ? String(observationId).trim() : undefined,
            sessionId,
            source: source || undefined,
            dataType: dataType || undefined,
            configId,
            fromTimestamp: lib.toIso(context, fromTimestamp, 'From'),
            toTimestamp: lib.toIso(context, toTimestamp, 'To')
        }));

        if (items.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: items });
    }
};
