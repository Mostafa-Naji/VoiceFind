# VoiceFind · وين الفويس؟

Find a WhatsApp voice note by a word you remember, then play the original recording.

You remember someone mentioning a meeting, but the time is buried in six voice notes. Import the chat, index the recordings, and search for **الاجتماع**. VoiceFind shows the matching messages in conversation order, with the sender and timestamp alongside the audio.

![Arabic search results in VoiceFind](docs/images/search-ar.png)

[Import screen](docs/images/import.png) · [Mobile view](docs/images/mobile.png) · [Privacy and security](SECURITY.md)

*The screenshots use fictional messages and simulated transcription results.*

## How it works

1. Export a WhatsApp chat **with media** and choose the ZIP in VoiceFind. The browser matches audio files to messages locally.
2. To transcribe, enter your own AssemblyAI key in the indexing dialog. The app sends individual recordings through its Worker to AssemblyAI's EU endpoint. Provider charges may apply.
3. Search as soon as the first transcript is ready. Switch between chats, pause indexing, or return later to resume.
4. Play a match, adjust its playback speed, or share the recording using the available device controls.

The interface supports English and Arabic, including right-to-left layout. Speech recognition is configured for **Arabic**. Search normalizes diacritics and common letter variants, tolerates small spelling differences, and requires all search terms to match the same note.

## Run locally

Use Node.js 22.13 or newer with npm. Node.js 24 was used for local verification.

```sh
npm ci
npm run dev
```

Open the local address printed by Vite. You can explore the interface, import a chat and run all automated tests without a key. No environment file is needed. Use the same browser profile and origin to revisit your stored chats.

| Command | Purpose |
| --- | --- |
| `npm run check` | Run ESLint, TypeScript, the production build and the test suite |
| `npm test` | Build and run the Node tests with simulated provider responses |
| `npm run build` | Build the browser app and the Cloudflare Worker |
| `npm start` | Preview a completed build at http://127.0.0.1:8787 |

## Architecture

The app uses React, TypeScript and Next.js App Router conventions through Vinext and Vite. A Cloudflare Worker handles transcription requests. GitHub hosts the source code. Running the cloud endpoints requires a compatible server runtime.

| Component | Responsibility |
| --- | --- |
| [ZIP import](app/lib/import-chat.ts) | Inspect the archive, parse the chat log and read voice attachments |
| [Local storage](app/lib/chat-storage.ts) | Keep metadata, transcripts and audio in separate IndexedDB stores |
| [Indexing](app/lib/index-chat.ts) | Coordinate uploads, polling, retries, pause and resume |
| [Search](app/lib/search-notes.ts) | Normalize Arabic text and compare spelling locally |
| [Cloud routes](app/api/cloud) | Verify the supplied key, submit audio, fetch results and request cleanup |
| [Worker](worker/index.ts) | Apply response headers and block retired admin and archive routes |

## Limits and privacy

- The original ZIP stays on your device. Indexing requires internet access and sends audio and credentials through the server. Use an instance you trust and recordings you have permission to process.
- Individual recordings are limited to 30 MiB and the text log to 25 MiB. Available browser storage also limits import size.
- Keep the app open while audio is uploading. After a tab session ends, enter the same key to resume pending work.
- Clearing site data can erase the local index. Keep your own backup of the original export.
- VoiceFind is an independent project by [Mostafa Naji](https://github.com/Mostafa-Naji).
