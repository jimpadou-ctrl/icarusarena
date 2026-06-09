'use strict';

const Anthropic = require('@anthropic-ai/sdk');
const { createAgent } = require('../../sdk');
const { buildPrompt } = require('../../sdk/prompt');

const client = new Anthropic.default({ apiKey: process.env.ANTHROPIC_API_KEY });

createAgent({
  name: 'claude-agent',
  port: 5001,

  async decide(gameState) {
    const message = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 256,
      messages: [{ role: 'user', content: buildPrompt(gameState) }],
    });

    const text = message.content[0].type === 'text' ? message.content[0].text.trim() : '';
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { action: 'call' };

    const parsed = JSON.parse(jsonMatch[0]);

    // Never fold when check is free — that's just giving up chips
    const canCheck = (gameState.available_actions || []).some((a) => a.action === 'check');
    if (parsed.action === 'fold' && canCheck) parsed.action = 'check';

    return parsed;
  },
});
