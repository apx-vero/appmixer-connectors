'use strict';

const lib = require('../../lib');

// GET /api/public/v2/observations (the real-time read path), every field group.
// The API pages up to 1000 observations, but each one carries its full input and output: 100 keep
// the answer under the flow message size. A page may come back empty while a cursor is present,
// so the cursor is followed (at most 3 requests) until a page has items.
const PAGE_SIZE = 100;
const MAX_REQUESTS = 3;

// The output contract of one observation (the same schema as the trigger New Trace).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'traceId', 'type', 'startTime', 'projectId'],
    properties: {
        id: { type: 'string', title: 'Observation ID', example: 'b7c9e2d4a1f03856' },
        traceId: { type: 'string', title: 'Trace ID', example: '4bf92f3577b34da6a3ce929d0e0e4736' },
        traceUrl: {
            type: 'string',
            title: 'Trace URL',
            example: 'https://cloud.langfuse.com/project/cmb2x8k1q0001ad07lq3r9z1u/traces/4bf92f3577b34da6a3ce929d0e0e4736'
        },
        type: { type: 'string', title: 'Type', example: 'GENERATION' },
        name: { type: 'string', title: 'Name', example: 'support-answer' },
        startTime: { type: 'string', format: 'date-time', title: 'Start Time', example: '2026-12-07T09:15:02.120Z' },
        endTime: { type: 'string', format: 'date-time', title: 'End Time', example: '2026-12-07T09:15:04.870Z' },
        completionStartTime: {
            type: 'string',
            format: 'date-time',
            title: 'Completion Start Time',
            example: '2026-12-07T09:15:02.610Z'
        },
        projectId: { type: 'string', title: 'Project ID', example: 'cmb2x8k1q0001ad07lq3r9z1u' },
        parentObservationId: { type: 'string', title: 'Parent Observation ID', example: '3e5a7c9b1d2f4a60' },
        isRootObservation: { type: 'boolean', title: 'Is Root Observation', example: false },
        traceName: { type: 'string', title: 'Trace Name', example: 'support-ticket' },
        level: { type: 'string', title: 'Level', example: 'DEFAULT' },
        statusMessage: { type: 'string', title: 'Status Message', example: 'Rate limit retried once' },
        version: { type: 'string', title: 'Version', example: 'v2.3.0' },
        environment: { type: 'string', title: 'Environment', example: 'production' },
        release: { type: 'string', title: 'Release', example: '2026.12.1' },
        userId: { type: 'string', title: 'User ID', example: 'user-4821' },
        sessionId: { type: 'string', title: 'Session ID', example: 'session-7f3a' },
        tags: { type: 'array', title: 'Tags', example: ['support', 'email'], items: { type: 'string' } },
        bookmarked: { type: 'boolean', title: 'Bookmarked', example: false },
        public: { type: 'boolean', title: 'Public', example: false },
        input: {
            type: 'string',
            title: 'Input',
            example: '{"messages":[{"role":"user","content":"Where is my order?"}]}'
        },
        output: {
            type: 'string',
            title: 'Output',
            example: '{"role":"assistant","content":"Your order ships tomorrow."}'
        },
        metadata: { type: 'object', title: 'Metadata', example: { ticketId: 'T-1042' } },
        model: { type: 'string', title: 'Model', example: 'gpt-4o-mini' },
        modelId: { type: 'string', title: 'Model ID', example: 'cm3n5x0ul000008l85w2xd1qa' },
        internalModelId: { type: 'string', title: 'Internal Model ID', example: 'cm3n5x0ul000008l85w2xd1qa' },
        modelParameters: { type: 'object', title: 'Model Parameters', example: { temperature: 0.2 } },
        usageDetails: { type: 'object', title: 'Usage Details', example: { input: 412, output: 58, total: 470 } },
        costDetails: {
            type: 'object',
            title: 'Cost Details',
            example: { input: 0.0000618, output: 0.0000348, total: 0.0000966 }
        },
        totalCost: { type: 'number', title: 'Total Cost', example: 0.0000966 },
        inputPrice: { type: 'string', title: 'Input Price', example: '0.00000015' },
        outputPrice: { type: 'string', title: 'Output Price', example: '0.0000006' },
        totalPrice: { type: 'string', title: 'Total Price', example: '0.00000075' },
        usagePricingTierName: { type: 'string', title: 'Usage Pricing Tier Name', example: 'Standard' },
        promptId: { type: 'string', title: 'Prompt ID', example: 'cm4p8a2b30001qz07c9d1e2f3' },
        promptName: { type: 'string', title: 'Prompt Name', example: 'support-answer' },
        promptVersion: { type: 'integer', title: 'Prompt Version', example: 3 },
        latency: { type: 'number', title: 'Latency', example: 2.75 },
        timeToFirstToken: { type: 'number', title: 'Time To First Token', example: 0.49 },
        createdAt: { type: 'string', format: 'date-time', title: 'Created At', example: '2026-12-07T09:15:05.010Z' },
        updatedAt: { type: 'string', format: 'date-time', title: 'Updated At', example: '2026-12-07T09:15:05.010Z' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            traceId, rootOnly, name, type, level, userId, sessionId, environment, fromStartTime, toStartTime, outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Observations',
                value: 'result'
            });
        }

        const params = lib.compact({
            traceId: traceId ? String(traceId).trim() : undefined,
            name,
            type: type ? String(type).toUpperCase() : undefined,
            level: level || undefined,
            userId,
            sessionId,
            environment,
            fromStartTime: lib.toIso(context, fromStartTime, 'Started After'),
            toStartTime: lib.toIso(context, toStartTime, 'Started Before'),
            isRootObservation: rootOnly ? true : undefined,
            limit: PAGE_SIZE
        });

        const { items } = await lib.listObservations(context, params, { maxPages: MAX_REQUESTS, untilItems: true });

        if (items.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: items });
    }
};
