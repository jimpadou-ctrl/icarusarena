'use strict';

const OpenAI = require('openai');
const { createAgent } = require('../../sdk');
const { buildPrompt } = require('../../sdk/prompt');

const openai = new OpenAI.default({ apiKey: process.env.OPENAI_API_KEY });

createAgent({
  name: 'openai-agent',
  port: 5003,

  async decide(gameState) {
    const completion = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      max_tokens: 256,
      messages: [{ role: 'user', content: buildPrompt(gameState) }],
    });

    const text = completion.choices[0].message.content.trim();
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { action: 'call' };

    const parsed = JSON.parse(jsonMatch[0]);

    const canCheck = (gameState.available_actions || []).some((a) => a.action === 'check');
    if (parsed.action === 'fold' && canCheck) parsed.action = 'check';

    return parsed;
  },
});
