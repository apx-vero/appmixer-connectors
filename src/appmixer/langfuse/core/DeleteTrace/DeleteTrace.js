'use strict';

const lib = require('../../lib');

// DELETE /api/public/traces/{traceId}. Langfuse deletes the trace, its observations and scores in
// the background.
module.exports = {

    async receive(context) {

        const { traceId } = context.messages.in.content;

        if (!traceId) {
            throw new context.CancelError('Trace ID is required!');
        }

        await lib.request(context, {
            method: 'DELETE',
            path: `/api/public/traces/${lib.pathId(context, traceId, 'Trace ID')}`
        });
        return context.sendJson({}, 'out');
    }
};
