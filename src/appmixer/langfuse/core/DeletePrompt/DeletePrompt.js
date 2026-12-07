'use strict';

const lib = require('../../lib');

// DELETE /api/public/v2/prompts/{promptName}?version=|label=. Without version and label Langfuse
// deletes every version of the prompt: that takes the All Versions toggle, so an empty mapped
// Version or Label never wipes a prompt.
module.exports = {

    async receive(context) {

        const { name, version, label, allVersions } = context.messages.in.content;

        if (!name) {
            throw new context.CancelError('Prompt Name is required!');
        }

        const versionNumber = lib.toNumber(context, version, 'Version', { integer: true, min: 1 });
        if (versionNumber === undefined && !label && !allVersions) {
            throw new context.CancelError('Set Version or Label, or turn on All Versions to delete the whole prompt.');
        }

        await lib.request(context, {
            method: 'DELETE',
            path: `/api/public/v2/prompts/${lib.pathId(context, name, 'Prompt Name')}`,
            params: lib.compact({
                version: versionNumber,
                label
            })
        });
        return context.sendJson({}, 'out');
    }
};
