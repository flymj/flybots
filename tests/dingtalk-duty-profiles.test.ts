import { expect, test } from "bun:test"
import { dutyProfileLabel, resolveDutyProfile, scopeDutyTwins } from "../src/renderer/state/dingtalk-duty-profiles.ts"
const a = { id:"dws-a", label:"阿里巴巴" }, b = { id:"dws-b", label:"平头哥半导体" }
const twin = { id:"a",name:"同一 Agent",enabled:true,revision:1,state:null,groups:[] }
const twins = [{...twin,profileId:a.id,profileLabel:a.label}, {...twin,id:"b",profileId:b.id,profileLabel:b.label}]

test("an exact, native organization name must match uniquely; an unresolved choice never falls through to a lone twin", () => {
  expect(resolveDutyProfile([a,b], "平头哥半导体").choice).toBe(b.id)
  for (const [profiles,hint] of [[[a],"平头哥半导体"],[[a,b],"平头哥"],[[a,{...b,label:a.label}],a.label],[undefined,a.label]] as const) {
    const options = profiles ? [...profiles] : undefined
    const scope = resolveDutyProfile(options, hint)
    expect(scope.warning).not.toBe("")
    expect(scopeDutyTwins([twins[0]!], options, scope.choice)).toEqual([])
  }
  expect(scopeDutyTwins(twins,[a,b],resolveDutyProfile([a,b],undefined).choice)).toEqual([])
  expect(scopeDutyTwins(twins,[a,b],b.id)).toEqual([twins[1]!])
})
test("generic legacy twins remain accessible; native organization labels never include aliases, people or handle suffixes", () => {
  expect(scopeDutyTwins([twin],undefined,null)).toEqual([twin])
  expect(scopeDutyTwins(twins,[a],null)).toEqual([twins[0]!])
  const org={...b,aliases:["张三","平芯钉 · 张三"]}
  expect(dutyProfileLabel(org)).toBe("平头哥半导体")
  expect(resolveDutyProfile([org],"张三").choice).toBe("")
  expect(resolveDutyProfile([org],"张三").warning).not.toContain("张三")
  expect(resolveDutyProfile([org],"平芯钉 · 张三").choice).toBe("")
})

test("a partial organization catalog never treats its one visible organization as the only possible one", () => {
  expect(resolveDutyProfile([a],undefined,true).choice).toBe("")
  expect(scopeDutyTwins(twins,[a],null,true)).toEqual([])
  expect(scopeDutyTwins(twins,[a],a.id,true)).toEqual([twins[0]!])
  expect(resolveDutyProfile([a],b.label,true)).toMatchObject({choice:"",warning:expect.stringContaining("部分组织")})
})

test("a recorded but unavailable organization can never capture or redirect a named search",()=>{
  const unavailable=[{label:"阿里巴巴"}]
  expect(resolveDutyProfile([b],"阿里巴巴",true,unavailable)).toMatchObject({choice:"",warning:expect.stringContaining("DWS 在本机列出")})
  expect(resolveDutyProfile([a,b],"阿里巴巴",true,unavailable)).toMatchObject({choice:"",warning:expect.stringContaining("同名组织")})
  expect(resolveDutyProfile([a,b],"平头哥半导体",true,unavailable).choice).toBe(b.id)
})
