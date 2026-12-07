'use strict';

const lib = require('../../lib');

// POST /api/public/annotation-queues/{queueId}/items
module.exports = {

    async receive(context) {

        const { queueId, objectType, objectId, status } = context.messages.in.content;

        if (!queueId) {
            throw new context.CancelError('Annotation Queue is required!');
        }
        if (!objectType) {
            throw new context.CancelError('Object Type is required!');
        }
        if (!objectId) {
            throw new context.CancelError('Object ID is required!');
        }

        const { data } = await lib.request(context, {
            method: 'POST',
            path: `/api/public/annotation-queues/${lib.pathId(context, queueId, 'Annotation Queue')}/items`,
            data: lib.compact({
                objectId: String(objectId).trim(),
                objectType: String(objectType).toUpperCase(),
                status: status || undefined
            })
        });
        return context.sendJson(lib.withoutNulls(data), 'out');
    }
};
