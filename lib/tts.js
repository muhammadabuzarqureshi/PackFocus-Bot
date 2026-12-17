// Text to speech: paid services when their keys are set, then free voices.
const { execFile } = require('child_process');
const { env, REQUEST_TIMEOUT } = require('./util');

const NEURAL_VOICES = {
  en: 'en-US-AriaNeural',
  es: 'es-ES-ElviraNeural',
  fr: 'fr-FR-DeniseNeural',
  de: 'de-DE-AmalaNeural',
  it: 'it-IT-ElsaNeural',
  ur: 'ur-PK-UzmaNeural',
  hi: 'hi-IN-SwaraNeural',
  ar: 'ar-AE-FatimaNeural',
  zh: 'zh-CN-XiaoxiaoNeural'
};

// Humanize text for TTS — convert structured text to natural speech with pauses
function humanizeTTSText(text) {
  let t = text;
  
  // Convert dimensions: "4x4x4" → "4 by 4 by 4"
  t = t.replace(/(\d+(?:\.\d+)?)\s*[x×X]\s*(\d+(?:\.\d+)?)\s*[x×X]\s*(\d+(?:\.\d+)?)/g, '$1 by $2 by $3');
  t = t.replace(/(\d+(?:\.\d+)?)\s*[x×X]\s*(\d+(?:\.\d+)?)/g, '$1 by $2');

  // Convert prices: "£0.40" → "40 pence", "£1.20" → "1 pound 20"
  t = t.replace(/£0\.(\d{2})/g, (_, c) => `${parseInt(c)} pence`);
  t = t.replace(/£(\d+)\.(\d{2})/g, (_, p, c) => parseInt(c) > 0 ? `${p} pounds ${parseInt(c)}` : `${p} pounds`);
  t = t.replace(/£(\d+)/g, '$1 pounds');

  // Convert "/unit" → "per unit"
  t = t.replace(/\/unit/gi, ' per unit');

  // Convert dashes between numbers: "500-1000" → "500 to 1000"
  t = t.replace(/(\d+)\s*[-–]\s*(\d+)/g, '$1 to $2');

  // Remove colons after labels: "Material: Kraft" → "Material, Kraft"
  t = t.replace(/(\w)\s*:\s*/g, '$1, ');

  // Strip bullet points into natural flow
  t = t.replace(/^[\s]*[-•]\s*/gm, '. ');

  // Remove emoji
  t = t.replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '');

  // Clean double dots/spaces
  t = t.replace(/\.\s*\.\s*/g, '. ');
  t = t.replace(/\s{2,}/g, ' ');

  // Add micro-pauses after commas (natural breath points)
  t = t.replace(/,\s*/g, ', ... ');
  
  // Add slight pause after sentence-starting fillers
  t = t.replace(/^(Hmm|Ahh|Oh|Right|So|Well|Got it|Sure|Absolutely|Let me think)/i, '$1... ');
  
  // Add breathing pause after exclamation/question marks mid-text
  t = t.replace(/([!?])\s+/g, '$1 ... ');
  
  // Add natural pause before conjunctions (thinking pauses)
  t = t.replace(/\s+(but|and so|though|however)\s+/gi, ' ... $1 ');
  
  return t.trim();
}

// Microsoft's free neural voices through the edge-tts program (pip install edge-tts).
// That project keeps up with Microsoft's changes, so this file does not have to.
function edgeVoice(text, lang) {
  const voice = NEURAL_VOICES[lang] || NEURAL_VOICES.en;
  return new Promise((resolve, reject) => {
    execFile(env('EDGE_TTS_PATH', 'edge-tts'),
      [`--voice=${voice}`, '--rate=-5%', `--text=${humanizeTTSText(text)}`],
      { encoding: 'buffer', timeout: 20000, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
      (err, audio) => {
        if (err?.code === 'ENOENT') return reject(new Error('edge-tts is not installed'));
        if (err) return reject(new Error('edge-tts stopped with an error'));
        resolve(audio);
      });
  });
}

async function postForAudio(url, headers, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT)
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function googleVoice(text, lang) {
  const url = `https://translate.google.com/translate_tts?ie=UTF-8&tl=${lang}&client=tw-ob&q=${encodeURIComponent(text)}`;
  const response = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function speak(text, lang) {
  const services = [
    env('SMALLEST_API_KEY') && ['Smallest.ai', () => postForAudio('https://api.smallest.ai/waves/v1/tts',
      { Authorization: `Bearer ${env('SMALLEST_API_KEY')}` },
      { text, voice_id: env('SMALLEST_VOICE_ID', 'meher'), model: 'lightning_v3.1_pro', sample_rate: 24000, output_format: 'mp3' })],
    env('ELEVENLABS_API_KEY') && ['ElevenLabs', () => postForAudio(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(env('ELEVENLABS_VOICE_ID', 'EXAVITQu4vr4xnSDxMaL'))}`,
      { 'xi-api-key': env('ELEVENLABS_API_KEY') },
      { text, model_id: env('ELEVENLABS_MODEL', 'eleven_multilingual_v2'), voice_settings: { stability: 0.5, similarity_boost: 0.75 } })],
    env('OPENAI_API_KEY') && ['OpenAI', () => postForAudio('https://api.openai.com/v1/audio/speech',
      { Authorization: `Bearer ${env('OPENAI_API_KEY')}` },
      { model: env('OPENAI_TTS_MODEL', 'tts-1'), input: text, voice: env('OPENAI_VOICE', 'nova') })],
    ['Edge', () => edgeVoice(text, lang)],
    ['Google Translate', () => googleVoice(text, lang)]
  ].filter(Boolean);

  for (const [name, run] of services) {
    try {
      const audio = await run();
      if (audio.length > 0) return audio;
    } catch (err) {
      console.warn(`${name} voice failed: ${err.message}`);
    }
  }
  return null;
}

module.exports = { speak };
