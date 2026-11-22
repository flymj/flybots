import { expect, test } from "bun:test"
import { toRunView } from "../src/main/project.ts"
import { runView } from "./fakes.ts"

const approval = (kind: string) => ({
  approvalId: "a1", kind, state: "pending", revision: 1, agentRevision: 1, items: [], fields: [],
  summary: "s", digest: "d", createdAt: 1, expiresAt: 2, outcome: null,
})

test("lifecycle proposal kinds reach the approval detail on the host door", () => {
  for (const kind of ["agent_create", "agent_delete", "agent_config"]) {
    const view = toRunView(runView({ selfApprovals: [approval(kind)] as never }), { hostApprovals: true })
    expect(view.approvals[0]?.detail).toMatchObject({ kind })
  }
  const unknown = toRunView(runView({ selfApprovals: [approval("nonsense")] as never }), { hostApprovals: true })
  expect(unknown.approvals[0]?.detail).toBeUndefined()
})
