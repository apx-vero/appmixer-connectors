'use strict';

const lib = require('../../lib');

// POST /api/public/v2/datasets
module.exports = {

    async receive(context) {

        const { name, description, metadata } = context.messages.in.content;

        if (!name) {
            throw new context.CancelError('Name is required!');
        }

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/api/public/v2/datasets',
            data: lib.compact({
                name: String(name).trim(),
                description,
                metadata: lib.parseJsonObject(context, metadata, 'Metadata')
            })
        });
        // The validation schemas of the dataset are not set by this component: left out of the output.
        const dataset = lib.withoutNulls(data);
        delete dataset.inputSchema;
        delete dataset.expectedOutputSchema;
        return context.sendJson(dataset, 'out');
    }
};
