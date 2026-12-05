import { expect, test } from "bun:test"
import { dingTalkDutyRequest } from "../src/renderer/state/dingtalk-duty-request.ts"

test("chat commands open a picker with a query only, including for non-Chinese group names", () => {
  for (const text of ["/值守 Holmes 问题支持群", "在「Holmes 问题支持群」里担任数字员工", "去钉钉的 Holmes 问题支持群值守"]) {
    expect(dingTalkDutyRequest(text)).toEqual({ query: "Holmes 问题支持群" })
  }
  for (const text of ["请帮我值守平芯钉的「Holmes 问题支持群」", "在平芯钉里的 Holmes 问题支持群值守", "/值守 [平芯钉] Holmes 问题支持群"]) {
    expect(dingTalkDutyRequest(text)).toEqual({ query: "Holmes 问题支持群", profileHint:"平芯钉" })
  }
  expect(dingTalkDutyRequest("值守阿里巴巴的「同名群」和平头哥半导体的「同名群」")).toEqual({
    query:"同名群",profileHint:"阿里巴巴",targets:[{query:"同名群",profileHint:"阿里巴巴"},{query:"同名群",profileHint:"平头哥半导体"}]
  })
  expect(dingTalkDutyRequest("/值守 [平头哥半导体] 研发群")).toEqual({query:"研发群",profileHint:"平头哥半导体"})
  expect(dingTalkDutyRequest("/duty [Office DWS] Release")).toEqual({ query:"Release",profileHint:"Office DWS" })
  expect(dingTalkDutyRequest("值守钉钉研发群")).toEqual({query:"钉钉研发群"})
  expect(dingTalkDutyRequest("/duty Project Operations")).toEqual({ query: "Project Operations" })
  expect(dingTalkDutyRequest("/值守")).toEqual({ query: "" })
  for (const text of ["值守「Holmes 问题支持群」和「SLA 项目群」", "/值守 Holmes 问题支持群、SLA 项目群"]) {
    expect(dingTalkDutyRequest(text)).toEqual({ query: "Holmes 问题支持群", queries: ["Holmes 问题支持群", "SLA 项目群"] })
  }
  const mixed = {query:"同名群",profileHint:"阿里钉",targets:[{query:"同名群",profileHint:"阿里钉"},{query:"同名群",profileHint:"平芯钉"}]}
  for (const text of ["值守阿里钉的「同名群」和平芯钉的「同名群」", "/值守 [阿里钉] 同名群、[平芯钉] 同名群", "观察阿里钉的同名群和平芯钉的同名群"]) {
    expect(dingTalkDutyRequest(text)).toEqual(mixed)
  }
  expect(dingTalkDutyRequest("值守「采购、研发群」和「SLA 项目群」")).toEqual({query:"采购、研发群",queries:["采购、研发群","SLA 项目群"]})
  expect(dingTalkDutyRequest("值守研发和测试群")).toEqual({ query: "研发和测试群" })
  expect(dingTalkDutyRequest("值守 A群、然后回复他们")).toBeNull()
})

test("normal chat, quoted instructions, model questions and oversized queries stay in chat", () => {
  for (const text of ["该怎么值守问题支持群？", "不要值守问题支持群", "请观察内存使用情况", "请 Linus 值守问题群", "值守群聊有什么用？", "值守 A 群，然后总结给我", "/dutycycle 运营群", "/值守 a\nb", "/值守 " + "x".repeat(513)]) {
    expect(dingTalkDutyRequest(text)).toBeNull()
  }
})
