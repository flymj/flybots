// A small realtime voice server for `bun run e2e:voice`, run by Bun: the event order of the OpenAI Realtime API, or of Qwen-Omni-Realtime
// with `--qwen`. Once it has heard about a second of sound, the "person" asks for something; the model says a word, calls the tool,
// and reads out what came back. Every fact the script checks is one JSON line on stdout.
const qwen = process.argv.includes("--qwen")
const key = "sk-voice-e2e"
const out = (line: Record<string, unknown>): void => { console.log(JSON.stringify(line)) }
const name = (event: string): string => (qwen ? event : event.replace("response.audio", "response.output_audio"))

/** A quiet tone, 24 kHz. */
function tone(ms: number): string {
  const samples = new Int16Array(24 * ms)
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.round(Math.sin(i / 12) * 3_000)
  return Buffer.from(samples.buffer).toString("base64")
}

const server = Bun.serve<{ bytes: number; peak: number; asked: boolean; replies: number }>({
  hostname: "127.0.0.1", port: 0,
  fetch(request, self) {
    if (request.headers.get("authorization") !== `Bearer ${key}`) return new Response("no", { status: 401 })
    out({ connected: new URL(request.url).search })
    return self.upgrade(request, { data: { bytes: 0, peak: 0, asked: false, replies: 0 } }) ? undefined : new Response("no", { status: 400 })
  },
  websocket: {
    open(ws) { ws.send(JSON.stringify({ type: "session.created", session: {} })) },
    message(ws, raw) {
      const send = (event: Record<string, unknown>): void => { ws.send(JSON.stringify(event)) }
      const speak = (id: string, text: string, ms: number): void => {
        send({ type: "response.created", response: { id, status: "in_progress" } })
        send({ type: name("response.audio_transcript.delta"), response_id: id, item_id: `i-${id}`, delta: text })
        send({ type: name("response.audio.delta"), response_id: id, item_id: `i-${id}`, delta: tone(ms) })
      }
      const event = JSON.parse(String(raw)) as { type: string; audio?: string; session?: { instructions?: string }; response?: { instructions?: string }; item?: unknown }
      const readback = event.session?.instructions ?? event.response?.instructions
      if (readback?.includes("Echo:")) out({ readback })
      if (event.type === "session.update") { out({ session: event.session }); send({ type: "session.updated", session: {} }) }
      if (event.type === "input_audio_buffer.append") {
        const samples = new Int16Array(new Uint8Array(Buffer.from(event.audio!, "base64")).buffer)
        ws.data.bytes += samples.byteLength
        for (const sample of samples) ws.data.peak = Math.max(ws.data.peak, Math.abs(sample))
        if (ws.data.asked || ws.data.bytes < (qwen ? 32_000 : 48_000)) return
        ws.data.asked = true
        out({ heard: ws.data.bytes, piece: samples.length, peak: ws.data.peak })
        send({ type: "input_audio_buffer.speech_started", item_id: "u1" })
        send({ type: "input_audio_buffer.speech_stopped", item_id: "u1" })
        speak("r1", "好，我看一下。", 300)
        send({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "今天下午有什么安排？" })
        send({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "今天下午有什么安排？" })
        send({ type: "response.function_call_arguments.done", response_id: "r1", call_id: "call_1", arguments: JSON.stringify({ message: "看看我今天下午有什么安排" }) })
        send({ type: "response.done", response: { id: "r1", status: "completed" } })
      }
      if (event.type === "conversation.item.create") out({ item: event.item })
      if (event.type === "response.create") {
        ws.data.replies += 1
        speak("r2", "下午三点有一个评审会，别的时间都空着。", 6_000)
        send({ type: "response.done", response: { id: "r2", status: "completed" } })
        // The person talks over it.
        setTimeout(() => { send({ type: "input_audio_buffer.speech_started", item_id: "u2" }); send({ type: "input_audio_buffer.speech_stopped" }); send({ type: "conversation.item.input_audio_transcription.completed", item_id: "u2", transcript: "" }) }, 1_500)
      }
      if (event.type === "conversation.item.truncate") out({ truncate: event })
    },
    close() { out({ closed: true }) },
  },
})
out({ port: server.port })
