# Realtime voice

A conversation can be spoken: a realtime model hears and speaks, and the Agent of that conversation does the work. The button appears beside
the composer once a provider is set up in 设置 → 模型 → 实时语音.

## Who does what

- The realtime model (`src/main/voice-protocol.ts`) has one tool, `ask_agent`. Small talk it answers itself; anything about facts, files,
  tools or earlier conversations goes to the Agent.
- What it asks is sent as an ordinary message of the conversation (`send` in `app.tsx`), so the run, its steps, approvals and history are the same
  as for a typed one. The answer goes back to the model, which says it in short. A question of the Agent is asked aloud; an approval is given on
  the screen, never by voice.
- What the model answered by itself is in the call's text only. After the call, 记录发给 Agent sends that text to the conversation. Nothing sends it unasked.
- The model is given the Agent's name and the end of the conversation (at most 8,000 characters).

## Providers

| | 阿里云百炼 (`qwen`) | OpenAI (`openai`) |
|---|---|---|
| Address | `wss://dashscope.aliyuncs.com/api-ws/v1/realtime`; `qwen3.8-*` only at `wss://<workspace>.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime` | `wss://api.openai.com/v1/realtime`, or a server that speaks the same API |
| Microphone | 16 kHz PCM | 24 kHz PCM |
| Talked over | the app sends `response.cancel` | the server stops by itself; the app sends `conversation.item.truncate` |

References: [Qwen-Omni-Realtime client events](https://help.aliyun.com/zh/model-studio/client-events),
[WebSocket access](https://help.aliyun.com/en/model-studio/omni-realtime-websocket-access),
[OpenAI realtime conversations](https://developers.openai.com/api/docs/guides/realtime-conversations).

## Whose key

A call can use the key of a chat provider that is already configured (`from` in the settings: the engine's bot id and the provider's id). The key
stays in that engine. The main process opens `GET /providers/:id/realtime` there, and the engine connects to the provider with its key and passes the
messages on, so a changed key counts at once and a remote engine carries the call. `src/shared/provider-services.ts` says which providers have
realtime voice and where; keys of coding plans do not. Otherwise the provider has a key of its own:

## Where things are kept

Providers are settings of this computer (`voice` in `settings.json`), not of an engine or an account. A key is typed in the secure-input window,
kept in the system keyring's store (`bot-keys.json`, slot `voice:<id>`) and sent only to the address it was typed for: another server asks for it
again. The connection is the main process's, in a session of its own that follows the proxy chosen in Settings. The page gets sound and words,
and may open the microphone only while a call is open.

`bun run e2e:voice` makes a call in the built app, with Chromium's fake microphone and a scripted server for each dialect. It does not reach the real services.
