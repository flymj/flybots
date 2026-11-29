// Used to create a template, verify an existing one, and show its owner the tool definitions to add in Qoder.
export const QCA_COLLABORATION_TOOLS = [
  { type: "agent_toolset_20260401" },
  { type: "custom", name: "flybots_ask_caller",
    description: "When acting on a delegated request from a Flybots assistant, ask the calling assistant a clarifying question. After receiving the reply, continue to a final answer.",
    input_schema: { type: "object", required: ["question"], additionalProperties: false, properties: { question: { type: "string" } } },
  },
  { type: "custom", name: "flybots_agent_call",
    description: "Discover and talk to assistants in the current Flybots work scope. Use list or find before calling. A call can ask for input. Use send_input to answer or ask a follow-up before finishing. Only available in a Flybots-managed session.",
    input_schema: { type: "object", required: ["operation", "args"], additionalProperties: false, properties: {
      operation: { type: "string", enum: ["list", "find", "describe", "call", "submit", "wait", "get", "send_input", "cancel"] },
      args: { type: "object", description: "list: {}; find: {query}; describe: {target:{agent_id,owner_account_id}}; call/submit: {target:{agent_id,owner_account_id},message}; wait/get/cancel: {call_id}; send_input: {call_id,message}." },
    } },
  },
] as const
