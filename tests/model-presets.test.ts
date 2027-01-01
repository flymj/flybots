import { expect, test } from "bun:test"
import { addModelReducer, canAdd, valuesOf } from "../src/renderer/state/add-model.ts"
import { MODEL_PRESETS } from "../src/renderer/state/model-presets.ts"

test("each local provider preset fills the actual editable creation form without a credential", () => {
  expect(MODEL_PRESETS.map(p => p.providerId)).toEqual(["bailian-token-plan", "openai", "google", "kimi-code", "opencode-go"])
  const opening = addModelReducer(null, { type: "open", botId: "local", origin: "new_agent" })
  const form = addModelReducer(opening, { type: "spec_loaded", outcome: {
    status: "ready", secretLabel: "Key",
    fields: ["providerId", "label", "apiFormat", "baseUrl", "models"].map(name => ({
      name, kind: name === "models" ? "list" : "text", label: name, required: true, description: "",
    })),
  } })
  for (const preset of MODEL_PRESETS) {
    const draft = addModelReducer(form, { type: "provider", id: preset.providerId })!
    expect(canAdd(draft)).toBe(true)
    expect(valuesOf(draft)).toEqual({ ...preset, models: [preset.models] })
    expect(new URL(preset.baseUrl).protocol).toBe("https:")
    const edited = addModelReducer(draft, { type: "edit", name: "models", value: "my-model" })!
    expect(valuesOf(edited).models).toEqual(["my-model"])
    expect(addModelReducer(edited, { type: "provider", id: "" })!.values.baseUrl).toBe("")
  }
})
