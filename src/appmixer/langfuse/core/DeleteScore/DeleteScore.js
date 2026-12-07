'use strict';

const lib = require('../../lib');

// DELETE /api/public/scores/{scoreId}
module.exports = {

    async receive(context) {

        const { scoreId } = context.messages.in.content;

        if (!scoreId) {
            throw new context.CancelError('Score ID is required!');
        }

        await lib.request(context, {
            method: 'DELETE',
            path: `/api/public/scores/${lib.pathId(context, scoreId, 'Score ID')}`
        });
        return context.sendJson({}, 'out');
    }
};
