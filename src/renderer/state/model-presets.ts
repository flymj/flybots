/** Chat settings only. Realtime voice and image generation have separate credentials. */
export const MODEL_PRESETS = [
  { providerId: "bailian-token-plan", label: "百炼 Token Plan", baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", apiFormat: "openai", models: "qwen3.8-max" },
  { providerId: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", apiFormat: "openai", models: "gpt-5-mini" },
  { providerId: "google", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiFormat: "openai", models: "gemini-helium" },
  { providerId: "kimi-code", label: "Kimi Code", baseUrl: "https://api.kimi.com/coding/v1", apiFormat: "openai", models: "k3.2-flash" },
  { providerId: "opencode-go", label: "OpenCode Go", baseUrl: "https://opencode.ai/inference/go/openai/v1", apiFormat: "openai", models: "kimi-k3" },
] as const
