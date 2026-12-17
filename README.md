<div align="center">

![PackFocus Bot banner](assets/banner.png)

# PackFocus-Bot

An embeddable AI chat widget for packaging companies, with logo mockups, lead capture and voice replies.

[![Tests](https://github.com/muhammadabuzarqureshi/PackFocus-Bot/actions/workflows/test.yml/badge.svg)](https://github.com/muhammadabuzarqureshi/PackFocus-Bot/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

</div>

## What it does

- **Chat about packaging:** answers questions on boxes, materials, sizes and rough prices. The AI is told to stay on this topic. This is an instruction, not a hard filter, so an unusual message may still get an off-topic answer.
- **Logo mockups:** visitors upload a logo, choose a box in four steps, and see a preview. Gemini makes a realistic image. Without a Gemini key, the server draws a simple one.
- **Lead capture:** contact details are saved on the server and can be emailed to your team with the chat history.
- **Voice:** replies can be read aloud, and visitors can speak instead of typing (in browsers that support it).
- **Fallbacks:** Gemini, then free OpenRouter models, then fixed replies, so the widget always answers.

## Quick start

You need [Node.js](https://nodejs.org/) 20.9 or newer.

```bash
git clone https://github.com/muhammadabuzarqureshi/PackFocus-Bot.git
cd PackFocus-Bot
npm install
cp .env.example .env
npm start
```

Open <http://localhost:3000> for the demo page. It works without any keys, with fixed replies and drawn mockups. Add a key from [Google AI Studio](https://aistudio.google.com/) or [OpenRouter](https://openrouter.ai/) to `.env` for real AI answers.

For better free voices, run `pip install edge-tts`. Without it, the server uses Google Translate's voice.

## Add it to your website

1. Run the server on a public HTTPS address, with `HOST=0.0.0.0`.
2. List your website in `.env`, for example `ALLOWED_ORIGINS=https://www.your-site.com`.
3. Add this line before `</body>` on your website:

```html
<script src="https://YOUR_SERVER/widget.js" data-chatbot-server="https://YOUR_SERVER"></script>
```

All settings are explained in [.env.example](.env.example).

## How it works

```mermaid
flowchart LR
    Widget[Chat widget] --> Guard[Origin check and rate limit]
    Guard --> Chat[Chat]
    Guard --> Mockup[Mockup]
    Guard --> Voice[Voice]
    Guard --> Lead[Lead form]
    Chat --> Gemini --> OpenRouter --> Fixed[Fixed replies]
    Mockup --> Image[Gemini image] --> Drawn[Drawn mockup]
    Voice --> Paid[Smallest.ai, ElevenLabs or OpenAI] --> Edge[edge-tts] --> Google[Google voice]
    Lead --> File[(data/leads.jsonl)]
    Lead --> Email
```

## API reference

| Request | Body | Answer |
| :--- | :--- | :--- |
| `POST /api/chat` | `message`, `sessionId`, `logoFilename` | `reply`, `source` (`ai` or `fixed`), `sessionId` |
| `POST /api/upload-logo` | form field `logo`, up to 10 MB | `filename`, `url` |
| `POST /api/generate-demo` | `logoFilename`, `productType`, `specs`, `sessionId` | `imageUrl`, `usedAI` |
| `POST /api/submit-lead` | `email`, `name`, `phone`, `company`, `businessType`, `sessionId` | `success` |
| `POST /api/tts` | `text` (up to 500 characters), `lang` | MP3 audio |
| `GET /api/health` | | Status and the AI in use |

Leave `sessionId` out of the first message. The answer contains a new one; send it with every later message to continue the same conversation.

## Security and privacy

- Keys stay in `.env` on the server, which Git ignores.
- Browsers on websites that are not in `ALLOWED_ORIGINS` are refused, and every visitor has a request limit.
- Uploads are converted to new PNG files, so scripts inside SVG files are removed. Logos and mockups are deleted after 24 hours.
- Conversations stay in memory and are removed after 30 minutes without activity.
- Leads, including the chat, stay in `data/leads.jsonl` until you delete them. Mention this in your privacy notice.
- Chat text goes to Google or OpenRouter, logos go to Google, and spoken replies go to the voice service in use.

## Tests

```bash
npm test
```

## License

[MIT](LICENSE). Created by [Muhammad Abu Zar Qureshi](https://github.com/muhammadabuzarqureshi).
