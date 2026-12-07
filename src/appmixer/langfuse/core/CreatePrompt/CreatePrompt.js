'use strict';

const lib = require('../../lib');

// POST /api/public/v2/prompts: creates the prompt, or a new version of the prompt with this name.
// A chat prompt is a list of { role, content } messages (or { type: "placeholder", name }).
const toChatMessages = (context, prompt) => {

    const messages = lib.parseJsonInput(context, prompt, 'Prompt');
    const valid = Array.isArray(messages) && messages.length > 0 && messages.every(message => message
        && typeof message === 'object'
        && ((typeof message.role === 'string' && typeof message.content === 'string')
            || (message.type === 'placeholder' && typeof message.name === 'string')));
    if (!valid) {
        throw new context.CancelError(
            'Prompt of a chat prompt must be a JSON list of messages, e.g. [{"role": "system", "content": "You are a support agent."}].'
        );
    }
    return messages;
};

module.exports = {

    async receive(context) {

        const { name, type, prompt, labels, tags, config, commitMessage } = context.messages.in.content;

        if (!name) {
            throw new context.CancelError('Prompt Name is required!');
        }
        if (prompt === undefined || prompt === null || prompt === '') {
            throw new context.CancelError('Prompt is required!');
        }

        const promptType = type || 'text';
        const body = lib.compact({
            name: String(name).trim(),
            type: promptType,
            prompt: promptType === 'chat' ? toChatMessages(context, prompt) : String(prompt),
            labels: lib.toList(labels),
            tags: lib.toList(tags),
            config: lib.parseJsonObject(context, config, 'Config'),
            commitMessage
        });

        const { data } = await lib.request(context, { method: 'POST', path: '/api/public/v2/prompts', data: body });
        return context.sendJson(lib.mapPrompt(data), 'out');
    }
};
