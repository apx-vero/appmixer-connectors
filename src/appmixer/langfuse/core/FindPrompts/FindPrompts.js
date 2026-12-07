'use strict';

const lib = require('../../lib');

// GET /api/public/v3/prompts, one page of 100 (the API's maximum): each prompt with its latest and
// production version.

// The output contract of one prompt.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['name', 'type', 'tags', 'latestVersion', 'latestVersionCreatedAt'],
    properties: {
        name: { type: 'string', title: 'Name', example: 'support-answer' },
        type: { type: 'string', title: 'Type', example: 'text' },
        tags: { type: 'array', title: 'Tags', example: ['support'], items: { type: 'string' } },
        latestVersion: { type: 'integer', title: 'Latest Version', example: 3 },
        latestVersionCreatedAt: {
            type: 'string',
            format: 'date-time',
            title: 'Latest Version Created At',
            example: '2026-12-05T14:02:11.000Z'
        },
        productionVersion: { type: 'integer', title: 'Production Version', example: 2 },
        productionVersionCreatedAt: {
            type: 'string',
            format: 'date-time',
            title: 'Production Version Created At',
            example: '2026-11-28T08:30:00.000Z'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { name, label, tag, fromUpdatedAt, toUpdatedAt, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Prompts',
                value: 'result'
            });
        }

        const { data } = await lib.request(context, {
            path: '/api/public/v3/prompts',
            params: lib.compact({
                name,
                label,
                tag,
                fromUpdatedAt: lib.toIso(context, fromUpdatedAt, 'Updated After'),
                toUpdatedAt: lib.toIso(context, toUpdatedAt, 'Updated Before'),
                limit: 100
            })
        });
        const prompts = (data && Array.isArray(data.data) ? data.data : []).map(lib.withoutNulls);

        if (prompts.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: prompts });
    }
};
