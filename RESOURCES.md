# Agent 界面的决策层级与完整性 Resources

## Knowledge

- [Flybots 设计文档 D9：One card, one inbox](./docs/design/2026-11-14-flybots-user-onboarding-design.md)
  本项目的第一手设计约束：Change 必须来自结构化字段；聊天里只有待用户回答的 Change 使用卡片，收件箱保留完整卡片。评审本案例时先读它。
- [NN/g: Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/)
  Jakob Nielsen 关于先显示重要选项、把高级或低频细节延后展示的经典说明。用于判断信息层级，但不要把延后展示误用成隐藏必要操作。
- [NN/g: Visibility of System Status](https://www.nngroup.com/articles/visibility-system-status/)
  解释及时、可理解的状态反馈为何带来控制感与信任。用于检查 trace 缩小后，结果、失败和下一步是否仍可理解。
- [NN/g: Aesthetic and Minimalist Design](https://www.nngroup.com/articles/aesthetic-minimalist-design/)
  强调每个额外信息单元都会与重要信息竞争，同时明确指出必要信息不能删。用于避免把“少”误当“好”。

## Wisdom (Communities)

- [NN/g: Design Critiques](https://www.nngroup.com/articles/design-critiques/)
  可用于了解如何围绕目标与证据开展设计评审。实际评审时带上状态矩阵和真实界面，而不是只讨论个人审美。
- 项目内评审：把 Flybots 的真实会话截图、状态矩阵和 diff 一起给产品与工程同伴。
  本案例最贴近实践的反馈场景；重点验证“待处理事项是否足够显眼、已完成事项是否仍可读”。

## Gaps

- 当前没有本次改动的真实用户研究或截图证据，不能从代码推断视觉与可发现性已被用户验证。
