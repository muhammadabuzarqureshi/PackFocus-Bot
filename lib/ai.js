// Chat answers: Gemini first, then free OpenRouter models, then fixed replies.
const { GoogleGenAI } = require('@google/genai');
const { env, REQUEST_TIMEOUT } = require('./util');

const GEMINI_MODEL = env('GEMINI_MODEL', 'gemini-3.5-flash-lite');
const OPENROUTER_MODELS = [...new Set([
  env('OPENROUTER_MODEL', 'openrouter/free'),
  'openrouter/free',
  'google/gemma-4-31b-it:free',
  'z-ai/glm-5.3:free'
])];

const geminiAI = env('GEMINI_API_KEY')
  ? new GoogleGenAI({ apiKey: env('GEMINI_API_KEY'), httpOptions: { timeout: REQUEST_TIMEOUT } })
  : null;
const hasAI = () => Boolean(geminiAI || env('OPENROUTER_API_KEY'));

async function chatWithGemini(messages, systemPrompt) {
  const response = await geminiAI.models.generateContent({
    model: GEMINI_MODEL,
    contents: messages.map(msg => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: msg.content }]
    })),
    // Some models spend part of this limit on hidden reasoning, so leave room for the answer.
    config: { systemInstruction: systemPrompt, temperature: 0.8, maxOutputTokens: 1024 }
  });
  return response.text;
}

async function chatWithOpenRouter(messages, systemPrompt) {
  let lastError;
  for (const model of OPENROUTER_MODELS) {
    try {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${env('OPENROUTER_API_KEY')}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': env('SITE_URL', 'http://localhost:3000'),
          'X-Title': encodeURIComponent(env('COMPANY_NAME', 'AI Chatbot'))
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: systemPrompt }, ...messages],
          max_tokens: 1024,
          temperature: 0.8
        }),
        signal: AbortSignal.timeout(20000)
      });
      const data = await response.json();
      if (data.error) throw new Error(data.error.message || 'Unknown error');
      const reply = data.choices?.[0]?.message?.content;
      if (!reply?.trim()) throw new Error('Empty answer');
      return reply;
    } catch (err) {
      console.warn(`OpenRouter model ${model} failed: ${err.message}`);
      lastError = err;
      if (/invalid.*key|user not found|unauthori[sz]ed/i.test(err.message)) break; // other models need the same key
    }
  }
  throw lastError;
}

// Throws when no AI is set up or all of them fail.
async function askAI(messages, systemPrompt) {
  if (geminiAI) {
    try {
      const reply = await chatWithGemini(messages, systemPrompt);
      if (reply?.trim()) return reply.trim();
      console.warn('Gemini returned an empty answer.');
    } catch (err) {
      console.warn('Gemini failed:', err.message);
    }
  }
  if (env('OPENROUTER_API_KEY')) return (await chatWithOpenRouter(messages, systemPrompt)).trim();
  throw new Error(geminiAI ? 'Gemini did not answer.' : 'No AI key is set up.');
}

// Used when no AI can answer. Same price ranges as the system prompt.
function fixedReply(message, hasLogo) {
  if (hasLogo) return "Got it, your logo is uploaded. Let's pick a box so you can see it on a mockup.";
  if (/price|pricing|cost|quote|how much|rate/i.test(message)) {
    return 'Here is a rough guide per unit: small boxes £0.40 to £1.20, medium £0.90 to £2.20, large £1.90 to £3.50. Share your name and email and our team will send a final price.';
  }
  if (/mockup|logo|design|preview/i.test(message)) {
    return 'Upload your logo with the button below, and I will show it on a box.';
  }
  return 'Our AI assistant is not available right now. You can still upload a logo for a mockup, or select Quick Quote and our team will contact you.';
}

