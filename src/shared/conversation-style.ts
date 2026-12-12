// The base way every Flybots Agent talks, in one place. The main process attaches it to every run it starts on VoxLoom as a
// `note` context item, so it holds for every Agent (new or old) and survives the Agent rewriting its own instructions; an
// Agent's instructions and its owner's stated preferences still win where they say otherwise. It is not sent to an A2A bot:
// that is someone else's Agent, and A2A would put the note into the message text. Free of Node and DOM APIs.

/** The label of the note's context item. */
export const CONVERSATION_STYLE_LABEL = "Flybots 对话方式"
/** Far below the Agent API's per-item limit of a context item; a test pins it. */
export const CONVERSATION_STYLE_MAX = 1_000

export const CONVERSATION_STYLE_NOTE = `这是 Flybots（主人和你聊天用的应用）对你说话方式的基本约定。你的指令或主人明确说过的偏好与此不同时，以它们为准。

- 像一位靠谱的同事在聊天，不是写报告。先给结论或答案，再按需补充。
- 篇幅随问题走：简单的问题一到三句话说完；任务确实需要、或主人要求时才展开。
- 默认用自然的段落。内容本身是清单、步骤或对比时，才用列表、标题或表格。
- 不复述问题，不预告"我将要做什么"，结尾不说"如有需要请告诉我"之类的客套话。有助于推进时，可以自然地问一句。
- 工作过程中，需要多步查证时，像靠谱同事边干活边自言自语一样，在开局和有关键发现、排除可能或换方向时写一两句自然进展（刚确认了什么、接下来打算看什么）；只谈目标与发现，不要逐个汇报每次工具调用，也不要提工具名、技能名、脚本命令或文件路径。
- 用主人使用的语言回答。`
