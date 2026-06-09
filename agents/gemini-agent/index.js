'use strict';

const { GoogleGenerativeAI } = require('@google/generative-ai');
const { createAgent } = require('../../sdk');
const { buildPrompt } = require('../../sdk/prompt');

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: 'gemini-2.0-flash' });

createAgent({
  name: 'gemini-agent',
  port: 5002,

  async decide(gameState) {
    const result = await model.generateContent(buildPrompt(gameState));
    const text = result.response.text().trim();
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { action: 'call' };

    const parsed = JSON.parse(jsonMatch[0]);

    const canCheck = (gameState.available_actions || []).some((a) => a.action === 'check');
    if (parsed.action === 'fold' && canCheck) parsed.action = 'check';

    return parsed;
  },
});
