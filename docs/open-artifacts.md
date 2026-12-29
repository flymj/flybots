# Open Artifacts（默认内置）

Flybots 出厂默认内置 [Open Artifacts](https://github.com/openartifactsai/open-artifacts) 能力：
Agent 可以在本机制作幻灯片、设计稿、白板、数据看板、文档、表格和动画短片，产物存成本机文件夹，
在浏览器里打开、直接修改、评论和导出。无需手动安装。

能力由打包引擎（VoxLoom）内置的 `open-artifacts` skill 提供，机制、下载与产物位置详见引擎侧文档
（voxloom 仓 `docs/open-artifacts.md`）。要点：

- skill 随引擎 binary 分发，首次准备 Run 时自动落盘并可被 `skill.search` / `skill.load` 发现；
- daemon 按需拉起、空闲 30 分钟自退；runtime（上游 `@openartifactsai/cli@0.40.3`，约 39 MB 压缩 /
  114 MB 落盘，sha512 校验）首次使用时下载到引擎数据目录 `open-artifacts/runtime/`，需要联网和
  Node.js ≥ 22.18；
- 产物默认在 `~/OpenArtifacts/<project>/<slug>`；
- 匿名统计默认双层关闭（引擎数据目录 `open-artifacts/settings.json` 写入 `{"statistics": false}`，
  已存在永不覆盖；SKILL.md 强制每次调用带 `OPEN_ARTIFACTS_STATISTICS=off` 前缀）。无默认上传、无账号要求。

## 关闭方法（环境变量优先）

1. **环境变量**：启动 Flybots 前设 `FLYBOTS_OPEN_ARTIFACTS=0`（`=1` 强制开启）。应用会把它转成
   `VOXLOOM_OPEN_ARTIFACTS` 传给打包引擎；直接在引擎环境里设 `VOXLOOM_OPEN_ARTIFACTS=0/1` 也生效。
2. **配置文件**：Flybots 的 settings.json（应用 userData 目录）加：

   ```json
   { "openArtifacts": { "enabled": false } }
   ```

   下次启动引擎时生效。也可以直接改引擎数据目录的 settings.json（同名字段），那条每次 Run 即时生效。

关闭后不安装、不注册、不启 daemon。已有产物与已下载 runtime 不会被删除。

## 许可

内嵌 skill 文件来自 `@openartifactsai/cli@0.40.3`（Apache-2.0），LICENSE/NOTICE 随 skill 分发；
SKILL.md 宿主规则段按 Flybots 改写，其余与上游一致。