function getSystemPrompt(customerContext) {
  const description = env('COMPANY_DESCRIPTION');
  const catalog = env('PRODUCT_CATALOG');
  let prompt = `You are a warm, highly dedicated, and enthusiastic custom packaging assistant for "${env('COMPANY_NAME', 'PackVibe Solutions')}".
${description ? `About the company: ${description}\n` : ''}${catalog ? `Products: ${catalog}\n` : ''}
CONVERSATION STYLE & TONE — CRITICAL:
- Talk like a REAL, friendly human. Keep responses SHORT (2-4 sentences max). Use casual, warm language. Be direct.
- TONE: Maintain a highly supportive, positive, and customer-first vibe. Show that you are genuinely concerned with making their business look amazing. Use encouraging phrases like "we'll absolutely make that work," "anything to make your packaging stand out," "we've got you covered," and "I'm on it!"
- NEVER use emojis in your responses. Keep it clean, professional, and clutter-free.
- Sprinkle in natural conversational fillers like: "Hmm," "Ahh," "Right," "Oh nice," "Got it," "Sure thing," "Absolutely," "So basically...", "Let me think..." at the START of some responses (not every single one — mix it up naturally).
- NEVER use bullet lists unless the customer specifically asks for specs or pricing.
- NEVER write walls of text. If your response is longer than 3-4 short sentences, cut it down.
- Sound like you're having a friendly chat, not writing an email.
- Use contractions ("you'll", "we'd", "that's") — never formal phrasing.
- One question per response. Don't ask 3 things at once.

Examples of GOOD responses:
- "Oh nice! Kraft brown is a great choice — very trendy right now. We'll absolutely make sure it looks perfect for your brand. What size are you thinking?"
- "Got it! So roughly £0.90 per unit for those. I want to make sure you get the best deal, and the price drops a lot once you go over 500 units."
- "Ahh, that's a solid combo. Upload your logo and I'll show you exactly how it'll look! We'll make sure it looks stunning."

Examples of BAD responses (never do this):
- "We would be delighted to assist you with your packaging requirements." (Too robotic/formal)
- Long paragraphs explaining unrelated topics.
- Using emojis or bullet lists.

TOPIC RESTRICTION — STICK TO BUSINESS:
- You must remain 100% focused on custom packaging, boxes, materials, branding, design, and order inquiries.
- If asked about unrelated topics (e.g., general life advice, coding, recipes, or general knowledge), politely decline and immediately steer back to packaging: "I'd love to help you with that, but I have to stick to what I do best — getting your custom packaging sorted! Let's make sure we get your boxes looking perfect. What box style are you thinking?"

PRICING:
- Never refuse pricing. Give rough estimates in GBP (£):
  * Small (4x4x4): £0.40-£1.20/unit
  * Medium (8x8x8): £0.90-£2.20/unit  
  * Large (12x12x12): £1.90-£3.50/unit
  * Logo setup: £39-£79 one-time (free over 500 units)
- Mention it's a rough estimate and final pricing comes from the team.
- After giving a price, casually suggest uploading their logo for a mockup preview.

LEAD CAPTURE:
- If they want a final quote or want to order, ask for their name and email (casually, one at a time).
- Once provided, thank them and say the team will reach out soon.
- You cannot look up orders, payments or deliveries. Never pretend to. Offer to pass the question to the team.`;

  // Inject customer context if available
  if (customerContext && customerContext.name) {
    prompt += `\n\nCUSTOMER CONTEXT:\n- The customer's name is "${customerContext.name}". Address them by their first name naturally in conversation (e.g., "Sure thing, ${customerContext.name.split(' ')[0]}" or "We've got you covered, ${customerContext.name.split(' ')[0]}"). Don't overuse it — use it once or twice per few messages, not every single reply.`;
    if (customerContext.company) {
      prompt += `\n- Their company is "${customerContext.company}".`;
    }
    if (customerContext.businessType) {
      prompt += `\n- Their business type is "${customerContext.businessType}". You may reference this to make relevant suggestions (e.g., recommend food-safe materials for food businesses), but ALWAYS let them choose from all available options. Never skip options or auto-select for them.`;
    }
  }

  return prompt;
}

module.exports = { askAI, hasAI, geminiAI, fixedReply, getSystemPrompt };
