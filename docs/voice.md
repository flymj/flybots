# Realtime voice

The native iOS call and desktop TypeScript modules come from the independent FlyVoice project. The checked-in `vendor/flyvoice` snapshot builds offline. Flybots owns account and QCA routing, permission checks, key storage settings and the Capacitor bridge. Run `node scripts/vendor.mjs <flybots-checkout>` in FlyVoice to refresh the snapshot and renderer worklet, then `node vendor/flyvoice/verify.mjs` here to verify them.

A conversation can be spoken: a realtime model hears and speaks, and the Agent of that conversation does the work. The button appears beside
the composer once a provider is set up in 设置 → 模型 → 实时语音.

## Who does what

- Once a call is live, each final utterance, including a greeting, becomes a message in the selected conversation. Partial captions and replayed events do not start tasks. Switching conversations closes the call. Hang up to stop listening, or close the captions to return to the chat.
- QCA, A2A and account chats process voice turns in order and preserve drafts. A2A questions use the same reply path as typed answers. A pending approval always requires an on-screen decision. The voice bar shows queued speech. Ending the call drops any speech still waiting to be sent.
- Desktop Agents that accept steering can receive follow-ups while working. Only the latest observer reads a combined reply. A two-minute observation timeout leaves the task running in chat.
- The voice provider receives microphone audio, the Agent name, recent context (up to 8,000 characters) and the reply to read aloud. Only requested readbacks play. The full answer remains in the conversation.
- Qwen Audio models without independent transcription, and compatible providers that reject transcription at setup, use `ask_agent` only to transcribe each utterance. This path relies on the provider returning a tool call. Use a model with independent transcription when available.

## Providers

| | 阿里云百炼 (`qwen`) | OpenAI (`openai`) |
|---|---|---|
| Address | `wss://dashscope.aliyuncs.com/api-ws/v1/realtime`; `qwen3.8-*` only at `wss://<workspace>.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime` | `wss://api.openai.com/v1/realtime`, or a server that speaks the same API |
| Microphone | 16 kHz PCM | 24 kHz PCM |
| Talked over | the app sends `response.cancel` | the server stops by itself; the app sends `conversation.item.truncate` |

References: [Qwen-Omni-Realtime client events](https://help.aliyun.com/zh/model-studio/client-events),
[WebSocket access](https://help.aliyun.com/en/model-studio/omni-realtime-websocket-access),
[OpenAI realtime conversations](https://developers.openai.com/api/docs/guides/realtime-conversations).

Gemini Live uses 16 kHz input. The client collects transcription fragments up to the turn boundary and sends the Agent reply via realtime text input.

## Whose key

A call can use the key of a chat provider that is already configured (`from` in the settings: the engine's bot id and the provider's id). The key
stays in that engine. The main process opens `GET /providers/:id/realtime` there, and the engine connects to the provider with its key and passes the
messages on, so a changed key counts at once and a remote engine carries the call. `src/shared/provider-services.ts` says which providers have
realtime voice and where. Coding plans do not provide voice keys. A voice provider can also have its own key.

## Where things are kept

Providers are settings of this computer (`voice` in `settings.json`), not of an engine or an account. A key is typed in the secure-input window,
kept in the system keyring's store (`bot-keys.json`, slot `voice:<id>`) and sent only to the address it was typed for: another server asks for it
again. The connection is the main process's, in a session of its own that follows the proxy chosen in Settings. The page gets sound and words,
and may open the microphone only while a call is open.

`bun run e2e:voice` makes a call in the built app, with Chromium's fake microphone and a scripted server for each dialect. It does not reach the real services.
