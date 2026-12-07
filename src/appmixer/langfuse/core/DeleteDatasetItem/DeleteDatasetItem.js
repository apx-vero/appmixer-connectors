'use strict';

const lib = require('../../lib');

// DELETE /api/public/dataset-items/{id}: the item and its experiment run items, irreversibly.
module.exports = {

    async receive(context) {

        const { itemId } = context.messages.in.content;

        if (!itemId) {
            throw new context.CancelError('Item ID is required!');
        }

        await lib.request(context, {
            method: 'DELETE',
            path: `/api/public/dataset-items/${lib.pathId(context, itemId, 'Item ID')}`
        });
        return context.sendJson({}, 'out');
    }
};
