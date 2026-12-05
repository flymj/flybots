import { expect, test } from "bun:test"
import { dutyProfileLabel, resolveDutyProfile, scopeDutyTwins } from "../src/renderer/state/dingtalk-duty-profiles.ts"
const a = { id:"dws-a", label:"阿里钉" }, b = { id:"dws-b", label:"平芯钉" }
const twin = { id:"a",name:"同一 Agent",enabled:true,revision:1,state:null,groups:[] }
const twins = [{...twin,profileId:a.id,profileLabel:a.label}, {...twin,id:"b",profileId:b.id,profileLabel:b.label}]

test("named profile requires a unique exact match; an unresolved choice never falls through to a lone twin", () => {
  expect(resolveDutyProfile([a,b], "平芯钉").choice).toBe(b.id)
  for (const [profiles,hint] of [[[a],"平芯钉"],[[a,b],"平芯"],[[a,{...b,label:a.label}],a.label],[undefined,a.label]] as const) {
    const options = profiles ? [...profiles] : undefined
    const scope = resolveDutyProfile(options, hint)
    expect(scope.warning).not.toBe("")
    expect(scopeDutyTwins([twins[0]!], options, scope.choice)).toEqual([])
  }
  expect(scopeDutyTwins(twins,[a,b],resolveDutyProfile([a,b],undefined).choice)).toEqual([])
  expect(scopeDutyTwins(twins,[a,b],b.id)).toEqual([twins[1]!])
})
test("legacy unnamed single-account and single verified profile remain usable; duplicate labels show distinct handles", () => {
  expect(scopeDutyTwins([twin],undefined,null)).toEqual([twin])
  expect(scopeDutyTwins(twins,[a],null)).toEqual([twins[0]!])
  const dup = [{id:"dws-x-suffix123",label:"同名"}, {id:"dws-y-suffix123",label:"同名"}]
  expect(dutyProfileLabel(dup[0]!,dup)).not.toBe(dutyProfileLabel(dup[1]!,dup))
})

test("an exact verified organization alias resolves one account; duplicate alias cannot start a lookup", () => {
  const p = {...b, label:"平芯钉 · 张三（默认）",aliases:["平芯钉"]}
  expect(resolveDutyProfile([a,p],"平芯钉").choice).toBe(b.id)
  const q = {...p,id:"dws-c",label:"平芯钉 · 李四"}
  expect(resolveDutyProfile([p,q],"平芯钉").choice).toBe("")
  expect(resolveDutyProfile([p,q],"平芯钉 · 李四").choice).toBe(q.id)
  expect(resolveDutyProfile([p,q],"张三").choice).toBe("")
})
