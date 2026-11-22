/** Direct desktop setup requests. Questions and discussions about Qoder still go to the conversation. */
export function qoderSetupRequest(input: string): { name: string; purpose?: string } | null {
  const text = input.trim().replace(/[。！!]$/u, "")
  if (!/qoder|\bqca\b/iu.test(text) || /[?？\n]|(?:为什么|如何|怎么|不要|别帮|不想)/u.test(text)) return null
  const prefix = /^(?:请|麻烦)?\s*(?:帮我|帮忙|给我|为我)?\s*/u
  const request = text.replace(prefix, "")
  const connect = /^(?:连接?|接入|配置|添加)\s*(?:Qoder(?: Cloud Agent)?|QCA)\s*[,，、：:]?\s*/iu
  const create = /^(?:(?:再|并|然后)\s*)?(?:新建|创建|建|添加|加)(?:立)?\s*(?:一个|个)?\s*/u
  let rest = request.replace(connect, "")
  if (!create.test(rest)) return null
  const connected = rest !== request
  rest = rest.replace(create, "")
  if (!connected && !/^(?:Qoder|QCA)/iu.test(rest)) return null
  rest = rest.replace(/^(?:Qoder|QCA)\s*(?:的)?\s*/iu, "")
  const [label = "", ...clauses] = rest.split(/[,，；;]/u)
  const name = label.replace(/^(?:名为|叫做|叫)\s*/u, "").replace(/^[“「"]|[”」"]$/gu, "").trim()
  if (!name || name.length > 80 || /[。]/u.test(name)) return null
  const purpose = clauses.join("，").trim().replace(/^(?:帮我|用来|用于|负责)\s*/u, "")
  if (purpose.length > 512 || (clauses.length > 0 && !purpose)) return null
  return purpose ? { name, purpose } : { name }
}
